import { createHash, randomUUID } from 'node:crypto';
import { createVoiceEngine } from './voice-engine.mjs';
import { problem } from './domain-common.mjs';

const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const cookieName = 'shadow_voice_guest';
export function voiceOwner(user, req, res, secure) {
  const displayed = req.headers['x-player-identity'];
  if (displayed && displayed !== (user?.id || 'guest')) problem(401, '当前登录账号已变更。');
  if (user) return 'account:' + user.id;
  let guest = req.headers.cookie?.split(/;\s*/).find(c => c.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  if (!uuid.test(guest || '')) {
    guest = randomUUID();
    res.setHeader('Set-Cookie', cookieName + '=' + guest + '; Path=/api/player/v1/voice/; HttpOnly; SameSite=Strict; Max-Age=3600' + (secure ? '; Secure' : ''));
  }
  return 'guest:' + guest;
}

export function createVoiceGateway(env, makeEngine = createVoiceEngine) {
  const sessions = new Map();
  const model = 'X-ASR-' + (env.PLAYER_ASR_CHUNK_MS || '480') + 'ms-punct-int8-2026-06-05/sherpa-onnx-2.0.3';
  let status = 'unavailable';
  let warming, retryTimer, closed = false;
  const engine = makeEngine(env, () => {
    sessions.clear();
    status = 'unavailable';
    retryLater();
  });

  function retryLater() {
    if (closed || retryTimer || env.NODE_ENV !== 'production') return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void prewarm().catch(() => {});
    }, 60000).unref();
  }

  async function prewarm() {
    if (closed) return false;
    if (status === 'ready') return true;
    if (warming) return warming;
    if (!engine.installed()) {
      status = 'missing';
      retryLater();
      return false;
    }
    status = 'warming';
    warming = engine.run('warmup', '').then(() => {
      if (closed) return false;
      status = 'ready';
      clearTimeout(retryTimer);
      retryTimer = undefined;
      return true;
    }).catch(error => {
      status = 'unavailable';
      retryLater();
      throw error;
    }).finally(() => { warming = undefined; });
    return warming;
  }

  function release(s) {
    sessions.delete(s.id);
    if (s.engineStarted && !s.done) engine.run('cancel', s.id).catch(() => {});
  }
  const timer = setInterval(() => {
    const now = Date.now();
    for (const s of sessions.values()) {
      if (now - s.touched > 30000 || now - s.started > 10 * 60000) release(s);
    }
  }, 5000).unref();

  async function handle(action, owner, peer, body) {
    const id = body.sessionId;
    if (typeof id !== 'string' || !uuid.test(id)) problem(400, '录音编号无效。');
    let s = sessions.get(id);
    if (s && s.owner !== owner) problem(404, '这段录音已结束，请保留文字并补说。');
    const result = (ack, events = []) => ({ sessionId: id, model, ack, events });
    if (action === 'start') {
      if (s) {
        if (s.pendingStart) return s.pendingStart;
        if (s.done) problem(409, '这段录音已结束。');
        return result(s.ack);
      }
      const active = [...sessions.values()].filter(entry => !entry.done);
      if (sessions.size >= 256 || active.length >= 4) problem(503, '识别服务正忙，请稍后重试。');
      if (active.some(entry => entry.owner === owner) || active.filter(entry => entry.peer === peer).length >= 3)
        problem(429, '已有录音正在识别，请先结束再重试。');
      s = { id, owner, peer, started: Date.now(), touched: Date.now(), ack: 0, samples: 0 };
      sessions.set(id, s);
      s.pendingStart = prewarm().then(async ready => {
        if (!ready) problem(503, '站点语音模型尚未就绪，请先使用键盘。');
        if (sessions.get(id) !== s) problem(410, '录音已结束。');
        s.engineStarted = true;
        await engine.run('start', id);
        if (sessions.get(id) !== s) problem(410, '录音已结束。');
        return result(0);
      });
      try { return await s.pendingStart; }
      catch (error) { if (sessions.get(id) === s) sessions.delete(id); throw error; }
      finally { delete s.pendingStart; }
    }
    if (!s) {
      if (action === 'cancel') return result(0);
      problem(410, '录音已断开，请保留文字并补说最后一句。');
    }
    s.touched = Date.now();
    if (action === 'cancel') {
      release(s);
      return result(s.ack);
    }
    if (!['chunk', 'finish'].includes(action)) problem(404, '语音操作不存在。');
    const seq = body.seq;
    if (!Number.isSafeInteger(seq) || seq < 0) problem(400, '音频序号无效。');
    let hash, samples = 0;
    if (action === 'chunk') {
      const pcm = body.pcm;
      if (typeof pcm !== 'string' || pcm.length > 21336 || !/^[A-Za-z0-9+/]+={0,2}$/.test(pcm))
        problem(400, '音频块格式无效。');
      const bytes = Buffer.from(pcm, 'base64');
      samples = bytes.length / 2;
      if (!Number.isInteger(samples) || samples < 1 || samples > 8000 || bytes.toString('base64') !== pcm)
        problem(400, '每批音频最多 500 毫秒。');
      hash = createHash('sha256').update(bytes).digest('hex');
      if (!s.done && seq === s.ack && hash === s.hash) return s.last;
    }
    if (action === 'finish' && s.done && seq === s.ack) return s.last;
    if (s.pending?.action === action && s.pending.seq === seq && s.pending.hash === hash)
      return s.pending.response;
    if (s.pendingStart || s.pending || s.done || seq !== s.ack + (action === 'chunk' ? 1 : 0))
      problem(409, '音频顺序有变，请重试当前片段。');
    if (s.samples + samples > 16000 * 600) problem(413, '本段已到十分钟，请结束并校对。');
    const response = engine.run(action, id, body.pcm).then(events => {
      if (sessions.get(id) !== s) problem(410, '录音已结束。');
      s.ack = seq;
      s.samples += samples;
      s.hash = hash;
      s.done = action === 'finish';
      return s.last = result(seq, events);
    });
    s.pending = { action, seq, hash, response };
    try { return await response; } catch (error) {
      if (sessions.get(id) === s) release(s);
      throw error;
    } finally { delete s.pending; }
  }
  return {
    handle,
    prewarm,
    readiness: () => ({ status }),
    close() {
      closed = true;
      clearInterval(timer);
      clearTimeout(retryTimer);
      sessions.clear();
      engine.close();
    },
  };
}
