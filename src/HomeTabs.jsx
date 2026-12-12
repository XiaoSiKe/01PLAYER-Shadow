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
  const candidates = useMemo(() => [...(summary?.preview || []), ...(summary?.undated || [])], [summary]);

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
  const removed = summary.preview.length - dated.length;
  return {
    summary: {
      ...summary,
      preview: dated,
      undated: remaining.filter(task => !task.dueDate),
      todayCount: summary.todayCount - removed,
      todayDoneCount: summary.todayDoneCount + removed,
    },
    changeTaskStatus: complete,
    error,
  };
}

export default function HomeTabs({ summary: snapshot, focus, mobile, schedule, readState, retry, open, go, login, changeTaskStatus, signedIn, player, report, write, reload, askShadow, homeTab = 'schedule' }) {
  const [preferences, setPreferences] = useState(false);
  const scheduleTab = homeTab === 'schedule';
  const plan = homeTab !== 'report';
  const { summary, changeTaskStatus: complete, error } = useHomeTaskPreview(snapshot, mobile, changeTaskStatus);
  const overdueCount = summary?.overdueCount || 0;
  const scheduleSummary = summary && { ...summary, undated:[] };
  const hasSchedule = signedIn && Boolean(schedule.courses.length || scheduleSummary?.preview.length);
  return <section className="home-tabs" aria-label={plan ? '日程待办' : '日报'}>
    <div className="home-tabs-bar">
      {plan ? <button type="button" className="icon-button home-tabs-add" aria-label={scheduleTab ? '新建日程' : '新建待办'} title={scheduleTab ? '新建日程' : '新建待办'}
        onClick={() => signedIn ? open(scheduleTab ? 'course' : 'task', { dueDate:schedule.today }) : login()}><Icon name="plus" size={20}/></button> : <button type="button" className="icon-button home-tabs-add" aria-label="日报设置" disabled={signedIn && !player.id}
        onClick={() => signedIn ? setPreferences(true) : login()}><Icon name="daily-report-settings" size={20}/></button>}
      {!scheduleTab && plan && signedIn && overdueCount > 0 && <button type="button" className="home-task-overdue text-button"
        id="home-task-overdue" onClick={() => go('tasks', { taskGroup: 'overdue', originId: 'home-task-overdue' })}>
        今天逾期 {overdueCount} 件 <Icon name="chevron" size={14}/></button>}
      <div className="segmented home-feed-selector" role="group" aria-label="首页内容">
        <button type="button" aria-pressed={scheduleTab} onClick={() => go('today',{tab:'schedule',replace:true})}>日程</button>
        <button type="button" aria-pressed={homeTab === 'todo'} onClick={() => go('today',{tab:'todo',replace:true})}>待办</button>
        <button type="button" aria-pressed={homeTab === 'report'} onClick={() => go('today',{tab:'report',replace:true})}>日报</button>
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
        {scheduleTab && schedule.courses.length > 0 && <HomeSchedule schedule={schedule} open={open} go={go} changeTaskStatus={changeTaskStatus}/>}
        <HomeTasks summary={scheduleTab ? scheduleSummary : summary} readState={readState} retry={retry} open={open} changeTaskStatus={complete}
          mobile={mobile} error={error} emptyLabel={scheduleTab ? '今天暂无日程' : '今天暂无待办'} showEmpty={!scheduleTab || !hasSchedule} showAllDone={!scheduleTab} swipeable={!scheduleTab}/>
      </> : <DailyReport today={schedule.today} report={report} askShadow={askShadow} go={go} readState={readState} retry={retry} />}
      {plan && !mobile && <div className="home-panel-links">
        <button type="button" className="text-button subtle" onClick={() => go('overview')}>今日概览 <Icon name="chevron" size={14}/></button>
      </div>}
    </div>
  </section>;
}
