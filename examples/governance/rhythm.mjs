import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createSuite } from '../../server/api.mjs';

export const contractVersion = 'shadow/source-governance/v1';

// All reads, grants and writes go through the same HTTP endpoints as the player UI.
export async function openFixture() {
  const dir = await mkdtemp(join(tmpdir(), 'shadow-governance-'));
  let suite, server;
  async function close() {
    try {
      if (server?.listening) await new Promise(resolve => server.close(resolve));
      suite?.close();
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
  try {
    suite = createSuite({ env: { PLAYER_DATA_DIR: dir, PLAYER_DEMO: '0' } });
    server = createServer((req, res) => suite.handle(req, res, () => { res.writeHead(404); res.end(); }));
    await new Promise((ready, reject) => server.once('error', reject).listen(0, '127.0.0.1', ready));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const sessions = new Map();
    async function api(actor, route, body, key = randomUUID()) {
      const path = route === 'register' ? '/api/community/register' : '/api/player/v1/' + route;
      const response = await fetch(origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Cookie: sessions.get(actor) ?? '', Origin: origin, 'Content-Type': 'application/json',
          'X-Community-Request': '1', 'X-Player-Request': '1', 'X-Player-Timezone': 'UTC', 'Idempotency-Key': key },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (response.headers.has('set-cookie')) sessions.set(actor, response.headers.get('set-cookie').split(';')[0]);
      const data = await response.json();
      if (!response.ok) throw Object.assign(new Error(data.error ?? 'HTTP ' + response.status), { status: response.status });
      return data;
    }
    for (const actor of ['owner', 'other']) {
      await api(actor, 'register', { name: '合成测试玩家', email: actor + '@governance.test', password: randomUUID() });
    }
    const values = ['今晚有压力', '整理材料'];
    const text = '我今晚有压力，也要整理材料。看看我明天的课表，找段时间画动线图，帮我拟一条明天到期的待办';
    async function job(actor, id) { return api(actor, 'shadow/job?id=' + encodeURIComponent(id)); }
    return {
      async seed(actor) {
        const voiceSource = { sessionId: randomUUID(), model: 'X-ASR-480ms-punct-int8-2026-06-05/sherpa-onnx-2.0.3',
          span: { start: 0, end: text.length } };
        const { id } = await api(actor, 'shadow/delegate', { text, mode: 'local', scopes: ['agenda'], voiceSource });
        const deadline = Date.now() + 10000;
        let row = await job(actor, id);
        while (['queued', 'running'].includes(row.state) && Date.now() < deadline) {
          await wait(20);
          row = await job(actor, id);
        }
        if (row.state !== 'ready') throw Error('合成委托未生成待确认草稿，当前状态为 ' + row.state);
        await api(actor, 'shadow/job-confirm', { id, version: row.version });
        const saved = await job(actor, id);
        return { id, version: saved.sourceVersion, values, factId: saved.taskId };
      },
      async setGrant(actor, enabled) {
        const { settings } = await api(actor, 'rhythm/state');
        return api(actor, 'rhythm/settings', { ...settings, enabled: true, grants: { ...settings.grants, voice: enabled } });
      },
      derive(actor, source, value, key) {
        return api(actor, 'rhythm/observe', { sourceKind: 'job', sourceId: source.id, sourceVersion: source.version,
          quote: value, kind: 'stress' }, key);
      },
      confirm(actor, record) {
        return api(actor, 'rhythm/review', { id: record.id, version: record.version, action: 'confirm' });
      },
      async changeSource(actor, source, action) {
        const row = await job(actor, source.id);
        return api(actor, action === 'correct' ? 'shadow/job-correct' : 'shadow/job-revoke', {
          id: source.id, version: row.version, ...(action === 'correct' && { text: '本人更正后的原文' }),
        });
      },
      async view(actor) {
        const { plan, observations } = await api(actor, 'rhythm/state');
        return {
          records: observations.map(({ id, sourceId, sourceVersion, quote, status }) => ({ id, sourceId, sourceVersion, value: quote, status })),
          applied: plan?.windDownMinutes === 45,
        };
      },
      async fact(actor, id) {
        const row = await api(actor, 'shadow/task?id=' + encodeURIComponent(id));
        return { id: row.id, value: row.title };
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
