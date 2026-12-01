import {useEffect,useRef,useState} from 'react';
import {communityApi} from '@official/community/api';
import {isCurrentPlayer} from './api';
import {Modal} from './kit';
import OperationsRegistrations from './OperationsRegistrations';

function materialUrl(value) {
  if (!value) return null;
  try {
    const url=new URL(value,location.origin);
    if (url.origin===location.origin && /^\/api\/community\/project-media\/[a-f0-9]{64}\.jpg$/.test(url.pathname)) return url.href;
    if (/^https?:\/\//i.test(value) && !url.username && !url.password) return url.href;
  } catch {}
  return null;
}
function Review({project,onClose,submit,busy,error}) {
  const [choice,setChoice]=useState('');
  const [note,setNote]=useState('');
  const media=[['演示',project.demoUrl],['封面',project.imageUrl],['横幅',project.bannerUrl],
    ...(project.showcaseImages ?? []).map((url,i)=>['展示图 '+(i+1),url])].map(([label,url])=>[label,materialUrl(url)]).filter(([,url])=>url);
  return <Modal title="审核作品" onClose={onClose} busy={busy} className="ops-review">
    <h3>{project.name}</h3><p>{project.summary}</p>
    <p className="ops-note">作者　{project.author}</p>
    <p className="ops-review-text">{project.description}</p>
    {project.externalSource && <p className="ops-note">来源　{project.externalSource}</p>}
    <div className="ops-links">{media.map(([label,url])=><a key={label} className="ops-link" href={url} target="_blank" rel="noreferrer">{label} ↗</a>)}</div>
    {project.recruitment && <details><summary>招募说明</summary>{[['roles','伙伴'],['work','参与内容'],['requirements','具体要求'],['contact','公开联系方式']]
      .map(([key,label])=>project.recruitment[key] && <p key={key}>{label}　{project.recruitment[key]}</p>)}</details>}
    <form onSubmit={event=>{event.preventDefault();if (choice) void submit(choice,note.trim());}}>
      <fieldset><legend>审核结果</legend>
        {[['approved','通过并公开'],['returned','退回修改']].map(([value,label])=><label key={value} className="ops-checkbox">
          <input type="radio" value={value} name="project-decision" checked={choice===value} onChange={()=>setChoice(value)}/>{label}</label>)}</fieldset>
      {choice==='returned' && <label>修改建议<textarea required maxLength={1500} rows={3} value={note} onChange={e=>setNote(e.target.value)}/></label>}
      {error && <p role="alert" className="ops-notice">{error}</p>}
      <button type="submit" className="ops-primary" disabled={busy || !choice || (choice==='returned' && !note.trim())}>
        {busy?'正在提交…':choice==='approved'?'确认通过作品':choice==='returned'?'确认退回作品':'确认审核结果'}</button>
    </form>
  </Modal>;
}
export default function OperationsQueue({scope,go,revision,business}) {
  const [data,setData]=useState(null),[error,setError]=useState(''),[attempt,reload]=useState(0);
  const [selected,select]=useState(null),[formError,setFormError]=useState(''),[feedback,setFeedback]=useState('');
  const [busy,setBusy]=useState(false),[limit,setLimit]=useState(20);
  const lock=useRef(false);
  const {owner,deny}=scope;
  useEffect(()=>{
    const abort=new AbortController();
    Promise.all(['staff/work-queue','staff/projects?status=pending'].map(path=>communityApi(path,undefined,owner,abort.signal)))
      .then(([queue,projects])=>{if (!abort.signal.aborted && isCurrentPlayer(owner)) {
        setData({queue,projects});setError('');
        select(current=>projects.some(item=>item.id===current?.id)?current:null);
      }}).catch(e=>{
        if (abort.signal.aborted) return;
        if (e.status===401 || e.status===403) {setData(null);select(null);deny(e.status);}
        else setError(e.message || '待处理事项暂不可达。');
      });
    return ()=>abort.abort();
  },[owner,deny,revision,attempt]);
  async function submit(status,note) {
    if (!selected || lock.current || !isCurrentPlayer(owner)) return;
    lock.current=true;setBusy(true);setFormError('');
    try {
      await communityApi('review/'+encodeURIComponent(selected.id),{status,note,reviewRevision:selected.reviewRevision},owner);
      if (!isCurrentPlayer(owner)) return;
      setFeedback(selected.name+(status==='approved'?'已通过并公开。':'已退回修改。'));
      select(null);reload(n=>n+1);
    } catch(e) {
      if (e.status===401 || e.status===403) {select(null);setData(null);deny(e.status);}
      else if (e.status===409) {select(null);setFeedback('作品内容或状态已变化，请重新打开核对。');reload(n=>n+1);}
      else setFormError(e.message);
    } finally {setBusy(false);lock.current=false;}
  }
  return <section aria-label="运营待处理"><div className="ops-section-head"><h2>运营待处理</h2></div>
    {error && <p className="ops-notice" role="alert">{error} <button type="button" onClick={()=>reload(n=>n+1)}>重试</button></p>}
    {!data && !error && <p role="status">正在读取审核队列…</p>}
    {data && <><dl className="ops-business">
      <div><dt>待审作品</dt><dd>{data.queue.projects}</dd></div>
      <div><dt><a href="#ops-registration-title" onClick={event=>{event.preventDefault();document.getElementById('ops-registration-title')?.focus();}}>待审报名</a></dt><dd>{data.queue.registrations}</dd></div>
      <div><dt><button className="ops-link" type="button" onClick={()=>go('settings-social')}>待审举报</button></dt><dd>{business?.pendingReports ?? '未采集'}</dd></div>
      </dl><div className="ops-section-head"><h3>待审作品</h3></div>
      {!data.projects.length && <p className="ops-note">目前没有待审核作品。</p>}
      <ul className="ops-records">{data.projects.slice(0,limit).map(project=><li key={project.id}><div><strong>{project.name}</strong>
        <small>{project.author}</small><p>{project.summary}</p></div><button className="ops-button" type="button"
        aria-label={'审核「'+project.name+'」'} onClick={()=>{setFormError('');setFeedback('');select(project);}}>审核</button></li>)}</ul>
      {data.projects.length>limit && <button className="ops-more" type="button" onClick={()=>setLimit(n=>n+20)}>更多待审作品</button>}</>}
    {feedback && <p role="status">{feedback}</p>}
    <OperationsRegistrations scope={scope} revision={revision} onReviewed={()=>reload(n=>n+1)}/>
    {selected && <Review project={selected} busy={busy} error={formError} submit={submit} onClose={()=>select(null)}/>}
  </section>;
}
