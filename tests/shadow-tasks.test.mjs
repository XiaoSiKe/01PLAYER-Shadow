import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { explicitTaskWrite, parseTaskCommand } from '../shared/shadow-task.js';
import { taskDueDate } from '../shared/task-date.js';
import { ensurePlayer, openStore } from '../server/db.mjs';
import { domainAction } from '../server/domains.mjs';
import { adjacentDay, localDay } from '../server/domain-common.mjs';
import { acceptProposal, dismissProposal, shadowTurn } from '../server/shadow.mjs';
import { shadowTools, taskRow } from '../server/shadow-tools.mjs';

function player(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  const user = { id: 'test-player' }, zone = 'UTC';
  ensurePlayer(db, user.id, { timezone: zone });
  const save = (action, body) => domainAction(db, user.id, action, body);
  const task = id => ({ ...taskRow(db, user.id, id) });
  const send = async (after, text, options = {}, reqKey = randomUUID()) => (await shadowTurn({
    db, user, zone, reqKey, key: Buffer.alloc(32), signal: new AbortController().signal,
    authorize() {}, ensureProfile() {},
    body: { text, after, scopes: ['agenda'], mode: 'local', displayZone: zone, displayDay: localDay(new Date(), zone), allowWrite: true, ...options },
  })).turn;
  function accept(turn) {
    assert.equal(turn.attachments.task, undefined);
    assert.ok(turn.attachments.proposal);
    return task(acceptProposal(db, user.id, turn.seq, turn.conversationId).id);
  }
  return { db, user, zone, save, task, send, accept };
}

test('直接命令按指令中的日期新建待办，复合表达和改期请求需要确认', async t => {
  const { send, task, zone } = player(t);
  const today = localDay(new Date(), zone);
  const inputs = [
    ['新建今天待办：准备明天答辩', '准备明天答辩', today],
    ['把打印图纸加到今天待办', '打印图纸', today],
    ['请帮我把整理后天用的草图放入明天的待办。', '整理后天用的草图', adjacentDay(today, 1)],
    ['帮我建个待办读完第三章', '读完第三章', today],
    ['帮我记一下明天要交材料', '交材料', adjacentDay(today, 1)],
    ['明天要还书，帮我记一下', '还书', adjacentDay(today, 1)],
  ];
  for (const [seq, [text, title, dueDate]] of inputs.entries()) {
    assert.equal(explicitTaskWrite(text, 'local'), true);
    const row = task((await send(seq, text)).attachments.task.id);
    assert.equal(row.title, title);
    assert.equal(row.dueDate, dueDate);
  }
  const compound = '翻一下踏勘笔记，帮我选一件事，加到今天待办。';
  assert.equal(explicitTaskWrite(compound, 'local'), false);
  assert.equal(explicitTaskWrite(compound, 'model'), false);
  assert.equal(explicitTaskWrite('改到明天', 'model'), false);
  assert.equal(explicitTaskWrite('不要把打印图纸加到今天待办', 'model'), false);
  assert.equal(parseTaskCommand('如果把打印图纸加到今天待办呢'), null);
});

test('新会话直接新建须核对已显示的日期与时区，语境变化时先确认', async t => {
  const { db, send, accept, zone } = player(t);
  const today = localDay(Date.now(), zone);
  let committed = 0;
  for (const display of [
    { displayDay: undefined, displayZone: undefined },
    { displayDay: adjacentDay(today, -1), displayZone: zone },
    { displayDay: today, displayZone: 'Asia/Tokyo' },
  ]) {
    const turn = await send(0, '新建待办：核对图纸', { ...display, conversationId: randomUUID() });
    assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n, committed);
    assert.equal(turn.attachments.proposal.dueDate, today);
    assert.equal(accept(turn).dueDate, today);
    committed++;
  }
});

