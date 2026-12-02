import { useEffect, useRef, useState } from 'react';
import { newKey, playerPath, request } from './api';
import { PixelIcon } from './PixelIcon';
import './player-events.css';

function seenInTab(owner) {
  try {
    const ids = JSON.parse(sessionStorage.getItem('01player-notices-' + owner));
    return new Set(Array.isArray(ids) ? ids.slice(-48) : []);
  } catch {
    return new Set();
  }
}

// The server owns draws, eligibility and delivery leases. Browser input only
// chooses a quiet moment to ask. A retry reuses the original pulse key and body.
const editable =
  'input:not([type=button]):not([type=submit]), textarea, select, [role=combobox], [role=listbox], [contenteditable=true]';
function isEditing(element) {
  return !!element?.closest?.(editable);
}
function canDraw(usage, now) {
  return (
    usage.count >= 3 &&
    now - usage.start >= 30000 &&
    now - usage.last < 90000 &&
    now - usage.lastDraw >= 180000
  );
}

export function PlayerEvents({ owner, health, fundsVersion, timezone, blocked, go }) {
  const [notice, setNotice] = useState(null);
  const [answered, setAnswered] = useState(false);
  const [editing, setEditing] = useState(() =>
    isEditing(document.activeElement),
  );
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(() => !document.hidden);
  const [wake, setWake] = useState(0);
  const mounted = useRef(false);
  const seen = useRef(null);
  const pending = useRef(null);
  const inFlight = useRef(false);
  const again = useRef(false);
  const usage = useRef({
    start: Date.now(),
    last: 0,
    lastCounted: 0,
    count: 0,
    lastDraw: 0,
  });
  const ackQueue = useRef(new Map());

  useEffect(() => {
    mounted.current = true;
    seen.current = seenInTab(owner);
    function input() {
      const now = Date.now();
      if (now - usage.current.lastCounted >= 1000) {
        usage.current.count++;
        usage.current.lastCounted = now;
      }
      usage.current.last = now;
    }
    function visibility() {
      setVisible(!document.hidden);
      usage.current.start = Date.now();
      usage.current.count = 0;
    }
    const wakeUp = () => setWake((n) => n + 1);
    const timer = setInterval(() => {
      const now = Date.now();
      const u = usage.current;
      if (!document.hidden && canDraw(u, now)) wakeUp();
    }, 30000);
    const focusIn = (e) => setEditing(isEditing(e.target));
    const focusOut = (e) => setEditing(isEditing(e.relatedTarget));
    document.addEventListener('focusin', focusIn);
    document.addEventListener('focusout', focusOut);
    document.addEventListener('pointerdown', input, { passive: true });
    document.addEventListener('keydown', input);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('online', wakeUp);
    return () => {
      mounted.current = false;
      clearInterval(timer);
      document.removeEventListener('focusin', focusIn);
      document.removeEventListener('focusout', focusOut);
      document.removeEventListener('pointerdown', input);
      document.removeEventListener('keydown', input);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('online', wakeUp);
    };
  }, [owner]);

  async function acknowledge(id) {
    const queue = ackQueue.current;
    const attempt = queue.get(id) || { key: newKey(), sending: false };
    if (attempt.sending || !mounted.current) return;
    queue.set(id, attempt);
    attempt.sending = true;
    try {
      await request(playerPath + 'rewards/ack', { id }, attempt.key);
      queue.delete(id);
    } catch {
      // Retain the exact key until the next online, focus or interaction check.
    } finally {
      attempt.sending = false;
    }
  }

  useEffect(() => {
    if (blocked || editing || notice || !visible) return;
    const timer = setTimeout(async () => {
      if (document.hidden || document.querySelector('dialog[open]')) return;
      if (inFlight.current) {
        again.current = true;
        return;
      }
      inFlight.current = true;
      const now = Date.now();
      const u = usage.current;
      const interactive = canDraw(u, now);
      pending.current ??= { key: newKey(), interactive };
      const attempt = pending.current;
      if (attempt.interactive) {
        u.lastDraw = now;
        u.count = 0;
      }
      try {
        for (const id of ackQueue.current.keys()) await acknowledge(id);
        if (!mounted.current) return;
        const result = await request(
          playerPath + 'rewards/pulse',
          { interactive: attempt.interactive },
          attempt.key,
        );
        pending.current = null;
        if (!mounted.current || !result.notice) return;
        const item = result.notice;
        if (seen.current.has(item.id)) {
          await acknowledge(item.id);
          return;
        }
        if (item.kind !== 'event' && item.kind !== 'chapter') return;
        setAnswered(false);
        setPaused(false);
        setNotice(item);
      } catch (error) {
        if (error.status && error.status < 500) pending.current = null;
      } finally {
        inFlight.current = false;
        if (again.current && mounted.current) {
          again.current = false;
          setWake((n) => n + 1);
        }
      }
    }, 450);
    return () => clearTimeout(timer);
  }, [health?.value, health?.at, fundsVersion, timezone, blocked, editing, visible, notice, wake]);

  const shown = !!notice && visible && !blocked && !editing;
  useEffect(() => {
    if (!shown || seen.current.has(notice.id)) return;
    seen.current.add(notice.id);
    try {
      sessionStorage.setItem(
        '01player-notices-' + owner,
        JSON.stringify([...seen.current].slice(-48)),
      );
    } catch {}
    acknowledge(notice.id);
  }, [shown, notice, owner]);

  useEffect(() => {
    if (!shown || paused) return;
    const timer = setTimeout(
      () => setNotice(null),
      notice.kind === 'event' ? 9000 : 14000,
    );
    return () => clearTimeout(timer);
  }, [shown, paused, notice, answered]);

  if (!shown) return null;
  const chapter = notice.kind === 'chapter';
  const label = chapter ? '状态事件' : '偶遇';
  return (
    <aside
      className="reward-popup"
      data-kind={notice.kind}
      aria-label={label}
      onFocus={() => setPaused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setPaused(false);
      }}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') setPaused(true);
      }}
      onPointerLeave={(e) => {
        if (
          e.pointerType === 'mouse' &&
          !e.currentTarget.contains(document.activeElement)
        )
          setPaused(false);
      }}
    >
      <span className="reward-popup-icon">
        <PixelIcon name={notice.icon} size={40} />
      </span>
      <div
        className="reward-popup-copy"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        <small className="reward-eyebrow">
          {chapter ? notice.eyebrow : label}
        </small>
        <strong>{notice.title}</strong>
        <p>{answered ? notice.outcome : (notice.description ?? notice.message)}</p>
        {chapter && <small className="reward-basis">{notice.basis}</small>}
      </div>
      <button
        type="button"
        className="reward-dismiss"
        aria-label="收起提示"
        onClick={() => setNotice(null)}
      >
        ×
      </button>
      {chapter && <div className="reward-popup-actions"><button className="community-text-button" type="button"
        onClick={() => { setNotice(null); go('health'); }}>查看我的记录</button></div>}
      {notice.actionLabel && (
        <div className="reward-popup-actions">
          <button
            className="community-text-button"
            type="button"
            onClick={() => (answered ? setNotice(null) : setAnswered(true))}
          >
            {answered ? '收起' : notice.actionLabel}
          </button>
        </div>
      )}
    </aside>
  );
}
