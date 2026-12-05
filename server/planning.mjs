import { coursesInRange } from './domain-calendar.mjs';
import { currentPriority, normalPriority, validPriority } from '../shared/task-priority.js';
import { createHash } from 'node:crypto';
import { adjacentDay, camel, choice, date, localDay, localDayBounds, nextStamp, owned, problem, save, string } from './domain-common.mjs';

const practiceDone = `EXISTS (SELECT 1 FROM practice_reviews r JOIN activities a ON a.id=r.activity_id
  WHERE r.owner_id=t.owner_id AND r.practice_id=t.practice_id AND a.deleted_at IS NULL AND a.merged_into IS NULL)`;
const done = `(t.status='done' OR (t.practice_id IS NOT NULL AND ${practiceDone}))`;
const taskColumns = `t.*,(t.practice_id IS NOT NULL AND ${practiceDone}) AS practice_done`;

export function countOpenTasks(db) {
  return db.prepare(`SELECT count(*) AS n FROM active_tasks t WHERE NOT ${done}`).get().n;
}

function presentTask(row) {
  const { practiceDone, ...task } = camel(row);
  const manual = task.status === 'done';
  return {
    ...task,
    status: manual || practiceDone ? 'done' : 'open',
    completionSource: practiceDone ? (manual ? 'both' : 'practice') : (manual ? 'manual' : null),
    canComplete: !task.deletedAt && !manual && !practiceDone,
    canRestore: !task.deletedAt && manual && !practiceDone,
    dueLabel: task.dueDate ? task.dueDate + '之前' : '未定日期',
  };
}

export function taskRow(db, owner, id) {
  const row = db.prepare(`SELECT ${taskColumns} FROM active_tasks t WHERE t.owner_id=? AND t.id=?`).get(owner, id);
  return row && presentTask(row);
}

// Reports use the same completion rules as the plan list, including linked practice.
export function reportTasksForDay(db,owner,day) {
  return db.prepare(`SELECT t.title,t.planned_time AS time,CASE WHEN ${done} THEN 'done' ELSE 'open' END AS status
    FROM active_tasks t WHERE t.owner_id=? AND t.due_date=?
    ORDER BY t.planned_time IS NULL,t.planned_time,t.priority,t.id LIMIT 100`).all(owner,day);
}

export function recentTasks(db, owner, full) {
  return db.prepare(`SELECT ${taskColumns} FROM active_tasks t WHERE t.owner_id=? ORDER BY updated_at DESC,id${full ? '' : ' LIMIT 60'}`)
    .all(owner).map(presentTask);
}

export function openTasks(db, owner, { goalId, limit = 1 } = {}) {
  return db.prepare(`SELECT t.* FROM active_tasks t WHERE t.owner_id=? AND NOT ${done} ${goalId ? 'AND t.goal_id=?' : ''}
    ORDER BY t.due_date IS NULL,t.due_date,t.priority,t.created_at,t.id LIMIT ?`)
    .all(owner, ...(goalId ? [goalId] : []), limit).map(presentTask);
}

export function goalProgress(db, owner, goalId) {
  return db.prepare(`SELECT count(*) AS totalTasks,coalesce(sum(${done}),0) AS completedTasks
    FROM active_tasks t WHERE t.owner_id=? AND t.goal_id=?`).get(owner, goalId);
}

export function timedTasksForDay(db, owner, day, from, until = '23:59', limit = 12) {
  return db.prepare('SELECT t.id,t.title,t.planned_time AS plannedTime FROM active_tasks t WHERE t.owner_id=? AND t.due_date=? ' +
    'AND t.planned_time BETWEEN ? AND ? AND NOT ' + done + ' ORDER BY t.planned_time,t.id LIMIT ?').all(owner,day,from,until,limit);
}

function taskConflict(reason, message) {
  throw Object.assign(new Error(message), { status: 409, reason });
}

