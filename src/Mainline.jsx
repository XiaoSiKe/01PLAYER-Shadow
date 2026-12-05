import { Icon } from './icons';

function Progress({ goal }) {
  if (!(goal?.totalTasks > 0)) return null;
  return <span className="mainline-progress">
    <progress aria-label="主线计划进度" value={goal.completedTasks} max={goal.totalTasks} />
    {goal.completedTasks}/{goal.totalTasks}
  </span>;
}

export function Mainline({ state, go }) {
  const goal = state.domains?.goals?.find((row) => row.status === 'active');
  const direction = state.player?.preferences?.lifeDirection;
  return (
    <section className="home-mainline" aria-label="人生主线">
      <button type="button" className="home-mainline-link" onClick={() => go('goals')}>
        <span className="home-mainline-head">
          <span className="home-mainline-kicker">人生主线</span>
          <Progress goal={goal} />
        </span>
        <strong className="home-mainline-title">{goal ? goal.title : direction || '你想去哪，你知道吗？'}</strong>
        <Icon name="chevron" size={16} />
      </button>
    </section>
  );
}
