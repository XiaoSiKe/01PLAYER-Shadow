import assert from 'node:assert/strict';
import test from 'node:test';
import { openStore, ensurePlayer } from '../server/db.mjs';
import { focusAction, focusSummary } from '../server/focus.mjs';
import { domainAction } from '../server/domains.mjs';
import { saveProfile } from '../server/settings.mjs';
import { ToolArgsError } from '@deepseek-ai/dsh-tools';
import { shadowTools } from '../server/shadow-tools.mjs';
import { averagePace, formatPace, updatePace } from '../shared/run-pace.js';

function players(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  for (const id of ['a', 'b']) ensurePlayer(db, id, { timezone: 'UTC' });
  return db;
}

test('每人同时一场专注，到点自动计入，跨设备提前结束不会重复或记给其他玩家', (t) => {
  const db = players(t),
    ms = Date.now();
  const goal = domainAction(db, 'a', 'goal.save', { title: '做手册' });
  const first = focusAction(
    db,
    'a',
    'focus.start',
    { minutes: 25, goalId: goal.id },
    ms,
  );
  assert.throws(
    () => focusAction(db, 'b', 'focus.stop', first, ms + 1),
    (e) => e.status === 404,
  );
  assert.throws(
    () =>
      focusAction(db, 'b', 'focus.start', { minutes: 25, goalId: goal.id }, ms),
    (e) => e.status === 404,
  );
  assert.throws(
    () => focusAction(db, 'a', 'focus.start', { minutes: 15 }, ms + 1),
    (e) => e.status === 409,
  );
  focusAction(db, 'a', 'focus.stop', first, ms + 120000);
  const second = focusAction(
    db,
    'a',
    'focus.start',
    { minutes: 15 },
    ms + 120000,
  );
  focusAction(db, 'a', 'focus.stop', first, ms + 240000);
  const before = focusSummary(db, 'a', ms + 121000);
  assert.equal(before.active.id, second.id);
  assert.equal(before.totalMs, 120000);
  const after = focusSummary(db, 'a', ms + 30 * 60000);
  assert.equal(after.active, null);
  assert.equal(after.latest.completed, 1);
  assert.equal(after.totalMs, 17 * 60000);
  assert.equal(after.count, 2);
  assert.equal(focusSummary(db, 'b', ms + 30 * 60000).count, 0);
});

test('DSH 日程工具按授权读取主线和有效课程，状态与专注须另行授权', async (t) => {
  const db = players(t),
    ms = Date.now();
  saveProfile(
    db,
    { id: 'a' },
    { preferences: { lifeDirection: '做城市观察者' } },
  );
  const goal = domainAction(db, 'a', 'goal.save', {
    title: '做手册',
    nextStep: '画地图',
  });
  domainAction(db, 'a', 'task.save', { title: '画地图', goalId: goal.id });
  const course = domainAction(db, 'a', 'course.save', {
    title: '已取消的课',
    startsAt: new Date(ms).toISOString(),
    endsAt: new Date(ms + 100000).toISOString(),
  });
  db.prepare('UPDATE courses SET cancelled=1 WHERE id=?').run(course.id);
  const kit = (scopes) =>
    shadowTools({ db, owner: 'a', zone: 'UTC', scopes, check() {} });
  const agenda = kit(['agenda']);
  const row = agenda.agenda();
  assert.equal(row.direction, '做城市观察者');
  assert.equal(row.goal.totalTasks, 1);
  assert.equal(row.goal.nextTask.title, '画地图');
  assert.deepEqual(row.courses, []);
  assert.equal(
    agenda.tools.some((t) => t.name === 'read_player_status'),
    false,
  );
  assert.equal(
    (await kit(['wellbeing']).tools.find((t) => t.name === 'read_player_status')
      .execute({}, { signal: new AbortController().signal })).focus.count,
    0,
  );
  agenda.prepareTask({ title: '补图例', goalId: goal.id });
  assert.equal(agenda.draft.goalId, goal.id);
  assert.throws(
    () => kit(['agenda']).prepareTask({ title: '补图例', goalId: goal.id }),
    (e) => e.status === 404,
  );
});

