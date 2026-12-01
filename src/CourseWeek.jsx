import { useEffect, useState } from 'react';
import { adjacentDay, mondayOf } from '../shared/calendar-week';
import { day, playerPath, request, wallTime } from './api';
import { Button, Empty, Heading, Row } from './kit';

const weekDates = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'UTC',
});
const dayLabel = new Intl.DateTimeFormat('zh-CN', {
  weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC',
});

function courseDetail(course, week, zone) {
  const start = wallTime(course.startsAt, zone), end = wallTime(course.endsAt, zone);
  const stamp = (value, includeDate) => includeDate ? value.slice(5).replace('T', ' ') : value.slice(11);
  return [
    stamp(start, course.localDate < week) + ' – ' + stamp(end, end.slice(0, 10) !== course.localDate),
    course.location,
    course.important ? '重要课程' : null,
    course.estimatedTravelMinutes != null ? '路程约 ' + course.estimatedTravelMinutes + ' 分钟' : null,
  ].filter(Boolean).join(' · ');
}

export default function CourseWeek({ state, open }) {
  const owner = state.player?.id;
  const zone = state.player?.timezone;
  const currentWeek = mondayOf(day(zone));
  const [selected, select] = useState(null);
  const week = selected || currentWeek;
  const [result, setResult] = useState(null);
  const [attempt, retry] = useState(0);

  useEffect(() => {
    if (!owner) return;
    const controller = new AbortController();
    const settle = value => {
      if (!controller.signal.aborted) setResult({ state, week, attempt, ...value });
    };
    request(playerPath + 'courses/week?date=' + week, undefined, undefined, { signal: controller.signal })
      .then(data => settle({ courses: data.courses }))
      .catch(error => { if (!error.sessionChanged) settle({ error: error.message }); });
    return () => controller.abort();
  }, [owner, state, week, attempt]);

  const visible = result?.state === state && result.week === week && result.attempt === attempt ? result : null;
  const groups = new Map();
  for (const course of visible?.courses || []) {
    const groupDay = course.localDate < week ? week : course.localDate;
    if (!groups.has(groupDay)) groups.set(groupDay, []);
    groups.get(groupDay).push(course);
  }
  return <section className="course-week" aria-label="每周课程">
    <Heading title="课程"><Button kind="small" onClick={() => open('course')}>手填课程</Button></Heading>
    <p className="course-week-range" aria-live="polite">{weekDates.formatRange(new Date(week), new Date(adjacentDay(week, 6)))}</p>
    <nav className="course-week-nav" aria-label="切换课表周次">
      <Button kind="small" onClick={() => select(adjacentDay(week, -7))}>上周</Button>
      <Button kind="small" disabled={week === currentWeek} onClick={() => select(null)}>回到本周</Button>
      <Button kind="small" onClick={() => select(adjacentDay(week, 7))}>下周</Button>
    </nav>
    {owner && !visible ? <p role="status">正在读取本周课程…</p> : visible?.error ? (
      <div><p role="alert">{visible.error}</p><Button kind="small" onClick={() => retry(n => n + 1)}>重试</Button></div>
    ) : groups.size === 0 ? <Empty>本周没有课程。可以手填，也可以从日历导入。</Empty> :
      [...groups].map(([date, courses]) => <section className="course-week-day" key={date}>
        <h3><time dateTime={date}>{dayLabel.format(new Date(date))}</time></h3>
        {courses.map(course => <Row key={course.id} title={course.title}
          detail={courseDetail(course, week, zone)} onClick={() => open('course', course)} />)}
      </section>)}
  </section>;
}
