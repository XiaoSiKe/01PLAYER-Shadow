import {useState} from 'react';
import {bytes,duration,formatNumber,opsDate,unit,usedPercent,useOpsResource} from './operations-data';

export function ReadNotice({resource,empty}) {
  if (resource.error) return <p className="ops-notice" role="alert">{resource.data ? '暂时无法更新，以下为上次读取的数据。' : '运营数据暂时无法读取。'}
    {' '}{resource.error} <button type="button" onClick={resource.retry}>重试</button></p>;
  if (!resource.data) return <p className="ops-note" role="status">正在读取…</p>;
  if (empty && !resource.data.items?.length) return <p className="ops-note">{empty}</p>;
  return null;
}
export function More({resource,label='继续加载'}) {
  return resource.data?.nextBefore != null && <button className="ops-more" type="button" disabled={resource.loading} onClick={resource.more}>
    {resource.loading ? '正在读取…' : label}</button>;
}
function Stat({label,value,detail}) {
  return <div className="ops-stat"><dt>{label}</dt><dd>{value}</dd><small>{detail}</small></div>;
}
const metrics={
  cpu:{name:'CPU 使用率',suffix:'%',value:h=>h.host?.cpuPercent},
  memory:{name:'内存使用率',suffix:'%',value:h=>usedPercent(h.host?.memoryTotalBytes,h.host?.memoryAvailableBytes)},
  db:{name:'数据库读取延迟',suffix:' ms',value:h=>h.database?.readMs},
};
function Chart({samples,metric}) {
  const {value,name,suffix}=metrics[metric];
  const rows=samples.map(sample=>({at:Date.parse(sample.at),v:sample.health && value(sample.health)}))
    .filter(row=>Number.isFinite(row.at)).sort((a,b)=>a.at-b.at);
  const valid=rows.filter(row=>Number.isFinite(row.v));
  if (!valid.length) return <p className="ops-note">{metric==='cpu' && rows.length===1
    ? '首个采样建立 CPU 基线，下一次采样后可计算使用率。' : '这个时段还没有'+name+'采样。'}</p>;
  const low=rows[0].at,high=rows.at(-1).at;
  const max=suffix==='%' ? Math.max(100,...valid.map(row=>row.v)) : Math.max(.1,...valid.map(row=>row.v));
  const x=at=> low===high ? 250 : 3+(at-low)/(high-low)*494;
  const y=v=> 97-(Math.max(0,v)/max)*92;
  let pen=false;
  const line=rows.map(row=>{
    if (!Number.isFinite(row.v)) {pen=false;return '';}
    const cmd=pen?'L':'M';pen=true;return cmd+x(row.at).toFixed(2)+','+y(row.v).toFixed(2);
  }).join(' ');
  return <figure className="ops-chart">
    <figcaption>{name}<span>最近 {unit(valid.at(-1).v,suffix,2)} · 最高 {unit(Math.max(...valid.map(row=>row.v)),suffix,2)}</span></figcaption>
    <div className="ops-plot">
      <div className="ops-axis"><span>{formatNumber(max,2)}</span><span>0</span></div>
      <svg viewBox="0 0 500 100" preserveAspectRatio="none" role="img" aria-label={name+'趋势，'+valid.length+' 个有效采样'}>
        {[5,51,97].map(y=><line key={y} x1="0" x2="500" y1={y} y2={y} vectorEffect="non-scaling-stroke"/>)}
        <path d={line} fill="none" vectorEffect="non-scaling-stroke"/>
        {valid.length===1 && <circle cx={x(valid[0].at)} cy={y(valid[0].v)} r="2.5"/>}
      </svg>
    </div>
    <div className="ops-ticks"><time>{opsDate(new Date(low).toISOString(),true)}</time><time>{opsDate(new Date(high).toISOString(),true)}</time></div>
  </figure>;
}
const details=(pairs)=><dl className="ops-facts">{pairs.map(([key,val])=><div key={key}><dt>{key}</dt><dd>{val}</dd></div>)}</dl>;
const backupStates={ok:'已备份',available:'已备份',healthy:'已备份',missing:'未找到备份',none:'未找到备份',stale:'备份已过期',
  unavailable:'无法读取',error:'检查失败',unknown:'未知'};
