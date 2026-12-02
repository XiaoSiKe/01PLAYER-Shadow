import { useState } from 'react';
import { priorityLabels, normalPriority } from '../shared/task-priority.js';
import { Icon } from './icons';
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
          section.querySelector('.home-task-check, .home-task-all, .home-mainline-link')?.focus();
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

// The 待办 panel on the home page. The tab supplies the heading and the 新建 action.
export default function HomeTasks({ summary, readState, retry, open, go, login, changeTaskStatus, mobile, error }) {
  const available = Boolean(summary) && readState !== 'guest';
  const rows = available && (summary.preview.length ? <ul className="home-task-rows">
    {summary.preview.map(task => <TaskSwipeRow key={task.id} data-flip-key={mobile ? task.id : undefined} action="完成" hint={<Icon name="check" size={16} />}>
      <button type="button" className="home-task-detail" id={homeTaskDetailId(task.id)}
        onClick={() => open('task', task)}>
        <span>{task.title}{task.priority != null && task.priority !== normalPriority &&
          <small> · {priorityLabels[task.priority]}优先级</small>}</span>
      </button>
      <CompleteTaskButton task={task} square changeTaskStatus={changeTaskStatus} />
    </TaskSwipeRow>)}
  </ul> : (!mobile || !summary.todayCount) && <p className="home-task-empty" role="status" data-flip-key={mobile ? 'empty' : undefined}>
    {summary.todayDoneCount ? '今天的待办已完成' : '今天没有到期待办'}
  </p>);
  return <div className="home-tasks">
    {available && <>
      {summary.overdueCount > 0 && <button type="button" className="home-task-overdue text-button"
        id="home-task-overdue" onClick={() => go('tasks', { taskGroup: 'overdue', originId: 'home-task-overdue' })}>
        逾期 {summary.overdueCount} 件 <Icon name="chevron" size={14} />
      </button>}
      {mobile ? <FlipList homePreview className="home-preview-motion">{rows}</FlipList> : rows}
      {error && <p role="alert" className="home-task-read-state">{error}</p>}
    </>}
    {readState === 'error' ? <div className="home-task-read-state">
      <span role="status">{available ? '暂未更新' : '暂时无法读取待办'}</span>
      <button type="button" className="text-button" onClick={retry}>重试</button>
    </div> : !available && (readState === 'guest'
      ? <button type="button" className="home-task-guest text-button" onClick={login}>登录后查看待办 <Icon name="chevron" size={14} /></button>
      : <p className="home-task-empty" role="status">正在读取待办…</p>)}
    {available && <button type="button" className="home-task-all text-button subtle" id="home-task-all"
      onClick={() => go('tasks', { originId: 'home-task-all' })}>
      查看全部待办 <Icon name="chevron" size={14} />
    </button>}
  </div>;
}
