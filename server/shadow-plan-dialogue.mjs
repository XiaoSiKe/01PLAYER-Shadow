import { shadowJsonTool } from './shadow-tool-definition.mjs';
import { clockWord, receiptTimeReply, matchPlanWhen, periodWord, planOptions } from '../shared/plan-dialogue.js';
import { taskDatePattern, taskDateValue } from '../shared/task-date.js';
import { parseTaskCommand } from '../shared/shadow-task.js';
import { concisePlanTitle } from '../shared/plan-title.js';
import { adjacentDay, localDayBounds } from './domain-common.mjs';
import { localTimestamp } from './health-input.mjs';
import { timedTasksForDay } from './planning.mjs';

export function askPlanTime(title, dueDate, options = []) {
  return {title, dueDate, options, prompt:options.length > 1 ? '把「' + title + '」安排在哪个时间？' :
    '「' + title + '」打算安排在什么时候？'};
}

export function askPlanDay(command, today) {
  const {day, activity} = command.dayQuestion;
  const first = taskDateValue(day,today);
  const dates = first && /^(周|星期)/u.test(day) ? [first,adjacentDay(first,7)] : [];
  const title = command.timeQuestion?.activity || activity;
  const options = dates.flatMap(dueDate => (command.timeQuestion?.choices || [command.plannedTime || null]).map(plannedTime =>
    ({title,dueDate,plannedTime,label:[dueDate,plannedTime].filter(Boolean).join(' ')})));
  return {title,dueDate:null,plannedTime:command.plannedTime,options,prompt:'「' + title + '」具体安排在哪一天？'};
}

export function conflictingPlan(db, owner, zone, draft) {
  if (!draft.dueDate || !draft.plannedTime) return null;
  const [task] = timedTasksForDay(db,owner,draft.dueDate,draft.plannedTime,draft.plannedTime,1);
  const [start,end] = localDayBounds(draft.dueDate,zone);
  const time = draft.dueDate + 'T' + draft.plannedTime;
  if (!task && !db.prepare("SELECT starts_at,ends_at FROM courses WHERE owner_id=? AND cancelled=0 AND plan_status='open' AND starts_at<? AND ends_at>?")
    .all(owner,end,start).some(row => localTimestamp(row.starts_at,zone).slice(0,16) <= time && localTimestamp(row.ends_at,zone).slice(0,16) > time)) return null;
  return {title:draft.title, dueDate:draft.dueDate, conflict:true,
    prompt:draft.plannedTime + ' 已有安排。要保留这个时间，还是告诉我另一个时间？',
    options:[{...draft,label:'仍按 ' + draft.plannedTime + ' 创建'}]};
}

const whenPrefix = new RegExp('^((?:' + taskDatePattern.source + ')?(?:' + periodWord + ')?(?:' + clockWord + ')?)(.+)$', 'u');
export function alternativePlan(text, today) {
  const parts = text.trim().replace(/^我们?/u, '').replace(/[。！!]$/u,'').split(/或者|还是|或/u);
  if (parts.length !== 2) return null;
  const first = matchPlanWhen(parts[0]);
  const second = whenPrefix.exec(parts[1]);
  if (!first || !second?.[1]) return null;
  const day = first.day || '今天';
  const activity = parseTaskCommand(day + second[2]);
  if (!activity?.statedPlan || activity.timeQuestion) return null;
  const next = matchPlanWhen(second[1]);
  const inheritPeriod = !next.day && !next.period ? first.period || ({明晚:'晚上',今晚:'晚上',明早:'早上',今早:'早上'})[day] || '' : '';
  const options = [parts[0], inheritPeriod + second[1]].flatMap(when => planOptions(activity.title, when, today, taskDateValue(day,today)));
  return options.length > 1 ? askPlanTime(activity.title, taskDateValue(day,today), options) : null;
}

const hasTiming = new RegExp('(?:' + taskDatePattern.source + '|' + periodWord + '|' + clockWord +
  '|周末|月底|下月|下个月|周内|星期|下周|这周|稍后|以后|之前|之后|前后|\\d+月|[一二两三四五六七八九十\\d]+天后)', 'u');

const titleWords = new Intl.Segmenter('zh', {granularity:'word'});
const equivalents = new Map([
  ['会议', /(?:有|开)(?:一?[个场次])?会/u], ['讨论', /讨论|聊|谈|商量/u],
  ['预订', /预订|预定|订购|订.{0,12}(?:票|房|座|位|酒店|餐厅)/u], ['购买', /买|购/u],
  ['致电', /打(?:一?个)?电话|致电/u], ['前往', /去|前往/u],
]);

