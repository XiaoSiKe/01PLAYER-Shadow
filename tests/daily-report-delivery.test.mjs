import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createECDH, randomBytes } from 'node:crypto';
import { openStore, ensurePlayer } from '../server/db.mjs';
import { domainAction } from '../server/domains.mjs';
import { saveProfile } from '../server/settings.mjs';
import { reportDelivery } from '../server/report-delivery.mjs';
import { dailyReport, deliverReport, readReport } from '../server/daily-report.mjs';
import { verifyConnectionKey } from '../server/storage.mjs';

test('服务端在玩家时区主动投递，无需打开页面；断线重试、重新启动和另一设备已读不会重发', async t => {
  const db = openStore(':memory:'); t.after(()=>db.close());
  const zone = 'Asia/Shanghai', day = '2026-12-05', key = randomBytes(32);
  const time = clock => Date.parse(day+'T'+clock+':00+08:00');
  const player = {id:'report-player',timezone:zone,preferences:{}};
  ensurePlayer(db,player.id,{timezone:zone});
  domainAction(db,player.id,'task.save',{title:'产品讨论会',dueDate:day,plannedTime:'19:30'});
  const calls = [];
  const options = {db,key,accountRevision:()=>0,send:async (...args) => {
    calls.push(args); if (calls.length === 1) throw Object.assign(Error('待重试'),{statusCode:503});
  }};
  const worker = reportDelivery(options); t.after(()=>worker.close());
  const ec = createECDH('prime256v1'); ec.generateKeys();
  const device = {endpoint:'https://fcm.googleapis.com/fcm/send/test-device',keys:{p256dh:ec.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}};
  assert.throws(()=>worker.subscribe(player.id,{...device,endpoint:'https://example.test/unrelated'}),{status:400});
  worker.subscribe(player.id,device);
  await worker.tick(time('07:59'));
  assert.equal(db.prepare('SELECT count(*) AS n FROM daily_report_messages').get().n,0);
  await worker.tick(time('08:00'));
  assert.equal(db.prepare('SELECT count(*) AS n FROM daily_report_messages').get().n,1);
  assert.equal(calls.length,1);
  const publicKey = worker.publicKey();
  verifyConnectionKey(db,key);
  assert.throws(()=>verifyConnectionKey(db,randomBytes(32)),/备份密钥/);
  worker.close();
  const restart = reportDelivery(options); t.after(()=>restart.close());
  assert.equal(restart.publicKey(),publicKey);
  await restart.tick(time('08:01')); assert.equal(calls.length,1);
  await restart.tick(time('08:06')); assert.equal(calls.length,2);
  assert.deepEqual(JSON.parse(calls.at(-1)[1]),{owner:player.id,day});
  restart.subscribe(player.id,device);
  await restart.tick(time('08:07')); assert.equal(calls.length,2);
  const lookup = () => deliverReport(db,dailyReport(db,player,time('08:07')));
  assert.match(lookup().message.body,/产品讨论会.*19:30/);
  readReport(db,'another-player',day); assert.equal(lookup().message.readAt,null);
  readReport(db,player.id,day); assert.ok(lookup().message.readAt);
  restart.subscribe(player.id,{...device,endpoint:device.endpoint+'-second'});
  await restart.tick(time('08:08')); assert.equal(calls.length,2);
  saveProfile(db,player,{preferences:{background:false}});
  domainAction(db,player.id,'task.save',{title:'次日讨论',dueDate:'2026-12-06'});
  await restart.tick(time('08:00')+86400000); assert.equal(calls.length,2);
});

