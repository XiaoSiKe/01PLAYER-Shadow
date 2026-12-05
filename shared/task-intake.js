import { absoluteTaskDate, hasAlternativeDay, taskDatePattern, taskDateValue } from './task-date.js';
import { normalPriority } from './task-priority.js';
import { concisePlanTitle } from './plan-title.js';

const leadingDate = new RegExp(`^(?:${taskDatePattern.source})`, 'u');
const allDates = new RegExp(taskDatePattern.source, 'gu');
const taskListHeader = /^(?:请)?(?:帮我|给我|我)?(?:把)?(?:新建|创建|添加|新增|记下|记个|记条|记|记录|安排|整理|列出|列一下|列|拟|拆成|列为|列成|拆分|按优先级排(?:一下|序)?)?(?:(?:一下|以下|这些|下面|这|我的|的|有|要做|要办|要处理)|[一二两三四五六七八九十\d]+(?:条|件|项|个)|今天|今日|明天|后天)*(?:(?:待办|计划)(?:清单|事项)?|任务(?:清单)?|事情|件事|项任务|事)(?:按优先级排(?:一下|序)?)?\s*[，,：:\n]\s*/u;
const taskListFooter = /[，,。；;\s]*(?:请)?(?:帮我|给我)?(?:把(?:这|以上|上面)[^，,。；;]{0,8})?(?:列成|列为|拆成|拆为|整理成|记为|加到|加入|记到|放进)(?:[一二两三四五六七八九十\d]+(?:条|项|个))?(?:(?:今天|明天|后天)(?:的)?)?(?:待办|计划)(?:清单|事项)?[。！!]?$/u;
const explicitOrder = /[，,。；;\s]*(?:请)?(?:帮我|给我)?(?:(?:排(?:一下|个)?优先级)|(?:按轻重缓急|按优先级|按重要性)(?:给(?:这些)?(?:待办|计划|任务))?(?:排(?:一下|好)?(?:顺序|序)?|排序))[。！!]?$/u;
const priorityHints = [
  [normalPriority, /不着急|不紧急|不急|不重要|有空再|有空时|低优先级|优先级低|可延后|可以晚点|顺手/u],
  [0, /非常重要|很重要|最重要|重要且紧急|重要|高优先级|优先级高|最高优先|优先(?:做|处理|完成)?|最急|紧急|加急|务必|必须|先做|先(?=交|写|买|去|发|联系|准备|整理|处理|完成)/u],
];
const limit = 12;

function fromClause(source, defaultDay, today) {
  const explicitDay = source.match(taskDatePattern)?.[0];
  const alternative = hasAlternativeDay(source);
  const day = alternative ? null : explicitDay ?? defaultDay;
  let title = source.replace(/^(?:(?:然后|另外|接着|还有|再帮我|再|最后)\s*)?(?:(?:第?[一二两三四五六七八九十\d]+)[、.．）)]\s*)?/u, '')
    .replace(/^(?:请)?(?:帮我)?(?:新建|添加|新增|创建)(?:一条|一个)?(?:今天|明天|后天)?(?:待办|计划)[：:\s]*/u, '');
  if (!alternative && explicitDay && !/[早晚]/u.test(explicitDay)) {
    const rest = title.replace(leadingDate, '').replace(/^[，,\s]+/u, '');
    if (!/^(?:之?前|以前|之后|以后|过后)/u.test(rest)) title = rest;
  }
  const hint = priorityHints.map(([priority, pattern]) => ({priority, quote:source.match(pattern)?.[0]})).find(item => item.quote);
  if (hint && title.startsWith(hint.quote)) title = title.slice(hint.quote.length).replace(/^(?:做|处理)?[：:,，\s]*/u, '');
  title = title.trim() || source;
  return { title:concisePlanTitle(title), dueDate:taskDateValue(day, today), priority:hint?.priority ?? normalPriority,
    source, reason:hint ? '原文提到「' + hint.quote + '」' : '未指定优先级' };
}

