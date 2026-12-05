import { dateLabel, weekday } from './calendar-labels';
import { useEffect, useState } from 'react';
import Avatar from './Avatar';
import { Mainline } from './Mainline';
import HomeTabs from './HomeTabs';
import { HomeNotice, todayReminders } from './TodaySignals';
import Shadow from './Shadow';
import { Icon, lineIcon } from './icons';
import { Button } from './OfficialUi';
import { wallTime } from './api';
import { fmt, Row } from './kit';
import { metricSummaries } from './metrics';
import { moduleGroups } from './navigation';
import { pageIntent } from './page-modules';
import { HomeCharacter } from './PersonalModules';

function ModuleLink({ item: { id, icon, label }, go }) {
  return (
    <a
      className="module-link"
      href={'#' + id}
      {...pageIntent(id)}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        go(id, { module: id });
      }}
    >
      <span className="module-icon">
        <Icon name={lineIcon(icon)} size={20} />
      </span>
      <span className="module-copy">
        <strong className="module-name">{label}</strong>
      </span>
      <Icon name="chevron" size={16} />
    </a>
  );
}

export function ModuleDirectory({ go }) {
  return (
    <section className="home-modules" aria-label="全部模块">
      {moduleGroups.map(({ title, items }) => (
        <section className="module-group" key={title} aria-label={title}>
          <h2 className="module-group-title">{title}</h2>
          <div className="module-list">
            {items.map((item) => (
              <ModuleLink key={item.id} item={item} go={go} />
            ))}
          </div>
        </section>
      ))}
    </section>
  );
}

const quickRecords = [
  { kind: 'workout', icon: 'workout', label: '训练' },
  { kind: 'meal', icon: 'meal', label: '餐食' },
  { kind: 'rest', icon: 'recovery', label: '休息' },
];

function HomeProfile({ player, today, date, signedIn, go }) {
  const name = signedIn ? player.avatar?.nickname || player.name || '我的角色' : '玩家';
  const identity = <>
    <Avatar appearance={player.avatar || {}} />
    <span className="home-profile-copy">
      <h1>{name}</h1>
      <time dateTime={today}>{date}</time>
    </span>
  </>;
  return (
    <section className="home-profile" aria-label="个人信息">
      {signedIn
        ? <a className="home-profile-identity home-profile-link" href="#me" aria-label={'查看' + name + '的个人资料'}>{identity}</a>
        : <div className="home-profile-identity">{identity}</div>}
      <button type="button" className="home-interconnect" onClick={() => go('interconnect')}>
        <span>如影随形</span><strong>零一互联 <Icon name="chevron" size={14} /></strong>
      </button>
    </section>
  );
}

function StatusBoard({ states, zone, today, open, go }) {
  const metrics = metricSummaries(states);
  const first = metrics[0];
  const sharedReading = first?.at && metrics.every(
    (m) => m.value != null && m.at === first.at && m.source === first.source,
  );
  const readingDay = sharedReading && (first.at.length === 10 ? first.at : wallTime(first.at, zone).slice(0, 10));
  const source = m => m.source === 'rule' ? '估算' : '自评';
  return (
    <section className="home-status" aria-labelledby="states-title">
      <div className="section-head">
        <h2 id="states-title">状态{sharedReading && <small> · {readingDay === today ? '今日' : readingDay.slice(5).replace('-', '/') + ' '}{source(first)}</small>}</h2>
        <div className="section-head-actions">
          <button type="button" className="text-button subtle" onClick={() => open('health')}>记录</button>
          <button type="button" className="text-button subtle" onClick={() => go('health')}>明细 <Icon name="chevron" size={14} /></button>
        </div>
      </div>
      <div className="status-grid">
        {metrics.map((m) => (
          <button type="button" key={m.key} className="status-cell" onClick={() => open('health', { metricKey: m.key })}
            aria-label={m.label + ' ' + (m.value == null ? '未记录' : m.value + ' / 100，' + source(m)) + '。记录' + m.label}
            title={m.at ? source(m) + ' · ' + fmt(m.at, zone) : undefined}>
            <span className="status-label">{m.label}</span>
            <span className="status-value">{m.value ?? '—'}</span>
            <span className="status-track" aria-hidden="true"><i style={{ width: (m.value ?? 0) + '%' }} /></span>
            {!sharedReading && <span className="status-note">{m.value == null ? '未记录' : source(m)}</span>}
          </button>
        ))}
      </div>
    </section>
  );
}

function QuickCapture({ runner, open, go }) {
  return (
    <div className="capture-bar" role="group" aria-label="快速记录">
      <Button kind="primary" onClick={() => go('running')}>
        <Icon name="run" size={18} />{runner.active ? '查看跑步' : '去跑步'}
      </Button>
      {quickRecords.map(({ kind, icon, label }) => (
        <Button key={kind} aria-label={'记录' + label} onClick={() => open('record', { kind })}>
          <Icon name={icon} size={18} /><span>{label}</span>
        </Button>
      ))}
    </div>
  );
}

