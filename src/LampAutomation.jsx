import {calendarText} from './calendar-labels';
import {useEffect,useRef,useState} from 'react';
import {Button,Heading} from './kit';
import {isCurrentPlayer,newKey,playerPath,request,wallInstants,wallTime} from './api';

const states={
  armed:'等待执行',queued:'已下发，等待灯端回执',applied:'灯端已执行',rescheduled:'已改期',
  cancelled:'已取消',manual:'手动接管',missed:'已错过',
};
const reasons={offline:'设备连接已中断',late:'已超过执行窗口',restart:'执行期间服务重启',expired:'指令已过期',
  revoked:'控制授权已撤回',manual:'设备手动接管','rhythm-disabled':'作息已关闭','rhythm-cleared':'作息已清除'};
const active=row=>row && ['armed','queued'].includes(row.status);
function localOptions(value,zone) {
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::[0-5]\d)?$/.test(value)) return [];
  return wallInstants(value.slice(0,16),zone).map(iso=>new Date(Date.parse(iso)+Number(value.slice(17)||0)*1000).toISOString());
}
function display(at,zone) {
  return calendarText(new Date(at).toLocaleString('zh-CN',{timeZone:zone,month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}));
}
function historyLabel(row) {
  if(row.appliedAt && row.status!=='applied') return '灯端已执行，回执迟到';
  if(!row.appliedAt && row.checkedAt) return row.status==='queued' ? '执行许可已发出，等待回执' : '已停止派发，灯端结果待核实';
  return states[row.status] || row.status;
}
function ScheduleForm({plan,zone,schedule,busy,ready,submit}) {
  const starting=active(schedule) ? schedule.dueAt : plan.windDownAt;
  const [value,setValue]=useState(()=>wallTime(starting,zone)+':'+starting.slice(17,19));
  const [fold,setFold]=useState(starting);
  const options=localOptions(value,zone);
  const dueAt=options.length===1 ? options[0] : options.find(iso=>iso===fold);
  const inRange=dueAt && Date.parse(dueAt)>Date.now() && Date.parse(dueAt)<Date.parse(plan.wakeAt);
  return <form className="rhythm-form" onSubmit={e=>{
    e.preventDefault();
    if(ready && inRange) submit('schedule',{dueAt,windDownAt:plan.windDownAt,wakeDate:plan.date,timezone:zone});
  }}>
    <label>本次亮灯时间<input type="datetime-local" step="1" required value={value}
      onChange={e=>{setValue(e.target.value);setFold('');}}/></label>
    {options.length>1 && <label>当天时钟回拨，请选择时刻<select value={dueAt || ''} onChange={e=>setFold(e.target.value)}>
      <option value="">选择时刻</option>{options.map(iso=><option key={iso} value={iso}>{iso} UTC</option>)}</select></label>}
    <small>睡前放松 · {zone}。仅执行这一次，确认后可关闭网页。修改作息建议后，可在这里改期。</small>
    {!inRange && <small>请选择当前时刻之后、目标起床之前的有效时间。</small>}
    <Button kind="primary" type="submit" disabled={busy || !ready || !inRange || (active(schedule) && schedule.dueAt===dueAt)}>
      {active(schedule)?'确认改期':'确认定时调光'}</Button>
  </form>;
}

