import { taskIntake } from './task-intake.js';
import { absoluteTaskDate, hasAlternativeDay, relativeTaskDays, taskDatePattern } from './task-date.js';
// A player can authorize drafting and separately withhold the final write.
const noSaveClause = /(?:先|暂时|暂且)?(?:不要|别|不用|不必|不需要)(?:直接|自动|马上|立即)?(?:保存|提交|写入)(?:这(?:条|个)(?:待办|任务)?)?\s*(?=[，,。；;！!？?]|$)/gu;
// Match only a separate, clearly negated delivery clause. Leave conditions and
// combined negations in the intent for the usual clarification path.
const noDeliveryClause = /(^|[，,。；;！!\n]\s*(?:但是|不过|但)?|但是|不过|但)(?:请)?(?:先|暂时|暂且)?(?:别|不要|不用|不必)(?:直接|自动)?(?:发送给|转发给|发给)(?:老师|导师|班主任|助教|同学|班群|工作群)\s*(?=[，,。；;！!\n]|$)/gu;
// A second task command can follow the title in a spoken sentence, with or without punctuation.
const followingOperation = /(?:[，,；;。\n]\s*(?:再|另外|然后|同时|顺便|并且)?|然后|另外|同时|顺便|并且|再)(?:帮我|请)?(?:把[^，,。；;\n]{1,160}?(?:改到|标为|标记为|加入|加到)|(?:新建|新增|添加|创建|删除|完成)(?:一条|一个|这条|那条)?[^，,。；;\n]{0,12}待办|改到(?:今天|明天|后天))/u;
const dateWord = `(?:${taskDatePattern.source})`;
const leadingDate = new RegExp(`^(${dateWord})(?!的)`, 'u');
const createForm = new RegExp(String.raw`^(?:请)?(?:帮我|给我)?(新建|添加|新增|创建|建|记下|记|加)(一?[条个项])?(?:(${dateWord})的?)?(?:[待代]办(?:事项)?|任务)(?:[：:，,\s]+|(?=${dateWord}|去|买|交|写|读|看|取|联系|整理|完成|准备|复习|检查|提交))([\s\S]+)$`, 'u');
const rememberForm = new RegExp(`^(${dateWord})(?:记得|别忘了)(.+)$`,'u');
const noteDatedAction = new RegExp(`^(?:请)?(?:帮我|给我)记(?:一下|下)[，,：:\\s]*(${dateWord})(?:记得|别忘了|要|得)?(.+)$`, 'u');
const noteAfterAction = new RegExp(`^(?:我)?(${dateWord})(?:需要|要|得)?([^，,。；;\\n]+?)[，,\\s]*(?:请)?(?:帮我|给我)(?:记一下|记下来|记下|记到待办里)(?:吧)?[。！!]?$`, 'u');
const addForm = new RegExp(`^(?:请)?(?:帮我)?把(.+?)(?:加入|加到|放到|放入|记到|记入)(${dateWord})?(?:的)?待办[。！!]?$`,'u');
const previousDateForm = new RegExp(`^(?:请)?(?:帮我)?(?:把(?:这条|刚才的?)待办)?改到(${dateWord})[。！!]?$`,'u');
const titledDateForm = new RegExp(`^(?:请)?(?:帮我)?把(.+?)改到(${dateWord})[。！!]?$`,'u');
const clockInTitle = /(?:凌晨|清晨|早上|上午|中午|下午|傍晚|晚上)|(?:[零〇一二两三四五六七八九十\d]+[点时]|\d{1,2}[:：]\d{2})/u;
const unspecifiedDay = /^(?:大后天|昨[天晚]|[下这本](?:个)?[周星期月]|周[一二三四五六日天末]|星期[一二三四五六日天]|月底|下旬|改天|过几天|\d+\s*[-年月/]|[一二两三四五六七八九十\d]+(?:月|天[后内]))/u;
const dateNeedsClarification = word => /^(?:周|星期)/u.test(word) || (/^\d/u.test(word) && !absoluteTaskDate(word));

function createCommand(content, namedDay, { followup = false, spokenEntry = false } = {}) {
  const original = content.trim().replace(/[。！!]$/u, '').trim();
  if (!original) return null;
  // A date supplied outside the title wins, e.g. “新建今天待办：准备明天答辩”.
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

export function parseTaskCommand(input) {
  const text = input.trim();
  const change = previousDateForm.exec(text) || titledDateForm.exec(text);
  if (change) {
    const word = change.at(-1);
    if (dateNeedsClarification(word)) return null;
    return {kind:'reschedule', dateText:word, days:relativeTaskDays[word] ?? null,
      ...(change.length === 3 && {targetTitle:change[1].trim()})};
  }
  if (/^(?:刚才那项|这(?:一)?项|这条待办)(?:已)?完成了?[。！!]?$/u.test(text)) return {kind:'complete'};
  const complete = /^(?:请)?(?:帮我)?把(.+?)(?:标为|标记为|设为)(?:已)?完成[。！!]?$/u.exec(text);
  if (complete) return {kind:'complete', targetTitle:complete[1].trim()};

  const next = followingOperation.exec(text);
  const firstClause = next ? text.slice(0,next.index).trim() : text;
  const create = createForm.exec(firstClause);
  if (create && /(?:看|查|核对|根据|结合).{0,12}(?:课程|课表)|找.{0,8}(?:空档|空闲)/u.test(create[4]) && isScheduleTask(text)) return null;
  if (create) return createCommand(create[4], create[3], {followup:!!next, spokenEntry:create[1] === '记' && !!create[2]});
  const remember = noteAfterAction.exec(firstClause) || rememberForm.exec(firstClause) || noteDatedAction.exec(firstClause);
  if (remember && !tentativeTask(text) && !/[？?]|[吗呢][。！!\s]*$/u.test(text) &&
      !/^(?:要|该|需要)?(?:做|交|买|带|准备)(?:点|些)?(?:什么|啥|哪些)/u.test(remember[2]))
    return createCommand(remember[2], remember[1], {spokenEntry:true, followup:!!next});
  const add = addForm.exec(firstClause);
  if (add && add[1].trim()) return createCommand(add[1], add[2], {followup:!!next});
  return null;
}

export function explicitTaskWrite(text, mode, command = parseTaskCommand(text)) {
  if (command?.kind !== 'create' || command.requiresConfirmation || command.hasFollowup) return false;
  if (/不一定|再决定|[吗呢][。！!\s]*$/u.test(text) || /^(?:这件事|那件事|的事情|[要得])$/u.test(command.title)) return false;
  if (/请勿|其实不|还是不|算了|作废|取消(?:这[个条项])?(?:待办|任务|操作|记录)|取消(?:了|吧)?[。！!\s]*$/u.test(text)) return false;
  if (text.search(noSaveClause) !== -1 || tentativeTask(text) || /是否|能否|能不能|可不可以|举例|示例|例如|[？?]|提醒我|给我.{0,8}提醒|设.{0,3}闹钟|(?:先不|暂不|不想|不许)(?:直接|自动)?(?:保存|提交|记录|创建|添加|写入)/u.test(text)) return false;
  if (/[，,；;、。\n]|然后|另外|接着|顺便|并且|还要|同时(?:还|再)|(?:和|再)(?:买|交|发|写|去|联系|整理|提交)/u.test(command.title)) return false;
  return !taskIntake(text);
}

export function isScheduleTask(text) {
  return /课表|课程|上课/.test(text) && /待办/.test(text) &&
    /拟|安排|找.{0,8}(?:空档|空闲|时间)|新建|创建|添加|加到|记一条|记(?:一?[条个])?待办|列一条/u.test(text);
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
