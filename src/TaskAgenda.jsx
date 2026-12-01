import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { adjacentDay } from '../shared/calendar-week.js';
import { day, playerPath, request } from './api';
import { normalPriority, priorityLabels } from '../shared/task-priority.js';
import { Icon } from './icons';
import TaskSwipeRow, { SwipeHint } from './TaskSwipeRow';
import { FlipList } from './TaskMotion';
import { completionLabel, PracticeLink } from './TaskPractice';

const checkIcon = <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 12.5 4 4 8-9" /></svg>;

export function TaskRow({ row, open, changeTaskStatus, groupId, association }) {
  const [submitting, setSubmitting] = useState(false);
  const [acknowledged, setAcknowledged] = useState(null);
  const [failed, setFailed] = useState(false);
  const lock = useRef(false);
  const failure = useRef(0);
  const restore = Boolean(association && row.canRestore);
  const waitingForRead = !!acknowledged && acknowledged.updatedAt === row.updatedAt && acknowledged.status === row.status;
  const busy = submitting || waitingForRead;
  // Mirror the intended state at once. The row only leaves after the server read confirms it.
  const checked = row.status === 'done' ? !(restore && busy) : busy;
  useEffect(() => () => clearTimeout(failure.current), []);
  async function finish(event) {
    if (lock.current || waitingForRead) return;
    const origin = event.currentTarget;
    lock.current = true;
    clearTimeout(failure.current);
    setFailed(false);
    setSubmitting(true);
    try {
      if (await changeTaskStatus(row, restore ? 'open' : 'done')) {
        setAcknowledged({ updatedAt: row.updatedAt, status: row.status });
        requestAnimationFrame(() => {
          if ((!origin.isConnected || origin.closest('[inert]')) && document.activeElement === document.body)
            document.getElementById(groupId)?.focus({ preventScroll: true });
        });
      } else {
        setFailed(true);
        failure.current = setTimeout(() => setFailed(false), 450);
      }
    } finally {
      lock.current = false;
      setSubmitting(false);
    }
  }
  const priority = row.priority != null && row.priority !== normalPriority && priorityLabels[row.priority];
  const meta = [priority && <span className="task-priority" data-priority={row.priority}>{priority}优先级</span>,
    row.dueLabel, completionLabel(row)].filter(Boolean);
  const status = submitting ? '正在提交…' : waitingForRead ? '已提交，正在核对…' : '';
  return <TaskSwipeRow action={restore ? '恢复' : row.canComplete ? '完成' : null} id={'task-list-item-' + row.id} className={'task-list-row' + (row.status === 'done' ? ' is-done' : '')}
    style={association && { '--agenda-accent': association.color }} aria-busy={busy} data-flip-key={row.id}
    data-checked={checked || undefined} data-state={submitting ? 'pending' : waitingForRead ? 'saved' : undefined}
    data-failed={failed || undefined}>
    {row.canComplete || restore ? <button type="button" className="task-mark" aria-label={(restore ? '恢复' : '完成') + row.title}
      aria-disabled={busy || undefined} data-swipe-action onClick={finish}><span className="task-check" aria-hidden="true">{checkIcon}</span></button>
      : <span className="task-done-mark" aria-hidden="true"><span className="task-check">{checkIcon}</span></span>}
    <div className="task-row-content">
      <button type="button" className="task-open" disabled={submitting} onClick={() => open('task', row)}>
        <span className="task-row-text"><strong className="task-title"><span>{row.title}</span></strong>
          <small className="task-meta">{meta.map((part, index) => <React.Fragment key={index}>{index > 0 && ' · '}{part}</React.Fragment>)}</small>
          {association?.label && <small className="task-association">{association.label}</small>}
          {status && <span className="task-sr"> · {status}</span>}</span>
        <Icon name="chevron" size={15} />
      </button>
      {row.practiceId && !row.canRestore && row.status === 'done' && <PracticeLink task={row} open={open} />}
    </div>
  </TaskSwipeRow>;
}

const mobileScreen = '(max-width: 759px)';
const months = ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];
const weekday = date => '星期' + '日一二三四五六'[new Date(date).getUTCDay()];
const month = date => months[Number(date.slice(5, 7)) - 1];
const fullDate = date => Number(date.slice(5, 7)) + ' 月 ' + Number(date.slice(8)) + ' 日';
const dayId = date => 'agenda-day-' + date;

