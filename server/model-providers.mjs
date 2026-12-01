import { createHash, randomUUID } from 'node:crypto';
import { problem } from './domain-common.mjs';
import { seal, unseal } from './secrets.mjs';
import { isIP } from 'node:net';
import { checkPersonalHost, modelFetch, yapiOrigin } from './provider-network.mjs';

export function defaultProvider(db, owner = null) {
  if (owner === null)
    return db.prepare('SELECT p.*, d.model FROM model_default d JOIN model_providers p ON p.id=d.provider_id WHERE p.owner_id IS NULL').get();
  return db.prepare(
    'SELECT p.*, d.model FROM personal_model_default d JOIN model_providers p ON p.id=d.provider_id AND p.owner_id=d.owner_id WHERE d.owner_id=?',
  ).get(owner);
}
export function effectiveProvider(db, owner) {
  return (owner && defaultProvider(db, owner)) || defaultProvider(db);
}
export const providerRevision = (row) =>
  row
    ? createHash('sha256')
        .update(JSON.stringify([row.id, row.revision, row.model, row.secret]))
        .digest('hex')
    : null;
export const secretScope = (id, owner) =>
  owner ? 'personal-provider:' + JSON.stringify([owner, id]) : id === 'legacy' ? 'model' : 'provider:' + id;
const standardPath = (protocol) =>
  protocol === 'responses' ? '/responses' : '/chat/completions';

export function providerList(db, key, owner = null, includeInherited = false) {
  const rows = db
    .prepare(
      'SELECT id,name,protocol,base_url AS baseURL,path,revision,secret FROM model_providers WHERE owner_id IS ? ORDER BY rowid',
    )
    .all(owner);
  const models = db.prepare(
    'SELECT model FROM provider_models WHERE provider_id=? ORDER BY model',
  );
  const selected = defaultProvider(db, owner);
  const inherited = includeInherited && owner && !selected ? defaultProvider(db) : null;
  return {
    ...(inherited ? { inheritedModel: inherited.model } : {}),
    providers: rows.map(({secret, ...row}) => ({
      ...row,
      ...(key ? {hasKey: Boolean(unseal(key,secret,secretScope(row.id, owner)))} : {}),
      models: models.all(row.id).map((r) => r.model),
    })),
    selected: selected ? { providerId: selected.id, model: selected.model } : null,
  };
}

