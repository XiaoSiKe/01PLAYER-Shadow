import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { command, committedCommand, problem } from './db.mjs';
import { seal, unseal } from './secrets.mjs';
import { feishuProvider, feishuScopes, feishuWriteScopes } from './feishu-provider.mjs';
import { createFeishuPublisher } from './feishu-publish.mjs';

import { configureTaskTable, fetchTaskPage, taskScope } from './feishu-tasks.mjs';

const random = () => randomBytes(32).toString('base64url');
const wiki = '/open-apis/wiki/v2/spaces';
const docx = '/open-apis/docx/v1/documents/';
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const proofLife = 15 * 60_000;
const privateScope = (owner, id) => JSON.stringify(['feishu-document', owner, id]);
const summaryColumns = 'id,title,space_name AS spaceName,imported_at AS importedAt';

const tokenScope = owner => JSON.stringify(['feishu-token', owner]);

export function verifyFeishuKey(db, key, sample) {
  const limit = sample ? ' LIMIT 1' : '';
  for (const row of db.prepare('SELECT owner_id,token_cipher FROM feishu_connections' + limit).iterate())
    unseal(key, row.token_cipher, tokenScope(row.owner_id));
  for (const row of db.prepare('SELECT owner_id,id,text_cipher FROM feishu_documents' + limit).iterate())
    unseal(key, row.text_cipher, privateScope(row.owner_id, row.id));
}

export function exportFeishu(db, key, owner) {
  return db.prepare(`SELECT ${summaryColumns},text_cipher FROM feishu_documents WHERE owner_id=? ORDER BY imported_at DESC,id`)
    .all(owner).map(({ text_cipher, ...doc }) => ({ ...doc, text: unseal(key, text_cipher, privateScope(owner, doc.id)) }));
}