const links = [
  { field: 'course', rows: 'courses', label: '课程', color: '#2457a5' },
  { field: 'goal', rows: 'goals', label: '主线', color: '#008869' },
  { field: 'practice', rows: 'practices', label: '练习', color: '#8957ca' },
  { field: 'project', label: '社区项目', color: '#696768' },
];

function associationFor(task, domains) {
  for (const link of links) {
    const id = task[link.field + 'Id'];
    if (id) {
      const title = task[link.field + 'Title'] || domains?.[link.rows]?.find(item => item.id === id)?.title;
      return { color: link.color, label: title ? link.label + ' · ' + title : link.label };
    }
  }
  return { color: task.status === 'done' ? '#696768' : '#164d9e', label: '' };
}

function read(url, signal, cursor) {
  const pageUrl = cursor ? url + '&' + new URLSearchParams({ cursor }) : url;
  return request(pageUrl, undefined, undefined, { signal });
}

// Kept only while this account and goal are mounted. Revisit a read immediately,
// then reconcile it with the server, including any previously expanded pages.
export function useTaskListQuery(url, version) {
  const cache = useRef(new Map());
  const active = useRef(null);
  const lastUrl = useRef(null);
  const [status, setStatus] = useState(null);
  const [retry, setRetry] = useState(0);
  const entry = cache.current.get(url);
  const data = entry && (entry.version === version || lastUrl.current === url) ? entry.data : null;
  const current = status?.url === url && status?.version === version && status?.retry === retry;

  function remember(result, pages) {
    const entries = cache.current;
    entries.delete(url);
    entries.set(url, { data: result, pages, version, readAt: Date.now() });
    if (entries.size > 8) entries.delete(entries.keys().next().value);
  }

  useEffect(() => {
    // Retain the active screen during a refresh. Other snapshots from before
    // a write, reconnect, or new day cannot count as a current read.
    for (const [key, saved] of cache.current) {
      if (saved.version !== version && (key !== url || lastUrl.current !== url)) cache.current.delete(key);
    }
    lastUrl.current = url;
    if (!url) return;
    const controller = new AbortController();
    active.current = controller;
    const requestStatus = { url, version, retry };
    setStatus({ ...requestStatus, busy: true });
    async function reload() {
      let result = await read(url, controller.signal);
      const depth = cache.current.get(url)?.pages ?? 1;
      let pages = 1;
      while (pages < depth && result.nextCursor) {
        try {
          const next = await read(url, controller.signal, result.nextCursor);
          result = appendDayPage(result, next);
          pages++;
        } catch (e) {
          if (e.reason !== 'task_cursor_expired') throw e;
          result = await read(url, controller.signal);
          pages = 1;
          break;
        }
      }
      if (!controller.signal.aborted) remember(result, pages);
    }
    reload().then(() => {
      if (!controller.signal.aborted) setStatus({ ...requestStatus, busy: false });
    }, e => {
      if (!controller.signal.aborted && !e.sessionChanged)
        setStatus({ ...requestStatus, busy: false, error: '暂时无法读取待办' });
    }).finally(() => {
      if (active.current === controller) active.current = null;
    });
    return () => { active.current?.abort(); active.current = null; };
  }, [url, version, retry]);

  async function loadMore() {
    if (!data?.nextCursor || !current || status.busy || status.error || entry.version !== version || active.current) return;
    const controller = new AbortController();
    const requestStatus = { url, version, retry };
    active.current = controller;
    setStatus({ ...requestStatus, busy: true });
    try {
      const next = await read(url, controller.signal, data.nextCursor);
      if (!controller.signal.aborted) {
        remember(appendDayPage(data, next), entry.pages + 1);
        setStatus({ ...requestStatus, busy: false });
      }
    } catch (e) {
      if (controller.signal.aborted || e.sessionChanged) return;
      if (e.status === 409) {
        cache.current.set(url, { ...entry, pages: entry.pages + 1 });
        setRetry(n => n + 1);
      } else setStatus({ ...requestStatus, busy: false, error: '暂时无法读取待办' });
    } finally {
      if (active.current === controller) active.current = null;
    }
  }
  return { data, readAt: entry?.readAt, busy: !current || status.busy, error: current ? status.error : null,
    loadMore, retry: () => setRetry(n => n + 1) };
}

function appendDayPage(first, next) {
  const seen = new Set(first.items.map(task => task.id));
  const items = [...first.items, ...next.items];
  if (first.count !== next.count || next.items.some(task => seen.has(task.id)) || (!next.nextCursor && items.length !== next.count)) {
    // Another client may have moved a task across this cursor between reads.
    throw Object.assign(new Error('待办顺序已变化'), { status: 409, reason: 'task_cursor_expired' });
  }
  return { ...next, items };
}

