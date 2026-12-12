import { useState } from 'react';
import { priorityLabels } from '../shared/task-priority.js';
import { planColor } from './PlanEntry';
import TaskSwipeRow from './TaskSwipeRow';
import { FlipList } from './TaskMotion';

export function CompleteTaskButton({ task, changeTaskStatus, square = false }) {
  const [saving, setSaving] = useState(false);
  async function complete(event) {
    if (saving) return;
    const button = event.currentTarget;
    const section = button.closest('section');
    const focused = button === document.activeElement;
    setSaving(true);
    try {
      await changeTaskStatus(task, 'done');
    } finally {
      setSaving(false);
      // A completed row leaves the preview. Keep keyboard navigation in this section.
      if (focused) requestAnimationFrame(() => {
        if (section?.isConnected && !button.isConnected && document.activeElement === document.body)
          (section.querySelector('.home-task-check') || section.querySelector('.home-tabs-add, .home-mainline-link'))?.focus();
      });
    }
  }
  return <button type="button" className={square ? 'home-task-check' : 'button small primary'}
    aria-label={square ? (saving ? '正在完成' : '完成') + task.title : undefined}
    data-swipe-action={square || undefined} aria-disabled={saving || undefined} aria-busy={saving || undefined} onClick={complete}>
    {square ? <span aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m6 12.5 4 4 8-9" /></svg></span>
      : <span className="button-label">{saving ? '提交中…' : '完成这一步'}</span>}
  </button>;
}

export const homeTaskDetailId = id => 'home-task-' + id;

export default function HomeTasks({ summary, readState, retry, open, changeTaskStatus, mobile, error, emptyLabel = '今天暂无待办', showEmpty = true, showAllDone = true, swipeable = true }) {
  const available = Boolean(summary) && readState !== 'guest';
  const allDone = showAllDone && available && !summary.todayCount && !summary.scheduled?.pending &&
    (summary.todayDoneCount > 0 || summary.scheduled?.completed > 0);
  const items = available ? [...summary.preview, ...(summary.undated || [])] : [];
  const rows = available && <>
    {allDone && <p className="home-task-empty" role="status" data-flip-key={mobile ? 'done' : undefined}>恭喜你，今日事，今日毕！</p>}
    {!allDone && !items.length && showEmpty && readState === 'ready' && <p className="home-task-empty">{emptyLabel}</p>}
    {items.length ? <ul className="home-task-rows">
    {items.map(task => <TaskSwipeRow key={task.id} data-flip-key={mobile ? task.id : undefined} action={swipeable ? '完成' : null}>
      <button type="button" className="home-task-detail" id={homeTaskDetailId(task.id)}
        onClick={() => open('task', task)}>
        <span className="plan-entry" data-color={planColor(task)}>{task.plannedTime && <time>{task.plannedTime} </time>}{task.title}{task.priority === 0 &&
          <small> · {priorityLabels[task.priority]}</small>}{!task.dueDate && <small> · 未定日期</small>}</span>
      </button>
      <CompleteTaskButton task={task} square changeTaskStatus={changeTaskStatus} />
    </TaskSwipeRow>)}
  </ul> : null}
  </>;
  return <div className="home-tasks">
    {available && <>
      {mobile ? <FlipList homePreview className="home-preview-motion">{rows}</FlipList> : rows}
      {error && <p role="alert" className="home-task-read-state">{error}</p>}
    </>}
    {readState === 'error' ? <div className="home-task-read-state">
      <span role="status">{available ? '暂未更新' : '暂时无法读取计划'}</span>
      <button type="button" className="text-button" onClick={retry}>重试</button>
    </div> : !available && readState !== 'guest' && <p className="home-task-empty" role="status">正在读取计划…</p>}
  </div>;
}
