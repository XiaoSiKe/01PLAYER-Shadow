import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { command, ensurePlayer, openStore } from '../server/db.mjs';
import { domainAction, domainView } from '../server/domains.mjs';
import { healthAction } from '../server/health.mjs';
import { weeklyCourses } from '../server/domain-calendar.mjs';

function setup(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  for (const owner of ['a', 'b', 'c'])
    ensurePlayer(db, owner, { timezone: 'Asia/Shanghai', name: '玩家' + owner });
  const act = (owner, op, b, key = randomUUID()) =>
    command(db, owner, key, { op, b }, () => domainAction(db, owner, op, b));
  return { db, act, view: (owner = 'a') => domainView(db, owner) };
}
const err = (status) => (e) => e.status === status;
test('游客浏览留空，思考依当地日期；决策和任务只能修改本人版本', (t) => {
  const { db, act, view } = setup(t);
  assert.deepEqual(view('guest').goals, []);
  assert.equal(db.prepare("SELECT 1 FROM players WHERE id='guest'").get(), undefined);
  assert.throws(() => act('a', 'day.confirm', { mode: 'plan' }), err(409));
  const thought = act('a', 'reflection.save', {
    answer: '傍晚留半小时练琴',
    localDate: '2001-01-01',
  });
  assert.notEqual(thought.localDate, '2001-01-01');
  assert.throws(() => act('a', 'day.confirm', { mode: 'plan' }), err(409));
  act('a', 'day.confirm', { mode: 'review' });
  const g = act('a', 'goal.save', {
    title: '学会编曲',
    reason: '想听听自己的音乐',
    nextStep: '动手',
    criteria: '写好一段',
  });
  act('a', 'day.confirm', { mode: 'plan' });
  assert.equal(view().reflections[0].planConfirmed, true);
  const revision = view().goals[0].updatedAt;
  const other = act('a', 'goal.save', { title: '组乐队' });
  assert.equal(view().goals.find((x) => x.id === g.id).status, 'paused');
  assert.throws(
    () => act('a', 'goal.save', { id: g.id, title: '覆盖', expectedUpdatedAt: revision }),
    err(409),
  );
  assert.throws(() => act('b', 'task.save', { title: '外部', goalId: other.id }), err(404));
  act('a', 'decision.save', {
    title: '怎样排练',
    options: ['周末', '晚上'],
    choice: '晚上',
    reviewDate: '2026-12-01',
  });
  assert.equal(view().decisions[0].choice, '晚上');
  assert.equal(view('b').decisions.length, 0);
});
const ics = (events) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//campus//calendar//EN',
    ...events,
    'END:VCALENDAR',
  ].join('\r\n');