export function ReadFeedback({ query }) {
  if (query.error) return <div className="task-feedback" role="alert">{query.error}{query.data && ' · 暂未更新'}
    <button type="button" onClick={query.retry}>重试</button></div>;
  if (!query.data) return <p className="hint" role="status">正在读取待办…</p>;
  return null;
}

function DateRow({ row, selected, today, domains, choose }) {
  return <li><button className="agenda-day" id={dayId(row.date)} type="button"
    aria-label={fullDate(row.date) + '，' + weekday(row.date) + '，' + row.count + ' 件待办'}
    aria-current={row.date === today ? 'date' : undefined} aria-pressed={selected === row.date}
    onClick={() => choose(row.date)}>
    <span className="agenda-date-cell"><span className="agenda-date-badge">
      <small>{weekday(row.date)}</small><strong>{Number(row.date.slice(8))}</strong>
    </span></span>
    <span className="agenda-day-entries">{row.items.map(task => {
      const association = associationFor(task, domains);
      return <span className={'agenda-preview' + (task.status === 'done' ? ' is-done' : '')} key={task.id}
        style={{ '--agenda-accent': association.color }}><strong>{task.title}</strong>
        <small>{completionLabel(task) || association.label || '待完成'}</small></span>;
    })}
      {row.count > row.items.length && <span className="agenda-overflow"><i aria-hidden="true">{'•'.repeat(Math.min(4, row.count - row.items.length))}</i> +{row.count - row.items.length} 更多</span>}
      {!row.count && <span className="agenda-date-empty">没有待办</span>}
    </span>
  </button></li>;
}

const dayLength = 86400000;
const firstWindow = '0000-01-01';
const lastWindow = '9999-12-25';

function windowStart(base, offset) {
  const stamp = Date.parse(base) + offset * dayLength;
  return new Date(Math.max(Date.parse(firstWindow), Math.min(stamp, Date.parse(lastWindow)))).toISOString().slice(0, 10);
}

function weekStartFor(date, today) {
  const weeks = Math.floor((Date.parse(date) - Date.parse(today)) / (7 * dayLength));
  return windowStart(today, weeks * 7);
}

