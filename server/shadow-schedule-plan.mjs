import { validVoiceSpan } from '../shared/voice-span.js';
import { createHash, randomUUID } from 'node:crypto';
import { adjacentDay, localDay, localDayBounds, problem } from './domain-common.mjs';
import { localTimestamp } from './health-input.mjs';
import { modelService } from './model-providers.mjs';
import { completion } from './shadow-protocol.mjs';
import { runShadowHarness } from './shadow-harness.mjs';
import { shadowJsonTool } from './shadow-tool-definition.mjs';
import { scheduleActionText, tentativeTask } from '../shared/shadow-task.js';
import { shadowIdentity } from '../shared/shadow-identity.js';

function courseRows(db, owner, zone, day) {
  const [start, end] = localDayBounds(day, zone);
  return db.prepare(`SELECT id,title,starts_at,ends_at FROM courses
    WHERE owner_id=? AND cancelled=0 AND starts_at<? AND ends_at>? ORDER BY starts_at,ends_at,id`).all(owner, end, start);
}
const digest = rows => createHash('sha256').update(JSON.stringify(rows)).digest('hex');
export function schedulePlanRevision(db, owner, zone, day) {
  return digest([zone, day, courseRows(db, owner, zone, day)]);
}

const clock = minute => String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
function courseEvidence(db, owner, zone, day, at) {
  const rows = courseRows(db, owner, zone, day);
  const intervals = rows.map(row => {
    const start = localTimestamp(row.starts_at, zone).slice(0, 16);
    const end = localTimestamp(row.ends_at, zone).slice(0, 16);
    return { start: start.slice(0, 10) < day ? '00:00' : start.slice(11),
      end: end.slice(0, 10) > day ? '24:00' : end.slice(11), title: row.title };
  });
  const occupied = intervals.map(({start,end}) => [start,end]);
  const earliest = localDay(at, zone) === day ? localTimestamp(at, zone).slice(11, 16) : '00:00';
  let slot = null;
  for (let minute = 9 * 60; minute + 30 <= 21 * 60; minute += 15) {
    const start = clock(minute), end = clock(minute + 30);
    if (start >= earliest && occupied.every(([a,b]) => end <= a || start >= b)) {
      slot = start + '–' + end;
      break;
    }
  }
  const evidence = intervals.slice(0, 12).map(i => i.start + '–' + i.end + ' ' + i.title);
  if (intervals.length > evidence.length) evidence.push('另有 ' + (intervals.length - evidence.length) + ' 节课程已计入。');
  if (!evidence.length) evidence.push(day + ' 的课表没有已登记的课程。');
  return { slot, evidence, evidenceDate: day, evidenceRevision: digest([zone, day, rows]) };
}

function requestedDay(text, zone, at) {
  const today = localDay(at, zone);
  const dates = [...new Set(text.match(/今天|明天|后天|\d{4}-\d{2}-\d{2}/g) || [])];
  if (dates.length !== 1) return null;
  const offset = {今天:0, 明天:1, 后天:2}[dates[0]];
  if (offset !== undefined) return adjacentDay(today, offset);
  const ts = Date.parse(dates[0]);
  return Number.isFinite(ts) && new Date(ts).toISOString().slice(0, 10) === dates[0] && dates[0] >= today ? dates[0] : null;
}
const tool = (name, description, fn, properties = {}) => shadowJsonTool(name, description,
  {type:'object', properties, required:Object.keys(properties), additionalProperties:false}, fn);

