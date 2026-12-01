import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensurePlayer, openStore } from '../server/db.mjs';
import { healthAction } from '../server/health.mjs';
import { changeRhythm, rhythmSettings, rhythmState } from '../server/rhythm.mjs';

const zone = 'Asia/Shanghai';
const stamp = Date.parse('2026-12-01T01:00:00.000Z');
const legacy = { sleep: false, training: false, tasks: false, voice: false };

function fixture(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  for (const owner of ['a','b']) ensurePlayer(db, owner, { timezone: zone });
  const settings = () => rhythmSettings(db,'a');
  const grant = access => changeRhythm(db,'a','settings',{...settings(),enabled:true,grants:access});
  const plan = () => rhythmState(db,'a',zone,{stamp}).plan;
  const reason = () => plan().reasons.find(r => r.kind === 'wellbeing');
  const log = (date, details, overrides = {}, owner = 'a') => healthAction(db,owner,'log',{
    kind:'health', title:'私人标题', notes:'私人正文', ...(date.includes('T') ? { startedAt:date } : { localDate:date }), details, ...overrides,
  });
  return {db, grant, plan, reason, log, settings};
}

test('升级旧档案保留旧开关，但不给已启用作息的玩家静默授权自评', t => {
  const dir = mkdtempSync(join(tmpdir(),'shadow-wellbeing-'));
  const file = join(dir,'player.sqlite');
  let db = openStore(file);
  t.after(() => { db.close(); rmSync(dir,{recursive:true,force:true}); });
  ensurePlayer(db,'legacy');
  db.exec(`ALTER TABLE rhythm_settings DROP COLUMN read_wellbeing;
    DELETE FROM schema_migrations WHERE version=29;
    INSERT INTO rhythm_settings VALUES('legacy',13,1,'07:25',480,'',1,0,1,1)`);
  db.close();
  db = openStore(file);
  const setting = rhythmSettings(db,'legacy');
  assert.equal(setting.wakeTime,'07:25');
  assert.equal(setting.version,13);
  assert.deepEqual(setting.grants,{sleep:true,training:false,tasks:true,voice:true,wellbeing:false});
});

test('四项旧版授权保持兼容，新增自评须明确同意，无授权时不查询原始来源', t => {
  const {db, grant, settings} = fixture(t);
  assert.equal(settings().grants.wellbeing,false);
  grant(legacy);
  const queries = [];
  const view = () => rhythmState({prepare(sql) { queries.push(sql); return db.prepare(sql); }},'a',zone,{stamp}).plan;
  assert.ok(!view().reasons.some(r => r.kind === 'wellbeing'));
  assert.ok(!queries.some(sql => sql.includes('health_observations')));
  grant({...legacy,wellbeing:true});
  grant(legacy);
  assert.equal(settings().grants.wellbeing,true);
  const reason = view().reasons.find(r => r.kind === 'wellbeing');
  assert.equal(reason.recordCount,0);
  assert.match(reason.text,/没有本人填写的精力或恢复自评.*记录状态/);
  assert.throws(() => grant({...legacy,wellbeing:1}),{status:400});
  grant({...legacy,wellbeing:false});
  assert.ok(!view().reasons.some(r => r.kind === 'wellbeing'));
});

test('七个档案当地日按观察日期计数，昨日与最新自评分项注明来源，忽略规则估算、他人及范围外样本', t => {
  const {db,grant,plan,log,reason} = fixture(t);
  grant({...legacy,wellbeing:true});
  // Local seven-day window is Nov 25 through Dec 1 in Shanghai.
  log('2026-11-24T15:59:59Z',{energy:99},{timezone:'UTC'});
  const first = log('2026-11-24T16:00:00Z',{recovery:0},{timezone:'America/Los_Angeles'});
  const prev = log('2026-11-30T00:12:00Z',{energy:40, recovery:62});
  const prevLater = log('2026-11-30T00:12:00.001Z',{energy:44});
  const today = log('2026-12-01T00:59:59Z',{energy:60});
  log('2026-12-01T01:00:01Z',{energy:100});
  log('2026-11-30',{energyGain:16,recoveryGain:14},{kind:'sleep'});
  log('2026-11-30',{life:22,satiety:77});
  log('2026-11-30',{energy:98}, {}, 'b');
  const imported = log('2026-12-01',{energy:93});
  db.prepare('INSERT INTO activity_sources VALUES(?,?,?,?,?,?)').run('a',imported.id,'fixture-sensor','account','row','digest');
  const result = reason();
  assert.deepEqual([result.source,result.from,result.through,result.sampleDays,result.recordCount],['self','2026-11-25','2026-12-01',3,4]);
  assert.deepEqual([result.yesterday.day,result.yesterday.energy.recordId,result.yesterday.recovery.recordId],['2026-11-30',prevLater.id,prev.id]);
  assert.equal(result.yesterday.energy.value,44);
  assert.equal(result.latest.energy.recordId,today.id);
  assert.equal(result.latest.recovery.value,62);
  assert.match(result.text,/精力自评 44\/100/);
  assert.match(result.text,/恢复自评 62\/100/);
  assert.ok(!JSON.stringify(result).includes('私人'));
  assert.equal(plan().sleepMinutes,480);
  assert.equal(plan().windDownMinutes,30);
  assert.notEqual(result.latest.recovery.recordId, first.id);
});

