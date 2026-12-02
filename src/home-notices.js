import { adjacentDay } from '../shared/calendar-week.js';
import { fundsCoverageLabel, yuan } from '../shared/funds.js';
import { resolveNoticeFocus } from '../shared/home-notice-preferences.js';
import { wallTime } from './api.js';

const minutes = clock => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

function observationDay(at, now, zone) {
  if (typeof at !== 'string') return '';
  if (at.length === 10) return at;
  return Date.parse(at) <= now ? wallTime(at, zone).slice(0, 10) : '';
}

export function homeNotices(state, schedule) {
  if (!state.player?.id) return [];
  const { now, zone, courses } = schedule;
  const local = wallTime(now, zone);
  const today = local.slice(0, 10);
  const preferences = state.player.preferences;
  const focus = resolveNoticeFocus(preferences?.noticeFocus);
  const preferred = [];
  const other = [];
  function add(module, key, title, detail = '') {
    const group = focus === module ? preferred : other;
    group.push({ key, title, detail });
  }

  const earliest = adjacentDay(today, -6);
  const lowHealth = state.attention?.health;
  const healthDay = observationDay(lowHealth?.at, now, zone);
  if (Number.isFinite(lowHealth?.value) && healthDay >= earliest && healthDay <= today) {
    add('health', 'health', '健康自评偏低 · ' + lowHealth.value + ' / 100', '最近记录 ' + healthDay);
  } else if (focus === 'health') {
    const health = state.health?.states?.find(row => row.metric === 'life' && row.source === 'self');
    if (Number.isFinite(health?.value) && observationDay(health.at, now, zone) === today) {
      add('health', 'health', '今日健康自评 · ' + health.value + ' / 100');
    }
  }

  const tasks = state.taskSummary?.today === today ? state.taskSummary : null;
  const busy = tasks?.todayCount >= 3 && courses.length >= 2;
  if (tasks?.importantOverdueCount > 0) {
    add('tasks', 'overdue', tasks.importantOverdueCount + ' 件高优先级待办已逾期');
  } else if (focus === 'tasks' && !busy && tasks?.todayCount > 0) {
    add('tasks', 'today-tasks', '今天还有 ' + tasks.todayCount + ' 件待办', tasks.preview?.[0]?.title);
  }

  const funds = state.attention?.funds || (focus === 'funds' && state.supplyReport);
  if (funds && funds.dailyCents > 0 && Number.isFinite(funds.availableCents) &&
      Date.parse(funds.recordedAt) <= now && wallTime(funds.recordedAt, zone).slice(0, 10) >= earliest) {
    add('funds', 'funds', fundsCoverageLabel(funds), '按账本登记的每日必要开销 ' + yuan(funds.dailyCents) + ' 估算');
  }

  const rest = preferences?.restTime;
  if (typeof rest === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(rest)) {
    const sinceRest = (minutes(local.slice(11, 16)) - minutes(rest) + 1440) % 1440;
    if (sinceRest <= 240 || sinceRest >= 1410) {
      add('health', 'rest', sinceRest >= 1410 ? '快到你设定的就寝时间了' : '到你设定的就寝时间了', '习惯就寝时间 ' + rest);
    }
  }
  const recentWorkout = state.health?.records?.find(record => record.kind === 'workout' &&
    now >= Date.parse(record.endedAt) && now - Date.parse(record.endedAt) < 3600000);
  if (recentWorkout) add('health', 'workout', '训练已结束',
    [wallTime(recentWorkout.endedAt, zone).slice(11, 16), recentWorkout.title].filter(Boolean).join(' · '));
  const whoop = state.whoopNotice;
  if (whoop?.day === today && whoop.text) add('health', 'whoop-' + whoop.category, whoop.text);

  if (busy) {
    add(focus === 'tasks' ? 'tasks' : 'schedule', 'busy', '今天的待办和课表较满',
      '待做 ' + tasks.todayCount + ' 件 · 接下来有' + (schedule.moreCourses ? '至少 ' : ' ') + courses.length + ' 节课');
  }
  const course = courses[0];
  if (course) {
    const startsAt = Date.parse(course.startsAt);
    const near = startsAt <= now + 3600000;
    if (near || (focus === 'schedule' && !busy)) {
      const status = startsAt <= now ? '正在上课' : near ? '即将上课' : '下一节课';
      const time = wallTime(course.startsAt, zone).slice(11, 16) + '–' + wallTime(course.endsAt, zone).slice(11, 16);
      add('schedule', 'course-' + course.id, status + ' · ' + course.title, [time, course.location].filter(Boolean).join(' · '));
    }
  }

  const goal = state.domains?.goals?.find(row => row.status === 'active');
  if (goal?.nextStep) add('goals', 'goal-' + goal.id, '主线下一步 · ' + goal.nextStep, goal.title);
  else if (goal && focus === 'goals') add('goals', 'goal-' + goal.id, '当前主线 · ' + goal.title);
  return [...preferred, ...other];
}
