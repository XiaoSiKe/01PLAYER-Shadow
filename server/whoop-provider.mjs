import { problem } from './domain-common.mjs';
import { whoopCategories } from '../shared/whoop.js';

const origin = 'https://api.prod.whoop.com';
const collections = { sleep: '/activity/sleep', workout: '/activity/workout', recovery: '/recovery' };
const day = 86400000;
export const whoopCallback = '/api/player/v1/whoop/callback';

function projection(category, row) {
  const id = category === 'recovery' ? row.cycle_id : row.id;
  const at = category === 'recovery' ? row.created_at : row.start;
  if ((typeof id !== 'string' && !Number.isSafeInteger(id)) || !Number.isFinite(Date.parse(at)))
    problem(502, 'WHOOP 返回了无法识别的记录，请稍后重试。');
  const score = row.score_state === 'SCORED' ? row.score : null;
  const metric = category === 'sleep' ? score?.sleep_performance_percentage :
    category === 'workout' ? score?.strain : score?.recovery_score;
  return { id: String(id), category, at, value: Number.isFinite(metric) ? metric : null };
}

export function whoopProvider(env, transport = fetch) {
  const client = env.WHOOP_CLIENT_ID, secret = env.WHOOP_CLIENT_SECRET;
  const redirect = URL.canParse(env.WHOOP_REDIRECT_URI || '') && new URL(env.WHOOP_REDIRECT_URI);
  const valid = redirect && (redirect.protocol === 'https:' ||
    (redirect.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(redirect.hostname))) &&
    !redirect.search && !redirect.hash && !redirect.username && !redirect.password && redirect.pathname === whoopCallback;
  const setup = client && secret && valid ? '' : '等待管理员配置 WHOOP 应用凭据及回调地址。';
  async function request(path, options, signal) {
    try {
      const timeout = AbortSignal.timeout(12000);
      return await transport(new URL(path, origin), { ...options, redirect: 'error',
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout });
    } catch { problem(502, '暂时无法访问 WHOOP，请稍后重试。'); }
  }
  async function token(params, signal) {
    const response = await request('/oauth/oauth2/token', { method: 'POST',
      body: new URLSearchParams({ client_id: client, client_secret: secret, ...params }) }, signal);
    if (!response.ok) problem(response.status === 400 || response.status === 401 ? 403 : 502, 'WHOOP 未确认授权，请重新连接。');
    return response.json();
  }
  return {
    setup,
    authorize(state, scopes) {
      const url = new URL('/oauth/oauth2/auth', origin);
      url.search = new URLSearchParams({ client_id: client, redirect_uri: redirect.href, response_type: 'code', state, scope: scopes.join(' ') });
      return url.href;
    },
    exchange: (code, signal) => token({ grant_type: 'authorization_code', code, redirect_uri: redirect.href }, signal),
    refresh: (refresh_token, signal) => token({ grant_type: 'refresh_token', refresh_token, scope: 'offline' }, signal),
    async revoke(accessToken, signal) {
      const response = await request('/developer/v2/user/access', { method: 'DELETE',
        headers: { Authorization: 'Bearer ' + accessToken } }, signal);
      if (!response.ok) problem(response.status === 401 ? 403 : 502, 'WHOOP 尚未确认撤销，请重试或前往 WHOOP 管理授权。');
    },
    async read(accessToken, categories, time, signal, check) {
      const rows = [];
      for (const category of categories) {
        if (!Object.hasOwn(whoopCategories, category)) problem(400, '未知的 WHOOP 数据类别。');
        const found = new Map(), seenCursors = new Set();
        const url = new URL('/developer/v2' + collections[category], origin);
        url.search = new URLSearchParams({ start: new Date(time - 7 * day).toISOString(), end: new Date(time).toISOString(), limit: '25' });
        for (;;) {
          check();
          const response = await request(url, { headers: { Authorization: 'Bearer ' + accessToken } }, signal);
          if (!response.ok) problem(response.status === 401 || response.status === 403 ? 403 : 502,
            response.status === 429 ? 'WHOOP 请求较多，本次数据未更新。' :
            response.status === 401 || response.status === 403 ? 'WHOOP 授权已失效，请重新连接。' : 'WHOOP 暂未返回数据，请稍后重试。');
          const body = await response.json();
          if (!Array.isArray(body.records) || body.records.length > 25) problem(502, 'WHOOP 返回的数据格式无效。');
          for (const raw of body.records) {
            const record = projection(category, raw);
            found.set(record.id, record);
          }
          const next = body.next_token;
          if (!next) break;
          if (typeof next !== 'string' || next.length > 2048 || seenCursors.has(next) || seenCursors.size >= 30)
            problem(502, 'WHOOP 未返回完整分页。');
          seenCursors.add(next);
          url.searchParams.set('nextToken', next);
        }
        rows.push(...found.values());
      }
      return rows.sort((a,b) => Date.parse(b.at) - Date.parse(a.at));
    },
  };
}
