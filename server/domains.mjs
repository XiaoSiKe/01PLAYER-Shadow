import { changeTaskDeletion, recentTasks, openTasks, goalProgress, taskSave } from './planning.mjs';
import { createEmptyCard, fsrs, Rating } from 'ts-fsrs';
import { achievementView, flushRewards, markRewards } from './rewards.mjs';
import { healthAction } from './health.mjs';
import { survivalChapter } from './survival.mjs';
import {
  camel,
  choice,
  date,
  id,
  instant,
  localDay,
  now,
  nextStamp,
  number,
  owned,
  previous,
  problem,
  save,
  string,
  zoneOf,
} from './domain-common.mjs';
import { courseAction, describeCourses } from './domain-calendar.mjs';
import { socialAction, socialActions, socialView } from './domain-social.mjs';
import { replaceDecisionEvidence } from './decision-evidence.mjs';

const schedule = fsrs({ enable_fuzz: false });
const ratings = { again: Rating.Again, hard: Rating.Hard, good: Rating.Good, easy: Rating.Easy };
const live = 'a.deleted_at IS NULL AND a.merged_into IS NULL';
const ownRef = (db, user, table, key) => owned(db, user, table, key)?.id ?? null;
function fact(db, owner, kind, title, b, notes = '') {
  const startedAt = instant(b.occurredAt || b.startedAt);
  const durationMinutes = number(b.minutes, 0, 10080, '时长');
  const endedAt =
    startedAt && durationMinutes != null
      ? new Date(Date.parse(startedAt) + durationMinutes * 60000).toISOString()
      : null;
  return healthAction(db, owner, 'log', {
    kind,
    title,
    notes,
    ...(startedAt ? { startedAt } : {}),
    ...(endedAt ? { endedAt } : {}),
    ...(durationMinutes != null ? { durationMinutes } : {}),
    ...(b.localDate ? { localDate: date(b.localDate) } : {}),
    ...(b.period ? { period: b.period } : {}),
    ...(b.outingId ? { outingId: b.outingId } : {}),
    ...(b.sharedGoalId ? { sharedGoalId: b.sharedGoalId } : {}),
  });
}
function archiveGoal(db, goal) {
  db.prepare(
    'INSERT INTO goal_revisions(owner_id,goal_id,title,reason,next_step,criteria,status,recorded_at) VALUES(?,?,?,?,?,?,?,?)',
  ).run(
    goal.owner_id,
    goal.id,
    goal.title,
    goal.reason,
    goal.next_step,
    goal.criteria,
    goal.status,
    now(),
  );
}
function goalSave(db, owner, b) {
  const old = previous(db, owner, 'goals', b);
  const values = {
    title: string(b.title ?? old?.title, '主线', 300, true),
    reason: string(b.reason ?? old?.reason, '选择理由', 2000),
    next_step: string(b.nextStep ?? old?.next_step, '下一步', 1000),
    criteria: string(b.criteria ?? old?.criteria, '完成标准', 1000),
    status: choice(b.status ?? old?.status ?? 'active', ['active', 'paused', 'done'], '主线状态'),
  };
  if (values.status === 'active') {
    const current = db
      .prepare("SELECT * FROM goals WHERE owner_id=? AND status='active' AND id<>?")
      .get(owner, old?.id || '');
    if (current) {
      archiveGoal(db, current);
      db.prepare("UPDATE goals SET status='paused',updated_at=? WHERE id=?").run(
        nextStamp(current.updated_at),
        current.id,
      );
    }
  }
  if (old) archiveGoal(db, old);
  return save(db, owner, 'goals', old, values);
}
function reflectionAction(db, owner, a, b) {
  const stamp = now(),
    zone = zoneOf(db, owner),
    day = localDay(stamp, zone);
  const row = db
    .prepare(
      `SELECT r.*,a.notes AS answer,a.version,a.deleted_at FROM reflections r JOIN activities a ON a.id=r.activity_id
    WHERE r.owner_id=? AND r.local_date=?`,
    )
    .get(owner, day);
  if (a === 'reflection.save') {
    const answer = string(b.answer, '今天的思考', 4000, true);
    if (row) {
      if (!row.deleted_at && row.updated_at !== b.expectedUpdatedAt)
        problem(409, '今天的回答已被修改，请重新打开。');
      const version = row.deleted_at
        ? healthAction(db, owner, 'restore', { id: row.activity_id, version: row.version }).version
        : row.version;
      healthAction(db, owner, 'update', { id: row.activity_id, version, notes: answer });
      db.prepare(
        'UPDATE reflections SET updated_at=?,plan_confirmed=?,review_confirmed=? WHERE id=?',
      ).run(
        nextStamp(row.updated_at),
        row.deleted_at ? 0 : row.plan_confirmed,
        row.deleted_at ? 0 : row.review_confirmed,
        row.id,
      );
      return { id: row.id, activityId: row.activity_id, localDate: day };
    }
    const entry = fact(db, owner, 'reflection', '今日思考', { localDate: day }, answer);
    const key = id();
    db.prepare(
      'INSERT INTO reflections(id,owner_id,local_date,timezone,activity_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
    ).run(key, owner, day, zone, entry.id, stamp, stamp);
    return { id: key, activityId: entry.id, localDate: day };
  }
  const mode = choice(b.mode, ['plan', 'review'], '确认类型');
  if (row?.deleted_at || !row?.answer?.trim()) problem(409, '请先用自己的一句话回答今天的问题。');
  if (
    mode === 'plan' &&
    !db.prepare("SELECT 1 FROM goals WHERE owner_id=? AND status='active'").get(owner)
  )
    problem(409, '请先写下自己的主线，也可以给自己一条探索方向。');
  const column = mode === 'plan' ? 'plan_confirmed' : 'review_confirmed';
  db.prepare('UPDATE reflections SET ' + column + '=1,updated_at=? WHERE id=?').run(
    nextStamp(row.updated_at),
    row.id,
  );
  return { id: row.id, localDate: day, mode };
}
function decisionSave(db, owner, b) {
  const old = previous(db, owner, 'decisions', b),
    opts = b.options ?? JSON.parse(old?.options || '[]');
  if (!Array.isArray(opts) || opts.length > 24) problem(400, '请选择至多 24 个选项。');
  const title = string(b.title ?? old?.title, '决定', 235, true),
    reason = string(b.reason ?? old?.reason, '理由', 4000),
    selected = string(b.choice ?? old?.choice, '选择', 1000),
    result = string(b.result ?? old?.result, '结果', 4000),
    nextStep = string(b.nextStep ?? old?.next_step, '下一步行动', 1000);
  let activityId = old?.activity_id || null;
  if (activityId || selected || result) {
    const notes = [
      selected && '选择 · ' + selected,
      reason && '理由 · ' + reason,
      result && '后来 · ' + result,
    ]
      .filter(Boolean)
      .join('\n');
    if (activityId) {
      const event = db
        .prepare('SELECT * FROM activities WHERE owner_id=? AND id=?')
        .get(owner, activityId);
      if (event.deleted_at) problem(409, '先在回收站恢复这条决定。');
      healthAction(db, owner, 'update', { id: activityId, version: event.version, title, notes });
    } else activityId = fact(db, owner, 'decision', title, {}, notes).id;
  }
  const saved = save(db, owner, 'decisions', old, {
    title,
    options: JSON.stringify(opts.map((o) => string(o, '选项', 500, true))),
    reason,
    choice: selected,
    result,
    review_date: date(b.reviewDate ?? old?.review_date),
    next_step: nextStep,
    activity_id: activityId,
  });
  if (b.evidenceIds !== undefined) replaceDecisionEvidence(db, owner, saved.id, b.evidenceIds);
  return saved;
}
function vehicleSave(db, owner, b) {
  const old = previous(db, owner, 'vehicles', b);
  return save(db, owner, 'vehicles', old, {
    name: string(b.name ?? old?.name, '载具名', 160, true),
    kind: string(b.kind ?? old?.kind ?? '自行车', '类型', 80, true),
    parking: string(b.parking ?? old?.parking, '停车点', 400),
    battery: number(b.battery ?? old?.battery, 0, 100, '电量'),
    pickup_at: instant(b.pickupAt ?? old?.pickup_at),
  });
}
function tripAdd(db, owner, b) {
  const vehicle = owned(db, owner, 'vehicles', b.vehicleId),
    course = owned(db, owner, 'courses', b.courseId);
  const mode = string(b.mode || vehicle?.kind || '步行', '出行方式', 80, true),
    arrival = string(b.parking ?? b.arrival, '到达地点', 400);
  const title = string(
    b.description || mode + (arrival ? '去' + arrival : ''),
    '出行记录',
    300,
    true,
  );
  const ride = /骑|自行车|单车|电动|cycle|bike|ride/i.test(mode);
  const entry = fact(db, owner, ride ? 'ride' : 'travel', title, b);
  db.prepare(
    'INSERT INTO trip_entries(activity_id,owner_id,vehicle_id,course_id,mode,arrival,distance_km) VALUES(?,?,?,?,?,?,?)',
  ).run(
    entry.id,
    owner,
    vehicle?.id ?? null,
    course?.id ?? null,
    mode,
    arrival,
    number(b.distanceKm, 0, 100000, '里程'),
  );
  return { id: entry.id };
}
function bookSave(db, owner, b) {
  const old = previous(db, owner, 'books', b);
  return save(db, owner, 'books', old, {
    title: string(b.title ?? old?.title, '书名或文章名', 300, true),
    kind: string(b.kind ?? old?.kind ?? '书籍', '阅读类型', 80),
    progress: string(b.progress ?? old?.progress, '书签', 200),
    status: choice(
      b.status ?? old?.status ?? 'reading',
      ['reading', 'finished', 'paused'],
      '阅读状态',
    ),
  });
}
function readingAdd(db, owner, b) {
  const book = owned(db, owner, 'books', string(b.bookId, '书籍', 100, true));
  const progress = string(b.progress, '书签', 200),
    note = string(b.note, '阅读想法', 3000);
  const activity = fact(db, owner, 'reading', '阅读《' + book.title + '》', b, note);
  db.prepare('INSERT INTO reading_entries VALUES(?,?,?,?)').run(
    activity.id,
    owner,
    book.id,
    progress,
  );
  return { id: activity.id };
}
function excerptAdd(db, owner, b) {
  const book = owned(db, owner, 'books', string(b.bookId, '书籍', 100, true)),
    goalId = ownRef(db, owner, 'goals', b.goalId),
    key = id();
  db.prepare('INSERT INTO excerpts VALUES(?,?,?,?,?,?,?)').run(
    key,
    owner,
    book.id,
    goalId,
    string(b.quote, '摘录', 8000, true),
    string(b.note, '批注', 4000),
    now(),
  );
  return { id: key };
}
function skillSave(db, owner, b) {
  const old = previous(db, owner, 'skills', b);
  return save(db, owner, 'skills', old, {
    title: string(b.title ?? old?.title, '能力目标', 300, true),
    goal_id: ownRef(db, owner, 'goals', b.goalId ?? old?.goal_id),
  });
}
// Replay the immutable feedback sequence against currently visible facts. Correcting or
// withdrawing an earlier review changes every later interval, including the next due date.
function reviewState(db, owner, practiceId, createdAt) {
  let card = createEmptyCard(new Date(createdAt));
  const history = db
    .prepare(
      `SELECT r.feedback,r.reviewed_at FROM practice_reviews r JOIN activities a
    ON a.id=r.activity_id AND a.owner_id=r.owner_id WHERE r.owner_id=? AND r.practice_id=? AND ${live}
    ORDER BY r.reviewed_at,r.rowid`,
    )
    .all(owner, practiceId);
  for (const review of history)
    card = schedule.next(card, new Date(review.reviewed_at), ratings[review.feedback]).card;
  return card;
}
function practiceView(db, owner, full, id) {
  const byDue = ' ORDER BY due_hint,id';
  const select = 'SELECT * FROM practices WHERE owner_id=?';
  const list = id ? [owned(db, owner, 'practices', id)] : full
    ? db.prepare(select + byDue).all(owner)
    : [
        ...db.prepare(select + ' AND cache_card IS NOT NULL' + byDue + ' LIMIT 60').all(owner),
        ...db.prepare(select + ' AND cache_card IS NULL').all(owner),
      ];
  const last =
    db.prepare(`SELECT r.feedback,a.notes FROM practice_reviews r JOIN activities a ON a.id=r.activity_id
    WHERE r.owner_id=? AND r.practice_id=? AND ${live} ORDER BY r.reviewed_at DESC,r.rowid DESC LIMIT 1`);
  const rows = list
    .map((raw) => {
      const { cacheCard, dueHint, ...row } = camel(raw);
      const dueAt = cacheCard
        ? dueHint
        : new Date(reviewState(db, owner, row.id, row.createdAt).due).toISOString();
      const review = last.get(owner, row.id);
      return {
        ...row,
        dueAt,
        feedback: review?.feedback || null,
        evidence: review?.notes ?? row.evidence,
      };
    })
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.id.localeCompare(b.id));
  return full ? rows : rows.slice(0, 60);
}
export function practiceDetail(db, owner, id) {
  return practiceView(db, owner, false, string(id, '练习编号', 100, true))[0];
}
function practiceAdd(db, owner, b) {
  const old = previous(db, owner, 'practices', b);
  const excerpt = owned(db, owner, 'excerpts', b.excerptId ?? old?.excerpt_id),
    skill = owned(db, owner, 'skills', b.skillId ?? old?.skill_id);
  const goalId = ownRef(
    db,
    owner,
    'goals',
    b.goalId ?? old?.goal_id ?? excerpt?.goal_id ?? skill?.goal_id,
  );
  const courseId = ownRef(db, owner, 'courses', b.courseId ?? old?.course_id);
  const title = string(b.title ?? old?.title, '练习', 300, true),
    evidence = string(b.evidence ?? old?.evidence, '练习作品', 3000);
  const stamp = now(),
    feedback = b.feedback ? choice(b.feedback, Object.keys(ratings), '学习反馈') : null;
  if ((old || b.sharedGoalId) && !feedback) problem(400, '请选自己这次练习的掌握情况。');
  let card = old
    ? old.cache_card
      ? JSON.parse(old.cache_card)
      : reviewState(db, owner, old.id, old.created_at)
    : createEmptyCard(new Date(stamp));
  if (feedback) card = schedule.next(card, new Date(stamp), ratings[feedback]).card;
  const result = save(db, owner, 'practices', old, {
    cache_card: JSON.stringify(card),
    due_hint: new Date(card.due).toISOString(),
    skill_id: skill?.id ?? null,
    excerpt_id: excerpt?.id ?? null,
    course_id: courseId,
    goal_id: goalId,
    title,
    evidence: feedback ? old?.evidence || '' : evidence,
  });
  if (feedback) {
    const entry = fact(db, owner, 'study', title, b, evidence);
    db.prepare('INSERT INTO practice_reviews VALUES(?,?,?,?,?)').run(
      entry.id,
      owner,
      result.id,
      feedback,
      stamp,
    );
  }
  return result;
}
function journalAdd(db, owner, b) {
  const title = string(b.title, '日记标题', 300, true),
    text = string(b.text, '日记', 12000),
    kind = string(b.kind || '日记', '分类', 80, true);
  const event = fact(db, owner, 'journal', title, b, text),
    key = id();
  db.prepare('INSERT INTO journals VALUES(?,?,?,?,?)').run(key, owner, event.id, kind, now());
  return { id: key, activityId: event.id };
}
function perform(db, owner, a, b) {
  if (a === 'goal.save') return goalSave(db, owner, b);
  if (a === 'task.save') return taskSave(db, owner, b);
  if (a === 'task.delete' || a === 'task.restore') return changeTaskDeletion(db, owner, b, a === 'task.delete');
  if (a === 'reflection.save' || a === 'day.confirm') return reflectionAction(db, owner, a, b);
  if (a === 'decision.save') return decisionSave(db, owner, b);
  if (['course.save', 'course-preview', 'course.import'].includes(a))
    return courseAction(db, owner, a, b);
  if (a === 'vehicle.save') return vehicleSave(db, owner, b);
  if (a === 'trip.add') return tripAdd(db, owner, b);
  if (a === 'book.save') return bookSave(db, owner, b);
  if (a === 'reading.add') return readingAdd(db, owner, b);
  if (a === 'excerpt.add') return excerptAdd(db, owner, b);
  if (a === 'skill.save') return skillSave(db, owner, b);
  if (a === 'practice.add') return practiceAdd(db, owner, b);
  if (a === 'journal.add') return journalAdd(db, owner, b);
  if (a === 'achievement.define' || a === 'achievement.claim')
    problem(410, '成就由系统依据记录自动解锁。');
  if (socialActions.has(a)) return socialAction(db, owner, a, b);
  problem(404, '没有这个玩家操作。');
}

