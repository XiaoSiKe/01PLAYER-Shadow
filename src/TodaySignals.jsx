import { useState } from 'react';
import { wallTime } from './api';
import { Icon } from './icons';
import './today-courses.css';

function homeNotice(state, schedule) {
  const { now, zone, alert, courses } = schedule;
  if (!state.player?.id) return null;
  const local = wallTime(now, zone);
  const today = local.slice(0, 10);
  const taskSummary = state.taskSummary?.today === today ? state.taskSummary : null;
  if (alert) return { key: 'health', icon: 'heart', title: alert.title, detail: alert.detail, page: 'health' };
  const overdue = taskSummary?.importantOverdueCount;
  if (overdue) return { key: 'overdue', icon: 'flag', title: overdue + ' 件高优先级待办已逾期',
    detail: '看看哪些还要继续做', page: 'tasks', options: { taskGroup: 'overdue' } };
  const clock = local.slice(11, 16);
  const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
  const rest = state.player.preferences?.restTime;
  const validRest = typeof rest === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(rest);
  const sinceRest = validRest ? (minutes(clock) - minutes(rest) + 1440) % 1440 : 0;
  if (validRest ? sinceRest <= 240 || sinceRest >= 1410 : clock >= '23:00' || clock < '04:00') {
    return { key: 'rest', icon: 'recovery', title: validRest && sinceRest >= 1410 ? '快到你设定的就寝时间了' : '夜深了，早点休息',
      detail: validRest ? '习惯就寝时间 ' + rest : '今天的事可以留到明天继续' };
  }
  const workout = state.health?.records?.find(record => record.kind === 'workout' &&
    now >= Date.parse(record.endedAt) && now - Date.parse(record.endedAt) < 3600000);
  if (workout) return { key: 'workout', icon: 'workout', title: '训练刚结束，要记一下体感吗？', page: 'health' };
  if (state.whoopNotice?.day === today && state.whoopNotice.text) return { key: 'whoop-' + state.whoopNotice.category, icon: 'heart',
    title: state.whoopNotice.text, page: 'interconnect-whoop' };
  if (taskSummary?.todayCount >= 3 && courses.length >= 2) return {
    key: 'busy', icon: 'calendar', title: '今天安排较满，给自己留一点空档',
    detail: '待做 ' + taskSummary.todayCount + ' 件 · 接下来有' + (schedule.moreCourses ? '至少 ' : ' ') + courses.length + ' 节课', page: 'schedule',
  };
  return null;
}

export function HomeNotice({ state, schedule, go }) {
  const notice = homeNotice(state, schedule);
  const [hidden, hide] = useState('');
  if (!notice) return null;
  const key = '01player-notice-' + state.player.id + '-' + notice.key;
  const date = wallTime(schedule.now, schedule.zone).slice(0, 10);
  const occurrence = key + date;
  if (hidden === occurrence) return null;
  try { if (localStorage.getItem(key) === date) return null; } catch {}
  const copy = <><Icon name={notice.icon} size={17} /><span><strong>{notice.title}</strong>
    {notice.detail && <small>{notice.detail}</small>}</span></>;
  return <aside className="home-notice" aria-label="今日提醒">
    {notice.page ? <button type="button" className="home-notice-copy" onClick={() => go(notice.page, notice.options)}>{copy}</button>
      : <div className="home-notice-copy">{copy}</div>}
    <button type="button" className="home-notice-dismiss" aria-label="今天不再显示这条提醒" onClick={() => {
      hide(occurrence);
      try { localStorage.setItem(key, date); } catch {}
    }}>×</button>
  </aside>;
}

// Today's schedule for the home page: courses still ahead (or in session), timed events
// and a low-health signal for the home reminder.
export function todayReminders(state, now, activeRun) {
  const zone = state.player?.timezone;
  const today = wallTime(now, zone).slice(0, 10);
  // The API supplies non-cancelled courses in start-time order, including classes
  // still in progress from the preceding day. Retire them on the minute tick.
  const upcomingToday = (state.domains?.upcoming || []).filter(
    course => course.localDate <= today && Date.parse(course.endsAt) > now,
  );
  const courses = upcomingToday.slice(0, 6);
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
  };
  return { courses, moreCourses: upcomingToday.length > courses.length, events, alert, now, zone };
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
      <button type="button" className="text-button subtle" onClick={() => go('overview')}>今日概览 <Icon name="chevron" size={14} /></button>
      <button type="button" className="text-button subtle" onClick={() => go('schedule')}>查看全部日程 <Icon name="chevron" size={14} /></button>
    </div>
  </div>;
}
