import { useState } from 'react';
import { Button, Modal } from './kit';
import { editionSettings, editions, promptLimit, reportTopics } from '../shared/daily-report';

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
  const [settings,setSettings]=useState(()=>editionSettings(player.preferences));
  const [edition,setEdition]=useState('morning');
  const entry=settings[edition];
  function edit(field,value) {
    setSettings(current=>({...current,[edition]:{...current[edition],[field]:value}}));
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    const missing=Object.keys(editions).find(id=>!settings[id].time || !settings[id].prompt.trim());
    if (missing) {setEdition(missing);setError('请填写'+editions[missing]+'的时间和提示词。');return;}
    setBusy(true);
    try {
      await write('profile/save', { version: player.version, preferences: { reportEditions: settings } });
      await reload();
      close();
    } catch (e) {
      setError(e.message);
    } finally { setBusy(false); }
  }
  return <Modal title="日报设置" onClose={close} busy={busy}>
    <form className="report-preferences" onSubmit={save}>
      <div className="segmented report-editions" role="group" aria-label="选择报别">{Object.entries(editions).map(([id,label])=>
        <button key={id} type="button" aria-pressed={edition===id} onClick={()=>setEdition(id)}>{label}</button>)}</div>
      <label>{editions[edition]}推送时间<input type="time" required value={entry.time} onChange={e=>edit('time',e.target.value)}/></label>
      <label>{editions[edition]}提示词<textarea rows={4} maxLength={promptLimit} required value={entry.prompt} onChange={e=>edit('prompt',e.target.value)}/></label>
      {error && <p role="alert">{error}</p>}
      <Button type="submit" kind="primary" disabled={busy}>{busy ? '保存中…' : '保存设置'}</Button>
    </form>
  </Modal>;
}

export default function DailyReport({ report, today, readState, retry, askShadow, go }) {
  if (readState === 'error') return <button className="text-button" onClick={retry}>日报暂未更新，点此重试</button>;
  if (!report || report.day !== today) return null;
  if (report.editions) return <div className="daily-report-cards">{report.editions.map(item=>
    <article className="daily-report-card report-edition" key={item.id}>
      <header><h3>{editions[item.id]}</h3><time>{item.time}</time></header>
      <p>{item.body || item.status}</p>
    </article>)}</div>;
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