export function domainAction(db, owner, a, b = {}) {
  if (a === 'course-preview') return perform(db, owner, a, b);
  const write = () => {
    const result = perform(db, owner, a, b);
    // Posts and their reactions do not contribute to the achievement catalog.
    if (!a.startsWith('square.')) markRewards(db, owner);
    return result;
  };
  if (db.isTransaction) return write();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = write();
    flushRewards(db);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
export function liveDomainFields(db, owner, { full = false, sparseAchievements = false } = {}) {
  return {
    relationships: socialView(db, owner, 'relationships', full),
    sharedGoals: socialView(db, owner, 'shared_items', full, 'goal'),
    shares: socialView(db, owner, 'shared_items', full, 'other'),
    achievements: achievementView(db, owner, { sparse: sparseAchievements }),
    survivalChapterAt: survivalChapter(db, owner),
  };
}
export function domainView(
  db,
  owner,
  {
    full = false,
    sparseAchievements = false,
    includeLive = true,
    zone = zoneOf(db, owner),
    stamp = now(),
  } = {},
) {
  const limit = full ? '' : ' LIMIT 60';
  const rows = (sql, ...args) =>
    db
      .prepare(sql)
      .all(owner, ...args)
      .map(camel);
  const simple = (table, order = 'created_at DESC,id') =>
    rows('SELECT * FROM ' + table + ' WHERE owner_id=? ORDER BY ' + order + limit);
  const tasks = recentTasks(db, owner, full);
  const [priorityTask] = full ? [] : openTasks(db, owner);
  const goals = simple('goals', "(status='active') DESC,updated_at DESC,id");
  for (const goal of goals) Object.assign(goal, goalProgress(db, owner, goal.id));
  const mainlineTask = !full && goals[0]?.status === 'active'
    ? openTasks(db, owner, { goalId: goals[0].id })[0] : null;
  const courseSQL = 'SELECT * FROM courses WHERE owner_id=? AND cancelled=0';
  const future = rows(
    courseSQL + ' AND ends_at>=? ORDER BY starts_at,important DESC,id LIMIT ' + (full ? 30 : 60),
    stamp,
  );
  const upcoming = future.slice(0, 30);
  const courses = full
    ? rows(courseSQL + ' ORDER BY starts_at,id')
    : [
        ...future,
        ...(future.length < 60
          ? rows(
              courseSQL + ' AND ends_at<? ORDER BY starts_at DESC,id LIMIT ' + (60 - future.length),
              stamp,
            )
          : []),
      ]
        .slice(0, 60)
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
  describeCourses(db, owner, zone, new Set([...upcoming, ...courses]));
  const vehicles = rows(
    `SELECT v.*,
    COALESCE((SELECT SUM(e.distance_km) FROM trip_entries e JOIN activities a ON a.id=e.activity_id
      WHERE e.owner_id=v.owner_id AND e.vehicle_id=v.id AND ${live}),0) AS distance_km,
    (SELECT e.arrival FROM trip_entries e JOIN activities a ON a.id=e.activity_id
      WHERE e.owner_id=v.owner_id AND e.vehicle_id=v.id AND e.arrival<>'' AND ${live}
      AND COALESCE(a.ended_at,a.started_at,a.local_date||'T23:59:59Z')>=v.updated_at
      ORDER BY a.local_date DESC,COALESCE(a.ended_at,a.started_at,a.created_at) DESC,a.id DESC LIMIT 1) AS latest_parking
    FROM vehicles v WHERE v.owner_id=? ORDER BY v.updated_at DESC,v.id` + limit,
  ).map(({ latestParking, ...v }) => ({ ...v, parking: latestParking ?? v.parking }));
  const books = rows(
    `SELECT b.*,(SELECT e.progress FROM reading_entries e JOIN activities a ON a.id=e.activity_id
    WHERE e.owner_id=b.owner_id AND e.book_id=b.id AND e.progress<>'' AND ${live}
    AND COALESCE(a.ended_at,a.started_at,a.local_date||'T23:59:59Z')>=b.updated_at
    ORDER BY a.local_date DESC,COALESCE(a.ended_at,a.started_at,a.created_at) DESC,a.id DESC LIMIT 1) AS latest_progress
    FROM books b WHERE b.owner_id=? ORDER BY b.updated_at DESC,b.id` + limit,
  ).map(({ latestProgress, ...b }) => ({ ...b, progress: latestProgress ?? b.progress }));
  const journalColumns = 'j.id,j.kind,j.activity_id,a.title,a.notes AS text,a.local_date,j.created_at';
  const journalOrder = ' ORDER BY a.local_date DESC,j.created_at DESC,j.id';
  let journals;
  if (!full) {
    // Probe at most 120 recent activities through the timeline index. Exclude the
    // boundary day so another journal from that day can never displace a result.
    const boundary = db.prepare(`SELECT local_date FROM activities a WHERE owner_id=? AND ${live}
      ORDER BY local_date DESC,sort_time DESC,id DESC LIMIT 1 OFFSET 120`).get(owner);
    if (boundary) {
      const recent = rows(`SELECT ${journalColumns} FROM activities a INDEXED BY activity_timeline
        CROSS JOIN journals j ON j.activity_id=a.id AND j.owner_id=a.owner_id
        WHERE a.owner_id=? AND ${live} AND a.local_date>?` + journalOrder + limit, boundary.local_date);
      if (recent.length === 60) journals = recent;
    }
  }
  // Sparse or backdated journals and full exports still traverse the journal index.
  journals ??= rows(`SELECT ${journalColumns} FROM journals j JOIN activities a
    ON a.owner_id=j.owner_id AND a.id=j.activity_id WHERE j.owner_id=? AND ${live}` + journalOrder + limit);
  return {
    goals,
    tasks,
    ...(!full && { priorityTask: priorityTask ?? null, mainlineTask: mainlineTask ?? null }),
    reflections: rows(
      `SELECT r.*,a.notes AS answer FROM reflections r JOIN activities a ON a.id=r.activity_id WHERE r.owner_id=? AND ${live} ORDER BY r.local_date DESC,r.id` +
        limit,
    ).map((r) => ({
      ...r,
      planConfirmed: !!r.planConfirmed,
      reviewConfirmed: !!r.reviewConfirmed,
    })),
    decisions: rows(
      'SELECT d.*,a.local_date,EXISTS(SELECT 1 FROM decision_evidence e WHERE e.owner_id=d.owner_id AND e.decision_id=d.id) AS has_evidence FROM decisions d LEFT JOIN activities a ON a.id=d.activity_id WHERE d.owner_id=? AND (d.activity_id IS NULL OR (a.deleted_at IS NULL AND a.merged_into IS NULL)) ORDER BY d.updated_at DESC,d.id' +
        limit,
    ).map((r) => ({ ...r, options: JSON.parse(r.options) })),
    courses,
    upcoming,
    vehicles,
    books,
    excerpts: simple('excerpts'),
    skills: simple('skills'),
    practices: practiceView(db, owner, full),
    journals,
    ...(includeLive ? liveDomainFields(db, owner, { full, sparseAchievements }) : {}),
  };
}
