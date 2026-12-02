import workletUrl from './voice-pcm.worklet.js?url&no-inline';
import { newKey, playerPath, request } from './api';

const windowSamples = 16000 * 5;
const batchSamples = 2560;
const maxBatchSamples = 8000;
const startTimeoutMs = 15000;
const openingWindowSamples = 16000 * (2 * startTimeoutMs / 1000) + windowSamples;
// The gateway permits one recording per owner. A quick retry must wait for its previous cancellation.
const pendingCancellations = new Map();

function encodePCM(frames, length) {
  const bytes = new Uint8Array(length * 2);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const frame of frames) {
    for (const sample of frame) {
      view.setInt16(offset, sample, true);
      offset += 2;
    }
  }
  return btoa(String.fromCharCode(...bytes));
}

const messages = {
  NotAllowedError: '麦克风权限未开启。请在浏览器中允许访问，或用键盘输入。',
  NotFoundError: '没有找到麦克风。请连接麦克风，或用键盘输入。',
  NotReadableError: '麦克风暂时无法使用。请检查连接或关闭占用它的应用。',
  TimeoutError: '等待识别超时。请补说最后一句，或用键盘输入。',
};

// A stream belongs to one mounted button and one recording. Only the unacknowledged tail is buffered.
export function createVoiceStream({ owner, onStatus, onLevel, onEvents, onEnd }) {
  const sessionId = newKey();
  let stream, context, node, drain, model, ready = false, stopped = false, closing = false, requested = false;
  let seq = 0, pumping = false, queued = [], queuedSamples = 0, inflight = 0;
  let catchingUp = true;
  const controller = new AbortController();
  function hidden() {
    if (document.hidden && stream && !closing) end('录音已暂停。可以补说最后一句。');
  }
  function leaving() {
    end('录音已暂停。可以补说最后一句。');
  }

  async function send(action, payload, key, timeout, parent) {
    const attempt = new AbortController();
    const abort = () => attempt.abort();
    if (parent?.aborted) abort();
    parent?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => attempt.abort(new DOMException('等待识别超时', 'TimeoutError')), timeout);
    try {
      return await request(playerPath + 'voice/' + action, { sessionId, ...payload }, key,
        { signal: attempt.signal, expectedIdentity: owner });
    } finally {
      clearTimeout(timer);
      parent?.removeEventListener('abort', abort);
    }
  }

  async function post(action, payload = {}) {
    const key = newKey();
    for (let attempt = 0; ; attempt++) {
      try {
        const reply = await send(action, payload, key, action === 'start' ? startTimeoutMs : 4000, controller.signal);
        if (reply.sessionId !== sessionId) throw new Error('识别会话已更换，请重新录音。');
        return reply;
      } catch (e) {
        if (stopped || attempt || e.sessionChanged || (e.status && e.status < 500)) throw e;
      }
    }
  }
  function releaseMic() {
    stream?.getTracks().forEach(track => { track.onended = null; track.stop(); });
    stream = null;
  }
  function release() {
    releaseMic();
    node?.disconnect();
    if (context && context.state !== 'closed') void context.close().catch(() => {});
  }
  function end(error = '', discard = false, cancelRemote = true) {
    if (stopped) return;
    stopped = true;
    document.removeEventListener('visibilitychange', hidden);
    window.removeEventListener('pagehide', leaving);
    release();
    controller.abort();
    queued = [];
    if (cancelRemote && requested) {
      const pending = send('cancel', {}, newKey(), 2500).catch(() => {});
      pendingCancellations.set(owner, pending);
      void pending.finally(() => {
        if (pendingCancellations.get(owner) === pending) pendingCancellations.delete(owner);
      });
    }
    onEnd(error, discard, { sessionId, model });
  }
  function fail(e) {
    const error = messages[e.name] || (e instanceof TypeError ? '与语音服务的连接中断，请补说最后一句。' : e.message);
    end(error || '语音识别中断，请重新录音。', Boolean(e.sessionChanged || e.status === 401));
  }
  async function pump() {
    if (!ready || stopped || pumping) return;
    pumping = true;
    try {
      while (!stopped && (queuedSamples >= batchSamples || (closing && !drain && queuedSamples))) {
        const frames = [];
        let length = 0;
        while (queued.length && length + queued[0].length <= maxBatchSamples) {
          const frame = queued.shift();
          frames.push(frame);
          length += frame.length;
        }
        inflight = length;
        queuedSamples -= length;
        const reply = await post('chunk', { seq: seq + 1, pcm: encodePCM(frames, length) });
        if (stopped) return;
        if (reply.ack !== seq + 1) throw new Error('音频分段未被确认，请补说最后一句。');
        seq++;
        inflight = 0;
        // Leave room for the next upload while retiring the larger startup buffer.
        if (queuedSamples <= 16000) catchingUp = false;
        onEvents(reply.events);
      }
      if (closing && !drain && !stopped) {
        const reply = await post('finish', { seq });
        if (!stopped) { onEvents(reply.events); end('', false, false); }
      }
    } catch (e) { fail(e); }
    finally { pumping = false; }
  }
  async function start() {
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode)
        throw new Error('此页面暂时无法录音。请使用 HTTPS 或本机地址打开，或用键盘输入。');
      const Audio = window.AudioContext || window.webkitAudioContext;
      context = new Audio();
      // Request audio activation in the original click gesture (including mobile browsers).
      const resumed = context.resume();
      void resumed.catch(() => {});
      document.addEventListener('visibilitychange', hidden);
      window.addEventListener('pagehide', leaving);
      while (!stopped) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
        if (stopped) { release(); return; }
        if (!document.hidden) break;
        // A mobile permission sheet can still cover the page when the grant arrives.
        // Release that microphone and acquire it again when the page is actually visible.
        releaseMic();
        await new Promise(resolve => {
          function resume() {
            if (document.hidden && !stopped) return;
            document.removeEventListener('visibilitychange', resume);
            controller.signal.removeEventListener('abort', resume);
            resolve();
          }
          document.addEventListener('visibilitychange', resume);
          controller.signal.addEventListener('abort', resume);
        });
      }
      if (stopped) return;
      stream.getAudioTracks()[0].onended = () => end('麦克风已断开，请补说最后一句。');
      await resumed;
      if (stopped) return;
      await context.audioWorklet.addModule(workletUrl);
      if (stopped) return;
      node = new AudioWorkletNode(context, 'shadow-pcm', { channelCount: 1, channelCountMode: 'explicit' });
      node.port.onmessage = ({ data }) => {
        if (stopped) return;
        if (data.drained) { drain?.(); return; }
        if (!data.pcm?.length) return;
        const frame = data.pcm;
        queued.push(frame);
        queuedSamples += frame.length;
        if (queuedSamples + inflight > (catchingUp ? openingWindowSamples : windowSamples)) {
          end(ready ? '语音连接跟不上录音，已暂停。请补说未定稿的尾段。'
            : '识别服务长时间未就绪，录音已暂停。请重试。');
          return;
        }
        let power = 0;
        for (const value of frame) power += (value / 32768) ** 2;
        onLevel(Math.sqrt(power / frame.length));
        void pump();
      };
      node.onprocessorerror = () => end('音频采集中断，请补说最后一句。');
      context.createMediaStreamSource(stream).connect(node);
      node.connect(context.destination); // Output stays silent; the worklet only reads its input.
      onStatus('connecting');
      const previous = pendingCancellations.get(owner);
      if (previous) await previous;
      if (stopped) return;
      requested = true;
      const opened = await post('start');
      model = opened.model;
      if (stopped) return;
      ready = true;
      if (!closing) onStatus('listening');
      void pump();
    } catch (e) { if (!stopped) fail(e); }
  }
  async function finish() {
    if (closing || stopped || !node) return;
    closing = true;
    onStatus('finishing');
    releaseMic();
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 250);
      drain = () => { clearTimeout(timer); resolve(); };
      node.port.postMessage('flush');
    });
    drain = null;
    release();
    void pump();
  }
  return { start, finish, cancel: () => end('', true) };
}
