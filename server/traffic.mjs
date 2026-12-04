import RateLimiterMemory from 'rate-limiter-flexible/lib/RateLimiterMemory.js';
import { externalCommand } from '../shared/shadow-preferences.js';

export const playerBodyLimit = 5 * 1024 * 1024;
const costlyReads = new Set(['export', 'runs/splits']);
const costlyWrites = new Set([
  'runs/chunk',
  'runs/finish',
  'personal/preview',
  'personal/import',
  'health/preview',
  'health/import',
  'domains/course-preview',
  'course-feeds/preview',
  'course-feeds/refresh',
  'course-feeds/subscribe',
  'domains/course.import',
  'feishu/spaces',
  'feishu/nodes',
  'feishu/import',
  'feishu/tasks',
  'coach/send',
  'coach/refresh',
  'coach/withdraw',
  'whoop/sync',
  'whoop/disconnect',
  'wecom/preview',
  'wecom/send',
  'feishu/disconnect',
  'connections/connect',
  'connections/sync',
  'ai/test',
  'ai/analyze',
  'shadow/send',
  'shadow/delegate',
  'shadow/job-retry',
  'shadow/job-correct',
  'shadow/network',
  'providers/check',
  'providers/models',
]);

function setting(env, key, fallback, min, max) {
  const value = env[key] === undefined ? fallback : Number(env[key]);
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw Error(key + ' 必须是 ' + min + ' 至 ' + max + ' 之间的整数。');
  return value;
}

