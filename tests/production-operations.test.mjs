import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createSuite } from '../server/api.mjs';
import { ensurePlayer } from '../server/db.mjs';
import { backupAndVerify } from '../deploy/backup.mjs';
import { serveMaintenance } from '../server/maintenance.mjs';

test('发布保留策略为旧页面保存资源，保护当前与回退版本，拒绝缓存链接', t => {
  const base = mkdtempSync(join(tmpdir(), 'shadow-release-policy-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const releases = join(base, 'releases');
  const versions = [];
  for (let n = 1; n <= 6; n++) {
    const dir = join(releases, String(n).repeat(40));
    mkdirSync(join(dir, 'dist/assets'), { recursive: true });
    writeFileSync(join(dir, 'dist/assets', `Task-${String(n).repeat(8)}.js`), 'old code ' + n);
    writeFileSync(join(dir, 'dist/assets', 'private.json'), 'not a hashed asset');
    utimesSync(dir, new Date(2020, 0, n), new Date(2020, 0, n));
    versions.push(dir);
  }
  symlinkSync(versions[0], join(base, 'current'));
  const helper = fileURLToPath(new URL('../deploy/release-state.py', import.meta.url));
  const run = (mode, candidate) => execFileSync('python3', ['-B', helper, base, mode, candidate], { stdio: 'pipe' });
  run('cache', versions[5]);
  assert.equal(readFileSync(join(base, 'public-cache/assets/Task-22222222.js'), 'utf8'), 'old code 2');
  assert.equal(existsSync(join(base, 'public-cache/assets/private.json')), false);
  run('prune', versions[1]);
  assert.equal(existsSync(versions[0]), true, 'current survives');
  assert.equal(existsSync(versions[1]), true, 'rollback survives');
  assert.equal(existsSync(versions[2]), false, 'unneeded old version removed');
  assert.equal(existsSync(versions[5]), true, 'newest versions survive');
  symlinkSync(join(base, 'current/REVISION'), join(base, 'public-cache/assets/Task-11111111.js.link'));
  assert.throws(() => run('cache', join(base, 'outside')));
  rmSync(join(base, 'public-cache/assets/Task-11111111.js'));
  symlinkSync(join(base, 'current/REVISION'), join(base, 'public-cache/assets/Task-11111111.js'));
  assert.throws(() => run('cache', versions[0]));
});

test('周期备份使用运行中实例，恢复校验身份和数据库，完成后移除临时副本', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'shadow-periodic-backup-'));
  const env = { PLAYER_DATA_DIR: join(temp, 'personal'), PLAYER_OPS_SCAN_ENABLED: '0',
    SHADOW_BACKUP_OSS_PREFIX: '', SHADOW_BACKUP_AGE_RECIPIENT: '' };
  const suite = createSuite({ env });
  ensurePlayer(suite.db, JSON.parse(readFileSync(suite.paths.identity)).users[0].id);
  const stop = await serveMaintenance(suite.paths, suite.db);
  t.after(async () => { await stop(); await suite.stopOperations(); suite.close(); rmSync(temp, { recursive: true, force: true }); });
  const result = await backupAndVerify(env);
  assert.equal(result.restored, true);
  assert.equal(result.offsite, 'not-configured');
  assert.ok(existsSync(join(temp, 'backups', result.snapshot, 'manifest.json')));
  assert.deepEqual(JSON.parse(readFileSync(join(env.PLAYER_DATA_DIR, 'operations/backup-status.json'))), result);
  assert.ok(!readdirSync(temp).some(name => name.startsWith('.backup-verify-')));
  await assert.rejects(backupAndVerify({ ...env, SHADOW_BACKUP_OSS_PREFIX: 'oss://bucket/shadow/' }), /同时配置/);
});
