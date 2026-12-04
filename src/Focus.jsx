import { calendarText } from './calendar-labels';
import { useEffect, useRef, useState } from 'react';
import ChoiceSelect from './ChoiceSelect';
import { Button } from './kit';
import { Icon } from './icons';
import './focus-entry.css';

let sound;
export function enableFocusAlarmSound() {
  try {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    sound ??= new Audio();
    void sound.resume().catch(() => {});
  } catch {}
}
function ring() {
  if (sound?.state !== 'running') return;
  for (const [delay, pitch] of [
    [0, 660],
    [0.25, 880],
  ]) {
    const tone = sound.createOscillator(),
      gain = sound.createGain();
    const at = sound.currentTime + delay;
    tone.frequency.value = pitch;
    gain.gain.setValueAtTime(0.001, at);
    gain.gain.exponentialRampToValueAtTime(0.12, at + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.22);
    tone.connect(gain).connect(sound.destination);
    tone.start(at);
    tone.stop(at + 0.23);
  }
}
const remaining = (focus) =>
  Math.max(
    0,
    focus.active.endsAt - focus.serverNow - (Date.now() - focus.receivedAt),
  );

export function FocusAlarm({ focus, reload, notify }) {
  const observed = useRef(null);
  useEffect(() => {
    if (!focus) {
      observed.current = null;
      return;
    }
    if (focus.latest?.completed && focus.latest.id === observed.current) {
      ring();
      notify('专注时间到，休息一下吧。');
    }
    observed.current = focus.active?.id ?? null;
    if (!focus.active) return;
    let active = true, reading = false, retryDelay = 1000, timer;
    const check = () => {
      clearTimeout(timer);
      const left = remaining(focus);
      if (left > 0) {
        timer = setTimeout(check, left + 20);
        return;
      }
      if (reading || navigator.onLine === false) return;
      reading = true;
      reload().catch(() => {}).finally(() => {
        reading = false;
        // Stop when the completed session reaches the UI, including after a lost or superseded read.
        if (!active) return;
        timer = setTimeout(check, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30000);
      });
    };
    timer = setTimeout(check, remaining(focus) + 20);
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener('online', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [focus, reload, notify]);
  return null;
}

export function durationText(ms) {
  const seconds = Math.floor(ms / 1000);
  if (seconds === 0) return ms > 0 ? '不足 1 秒' : '0 秒';
  if (seconds < 60) return seconds + ' 秒';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + ' 分钟';
  const rest = minutes % 60;
  return (
    Math.floor(minutes / 60) + ' 小时' + (rest ? ' ' + rest + ' 分钟' : '')
  );
}

export function FocusCountdown({ focus }) {
  const [seconds, tick] = useState(() => Math.ceil(remaining(focus) / 1000));
  useEffect(() => {
    const update = () => tick(Math.ceil(remaining(focus) / 1000));
    update();
    const timer = setInterval(update, 250);
    return () => clearInterval(timer);
  }, [focus]);
  return <strong role="timer" aria-label="剩余专注时间" aria-live="off">
    {String(Math.floor(seconds / 60)).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}
  </strong>;
}

export function PinnedFocus({ focus, go }) {
  if (!focus?.active) return null;
  const Tag = go ? 'a' : 'section';
  const linkProps = go && {
    id: 'home-focus-link', href: '#focus',
    onClick(event) {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      go('focus', { originId: event.currentTarget.id });
    },
  };
  return <Tag {...linkProps} className="pinned-focus" aria-label={go ? '打开专注闹钟：' + focus.active.title : '进行中的专注'}>
    <Icon name="clock" size={20} />
    <span className="pinned-focus-copy">
      <span className="pinned-focus-status">专注中</span>
      <strong className="pinned-focus-title" title={focus.active.title}>{focus.active.title}</strong>
    </span>
    <FocusCountdown focus={focus} />
  </Tag>;
}

export function FocusTimer({ focus, session, login, command, timezone }) {
  const [title, setTitle] = useState('');
  const [length, setLength] = useState('25');
  const [customMinutes, setCustomMinutes] = useState('');
  const [busy, setBusy] = useState(false);
  const active = focus?.active;
  async function submit(event) {
    event.preventDefault();
    if (!session) return login();
    if (busy) return;
    setBusy(true);
    try {
      if (active) {
        await command(
          'personal/focus.stop',
          { id: active.id },
          '本次专注已归档',
        );
      } else {
        enableFocusAlarmSound();
        await command(
          'personal/focus.start',
          {
            title: title.trim(),
            minutes: Number(length === 'custom' ? customMinutes : length),
          },
          '专注已开始',
        );
      }
    } finally {
      setBusy(false);
    }
  }
  const recent = focus?.recent || [];
  const date = new Intl.DateTimeFormat('zh-CN', {
    timeZone: timezone,
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  return (
    <section className="focus-timer focus-entry" aria-label="专注记录">
      <div className="section-line">
        <strong className="focus-total">累计 {durationText(focus?.totalMs || 0)}</strong>
        {active && <span>进行中</span>}
      </div>
      <form onSubmit={submit}>
        {active ? (
          <>
            <h3 className="focus-current-title">{active.title}</h3>
            {active.goalTitle && (
              <p className="focus-goal-name">关联主线 · {active.goalTitle}</p>
            )}
            <div className="focus-controls">
              <div>
                <small>剩余时间</small>
                <FocusCountdown focus={focus} />
              </div>
              <Button type="submit" disabled={busy}>
                提前结束并保存
              </Button>
            </div>
            <small>到点自动归档，提前结束按实际时长累计。</small>
          </>
        ) : (
          <>
            <label className="focus-field">
              <span>这次想做什么？</span>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如，阅读《毛选》"
                maxLength={120}
                required
                disabled={busy}
              />
            </label>
            <div className="focus-start-controls">
              <label className="focus-field">
                <span>计划时长</span>
                <ChoiceSelect
                  aria-label="计划时长"
                  value={length}
                  onChange={(e) => setLength(e.target.value)}
                  disabled={busy}
                >
                  {[15, 25, 50].map((n) => (
                    <option key={n} value={n}>
                      {n} 分钟
                    </option>
                  ))}
                  <option value="custom">自定时长</option>
                </ChoiceSelect>
              </label>
              {length === 'custom' && (
                <label className="focus-field">
                  <span>分钟数</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={1440}
                    step={1}
                    value={customMinutes}
                    onChange={(e) => setCustomMinutes(e.target.value)}
                    required
                    disabled={busy}
                  />
                </label>
              )}
              <Button
                type="submit"
                kind="primary"
                disabled={busy || (!!session && !focus)}
              >
                开始专注
              </Button>
            </div>
          </>
        )}
      </form>
      {recent.length > 0 && (
        <details className="focus-records">
          <summary>
            最近投入<span>{recent.length} 次</span>
          </summary>
          <ol>
            {recent.map((row) => (
              <li key={row.id}>
                <div>
                  <strong>{row.title}</strong>
                  <span>{durationText(row.durationMs)}</span>
                </div>
                <div>
                  <time dateTime={new Date(row.endedAt).toISOString()}>
                    {calendarText(date.format(row.endedAt))}
                  </time>
                  <small>此事项累计 {durationText(row.titleTotalMs)}</small>
                </div>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
