import { wallTime } from './api';
import { Icon } from './icons';
import './today-courses.css';

// Today's schedule for the home page: courses still ahead (or in session), timed events
// and a low-health alert that the status section shows.
export function todayReminders(state, now, activeRun) {
  const zone = state.player?.timezone;
  const today = wallTime(now, zone).slice(0, 10);
  // The API supplies non-cancelled courses in start-time order, including classes
  // still in progress from the preceding day. Retire them on the minute tick.
  const courses = (state.domains?.upcoming || []).filter(
    course => course.localDate <= today && Date.parse(course.endsAt) > now,
  ).slice(0, 6);
  const { health } = state.attention || {};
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
  const alert = health && {
    title: '健康自评偏低 · ' + health.value + ' / 100',
    detail: '最近记录 ' + (health.at.length > 10 ? wallTime(health.at, zone).slice(0, 10) : health.at),
    record: { metricKey: 'life' },
  };
  return { courses, events, alert, now, zone };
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

export default function HomeSchedule({ schedule, open, go, signedIn }) {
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
    </ol> : !events.length && <p className="home-empty" role="status">{signedIn ? '今天没有课程或日程。' : '登录后查看课程与日程。'}</p>}
    <div className="home-panel-links">
      <button type="button" className="text-button subtle" onClick={() => go('schedule')}>完整课表 <Icon name="chevron" size={14} /></button>
      <button type="button" className="text-button subtle" onClick={() => go('overview')}>今日概览 <Icon name="chevron" size={14} /></button>
    </div>
  </div>;
}
