import { useEffect, useState } from 'react';
import Avatar from './Avatar';
import { HomeFunds } from './LivingFunds';
import { Mainline } from './Mainline';
import HomeTabs from './HomeTabs';
import { todayReminders } from './TodaySignals';
import Shadow from './Shadow';
import { Icon, lineIcon } from './icons';
import { Button } from './OfficialUi';
import { day, wallTime } from './api';
import { fmt, Row } from './kit';
import { metricSummaries } from './metrics';
import { moduleGroups } from './navigation';
import { pageIntent } from './page-modules';
import { HomeCharacter, DailyCheckin } from './PersonalModules';

function ModuleLink({ item: { id, icon, label, hint }, go }) {
  return (
    <a
      className={'module-link' + (hint ? ' module-link--lead' : '')}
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
        {hint && <small className="module-hint">{hint}</small>}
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

// Avatar, name and date; the living-funds balance sits at the right of the same row.
function HomeProfile({ player, date, signedIn, login, funds }) {
  const name = player.avatar?.nickname || player.name || (signedIn ? '我的角色' : '访客');
  const identity = <>
    <Avatar appearance={player.avatar || {}} />
    <span className="home-profile-copy">
      <h1>{name}</h1>
      <time dateTime={day(player.timezone)}>{date}</time>
    </span>
  </>;
  return (
    <section className="home-profile" aria-label="个人信息">
      {signedIn
        ? <a className="home-profile-link" href="#me" aria-label={'查看' + name + '的个人资料'}>{identity}</a>
        : <button type="button" className="home-profile-link" aria-label="登录后查看个人资料" onClick={login}>
          {identity}<span className="home-profile-login">登录</span>
        </button>}
      {funds}
    </section>
  );
}

function StatusBoard({ states, zone, open, go, alert }) {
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
        <h2 id="states-title">状态{sharedReading && <small> · {readingDay === day(zone) ? '今日' : readingDay.slice(5).replace('-', '/') + ' '}{source(first)}</small>}</h2>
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
      {alert && <button type="button" className="status-alert" onClick={() => open('health', alert.record)}>
        <span><strong>{alert.title}</strong><small>{alert.detail} · 更新状态</small></span>
        <Icon name="chevron" size={16} />
      </button>}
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

function TodayAgenda({ domains, health, player, go, open, runner, now, askShadow, showTaskLink }) {
  const [hidden, hide] = useState('');
  const zone = player.timezone;
  const today = day(zone);
  const time = wallTime(now, zone).slice(11, 16);
  const minuteOfDay = (v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
  const rest = player.preferences?.restTime;
  const untilRest = rest
    ? (minuteOfDay(rest) - minuteOfDay(time) + 1440) % 1440
    : Infinity;
  const workout = health.records?.find((r) => {
    const elapsed = now - Date.parse(r.endedAt);
    return r.kind === 'workout' && elapsed >= 0 && elapsed < 3600000;
  });
  const cue =
    untilRest <= 30
      ? '距离设定的就寝时间还有 ' + untilRest + ' 分钟。'
      : workout
        ? '训练刚结束，可以记一下现在的体力。'
        : '';
  const cueStorage = '01player-cue-' + player.id;
  const cueKey = today + '-' + (untilRest <= 30 ? 'bed' : workout?.id);
  let showCue = !!cue && hidden !== cueKey;
  try {
    showCue &&= sessionStorage.getItem(cueStorage) !== cueKey;
  } catch {}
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
  if (showCue)
    events.push(
      <div className="gentle" key="cue">
        <span>{cue}</span>
        <button
          type="button"
          aria-label="关闭本次提示"
          onClick={() => {
            hide(cueKey);
            try {
              sessionStorage.setItem(cueStorage, cueKey);
            } catch {}
          }}
        >
          ×
        </button>
      </div>,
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
      {showTaskLink && <button type="button" className="text-action" id="overview-task-link"
        onClick={() => go('tasks', { originId: 'overview-task-link' })}>
        查看全部待办 <Icon name="chevron" size={14} />
      </button>}
    </section>
  );
}

export default function Home({ page, s, open, go, runner, askShadow, homeNavigation, ...actions }) {
  const { health = {}, domains = {}, player = {} } = s;
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 699px)').matches);
  useEffect(() => {
    const media = matchMedia('(max-width: 699px)');
    const update = () => setMobile(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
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
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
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
  const date = new Intl.DateTimeFormat('zh-CN', {
    timeZone: player.timezone,
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(now);
  const statusBoard = (
    <StatusBoard states={health.states} zone={player.timezone} open={open} go={go} alert={page === 'today' ? schedule.alert : null} />
  );
  return (
    <div className={conversation ? 'shadow-chat-page' : 'home-dashboard' + (compact ? ' mobile-dashboard' : '')}>
      {(page === 'today' || conversation) && (
        <div className={conversation ? 'shadow-chat-body' : 'home-workspace'}>
          {!conversation && <div className={(compact ? 'mobile-player-summary' : 'desktop-priorities') + ' home-summary'}>
            <HomeProfile player={player} date={date} signedIn={signedIn} login={actions.login}
              funds={<HomeFunds state={s} go={go} login={actions.login} />} />
            <Mainline variant="compact" state={s} go={go} open={open} />
            {statusBoard}
            <HomeTabs summary={s.taskSummary} schedule={schedule} readState={actions.taskReadState} retry={actions.retryTaskRead}
              open={open} go={go} login={actions.login} changeTaskStatus={actions.changeTaskStatus} signedIn={signedIn} />
          </div>}
          <Shadow compact={compact} conversation={conversation} {...actions} open={open} go={go} config={s.config} preferences={s.shadow} timezone={player.timezone}/>
          {!conversation && !compact && <section className="home-side" aria-label="快速记录与打卡">
            <QuickCapture runner={runner} open={open} go={go} />
            <DailyCheckin state={s} open={open} {...actions} />
          </section>}
        </div>
      )}
      {homeNavigation}
      {page === 'overview' && <div className="overview-content">
        <div className="home-intro">
          <h1>今日概览</h1>
          <time className="home-date" dateTime={day(player.timezone)}>{date}</time>
        </div>
        {statusBoard}
        <TodayAgenda domains={domains} health={health} player={player} go={go} open={open}
          runner={runner} now={now} askShadow={askShadow} showTaskLink />
        <section className="home-character-checkin" aria-label="人物与打卡">
          <HomeCharacter state={s} />
          <DailyCheckin state={s} open={open} {...actions} />
        </section>
        <QuickCapture runner={runner} open={open} go={go} />
      </div>}
    </div>
  );
}
