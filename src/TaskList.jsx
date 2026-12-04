import { useEffect, useRef, useState } from 'react';
import { day, playerPath, request } from './api';
import { PinnedFocus } from './Focus';
import PlanMenu from './PlanMenu';
import TaskRow from './TaskRow';
import TaskAgenda, { TimelineWeek, useTaskListQuery, ReadFeedback } from './TaskAgenda';
import { FileImport } from './tools';
import { FlipList } from './TaskMotion';
import { taskViews } from './navigation';
import { dateLabel, weekday, relativeDay } from './calendar-labels';
import { entriesForDay, PlanEntry } from './PlanEntry';
import { Icon } from './icons';
import './tasks.css';
import './task-agenda.css';

const headings = { today: '今天', overdue: '逾期', upcoming: '之后', undated: '未定', completed: '已完成' };

function readGroups(view, goalId, signal, group, cursor) {
  const params = new URLSearchParams({ view, includeScheduled:'1' });
  if (goalId) params.set('goalId', goalId);
  if (group) params.set('group', group);
  if (cursor) params.set('cursor', cursor);
  return request(playerPath + 'tasks?' + params, undefined, undefined, { signal });
}

function appendGroup(first, next) {
  const seen = new Set(first.items.map(row => row.id));
  return { ...next, items: [...first.items, ...next.items.filter(row => !seen.has(row.id))] };
}

// The API pages overdue and due-today records independently. Keep their cursors
// when showing them under one heading, including the home overdue shortcut.
function displayGroups(groups, overdueFirst) {
  const overdue = groups?.find(group => group.key === 'overdue');
  if (!overdue) return groups;
  return groups.filter(group => group !== overdue).map(group => {
    if (group.key !== 'today') return group;
    const sources = [overdue, group];
    const items = sources.flatMap(source => source.items);
    if (!overdueFirst) items.sort((a,b) => Number(Boolean(b.startsAt)) - Number(Boolean(a.startsAt)));
    return {...group, items, count:overdue.count + group.count, sources};
  });
}

function GroupRows({ group, open, changeTaskStatus, groupId, zone }) {
  const renderRows = rows => <ul className="task-rows">{rows.map(row =>
    <TaskRow key={row.id} row={row} zone={zone} open={open} changeTaskStatus={changeTaskStatus} groupId={groupId}/>)}</ul>;
  if (group.key !== 'completed') return renderRows(group.items);
  const dates = new Map();
  for (const row of group.items) {
    const date = row.dueDate || '';
    if (!dates.has(date)) dates.set(date, []);
    dates.get(date).push(row);
  }
  return Array.from(dates, ([date, rows]) => <section className="task-completed-date" key={date}>
    <h3>{date ? <time dateTime={date}>{dateLabel(date,true)}</time> : '未定日期'}</h3>{renderRows(rows)}
  </section>);
}

function Groups({ view, goalId, target, open, changeTaskStatus, taskRevision, summary }) {
  const [groups, setGroups] = useState(null);
  const [error, setError] = useState('');
  const [retry, refresh] = useState(0);
  const [refreshing, setRefreshing] = useState(true);
  const [pendingGroup, setPendingGroup] = useState('');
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
    const disconnected = () => setError('暂时无法读取计划');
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
      const heading = document.getElementById('task-group-' + (target === 'overdue' ? 'today' : target));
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
        for (let n = 1; n < depth && page.count > page.items.length; n++) {
          if (!page.nextCursor) break;
          const batch = await readGroups(view, goalId, controller.signal, group.key, page.nextCursor);
          page = appendGroup(page, batch.groups[0]);
        }
        return page;
      }));
      if (!controller.signal.aborted) setGroups(next);
    }
    load().catch(e => {
      if (!controller.signal.aborted && !e.sessionChanged) setError('暂时无法读取计划');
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
      pagesShown.current[group.key] = (pagesShown.current[group.key] ?? 1) + 1;
      setGroups(current => current.map(part => part.key === group.key ? appendGroup(part, result.groups[0]) : part));
    } catch (e) {
      if (controller.signal.aborted || e.sessionChanged) return;
      if (e.status === 409) refresh(n => n + 1);
      else setError('暂时无法读取计划');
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
    {!groups && !error && <p className="hint" role="status">正在读取计划…</p>}
    {displayGroups(groups, target === 'overdue')?.filter(group => group.count > 0).map(group => {
      const id = 'task-group-' + group.key;
      const rows = <>
        <GroupRows group={group} zone={summary?.timezone} open={open} changeTaskStatus={changeTaskStatus} groupId={id}/>
        {(group.sources || [group]).map(source => source.nextCursor && <button type="button" key={source.key}
          className="task-more" data-flip-key={'more:' + source.key} disabled={refreshing || !!pendingGroup}
          onClick={() => loadGroup(source)}>{pendingGroup === source.key ? '正在读取…' : '继续加载' + headings[source.key] + '计划'}</button>)}
      </>;
      return <section className="task-group" aria-labelledby={id} key={group.key}>
        <div className="task-group-heading" data-flip-key={'heading:' + group.key}>
          <h2 id={id} tabIndex={-1}>{headings[group.key]}</h2><span className="task-group-count">{group.count} 件</span>
        </div>
        {rows}
      </section>;
    })}
  </FlipList>;
}

function CalendarDaySummary({date, today, zone, signedIn, version, goalId, openDay}) {
  const [settled, setSettled] = useState(date);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(date),90);
    return () => clearTimeout(timer);
  },[date]);
  const params = new URLSearchParams({date});
  if (goalId) params.set('goalId',goalId);
  const query=useTaskListQuery(signedIn && settled===date ? playerPath+'tasks/day?'+params : null,version);
  return <section className="calendar-summary">
    <button type="button" className="calendar-summary-title" aria-label={'查看'+date+'的计划'} onClick={openDay}>
      <strong>{weekday(date)} · {dateLabel(date)}</strong><Icon name="chevron" size={16}/>
    </button>
    {relativeDay(date,today)!==weekday(date) && <small>{relativeDay(date,today)}</small>}
    {signedIn && query.error && <ReadFeedback query={query}/>}
    {entriesForDay(query.data).map(item=><button key={item.id} type="button" className="calendar-summary-item" onClick={openDay}>
      <PlanEntry item={item} zone={zone}/></button>)}
    {query.data?.nextCursor && <button type="button" disabled={query.busy} onClick={query.loadMore}>继续加载</button>}
  </section>;
}

