import { editionLimit, reportPreferences, validEditionId } from '../shared/daily-report.js';
import { date, localDay, localDayBounds, problem } from './domain-common.mjs';
import { taskSummary, timedTasksForDay } from './planning.mjs';

export function dailyReport(db, player, stamp = Date.now(), summary) {
  const { id, timezone, preferences } = player;
  const day = localDay(stamp, timezone);
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const {reportTime:delivery, reportTopics:topics} = reportPreferences(preferences);
  const cards = [];
  const ready = clock.format(stamp) >= delivery;
  if (ready && topics.includes('schedule')) {
    const [,end] = localDayBounds(day, timezone);
    const rows = db.prepare(`SELECT c.id,c.title,c.starts_at,c.ends_at,c.location,c.calendar_id,f.host
      FROM courses c LEFT JOIN course_subscriptions f ON f.owner_id=c.owner_id AND c.calendar_id='subscription:' || f.id
      WHERE c.owner_id=? AND c.cancelled=0 AND c.plan_status='open' AND c.starts_at<? AND c.ends_at>?
      ORDER BY c.starts_at,c.id LIMIT 12`).all(id, end, new Date(stamp).toISOString());
    for (const row of rows) {
      const source = row.host ? (/^(?:.*\.)?(?:feishu\.cn|larksuite\.com)$/i.test(row.host) ? '飞书日历' : row.host) :
        row.calendar_id === 'manual' ? '我的计划' : '导入日历';
      const start = Date.parse(row.starts_at), finish = Date.parse(row.ends_at);
      const timing = start <= stamp ? '进行中' : start <= stamp + 3600000 ? '即将开始' : '今日安排';
      const detail = [timing, clock.format(start) + '–' + clock.format(finish), row.location].filter(Boolean).join(' · ');
      cards.push({ id: 'schedule-' + row.id, topic: 'schedule', source, title: row.title, detail, startTime:start <= stamp ? '' : clock.format(start) });
    }
    for (const task of timedTasksForDay(db,id,day,clock.format(stamp)))
      cards.push({id:'plan-'+task.id,topic:'schedule',source:'我的计划',title:task.title,detail:'今日安排 · '+task.plannedTime,startTime:task.plannedTime});
    cards.sort((a,b) => a.startTime.localeCompare(b.startTime));
  }
  if (ready && topics.includes('tasks')) {
    const tasks = summary?.today === day ? summary : taskSummary(db, id, day, timezone, 3);
    if (tasks.todayCount) cards.push({ id: 'tasks', topic: 'tasks', source: '我的计划', taskCount: tasks.todayCount,
      title: '今天有 ' + tasks.todayCount + ' 项计划', detail: tasks.preview.slice(0,3)
        .map(task => [task.plannedTime,task.title].filter(Boolean).join(' ')).join('、') });
  }
  if (ready && topics.includes('goals')) {
    const goal = db.prepare("SELECT id,title,next_step FROM goals WHERE owner_id=? AND status='active'").get(id);
    if (goal?.next_step) cards.push({ id: 'goal-' + goal.id, topic: 'goals', source: '人生主线', title: goal.title, detail: goal.next_step });
  }
  return { owner: id, day, delivery, ready, cards, notifications: preferences.notifications !== false, background: preferences.background !== false };
}

export function deliverReport(db, report, stamp = Date.now()) {
  if (!report.ready || !report.notifications || !report.cards.length) return report;
  const identity = [report.owner,report.day];
  let message = db.prepare('SELECT delivered_at AS deliveredAt,read_at AS readAt FROM daily_report_messages WHERE owner_id=? AND day=?').get(...identity);
  if (!message) {
    message = {deliveredAt:new Date(stamp).toISOString(),readAt:null};
    db.prepare('INSERT INTO daily_report_messages(owner_id,day,delivered_at) VALUES(?,?,?)').run(...identity,message.deliveredAt);
  }
  const lines = [];
  for (const topic of ['schedule','tasks','goals']) {
    const first = report.cards.find(card => card.topic === topic);
    if (first) lines.push([first.title,first.detail].filter(Boolean).join(' · '));
  }
  return {...report,message:{...message,body:lines.join('\n').slice(0,240)}};
}

export function readReport(db, owner, day, ids) {
  if (ids!==undefined) {
    if (!Array.isArray(ids) || ids.length>editionLimit || new Set(ids).size!==ids.length || ids.some(id=>!validEditionId(id))) problem(400,'报别无效。');
    db.prepare('UPDATE report_editions SET read_at=coalesce(read_at,?) WHERE owner_id=? AND day=? AND edition IN (SELECT value FROM json_each(?))')
      .run(new Date().toISOString(),owner,date(day),JSON.stringify(ids));
    return {ok:true};
  }
  db.prepare('UPDATE daily_report_messages SET read_at=coalesce(read_at,?) WHERE owner_id=? AND day=?')
    .run(new Date().toISOString(),owner,date(day));
  return {ok:true};
}
