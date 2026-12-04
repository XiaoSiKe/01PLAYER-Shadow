import { flushRewards } from './rewards.mjs';
import { localDay, problem } from './domain-common.mjs';
import { validTrace } from './task-diagnostics.mjs';
import { taskReceiptRoutes } from '../shared/task-operations.js';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export { problem };

const migrationFolder = new URL('./migrations/', import.meta.url);
export function pendingMigrations(db) {
  const files = readdirSync(migrationFolder)
    .filter(name => /^\d+[-_].*\.sql$/.test(name))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  const known = new Map(files.map(name => [parseInt(name, 10), name]));
  if (known.size !== files.length) throw Error('数据库迁移编号重复。');
  for (const row of db.prepare('SELECT version,name FROM schema_migrations').all()) {
    if (known.get(row.version) !== row.name)
      throw Error('无法识别这份数据库的迁移记录，请使用匹配的程序版本。');
    known.delete(row.version);
  }
  return [...known.values()];
}

export function openStore(path, { instanceId = 'local', demo = false } = {}) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  try {
    db.function('plan_local_day', {deterministic:true}, (stamp,zone) => localDay(Date.parse(stamp),zone));
    if (path !== ':memory:') chmodSync(path, 0o600);
    db.exec(
      'PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; BEGIN IMMEDIATE',
    );
    db.exec(
      'CREATE TABLE IF NOT EXISTS store_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT; CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at TEXT NOT NULL) STRICT',
    );
    const expected = { instance_id: instanceId, demo: demo ? '1' : '0' };
    for (const [key, value] of Object.entries(expected)) {
      db.prepare('INSERT OR IGNORE INTO store_meta(key,value) VALUES(?,?)').run(key, value);
      if (db.prepare('SELECT value FROM store_meta WHERE key=?').get(key).value !== value)
        throw Error('数据库与官网身份实例不匹配，请核对数据目录。');
    }
    for (const file of pendingMigrations(db)) {
      const version = parseInt(file, 10);
      db.exec(readFileSync(new URL(file, migrationFolder), 'utf8'));
      db.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(
        version,
        file,
        new Date().toISOString(),
      );
    }
    flushRewards(db);
    db.exec('COMMIT');
    return db;
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
    throw e;
  }
}

export function ensurePlayer(db, id, { timezone, name } = {}) {
  if (typeof id !== 'string' || !id) problem(401, '需要有效的社区身份。');
  if (timezone !== undefined) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: timezone });
    } catch {
      problem(400, '时区无效。');
    }
  }
  db.prepare(
    `INSERT INTO players(id,name,timezone) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET
    name=COALESCE(?,players.name),timezone=COALESCE(?,players.timezone)
    WHERE (name IS NOT ? AND ? IS NOT NULL) OR (timezone IS NOT ? AND ? IS NOT NULL)`,
  ).run(
    id,
    name ?? id,
    timezone ?? 'Asia/Shanghai',
    name ?? null,
    timezone ?? null,
    name ?? null,
    name ?? null,
    timezone ?? null,
    timezone ?? null,
  );
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, stable(value[k])]),
    );
  return value;
}

function commandDigest(key, body) {
  if (typeof key !== 'string' || !key.trim() || key.length > 160) problem(400, '操作编号无效。');
  return createHash('sha256')
    .update(JSON.stringify(stable(body)))
    .digest('hex');
}

function readReceipt(db, owner, key, digest) {
  const saved = db
    .prepare('SELECT digest,response FROM command_receipts WHERE owner_id=? AND request_key=?')
    .get(owner, key);
  if (!saved) return null;
  if (saved.digest !== digest) problem(409, '同一个操作编号不能用于不同内容。');
  return { ...JSON.parse(saved.response), replayed: true };
}

export function committedCommand(db, owner, key, body) {
  return readReceipt(db, owner, key, commandDigest(key, body));
}

export function taskReceipt(db, owner, key, operation = 'domains/task.save') {
  if (!taskReceiptRoutes.includes(operation) || typeof key !== 'string' || !key.trim() || key.length > 160)
    problem(400, '核对的操作编号或类别无效。');
  const row = db.prepare(`SELECT response FROM command_receipts WHERE owner_id=? AND request_key=?
    AND json_extract(response,'$.operation')=?`).get(owner, key, operation);
  return row ? JSON.parse(row.response) : null;
}

export function command(db, owner, key, body, fn) {
  const digest = commandDigest(key, body);
  db.exec('BEGIN IMMEDIATE');
  try {
    let result = readReceipt(db, owner, key, digest);
    if (!result) {
      result = fn() ?? { ok: true };
      flushRewards(db);
      if (typeof result.then === 'function') throw Error('数据库命令必须同步执行。');
      const receipt = {};
      // Replays acknowledge the operation; clients read the current state again.
      // Do not retain private text, derived views, credentials or shared content.
      for (const k of [
        'id',
        'version',
        'ok',
        'count',
        'created',
        'updated',
        'skipped',
        'merged',
        'deleted',
        'restored',
        'connected',
        'configured',
        'lastSuccess',
      ]) {
        if (
          typeof result[k] === 'number' ||
          typeof result[k] === 'boolean' ||
          (['id', 'lastSuccess'].includes(k) && typeof result[k] === 'string')
        )
          receipt[k] = result[k];
      }
      if (taskReceiptRoutes.includes(body?.route) && (body.route !== 'shadow/send' || Number.isSafeInteger(result.seq))) {
        receipt.operation = body.route;
        if (validTrace(result.traceId) && result.traceId !== key) receipt.traceId = result.traceId;
        if (typeof result.updatedAt === 'string') receipt.updatedAt = result.updatedAt;
        if (body.route === 'domains/task.delete' || body.route === 'domains/task.restore') receipt.deletedAt = result.deletedAt;
        if (Number.isSafeInteger(result.seq)) receipt.seq = result.seq;
        if (typeof result.conversationId === 'string') receipt.conversationId = result.conversationId;
        if (['turn','task','proposal'].includes(result.kind)) receipt.kind = result.kind;
      }
      db.prepare('INSERT INTO command_receipts VALUES(?,?,?,?)').run(
        owner,
        key,
        digest,
        JSON.stringify(receipt),
      );
    }
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
