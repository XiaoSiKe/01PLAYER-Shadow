import { problem } from './domain-common.mjs';

export const taskScope = 'base:record:retrieve';
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const pageSize = 30;

export function configureTaskTable(env) {
  if (!env.FEISHU_TASK_TABLE_URL) return { setup: '请管理员配置飞书任务清单链接。' };
  try {
    const url = new URL(env.FEISHU_TASK_TABLE_URL);
    const app = /^\/base\/([A-Za-z0-9_-]{1,128})\/?$/.exec(url.pathname)?.[1];
    const tables = url.searchParams.getAll('table');
    const views = url.searchParams.getAll('view');
    const [table] = tables, [view] = views;
    const unexpectedParam = [...url.searchParams.keys()].some(name => !['table', 'view', 'from'].includes(name));
    if (url.protocol !== 'https:' || !/(^|\.)feishu\.cn$/.test(url.hostname) ||
        url.username || url.password || url.port || url.hash || !app || !table || !idPattern.test(table) ||
        tables.length !== 1 || views.length > 1 || unexpectedParam || (view !== undefined && !idPattern.test(view)))
      throw Error();
    const source = new URL('/base/' + app, url.origin);
    source.searchParams.set('table', table);
    if (view) source.searchParams.set('view', view);
    const fields = {
      title: env.FEISHU_TASK_TITLE_FIELD ?? '任务名称', owner: env.FEISHU_TASK_OWNER_FIELD ?? '负责人',
      deadline: env.FEISHU_TASK_DEADLINE_FIELD ?? '截止时间', status: env.FEISHU_TASK_STATUS_FIELD ?? '状态',
    };
    const names = Object.values(fields);
    if (names.some(name => typeof name !== 'string' || !name.trim() || name.length > 200) || new Set(names).size !== names.length)
      return { setup: '请管理员核对任务清单的四个字段名称。' };
    return { setup: '', path: '/open-apis/bitable/v1/apps/' + app + '/tables/' + table + '/records/search',
      view, fields, source: source.href, binding: JSON.stringify([source.href, names]) };
  } catch { return { setup: '请管理员核对飞书任务清单链接中的数据表和视图。' }; }
}

function cellText(value, member = false) {
  if (typeof value === 'string') return value.trim().slice(0, 256);
  if (!Array.isArray(value)) return '';
  const property = member ? 'name' : 'text';
  const parts = value.map(part => typeof part === 'string' ? part : part?.[property]).filter(part => typeof part === 'string');
  return parts.join(member ? '、' : '').trim().slice(0, 256);
}

function taskRecord(config, item) {
  const id = item?.record_id, fields = item?.fields;
  if (typeof id !== 'string' || !idPattern.test(id) || !fields || typeof fields !== 'object' || Array.isArray(fields))
    problem(502, '飞书未返回有效的任务记录。');
  const rawDate = fields[config.fields.deadline];
  const date = Number.isSafeInteger(rawDate) ? new Date(rawDate) : null;
  const source = new URL(config.source);
  source.searchParams.set('record', id);
  return { id, title: cellText(fields[config.fields.title]) || '未命名任务',
    owner: cellText(fields[config.fields.owner], true), status: cellText(fields[config.fields.status]),
    deadline: date && Number.isFinite(date.getTime()) ? date.toISOString() : '', sourceUrl: source.href };
}

export async function fetchTaskPage(config, read, cursor) {
  const data = await read(config.path, { page_size: pageSize, ...(cursor && { page_token: cursor }) },
    { field_names: Object.values(config.fields), ...(config.view && { view_id: config.view }), automatic_fields: false });
  if (!Array.isArray(data.items) || data.items.length > pageSize || typeof data.has_more !== 'boolean' ||
      (data.has_more && (typeof data.page_token !== 'string' || !data.page_token || data.page_token.length > 2048 ||
        data.page_token === cursor)))
    problem(502, '飞书未返回完整的任务分页。');
  return { rows: data.items.map(item => taskRecord(config, item)), next: data.has_more ? data.page_token : null };
}
