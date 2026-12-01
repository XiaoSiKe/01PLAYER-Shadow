import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ensurePlayer, openStore } from '../server/db.mjs';
import { healthAction } from '../server/health.mjs';
import { taskSave } from '../server/planning.mjs';
import { changePlanSource } from '../server/shadow.mjs';
import { saveConversationTurn } from '../server/shadow-conversations.mjs';
import { changeRhythm, purgeExpiredRhythm, rhythmExport, rhythmSettings, rhythmState } from '../server/rhythm.mjs';

const defaultNow = Date.parse('2026-11-28T21:15:00Z');
const voice = {sessionId:randomUUID(), model:'X-ASR-480ms-punct-int8-2026-06-05/sherpa-onnx-2.0.3'};
function fixture(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  for (const owner of ['a','b']) ensurePlayer(db,owner,{timezone:'UTC'});
  function save(extra = {}, owner = 'a') {
    const current = rhythmSettings(db,owner);
    return changeRhythm(db,owner,'settings',{...current, enabled:true,...extra, grants:{...current.grants,...extra.grants}});
  }
  function act(action, body, opts, owner = 'a') {
    return changeRhythm(db,owner,action,body,{stamp:defaultNow,...opts});
  }
  const state = (opts = {}, owner = 'a', zone = 'UTC') => rhythmState(db,owner,zone,{stamp:defaultNow,...opts});
  const log = (owner,kind,body) => healthAction(db,owner,'log',{title:'私密标题',notes:'私密笔记',kind,...body});
  function turn(owner, prompt, attachments, stamp = defaultNow - 5000) {
    const conversationId = randomUUID();
    const seq = saveConversationTurn(db,owner,conversationId,randomUUID(),{after:0,mode:'local'},prompt,'模型回复',attachments);
    db.prepare('UPDATE shadow_turns SET created_at=? WHERE owner_id=? AND seq=?').run(new Date(stamp).toISOString(),owner,seq);
    return {sourceKind:'turn',sourceId:seq,sourceVersion:1,conversationId};
  }
  return {db,save,act,state,log,turn};
}

test('默认关闭、逐项授权，无授权时不查询活动、待办或对话', t => {
  const {db,save,state} = fixture(t);
  assert.equal(state().plan,null);
  save();
  const queries = [];
  const read = {prepare(sql) { queries.push(sql); return db.prepare(sql); }};
  const plan = rhythmState(read,'a','UTC',{stamp:defaultNow}).plan;
  assert(!queries.some(sql => /activities|tasks\b|shadow_turns|shadow_jobs/.test(sql)));
  assert.equal(plan.wakeLocal,'2026-11-29T07:00');
  assert.equal(plan.bedLocal,'2026-11-28T23:00');
  assert.equal(plan.windDownLocal,'2026-11-28T22:30');
  save({grants:{sleep:true}});
  const reasons = state().plan.reasons;
  assert.match(reasons.find(x => x.kind === 'sleep').text,/没有可用/);
  assert(!reasons.some(x => x.kind === 'training' || x.kind === 'tasks'));
  assert.equal(rhythmSettings(db,'b').enabled,false);
  assert.throws(() => save({regionKey:'某地具体门牌'}),{status:400});
  assert.throws(() => save({wakeTime:'25:00'}),{status:400});
  assert.throws(() => save({sleepMinutes:0}),{status:400});
  assert.throws(() => save({version:0}),{status:409});
});

