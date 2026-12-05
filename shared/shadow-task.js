import { clockWord, periodWord, clockDetails, matchPlanWhen } from './plan-dialogue.js';
import { concisePlanTitle } from './plan-title.js';
import { taskIntake } from './task-intake.js';
import { absoluteTaskDate, hasAlternativeDay, relativeTaskDays, taskDatePattern } from './task-date.js';
// A player can authorize drafting and separately withhold the final write.
const noSaveClause = /(?:先|暂时|暂且)?(?:不要|别|不用|不必|不需要)(?:直接|自动|马上|立即)?(?:保存|提交|写入)(?:这(?:条|个)(?:待办|计划|任务)?)?\s*(?=[，,。；;！!？?]|$)/gu;
// Match only a separate, clearly negated delivery clause. Leave conditions and
// combined negations in the intent for the usual clarification path.
const noDeliveryClause = /(^|[，,。；;！!\n]\s*(?:但是|不过|但)?|但是|不过|但)(?:请)?(?:先|暂时|暂且)?(?:别|不要|不用|不必)(?:直接|自动)?(?:发送给|转发给|发给)(?:老师|导师|班主任|助教|同学|班群|工作群)\s*(?=[，,。；;！!\n]|$)/gu;
// A second task command can follow the title in a spoken sentence, with or without punctuation.
const followingOperation = /(?:[，,；;。\n]\s*(?:再|另外|然后|同时|顺便|并且)?|然后|另外|同时|顺便|并且|再)(?:帮我|请)?(?:把[^，,。；;\n]{1,160}?(?:改到|标为|标记为|加入|加到)|(?:新建|新增|添加|创建|删除|完成)(?:一条|一个|这条|那条)?[^，,。；;\n]{0,12}(?:待办|计划)|改到(?:今天|明天|后天))/u;
const dateWord = `(?:${taskDatePattern.source})`;
const leadingDate = new RegExp(`^(${dateWord})(?!的)`, 'u');
const createForm = new RegExp(String.raw`^(?:请)?(?:帮我|给我)?(新建|添加|新增|创建|建|记下|记|加)(一?[条个项])?(?:(${dateWord})的?)?(?:[待代]办(?:事项)?|任务|计划|日程)(?:[：:，,\s]+|(?=${dateWord}|去|买|交|写|读|看|取|联系|整理|完成|准备|复习|检查|提交))([\s\S]+)$`, 'u');
const rememberForm = new RegExp(`^(${dateWord})(?:记得|别忘了)(.+)$`,'u');
const noteDatedAction = new RegExp(`^(?:请)?(?:帮我|给我)记(?:一下|下)[，,：:\\s]*(${dateWord})(?:记得|别忘了|要|得)?(.+)$`, 'u');
const noteAfterAction = new RegExp(`^(?:我)?(${dateWord})(?:需要|要|得)?([^，,。；;\\n]+?)[，,\\s]*(?:请)?(?:帮我|给我)(?:记一下|记下来|记下|记到(?:待办|计划)里)(?:吧)?[。！!]?$`, 'u');
const addForm = new RegExp(`^(?:请)?(?:帮我)?把(.+?)(?:加入|加到|放到|放入|记到|记入)(${dateWord})?(?:的)?(?:待办|计划|日程)(?:里|中)?[。！!]?$`,'u');
const previousDateForm = new RegExp(`^(?:请)?(?:帮我)?(?:把(?:这[条项]|刚才的?)(?:待办|计划))?改到(${dateWord})[。！!]?$`,'u');
const titledDateForm = new RegExp(`^(?:请)?(?:帮我)?把(.+?)改到(${dateWord})[。！!]?$`,'u');
const clockInTitle = /(?:凌晨|清晨|早上|上午|中午|下午|傍晚|晚上)|(?:[零〇一二两三四五六七八九十\d]+[点时]|\d{1,2}[:：]\d{2})/u;
const unspecifiedDay = /^(?:大后天|昨[天晚]|[下这本](?:个)?[周星期月]|周[一二三四五六日天末]|星期[一二三四五六日天]|月底|下旬|改天|过几天|\d+\s*[-年月/]|[一二两三四五六七八九十\d]+(?:月|天[后内]))/u;
const dateNeedsClarification = word => /^(?:周|星期)/u.test(word) || (/^\d/u.test(word) && !absoluteTaskDate(word));

