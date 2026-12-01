import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from './kit';
import { Icon } from './icons';
import { createVoiceStream } from './voice-stream';

const statuses = {
  opening: '正在打开麦克风', connecting: '正在连接识别', listening: '正在听', finishing: '正在整理最后一句',
};

export default function ShadowVoiceButton({ disabled, reviewed, getDraft, onStart, onText, owner, anchor, inChat }) {
  const active = useRef(null);
  const [status, setStatus] = useState(''), [error, setError] = useState('');
  const [parts, setParts] = useState([]), [levels, setLevels] = useState([]);
  const [elapsed, setElapsed] = useState(0);
  const started = useRef(0), textArea = useRef(null);
  useEffect(() => {
    const hide = () => { if (document.hidden) active.current?.stream.interrupt(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', hide);
      const attempt = active.current;
      active.current = null;
      attempt?.stream.cancel();
    };
  }, []);
  useEffect(() => {
    if (!inChat) {
      active.current?.stream.cancel();
      setError('');
    }
  }, [inChat]);
  const recording = ['connecting', 'listening'].includes(status);
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setElapsed(Math.floor((performance.now() - started.current) / 1000)), 250);
    return () => clearInterval(timer);
  }, [recording]);
  useEffect(() => { textArea.current?.scrollTo(0, textArea.current.scrollHeight); }, [parts]);

  function start() {
    if (active.current || disabled) return;
    const attempt = { segments: new Map(), original: getDraft() };
    onStart();
    active.current = attempt;
    setElapsed(0); setStatus('opening'); setError(''); setParts([]); setLevels([]);
    attempt.stream = createVoiceStream({
      owner,
      onStatus(next) {
        if (active.current !== attempt) return;
        if (next === 'connecting') started.current = performance.now();
        setStatus(next);
      },
      onLevel(value) {
        if (active.current === attempt) setLevels(previous => [...previous.slice(-31), value]);
      },
      onEvents(events) {
        if (active.current !== attempt) return;
        for (const event of events || []) {
          const previous = attempt.segments.get(event.segment);
          if (previous?.final || (previous && event.revision <= previous.revision)) continue;
          attempt.segments.set(event.segment, event);
        }
        setParts([...attempt.segments.values()].sort((a, b) => a.segment - b.segment));
      },
      onEnd(message, discard, source) {
        if (active.current !== attempt) return;
        active.current = null;
        setStatus('');
        if (discard) return;
        const ordered = [...attempt.segments.values()].sort((a, b) => a.segment - b.segment);
        const text = ordered.filter(part => part.final).map(part => part.text).join('').trim();
        const tail = ordered.filter(part => !part.final).map(part => part.text).join('');
        const notice = [message, tail && '待补说的尾段：「' + tail + '」'].filter(Boolean).join(' ');
        if (text) onText(text, attempt.original, notice, source);
        else setError(notice || '没有识别到语音。请再说一次，或用键盘输入。');
      },
    });
    void attempt.stream.start();
  }
  const label = reviewed ? '再说一句' : '说话';
  return <>
    {anchor && createPortal(<><button type="button" className="bottom-voice" disabled={disabled} aria-label={label} title={label}
      aria-haspopup="dialog" onClick={start} onKeyDown={e => { if (e.repeat) e.preventDefault(); }}>
      <Icon name="shadow-voice" size={28} />
    </button>
    {error && <p className="bottom-voice-feedback" role="alert">{error}</p>}</>, anchor)}
    {status && <Modal title="语音输入" className="voice-recording" onClose={() => active.current?.stream.cancel()}>
      <div className="voice-status"><span role="status">{statuses[status]}</span>
        <time aria-label={'已录音 ' + elapsed + ' 秒'}>{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}</time>
      </div>
      <div className="voice-transcript" ref={textArea}>
        <div aria-live="polite" aria-relevant="additions">{parts.filter(p => p.final).map(p => <span key={p.segment}>{p.text}</span>)}</div>
        <span className="voice-partial">{parts.filter(p => !p.final).map(p => p.text).join('')}</span>
      </div>
      <div className="voice-levels" aria-hidden="true">{levels.map((n, i) => <i key={i} style={{ height: (2 + 32 * n) + 'px' }} />)}</div>
      <div className="voice-actions">
        <button type="button" onClick={() => active.current?.stream.cancel()}>取消</button>
        <button type="button" className="voice-finish" disabled={!recording}
          onClick={() => active.current?.stream.finish()}>完成</button>
      </div>
    </Modal>}
  </>;
}