// A preview is limited to new tasks. Existing-task edits use their versioned single-task commands.
export function taskIntake(text, today) {
  const input = text.trim();
  const header = input.match(taskListHeader)?.[0];
  const footer = input.match(taskListFooter)?.[0] || input.match(explicitOrder)?.[0];
  // Asking the agent to look something up and choose one action is a single
  // outcome. The intermediate instructions must not be turned into tasks.
  if (/(?:选|挑|找|推荐)(?:出|择)?(?:一件事|一项|一条|一个)(?:来做|行动|待办|计划|任务|事)?/u.test(input) && !header) return null;
  const spokenPlan = /^(?:我(?:要|得|打算))?(?:今天|明天|明早|明晚|今晚|后天)?先(?:去|交|发|买|写|联系|准备|整理|处理|完成)/u.test(input) &&
    /[，,；;。]\s*(?:顺手|然后|再|另外)/u.test(input) && !/[？?]/u.test(input);
  if (!header && !footer && !spokenPlan) return null;
  const content = input.slice(header?.length ?? 0, footer ? input.length - footer.length : undefined).trim()
    .replace(/[，,。；;\s]+(?:先|暂时)?(?:不要|不用|别)(?:直接|自动|立即)?(?:保存|写入|提交)(?:待办|计划)?[。！!]?$/u, '');
  if (!content || /(?:改到|改期|标为完成|标记为完成|(?:删除|取消)(?:待办|计划))/u.test(content)) return null;
  const defaultDay = (header || footer || '').match(taskDatePattern)?.[0];
  // Strong separators delimit items. Weak punctuation can introduce an urgency qualifier.
  const clauses = content.replace(/[。！!]$/u, '').split(/[；;、\n。]+|[，,]\s*|(?:然后|另外|接着)(?=\S)/u)
    .map(part => part.trim()).filter(Boolean);
  const parts = [];
  let previousStart = 0, offset = 0;
  for (const clause of clauses) {
    const modifier = /^(?:(?:这(?:一)?(?:项|件事|个)?|它)(?:比较|很|最)?)?(?:最急|不急|不着急|不紧急|紧急|很重要|重要|不重要|有空再做|优先级[高低]|[高低]优先级|(?:截止|到期)(?:日期)?[：:]?(?:今天|明天|后天|\d{4}-\d{2}-\d{2}))$/u.test(clause);
    const start = content.indexOf(clause, offset);
    offset = start + clause.length;
    const prior = parts.at(-1);
    const datePrefix = prior && prior.match(taskDatePattern)?.[0] === prior;
    if ((modifier && parts.length) || datePrefix) parts[parts.length - 1] = content.slice(previousStart, offset);
    else { parts.push(clause); previousStart = start; }
  }
  const plural = /(?:[两二三四五六七八九十2-9]|多|几)(?:件|条|项|个)|这些|优先级|轻重缓急/u.test((header || '') + (footer || ''));
  if (parts.length < 2 && !plural && !priorityHints.some(([, pattern]) => pattern.test(content))) return null;
  const actionable = content.replace(/(?:不要|别)忘(?:记|了)/gu, '');
  if (/如果|也许|可能会|可能要|不一定|不确定|还没决定|不要|不用|不必|暂不|先别|别(?:再|买|去|发|做|交|加|建|写|联系|处理)|不(?:想|打算|需要|准备|买|去|做|交|发|参加)|假如|是否|要不要|举例|示例|例如/u.test(actionable))
    return { message:'请指出你确定要添加的事项。含有条件或否定的原话已保留。' };
  if (parts.length > limit) return { message:'一次最多核对 12 项计划，请分开发送。' };
  if (parts.length === 1 && plural) return { needsModel:true };
  if (parts.some(part => (part.match(allDates) || []).some(value => /^\d/u.test(value) && !absoluteTaskDate(value))))
    return { message:'原话中有无效日期，请更正后重新整理。' };
  const items = parts.map(part => fromClause(part, defaultDay, today));
  if (items.some(item => item.title.length > 300 || item.source.length > 500))
    return { message:'有一项计划过长，请分句后重新发送。' };
  return { items };
}
