import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { whoopCategories, whoopGrantActions } from '../shared/whoop.js';
import { localDay, problem } from './domain-common.mjs';
import { seal, unseal } from './secrets.mjs';
import { whoopProvider } from './whoop-provider.mjs';

const useColumns = { notice:'allow_notice', model:'allow_model', friends:'allow_friends' };
const unitLabel = { sleep:'睡眠表现', recovery:'恢复分数', workout:'训练强度' };
const fourHours = 4 * 60 * 60_000;
const scopeFor = (owner, kind) => JSON.stringify(['WHOOP', owner, kind]);
function decode(key, owner, kind, value) { return JSON.parse(unseal(key, value, scopeFor(owner,kind))); }
function encode(key, owner, kind, value) { return seal(key, JSON.stringify(value), scopeFor(owner,kind)); }

export function verifyWhoopKey(db, key, sample) {
  for (const [table, column] of [['whoop_connections', 'credentials'], ['whoop_copies','content'], ['whoop_previous_copies','content']]) {
    for (const row of db.prepare('SELECT owner_id,' + column + ' FROM ' + table + (sample ? ' LIMIT 1' : '')).iterate())
      decode(key, row.owner_id, column, row[column]);
  }
}
function validateGrant(grant, expected) {
  const scopes = new Set(typeof grant.scope === 'string' ? grant.scope.trim().split(/\s+/) : []);
  const offline = expected.includes('offline');
  if (typeof grant.access_token !== 'string' || !grant.access_token || grant.access_token.length > 16384 ||
    !Number.isSafeInteger(grant.expires_in) || grant.expires_in <= 0 || grant.expires_in > 365 * 86400 ||
    grant.token_type?.toLowerCase() !== 'bearer' || scopes.size !== expected.length ||
    expected.some(scope => !scopes.has(scope)) || (offline
      ? typeof grant.refresh_token !== 'string' || !grant.refresh_token || grant.refresh_token.length > 16384
      : Boolean(grant.refresh_token))) problem(403, 'WHOOP 返回的授权范围不符，请重新授权。');
  return { access: grant.access_token, refresh: grant.refresh_token || null };
}

