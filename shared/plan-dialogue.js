import { taskDatePattern, taskDateValue } from './task-date.js';

export const periodWord = '凌晨|清晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里';
const numeral = '[零〇一二两三四五六七八九十0-9]{1,3}';
export const clockWord = `(?:${numeral}[点时](?:半|[一三]刻|${numeral}分?)?|[0-9]{1,2}[:：][0-9]{2})`;
function clockNumber(word) {
  const digits = word.replace(/[零〇一二两三四五六七八九]/gu, digit => String('零一二三四五六七八九'.indexOf(digit.replace('两','二').replace('〇','零'))));
  const tens = /^(\d?)十(\d?)$/u.exec(digits);
  return tens ? Number(tens[1] || 1) * 10 + Number(tens[2]) : Number(digits);
}

function planClock(clock, period) {
  if (!clock) return null;
  const [hours, minutes = ''] = clock.split(/[:：点时]/u);
  let hour = clockNumber(hours);
  const minute = ({半:30,一刻:15,三刻:45})[minutes] ?? clockNumber(minutes.replace(/分$/u,''));
  if (!Number.isInteger(hour) || hour > 23 || !Number.isInteger(minute) || minute > 59) return null;
  if (!period && hour > 0 && hour < 12 && !/[:：]/u.test(clock)) return null;
  if ((period === '晚上' || period === '夜里') && hour === 12) return null; // Midnight can refer to the next day.
  if (/傍晚|晚上/u.test(period) && hour < 6) return null;
  if ((/下午|傍晚|晚上/u.test(period) || (period === '夜里' && hour >= 6)) && hour < 12) hour += 12;
  if (period === '中午' && hour >= 1 && hour <= 3) hour += 12;
  if (period === '凌晨' && hour === 12) hour = 0;
  return [hour,minute].map(n => String(n).padStart(2,'0')).join(':');
}

export function clockDetails(clock, period) {
  const plannedTime = planClock(clock, period);
  if (clock && !plannedTime && !period) {
    const am = planClock(clock, '上午'), pm = planClock(clock, '下午');
    if (am && pm && am !== pm) return {clockChoices:[am, pm]};
  }
  return {plannedTime};
}

const whenPattern = new RegExp('^(?<day>' + taskDatePattern.source + ')?\\s*(?<period>' + periodWord +
  ')?\\s*(?<clock>' + clockWord + ')?$', 'u');
export function matchPlanWhen(value) {
  const parts = whenPattern.exec(value.trim())?.groups;
  return parts && (parts.day || parts.period || parts.clock) ? parts : null;
}

// The model may identify the activity and time in a sentence. Only the player's
// quoted time is turned into calendar fields, using the same clock as local input.
export function planOptions(title, when, today, fallbackDay) {
  const parts = matchPlanWhen(when);
  if (!parts) return [];
  const dueDate = parts.day ? taskDateValue(parts.day, today) : fallbackDay || today;
  if (!dueDate) return [];
  const period = parts.period || ({今早:'早上',明早:'早上',今晚:'晚上',明晚:'晚上'})[parts.day] || '';
  const {plannedTime, clockChoices} = clockDetails(parts.clock, period);
  if (parts.clock && !plannedTime && !clockChoices) return [];
  return (clockChoices || [plannedTime]).map(time => ({
    title: !time && period ? period + ' ' + title : title, dueDate, plannedTime:time || null,
    label:[dueDate, time || period].filter(Boolean).join(' '),
  }));
}

const periodPrefix = new RegExp('^(' + periodWord + ')\\s+', 'u');

// Interpret a time supplement against one displayed receipt, never by searching the archive.
const timeFirst = new RegExp('^(?<when>(?:'+taskDatePattern.source+')?(?:'+periodWord+')?'+clockWord+')\\s*(?:的(?:那个|那节)?|要)?(?<subject>.+)$','u');
export function receiptTimeReply(task, text, today, {namedOnly=false}={}) {
  if (!task?.dueDate || task.status !== 'open') return null;
  const activity = task.title.replace(periodPrefix,'');
  const subject = activity.replace(/^上(?=.+课$)/u,'');
  const sentence = text.trim().replace(/^(?:[嗯呃额唔]+[，,\s]*)+/u,'').replace(/[。！!]$/u,'');
  const statement=sentence.replace(/^我(?=今天|明天|早上|上午|下午|晚上)/u,'');
  const named = /^(.+?)(?:是在|改到|改成|定在|安排在|是)(.+)$/u.exec(statement);
  const first = !named && !matchPlanWhen(statement) && timeFirst.exec(statement)?.groups;
  const title=named?.[1] || first?.subject;
  if (title && ![task.title,activity,subject].includes(title.trim())) return null;
  if (!title && namedOnly) return null;
  const when=(named?.[2] || first?.when || statement).trim();
  const parts = matchPlanWhen(when);
  const period = periodPrefix.exec(task.title)?.[1] || '';
  const target = {id:task.id,expectedUpdatedAt:task.updatedAt};
  if (parts?.day && taskDateValue(parts.day,today)!==task.dueDate) return null;
  if (!parts?.clock) {
    // An unrecognised ending on a spoken clock must not silently lose its minutes.
    if (!named || !/^[零〇一二两三四五六七八九十0-9]{1,3}点[\p{Script=Han}]$/u.test(when)) return null;
    return {question:{title:activity,dueDate:task.dueDate,options:[],period,target,
      prompt:'请确认「'+activity+'」的具体时间（例如 08:30）。'}};
  }
  const inheritedPeriod=parts.period || ({今早:'早上',明早:'早上',今晚:'晚上',明晚:'晚上'})[parts.day] || period;
  const options = planOptions(activity,inheritedPeriod+parts.clock,today,task.dueDate);
  if (task.plannedTime) {
    const same=options.find(o=>o.plannedTime===task.plannedTime);
    if (same) return {existing:task,target};
    // A second timed statement can describe another occurrence. Only an explicit
    // named correction authorizes moving one that already has a start time.
    if (!named) return null;
  }
  if (options.length===1) return {draft:options[0],target};
  return {question:{title:activity,dueDate:task.dueDate,options,target,
    prompt:'请确认「'+activity+'」的具体时间。'}};
}