export default function TaskList({ s, session, login, open, go, write, refresh, taskRoute, taskRevision, changeTaskStatus, sessionCheck, onDayBack, planMenu, setPlanMenu }) {
  const { view, goalId, group, date } = taskRoute;
  const goal = s.domains?.goals?.find(r => r.id === goalId);
  const loggedIn = !!session?.id;
  const today = day(s.player?.timezone);
  const browseDateRef = useRef(null);
  const jumpToDateRef = useRef(null);
  const calendarDate = date || (view === 'timeline' && browseDateRef.current) || today;
  const currentList = !goalId && view === 'timeline' && !date;
  return <div className={'page-body task-page' + (view === 'timeline' ? ' task-agenda-page' : '')}>
    <nav className="page-tabs task-views" aria-label="计划视图">{Object.entries(taskViews).map(([key, title]) =>
      <button key={key} type="button" aria-current={view === key ? 'page' : undefined}
        onClick={() => go('tasks', { replace: true, taskView: key, goalId })}>{title}</button>)}</nav>
    {goalId && <div className="task-filter">主线 · {goal?.title || '已选主线'}
      <button type="button" onClick={() => go('tasks', { replace: true, taskView: view, taskDate: date })}>清除筛选</button></div>}
    {loggedIn && currentList && <PinnedFocus focus={s.focus} />}
    {loggedIn && view === 'timeline' ? <TaskAgenda key={JSON.stringify([session.id, goalId])} state={s}
      goalId={goalId} date={date} browseDateRef={browseDateRef} jumpToDateRef={jumpToDateRef} go={go} onDayBack={onDayBack} taskRevision={taskRevision}
      open={open} changeTaskStatus={changeTaskStatus} />
      : view === 'timetable' && (loggedIn || sessionCheck === 'ready') ? <FileImport key={session?.id || 'guest'} kind="ics"
        zone={s.player?.timezone} write={write} onDone={refresh} login={loggedIn ? undefined : login}/>
      : loggedIn ? <Groups key={JSON.stringify([session.id,view,goalId])} view={view} goalId={goalId} target={group}
      open={open} changeTaskStatus={changeTaskStatus} taskRevision={taskRevision} summary={s.taskSummary} />
      : sessionCheck === 'checking' ? <p role="status">正在读取计划…</p>
        : sessionCheck === 'unavailable' ? <div className="task-feedback" role="alert">暂时无法读取计划<button type="button" onClick={login}>重试</button></div>
        : <button type="button" className="task-signin" onClick={login}>登录后查看计划</button>}
    {planMenu && <PlanMenu current={calendarDate} today={today} close={() => setPlanMenu(false)}
      renderWeek={loggedIn ? (week, length, cursor, renderDay) =>
        <TimelineWeek week={week} length={length} goalId={goalId} version={taskRevision} renderDay={renderDay}/> : undefined}
      renderSummary={(date,openDay)=><CalendarDaySummary date={date} today={today} zone={s.player?.timezone}
        signedIn={loggedIn} version={taskRevision} goalId={goalId} openDay={openDay}/>}
      onPreview={next => jumpToDateRef.current?.(next)}
      onPick={next => {
        setPlanMenu(false);
        if (!loggedIn) { login(); return; }
        go('tasks', {taskDate:next, goalId, replace:Boolean(date)});
      }}/>}
  </div>;
}
