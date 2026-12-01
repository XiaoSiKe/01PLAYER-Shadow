import { useEffect, useRef, useState } from 'react';
import { day, playerPath, request } from './api';
import { Icon } from './icons';
import TaskAgenda, { TaskRow } from './TaskAgenda';
import { Collapse, FlipList } from './TaskMotion';
import TaskSearch from './TaskSearch';
import { fmt } from './kit';
import { taskViews } from './navigation';
import { SwipeHint } from './TaskSwipeRow';
import './tasks.css';
import './task-agenda.css';

const headings = { today: '今天待做', overdue: '逾期', todayDone: '今日到期已完成', upcoming: '之后', undated: '未定日期', completed: '已完成', deleted: '回收站' };

function readGroups(view, goalId, signal, group, cursor) {
  const params = new URLSearchParams({ view });
  if (goalId) params.set('goalId', goalId);
  if (group) params.set('group', group);
  if (cursor) params.set('cursor', cursor);
  return request(playerPath + 'tasks?' + params, undefined, undefined, { signal });
}

function appendGroup(first, next) {
  const seen = new Set(first.items.map(row => row.id));
  return { ...next, items: [...first.items, ...next.items.filter(row => !seen.has(row.id))] };
}

function DeletedTaskRow({ row, changeTaskTrash, reload, timezone }) {
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  async function restore() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const restored = await changeTaskTrash(row, false);
      if (!restored) reload();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return <li className="task-list-row task-trash-row" data-flip-key={row.id}>
    <div><strong>{row.title}</strong><small>{row.dueLabel} · {fmt(row.deletedAt, timezone)} 删除</small></div>
    <button type="button" disabled={busy} aria-label={'还原' + row.title} onClick={restore}>{busy ? '正在还原…' : '还原'}</button>
  </li>;
}

function Groups({ view, goalId, target, open, changeTaskStatus, changeTaskTrash, taskRevision, summary }) {
  const [groups, setGroups] = useState(null);
  const [error, setError] = useState('');
  const [retry, refresh] = useState(0);
  const [refreshing, setRefreshing] = useState(true);
  const [pendingGroup, setPendingGroup] = useState('');
  const [expanded, setExpanded] = useState(false);
  const more = useRef(null);
  const pagesShown = useRef({});
  const positioned = useRef(null);

  useEffect(() => {
    let lastDay = day(summary?.timezone);
    const updateDate = () => {
      const currentDay = day(summary?.timezone);
      if (!document.hidden && currentDay !== lastDay) {
        lastDay = currentDay;
        refresh(n => n + 1);
      }
    };
    const disconnected = () => setError('暂时无法读取待办');
    const reconnected = () => refresh(n => n + 1);
    const timer = setInterval(updateDate, 15000);
    document.addEventListener('visibilitychange', updateDate);
    window.addEventListener('offline', disconnected);
    window.addEventListener('online', reconnected);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', updateDate);
      window.removeEventListener('offline', disconnected);
      window.removeEventListener('online', reconnected);
    };
  }, [summary?.timezone]);

  useEffect(() => {
    positioned.current = null;
  }, [target]);
  useEffect(() => {
    if (groups && target && positioned.current !== target) {
      const heading = document.getElementById('task-group-' + target);
      if (heading) {
        heading.focus({ preventScroll: true });
        heading.scrollIntoView({ block: 'start' });
        positioned.current = target;
      }
    }
  }, [groups, target]);

  useEffect(() => {
    const controller = new AbortController();
    more.current = null;
    setRefreshing(true);
    setPendingGroup('');
    setError('');
    async function load() {
      const result = await readGroups(view, goalId, controller.signal);
      // Preserve the loaded depth when a save or foreground refresh re-reads this view.
      const next = await Promise.all(result.groups.map(async group => {
        const depth = pagesShown.current[group.key] || 0;
        let page = group;
        for (let n = group.key === 'todayDone' ? 0 : 1; n < depth && page.count > page.items.length; n++) {
          if (n && !page.nextCursor) break;
          const batch = await readGroups(view, goalId, controller.signal, group.key, page.nextCursor);
          page = appendGroup(page, batch.groups[0]);
        }
        return page;
      }));
      if (!controller.signal.aborted) setGroups(next);
    }
    load().catch(e => {
      if (!controller.signal.aborted && !e.sessionChanged) setError('暂时无法读取待办');
    }).finally(() => { if (!controller.signal.aborted) setRefreshing(false); });
    return () => { controller.abort(); more.current?.abort(); };
  }, [view, goalId, summary, retry, taskRevision]);

  async function loadGroup(group) {
    if (more.current || refreshing) return;
    const controller = new AbortController();
    more.current = controller;
    setError('');
    setPendingGroup(group.key);
    try {
      const result = await readGroups(view, goalId, controller.signal, group.key, group.nextCursor);
      if (controller.signal.aborted) return;
      pagesShown.current[group.key] = (pagesShown.current[group.key] ?? (group.key === 'todayDone' ? 0 : 1)) + 1;
      setGroups(current => current.map(part => part.key === group.key ? appendGroup(part, result.groups[0]) : part));
    } catch (e) {
      if (controller.signal.aborted || e.sessionChanged) return;
      if (e.status === 409) refresh(n => n + 1);
      else setError('暂时无法读取待办');
    } finally {
      if (more.current === controller) {
        more.current = null;
        setPendingGroup('');
      }
    }
  }

  return <FlipList className="task-groups">
    {error && <div className="task-feedback" role="alert" data-flip-key="feedback">{error}{groups && ' · 暂未更新'}
      <button type="button" onClick={() => refresh(n => n + 1)}>重试</button></div>}
    {!groups && !error && <p className="hint" role="status">正在读取待办…</p>}
    {groups?.map(group => {
      const collapsible = group.key === 'todayDone';
      const id = 'task-group-' + group.key;
      const rows = <>
        {group.count === 0 && <p className="task-empty" data-flip-key={'empty:' + group.key}>{group.key === 'today' ? '今天没有待做事项。' : group.key === 'deleted' ? '回收站为空。' : '暂无待办。'}</p>}
        <ul className="task-rows">{group.items.map(row => group.key === 'deleted'
          ? <DeletedTaskRow key={row.id} row={row} changeTaskTrash={changeTaskTrash} timezone={summary?.timezone} reload={() => refresh(n => n + 1)} />
          : <TaskRow key={row.id} row={row} open={open} changeTaskStatus={changeTaskStatus} groupId={id} />)}</ul>
        {pendingGroup === group.key && <p className="hint" role="status" data-flip-key={'loading:' + group.key}>正在读取…</p>}
        {(group.nextCursor || (group.count > 0 && !group.items.length && collapsible && pendingGroup !== group.key)) &&
          <button type="button" className="task-more" data-flip-key={'more:' + group.key} disabled={refreshing || !!pendingGroup} onClick={() => loadGroup(group)}>继续加载{headings[group.key]}待办</button>}
      </>;
      return <section className="task-group" aria-labelledby={id} key={group.key}>
        <div className="task-group-heading" data-flip-key={'heading:' + group.key}>
          <h2 id={id} tabIndex={-1}>{headings[group.key]} <span>{group.count} 件</span></h2>
          {group.key !== 'deleted' && group.items.some(row => row.canComplete) && <SwipeHint>完成</SwipeHint>}
          {collapsible && group.count > 0 && <button type="button" disabled={refreshing || !!pendingGroup} aria-expanded={expanded} aria-controls={id + '-rows'}
            onClick={() => {
              setExpanded(!expanded);
              if (!expanded && !group.items.length) void loadGroup(group);
            }}>{expanded ? '收起' : '展开'} <Icon name="down" size={14} /></button>}
        </div>
        {collapsible ? <Collapse open={expanded} id={id + '-rows'}>{rows}</Collapse> : <div id={id + '-rows'}>{rows}</div>}
      </section>;
    })}
  </FlipList>;
}