export function createFeishu({ db, key, env, demo, adapters }) {
  const provider = feishuProvider(env, adapters);
  const taskTable = configureTaskTable(env);
  const pending = new Map();
  const importing = new Map();
  const publish = createFeishuPublisher(db);
  const connection = owner => db.prepare('SELECT * FROM feishu_connections WHERE owner_id=?').get(owner);
  const setup = demo ? '请在个人模式连接自己的飞书账号。' : provider.setup;
  function summary(owner) {
    const row = connection(owner);
    return {
      taskSetup: taskTable.setup, taskScope, taskAuthorized: Boolean(row?.task_access && !row.revoking && row.expires_at > Date.now()),
      writeScopes: feishuWriteScopes, writeAuthorized: Boolean(row?.write_access && !row.revoking && row.expires_at > Date.now()),
      setup, scopes: feishuScopes, state: row?.revoking ? 'revoking' : !row ? 'disconnected' : row.expires_at > Date.now() ? 'connected' : 'expired',
      pending: (pending.get(owner)?.expires || 0) > Date.now(), expiresAt: row?.expires_at ?? null,

    };
  }
  function status(owner) {
    return { ...summary(owner), documents: db.prepare(`SELECT ${summaryColumns} FROM feishu_documents WHERE owner_id=? ORDER BY imported_at DESC,id`).all(owner) };
  }
  function localDocument(owner, id) {
    const row = db.prepare(`SELECT ${summaryColumns},text_cipher FROM feishu_documents WHERE owner_id=? AND id=?`).get(owner, id);
    if (!row) problem(404, '找不到这份飞书导入资料。');
    const { text_cipher, ...doc } = row;
    return { ...doc, text: unseal(key, text_cipher, privateScope(owner, doc.id)) };
  }
  function start(owner, session, includeTasks, includeWrite, from) {
    if (setup) problem(503, setup);
    if (includeTasks && taskTable.setup) problem(503, taskTable.setup);
    const row = connection(owner);
    const active = row && row.expires_at > Date.now();
    if (row?.revoking || (active && !(includeWrite && !row.write_access))) problem(409, '请先断开已有的飞书连接。');
    const scopes = [...feishuScopes, ...((includeTasks || (active && row.task_access)) ? [taskScope] : []),
      ...(includeWrite ? feishuWriteScopes : [])];
    for (const [id, attempt] of pending) if (attempt.expires <= Date.now()) pending.delete(id);
    const state = random(), verifier = random();
    const returnPage = from === 'interconnect-feishu' ? from : 'connections';
    pending.set(owner, { state, verifier, session, scopes, returnPage, expires: Date.now() + 10 * 60_000 });
    return { authorizationUrl: provider.authorize(state, verifier, scopes) };
  }
  async function callback(owner, session, query, check, ensure, { includeReturnPage = false } = {}) {
    const attempt = pending.get(owner);
    const done = (result, returnPage = attempt?.returnPage || 'connections') => includeReturnPage ? {result,returnPage} : result;
    if (!attempt || attempt.used || attempt.session !== session || attempt.state !== query.get('state') || attempt.expires <= Date.now())
      return done('invalid','connections');
    attempt.used = true;
    try {
      if (query.get('error') === 'access_denied') return done('cancelled');
      const code = query.get('code');
      if (!code || code.length > 4096 || query.has('error')) return done('failed');
      const grant = await provider.exchange(code, attempt.verifier);
      try {
        const scopes = new Set(typeof grant.scope === 'string' ? grant.scope.split(/\s+/).filter(Boolean) : []);
        if (typeof grant.access_token !== 'string' || !grant.access_token || grant.access_token.length > 16384 ||
            scopes.size !== attempt.scopes.length || attempt.scopes.some(s => !scopes.has(s)) || grant.refresh_token ||
            !Number.isSafeInteger(grant.expires_in) || grant.expires_in < 1 || grant.token_type?.toLowerCase() !== 'bearer')
          problem(403, '飞书返回的授权与请求范围不一致。');
        check();
        if (pending.get(owner) !== attempt || attempt.expires <= Date.now()) problem(409, '授权已取消或过期。');
        ensure();
        const old = connection(owner);
        db.prepare(`INSERT OR REPLACE INTO feishu_connections(owner_id,generation,token_cipher,expires_at,task_access,write_access) VALUES(?,?,?,?,?,?)`)
          .run(owner, randomUUID(), seal(key, grant.access_token, tokenScope(owner)), Date.now() + grant.expires_in * 1000,
            +scopes.has(taskScope), +feishuWriteScopes.every(s => scopes.has(s)));
        if (old && old.expires_at > Date.now()) {
          const previous = unseal(key, old.token_cipher, tokenScope(owner));
          if (previous !== grant.access_token) await provider.revoke(previous).catch(() => {});
        }
      } catch {
        if (grant.refresh_token) await provider.revoke(grant.refresh_token, 'refresh_token').catch(() => {});
        const existing = connection(owner);
        const retained = existing && !existing.revoking && existing.expires_at > Date.now()
          ? unseal(key, existing.token_cipher, tokenScope(owner)) : null;
        if (grant.access_token && grant.access_token !== retained) await provider.revoke(grant.access_token).catch(() => {});
        return done('failed');
      }
      return done('connected');
    } catch { return done('failed'); }
    finally { if (pending.get(owner) === attempt) pending.delete(owner); }
  }
  function reader(owner, row, check, binding = '') {
    if (setup) problem(503, setup);
    function current() {
      check();
      const now = connection(owner);
      if (!row || now?.generation !== row.generation || now.revoking || now.expires_at <= Date.now())
        problem(409, '飞书授权已失效，请重新连接。');
    }
    current();
    const token = unseal(key, row.token_cipher, tokenScope(owner));
    const scope = JSON.stringify(['feishu-selection', owner, row.generation, ...(binding ? [binding] : [])]);
    function issue(kind, data) { return seal(key, JSON.stringify({ kind, expires: Date.now() + proofLife, ...data }), scope); }
    function open(value, kind) {
      let data;
      try { if (typeof value === 'string' && value.length < 8192) data = JSON.parse(unseal(key, value, scope)); } catch {}
      if (!data || data.kind !== kind || data.expires <= Date.now()) problem(400, '飞书选择已失效，请重新读取。');
      return data;
    }
    async function read(path, params, searchBody) {
      current();
      const result = await provider.call(token, path, params, searchBody);
      current();
      return result;
    }
    async function write(path, params, payload) {
      try {
        current();
        if (!row.write_access) problem(403, '请先授权写入个人飞书知识库。');
      } catch (error) {
        error.definitelyRejected = true;
        throw error;
      }
      const result = await provider.call(token, path, params, payload, true);
      current();
      return result;
    }
    return { read, write, issue, open };
  }
  function taskReader(owner, check) {
    if (taskTable.setup) problem(503, taskTable.setup);
    const row = connection(owner);
    const client = reader(owner, row, check, taskTable.binding);
    if (!row.task_access) problem(403, '请先授权读取飞书任务清单。');
    return client;
  }
  async function readTask(owner, selection, check) {
    const { read, open } = taskReader(owner, check);
    const selected = open(selection, 'task');
    const page = await fetchTaskPage(taskTable, read, selected.cursor);
    const task = page.rows.find(task => task.id === selected.id);
    if (!task) problem(409, '这条记录已移出当前页或不可见，请刷新飞书任务清单。');
    return task;
  }
  async function action({ action, owner, session, body, check, reqKey }) {
    if (action === 'start') return start(owner, session, body.includeTasks === true, body.includeWrite === true, body.from);
    if (action === 'cancel') { pending.delete(owner); return { cancelled: true }; }
    const commandBody = { route: 'feishu/' + action, body };
    if (['delete','import'].includes(action)) {
      const existing = committedCommand(db, owner, reqKey, commandBody);
      if (existing) return existing;
    }
    if (action === 'delete') {
      const id = typeof body.id === 'string' ? body.id : '';
      const result = command(db, owner, reqKey, commandBody, () => {
        if (!db.prepare('DELETE FROM feishu_documents WHERE owner_id=? AND id=?').run(owner, id).changes)
          problem(404, '找不到这份飞书导入资料。');
        return { deleted: true };
      });
      importing.delete(privateScope(owner, id));
      return result;
    }
    const row = connection(owner);
    if (action === 'disconnect') {
      pending.delete(owner);
      if (!row) return { disconnected: true };
      db.prepare('UPDATE feishu_connections SET revoking=1 WHERE owner_id=?').run(owner);
      if (row.expires_at > Date.now()) await provider.revoke(unseal(key, row.token_cipher, tokenScope(owner)));
      db.prepare('DELETE FROM feishu_connections WHERE owner_id=? AND generation=?').run(owner, row.generation);
      return { disconnected: true };
    }
    if (action === 'forget') {
      if (!row?.revoking) problem(409, '请先尝试撤销授权。');
      db.prepare('DELETE FROM feishu_connections WHERE owner_id=? AND generation=?').run(owner, row.generation);
      return { forgotten: true };
    }
    if (['write-library','publish-preview','publish'].includes(action)) {
      const client = reader(owner, row, check);
      if (!row.write_access) problem(403, '请先授权写入个人飞书知识库。');
      return publish(action, owner, body, client);
    }
    if (!['spaces','nodes','import','tasks'].includes(action)) problem(404, '飞书操作不存在。');
    if (action === 'tasks') {
      const { read, issue, open } = taskReader(owner, check);
      const cursor = body.next != null ? open(body.next, 'task-page').cursor : null;
      const page = await fetchTaskPage(taskTable, read, cursor);
      return { rows: page.rows.map(task => ({ ...task, selection: issue('task', { id: task.id, cursor }) })),
        next: page.next ? issue('task-page', { cursor: page.next }) : null };
    }
    const { issue, open, read } = reader(owner, row, check);
    if (action === 'spaces' || action === 'nodes') {
      const selection = action === 'nodes' ? open(body.selection, 'folder') : {};
      const { spaceId, spaceName, parent } = selection;
      const page = body.next ? open(body.next, 'page') : {};
      if (body.next && (page.spaceId !== spaceId || page.parent !== parent)) problem(400, '分页与所选空间不匹配。');
      const data = await read(spaceId ? wiki + '/' + spaceId + '/nodes' : wiki, {
        page_size: 30, ...(parent && { parent_node_token: parent }), ...(body.next && { page_token: page.cursor }),
      });
      if (!Array.isArray(data.items) || (data.has_more && (typeof data.page_token !== 'string' || !data.page_token || data.page_token.length > 2048)))
        problem(502, '飞书未返回完整的目录。');
      const rows = [];
      for (const item of data.items) {
        if (action === 'spaces') {
          if (!validId(item.space_id)) continue;
          const title = String(item.name || '未命名空间').slice(0, 256);
          rows.push({ title, folder: issue('folder', { spaceId: item.space_id, spaceName: title }) });
        } else {
          if (!validId(item.node_token) || String(item.space_id) !== spaceId) continue;
          const selectable = item.node_type === 'origin';
          const branch = { spaceId, spaceName, parent: item.node_token };
          rows.push({ title: String(item.title || '未命名页面').slice(0,256), type: item.obj_type,
            folder: selectable && item.has_child ? issue('folder', { ...branch, personal: selection.personal }) : null,
            ...(selectable && selection.personal && row.write_access && { target: issue('write-target', {
              spaceId, parent: item.node_token, parentOfTarget: parent || '', label: String(item.title || '未命名页面').slice(0,256) }) }),
            document: selectable && item.obj_type === 'docx' ? issue('document', branch) : null,
          });
        }
      }
      return { rows, next: data.has_more ? issue('page', { spaceId, parent, cursor: data.page_token }) : null };
    }
    const selected = open(body.selection, 'document');
    const id = createHash('sha256').update(JSON.stringify([selected.spaceId, selected.parent])).digest('hex');
    const slot = privateScope(owner, id);
    if (importing.has(slot)) problem(409, '此文档正在导入，请稍后再试。');
    const ticket = {};
    importing.set(slot, ticket);
    try {
      const { node } = await read(wiki + '/get_node', { token: selected.parent });
      if (node?.space_id !== selected.spaceId || node.node_token !== selected.parent || node.node_type !== 'origin' ||
          node.obj_type !== 'docx' || !validId(node.obj_token))
        problem(409, '此文档已移动或类型已变化，请重新选择。');
      const { content } = await read(docx + node.obj_token + '/raw_content', {});
      if (typeof content !== 'string') problem(502, '飞书未返回文档正文。');
      if (Buffer.byteLength(content) > 512 * 1024) problem(413, '该文档超过单份 512 KB 的导入上限。');
      if (importing.get(slot) !== ticket) problem(409, '导入过程中已删除副本，请重新选择。');
      const title = String(node.title || '未命名文档').slice(0,256);
      return command(db, owner, reqKey, commandBody, () => {
        db.prepare(`INSERT INTO feishu_documents(owner_id,id,space_name,title,text_cipher,imported_at) VALUES(?,?,?,?,?,?)
          ON CONFLICT(owner_id,id) DO UPDATE SET space_name=excluded.space_name,title=excluded.title,
          text_cipher=excluded.text_cipher,imported_at=excluded.imported_at`)
          .run(owner, id, selected.spaceName, title, seal(key, content, privateScope(owner, id)), new Date().toISOString());
        return { imported: true, id, title };
      });
    } finally {
      if (importing.get(slot) === ticket) importing.delete(slot);
    }
  }
  return { status, summary, callback, action, localDocument, readTask };
}
