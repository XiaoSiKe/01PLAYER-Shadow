import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { newKey, playerPath, request } from './api';
import { PixelIcon } from './PixelIcon';
import { HomeNoticeRow } from './TodaySignals';
import { Icon } from './icons';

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

export function PlayerEvents({ owner, health, fundsVersion, timezone, blocked, go, achievements, noticeHost, reload }) {
  const [notice, setNotice] = useState(null);
  const [achievementIndex, setAchievementIndex] = useState(0);
  const [answered, setAnswered] = useState(false);
  const [editing, setEditing] = useState(() =>
    isEditing(document.activeElement),
  );
  const [visible, setVisible] = useState(() => !document.hidden);
  const [wake, setWake] = useState(0);
  const restoreNoticeFocus = useRef(null);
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

  const hostElement = noticeHost?.element;
  const hasHost = hostElement?.isConnected && hostElement.dataset.owner === owner;
  useEffect(() => {
    if (!hasHost || blocked || editing || notice || !visible) return;
    const timer = setTimeout(async () => {
      if (!hostElement.isConnected || document.hidden || document.querySelector('dialog[open]')) return;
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
        if (!['achievement', 'event', 'chapter'].includes(item.kind)) return;
        setAchievementIndex(0);
        setAnswered(false);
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
  }, [health?.value, health?.at, fundsVersion, achievements, hostElement, hasHost, timezone, blocked, editing, visible, notice, wake]);

  const shown = !!notice && hasHost && visible && !blocked && !editing;
  useEffect(() => {
    if (!shown || !hostElement.isConnected || seen.current.has(notice.id)) return;
    seen.current.add(notice.id);
    try {
      sessionStorage.setItem(
        '01player-notices-' + owner,
        JSON.stringify([...seen.current].slice(-48)),
      );
    } catch {}
    acknowledge(notice.id);
    if (notice.kind === 'achievement') reload?.().catch(() => {});
  }, [shown, hostElement, notice, owner, reload]);

  useLayoutEffect(() => {
    if (notice || !restoreNoticeFocus.current) return;
    restoreNoticeFocus.current();
    restoreNoticeFocus.current = null;
  }, [notice]);

  if (!shown) return null;
  function advance(event) {
    noticeHost.resetSelection();
    if (event.currentTarget === document.activeElement) restoreNoticeFocus.current = noticeHost.focusStandardRow;
    setNotice(null);
  }
  if (notice.kind === 'achievement') {
    const items = notice.items?.length ? notice.items : [notice];
    const item = items[achievementIndex];
    const next = event => {
      if (achievementIndex + 1 < items.length) setAchievementIndex(achievementIndex + 1);
      else advance(event);
    };
    return createPortal(<div data-notice-key={notice.id+'-'+achievementIndex} role="group" aria-label={item.hidden ? '获得隐藏成就' : '成就解锁'}>
      <HomeNoticeRow eyebrow={item.hidden ? '隐藏成就' : '成就解锁'} title={item.title} onNext={next}/>
    </div>, hostElement);
  }
  const chapter = notice.kind === 'chapter';
  const label = chapter ? '状态事件' : '偶遇';
  const action = chapter ? '查看我的记录' : !answered && notice.actionLabel;
  const title = <span className="home-event-title"><PixelIcon name={notice.icon} size={24}/><span>{notice.title}</span></span>;
  const detail = <>{answered ? notice.outcome : (notice.description ?? notice.message)}
    {chapter && notice.basis && <span className="home-event-basis">{notice.basis}</span>}</>;
  function activate() {
    if (chapter) {
      setNotice(null);
      go('health');
    } else setAnswered(true);
  }
  return createPortal(<div data-notice-key={notice.id} className="home-event" role="group" aria-label={label}>
    <HomeNoticeRow title={title} eyebrow={chapter ? notice.eyebrow : label} detail={detail}
      actionLabel={action} onActivate={action ? activate : advance} onNext={action ? undefined : advance}/>
    {action && <button className="home-event-next" type="button" aria-label="下一条提醒" title="下一条提醒" onClick={advance}>
      <Icon name="refresh" size={18}/>
    </button>}
  </div>, hostElement);
}
