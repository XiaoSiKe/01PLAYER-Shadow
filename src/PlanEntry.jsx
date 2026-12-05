import './plan-entry.css';
import { wallTime } from './api';

export function planColor(item) {
  if (item.important || item.priority === 0) return 'red';
  let hash = 0;
  for (const char of String(item.id)) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return hash & 1 ? 'blue' : 'purple';
}

export function entriesForDay(day) {
  return [...(day?.schedules || []), ...(day?.items || [])];
}

export function planTime(item, zone) {
  if (item.plannedTime) return item.plannedTime;
  return item.startsAt ? wallTime(item.startsAt,zone).slice(11) + ' – ' + wallTime(item.endsAt,zone).slice(11) : '';
}

export function PlanEntry({item, zone, detail, children}) {
  const subtitle = detail ?? planTime(item,zone);
  return <span className="plan-entry" data-color={planColor(item)} data-done={item.status === 'done' || item.planStatus === 'done' || undefined}>
    <strong className="plan-entry-title">{item.title}</strong>
    {subtitle && <small>{subtitle}</small>}{children}
  </span>;
}
