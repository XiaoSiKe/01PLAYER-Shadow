import { randomInt, randomUUID } from 'node:crypto';
import { adjacentDay, localDay, localDayBounds, problem } from './domain-common.mjs';
import { localTimestamp } from './health-input.mjs';
import { taskSummary } from './planning.mjs';
import { validVoiceSpan } from '../shared/voice-span.js';
import { rhythmRegions, selectedRhythmRegion, validRhythmRegion } from './rhythm-weather.mjs';

const minute = 60_000;
const dayMs = 24 * 60 * minute;
const grants = ['sleep', 'training', 'tasks', 'voice', 'wellbeing'];
const kinds = ['stress', 'evening-task', 'late-training'];
const sourceLabels = { stress: '本人自述有压力', 'evening-task': '有晚间事务', 'late-training': '晚间有训练' };

export function rhythmSettings(db, owner) {
  const row = db.prepare('SELECT * FROM rhythm_settings WHERE owner_id=?').get(owner);
  return {
    enabled: !!row?.enabled, version: row?.version ?? 0, wakeTime: row?.wake_time ?? '07:00',
    sleepMinutes: row?.sleep_minutes ?? 480, regionKey: row?.region_key ?? '',
    grants: Object.fromEntries(grants.map(key => [key, !!row?.['read_' + key]])),
  };
}

function checkVersion(actual, supplied) {
  if (actual !== supplied) problem(409, '作息记录已更新，请重新核对。');
}

function saveSettings(db, owner, body) {
  const current = rhythmSettings(db, owner);
  checkVersion(current.version, body.version);
  if (typeof body.enabled !== 'boolean' || typeof body.wakeTime !== 'string' ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.wakeTime) ||
      !Number.isInteger(body.sleepMinutes) || body.sleepMinutes < 1 || body.sleepMinutes > 1440)
    problem(400, '请填写起床时间和想预留的睡眠分钟数（1 至 1440）。');
  const supplied = body.grants ?? current.grants;
  // Older forms have four explicit switches and cannot change the newer grant.
  const access = { wellbeing: current.grants.wellbeing, ...supplied };
  if (!supplied || typeof supplied !== 'object' || grants.some(key => typeof access[key] !== 'boolean'))
    problem(400, '请逐项选择允许读取的记录。');
  const regionKey = body.regionKey ?? current.regionKey;
  if (typeof regionKey !== 'string' || !validRhythmRegion(regionKey)) problem(400, '请从城市或地区列表中选择。');
  // A stale form from before a clear must not authorize a recreated preference row.
  const version = current.version ? current.version + 1 : randomInt(1, 2 ** 40);
  db.prepare(`INSERT INTO rhythm_settings
    (owner_id,version,enabled,wake_time,sleep_minutes,region_key,read_sleep,read_training,read_tasks,read_voice,read_wellbeing)
    VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner_id) DO UPDATE SET
    version=excluded.version,enabled=excluded.enabled,wake_time=excluded.wake_time,sleep_minutes=excluded.sleep_minutes,
    region_key=excluded.region_key,read_sleep=excluded.read_sleep,read_training=excluded.read_training,
    read_tasks=excluded.read_tasks,read_voice=excluded.read_voice,read_wellbeing=excluded.read_wellbeing`)
    .run(owner, version, Number(body.enabled), body.wakeTime, body.sleepMinutes, regionKey, ...grants.map(key => Number(access[key])));
  return { version };
}

export function purgeExpiredRhythm(db, stamp = Date.now()) {
  db.prepare('DELETE FROM rhythm_observations WHERE expires_at<=?').run(new Date(stamp).toISOString());
}

function forgetRevokedJobs(db, owner, accountRevision) {
  db.prepare(`DELETE FROM rhythm_observations AS o WHERE o.owner_id=? AND job_id IS NOT NULL AND EXISTS
    (SELECT 1 FROM shadow_jobs j WHERE j.id=o.job_id AND j.owner_id=o.owner_id AND j.account_revision<>?)`)
    .run(owner, accountRevision);
}

