import { PlanHours } from './PlanHours';
import AgendaDayPager from './AgendaDayPager';
import { PinnedFocus } from './Focus';
import { TodayArrow } from './PlanCalendar';
import AgendaTimeline from './AgendaTimeline';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { adjacentDay } from '../shared/calendar-week.js';
import { day, playerPath, request } from './api';
import { DetailBack } from './PageTools';
import { dateLabel, weekday, relativeDay } from './calendar-labels';
import { PlanEntry, entriesForDay } from './PlanEntry';
import TaskRow from './TaskRow';
import { FlipList } from './TaskMotion';

const mobileScreen = '(max-width: 759px)';
const dayId = date => 'agenda-day-' + date;

const links = [
  { field: 'course', rows: 'courses', label: '课程' },
  { field: 'goal', rows: 'goals', label: '主线' },
  { field: 'practice', rows: 'practices', label: '练习' },
  { field: 'project', label: '社区项目' },
];

function associationFor(task, domains) {
  for (const link of links) {
    const id = task[link.field + 'Id'];
    if (id) {
      const title = task[link.field + 'Title'] || domains?.[link.rows]?.find(item => item.id === id)?.title;
      return { label: title ? link.label + ' · ' + title : link.label };
    }
  }
  return { label: '' };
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
        setStatus({ ...requestStatus, busy: false, error: '暂时无法读取计划' });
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
      } else setStatus({ ...requestStatus, busy: false, error: '暂时无法读取计划' });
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
    throw Object.assign(new Error('计划顺序已变化'), { status: 409, reason: 'task_cursor_expired' });
  }
  return { ...first, ...next, items };
}

export function ReadFeedback({ query }) {
  if (query.error) return <div className="task-feedback" role="alert">{query.error}{query.data && ' · 暂未更新'}
    <button type="button" onClick={query.retry}>重试</button></div>;
  if (!query.data) return <p className="hint" role="status">正在读取计划…</p>;
  return null;
}

function DateRow({ row, selected, today, choose, zone, loaded, cursor }) {
  const entries=entriesForDay(row);
  const total=row.count+(row.schedules?.length || 0);
  const more=Math.max(0,total-4);
  return <li><button type="button" className="agenda-day" data-alternate={Date.parse(row.date) / dayLength % 2 !== 0 || undefined} id={dayId(row.date)} tabIndex={cursor===row.date ? 0 : -1}
    aria-label={dateLabel(row.date)+'，'+weekday(row.date)+(loaded ? '，'+total+' 项计划' : '')}
    aria-current={row.date===today ? 'date' : undefined} aria-pressed={selected===row.date} onClick={()=>choose(row.date)}>
    <span className="agenda-date-cell"><span className="agenda-date-badge">
      <small>{row.date===today?'今天':weekday(row.date)}</small><strong>{Number(row.date.slice(8))}</strong>
    </span></span>
    <span className="agenda-day-entries">
      {entries.slice(0,4).map(item=><PlanEntry key={item.id} item={item} zone={zone}/>)}
      {more>0 && <span className="agenda-overflow" aria-label={'还有'+more+'项计划'}><i/><i/><i/></span>}

    </span>
  </button></li>;
}

