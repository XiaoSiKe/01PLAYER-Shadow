import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { ensurePlayer, openStore } from '../server/db.mjs';
import { domainAction, practiceDetail } from '../server/domains.mjs';
import { taskDay, taskPage, taskRow, taskSearch, taskTimeline, taskSummary, goalProgress } from '../server/planning.mjs';
import { readPlayerState } from '../server/player-state.mjs';
import { healthAction } from '../server/health.mjs';

const zone = 'America/Los_Angeles';
const stamp = Date.parse('2026-12-01T07:59:50Z');
const day = '2026-11-30';
function setup(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  for (const id of ['a', 'b']) ensurePlayer(db, id, { timezone: zone });
  const act = (action, body) => domainAction(db, 'a', action, body);
  const save = body => act('task.save', body);
  const page = (query, time = stamp, owner = 'a') => taskPage(db, owner, query, { zone: 'Asia/Shanghai', stamp: time });
  const summary = (time = stamp) => readPlayerState(db, { id:'a', name:'a' }, 'UTC', false, time).taskSummary;
  return { db, act, save, page, summary };
}
const byGroup = page => Object.fromEntries(page.groups.map(g => [g.key, g]));
const ids = rows => rows.map(r => r.id);

test('旧待办按标题字面搜索，包含未定日期与完成记录，续页绑定账号、主线及搜索词', t => {
  const { db, act } = setup(t);
  const goalId = act('goal.save', { title: '春季课程' }).id;
  const q = '旧稿%_，CAD';
  const insert = db.prepare(`INSERT INTO tasks(id,owner_id,goal_id,title,status,priority,due_date,created_at,updated_at,deleted_at)
    VALUES(?,?,?,?,?,1,?,?,?,?)`);
  const add = (id, { owner = 'a', goal = goalId, title = '整理旧稿%_，cad清单', status = 'open', deleted = null } = {}) =>
    insert.run(id, owner, goal, title, status, status === 'open' ? null : '2020-03-04', day, day, deleted);
  const expected = Array.from({ length: 47 }, (_, i) => 'task-' + String(i).padStart(2,'0'));
  for (const [i, id] of expected.entries()) add(id, { status: i < 25 ? 'open' : 'done' });
  add('unrelated', { title: '整理旧稿X，CAD清单' });
  add('deleted', { deleted: day });
  add('outside-goal', { goal: null });
  add('foreign-player', { owner: 'b', goal: null });
  const search = (options = {}, owner = 'a') => taskSearch(db, owner, { q, goalId, ...options }, { stamp, zone });
  const page = search();
  assert.deepEqual([page.query, page.goalId, page.count, page.items.length], [q, goalId, 47, 20]);
  const next = search({ cursor: page.nextCursor });
  const last = search({ cursor: next.nextCursor });
  assert.deepEqual(ids([...page.items, ...next.items, ...last.items]), expected);
  assert.equal(last.nextCursor, null);
  assert.equal(last.items.at(-1).completionSource, 'manual');
  const unfiltered = search({ goalId: null });
  assert.equal(unfiltered.count, 48);
  assert.deepEqual(ids(search({ goalId: null }, 'b').items), ['foreign-player']);
  assert.throws(() => search({ goalId: null, cursor: unfiltered.nextCursor }, 'b'), { status: 409 });
  assert.throws(() => search({ cursor: page.nextCursor, q: '旧稿' }), { status: 409 });
  assert.throws(() => search({ cursor: page.nextCursor, goalId: null }), { status: 409 });
  assert.throws(() => search({}, 'b'), { status: 404 });
  assert.throws(() => search({ q: ' ' }), { status: 400 });
  assert.throws(() => search({ q: 'x'.repeat(301) }), { status: 400 });
});