function observations(db, owner, accountRevision, stamp) {
  purgeExpiredRhythm(db, stamp);
  const rows = db.prepare(`SELECT o.id,o.kind,o.status,o.version,o.source_version AS sourceVersion,o.source_at AS sourceAt,
    o.expires_at AS expiresAt,CASE WHEN o.turn_seq IS NULL THEN 'job' ELSE 'turn' END AS sourceKind,
    coalesce(o.turn_seq,o.job_id) AS sourceId,t.conversation_id AS conversationId,
    coalesce(t.prompt,j.source_text) AS text, o.quote_start AS start, o.quote_length AS length,
    coalesce(json_extract(t.attachments,'$.voiceSource.span.start'),json_extract(j.voice_source,'$.span.start')) AS spanStart,
    coalesce(json_extract(t.attachments,'$.voiceSource.span.end'),json_extract(j.voice_source,'$.span.end')) AS spanEnd
    FROM rhythm_observations o LEFT JOIN shadow_turns t ON t.owner_id=o.owner_id AND t.seq=o.turn_seq
      AND coalesce(json_extract(t.attachments,'$.scheduleSource.version'),1)=o.source_version
      AND coalesce(json_extract(t.attachments,'$.scheduleSource.revoked'),0)=0
    LEFT JOIN shadow_jobs j ON j.owner_id=o.owner_id AND j.id=o.job_id AND j.source_version=o.source_version
      AND j.account_revision=? AND j.agenda_grant=1 AND j.state NOT IN ('cancelled','revoked')
    WHERE o.owner_id=? ORDER BY o.source_at DESC,o.id`).all(accountRevision,owner);
  const result = [];
  for (const {text,start,length,spanStart,spanEnd,...item} of rows) {
    const quote = voicedQuote(text,{start:spanStart,end:spanEnd},start,length);
    if (quote !== null) result.push({...item,quote});
    else db.prepare('DELETE FROM rhythm_observations WHERE owner_id=? AND id=?').run(owner,item.id);
  }
  return result;
}

function voiceSource(db, owner, kind, id, accountRevision) {
  let row;
  if (kind === 'turn' && Number.isSafeInteger(id) && id > 0) {
    row = db.prepare(`SELECT prompt AS text,created_at AS at,
      json_extract(attachments,'$.voiceSource.span.start') AS start,json_extract(attachments,'$.voiceSource.span.end') AS end,
      coalesce(json_extract(attachments,'$.scheduleSource.version'),1) AS version
      FROM shadow_turns WHERE owner_id=? AND seq=? AND json_type(attachments,'$.voiceSource')='object'
      AND coalesce(json_extract(attachments,'$.scheduleSource.revoked'),0)=0`).get(owner,id);
  } else if (kind === 'job' && typeof id === 'string' && id.length <= 100) {
    row = db.prepare(`SELECT source_text AS text,source_at AS at,source_version AS version,
      json_extract(voice_source,'$.span.start') AS start,json_extract(voice_source,'$.span.end') AS end
      FROM shadow_jobs WHERE owner_id=? AND id=? AND agenda_grant=1 AND account_revision=?
      AND state NOT IN ('cancelled','revoked') AND json_type(voice_source)='object'`).get(owner,id,accountRevision);
  } else problem(400, '请选择一条已发送的语音原话。');
  if (!row || !validVoiceSpan(row.text,row)) problem(404, '这条原话没有可核对的已发送语音范围。');
  return row;
}

function voicedQuote(text, span, start, length) {
  if (!validVoiceSpan(text,span)) return null;
  const offset = [...text.slice(0,span.start)].length;
  const spoken = [...text.slice(span.start,span.end)];
  if (start < offset || start + length > offset + spoken.length) return null;
  return spoken.slice(start-offset,start-offset+length).join('');
}