test('可核对的当日训练、待办和跨日睡眠分别调整收尾，业务源删除和完成后立即生效', t => {
  const {db,save,state,log} = fixture(t);
  save({grants:{sleep:true,training:true,tasks:true}});
  const source = log('a','workout',{startedAt:'2026-11-28T20:10:00Z',endedAt:'2026-11-28T21:00:00Z'});
  log('b','workout',{startedAt:'2026-11-28T20:20:00Z',endedAt:'2026-11-28T21:10:00Z'});
  log('a','workout',{startedAt:'2026-11-28T22:00:00Z',endedAt:'2026-11-28T22:30:00Z'});
  let plan = state().plan;
  assert.equal(plan.windDownMinutes,45);
  assert.match(plan.reasons.find(x => x.kind === 'training').text,/1 次.*50 分钟/);
  assert(!JSON.stringify(plan).includes('私密'));
  healthAction(db,'a','delete',{id:source.id,version:source.version});
  assert.equal(state().plan.windDownMinutes,30);
  for (let d = 26; d <= 27; d++) log('a','sleep',{
    startedAt:'2026-11-'+d+'T23:00:00Z',endedAt:'2026-11-'+(d+1)+'T05:00:00Z',
  });
  plan = state().plan;
  assert.equal(plan.windDownMinutes,45);
  assert.match(plan.reasons.find(x => x.kind === 'sleep').text,/两条跨日睡眠记录/);
  save({grants:{sleep:false}});
  const tasks = [1,2,3].map(i => taskSave(db,'a',{title:'私密待办'+i,dueDate:'2026-11-28'}));
  assert.equal(state().plan.windDownMinutes,45);
  assert.equal(state().plan.sleepMinutes,480);
  assert.equal(state().plan.bedAt,'2026-11-28T23:00:00.000Z');
  taskSave(db,'a',{...tasks[0],expectedUpdatedAt:tasks[0].updatedAt,status:'done'});
  assert.equal(state().plan.windDownMinutes,30);
  const training = log('a','run',{startedAt:'2026-11-28T20:50:00Z',endedAt:'2026-11-28T21:10:00Z',timezone:'Pacific/Auckland'});
  assert.equal(training.localDate,'2026-11-29');
  assert.equal(state().plan.windDownMinutes,45);
});

test('时钟前跳、重叠、小时时差按经过的分钟数留够时间，并指出经过的时段', t => {
  const {save,state} = fixture(t);
  save({wakeTime:'02:30'});
  let plan = state({stamp:Date.parse('2026-03-07T18:00:00Z')},'a','America/New_York').plan;
  assert.equal(plan.wakeLocal,'2026-03-08T03:30');
  assert.match(plan.cautions.join(' '),/跳时/);
  assert.equal(Date.parse(plan.wakeAt)-Date.parse(plan.bedAt), 480*60_000);
  save({wakeTime:'01:30'});
  plan = state({stamp:Date.parse('2026-10-31T23:50:00Z')},'a','America/New_York').plan;
  assert.equal(plan.wakeAt,'2026-11-01T05:30:00.000Z');
  assert.match(plan.cautions.join(' '),/回拨/);
  assert.match(plan.cautions.join(' '),/上床提示时间已过/);
  save({wakeTime:'07:00',sleepMinutes:510});
  plan = state({stamp:Date.parse('2026-11-27T20:00:00Z'),wake:'tomorrow'},'a','Asia/Kathmandu').plan;
  assert.equal(plan.wakeAt,'2026-11-29T01:15:00.000Z');
  assert.equal(plan.bedLocal,'2026-11-28T22:30');
});

