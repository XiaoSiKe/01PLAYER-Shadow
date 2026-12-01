import {useState} from 'react';
import {Panel,Button} from './kit';
import {wallTime,wallInstants} from './api';

export default function RhythmTradeoff({plan,timezone,openTasks}) {
  const [end,setEnd]=useState(() => Date.parse(plan.windDownAt) < Date.now()
    ? wallTime(Math.ceil(Date.now()/60000)*60000,timezone) : plan.windDownLocal);
  const [chosen,choose]=useState('');
  const options=wallInstants(end,timezone);
  const instant=options.length===1 ? options[0] : options.find(x=>x===chosen);
  const earliestBed=instant ? Date.parse(instant)+plan.windDownMinutes*60000 : null;
  const remaining=instant ? Math.max(0,Math.floor((Date.parse(plan.wakeAt)-earliestBed)/60000)) : null;
  const delay=instant ? Math.max(0,Math.round((earliestBed-Date.parse(plan.bedAt))/60000)) : 0;
  const label=minutes=>(Math.floor(minutes/60) ? Math.floor(minutes/60)+' 小时' : '')+(minutes%60 ? minutes%60+' 分钟' : '') || '0 分钟';
  return <Panel label="有事情必须做到很晚？">
    <div className="rhythm-form">
      <label>必须做的事最早几点结束<input type="datetime-local" value={end} onChange={e=>{setEnd(e.target.value);choose('');}}/></label>
      {options.length>1 && <label>当地时钟回拨，请选择时刻<select value={chosen} onChange={e=>choose(e.target.value)}>
        <option value="">选择时刻</option>{options.map(i=><option key={i} value={i}>{new Intl.DateTimeFormat('zh-CN',{timeZone:timezone,hour:'2-digit',minute:'2-digit',timeZoneName:'shortOffset'}).format(new Date(i))}</option>)}
      </select></label>}
      {instant && Date.parse(instant)+60000<=Date.now() && <p>以下按你填写的过去时刻回看当时的安排。</p>}
      <div role="status">{!instant ? <p>请选择在档案时区内有效的结束时刻。</p> :
        delay===0 ? <p>按这个时间收工，仍可留出 {plan.windDownMinutes} 分钟收尾和 {label(plan.sleepMinutes)}的睡眠机会。</p> :
        <><p>若保持 {plan.wakeLocal.slice(11,16)} 起床，并留 {plan.windDownMinutes} 分钟收尾，可用睡眠窗口为 {label(remaining)}，比你的目标少 {label(Math.min(delay,plan.sleepMinutes))}。</p>
          <p>若能调整起床时间，到 {wallTime(earliestBed+plan.sleepMinutes*60000,timezone).replace('T',' ')} 起床可保留原时长。若起床固定，需要把收工时间提前 {label(delay)}。</p></>}</div>
      {instant && delay>0 && <Button onClick={openTasks}>去清单选择可改期的事</Button>}
    </div>
  </Panel>;
}
