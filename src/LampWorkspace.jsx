import { dateLabel } from './calendar-labels';
import {useEffect,useRef,useState} from 'react';
import {Button,Heading,Panel} from './kit';
import {isCurrentPlayer,newKey,playerPath,request} from './api';
import LampConsole from './LampConsole';
import LampAutomation from './LampAutomation';
import RhythmTradeoff from './RhythmTradeoff';
import RhythmProfile from './RhythmProfile';
import {ObservationRow} from './RhythmObservation';
import './lamp-workspace.css';

const clock = value => value?.slice(11,16);
function hours(minutes) {
  return [Math.floor(minutes/60) && Math.floor(minutes/60)+' 小时',minutes%60 && minutes%60+' 分钟'].filter(Boolean).join(' ') || '0 分钟';
}
export default function LampWorkspace({session,login,go}) {
  return session ? <Workspace key={session.id} owner={session.id} go={go}/> :
    <><p>登录后保存自己的作息，连接一盏虚拟台灯。</p><Button onClick={login}>登录后使用作息与台灯</Button></>;
}
function Workspace({owner,go}) {
  const [data,setData]=useState(null),[lamp,setLamp]=useState(null);
  const [issue,setIssue]=useState(''),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0);
  const [weather,setWeather]=useState(null),[weatherBusy,setWeatherBusy]=useState(false);
  const [previewUntil,setPreviewUntil]=useState(0),[clockNow,setClockNow]=useState(Date.now);
  const live=useRef(false),loading=useRef(0),pending=useRef(false),attempt=useRef(null);
  async function load(){
    const seq=++loading.current;
    const get=path=>request(playerPath+path,undefined,undefined,{expectedIdentity:owner});
    const route=previewUntil>Date.now() ? 'rhythm/state?wake=tomorrow' : 'rhythm/state';
    const [rhythm,device]=await Promise.all([get(route),get('lamp/state')]);
    if(live.current && seq===loading.current && isCurrentPlayer(owner)) {setData(rhythm);setLamp(device);setClockNow(Date.now());}
  }
  useEffect(()=>{
    live.current=true;
    load().catch(e=>{if(live.current && !e.sessionChanged) setIssue(e.message);});
    return ()=>{live.current=false;loading.current++;};
  },[owner,refresh,previewUntil]);
  useEffect(()=>{
    if(!data?.plan) return;
    const date=new Intl.DateTimeFormat('en-CA',{timeZone:data.timezone});
    let previous=Date.now();
    const boundaries=[data.plan.windDownAt,data.plan.bedAt,data.plan.wakeAt,data.plan.todayWakeAt].map(Date.parse);
    const visible=()=>{if(document.visibilityState==='visible') setRefresh(n=>n+1);};
    const timer=setInterval(()=>{
      const now=Date.now();
      if(document.visibilityState==='visible' && Date.parse(data.plan.bedAt)<=now) setClockNow(now);
      if(date.format(now)!==date.format(previous) || boundaries.some(at=>previous<at && at<=now)) visible();
      previous=now;
    },30_000);
    document.addEventListener('visibilitychange',visible);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
  },[data?.plan?.windDownAt,data?.plan?.bedAt,data?.plan?.wakeAt,data?.plan?.todayWakeAt,data?.timezone]);
  const latest=lamp?.commands?.[0];
  useEffect(()=>{
    if(!latest || !['pending','delivered'].includes(latest.status)) return;
    const untilExpiry=Date.parse(latest.expiresAt)-Date.now();
    const timer=setTimeout(()=>setRefresh(n=>n+1),Math.max(250,untilExpiry+100));
    return ()=>clearTimeout(timer);
  },[latest?.id,latest?.status,latest?.expiresAt]);
  async function run(route,body) {
    if(pending.current || !isCurrentPlayer(owner)) return false;
    const sig=JSON.stringify([route,body]);
    if(attempt.current?.sig!==sig) attempt.current={sig,key:newKey()};
    pending.current=true;setBusy(true);setIssue('');
    try {
      await request(playerPath+route,body,attempt.current.key,{expectedIdentity:owner});
      attempt.current=null;
      await load();
      return true;
    } catch(e) {
      if(live.current && isCurrentPlayer(owner) && !e.sessionChanged) {
        setIssue(e.message);
        if(e.status && e.status<500) attempt.current=null;
        if(e.status===409) await load().catch(()=>{});
      }
      return false;
    } finally {pending.current=false;if(live.current) setBusy(false);}
  }
  async function checkWeather() {
    setWeatherBusy(true);setIssue('');
    try {
      const out=await request(playerPath+'rhythm/weather',undefined,undefined,{expectedIdentity:owner});
      if(live.current && isCurrentPlayer(owner)) setWeather(out);
    } catch(e){if(live.current && !e.sessionChanged) setIssue(e.message);}
    finally {if(live.current) setWeatherBusy(false);}
  }
  const plan=data?.plan,device=lamp?.device;
  const sameDayWake=plan?.canPlanTomorrow && plan.wakeAt===plan.todayWakeAt;
  const remaining=plan && Math.min(plan.remainingMinutes,Math.max(0,Math.floor((Date.parse(plan.wakeAt)-clockNow)/60000)));
  const weatherNow=weather && weather.regionKey===data?.settings.regionKey &&
    weather.day===new Intl.DateTimeFormat('en-CA',{timeZone:data.timezone}).format(new Date());
  return <div className="lamp-workspace">
    {issue && <div role="alert">{issue} <button className="text-action" onClick={()=>{setIssue('');setRefresh(n=>n+1);}}>重新读取</button></div>}
    {!data || !lamp ? !issue && <p role="status">正在读取作息与设备…</p> : <>
      <section className="lamp-section" aria-label="作息安排">
        <Heading title={plan ? (sameDayWake ? '本次睡眠安排' : '今晚的安排') : '设置作息'}/>
        {plan ? <>
          <div className="rhythm-times">{[[plan.windDownLocal,'开始收尾'],[plan.bedLocal,'预留上床'],[plan.wakeLocal,'目标起床']].map(([v,label])=>
            <div key={label}><small>{label}</small><time dateTime={v}>{clock(v)}</time><small>{dateLabel(v)}</small></div>)}</div>
          <p>预留 {hours(plan.sleepMinutes)} · {data.timezone}</p>
          {remaining<plan.sleepMinutes && <p>若现在就准备睡觉，到目标起床时刻还可预留{remaining ? '约 '+hours(remaining) : '不足 1 分钟'}。</p>}
          {plan.canPlanTomorrow && <Button disabled={busy} onClick={()=>setPreviewUntil(sameDayWake ? Date.parse(plan.todayWakeAt) : 0)}>
            {sameDayWake ? '查看下一晚' : '返回最近一次起床安排'}
          </Button>}
          {plan.reasons.length>0 && <ul>{plan.reasons.map((reason,i)=><li key={reason.kind+i}>{reason.text}</li>)}</ul>}
          {plan.cautions.map((text,i)=><p className="hint" key={i}>{text}</p>)}
          <RhythmTradeoff key={plan.windDownAt} plan={plan} timezone={data.timezone} openTasks={()=>go('tasks')}/>
          <div className="actions"><Button onClick={()=>go('tasks')}>查看待办安排</Button>
            {device?.grants.control && !device.manualOverride &&
              <Button disabled={busy} onClick={()=>run('lamp/scene',{deviceId:device.id,scene:'relax'})}>预演收尾灯光</Button>}</div>
          {data.settings.regionKey && <div className="lamp-weather">
            <Button disabled={weatherBusy} onClick={checkWeather}>{weatherBusy?'正在查询…':'查看城市天气与日落'}</Button>
            {weatherNow && <p role="status">{weather.weather ? [weather.weather.regionLabel,weather.weather.day,weather.weather.summary,
              weather.weather.sunsetLocal && '日落 '+(weather.weather.sunsetDate && weather.weather.sunsetDate!==weather.day ? weather.weather.sunsetDate+' ' : '')+weather.weather.sunsetLocal].filter(Boolean).join(' · ') : '城市天气暂缺，作息安排仍可使用。'}
              {' '}<a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a>
              {weather.weather?.sunsetLocal && plan.windDownLocal.slice(0,10)===(weather.weather.sunsetDate || weather.day) && <><br/>{plan.windDownLocal < (weather.weather.sunsetDate || weather.day)+'T'+weather.weather.sunsetLocal
                ? '你的收尾时间早于当地日落，可先看窗边是否仍亮，再选择灯光。'
                : '你的收尾时间在当地日落之后，可结合桌边实际亮度预演睡前灯光。'}</>}
            </p>}</div>}
          <Panel label="调整作息和数据权限"><RhythmProfile key={data.settings.version} data={data} owner={owner} run={run} busy={busy}/></Panel>
        </> : <RhythmProfile key={data.settings.version} data={data} owner={owner} run={run} busy={busy}/>}
      </section>
      <LampConsole state={lamp} run={run} busy={busy}/>
      {device && <LampAutomation key={device.id} owner={owner} device={device} plan={plan} zone={data.timezone} run={run} onDevice={setLamp}/>}
      {data.settings.enabled && <section className="lamp-section">
        <Heading title="我的作息数据"/>
        {data.settings.grants.voice && <><h3>语音观察</h3>
          {data.observations.length ? data.observations.map(row=><ObservationRow key={row.id+':'+row.version} row={row} run={run} busy={busy} zone={data.timezone}/>) :
            <p>打开语音所在的对话，在「对话设置 → 选取作息观察」中选择原话。</p>}</>}
        <div className="actions"><Button onClick={()=>go('connections')}>数据连接与导出</Button></div>
        <Panel label="清除作息数据"><p>清除这份作息设置、数据授权和语音观察。源对话和原有健康记录仍可在各自的入口管理。</p>
          <Button disabled={busy} onClick={()=>run('rhythm/clear',{version:data.settings.version})}>清除我的作息数据</Button></Panel>
      </section>}
    </>}
  </div>;
}
