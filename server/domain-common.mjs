import { randomUUID } from 'node:crypto';
import { adjacentDay, isCalendarDay } from '../shared/calendar-week.js';
export { adjacentDay };

export function problem(status, message) {
  throw Object.assign(new Error(message), { status });
}

export const id = () => randomUUID();
export const now = () => new Date().toISOString();
export const nextStamp = (previous) =>
  new Date(Math.max(Date.now(), previous ? Date.parse(previous) + 1 : 0)).toISOString();
export const camel = (row) =>
  Object.fromEntries(
    Object.entries(row)
      .filter(([key]) => key !== 'owner_id')
      .map(([key, value]) => [
        key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()),
        value,
      ]),
  );
export function string(value, label, max = 400, required = false) {
  if (value == null) value = '';
  if (typeof value !== 'string' && typeof value !== 'number') problem(400, label + '格式无效。');
  const clean = String(value).trim();
  if ((required && !clean) || clean.length > max)
    problem(400, '请填写有效的' + label + '（最多 ' + max + ' 字）。');
  return clean;
}
export function choice(value, options, label) {
  if (!options.includes(value)) problem(400, label + '无效。');
  return value;
}
export function number(value, min, max, label, whole = false) {
  if (value == null || value === '') return null;
  if (typeof value !== 'number' && typeof value !== 'string') problem(400, label + '无效。');
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n)))
    problem(400, label + '超出范围。');
  return n;
}
export function date(value) {
  if (value == null || value === '') return null;
  if (!isCalendarDay(value)) problem(400, '日期格式有误。');
  return value;
}
export function instant(value) {
  if (value == null || value === '') return null;
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/i.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    problem(400, '请提供带时区的日期时间。');
  // Date.parse rolls a short month's day 30 or 31 into the following month.
  date(value.slice(0, 10));
  return new Date(value).toISOString();
}
const dateFormatters = new Map();
export function localDay(ts, zone) {
  if (!dateFormatters.has(zone))
    dateFormatters.set(
      zone,
      new Intl.DateTimeFormat('en-CA', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }),
    );
  return dateFormatters.get(zone).format(new Date(ts));
}

// Use civil-day boundaries, including zones that skip midnight or change their UTC offset.
export function localDayBounds(day, zone, days = 1) {
  const startOf = (localDate) => {
    const utc = Date.parse(localDate);
    let lo = utc - 86400000, hi = utc + 86400000;
    while (hi - lo > 1) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (localDay(mid, zone) < localDate) lo = mid;
      else hi = mid;
    }
    return new Date(hi).toISOString();
  };
  return [startOf(day), startOf(adjacentDay(day, days))];
}
export const zoneOf = (db, owner) =>
  db.prepare('SELECT timezone FROM players WHERE id=?').get(owner)?.timezone || 'Asia/Shanghai';
// All table and column identifiers passed to these helpers are constants in the domain handlers.
export function owned(db, owner, table, key) {
  if (key == null || key === '') return null;
  const row = db
    .prepare('SELECT * FROM ' + table + ' WHERE owner_id=? AND id=?')
    .get(owner, string(key, '编号', 100, true));
  if (!row) problem(404, '没有找到这条记录。');
  return row;
}
export function previous(db, owner, table, body) {
  const row = owned(db, owner, table, body.id);
  if (row && row.updated_at !== body.expectedUpdatedAt)
    problem(409, '记录已经改变，请刷新后再保存。');
  return row;
}
export function save(db, owner, table, row, values) {
  const cols = Object.keys(values),
    stamp = nextStamp(row?.updated_at),
    key = row?.id || id();
  if (row) {
    const { changes } = db.prepare(
      'UPDATE ' +
        table +
        ' SET ' +
        cols.map((c) => c + '=?').join(',') +
        ',updated_at=? WHERE id=? AND owner_id=? AND updated_at=?',
    ).run(...Object.values(values), stamp, key, owner, row.updated_at);
    if (changes !== 1) problem(409, '记录已经改变，请刷新后再保存。');
  } else
    db.prepare(
      'INSERT INTO ' +
        table +
        ' (id,owner_id,' +
        cols.join(',') +
        ',created_at,updated_at) VALUES (' +
        Array(cols.length + 4)
          .fill('?')
          .join(',') +
        ')',
    ).run(key, owner, ...Object.values(values), stamp, stamp);
  return { id: key };
}
