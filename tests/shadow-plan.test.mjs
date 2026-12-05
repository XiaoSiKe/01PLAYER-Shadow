import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openStore, ensurePlayer} from '../server/db.mjs';
import {domainAction} from '../server/domains.mjs';
import {saveProvider, modelService} from '../server/model-providers.mjs';
import {shadowProvider} from './shadow-provider.fixture.mjs';
import {acceptProposal, changePlanSource, shadowTurn} from '../server/shadow.mjs';
import {shadowHistory} from '../server/shadow-conversations.mjs';
import {explicitTaskWrite, tentativeTask} from '../shared/shadow-task.js';

const prompt = '看看我明天的课表，找段时间画动线图，帮我拟一条明天到期的待办';
const spokenPrompt = '明天的课表帮我看一下，我要画一层动线图。请拟一条待办，先不要直接保存。';
async function verifyPlan(t, fixture) {
  const db = openStore(':memory:'), key = Buffer.alloc(32);
  t.after(() => db.close());
  const owner = 'schedule-player', zone = 'UTC';
  ensurePlayer(db,owner,{timezone:zone});
  const provider = fixture
    ? {baseURL:fixture.url+'/v1',apiKey:'fixture-shadow-token',models:['shadow-fixture']}
    : {baseURL:'http://127.0.0.1:4189/v1',models:['shadow-qwen3-4b']};
  saveProvider(db,key,{name:'验收', protocol:'chat', ...provider});
  const send = (text, scopes=['agenda']) => shadowTurn({db,key,user:{id:owner},zone,reqKey:randomUUID(),
    body:{text, scopes, mode:'model', providerRevision:modelService(db,key).revision, after:0, conversationId:randomUUID()},
    authorize(){}, ensureProfile(){}, signal:AbortSignal.timeout(fixture ? 10_000 : 125_000)});
  assert.ok(!(await send(prompt,[])).turn.attachments.proposal);
  assert.ok(!(await send('明天也许去跑步，先别给我建待办')).turn.attachments.proposal);
  assert.equal(db.prepare('SELECT count(*) AS n FROM activities').get().n,0);
  const reviewed = fixture ? prompt + '，先不要直接保存。' : spokenPrompt;
  const first = (await send(reviewed)).turn;
  const plan = first.attachments.schedule;
  assert.equal(plan.slot,'09:00–09:30');
  assert.deepEqual(plan.runs.map(r=>r.role), ['schedule','planning']);
  assert.equal(new Set([plan.runId,...plan.runs.map(r=>r.id)]).size,3);
  assert.ok(plan.runs.every(r=>r.parentId === plan.runId));
  const day = first.attachments.proposal.dueDate;
  domainAction(db,owner,'course.save',{title:'仅日程可见的课',startsAt:day+'T09:00:00Z',endsAt:day+'T10:00:00Z'});
  assert.throws(()=>acceptProposal(db,owner,first.seq,first.conversationId),{status:409});
  const second = (await send(reviewed)).turn;
  assert.equal(second.attachments.schedule.slot,'10:00–10:30');
  assert.match(second.attachments.schedule.evidence.join(''),/仅日程可见的课/);
  if (fixture) {
    const planning = fixture.requests.filter(r=>JSON.stringify(r.body.tools).includes('propose_task'));
    assert.ok(planning.length >= 2);
    assert.doesNotMatch(JSON.stringify(planning),/仅日程可见的课|看看我明天/);
  } else {
    for (const turn of [first,second]) {
      assert.equal(turn.attachments.proposal.title,'画一层动线图');
      t.diagnostic(JSON.stringify({proposal:turn.attachments.proposal,schedule:turn.attachments.schedule}));
    }
  }
  const count = () => db.prepare('SELECT count(*) AS n FROM tasks').get().n;
  assert.equal(count(),0);
  const edits = {title:'画一层动线图',dueDate:day};
  const task = acceptProposal(db,owner,second.seq,second.conversationId,edits);
  assert.deepEqual(acceptProposal(db,owner,second.seq,second.conversationId,edits),{...task,alreadyAccepted:true});
  assert.throws(()=>acceptProposal(db,owner,second.seq,second.conversationId,{...edits,title:'另一个修改'}),{status:409});
  assert.throws(()=>acceptProposal(db,owner,second.seq,second.conversationId),{status:409});
  assert.equal(count(),1);
  assert.equal(shadowHistory(db,owner,null,second.conversationId).turns[0].attachments.task.id,task.id);
  const update = {seq:second.seq,conversationId:second.conversationId};
  changePlanSource(db,owner,{...update,version:1,text:'更正后的任务原文'});
  assert.equal(shadowHistory(db,owner,null,second.conversationId).turns[0].prompt,'更正后的任务原文');
  assert.throws(()=>changePlanSource(db,owner,{...update,version:1,revoke:true}),{status:409});
  changePlanSource(db,owner,{...update,version:2,revoke:true});
  assert.equal(shadowHistory(db,owner,null,second.conversationId).turns[0].prompt,'');
  assert.throws(()=>acceptProposal(db,owner,second.seq,second.conversationId,edits),{status:403});
  assert.equal(count(),1);
}

test('真实 DSH 运行按角色隔离；课表变更使旧提案失效，原文更正和撤权跨读取生效',
  async t => verifyPlan(t, await shadowProvider(t)));

if (process.env.SHADOW_TEST_LOCAL_QWEN === '1') {
  test('本机 Qwen 查两次课表并确认一条待办', {timeout:265_000}, t => verifyPlan(t));
}

test('请求课表计划草稿时可以单独否定保存，仍保留其他否定与不确定条件', () => {
  const request = spokenPrompt;
  assert.equal(tentativeTask(request), false);
  assert.equal(tentativeTask(request.replaceAll(/[。，]/gu,'')), false);
  assert.equal(explicitTaskWrite(request,'model'), false);
  for (const text of [
    '看看明天的课表，先不要给我拟待办。',
    '如果明天有空，帮我看课表并拟一条待办，先别保存。',
    '明天也许去跑步，看看课表，拟一条待办，先不要保存。',
    '看看明天课表，拟一条待办，先别保存，也别帮我建待办。',
  ]) assert.equal(tentativeTask(text),true,text);
});
