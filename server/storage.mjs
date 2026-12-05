import { verifyCourseKeys } from './course-subscriptions.mjs';
import { verifyImageKey } from './shadow-media.mjs';
import { verifyWhoopKey } from './whoop.mjs';
import { verifyFeishuKey } from './feishu.mjs';
import { secretScope } from './model-providers.mjs';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { pendingMigrations } from './db.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { checkStorageLocation } from './paths.mjs';
import { tmpdir } from 'node:os';
import { unseal } from './settings.mjs';
import { checkRegistrationIdentity, snapshotCommunity } from '../community/server/community-registrations.mjs';

export { lockDirectory } from './directory-lock.mjs';
export function controlPath(dir) {
  const hash = createHash('sha256').update(realpathSync.native(dir)).digest('hex').slice(0, 20);
  const name = '01p-' + hash;
  if (process.platform === 'win32') return '\\\\.\\pipe\\' + name;
  const socket = name + '.sock';
  const path = join(tmpdir(), socket);
  // sockaddr_un includes the terminating NUL; macOS allows 103 path bytes.
  return Buffer.byteLength(path) <= 103 ? path : join('/tmp', socket);
}
export function bootstrap(options, env = process.env) {
  if (
    options.demo ||
    existsSync(options.identity) ||
    (env.COMMUNITY_ADMIN_EMAIL && env.COMMUNITY_ADMIN_PASSWORD)
  )
    return {};
  const path = join(options.dir, 'admin.local.json');
  if (!existsSync(path))
    writeFileSync(
      path,
      JSON.stringify(
        { email: 'admin@01player.local', password: randomBytes(24).toString('base64url') },
        null,
        2,
      ),
      { flag: 'wx', mode: 0o600 },
    );
  const { email, password } = JSON.parse(readFileSync(path, 'utf8'));
  return { adminEmail: email, adminPassword: password };
}
function digest(path) {
  const hash = createHash('sha256'),
    fd = openSync(path, 'r'),
    buffer = Buffer.allocUnsafe(256 * 1024);
  try {
    let length;
    while ((length = readSync(fd, buffer, 0, buffer.length, null)) > 0)
      hash.update(buffer.subarray(0, length));
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}
function identityOf(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}
const archiveFiles = ['player.sqlite', 'community.json', 'keys.bin'];

export function verifyConnectionKey(db, key, { sample = false } = {}) {
  if (key.length !== 32) throw Error('身份或密钥与备份不匹配。');
  // The integration tables were added in v3. Old portable backups can still be restored.
  const hasTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?");
  try {
    if (hasTable.get('model_settings')) {
      const model = db.prepare('SELECT secret FROM model_settings').get();
      if (model) unseal(key, model.secret, 'model');
    }
    if (hasTable.get('model_providers')) {
      const hasOwners = db.prepare("SELECT 1 FROM pragma_table_info('model_providers') WHERE name='owner_id'").get();
      const sql = 'SELECT id,secret' + (hasOwners ? ',owner_id' : '') + ' FROM model_providers' + (sample ? ' LIMIT 1' : '');
      for (const row of db.prepare(sql).iterate()) unseal(key, row.secret, secretScope(row.id, row.owner_id));
    }
    if (hasTable.get('course_subscriptions')) verifyCourseKeys(db,key,sample);
    if (hasTable.get('report_push_identity')) {
      const identity = db.prepare('SELECT sealed_private_key FROM report_push_identity WHERE id=1').get();
      if (identity) unseal(key,identity.sealed_private_key,'report-vapid');
      for (const device of db.prepare('SELECT id,owner_id,subscription FROM report_push_devices' + (sample ? ' LIMIT 1' : '')).iterate())
        unseal(key,device.subscription,device.owner_id+':'+device.id);
    }
    if (hasTable.get('whoop_connections')) verifyWhoopKey(db, key, sample);
    if (hasTable.get('feishu_connections')) verifyFeishuKey(db, key, sample);
    if (hasTable.get('shadow_saved_images')) verifyImageKey(db, key, sample);
    if (hasTable.get('hevy_connections')) {
      // One known ciphertext detects a misplaced instance key at startup in constant work.
      // For portable archives verify every saved connection before publishing the copy.
      const sql = 'SELECT owner_id,secret FROM hevy_connections' + (sample ? ' LIMIT 1' : '');
      for (const row of db.prepare(sql).iterate()) unseal(key, row.secret, 'hevy:' + row.owner_id);
    }
  } catch {
    throw Error('备份密钥与已保存的连接不匹配。');
  }
}
function captureSnapshot(paths, db, reason) {
  checkStorageLocation(paths.backupRoot);
  mkdirSync(paths.backupRoot, { recursive: true, mode: 0o700 });
  const id = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8);
  const target = join(paths.backupRoot, id),
    staging = target + '.tmp';
  mkdirSync(staging, { mode: 0o700 });
  try {
    // No yield between these operations: both stores are served by the same writer.
    const output = join(staging, 'player.sqlite');
    db.prepare('VACUUM INTO ?').run(output);
    chmodSync(output, 0o600);
    const identity = snapshotCommunity(paths.identity, identityOf(paths.identity));
    writeFileSync(join(staging, 'community.json'), JSON.stringify(identity), { mode: 0o600 });
    const files = [...archiveFiles];
    copyFileSync(join(paths.dir, 'keys.bin'), join(staging, 'keys.bin'));
    if (existsSync(join(paths.dir, 'admin.local.json'))) {
      copyFileSync(join(paths.dir, 'admin.local.json'), join(staging, 'admin.local.json'));
      files.push('admin.local.json');
    }
    for (const name of files) chmodSync(join(staging, name), 0o600);
    return { staging, target, files, manifest: {
      format: 1, created: new Date().toISOString(), reason, instanceId: identity.instanceId, demo: identity.demo,
    } };
  } catch (e) {
    rmSync(staging, { recursive: true, force: true });
    throw e;
  }
}
export function verifySnapshotFiles({ staging, files, manifest }) {
  verifyArchive(staging, manifest, { checkSchema: false });
  const checksums = Object.fromEntries(files.map(name => [name, digest(join(staging, name))]));
  writeFileSync(join(staging, 'manifest.json'), JSON.stringify({ ...manifest, checksums }, null, 2), { mode: 0o600 });
}

