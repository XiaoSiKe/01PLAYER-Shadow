import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { command, ensurePlayer, openStore } from '../server/db.mjs';
import { taskDay, taskPage, taskSave, taskSummary, taskTimeline } from '../server/planning.mjs';
import { acceptProposal, dismissProposal, shadowTurn } from '../server/shadow.mjs';
import { taskIntakeTool } from '../server/shadow-task-batch.mjs';
import { modelService, saveProvider } from '../server/model-providers.mjs';
import { shadowProvider } from './shadow-provider.fixture.mjs';
import { taskIntake } from '../shared/task-intake.js';
import { explicitTaskWrite } from '../shared/shadow-task.js';

const day = '2026-11-30';
const text = '帮我整理待办：明天有空再买纸；明天必须交报告；整理资料。';

test('分清原话中的轻重和日期，保留不确定项及逐字出处', async () => {
  assert.deepEqual(taskIntake(text.replace('待办','计划'), day), taskIntake(text, day));
  assert.equal(taskIntake('翻一下踏勘笔记，帮我选一件事，加到今天待办。', day), null);
  const spoken = taskIntake('明早先交稿，顺手取快递，周五前准备答辩', day);
  assert.deepEqual(spoken.items.map(i => [i.priority, i.dueDate]), [[0,'2026-12-01'],[1,null],[1,'2026-12-04']]);
  const {items} = taskIntake(text, day);
  assert.deepEqual(items.map(({title,dueDate,priority}) => [title,dueDate,priority]),
    [['买纸','2026-12-01',1],['交报告','2026-12-01',0],['整理资料',null,1]]);
  assert.equal(explicitTaskWrite('新建待办：今天必须交图；有空再买纸','local'), false);
  assert.match(taskIntake('帮我整理待办：如果有空去跑步；明天买书', day).message, /条件/);
  for (const warning of ['明天不买纸；交报告','别发给老师；交报告','可能要交报告；有空买纸','还没决定要不要面试；买书']) {
    const draft = taskIntake('帮我整理待办：' + warning, day);
    assert.ok(draft.message, warning);
    assert.equal(draft.items, undefined);
  }
  assert.equal(taskIntake('帮我整理待办：交报告；买书，先不要直接保存。',day).items.length, 2);
  const annotated = '帮我整理待办：明天交答卷, 这个最急；之后买笔，不着急';
  assert.ok(taskIntake(annotated,day).items.every(item => annotated.includes(item.source)));
  const call = {signal:new AbortController().signal};
  let proposed;
  const tool = taskIntakeTool(text, batch => { proposed = batch; }, items);
  const picks = items.map(item => ({...item, dueDate:item.dueDate || '', priority:0, reason:'后续准备需要这份资料'}));
  await tool.execute({items:picks},call);
  assert.deepEqual(proposed.map(item => item.priority), [1,0,0], '模型只能补充原文未定的优先级');
  await assert.rejects(tool.execute({items:picks.map(item => ({...item,source:'别的对话'}))},call));
});

