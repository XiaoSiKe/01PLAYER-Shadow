import {useCallback,useEffect,useRef,useState} from 'react';
import {categoryNames,levelNames,opsDate,opsRequest,useOpsResource} from './operations-data';
import OperationsHealth,{ReadNotice,More} from './OperationsHealth';
import OperationsUpdates from './OperationsUpdates';
import OperationsQueue from './OperationsQueue';
import {newKey} from './api';
import {Icon} from './icons';
import {calendarText} from './calendar-labels';
import './operations.css';

const tabs={health:'运行概览',queue:'待处理',updates:'依赖更新',logs:'监控日志'};
const tabIcons={health:'chart',queue:'manage-list',updates:'branch',logs:'history'};
function SiteActivity({business,onReview}) {
  if (!business) return null;
  const metrics=[['已建档玩家',business.players],['未完成计划',business.openTasks],['排队委托',business.queuedJobs],['执行中委托',business.runningJobs]];
  return <section className="ops-block"><div className="ops-section-head"><h2>站点业务</h2><div className="ops-links">
    <button className="ops-link" type="button" onClick={onReview}>查看待审事项 <Icon name="arrow" size={16}/></button>
  </div></div><dl className="ops-business">{metrics.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{Number.isFinite(value)?value.toLocaleString('zh-CN'):'未采集'}</dd></div>)}</dl></section>;
}
function externalLink(value) {
  try {
    const url=new URL(value);
    if (!url.username && !url.password && ['https:','http:'].includes(url.protocol)) return url.href;
  } catch { /* No configured link. */ }
}
function Alerts({external,scope,revision}) {
  const alerts=useOpsResource(external?.enabled?'alerts':null,scope,revision);
  const grafana=externalLink(external?.grafanaUrl);
  return <section className="ops-block"><div className="ops-section-head"><h2>外部监控</h2>
    {grafana && <a className="ops-link" href={grafana} target="_blank" rel="noreferrer">打开 Grafana ↗</a>}</div>
    {!external?.enabled ? <p className="ops-note">此实例尚未配置外部告警服务。</p> :
      <><ReadNotice resource={alerts}/>
      {alerts.data && <>{alerts.data.available ? (alerts.data.items.length ? <ul className="ops-records">{alerts.data.items.map((a,i)=>
        <li key={a.name+'-'+a.activeAt+'-'+i}><div><strong>{a.name}</strong><small>{a.severity} · {a.state} · {opsDate(a.activeAt)}</small><p>{a.summary}</p></div></li>)}</ul>
        : <p>当前没有活动告警。</p>) : <p role="status" className="ops-notice">外部告警服务暂不可达。{alerts.data.error}</p>}
        <small className="ops-note">核对时间　{opsDate(alerts.data.checkedAt)}</small></>}</>}
  </section>;
}
const logDay=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'long',day:'numeric'});
const logTime=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});