function selectedRange(source, quote, kind) {
  if (!kinds.includes(kind)) problem(400, '请选择你要表达的观察。');
  if (typeof quote !== 'string' || !quote.isWellFormed()) problem(400, '请选择有效的原话片段。');
  const excerpt = quote.trim();
  const spoken = source.text.slice(source.start,source.end);
  const start = spoken.indexOf(excerpt);
  if (!excerpt || excerpt.length > 240 || start < 0) problem(400, '请在已校对的语音范围内选取 1 至 240 字连续原话。');
  // SQLite substr counts Unicode code points. JS indexOf counts UTF-16 code units.
  return { start: [...source.text.slice(0,source.start + start)].length, length: [...excerpt].length };
}

function requireVoice(settings) {
  if (!settings.enabled || !settings.grants.voice) problem(403, '请先开启作息提示，并允许使用本人选取的语音。');
}

export function changeRhythm(db, owner, action, body, { accountRevision = 0, stamp = Date.now() } = {}) {
  if (action === 'settings') return saveSettings(db, owner, body);
  const settings = rhythmSettings(db, owner);
  if (action === 'clear') {
    checkVersion(settings.version, body.version);
    db.prepare('DELETE FROM rhythm_settings WHERE owner_id=?').run(owner);
    return { deleted: true };
  }
  if (!['observe','review'].includes(action)) problem(404, '作息操作不存在。');
  if (action === 'observe') requireVoice(settings);
  purgeExpiredRhythm(db, stamp);
  forgetRevokedJobs(db, owner, accountRevision);
  let existing;
  if (action === 'review') {
    if (typeof body.id !== 'string') problem(400, '观察编号无效。');
    existing = db.prepare('SELECT * FROM rhythm_observations WHERE owner_id=? AND id=?').get(owner,body.id);
    if (!existing) problem(404, '这条观察已过期、撤回或不存在。');
    checkVersion(existing.version, body.version);
    if (body.action === 'withdraw') {
      db.prepare('DELETE FROM rhythm_observations WHERE owner_id=? AND id=?').run(owner,body.id);
      return { deleted: true };
    }
    requireVoice(settings);
    if (!['confirm','correct'].includes(body.action)) problem(400, '请选择确认、更正或撤回。');
  }
  const sourceKind = existing ? (existing.job_id ? 'job' : 'turn') : body.sourceKind;
  const sourceId = existing ? (existing.job_id ?? existing.turn_seq) : body.sourceId;
  const source = voiceSource(db, owner, sourceKind, sourceId, accountRevision);
  checkVersion(source.version, existing?.source_version ?? body.sourceVersion);
  const expires = Date.parse(source.at) + 7 * dayMs;
  if (!Number.isFinite(expires) || expires <= stamp || Date.parse(source.at) > stamp) problem(410, '请选择近七天已发送的语音原话。');
  const kind = body.kind ?? existing?.kind;
  const priorQuote = existing && voicedQuote(source.text,source,existing.quote_start,existing.quote_length);
  if (existing && priorQuote === null) problem(410, '原片段不在已校对的语音范围内。');
  if (existing && body.action === 'confirm') {
    if (existing.status !== 'candidate') problem(409, '这条观察已经确认。');
    db.prepare("UPDATE rhythm_observations SET status='confirmed',version=version+1 WHERE owner_id=? AND id=?").run(owner,body.id);
    return { id: body.id, version: existing.version + 1 };
  }
  const range = selectedRange(source, body.quote ?? priorQuote, kind);
  const sourceColumn = sourceKind === 'turn' ? 'turn_seq' : 'job_id';
  const duplicate = db.prepare('SELECT id,version FROM rhythm_observations WHERE owner_id=? AND ' + sourceColumn +
    '=? AND kind=? AND quote_start=? AND quote_length=?').get(owner,sourceId,kind,range.start,range.length);
  if (duplicate && !existing) return { id: duplicate.id, version: duplicate.version };
  if (duplicate && duplicate.id !== existing.id) problem(409, '这段原话已有相同观察，请核对已有记录。');
  if (existing) {
    db.prepare(`UPDATE rhythm_observations SET kind=?,quote_start=?,quote_length=?,status='candidate',version=version+1
      WHERE owner_id=? AND id=?`).run(kind,range.start,range.length,owner,existing.id);
    return { id: existing.id, version: existing.version + 1 };
  }
  const id = randomUUID();
  db.prepare(`INSERT INTO rhythm_observations(id,owner_id,turn_seq,job_id,source_version,source_at,quote_start,quote_length,kind,status,version,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,'candidate',1,?)`).run(id,owner,sourceKind === 'turn' ? sourceId : null,sourceKind === 'job' ? sourceId : null,
      source.version,source.at,range.start,range.length,kind,new Date(expires).toISOString());
  return { id, version: 1 };
}