test('早晚报按各自的提示词生成；早报已读后晚报仍会推送，同一天刷新不重复生成', async t=>{
  const db=openStore(':memory:'),key=randomBytes(32),zone='Asia/Shanghai',day='2026-12-05';
  const time=clock=>Date.parse(day+'T'+clock+':00+08:00');
  const player={id:'edition-player',timezone:zone,preferences:{reportEditions:{
    morning:{time:'07:15',prompt:'早晨只看第一件事'},evening:{time:'21:30',prompt:'晚上结合讲义笔记总结已完成事项'}}}};
  ensurePlayer(db,player.id,{timezone:zone});saveProfile(db,player,{preferences:player.preferences});
  domainAction(db,player.id,'task.save',{title:'核对讲义',dueDate:day});
  const {saveProvider}=await import('../server/model-providers.mjs');
  saveProvider(db,key,{name:'测试',baseURL:'https://example.test/v1',protocol:'chat',models:['edition-test'],apiKey:'fixture'});
  ensurePlayer(db,'separate-player',{timezone:zone});
  const note=db.prepare('INSERT INTO knowledge_documents VALUES(?,?,?,?,?,?,?,?)');
  for (const [owner,text] of [[player.id,'我的讲义摘要'],['separate-player','其他账号的讲义']])
    note.run(owner,owner+'-note','讲义','本机',text,day,day,owner+'-hash');
  const prompts=[],push=[];let noteRead=false;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const payload=JSON.parse(options.body);
    const input=JSON.parse(payload.messages.find(m=>m.role==='user').content);
    assert.equal(input.data.tasks[0].title,'核对讲义');
    const names=(payload.tools || []).map(t=>t.function.name);
    assert.ok(!names.includes('prepare_task'));
    if (!payload.messages.some(m=>m.role==='tool')) {
      prompts.push(input.prompt);
      assert.equal(names.includes('search_notes'),input.prompt.includes('笔记'));
      if (input.prompt.includes('笔记')) return Response.json({choices:[{finish_reason:'tool_calls',message:{role:'assistant',tool_calls:[
        {id:'read-note',type:'function',function:{name:'search_notes',arguments:JSON.stringify({query:'讲义'})}}]}}]});
    } else {
      const result=payload.messages.find(m=>m.role==='tool').content;
      assert.match(result,/我的讲义摘要/);assert.doesNotMatch(result,/其他账号/);noteRead=true;
    }
    return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:'根据安排撰写的第'+prompts.length+'份报告'}}]});
  });
  const worker=reportDelivery({db,key,accountRevision:()=>0,send:async(_,json)=>push.push(JSON.parse(json))});
  t.after(()=>{worker.close();db.close();});
  const ec=createECDH('prime256v1');ec.generateKeys();
  worker.subscribe(player.id,{endpoint:'https://fcm.googleapis.com/fcm/send/editions',
    keys:{p256dh:ec.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}});
  await worker.tick(time('07:14'));assert.equal(prompts.length,0);
  for(const [id,clock] of [['morning','07:15'],['evening','21:30']]){
    await worker.tick(time(clock));
    const read=()=>worker.current(player,time(clock),undefined,id);
    const deadline=Date.now()+4000;
    while(!read().message && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,10));
    assert.match(read().message.body,/根据安排撰写/);
    await worker.tick(time(clock));await worker.tick(time(clock));
    readReport(db,player.id,day,[id]);
    assert.ok(read().message.readAt);
  }
  assert.deepEqual(prompts,['早晨只看第一件事','晚上结合讲义笔记总结已完成事项']);
  assert.ok(noteRead);
  assert.deepEqual(push.map(x=>x.edition),['morning','evening']);
});