const skipInterpretation = /[？?「」“”『』"\n]|[吗呢][。！!]*$|如果|假如|要是|不打算|不想|不要|先别|别帮|不用|请勿|取消|昨天|昨晚|刚刚|已经完成|举例|比如|示例|听说|据说|他说|她说|能不能|要不要|有没有|几点|怎么|如何|哪些|帮我查|查一下|查找|查阅|建议|推荐|提醒我|通知我|提醒一下|闹钟|草稿|拟一|课表|笔记|刚才那|删除|改期|改到|标为完成|完成了/u;
export function mayDescribePlan(text) {
  return text.length <= 600 && !skipInterpretation.test(text) && !/不(?:去|开会|参加|用|必|需要)|没有|没去|没打算|请问|讲解|教我|帮我看看|天气|为什么|什么|专注计时|番茄钟|根据|结合|按我的|依据|帮我理清|一周.*计划|每[天周月]/u.test(text) && !text.trimStart().startsWith('/') &&
    (taskDatePattern.test(text) || /(?:安排|加入|记入|新建|创建|添加).{0,6}(?:计划|日程)|我(?:们)?(?:想|要|打算|准备|决定|约了)|有(?:一个|个|一场)(?:会|预约)|(?:上午|中午|下午|晚上|早上|夜里)|\d{1,2}[:：]\d{2}/u.test(text));
}

export function resolvePlanReply(question, text, today) {
  if (!question) return null;
  const reply = text.trim().replace(/^(?:那就|就选|选在|定在|安排在)/u,'').replace(/[。！!吧]+$/u, '');
  if (/^(?:取消|先不安排|先不记|算了)$/u.test(reply)) return {cancel:true};
  const options = question.options;
  if (/^(?:好|好的|可以|确认|确定|就这个|就这个时间|对|是的|加入计划|创建)$/u.test(reply)) {
    return options.length === 1 ? {draft:options[0]} : {question};
  }
  const ordinal = /^(?:选)?第([一二三四1234])个?$/u.exec(reply)?.[1];
  const index = ordinal && ('一二三四'.includes(ordinal) ? '一二三四'.indexOf(ordinal) : Number(ordinal) - 1);
  const selected = options.find(o => o.label === reply) || (ordinal && options[index]);
  if (selected) return {draft:selected};
  const period = /^(早上|上午|下午|晚上)(?:的)?$/u.exec(reply)?.[1];
  if (period) {
    const matches = options.filter(o => o.plannedTime && (Number(o.plannedTime.slice(0,2)) < 12) === /早上|上午/u.test(period));
    if (matches.length === 1) return {draft:matches[0]};
  }
  const when = matchPlanWhen(reply);
  const custom = planOptions(question.title, question.period && when?.clock && !when.day && !when.period ? question.period + reply : reply, today, question.dueDate);
  if (when?.day && !when.period && !when.clock && custom.length === 1 && !/[早晚]/u.test(when.day)) {
    const matches = options.filter(o => o.dueDate === custom[0].dueDate);
    if (matches.length === 1) return {draft:matches[0]};
    if (matches.length > 1) return {question:{...question,dueDate:custom[0].dueDate,options:matches,prompt:'这一天选哪个时间？'}};
    if (question.plannedTime) custom[0].plannedTime = question.plannedTime;
  }
  if (question.target && custom.length === 1 && !custom[0].plannedTime) return {question};
  if (custom.length === 1) return {draft:custom[0]};
  if (custom.length > 1) return {question:{...question,conflict:false,dueDate:custom[0].dueDate,
    prompt:'「' + question.title + '」选哪个时间？',options:custom}};
  return null;
}
