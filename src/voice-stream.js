import workletUrl from './voice-pcm.worklet.js?url&no-inline';
import { newKey, playerPath, request } from './api';

const windowSamples = 16000 * 5;
const batchSamples = 2560;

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
  let stream, context, node, drain, model, ready = false, stopped = false, closing = false;
  let seq = 0, pumping = false, queued = [], queuedSamples = 0, inflight = 0;
  const controller = new AbortController();

  async function post(action, payload = {}) {
    const key = newKey();
    for (let attempt = 0; ; attempt++) {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(action === 'start' ? 15000 : 4000)]);
        const reply = await request(playerPath + 'voice/' + action, { sessionId, ...payload }, key, { signal, expectedIdentity: owner });
        if (reply.sessionId !== sessionId) throw new Error('识别会话已更换，请重新录音。');
        return reply;
      } catch (e) {
        if (stopped || attempt || e.sessionChanged || (e.status && e.status < 500)) throw e;
      }
    }
  }
  function release() {
    stream?.getTracks().forEach(track => track.stop());
    node?.disconnect();
    if (context && context.state !== 'closed') void context.close().catch(() => {});
  }
  function end(error = '', discard = false, cancelRemote = true) {
    if (stopped) return;
    stopped = true;
    release();
    controller.abort();
    queued = [];
    if (cancelRemote) void request(playerPath + 'voice/cancel', { sessionId }, newKey(), { signal: AbortSignal.timeout(2500), expectedIdentity: owner }).catch(() => {});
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
        while (queued.length && length + queued[0].length <= 8000) {
          const frame = queued.shift();
          frames.push(frame);
          length += frame.length;
          if (length >= batchSamples) break;
        }
        inflight = length;
        queuedSamples -= length;
        const reply = await post('chunk', { seq: seq + 1, pcm: encodePCM(frames, length) });
        if (stopped) return;
        if (reply.ack !== seq + 1) throw new Error('音频分段未被确认，请补说最后一句。');
        seq++;
        inflight = 0;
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
      context = new AudioContext();
      // Request audio activation in the original click gesture (including mobile browsers).
      const resumed = context.resume();
      void resumed.catch(() => {});
      const openingTime = performance.now();
      const connection = post('start');
      void connection.catch(e => { if (!stopped) fail(e); });
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      if (stopped) { release(); return; }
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
        if (queuedSamples + inflight > windowSamples) {
          end(ready ? '语音连接跟不上录音，已暂停。请补说未定稿的尾段。'
            : '识别服务仍在准备，开头五秒尚未确认。请重新点说话，等「正在听」后开口。');
          return;
        }
        let power = 0;
        for (const value of frame) power += (value / 32768) ** 2;
        onLevel(Math.min(1, 4 * Math.sqrt(power / frame.length)));
        void pump();
      };
      node.onprocessorerror = () => end('音频采集中断，请补说最后一句。');
      context.createMediaStreamSource(stream).connect(node);
      node.connect(context.destination); // Output stays silent; the worklet only reads its input.
      onStatus('connecting');
      let opened = await connection;
      if (stopped) return;
      // A user can leave the system permission prompt open longer than the gateway's idle window.
      if (performance.now() - openingTime >= 20000) opened = await post('start');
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
    stream.getTracks().forEach(track => track.stop());
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 250);
      drain = () => { clearTimeout(timer); resolve(); };
      node.port.postMessage('flush');
    });
    drain = null;
    release();
    void pump();
  }
  return { start, finish, cancel: () => end('', true), interrupt: () => end('录音已暂停。可以补说最后一句。') };
}