export async function planScheduleTask({db, key, owner, zone, text, mode, providerRevision, runId = randomUUID(),
  check, signal, onProgress, acceptedAt = new Date().toISOString(), checkpoint, saveCheckpoint}) {
  const runs = [];
  const decline = reason => ({declined:true, reason, runs});
  check();
  if (tentativeTask(text)) return decline('已保留你的原话。等你确定要安排时，再拟计划。');
  const actionText = scheduleActionText(text);
  const day = requestedDay(text, zone, acceptedAt);
  if (day && day < localDay(Date.now(), zone)) return decline('原定日期已经过去，请写明新的安排日期。');
  if (!day) return decline('请写明要查课表并安排计划的日期，例如「明天」。');
  let calendar = checkpoint?.calendar;
  if (calendar && (calendar.evidenceDate !== day || calendar.evidenceRevision !== schedulePlanRevision(db, owner, zone, day))) calendar = null;
  const read = () => {
    check();
    return courseEvidence(db, owner, zone, day, new Date().toISOString());
  };
  if (mode === 'local') {
    const title = actionText.match(/(?:找(?:一)?段?(?:空闲)?时间|腾出时间|安排时间)(?:来|去)?(.+?)(?=[，,。；;！!]|帮我|给我|$)/u)?.[1]?.trim();
    if (!title || title.length > 300) return decline('请说清要做哪件事，例如「看看明天的课表，找段时间画动线图，帮我拟一条计划」。');
    calendar ??= read();
    return { ...calendar, title, dueDate:day, runs };
  }
  if (mode !== 'model') problem(400, '计划模式无效。');
  const service = modelService(db, key, check, undefined, owner);
  if (!service || service.revision !== providerRevision) problem(409, '请重新核对拟定计划使用的模型。');
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
  const complete = completion(service);
  const run = (id, system, prompt, tools, maxSteps) => {
    service.check();
    return runShadowHarness({conversationId:id, model:service.model, system, text:prompt, tools,
      complete, maxSteps, signal:lifetime, onProgress});
  };
  let goal, title, reading = false, planning = false;
  const restored = calendar && checkpoint.scheduleRun;
  if (restored) runs.push(restored);
  const schedule = tool('delegate_schedule', '委派日程 Agent 核对当天课表。', async () => {
    if (calendar) return {day, slot:calendar.slot};
    if (reading) problem(409, '日程查询已经开始。');
    reading = true;
    const child = {id:randomUUID(), parentId:runId, role:'schedule'};
    let observed;
    await run(child.id, '你是日程 Agent。只调用 read_course_slots 核对授权日期的课表，再简短报告是否有空档。',
      day, [tool('read_course_slots','读取授权日期的课程和建议时段。', () => {
        observed = read();
        return {day, evidence:observed.evidence, slot:observed.slot};
      })], 3);
    service.check();
    if (!observed) problem(502, '日程 Agent 尚未核对课表。');
    calendar = observed;
    runs.push(child);
    saveCheckpoint?.({calendar, scheduleRun:child});
    return {day, slot:calendar.slot};
  });
  const planningTool = tool('delegate_plan', '核对课表后，委派行动规划 Agent。goal 必须逐字引用玩家说要做的那件事。', async ({goal:quote}) => {
    if (!calendar || planning || !quote.trim() || quote.length > 300 || !actionText.includes(quote)) problem(409, '请先核对课表并选取玩家已要求的行动。');
    planning = true;
    goal = quote;
    const child = {id:randomUUID(), parentId:runId, role:'planning'};
    await run(child.id, '你是行动规划 Agent。仅根据这份行动目标、日期与可用时段拟一项计划。用 propose_task 提交原文中的行动标题。',
      JSON.stringify({goal, day, slot:calendar.slot}), [tool('propose_task','拟一项待确认的计划。', ({title:candidate}) => {
        service.check();
        if (!candidate.trim() || !goal.includes(candidate.trim())) problem(400,'计划标题应来自玩家的行动原文。');
        title = candidate.trim();
        return {title, dueDate:day, slot:calendar.slot};
      }, {title:{type:'string'}})], 3);
    service.check();
    if (!title) problem(502, '行动规划 Agent 尚未返回计划。');
    runs.push(child);
    return {title, dueDate:day, slot:calendar.slot};
  }, {goal:{type:'string'}});
  await run(runId, shadowIdentity + '只在玩家明确要求拟计划时先调用 delegate_schedule，拿到结果后再单独调用 delegate_plan，最后等待玩家确认。保留条件、否定和不确定性，不明确时请玩家补充。',
    text, [schedule, planningTool], 5);
  service.check();
  if (!title || runs.length !== 2) return decline('尚未形成有依据的计划，请核对行动、日期和授权后重试。');
  if (calendar.evidenceRevision !== schedulePlanRevision(db, owner, zone, day)) problem(409, '课表已变更，请重新拟定计划。');
  return {...calendar, title, dueDate:day, runs};
}

// Capture metadata is supplied by the client. Permissions always derive from the authenticated request.
export function checkedVoiceSource(value, text) {
  if (value == null) return null;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.sessionId) ||
      typeof value.model !== 'string' || !/^X-ASR-(160|480)ms-punct-int8-2026-06-05\/sherpa-onnx-2\.0\.3$/.test(value.model))
    problem(400, '录音来源编号或识别器版本无效，请核对草稿。');
  if (value.span !== undefined && !validVoiceSpan(text,value.span))
    problem(400, '录音范围与已发送文字不一致，请重新校对。');
  return {sessionId:value.sessionId, model:value.model, ...(value.span && {span:{start:value.span.start,end:value.span.end}})};
}