test('单项口述待办直接保存，保留日期与钟点；复合要求和只拟草稿不直接写入', async t => {
  const { db, send, task, accept, zone } = player(t);
  const tomorrow = adjacentDay(localDay(Date.now(), zone), 1);
  const text = '帮我记个待办，明天下午三点前把方案发给小林。';
  const voiceSource = { sessionId:randomUUID(), model:'X-ASR-160ms-punct-int8-2026-06-05/sherpa-onnx-2.0.3', span:{start:0,end:text.length} };
  for (const input of [text, text.replace(/[，。]/gu,''), text.replace('明天下午','明天，下午')]) {
    assert.equal(explicitTaskWrite(input,'local'),true,input);
    assert.equal(explicitTaskWrite(input,'model'),true,input);
    assert.equal(parseTaskCommand(input).title,'下午三点前把方案发给小林');
  }
  const key = randomUUID();
  const body = { conversationId:randomUUID(), voiceSource };
  const first = await send(0,text,body,key);
  assert.deepEqual(await send(0,text,body,key),first);
  assert.deepEqual(first.attachments.voiceSource,voiceSource);
  const row = task(first.attachments.task.id);
  assert.deepEqual([row.title,row.dueDate], ['下午三点前把方案发给小林',tomorrow]);
  assert.match(first.answer,/不会触发定时提醒/);
  for (const input of ['帮我记个待办，明天下午三点提醒我交材料',
    '帮我记个待办，明天交材料然后去买纸', '先别帮我记个待办，明天交材料',
    '帮我记个待办，明天或者后天交材料', '帮我记个待办，周五交材料', '帮我记个待办，明天交材料；后天去买纸']) {
    assert.equal(explicitTaskWrite(input,'model'),false,input);
    const turn = await send(0,input,{conversationId:randomUUID(),allowWrite:true});
    assert.equal(turn.attachments.task,undefined,input);
    if (/或者|周五/u.test(input)) assert.equal(turn.attachments.proposal.dueDate,null);
    if (input.includes('；')) assert.equal(turn.attachments.taskBatch.items.length,2);
  }
  for (const options of [{allowWrite:false},{displayZone:'Asia/Tokyo'}]) {
    const turn = await send(0,text,{conversationId:randomUUID(),...options});
    assert.equal(turn.attachments.task,undefined);
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n,1);
  const reminder = '明天记得交材料';
  assert.equal(explicitTaskWrite(reminder, 'model'), true);
  const saved = await send(0,reminder,{conversationId:randomUUID(),scopes:[]});
  assert.equal(saved.attachments.task.title,'交材料');
  assert.equal(saved.attachments.task.dueDate,tomorrow);
  assert.equal(saved.attachments.proposal,undefined);
  const draft = await send(0,reminder,{conversationId:randomUUID(),allowWrite:false});
  assert.equal(accept(draft).dueDate,tomorrow);
});

