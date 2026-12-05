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
import { interpretPlanTool } from '../server/shadow-plan-dialogue.mjs';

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

test('个人安排直接生成真实计划回执，只有明确钟点才排入小时视图', async t => {
  const { db, send, task, zone } = player(t);
  const today = localDay(Date.now(),zone);
  for (const text of ['帮我把明晚七点半开会加到计划里','明天晚上七点半开会，帮我记一下','创建一个日程：明晚七点半开会']) {
    const intent = parseTaskCommand(text);
    assert.deepEqual([intent.title,intent.plannedTime,taskDueDate(intent,today)],['会议','19:30',adjacentDay(today,1)]);
  }
  for (const [text,title,time] of [
    ['我晚上七点半有个会','会议','19:30'],
    ['我今天下午有个会','下午 会议',null],
    ['今天有一个会，今天晚上七点半','会议','19:30'],
    ['我今天下午三点十五分要和同事开会','和同事开会','15:15'],
    ['我今天要把方案发给小林','把方案发给小林',null],
  ]) {
    const opts = {conversationId:randomUUID(),scopes:[]};
    const key = randomUUID();
    assert.equal(explicitTaskWrite(text,'model'),true);
    const turn = await send(0,text,opts,key);
    assert.deepEqual(await send(0,text,opts,key),turn);
    const saved = task(turn.attachments.task.id);
    assert.deepEqual([saved.title,saved.dueDate,saved.plannedTime],[title,today,time]);
    assert.equal(turn.attachments.taskReceiptOnly,true);
    if (time === '19:30') {
      const repeated = await send(turn.seq,'我今天七点半有一个会啊，让你帮我弄到计划里', opts);
      assert.equal(repeated.attachments.alreadyPlanned,true);
      assert.equal(repeated.attachments.task.id,saved.id);
    }
  }
  for (const text of ['我今天要做什么？','今天下午有没有会','我今天下午可能有个会','他说我下午有个会','如果今天有会就早点走','我今天下午不开会','我昨晚七点半有个会','我今天要是有空就写方案']) {
    assert.equal(explicitTaskWrite(text,'model'),false,text);
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n,5);
  const identity = await send(0,'你是谁？',{conversationId:randomUUID(),scopes:[]});
  assert.match(identity.answer,/数字分身/);
  assert.match(identity.answer,/如影随形的主角式 AI/);
  assert.match(identity.answer,/你就是我，我就是你/);
});

test('口语按行动和对象生成标题，原话、时间和手工标题保留', async t => {
  const {send,save,task} = player(t);
  for (const [text,title,clock] of [
    ['呃，我今天呃晚上八点半要开个会','会议','20:30'],
    ['明天下午三点跟小林开个会，主要讨论项目预算','与小林讨论项目预算','15:00'],
    ['明晚八点半和设计组开个会讨论一下首页方案','和设计组讨论首页方案','20:30'],
    ['我明天下午三点要开个产品评审会','产品评审会','15:00'],
    ['明天下午三点把三份客户资料整理一下','整理三份客户资料','15:00'],
    ['我今天早上九点要给导师打个电话确认选题','致电导师确认选题','09:00'],
    ['帮我建个计划，开个会','会议',null],
  ]) {
    const turn = await send(0,text,{conversationId:randomUUID(),scopes:[]});
    assert.equal(turn.prompt,text);
    const saved = task(turn.attachments.task.id);
    assert.deepEqual([saved.title,saved.plannedTime],[title,clock]);
    assert.equal(turn.attachments.task.title,title);
  }
  assert.equal(task(save('task.save',{title:'开个会'}).id).title,'开个会');
  for (const text of ['呃，我今天呃晚上八点半不开会','呃，我今天晚上八点半要开个会吗？'])
    assert.equal(explicitTaskWrite(text,'model'),false);
});