test('七日预览与单日续页共用玩家日期、主线和有效完成顺序', t => {
  const { db, act, page } = setup(t);
  const goal = act('goal.save', { title: '日清单' }).id;
  const practice = act('practice.add', { title: '练习' }).id;
  const insert = db.prepare(`INSERT INTO tasks(id,owner_id,goal_id,practice_id,title,status,due_date,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`);
  const add = (id, status, dueDate, options = {}) => insert.run(id, options.owner ?? 'a', options.goalId ?? null,
    options.practiceId ?? null, id, status, dueDate, day, day);
  const expected = Array.from({ length: 24 }, (_, i) => 'open-' + String(i).padStart(2,'0'));
  for (const id of expected) add(id, 'open', day, { goalId: goal });
  const completed = Array.from({ length: 19 }, (_, i) => 'done-' + String(i).padStart(2,'0'));
  for (const id of completed) add(id, 'done', day, { goalId: goal });
  add('practice', 'open', day, { goalId: goal, practiceId: practice });
  add('another-goal', 'open', day);
  add('undated', 'open', null, { goalId: goal });
  add('sunday', 'open', '2026-12-06', { goalId: goal });
  add('next-week', 'open', '2026-12-07', { goalId: goal });
  add('foreign-task', 'open', day, { owner: 'b' });
  act('practice.add', { id: practice, feedback:'easy', expectedUpdatedAt:practiceDetail(db, 'a', practice).updatedAt });
  const clock = { zone:'Asia/Shanghai', stamp };
  const timeline = taskTimeline(db, 'a', { goalId: goal }, clock);
  assert.deepEqual([timeline.start, timeline.today, timeline.timezone], [day, day, zone]);
  assert.deepEqual(timeline.days.map(d => d.count), [44,0,0,0,0,0,1]);
  assert.deepEqual(ids(timeline.days[0].items), expected.slice(0,4));
  assert.deepEqual(timeline.days[1], {date:'2026-12-01', count:0, items:[]});
  assert.equal(taskTimeline(db, 'a', {}, clock).days[0].count, 45);
  assert.deepEqual(ids(taskTimeline(db, 'b', {}, clock).days[0].items), ['foreign-task']);
  assert.equal(page({view:'pending',group:'undated',goalId:goal}).groups[0].count, 1);
  const query = { date:day, goalId:goal };
  const first = taskDay(db, 'a', query, clock);
  assert.deepEqual(first.items.slice(0,4), timeline.days[0].items);
  assert.equal(first.items.length,20);
  const next = { ...query, cursor:first.nextCursor };
  const second = taskDay(db, 'a', next, clock);
  const last = taskDay(db, 'a', {...query,cursor:second.nextCursor}, clock);
  assert.deepEqual([first.count, second.count, last.count, last.nextCursor], [44, 44, 44, null]);
  assert.deepEqual(ids([...first.items,...second.items,...last.items]), [...expected,...completed,'practice']);
  assert.equal(last.items.at(-1).completionSource, 'practice');
  for (const changed of [{date:'2026-12-01'}, {goalId:null}])
    assert.throws(() => taskDay(db, 'a', {...next,...changed}, clock), {status:409});
  assert.throws(() => taskDay(db, 'a', next, {...clock,stamp:stamp + 10000}), {status:409});
  assert.throws(() => taskDay(db, 'b', next, clock), {status:404});
  assert.throws(() => taskTimeline(db, 'b', {goalId:goal}, clock), {status:404});
  assert.throws(() => taskDay(db, 'a', {}, clock), {status:400});
  assert.throws(() => taskTimeline(db, 'a', {start:'2026-02-30'}, clock), {status:400});
});

test('只有截止日期的待办仅在截止日进入日程，具体时间事项也在当天显示', t => {
  const { db, save } = setup(t);
  const due = '2026-12-02';
  const deadline = save({ title:'截止日交稿', dueDate:due });
  const timed = save({ title:'上午讨论', dueDate:due, plannedTime:'09:30' });
  const clock = { zone:'Asia/Shanghai', stamp };
  const before = taskTimeline(db, 'a', { start:'2026-11-24' }, clock);
  assert.ok(before.days.every(row => row.count === 0), '截止日之前的日期不提前显示待办');
  assert.equal(taskDay(db, 'a', { date:day }, clock).count, 0);
  const onDeadline = taskTimeline(db, 'a', { start:due }, clock);
  assert.deepEqual(new Set(ids(onDeadline.days[0].items)), new Set([deadline.id, timed.id]));
  assert.deepEqual(new Set(ids(taskDay(db, 'a', { date:due }, clock).items)), new Set([deadline.id, timed.id]));
  assert.deepEqual(new Set(ids(taskSummary(db, 'a', due, zone).preview)), new Set([deadline.id, timed.id]));
  assert.equal(taskDay(db, 'a', { date:'2026-12-03' }, clock).count, 0, '截止日之后不再留在后续日程');
});