export function TimelineWeek({week, length, primary, version, goalId, renderDay, ...rowProps}) {
  const requestStart=week>lastWindow ? lastWindow : week;
  const offset=(Date.parse(week)-Date.parse(requestStart))/dayLength;
  const params=new URLSearchParams({start:requestStart});
  if(goalId) params.set('goalId',goalId);
  const query=useTaskListQuery(primary ? null : playerPath+'tasks/timeline?'+params,version);
  const active=primary || query;
  const days = Array.from({length}, (_, i) => {
    const data = active.data?.days[i + offset];
    const row = data || {date:adjacentDay(week,i), items:[], count:0};
    return renderDay ? renderDay(row, Boolean(data)) :
      <DateRow key={row.date} row={row} loaded={Boolean(data)} {...rowProps}/>;
  });
  return <>{active.error && <div className="agenda-week-error" role="alert">{active.error} <button onClick={active.retry}>重试</button></div>}
    {renderDay ? days : <ul className="agenda-date-list">{days}</ul>}</>;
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

// A date keeps its component and data when it moves from a neighbouring sheet
// to the centre. Both positions render the same cards, controls and hour layout.
function AgendaDaySheet({date, active, today, zone, preview, waitForWeek, version, goalId, domains,
  hourView, setHourView, titleRef, focus, open, changeTaskStatus}) {
  const previous = useRef(null);
  useLayoutEffect(() => {
    if (preview) previous.current = {preview,version};
  }, [preview,version]);
  const row = preview || (previous.current?.version === version ? previous.current.preview : null);
  const needsFullDay = row ? row.items.length < row.count : !waitForWeek;
  const requestedVersion = useRef(null);
  useLayoutEffect(() => {
    if (needsFullDay) requestedVersion.current = version;
  }, [needsFullDay,version]);
  const needDay = needsFullDay || requestedVersion.current === version;
  const params = new URLSearchParams({date,...(goalId && {goalId})});
  const query = useTaskListQuery(needDay ? playerPath+'tasks/day?'+params : null,version);
  const data = query.data || row;
  const schedules = data?.schedules || [];
  const timed = [...schedules, ...(data?.items || []).filter(task => task.plannedTime)];
  const groupId = active ? 'agenda-detail-title' : 'agenda-title-'+date;
  function timedRow(course,style) {
    return <TaskRow key={course.id} row={course} style={style} zone={zone} open={open} swipeable={false}
      sheetDate={date} changeTaskStatus={changeTaskStatus} groupId={groupId}/>;
  }
  const dateText = <time dateTime={date}>{dateLabel(date)}</time>;
  return <>
    <div className="agenda-day-head"><h2 id={groupId} ref={active ? titleRef : undefined} tabIndex={-1}>
      {relativeDay(date,today)}</h2>
      <p>{timed.length ? <button type="button" className="day-date-toggle"
        aria-label={hourView ? '按列表查看' : '按时间查看'} aria-pressed={hourView} onClick={()=>setHourView(value=>!value)}>
        {dateText}</button> : dateText}</p>
    </div>
    {date === today && focus && <PinnedFocus focus={focus}/>}
    <ReadFeedback query={{...query,data}}/>
    {hourView && <PlanHours plans={timed} date={date} zone={zone} renderRow={timedRow}/>}
    {data && <FlipList layerClassName="task-rows agenda-cards">
      <ul className="task-rows agenda-cards">
        {!hourView && schedules.map(course=>timedRow(course))}
        {data.items.filter(task => !hourView || !task.plannedTime).map(task=><TaskRow key={task.id} row={task} sheetDate={date} groupId={groupId} zone={zone}
          association={associationFor(task,domains)} open={open} changeTaskStatus={changeTaskStatus} swipeable={false}/>)}
      </ul>
      {row && needDay && !query.data && !query.error && <p role="status" className="hint">正在读取其余计划…</p>}
      {data.nextCursor && <button type="button" className="task-more" disabled={query.busy || !!query.error}
        onClick={query.loadMore}>继续加载当天计划</button>}
    </FlipList>}
  </>;
}

export default function TaskAgenda({ state, goalId, date, browseDateRef, jumpToDateRef, go, onDayBack, taskRevision, open, changeTaskStatus }) {
  const zone = state.player?.timezone || state.taskSummary?.timezone;
  const today = day(zone);
  const [hourView, setHourView] = useState(false);
  const [mobile, setMobile] = useState(() => matchMedia(mobileScreen).matches);
  const [refresh, setRefresh] = useState(0);
  const [browseStart, setBrowseStart] = useState(() => date ? weekStartFor(date, today) : null);
  const titleRef = useRef(null);
  const browsingDate = browseStart && (!date || (date >= browseStart && date <= adjacentDay(browseStart, 6)));
  const start = browsingDate ? browseStart : date ? weekStartFor(date, today) : today;
  const selected = date || start;
  const params = goalId ? { goalId } : {};
  const version = useMemo(() => ({}), [taskRevision, state.taskSummary, zone, refresh]);
  const timeline = useTaskListQuery(playerPath + 'tasks/timeline?' + new URLSearchParams({ start, ...params }), version);
  const showDetails = !mobile || Boolean(date);
  const localToday = timeline.data?.today || today;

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
    setBrowseStart(weekStartFor(next,start));
    go('tasks', { goalId, taskDate: next, replace: !mobile, originId: dayId(next) });
  }
  function moveWindow(next) {
    setBrowseStart(next>lastWindow ? lastWindow : next);
    if (date || !mobile) go('tasks', { goalId, taskDate: next, replace: true });
  }
  function returnToTimeline() {
    setBrowseStart(start);
    if (onDayBack) onDayBack();
    else go('tasks', { goalId, replace: true });
  }

  function turnTo(next) {
    setBrowseStart(weekStartFor(next,start));
    go('tasks', { goalId, taskDate:next, replace:true });
  }
  return <div className={'task-agenda' + (date ? ' is-detail' : '')}>
    <AgendaTimeline jumpToDateRef={jumpToDateRef} browseDateRef={browseDateRef} alignDate={mobile ? null : date} start={start} today={localToday} visible={!mobile || !date} onJump={moveWindow} onChoose={openDate}
      renderWeek={(week,length,cursor,renderDay)=><TimelineWeek renderDay={renderDay} week={week} length={length} cursor={cursor} primary={week===start ? timeline : null}
        version={version} goalId={goalId} selected={selected} today={localToday}
        zone={zone} choose={openDate}/>}/>
    {showDetails && <section className="agenda-detail task-group" aria-labelledby="agenda-detail-title">
      <AgendaDayPager date={selected} onPick={turnTo}>
        {(sheetDate,active)=><AgendaDaySheet date={sheetDate} active={active} today={localToday} zone={zone}
          preview={timeline.data?.days.find(row=>row.date===sheetDate)}
          waitForWeek={!timeline.data && !timeline.error && sheetDate>=start && sheetDate<=adjacentDay(start,6)}
          version={version} goalId={goalId} domains={state.domains} hourView={hourView} setHourView={setHourView}
          titleRef={titleRef} focus={date && !goalId ? state.focus : null} open={open} changeTaskStatus={changeTaskStatus}/>}
      </AgendaDayPager>
      {mobile && date !== localToday && <TodayArrow direction={date < localToday ? 1 : -1} onClick={() => turnTo(localToday)}/>}
      {mobile && <DetailBack className="agenda-back" label="时间线" onClick={returnToTimeline}/>}
    </section>}
  </div>;
}