// An affirmative, dated personal commitment can itself be the instruction to plan.
// Keep an imprecise time ("下午", "七点半") as spoken rather than inventing a start or end.
const datedStatement = new RegExp(`^(?:我们?)?(?<day>${dateWord})?(?<period>${periodWord})?(?<clock>${clockWord})?[，,\\s]*(?:我们?)?(?<commit>需要|打算|计划|决定|准备要|要|得)?(?<activity>[^，,]+)$`, 'u');
const planSuffix = /[，,。\s]*(?:让你|请你|请)?(?:帮我|给我|替我)?(?:把它|把这件事)?(?:弄到|安排到|加入|加到|放到|记到|写进|放进|记入|列入)(?:我的)?计划(?:里面|里|中)?(?:吧)?$/u;
const meetingOrEvent = /^有(?:一?[个场节次堂顿])?([\p{Script=Han}A-Za-z0-9]{0,16}(?:会议|会|面试|约会|聚餐|考试|课|训练|比赛|预约))$/u;
const plannedAction = /^(?:开(?:一?[个场次])?会|上课|报到|出差|面试|考试|参加|拜访|联系|致电|核对|归档|提交|完成|撰写|整理|准备|复习|练习|锻炼|跑步|健身|归还|处理|见|去|交|写|读|买|取|还书|做|看)/u;
const coordinatedAction = /^(?:与|和|跟|陪|在|到|把).+(?:开(?:一?[个场次])?会|见面|讨论|吃饭|打球|上课|交给|发给|送到|交完|写完|交上去|提交)/u;
const hesitationBeforeWhen = new RegExp('\\s*(?:呃+|嗯+|额+|唔+)[，,\\s]*(?=' + dateWord + '|' + periodWord + '|' + clockWord + ')', 'gu');
function statedPlan(text, namedPlan = false) {
  const sentence = text.trim().replace(/[。！!]+$/u, '').replace(planSuffix, '').trim().replace(/[啊呀啦]$/u, '')
    .replace(/^(?:(?:呃+|嗯+|额+|唔+)[，,\s]*)+/u,'').replace(hesitationBeforeWhen,'')
    .replace(/(会(?:议)?)[，,]\s*(?=主要(?:是)?(?:想|要)?(?:讨论|沟通|确认|核对|复盘|商量|聊|谈))/u,'$1');
  if (/[；;？?！!、\n“”「」『』"]|如果|假如|要是|也许|可能|或许|不一定|不打算|不用|不要|不想|取消|已经|刚刚|了|能不能|要不要|是不是|是否|有没有|有无|有空|有机会|好不好|什么|怎么|如何|哪[些个里天]|几点|谁|吗|呢|吧|还是|或|听说|据说|然后|顺便|还要/u.test(sentence)) return null;
  // In speech the activity often comes first and the time is supplied after a pause.
  const clauses = sentence.split(/[，,。]\s*|\s+/u).filter(Boolean);
  const tail = clauses.length === 2 && matchPlanWhen(clauses[1]);
  if (!tail && sentence.includes('。')) return null;
  const parts = datedStatement.exec(tail ? clauses[0] : sentence)?.groups;
  if (tail && parts) {
    if ((parts.day && tail.day && parts.day !== tail.day) || parts.clock ||
        (parts.period && tail.period && parts.period !== tail.period)) return null;
    parts.day ||= tail.day;
    parts.period ||= tail.period;
    parts.clock = tail.clock;
  }
  if (!parts) return null;
  const classCommitment = /^我要上[\p{Script=Han}A-Za-z]{1,16}课$/u.test(sentence);
  if (!(parts.day || parts.period || parts.clock || classCommitment)) return null;
  const event = meetingOrEvent.exec(parts.activity);
  const activity = concisePlanTitle(event ? event[1] : parts.activity);
  const personalCommitment = parts.commit && /我/u.test(sentence.slice(0, -parts.activity.length));
  if (!namedPlan && !event && !plannedAction.test(parts.activity) && !plannedAction.test(activity) && !coordinatedAction.test(parts.activity) && !personalCommitment) return null;
  if (/^(?:你|请|帮我|问你|知道|不|没|是|到|至|以?[前后]|之[前后]|左右)|^(?:开会|上课|出差|面试|考试|跑步|健身)(?:的|时|后|前|有多|好不)|不去|不开|不参加|还没定|没确定/u.test(parts.activity)) return null;
  const day = parts.day || '今天';
  const period = parts.period || ({今早:'早上',明早:'早上',今晚:'晚上',明晚:'晚上'})[day] || '';
  const when = period + (parts.clock || '');
  const {plannedTime, clockChoices} = clockDetails(parts.clock, period);
  const title = plannedTime ? activity : [when, activity].filter(Boolean).join(' ');
  const command = createCommand(title, day, {spokenEntry:true});
  // An immediate restatement (“七点半有个会，帮我加到计划里”) can refer to the
  // preceding receipt. A missing daypart can match that receipt, never assign a new time.
  const restatedClock = planSuffix.test(text.trim().replace(/[。！!]+$/u, '')) && parts.clock &&
    (plannedTime || clockChoices?.[0]);
  const verbose = !namedPlan && (Array.from(activity).length > 26 || /到时候|就是说|这么个|这个事[情儿]|之类的/u.test(activity));
  return command && {...command, statedPlan:true, ...(plannedTime && {plannedTime}),
    ...(verbose && {titleToSummarize:{activity,period:plannedTime ? '' : when}}),
    ...(command.requiresConfirmation && {dayQuestion:{day,activity:title}}),
    ...(parts.clock && !plannedTime && {timeQuestion:{activity, choices:clockChoices || []}}),
    ...(restatedClock && { restatement:{activity, clock:restatedClock, twelveHour:!plannedTime} })};
}

function createCommand(content, namedDay, { followup = false, spokenEntry = false } = {}) {
  const original = content.trim().replace(/[。！!]$/u, '').trim();
  if (!original) return null;
  // A date supplied outside the title wins, e.g. “新建今天计划：准备明天答辩”.
  const leading = !namedDay && leadingDate.exec(original);
  const word = namedDay || leading?.[1];
  const rest = leading ? original.slice(leading[0].length).replace(/^[\s，,]+/u,'') : original;
  const uncertainDate = hasAlternativeDay(original) || (leading && /^(?:以后|之后|过后|起)/u.test(rest)) ||
    (word ? dateNeedsClarification(word) :
      unspecifiedDay.test(original) || taskDatePattern.test(original));
  const keepTime = leading && (/[早晚]/u.test(leading[0]) || /^(?:之?前|以前)/u.test(rest));
  const title = leading && !uncertainDate && !keepTime ? rest : original;
  if (!title) return null;
  const dateText = uncertainDate ? null : word || '今天';
  return { kind:'create', title, dateText, days:relativeTaskDays[dateText] ?? null,
    ...(spokenEntry && {spokenEntry:true}),
    ...(uncertainDate && {requiresConfirmation:true}), ...(followup && {hasFollowup:true}),
    ...(clockInTitle.test(title) && {clockInTitle:true}) };
}

function requestedPlan(content, day, options, namedPlan = false) {
  if (!options.followup) {
    const timed = statedPlan((day || '') + content,true);
    if (timed && (namedPlan || timed.plannedTime || timed.timeQuestion)) return timed;
  }
  const command = createCommand(content,day,options);
  return command && {...command,title:concisePlanTitle(command.title)};
}

export function parseTaskCommand(input) {
  const text = input.trim();
  if (/^(?:请)?(?:帮我)?删除(?:刚才|这条|上一条)(?:的)?(?:计划|待办)[。！!]?$/u.test(text)) return {kind:'delete'};
  const removal=/^(?:请)?(?:帮我)?删除(?:计划|待办)[：:「“]([^「」“”\n？?]+)[」”]?[。！!]?$/u.exec(text);
  if (removal) return {kind:'delete',targetTitle:removal[1].trim()};
  const change = previousDateForm.exec(text) || titledDateForm.exec(text);
  if (change) {
    const word = change.at(-1);
    if (dateNeedsClarification(word)) return null;
    return {kind:'reschedule', dateText:word, days:relativeTaskDays[word] ?? null,
      ...(change.length === 3 && {targetTitle:change[1].trim()})};
  }
  if (/^(?:刚才那项|这(?:一)?项|这[条项](?:待办|计划))(?:已)?完成了?[。！!]?$/u.test(text)) return {kind:'complete'};
  const complete = /^(?:请)?(?:帮我)?把(.+?)(?:标为|标记为|设为)(?:已)?完成[。！!]?$/u.exec(text);
  if (complete) return {kind:'complete', targetTitle:complete[1].trim()};

  const next = followingOperation.exec(text);
  const firstClause = next ? text.slice(0,next.index).trim() : text;
  const create = createForm.exec(firstClause);
  if (create && /(?:看|查|核对|根据|结合).{0,12}(?:课程|课表)|找.{0,8}(?:空档|空闲)/u.test(create[4]) && isScheduleTask(text)) return null;
  if (create) {
    const namedPlan = /计划|日程/u.test(firstClause.slice(0,firstClause.length-create[4].length));
    return requestedPlan(create[4],create[3],{followup:!!next,spokenEntry:create[1] === '记' && !!create[2]},namedPlan);
  }
  const remember = noteAfterAction.exec(firstClause) || rememberForm.exec(firstClause) || noteDatedAction.exec(firstClause);
  if (remember && !tentativeTask(text) && !/[？?]|[吗呢][。！!\s]*$/u.test(text) &&
      !/^(?:要|该|需要)?(?:做|交|买|带|准备)(?:点|些)?(?:什么|啥|哪些)/u.test(remember[2]))
    return requestedPlan(remember[2], remember[1], {spokenEntry:true, followup:!!next});
  const add = addForm.exec(firstClause);
  if (add && add[1].trim()) return requestedPlan(add[1], add[2], {followup:!!next});
  return statedPlan(text);
}

export function explicitTaskWrite(text, mode, command = parseTaskCommand(text)) {
  if (command?.kind !== 'create' || command.requiresConfirmation || command.hasFollowup) return false;
  if (/不一定|再决定|[吗呢][。！!\s]*$/u.test(text) || /^(?:这件事|那件事|的事情|[要得])$/u.test(command.title)) return false;
  if (/请勿|其实不|还是不|算了|作废|取消(?:这[个条项])?(?:待办|计划|任务|操作|记录)|取消(?:了|吧)?[。！!\s]*$/u.test(text)) return false;
  if (text.search(noSaveClause) !== -1 || tentativeTask(text) || /是否|能否|能不能|可不可以|举例|示例|例如|[？?]|提醒我|给我.{0,8}提醒|设.{0,3}闹钟|(?:先不|暂不|不想|不许)(?:直接|自动)?(?:保存|提交|记录|创建|添加|写入)/u.test(text)) return false;
  if (/[，,；;、。\n]|然后|另外|接着|顺便|并且|还要|同时(?:还|再)|(?:和|再)(?:买|交|发|写|去|联系|整理|提交)/u.test(command.title)) return false;
  return !taskIntake(text);
}

export function isScheduleTask(text) {
  return /课表|课程|上课/.test(text) && /(?:待办|计划|日程)/.test(text) &&
    /拟|安排|找.{0,8}(?:空档|空闲|时间)|新建|创建|添加|加到|记一条|记(?:一?[条个])?(?:待办|计划)|列一条/u.test(text);
}

export function scheduleActionText(text) {
  return isScheduleTask(text) && /拟|草稿/u.test(text) ? text.replace(noDeliveryClause, '，') : text;
}

export function tentativeTask(text) {
  const actionable = scheduleActionText(text);
  const intent = isScheduleTask(text) && /拟|草稿/.test(text) ? actionable.replace(noSaveClause, '') : text;
  // Only the isolated delivery restriction has been resolved. If another
  // negation or condition remains, keep the original clarification behavior.
  if (actionable !== text && /不|别|勿|禁止|拒绝|若|除非|只有|要是|等我|或许|可能|未必/u.test(intent)) return true;
  return /(?:也许|可能会|先别|不要|不用|不必|不需要|别给|别帮|别拟|别建|不确定|假如|如果|要不要|看情况|到时候再)/u.test(intent);
}
