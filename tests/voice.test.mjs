import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createVoiceGateway } from '../server/voice.mjs';

function fixture(t, run) {
  const calls = [];
  const gateway = createVoiceGateway({}, () => ({
    installed: () => true,
    run: async (...args) => { calls.push(args); return run?.(...args) || []; },
    close() {},
  }));
  t.after(() => gateway.close());
  const id = randomUUID();
  const send = (action, data = {}, owner = 'a') => gateway.handle(action, owner, 'peer', { sessionId: id, ...data });
  return { send, calls };
}
test('录音校验帧序和归属，丢失回执后重发只解码一次', async t => {
  const { send, calls } = fixture(t, action => [{ segment: 0, revision: 1, final: action === 'finish', text: '明天' }]);
  const frame = { seq: 1, pcm: 'AQI=' };
  await send('start');
  await assert.rejects(send('chunk', frame, 'other'), { status: 404 });
  await assert.rejects(send('chunk', { ...frame, seq: 2 }), { status: 409 });
  const interim = await send('chunk', frame);
  assert.equal(interim.events[0].final, false);
  assert.deepEqual(await send('chunk', frame), interim);
  await assert.rejects(send('chunk', { ...frame, pcm: 'AwQ=' }), { status: 409 });
  await assert.rejects(send('finish', { seq: 2 }), { status: 409 });
  const final = await send('finish', { seq: 1 });
  assert.deepEqual(await send('finish', { seq: 1 }), final);
  assert.deepEqual(calls.map(c => c[0]), ['warmup', 'start', 'chunk', 'finish']);
});
test('取消在途识别使迟到字幕失效', async t => {
  let resume;
  const { send } = fixture(t, action => action === 'chunk' && new Promise(r => { resume = r; }));
  await send('start');
  const frame = send('chunk', { seq: 1, pcm: 'AQI=' });
  await send('cancel');
  resume([{ segment: 0, revision: 1, final: true, text: '迟到' }]);
  await assert.rejects(frame, { status: 410 });
  await assert.rejects(send('finish', { seq: 1 }), { status: 410 });
});
test('重连时原音频仍在解码，两个同帧提交得到同一修订', async t => {
  let resume;
  const { send, calls } = fixture(t, action => action === 'chunk' && new Promise(r => { resume = r; }));
  await send('start');
  const data = { seq: 1, pcm: 'AQI=' };
  const first = send('chunk', data);
  const reconnect = send('chunk', data);
  await assert.rejects(send('chunk', { ...data, pcm: 'AgI=' }), { status: 409 });
  resume([{ segment: 0, revision: 1, final: false, text: '明天' }]);
  assert.deepEqual(await first, await reconnect);
  assert.equal(calls.filter(c => c[0] === 'chunk').length, 1);
});
test('仅显式预热已安装模型，空白主机继续使用普通 API', async t => {
  for (const installed of [false, true]) {
    const calls = [];
    const gateway = createVoiceGateway({}, () => ({
      installed: () => installed, run: async action => calls.push(action), close() {},
    }));
    t.after(() => gateway.close());
    assert.deepEqual(calls, []);
    assert.equal(gateway.readiness().status, 'unavailable');
    await gateway.prewarm();
    assert.equal(gateway.readiness().status, installed ? 'ready' : 'missing');
    assert.deepEqual(calls, installed ? ['warmup'] : []);
  }
});

test('就绪探测只读，录音共享预热，进程丢失后须再次通过静音解码', async t => {
  const warmups = [];
  const actions = [];
  let loseEngine;
  const gateway = createVoiceGateway({}, (_env, onLost) => {
    loseEngine = onLost;
    return {
      installed: () => true, close() {},
      async run(action) {
        actions.push(action);
        if (action === 'warmup') await new Promise((resolve, reject) => warmups.push({resolve, reject}));
        return [];
      },
    };
  });
  t.after(() => gateway.close());
  const warm = gateway.prewarm();
  const id = randomUUID();
  const start = gateway.handle('start', 'a', 'peer', {sessionId: id});
  assert.deepEqual(gateway.readiness(), {status:'warming'});
  assert.deepEqual(actions, ['warmup']);
  warmups[0].resolve();
  await Promise.all([warm, start]);
  assert.deepEqual(gateway.readiness(), {status:'ready'});
  loseEngine();
  assert.deepEqual(gateway.readiness(), {status:'unavailable'});
  const afterLoss = gateway.prewarm();
  warmups[1].reject(Error('worker stopped'));
  await assert.rejects(afterLoss, /worker stopped/);
  assert.deepEqual(gateway.readiness(), {status:'unavailable'});
  const recovered = gateway.prewarm();
  warmups[2].resolve();
  assert.equal(await recovered, true);
  assert.deepEqual(gateway.readiness(), {status:'ready'});
  assert.deepEqual(actions, ['warmup', 'start', 'warmup', 'warmup']);
});

test('无模型主机跳过预热，启动识别失败后能释放会话名额', async t => {
  const gateway = createVoiceGateway({ PLAYER_ASR_HOME: join(tmpdir(), randomUUID()) });
  t.after(() => gateway.close());
  await gateway.prewarm();
  for (let attempt = 0; attempt < 2; attempt++) {
    const start = gateway.handle('start', 'guest:test', 'loopback', { sessionId: randomUUID() });
    await assert.rejects(start, { status: 503 });
  }
});
