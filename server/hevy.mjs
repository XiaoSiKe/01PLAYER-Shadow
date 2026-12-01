import { createHash, randomUUID } from 'node:crypto';
import { command, committedCommand, problem } from './db.mjs';
import { healthAction } from './health.mjs';
import { seal, unseal } from './settings.mjs';

async function request(apiKey, path, transport, signal) {
  let response;
  try {
    const timeout = AbortSignal.timeout(15000);
    response = await transport(new URL(path, 'https://api.hevyapp.com'), {
      method: 'GET',
      headers: { 'api-key': apiKey, accept: 'application/json' },
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    problem(502, '无法连接 Hevy，稍后可以重试。');
  }
  if (!response.ok) {
    // Do not retain an upstream error page or include its body in a player response.
    await response.body?.cancel().catch(() => {});
    if (response.status === 429) {
      const hint = response.headers.get('retry-after');
      const seconds =
        hint && /^\d+$/.test(hint) ? Number(hint) : (Date.parse(hint) - Date.now()) / 1000;
      throw Object.assign(Error('Hevy 请求较多，请稍后再同步。'), {
        status: 429,
        ...(Number.isFinite(seconds) && seconds > 0 ? { retryAfter: Math.ceil(seconds) } : {}),
      });
    }
    problem(
      502,
      response.status === 401 || response.status === 403
        ? '此密钥没有读取权限，请检查 Hevy 账户与授权。'
        : 'Hevy 暂未返回数据，进度已保留。',
    );
  }
  try {
    const result = await response.json();
    if (result && typeof result === 'object' && !Array.isArray(result)) return result;
  } catch {}
  problem(502, 'Hevy 返回的数据格式无法读取。');
}
async function pages(apiKey, route, list, read, since) {
  let pagesExpected = 1;
  const result = [];
  for (let page = 1; page <= pagesExpected; page++) {
    const q = new URLSearchParams({ page: String(page), pageSize: '10' });
    if (since) q.set('since', since);
    const data = await read(apiKey, route + '?' + q);
    if (
      !Array.isArray(data[list]) ||
      data[list].length > 10 ||
      !Number.isInteger(data.page_count) ||
      data.page_count < 0 ||
      data.page_count > 1000 ||
      (data.page != null && data.page !== page)
    )
      problem(502, 'Hevy 分页不完整，原同步进度已保留。');
    if (page > 1 && pagesExpected !== data.page_count)
      problem(409, 'Hevy 的记录正在更新，请重新同步。');
    pagesExpected = data.page_count;
    result.push(...data[list]);
  }
  return result;
}
export async function hevyAction(
  context,
  user,
  action,
  body,
  idempotency,
  requireCurrentUser,
  ensureProfile,
  signal,
) {
  const { db, key, demo, transport = fetch } = context,
    owner = user.id;
  if (demo) problem(403, '请在个人模式下连接自己的 Hevy 账户。');
  if (!['connect', 'sync', 'disconnect'].includes(action)) problem(404, '连接操作不存在。');
  const fingerprint =
    action === 'connect'
      ? { keyHash: createHash('sha256').update(String(body.apiKey)).digest('hex') }
      : body;
  const commandBody = { route: 'connections/' + action, body: fingerprint };
  const receipt = () => committedCommand(db, owner, idempotency, commandBody);
  const saved = receipt();
  if (saved) return saved;
  const write = (fn) =>
    command(db, owner, idempotency, commandBody, () => {
      ensureProfile();
      return fn();
    });

  const active = context.pendingHevy.get(owner) || new Map();
  const changed = () => Object.assign(Error('连接已变更，请刷新。'), { status: 409 });
  const existing = active.get(idempotency);
  if (existing) {
    // A retry on another device may arrive before the first operation commits.
    // It may receive only the durable receipt, after checking its own session.
    const cancelled = Promise.withResolvers();
    const onAbort = () => cancelled.reject(signal.reason);
    signal?.throwIfAborted();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      await Promise.race([existing.done, cancelled.promise]);
    } catch (error) {
      if (error?.name === 'AbortError' && !signal?.aborted)
        throw Object.assign(Error('原请求已中断，请重试。'), { status: 503, retryAfter: 1 });
      throw error;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      requireCurrentUser();
      signal?.throwIfAborted();
    }
    return receipt();
  }
  if (action === 'disconnect') {
    const result = write(() => {
      db.prepare('DELETE FROM hevy_connections WHERE owner_id=?').run(owner);
      return { connected: false };
    });
    for (const op of active.values()) op.controller.abort(changed());
    return result;
  }

  const controller = new AbortController();
  const operation = { controller };
  const operationSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const prior = db.prepare('SELECT * FROM hevy_connections WHERE owner_id=?').get(owner);
  const revision = db.prepare('SELECT revision FROM hevy_connections WHERE owner_id=?');
  const requireConnection = () => {
    requireCurrentUser();
    operationSignal.throwIfAborted();
    if (revision.get(owner)?.revision !== prior?.revision) throw changed();
  };
  async function read(apiKey, path) {
    requireConnection();
    try {
      return await request(apiKey, path, transport, operationSignal);
    } finally {
      requireConnection();
    }
  }

  context.pendingHevy.set(owner, active);
  active.set(idempotency, operation);
  try {
    operation.done = run();
    return await operation.done;
  } finally {
    active.delete(idempotency);
    if (!active.size) context.pendingHevy.delete(owner);
  }
  async function run() {
    if (action === 'connect') {
      const apiKey = body.apiKey;
      if (typeof apiKey !== 'string' || !apiKey.trim() || apiKey.length > 1024)
        problem(400, '请提供个人 Hevy API 密钥。');
      const profile = await read(apiKey, '/v1/user/info');
      const account = profile.data || profile.user || profile;
      const id = account.id || account.user_id || account.username;
      if (typeof id !== 'string' || !id.trim()) problem(502, '未能核实 Hevy 账户。');
      await read(apiKey, '/v1/workouts?page=1&pageSize=1').then((data) => {
        if (!Array.isArray(data.workouts)) problem(502, '未能核实训练读取权限。');
      });
      requireConnection();
      const result = write(() => {
        db.prepare(
          'INSERT INTO hevy_connections VALUES(?,?,?,?,?) ON CONFLICT(owner_id) DO UPDATE SET source_account=excluded.source_account,secret=excluded.secret,last_success=excluded.last_success,revision=excluded.revision',
        ).run(
          owner,
          id,
          seal(key, apiKey, 'hevy:' + owner),
          prior?.source_account === id ? prior.last_success : null,
          randomUUID(),
        );
        return { connected: true };
      });
      for (const op of active.values()) if (op !== operation) op.controller.abort(changed());
      return result;
    }
    if (!prior) problem(409, '请先连接 Hevy。');
    const apiKey = unseal(key, prior.secret, 'hevy:' + owner);
    const started = new Date().toISOString();
    const workouts = [],
      deletedIds = [];
    if (prior.last_success) {
      const since = new Date(Date.parse(prior.last_success) - 300000).toISOString();
      const events = await pages(apiKey, '/v1/workouts/events', 'events', read, since);
      const seen = new Set();
      for (const event of events) {
        const id = event?.type === 'updated' ? event.workout?.id : event?.id || event?.workout?.id;
        if (typeof id !== 'string' || !id.trim() || !['updated', 'deleted'].includes(event.type))
          problem(502, '同步事件无法识别，原进度已保留。');
        if (seen.has(id)) continue;
        seen.add(id);
        if (event.type === 'deleted') deletedIds.push(id);
        else workouts.push(event.workout);
      }
    } else {
      const count = async () => (await read(apiKey, '/v1/workouts/count')).workout_count;
      const before = await count();
      if (!Number.isSafeInteger(before) || before < 0)
        problem(502, 'Hevy 的训练总数无法读取，原同步进度已保留。');
      workouts.push(...(await pages(apiKey, '/v1/workouts', 'workouts', read)));
      if (
        workouts.some((w) => typeof w?.id !== 'string' || !w.id.trim()) ||
        before !== workouts.length ||
        before !== new Set(workouts.map((w) => w.id)).size ||
        before !== (await count())
      )
        problem(409, 'Hevy 记录有变化，请重新同步以取得完整训练列表。');
    }
    requireConnection();
    return write(() => {
      const result = healthAction(db, owner, 'sync-import', {
        workouts,
        deletedIds,
        sourceAccount: prior.source_account,
      });
      db.prepare('UPDATE hevy_connections SET last_success=?,revision=? WHERE owner_id=?').run(
        started,
        randomUUID(),
        owner,
      );
      return { ...result, lastSuccess: started };
    });
  }
}
