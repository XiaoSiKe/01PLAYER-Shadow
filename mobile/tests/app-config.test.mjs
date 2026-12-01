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
