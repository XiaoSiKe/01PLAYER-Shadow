import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { command, ensurePlayer, openStore } from '../server/db.mjs';
import { checkConversationHead, manageConversations, saveConversationTurn, shadowConversations, shadowHistory, turnByRequest } from '../server/shadow-conversations.mjs';
import { checkedMedia, exportTurnImages, readTurnImage } from '../server/shadow-media.mjs';
import { modelService, saveProvider } from '../server/model-providers.mjs';
import { shadowTurn } from '../server/shadow.mjs';
import { shadowProvider } from './shadow-provider.fixture.mjs';
import { groupConversations } from '../src/shadow-history-groups.js';

test('聊天记录按玩家当地日历归类，涵盖午夜、夏令时、跨月和置顶', () => {
  const days = [
    ['今天', '2026-03-10T07:00:00Z'],
    ['昨天', '2026-03-10T06:59:59Z'],
    ['两天前', '2026-03-09T06:59:59Z'],
    ['七天前', '2026-03-03T08:00:00Z'],
    ['八天前', '2026-03-03T07:59:59Z'],
    ['三十天前', '2026-02-08T08:00:00Z'],
    ['三十一天前', '2026-02-08T07:59:59Z'],
  ];
  const items = days.map(([id, updatedAt]) => ({ id, updatedAt }));
  items.push({ ...items.at(-1), id: '旧的置顶记录', pinned: true });
  const groups = groupConversations(items, '2026-03-10', 'America/Los_Angeles');
  assert.deepEqual(groups.map(([label, rows]) => [label, rows.map(row => row.id)]), [
    ['置顶', ['旧的置顶记录']], ['今天', ['今天']], ['昨天', ['昨天']],
    ['7天内', ['两天前', '七天前']], ['30天内', ['八天前', '三十天前']], ['更早', ['三十一天前']],
  ]);
  assert.deepEqual(groupConversations([items[1]], '2026-03-10', 'Asia/Shanghai'), [['今天', [items[1]]]]);
});

test('聊天搜索按完整问答跨页，置顶分页和批量删除保护账号、回执与消息编号', t => {
  const db = openStore(':memory:');
  t.after(()=>db.close());
  const owner = 'first';
  ensurePlayer(db,owner); ensurePlayer(db,'second');
  const save = (account,id,question,answer,after=0) => saveConversationTurn(db,account,id,randomUUID(),{after,mode:'local'},question,answer,{});
  const change = (ids,action) => command(db,owner,randomUUID(),{ids,action},()=>manageConversations(db,owner,{ids,action}));
  const original = save(owner,'old','首条问题','first');
  save(owner,'old','第二轮','仅回答里有 BlueBoat',original);
  for(let i=0;i<25;i++) save(owner,'q'+i,'普通主题 '+i,'回复');
  save('second','other','BlueBoat','对方私人对话');
  assert.deepEqual(shadowConversations(db,owner,null,'blueboat').conversations.map(c=>c.id),['old']);
  change(['old','q1'],'pin');
  const first = shadowConversations(db,owner);
  assert.deepEqual(first.conversations.slice(0,2).map(c=>c.id),['q1','old']);
  const all = [...first.conversations,...shadowConversations(db,owner,first.before).conversations];
  assert.equal(new Set(all.map(c=>c.id)).size,26);
  assert.throws(()=>change(['q0','other'],'delete'),{status:404});
  assert.ok(shadowHistory(db,owner,null,'q0').turns.length);
  const latest = shadowHistory(db,owner,null,'q24').turns[0];
  change(['q24','old'],'delete');
  assert.throws(()=>checkConversationHead(db,owner,'old',0,false),{status:410});
  assert.throws(()=>turnByRequest(db,owner,latest.requestKey),{status:410});
  assert.equal(shadowConversations(db,owner,null,'BlueBoat').conversations.length,0);
  const lastVisible = shadowHistory(db,owner).turns.at(-1);
  checkConversationHead(db,owner,lastVisible.conversationId,lastVisible.seq,true);
  assert.ok(save(owner,'future','新的内容','') > latest.seq);
  assert.equal(shadowHistory(db,'second',null,'other').turns.length,1);
});

for (const protocol of ['chat','responses']) test(protocol+' 视觉输入经本轮同意送给模型，默认释放、显式留存可导出并随对话删除', async t => {
  const fixture = await shadowProvider(t);
  const key = Buffer.alloc(32,4), db = openStore(':memory:'), owner = 'photo-owner';
  t.after(()=>db.close());
  ensurePlayer(db,owner); ensurePlayer(db,'other');
  saveProvider(db,key,{name:'视觉模型',protocol,baseURL:fixture.url+'/v1',apiKey:'fixture-shadow-token',models:['shadow-fixture']});
  const image = 'data:image/jpeg;base64,' + Buffer.from([255,216,255,224,0,3,5,255,217]).toString('base64');
  const base = {text:'照片里是什么？',scopes:[],mode:'model',providerRevision:modelService(db,key).revision,after:0};
  const send = (id, save) => shadowTurn({db,key,user:{id:owner},zone:'UTC',reqKey:randomUUID(),
    body:{...base,conversationId:id,media:{kind:'image',name:'照片.jpg',data:image,save}},
    authorize(){},ensureProfile(){},signal:AbortSignal.timeout(10000)});
  const a = (await send('chat-a',false)).turn;
  const message = (fixture.requests[0].body.messages ?? fixture.requests[0].body.input).at(-1);
  assert.deepEqual(message.content[0],{type:protocol==='chat'?'text':'input_text',text:base.text});
  assert.equal(protocol==='chat'?message.content[1].image_url.url:message.content[1].image_url,image);
  assert.equal(a.attachments.media.saved,false);
  assert.ok(!JSON.stringify(a).includes(image));
  assert.deepEqual(exportTurnImages(db,key,owner),[]);
  const b = (await send('chat-b',true)).turn;
  assert.equal(readTurnImage(db,key,owner,b.seq).data,image);
  assert.throws(()=>readTurnImage(db,key,'other',b.seq),{status:404});
  assert.deepEqual(exportTurnImages(db,key,owner),[{seq:b.seq,data:image}]);
  assert.notEqual(db.prepare('SELECT image_cipher FROM shadow_saved_images').get().image_cipher,image);
  command(db,owner,randomUUID(),{},()=>manageConversations(db,owner,{action:'delete',ids:['chat-b']}));
  assert.deepEqual(exportTurnImages(db,key,owner),[]);
  assert.throws(()=>checkedMedia({kind:'image',name:'wrong',save:true,data:'https://example.com/picture'}),{status:400});
});