export function snapshot(paths, db, reason = 'manual') {
  const copy = captureSnapshot(paths, db, reason);
  try {
    verifySnapshotFiles(copy);
    renameSync(copy.staging, copy.target);
    return copy.target;
  } catch (e) {
    rmSync(copy.staging, { recursive: true, force: true });
    throw e;
  }
}

export async function snapshotOnline(paths, db) {
  const copy = captureSnapshot(paths, db, 'manual');
  try {
    // After capture, verification and hashing only need the private copy.
    const worker = new Worker(new URL('./verify-backup.mjs', import.meta.url), { workerData: copy, execArgv: [] });
    const [code] = await once(worker, 'exit');
    if (code !== 0) throw Error('备份核验未完成。');
    renameSync(copy.staging, copy.target);
    return copy.target;
  } catch (e) {
    rmSync(copy.staging, { recursive: true, force: true });
    throw e;
  }
}
function checkIntegrity(db) {
  if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok')
    throw Error('数据库完整性检查未通过。');
  if (db.prepare('PRAGMA foreign_key_check').get())
    throw Error('数据库外键检查未通过。');
}

export function checkDatabase(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('BEGIN');
    const pending = pendingMigrations(db);
    checkIntegrity(db);
    const { version } = db.prepare('SELECT max(version) AS version FROM schema_migrations').get();
    return { integrity: 'ok', foreignKeys: 'ok', schemaVersion: version, pendingMigrations: pending };
  } finally {
    db.close();
  }
}

function verifyArchive(dir, manifest, { checkSchema = true } = {}) {
  const community = identityOf(join(dir, 'community.json'));
  checkRegistrationIdentity(community);
  if (
    community.instanceId !== manifest.instanceId ||
    community.demo !== manifest.demo ||
    community.registrationStore !== undefined ||
    !Array.isArray(community.registrations) ||
    !Array.isArray(community.users)
  )
    throw Error('身份或密钥与备份不匹配。');
  const db = new DatabaseSync(join(dir, 'player.sqlite'), { readOnly: true });
  try {
    if (checkSchema) pendingMigrations(db);
    checkIntegrity(db);
    verifyPair(db, manifest);
    verifyConnectionKey(db, readFileSync(join(dir, 'keys.bin')));
    const users = new Set(community.users.map(user => user.id));
    const archived = community.deletedUserIds ?? [];
    if (!Array.isArray(archived) || archived.some(id =>
      typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(id) || users.has(id)))
      throw Error('已删除账号的档案索引无效。');
    const playerIds = new Set([...users, ...archived]);
    for (const player of db.prepare('SELECT id FROM players').iterate())
      if (!playerIds.has(player.id)) throw Error('玩家档案缺少对应社区身份。');
  } finally {
    db.close();
  }
}

export function restore(from, to) {
  checkStorageLocation(to);
  if (existsSync(to)) throw Error('恢复目录必须是一个尚不存在的新目录。');
  const manifest = identityOf(join(from, 'manifest.json'));
  if (manifest.format !== 1 || !manifest.instanceId || !manifest.checksums)
    throw Error('无法识别备份。');
  const files = [...archiveFiles];
  if (manifest.checksums['admin.local.json']) files.push('admin.local.json');
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  const stage = to + '.restore-' + randomUUID();
  mkdirSync(stage, { mode: 0o700 });
  try {
    // Validate exactly the bytes we will publish, even if the source moves during restoration.
    for (const file of files) {
      const target = join(stage, file);
      copyFileSync(join(from, file), target);
      chmodSync(target, 0o600);
      if (manifest.checksums[file] !== digest(target)) throw Error('备份校验失败：' + file);
    }
    verifyArchive(stage, manifest);
    if (existsSync(to)) throw Error('恢复目录已存在。');
    renameSync(stage, to);
  } catch (e) {
    rmSync(stage, { recursive: true, force: true });
    throw e;
  }
  return to;
}
export function verifyPair(db, manifest) {
  const meta = db.prepare('SELECT value FROM store_meta WHERE key=?');
  if (
    meta.get('instance_id')?.value !== manifest.instanceId ||
    meta.get('demo')?.value !== (manifest.demo ? '1' : '0')
  )
    throw Error('数据库与官网身份不匹配。');
}
export function backupBeforeUpgrade(p) {
  if (!existsSync(p.database)) return;
  const previous = new DatabaseSync(p.database, { readOnly: true });
  try {
    const migrated = previous
      .prepare("SELECT 1 FROM sqlite_schema WHERE name='schema_migrations'")
      .get();
    if (migrated && previous.prepare('SELECT 1 FROM schema_migrations LIMIT 1').get()
      && pendingMigrations(previous).length) snapshot(p, previous, 'before-migration');
  } finally {
    previous.close();
  }
}