export function taskSave(db, owner, body) {
  const old = owned(db, owner, 'tasks', body.id);
  if (old?.deleted_at) taskConflict('task_version_conflict', '这条计划已移入回收站，请先恢复再编辑。');
  if (old && body.expectedUpdatedAt !== old.updated_at)
    taskConflict('task_version_conflict', '这条计划已更新，请核对后再保存。');
  const field = (key, column) => Object.hasOwn(body, key) ? body[key] : old?.[column];
  const link = (key, column, table) => owned(db, owner, table, field(key, column))?.id ?? null;
  let status = choice(body.status ?? old?.status ?? 'open', ['open', 'done'], '任务状态');
  const changesStatus = body.status != null;
  if (old && (changesStatus || body.expectedStatus !== undefined || body.expectedCompletionSource !== undefined)) {
    const current = taskRow(db, owner, old.id);
    if ((body.expectedStatus !== undefined && current.status !== body.expectedStatus) ||
        (body.expectedCompletionSource !== undefined && current.completionSource !== body.expectedCompletionSource))
      taskConflict('task_version_conflict', '这条计划的完成依据已更新，请核对最新状态。');
    const hasFields = ['title', 'dueDate', 'plannedTime', 'priority', 'goalId', 'courseId', 'practiceId', 'projectId'].some(key => Object.hasOwn(body, key));
    if (changesStatus && (current.completionSource === 'practice' || current.completionSource === 'both')) {
      // Older editors posted all fields, including the projected completion status.
      if (hasFields && status === current.status && body.expectedStatus === undefined && body.expectedCompletionSource === undefined)
        status = old.status;
      else taskConflict('task_practice_completed', '这条计划由练习完成，请先更正练习反馈。');
    } else if (changesStatus && !hasFields && status === old.status) {
      taskConflict('task_version_conflict', '这条计划已更新，请核对最新状态。');
    }
  }
  const priority = currentPriority(Object.hasOwn(body, 'priority') ? body.priority : old?.priority ?? normalPriority);
  if (!validPriority(priority)) problem(400, '请选择有效的计划优先级。');
  const dueDate = date(field('dueDate', 'due_date'));
  const plannedTime = field('plannedTime','planned_time') ?? null;
  if (plannedTime !== null && (typeof plannedTime !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(plannedTime))) {
    problem(400,'计划时间须为有效的小时和分钟。');
  }
  const result = save(db, owner, 'tasks', old, {
    priority,
    goal_id: link('goalId', 'goal_id', 'goals'),
    course_id: link('courseId', 'course_id', 'courses'),
    practice_id: link('practiceId', 'practice_id', 'practices'),
    project_id: string(field('projectId', 'project_id'), '社区项目编号', 160) || null,
    title: string(field('title', 'title'), '任务', 300, true),
    status,
    due_date: dueDate,
    planned_time: dueDate ? plannedTime : null,
  });
  const stored = taskRow(db, owner, result.id);
  if (old?.status === 'done' && body.status === 'open' && stored.status !== 'open')
    taskConflict('task_practice_completed', '关联练习仍有有效反馈，无法恢复为计划。');
  return { ...result, updatedAt: stored.updatedAt };
}

export function changeTaskDeletion(db, owner, body, remove) {
  const id = string(body.id, '计划编号', 100, true);
  const row = owned(db, owner, 'tasks', id);
  if (!row) problem(404, '计划不存在。');
  if (row.updated_at !== body.expectedUpdatedAt || Boolean(row.deleted_at) === remove)
    taskConflict('task_version_conflict', '这条计划已改变，请刷新后重试。');
  const updatedAt = nextStamp(row.updated_at);
  const deletedAt = remove ? updatedAt : null;
  const { changes } = db.prepare('UPDATE tasks SET deleted_at=?,updated_at=? WHERE owner_id=? AND id=? AND updated_at=?')
    .run(deletedAt, updatedAt, owner, id, row.updated_at);
  if (!changes) taskConflict('task_version_conflict', '这条计划已改变，请刷新后重试。');
  return { id, updatedAt, deletedAt };
}

const views = {
  today: ['today', 'overdue', 'todayDone'],
  pending: ['overdue', 'today', 'upcoming', 'undated'],
  completed: ['completed'],
  deleted: ['deleted'],
};
const groups = {
  today: { where: 't.due_date=$today', dateSort: false },
  overdue: { where: 't.due_date<$today', dateSort: true },
  upcoming: { where: 't.due_date>$today', dateSort: true },
  undated: { where: 't.due_date IS NULL', dateSort: false },
  todayDone: { where: 't.due_date=$today', completed: true },
  completed: { where: '1', completed: true, dateSort: true },
};