const checkStates={ok:'通过',error:'异常',failed:'异常',pending:'等待检查',unknown:'未知',skipped:'未执行',not_run:'未执行'};
export default function OperationsHealth({overview,scope,revision,busy,act}) {
  const [range,setRange]=useState('24h');
  const [metric,setMetric]=useState('cpu');
  const samples=useOpsResource('samples?bucket=true&limit=60&range='+range,scope,revision);
  const sample=overview.sample,health=sample?.health;
  const host=health?.host ?? {},proc=health?.process ?? {},db=health?.database ?? {},backup=health?.backup ?? {};
  const stale=sample && Date.now()-Date.parse(sample.at) > (overview.config.sampleIntervalSeconds*3+10)*1000;
  return <>
    <header className="ops-section-head"><div><h2>服务器与数据库</h2><p>{sample ? '最近采样 '+opsDate(sample.at) : '尚无采样记录'}
      {stale && <strong className="ops-warn"> · 采样已过期</strong>}</p></div>
      <button type="button" className="ops-button" disabled={busy} onClick={()=>act('sample',{},'采样已完成。')}>立即采样</button></header>
    {sample && sample.status!=='ok' && <p className="ops-notice" role="status">{sample.status==='error' ? '最近采样存在错误。' : '最近采样有告警。'} {Array.isArray(health?.issues) && health.issues.length ? health.issues.join('；')+'。' : '可在监控日志核对原因。'}</p>}
    {health && <dl className="ops-stats">
      <Stat label="主机 CPU" value={unit(host.cpuPercent,'%')} detail={'进程 CPU '+unit(proc.cpuPercent,'%')}/>
      <Stat label="内存使用率" value={unit(usedPercent(host.memoryTotalBytes,host.memoryAvailableBytes),'%')} detail={'可用 '+bytes(host.memoryAvailableBytes)+' / '+bytes(host.memoryTotalBytes)}/>
      <Stat label="磁盘使用率" value={unit(usedPercent(host.diskTotalBytes,host.diskAvailableBytes),'%')} detail={'可用 '+bytes(host.diskAvailableBytes)+' / '+bytes(host.diskTotalBytes)}/>
      <Stat label="SQLite 读取" value={unit(db.readMs,' ms',2)} detail={db.ok===true?'最近读检查通过':db.ok===false?'最近读检查失败':'未采集'}/>
    </dl>}
    <section className="ops-block" aria-label="资源趋势"><div className="ops-section-head"><h2>资源趋势</h2>
      <div className="ops-inline"><label>指标<select value={metric} onChange={e=>setMetric(e.target.value)}>{Object.entries(metrics).map(([key,m])=><option key={key} value={key}>{m.name}</option>)}</select></label>
      <label>时间范围<select value={range} onChange={e=>setRange(e.target.value)}>{[['24h','24 小时'],['7d','7 天'],['30d','30 天']].map(([key,n])=><option key={key} value={key}>{n}</option>)}</select></label></div></div>
      <ReadNotice resource={samples}/>{samples.data && <Chart samples={samples.data.items} metric={metric}/>}</section>
    {health && <div className="ops-pair">
      <section className="ops-block"><h2>服务进程</h2>{details([['运行时间',duration(proc.uptimeSeconds)],['常驻内存',bytes(proc.rssBytes)],
        ['JS 堆已用',bytes(proc.heapUsedBytes)],['事件循环延迟 P95',unit(proc.eventLoopP95Ms,' ms',2)]])}</section>
      <section className="ops-block"><h2>数据库与备份</h2>{details([['数据库 / WAL',bytes(db.fileBytes)+' / '+bytes(db.walBytes)],['日志模式',db.journalMode?.toUpperCase() || '未采集'],
        ['数据库迁移',Number.isFinite(db.appliedMigrations) ? db.appliedMigrations+' / '+(db.expectedMigrations ?? '—')+(db.migrationsCurrent?' · 已同步':' · 待核对') : '未采集'],
        ['快速校验',(checkStates[db.quickCheck?.status] ?? db.quickCheck?.status ?? '未执行')+(db.quickCheck?.checkedAt?' · '+opsDate(db.quickCheck.checkedAt,true):'')],
        ['最近备份',backup.latestAt ? opsDate(backup.latestAt) : backupStates[backup.status] ?? backup.status ?? '未采集']])}</section>
    </div>}
  </>;
}