test('同一次睡眠跨午夜保留晚间依据与今晨目标，到达起床时刻才滚入下一晚', t => {
  const {db,save,log,state,act,turn} = fixture(t);
  const zone = 'Asia/Shanghai', stamp = wall => Date.parse(wall + ':00+08:00');
  const plan = (wall,wake) => state({stamp:stamp(wall),wake},'a',zone).plan;
  const reason = (plan,kind) => plan.reasons.find(item => item.kind === kind).text;
  save({grants:{training:true,tasks:true,voice:true}});
  log('a','workout',{startedAt:'2026-11-30T20:00:00+08:00',endedAt:'2026-11-30T21:00:00+08:00'});
  taskSave(db,'a',{title:'当晚交图',dueDate:'2026-11-30'});
  taskSave(db,'a',{title:'起床后再做',dueDate:'2026-12-01'});
  const words = '今晚有压力', source = turn('a',words,{voiceSource:{...voice,span:{start:0,end:words.length}}},stamp('2026-11-30T22:00'));
  const candidate = act('observe',{...source,quote:words,kind:'stress'},{stamp:stamp('2026-11-30T22:10')});
  act('review',{...candidate,action:'confirm'},{stamp:stamp('2026-11-30T22:11')});

  const evening = plan('2026-11-30T23:59');
  const afterMidnight = plan('2026-12-01T00:01');
  assert.equal(evening.canPlanTomorrow,false);
  assert.equal(afterMidnight.canPlanTomorrow,true);
  for (const result of [evening,afterMidnight]) {
    assert.equal(result.date,'2026-12-01');
    assert.equal(result.wakeLocal,'2026-12-01T07:00');
    assert.equal(result.bedLocal,'2026-11-30T23:00');
    assert.equal(result.windDownMinutes,45);
    assert.match(reason(result,'voice'),/本人自述有压力/);
    assert.match(reason(result,'training'),/结束于预留上床时间前三小时内/);
    assert.match(reason(result,'tasks'),/2026-11-30 到期的待办剩 1 项，另有 0 项/);
  }
  assert.equal(evening.remainingMinutes,421);
  assert.equal(afterMidnight.remainingMinutes,419);
  const tomorrow = plan('2026-12-01T00:01','tomorrow');
  assert.equal(tomorrow.date,'2026-12-02');
  assert.equal(tomorrow.remainingMinutes,480);
  assert.equal(tomorrow.canPlanTomorrow,true);
  assert.equal(tomorrow.windDownMinutes,30);
  assert.doesNotMatch(reason(tomorrow,'voice'),/本人自述有压力/);
  assert.doesNotMatch(reason(tomorrow,'training'),/结束于预留上床时间前三小时内/);
  assert.match(reason(tomorrow,'tasks'),/2026-12-01 到期的待办剩 1 项，另有 1 项/);
  assert.equal(plan('2026-12-01T06:59').remainingMinutes,1);
  const morning = plan('2026-12-01T07:00');
  assert.equal(morning.canPlanTomorrow,false);
  assert.equal(morning.wakeAt,tomorrow.wakeAt);
  assert.equal(morning.remainingMinutes,480);
});

test('原话的选择、更正、本人确认、校对来源、撤回、导出与七天过期', t => {
  const {db,save,act,state,turn} = fixture(t);
  const source = turn('a','🏃 今晚有报告，我觉得压力大。',{voiceSource:{...voice,span:{start:3,end:'🏃 今晚有报告，我觉得压力大。'.length}},scheduleSource:{version:1}});
  const req = {...source,kind:'stress',quote:'我觉得压力大'};
  assert.throws(() => act('observe',req),{status:403});
  save({grants:{voice:true}});
  save({grants:{voice:true}},'b');
  assert.throws(() => act('observe',req,{},'b'),{status:404});
  assert.throws(() => act('observe',{...req,quote:'模型回复'}),{status:400});
  assert.throws(() => act('observe',{...req,sourceVersion:3}),{status:409});
  const obs = act('observe',req);
  assert.deepEqual(act('observe',req),obs);
  let row = state().observations[0];
  assert.equal(row.quote,req.quote);
  assert.equal(row.sourceId,source.sourceId);
  assert.equal(row.conversationId,source.conversationId);
  assert.equal(row.status,'candidate');
  assert.equal(state().plan.windDownMinutes,30);
  assert.throws(() => act('review',{...obs,action:'confirm'}, {},'b'),{status:404});
  const confirmed = act('review',{...obs,action:'confirm'});
  assert.equal(state().plan.windDownMinutes,45);
  assert(!JSON.stringify(state().plan).includes(req.quote));
  assert.equal(state({stamp:defaultNow+24*3600_000}).plan.windDownMinutes,30);
  const changed = act('review',{...confirmed,action:'correct',kind:'evening-task',quote:'今晚有报告'});
  assert.equal(state().observations[0].status,'candidate');
  assert.equal(state().plan.windDownMinutes,30);
  assert.throws(() => act('review',{...confirmed,action:'withdraw'}),{status:409});
  act('review',{...changed,action:'withdraw'});
  assert.deepEqual(rhythmExport(db,'a',0,defaultNow).observations,[]);
  act('observe',req);
  changePlanSource(db,'a',{seq:source.sourceId,conversationId:source.conversationId,version:1,text:'原文更正'});
  assert.deepEqual(state().observations,[]);
  const typed = turn('a','我觉得压力大',{});
  assert.throws(() => act('observe',{...req,...typed}),{status:404});
  const source2 = turn('a','我觉得压力大',{voiceSource:{...voice,span:{start:0,end:6}}});
  act('observe',{...req,...source2});
  row = state().observations[0];
  assert.equal(rhythmExport(db,'a',0,defaultNow).observations[0].quote,req.quote);
  purgeExpiredRhythm(db,Date.parse(row.expiresAt));
  assert.deepEqual(db.prepare('SELECT id FROM rhythm_observations').all(),[]);
  assert.throws(() => act('observe',{...req,...source2},{stamp:Date.parse(row.expiresAt)}),{status:410});
});

