import { randomUUID } from 'node:crypto';
import { command, problem } from './db.mjs';
import { taskSave } from './planning.mjs';
import { coachMessage, coachName, contractUri, validateCoachCard, validatedDraft } from './coach-protocol.mjs';

const safeId = value => typeof value === 'string' && /^[\w-]{1,160}$/.test(value);
const ongoing = new Set(['confirmed', 'working']);

function config(env) {
  try {
    const endpoint = new URL(env.SHADOW_COACH_ENDPOINT);
    if (!env.SHADOW_COACH_TOKEN || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return null;
    if (endpoint.protocol !== 'https:' &&
        !(endpoint.protocol === 'http:' && ['127.0.0.1','[::1]'].includes(endpoint.hostname))) return null;
    const base = endpoint.href.replace(/\/$/, '');
    return { base, card: endpoint.origin + '/.well-known/agent-card.json', token: env.SHADOW_COACH_TOKEN,
      recipient: { name: coachName, endpoint: base } };
  } catch { return null; }
}

async function readRemote(url, { token, body, method } = {}) {
  const response = await fetch(url, {
    method: method ?? (body ? 'POST' : 'GET'), redirect: 'error', signal: AbortSignal.timeout(7000),
    headers: { accept: 'application/a2a+json, application/json', 'A2A-Version': '1.0', ...(token && {'A2A-Extensions':contractUri}),
      ...(body && { 'content-type': 'application/a2a+json' }), ...(token && { authorization: 'Bearer ' + token }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(Error([401,403].includes(response.status) ? 'coach_auth' : 'coach_unavailable'),{httpStatus:response.status});
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 48 * 1024) throw Error('coach_invalid');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function publicJob(row) {
  return { id: row.id, conversationId: row.conversation_id, text: row.source_text,
    endpoint: row.endpoint, state: row.state, note: row.note, draft: row.draft && JSON.parse(row.draft),
    cancelPending: !!(row.cancel_pending && row.remote_id), taskId: row.task_id, createdAt: row.created_at };
}

export function createSpatialCoach(db, env) {
  const service = config(env);
  const active = new Map();
  const get = (owner, id) => {
    const row = db.prepare('SELECT * FROM coach_delegations WHERE owner_id=? AND id=?').get(owner,id);
    if (!row) problem(404,'这项教练委托不存在。');
    return row;
  };
  function list(owner, conversation, before) {
    const cursor = before == null ? Number.MAX_SAFE_INTEGER : Number(before);
    if (!Number.isSafeInteger(cursor) || cursor<1) problem(400,'无效的委托页码。');
    const rows = db.prepare('SELECT rowid AS cursor,* FROM coach_delegations WHERE owner_id=? AND rowid<?' +
      (conversation ? ' AND conversation_id=?' : '') + ' ORDER BY rowid DESC LIMIT 21')
      .all(owner,cursor,...(conversation ? [conversation] : []));
    const more = rows.length > 20;
    if (more) rows.pop();
    return { recipient: service?.recipient ?? null, jobs: rows.map(publicJob), before:more ? rows.at(-1).cursor : null };
  }
  async function stopRemote(row) {
    if (!service || !row.cancel_pending || row.endpoint !== service.base || !row.remote_id) return;
    let pending = 1, note = '本地原文与建议已清除，远端取消结果仍待核对。';
    try {
      const task = await readRemote(service.base + '/tasks/' + row.remote_id + ':cancel', { token: service.token, body: {} });
      if (task.id === row.remote_id && task.contextId === row.context_id && task.status?.state === 'TASK_STATE_CANCELED') {
        pending = 0; note = '本地原文与建议已清除；教练已确认取消。';
      }
    } catch (error) {
      if (error.httpStatus === 409) {
        try {
          const task = await readRemote(service.base + '/tasks/' + row.remote_id, {token:service.token});
          if (task.id === row.remote_id && task.contextId === row.context_id &&
              ['TASK_STATE_COMPLETED','TASK_STATE_FAILED','TASK_STATE_REJECTED','TASK_STATE_CANCELED'].includes(task.status?.state)) {
            pending = 0; note = '本地原文与建议已清除，已核对远端任务已经结束。';
          }
        } catch { /* The remote state remains unknown until the next check. */ }
      }
    }
    db.prepare("UPDATE coach_delegations SET cancel_pending=?,note=? WHERE id=? AND state='stopped' AND cancel_pending=1").run(pending,note,row.id);
  }
  async function exchange(owner, id, check) {
    const row = get(owner,id);
    if (!ongoing.has(row.state)) return;
    if (!service || row.endpoint !== service.base) problem(409,'接收方配置已变更，请核对并发起新的委托。');
    try {
      const card = await readRemote(service.card);
      validateCoachCard(card,service.base);
      check();
      if (!ongoing.has(get(owner,id).state)) return;
      const reply = row.remote_id
        ? await readRemote(service.base + '/tasks/' + row.remote_id, { token: service.token })
        : await readRemote(service.base + '/message:send', { token: service.token, body: coachMessage(row) });
      check();
      const task = row.remote_id ? reply : reply.task;
      const message = !row.remote_id && reply.message;
      if (task ? (!safeId(task.id) || task.contextId !== row.context_id || (row.remote_id && task.id !== row.remote_id))
          : (!message || message.role !== 'ROLE_AGENT' || !safeId(message.messageId) || message.contextId !== row.context_id))
        throw Error('coach_invalid');
      const remote = task?.id ?? null;
      const current = get(owner,id);
      if (current.state === 'stopped') {
        if (remote && !current.remote_id) {
          db.prepare('UPDATE coach_delegations SET remote_id=? WHERE id=?').run(remote,id);
          await stopRemote(get(owner,id));
        }
        return;
      }
      const remoteState = task?.status?.state ?? (message && 'TASK_STATE_COMPLETED');
      let state = 'failed', note = '', draft = null;
      if (['TASK_STATE_SUBMITTED','TASK_STATE_WORKING'].includes(remoteState)) state = 'working';
      else if (remoteState === 'TASK_STATE_COMPLETED') {
        const parts = message ? message.parts : task.artifacts?.flatMap(artifact => artifact.parts ?? []);
        draft = validatedDraft(parts,row);
        if (draft) state = 'ready';
        else note = '教练已返回，但成果格式或依据与本次原文不符。';
      } else if (remoteState === 'TASK_STATE_INPUT_REQUIRED') {
        state = 'needs_input';
        note = String(task.status.message?.parts?.find(part => typeof part.text === 'string')?.text ||
          '请补充具体的设计约束或观察。').slice(0,600);
      } else note = '教练结束了本次处理，未生成可保存的建议。';
      db.prepare('UPDATE coach_delegations SET remote_id=?,state=?,note=?,draft=? WHERE id=?')
        .run(remote,state,note,draft && JSON.stringify(draft),id);
    } catch (error) {
      if (error.status) throw error;
      const mismatch = ['card_mismatch','coach_invalid'].includes(error.message);
      const note = mismatch ? '接收方身份、接口或回复与约定不符，已停止处理。'
        : error.message === 'coach_auth' ? '教练认证失败，请部署者核对服务凭据。'
          : '暂未取得回执，可用同一委托核对进度。';
      db.prepare("UPDATE coach_delegations SET state=?,note=? WHERE id=? AND state IN ('working','confirmed')")
        .run(mismatch ? 'failed' : row.state,note,id);
    }
  }

  async function action(owner, action, body, key, check, ensureProfile) {
    let id = body.id;
    if (action === 'send') {
      if (!service || body.consent !== true || body.endpoint !== service.base) problem(409,'请核对当前接收方后再授权发送。');
      if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 2400) problem(400,'请输入 1 至 2400 字的反馈。');
      if (body.conversationId != null && (!safeId(body.conversationId) ||
          !db.prepare('SELECT 1 FROM shadow_conversations WHERE id=? AND owner_id=?').get(body.conversationId,owner)))
        problem(404,'对话不存在。');
      const receipt = command(db,owner,key,{ route:'coach/send', body },() => {
        ensureProfile();
        const id = randomUUID();
        db.prepare("INSERT INTO coach_delegations(id,owner_id,conversation_id,endpoint,source_text,message_id,context_id,state,created_at) VALUES(?,?,?,?,?,?,?,'confirmed',?)")
          .run(id,owner,body.conversationId ?? null,service.base,body.text,randomUUID(),randomUUID(),new Date().toISOString());
        return {id};
      });
      id = receipt.id;
    }
    if (!safeId(id)) problem(400,'请选择一项教练委托。');
    const row = get(owner,id);
    if (action === 'send' || action === 'refresh') {
      if (row.state === 'stopped') await stopRemote(row);
      else if (ongoing.has(row.state)) {
        if (!active.has(id)) active.set(id,exchange(owner,id,check).finally(() => active.delete(id)));
        await active.get(id);
      }
    } else if (action === 'withdraw') {
      if (row.state !== 'stopped') {
        const mayBeRunning = ongoing.has(row.state) || row.state === 'needs_input';
        const note = mayBeRunning ? '本地原文与建议已清除。此前发送的文字可能已被接收。'
          : '本地原文与建议已清除。已发给教练的原文需按接收方的保留规则处理。';
        db.prepare("UPDATE coach_delegations SET state='stopped',source_text='',draft=NULL,note=?,cancel_pending=? WHERE id=?")
          .run(note,mayBeRunning ? 1 : 0,id);
      }
      await stopRemote(get(owner,id));
    } else if (action === 'save') {
      command(db,owner,key,{route:'coach/save',body},() => {
        if (row.state === 'saved') return {id:row.task_id};
        if (row.state !== 'ready') problem(409,'请先取得可保存的教练建议。');
        const task = taskSave(db,owner,{title:body.title, dueDate:body.dueDate || null});
        db.prepare("UPDATE coach_delegations SET state='saved', task_id=? WHERE id=?").run(task.id,id);
        return { id:task.id };
      });
    } else problem(404,'教练操作不存在。');
    check();
    return {job:publicJob(get(owner,id))};
  }
  return {list,action};
}
