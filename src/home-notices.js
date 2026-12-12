import { wallTime } from './api.js';

// The home notice rail is intentionally limited to check-in and imminent schedule reminders.
export function homeNotices(state, schedule) {
  if (!state.player?.id) return [];
  const course = schedule.courses?.[0];
  if (!course) return [];
  const { now, zone } = schedule;
  const startsAt = Date.parse(course.startsAt);
  const endsAt = Date.parse(course.endsAt);
  if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= now || startsAt > now + 3600000) return [];
  const minutes = Math.max(1, Math.ceil((startsAt - now) / 60000));
  const start = wallTime(startsAt, zone).slice(11, 16);
  const end = wallTime(endsAt, zone).slice(11, 16);
  return [{
    key: 'schedule-' + course.id,
    title: (startsAt <= now ? '正在进行' : '即将开始') + ' · ' + course.title,
    detail: [start + '–' + end, startsAt > now && minutes <= 60 ? minutes + ' 分钟后' : '', course.location]
      .filter(Boolean).join(' · '),
  }];
}
