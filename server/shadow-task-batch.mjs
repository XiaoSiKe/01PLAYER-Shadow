import { date, problem, string } from './domain-common.mjs';
import { taskSave } from './planning.mjs';
import { currentPriority, validPriority } from '../shared/task-priority.js';
import { concisePlanTitle } from '../shared/plan-title.js';
import { shadowJsonTool } from './shadow-tool-definition.mjs';

export function taskIntakeTool(text, setItems, initialItems) {
  return shadowJsonTool('prepare_task_list', '把玩家明确要新建的各项计划分别拟稿。逐项引用原文，日期不明确时留空，优先级 0 重要、1 普通。',
    { type:'object', additionalProperties:false, required:['items'], properties:{
      items:{type:'array',minItems:2,maxItems:12,items:{type:'object',additionalProperties:false,
        required:['title','source','priority','reason','dueDate'],properties:{
          title:{type:'string'},source:{type:'string'},priority:{type:'integer',enum:[0,1]},
          reason:{type:'string'},dueDate:{type:'string'},
        }}},
    }}, ({items}) => {
      if (!Array.isArray(items) || items.length < 2 || items.length > 12) problem(400, '请提出 2 至 12 项计划。');
      const drafts = items.map(item => {
        const source = string(item?.source, '计划原文', 500, true);
        if (!text.includes(source) || !validPriority(item.priority)) problem(400, '请核对计划原文和优先级。');
        return { source, title:concisePlanTitle(string(item.title, '计划标题', 300, true)), dueDate:date(item.dueDate),
          priority:item.priority, reason:string(item.reason, '优先级依据', 160, true) };
      });
      if (initialItems) {
        if (drafts.length !== initialItems.length || drafts.some((item, index) => item.source !== initialItems[index].source))
          problem(400, '请按原顺序保留每一项草稿及其原文。');
        setItems(initialItems.map((item, index) => item.reason === '未指定优先级'
          ? { ...item, priority:drafts[index].priority, reason:drafts[index].reason } : item));
      } else setItems(drafts);
      return { count:drafts.length, saved:false };
    });
}

export function acceptTaskBatch(db, owner, row, attachment, edits) {
  const draft = attachment.taskBatch;
  if (!Array.isArray(edits.items) || !edits.items.length || edits.items.length > draft.items.length)
    problem(400, '请逐项核对并选择要保存的计划。');
  let previous = -1;
  const selection = edits.items.map(item => {
    if (!Number.isInteger(item?.index) || item.index <= previous || !draft.items[item.index] || !validPriority(currentPriority(item.priority)))
      problem(400, '所选计划或优先级无效。');
    previous = item.index;
    return {index:item.index, title:string(item.title, '计划标题', 300, true), dueDate:date(item.dueDate), priority:currentPriority(item.priority)};
  });
  if (draft.saved) {
    if (JSON.stringify(selection) !== JSON.stringify(draft.saved.map(({id, ...fields}) => ({...fields,priority:currentPriority(fields.priority)}))))
      problem(409, '这些计划已按另一份选择保存，请刷新核对。');
  } else {
    // The API wraps all task rows, this turn and the command receipt in the same write transaction.
    draft.saved = selection.map(item => ({ ...item, id:taskSave(db, owner, {
      title:item.title, priority:item.priority, dueDate:item.dueDate,
    }).id }));
    db.prepare('UPDATE shadow_turns SET attachments=? WHERE owner_id=? AND seq=?').run(JSON.stringify(attachment), owner, edits.seq);
  }
  return { count:selection.length, seq:edits.seq, conversationId:row.conversation_id, traceId:attachment.traceId };
}
