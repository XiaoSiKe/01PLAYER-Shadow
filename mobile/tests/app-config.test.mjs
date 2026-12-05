import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const config = fileURLToPath(new URL('../app.config.js', import.meta.url));
function load(origin) {
  const env = { ...process.env, PLAYER_APP_ORIGIN: origin || '' };
  return spawnSync(process.execPath, ['-e', 'console.log(JSON.stringify(require(process.argv[1])))', config], {
    env, encoding: 'utf8',
  });
}

test('原生端默认连接独立 Shadow 域名', () => {
  const result = load();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).extra.playerOrigin, 'https://shadow.01aiedu.com');
});

test('显式配置自己的可信 HTTPS 源仍然有效', () => {
  const result = load('https://preview.example.test:8443/');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).extra.playerOrigin, 'https://preview.example.test:8443');
});

test('原生入口拒绝非 HTTPS、凭据、路径、查询和片段', () => {
  for (const origin of ['http://example.test', 'https://user:pass@example.test', 'https://example.test/player/',
    'https://example.test/?private=1', 'https://example.test/#player']) {
    const result = load(origin);
    assert.notEqual(result.status, 0, origin);
    assert.match(result.stderr, /PLAYER_APP_ORIGIN/);
  }
});

test('完整版本、原生营销版本与构建编号一致，非法日期或阶段会阻止构建', async () => {
  const { default: release } = await import('../../shared/app-version.cjs');
  const { readFileSync } = await import('node:fs');
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const cfg = JSON.parse(load().stdout);
  assert.equal(cfg.extra.shadowVersion, release.version);
  assert.equal(cfg.android.version, release.version);
  assert.equal(cfg.version, release.core);
  for (const file of ['../package.json','../package-lock.json','../../package-lock.json']) {
    const manifest = JSON.parse(read(file));
    assert.equal(manifest.version, release.version);
    if (manifest.packages) assert.equal(manifest.packages[''].version, release.version);
  }
  const ios = read('../ios/app.xcodeproj/project.pbxproj');
  for (const match of ios.matchAll(/MARKETING_VERSION = ([^;]+);/g)) assert.equal(match[1],release.core);
  for (const match of ios.matchAll(/CURRENT_PROJECT_VERSION = ([^;]+);/g)) assert.equal(match[1],cfg.ios.buildNumber);
  assert.match(read('../android/app/build.gradle'), new RegExp('versionCode ' + cfg.android.versionCode + '\\b'));
  for (const phase of ['alpha','beta','rc']) assert.equal(release.parseVersion('2.0.0-'+phase+'.1+20280229.b').phase,phase);
  assert.equal(release.parseVersion('2.0.0+20261205.a').phase,'release');
  for (const invalid of ['1.0.0','01.0.0+20261205.a','1.0.0-better.1+20261205.a','1.0.0-rc.01+20261205.a','1.0.0+20260229.a'])
    assert.throws(()=>release.parseVersion(invalid));
});
