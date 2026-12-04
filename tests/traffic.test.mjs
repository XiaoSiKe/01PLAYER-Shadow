import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createTrafficControl, playerBodyLimit, releaseAfterResponse } from '../server/traffic.mjs';

test('按来源或账户限额，相互独立，繁忙时仍保留普通操作名额', async () => {
  const traffic = createTrafficControl({ PLAYER_IP_PER_10S: 1, PLAYER_HEAVY_PER_MIN: 1 });
  await traffic.checkPeer('peer-a');
  await assert.rejects(traffic.checkPeer('peer-a'), (e) => e.status === 429 && e.retryAfter > 0);
  await traffic.checkPeer('peer-b');
  const samePeer = createTrafficControl({ PLAYER_API_CONCURRENCY: 4, PLAYER_IP_CONCURRENCY: 1 });
  const first = samePeer.enter('a');
  assert.throws(() => samePeer.enter('a'), { status: 429 });
  samePeer.enter('b')();
  first();
  samePeer.enter('a')();
  const releaseExport = await traffic.enterCostly('GET', 'export', 'a');
  await assert.rejects(traffic.enterCostly('POST', 'health/import', 'a'), { status: 429 });
  assert.equal(await traffic.enterCostly('POST', 'health/log', 'a'), undefined);
  const releaseOther = await traffic.enterCostly('POST', 'health/import', 'b');
  releaseExport();
  releaseOther();
  assert.equal(traffic.snapshot().heavy, 0);
  assert.throws(() =>
    createTrafficControl({ PLAYER_API_CONCURRENCY: 4, PLAYER_HEAVY_CONCURRENCY: 3 }),
  );
});

test('档案模式仍受每账号在途和每分钟限额约束', async () => {
  const traffic = createTrafficControl({ PLAYER_HEAVY_PER_MIN: 3 });
  const enter = () => traffic.enterCostly('POST', 'shadow/send', 'one-player');
  const first = await enter();
  const second = await enter();
  assert.equal(traffic.enterShadowUpstream({ mode: 'local', text: '今天的课表' }), undefined);
  assert.equal(traffic.snapshot().heavy, 0);
  await assert.rejects(enter(), { status: 429, retryAfter: 1 });
  first();
  second();
  await assert.rejects(enter(), e => e.status === 429 && e.retryAfter > 1);
});

test('在途请求保留名额直到响应结束，已断开的请求也能释放；读取请求体遵循总预算', async () => {
  const traffic = createTrafficControl({ PLAYER_API_CONCURRENCY: 4, PLAYER_BODY_BUDGET_MB: 5 });
  const releases = Array.from({ length: 4 }, (_, index) => traffic.enter('client-' + index));
  assert.throws(() => traffic.enter('new-client'), { status: 503, retryAfter: 1 });
  const releaseUpload = traffic.reserveBody(undefined);
  assert.throws(() => traffic.reserveBody('1'), { status: 503 });
  assert.throws(() => traffic.reserveBody(playerBodyLimit + 1), { status: 413 });
  releaseUpload();
  const releaseSmall = traffic.reserveBody('50');
  assert.equal(traffic.snapshot().reservedBytes, 50);
  releaseSmall();
  const idle = traffic.whenIdle();
  const response = new EventEmitter();
  response.setTimeout = () => {};
  releaseAfterResponse(response, releases.shift());
  const disconnected = Object.assign(new EventEmitter(), { destroyed: true });
  for (const release of releases) releaseAfterResponse(disconnected, release);
  assert.equal(traffic.snapshot().active, 1);
  response.emit('finish');
  response.emit('close');
  await idle;
  assert.deepEqual(traffic.snapshot(), {
    active: 0,
    queued: 0,
    heavy: 0,
    reservedBytes: 0,
    admitted: 4,
    rateLimited: 0,
    overloaded: 2,
  });
});

test('同一校园出口的已登录请求短暂排队，断开立即移除，其他来源仍可使用空位', async () => {
  const traffic = createTrafficControl({ PLAYER_API_CONCURRENCY: 4, PLAYER_IP_CONCURRENCY: 1 });
  const first = traffic.enter('school');
  const pending = traffic.enterShortRequest('school', 'alice', new EventEmitter());
  const dropped = new EventEmitter();
  const canceled = traffic.enterShortRequest('school', 'alice', dropped);
  assert.throws(() => traffic.enterShortRequest('school', 'alice', new EventEmitter()), { status: 429 });
  assert.equal(traffic.snapshot().queued, 2);
  traffic.enterShortRequest('another-school', 'bob', new EventEmitter())();
  dropped.emit('close');
  await assert.rejects(canceled, { status: 499 });
  const final = traffic.enterShortRequest('school', 'carol', new EventEmitter());
  first();
  const releaseAlice = await pending;
  assert.equal(traffic.snapshot().queued, 1);
  releaseAlice();
  (await final)();
  assert.equal(traffic.snapshot().queued, 0);
  await traffic.whenIdle();
});