function EventList({items}) {
  const days=new Map();
  for (const item of items) {
    const day=calendarText(logDay.format(new Date(item.at)));
    if (!days.has(day)) days.set(day,[]);
    days.get(day).push(item);
  }
  return Array.from(days,([day,events])=><section key={day} className="ops-day" aria-label={day}>
    <h3>{day}</h3>
    <ol className="ops-log">{events.map(item=><li key={item.id}>
      <time dateTime={item.at}>{logTime.format(new Date(item.at))}</time>
      <span data-level={item.level}>{levelNames[item.level]??item.level}</span>
      <span className="ops-category">{categoryNames[item.category]??item.category}</span>
      <p>{item.message}</p>
    </li>)}</ol>
  </section>);
}
function Logs({scope,revision}) {
  const defaults={level:'',category:'',q:'',from:'',to:''};
  const [fields,setFields]=useState(defaults);
  const [query,setQuery]=useState('limit=30');
  const [error,setError]=useState('');
  function reset() {
    setFields(defaults);
    setQuery('limit=30');
    setError('');
  }
  const logs=useOpsResource('logs?'+query,scope,revision);
  function filter(event) {
    event.preventDefault();
    if (fields.from && fields.to && fields.from>fields.to) {setError('结束时间需晚于开始时间。');return;}
    const params=new URLSearchParams({limit:'30'});
    for (const [key,value] of Object.entries(fields)) if (value.trim()) params.set(key,
      key==='from'||key==='to' ? new Date(value).toISOString() : value.trim());
    setError('');setQuery(params.toString());
  }
  return <section aria-label="运行事件">
    <form className="ops-filters ops-log-filters" onSubmit={filter}>
      <label>搜索日志<input type="search" placeholder="关键词" maxLength={120} value={fields.q} onChange={e=>setFields({...fields,q:e.target.value})}/></label>
      <label>级别<select value={fields.level} onChange={e=>setFields({...fields,level:e.target.value})}><option value="">全部</option>
        {Object.entries(levelNames).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <label>分类<select value={fields.category} onChange={e=>setFields({...fields,category:e.target.value})}><option value="">全部</option>
        {Object.entries(categoryNames).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <details className="ops-date-filter"><summary>时间范围{(fields.from || fields.to) && ' · 已指定'}</summary><div>
      <label>开始时间<input type="datetime-local" value={fields.from} onChange={e=>setFields({...fields,from:e.target.value})}/></label>
      <label>结束时间<input type="datetime-local" value={fields.to} onChange={e=>setFields({...fields,to:e.target.value})}/></label>
      </div></details>
      <button type="submit" className="ops-button">筛选日志</button>
      {(query!=='limit=30' || Object.values(fields).some(Boolean)) && <button type="button" className="ops-link" onClick={reset}>清除筛选</button>}
    </form>
    {error && <p className="ops-notice" role="alert">{error}</p>}<ReadNotice resource={logs} empty="没有符合条件的日志。"/>
    {logs.data?.items.length>0 && <EventList items={logs.data.items}/>}
    <More resource={logs} label="更早的日志"/></section>;
}
function Board({scope,tab,setTab,scanIntent,scanStorageKey}) {
  const running=useRef(false);
  const [revision,refresh]=useState(0);
  const [pulse,tick]=useState(0);
  const [busy,setBusy]=useState(false);
  const [feedback,setFeedback]=useState('');
  const [failure,setFailure]=useState('');
  const overview=useOpsResource('overview',scope,revision+'/'+pulse);
  const active=Boolean(overview.data?.activeScan);
  useEffect(()=>{
    const interval=setInterval(()=>tick(n=>n+1),active?4000:30000);
    return ()=>clearInterval(interval);
  },[active]);
  async function act(op,body,success) {
    if (running.current) return;
    running.current=true;
    if (op==='scan' && !scanIntent.current) {
      try {scanIntent.current=sessionStorage.getItem(scanStorageKey);} catch {}
      scanIntent.current ??= newKey();
      try {sessionStorage.setItem(scanStorageKey,scanIntent.current);} catch {}
    }
    setBusy(true);setFeedback('');setFailure('');
    try {
      const response=await opsRequest(op,scope.owner,body,undefined,op==='scan' ? scanIntent.current : undefined);
      if (op==='scan') {
        if (!response?.accepted || !Number.isSafeInteger(response.run?.id)) throw Error('尚未核对到扫描回执，重试会沿用同一操作编号。');
        scanIntent.current=null;
        try {sessionStorage.removeItem(scanStorageKey);} catch {}
      }
      setFeedback(success);
      refresh(n=>n+1);
    } catch(e) {
      if (!e.sessionChanged) {
        if (e.status===401 || e.status===403) scope.deny(e.status);
        else setFailure(e.message || '操作未完成，请重试。');
      }
    } finally {running.current=false;setBusy(false);}
  }
  function switchTab(id) {
    setTab(id);
    setFeedback('');
    setFailure('');
    window.scrollTo(0,0);
  }
  return <div className="ops-layout">
    <aside className="ops-sidebar">
      <nav className="ops-tabs" aria-label="运营栏目">
        {Object.entries(tabs).map(([id,label])=><button type="button" key={id}
          aria-current={id===tab?'page':undefined} onClick={()=>switchTab(id)}>
          <Icon name={tabIcons[id]} size={18}/>{label}
        </button>)}
      </nav>
    </aside>
    <div className="ops-content">
    <header className="ops-heading"><h2>{tabs[tab]}</h2>
      <button className="ops-button ops-refresh" type="button" disabled={overview.loading || busy}
        onClick={()=>{setFeedback('');setFailure('');refresh(n=>n+1);}}>
        <Icon name="refresh" size={15}/>刷新数据
      </button>
    </header>
    <ReadNotice resource={overview}/>
    {feedback && <p role="status" className="ops-note">{feedback}</p>}{failure && <p role="alert" className="ops-notice">{failure}</p>}
    {tab==='queue' ? <OperationsQueue scope={scope} revision={revision}/> : tab==='logs' ?
      <Logs scope={scope} revision={revision}/> : overview.data && <>{tab==='health' ? <>
      <OperationsHealth overview={overview.data} scope={scope} busy={busy} act={act} revision={revision+'/'+pulse}/>
      <SiteActivity business={overview.data.business} onReview={()=>switchTab('queue')}/>
      <Alerts external={overview.data.external} scope={scope} revision={revision+'/'+pulse}/>
      </> : <OperationsUpdates overview={overview.data} scope={scope} revision={revision} busy={busy} act={act}/>}</>}
    </div>
  </div>;
}
function AdminScreen({owner}) {
  const scanIntent=useRef(null);
  const [denied,setDenied]=useState(null);
  const [tab,setTab]=useState('health');
  const [visible,setVisible]=useState(!document.hidden);
  const deny=useCallback(status=>setDenied(status),[]);
  useEffect(()=>{
    const visibility=()=>setVisible(!document.hidden);
    const hide=()=>setVisible(false);
    document.addEventListener('visibilitychange',visibility);
    window.addEventListener('pagehide',hide);window.addEventListener('pageshow',visibility);
    return ()=>{document.removeEventListener('visibilitychange',visibility);
      window.removeEventListener('pagehide',hide);window.removeEventListener('pageshow',visibility);};
  },[]);
  if (!visible) return null;
  if (denied) return <><p role="alert">管理员权限已失效，请重新核对账号。</p>
    <button type="button" className="ops-button" onClick={()=>setDenied(null)}>重新验证</button></>;
  return <Board scope={{owner,deny}} tab={tab} setTab={setTab} scanIntent={scanIntent} scanStorageKey={'01player-ops-scan:'+owner}/>;
}
export default function Operations({session,sessionCheck,login,retryTaskRead}) {
  if (sessionCheck==='ready' && session?.role==='admin') {
    return <div className="page-body ops-page"><AdminScreen key={session.id} owner={session.id}/></div>;
  }
  return <div className="page-body ops-page">
    <section className="ops-access" aria-label="管理员访问">
      <Icon name="key" size={24}/><h2>管理员访问</h2>
      {sessionCheck==='checking' ? <p role="status">正在核对管理权限…</p> : sessionCheck==='unavailable' ?
        <><p role="alert">账号服务暂不可达。</p><button type="button" className="ops-button" onClick={retryTaskRead}>重新连接</button></> :
        session ? <p role="status">此账号没有站点管理权限。</p> :
          <><p>使用零一玩家社区管理员账号进入运营后台。</p>
            <button type="button" className="ops-primary" onClick={login}>登录管理员账号</button></>}
    </section>
  </div>;
}
