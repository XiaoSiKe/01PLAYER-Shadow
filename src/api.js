const sessionEvents = new EventTarget();
export let sessionVersion = 0;
let playerIdentity = null;
export const isCurrentPlayer = id => !!id && playerIdentity === id;
export function changeSession(id = null) {
  playerIdentity = id;
  sessionVersion++;
}
export function onPlayerUnauthorized(callback) {
  sessionEvents.addEventListener('unauthorized', callback);
  return () => sessionEvents.removeEventListener('unauthorized', callback);
}

export function newKey() {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
}
export async function request(path, body, key, { download = false, onProgress, signal, expectedIdentity, operation, traceId, onResponse } = {}) {
  const player = path.startsWith('/api/player/');
  const logout = path === '/api/community/logout';
  const version = sessionVersion;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const headers = player ? { 'X-Player-Timezone': zone } : {};
  if (body === undefined && [playerPath + 'state', playerPath + 'timeline'].includes(path.split('?')[0]))
    headers['X-Player-View'] = 'compact';
  if (expectedIdentity !== undefined && expectedIdentity !== (playerIdentity || 'guest'))
    throw Object.assign(new Error('登录状态已更新。'), { sessionChanged: true });
  if (player && (playerIdentity || expectedIdentity)) headers['X-Player-Identity'] = playerIdentity || expectedIdentity;
  if (logout && playerIdentity) headers['X-Community-Account'] = playerIdentity;
  if (player && traceId) headers['X-Player-Trace'] = traceId;
  if (player && operation && key) {
    headers['X-Player-Operation'] = operation;
    headers['Idempotency-Key'] = key;
  }
  if(onProgress) headers.Accept='application/x-ndjson';
  const response = await fetch(path, {
    credentials: 'same-origin',
    signal,
    cache: 'no-store',
    headers,
    ...(body === undefined
      ? {}
      : {
          method: 'POST',
          headers: {
            ...headers,
            'Content-Type': 'application/json',
            [player ? 'X-Player-Request' : 'X-Community-Request']: '1',
            ...(player ? { 'Idempotency-Key': key || newKey() } : {}),
          },
          body: JSON.stringify(body),
        }),
  });
  if (onResponse) onResponse({requestId:response.headers.get('X-Player-Request-Id'),traceId:response.headers.get('X-Player-Trace'),status:response.status});
  const file = response.ok && download && response.headers.get('content-type')?.split(';')[0].trim() === 'application/json';
  if (
    onProgress &&
    response.ok &&
    response.headers.get('content-type')?.includes('application/x-ndjson')
  ) {
    const reader = response.body.getReader(),
      decoder = new TextDecoder();
    let buffer = '',
      result;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (version !== sessionVersion)
          throw Object.assign(new Error('登录状态已更新。'), {
            sessionChanged: true,
          });
        buffer += decoder.decode(value, { stream: !done });
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines.filter(Boolean)) {
          const event = JSON.parse(line);
          if (event.error) {
            if (event.status === 401)
              sessionEvents.dispatchEvent(new Event('unauthorized'));
            throw Object.assign(new Error(event.error), {
              status: event.status,
              reason: event.reason,
            });
          }
          if (event.tool) onProgress(event.tool);
          if (event.result) result = event.result;
        }
        if (done) break;
      }
      if (!result) throw new Error('未收到完整回执，可用相同消息重试。');
      return result;
    } finally {
      reader.releaseLock();
    }
  }
  const out = file ? await response.blob() : await response.json().catch(() => null);
  if ((player || logout) && version !== sessionVersion)
    throw Object.assign(new Error('登录状态已更新，请重新操作。'), { sessionChanged: true });
  if ((player || logout) && response.status === 401) sessionEvents.dispatchEvent(new Event('unauthorized'));
  if (!response.ok)
    throw Object.assign(
      new Error(out?.error || out?.message || '请求未完成，请重试。'),
      { status: response.status, reason: out?.reason, requestId:response.headers.get('X-Player-Request-Id'), traceId },
    );
  if (out == null || (download && !file))
    throw new Error('没有收到完整的响应，请重试。');
  return out;
}
export const playerPath = '/api/player/v1/';
export async function submitPlayerWrite(route, body, key = newKey(), options) {
  const path = playerPath + route;
  if (route !== 'shadow/accept' && route !== 'shadow/job-confirm') return request(path, body, key, options);
  // A dropped confirmation response can follow a committed transaction. Reuse the exact receipt key once.
  const version = sessionVersion;
  try {
    return await request(path, body, key, options);
  } catch (error) {
    if (version !== sessionVersion || error.sessionChanged || error.status || options?.signal?.aborted) throw error;
    return request(path, body, key, options);
  }
}
export function day(zone, delta = 0) {
  const now = new Date();
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZone: zone || undefined,
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const d = new Date(
    Date.UTC(+parts.year, +parts.month - 1, +parts.day + delta),
  );
  return d.toISOString().substring(0, 10);
}

const wallClocks = new Map();
export function wallTime(value, zone) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(+date)) return '';
  if (!wallClocks.has(zone))
    wallClocks.set(
      zone,
      new Intl.DateTimeFormat('sv-SE', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }),
    );
  return wallClocks.get(zone).format(date).replace(' ', 'T');
}
export function wallInstants(value, zone) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return [];
  const naive = Date.parse(value + 'Z');
  const offsets = new Set(
    [-1, 0, 1].map((days) => {
      const t = naive + days * 86400000;
      return Date.parse(wallTime(t, zone) + 'Z') - t;
    }),
  );
  return [...offsets]
    .map((offset) => new Date(naive - offset).toISOString())
    .filter((iso) => wallTime(iso, zone) === value)
    .sort();
}
export function resolveWallTime(value, zone, selected, original) {
  const possible = wallInstants(value, zone);
  if (!possible.length)
    throw Error('当地没有这个时刻，请核对夏令时或重新选择时间。');
  if (possible.includes(selected)) return selected;
  if (original && wallTime(original, zone) === value) return original;
  return possible[0];
}