test('口述的完整日、下周工作日和否定以同一日期规则显示和落库', async t => {
  const { send, db, zone } = player(t);
  for (const [today, word, expected] of [
    ['2026-11-30','下周五','2026-12-11'], ['2027-01-03','下周五','2027-01-08'],
    ['2026-12-27','下周五','2027-01-01'], ['2026-12-28','下星期一','2027-01-04'],
    ['2028-02-28','2028年2月29日','2028-02-29'], ['2026-12-28','2026-12-04','2026-12-04'],
    ['9999-12-31','下周五',null],
  ]) {
    const input = `帮我记个待办，${word}交材料`;
    const cmd = parseTaskCommand(input);
    assert.equal(cmd.spokenEntry,true);
    assert.equal(cmd.title,'交材料');
    assert.equal(taskDueDate(cmd,today),expected, word + ' ' + today);
  }
  const today = localDay(Date.now(), zone);
  for (const word of ['2026年12月4日','2026-12-04','下周五']) {
    const text = `帮我记一条待办${word}交材料`;
    const cmd = parseTaskCommand(text);
    assert.equal(explicitTaskWrite(text,'model'),true);
    const {task} = (await send(0,text,{conversationId:randomUUID()})).attachments;
    assert.deepEqual([task.title,task.dueDate],['交材料',taskDueDate(cmd,today)]);
  }
  for (const word of ['周五','明天或后天','下周五或者下周二','2027-02-29','2026年13月4日','2026-12-32','10000-01-01']) {
    const text = `帮我记个待办，${word}交材料`;
    assert.equal(explicitTaskWrite(text,'model'),false,text);
    assert.equal(taskDueDate(parseTaskCommand(text),today),null);
    assert.equal((await send(0,text,{conversationId:randomUUID()})).attachments.task,undefined);
  }
  for (const tail of ['请勿保存','不要记了','取消','其实不打算交了']) {
    const text = '帮我记个待办，下周五交材料'+tail;
    assert.equal(explicitTaskWrite(text,'local'),false,text);
    assert.equal((await send(0,text,{conversationId:randomUUID()})).attachments.task,undefined);
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n,3);
  const prior = db.prepare('SELECT id,due_date FROM tasks ORDER BY created_at,id LIMIT 1').get();
  const move = await send(0,'把交材料改到2028年2月29日',{conversationId:randomUUID(),taskId:prior.id});
  assert.equal(move.attachments.proposal.dueDate,'2028-02-29');
  assert.equal(db.prepare('SELECT due_date FROM tasks WHERE id=?').get(prior.id).due_date,prior.due_date);
  assert.equal(taskDueDate(parseTaskCommand('改到下周五'),'2026-12-27'),'2027-01-01');
  assert.equal(parseTaskCommand('改到2027-02-29'),null);
  assert.equal(parseTaskCommand('明天记得交资料').spokenEntry,true);
  assert.equal(explicitTaskWrite('帮我记个代办，明天还书','model'),true);
  assert.equal(parseTaskCommand('帮我记个代办业务的表格'),null);
  assert.equal(parseTaskCommand('明天记得做什么'),null);
});

test('历史选中的待办按当前版本改期，重复提交不多写，权限缩小时不回退到其他待办', async t => {
  const { send, task, save, accept } = player(t);
  const a = (await send(0, '新建今天待办：甲', { scopes: ['agenda', 'knowledge'] })).attachments.task;
  const b = (await send(1, '新建今天待办：乙')).attachments.task;
  save('task.save', { id: a.id, expectedUpdatedAt: a.updatedAt, title: '手机改过的甲' });
  const restricted = await send(2, '改到明天', { referenceSeq: 1 });
  assert.equal(restricted.attachments.task, undefined);
  assert.doesNotMatch(restricted.answer, /手机改过的甲/);
  const options = { scopes: ['agenda', 'knowledge'], referenceSeq: 1 };
  const key = randomUUID();
  const changed = await send(3, '改到明天', options, key);
  assert.equal(task(a.id).dueDate, a.dueDate);
  assert.deepEqual(await send(3, '改到明天', options, key), changed);
  const confirmed = accept(changed);
  assert.equal(confirmed.id, a.id);
  assert.equal(task(a.id).title, '手机改过的甲');
  assert.equal(task(a.id).dueDate, adjacentDay(a.dueDate, 1));
  assert.deepEqual(task(b.id), b);
  assert.deepEqual(accept(changed), confirmed);
  const off = await send(4, '改到后天', { ...options, useHistory: false });
  assert.equal(off.attachments.task, undefined);
  const empty = await send(5, '改到后天', { ...options, referenceSeq: 3 });
  assert.equal(empty.attachments.task, undefined);
  assert.deepEqual(task(a.id), confirmed);
});

