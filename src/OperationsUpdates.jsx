import {useState} from 'react';
import {opsDate,scanStates,triggers,useOpsResource} from './operations-data';
import {More,ReadNotice} from './OperationsHealth';

function urlFor(base,fields) {
  const params=new URLSearchParams({limit:'30'});
  for (const [name,value] of Object.entries(fields)) if (value) params.set(name,value);
  return base+'?'+params;
}
function safeLink(value) {
  try { const u=new URL(value);return u.protocol==='https:' && !u.username && !u.password ? u.href : null; } catch {return null;}
}
function ScanSettings({config,busy,act,next}) {
  const [enabled,setEnabled]=useState(config.scanEnabled);
  const [hours,setHours]=useState(String(config.scanIntervalHours));
  const changed=enabled!==config.scanEnabled || Number(hours)!==config.scanIntervalHours;
  return <details className="ops-settings"><summary>检查计划</summary>
    <form onSubmit={event=>{event.preventDefault();void act('config',{scanEnabled:enabled,scanIntervalHours:Number(hours)},'检查计划已保存。');}}>
      <label className="ops-checkbox"><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/>启用定时检查</label>
      <label>间隔（小时）<input type="number" min="1" max="168" required value={hours} onChange={e=>setHours(e.target.value)}/></label>
      <p>下次检查　{config.scanEnabled ? opsDate(next) : '已停用'}</p>
      <button type="submit" disabled={busy || !changed} className="ops-primary">保存检查计划</button>
    </form></details>;
}
function Candidate({dsh}) {
  if (!dsh || !Object.keys(dsh).length) return <p className="ops-note">这次记录中没有 DSH 候选信息。</p>;
  const {verification,attempt}=dsh;
  const unmet=Boolean(dsh.missing?.length || dsh.incompatible?.length || dsh.error);
  const historicalPass=verification?.passed === true || (Array.isArray(verification?.passed) && verification.passed.length>0);
  const verifiedTarget=historicalPass && dsh.target && dsh.target===verification.target;
  const verdict=attempt?.status==='failed' ? '最近候选验证失败' : unmet ? '需要复核依赖'
    : verifiedTarget ? '该源码快照曾通过验证' : '等待候选验证';
  return <div className="ops-candidate">
    <div><h3>DSH 候选版本</h3><p className="ops-candidate-version">{dsh.target || '未取得候选'}</p>
      {dsh.cordis && <small>Cordis　{dsh.cordis}</small>}</div>
    <div><strong>{verdict}</strong>
      {dsh.error && <p>{dsh.error}</p>}
      {!!dsh.missing?.length && <p>缺失包　{dsh.missing.join('、')}</p>}
      {!!dsh.incompatible?.length && <p>兼容性问题　{dsh.incompatible.map(item=>typeof item==='string'?item:item.name || item.id || '版本不兼容').join('、')}</p>}
      {dsh.migrations?.length>0 && <p>迁移　{dsh.migrations.map(m=>m.from+' → '+m.to).join('、')}</p>}
      {historicalPass && verification?.checkedAt && <p>历史通过记录　{verification.target} · {opsDate(verification.checkedAt)}</p>}
      {historicalPass && verification?.patch && <a className="ops-link" download href={'/api/player/v1/ops/patch?file='+encodeURIComponent(verification.patch)}>下载该快照补丁</a>}
      {attempt && <p>最近验证尝试　{attempt.target || '未记录版本'} · {attempt.status} · {opsDate(attempt.checkedAt)}</p>}
    </div>
    {dsh.candidates?.length>0 && <details className="ops-candidate-history"><summary>历次候选目标 · {dsh.candidates.length}</summary>
      <ul className="ops-records">{dsh.candidates.map(item=><li key={item.target}><div><strong>{item.target}</strong>
        {item.attempt && <small>最近验证　{item.attempt.status} · {opsDate(item.attempt.checkedAt)}</small>}
        {item.verification?.checkedAt && <small>历史验证　{opsDate(item.verification.checkedAt)}</small>}</div>
        {item.verification?.patch && <a className="ops-link" download href={'/api/player/v1/ops/patch?file='+encodeURIComponent(item.verification.patch)}>下载历史补丁</a>}</li>)}</ul>
    </details>}</div>;
}
function SourceTable({rows}) {
  return <div className="ops-table-wrap"><table className="ops-table ops-sources"><thead><tr>
    <th>依赖或来源</th><th>当前 → 上游</th><th>检查结果</th></tr></thead>
    <tbody>{rows.map(row=>{
      const href=safeLink(row.url);
      const versions=[...new Set((row.uses ?? []).map(use=>use.local).filter(Boolean))].join('、');
      return <tr key={row.rowId ?? row.id}>
        <th scope="row">{href ? <a href={href} target="_blank" rel="noreferrer">{row.name || row.id}</a> : row.name || row.id}
          <small>{row.type}</small></th>
        <td className="ops-versions"><span>{versions || '未记录'}</span><span>→ {row.latest || '未取得'}</span></td>
        <td>{row.status || '未知'}{row.candidateStatus && <small>{row.candidateStatus}</small>}{row.error && <small>{row.error}</small>}</td>
      </tr>;
    })}</tbody></table></div>;
}
const scanLabels=Object.entries(scanStates);
function ScanHistory({scope,revision,inspect}) {
  const [filter,setFilter]=useState('');
  const runs=useOpsResource(urlFor('scans',{status:filter}),scope,revision);
  return <section className="ops-block" aria-label="检查历史"><div className="ops-section-head"><h2>检查历史</h2>
    <label>执行状态<select value={filter} onChange={e=>setFilter(e.target.value)}><option value="">全部</option>{scanLabels.map(([key,name])=><option key={key} value={key}>{name}</option>)}</select></label></div>
    <ReadNotice resource={runs} empty="尚无符合条件的检查记录。"/>
    {runs.data?.items.length>0 && <ul className="ops-records">{runs.data.items.map(run=><li key={run.id}><div>
      <strong>{scanStates[run.status] ?? run.status}</strong><small>{opsDate(run.startedAt)} · {triggers[run.trigger] ?? run.trigger}</small>
      {run.message && <p>{run.message}</p>}</div><button type="button" className="ops-link" onClick={()=>inspect(String(run.id))}>查看第 {run.id} 次</button></li>)}</ul>}
    <More resource={runs} label="更早的检查"/></section>;
}
export default function OperationsUpdates({overview,scope,revision,busy,act}) {
  const [scanId,setScan]=useState('');
  const [filters,setFilters]=useState({q:'',status:'',type:''});
  const [form,setForm]=useState(filters);
  const [showChanges,setChanges]=useState(false);
  const latest=overview.latestScan,active=overview.activeScan;
  const sources=useOpsResource(urlFor('sources',{...filters,scanId}),scope,
    String(revision)+'/'+(latest?.id??'')+'/'+(latest?.status??''));
  const report=sources.data,scan=report?.scan;
  function inspect(id) {setScan(id);setFilters({q:'',status:'',type:''});setForm({q:'',status:'',type:''});setChanges(false);
    document.getElementById('ops-dependencies')?.scrollIntoView({block:'start'});}
  return <>
    <div className="ops-section-head"><div><h2>依赖检查</h2><p>{active ? '正在执行第 '+active.id+' 次检查' :
      latest ? '最近一次　'+(scanStates[latest.status] ?? latest.status)+' · '+opsDate(latest.finishedAt || latest.startedAt) : '尚无检查记录'}</p></div>
      <button type="button" disabled={busy || !!active} className="ops-primary" onClick={()=>act('scan',{},'检查请求已接收。')}>{active ? '检查中…' : '立即检查更新'}</button></div>
    <ScanSettings key={String(overview.config.scanEnabled)+'/'+overview.config.scanIntervalHours} config={overview.config}
      busy={busy} act={act} next={overview.nextScanAt}/>
    <section className="ops-block" id="ops-dependencies"><div className="ops-section-head"><div><h2>候选与依赖</h2>
      {scan && <p>第 {scan.id} 次 · {opsDate(scan.finishedAt || scan.startedAt)} · {scanStates[scan.status] ?? scan.status}</p>}</div>
      {scanId && <button className="ops-link" type="button" onClick={()=>inspect('')}>回到最新结果</button>}</div>
      {report && <Candidate dsh={report.dsh}/>}
      {report?.changes?.length>0 && <details open={showChanges} onToggle={e=>setChanges(e.currentTarget.open)}><summary>与上次相比 · {report.changes.length} 项变化</summary>
        {showChanges && <ul className="ops-changes">{report.changes.map((change,i)=><li key={change.id+'-'+i}><strong>{change.id}</strong>
          {' '}{change.reason}{(change.from||change.to) && ' · '+(change.from||'—')+' → '+(change.to||'—')}</li>)}</ul>}</details>}
      <form className="ops-filters" onSubmit={e=>{e.preventDefault();setFilters({...form,q:form.q.trim()});}}>
        <label>搜索依赖<input type="search" value={form.q} maxLength={120} onChange={e=>setForm({...form,q:e.target.value})}/></label>
        <label>来源类型<input value={form.type} list="ops-types" onChange={e=>setForm({...form,type:e.target.value})}/></label>
        <datalist id="ops-types">{['npm','github','model'].map(v=><option key={v} value={v}/>)}</datalist>
        <label>结果<input value={form.status} list="ops-results" onChange={e=>setForm({...form,status:e.target.value})}/></label>
        <datalist id="ops-results">{['一致','待评估','查询失败','候选验证失败','候选阻塞','历史候选失败'].map(v=><option key={v} value={v}/>)}</datalist>
        <button className="ops-button" type="submit">筛选依赖</button>
        {(Object.values(filters).some(Boolean) || Object.values(form).some(Boolean)) &&
          <button type="button" className="ops-link" onClick={()=>{
            const cleared={q:'',status:'',type:''};
            setFilters(cleared);setForm(cleared);
          }}>清除筛选</button>}
      </form>
      <ReadNotice resource={sources} empty="没有符合条件的来源。"/>
      {report && <p className="ops-note">共 {report.total} 项</p>}
      {report?.items.length>0 && <SourceTable rows={report.items}/>}<More resource={sources} label="更多依赖"/>
    </section>
    <ScanHistory scope={scope} revision={String(revision)+'/'+(latest?.id??'')+'/'+(latest?.status??'')} inspect={inspect}/>
  </>;
}