test('发送只存草稿；取消、越权、半途失败、跨端重复确认和冲突均不产生额外任务', async t => {
  const db=openStore(':memory:');
  t.after(()=>db.close());
  const owner='player', other='other', zone='UTC';
  for (const id of [owner,other]) ensurePlayer(db,id,{timezone:zone});
  const send=async(scopes)=> (await shadowTurn({db,key:Buffer.alloc(32),user:{id:owner},zone,reqKey:randomUUID(),
    signal:new AbortController().signal,ensureProfile(){},authorize(){},
    body:{conversationId:randomUUID(),after:0,text,mode:'local',scopes,allowWrite:true}})).turn;
  assert.equal((await send([])).attachments.taskBatch,undefined);
  const dismissed=await send(['agenda']);
  dismissProposal(db,owner,dismissed);
  assert.throws(()=>acceptProposal(db,owner,dismissed.seq,dismissed.conversationId),{status:409});
  const turn=await send(['agenda']);
  const rows=()=>db.prepare('SELECT title,priority FROM tasks ORDER BY priority').all().map(row=>[row.title,row.priority]);
  assert.deepEqual(rows(),[]);
  const items=turn.attachments.taskBatch.items.slice(0,2).map(({title,dueDate,priority},index)=>({title,dueDate,priority,index}));
  const body={seq:turn.seq,conversationId:turn.conversationId,items};
  const accept=(id,key,b)=>command(db,id,key,{route:'shadow/accept',body:b},
    ()=>acceptProposal(db,id,b.seq,b.conversationId,b));
  assert.throws(()=>accept(other,randomUUID(),body),{status:404});
  db.exec("CREATE TRIGGER reject_report BEFORE INSERT ON tasks WHEN NEW.title='交报告' BEGIN SELECT RAISE(ABORT,'故障注入'); END");
  const requestKey=randomUUID();
  assert.throws(()=>accept(owner,requestKey,body),/故障注入/);
  assert.deepEqual(rows(),[]);
  db.exec('DROP TRIGGER reject_report');
  assert.equal(accept(owner,requestKey,body).count,2);
  assert.equal(accept(owner,requestKey,body).replayed,true);
  assert.equal(accept(owner,randomUUID(),body).count,2);
  assert.throws(()=>accept(owner,randomUUID(),{...body,items:items.slice(1)}),{status:409});
  assert.deepEqual(rows(),[['交报告',0],['买纸',1]]);
});

test('首页、分组、时间线和单日游标均按相同优先级读取开放任务', t => {
  const db=openStore(':memory:');t.after(()=>db.close());
  const owner='a', clock={zone:'UTC',stamp:Date.parse(day+'T12:00:00Z')};
  ensurePlayer(db,owner,{timezone:clock.zone});
  for(let i=0;i<44;i++) taskSave(db,owner,{title:'待办 '+i,priority:i%3,dueDate:day});
  const expected = db.prepare('SELECT id FROM tasks ORDER BY priority,created_at,id').all().map(row=>row.id);
  const ids=rows=>rows.map(row=>row.id);
  assert.deepEqual(ids(taskSummary(db,owner,day,'UTC').preview),expected.slice(0,2));
  assert.deepEqual(ids(taskTimeline(db,owner,{start:day},clock).days[0].items),expected.slice(0,2));
  for (const load of [
    cursor=>taskPage(db,owner,{view:'today',group:'today',cursor},clock).groups[0],
    cursor=>taskDay(db,owner,{date:day,cursor},clock),
  ]) {
    const records=[];let cursor;
    do {
      const page=load(cursor);records.push(...ids(page.items));cursor=page.nextCursor;
    } while(cursor);
    assert.deepEqual(records,expected);
  }
  assert.throws(()=>taskSave(db,owner,{title:'无效',priority:-1}),{status:400});
});


test('模型可将未分句的多项口述拆成有原文依据的草稿，规划器只收到原话和拟稿工具', async t => {
  const db=openStore(':memory:'), key=Buffer.alloc(32);
  t.after(()=>db.close());
  const owner='player', fixture=await shadowProvider(t);
  ensurePlayer(db,owner,{timezone:'UTC'});
  saveProvider(db,key,{name:'测试模型',protocol:'chat',baseURL:fixture.url+'/v1',
    apiKey:'fixture-shadow-token',models:['shadow-fixture']});
  const text='帮我列两条待办：先查出图尺寸再去打印';
  const result=await shadowTurn({db,key,user:{id:owner},zone:'UTC',reqKey:randomUUID(),authorize(){},ensureProfile(){},
    signal:AbortSignal.timeout(10000),body:{conversationId:randomUUID(),after:0,text,scopes:['agenda'],
      mode:'model',providerRevision:modelService(db,key).revision}});
  assert.deepEqual(result.turn.attachments.taskBatch.items.map(item=>[item.title,item.priority]),[['查出图尺寸',0],['去打印',1]]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n,0);
  assert.ok(fixture.requests.every(({body})=>body.tools.every(tool=>tool.function.name==='prepare_task_list')));
});
