import NoticeSurface from './NoticeSurface';
import TaskSwipeRow from './TaskSwipeRow';
import { CompleteTaskButton } from './HomeTasks';
import { planColor } from './PlanEntry';
import { dateLabel } from './calendar-labels';
import { useCallback, useRef, useState } from 'react';
import { resolveNoticeFocus } from '../shared/home-notice-preferences';
import { day, wallTime } from './api';
import { homeNotices } from './home-notices';
import { Icon } from './icons';
import './today-courses.css';

export function HomeNoticeRow({ title, detail, eyebrow, actionLabel, onNext, onActivate = onNext, disabled, ref }) {
  const copy = <span className="home-notice-copy">
    {eyebrow && <small>{eyebrow}</small>}
    <strong>{title}{actionLabel && <small className="home-event-action">{actionLabel} ›</small>}</strong>
    {detail && <small>{detail}</small>}
  </span>;
  return onActivate ? (
    <button ref={ref} type="button" className="home-notice-row" disabled={disabled}
      {...(onNext && { 'aria-description': '下一条提醒', title: '下一条提醒' })} onClick={onActivate}>
      {copy}
      {onNext && <Icon name="refresh" size={18} />}
    </button>
  ) : <div ref={ref} className="home-notice-row" tabIndex={-1}>{copy}</div>;
}

export function HomeNotice({ state, schedule, noticeHostRef, checkin }) {
  const [selection, select] = useState(null);
  const standardRowRef = useRef(null);
  const setHost = useCallback(element => {
    noticeHostRef?.(element ? {
      element,
      resetSelection: () => select(null),
      focusStandardRow: () => standardRowRef.current?.focus({ preventScroll: true }),
    } : null);
  }, [noticeHostRef]);
  const date = schedule.today;
  const owner = checkin?.owner;
  const summary = owner && state.player?.id === owner ? state.personal : null;
  const attempt = owner && checkin.attempt?.owner === owner && checkin.attempt.day === date ? checkin.attempt : null;
  const checkedIn = (summary?.today === date && summary.checkedIn) || attempt?.status === 'saved';
  if (attempt?.status === 'saved' && attempt.showUntil > Date.now()) {
    return <NoticeSurface owner={state.player?.id}>
      <div className="home-notice-row checkin-receipt" role="status">
        <strong>已坚持打卡 {attempt.streak} 天</strong><Icon name="check" size={18}/>
      </div>
    </NoticeSurface>;
  }
  if (checkin && (!checkedIn || attempt?.status === 'saving')) {
    const { sessionCheck, profileError, login, retry, stamp } = checkin;
    const saving = attempt?.status === 'saving';
    const loading = sessionCheck === 'checking' || (owner && !summary && !profileError && sessionCheck === 'ready');
    const activate = owner && summary && sessionCheck === 'ready'
      ? () => stamp(day(schedule.zone), schedule.zone)
      : profileError ? retry : login;
    return <NoticeSurface owner={state.player?.id}>
      <button type="button" className="home-notice-row home-checkin" aria-busy={saving || undefined}
        onClick={activate} disabled={saving || loading}>
        <strong>{saving ? '正在打卡…' : '今日打卡'}</strong><Icon name="chevron" size={18}/>
      </button>
      {attempt?.error && <p className="error home-notice-error" role="alert">{attempt.error}</p>}
    </NoticeSurface>;
  }
  const notices = homeNotices(state, schedule).filter(({ key }) => {
    try { return localStorage.getItem('01player-notice-' + state.player.id + '-' + key) !== date; }
    catch { return true; }
  });
  const focus = resolveNoticeFocus(state.player?.preferences?.noticeFocus);
  const queue = [state.player?.id, date, focus, notices[0]?.key].join('/');
  const index = selection?.queue === queue ? Math.max(0, notices.findIndex(item => item.key === selection.key)) : 0;
  const notice = notices[index] || { title: '偶尔停一停，让眼睛歇一会儿。' };
  return <NoticeSurface owner={state.player?.id}>
    <HomeNoticeRow title={notice.title} detail={notice.detail} ref={standardRowRef}
      onNext={notices.length > 1 ? () => select({ queue, key: notices[(index + 1) % notices.length].key }) : undefined} />
    {noticeHostRef && <div className="home-notice-host" data-owner={state.player?.id || 'guest'} ref={setHost} />}
  </NoticeSurface>;
}