test('按当地日一次读取首页摘要，包含完整数量；日期、账号、筛选和视图均绑定分组游标', t => {
  const { db, act, page, summary } = setup(t);
  const goal = act('goal.save', { title:'主线' });
  const insert = db.prepare(`INSERT INTO tasks (id,owner_id,goal_id,title,due_date,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`);
  for (let i = 0; i < 64; i++) {
    const id = 'today-' + String(i).padStart(2,'0');
    insert.run(id, 'a', i < 50 ? goal.id : null, id, day, 'open', day, day);
  }
  for (const [id, date, status] of [
    ['overdue','2026-11-29','open'], ['later','2026-12-01','open'], ['no-date',null,'open'],
    ['done',day,'done'], ['no-due-done',null,'done'], ['older-done','2026-09-01','done'],
  ]) insert.run(id,'a',null,id,date,status,day,day);
  insert.run('foreign','b',null,'其他玩家',day,'open',day,day);
  const today = byGroup(page({ view:'today' }));
  assert.equal(today.today.count, 64);
  assert.equal(today.today.items.length, 20);
  assert.equal(today.overdue.count, 1);
  assert.equal(today.todayDone.count, 1);
  assert.deepEqual(today.todayDone.items, []);
  assert.deepEqual(ids(page({ view:'today', group:'todayDone' }).groups[0].items), ['done']);
  const { preview, ...homeCounts } = summary();
  assert.deepEqual(ids(preview),Array.from({length:64},(_,i)=>'today-'+String(i).padStart(2,'0')));
  assert.deepEqual(homeCounts, { today:day, timezone:zone, scheduled:{pending:0,completed:0,overdue:0}, todayCount:64, overdueCount:1, importantOverdueCount:0, todayDoneCount:1,
    undated:byGroup(page({view:'pending'})).undated.items });
  db.prepare("UPDATE tasks SET priority=0 WHERE owner_id='a' AND id='overdue'").run();
  assert.equal(summary().importantOverdueCount, 1);
  const cursor = today.today.nextCursor;
  const query = { view:'today', group:'today', cursor };
  const all = [...ids(today.today.items)];
  let next = cursor;
  while (next) {
    const g = page({ ...query, cursor:next }).groups[0];
    assert.equal(g.count, 64);
    all.push(...ids(g.items));
    next = g.nextCursor;
  }
  assert.deepEqual(all, Array.from({length:64}, (_, i) => 'today-' + String(i).padStart(2,'0')));
  assert.throws(() => page(query, stamp, 'b'), { status:409 });
  assert.throws(() => page({ ...query, view:'pending' }), { status:409 });
  assert.throws(() => page({ ...query, group:'overdue' }), { status:409 });
  assert.throws(() => page({ ...query, goalId:goal.id }), { status:409 });
  assert.throws(() => page(query, stamp + 10000), { status:409 });
  assert.throws(() => page({ ...query, cursor:'invalid' }), { status:400 });
  assert.equal(summary(stamp + 10000).todayCount, 1);
  assert.equal(summary(stamp + 10000).overdueCount, 65);
  const pending = byGroup(page({ view:'pending' }));
  assert.deepEqual(Object.values(pending).map(g => g.count), [1,64,1,1]);
  assert.deepEqual(ids(page({ view:'completed' }).groups[0].items), ['done','older-done','no-due-done']);
  assert.equal(page({ view:'today', goalId:goal.id }).groups[0].count, 50);
  ensurePlayer(db, 'a', { timezone:'UTC' });
  assert.throws(() => page(query), { status:409 });
  assert.equal(page({ view:'today' }).today, '2026-12-01');
  assert.equal(summary().today, '2026-12-01');
});

