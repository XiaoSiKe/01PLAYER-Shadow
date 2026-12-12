import { useState } from 'react';
import { Button, Modal } from './kit';
import { newKey } from './api';
import { editionLabel, editionLimit, editionSettings, editions, promptLimit, reportTopics } from '../shared/daily-report';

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
  const [edition,setEdition]=useState(()=>editionSettings(player.preferences)[0]?.id || null);
  const entry=settings.find(item=>item.id===edition);
  function edit(field,value) {
    setSettings(current=>current.map(item=>item.id===edition ? {...item,[field]:value} : item));
  }
  function add() {
    if (settings.length>=editionLimit) {setError('最多可新建 '+editionLimit+' 份日报。');return;}
    const id=newKey();
    const name='日报 '+(settings.length+1);
    setSettings(current=>[...current,{id,name,time:'20:00',prompt:'根据今天的实际记录撰写这份日报。'}]);
    setEdition(id);setError('');
  }
  function remove() {
    const index=settings.findIndex(item=>item.id===edition);
    const next=settings.filter(item=>item.id!==edition);
    setSettings(next);setEdition(next[Math.min(index,next.length-1)]?.id || null);setError('');
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    const missing=settings.find(item=>!item.name.trim() || !item.time || !item.prompt.trim());
    if (missing) {setEdition(missing.id);setError('请填写'+editionLabel(missing)+'的名称、时间和提示词。');return;}
    setBusy(true);
    try {
      const normalized=settings.map(item=>({...item,name:item.name.trim(),prompt:item.prompt.trim()}));
      await write('profile/save', { version: player.version, preferences: { reportEditions: normalized } });
      await reload();
      close();
    } catch (e) {
      setError(e.message);
    } finally { setBusy(false); }
  }
  return <Modal title="日报设置" onClose={close} busy={busy}>
    <form className="report-preferences" onSubmit={save}>
      <div className="segmented report-editions" role="group" aria-label="选择日报">{settings.map(item=>
        <button key={item.id} type="button" aria-pressed={edition===item.id} onClick={()=>setEdition(item.id)}>{editionLabel(item)}</button>)}</div>
      <Button type="button" onClick={add} disabled={busy || settings.length>=editionLimit}>新建日报</Button>
      {entry ? <>
        <label>日报名称<input aria-label="日报名称" type="text" required maxLength={40} value={entry.name} onChange={e=>edit('name',e.target.value)}/></label>
        <label>{editionLabel(entry)}推送时间<input aria-label={editionLabel(entry)+'推送时间'} type="time" required value={entry.time} onChange={e=>edit('time',e.target.value)}/></label>
        <label>{editionLabel(entry)}提示词<textarea aria-label={editionLabel(entry)+'提示词'} rows={4} maxLength={promptLimit} required value={entry.prompt} onChange={e=>edit('prompt',e.target.value)}/></label>
        <Button type="button" onClick={remove} disabled={busy}>删除这份日报</Button>
      </> : <p>暂未设置日报，可新建多份独立定时日报。</p>}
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
      <header><h3>{item.name || editions[item.id] || '日报'}</h3><time>{item.time}</time></header>
      <p>{item.body || item.status}</p>
    </article>)}</div>;
  if (!report.cards.length) return <p className="home-task-empty">{report.ready ? '今天暂时没有新的日报' : '日报从 ' + report.delivery + ' 开始推送'}</p>;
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
