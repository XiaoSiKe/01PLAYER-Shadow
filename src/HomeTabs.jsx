import { useEffect, useMemo, useState } from 'react';
import { Icon } from './icons';
import { Button } from './OfficialUi';
import DailyReport, { ReportPreferences } from './DailyReport';
import HomeTasks from './HomeTasks';
import HomeSchedule from './TodaySignals';
import { PinnedFocus } from './Focus';

const sameRevision = (a, b) => a.id === b.id && a.updatedAt === b.updatedAt;

// Keep committed rows hidden while a failed or superseded refresh still serves their old revision.
function useHomeTaskPreview(summary, mobile, changeTaskStatus) {
  const [dismissals, setDismissals] = useState([]);
  const [error, setError] = useState('');
  const candidates = useMemo(() => [...(summary?.preview || []), ...(summary?.upNext || []), ...(summary?.undated || [])], [summary]);

  useEffect(() => {
    const settled = dismissals.filter(entry => entry.confirmed && !candidates.some(row => sameRevision(entry.task, row)));
    if (settled.length) setDismissals(current => current.filter(entry => !settled.includes(entry)));
  }, [candidates, dismissals]);

  async function complete(task) {
    const entry = { task, confirmed: false };
    setError('');
    setDismissals(current => [...current, entry]);
    try {
      const saved = await changeTaskStatus(task, 'done', { inlineFeedback: true });
      if (saved) {
        setDismissals(current => current.map(item => item === entry ? { task, confirmed: true } : item));
        return true;
      }
    } catch (failure) {
      if (!failure.sessionChanged && failure.status !== 401) setError(failure.message || '暂时无法完成计划，请重试。');
    }
    setDismissals(current => current.filter(item => item !== entry));
    return false;
  }

  if (!mobile || !summary) return { summary, changeTaskStatus };
  const remaining = candidates.filter(row => !dismissals.some(entry => sameRevision(entry.task, row)));
  const dated = remaining.filter(task => task.dueDate);
  const removed = summary.preview.length + (summary.upNext?.length || 0) - dated.length;
  return {
    summary: {
      ...summary,
      preview: dated.slice(0, 2),
      undated: remaining.filter(task => !task.dueDate),
      todayCount: summary.todayCount - removed,
      todayDoneCount: summary.todayDoneCount + removed,
    },
    changeTaskStatus: complete,
    error,
  };
}

export default function HomeTabs({ summary: snapshot, focus, mobile, schedule, readState, retry, open, go, login, changeTaskStatus, signedIn, player, report, write, reload, askShadow, initialReport }) {
  const [preferences, setPreferences] = useState(false);
  const plan = !initialReport;
  const { summary, changeTaskStatus: complete, error } = useHomeTaskPreview(snapshot, mobile, changeTaskStatus);
  const overdueCount = (summary?.overdueCount || 0) + (summary?.scheduled?.overdue || 0);
  const hasSchedule = signedIn && Boolean(schedule.courses.length || schedule.events.length);
  return <section className="home-tabs" aria-label={plan ? "计划" : "日报"}>
    <div className="home-tabs-bar">
      {plan ? <button type="button" className="icon-button home-tabs-add" aria-label="新建计划" title="新建计划"
        onClick={() => signedIn ? open('task', { dueDate: schedule.today }) : login()}><Icon name="plus" size={20}/></button> : <button type="button" className="icon-button home-tabs-add" aria-label="日报设置" disabled={signedIn && !player.id}
        onClick={() => signedIn ? setPreferences(true) : login()}><Icon name="daily-report-settings" size={20}/></button>}
      {plan && signedIn && overdueCount > 0 && <button type="button" className="home-task-overdue text-button"
        id="home-task-overdue" onClick={() => go('tasks', { taskGroup: 'overdue', originId: 'home-task-overdue' })}>
        今天逾期 {overdueCount} 件 <Icon name="chevron" size={14}/></button>}
      <div className="segmented home-feed-selector" role="group" aria-label="首页内容">
        <button type="button" aria-pressed={plan} onClick={() => go('today',{replace:true})}>计划</button>
        <button type="button" aria-pressed={!plan} onClick={() => go('today',{report:true,replace:true})}>日报</button>
      </div>
    </div>
    {preferences && player.id && <ReportPreferences player={player} write={write} reload={reload} close={() => setPreferences(false)} />}
    <div className="home-panel">
      {readState === 'guest' ? (
        <Button kind="primary wide" className="home-feed-login" onClick={login}>
          <span>登录「Shadow」，<strong>让一切，从此刻发生！</strong></span>
        </Button>
      ) : plan ? <>
        {signedIn && <PinnedFocus focus={focus} go={go} />}
        {hasSchedule && <HomeSchedule schedule={schedule} open={open} go={go} changeTaskStatus={changeTaskStatus}/>}
        <HomeTasks summary={summary} readState={readState} retry={retry} open={open} changeTaskStatus={complete}
          mobile={mobile} error={error}/>
      </> : <DailyReport today={schedule.today} report={report} askShadow={askShadow} go={go} readState={readState} retry={retry} />}
      {plan && !mobile && <div className="home-panel-links">
        <button type="button" className="text-button subtle" onClick={() => go('overview')}>今日概览 <Icon name="chevron" size={14}/></button>
      </div>}
    </div>
  </section>;
}
