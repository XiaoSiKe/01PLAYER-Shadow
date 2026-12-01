import { useEffect, useRef, useState } from 'react';
import { SYSTEM_ACHIEVEMENTS, REWARD_TIERS } from '../shared/reward-catalog';
import { newKey, playerPath, request } from './api';
import { Icon } from './icons';
import { PixelIcon } from './PixelIcon';
import { Frame } from './OfficialUi';
import './rewards.css';

const filters = [
  ['all', '全部'],
  ['earned', '已解锁'],
  ['locked', '未解锁'],
];

export function AchievementBook({ achievements, timezone, entered }) {
  const [filter, setFilter] = useState('all');
  const byId = new Map((achievements || []).map((item) => [item.id, item]));
  const rows = SYSTEM_ACHIEVEMENTS.map((definition) => ({
    ...definition,
    progress: 0,
    unlocked: false,
    ...byId.get(definition.id),
  }));
  const earned = rows.filter((row) => row.unlocked).length;
  const hidden = (achievements || []).filter((item) => item.hidden && item.unlocked);
  const visible = rows.filter(
    (row) => filter === 'all' || (filter === 'earned') === row.unlocked,
  );
  const firstTier = visible[0]?.tier;
  return (
    <section className="reward-book" aria-label="成就图鉴">
      <Frame className="reward-overview">
        <div className="reward-summary">
          <PixelIcon name="trophy" size={44} />
          <div>
            <span>已解锁成就</span>
            <div className="reward-count">
              <strong>{earned}</strong> / {rows.length}
              {hidden.length > 0 && <small> · 隐藏 {hidden.length} 枚</small>}
            </div>
          </div>
          <progress
            className="reward-meter"
            aria-label="成就收集进度"
            value={earned}
            max={rows.length}
          />
        </div>
      </Frame>
      <div
        className="community-tabs reward-filters"
        role="group"
        aria-label="筛选成就"
      >
        {filters.map(([value, label]) => (
          <button
            type="button"
            key={value}
            aria-pressed={filter === value}
            onClick={() => setFilter(value)}
          >
            {label}
          </button>
        ))}
      </div>
      {entered && !hidden.length && filter !== 'locked' && (
        <div className="reward-chapter-entry">
          <PixelIcon name="flag" size={30} />
          <div><small>进行中的副本</small><h3>任务目标《存活》</h3>
          <p>下次有余力时，回来更新健康自评和生活费余量。</p></div>
        </div>
      )}
      {filter !== 'locked' && hidden.map((item) => (
        <div key={item.id} className="reward-chapter-entry" data-achievement={item.id}>
          <PixelIcon name={item.icon} size={38} />
          <div><small>隐藏成就 · 已解锁</small><h3>{item.title}</h3>
          <p>{item.message}</p><small>解锁于 <time dateTime={item.unlockedAt}>
            {new Intl.DateTimeFormat('zh-CN', { timeZone: timezone, dateStyle: 'medium' }).format(new Date(item.unlockedAt))}
          </time></small></div>
        </div>
      ))}
      {!visible.length && !(filter === 'earned' && hidden.length) && (
        <p className="empty">
          {filter === 'earned'
            ? '还没有解锁成就。点「全部」查看第一枚的条件。'
            : '全部成就都已解锁。'}
        </p>
      )}
      {REWARD_TIERS.map((label, index) => {
        const tier = index + 1;
        const tierRows = visible.filter((item) => item.tier === tier);
        if (!tierRows.length) return null;
        const all = rows.filter((item) => item.tier === tier);
        return (
          <details
            key={filter + '-' + tier}
            className="reward-tier"
            open={tier === firstTier}
          >
            <summary className="reward-tier-head">
              <strong>{label}</strong>
              <small>
                {all.filter((item) => item.unlocked).length} / {all.length}{' '}
                已解锁
              </small>
              <Icon name="down" size={16} />
            </summary>
            <div className="reward-list">
              {tierRows.map((item) => (
                <details
                  key={item.id}
                  className="reward-row"
                  data-unlocked={item.unlocked}
                  data-achievement={item.id}
                >
                  <summary>
                    <PixelIcon
                      name={item.icon}
                      size={30}
                      muted={!item.unlocked}
                    />
                    <span className="reward-copy">
                      <strong>{item.title}</strong>
                      <small>{item.condition}</small>
                    </span>
                    <span className="reward-state">
                      {item.unlocked
                        ? '已解锁'
                        : item.progress + '/' + item.threshold}
                    </span>
                    <Icon name="down" size={13} />
                  </summary>
                  <div className="reward-detail">
                    <p>{item.message}</p>
                    {item.unlockedAt && (
                      <small>
                        解锁于{' '}
                        <time dateTime={item.unlockedAt}>
                          {new Intl.DateTimeFormat('zh-CN', {
                            timeZone: timezone,
                            dateStyle: 'medium',
                          }).format(new Date(item.unlockedAt))}
                        </time>
                      </small>
                    )}
                  </div>
                </details>
              ))}
            </div>
          </details>
        );
      })}
    </section>
  );
}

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

export function RewardCenter({ owner, revision, blocked, go, reload }) {
  const [notice, setNotice] = useState(null);
  const [index, setIndex] = useState(0);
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
        setIndex(0);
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
  }, [revision, blocked, editing, visible, notice, wake]);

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
    if (notice.kind === 'achievement' || notice.kind === 'chapter') reload().catch(() => {});
  }, [shown, notice, owner, reload]);

  useEffect(() => {
    if (!shown || paused) return;
    const timer = setTimeout(
      () => setNotice(null),
      notice.kind === 'event' ? 9000 : 14000,
    );
    return () => clearTimeout(timer);
  }, [shown, paused, notice, index, answered]);

  if (!shown) return null;
  const cards = notice.items?.length ? notice.items : [notice];
  const card = cards[index];
  const achievement = notice.kind === 'achievement';
  const chapter = notice.kind === 'chapter';
  const label = chapter ? '状态事件' : achievement ? (card.hidden ? '获得隐藏成就' : '成就解锁') : '偶遇';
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
        <PixelIcon name={card.icon} size={40} />
      </span>
      <div
        className="reward-popup-copy"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        <small className="reward-eyebrow">
          {chapter ? card.eyebrow : label}
          {cards.length > 1 ? ' · ' + (index + 1) + ' / ' + cards.length : ''}
        </small>
        <strong>{card.title}</strong>
        <p>{answered ? card.outcome : (card.description ?? card.message)}</p>
        {chapter && <small className="reward-basis">{card.basis}</small>}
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
      {!achievement && card.actionLabel && (
        <div className="reward-popup-actions">
          <button
            className="community-text-button"
            type="button"
            onClick={() => (answered ? setNotice(null) : setAnswered(true))}
          >
            {answered ? '收起' : card.actionLabel}
          </button>
        </div>
      )}
      {achievement && (
        <div className="reward-popup-actions">
          <button
            className="community-text-button"
            type="button"
            onClick={() => {
              setNotice(null);
              go('badges');
            }}
          >
            查看成就
          </button>
          {index < cards.length - 1 && (
            <button
              className="community-text-button"
              type="button"
              onClick={() => setIndex(index + 1)}
            >
              下一枚 <Icon name="chevron" size={13} />
            </button>
          )}
        </div>
      )}
    </aside>
  );
}
