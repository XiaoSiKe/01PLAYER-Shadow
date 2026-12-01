import { Button } from './kit';
import { Icon } from './icons';
import { CompleteTaskButton } from './HomeTasks';

function Progress({ goal }) {
  if (!(goal?.totalTasks > 0)) return null;
  return <span className="mainline-progress">
    <progress aria-label="主线待办进度" value={goal.completedTasks} max={goal.totalTasks} />
    {goal.completedTasks}/{goal.totalTasks}
  </span>;
}

// variant="compact": one tappable target row on the home page; details live on the mainline page.
// variant="detail": next step, its quick completion and the review / arrange actions.
export function Mainline({ state, go, open, changeTaskStatus, variant = 'detail' }) {
  const goal = state.domains?.goals?.find((row) => row.status === 'active');
  const task = state.domains?.mainlineTask;
  const finishedTasks = goal?.totalTasks > 0 && goal.completedTasks === goal.totalTasks;
  const direction = state.player?.preferences?.lifeDirection;
  if (variant === 'compact') {
    return (
      <section className="home-mainline" aria-label="人生主线">
        <button type="button" className="home-mainline-link" onClick={() => go('goals')}>
          <span className="home-mainline-head">
            <span className="home-mainline-kicker">人生主线</span>
            <Progress goal={goal} />
          </span>
          <strong className="home-mainline-title">{goal ? goal.title : direction || '写下最近最想做成的一件事'}</strong>
          <Icon name="chevron" size={16} />
        </button>
      </section>
    );
  }
  return (
    <section className={'life-mainline' + (goal ? ' has-goal' : '')} aria-labelledby="mainline-detail-title">
      <div className="section-head">
        <h2 id="mainline-detail-title">当前主线</h2>
        <Progress goal={goal} />
      </div>
      {goal ? (
        <>
          <h3>{goal.title}</h3>
          <div className="mainline-action">
            <p>{finishedTasks ? '完成标准 · ' + (goal.criteria || '回顾这条主线的成果')
              : '下一步 · ' + (task?.title || goal.nextStep || '为这条主线安排一个行动')}</p>
            {task ? <CompleteTaskButton key={task.id} task={task} changeTaskStatus={changeTaskStatus} />
              : <Button kind="small primary"
                onClick={() => finishedTasks ? open('goal', goal) : open('task', { goalId: goal.id, title: goal.nextStep })}>
                {finishedTasks ? '回顾主线' : '安排下一步'}
              </Button>}
          </div>
        </>
      ) : (
        <div className="mainline-empty">
          <span>{direction || '你最近最想做成什么？'}</span>
          <Button kind="small" onClick={() => open('goal')}><Icon name="plus" size={16} />写下主线</Button>
        </div>
      )}
    </section>
  );
}