test('模型可重组当前原话生成标题，确认选项沿用标题，未提及的目的地和票种不进入计划', async () => {
  const text = '呃，明天我要去深圳，然后帮我订个票';
  let result;
  const tool = interpretPlanTool(text,'2026-12-05',value=>{result=value;});
  const input = {activity:'订个票',day:'明天',times:[],decided:true};
  const call = {signal:AbortSignal.timeout(3000)};
  await tool.execute({...input,title:'预订去深圳的票'},call);
  assert.equal(result.question.title,'预订去深圳的票');
  assert.equal(result.question.options[0].title,result.question.title);
  assert.match(result.question.prompt,/预订去深圳的票/);
  await tool.execute({...input,title:'预订上海机票'},call);
  assert.equal(result.question.title,'订票');
  await assert.rejects(tool.execute({...input,activity:'深圳出差',title:'预订去深圳的票'},call),/逐字/);
});

test('早晚、日期和冲突在当前对话中澄清，明确选择与回执同事务写入', async t => {
  const {send,db,task,zone} = player(t);
  const opts = {conversationId:randomUUID(),scopes:[]};
  const question = await send(0,'明天七点开会',opts);
  assert.deepEqual(question.attachments.planQuestion.options.map(o=>o.label),['07:00','19:00']);
  assert.equal(question.attachments.task,undefined);
  const reply = {...opts,planReplyTo:question.seq};
  const key = randomUUID();
  const saved = await send(question.seq,'晚上',reply,key);
  assert.deepEqual(await send(question.seq,'晚上',reply,key),saved);
  assert.equal(task(saved.attachments.task.id).plannedTime,'19:00');
  await assert.rejects(send(saved.seq,'早上',reply),{status:409});
  const alternatives = await send(saved.seq,'明天或后天去还书',opts);
  const second = await send(alternatives.seq,'第二个',{...opts,planReplyTo:alternatives.seq});
  assert.equal(second.attachments.task.dueDate,adjacentDay(localDay(Date.now(),zone),2));
  const conflict = await send(second.seq,'明天晚上七点去健身',{...opts,scopes:['agenda']});
  assert.equal(conflict.attachments.task,undefined);
  assert.equal(conflict.attachments.planQuestion.conflict,true);
  const different = await send(conflict.seq,'晚上八点吧',{...opts,scopes:['agenda'],planReplyTo:conflict.seq});
  assert.equal(different.attachments.task.plannedTime,'20:00');
  assert.equal(different.attachments.task.dueDate,saved.attachments.task.dueDate);
  const another = await send(different.seq,'明天七点有个会',opts);
  const cancelled = await send(another.seq,'先不安排',{...opts,planReplyTo:another.seq});
  assert.equal(cancelled.attachments.task,undefined);
  assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n,3);
});

test('只有星期时先选具体日期，语音补日期保留原来的钟点', async t => {
  const {send,db} = player(t);
  const opts = {conversationId:randomUUID(),scopes:[]};
  const asked = await send(0,'周三下午三点开会',opts);
  const dates = asked.attachments.planQuestion.options;
  assert.equal(dates.length,2);
  assert.ok(dates.every(plan=>plan.plannedTime==='15:00'));
  assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n,0);
  const selected = await send(asked.seq,dates[1].dueDate,{...opts,planReplyTo:asked.seq});
  assert.deepEqual([selected.attachments.task.dueDate,selected.attachments.task.plannedTime],[dates[1].dueDate,'15:00']);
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

test('同一段对话补充课程时间，沿用早上和原编号，只更新一次', async t => {
  const {db,send,task}=player(t);
  const opts={conversationId:randomUUID(),scopes:[]};
  const first=await send(0,'呃，我今天早上要上语文课',opts);
  const key=randomUUID();
  const next=await send(first.seq,'嗯，语文课是在八点半',opts,key);
  assert.equal(next.attachments.task?.id,first.attachments.task.id);
  assert.equal(task(first.attachments.task.id).plannedTime,'08:30');
  assert.equal(next.attachments.taskAction,'time');
  assert.deepEqual(await send(first.seq,'嗯，语文课是在八点半',opts,key),next);
  assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n,1);
});