test('升级旧早晚报后保留正文、已读和各设备的投递日期，重启不重复迁移', t=>{
  const folder=mkdtempSync(join(tmpdir(),'shadow-edition-migration-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const file=join(folder,'player.sqlite'), old=new DatabaseSync(file);
  const day='2026-12-05', stamp=day+'T12:00:00.000Z';
  try {
    const migrations=new URL('../server/migrations/',import.meta.url);
    old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at TEXT NOT NULL) STRICT');
    for (const name of readdirSync(migrations).filter(name=>parseInt(name,10)<=50).sort()) {
      old.exec(readFileSync(new URL(name,migrations),'utf8'));
      old.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(parseInt(name,10),name,stamp);
    }
    old.exec("INSERT INTO players VALUES ('owner','日报玩家','UTC')");
    const insert=old.prepare("INSERT INTO report_editions VALUES ('owner',?,?,?,?,?)");
    insert.run(day,'morning','旧早报',stamp,stamp);
    insert.run(day,'evening','旧晚报',stamp,null);
    old.prepare(`INSERT INTO report_push_devices(id,owner_id,account_revision,subscription,morning_sent_day,evening_sent_day)
      VALUES ('a','owner',0,'fixture',?,?),('b','owner',0,'fixture',?,NULL)`).run(day,day,day);
  } finally { old.close(); }
  for (let i=0;i<2;i++) {
    const db=openStore(file);
    try {
      const rows=db.prepare("SELECT edition,body,read_at FROM report_editions WHERE owner_id='owner' AND day=? ORDER BY edition").all(day);
      assert.deepEqual(rows.map(r=>[r.edition,r.body,r.read_at]),[['evening','旧晚报',null],['morning','旧早报',stamp]]);
      const sent=db.prepare("SELECT device_id,edition FROM report_edition_deliveries WHERE owner_id='owner' AND day=? AND delivered_at=? ORDER BY device_id,edition").all(day,day);
      assert.deepEqual(sent.map(r=>[r.device_id,r.edition]),[['a','evening'],['a','morning'],['b','morning']]);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    } finally { db.close(); }
  }
});

test('多份长日报与普通档案设置分别计量，后续仍能修改通知开关', t=>{
  const db=openStore(':memory:'); t.after(()=>db.close());
  const player={id:'long-editions'};
  ensurePlayer(db,player.id,{timezone:'Asia/Shanghai'});
  const reportEditions=Array.from({length:12},(_,i)=>({
    id:'edition-'+i,name:'报'.repeat(40),time:'08:00',prompt:'内容\n'.repeat(500),
  }));
  saveProfile(db,player,{preferences:{reportEditions:reportEditions.slice(0,3)}});
  const updated=saveProfile(db,player,{preferences:{notifications:false}});
  assert.equal(updated.preferences.notifications,false);
  assert.deepEqual(updated.preferences.reportEditions,reportEditions.slice(0,3));
  const full=saveProfile(db,player,{preferences:{reportEditions,lifeDirection:'方向'.repeat(250)}});
  assert.deepEqual(full.preferences.reportEditions,reportEditions);
  assert.throws(()=>saveProfile(db,player,{preferences:{reportEditions:[],extra:'字'.repeat(4000)}}),{status:400});
  assert.throws(()=>saveProfile(db,player,{preferences:{reportEditions:[...reportEditions,{...reportEditions[0],id:'extra'}]}}),{status:400});
});

test('多份自定义日报可在同一时间独立生成、推送和已读', async t=>{
  const db=openStore(':memory:'),key=randomBytes(32),zone='Asia/Shanghai',day='2026-12-05';
  const stamp=Date.parse(day+'T07:30:00+08:00');
  const reportEditions=[
    {id:'focus',name:'今日聚焦',time:'07:30',prompt:'写今日聚焦'},
    {id:'review',name:'行动回顾',time:'07:30',prompt:'写行动回顾'},
    {id:'notes',name:'阅读摘要',time:'07:30',prompt:'写阅读摘要'},
  ];
  const player={id:'multiple-edition-player',timezone:zone,preferences:{reportEditions}};
  ensurePlayer(db,player.id,{timezone:zone});saveProfile(db,player,{preferences:player.preferences});
  const {saveProvider}=await import('../server/model-providers.mjs');
  saveProvider(db,key,{name:'测试',baseURL:'https://example.test/v1',protocol:'chat',models:['edition-test'],apiKey:'fixture'});
  const prompts=[],push=[];
  t.mock.method(globalThis,'fetch',async(_url,options)=>{
    const payload=JSON.parse(options.body);
    const input=JSON.parse(payload.messages.find(m=>m.role==='user').content);
    prompts.push(input.prompt);
    return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:input.prompt+'正文'}}]});
  });
  const worker=reportDelivery({db,key,accountRevision:()=>0,send:async(_subscription,json)=>push.push(JSON.parse(json))});
  t.after(()=>{worker.close();db.close();});
  const ec=createECDH('prime256v1');ec.generateKeys();
  worker.subscribe(player.id,{endpoint:'https://fcm.googleapis.com/fcm/send/multiple-editions',
    keys:{p256dh:ec.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}});
  await worker.tick(stamp);
  const deadline=Date.now()+4000;
  while(db.prepare('SELECT count(*) AS n FROM report_editions WHERE owner_id=?').get(player.id).n<3 && Date.now()<deadline)
    await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(db.prepare('SELECT count(*) AS n FROM report_editions WHERE owner_id=?').get(player.id).n,3);
  assert.deepEqual([...prompts].sort(),reportEditions.map(item=>item.prompt).sort());
  const full=worker.current(player,stamp);
  assert.deepEqual(full.editions.map(item=>item.name),['今日聚焦','行动回顾','阅读摘要']);
  assert.ok(full.editions.every(item=>item.body));
  await worker.tick(stamp);
  assert.deepEqual(push.map(item=>item.edition).sort(),['focus','notes','review']);
  assert.equal(db.prepare('SELECT count(*) AS n FROM report_edition_deliveries WHERE delivered_at IS NOT NULL').get().n,3);

  readReport(db,player.id,day,['focus']);
  assert.ok(worker.current(player,stamp,undefined,'focus').message.readAt);
  assert.equal(worker.current(player,stamp,undefined,'review').message.readAt,null);
  assert.equal(worker.current(player,stamp,undefined,'notes').message.readAt,null);
  assert.equal(worker.current(player,stamp,undefined,'focus').message.title,'今日聚焦');
  await worker.tick(stamp+60000);
  assert.equal(push.length,3);
  readReport(db,player.id,day,['review']);
  assert.equal(worker.current(player,stamp,undefined,'notes').message.readAt,null);
  await worker.tick(stamp+120000);
  assert.equal(push.length,3);
});