export function todayReminders(state, now, activeRun) {
  const zone = state.player?.timezone;
  const today = wallTime(now, zone).slice(0, 10);
  // The API supplies non-cancelled courses in start-time order, including classes
  // still in progress from the preceding day. Retire them on the minute tick.
  const upcomingToday = (state.domains?.upcoming || []).filter(
    course => course.planStatus !== 'done' && course.localDate <= today && Date.parse(course.endsAt) > now,
  );
  const courses = upcomingToday.slice(0, 6);
  const events = [];
  if (activeRun) events.push({
    key: 'run', page: 'running', title: activeRun.status === 'paused' ? '跑步已暂停' : '正在跑步', detail: '查看本场运动',
  });
  const decision = state.domains?.decisions?.find(x => x.reviewDate && x.reviewDate <= today && !x.result);
  if (decision) events.push({ key: 'decision', page: 'decisions', title: '回看决定 · ' + decision.title, detail: dateLabel(decision.reviewDate,true) });
  return { courses, moreCourses: upcomingToday.length > courses.length, events, today, now, zone };
}

function CourseItem({ course, next, now, zone, open, changeTaskStatus }) {
  const until = Math.ceil((Date.parse(course.startsAt) - now) / 60000);
  const active = until <= 0;
  const start = wallTime(course.startsAt, zone);
  const end = wallTime(course.endsAt, zone);
  const status = active ? '进行中' : course === next ? '下一项' : '稍后';
  const endDate = end.slice(0, 10) === start.slice(0, 10) ? '' : dateLabel(end) + ' ';
  const detail = [
    status + (course === next && until > 0 && until <= 60 ? ' · ' + until + ' 分钟后' : ''),
    course.location,
    !active && course.estimatedTravelMinutes != null && '路程约 ' + course.estimatedTravelMinutes + ' 分钟',
  ].filter(Boolean).join(' · ');
  return <TaskSwipeRow action="完成" className={active ? 'course-in-session' : undefined}>
    <button type="button" className="schedule-item" onClick={() => open('course', course)} aria-description="编辑计划">
      <span className="schedule-time">
        <time dateTime={course.startsAt}>{start.slice(11)}</time>
        <time dateTime={course.endsAt}>{endDate}{end.slice(11)}</time>
      </span>
      <span className="schedule-copy plan-entry" data-color={planColor(course)} data-done={course.planStatus==='done' || undefined}>
        <strong>{course.title}{Boolean(course.important) && <em>重要</em>}</strong>
        <small>{detail}</small>
      </span>
      <Icon name="chevron" size={16} />
    </button>
    <CompleteTaskButton task={course} square changeTaskStatus={changeTaskStatus}/>
  </TaskSwipeRow>;
}

export default function HomeSchedule({ schedule, open, go, changeTaskStatus }) {
  const { courses, events, now, zone } = schedule;
  const next = courses.find(course => Date.parse(course.startsAt) > now);
  return <div className="home-schedule">
    {courses.length ? <ol className="schedule-list" aria-label="今日课程">
      {courses.map(course => <CourseItem key={course.id} course={course} next={next} now={now} zone={zone} open={open} changeTaskStatus={changeTaskStatus} />)}
    </ol> : null}
    {events.length > 0 && <ul className="schedule-events" aria-label="进行中">
      {events.map(event => <li key={event.key}>
        <button type="button" className="schedule-item schedule-event" onClick={() => go(event.page)}>
          <span className="schedule-time"><span className="schedule-live" aria-hidden="true" />进行中</span>
          <span className="schedule-copy"><strong>{event.title}</strong><small>{event.detail}</small></span>
          <Icon name="chevron" size={16} />
        </button>
      </li>)}
    </ul>}
  </div>;
}