export function createTrafficControl(env) {
  const maxActive = setting(env, 'PLAYER_API_CONCURRENCY', 96, 4, 2048);
  const perPeer = setting(env, 'PLAYER_IP_CONCURRENCY', Math.min(32, maxActive - 2), 1, maxActive);
  const maxHeavy = setting(
    env,
    'PLAYER_HEAVY_CONCURRENCY',
    Math.min(4, maxActive - 2),
    1,
    maxActive - 2,
  );
  const bodyBudget = setting(env, 'PLAYER_BODY_BUDGET_MB', 32, 5, 256) * 1024 * 1024;
  const peers = new RateLimiterMemory({
    points: setting(env, 'PLAYER_IP_PER_10S', 1200, 1, 100000),
    duration: 10,
  });
  const accounts = new RateLimiterMemory({
    points: setting(env, 'PLAYER_HEAVY_PER_MIN', 60, 1, 10000),
    duration: 60,
  });
  // Limit the creation of short-lived counter keys, while continuing to serve established clients.
  const newcomers = new RateLimiterMemory({ points: 4096, duration: 10 });
  const owners = new Map();
  const activePeers = new Map();
  let active = 0,
    heavy = 0,
    reservedBytes = 0;
  const idleWaiters = new Set();
  const shortRequestQueue = new Set();
  const counts = { admitted: 0, rateLimited: 0, overloaded: 0 };

  function refuse(status, seconds) {
    if (status === 429) counts.rateLimited++;
    else counts.overloaded++;
    const message =
      status === 429 ? '请求过于频繁，请稍后重试。' : '服务正在处理较多请求，请稍后重试。';
    throw Object.assign(Error(message), { status, retryAfter: Math.max(1, Math.ceil(seconds)) });
  }
  async function consume(limiter, key, status) {
    try {
      await limiter.consume(key);
    } catch (error) {
      if (!Number.isFinite(error.msBeforeNext)) throw error;
      refuse(status, error.msBeforeNext / 1000);
    }
  }
  async function allowance(limiter, key) {
    if (!(await limiter.get(key))) await consume(newcomers, 'new', 503);
    await consume(limiter, key, 429);
  }
  function takeHeavy() {
    if (heavy >= maxHeavy) refuse(503, 1);
    heavy++;
    return () => { heavy--; };
  }
  function capacityStatus(peer) {
    if ((activePeers.get(peer) || 0) >= perPeer) return 429;
    return active >= maxActive ? 503 : 0;
  }
  function take(peer) {
    activePeers.set(peer, (activePeers.get(peer) || 0) + 1);
    active++;
    counts.admitted++;
    return () => {
      const left = activePeers.get(peer) - 1;
      if (left) activePeers.set(peer, left);
      else activePeers.delete(peer);
      active--;
      // Serve the oldest eligible peer without letting a saturated campus IP block another.
      for (const entry of shortRequestQueue) {
        if (active >= maxActive) break;
        if (!capacityStatus(entry.peer)) entry.admit();
      }
      if (!active) {
        for (const resolve of idleWaiters) resolve();
        idleWaiters.clear();
      }
    };
  }
  return {
    checkPeer(address) {
      return allowance(peers, address);
    },
    enter(peer) {
      const status = capacityStatus(peer);
      if (status) refuse(status, 1);
      return take(peer);
    },
    enterShortRequest(peer, owner, response) {
      if (!capacityStatus(peer)) return take(peer);
      if (shortRequestQueue.size >= 256) refuse(503, 1);
      // A single signed-in account can occupy at most two waiting slots across devices.
      let byOwner = 0, byPeer = 0;
      for (const entry of shortRequestQueue) {
        if (entry.owner === owner && ++byOwner >= 2) refuse(429, 1);
        if (entry.peer === peer && ++byPeer >= 200) refuse(429, 1);
      }
      return new Promise((resolve, reject) => {
        const entry = { peer, owner, admit() { cleanup(); resolve(take(peer)); } };
        const timeout = setTimeout(() => {
          cleanup();
          counts.overloaded++;
          reject(Object.assign(Error('请求排队超时，请稍后重试。'), { status: 503, retryAfter: 1 }));
        }, 4000).unref();
        const closed = () => {
          cleanup();
          reject(Object.assign(Error('请求已断开。'), { status: 499 }));
        };
        function cleanup() {
          clearTimeout(timeout);
          response.off('close', closed);
          shortRequestQueue.delete(entry);
        }
        shortRequestQueue.add(entry);
        response.once('close', closed);
        if (response.destroyed) closed();
      });
    },
    async enterCostly(method, route, owner) {
      if (!(method === 'GET' ? costlyReads : costlyWrites).has(route)) return;
      await allowance(accounts, owner);
      const own = owners.get(owner) || 0;
      if (own >= 2) refuse(429, 1);
      // All Shadow turns reserve an account slot before reading the body.
      // Their instance-wide heavy slot depends on whether the turn calls an upstream.
      const releaseHeavy = route === 'shadow/send' ? undefined : takeHeavy();
      owners.set(owner, own + 1);
      return () => {
        const left = owners.get(owner) - 1;
        if (left) owners.set(owner, left);
        else owners.delete(owner);
        releaseHeavy?.();
      };
    },
    enterShadowUpstream({ mode, text, providerRevision }) {
      if (typeof text === 'string' && !externalCommand(text) &&
          (mode === 'local' || (mode === undefined && providerRevision === undefined))) return;
      return takeHeavy();
    },
    reserveBody(contentLength) {
      // Chunked bodies without a known length reserve the full supported upload size.
      const size = contentLength === undefined ? playerBodyLimit : Number(contentLength);
      if (!Number.isSafeInteger(size) || size < 0 || size > playerBodyLimit)
        throw Object.assign(Error('文件过大，请拆成小于 5 MB 的批次。'), { status: 413 });
      if (reservedBytes + size > bodyBudget) refuse(503, 1);
      reservedBytes += size;
      return () => {
        reservedBytes -= size;
      };
    },
    snapshot() {
      return { active, queued: shortRequestQueue.size, heavy, reservedBytes, ...counts };
    },
    whenIdle() {
      return active === 0 ? Promise.resolve() : new Promise((resolve) => idleWaiters.add(resolve));
    },
  };
}

// Hold slots until the handler has finished AND its response has flushed or disconnected.
export function releaseAfterResponse(res, release, ...reservations) {
  if (!release) return;
  function finish() {
    res.off('close', finish);
    res.off('finish', finish);
    for (const releaseReservation of reservations) releaseReservation?.();
    release();
  }
  if (res.writableFinished || res.destroyed) finish();
  else {
    // Only time the socket after application work has completed. Long upstream
    // syncs keep their own deadlines while an unwritable client relinquishes its slot.
    res.setTimeout(30000, () => res.destroy());
    res.once('close', finish);
    res.once('finish', finish);
  }
}
