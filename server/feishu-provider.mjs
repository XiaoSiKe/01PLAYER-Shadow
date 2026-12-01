import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, statSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { problem } from './domain-common.mjs';

const runFile = promisify(execFile);
const accounts = 'https://accounts.feishu.cn';
// Wiki explicitly rejects these requests before creating a node. RPC/internal errors may have committed.
const rejectedWikiCodes = new Set([131002, 131003, 131004, 131005, 131006, 131009, 131010]);
function rejectedEnvelope(output) {
  try {
    const data = typeof output === 'string' ? JSON.parse(output) : output;
    return rejectedWikiCodes.has(data?.error?.code ?? data?.code);
  } catch { return false; }
}
export const feishuScopes = ['wiki:space:retrieve', 'wiki:node:retrieve', 'wiki:node:read', 'docx:document:readonly'];
export const feishuWriteScopes = ['wiki:space:read', 'wiki:node:create', 'docx:document:write_only'];
export const callbackPath = '/api/player/v1/feishu/callback';

function executable(path) {
  if (!path || !isAbsolute(path)) return false;
  try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; }
}
function validRedirect(value) {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) &&
      url.pathname === callbackPath && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

export function feishuProvider(env, { fetchOAuth = fetch, runCli = runFile } = {}) {
  const appId = env.FEISHU_APP_ID, secret = env.FEISHU_APP_SECRET, redirect = env.FEISHU_REDIRECT_URI, cli = env.FEISHU_CLI_PATH;
  const missing = [];
  if (!appId || !secret) missing.push('飞书应用的 App ID 和 App Secret');
  if (!validRedirect(redirect)) missing.push('本服务的飞书回调地址');
  if (!executable(cli)) missing.push('官方 lark-cli 可执行文件');
  const setup = missing.length ? '等待管理员配置' + missing.join('、') + '。' : '';
  async function oauth(path, params) {
    try {
      const response = await fetchOAuth(accounts + path, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
        body: new URLSearchParams({ client_id: appId, client_secret: secret, ...params }),
      });
      const raw = await response.text();
      const data = raw ? JSON.parse(raw) : {};
      if (!response.ok || data.error || data.code) throw Error();
      return data;
    } catch { problem(502, '飞书未确认操作，请检查授权及应用配置后重试。'); }
  }
  return {
    setup,
    authorize(state, verifier, scopes = feishuScopes) {
      const url = new URL('/open-apis/authen/v1/authorize', accounts);
      url.search = new URLSearchParams({ client_id: appId, redirect_uri: redirect, response_type: 'code',
        scope: scopes.join(' '), state, code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), prompt: 'consent' });
      return url.href;
    },
    exchange(code, verifier) {
      return oauth('/oauth/v3/token', { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect });
    },
    revoke(token, token_type_hint = 'access_token') { return oauth('/oauth/v1/revoke', { token, token_type_hint }); },
    async call(token, path, params, searchBody, writing = false) {
      const dir = await mkdtemp(join(tmpdir(), '01player-feishu-'));
      try {
        const args = ['api', searchBody ? 'POST' : 'GET', path, '--params', JSON.stringify(params)];
        if (writing) {
          await writeFile(join(dir, 'body.json'), JSON.stringify(searchBody), { mode: 0o600 });
          args.push('--data', '@body.json');
        } else if (searchBody) args.push('--data', JSON.stringify(searchBody));
        args.push('--as', 'user', '--format', 'json');
        const { stdout } = await runCli(cli, args, {
          cwd: dir, timeout: 15000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024, encoding: 'utf8',
          env: {
            PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter),
            HOME: dir, TMPDIR: dir, XDG_CONFIG_HOME: dir, XDG_CACHE_HOME: dir, LARKSUITE_CLI_CONFIG_DIR: dir,
            LARKSUITE_CLI_APP_ID: appId, LARKSUITE_CLI_BRAND: 'feishu', LARKSUITE_CLI_DEFAULT_AS: 'user',
            LARKSUITE_CLI_USER_ACCESS_TOKEN: token,
          },
        });
        const out = JSON.parse(stdout);
        if (out.ok === false || out.code || !out.data || typeof out.data !== 'object')
          throw Object.assign(Error(), { definitelyRejected: rejectedEnvelope(out) });
        return out.data;
      } catch (error) {
        if (writing && (error.definitelyRejected || rejectedEnvelope(error.stdout) || rejectedEnvelope(error.stderr)))
          throw Object.assign(Error('飞书已拒绝此次请求。请核对目标位置和编辑权限，再重新预览。'), {status:409, definitelyRejected:true});
        if (writing) problem(502, '飞书尚未确认写入。请保留当前预览，核对后重试。');
        if (searchBody) problem(502, '任务清单读取失败。请核对飞书授权是否有效、账号能否打开指定视图，以及配置的四个列名是否与表中一致。');
        problem(502, '飞书读取失败。请核对文档权限、授权有效期和服务端 CLI 配置后重试。');
      } finally { await rm(dir, { recursive: true, force: true }); }
    },
  };
}
