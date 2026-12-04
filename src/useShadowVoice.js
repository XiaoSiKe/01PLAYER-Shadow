import { useEffect, useRef, useState } from 'react';
import { createVoiceStream } from './voice-stream';

const holdDelay = 360;
const moveTolerance = 12;
const cancelDistance = 56;

function orderedParts(attempt) {
  return [...attempt.segments.values()].sort((a, b) => a.segment - b.segment);
}

function finishedClips(attempt) {
  const text = orderedParts(attempt).filter(part => part.final).map(part => part.text).join('').trim();
  return text ? [...attempt.kept, { text, source: attempt.source }] : attempt.kept;
}

export function useShadowVoice({ disabled, getDraft, onText, onSendGesture, owner }) {
  const active = useRef(null);
  const press = useRef(null);
  const ignoreClick = useRef(false);
  const [holding, setHolding] = useState(false);
  const [cancelArmed, setCancelArmed] = useState(false);
  const [status, setStatus] = useState(''), [error, setError] = useState('');
  const [parts, setParts] = useState([]), [levels, setLevels] = useState([]);
  const [elapsed, setElapsed] = useState(0);
  const started = useRef(0);
  useEffect(() => {
    return () => {
      clearTimeout(press.current?.timer);
      press.current = null;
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
  function accept(attempt, send) {
    const clips = finishedClips(attempt);
    const last = clips.at(-1);
    if (!last) return;
    const text = clips.map(clip => clip.text).join('\n');
    active.current = null;
    setStatus(''); setError('');
    onText({ text, original: attempt.original, notice: attempt.notice, source: last.source,
      sourceOffset: text.length - last.text.length, send });
  }

  function capture(original, kept) {
    const attempt = { segments: new Map(), original, kept, notice: '', status: 'opening' };
    const earlier = kept.map((clip, i) => ({ segment: i - kept.length, text: clip.text, final: true }));
    active.current = attempt;
    setElapsed(0); setStatus('opening'); setError(''); setParts(earlier); setLevels([]);
    attempt.stream = createVoiceStream({
      owner,
      onStatus(next) {
        if (active.current !== attempt) return;
        attempt.status = next;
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
        if (!message && finishedClips(attempt).length) return accept(attempt, true);
        attempt.notice ||= '没有识别到语音。请再说一次，或用键盘输入。';
        attempt.status = 'error';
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
    if (attempt.notice) accept(attempt, false);
    else if (attempt.status === 'opening') cancel();
    else {
      onSendGesture?.();
      void attempt.stream.finish();
    }
  }
  function retry() {
    const attempt = active.current;
    if (attempt?.notice && !disabled) capture(attempt.original, finishedClips(attempt));
  }

  function release(event, interrupted = false) {
    const gesture = press.current;
    if (gesture?.id !== event.pointerId) return;
    clearTimeout(gesture.timer);
    press.current = null;
    if (!gesture.held) return;
    ignoreClick.current = true;
    setHolding(false);
    setCancelArmed(false);
    if (interrupted || gesture.y - event.clientY >= cancelDistance) cancel();
    else if (active.current?.status !== 'error') finish();
  }

  const fieldEvents = {
    onPointerDown(event) {
      if (disabled || active.current || press.current || event.button !== 0 || !event.isPrimary) return;
      ignoreClick.current = false;
      const target = event.currentTarget;
      event.preventDefault();
      target.setPointerCapture(event.pointerId);
      const gesture = { id: event.pointerId, type: event.pointerType, x: event.clientX, y: event.clientY, held: false };
      press.current = gesture;
      gesture.timer = setTimeout(() => {
        if (press.current !== gesture || document.hidden) return;
        gesture.held = true;
        target.blur();
        setHolding(true);
        start();
      }, holdDelay);
    },
    onPointerMove(event) {
      const gesture = press.current;
      if (gesture?.id !== event.pointerId) return;
      if (gesture.held) setCancelArmed(gesture.y - event.clientY >= cancelDistance);
      else if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > moveTolerance) {
        clearTimeout(gesture.timer);
        ignoreClick.current = true;
      }
    },
    onPointerUp: release,
    onPointerCancel: event => release(event, true),
    onLostPointerCapture: event => release(event, true),
    onContextMenu(event) {
      if (press.current?.type === 'touch' || event.nativeEvent.pointerType === 'touch') event.preventDefault();
    },
    onClick(event) {
      if (ignoreClick.current) { event.preventDefault(); return; }
      event.currentTarget.focus();
    },
  };
  return { start, fieldEvents,
    panel: status && { status, elapsed, parts, levels, error, hasFinal, cancel, finish, retry, holding, cancelArmed } };
}