test('完成与练习反馈独立；撤销绑定写入版本，版本未动也核验练习依据', t => {
  const { db, act, save, summary, page } = setup(t);
  const goalId = act('goal.save', {title:'图纸'}).id;
  const practiceId = act('practice.add', {title:'画草图'}).id;
  const courseId = act('course.save', { title:'画图课', startsAt:'2026-11-30T10:00:00Z', endsAt:'2026-11-30T11:00:00Z' }).id;
  const body = { title:'完成初稿', goalId, practiceId, courseId, projectId:'reference', dueDate:day };
  const first = save(body), other = save(body);
  const set = (task, fields) => save({id:task.id,expectedUpdatedAt:task.updatedAt,...fields});
  const check = (task, source) => assert.equal(taskRow(db, 'a', task.id).completionSource, source);
  const completed = set(first, {status:'done'});
  assert.ok(completed.updatedAt > first.updatedAt);
  assert.equal(summary().todayCount, 1);
  const latest = set(completed, {title:'手机改过的标题'});
  assert.throws(() => set(completed, {status:'open'}), { reason:'task_version_conflict' });
  check(latest, 'manual');
  act('practice.add', {id:practiceId,feedback:'easy',expectedUpdatedAt:practiceDetail(db, 'a', practiceId).updatedAt});
  assert.equal(summary().todayCount, 0);
  assert.equal(summary().todayDoneCount, 2);
  assert.equal(goalProgress(db, 'a', goalId).completedTasks, 2);
  check(latest, 'both');
  assert.equal(taskRow(db, 'a', latest.id).updatedAt, latest.updatedAt);
  assert.throws(() => set(latest, {dueDate:null,expectedStatus:'done',expectedCompletionSource:'manual'}), {reason:'task_version_conflict'});
  check(other, 'practice');
  for (const item of page({view:'completed'}).groups[0].items) assert.equal(item.canRestore, false);
  assert.throws(() => set(latest, {status:'open'}), { reason:'task_practice_completed' });
  assert.throws(() => set(other, {status:'done'}), { reason:'task_practice_completed' });
  assert.throws(() => set(other, {dueDate:'2026-12-02', expectedStatus:'open'}), {reason:'task_version_conflict'});
  const legacy = set(other, {title:'旧表单编辑有效完成的任务',status:'done'});
  check(legacy, 'practice');
  const different = save({title:'原本手工完成', status:'done'});
  assert.throws(() => set(different, {status:'open',practiceId}), {reason:'task_practice_completed'});
  assert.equal(taskRow(db,'a',different.id).practiceId,null);
  const activity = db.prepare('SELECT id,version FROM activities WHERE kind=\'study\'').get();
  healthAction(db, 'a', 'delete', activity);
  check(latest, 'manual');
  check(other, null);
  assert.equal(summary().todayCount, 1);
  const restored = set(latest, {status:'open'});
  const row = taskRow(db, 'a', restored.id);
  for (const key of ['goalId','courseId','practiceId','projectId','dueDate']) assert.equal(row[key], body[key]);
  assert.equal(goalProgress(db, 'a', goalId).completedTasks, 0);
  for (const bad of ['2026-02-29','2026-04-31','2026-00-08','明天'])
    assert.throws(() => set(restored, {dueDate:bad}), {status:400});
  assert.throws(() => domainAction(db, 'b', 'task.save', {id:restored.id, expectedUpdatedAt:restored.updatedAt, title:'越权修改'}), {status:404});
  const cleared = set(restored, {goalId:null,courseId:null,practiceId:null,projectId:null,dueDate:null});
  for (const key of ['goalId','courseId','practiceId','projectId','dueDate']) assert.equal(taskRow(db,'a',cleared.id)[key], null);
  assert.equal(page({view:'pending', group:'undated'}).groups[0].items[0].id, first.id);
});

test('已完成日倒序、同日创建倒序、同时间用编号正序，跨入未定日期后仍能续页', t => {
  const { db, page } = setup(t);
  const add = db.prepare(`INSERT INTO tasks(id,owner_id,title,status,due_date,created_at,updated_at)
    VALUES(?,'a',?,'done',?,?,?)`);
  const expected = [];
  for (const due of ['2026-12-02','2026-12-01',null]) {
    for (const created of ['2026-11-10','2026-11-09','2026-11-08']) {
      for (const letter of ['a','b','c','d','e','f']) {
        const id = [due,created,letter].join('-');
        add.run(id,id,due,created,created);
        expected.push(id);
      }
    }
  }
  const query = { view:'completed', group:'completed' };
  const rows = [];
  let cursor;
  do {
    const [g] = page({...query,cursor}).groups;
    assert.equal(g.count,54);
    rows.push(...ids(g.items));
    cursor = g.nextCursor;
  } while (cursor);
  assert.deepEqual(rows,expected);
});

