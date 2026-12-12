import React, { useEffect, useRef, useState } from 'react';
import { priorityLabels } from '../shared/task-priority.js';
import { Icon } from './icons';
import { deadlineLabel } from './calendar-labels';
import { PlanEntry, planTime } from './PlanEntry';
import TaskSwipeRow from './TaskSwipeRow';
import { PracticeLink } from './TaskPractice';
import './tasks.css';

const checkIcon = <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 12.5 4 4 8-9" /></svg>;

export default function TaskRow({ row:source, open, changeTaskStatus, groupId, association, zone, style, detail, sheetDate, swipeable = !source.startsAt }) {
  const row = source.startsAt && source.planStatus ? {...source, status:source.planStatus,
    canComplete:source.planStatus==='open', canRestore:source.planStatus==='done'} : source;
  const [submitting, setSubmitting] = useState(false);
  const [acknowledged, setAcknowledged] = useState(null);
  const [failed, setFailed] = useState(false);
  const lock = useRef(false);
  const failure = useRef(0);
  const restore = Boolean(row.canRestore);
  const waitingForRead = !!acknowledged && acknowledged.updatedAt === row.updatedAt && acknowledged.status === row.status;
  const busy = submitting || waitingForRead;
  // Mirror the intended state at once. The row only leaves after the server read confirms it.
  const checked = row.status === 'done' ? !(restore && busy) : busy;
  useEffect(() => () => clearTimeout(failure.current), []);
  async function finish(event) {
    if (lock.current || waitingForRead) return;
    const origin = event.currentTarget;
    const page = origin.closest('.task-page');
    lock.current = true;
    clearTimeout(failure.current);
    setFailed(false);
    setSubmitting(true);
    try {
      if (await changeTaskStatus(row, restore ? 'open' : 'done')) {
        setAcknowledged({ updatedAt: row.updatedAt, status: row.status });
        requestAnimationFrame(() => {
          if ((!origin.isConnected || origin.closest('[inert]')) && document.activeElement === document.body)
            (document.getElementById(groupId) || page?.querySelector('.task-group h2') || page?.querySelector('.task-views [aria-current=page]'))?.focus({ preventScroll: true });
        });
      } else {
        setFailed(true);
        failure.current = setTimeout(() => setFailed(false), 450);
      }
    } finally {
      lock.current = false;
      setSubmitting(false);
    }
  }
  const priority = row.priority === 0 && priorityLabels[row.priority];
  const meta = [priority && <span className="task-priority" data-priority={row.priority}>{priority}</span>,
    association || row.startsAt ? '' : deadlineLabel(row.dueDate)].filter(Boolean);
  const status = submitting ? '正在提交…' : waitingForRead ? '已提交，正在核对…' : '';
  return <TaskSwipeRow style={style} action={swipeable ? (restore ? '恢复' : row.canComplete ? '完成' : null) : null} id={'task-list-item-' + row.id + (sheetDate ? '-' + sheetDate : '')} className={'task-list-row' + (row.status === 'done' ? ' is-done' : '')}
    aria-busy={busy} data-flip-key={row.id}
    data-checked={checked || undefined} data-state={submitting ? 'pending' : waitingForRead ? 'saved' : undefined}
    data-failed={failed || undefined}>
    {row.canComplete || restore ? <button type="button" className="task-mark" aria-label={(restore ? '恢复' : '完成') + row.title}
      aria-disabled={busy || undefined} data-swipe-action onClick={finish}><span className="task-check" aria-hidden="true">{checkIcon}</span></button>
      : <span className="task-done-mark" aria-hidden="true"><span className="task-check">{checkIcon}</span></span>}
    <div className="task-row-content">
      <button type="button" className="task-open" disabled={submitting} onClick={() => open(row.startsAt ? 'course' : 'task', row)}>
        <PlanEntry item={row} zone={zone} detail={detail ?? (row.startsAt ? [planTime(row,zone),row.location].filter(Boolean).join(' · ') : undefined)}>
          {meta.length > 0 && <small className="task-meta">{meta.map((part,index) => <React.Fragment key={index}>{index > 0 && ' · '}{part}</React.Fragment>)}</small>}
          {association?.label && <small className="task-association">{association.label}</small>}
          {status && <span className="task-sr">{status}</span>}
        </PlanEntry>
        <Icon name="chevron" size={15} />
      </button>
      {row.practiceId && !row.canRestore && row.status === 'done' && <PracticeLink task={row} open={open} />}
    </div>
  </TaskSwipeRow>;
}
