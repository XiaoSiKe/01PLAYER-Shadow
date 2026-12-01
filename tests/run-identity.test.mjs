import test from 'node:test';
import assert from 'node:assert/strict';
import { createRunIdentity } from '../src/run-identity.js';

test('跑步桥迟到时，弱网下未确认的会话保留离线身份，已确认未登录才清掉旧身份', async () => {
  let token;
  const commands = [];
  let bound = 'old';
  const bridge = createRunIdentity(() => token, async (action, owner) => {
    commands.push([action, owner]);
    bound = owner;
  });
  await bridge.sync();
  token = 'first-webview';
  await bridge.sync();
  assert.equal(bound, 'old');
  assert.deepEqual(commands, []);
  token = undefined;
  bridge.confirm(null);
  await bridge.sync();
  assert.equal(bound, 'old');
  token = 'second-webview';
  await Promise.all([bridge.sync(), bridge.sync()]);
  assert.deepEqual(commands, [['forget', null]]);
  assert.equal(bound, null);
  bridge.confirm('new');
  await bridge.sync();
  await bridge.sync();
  assert.deepEqual(commands, [['forget', null], ['bind', 'new']]);
  assert.equal(bound, 'new');
});

test('原生桥只重发当前身份；过期回执不会重绑旧使用者或清空新身份', async () => {
  const sent = [];
  let token;
  const bridge = createRunIdentity(() => token, (action, owner) => {
    const operation = Promise.withResolvers();
    sent.push({ action, owner, ...operation });
    return operation.promise;
  });
  // The WebView receives its first handshake after logout and a new login.
  for (const value of ['A', null, 'B']) { bridge.confirm(value); await bridge.sync(); }
  token = 'first';
  const first = bridge.sync();
  assert.equal(first, bridge.sync());
  bridge.confirm(null);
  const logout = bridge.sync();
  bridge.confirm('C');
  const latest = bridge.sync();
  assert.deepEqual(sent.map(r => [r.action,r.owner]), [['bind','B'], ['forget',null], ['bind','C']]);
  sent[2].resolve(); await latest;
  sent[0].reject(Error('旧页面回执超时')); await assert.rejects(first);
  sent[1].resolve(); await logout;
  await bridge.sync();
  assert.equal(sent.length, 3);
  token = 'second';
  const rotated = bridge.sync();
  assert.equal(sent[3].owner, 'C');
  sent[3].reject(Error('连接暂不可用')); await assert.rejects(rotated);
  const retry = bridge.sync();
  sent[4].resolve(); await retry;
  assert.deepEqual(sent.slice(3).map(r=>r.owner), ['C','C']);
});