test('补时间的澄清绑定原计划，保留分钟且不覆盖其他设备的编辑', async t => {
  const {send,save,task,db}=player(t);
  const opts={conversationId:randomUUID(),scopes:[]};
  const first=await send(0,'我要上语文课',opts);
  const ask=await send(first.seq,'语文课是在八点半',opts);
  assert.deepEqual(ask.attachments.planQuestion.options.map(x=>x.plannedTime),['08:30','20:30']);
  const selected=await send(ask.seq,'上午',{...opts,planReplyTo:ask.seq});
  assert.equal(selected.attachments.task.id,first.attachments.task.id);
  assert.equal(selected.attachments.task.plannedTime,'08:30');
  const later=await send(selected.seq,'我明天早上要上数学课',opts);
  const unclear=await send(later.seq,'数学课是在八点举',opts);
  assert.equal(unclear.attachments.planQuestion.options.length,0);
  const row=task(later.attachments.task.id);
  save('task.save',{id:row.id,expectedUpdatedAt:row.updatedAt,title:'其他设备已修改'});
  await assert.rejects(send(unclear.seq,'八点半',{...opts,planReplyTo:unclear.seq}),{status:409});
  assert.equal(task(row.id).plannedTime,null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n,2);
});

test('隔轮按课名补时间、换语序重述和明确改时都沿用同一编号', async t=>{
  const {send,task,db}=player(t);
  const opts={conversationId:randomUUID(),scopes:[]};
  const first=await send(0,'我今天早上要上语文课',opts);
  const aside=await send(first.seq,'你是谁？',opts);
  const timed=await send(aside.seq,'八点半的那个语文课',opts);
  assert.equal(timed.attachments.task.id,first.attachments.task.id);
  const repeated=await send(timed.seq,'今天早上八点半上语文课',opts);
  assert.equal(repeated.attachments.alreadyPlanned,true);
  assert.equal(repeated.attachments.task.updatedAt,timed.attachments.task.updatedAt);
  const revised=await send(repeated.seq,'语文课改到上午九点半',opts);
  assert.equal(revised.attachments.task.id,first.attachments.task.id);
  assert.equal(task(first.attachments.task.id).plannedTime,'09:30');
  const tomorrow=await send(revised.seq,'我明天早上八点半要上语文课',opts);
  assert.notEqual(tomorrow.attachments.task.id,first.attachments.task.id);
  assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n,2);
});

test('对话按原编号确认删除，取消不改清单，重复确认仍可恢复', async t=>{
  const {send,db,user,save,task}=player(t);
  const opts={conversationId:randomUUID(),scopes:['agenda']};
  const first=await send(0,'我今天早上八点半要上语文课',opts);
  const id=first.attachments.task.id;
  const draft=await send(first.seq,'删除这条计划',opts);
  assert.equal(draft.attachments.taskAction,'delete');
  assert.equal(task(id).title,'上语文课');
  dismissProposal(db,user.id,{seq:draft.seq,conversationId:opts.conversationId});
  const ask=await send(draft.seq,'删除计划「上语文课」',opts);
  assert.equal(ask.attachments.proposal.id,id);
  const removed=acceptProposal(db,user.id,ask.seq,opts.conversationId);
  assert.equal(removed.id,id);
  assert.ok(acceptProposal(db,user.id,ask.seq,opts.conversationId).alreadyAccepted);
  assert.equal(db.prepare('SELECT count(*) AS n FROM active_tasks').get().n,0);
  save('task.restore',{id,expectedUpdatedAt:removed.updatedAt});
  assert.equal(task(id).plannedTime,'08:30');
});

test('Agent 提取的钟点在提交前绑定原回执，保留原日期和早晚', async()=>{
  const previous={id:'course',dueDate:'2026-12-07',title:'早上 上语文课',status:'open',updatedAt:'revision',plannedTime:null};
  let result;
  const tool=interpretPlanTool('说到语文课，开始时间其实是八点半','2026-12-06',x=>{result=x;},previous);
  await tool.execute({activity:'语文课',times:['八点半'],decided:true},{signal:AbortSignal.timeout(2000)});
  assert.equal(result.target.id,'course');
  assert.deepEqual([result.draft.dueDate,result.draft.plannedTime],['2026-12-07','08:30']);
});