export function createWhoop({ db, key, env, demo, transport, accountRevision, clock = Date.now }) {
  const provider = whoopProvider(env, transport);
  const setup = demo ? '请登录个人实例连接 WHOOP。' : provider.setup;
  const pending = new Map(), working = new Map(), revocations = new Map();
  const shutdown = new AbortController();
  const connection = owner => db.prepare('SELECT * FROM whoop_connections WHERE owner_id=?').get(owner);
  const copyRevision = content => createHash('sha256').update(content).digest('hex');
  function copy(owner) {
    const row = db.prepare('SELECT synced_at,content FROM whoop_copies WHERE owner_id=?').get(owner);
    return row ? { source: 'WHOOP', syncedAt: row.synced_at, revision:copyRevision(row.content), records: decode(key, owner, 'content', row.content) } : null;
  }
  function summary(owner) {
    const row = connection(owner);
    return { setup, generation:row?.generation, pending: (pending.get(owner)?.until || 0) > clock(), categories: row ? JSON.parse(row.scopes) : [],
      uses: { notice:Boolean(row?.allow_notice), model:Boolean(row?.allow_model), friends:Boolean(row?.allow_friends) },
      state: !row ? 'disconnected' : row.revoking ? 'revoking' :
        row.needs_auth || row.account_revision !== accountRevision(owner) || (!row.auto_sync && row.expires_at <= clock()) ? 'expired' : 'connected',
      autoSync: Boolean(row?.auto_sync && !row.revoking && !row.needs_auth && row.account_revision === accountRevision(owner)), expiresAt: row?.expires_at, lastError: row?.last_error };
  }
  function previousCopies(owner) {
    return db.prepare('SELECT id,synced_at AS syncedAt FROM whoop_previous_copies WHERE owner_id=? ORDER BY synced_at DESC,id').all(owner);
  }
  function previousCopy(owner,id) {
    const row = db.prepare('SELECT synced_at,content FROM whoop_previous_copies WHERE owner_id=? AND id=?').get(owner,id);
    if (!row) problem(404,'找不到这份历史 WHOOP 副本。');
    return { source:'WHOOP',id,syncedAt:row.synced_at,records:decode(key,owner,'content',row.content) };
  }
  function replacementKey(owner) {
    const conn = connection(owner);
    const snapshot = db.prepare('SELECT synced_at FROM whoop_copies WHERE owner_id=?').get(owner);
    if (!conn && !snapshot) return null;
    return createHash('sha256').update(JSON.stringify([conn?.generation,conn?.auto_sync,conn?.allow_notice,
      conn?.allow_model,conn?.allow_friends,snapshot?.synced_at])).digest('hex');
  }
  function status(owner) {
    return { ...summary(owner), copy:copy(owner), previous:previousCopies(owner), replacementKey:replacementKey(owner) };
  }
  function usable(row) {
    return row && !row.revoking && !row.needs_auth && row.account_revision === accountRevision(row.owner_id) &&
      (row.expires_at > clock() || row.auto_sync);
  }
  function notice(owner, zone) {
    const meta = db.prepare(`SELECT c.owner_id,c.account_revision,c.expires_at,c.auto_sync,c.revoking,c.needs_auth,
      d.synced_at,d.newest_at,d.newest_category FROM whoop_connections c JOIN whoop_copies d USING(owner_id)
      WHERE c.owner_id=? AND c.allow_notice=1 AND d.newest_at IS NOT NULL`).get(owner);
    if (!usable(meta)) return null;
    const now = clock(), stamp = Date.parse(meta.newest_at), day = localDay(now,zone);
    if (!Number.isFinite(stamp) || stamp > now || now - meta.synced_at > 86400000 || localDay(stamp,zone) !== day) return null;
    return { at:meta.newest_at, day, category:meta.newest_category, text:'WHOOP 今天有新的' + whoopCategories[meta.newest_category] + '记录，可到零一互联查看。' };
  }
  function excerpt(owner, ref, purpose) {
    if (!['model','friends'].includes(purpose)) problem(400, '请选择本次 WHOOP 指标的用途。');
    const row = connection(owner);
    if (!usable(row) || !row[useColumns[purpose]]) problem(403, '请先为此用途单独授权 WHOOP 指标。');
    const snapshot = copy(owner);
    if (!snapshot || !ref || ref.grant !== row.generation || ref.syncedAt !== snapshot.syncedAt) problem(409, 'WHOOP 副本已更新或删除，请重新选择记录。');
    const item = snapshot.records.find(r => r.category === ref.category && r.id === ref.id);
    if (!item || item.value === null) problem(404, '所选 WHOOP 指标不可用。');
    const value = item.value + (item.category === 'workout' ? '' : '%');
    return { ref:{ id:item.id, category:item.category, syncedAt:snapshot.syncedAt, grant:row.generation },
      text:'WHOOP 参考资料 · ' + item.at + ' · ' + unitLabel[item.category] + ' ' + value };
  }
  function setUse(owner, body) {
    if (!Object.hasOwn(useColumns,body.purpose) || typeof body.enabled !== 'boolean')
      problem(400, '请选择有效的 WHOOP 用途。');
    const row = connection(owner);
    if (!row || (body.enabled && !usable(row))) problem(403, '请先授权 WHOOP。');
    db.prepare('UPDATE whoop_connections SET '+useColumns[body.purpose]+'=? WHERE owner_id=?').run(+body.enabled,owner);
    return { saved:true };
  }
  function pauseAuto(owner) {
    const row = connection(owner);
    if (!row || row.revoking) problem(409, '当前没有可以调整的 WHOOP 连接。');
    const job = working.get(owner);
    if (job) job.cancelled = true;
    pending.delete(owner);
    const credentials = decode(key,owner,'credentials',row.credentials);
    db.prepare('UPDATE whoop_connections SET auto_sync=0,credentials=? WHERE owner_id=?')
      .run(encode(key,owner,'credentials',{access:credentials.access,refresh:null}),owner);
    return { paused:true };
  }
  function start(owner, session, body) {
    if (setup) problem(503, setup);
    const previous = connection(owner);
    if (previous && (previous.revoking || (usable(previous) && (previous.auto_sync || body.autoSync !== true))))
      problem(409, '请先断开现有 WHOOP 连接，再选择新的授权。');
    const expectedKey = replacementKey(owner);
    if (expectedKey && body.replacementKey !== expectedKey)
      problem(409,'请核对现有副本与用途授权，再确认重新连接 WHOOP。');
    const types = body.categories;
    if (!Array.isArray(types) || !types.length || new Set(types).size !== types.length ||
      types.some(type => typeof type !== 'string' || !Object.hasOwn(whoopCategories, type)) || body.saveCopy !== true ||
      typeof body.autoSync !== 'boolean') problem(400, '请选择授权的数据类别并确认在个人档案保存近七天副本。');
    for (const [id, value] of pending) if (value.until <= clock()) pending.delete(id);
    const scopes = types.map(type => 'read:' + type);
    if (body.autoSync) scopes.push('offline');
    const attempt = { session, state: randomBytes(6).toString('base64url'), categories: types, scopes,
      expectedKey, prior: previous?.generation, auto: body.autoSync, until: clock() + 10 * 60_000 };
    pending.set(owner, attempt);
    return { authorizationUrl: provider.authorize(attempt.state, scopes) };
  }
  async function callback(owner, session, query, check, ensure) {
    const attempt = pending.get(owner);
    if (!attempt || attempt.used || attempt.session !== session || attempt.state !== query.get('state') || attempt.until <= clock()) return 'invalid';
    attempt.used = true;
    let grant;
    try {
      if (query.get('error') === 'access_denied') return 'cancelled';
      const code = query.get('code');
      if (query.has('error') || !code || code.length > 4096) return 'failed';
      grant = await provider.exchange(code, shutdown.signal);
      const credentials = validateGrant(grant, attempt.scopes);
      check();
      if (shutdown.signal.aborted || pending.get(owner) !== attempt || attempt.until <= clock() || connection(owner)?.generation !== attempt.prior || replacementKey(owner) !== attempt.expectedKey) return 'invalid';
      ensure();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('INSERT OR REPLACE INTO whoop_connections(owner_id,generation,scopes,credentials,expires_at,auto_sync,account_revision) VALUES(?,?,?,?,?,?,?)')
          .run(owner, randomUUID(), JSON.stringify(attempt.categories), encode(key,owner,'credentials',credentials),
            clock() + grant.expires_in * 1000, +attempt.auto, accountRevision(owner));
        // A new grant can belong to another WHOOP member. Historic copies remain readable
        // by the same Shadow owner and are excluded from all active per-grant uses.
        db.prepare(`INSERT INTO whoop_previous_copies(owner_id,id,synced_at,content)
          SELECT owner_id,?,synced_at,content FROM whoop_copies WHERE owner_id=?`).run(randomUUID(),owner);
        db.prepare('DELETE FROM whoop_copies WHERE owner_id=?').run(owner);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      grant = null;
      return 'connected';
    } catch { return 'failed'; }
    finally {
      if (pending.get(owner) === attempt) pending.delete(owner);
      if (grant?.access_token) await provider.revoke(grant.access_token, shutdown.signal).catch(() => {});
    }
  }
  function sync(owner, check = () => {}) {
    if (setup) problem(503, setup);
    if (working.has(owner)) problem(409, 'WHOOP 正在同步，请稍后查看。');
    const row = connection(owner);
    if (!row || row.revoking || row.needs_auth || row.account_revision !== accountRevision(owner)) problem(403, '请先授权自己的 WHOOP 账户。');
    const categories = JSON.parse(row.scopes), ticket = {};
    function current() {
      if (shutdown.signal.aborted) problem(503, '同步已停止。');
      const current = connection(owner);
      if (ticket.cancelled || current?.generation !== row.generation || current.revoking || accountRevision(owner) !== row.account_revision)
        problem(409, '连接状态已变更，本次同步已停止。');
      check();
    }
    async function run() {
      let credentials = decode(key, owner, 'credentials', row.credentials);
      if (row.expires_at <= clock() + 5000) {
        if (!credentials.refresh || !row.auto_sync) problem(403, 'WHOOP 授权已到期，请重新授权。');
        const grant = await provider.refresh(credentials.refresh, shutdown.signal);
        const expected = [...categories.map(type => 'read:' + type), 'offline'];
        try { credentials = validateGrant(grant, expected); }
        catch (error) {
          if (grant?.access_token) await provider.revoke(grant.access_token, shutdown.signal).catch(() => {});
          throw error;
        }
        if (shutdown.signal.aborted) return;
        // Rotation invalidates the old token. Preserve the current one for an in-flight disconnect.
        if (!connection(owner)?.auto_sync) credentials.refresh = null;
        db.prepare('UPDATE whoop_connections SET credentials=?,expires_at=? WHERE owner_id=? AND generation=?')
          .run(encode(key,owner,'credentials',credentials), clock() + grant.expires_in * 1000, owner, row.generation);
      }
      current();
      const time = clock();
      const records = await provider.read(credentials.access, categories, time, shutdown.signal, current);
      current();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(`INSERT INTO whoop_copies(owner_id,synced_at,newest_at,newest_category,content) VALUES(?,?,?,?,?)
          ON CONFLICT(owner_id) DO UPDATE SET synced_at=excluded.synced_at,newest_at=excluded.newest_at,newest_category=excluded.newest_category,content=excluded.content`)
          .run(owner, time, records[0]?.at || null, records[0]?.category || null, encode(key, owner, 'content', records));
        db.prepare('UPDATE whoop_connections SET next_sync=?,last_error=NULL WHERE owner_id=?').run(time + fourHours, owner);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return { synced: true, count: records.length };
    }
    working.set(owner, ticket);
    ticket.done = run().catch(error => {
      if (!shutdown.signal.aborted && !ticket.cancelled)
        db.prepare('UPDATE whoop_connections SET next_sync=?,last_error=?,needs_auth=? WHERE owner_id=? AND generation=? AND revoking=0')
          .run(clock() + (error.status === 403 ? fourHours : 15 * 60_000), error.status === 403 ? '授权已失效，请重新连接。' : '上次同步未完成。', +(error.status === 403), owner,row.generation);
      throw error;
    }).finally(() => working.delete(owner));
    return ticket.done;
  }
  async function disconnect(owner, forget, check) {
    pending.delete(owner);
    const row = connection(owner);
    if (!row) return { disconnected: true };
    if (revocations.has(owner)) problem(409, '正在撤销 WHOOP 授权。');
    if (forget && !row.revoking) problem(409, '请先撤销 WHOOP 授权。');
    db.prepare('UPDATE whoop_connections SET revoking=1 WHERE owner_id=?').run(owner);
    revocations.set(owner, true);
    try {
      const ticket = working.get(owner);
      if (ticket) { ticket.cancelled = true; await ticket.done.catch(() => {}); }
      check();
      if (!forget) {
        const latest = connection(owner), credentials = decode(key,owner,'credentials',latest.credentials);
        let access = credentials.access;
        if (latest.expires_at <= clock() && credentials.refresh) {
          const grant = await provider.refresh(credentials.refresh, shutdown.signal);
          const updated = validateGrant(grant, [...JSON.parse(latest.scopes).map(v => 'read:' + v), 'offline']);
          check();
          db.prepare('UPDATE whoop_connections SET credentials=?,expires_at=? WHERE owner_id=?')
            .run(encode(key,owner,'credentials',updated),clock() + grant.expires_in * 1000,owner);
          access = updated.access;
        }
        await provider.revoke(access, shutdown.signal);
      }
      check();
      db.prepare('DELETE FROM whoop_connections WHERE owner_id=? AND generation=?').run(owner,row.generation);
      return { disconnected: true };
    } finally { revocations.delete(owner); }
  }
  async function action(name, owner, session, body, check) {
    if (whoopGrantActions.includes(name) && (body.grant ?? null) !== (connection(owner)?.generation ?? null))
      problem(409,'WHOOP 授权已变更，请核对当前连接后重试。');
    if (name === 'start') return start(owner,session,body);
    if (name === 'cancel') { pending.delete(owner); return { cancelled: true }; }
    if (name === 'uses') return setUse(owner,body);
    if (name === 'pause') return pauseAuto(owner);
    if (name === 'excerpt') return excerpt(owner,body.ref,body.purpose);
    if (name === 'sync') return sync(owner,check);
    if (name === 'disconnect' || name === 'forget') return disconnect(owner,name === 'forget',check);
    if (name === 'delete-previous') {
      if (typeof body.id !== 'string' || !body.id) problem(400,'请选择历史副本。');
      const result = db.prepare('DELETE FROM whoop_previous_copies WHERE owner_id=? AND id=?').run(owner,body.id);
      if (!result.changes) problem(404,'找不到这份历史 WHOOP 副本。');
      return { deleted:true };
    }
    if (name === 'delete') {
      const saved = db.prepare('SELECT content FROM whoop_copies WHERE owner_id=?').get(owner);
      if (!saved) return {deleted:true};
      if (body.revision !== copyRevision(saved.content))
        problem(409,'WHOOP 已有更新的副本，请再次核对要删除的记录。');
      const ticket = working.get(owner);
      if (ticket) ticket.cancelled = true;
      db.prepare('DELETE FROM whoop_copies WHERE owner_id=?').run(owner);
      return { deleted: true };
    }
    problem(404, '未知的 WHOOP 操作。');
  }
  let ticking = false;
  async function tick() {
    if (ticking || setup || shutdown.signal.aborted) return;
    ticking = true;
    try {
      const due = db.prepare('SELECT owner_id,account_revision FROM whoop_connections WHERE auto_sync=1 AND revoking=0 AND needs_auth=0 AND next_sync<=? ORDER BY next_sync LIMIT 8').all(clock());
      for (const row of due) {
        if (shutdown.signal.aborted) return;
        if (accountRevision(row.owner_id) !== row.account_revision) {
          db.prepare('UPDATE whoop_connections SET next_sync=? WHERE owner_id=?').run(clock()+fourHours,row.owner_id);
          continue;
        }
        if (!working.has(row.owner_id)) await sync(row.owner_id).catch(() => {});
      }
    } finally { ticking = false; }
  }
  const timer = setup ? null : setInterval(() => { void tick().catch(() => {}); }, 60_000).unref();
  return { status, summary, copy, previousCopy, exportPrevious(owner) { return previousCopies(owner).map(row => previousCopy(owner,row.id)); }, notice, excerpt, callback, action, tick, close() { clearInterval(timer); shutdown.abort(); pending.clear(); } };
}