export default function LampAutomation({owner,device,plan,zone,run,onDevice}) {
  const [snapshot,setSnapshot]=useState(null),[code,setCode]=useState(null),[error,setError]=useState('');
  const [busy,setBusy]=useState(false),[revision,refresh]=useState(0);
  const lock=useRef(false);
  const paired=Boolean(device.link?.paired),id=device.id;
  useEffect(()=>{
    let live=true,inFlight=false;
    const controller=new AbortController();
    async function read() {
      if(inFlight || document.visibilityState==='hidden') return;
      inFlight=true;
      const opts={expectedIdentity:owner,signal:controller.signal};
      try {
        const current=await request(playerPath+'lamp/state',undefined,undefined,opts);
        if(!live || !isCurrentPlayer(owner)) return;
        onDevice(current);
        if(current.device?.id!==id) return;
        const history=await request(playerPath+'lamp/schedule?'+new URLSearchParams({deviceId:id}),undefined,undefined,opts);
        if(live && isCurrentPlayer(owner)) {setSnapshot(history);setError('');}
      } catch(e){if(live && !e.sessionChanged && !controller.signal.aborted) setError(e.message);}
      finally {inFlight=false;}
    }
    void read();
    const timer=(paired || code) && setInterval(read,3000);
    document.addEventListener('visibilitychange',read);
    return ()=>{live=false;controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',read);};
  },[owner,id,paired,Boolean(code),revision,onDevice]);
  useEffect(()=>{
    if(!code) return;
    const timer=setTimeout(()=>setCode(null),Math.max(0,Date.parse(code.expiresAt)-Date.now()));
    return ()=>clearTimeout(timer);
  },[code]);
  const schedule=snapshot?.schedule;
  async function issueCode() {
    if(lock.current) return;
    lock.current=true;setBusy(true);setError('');
    try {
      const result=await request(playerPath+'lamp/pair-code',{deviceId:id},newKey(),{expectedIdentity:owner});
      if(isCurrentPlayer(owner)) setCode({...result,replacement:paired});
    } catch(e){if(!e.sessionChanged) setError(e.message);}
    finally {lock.current=false;setBusy(false);}
  }
  async function submit(action,body={}) {
    if(lock.current || !snapshot) return;
    lock.current=true;setBusy(true);
    try {await run('lamp/'+action,{...body,deviceId:id,expectedRevision:schedule?.revision ?? 0});}
    finally {lock.current=false;setBusy(false);refresh(n=>n+1);}
  }
  return <section className="lamp-section" aria-label="独立台灯与定时调光">
    <Heading title="独立台灯与定时调光"/>
    <p role="status">{paired ? device.link.online?'独立台灯在线':'独立台灯离线' : '等待独立台灯配对'}</p>
    {(!paired || code?.replacement) && <div className="lamp-controls">
      {!paired && <Button disabled={busy} onClick={issueCode}>{code?'重新生成配对码':'生成配对码'}</Button>}
      {code && <div><label>一次性配对码 <output aria-label="一次性配对码">{code.pairCode}</output></label>
        <small> 输入模拟器后回到此页。{display(code.expiresAt,zone)} 过期。</small>
        <button className="text-action" type="button" onClick={()=>setCode(null)}>隐藏配对码</button></div>}
    </div>}
    {paired && <details><summary>更换设备凭证</summary><p>新模拟灯完成配对时，原设备凭证失效。</p>
      <Button disabled={busy} onClick={issueCode}>为替换设备生成配对码</Button></details>}
    {error && <p role="alert">{error} <button type="button" onClick={()=>refresh(n=>n+1)}>重读设备状态</button></p>}
    {paired && <>
      {!device.grants.control && <p>在台灯面板开启「允许下发灯光指令」后即可安排调光。</p>}
      {device.manualOverride && <p>灯端已手动接管。在设备上恢复场景控制后，可以重新确认安排。</p>}
      {!plan && <p>先确认起床时间和预留睡眠时长，再为这次作息安排灯光。</p>}
      {plan && <ScheduleForm key={[plan.windDownAt,active(schedule)?schedule.confirmationRevision:'new'].join('/')} plan={plan} zone={zone} schedule={schedule}
        busy={busy} ready={Boolean(snapshot) && device.grants.control && !device.manualOverride} submit={submit}/>}
      {active(schedule) && <Button disabled={busy} onClick={()=>submit('cancel-schedule')}>取消本次调光</Button>}
    </>}
    {snapshot?.history.length>0 && <div className="lamp-history"><h3>定时执行记录</h3>
      <ol>{snapshot.history.map(row=><li key={row.confirmationRevision}>
        <strong>{display(row.dueAt,row.timezone)} · {historyLabel(row)}</strong>
        {row.appliedAt ? <small>灯端确认已调光 · 执行时间上界 {display(row.appliedAt,row.timezone)}</small> : row.queuedAt && <small>已下发，尚无灯端执行回执</small>}
        {row.receivedAt && <small>服务收到回执 {display(row.receivedAt,row.timezone)}</small>}
        {reasons[row.reason] && <small>{reasons[row.reason]}</small>}
      </li>)}</ol></div>}
  </section>;
}
