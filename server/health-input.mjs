import { createHash } from 'node:crypto';
import { parse } from 'csv-parse/sync';
import { date, instant, problem } from './domain-common.mjs';

export const healthMetrics = ['life', 'energy', 'satiety', 'recovery'];
export const sourceHash = (fields) =>
  createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const formats = new Map();
function formatter(tz) {
  if (!formats.has(tz)) {
    try {
      const f = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      });
      if (formats.size > 256) formats.clear();
      formats.set(tz, f);
    } catch {
      problem(400, '时区无效。');
    }
  }
  return formats.get(tz);
}
export function localTimestamp(value, tz) {
  const p = Object.fromEntries(
    formatter(tz)
      .formatToParts(new Date(value))
      .map((x) => [x.type, x.value]),
  );
  return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':' + p.second;
}
function text(value, max, label, required = false) {
  if (value == null && !required) return '';
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim()))
    problem(400, label + '无效。');
  return value.trim();
}
function numeric(value, max, label, integer = false) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') problem(400, label + '无效。');
  if (typeof value === 'string' && !/^\d+(?:\.\d+)?$/.test(value.trim()))
    problem(400, label + '无效。');
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > max || (integer && !Number.isInteger(n)))
    problem(400, label + '无效。');
  return n;
}
const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
function csvTime(v, tz) {
  const s = text(v, 100, '训练时间', true);
  if (/(?:Z|[+-]\d\d:\d\d)$/i.test(s)) return instant(s.replace(' ', 'T'));
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  let year, mo, day, hour, min, sec, ampm;
  if (m) [, year, mo, day, hour, min, sec] = m;
  else {
    m = s.match(
      /^(?:(\d{1,2})\s+([a-z]{3,9})|([a-z]{3,9})\s+(\d{1,2}),?)\s+(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d\d))?\s*(am|pm)?$/i,
    );
    if (!m) problem(400, '无法识别训练时间，请核对导出格式。');
    day = m[1] || m[4];
    mo = months.indexOf((m[2] || m[3]).slice(0, 3).toLowerCase()) + 1;
    year = m[5];
    hour = m[6];
    min = m[7];
    sec = m[8];
    ampm = m[9];
  }
  if (ampm) {
    if (+hour < 1 || +hour > 12) problem(400, '训练时间无效。');
    hour = (+hour % 12) + (/pm/i.test(ampm) ? 12 : 0);
  }
  const two = (n) => String(n).padStart(2, '0');
  const local =
    year + '-' + two(mo) + '-' + two(day) + 'T' + two(hour) + ':' + min + ':' + two(sec || 0);
  const target = Date.parse(local + 'Z');
  if (!Number.isFinite(target) || new Date(target).toISOString().slice(0, 19) !== local)
    problem(400, '训练日期或时间无效。');
  const offsets = new Set(
    [-86400000, 0, 86400000].map(
      (d) => Date.parse(localTimestamp(target + d, tz) + 'Z') - (target + d),
    ),
  );
  const candidates = [...offsets]
    .map((offset) => target - offset)
    .filter((ms) => localTimestamp(ms, tz) === local);
  if (candidates.length !== 1) problem(400, '训练时间处于夏令时切换区间，请提供含时区偏移的时间。');
  return new Date(candidates[0]).toISOString();
}
export function normalizeActivityInput(b, tz) {
  const timezone = text(b.timezone ?? tz, 100, '时区', true);
  formatter(timezone);
  const startedAt = instant(b.startedAt),
    endedAt = instant(b.endedAt);
  if (endedAt && (!startedAt || endedAt < startedAt)) problem(400, '结束时间应在开始时间之后。');
  const localDate = date(
    b.localDate ?? localTimestamp(startedAt ?? Date.now(), timezone).slice(0, 10),
  );
  if (!localDate) problem(400, '日期无效。');
  if (startedAt && localTimestamp(startedAt, timezone).slice(0, 10) !== localDate)
    problem(400, '发生日期与当地开始时间不一致。');
  const suppliedDetails = b.details ?? {};
  if (
    typeof suppliedDetails !== 'object' ||
    Array.isArray(suppliedDetails) ||
    JSON.stringify(suppliedDetails).length > 18000
  )
    problem(400, '记录明细无效。');
  const details = { ...suppliedDetails };
  if (b.kind === 'heart_rate' || b.kind === 'steps') {
    const heart = b.kind === 'heart_rate';
    const key = heart ? 'bpm' : 'steps';
    const value = numeric(details[key], Number.MAX_SAFE_INTEGER, heart ? '心率' : '步数', true);
    if (value === null || (heart && value === 0)) problem(400, heart ? '请填写正整数心率。' : '请填写非负整数步数。');
    details[key] = value;
  }
  for (const metric of healthMetrics)
    if (details[metric] != null) details[metric] = numeric(details[metric], 100, '状态数值');
  for (const key of ['energyCost', 'satietyGain', 'recoveryGain', 'energyGain'])
    if (details[key] != null) details[key] = numeric(details[key], 100, '本次估算调整量');
  const tags = b.tags ?? [];
  if (!Array.isArray(tags) || tags.length > 30) problem(400, '记录标签无效。');
  return {
    title: text(b.title, 240, '标题', true),
    localDate,
    timezone,
    startedAt,
    endedAt,
    period: text(b.period ?? '', 40, '时段') || null,
    durationMinutes:
      numeric(b.durationMinutes, 525600, '时长') ??
      (endedAt ? (Date.parse(endedAt) - Date.parse(startedAt)) / 60000 : null),
    notes: text(b.notes ?? '', 20000, '备注'),
    outingId: text(b.outingId ?? '', 150, '出行编号') || null,
    details,
    tags: [...new Set(tags.map((t) => text(t, 60, '标签', true)))],
  };
}
function setValues(s, index) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) problem(400, '训练组次格式无效。');
  return {
    index: numeric(s.index ?? s.set_index ?? index, 100000, '组编号', true),
    type: text(s.type ?? s.set_type ?? 'normal', 50, '组类型', true),
    reps: numeric(s.reps, 100000, '次数', true),
    weightKg: numeric(s.weight_kg ?? s.weightKg, 100000, '重量'),
    distanceMeters: numeric(s.distance_meters ?? s.distanceMeters, 1e9, '距离'),
    durationSeconds: numeric(s.duration_seconds ?? s.durationSeconds, 1e8, '组时长'),
    rpe: numeric(s.rpe, 10, 'RPE'),
  };
}
export function normalizeExercises(input) {
  if (!Array.isArray(input) || input.length > 2000) problem(400, '动作明细无效。');
  return input.map((ex) => {
    if (!ex || typeof ex !== 'object' || !Array.isArray(ex.sets) || ex.sets.length > 5000)
      problem(400, '动作组次无效。');
    const sets = ex.sets.map(setValues).sort((a, b) => a.index - b.index);
    if (new Set(sets.map((s) => s.index)).size !== sets.length)
      problem(400, '同一动作的组编号重复。');
    const superset = ex.superset_id ?? ex.supersetId;
    return {
      title: text(ex.title, 240, '动作名称', true),
      notes: text(ex.notes ?? '', 4000, '动作备注'),
      supersetId:
        superset == null || superset === ''
          ? null
          : text(String(superset), 100, '超级组编号', true),
      templateId: text(ex.exercise_template_id ?? ex.templateId ?? '', 160, '动作编号') || null,
      sets,
    };
  });
}
export function parseHevyCsv(csv, tz) {
  if (typeof csv !== 'string' || Buffer.byteLength(csv) > 5 * 1024 * 1024 || !csv.trim())
    problem(400, '请提供不超过 5 MB 的 Hevy 训练 CSV。');
  let rows;
  try {
    rows = parse(csv, {
      bom: true,
      columns: (header) => {
        const names = header.map((h) => h.trim().toLowerCase());
        if (
          new Set(names).size !== names.length ||
          ['title', 'start_time', 'end_time', 'exercise_title', 'set_index'].some(
            (h) => !names.includes(h),
          )
        )
          throw Error('header');
        return names;
      },
      skip_empty_lines: true,
      max_record_size: 64000,
    });
  } catch {
    problem(
      400,
      'CSV 表头、列数或引号不完整。需要 title、start_time、end_time、exercise_title 和 set_index。',
    );
  }
  if (rows.length > 30000 || !rows.length) problem(400, '请提供 1 至 30000 行训练数据。');
  const batches = new Map(),
    times = new Map();
  const when = (str) => {
    if (!times.has(str)) times.set(str, csvTime(str, tz));
    return times.get(str);
  };
  for (const r of rows) {
    const title = text(r.title, 240, '训练名称', true),
      start = when(r.start_time),
      end = r.end_time ? when(r.end_time) : null;
    const key = r.workout_id?.trim()
      ? 'id:' + sourceIdentifier(r.workout_id, '训练编号')
      : sourceHash([start, title.normalize('NFKC').toLowerCase()]);
    let w = batches.get(key);
    if (!w) {
      w = {
        externalId: key,
        input: normalizeActivityInput(
          { title, startedAt: start, endedAt: end, notes: r.description || r.workout_notes || '' },
          tz,
        ),
        ex: new Map(),
      };
      batches.set(key, w);
    } else if (w.input.startedAt !== start || w.input.title !== title || w.input.endedAt !== end)
      problem(400, '多个场次共享开始时间及标题，请检查或分开导入。');
    const name = text(r.exercise_title, 240, '动作名称', true),
      notes = text(r.exercise_notes || '', 4000, '动作备注');
    const position = numeric(r.exercise_index, 100000, '动作顺序', true);
    const exKey = JSON.stringify([
      position,
      name,
      notes,
      r.superset_id || '',
      r.exercise_template_id || '',
    ]);
    if (!w.ex.has(exKey))
      w.ex.set(exKey, {
        position,
        title: name,
        notes,
        superset_id: r.superset_id,
        exercise_template_id: r.exercise_template_id,
        sets: [],
      });
    const lb = numeric(r.weight_lbs ?? r.weight_lb, 220000, '磅数'),
      miles = numeric(r.distance_miles, 1e6, '英里'),
      km = numeric(r.distance_km, 1e6, '千米');
    if (!r.set_index?.trim()) problem(400, '导出缺少组编号。');
    w.ex.get(exKey).sets.push({
      ...r,
      index: r.set_index,
      weight_kg: r.weight_kg || (lb == null ? null : lb * 0.45359237),
      distance_meters:
        r.distance_meters || (km != null ? km * 1000 : miles == null ? null : miles * 1609.344),
    });
  }
  return [...batches.values()].map((w) => {
    // Standard Hevy CSV has no exercise index. First appearance is its only
    // record of exercise order, while individual sets have stable numeric indices.
    const exercises = [...w.ex.values()];
    if (exercises.every((exercise) => exercise.position != null)) {
      if (new Set(exercises.map((exercise) => exercise.position)).size !== exercises.length)
        problem(400, '同一训练中多个动作使用了相同顺序。');
      exercises.sort((a, b) => a.position - b.position);
    }
    return { externalId: w.externalId, input: w.input, exercises: normalizeExercises(exercises) };
  });
}
export function parseHevyWorkouts(rows, tz) {
  if (!Array.isArray(rows) || rows.length > 10000) problem(400, '训练同步格式无效。');
  return rows.map((w) => {
    if (!w || typeof w !== 'object') problem(400, '训练同步格式无效。');
    if (w.start_time == null || w.start_time === '') problem(400, '同步训练缺少准确开始时间。');
    return {
      externalId: sourceIdentifier(w.id, '训练编号'),
      input: normalizeActivityInput(
        {
          title: w.title,
          startedAt: w.start_time,
          endedAt: w.end_time,
          notes: w.description || '',
        },
        tz,
      ),
      exercises: normalizeExercises(w.exercises ?? []),
    };
  });
}

export function sourceIdentifier(value, label) {
  return text(value, 200, label, true);
}