// Return the first occurrence of a repeated wall time. In a clock gap, shift
// by the actual offset change and show the adjusted time in the plan.
function resolveWake(day, time, zone) {
  const wall = day + 'T' + time + ':00';
  const target = Date.parse(wall + 'Z');
  const offsets = new Set([-2, 0, 2].map(delta => {
    const probe = target + delta * dayMs;
    return Date.parse(localTimestamp(probe, zone) + 'Z') - probe;
  }));
  const possible = [...offsets].map(offset => target - offset).sort((a,b) => a-b);
  const exact = possible.filter(at => localTimestamp(at, zone) === wall);
  if (exact.length) return { at: exact[0], note: exact.length > 1 ? '起床时间在时钟回拨时出现两次，计划采用第一次。' : null };
  const shifted = possible.find(at => localTimestamp(at, zone) > wall);
  return { at: shifted, note: '所选起床时刻在当地时区跳时中不存在，按本次时差顺延，请核对显示时间。' };
}

function wellbeingReason(db, owner, today, timezone, stampIso) {
  const from = adjacentDay(today, -6);
  const yesterday = adjacentDay(today, -1);
  const rows = db.prepare(`WITH roots AS MATERIALIZED (
    SELECT owner_id,id,local_date,started_at,sort_time,created_at FROM activities
    WHERE owner_id=? AND deleted_at IS NULL AND merged_into IS NULL AND local_date BETWEEN ? AND ?
      AND ((started_at IS NULL AND local_date BETWEEN ? AND ?) OR started_at BETWEEN ? AND ?)
  ), members AS (
    SELECT r.*,r.id AS input_id FROM roots r UNION ALL
    SELECT r.*,p.id FROM roots r CROSS JOIN activities p ON p.owner_id=r.owner_id AND p.merged_into=r.id
  ), ranked AS (
    SELECT m.id AS recordId,m.local_date,m.started_at,m.sort_time,m.created_at,h.metric,h.value,
      row_number() OVER (PARTITION BY m.id,h.metric ORDER BY (m.input_id=m.id) DESC,
        CASE s.provider WHEN 'hevy-api' THEN 0 WHEN 'hevy-csv' THEN 1 ELSE 2 END,m.input_id) AS rank
    FROM members m CROSS JOIN health_observations h ON h.owner_id=m.owner_id AND h.activity_id=m.input_id
    CROSS JOIN activity_inputs i ON i.owner_id=m.owner_id AND i.activity_id=m.input_id
    LEFT JOIN activity_sources s ON s.owner_id=m.owner_id AND s.activity_id=m.input_id
    WHERE h.metric IN ('energy','recovery') AND
        ((s.provider IS NULL AND i.withdrawn_at IS NULL) OR
        ((i.withdrawn_at IS NULL OR m.input_id=m.id) AND json_type(i.corrections,'$.details.'||h.metric) IN ('integer','real')))
  ) SELECT * FROM ranked WHERE rank=1 ORDER BY created_at,recordId`)
    .iterate(owner, adjacentDay(from,-2), adjacentDay(today,2), from, today, localDayBounds(from,timezone)[0], stampIso);
  const latest = { energy: null, recovery: null };
  const previous = { energy: null, recovery: null };
  const days = new Set(), records = new Set();
  const localOrder = new Map();
  // Date-only observations have no instant. Use the recorded period to order them within a local day.
  const newest = (group, row, day, localTime) => {
    const old = group[row.metric];
    if (old && (old.at && row.started_at ? old.at > row.started_at : localOrder.get(old.recordId) > localTime)) return;
    group[row.metric] = { recordId: row.recordId, day, at: row.started_at, value: row.value };
    localOrder.set(row.recordId, localTime);
  };
  for (const row of rows) {
    const localTime = row.started_at ? localTimestamp(row.started_at, timezone) : row.local_date + 'T' + row.sort_time;
    const day = localTime.slice(0,10);
    days.add(day);
    records.add(row.recordId);
    newest(latest, row, day, localTime);
    if (day === yesterday) newest(previous, row, day, localTime);
  }
  const labels = { energy: '精力', recovery: '恢复' };
  const previousNotes = [], recentNotes = [];
  for (const [metric,label] of Object.entries(labels)) {
    const sample = previous[metric], last = latest[metric];
    previousNotes.push(sample ? label + '自评 ' + sample.value + '/100' : '未填' + label + '自评');
    if (last && last.day !== yesterday) recentNotes.push('最近的' + label + '自评为 ' + last.value + '/100（' + last.day + '）。');
  }
  return { kind: 'wellbeing', source: 'self', from, through: today, sampleDays: days.size, recordCount: records.size,
    yesterday: { day: yesterday, ...previous }, latest,
    text: records.size ? '近七天有 ' + days.size + ' 天、' + records.size + ' 条本人状态自评。' +
      '昨天（' + yesterday + '）' + previousNotes.join('，') + '。' + recentNotes.join('')
      : '近七天（' + from + ' 至 ' + today + '）没有本人填写的精力或恢复自评，可在「记录状态」中补记。' };
}

