// A fixed-size acceptance sample of ordinary business traffic on a fresh local instance.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { arch, cpus, platform, release, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { startBenchmarkService } from './benchmark-service.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const rounds = 12;
const historyPerPerson = 12;
const maximumInFlight = 4;
const readPeakConcurrency = 24;
const readPeakRounds = 10;
const api = '/api/player/v1/';
const roundNumber = (n) => Number(n.toFixed(2));

async function fingerprint() {
  const hash = createHash('sha256');
  async function add(folder) {
    const entries = await readdir(folder, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await add(path);
      else if (/\.(?:m?js|sql|json)$/.test(entry.name)) {
        hash
          .update(relative(root, path))
          .update('\0')
          .update(await readFile(path))
          .update('\0');
      }
    }
  }
  for (const dir of [
    join(root, 'server'),
    join(root, 'shared'),
    join(root, 'community/server'),
  ])
    await add(dir);
  return hash.digest('hex');
}

function percentile(rows, fraction) {
  const values = rows.map((row) => row.ms).sort((a, b) => a - b);
  return roundNumber(values[Math.ceil(values.length * fraction) - 1]);
}

function describe(rows) {
  const statuses = {};
  for (const row of rows) statuses[row.status] = (statuses[row.status] || 0) + 1;
  return {
    requests: rows.length,
    successes: rows.filter((row) => row.status === 200).length,
    expectedStatus: 200,
    statuses,
    p50ms: percentile(rows, 0.5),
    p95ms: percentile(rows, 0.95),
  };
}

