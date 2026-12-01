import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const publisher = fileURLToPath(new URL('../deploy/ci-publish.sh', import.meta.url));
const run = (file, args, cwd, extra = {}) => execFileSync(file, args, { cwd, encoding: 'utf8', ...extra });

test('发布只携带 Git 源码与构建结果；SSH 私钥和本机实例不进入发布包', t => {
  const root = mkdtempSync(join(tmpdir(), 'shadow-deployment-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  const bin = join(root, 'bin');
  mkdirSync(source);
  mkdirSync(bin);
  for (const dir of ['server', 'dist', '.local']) mkdirSync(join(source, dir));
  writeFileSync(join(source, 'server/start.mjs'), 'export const server = true;');
  writeFileSync(join(source, 'dist/index.html'), 'built page');
  writeFileSync(join(source, '.local/keys.bin'), 'PRIVATE INSTANCE');
  run('git', ['init', '-q'], source);
  run('git', ['add', 'server'], source);
  run('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'source'], source);
  const revision = run('git', ['rev-parse', 'HEAD'], source).trim();
  const origin = join(root, 'origin.git');
  run('git', ['init', '--bare', '-q', origin], source);
  run('git', ['remote', 'add', 'origin', origin], source);
  run('git', ['push', '-q', 'origin', 'HEAD:refs/heads/main'], source);
  writeFileSync(join(bin, 'ssh'), '#!/bin/sh\ncat > "$CAPTURE_ARCHIVE"\nprintf "%s\\n" "$@" > "$CAPTURE_ARGS"\n', { mode: 0o755 });
  const archive = join(root, 'release.tgz');
  const args = join(root, 'args');
  const temporary = join(root, 'temporary');
  mkdirSync(temporary);
  const env = {
    ...process.env, PATH: bin + ':' + process.env.PATH, TMPDIR: temporary,
    GITHUB_SHA: revision, GITHUB_REF: 'refs/heads/main', SHADOW_DEPLOY_HOST: 'host.example.test',
    SHADOW_DEPLOY_SSH_KEY: 'PRIVATE DEPLOYMENT FIXTURE', CAPTURE_ARCHIVE: archive, CAPTURE_ARGS: args,
  };
  run('bash', [publisher], source, { env });
  const entries = run('tar', ['-tzf', archive], source).trim().split('\n').sort();
  assert.deepEqual(entries, ['./', './dist/', './dist/index.html', './server/', './server/start.mjs']);
  assert.match(readFileSync(args, 'utf8'), new RegExp('publish ' + revision));
  assert.match(readFileSync(args, 'utf8'), /StrictHostKeyChecking=yes/);
  assert.match(readFileSync(args, 'utf8'), /shadow-deploy@host\.example\.test/);
  assert.equal(run('find', [temporary, '-type', 'f'], source), '');

  rmSync(archive);
  assert.throws(() => run('bash', [publisher], source, { env: { ...env, GITHUB_SHA: 'invalid' }, stdio: 'pipe' }));
  assert.equal(existsSync(archive), false);

  run('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.test', 'commit', '--allow-empty', '-qm', 'new main'], source);
  run('git', ['push', '-q', 'origin', 'HEAD:refs/heads/main'], source);
  run('git', ['checkout', '-q', revision], source);
  assert.throws(() => run('bash', [publisher], source, { env, stdio: 'pipe' }), /outdated main revision/);
  assert.equal(existsSync(archive), false, 'outdated main must stop before producing or sending an archive');
});

test('Git 保留平台源码，排除实例、签名、私有配置和个人导出', t => {
  const root = mkdtempSync(join(tmpdir(), 'shadow-git-boundary-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ['.gitignore', 'mobile/.gitignore', 'mobile/android/.gitignore', 'mobile/ios/.gitignore']) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), readFileSync(new URL('../' + name, import.meta.url)));
  }
  run('git', ['init', '-q'], root);
  const excluded = ['.local/personal/keys.bin', 'backups/state.json', '.env.local', 'admin.local.json',
    'mobile/android/app/debug.keystore', 'mobile/ios/.xcode.env.local', '01player-export (1).json'];
  const included = ['server/start.mjs', 'mobile/android/app/build.gradle', 'mobile/ios/app/AppDelegate.swift'];
  for (const path of [...excluded, ...included]) {
    const result = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], {
      cwd: root, input: path + '\n', encoding: 'utf8',
    });
    assert.equal(result.status, excluded.includes(path) ? 0 : 1, path);
  }
});