export default function TaskAgenda({ state, goalId, date, go, onDayBack, taskRevision, open, changeTaskStatus }) {
  const zone = state.player?.timezone || state.taskSummary?.timezone;
  const today = day(zone);
  const [mobile, setMobile] = useState(() => matchMedia(mobileScreen).matches);
  const [refresh, setRefresh] = useState(0);
  const [browseStart, setBrowseStart] = useState(() => date ? weekStartFor(date, today) : null);
  const titleRef = useRef(null);
  const browsingDate = browseStart && (!date || (date >= browseStart && date <= adjacentDay(browseStart, 6)));
  const start = browsingDate ? browseStart : date ? weekStartFor(date, today) : today;
  const selected = date || start;
  const params = goalId ? { goalId } : {};
  const last = adjacentDay(start, 6);
  const crossesMonth = start.slice(0, 7) !== last.slice(0, 7);
  const monthTitle = crossesMonth ? Number(start.slice(5, 7)) + '–' + Number(last.slice(5, 7)) + ' 月' : month(start);
  const rail = start.slice(0, 4) === last.slice(0, 4) ? start.slice(0, 4) + '年　' + monthTitle :
    start.slice(0, 7).replace('-', '.') + '–' + last.slice(0, 7).replace('-', '.');
  const version = useMemo(() => ({}), [taskRevision, state.taskSummary, zone, refresh]);
  const timeline = useTaskListQuery(playerPath + 'tasks/timeline?' + new URLSearchParams({ start, ...params }), version);
  const showDetails = !mobile || Boolean(date);
  const preview = timeline.data?.days.find(row => row.date === selected);
  const completePreview = preview && preview.items.length === preview.count;
  // The server returns the same rows and ordering in both reads. Only ask for
  // a day when its preview is incomplete, or when the week could not be read.
  const needDay = showDetails && ((preview && !completePreview) || timeline.error);
  const dayQuery = useTaskListQuery(needDay ? playerPath + 'tasks/day?' + new URLSearchParams({ date: selected, ...params }) : null, version);
  const details = { ...dayQuery, data: dayQuery.data || preview };
  const loadingRemainder = showDetails && preview && !completePreview && !dayQuery.data && !dayQuery.error;
  const localToday = timeline.data?.today || details.data?.today || today;

  useEffect(() => {
    const screen = matchMedia(mobileScreen);
    const resize = () => setMobile(screen.matches);
    screen.addEventListener('change', resize);
    return () => screen.removeEventListener('change', resize);
  }, []);

  useEffect(() => {
    let lastDay = day(zone);
    const invalidate = () => setRefresh(n => n + 1);
    const updateDay = () => {
      const now = day(zone);
      if (!document.hidden && now !== lastDay) {
        lastDay = now;
        invalidate();
      }
    };
    const visible = () => { if (!document.hidden) { lastDay = day(zone); invalidate(); } };
    const timer = setInterval(updateDay, 15000);
    window.addEventListener('online', invalidate);
    window.addEventListener('offline', invalidate);
    document.addEventListener('visibilitychange', visible);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', invalidate);
      window.removeEventListener('offline', invalidate);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [zone]);

  useLayoutEffect(() => {
    if (mobile && date) {
      titleRef.current?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }, [mobile, date]);

  function openDate(next) {
    if (!timeline.busy && (timeline.error || Date.now() - timeline.readAt > 30_000)) timeline.retry();
    setBrowseStart(start);
    go('tasks', { goalId, taskDate: next, replace: !mobile, originId: dayId(next) });
  }
  function moveWindow(next) {
    setBrowseStart(next);
    if (date || !mobile) go('tasks', { goalId, taskDate: next, replace: true });
  }
  function returnToTimeline() {
    setBrowseStart(start);
    if (onDayBack) onDayBack();
    else go('tasks', { goalId, replace: true });
  }

  const title = selected === localToday ? '今天' : selected === adjacentDay(localToday, 1) ? '明天' :
    selected === adjacentDay(localToday, -1) ? '昨天' : weekday(selected);

  return <div className={'task-agenda' + (date ? ' is-detail' : '')}>
    <section className="agenda-timeline" aria-label="待办时间线">
      <div className="agenda-calendar-head">
        <div><h2>{monthTitle}</h2>
          <p>{start.replaceAll('-', '.')} 至 {(start.slice(0, 4) === last.slice(0, 4) ? last.slice(5) : last).replaceAll('-', '.')}</p></div>
        <div className="agenda-week-actions">
          <button type="button" aria-label="上七天" disabled={start === firstWindow} onClick={() => moveWindow(windowStart(start, -7))}><Icon name="back" size={16} /></button>
          <button type="button" onClick={() => moveWindow(today)}>回到今天</button>
          <button type="button" aria-label="下七天" disabled={start === lastWindow} onClick={() => moveWindow(windowStart(start, 7))}><Icon name="chevron" size={16} /></button>
        </div>
      </div>
      <ReadFeedback query={timeline} />
      {timeline.data && <div className="agenda-days">
        <span className="agenda-month-rail" aria-hidden="true">{rail}</span>
        <ul className="agenda-date-list">{timeline.data.days.map(row => <DateRow key={row.date} row={row} selected={selected}
          today={localToday} domains={state.domains} choose={openDate} />)}</ul>
      </div>}
    </section>
    {showDetails && <section className="agenda-detail task-group" aria-labelledby="agenda-detail-title">
      <div className="agenda-day-head"><h2 id="agenda-detail-title" ref={titleRef} tabIndex={-1}>{title}</h2>
        <p>{fullDate(selected)}，{weekday(selected)}</p>
        {details.data && <small>待办 · {details.data.count} 件{details.data.items.some(row => row.canComplete || row.canRestore) &&
          <SwipeHint prefix=" · ">完成或恢复</SwipeHint>}</small>}</div>
      <ReadFeedback query={details} />
      {details.data && <FlipList swapKey={selected} layerClassName="task-rows agenda-cards">
        {!details.data.count && <p className="task-empty" data-flip-key="empty">这天没有待办。</p>}
        <ul className="task-rows agenda-cards">{details.data.items.map(row => <TaskRow key={row.id}
          row={row} association={associationFor(row, state.domains)} open={open} changeTaskStatus={changeTaskStatus}
          groupId="agenda-detail-title" />)}</ul>
        {loadingRemainder && <p role="status" className="hint" data-flip-key="remainder">正在读取其余待办…</p>}
        {details.data.nextCursor && <button type="button" className="task-more" data-flip-key="more" disabled={details.busy || !!details.error} onClick={details.loadMore}>继续加载当天待办</button>}
      </FlipList>}
      <button type="button" className="agenda-back" onClick={returnToTimeline} aria-label="返回时间线">
        <Icon name="back" size={17} /><span>返回时间线</span></button>
    </section>}
  </div>;
}
