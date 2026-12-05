import { openTasks, goalProgress, taskRow, taskSummary } from './planning.mjs';
import { focusSummary } from './focus.mjs';
import { attentionSignals } from './survival.mjs';
import { date, localDay, localDayBounds, problem, string } from './domain-common.mjs';
import { taskDueDate } from '../shared/task-date.js';
import { domainAction } from './domains.mjs';
import { shadowJsonTool } from './shadow-tool-definition.mjs';
import { allowedTurn } from './shadow-history.mjs';

export { taskRow };
export function persistTask(db, owner, draft) {
  const result = domainAction(db, owner, 'task.save', draft);
  return taskRow(db, owner, result.id);
}
const str = { type: 'string' };
const schema = (properties, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
export function shadowTools({
  db,
  owner,
  zone,
  scopes,
  previousTask,
  referenceSelected = false,
  taskCommand,
  check,
  remember,
  conversationId,
  memoryVersion = null,
}) {
  const sources = new Map(),
    seenTasks = new Map();
  let draft = null, seenGoal = null;
  const today = localDay(new Date(), zone);
  function agenda({ date: courseDate } = {}, courseView = 'all') {
    check();
    const tasks = openTasks(db, owner, { limit: 12 });
    for (const task of tasks) seenTasks.set(task.id, task);
    const day = date(courseDate);
    if (courseDate !== undefined && !day) problem(400, '课程日期请使用 YYYY-MM-DD。');
    const [start, end] = day ? localDayBounds(day, zone) : [];
    const now = new Date().toISOString();
    const lower = start && (courseView === 'all' || start > now) ? start : now;
    let timeFilter = 'ends_at>?';
    if (courseView === 'next') timeFilter = lower === now ? 'starts_at>?' : 'starts_at>=?';
    const limit = courseView === 'next' ? 1 : day ? 24 : 12;
    const courses = end && lower >= end ? [] : db.prepare(
      `SELECT title,location,important,starts_at AS startsAt,ends_at AS endsAt
       FROM courses WHERE owner_id=? AND cancelled=0 AND ${timeFilter} ${end ? 'AND starts_at<?' : ''}
       ORDER BY starts_at,important DESC,id LIMIT ?`,
    ).all(owner, lower, ...(end ? [end] : []), limit + 1);
    const coursesTruncated = courses.length > limit;
    if (coursesTruncated) courses.pop();
    for (const course of courses) {
      if (course.endsAt <= now) course.scheduleStatus = '已结束';
      else if (course.startsAt <= now) course.scheduleStatus = '正在上课';
      else course.scheduleStatus = '未开始';
    }
    const goal = db
      .prepare(
        "SELECT id,title,reason,next_step AS nextStep,criteria FROM goals WHERE owner_id=? AND status='active'",
      )
      .get(owner);
    const direction = db.prepare("SELECT json_extract(preferences,'$.lifeDirection') AS value FROM player_settings WHERE owner_id=?").get(owner)?.value;
    seenGoal = goal?.id;
    if (goal) {
      Object.assign(goal, goalProgress(db, owner, goal.id));
      const [next] = openTasks(db, owner, { goalId: goal.id });
      if (next) seenTasks.set(next.id, next);
      goal.nextTask = next ?? null;
    }
    return { today, zone, taskSummary: taskSummary(db, owner, today, zone, 3), courseDate: day, coursesTruncated, tasks, courses, direction: direction || null, goal: goal ?? null };
  }
  function signals() {
    check();
    return { attention: attentionSignals(db, owner, zone), focus: focusSummary(db, owner) };
  }
  function search({ query = '' }) {
    check();
    const term = string(query, '关键词', 100).toLowerCase();
    const rows = db
      .prepare(
        `SELECT id,title,source,local_date AS date,
      substr(text,max(1,instr(lower(text),?)-90),600) AS excerpt FROM knowledge_documents
      WHERE owner_id=? AND (instr(lower(title),?)>0 OR instr(lower(text),?)>0 OR ?='')
      ORDER BY (instr(lower(title),?)>0) DESC, imported_at DESC,id DESC LIMIT 4`,
      )
      .all(term, owner, term, term, term, term);
    for (const row of rows) {
      if (sources.size < 12)
        sources.set(row.id, { id: row.id, title: row.title, kind: 'document' });
    }
    return rows;
  }
  function decisions({ query = '' }) {
    check();
    const term = string(query, '关键词', 100);
    const rows = db
      .prepare(
        `SELECT d.id,d.title,d.choice,substr(d.reason,1,600) AS reason,substr(d.result,1,400) AS result
      FROM decisions d LEFT JOIN activities a ON a.id=d.activity_id
      WHERE d.owner_id=? AND (d.activity_id IS NULL OR (a.deleted_at IS NULL AND a.merged_into IS NULL))
      AND (?='' OR instr(d.title,?) OR instr(d.reason,?)) ORDER BY d.updated_at DESC LIMIT 4`,
      )
      .all(owner, term, term, term);
    for (const row of rows)
      if (sources.size < 12)
        sources.set(row.id, { id: row.id, title: row.title, kind: 'decision' });
    return rows;
  }
  function searchHistory({ query }) {
    check();
    const term = string(query, '对话关键词', 100, true);
    const rows = db
      .prepare(
        `SELECT seq,prompt,substr(answer,1,700) AS excerpt,created_at AS createdAt
      FROM shadow_turns WHERE ${allowedTurn} AND (instr(prompt,?)>0 OR instr(answer,?)>0)
      ORDER BY seq DESC LIMIT 4`,
      )
      .all(owner, conversationId, memoryVersion, JSON.stringify(scopes), term, term);
    for (const row of rows)
      if (sources.size < 12)
        sources.set('turn:' + row.seq, {
          id: String(row.seq),
          title: row.prompt.slice(0, 60),
          kind: 'turn',
        });
    return rows;
  }
  function prepareTask(args) {
    check();
    if (draft) problem(400, '每轮最多处理一项计划。');
    // Preserve the operation and values explicitly entered by the player across model tool calls.
    if (taskCommand?.kind === 'reschedule') {
      if (!previousTask) problem(404, '没有找到本轮可改期的计划。');
      args = { id: previousTask.id, dueDate: taskDueDate(taskCommand, today) };
    } else if (taskCommand?.kind === 'create') {
      args = { title: taskCommand.title, dueDate: taskDueDate(taskCommand, today), goalId: args.goalId };
    }
    if (referenceSelected && args.id && args.id !== previousTask?.id)
      problem(409, '本次修改只可用于从历史中选中的计划。');
    let target = args.id === previousTask?.id ? previousTask : null;
    if (args.id && taskCommand?.kind !== 'reschedule') target = seenTasks.get(args.id) || target;
    if (args.id && !target) problem(404, '请先读取要修改的本人计划。');
    if (args.goalId && args.goalId !== seenGoal) problem(404, '请先读取要关联的当前主线。');
    const title = string(args.title ?? target?.title, '计划标题', 300, true);
    const dueDate = date(Object.hasOwn(args, 'dueDate') ? args.dueDate : target?.dueDate);
    draft = {
      title,
      ...(taskCommand?.plannedTime && {plannedTime:taskCommand.plannedTime}),
      ...(args.goalId && { goalId: args.goalId }),
      dueDate,
      ...(target ? {
        id: target.id, expectedUpdatedAt: target.updatedAt,
        expectedStatus: target.status, expectedCompletionSource: target.completionSource,
      } : {}),
    };
    return { prepared: true, title, dueDate };
  }
  const tools = [];
  const add = (name, description, parameters, execute) =>
    tools.push(shadowJsonTool(name, description, parameters, execute));
  if (scopes.includes('wellbeing'))
    add('read_player_status', '读取本人近期偏低的健康自评、生活费余量提醒及专注统计。', schema({}), signals);
  if (remember)
    add(
      'search_history',
      '按关键词查找当前这段对话里的旧消息。只返回本轮资料权限允许的记录。',
      schema({ query: str }, ['query']),
      searchHistory,
    );
  if (scopes.includes('agenda'))
    add(
      'read_agenda',
      '读取本人的未完成计划、主线和课表。查指定日期时传玩家时区的 YYYY-MM-DD，含已经结束和跨日的课，最多 24 节；省略日期查看接下来的 12 节。',
      schema({ date: str }),
      agenda,
    );
  if (scopes.includes('knowledge'))
    add(
      'search_notes',
      '按简短关键词查本人笔记，返回原文片段。无匹配时可换词。空词取最近笔记。',
      schema({ query: str }),
      search,
    );
  if (scopes.includes('decisions'))
    add(
      'find_decisions',
      '查找本人的决定、当时理由和复盘结果。',
      schema({ query: str }),
      decisions,
    );
  if (scopes.includes('agenda'))
    add(
      'prepare_task',
      '准备新增或修改一项计划；与主线相关时可提供已读的 goalId，修改时提供已读任务编号；日期 YYYY-MM-DD。最终是否写入由服务端决定。',
      schema({ id: str, title: str, dueDate: str, goalId: str }),
      prepareTask,
    );
  return {
    tools,
    agenda,
    signals,
    search,
    decisions,
    prepareTask,
    today,
    zone,
    get draft() {
      return draft;
    },
    get sources() {
      return [...sources.values()];
    },
  };
}
