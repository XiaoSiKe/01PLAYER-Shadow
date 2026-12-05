import {useEffect, useRef, useState} from 'react';
import {newKey, playerPath, request} from './api';
import {Modal} from './kit';

const labels = { confirmed:'等待教练回执', working:'教练处理中', ready:'建议待确认', needs_input:'教练需要补充',
  failed:'未生成建议', stopped:'已停止本地委托', saved:'已保存计划' };

function CoachResult({job, busy, run, openTask, revise}) {
  const [title,setTitle] = useState(job.draft?.title ?? '');
  const [date,setDate] = useState('');
  return <section aria-label="教练委托记录" className="coach-record">
    <h3>{labels[job.state]}</h3>
    {job.text && <details><summary>已授权发送的原文</summary><p>{job.text}</p><small>{job.endpoint}</small></details>}
    {job.note && <p role="status">{job.note}</p>}
    {job.draft && <><p>{job.draft.issue}</p>
      <p>原文依据「{job.draft.evidence}」</p><p>完成标准：{job.draft.criterion}</p></>}
    {job.state === 'ready' && <>
      <label>计划标题<input value={title} maxLength={300} onChange={e=>setTitle(e.target.value)}/></label>
      <label>截止日期（可选）<input type="date" value={date} onChange={e=>setDate(e.target.value)}/></label>
      <button className="button primary" disabled={busy || !title.trim()} type="button"
        onClick={()=>run('save',{id:job.id,title:title.trim(),dueDate:date || null})}>确认保存到计划</button>
    </>}
    {['confirmed','working'].includes(job.state) && <button className="button" type="button" disabled={busy}
      onClick={()=>run('refresh',{id:job.id})}>核对进度</button>}
    {job.state === 'needs_input' && <button className="button" type="button" disabled={busy}
      onClick={()=>revise(job)}>编辑后发起新委托</button>}
    {job.state === 'stopped' && job.cancelPending && <button type="button" className="button" disabled={busy}
      onClick={()=>run('refresh',{id:job.id})}>核对取消结果</button>}
    {job.state !== 'stopped' && <button className="button" type="button" disabled={busy}
      onClick={()=>run('withdraw',{id:job.id})}>{job.state === 'saved' ? '撤回原文，保留计划' : '撤回委托'}</button>}
    {job.taskId && <button className="button" type="button" onClick={()=>openTask(job.taskId)}>打开已保存计划</button>}
  </section>;
}

export default function SpatialCoach({initialText,conversationId,write,reload,onClose,openTask}) {
  const [text,setText] = useState(initialText ?? '');
  const [data,setData] = useState(null);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [attempt,refresh] = useState(0);
  const field = useRef(null);
  const locked = useRef(false);
  const pending = useRef(null);
  const url = playerPath + 'coach/jobs' + (conversationId ? '?' + new URLSearchParams({conversationId}) : '');
  useEffect(()=>{
    const controller = new AbortController();
    request(url,undefined,undefined,{signal:controller.signal}).then(value=>{
      if (!controller.signal.aborted) {setData(value);setError('');}
    }).catch(e=>{if (!controller.signal.aborted && !e.sessionChanged) setError(e.message);});
    return ()=>controller.abort();
  },[url,attempt]);
  async function earlier() {
    if (locked.current || !data.before) return;
    locked.current = true; setBusy(true);
    try {
      const next = await request(url + (conversationId ? '&' : '?') + 'before=' + data.before);
      setData(current=>({...current,before:next.before,jobs:[...current.jobs,...next.jobs]}));
    } catch(e) {if (!e.sessionChanged) setError(e.message);}
    finally {locked.current=false;setBusy(false);}
  }
  async function run(action,body) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);setError('');
    const signature = JSON.stringify([action,body]);
    if (pending.current?.signature !== signature) pending.current = {signature,key:newKey()};
    try {
      const {job} = await write('coach/' + action,body,pending.current.key);
      setData(current=>({...current,jobs:[job,...current.jobs.filter(item=>item.id !== job.id)]}));
      pending.current = null;
      if (action === 'send') setText('');
      if (action === 'save') await reload();
    } catch(e) {if (!e.sessionChanged) setError(e.message || '读取失败，请重新核对委托。');}
    finally {locked.current=false;setBusy(false);}
  }
  return <Modal title="委托空间设计教练" onClose={onClose} busy={busy} className="spatial-coach">
    {data?.recipient ? <>
      <p>请教练根据这一段反馈，给出下一步和完成标准。</p>
      <p>接收方　{data.recipient.name}<br/><small>{data.recipient.endpoint}</small></p>
      <label>将发送的原文<textarea ref={field} rows={4} maxLength={2400} value={text}
        onChange={event=>setText(event.target.value)}/></label>
      <button type="button" className="button primary" disabled={busy || !text.trim() || text.length>2400}
        onClick={()=>run('send',{text,endpoint:data.recipient.endpoint,conversationId:conversationId || null,consent:true})}>
        确认委托并发送原文</button>
    </> : data ? <p>本实例尚未配置空间设计教练端点与服务凭据。</p> : !error && <p role="status">正在读取委托…</p>}
    {error && <p role="alert">{error} <button type="button" onClick={()=>refresh(n=>n+1)}>重新读取</button></p>}
    {data?.jobs.map(job=><CoachResult key={job.id + ':' + job.state} job={job} busy={busy} run={run} openTask={openTask}
      revise={row=>{setText(row.text);field.current?.focus();}}/>)}
    {data?.before && <button type="button" className="button" disabled={busy} onClick={earlier}>更早的委托</button>}
  </Modal>;
}
