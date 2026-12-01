import { useRef, useState } from 'react';
import { Icon } from './icons';
import HomeTasks from './HomeTasks';
import HomeSchedule from './TodaySignals';

const tabs = [['tasks', '待办'], ['schedule', '日程']];

// 待办 and 日程 share one segmented control; both panels stay mounted so a pending
// completion keeps its state while the other tab is shown.
export default function HomeTabs({ summary, schedule, readState, retry, open, go, login, changeTaskStatus, signedIn }) {
  const [tab, setTab] = useState('tasks');
  // Panels fade in only after a switch, never on first paint.
  const [switched, setSwitched] = useState(false);
  function select(key) {
    setSwitched(true);
    setTab(key);
  }
  const buttons = useRef({});
  function move(event) {
    const index = tabs.findIndex(([key]) => key === tab);
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const [key] = tabs[(next + tabs.length) % tabs.length];
    select(key);
    buttons.current[key]?.focus();
  }
  const create = tab === 'tasks'
    ? { label: '新建待办', run: () => signedIn && summary ? open('task', { dueDate: summary.today }) : login() }
    : { label: '添加课程', run: () => signedIn ? open('course') : login() };
  return <section className={'home-tabs' + (switched ? ' has-switched' : '')} aria-label="待办与日程">
    <div className="home-tabs-bar">
      <button type="button" className="icon-button home-tabs-add" aria-label={create.label} title={create.label} onClick={create.run}>
        <Icon name="plus" size={20} />
      </button>
      <p className="home-tabs-count" role="status">
        {tab === 'tasks' ? (summary && readState !== 'guest' ? <>今天待做 <strong>{summary.todayCount}</strong> 件</> : '今天待做')
          : signedIn && summary ? <>{schedule.moreCourses ? '日程预览' : '今日日程'} <strong>{schedule.courses.length + schedule.events.length}</strong> 项</> : '今日日程'}
      </p>
      <div className="segmented" role="tablist" aria-label="待办与日程">
        {tabs.map(([key, label]) => <button key={key} type="button" role="tab" id={'home-tab-' + key}
          ref={node => { buttons.current[key] = node; }} aria-selected={tab === key} aria-controls={'home-panel-' + key}
          tabIndex={tab === key ? 0 : -1} onKeyDown={move} onClick={() => select(key)}>{label}</button>)}
      </div>
    </div>
    <div role="tabpanel" id="home-panel-tasks" aria-labelledby="home-tab-tasks" hidden={tab !== 'tasks'} className="home-panel">
      <HomeTasks summary={summary} readState={readState} retry={retry} open={open} go={go} login={login} changeTaskStatus={changeTaskStatus} />
    </div>
    <div role="tabpanel" id="home-panel-schedule" aria-labelledby="home-tab-schedule" hidden={tab !== 'schedule'} className="home-panel">
      <HomeSchedule schedule={schedule} open={open} go={go} signedIn={signedIn} />
    </div>
  </section>;
}
