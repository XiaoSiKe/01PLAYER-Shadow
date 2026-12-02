import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import VoiceRecordingPanel from './VoiceRecordingPanel';
import { Icon } from './icons';
import { createVoiceStream } from './voice-stream';

function orderedParts(attempt) {
  return [...attempt.segments.values()].sort((a, b) => a.segment - b.segment);
}

function finishedClips(attempt) {
  const text = orderedParts(attempt).filter(part => part.final).map(part => part.text).join('').trim();
  return text ? [...attempt.kept, { text, source: attempt.source }] : attempt.kept;
}

export default function ShadowVoiceButton({ disabled, reviewed, getDraft, onText, owner, anchor }) {
  const active = useRef(null);
  const [status, setStatus] = useState(''), [error, setError] = useState('');
  const [parts, setParts] = useState([]), [levels, setLevels] = useState([]);
  const [elapsed, setElapsed] = useState(0);
  const started = useRef(0);
  useEffect(() => {
    return () => {
      const attempt = active.current;
      active.current = null;
      attempt?.stream.cancel();
    };
  }, []);
  const recording = ['connecting', 'listening'].includes(status);
  const hasFinal = parts.some(part => part.final && part.text.trim());
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setElapsed(Math.floor((performance.now() - started.current) / 1000)), 250);
    return () => clearInterval(timer);
  }, [recording]);
  function accept(attempt) {
    const clips = finishedClips(attempt);
    const last = clips.at(-1);
    if (!last) return;
    const text = clips.map(clip => clip.text).join('\n');
    active.current = null;
    setStatus(''); setError('');
    onText(text, attempt.original, attempt.notice, last.source, text.length - last.text.length);
  }

  function capture(original, kept) {
    const attempt = { segments: new Map(), original, kept, notice: '' };
    const earlier = kept.map((clip, i) => ({ segment: i - kept.length, text: clip.text, final: true }));
    active.current = attempt;
    setElapsed(0); setStatus('opening'); setError(''); setParts(earlier); setLevels([]);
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
        setParts([...earlier, ...orderedParts(attempt)]);
      },
      onEnd(message, discard, source) {
        if (active.current !== attempt) return;
        if (discard) {
          active.current = null;
          setStatus(''); setError('');
          return;
        }
        attempt.source = source;
        const tail = orderedParts(attempt).filter(part => !part.final).map(part => part.text).join('');
        attempt.notice = [message, tail && '待补说的尾段：「' + tail + '」'].filter(Boolean).join(' ');
        if (!message && finishedClips(attempt).length) return accept(attempt);
        attempt.notice ||= '没有识别到语音。请再说一次，或用键盘输入。';
        setLevels([]); setError(attempt.notice); setStatus('error');
      },
    });
    void attempt.stream.start();
  }
  function start() {
    if (!active.current && !disabled) capture(getDraft(), []);
  }
  function cancel() {
    const attempt = active.current;
    active.current = null;
    attempt?.stream.cancel();
    setStatus(''); setError('');
  }
  function finish() {
    const attempt = active.current;
    if (!attempt) return;
    if (attempt.notice) accept(attempt);
    else void attempt.stream.finish();
  }
  function retry() {
    const attempt = active.current;
    if (attempt?.notice && !disabled) capture(attempt.original, finishedClips(attempt));
  }
  const label = reviewed ? '再说一句' : '说话';
  return <>
    {anchor && createPortal(<button type="button" className="bottom-voice" disabled={disabled} aria-label={label} title={label}
      aria-haspopup="dialog" onClick={start} onKeyDown={e => { if (e.repeat) e.preventDefault(); }}>
      <Icon name="shadow-voice" size={28} />
    </button>, anchor)}
    {status && <VoiceRecordingPanel {...{ status, elapsed, parts, levels, error, hasFinal, cancel, finish, retry }} />}
  </>;
}