test('计数后另一连接完成任务，当前清单仍从同一快照出行，下一次读回才换组', t => {
  const dir = mkdtempSync(join(tmpdir(), 'task-snapshot-'));
  const db = openStore(join(dir,'tasks.sqlite')), other = openStore(join(dir,'tasks.sqlite'));
  t.after(() => { db.close(); other.close(); rmSync(dir,{recursive:true,force:true}); });
  ensurePlayer(db,'owner',{timezone:zone});
  const task = domainAction(db,'owner','task.save',{title:'并发读取',dueDate:day});
  const original = db.prepare.bind(db);
  let switched = false;
  t.mock.method(db,'prepare',sql => {
    if (!switched && sql.includes('LIMIT $limit')) {
      domainAction(other,'owner','task.save',{id:task.id, expectedUpdatedAt:task.updatedAt, status:'done'});
      switched = true;
    }
    return original(sql);
  });
  const query = () => byGroup(taskPage(db,'owner',{view:'today'},{zone:'UTC',stamp}));
  const first = query();
  assert.ok(switched);
  assert.equal(first.today.count,1);
  assert.deepEqual(ids(first.today.items),[task.id]);
  const second = query();
  assert.equal(second.today.count,0);
  assert.equal(second.todayDone.count,1);
});

test('定时计划按玩家时区纳入清单，完成与恢复只修改对应场次', t => {
  const {db,act,save,page}=setup(t);
  const note=save({title:'会前准备',dueDate:day});
  const meeting=act('course.save',{title:'晚间讨论',startsAt:'2026-12-01T06:30Z',endsAt:'2026-12-01T07:00Z'});
  const query={view:'pending',includeScheduled:true};
  const pending=byGroup(page(query)).today.items;
  assert.deepEqual(new Set(ids(pending)),new Set([note.id,meeting.id]));
  const original=pending.find(row=>row.id===meeting.id);
  assert.equal(original.dueDate,day);
  assert.throws(()=>domainAction(db,'b','course.status',{id:meeting.id,status:'done',expectedUpdatedAt:original.updatedAt}),{status:404});
  act('course.status',{id:meeting.id,status:'done',expectedUpdatedAt:original.updatedAt});
  assert.throws(()=>act('course.status',{id:meeting.id,status:'open',expectedUpdatedAt:original.updatedAt}),{status:409});
  assert.deepEqual(ids(byGroup(page(query)).today.items),[note.id]);
  const [archived]=byGroup(page({...query,view:'completed'})).completed.items;
  assert.equal(archived.id,meeting.id);
  assert.equal(archived.canRestore,true);
  assert.equal(taskDay(db,'a',{date:day}).schedules[0].planStatus,'done');
  act('course.status',{id:meeting.id,status:'open',expectedUpdatedAt:archived.updatedAt});
  assert.equal(taskDay(db,'a',{date:day}).schedules[0].planStatus,'open');
});

test('计划分页先按开始时间，再列仅有日期的事项，未定日期独立收尾', t => {
  const {act, save, page} = setup(t);
  const untimed = save({title:'优先但未定时间',dueDate:day,priority:0});
  const undated = save({title:'尚未安排日期'});
  const ordered = [];
  for (let i=22; i>=0; i--) {
    const start = Date.parse(day+'T09:00:00Z') + i*60000;
    ordered.unshift(act('course.save',{title:'已定时 '+i,startsAt:new Date(start).toISOString(),
      endsAt:new Date(start+60000).toISOString(),important:Number(i%2===1)}).id);
  }
  const query = {view:'pending',includeScheduled:true};
  const first=byGroup(page(query));
  const last=byGroup(page({...query,group:'today',cursor:first.today.nextCursor})).today;
  assert.deepEqual(ids([...first.today.items,...last.items]),[...ordered,untimed.id]);
  assert.equal(last.nextCursor,null);
  assert.deepEqual(ids(first.undated.items),[undated.id]);
});

test('首页计划预览优先展示今天较早的定时事项', t => {
  const {save,summary}=setup(t);
  save({title:'去深圳',dueDate:day});
  save({title:'去广州',dueDate:day,plannedTime:'15:30'});
  const course=save({title:'上语文课',dueDate:day,plannedTime:'08:30'});
  assert.equal(summary().preview[0].id,course.id);
});

test('首页一次返回全部未定日期计划与超过 30 项的当日日程', t => {
  const {db,save,act}=setup(t);
  for (let i=0;i<7;i++) save({title:'未定日期 '+i});
  for (let i=0;i<35;i++) act('course.save',{title:'今日课程 '+i,
    startsAt:'2026-11-30T20:00:00Z',endsAt:'2026-11-30T21:00:00Z'});
  const state=readPlayerState(db,{id:'a',name:'a'},'UTC',false,Date.parse('2026-11-30T18:00:00Z'));
  assert.equal(state.taskSummary.undated.length,7);
  assert.equal(new Set(state.domains.upcoming.map(course=>course.id)).size,35);
});
