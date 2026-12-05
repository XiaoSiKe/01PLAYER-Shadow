import {useState} from 'react';
import {Button} from './kit';
import {playerPath,request} from './api';

const grants={sleep:'近期睡眠记录',wellbeing:'近期精力与恢复自评',training:'近七天训练',tasks:'今天和逾期的计划',voice:'我确认的短期语音观察'};
export default function RhythmProfile({data,owner,run,busy}) {
  const [settings,setSettings]=useState(data.settings);
  const [sleepHours,setSleepHours]=useState(String(Math.floor(data.settings.sleepMinutes/60)));
  const [sleepMins,setSleepMins]=useState(String(data.settings.sleepMinutes%60));
  const [query,setQuery]=useState('');
  const [options,setOptions]=useState(data.regions || []);
  const [searching,setSearching]=useState(false);
  const [error,setError]=useState('');
  const set=(key,value)=>setSettings(s=>({...s,[key]:value}));
  async function findCity() {
    setError('');setSearching(true);
    try {
      const result=await request(playerPath+'rhythm/regions?'+new URLSearchParams({q:query.trim()}),undefined,undefined,{expectedIdentity:owner});
      setOptions([...new Map([...(data.regions||[]),...result.regions].map(r=>[r.key,r])).values()]);
      if (!result.regions.length) setError('没有找到这座城市，可继续使用作息安排。');
    } catch(e) {if (!e.sessionChanged) setError(e.message);}
    finally {setSearching(false);}
  }
  return <form className="rhythm-form" onSubmit={e=>{
    e.preventDefault();
    const duration=Number(sleepHours)*60+Number(sleepMins);
    if(duration<=0 || duration>1440){setError('请选择 1 分钟到 24 小时的预留时长。');return;}
    run('rhythm/settings',{...settings,enabled:true,sleepMinutes:duration});
  }}>
    <div className="lamp-controls">
      <label>希望几点起床<input required type="time" value={settings.wakeTime} onChange={e=>set('wakeTime',e.target.value)}/></label>
      <fieldset className="rhythm-duration"><legend>预留睡眠时长</legend>
        <label><input aria-label="睡眠小时" required type="number" min="0" max="24" value={sleepHours} onChange={e=>setSleepHours(e.target.value)}/>小时</label>
        <label><input aria-label="额外分钟" required type="number" min="0" max="59" value={sleepMins} onChange={e=>setSleepMins(e.target.value)}/>分钟</label>
      </fieldset>
    </div>
    <p className="hint">档案时区 {data.timezone}。按你想预留的时长倒推上床时间。</p>
    <details><summary>选择可参考的数据和城市</summary>
      <fieldset className="lamp-consents"><legend>允许作息参考</legend>
        {Object.entries(grants).map(([key,label])=><label key={key}>
          <input type="checkbox" checked={Boolean(settings.grants[key])} onChange={e=>set('grants',{...settings.grants,[key]:e.target.checked})}/>{label}
        </label>)}
      </fieldset>
      <label>天气城市<select value={settings.regionKey} onChange={e=>set('regionKey',e.target.value)}>
        <option value="">不使用城市天气</option>
        {settings.regionKey && !options.some(o=>o.key===settings.regionKey) && <option value={settings.regionKey}>已选择的城市</option>}
        {options.map(r=><option key={r.key} value={r.key}>{r.label}</option>)}
      </select></label>
      <div className="lamp-controls"><label>查找其他城市<input type="search" value={query} onChange={e=>setQuery(e.target.value)} maxLength={48}/></label>
        <Button disabled={searching || !query.trim()} onClick={findCity}>{searching?'正在查找…':'查找城市'}</Button></div>
      <p className="hint">城市名称在本地查找。点「查看城市天气与日落」时，才向 Open-Meteo 查询城市级天气。</p>
    </details>
    {error && <p role="status">{error}</p>}
    <Button type="submit" kind="primary" disabled={busy}>{data.settings.enabled?'保存作息设置':'生成我的作息安排'}</Button>
  </form>;
}
