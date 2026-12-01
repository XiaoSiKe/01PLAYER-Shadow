import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { existsSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { paths, root } from '../server/paths.mjs';

const execute = promisify(execFile);
export async function backupAndVerify(env = process.env) {
  const p = paths(env);
  const cli = join(root, 'server/maintenance.mjs');
  const run = async (file, args) => (await execute(file, args, {
    env: { ...process.env, ...env }, timeout: 180000, maxBuffer: 1024 * 1024,
  })).stdout.trim();
  const prefix = env.SHADOW_BACKUP_OSS_PREFIX;
  const recipient = env.SHADOW_BACKUP_AGE_RECIPIENT;
  if (!!prefix !== !!recipient || (prefix && !/^oss:\/\/[a-z0-9-]+\/[\w/-]+\/$/.test(prefix)))
    throw Error('异机备份需同时配置私有 OSS 前缀与 age 收件公钥。');
  const snapshot = await run(process.execPath, [cli, 'backup']);
  // The maintenance owner validates the snapshot; restoration exercises the
  // complete identity, key and SQLite contract in a disposable private target.
  const temp = await mkdtemp(join(dirname(p.dir), '.backup-verify-'));
  let offsite = 'not-configured';
  try {
    await run(process.execPath, [cli, 'restore', snapshot, join(temp, 'restored')]);
    const checked = JSON.parse(await run(process.execPath, [cli, 'check', join(temp, 'restored/player.sqlite')]));
    if (checked.pendingMigrations.length) throw Error('恢复副本仍有未执行迁移。');
    if (prefix) {
      const archive = join(temp, 'backup.tgz'), encrypted = archive + '.age';
      await run('tar', ['-czf', archive, '-C', snapshot, '.']);
      await run('age', ['-r', recipient, '-o', encrypted, archive]);
      const destination = prefix + basename(snapshot) + '.tgz.age';
      await run('ossutil', ['cp', encrypted, destination]);
      await run('ossutil', ['stat', destination]);
      offsite = 'uploaded';
    }
    const status = { verifiedAt: new Date().toISOString(), snapshot: basename(snapshot), restored: true, offsite };
    const operations = join(p.dir, 'operations');
    await mkdir(operations, { recursive: true, mode: 0o700 });
    const file = join(operations, 'backup-status.json');
    await writeFile(file + '.tmp', JSON.stringify(status) + '\n', { mode: 0o600 });
    await rename(file + '.tmp', file);
    return status;
  } finally { await rm(temp, { recursive: true, force: true }); }
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
  backupAndVerify().then(status => console.log(JSON.stringify(status))).catch(() => {
    console.error('周期备份、恢复校验或异机上传失败；检查私人配置和服务日志。');
    process.exitCode = 1;
  });