// A read-only projection for the Plan workspace. Source IDs and edit revisions
// continue to belong to their original task or calendar occurrence.
const planRows = `(
  SELECT id,owner_id,title,status,due_date,priority,created_at,updated_at,deleted_at,
    goal_id,course_id,practice_id,project_id,planned_time,NULL AS starts_at,NULL AS ends_at,
    NULL AS location,NULL AS important,NULL AS expected_travel_minutes
  FROM active_tasks WHERE owner_id=$owner
  UNION ALL
  SELECT id,owner_id,title,plan_status,plan_local_day(starts_at,$zone),CASE WHEN important=1 THEN 0 ELSE 1 END,
    created_at,updated_at,NULL,NULL,NULL,NULL,NULL,NULL,starts_at,ends_at,location,important,expected_travel_minutes
  FROM courses WHERE owner_id=$owner AND cancelled=0)`;

function taskCounts(db, owner, today, goalId, throughToday = false, planZone) {
  const counts = { today: 0, overdue: 0, upcoming: 0, undated: 0, todayDone: 0, completed: 0 };
  const params = {owner, today, ...(goalId && {goalId}), ...(planZone && {zone:planZone})};
  const rows = db.prepare(`SELECT CASE WHEN t.due_date IS NULL THEN 'undated' WHEN t.due_date<$today THEN 'overdue'
    WHEN t.due_date=$today THEN 'today' ELSE 'upcoming' END AS period, ${done} AS completed,
    count(*) AS n, count(*) FILTER (WHERE t.priority=0) AS important
    FROM ${planZone ? planRows : 'active_tasks'} t WHERE t.owner_id=$owner ${goalId ? 'AND t.goal_id=$goalId' : ''} ${throughToday ? 'AND t.due_date<=$today' : ''} GROUP BY 1,2`)
    .all(params);
  for (const row of rows) {
    if (row.completed) {
      counts.completed += row.n;
      if (row.period === 'today') counts.todayDone = row.n;
    } else {
      counts[row.period] = row.n;
      if (row.period === 'overdue') counts.importantOverdue = row.important;
    }
  }
  return counts;
}

function pageRows(db, owner, today, goalId, group, limit, after, planZone) {
  if (group === 'deleted') {
    if (after && typeof after.deletedAt !== 'string') problem(400, '回收站分页位置无效。');
    return db.prepare(`SELECT ${taskColumns} FROM tasks t WHERE t.owner_id=? AND t.deleted_at IS NOT NULL
      ${goalId ? 'AND t.goal_id=?' : ''} ${after ? 'AND (t.deleted_at<? OR (t.deleted_at=? AND t.id>?))' : ''}
      ORDER BY t.deleted_at DESC,t.id ASC LIMIT ?`)
      .all(owner, ...(goalId ? [goalId] : []), ...(after ? [after.deletedAt,after.deletedAt,after.id] : []), limit).map(presentTask);
  }
  const { where, dateSort, completed } = groups[group];
  const params = { owner, limit, ...(planZone && {zone:planZone}) };
  if (where.includes('$today')) params.today = today;
  if (goalId) params.goal = goalId;
  const keys = [];
  // Pending groups lead with timed plans. The archive keeps its date headings.
  const timedRank = ['(t.starts_at IS NULL)', 'ASC', after?.startsAt == null ? 1 : 0];
  if (planZone && !completed) keys.push(timedRank);
  if (dateSort) keys.push([completed ? "coalesce(t.due_date,'')" : 't.due_date', completed ? 'DESC' : 'ASC', after?.dueDate ?? '']);
  if (planZone) {
    if (completed) keys.push(timedRank);
    keys.push(["coalesce(t.starts_at,'')", 'ASC', after?.startsAt ?? '']);
  }
  if (!completed) keys.push(['t.priority', 'ASC', after?.priority]);
  keys.push(['t.created_at', completed ? 'DESC' : 'ASC', after?.createdAt], ['t.id', 'ASC', after?.id]);
  let seek = '';
  if (after) {
    const clauses = keys.map(([col, order, value], i) => {
      params['p' + i] = value;
      return '(' + [...keys.slice(0, i).map(([prev], j) => prev + '=$p' + j),
        col + (order === 'ASC' ? '>' : '<') + '$p' + i].join(' AND ') + ')';
    });
    seek = 'AND (' + clauses.join(' OR ') + ')';
  }
  return db.prepare(`SELECT ${taskColumns} FROM ${planZone ? planRows : 'active_tasks'} t WHERE t.owner_id=$owner ${goalId ? 'AND t.goal_id=$goal' : ''}
    AND ${where} AND ${completed ? '' : 'NOT '}${done} ${seek}
    ORDER BY ${keys.map(([col, order]) => col + ' ' + order).join(',')} LIMIT $limit`).all(params).map(presentTask);
}

