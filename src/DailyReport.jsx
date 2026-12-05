import { useState } from 'react';
import { Button, Modal } from './kit';
import { reportPreferences, reportTopics } from '../shared/daily-report';

function CardActions({ card, day, go, ask }) {
  if (card.topic === 'tasks') return <footer>
    <button onClick={() => go('tasks', { taskDate:day })}>查看计划</button>
    {card.taskCount > 1 && <button onClick={() => ask(card, '帮我把这些计划排个先后，选出第一件。')}>排个先后</button>}
  </footer>;
  if (card.topic === 'schedule') return <footer>
    {card.startTime === ''
      ? <button onClick={() => ask(card, '帮我梳理这项日程进行中值得关注的要点。')}>梳理要点</button>
      : <button onClick={() => ask(card, '帮我列一份简短的准备清单。')}>列准备清单</button>}
  </footer>;
  if (card.topic === 'goals') return <footer>
    <button onClick={() => go('goals')}>查看主线</button>
    <button onClick={() => ask(card, '结合我的目标和当前进展，下一步可以怎么做？')}>问 Shadow</button>
  </footer>;
  return null;
}

export function ReportPreferences({ player, write, reload, close }) {
  const prefs = reportPreferences(player.preferences);
  const [time, setTime] = useState(prefs.reportTime);
  const [topics, setTopics] = useState(prefs.reportTopics);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await write('profile/save', { version: player.version, preferences: { reportTime: time, reportTopics: topics } });
      await reload();
      close();
    } catch (e) {
      setError(e.message);
    } finally { setBusy(false); }
  }
  return <Modal title="日报设置" onClose={close} busy={busy}>
    <form className="report-preferences" onSubmit={save}>
      <label>每日开始推送时间<input type="time" required value={time} onChange={e => setTime(e.target.value)} /></label>
      <small>按档案时区 {player.timezone}，当天新增事项会继续更新。</small>
      <fieldset><legend>日报内容</legend>{Object.entries(reportTopics).map(([key,label]) =>
        <label key={key}><input type="checkbox" checked={topics.includes(key)}
          onChange={e => setTopics(e.target.checked ? [...topics,key] : topics.filter(item => item !== key))} />{label}</label>)}</fieldset>
      {error && <p role="alert">{error}</p>}
      <Button type="submit" kind="primary" disabled={busy}>{busy ? '保存中…' : '保存设置'}</Button>
    </form>
  </Modal>;
}

export default function DailyReport({ report, today, readState, retry, askShadow, go }) {
  if (readState === 'error') return <button className="text-button" onClick={retry}>日报暂未更新，点此重试</button>;
  if (!report || report.day !== today) return null;
  if (!report.cards.length) return <p className="hint">{report.ready ? '今天暂时没有新的日报。' : '日报从 ' + report.delivery + ' 开始推送。'}</p>;
  function ask(card, instruction) {
    const prompt = ['日报（' + report.day + '），来源：' + card.source, card.title, card.detail, instruction].join('\n');
    askShadow({ prompt, send:true });
  }
  return <div className="daily-report-cards">{report.cards.map(card =>
    <article className="daily-report-card" key={card.id}>
      <small>{card.source === '我的计划' ? '计划' : reportTopics[card.topic]}{card.topic === 'schedule' && card.source !== '我的计划' && ' · ' + card.source}</small>
      <h3>{card.title}</h3><p>{card.detail}</p>
      <CardActions card={card} day={report.day} go={go} ask={ask} />
    </article>)}</div>;
}