export function groundedPlanTitle(text, activity, proposed) {
  const fallback = concisePlanTitle(activity);
  if (!proposed?.trim() || proposed.length > 60 || /[\r\n。！？；]|^(?:已完成|已预订|已购买|已创建)/u.test(proposed)) return fallback;
  const title = concisePlanTitle(proposed);
  if (title === '会议' && /讨论|核对|评审|复盘|沟通|商量/u.test(fallback)) return fallback;
  const words = [...titleWords.segment(title)].filter(part => part.isWordLike)
    .map(part => part.segment.toLowerCase()).filter(word => !/^(与|和|的|及|向|给)$/u.test(word));
  const supports = (word, evidence) => evidence.includes(word) || equivalents.get(word)?.test(evidence);
  const actionEvidence = (activity + '\n' + fallback).toLowerCase();
  const evidence = text.toLowerCase() + '\n' + actionEvidence;
  return words.length && words.every(word => supports(word,evidence)) && words.some(word => supports(word,actionEvidence)) ? title : fallback;
}

// Only evidence in this utterance can supply fields, regardless of which
// other records or tools the player allowed in the conversation.
export function interpretPlanTool(text, today, receive, previousReceipt) {
  return shadowJsonTool('capture_plan', '从本轮原话中提取本人要做的一件事。activity、day 和 times 均逐字摘录。' +
    '另用 title 概括要落实的行动，通常为 4 至 20 字。优先用原话中的关键词，可调整语序；保留主题、人物或目的地，省去语气词和已单列的日期钟点。只有“开个会”时写“会议”，给了议题就写议题；去某地并要求订票时写订票和目的地，票种以原话为准。' +
    'day 是各时段共用的日期，times 是原话里的候选时间。尚属想法、需选择或不确定时 decided=false。',
  {type:'object',properties:{activity:{type:'string'},title:{type:'string',description:'根据当前原话概括的日历标题'},day:{type:'string'},times:{type:'array',items:{type:'string'},maxItems:3},
    decided:{type:'boolean'}},required:['activity','times','decided'],additionalProperties:false},
  ({activity, title:proposed, day = '', times, decided}) => {
    if (!activity.trim() || activity.length > 300 || !text.includes(activity) || !text.includes(day) ||
        times.some(time => !time || !text.includes(time))) throw Error('请从玩家当前原话中逐字提取事项和时间。');
    const date = day && taskDateValue(day,today);
    const title = groundedPlanTitle(text,activity,proposed);
    const options = times.flatMap(when => {
      const parts = matchPlanWhen(when);
      return planOptions(title,day && parts && !parts.day ? day + when : when,today,date);
    });
    if (!times.length) options.push({title,dueDate:date || null,plannedTime:null,label:date || '先加入未定日期计划'});
    let remainder = text;
    for (const quoted of [...times,day].filter(Boolean).sort((a,b)=>b.length-a.length)) remainder = remainder.replace(quoted,'');
    const unclearTime = (day && !date) || times.some(time => !matchPlanWhen(time)) || hasTiming.test(remainder) ||
      /(?:点|时|\d)(?:之?前|之?后|左右)|半小时后|每[天周月]|每天|每周/u.test(text);
    const undecided = !decided || /可能|或许|也许|我想|考虑|要不|或者|还是|不确定|没定|待定|如果|只想|然后|另外|顺便|还要|并且|[、；;]/u.test(text);
    // Reconcile grounded model extraction with the previous receipt before proposing a new row.
    const spokenDay=taskDatePattern.exec(text)?.[0];
    if (previousReceipt && !previousReceipt.plannedTime && (!spokenDay || taskDateValue(spokenDay,today)===previousReceipt.dueDate) &&
        times.length===1 && !/(?:另|再|还要|新建|创建|新增|下一节|第二节)/u.test(text)) {
      const match=receiptTimeReply(previousReceipt,activity+'是在'+times[0],today);
      if (match) {
        const target=match.target || match.question?.target;
        if (!unclearTime && !undecided && match.draft) receive(match);
        else receive({question:{...askPlanTime(previousReceipt.title,previousReceipt.dueDate,
          unclearTime ? [] : match.question?.options || [match.draft]),target}});
        return {understood:true};
      }
    }
    if (!unclearTime && !undecided && options.length === 1) receive({draft:options[0]});
    else {
      const question = askPlanTime(title,date || null,unclearTime ? [] : options);
      if (!unclearTime && options.length === 1) question.prompt = '要把「' + title + '」加入计划吗？';
      receive({question});
    }
    return {understood:true};
  });
}