function label(input, max, what) {
  if (typeof input !== 'string' || !input.trim() || input.trim().length > max)
    problem(400, '请填写有效的' + what + '。');
  return input.trim();
}
function saved(db, id, owner) {
  const row = db
    .prepare('SELECT * FROM model_providers WHERE id=? AND owner_id IS ?')
    .get(label(id, 100, '提供方编号'), owner);
  if (!row) problem(404, '模型提供方不存在。');
  return row;
}
export function selectModel(db, id, model, owner = null) {
  if (owner && id === null && model == null) {
    db.prepare('DELETE FROM personal_model_default WHERE owner_id=?').run(owner);
    return { ok: true };
  }
  saved(db, id, owner);
  if (
    !db
      .prepare('SELECT 1 FROM provider_models WHERE provider_id=? AND model=?')
      .get(label(id, 100, '提供方编号'), label(model, 180, '模型 ID'))
  )
    problem(400, '请先将该模型添加到提供方。');
  if (owner) db.prepare('INSERT OR REPLACE INTO personal_model_default VALUES(?,?,?)').run(owner, id, model);
  else db.prepare('INSERT OR REPLACE INTO model_default VALUES(1,?,?)').run(id, model);
  return { ok: true };
}
export function saveProvider(db, key, body, { legacy = false, owner = null } = {}) {
  const legacyId = owner ? 'legacy:' + owner : 'legacy';
  const old = legacy
    ? db.prepare('SELECT * FROM model_providers WHERE id=? AND owner_id IS ?').get(legacyId, owner)
    : body.id
      ? saved(db, body.id, owner)
      : null;
  const id = old?.id || (legacy ? legacyId : randomUUID());
  if (old && !legacy && body.revision !== old.revision)
    problem(409, '提供方已在其他设备修改，请重新载入。');
  const baseURL = validateModelURL(body.baseURL, owner, body.path);
  const protocol = body.protocol;
  if (!['chat', 'responses'].includes(protocol))
    problem(400, '请选择支持的协议。');
  const path = label(body.path || standardPath(protocol), 500, '请求路径');
  if (
    !/^\/(?!\/)[\w.\/-]+$/.test(path) ||
    path.split('/').some((part) => part === '.' || part === '..')
  )
    problem(400, '请求路径应为当前主机下的绝对路径。');
  const name = label(body.name, 80, '提供方名称');
  if (!Array.isArray(body.models) || body.models.length > 250)
    problem(400, '每个提供方最多保存 250 个模型。');
  const models = [...new Set(body.models.map((m) => label(m, 180, '模型 ID')))];
  if (
    body.apiKey != null &&
    (typeof body.apiKey !== 'string' || body.apiKey.length > 2048)
  )
    problem(400, '密钥格式无效。');
  if (old && old.base_url !== baseURL && !body.apiKey && unseal(key, old.secret, secretScope(id, owner)))
    problem(400, '切换 API 地址时，请重新填写该服务的密钥。');
  const secret =
    body.apiKey || !old
      ? seal(key, body.apiKey || '', secretScope(id, owner))
      : old.secret;
  db.prepare(
    `INSERT INTO model_providers(id,name,protocol,base_url,path,secret,owner_id) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,protocol=excluded.protocol,base_url=excluded.base_url,
    path=excluded.path,secret=excluded.secret,revision=model_providers.revision+1`,
  ).run(id, name, protocol, baseURL, path, secret, owner);
  const selected = defaultProvider(db, owner);
  if (!legacy && selected?.id === id && !models.includes(selected.model))
    problem(409, '请先切换默认模型，再移除原模型。');
  // After a player restores the site default, editing a saved key must keep that choice.
  const hadPersonalModels = owner && !selected && db.prepare(
    'SELECT 1 FROM model_providers p JOIN provider_models m ON m.provider_id=p.id WHERE p.owner_id=? LIMIT 1',
  ).get(owner);
  const add = db.prepare('INSERT OR IGNORE INTO provider_models VALUES(?,?)');
  for (const model of models) add.run(id, model);
  db.prepare(
    'DELETE FROM provider_models WHERE provider_id=? AND model NOT IN (SELECT value FROM json_each(?))',
  ).run(id, JSON.stringify(models));
  if (legacy || (!selected && !hadPersonalModels && models.length && body.selectFirst !== false)) selectModel(db, id, models[0], owner);
  return { id, configured: true };
}
export function removeProvider(db, body, owner = null) {
  const row = saved(db, body.id, owner);
  if (row.revision !== body.revision)
    problem(409, '提供方已更新，请重新载入。');
  db.prepare('DELETE FROM model_providers WHERE id=?').run(row.id);
  return { deleted: true };
}
export function modelService(db, key, authorize, selection, owner = null) {
  const row = selection ? saved(db, selection.id, owner) : effectiveProvider(db, owner);
  if (!row) return null;
  const model = selection ? selection.model : row.model;
  const token = unseal(key, row.secret, secretScope(row.id, row.owner_id));
  function check() {
    authorize?.();
    const current = selection ? saved(db, row.id, owner) : effectiveProvider(db, owner);
    if (
      current?.id !== row.id ||
      current.revision !== row.revision ||
      (!selection && current.model !== model)
    )
      problem(409, '模型配置已经变更，请重新操作。');
  }
  return {
    model,
    revision: providerRevision(row),
    protocol: row.protocol,
    baseURL: row.base_url,
    endpoint: row.base_url + row.path,
    token,
    fetch: (url, options) => modelFetch(row, url, options),
    check,
  };
}

function validateModelURL(input, owner, path) {
  let url;
  try {
    url = new URL(input);
  } catch {
    problem(400, '请填写模型 API 的完整地址。');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (owner) {
    checkPersonalHost(hostname);
    if (url.protocol !== 'https:') problem(400, '个人模型接口需要使用 HTTPS。');
  }
  const local =
    hostname === 'localhost' ||
    hostname === '::1' ||
    (isIP(hostname) === 4 && hostname.startsWith('127.'));
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(url.protocol === 'https:' || (local && url.protocol === 'http:'))
  )
    problem(400, '模型地址请使用 HTTPS，本机模型可以使用 HTTP。');
  if (url.href.length > 1500) problem(400, '模型地址过长。');
  if (url.origin === yapiOrigin && url.pathname === '/' && (!path || ['/responses', '/chat/completions'].includes(path)))
    url.pathname = '/v1';
  return url.href.replace(/\/$/, '');
}