const course = (...properties) => ['BEGIN:VEVENT', ...properties, 'END:VEVENT'].join('\r\n');
test('重复课程保留首节选定的夏令时偏移，后续教学周出现逆序则整组退回', t => {
  const { db, act } = setup(t);
  ensurePlayer(db,'dst',{timezone:'America/New_York'});
  const rows = () => db.prepare('SELECT starts_at, ends_at FROM courses WHERE owner_id=? ORDER BY starts_at').all('dst');
  act('dst','course.save',{title:'冬令时首节',weeks:2,startsAt:'2026-11-01T01:15:00-05:00',endsAt:'2026-11-01T01:45:00-05:00'});
  assert.deepEqual(rows().map(row => row.starts_at), ['2026-11-01T06:15:00.000Z','2026-11-08T06:15:00.000Z']);
  assert.throws(() => act('dst','course.save',{title:'跨越回拨时刻',weeks:2,
    startsAt:'2026-11-01T01:40:00-04:00',endsAt:'2026-11-01T01:05:00-05:00'}),err(400));
  assert.equal(rows().length,2);
});
test('课程空教学周默认一节，局部更新保留路程，显式清空可移除人工估算', t => {
  const { act, view } = setup(t);
  const schedule = { title:'设计课', startsAt:'2099-12-01T09:00:00Z', endsAt:'2099-12-01T10:00:00Z' };
  const first = act('a','course.save',{ ...schedule, weeks:'', location:'A101', expectedTravelMinutes:20 });
  const read = () => view().courses.find(item => item.id === first.id);
  assert.ok(read());
  act('a','course.save',{id:first.id,expectedUpdatedAt:read().updatedAt,title:'实验课'});
  assert.equal(read().expectedTravelMinutes,20);
  act('a','course.save',{id:first.id,expectedUpdatedAt:read().updatedAt,location:'',expectedTravelMinutes:null});
  assert.equal(read().location,'');
  assert.equal(read().expectedTravelMinutes,null);
  assert.equal(act('a','course.save',{...schedule,weeks:2,intervalWeeks:''}).count,2);
});
test('周课表按本地周一边界包含相交课程，密集周完整并隔离其他玩家和撤课', t => {
  const { db, act } = setup(t);
  const zone = 'America/New_York';
  const add = (owner, title, startsAt, endsAt) =>
    act(owner, 'course.save', { title, startsAt, endsAt, location: '教学楼', expectedTravelMinutes: 12 });
  add('a', '上周结束', '2024-03-04T04:00Z', '2024-03-04T05:00Z');
  add('a', '跨入本周', '2024-03-04T04:55Z', '2024-03-04T05:05Z');
  const sunday = add('a', '跨入下周', '2024-03-11T03:55Z', '2024-03-11T04:05Z');
  add('a', '下周零点', '2024-03-11T04:00Z', '2024-03-11T05:00Z');
  add('b', '其他玩家', '2024-03-05T10:00Z', '2024-03-05T11:00Z');
  const cancelled = add('a', '已撤课', '2024-03-05T10:00Z', '2024-03-05T11:00Z');
  db.prepare('UPDATE courses SET cancelled=1 WHERE id=?').run(cancelled.id);
  for (let i = 0; i < 65; i++) add('a', '分班 ' + i, '2024-03-06T10:00Z', '2024-03-06T11:00Z');

  const week = weeklyCourses(db, 'a', zone, '2024-03-10');
  assert.equal(week.weekStart, '2024-03-04');
  assert.equal(week.courses.length, 67);
  assert.equal(week.courses[0].title, '跨入本周');
  assert.equal(week.courses.at(-1).id, sunday.id);
  assert.equal(week.courses.at(-1).localDate, '2024-03-10');
  assert.equal(week.courses.at(-1).estimatedTravelMinutes, 12);
  assert.ok(!week.courses.some(row => ['已撤课', '其他玩家', '上周结束', '下周零点'].includes(row.title)));
  assert.deepEqual(weeklyCourses(db, 'a', zone, '2024-03-11').courses.map(r => r.title), ['跨入下周', '下周零点']);
  assert.throws(() => weeklyCourses(db, 'a', zone, '2024-02-30'), err(400));
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2024-03-11T03:30Z') });
  assert.equal(weeklyCourses(db, 'a', zone).weekStart, '2024-03-04');
});