export default function TaskList({ s, session, login, open, go, taskRoute, taskRevision, changeTaskStatus, changeTaskTrash, sessionCheck, onDayBack }) {
  const { view, goalId, group, date } = taskRoute;
  const goal = s.domains?.goals?.find(r => r.id === goalId);
  const loggedIn = !!session?.id;
  const initial = ['today', 'timeline'].includes(view) ? { dueDate: date || day(s.player?.timezone) } : {};
  return <div className={'page-body task-page' + (view === 'timeline' ? ' task-agenda-page' : '')}>
    <div className="task-page-heading"><h1 className="page-title">待办</h1>
      <button className="task-create" type="button" aria-label="新建待办" disabled={sessionCheck === 'checking' || (loggedIn && !s.player)} onClick={() => loggedIn
        ? open('task', { ...initial, ...(goalId && { goalId }) }) : login()}><Icon name="plus" size={17} /> 新建</button></div>
    <nav className="task-views" aria-label="待办视图">{Object.entries(taskViews).map(([key, title]) =>
      <button key={key} type="button" aria-label={key === 'search' ? '搜索待办' : undefined} aria-current={view === key ? 'page' : undefined}
        onClick={() => go('tasks', { replace: true, taskView: key, goalId })}>{title}</button>)}</nav>
    {goalId && <div className="task-filter">主线 · {goal?.title || '已选主线'}
      <button type="button" onClick={() => go('tasks', { replace: true, taskView: view, taskDate: date })}>清除筛选</button></div>}
    {loggedIn && view === 'timeline' ? <TaskAgenda key={JSON.stringify([session.id, goalId])} state={s}
      goalId={goalId} date={date} go={go} onDayBack={onDayBack} taskRevision={taskRevision}
      open={open} changeTaskStatus={changeTaskStatus} />
      : loggedIn && view === 'search' ? <TaskSearch key={session.id} goalId={goalId} open={open} changeTaskStatus={changeTaskStatus}
        taskRevision={taskRevision} summary={s.taskSummary} />
      : loggedIn ? <Groups key={JSON.stringify([session.id,view,goalId])} view={view} goalId={goalId} target={group}
      open={open} changeTaskStatus={changeTaskStatus} changeTaskTrash={changeTaskTrash} taskRevision={taskRevision} summary={s.taskSummary} />
      : sessionCheck === 'checking' ? <p role="status">正在读取待办…</p>
        : sessionCheck === 'unavailable' ? <div className="task-feedback" role="alert">暂时无法读取待办<button type="button" onClick={login}>重试</button></div>
        : <button type="button" className="task-signin" onClick={login}>登录后查看待办</button>}
  </div>;
}
