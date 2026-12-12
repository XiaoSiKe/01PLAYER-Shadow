import ICAL from 'ical.js';
import { camel, choice, date, id, instant, localDay, localDayBounds, now, number, previous, problem, save, string, zoneOf } from './domain-common.mjs';
import { mondayOf } from '../shared/calendar-week.js';

export function describeCourses(db, owner, zone, courses) {
  const routeEstimate = db.prepare(`SELECT avg(minutes) AS estimate FROM (
    SELECT a.duration_minutes AS minutes FROM courses c JOIN trip_entries e ON e.owner_id=c.owner_id AND e.course_id=c.id
    JOIN activities a ON a.owner_id=e.owner_id AND a.id=e.activity_id WHERE c.owner_id=? AND c.location=? AND a.duration_minutes>0 AND a.deleted_at IS NULL AND a.merged_into IS NULL
    ORDER BY a.local_date DESC,a.sort_time DESC,a.id DESC LIMIT 8)`);
  const byLocation = new Map();
  for (const c of courses) {
    c.localDate = localDay(c.startsAt, zone);
    if (c.location && !byLocation.has(c.location))
      byLocation.set(c.location, routeEstimate.get(owner, c.location).estimate);
    const estimate = byLocation.get(c.location);
    c.estimatedTravelMinutes = estimate == null ? c.expectedTravelMinutes : Math.round(estimate);
    c.estimatedSource =
      estimate != null ? 'history' : c.expectedTravelMinutes != null ? 'manual' : null;
  }
}

export function weeklyCourses(db, owner, zone, selectedDate) {
  const anchor = selectedDate == null ? localDay(Date.now(), zone) : date(selectedDate);
  if (!anchor) problem(400, '请选择有效的课程日期。');
  const weekStart = mondayOf(anchor);
  return { weekStart, courses:coursesInRange(db, owner, zone, weekStart, 7) };
}

export function coursesInRange(db, owner, zone, first, days) {
  const [start, end] = localDayBounds(first, zone, days);
  const courses = db.prepare(`SELECT * FROM courses WHERE owner_id=? AND cancelled=0
    AND starts_at<? AND ends_at>? ORDER BY starts_at,important DESC,id`)
    .all(owner, end, start).map(camel);
  describeCourses(db, owner, zone, courses);
  return courses;
}

