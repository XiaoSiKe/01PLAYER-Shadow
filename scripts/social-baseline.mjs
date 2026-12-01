// Fixed local-only benchmark. Setup, verification and password hashing are outside measured waves.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { arch, cpus, platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startBenchmarkService } from './benchmark-service.mjs';

const api = '/api/player/v1/';
const campusAddress = '198.51.100.12';
const round = (n) => Number(n.toFixed(2));
const args = process.argv.slice(2);
assert.ok(!args.length || (args.length === 1 && args[0] === '--nginx'), '可选参数仅支持 --nginx');
const throughNginx = args.length === 1;

function latency(samples) {
  const sorted = samples.map(({ ms }) => ms).sort((a, b) => a - b);
  const statuses = {};
  for (const { status } of samples) statuses[status] = (statuses[status] || 0) + 1;
  return {
    requests: sorted.length,
    errors: samples.filter((sample) => sample.status !== 200).length,
    statuses,
    p50ms: round(sorted[Math.ceil(sorted.length * 0.50) - 1]),
    p95ms: round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
  };
}

async function run(size) {
  const sandbox = await mkdtemp(join(tmpdir(), 'shadow-social-'));
  const data = join(sandbox, 'data');
  let service, proxy;
  try {
    await mkdir(data);
    service = await startBenchmarkService(data, { secure: true });
    let origin = service.origin;
    const accounts = [];
    const samples = [];
    const expected = new Map();
    let measuring = false, inFlight = 0, peak = 0;

    async function request(op, route, account, options = {}) {
      const { body, key, ip = campusAddress } = options;
      const start = performance.now();
      let status = 0;
      if (measuring) peak = Math.max(peak, ++inFlight);
      try {
        const res = await fetch(origin + route, {
          method: body === undefined ? 'GET' : 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
          headers: {
            // Loopback simulates the TLS-terminating proxy. All measured clients share one NAT.
            Origin: origin.replace('http:', 'https:'),
            'X-Real-IP': ip,
            'X-Player-Request': '1',
            'X-Community-Request': '1',
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...(key ? { 'Idempotency-Key': key } : {}),
            ...(account?.cookie ? { Cookie: account.cookie, 'X-Player-Identity': account.id } : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        status = res.status;
        const result = await res.json();
        assert.equal(status, 200, op + ': HTTP ' + status + ' ' + (result.error || ''));
        if (op === 'register') {
          assert.ok(res.headers.get('set-cookie'));
          account.cookie = res.headers.get('set-cookie').split(';')[0];
        }
        return result;
      } finally {
        if (measuring) {
          samples.push({ op, status, ms: performance.now() - start });
          inFlight--;
        }
      }
    }

    async function publish(account, label, ip) {
      const key = randomUUID(), text = label + ' ' + account.name;
      const result = await request('publish', api + 'domains/square.publish', account, {
        body: { text }, key, ip,
      });
      assert.ok(result.id && !expected.has(result.id));
      expected.set(result.id, { owner_id: account.id, body: text });
      return { id: result.id, key, text };
    }

    for (let i = 0; i < size; i++) {
      const account = { name: '同学' + i };
      // Distribute fixture registrations without changing production admission settings.
      // Every timed request below uses campusAddress.
      const ip = '192.0.2.' + (i + 1);
      const { user } = await request('register', '/api/community/register', account, {
        ip, body: { name: account.name, email: 'student-' + i + '@shadow.test', password: randomUUID() },
      });
      account.id = user.id;
      await publish(account, '已有动态', ip);
      accounts.push(account);
    }

    async function wave(fn) {
      const all = await Promise.allSettled(accounts.map(fn));
      const failure = all.find((result) => result.status === 'rejected');
      if (failure) {
        console.error(JSON.stringify({ users: size, completedThroughFailedWave: latency(samples) }));
        throw failure.reason;
      }
    }
    async function feed(account, cursor) {
      const route = api + 'square' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : '');
      const result = await request(cursor ? 'olderPosts' : 'feed', route, account);
      assert.equal(result.playerCount, size);
      assert.equal(result.rows.length, 20);
      assert.equal(new Set(result.rows.map((row) => row.id)).size, 20);
      return result;
    }
    async function replay(account, receipt) {
      const again = await request('repeatPublish', api + 'domains/square.publish', account, {
        body: { text: receipt.text }, key: receipt.key,
      });
      assert.equal(again.id, receipt.id);
      assert.equal(again.replayed, true);
    }
    async function withdraw(account, receipt) {
      const response = await request('withdraw', api + 'domains/square.withdraw', account, {
        body: { id: receipt.id }, key: randomUUID(),
      });
      assert.equal(response.id, receipt.id);
      assert.ok(expected.delete(receipt.id));
    }

    // Reset ephemeral presence and HTTP pools after seeding. The measured sessions must
    // reappear as they open the square, using their previously issued valid cookies.
    service.child.kill();
    await service.exited;
    service = await startBenchmarkService(data, { secure: true });
    origin = service.origin;
    if (throughNginx) {
      const { startBenchmarkNginx } = await import('./benchmark-nginx.mjs');
      proxy = await startBenchmarkNginx(sandbox, origin);
      origin = proxy.origin;
    }
    const initial = await request('initialCount', api + 'square/count');
    assert.equal(initial.playerCount, size);
    assert.equal(initial.onlineCount, 0);
    measuring = true;
    const started = performance.now();
    await wave(async (a) => { a.cursor = (await feed(a)).nextCursor; assert.ok(a.cursor); });
    await wave(async (a) => { a.first = await publish(a, '一起发布'); });
    await wave(async (a, i) => {
      switch (i % 4) {
        case 0: return replay(a, a.first);
        case 1: a.second = await publish(a, '另一条动态'); return;
        case 2: return feed(a, a.cursor);
        default: {
          const result = await request('friends', api + 'friends', a);
          assert.deepEqual(result.rows, []);
        }
      }
    });
    await wave(async (a, i) => {
      if (i % 4 === 0) return withdraw(a, a.first);
      if (i % 4 === 1) return replay(a, a.second);
      return feed(a);
    });
    await wave((a) => feed(a));
    const elapsed = performance.now() - started;
    measuring = false;
    assert.equal(peak, size);
    assert.equal(samples.length, size * 5);

    const seen = new Set();
    let cursor = null;
    let onlineCount;
    do {
      const page = await request('verifyFeed', api + 'square' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), accounts[0]);
      onlineCount = page.onlineCount;
      for (const post of page.rows) {
        assert.ok(!seen.has(post.id), '分页重复动态');
        const saved = expected.get(post.id);
        assert.ok(saved, '分页出现无主或已撤回的动态');
        assert.equal(post.mine, saved.owner_id === accounts[0].id);
        assert.equal(post.text, saved.body);
        seen.add(post.id);
      }
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(seen.size, expected.size);
    const db = new DatabaseSync(join(data, 'player.sqlite'), { readOnly: true });
    try {
      assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      const stored = db.prepare('SELECT id,owner_id,body FROM square_posts').all();
      assert.equal(stored.length, expected.size);
      for (const { id, owner_id, body } of stored) assert.deepEqual({ owner_id, body }, expected.get(id));
    } finally { db.close(); }

    const metrics = {
      users: size, clientRequestsInFlightPeak: peak, ...latency(samples),
      elapsedMs: round(elapsed), rps: round(1000 * samples.length / elapsed),
      onlineCount, verifiedPosts: expected.size,
      operations: Object.fromEntries([...new Set(samples.map(({ op }) => op))].map((op) =>
        [op, latency(samples.filter((sample) => sample.op === op))])),
    };
    console.log(JSON.stringify(metrics, null, 2));
    assert.equal(onlineCount, size, '最近在线人数应等于本次并发的独立账号数');
  } finally {
    try {
      await proxy?.stop();
    } finally {
      try {
        if (service?.child.exitCode === null && service.child.signalCode === null) {
          service.child.kill();
          await service.exited;
        }
      } finally {
        await rm(sandbox, { recursive: true, force: true });
      }
    }
  }
}

console.log(JSON.stringify({ node: process.version, os: platform(), arch: arch(), cpu: cpus()[0]?.model,
  server: 'Single production Node process, private fresh SQLite WAL and identity store per scenario',
  transport: throughNginx ? 'Loopback HTTPS through production Nginx API limits' : 'Loopback HTTP directly to Node',
  traffic: 'Default limits, one shared NAT for five synchronized waves, no automatic retries',
}));
for (const size of [100, 200]) await run(size);
