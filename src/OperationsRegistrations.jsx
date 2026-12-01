import {useEffect,useRef,useState} from 'react';
import {communityApi} from '@official/community/api';
import {Modal} from './kit';
import {isCurrentPlayer} from './api';
import {opsDate} from './operations-data';

export default function OperationsRegistrations({scope,revision,onReviewed}) {
  const [requested,setPage]=useState(1),[result,setResult]=useState(null),[update,reload]=useState(0);
  const [selected,select]=useState(null),[decision,setDecision]=useState(''),[note,setNote]=useState('');
  const [error,setError]=useState(''),[itemError,setItemError]=useState(''),[message,setMessage]=useState('');
  const [loading,setLoading]=useState(false),[saving,setSaving]=useState(false);
  const detail=useRef(null),lock=useRef(false);
  const {owner,deny}=scope;
  useEffect(()=>{
    const abort=new AbortController();
    setLoading(true);setError('');
    communityApi('staff/registrations?view=review&status=pending&pageSize=10&page='+requested,undefined,owner,abort.signal)
      .then(rows=>{if (!abort.signal.aborted && isCurrentPlayer(owner)) setResult(rows);})
      .catch(e=>{if (!abort.signal.aborted) {
        if (e.status===401 || e.status===403) {setResult(null);select(null);deny(e.status);}
        else setError(e.message);
      }}).finally(()=>{if (!abort.signal.aborted) setLoading(false);});
    return ()=>abort.abort();
  },[owner,deny,requested,revision,update]);
  useEffect(()=>()=>detail.current?.abort(),[]);
  async function inspect(row) {
    detail.current?.abort();
    const abort=new AbortController();detail.current=abort;
    select({id:row.id});setItemError('');setMessage('');setDecision('');setNote('');
    try {
      const data=await communityApi('staff/registrations/'+encodeURIComponent(row.id)+'?view=review',undefined,owner,abort.signal);
      if (abort.signal.aborted || !isCurrentPlayer(owner)) return;
      if (data.status!=='pending') {select(null);setMessage('报名已处理，名单已更新。');reload(n=>n+1);}
      else select(data);
    } catch(e) {
      if (abort.signal.aborted) return;
      if (e.status===401 || e.status===403) {setResult(null);select(null);deny(e.status);}
      else setItemError(e.message);
    }
  }
  function close() {detail.current?.abort();select(null);}
  async function review(e) {
    e.preventDefault();
    if (!selected?.reviewRevision || lock.current || !isCurrentPlayer(owner)) return;
    lock.current=true;setSaving(true);setItemError('');
    try {
      await communityApi('staff/registrations/'+encodeURIComponent(selected.id)+'/review?view=review',
        {status:decision,note:decision==='rejected'?note.trim():'',reviewRevision:selected.reviewRevision},owner);
      if (!isCurrentPlayer(owner)) return;
      setMessage(selected.name+(decision==='approved'?'的报名已通过。':'的报名已退回。'));
      close();reload(n=>n+1);onReviewed();
    } catch(err) {
      if (err.status===401 || err.status===403) {close();setResult(null);deny(err.status);}
      else if (err.status===409) {close();setMessage('报名内容或状态已变化，请重新打开核对。');reload(n=>n+1);}
      else setItemError(err.message);
    } finally {lock.current=false;setSaving(false);}
  }
  return <section className="ops-block" aria-labelledby="ops-registration-title"><h3 tabIndex={-1} id="ops-registration-title">待审报名名单</h3>
    {error && <p role="alert" className="ops-notice">{error} <button type="button" onClick={()=>reload(n=>n+1)}>重试</button></p>}
    {loading && !result && <p role="status">正在读取报名名单…</p>}
    {result && (!result.items.length ? <p className="ops-note">目前没有待审核报名。</p>
      : <ul className="ops-records">{result.items.map(row=><li key={row.id}><div><strong>{row.name}</strong><small>{row.eventName} · {opsDate(row.createdAt)}</small></div>
        <button type="button" className="ops-button" aria-label={'查看'+row.name+'的报名'} onClick={()=>inspect(row)}>查看报名</button></li>)}</ul>)}
    {result?.totalPages>1 && <nav className="ops-inline" aria-label="待审报名分页"><button type="button" className="ops-link" disabled={loading || result.page===1}
      onClick={()=>setPage(result.page-1)}>上一页</button><small>第 {result.page} 页 / 共 {result.totalPages} 页</small>
      <button type="button" className="ops-link" disabled={loading || result.page===result.totalPages} onClick={()=>setPage(result.page+1)}>下一页</button></nav>}
    {message && <p role="status">{message}</p>}
    {selected && <Modal title="审核报名" onClose={close} busy={saving} className="ops-review">
      {selected.reviewRevision ? <><h3>{selected.name} · {selected.eventName}</h3><p className="ops-note">提交于 {opsDate(selected.createdAt)}</p>
        {selected.note && <p className="ops-review-text">{selected.note}</p>}
        {selected.answers?.length>0 && <dl className="ops-facts">{selected.answers.map((answer,i)=><div key={i}><dt>{answer.label}</dt><dd>{Array.isArray(answer.value)?answer.value.join('、'):answer.value}</dd></div>)}</dl>}
        <form onSubmit={review}><fieldset><legend>报名审核结果</legend>{[['approved','批准报名'],['rejected','退回报名']].map(([value,label])=>
          <label key={value} className="ops-checkbox"><input type="radio" name="registration-decision" checked={decision===value}
            onChange={()=>setDecision(value)}/>{label}</label>)}</fieldset>
          {decision==='rejected' && <label>退回说明<textarea rows={3} maxLength={1500} required value={note} onChange={e=>setNote(e.target.value)}/></label>}
          <button type="submit" className="ops-primary" disabled={saving || !decision || (decision==='rejected' && !note.trim())}>
            {saving?'正在提交…':decision==='approved'?'确认批准报名':decision==='rejected'?'确认退回报名':'确认审核结果'}</button></form></>
        : !itemError && <p role="status">正在读取报名详情…</p>}
      {itemError && <p role="alert">{itemError} {!selected.reviewRevision && <button type="button" onClick={()=>inspect(selected)}>重试</button>}</p>}
    </Modal>}
  </section>;
}