function planTonight(db, owner, settings, timezone, selected, stamp, wakeChoice) {
  const today = localDay(stamp, timezone);
  const todayWake = resolveWake(today, settings.wakeTime, timezone);
  const canPlanTomorrow = stamp < todayWake.at;
  const date = canPlanTomorrow && wakeChoice !== 'tomorrow' ? today : adjacentDay(today, 1);
  const wake = date === today ? todayWake : resolveWake(date, settings.wakeTime, timezone);
  const cycleDay = adjacentDay(date, -1);
  const cycleStart = date === today ? resolveWake(cycleDay, settings.wakeTime, timezone).at : todayWake.at;
  const cycleStartIso = new Date(cycleStart).toISOString();
  const bed = wake.at - settings.sleepMinutes * minute;
  const remainingMinutes = Math.min(settings.sleepMinutes, Math.floor((wake.at - stamp) / minute));
  const reasons = [{ kind: 'preference', text: '按 ' + date + ' 的起床目标倒推，给睡眠预留 ' + settings.sleepMinutes + ' 分钟。' }];
  const cautions = [];
  if (wake.note) cautions.push(wake.note);
  const stampIso = new Date(stamp).toISOString();
  let moreTime = false;
  if (settings.grants.wellbeing) reasons.push(wellbeingReason(db, owner, today, timezone, stampIso));
  if (settings.grants.sleep) {
    const from = adjacentDay(today,-6);
    const recent = db.prepare(`SELECT id,local_date,started_at,ended_at,duration_minutes FROM activities WHERE owner_id=? AND kind='sleep'
      AND local_date BETWEEN ? AND ? AND ((started_at IS NULL AND local_date BETWEEN ? AND ?) OR (started_at BETWEEN ? AND ?))
      AND (ended_at IS NULL OR ended_at<=?) AND deleted_at IS NULL AND merged_into IS NULL
      ORDER BY coalesce(started_at,local_date) DESC,id DESC LIMIT 2`)
      .all(owner,adjacentDay(from,-2),adjacentDay(today,2),from,today,localDayBounds(from,timezone)[0],stampIso,stampIso);
    const last = recent[0];
    const shorterNights = recent.length === 2 && recent.every(row => row.started_at && row.ended_at &&
      localDay(row.started_at,timezone) !== localDay(row.ended_at,timezone) &&
      row.duration_minutes > 0 && row.duration_minutes < settings.sleepMinutes);
    moreTime ||= shorterNights;
    reasons.push({ kind: 'sleep', ...(last && { recordId: last.id }), text: last
      ? '最近一条睡眠记录在 ' + (last.started_at ? localDay(last.started_at,timezone) : last.local_date) +
        (last.duration_minutes == null ? '，未填写时长。' : '，记录了 ' + Math.round(last.duration_minutes) + ' 分钟。') +
        (shorterNights ? '最近两条跨日睡眠记录都短于你想预留的时长，可提前准备。' : '')
      : '近七天没有可用的睡眠记录。' });
  }
  if (settings.grants.training) {
    const from = adjacentDay(today,-6);
    const training = db.prepare(`WITH sessions AS (
      SELECT a.local_date,a.started_at,a.ended_at,a.duration_minutes,
        CASE WHEN a.started_at IS NULL THEN a.local_date=$cycleDay AND $cycleStart<=$now ELSE a.started_at>=$cycleStart END AS is_today
      FROM activities a WHERE a.owner_id=$owner AND a.kind IN ('workout','ride','run')
        AND a.deleted_at IS NULL AND a.merged_into IS NULL AND a.local_date BETWEEN $early AND $late
        AND ((a.started_at IS NULL AND a.local_date BETWEEN $from AND $today) OR a.started_at BETWEEN $start AND $now)
        AND (a.ended_at IS NULL OR a.ended_at<=$now)
        AND EXISTS (SELECT 1 FROM activity_inputs i WHERE i.owner_id=a.owner_id AND i.withdrawn_at IS NULL
          AND i.activity_id IN (SELECT a.id UNION ALL SELECT p.id FROM activities p WHERE p.owner_id=a.owner_id AND p.merged_into=a.id))
    ) SELECT count(*) AS n,count(duration_minutes) AS timed,round(sum(duration_minutes)) AS minutes,
        max(started_at) AS lastAt,max(local_date) FILTER (WHERE started_at IS NULL) AS lastDay,
        count(*) FILTER (WHERE is_today) AS todayCount,count(duration_minutes) FILTER (WHERE is_today) AS todayTimed,
        round(sum(duration_minutes) FILTER (WHERE is_today)) AS todayMinutes,max(ended_at) FILTER (WHERE is_today) AS latestEnd
      FROM sessions`).get({owner,today,from,early:adjacentDay(from,-2),late:adjacentDay(today,2),
        start:localDayBounds(from,timezone)[0],cycleDay,cycleStart:cycleStartIso,now:stampIso});
    const latestDay = [training.lastDay,training.lastAt && localDay(training.lastAt,timezone)].filter(Boolean).sort().at(-1) ?? null;
    const end = Date.parse(training.latestEnd);
    const recent = end <= bed && end >= bed - 3 * 60 * minute;
    moreTime ||= recent;
    const duration = (timed,minutes) => timed ? '，其中 ' + timed + ' 次填写了时长，共 ' + minutes + ' 分钟。' : '，时长未知。';
    const weekText = training.n ? '近七天有 ' + training.n + ' 次训练，最近一次在 ' + latestDay + duration(training.timed,training.minutes)
      : '近七天（' + from + ' 至 ' + today + '）没有可用的训练记录。';
    const period = date === today ? '本次安排（' + cycleDay + ' 至 ' + today + '）' : '今天';
    const todayText = training.todayCount ? period + '有 ' + training.todayCount + ' 次训练记录' + duration(training.todayTimed,training.todayMinutes)
      : period + '没有可用的训练记录。';
    reasons.push({kind:'training',recent:{from,through:today,count:training.n,timed:training.timed,minutes:training.minutes,latestDay},
      text: weekText + (training.n && stamp >= cycleStart ? todayText : '') + (recent ? '最近一次结束于预留上床时间前三小时内，可提前收尾。' : '')});
  }
  if (settings.grants.tasks) {
    const counts = taskSummary(db, owner, cycleDay, timezone, 0);
    const pending = counts.todayCount + counts.overdueCount;
    moreTime ||= pending >= 3;
    reasons.push({ kind: 'tasks', text: cycleDay + ' 到期的待办剩 ' + counts.todayCount + ' 项，另有 ' + counts.overdueCount + ' 项更早到期。' +
      (pending >= 3 ? '可以先选出起床后再做的事。' : '') });
  }
  if (settings.grants.voice) {
    const confirmed = [...new Set(selected.filter(item => item.status === 'confirmed' && item.sourceAt >= cycleStartIso &&
      item.sourceAt <= stampIso).map(item => item.kind))];
    moreTime ||= confirmed.length > 0;
    const period = date === today ? '本次睡眠前' : stamp < cycleStart ? '下一晚的安排中' : '今天';
    reasons.push({ kind: 'voice', text: confirmed.length ? '你已确认' + period + '原话中的记录：' + confirmed.map(kind => sourceLabels[kind]).join('、') + '。'
      : period + '没有已确认的语音观察。' });
  }
  const windDownMinutes = moreTime ? 45 : 30;
  const wind = bed - windDownMinutes * minute;
  reasons.push({ kind: 'rule', text: moreTime ? '这些记录使本次收尾时间从睡前 30 分钟提前到睡前 45 分钟。'
    : '排程规则为睡前预留 30 分钟，供收起手头事务、做安静活动。' });
  if (bed < stamp) cautions.push('上床提示时间已过。起床时间若能调整，可以重新安排剩余的睡眠机会。');
  else if (wind < stamp) cautions.push('收尾提示时间已过，现在可开始准备。');
  const local = at => localTimestamp(at,timezone).slice(0,16);
  return {
    date, canPlanTomorrow, todayWakeAt: new Date(todayWake.at).toISOString(), remainingMinutes,
    wakeAt: new Date(wake.at).toISOString(), bedAt: new Date(bed).toISOString(), windDownAt: new Date(wind).toISOString(),
    wakeLocal: local(wake.at), bedLocal: local(bed), windDownLocal: local(wind), sleepMinutes: settings.sleepMinutes,
    windDownMinutes, reasons, cautions,
  };
}

export function rhythmState(db, owner, timezone, { accountRevision = 0, stamp = Date.now(), wake = 'nearest' } = {}) {
  if (wake !== 'nearest' && wake !== 'tomorrow') problem(400, '请选择最近一次或明日的起床目标。');
  const settings = rhythmSettings(db, owner);
  const selected = settings.enabled && settings.grants.voice ? observations(db, owner, accountRevision, stamp) : [];
  const savedRegion = settings.regionKey && !rhythmRegions.some(option => option.key === settings.regionKey)
    ? selectedRhythmRegion(settings.regionKey) : null;
  return {
    settings, timezone, regions: savedRegion ? [...rhythmRegions,savedRegion] : rhythmRegions, observations: selected,
    plan: settings.enabled ? planTonight(db, owner, settings, timezone, selected, stamp, wake) : null,
  };
}

export function rhythmExport(db, owner, accountRevision = 0, stamp = Date.now()) {
  const settings = rhythmSettings(db,owner);
  return {
    settings: settings.version ? settings : null,
    observations: settings.grants.voice ? observations(db,owner,accountRevision,stamp) : [],
  };
}
