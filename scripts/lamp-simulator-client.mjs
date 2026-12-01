import { performance } from 'node:perf_hooks';
import { validLight } from './lamp-simulator-store.mjs';

const timeoutMs = 2500;
const isId = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const isSecret = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

export function serverOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('请输入有效的 Shadow 服务器地址。'); }
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback))) {
    throw new Error('服务器地址须为 HTTPS 或本机回环 HTTP，只填写协议、主机和端口。');
  }
  return url.origin;
}

function isoTime(value) {
  const n = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(n) && new Date(n).toISOString() === value ? n : NaN;
}

function requireReply(condition) {
  if (!condition) throw new Error('设备服务返回的响应不符合协议。');
}

class DeviceError extends Error {
  constructor(status, code) {
    super(`设备请求失败（HTTP ${status}）。`);
    this.status = status;
    this.code = code;
  }
}

async function post(origin, path, payload, bearer, signal) {
  const start = performance.now();
  const wall = Date.now();
  const elapsed = () => Math.max(performance.now() - start, Date.now() - wall);
  const headers = { 'content-type':'application/json' };
  if (bearer) headers.authorization = 'Bearer ' + bearer;
  const signals = [AbortSignal.timeout(timeoutMs)];
  if (signal) signals.push(signal);
  const response = await fetch(origin + '/api/lamp/v1/' + path, {
    method:'POST', headers, body:JSON.stringify(payload), redirect:'error', credentials:'omit',
    cache:'no-store', signal:AbortSignal.any(signals),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new DeviceError(response.status, body?.code);
  }
  const body = await response.json();
  requireReply(body && typeof body === 'object' && elapsed() < timeoutMs);
  return {body, elapsed};
}

export async function pair(store, origin, pairCode) {
  if (!/^[A-F0-9]{12}$/.test(pairCode)) throw new Error('配对码应为页面显示的 12 位十六进制字符。');
  const {body} = await post(origin, 'pair', {pairCode});
  requireReply(isId(body.deviceId) && isSecret(body.token));
  store.pair(origin, body.deviceId, body.token);
}

function checkedTime(response) {
  const start = isoTime(response.body.serverTime);
  requireReply(Number.isFinite(start));
  return start;
}

function validCommand(command, deviceId) {
  return command && isId(command.id) && command.deviceId === deviceId &&
    validLight(command.brightness, command.colorTemperatureK) && Number.isFinite(isoTime(command.expiresAt));
}

export function deviceRunner(store, signal, emit) {
  const {server, device_id:deviceId, token} = store.state();
  if (!server || !token || !deviceId) throw new Error('请先配对这盏模拟灯。');
  const origin = serverOrigin(server);
  let sessionId;
  const request = (path, data = {}) => post(origin, path, {sessionId, ...data}, token, signal);
  async function sendReceipt(path, journal) {
    try {
      const {body} = await request(path, journal);
      requireReply(body.ok === true && body.id === journal.id);
      store.receipt(journal.id,'confirmed');
      emit({event:path === 'ack' ? 'acknowledged' : 'reported',id:journal.id});
    } catch (error) {
      if (error.status === 409 && error.code === 'report_clock_pending') return false;
      if (error.status !== 404 && !(error.status === 409 && error.code === 'invalid_report')) throw error;
      store.receipt(journal.id,'unconfirmed');
      emit({event:'unconfirmed',id:journal.id});
    }
    return true;
  }
  return {
    disconnect() { sessionId = undefined; },
    async cycle() {
      if (!sessionId) {
        const response = await post(origin, 'connect', {}, token, signal);
        requireReply(isSecret(response.body.sessionId));
        checkedTime(response);
        sessionId = response.body.sessionId;
        emit({event:'connected',deviceId});
      }

      let local = store.state();
      if (local.manual_id && !local.manual_sent) {
        const {body} = await request('manual', {operationId:local.manual_id, brightness:local.brightness,
          colorTemperatureK:local.kelvin});
        requireReply(body.ok === true && isId(body.id));
        store.markManualSent(local.manual_id);
        emit({event:'manual-reported',id:local.manual_id});
      }

      const pending = store.pendingReport();
      // Recovery only reports a durable application. Allow the server clock to catch up to its upper bound.
      if (pending && !await sendReceipt('report',pending)) return;

      local = store.state();
      if (local.resume_requested && local.manual_sent && local.manual_id) {
        const {body} = await request('resume', {operationId:local.manual_id});
        requireReply(body.ok === true);
        store.finishResume(local.manual_id);
        emit({event:'resumed',id:local.manual_id});
      }

      local = store.state();
      if (local.manual_id && !local.manual_sent) return;
      const delivery = await request('poll');
      const firstTime = checkedTime(delivery);
      const candidate = delivery.body.command;
      if (candidate === null || local.manual_id) return;
      requireReply(validCommand(candidate,deviceId));
      const expiry = isoTime(candidate.expiresAt);
      if (firstTime + delivery.elapsed() >= expiry) return;

      const verification = await request('check', {id:candidate.id});
      const now = checkedTime(verification);
      const current = verification.body.command;
      if (current === null) return;
      requireReply(now >= firstTime && validCommand(current,deviceId) && current.id === candidate.id &&
        current.expiresAt === candidate.expiresAt && current.brightness === candidate.brightness &&
        current.colorTemperatureK === candidate.colorTemperatureK);

      const result = store.apply(current, local.revision, () => {
        const age = verification.elapsed();
        // The server stamped the check somewhere inside this round trip. Include the entire
        // interval through the actuator commit to bound its time on the server's clock.
        const upper = now + Math.ceil(age);
        if (signal.aborted || age >= timeoutMs || firstTime + delivery.elapsed() >= expiry || upper >= expiry) return null;
        return new Date(upper).toISOString();
      });
      if (!result) return;
      if (result.fresh) emit({event:'applied',id:current.id});
      if (result.appliedAt) await sendReceipt('ack',{id:current.id,appliedAt:result.appliedAt});
      else emit({event:'unconfirmed',id:current.id});
    },
  };
}