test('委托状态、语音授权及清除设置与原话分开管理', t => {
  const {db,save,state,act} = fixture(t);
  save({grants:{voice:true}});
  const at = new Date(defaultNow - 1000).toISOString();
  db.prepare(`INSERT INTO shadow_jobs(id,owner_id,state,source_text,source_at,zone,agenda_grant,account_revision,mode,stage,created_at,updated_at,voice_source)
    VALUES('j','a','ready','我今晚要训练',?,'UTC',1,2,'local','就绪',?,?,?)`).run(at,at,at,JSON.stringify({...voice,span:{start:1,end:6}}));
  const req = {sourceKind:'job',sourceId:'j',sourceVersion:1,quote:'今晚要训练',kind:'late-training'};
  assert.throws(() => act('observe',req),{status:404});
  act('observe',req,{accountRevision:2});
  assert.equal(state({accountRevision:2}).observations.length,1);
  assert.equal(state({accountRevision:3}).observations.length,0);
  act('observe',req,{accountRevision:2});
  db.prepare("UPDATE shadow_jobs SET state='cancelled' WHERE id='j'").run();
  assert.deepEqual(rhythmExport(db,'a',2,defaultNow).observations,[]);
  assert.throws(() => act('observe',req,{accountRevision:2}),{status:404});
  db.prepare("UPDATE shadow_jobs SET state='ready' WHERE id='j'").run();
  act('observe',req,{accountRevision:2});
  save({grants:{voice:false}});
  assert.equal(db.prepare('SELECT count(*) AS n FROM rhythm_observations').get().n,0);
  save({grants:{voice:true}});
  assert.deepEqual(state({accountRevision:2}).observations,[]);
  act('observe',req,{accountRevision:2});
  const prior = rhythmSettings(db,'a');
  act('clear',{version:prior.version});
  assert.deepEqual(rhythmExport(db,'a'),{settings:null,observations:[]});
  assert.equal(db.prepare("SELECT source_text FROM shadow_jobs WHERE id='j'").get().source_text,'我今晚要训练');
  save();
  assert.throws(() => act('settings',prior),{status:409});
});

test('相同短语在手打前缀与录音中重复时仅绑定录音；历史无范围与越界旧观察无法读出、确认或导出', t => {
  const {db,save,turn,act,state} = fixture(t);
  save({grants:{voice:true}});
  const prefix = '我有压力🏃\n', spoken = '我有压力，要收尾。', suffix = '飞书参考资料：别人要加班';
  const source = turn('a',prefix+spoken+suffix,{voiceSource:{...voice,span:{start:prefix.length,end:prefix.length+spoken.length}}});
  const req = {...source,quote:'我有压力',kind:'stress'};
  for (const quote of ['别人要加班','收尾。飞书','压力🏃']) assert.throws(() => act('observe',{...req,quote}),{status:400});
  const row = act('observe',req);
  assert.equal(db.prepare('SELECT quote_start FROM rhythm_observations WHERE id=?').get(row.id).quote_start,[...prefix].length);
  assert.throws(() => act('review',{...row,action:'correct',quote:'别人要加班'}),{status:400});
  db.prepare('UPDATE rhythm_observations SET quote_start=0 WHERE id=?').run(row.id);
  assert.throws(() => act('review',{...row,action:'confirm'}),{status:410});
  assert.deepEqual(rhythmExport(db,'a',0,defaultNow).observations,[]);
  assert.deepEqual(state().observations,[]);
  const old = turn('a',spoken,{voiceSource:voice});
  assert.throws(() => act('observe',{...req,...old}),{status:404});
});