test('课程拒绝不存在的日历日期，闰日与带偏移的跨日课程准确落库', (t) => {
  const { act, view } = setup(t);
  assert.throws(
    () =>
      act('a', 'course.save', {
        title: '填错日期',
        startsAt: '2026-02-29T23:30:00-05:00',
        endsAt: '2026-03-02T01:00:00-05:00',
      }),
    err(400),
  );
  assert.equal(view().courses.length, 0);
  act('a', 'course.save', {
    title: '夜间观测',
    startsAt: '2028-02-29T23:30:00-05:00',
    endsAt: '2028-03-01T01:00:00-05:00',
  });
  assert.equal(view().courses[0].startsAt, '2028-03-01T04:30:00.000Z');
  assert.equal(view().courses[0].endsAt, '2028-03-01T06:00:00.000Z');
});
test('同一毫秒到达的课表更正、撤课与复课会推进版本，旧编辑不能覆盖新课程', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 1) });
  const { act, view } = setup(t);
  const send = (title) =>
    act('a', 'course.import', {
      calendarId: '学校',
      ics: ics([
        course(
          'UID:biology',
          ...(title
            ? ['SUMMARY:' + title, 'DTSTART:20261202T010000Z', 'DTEND:20261202T020000Z']
            : ['STATUS:CANCELLED']),
        ),
      ]),
    });
  send('生物');
  const first = view().courses[0];
  send('生物实验');
  const corrected = view().courses[0];
  assert.ok(corrected.updatedAt > first.updatedAt);
  send();
  assert.equal(view().courses.length, 0);
  send('生物实验');
  assert.ok(view().courses[0].updatedAt > corrected.updatedAt);
  assert.throws(
    () =>
      act('a', 'course.save', {
        id: first.id,
        expectedUpdatedAt: corrected.updatedAt,
        title: '旧表格',
      }),
    err(409),
  );
});
test('ICS 单双周、异动与撤课支持重复导入，同时隔离 UID 相同的日历', (t) => {
  const { act, view } = setup(t);
  const root = course(
    'UID:calc',
    'SUMMARY:高数',
    'LOCATION:二教302',
    'DTSTART;TZID=Asia/Shanghai:20261201T080000',
    'DTEND;TZID=Asia/Shanghai:20261201T093000',
    'RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=4',
    'EXDATE;TZID=Asia/Shanghai:20261215T080000',
  );
  const move = course(
    'UID:calc',
    'RECURRENCE-ID;TZID=Asia/Shanghai:20261229T080000',
    'SUMMARY:高数补课',
    'DTSTART;TZID=Asia/Shanghai:20261230T100000',
    'DTEND;TZID=Asia/Shanghai:20261230T113000',
  );
  const data = ics([root, move]);
  assert.equal(act('a', 'course-preview', { ics: data }).count, 3);
  assert.equal(view().courses.length, 0);
  act('a', 'course.import', { calendarId: 'school', ics: data });
  const ids = view().courses.map((r) => r.id);
  assert.equal(view().courses[0].startsAt, '2026-12-01T00:00:00.000Z');
  assert.equal(view().courses[1].startsAt, '2026-12-30T02:00:00.000Z');
  act('a', 'course.import', { calendarId: 'school', ics: data });
  assert.deepEqual(
    view().courses.map((r) => r.id),
    ids,
  );
  act('a', 'course.import', { calendarId: 'club', ics: data });
  assert.equal(view().courses.length, 6);
  const cancel = course(
    'UID:calc',
    'RECURRENCE-ID;TZID=Asia/Shanghai:20261229T080000',
    'STATUS:CANCELLED',
  );
  act('a', 'course.import', { calendarId: 'school', ics: ics([cancel]) });
  assert.equal(view().courses.length, 5);
  assert.equal(view().courses.filter((r) => r.title === '高数补课').length, 1);
});
test('阅读→摘录→练习→主线里程碑，骑行只写一条活动并更新车库记录', (t) => {
  const { db, act, view } = setup(t);
  const book = act('a', 'book.save', { title: '游戏设计' }),
    goal = act('a', 'goal.save', { title: '制作游戏' });
  const read = act('a', 'reading.add', { bookId: book.id, progress: '25页', minutes: 25 });
  assert.equal(view().books[0].progress, '25页');
  const excerpt = act('a', 'excerpt.add', {
    bookId: book.id,
    goalId: goal.id,
    quote: '关卡需要反馈',
  });
  const p = act('a', 'practice.add', { title: '设计一个关卡', excerptId: excerpt.id });
  act('a', 'task.save', { title: '动手测试', practiceId: p.id, goalId: goal.id });
  const before = view().practices[0];
  act('a', 'practice.add', {
    id: p.id,
    feedback: 'good',
    evidence: '可玩的第一关',
    expectedUpdatedAt: before.updatedAt,
  });
  assert.equal(view().goals[0].completedTasks, 1);
  assert.equal(view().priorityTask, null);
  assert.equal(view().practices[0].goalId, goal.id);
  assert.ok(Date.parse(view().practices[0].dueAt) >= Date.now() - 1000);
  const v = act('a', 'vehicle.save', { name: '小绿', kind: '自行车', parking: '宿舍' });
  const trip = act('a', 'trip.add', {
    vehicleId: v.id,
    mode: 'ride',
    parking: '图书馆',
    minutes: 15,
    distanceKm: 3,
    outingId: '周三图书馆',
  });
  assert.equal(view().vehicles[0].distanceKm, 3);
  assert.equal(view().vehicles[0].parking, '图书馆');
  assert.equal(db.prepare('SELECT COUNT(*) as n FROM activities').get().n, 3);
  const x = db.prepare('SELECT version FROM activities WHERE id=?').get(trip.id);
  healthAction(db, 'a', 'delete', { id: trip.id, version: x.version });
  assert.equal(view().vehicles[0].distanceKm, 0);
  assert.equal(view().vehicles[0].parking, '宿舍');
  const y = db.prepare('SELECT version FROM activities WHERE id=?').get(read.id);
  healthAction(db, 'a', 'delete', { id: read.id, version: y.version });
  assert.equal(view().books[0].progress, '');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
test('双向同意、一项共同进度、撤权和第三者隔离', (t) => {
  const { act, view } = setup(t);
  const r = act('a', 'relationship.request', { playerId: 'b' });
  const cross = act('b', 'relationship.request', { playerId: 'a' });
  assert.equal(cross.id, r.id);
  assert.throws(() => act('a', 'relationship.respond', { id: r.id, accept: true }), err(409));
  act('b', 'relationship.respond', { id: r.id, accept: true });
  const goal = act('a', 'shared.create', { playerId: 'b', title: '一起骑车' });
  assert.throws(() => act('a', 'shared.advance', { id: goal.id }), err(409));
  assert.throws(() => act('c', 'shared.respond', { id: goal.id, accept: true }), err(404));
  act('b', 'shared.respond', { id: goal.id, accept: true });
  act('a', 'shared.advance', { id: goal.id }, 'same-tap');
  act('a', 'shared.advance', { id: goal.id }, 'same-tap');
  act('b', 'shared.advance', { id: goal.id });
  assert.equal(view().sharedGoals[0].progress, 2);
  assert.equal(view('b').sharedGoals[0].progress, 2);
  act('a', 'journal.add', { kind: 'memory', title: '只给自己', text: '那天的心情' });
  const share = act('b', 'share.offer', { playerId: 'a', kind: 'anniversary', title: '认识一年' });
  act('a', 'share.respond', { id: share.id, accept: true });
  assert.deepEqual(view('b').journals, []);
  assert.deepEqual(view('c').sharedGoals, []);
  act('b', 'relationship.remove', { id: r.id });
  assert.deepEqual(view().sharedGoals, []);
  assert.deepEqual(view('b').shares, []);
  assert.throws(() => act('a', 'shared.advance', { id: goal.id }), err(404));
  assert.equal(view().journals.length, 1);
});

test('撤销和清除练习反馈会重排复习，任务、作品和纪念物跟随实际记录', (t) => {
  const { db, act, view } = setup(t);
  const goal = act('a', 'goal.save', { title: '作品集' });
  const practice = act('a', 'practice.add', { title: '画速写', goalId: goal.id });
  act('a', 'task.save', { title: '完成一份速写', goalId: goal.id, practiceId: practice.id });
  const initial = view().practices[0],
    evidence = '私人作品的文字';
  act('a', 'practice.add', {
    id: practice.id,
    feedback: 'easy',
    evidence,
    expectedUpdatedAt: initial.updatedAt,
  });
  const graded = view().practices[0];
  assert.equal(graded.feedback, 'easy');
  assert.equal(graded.evidence, evidence);
  assert.equal(view().goals[0].completedTasks, 1);
  assert.throws(
    () =>
      act('a', 'practice.add', {
        id: practice.id,
        feedback: 'hard',
        expectedUpdatedAt: initial.updatedAt,
      }),
    err(409),
  );
  const row = db.prepare("SELECT * FROM activities WHERE kind='study'").get();
  const deleted = healthAction(db, 'a', 'delete', { id: row.id, version: row.version });
  assert.equal(view().practices[0].feedback, null);
  assert.equal(view().practices[0].evidence, '');
  assert.equal(view().tasks[0].status, 'open');
  assert.equal(view().priorityTask.id, view().tasks[0].id);
  const restored = healthAction(db, 'a', 'restore', { id: row.id, version: deleted.version });
  assert.equal(view().practices[0].dueAt, graded.dueAt);
  const removed = healthAction(db, 'a', 'delete', { id: row.id, version: restored.version });
  healthAction(db, 'a', 'purge', { id: row.id, version: removed.version });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM practice_reviews').get().n, 0);
  assert.equal(view().goals[0].completedTasks, 0);
  assert.equal(view().practices[0].feedback, null);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
test('首屏待办跨近期列表按截止日选择，并随完成状态更新', (t) => {
  const { db, act, view } = setup(t);
  const oldest = act('a', 'task.save', { title: '先交图', dueDate: '2001-02-02' });
  db.prepare('UPDATE tasks SET updated_at=? WHERE id=?').run('2001-01-01T00:00:00Z', oldest.id);
  const later = act('a', 'task.save', { title: '之后复盘', dueDate: '2099-01-01' });
  act('b', 'task.save', { title: '另一位玩家的待办', dueDate: '2000-01-01' });
  for (let i = 0; i < 61; i++) act('a', 'task.save', { title: '未定日期 ' + i });
  let state = view();
  assert.ok(!state.tasks.some(task => task.id === oldest.id));
  assert.equal(state.priorityTask.id, oldest.id);
  act('a', 'task.save', { id: oldest.id, status: 'done', expectedUpdatedAt: state.priorityTask.updatedAt });
  state = view();
  assert.equal(state.priorityTask.id, later.id);
  act('a', 'task.save', { id: later.id, status: 'done', expectedUpdatedAt: state.priorityTask.updatedAt });
  assert.match(view().priorityTask.title, /^未定日期/);
});

test('手机只取近期列表，完整档案含早年数据；未修改的 ICS 重导保持编辑版本', (t) => {
  const { db, act, view } = setup(t);
  const g = act('a', 'goal.save', { title: '学期行动' }),
    when = new Date();
  for (let i = 0; i < 70; i++)
    act('a', 'task.save', { title: '行动 ' + i, goalId: g.id, status: 'done' });
  for (let i = 0; i < 72; i++)
    act('a', 'journal.add', { title: '日志 ' + i, localDate: '2001-01-01' });
  assert.equal(view().tasks.length, 60);
  assert.equal(domainView(db, 'a', { full: true }).tasks.length, 70);
  assert.equal(view().goals[0].completedTasks, 70);
  assert.equal(view().journals.length, 60);
  assert.equal(domainView(db, 'a', { full: true }).journals.length, 72);
  const data = ics([
    course('UID:abc', 'SUMMARY:物理', 'DTSTART:20990101T090000Z', 'DTEND:20990101T100000Z'),
  ]);
  const prior = act('a', 'course.import', { ics: data, calendarId: '稳定来源' });
  assert.equal(prior.count, 1);
  const old = view().upcoming[0];
  assert.ok(new Date(old.startsAt) > when);
  act('a', 'course.import', { ics: data, calendarId: '稳定来源' });
  assert.equal(view().courses[0].updatedAt, old.updatedAt);
  assert.throws(
    () =>
      act('a', 'course.save', { id: old.id, location: '错版', expectedUpdatedAt: '2000-01-01' }),
    err(409),
  );
});
test('晚归补训练可同事务推进共同目标，私密事实归属、幂等、合并撤销和删除均贯通', (t) => {
  const { db, act, view } = setup(t);
  const r = act('a', 'relationship.request', { playerId: 'b' });
  act('b', 'relationship.respond', { id: r.id, accept: true });
  const goal = act('a', 'shared.create', { title: '一周去训练三次', playerId: 'b' });
  const log = (title, owner = 'a') =>
    healthAction(db, owner, 'log', {
      kind: 'workout',
      title,
      notes: '私人备注：左肩情况',
      sharedGoalId: goal.id,
    });
  assert.throws(() => log('待接受'), err(409));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM activities').get().n, 0);
  act('b', 'shared.respond', { id: goal.id, accept: true });
  assert.throws(() => log('越权', 'c'), err(404));
  const quick = log('下午练背'),
    detail = log('力量训练动作明细');
  act('a', 'shared.link', { id: goal.id, activityId: quick.id });
  assert.equal(view('b').sharedGoals[0].progress, 2);
  assert.throws(() => act('b', 'shared.link', { id: goal.id, activityId: quick.id }), err(404));
  const merged = healthAction(db, 'a', 'merge', { keepId: quick.id, mergeId: detail.id });
  assert.equal(view('b').sharedGoals[0].progress, 1);
  const removed = healthAction(db, 'a', 'delete', { id: quick.id, version: merged.version });
  assert.equal(view('b').sharedGoals[0].progress, 0);
  healthAction(db, 'a', 'restore', { id: quick.id, version: removed.version });
  assert.equal(view('b').sharedGoals[0].progress, 1);
  healthAction(db, 'a', 'unmerge', { mergeId: detail.id });
  assert.equal(view('b').sharedGoals[0].progress, 2);
  act('a', 'shared.unlink', { id: goal.id, activityId: quick.id });
  assert.equal(view('b').sharedGoals[0].progress, 1);
  const bike = act('a', 'trip.add', {
    mode: 'ride',
    description: '私人停车点',
    sharedGoalId: goal.id,
  });
  assert.equal(view('b').sharedGoals[0].progress, 2);
  act('b', 'shared.advance', { id: goal.id });
  assert.equal(view('b').sharedGoals[0].progress, 3);
  const peer = JSON.stringify(view('b'));
  for (const secret of ['左肩', '下午练背', '停车点', quick.id, bike.id])
    assert.ok(!peer.includes(secret));
  act('a', 'shared.revoke', { id: goal.id });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shared_contributions').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM activities WHERE owner_id=?').get('a').n, 3);
});

test('思考和已定决定各有唯一时间线事实，撤回阻断确认，清除不会遗留内容', (t) => {
  const { db, act, view } = setup(t);
  const entry = act('a', 'reflection.save', { answer: '今天做原创练习' });
  const thought = view().reflections[0];
  act('a', 'reflection.save', { answer: '给自己留出半小时', expectedUpdatedAt: thought.updatedAt });
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM activities WHERE kind='reflection'").get().n,
    1,
  );
  const version = db
    .prepare('SELECT version FROM activities WHERE id=?')
    .get(entry.activityId).version;
  const removed = healthAction(db, 'a', 'delete', { id: entry.activityId, version });
  assert.equal(view().reflections.length, 0);
  assert.throws(() => act('a', 'day.confirm', { mode: 'review' }), err(409));
  healthAction(db, 'a', 'purge', { id: entry.activityId, version: removed.version });
  assert.equal(db.prepare('SELECT count(*) AS n FROM reflections').get().n, 0);
  const draft = act('a', 'decision.save', { title: '哪天复盘' });
  assert.equal(view().decisions[0].activityId, null);
  act('a', 'decision.save', {
    id: draft.id,
    choice: '周五',
    expectedUpdatedAt: view().decisions[0].updatedAt,
  });
  const chosen = view().decisions[0];
  assert.ok(chosen.activityId);
  act('a', 'decision.save', {
    id: draft.id,
    result: '按时完成',
    expectedUpdatedAt: chosen.updatedAt,
  });
  const selected = db.prepare("SELECT * FROM activities WHERE kind='decision'").all();
  assert.equal(selected.length, 1);
  assert.match(selected[0].notes, /按时完成/);
  const del = healthAction(db, 'a', 'delete', { id: selected[0].id, version: selected[0].version });
  assert.deepEqual(view().decisions, []);
  healthAction(db, 'a', 'purge', { id: selected[0].id, version: del.version });
  assert.equal(db.prepare('SELECT count(*) AS n FROM decisions').get().n, 0);
});
test('课程到达用时优先最近有依据的记录，好友仅获已确认的合法服装色', (t) => {
  const { db, act, view } = setup(t);
  const first = act('a', 'course.save', {
    title: '高数',
    location: '二教302',
    startsAt: '2099-12-01T00:00:00Z',
    endsAt: '2099-12-01T01:00:00Z',
    weeks: 2,
    expectedTravelMinutes: 15,
  });
  assert.equal(view().upcoming[0].estimatedTravelMinutes, 15);
  assert.equal(view().upcoming[0].estimatedSource, 'manual');
  act('a', 'trip.add', { description: '骑过去', courseId: first.id, mode: 'ride', minutes: 18 });
  assert.equal(view().upcoming[1].estimatedTravelMinutes, 18);
  assert.equal(view().upcoming[1].estimatedSource, 'history');
  db.prepare("INSERT INTO player_settings(owner_id,avatar) VALUES('b',?)").run(
    JSON.stringify({ color: '#87aB90', nickname: '私密称呼' }),
  );
  const request = act('a', 'relationship.request', { playerId: 'b' });
  assert.equal(view().relationships[0].playerAvatarColor, null);
  act('b', 'relationship.respond', { id: request.id, accept: true });
  assert.equal(view().relationships[0].playerAvatarColor, '#87aB90');
  assert.ok(!JSON.stringify(view()).includes('私密称呼'));
  db.prepare("UPDATE player_settings SET avatar=? WHERE owner_id='b'").run(
    JSON.stringify({ color: '#123456append' }),
  );
  assert.equal(view().relationships[0].playerAvatarColor, null);
});

test('外部模型授权逐项且必须双方同意，撤回再开会更换授权版本', (t) => {
  const { db, act, view } = setup(t);
  const f = act('a', 'relationship.request', { playerId: 'b' });
  act('b', 'relationship.respond', { id: f.id, accept: true });
  const goal = act('a', 'shared.create', { playerId: 'b', title: '一起练琴' });
  const walk = act('b', 'share.offer', { playerId: 'a', kind: 'walk', title: '周末散步' });
  const allow = (owner, id, yes = true) => act(owner, 'share.ai-consent', { id, allow: yes });
  assert.throws(() => allow('a', goal.id), err(409));
  act('b', 'shared.respond', { id: goal.id, accept: true });
  act('a', 'share.respond', { id: walk.id, accept: true });
  assert.throws(() => allow('c', goal.id), err(404));
  assert.equal(view().sharedGoals[0].aiMyConsent, false);
  allow('b', goal.id);
  allow('a', walk.id);
  assert.equal(view().shares[0].aiMyConsent, true);
  assert.equal(view('b').shares[0].aiMyConsent, false);
  assert.equal(view().sharedGoals[0].aiMutualConsent, false);
  assert.equal(db.prepare('SELECT count(*) AS n FROM shared_ai_authorized').get().n, 0);
  allow('a', goal.id);
  allow('b', walk.id);
  assert.equal(view().shares[0].aiMutualConsent, true);
  const authorized = db.prepare(
    'SELECT ai_grant_version AS version FROM shared_ai_authorized WHERE id=?',
  );
  const epoch = authorized.get(goal.id).version;
  allow('a', goal.id);
  assert.equal(authorized.get(goal.id).version, epoch);
  allow('b', goal.id, false);
  assert.ok(!authorized.get(goal.id));
  assert.ok(authorized.get(walk.id));
  allow('b', goal.id);
  assert.notEqual(authorized.get(goal.id).version, epoch);
  act('a', 'share.revoke', { id: walk.id });
  assert.ok(!authorized.get(walk.id));
  act('b', 'relationship.remove', { id: f.id });
  assert.equal(db.prepare('SELECT count(*) AS n FROM shared_ai_consents').get().n, 0);
});