test('原生课表工具按玩家当地日期查询，跨夏令时仍收录已结束及跨午夜的课程', async t => {
  const db = players(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2024-03-10T19:00:00Z') });
  const zone = 'America/New_York';
  const kit = shadowTools({ db, owner: 'a', zone, scopes: ['agenda'], check() {} });
  const tool = kit.tools.find(t => t.name === 'read_agenda');
  const call = { signal: new AbortController().signal };
  const course = (owner, title, startsAt, endsAt) =>
    domainAction(db, owner, 'course.save', { title, startsAt, endsAt });
  course('a', '昨晚结束', '2024-03-10T02:00:00Z', '2024-03-10T05:00:00Z');
  course('a', '跨午夜', '2024-03-10T04:30:00Z', '2024-03-10T06:00:00Z');
  course('a', '上午', '2024-03-10T13:00:00Z', '2024-03-10T14:00:00Z');
  course('a', '晚上', '2024-03-11T02:00:00Z', '2024-03-11T03:00:00Z');
  course('a', '明天零点', '2024-03-11T04:00:00Z', '2024-03-11T05:00:00Z');
  course('b', '别人的课', '2024-03-10T14:00:00Z', '2024-03-10T15:00:00Z');
  const day = await tool.execute({ date: kit.today }, call);
  assert.equal(day.courseDate, '2024-03-10');
  assert.equal(day.zone, zone);
  assert.deepEqual(day.courses.map(c => c.title), ['跨午夜', '上午', '晚上']);
  assert.deepEqual(day.courses.map(c => c.scheduleStatus), ['已结束', '已结束', '未开始']);
  assert.equal(day.coursesTruncated, false);
  assert.deepEqual((await tool.execute({}, call)).courses.map(c => c.title), ['晚上', '明天零点']);
  t.mock.timers.setTime(Date.parse('2024-03-11T02:00:00Z'));
  assert.equal((await tool.execute({}, call)).courses[0].scheduleStatus, '正在上课');
  assert.equal(kit.agenda({}, 'next').courses[0].title, '明天零点');
  t.mock.timers.setTime(Date.parse('2024-03-11T03:00:00Z'));
  assert.equal((await tool.execute({ date: day.courseDate }, call)).courses.at(-1).scheduleStatus, '已结束');
  await assert.rejects(tool.execute({ owner: 'b' }, call), ToolArgsError);
  await assert.rejects(tool.execute({ date: '2024-02-30' }, call), { status: 400 });
  await assert.rejects(tool.execute({}, {signal: AbortSignal.abort()}), {name: 'AbortError'});
  for (let i = 0; i < 24; i++)
    course('a', '分班 ' + i, '2024-03-10T16:00:00Z', '2024-03-10T17:00:00Z');
  const crowded = await tool.execute({ date: kit.today }, call);
  assert.equal(crowded.courses.length, 24);
  assert.equal(crowded.coursesTruncated, true);
});

test('配速换算、失去定位与恢复采样', () => {
  assert.equal(formatPace(averagePace(900, 3000)), '5′00″');
  assert.equal(formatPace(averagePace(900, 0)), '—');
  const live = updatePace(null, { draw: 'line', meters: 30 }, 9000);
  assert.equal(formatPace(live), '5′00″');
  assert.equal(updatePace(live, { draw: 'skip' }, 500), live);
  assert.equal(updatePace(live, { draw: 'break' }, 500), null);
});

test('按事项归档自定时长，按玩家汇总全历史，近期只取最近五次', t => {
  const db = players(t);
  const start = (owner, title, ms) => focusAction(db, owner, 'focus.start', { title, minutes: 7 }, ms);
  const ms = Date.now();
  for (const value of ['', ' ', '字'.repeat(121), 42, null]) {
    assert.throws(() => start('a', value, ms), e => e.status === 400);
  }
  for (const minutes of [0, -2, 1441, 1.2, '5']) {
    assert.throws(() => focusAction(db, 'a', 'focus.start', { title: '读书', minutes }, ms), e => e.status === 400);
  }
  for (let i = 0; i < 6; i++) start('a', i % 2 ? '整理笔记' : '  读书  ', ms + i * 7 * 60000);
  start('b', '读书', ms);
  const active = start('a', '读书', ms + 42 * 60000);
  const during = focusSummary(db, 'a', ms + 43 * 60000);
  assert.equal(during.active.title, '读书');
  assert.equal(during.count, 6);
  assert.equal(during.recent.length, 5);
  assert.equal(during.recent.find(r => r.title === '读书').titleTotalMs, 21 * 60000);
  focusAction(db, 'a', 'focus.stop', active, ms + 44 * 60000);
  const archived = focusSummary(db, 'a', ms + 45 * 60000);
  assert.equal(archived.latest.titleTotalMs, 23 * 60000);
  assert.equal(archived.totalMs, 44 * 60000);
  assert.equal(archived.latest.durationMs, 2 * 60000);
  assert.equal(focusSummary(db, 'b', ms + 45 * 60000).totalMs, 7 * 60000);
});