function TodayAgenda({ domains, health, schedule, go, open, runner, askShadow }) {
  const { zone, today, now } = schedule;
  const next = domains.upcoming?.find(
    (course) => Date.parse(course.endsAt) > now,
  );
  const dueDecision = domains.decisions?.find(
    (x) => x.reviewDate && x.reviewDate <= today && !x.result,
  );
  const candidates = health.candidates?.length;
  const recent = health.records?.find((r) => r.localDate === today);
  const activeRun = runner.active;
  const events = [];
  function add(key, icon, title, detail, page) {
    events.push(
      <Row
        key={key}
        icon={icon}
        title={title}
        detail={detail}
        onClick={() => go(page)}
      />,
    );
  }
  if (activeRun)
    add(
      'run',
      'run',
      activeRun.status === 'paused' ? '跑步已暂停' : '正在跑步',
      '查看本场运动',
      'running',
    );
  const inClass = next && Date.parse(next.startsAt) <= now;
  function course() {
    const travel = next.estimatedTravelMinutes;
    add(
      'course',
      'calendar',
      next.title,
      [
        inClass ? '正在上课' : '下一节课',
        fmt(next.startsAt, zone),
        next.location,
        travel != null &&
          (next.estimatedSource === 'history' ? '按已记路线约 ' : '预计路程 ') +
            travel +
            ' 分钟',
      ]
        .filter(Boolean)
        .join(' · '),
      'schedule',
    );
  }
  if (inClass) course();
  if (dueDecision)
    add(
      'decision',
      'branch',
      '回看决定 · ' + dueDecision.title,
      dueDecision.reviewDate,
      'decisions',
    );
  if (next && !inClass) course();
  if (candidates)
    add(
      'training',
      'disk',
      '核对可能重复的训练',
      candidates + ' 对待核对',
      'timeline',
    );
  if (!events.length && recent)
    add('latest', 'clock', recent.title, '今天最近的记录', 'timeline');
  return (
    <section className="home-agenda" aria-labelledby="event-title">
      <div className="home-section-head">
        <h2 id="event-title">当前事件</h2>
        <Button kind="small" onClick={() => open('record')}>
          <Icon name="plus" size={15} />
          记一件事
        </Button>
      </div>
      {events[0] || <p className="agenda-empty">今天暂无其他事件</p>}
      {events[0]?.props?.title && <button className="agenda-discuss" onClick={()=>askShadow({text:'关于「'+events[0].props.title+'」，帮我选一个可以先做的动作。'})}>和 Shadow 聊这件事 <Icon name="chevron" size={14}/></button>}
      {events.length > 1 && (
        <details>
          <summary>另有 {events.length - 1} 项安排</summary>
          {events.slice(1)}
        </details>
      )}
    </section>
  );
}

export default function Home({ page, mobile, s, open, go, runner, askShadow, homeNavigation, ...actions }) {
  const { health = {}, domains = {}, player = {} } = s;
  const conversation = page === 'chat';
  const compact = mobile && page === 'today';
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer;
    function update() {
      clearTimeout(timer);
      if (document.hidden) return;
      const current = Date.now();
      setNow(current);
      timer = setTimeout(update, 60000 - (current % 60000));
    }
    update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('focus', update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('focus', update);
    };
  }, []);
  useEffect(() => {
    if (!player.id || !actions.reload) return;
    const timer = setInterval(() => {
      if (!document.hidden) actions.reload().catch(() => {});
    }, 60000);
    return () => clearInterval(timer);
  }, [player.id, actions.reload]);
  const schedule = todayReminders(s, now, runner.active);
  const signedIn = Boolean(actions.session?.id);
  const summaryDay = s.personal?.today;
  useEffect(() => {
    if (page === 'today' && player.id && summaryDay && summaryDay !== schedule.today) {
      void actions.reload?.().catch(() => {});
    }
  }, [page, player.id, summaryDay, schedule.today, actions.reload]);
  const date = dateLabel(schedule.today,true) + ' ' + weekday(schedule.today);
  return (
    <div className={conversation ? 'shadow-chat-page' : 'home-dashboard' + (compact ? ' mobile-dashboard' : '')}>
      {(page === 'today' || conversation) && (
        <div className={conversation ? 'shadow-chat-body' : 'home-workspace'}>
          {!conversation && <div className={(compact ? 'mobile-player-summary' : 'desktop-priorities') + ' home-summary'}>
            <HomeProfile player={player} today={schedule.today} date={date} signedIn={signedIn} go={go} />
            <Mainline state={s} go={go} />
            <HomeNotice state={s} schedule={schedule} noticeHostRef={actions.noticeHostRef}
              checkin={{ owner: actions.session?.id, sessionCheck: actions.sessionCheck, profileError: actions.profileError,
                attempt: actions.dailyCheckin, login: actions.login, retry: actions.retryTaskRead, stamp: actions.checkInToday }} />
            <HomeTabs key={actions.showDailyReport ? 'report' : 'home'} player={player} report={s.dailyReport} askShadow={askShadow}
              write={actions.write} reload={actions.reload} initialReport={actions.showDailyReport} mobile={compact} focus={s.focus} summary={s.taskSummary} schedule={schedule} readState={actions.taskReadState} retry={actions.retryTaskRead}
              open={open} go={go} login={actions.login} changeTaskStatus={actions.changeTaskStatus} signedIn={signedIn} />
          </div>}
          <Shadow compact={compact} conversation={conversation} {...actions} open={open} go={go} config={s.config} preferences={s.shadow} focus={s.focus} timezone={player.timezone}/>
          {!conversation && !compact && <div className="home-side">
            <QuickCapture runner={runner} open={open} go={go} />
          </div>}
        </div>
      )}
      {homeNavigation}
      {page === 'overview' && <div className="overview-content">
        <div className="home-intro">
          <time className="home-date" dateTime={schedule.today}>{date}</time>
        </div>
        <StatusBoard states={health.states} zone={schedule.zone} today={schedule.today} open={open} go={go} />
        <HomeNotice state={s} schedule={schedule} />
        <TodayAgenda domains={domains} health={health} schedule={schedule} go={go} open={open}
          runner={runner} askShadow={askShadow} />
        <HomeCharacter state={s} />
        <QuickCapture runner={runner} open={open} go={go} />
      </div>}
    </div>
  );
}
