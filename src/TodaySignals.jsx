import { useState } from 'react';
import { resolveNoticeFocus } from '../shared/home-notice-preferences';
import { wallTime } from './api';
import { homeNotices } from './home-notices';
import { Icon } from './icons';
import './today-courses.css';

export function HomeNotice({ state, schedule, emptyMessage }) {
  const [selection, select] = useState(null);
  const date = schedule.today;
  const notices = homeNotices(state, schedule).filter(({ key }) => {
    try { return localStorage.getItem('01player-notice-' + state.player.id + '-' + key) !== date; }
    catch { return true; }
  });
  if (!notices.length && !emptyMessage) return null;
  const focus = resolveNoticeFocus(state.player?.preferences?.noticeFocus);
  const queue = [state.player?.id, date, focus, notices[0]?.key].join('/');
  const index = selection?.queue === queue ? Math.max(0, notices.findIndex(item => item.key === selection.key)) : 0;
  const notice = notices[index] || { title: emptyMessage };
  const copy = <span className="home-notice-copy">
    <strong>{notice.title}</strong>
    {notice.detail && <small>{notice.detail}</small>}
  </span>;
  return <aside className="home-notice" aria-label="今日提醒" aria-live="polite" aria-atomic="true">
    {notices.length > 1 ? (
      <button type="button" className="home-notice-row" aria-description="下一条提醒" title="下一条提醒"
        onClick={() => select({ queue, key: notices[(index + 1) % notices.length].key })}>
        {copy}
        <Icon name="refresh" size={18} />
      </button>
    ) : <div className="home-notice-row">{copy}</div>}
  </aside>;
}

export function todayReminders(state, now, activeRun) {
  const zone = state.player?.timezone;
  const today = wallTime(now, zone).slice(0, 10);
  // The API supplies non-cancelled courses in start-time order, including classes
  // still in progress from the preceding day. Retire them on the minute tick.
  const upcomingToday = (state.domains?.upcoming || []).filter(
    course => course.localDate <= today && Date.parse(course.endsAt) > now,
  );
  const courses = upcomingToday.slice(0, 6);
  const focus = state.focus;
  const events = [];
  if (activeRun) events.push({
    key: 'run', page: 'running', title: activeRun.status === 'paused' ? '跑步已暂停' : '正在跑步', detail: '查看本场运动',
  });
  if (focus?.active) events.push({
    key: 'focus', page: 'me', title: '专注中',
    detail: (focus.active.title || focus.active.goalTitle || '自由专注') + ' · ' + wallTime(focus.active.endsAt, zone).slice(11) + ' 结束',
  });
  const decision = state.domains?.decisions?.find(x => x.reviewDate && x.reviewDate <= today && !x.result);
  if (decision) events.push({ key: 'decision', page: 'decisions', title: '回看决定 · ' + decision.title, detail: decision.reviewDate });
  return { courses, moreCourses: upcomingToday.length > courses.length, events, today, now, zone };
}

function CourseItem({ course, next, now, zone, open }) {
  const until = Math.ceil((Date.parse(course.startsAt) - now) / 60000);
  const active = until <= 0;
  const start = wallTime(course.startsAt, zone);
  const end = wallTime(course.endsAt, zone);
  const status = active ? '正在上课' : course === next ? '下一节' : '稍后';
  const endDate = end.slice(0, 10) === start.slice(0, 10) ? '' : end.slice(5, 10) + ' ';
  const detail = [
    status + (course === next && until > 0 && until <= 60 ? ' · ' + until + ' 分钟后' : ''),
    course.location,
    !active && course.estimatedTravelMinutes != null && '路程约 ' + course.estimatedTravelMinutes + ' 分钟',
  ].filter(Boolean).join(' · ');
  return <li className={active ? 'course-in-session' : undefined}>
    <button type="button" className="schedule-item" onClick={() => open('course', course)} aria-description="编辑课程">
      <span className="schedule-time">
        <time dateTime={course.startsAt}>{start.slice(11)}</time>
        <time dateTime={course.endsAt}>{endDate}{end.slice(11)}</time>
      </span>
      <span className="schedule-copy">
        <strong>{course.title}{Boolean(course.important) && <em>重要</em>}</strong>
        <small>{detail}</small>
      </span>
      <Icon name="chevron" size={16} />
    </button>
  </li>;
}

export default function HomeSchedule({ schedule, open, go, signedIn, guestLogin }) {
  const { courses, events, now, zone } = schedule;
  const next = courses.find(course => Date.parse(course.startsAt) > now);
  return <div className="home-schedule">
    {events.length > 0 && <ul className="schedule-events" aria-label="进行中">
      {events.map(event => <li key={event.key}>
        <button type="button" className="schedule-item schedule-event" onClick={() => go(event.page)}>
          <span className="schedule-time"><span className="schedule-live" aria-hidden="true" />进行中</span>
          <span className="schedule-copy"><strong>{event.title}</strong><small>{event.detail}</small></span>
          <Icon name="chevron" size={16} />
        </button>
      </li>)}
    </ul>}
    {courses.length ? <ol className="schedule-list" aria-label="今日课程">
      {courses.map(course => <CourseItem key={course.id} course={course} next={next} now={now} zone={zone} open={open} />)}
    </ol> : !events.length && !guestLogin && <p className="home-empty" role="status">{signedIn ? '今天没有课程或日程。' : '登录后查看课程与日程。'}</p>}
    <div className="home-panel-links">
      <button type="button" className="text-button subtle" onClick={() => go('overview')}>今日概览 <Icon name="chevron" size={14} /></button>
      <button type="button" className="text-button subtle" onClick={guestLogin || (() => go('schedule'))}>
        {guestLogin ? '登录后可查看全部日程' : '查看全部日程'} <Icon name="chevron" size={14} />
      </button>
    </div>
  </div>;
}