async function run() {
  assert.equal(process.argv.length, 2, '本地基线采用固定配置，无需额外参数。');
  const digest = await fingerprint();
  const temp = await mkdtemp(join(tmpdir(), '01player-business-'));
  let service;
  try {
    const dataDir = join(temp, 'fixture');
    await mkdir(dataDir);
    service = await startBenchmarkService(dataDir);
    const { origin } = service;
    const mixed = { rows: [], limit: maximumInFlight, peak: 0 };
    const peakReads = { rows: [], limit: readPeakConcurrency, peak: 0 };
    let inFlight = 0;
    let phase = null;
    async function request(kind, path, { body, account, key } = {}) {
      assert.ok(path.startsWith('/') && !path.startsWith('//'));
      const begin = performance.now();
      let status = 0;
      inFlight++;
      try {
        assert.ok(inFlight <= (phase?.limit || maximumInFlight));
        if (phase) phase.peak = Math.max(phase.peak, inFlight);
        const res = await fetch(origin + path, {
          method: body === undefined ? 'GET' : 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
          headers: {
            Origin: origin,
            'X-Community-Request': '1',
            'X-Player-Request': '1',
            'X-Player-Timezone': 'Asia/Shanghai',
            ...(path === api + 'state' ? { 'X-Player-View': 'compact' } : {}),
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...(account?.cookie ? { Cookie: account.cookie } : {}),
            ...(account?.id ? { 'X-Player-Identity': account.id } : {}),
            ...(key ? { 'Idempotency-Key': key } : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        status = res.status;
        const text = await res.text();
        assert.equal(status, 200, kind + ' ' + path + ' HTTP ' + status);
        if (path === '/player/') {
          assert.match(text, /id=["']root["']/);
          return;
        }
        const result = JSON.parse(text);
        const cookie = res.headers.get('set-cookie');
        if (cookie && account) account.cookie = cookie.split(';')[0];
        return result;
      } finally {
        if (phase) phase.rows.push({ kind, status, ms: performance.now() - begin });
        inFlight--;
      }
    }

    const accounts = [];
    const date = new Date().toISOString().slice(0, 10);
    function payload(title) {
      return { kind: 'reading', title, localDate: date, durationMinutes: 10 };
    }
    for (let i = 0; i < 3; i++) {
      const account = {
        email: 'bench-' + i + '@01player.test',
        password: 'fixed-local-fixture-password',
        ids: new Set(),
      };
      const credentials = {
        name: '基线玩家' + (i + 1),
        email: account.email,
        password: account.password,
      };
      const { user } = await request('setup', '/api/community/register', {
        account,
        body: credentials,
      });
      account.id = user.id;
      assert.ok(account.cookie);
      for (let n = 0; n < historyPerPerson; n++) {
        const { id } = await request('seed', api + 'health/log', {
          account,
          key: randomUUID(),
          body: payload('既有阅读 ' + n),
        });
        account.ids.add(id);
      }
      const state = await request('warmup', api + 'state', { account });
      assert.equal(state.health.records.length, historyPerPerson);
      accounts.push(account);
    }
    // Every wave waits for all four ordinary requests before the next wave starts.
    const wave = async (tasks) => {
      const results = await Promise.allSettled(tasks);
      for (const result of results) if (result.status === 'rejected') throw result.reason;
      return results.map((result) => result.value);
    };
    let verifiedRetries = 0;
    phase = mixed;
    const begin = performance.now();
    for (let i = 0; i < rounds; i++) {
      const writer = accounts[i % 3],
        signer = accounts[(i + 1) % 3],
        reader = accounts[(i + 2) % 3];
      const key = randomUUID(),
        body = payload('本轮阅读 ' + (i + 1));
      const [signed, , created] = await wave([
        request('login', '/api/community/login', {
          account: signer,
          body: { email: signer.email, password: signer.password },
        }),
        request('homeHtml', '/player/'),
        request('createRecord', api + 'health/log', { account: writer, key, body }),
        request('homeState', api + 'state', { account: reader }),
      ]);
      assert.equal(signed.user.id, signer.id);
      assert.ok(created.id && !writer.ids.has(created.id));
      writer.ids.add(created.id);
      const [refreshed, retry] = await wave([
        request('homeState', api + 'state', { account: writer }),
        request('retryRecord', api + 'health/log', { account: writer, key, body }),
        request('homeState', api + 'state', { account: signer }),
        request('homeState', api + 'state', { account: reader }),
      ]);
      assert.equal(retry.id, created.id);
      assert.ok(
        refreshed.health.records.some((item) => item.id === created.id),
        '保存后首页应立即显示该条记录',
      );
      verifiedRetries++;
    }
    const elapsedMs = performance.now() - begin;
    phase = null;
    const samples = mixed.rows;
    const expectedRecords = new Map(
      accounts.map((account) => [account.id, [...account.ids].sort()]),
    );
    phase = peakReads;
    const readBegin = performance.now();
    for (let batch = 0; batch < readPeakRounds; batch++) {
      await wave(
        Array.from({ length: readPeakConcurrency }, async (_, position) => {
          const account = accounts[(batch + position) % accounts.length];
          const state = await request('authenticatedHomeState', api + 'state', { account });
          assert.equal(state.player.id, account.id);
          assert.deepEqual(
            state.health.records.map((item) => item.id).sort(),
            expectedRecords.get(account.id),
          );
        }),
      );
    }
    const readElapsed = performance.now() - readBegin;
    phase = null;
    assert.equal(peakReads.rows.length, readPeakRounds * readPeakConcurrency);
    for (const account of accounts) {
      const state = await request('verify', api + 'state', { account });
      const ids = state.health.records.map((item) => item.id);
      assert.equal(ids.length, historyPerPerson + rounds / 3);
      assert.deepEqual([...ids].sort(), [...account.ids].sort());
    }
    // Count all physical rows too: a duplicated write hidden by the default read view
    // (for example, a merged or soft-deleted fact) must not pass this check.
    const db = new DatabaseSync(join(dataDir, 'player.sqlite'), { readOnly: true });
    try {
      const physical = db.prepare('SELECT id FROM activities WHERE owner_id=? ORDER BY id');
      for (const account of accounts)
        assert.deepEqual(
          physical.all(account.id).map((row) => row.id),
          [...account.ids].sort(),
        );
      assert.equal(
        db.prepare('SELECT count(*) AS n FROM activities').get().n,
        historyPerPerson * accounts.length + rounds,
      );
    } finally {
      db.close();
    }
    assert.equal(samples.length, rounds * 8);
    assert.equal(await fingerprint(), digest, '测量期间服务端源码发生改变，请以同一版本重新运行。');
    return {
      environment: {
        node: process.version,
        os: platform() + ' ' + release(),
        arch: arch(),
        cpu: cpus()[0]?.model,
        serverFingerprint: digest,
      },
      configuration: {
        accounts: 3,
        historyPerPerson,
        fixtureDate: date,
        rounds,
        maximumInFlight,
        observedPeak: mixed.peak,
        storage: 'fresh local SQLite and identity store',
        transport: '127.0.0.1 HTTP',
      },
      ...describe(samples),
      elapsedMs: roundNumber(elapsedMs),
      requestsPerSecond: roundNumber((samples.length * 1000) / elapsedMs),
      byOperation: Object.fromEntries(
        ['login', 'homeHtml', 'homeState', 'createRecord', 'retryRecord'].map((kind) => [
          kind,
          describe(samples.filter((row) => row.kind === kind)),
        ]),
      ),
      readPeak: {
        ...describe(peakReads.rows),
        rounds: readPeakRounds,
        maximumInFlight: readPeakConcurrency,
        observedPeak: peakReads.peak,
        elapsedMs: roundNumber(readElapsed),
        requestsPerSecond: roundNumber((peakReads.rows.length * 1000) / readElapsed),
        ownerAndRecordSetsVerified: peakReads.rows.length,
      },
      integrity: {
        verifiedRetries,
        newRows: rounds,
        finalRowsPerPerson: historyPerPerson + rounds / 3,
        matchedEveryRecord: true,
        physicalActivityRows: historyPerPerson * accounts.length + rounds,
      },
    };
  } finally {
    if (service && service.child.exitCode === null && service.child.signalCode === null) {
      service.child.kill();
      await service.exited;
    }
    await rm(temp, { recursive: true, force: true });
  }
}
run()
  .then((result) => console.log(JSON.stringify(result, null, 2)))
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