const formatters = new Map();
function partsAt(ms, zone) {
  if (!formatters.has(zone))
    formatters.set(
      zone,
      new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      }),
    );
  return Object.fromEntries(
    formatters
      .get(zone)
      .formatToParts(ms)
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, Number(p.value)]),
  );
}
// Floating school timetables are interpreted in the player's zone, independently of the server zone.
function wallInstant(p, zone) {
  const naive = Date.UTC(p.year, p.month - 1, p.day, p.hour || 0, p.minute || 0, p.second || 0);
  let ms = naive;
  for (let k = 0; k < 4; k++) {
    const q = partsAt(ms, zone);
    const actual = Date.UTC(q.year, q.month - 1, q.day, q.hour, q.minute, q.second);
    if (actual === naive) return new Date(ms).toISOString();
    ms += naive - actual;
  }
  problem(400, '课表包含因夏令时跳过的时间。');
}
function toISO(time, property, zone) {
  if (!time) problem(400, '课表缺少起止时间。');
  if (time.zone && time.zone.tzid !== 'floating') return time.toJSDate().toISOString();
  return wallInstant(time, property?.getParameter('tzid') || zone);
}
const cancelled = (c) =>
  String(c.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED';
export function calendarPreview(ics, zone, allowEmpty = false) {
  if (typeof ics !== 'string' || !ics.trim() || Buffer.byteLength(ics) > 2_000_000)
    problem(400, '请选择小于 2 MB 的 ICS 课表。');
  try {
    const calendar = new ICAL.Component(ICAL.parse(ics));
    if (calendar.name !== 'vcalendar') problem(400, '文件缺少日历。');
    const components = calendar.getAllSubcomponents('vevent');
    if ((!components.length && !allowEmpty) || components.length > 2500) problem(400, '课表事件数量无效。');
    const byUid = new Map(),
      rows = [],
      series = [];
    for (const c of components) {
      const uid = string(c.getFirstPropertyValue('uid'), '课程 UID', 320, true);
      if (!byUid.has(uid)) byUid.set(uid, []);
      byUid.get(uid).push(c);
    }
    const append = (c, uid, key, start, end, inherit) => {
      const startsAt = toISO(
        start,
        c.getFirstProperty('dtstart') || inherit?.getFirstProperty('dtstart'),
        zone,
      );
      const endsAt = toISO(
        end,
        c.getFirstProperty('dtend') ||
          c.getFirstProperty('dtstart') ||
          inherit?.getFirstProperty('dtstart'),
        zone,
      );
      if (endsAt <= startsAt) problem(400, '课程结束时间应晚于开始时间。');
      rows.push({
        uid,
        key,
        title: string(
          c.getFirstPropertyValue('summary') || inherit?.getFirstPropertyValue('summary') || '课程',
          '课程名',
          300,
          true,
        ),
        location: string(
          c.getFirstPropertyValue('location') ?? inherit?.getFirstPropertyValue('location'),
          '教室',
          500,
        ),
        startsAt,
        endsAt,
      });
      if (rows.length > 6000) problem(400, '请按学期拆分课表。');
    };
    for (const [uid, group] of byUid) {
      const main = group.filter((c) => !c.hasProperty('recurrence-id'));
      if (main.length > 1) problem(400, '同一份文件有重复的日程 UID。');
      const overrides = group.filter((c) => c.hasProperty('recurrence-id'));
      const removed = overrides
        .filter(cancelled)
        .map((c) => c.getFirstPropertyValue('recurrence-id').toString());
      const entry = { uid, replace: main.length > 0, removed };
      series.push(entry);
      if (!main.length) {
        for (const c of overrides.filter((c) => !cancelled(c))) {
          const e = new ICAL.Event(c, { exceptions: [] });
          append(c, uid, e.recurrenceId.toString(), e.startDate, e.endDate);
        }
        continue;
      }
      const c = main[0];
      if (cancelled(c)) continue;
      if (
        !c.hasProperty('dtstart') ||
        (!c.hasProperty('dtend') &&
          !c.hasProperty('duration') &&
          !c.getFirstPropertyValue('dtstart').isDate)
      )
        problem(400, '课程缺少起止时间。');
      const e = new ICAL.Event(c, {
        exceptions: overrides.filter((o) => !cancelled(o)),
        strictExceptions: true,
      });
      if (!e.isRecurring()) {
        append(c, uid, 'single', e.startDate, e.endDate);
        continue;
      }
      const rules = c.getAllProperties('rrule').map((p) => p.getFirstValue());
      if (
        rules.some(
          (r) =>
            !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(r.freq) ||
            r.parts.BYSECOND ||
            r.parts.BYMINUTE ||
            r.parts.BYHOUR,
        )
      )
        problem(400, '课表仅支持按日或更长间隔重复的课程。');
      const until =
        Date.parse(toISO(e.startDate, c.getFirstProperty('dtstart'), zone)) + 370 * 86400000;
      const it = e.iterator(),
        ignore = new Set(removed);
      for (let k = 0; k < 4000; k++) {
        const occ = it.next();
        if (!occ || Date.parse(toISO(occ, c.getFirstProperty('dtstart'), zone)) > until) break;
        const key = occ.toString();
        if (ignore.has(key)) continue;
        const occurrence = e.getOccurrenceDetails(occ);
        append(occurrence.item.component, uid, key, occurrence.startDate, occurrence.endDate, c);
      }
    }
    return {
      series,
      rows,
      name:
        calendar.getFirstPropertyValue('x-wr-calname') || calendar.getFirstPropertyValue('name'),
    };
  } catch (error) {
    if (error.status) throw error;
    problem(400, '无法读取课表，请检查 ICS 时间、时区和重复规则。');
  }
}
function shifted(iso, weeks, zone) {
  if (weeks === 0) return iso;
  const p = partsAt(Date.parse(iso), zone);
  const day = new Date(Date.UTC(p.year, p.month - 1, p.day + 7 * weeks));
  return wallInstant(
    { ...p, year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate() },
    zone,
  );
}
export function courseAction(db, owner, action, b, { subscription = false } = {}) {
  if (action === 'course.status') {
    const row = previous(db,owner,'courses',b);
    if (!row || row.cancelled) problem(404,'没有找到这项计划。');
    return save(db,owner,'courses',row,{plan_status:choice(b.status,['open','done'],'计划状态')});
  }
  const zone = action === 'course-preview' && b.previewZone ? b.previewZone : zoneOf(db, owner);
  if (action === 'course-preview' || action === 'course.import') {
    const { series, rows, name } = calendarPreview(b.ics, zone, subscription);
    const calendarId = string(b.calendarId || name || '我的课表', '课表来源', 250, true);
    if (!subscription && calendarId.startsWith('subscription:')) problem(400, '请更换课表来源名。');
    if (action === 'course-preview') {
      const offset = b.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > rows.length)
        problem(400, '课表预览位置无效。');
      const end = offset + 50;
      return {
        count: rows.length,
        rows: rows.slice(offset, end),
        nextOffset: end < rows.length ? end : null,
        windowDays: 370,
      };
    }
    const cancel =
      db.prepare(`UPDATE courses SET cancelled=1,updated_at=max(?,strftime('%Y-%m-%dT%H:%M:%fZ',updated_at,'+0.001 seconds'))
      WHERE owner_id=? AND calendar_id=? AND source_uid=?
      AND cancelled=0 AND occurrence_key NOT IN (SELECT value FROM json_each(?))`);
    const cancelOne = db.prepare(
      `UPDATE courses SET cancelled=1,updated_at=max(?,strftime('%Y-%m-%dT%H:%M:%fZ',updated_at,'+0.001 seconds'))
       WHERE owner_id=? AND calendar_id=? AND source_uid=? AND occurrence_key=? AND cancelled=0`,
    );
    const stmt =
      db.prepare(`INSERT INTO courses(id,owner_id,calendar_id,source_uid,occurrence_key,title,location,starts_at,ends_at,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner_id,calendar_id,source_uid,occurrence_key) DO UPDATE SET
      title=excluded.title,location=excluded.location,starts_at=excluded.starts_at,ends_at=excluded.ends_at,
      updated_at=max(excluded.updated_at,strftime('%Y-%m-%dT%H:%M:%fZ',courses.updated_at,'+0.001 seconds')),cancelled=0
      WHERE courses.cancelled=1 OR courses.title<>excluded.title OR courses.location<>excluded.location
      OR courses.starts_at<>excluded.starts_at OR courses.ends_at<>excluded.ends_at`);
    const stamp = now();
    if (subscription) {
      db.prepare(`UPDATE courses SET cancelled=1, updated_at=max(?,strftime('%Y-%m-%dT%H:%M:%fZ',updated_at,'+0.001 seconds'))
        WHERE owner_id=? AND calendar_id=? AND cancelled=0 AND source_uid NOT IN (SELECT value FROM json_each(?))`)
        .run(stamp, owner, calendarId, JSON.stringify(series.map(group => group.uid)));
    }
    const activeKeys = new Map();
    for (const row of rows) {
      if (!activeKeys.has(row.uid)) activeKeys.set(row.uid, []);
      activeKeys.get(row.uid).push(row.key);
    }
    for (const group of series) {
      if (group.replace)
        cancel.run(
          stamp,
          owner,
          calendarId,
          group.uid,
          JSON.stringify(activeKeys.get(group.uid) || []),
        );
      else for (const key of group.removed) cancelOne.run(stamp, owner, calendarId, group.uid, key);
    }
    for (const r of rows)
      stmt.run(
        id(),
        owner,
        calendarId,
        r.uid,
        r.key,
        r.title,
        r.location,
        r.startsAt,
        r.endsAt,
        stamp,
        stamp,
      );
    return { count: rows.length, windowDays: 370 };
  }
  const old = previous(db, owner, 'courses', b),
    startsAt = instant(b.startsAt ?? old?.starts_at),
    endInput = Object.hasOwn(b, 'endsAt') ? b.endsAt : old?.ends_at,
    endsAt = instant(endInput || (startsAt && new Date(Date.parse(startsAt) + 3600000).toISOString()));
  if (!startsAt || !endsAt || endsAt <= startsAt) problem(400, '请填写有效的日程开始时间；结束时间须晚于开始时间。');
  const interval = number(b.intervalWeeks, 1, 2, '周间隔', true) ?? 1;
  const weeks = number(b.weeks, 1, 54, '教学周', true) ?? 1;
  const title = string(b.title ?? old?.title, '课程名', 300, true),
    location = string(b.location ?? old?.location, '教室', 500);
  const values = {
    title,
    location,
    important: number(b.important ?? old?.important ?? 0, 0, 1, '课程重要性', true) ?? 0,
    expected_travel_minutes: number(
      b.expectedTravelMinutes === undefined ? old?.expected_travel_minutes : b.expectedTravelMinutes,
      0,
      1440,
      '预计路程分钟',
    ),
    calendar_id: old?.calendar_id || 'manual',
    source_uid: old?.source_uid ?? null,
    occurrence_key: old?.occurrence_key || 'single',
    starts_at: startsAt,
    ends_at: endsAt,
    cancelled: 0,
  };
  if (old || weeks === 1) return save(db, owner, 'courses', old, values);
  let first,
    count = 0;
  for (let week = 0; week < weeks; week += interval) {
    const start = shifted(startsAt, week, zone);
    const end = shifted(endsAt, week, zone);
    if (end <= start) problem(400, '重复课程在部分教学周的结束时间不晚于开始时间，请调整时间或单独添加。');
    const result = save(db, owner, 'courses', null, {
      ...values,
      starts_at: start,
      ends_at: end,
    });
    first ??= result.id;
    count++;
  }
  return { id: first, count };
}