function readSnapshot(db, read) {
  if (db.isTransaction) return read();
  db.exec('BEGIN');
  try {
    const value = read();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function taskSummary(db, owner, today, timezone, limit = 2, includeUndated = false) {
  return readSnapshot(db, () => {
    const counts = taskCounts(db, owner, today, null, true);
    const [start,end] = localDayBounds(today,timezone,1);
    const scheduled = db.prepare(`SELECT count(*) FILTER(WHERE starts_at<? AND plan_status='open') AS overdue,
      count(*) FILTER(WHERE starts_at>=? AND plan_status='open') AS pending,
      count(*) FILTER(WHERE starts_at>=? AND plan_status='done') AS completed
      FROM courses WHERE owner_id=? AND cancelled=0 AND starts_at<?`).get(start,start,start,owner,end);
    return { today, timezone, scheduled:{...scheduled}, todayCount: counts.today, overdueCount: counts.overdue, importantOverdueCount: counts.importantOverdue || 0, todayDoneCount: counts.todayDone,
      ...(includeUndated && { undated:pageRows(db, owner, today, null, 'undated', limit) }),
      preview: counts.today ? db.prepare(`SELECT ${taskColumns} FROM active_tasks t
        WHERE t.owner_id=? AND t.due_date=? AND NOT ${done}
        ORDER BY t.planned_time IS NULL,t.planned_time,t.priority,t.created_at,t.id LIMIT ?`)
        .all(owner,today,limit).map(presentTask) : [] };
  });
}

function readCursor(cursor, scope) {
  if (!cursor) return null;
  let value;
  try {
    if (cursor.length > 1200) throw new Error();
    value = JSON.parse(Buffer.from(cursor, 'base64url').toString());
  } catch { problem(400, '计划分页位置无效。'); }
  if (!value || typeof value.id !== 'string' || typeof value.createdAt !== 'string' ||
      (value.dueDate !== null && typeof value.dueDate !== 'string')) problem(400, '计划分页位置无效。');
  if (value.scope !== scope) taskConflict('task_cursor_expired', '日期或筛选已变更，请重新读取计划。');
  if (!validPriority(value.priority)) taskConflict('task_cursor_expired', '排序已更新，请重新读取计划。');
  return value;
}

function readTaskView(db, owner, goalId, { zone, stamp = Date.now() }, read) {
  return readSnapshot(db, () => {
    const timezone = db.prepare('SELECT timezone FROM players WHERE id=?').get(owner)?.timezone || zone || 'Asia/Shanghai';
    if (goalId) owned(db, owner, 'goals', goalId);
    return read(localDay(stamp, timezone), timezone);
  });
}

const dayOrder = "(status='done' OR practice_done),priority,created_at,id";

export function taskTimeline(db, owner, { start, goalId } = {}, clock = {}) {
  return readTaskView(db, owner, goalId, clock, (today, timezone) => {
    const first = date(start) ?? today;
    const days = Array.from({ length: 7 }, (_, n) => ({ date: date(adjacentDay(first, n)), count: 0, items: [] }));
    const rows = db.prepare(`WITH scoped AS (
      SELECT ${taskColumns} FROM active_tasks t WHERE t.owner_id=? AND t.due_date BETWEEN ? AND ? ${goalId ? 'AND t.goal_id=?' : ''}
    ), ranked AS (
      SELECT scoped.*,count(*) OVER (PARTITION BY due_date) AS total,
        row_number() OVER (PARTITION BY due_date ORDER BY ${dayOrder}) AS position FROM scoped
    ) SELECT * FROM ranked WHERE position<=2 ORDER BY due_date,position`)
      .all(owner, first, days.at(-1).date, ...(goalId ? [goalId] : []));
    const byDate = new Map(days.map(day => [day.date, day]));
    for (const { total, position, ...row } of rows) {
      const day = byDate.get(row.due_date);
      day.count = total;
      day.items.push(presentTask(row));
    }
    if (!goalId) {
      for (const course of coursesInRange(db, owner, timezone, first, 7)) {
        const endDay = localDay(Date.parse(course.endsAt) - 1, timezone);
        for (const slot of days) {
          if (slot.date >= course.localDate && slot.date <= endDay) (slot.schedules ??= []).push(course);
        }
      }
    }
    return { today, timezone, start: first, days };
  });
}

function orderedTaskPage(db, owner, kind, value, goalId, cursor, clock) {
  return readTaskView(db, owner, goalId, clock, (today, timezone) => {
    const scope = createHash('sha256').update(JSON.stringify([owner, kind, value, goalId || null, timezone, today])).digest('base64url');
    const after = readCursor(cursor, scope);
    if (after && ![0, 1].includes(after.completed)) problem(400, '计划分页位置无效。');
    const condition = kind === 'day' ? 't.due_date=?' : 'instr(lower(t.title),lower(?))>0';
    const filter = `t.owner_id=? AND ${condition} ${goalId ? 'AND t.goal_id=?' : ''}`;
    const params = [owner, value, ...(goalId ? [goalId] : [])];
    const { count } = db.prepare(`SELECT count(*) AS count FROM active_tasks t WHERE ${filter}`).get(...params);
    const items = db.prepare(`WITH scoped AS (SELECT ${taskColumns} FROM active_tasks t WHERE ${filter})
      SELECT * FROM scoped ${after ? `WHERE (${dayOrder})>(?,?,?,?)` : ''}
      ORDER BY ${dayOrder} LIMIT 21`).all(...params, ...(after ? [after.completed, after.priority, after.createdAt, after.id] : [])).map(presentTask);
    let nextCursor = null;
    if (items.length > 20) {
      items.pop();
      const { id, dueDate, priority, createdAt, status } = items.at(-1);
      nextCursor = Buffer.from(JSON.stringify({ scope, id, dueDate, priority, createdAt, completed: Number(status === 'done') })).toString('base64url');
    }
    return { today, timezone, count, items, nextCursor };
  });
}

export function taskDay(db, owner, { date: selectedDate, goalId, cursor } = {}, clock = {}) {
  const day = date(selectedDate);
  if (!day) problem(400, '请选择计划日期。');
  const page = orderedTaskPage(db, owner, 'day', day, goalId, cursor, clock);
  const schedules = !goalId && !cursor ? coursesInRange(db, owner, page.timezone, day, 1) : [];
  return { ...page, date: day, ...(schedules.length ? { schedules } : {}) };
}

export function taskSearch(db, owner, { q, goalId, cursor } = {}, clock = {}) {
  const query = string(q, '计划搜索词', 300, true);
  return { ...orderedTaskPage(db, owner, 'search', query, goalId, cursor, clock), query, goalId: goalId || null };
}

export function taskPage(db, owner, { view = 'today', group, goalId, cursor, includeScheduled } = {}, { zone, stamp = Date.now() } = {}) {
  if (!Object.hasOwn(views, view) || (group != null && !views[view].includes(group)) || (cursor && !group))
    problem(400, '计划视图或分组无效。');
  return readTaskView(db, owner, goalId, { zone, stamp }, (today, timezone) => {
    const planZone = includeScheduled && !goalId && ['pending','completed'].includes(view) ? timezone : undefined;
    const counts = view === 'deleted' ? db.prepare(`SELECT count(*) AS deleted FROM tasks WHERE owner_id=? AND deleted_at IS NOT NULL
      ${goalId ? 'AND goal_id=?' : ''}`).get(owner, ...(goalId ? [goalId] : [])) : taskCounts(db, owner, today, goalId,false,planZone);
    const page = (group ? [group] : views[view]).map(key => {
      const scope = createHash('sha256').update(JSON.stringify([owner, view, key, goalId || null, timezone, today, ...(planZone ? ['timed-plans-first'] : [])])).digest('base64url');
      const after = readCursor(cursor, scope);
      if (planZone && after && after.startsAt !== null && typeof after.startsAt !== 'string')
        problem(400, '计划分页位置无效。');
      const items = counts[key] && (group || key !== 'todayDone') ? pageRows(db, owner, today, goalId, key, 21, after,planZone) : [];
      let nextCursor = null;
      if (items.length > 20) {
        items.pop();
        const { id, dueDate, priority, createdAt, deletedAt, startsAt } = items.at(-1);
        nextCursor = Buffer.from(JSON.stringify({ scope, id, dueDate, priority, createdAt, ...(planZone && {startsAt}), ...(key === 'deleted' && {deletedAt}) })).toString('base64url');
      }
      return { key, count: counts[key], items, nextCursor };
    });
    return { today, timezone, view, goalId: goalId || null, groups: page };
  });
}