test('合并只计一条，移入回收站、恢复、更正和传入来源撤回后重新读取有效值', t => {
  const {db, grant, reason, log} = fixture(t);
  grant({...legacy,wellbeing:true});
  const root = log('2026-11-30',{energy:0});
  const child = log('2026-11-30',{energy:50,recovery:80});
  const merged = healthAction(db,'a','merge',{keepId:root.id,mergeId:child.id,keepVersion:root.version,mergeVersion:child.version});
  assert.equal(reason().recordCount,1);
  assert.equal(reason().latest.energy.value,0);
  assert.equal(reason().latest.recovery.value,80);
  assert.equal(reason().latest.recovery.recordId,root.id);
  const removed = healthAction(db,'a','delete',{id:root.id,version:merged.version});
  assert.equal(reason().recordCount,0);
  const restored = healthAction(db,'a','restore',removed);
  const fixed = healthAction(db,'a','update',{id:root.id,version:restored.version,details:{energy:12}});
  assert.equal(reason().latest.energy.value,12);
  db.prepare('UPDATE activity_inputs SET withdrawn_at=? WHERE owner_id=? AND activity_id=?').run(new Date(stamp).toISOString(),'a',child.id);
  assert.equal(reason().latest.recovery,null);
  assert.match(reason().text,/昨天（2026-11-30）精力自评 12\/100，未填恢复自评/);
  healthAction(db,'a','update',{id:root.id,version:fixed.version,localDate:'2026-11-24'});
  assert.equal(reason().recordCount,0);
});

test('近七个档案当地日的训练按有效场次合计，跨区边界、合并及撤回不会多计，晚间规则只看今天', t => {
  const {db,grant,plan,log} = fixture(t);
  grant({...legacy,training:true});
  const summary = () => plan().reasons.find(r => r.kind === 'training');
  assert.deepEqual(summary().recent, {from:'2026-11-25',through:'2026-12-01',count:0,timed:0,minutes:null,latestDay:null});
  assert.match(summary().text,/近七天.*没有可用的训练记录/);
  log('2026-11-24T15:59:59Z',{}, {kind:'run',durationMinutes:150,timezone:'UTC'});
  log('2026-11-24T16:00:00Z',{}, {kind:'run',durationMinutes:15,timezone:'America/Los_Angeles'});
  const root = log('2026-11-30',{}, {kind:'workout',durationMinutes:28});
  const same = log('2026-11-30',{}, {kind:'workout',durationMinutes:28});
  const merged = healthAction(db,'a','merge',{keepId:root.id,mergeId:same.id,keepVersion:root.version,mergeVersion:same.version});
  log('2026-11-28',{}, {kind:'ride'});
  log('2026-12-01T00:40:00Z',{}, {kind:'run',endedAt:'2026-12-01T01:20:00Z'});
  log('2026-11-30',{}, {kind:'ride',durationMinutes:90}, 'b');
  let result = summary();
  assert.deepEqual(result.recent,{from:'2026-11-25',through:'2026-12-01',count:3,timed:2,minutes:43,latestDay:'2026-11-30'});
  assert.match(result.text,/近七天有 3 次训练.*最近一次在 2026-11-30.*2 次填写了时长，共 43 分钟/);
  assert.match(result.text,/今天没有可用的训练记录/);
  assert.equal(plan().windDownMinutes,30);
  const today = log('2026-12-01T00:40:00Z',{}, {kind:'run',endedAt:'2026-12-01T00:50:00Z'});
  assert.equal(summary().recent.latestDay,'2026-12-01');
  assert.match(summary().text,/今天有 1 次训练记录.*共 10 分钟/);
  db.prepare('UPDATE activity_inputs SET withdrawn_at=? WHERE owner_id=? AND activity_id=?').run(new Date(stamp).toISOString(),'a',today.id);
  healthAction(db,'a','delete',{id:root.id,version:merged.version});
  result = summary();
  assert.deepEqual(result.recent,{from:'2026-11-25',through:'2026-12-01',count:2,timed:1,minutes:15,latestDay:'2026-11-28'});
  assert(!result.text.includes('私人'));
});