test('改期工具绑定玩家所指的待办，确认草稿时保留并发修改保护', async t => {
  const { db, user, zone, send, task, save, accept } = player(t);
  const a = (await send(0, '新建待办：甲')).attachments.task;
  const b = (await send(1, '新建待办：乙')).attachments.task;
  const kit = shadowTools({ db, owner: user.id, zone, scopes: ['agenda'], previousTask: a,
    referenceSelected: true, taskCommand: parseTaskCommand('改到明天'), check() {} });
  kit.agenda();
  const prepare = kit.tools.find(tool => tool.name === 'prepare_task');
  await prepare.execute({ id: b.id, title: '乙', dueDate: '2099-12-31' }, { signal: new AbortController().signal });
  assert.equal(kit.draft.id, a.id);
  assert.equal(kit.draft.title, '甲');
  assert.equal(kit.draft.dueDate, adjacentDay(a.dueDate, 1));
  const proposal = await send(2, '改到明天', { referenceSeq: 1, allowWrite: false });
  const goal = save('goal.save', { title: '课程项目' });
  save('task.save', { id: a.id, expectedUpdatedAt: a.updatedAt, goalId: goal.id });
  assert.throws(() => acceptProposal(db, user.id, proposal.seq), { status: 409 });
  assert.equal(task(a.id).dueDate, a.dueDate);
  const changed = await send(3, '改到明天', { referenceSeq: 1 });
  assert.equal(accept(changed).goalId, goal.id);
  save('task.save', { id: a.id, expectedUpdatedAt: task(a.id).updatedAt, dueDate: null, goalId: null });
  assert.equal(task(a.id).goalId, null);
  assert.equal(task(a.id).dueDate, null);
  assert.deepEqual(task(b.id), b);
});

test('同名待办仅用本人明确引用，取消改期和确认完成不混写', async t=>{
  const {db,user,send,save,task}=player(t);
  const title='画首层平面';
  const a=save('task.save',{title,dueDate:'2026-12-06'}), b=save('task.save',{title});
  ensurePlayer(db,'other',{timezone:'UTC'});
  const other=domainAction(db,'other','task.save',{title});
  const pick=await send(0,'把画首层平面改到明天');
  assert.deepEqual(new Set(pick.attachments.taskCandidates.map(r=>r.id)),new Set([a.id,b.id]));
  assert.equal(pick.attachments.proposal,undefined);
  await assert.rejects(send(1,'把画首层平面改到明天',{taskId:other.id}),{status:404});
  await assert.rejects(send(1,'刚才那项完成了',{taskId:a.id,scopes:[]}),{status:403});
  const first=await send(1,'把画首层平面改到明天',{taskId:a.id});
  assert.equal(first.attachments.proposal.id,a.id);
  dismissProposal(db,user.id,{seq:first.seq,conversationId:first.conversationId});
  assert.throws(()=>acceptProposal(db,user.id,first.seq,first.conversationId),{status:409});
  assert.equal(task(a.id).dueDate,'2026-12-06');
  const second=await send(2,'刚才那项完成了',{taskId:b.id});
  assert.equal(second.attachments.taskAction,'complete');
  assert.equal(task(b.id).status,'open');
  acceptProposal(db,user.id,second.seq,second.conversationId);
  assert.equal(task(b.id).status,'done');
  assert.equal(task(a.id).status,'open');
});

test('同一句中的第二个操作会使首项进入待确认',async t=>{
  const {send,db}=player(t);
  const input='新建今天待办：打印图纸，然后把送审材料改到明天';
  assert.equal(explicitTaskWrite(input,'model'),false);
  const turn=await send(0,input);
  assert.equal(turn.attachments.proposal.title,'打印图纸');
  assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n,0);
});

test('私人飞书摘录随草稿发送时，不会被拼入外部检索或直接写成待办', async t => {
  const {db,send}=player(t);
  await assert.rejects(send(0,'微软文档：参考词\n飞书参考资料 · 工作区 / 讨论\n引用原文：合成文本'),{status:400});
  await assert.rejects(send(0,'微软文档：已手工改过标题的草稿',{feishuExcerpt:true}),{status:400});
  await assert.rejects(send(0,'联网搜索：私人草稿',{feishuExcerpt:true}),{status:409,reason:'model_required'});
  await assert.rejects(send(0,'新建今天待办：未经确认的引文',{feishuExcerpt:true,allowWrite:true}),{status:409,reason:'model_required'});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n,0);
});
