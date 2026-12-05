import { calendarText } from './calendar-labels';
import { useEffect, useRef, useState } from 'react';
import { Modal } from './kit';
import { Icon } from './icons';
import { newKey, playerPath, request } from './api';
import './shadow-plan.css';

// A reading interval for the card only. The write, refresh and next message run independently.
const creationReadingMs = 750;

export function PlanCardHeading({label, dueDate, plannedTime, live = false, children}) {
  const when = [dueDate,plannedTime].filter(Boolean);
  return <div className="shadow-plan-heading" role={live ? 'status' : undefined}>
    <span className="shadow-plan-marker" aria-hidden="true">{children}</span>
    <span className="shadow-plan-label">{label}</span>
    {when.length > 0 && <time dateTime={when.join('T')}><span aria-hidden="true">· </span>{when.join(' · ')}</time>}
  </div>;
}

export function PlanReceipt({ task, preview, creation, alreadyPlanned, taskAction, pendingLabel, stop, openTask }) {
  const [intro, setIntro] = useState(() => {
    if (!creation || alreadyPlanned || taskAction || document.hidden) return null;
    const deadline = creation.visibleUntil ?? creation.startedAt + creationReadingMs;
    return !task || performance.now() < deadline ? creation : null;
  });
  useEffect(() => {
    if (!intro) return;
    let timer;
    const leave = () => { if (document.hidden) setIntro(null); };
    document.addEventListener('visibilitychange', leave);
    const frame = requestAnimationFrame(() => {
      // Start at the card's first frame, including a fast reply during navigation into chat.
      intro.visibleUntil ??= performance.now() + creationReadingMs;
      timer = setTimeout(() => setIntro(null), Math.max(0, intro.visibleUntil - performance.now()));
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', leave);
    };
  }, [intro]);

  const creating = !task || Boolean(intro && !alreadyPlanned && !taskAction);
  const label = alreadyPlanned ? '已在计划中' : taskAction==='delete' ? '已移入回收站' : taskAction ? '计划已更新' : '已创建计划';
  const plan = task || preview;
  return <div className={'shadow-result shadow-plan-card ' + (creating ? 'shadow-processing-turn' : 'shadow-committed')}
    data-state={creating ? 'creating' : 'saved'}>
    <PlanCardHeading live label={creating ? pendingLabel || '正在创建' : label} dueDate={plan?.dueDate} plannedTime={plan?.plannedTime}>
      <span className="shadow-plan-working"><span className="shadow-status-mark" /></span>
      <span className="shadow-receipt-check shadow-plan-check"><Icon name="check" size={14} /></span>
    </PlanCardHeading>
    {plan?.title && <strong>{plan.title}</strong>}
    {task && taskAction!=='delete' ? <button type="button" className="shadow-open-receipt" aria-label="查看 / 修改" title="查看 / 修改"
      onClick={() => openTask(task.id)}><Icon name="chevron" size={16} /></button> :
      stop && <button type="button" className="text-action" onClick={stop}>停止</button>}
  </div>;
}

export function PlanEvidence({ plan }) {
  if (!plan) return null;
  return <div className="shadow-plan-evidence">
    <p>建议时段　{calendarText(plan.evidenceDate)} {plan.slot || '未找到连续半小时的空档'}</p>
    <details><summary>查看课表依据</summary>
      <ul>{plan.evidence.map((item, index) => <li key={index}>{item}</li>)}</ul>
    </details>
  </div>;
}

export function PlanFields({ proposal, busy, confirm }) {
  const [title, setTitle] = useState(proposal.title);
  const [dueDate, setDueDate] = useState(proposal.dueDate || '');
  return <form className="shadow-plan-fields" onSubmit={e => {
    e.preventDefault();
    if (!busy && title.trim()) confirm({title:title.trim(), dueDate:dueDate || null});
  }}>
    <label>计划标题<input required maxLength={300} value={title} onChange={e => setTitle(e.target.value)}/></label>
    <label>截止日期<input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)}/></label>
    <button type="submit" disabled={busy || !title.trim()}>确认保存</button>
  </form>;
}

const states = {queued:'已接单', running:'正在核对', ready:'待确认', saved:'已保存', declined:'需要补充',
  cancelled:'已取消', revoked:'已撤回授权', failed:'未完成'};

function JobCard({job, busy, change, openTask}) {
  const [correcting, setCorrecting] = useState(false);
  const [text, setText] = useState(job.text || '');
  const canChange = !['revoked', 'cancelled'].includes(job.state);
  const submit = async (action, data = {}) => change(action, {id:job.id, version:job.version, ...data});
  return <article className="shadow-job">
    <strong>{states[job.state]}</strong>
    <p>{job.proposal?.confirmation?.title || job.proposal?.title || job.text}</p>
    {job.proposal?.declined && <p>{job.proposal.reason}</p>}
    {job.proposal?.evidence && <PlanEvidence plan={job.proposal}/>}
    {job.error && <p role="status">{job.error}</p>}
    {job.state === 'ready' && <PlanFields proposal={job.proposal} busy={busy}
      confirm={edits => submit('confirm', edits)}/>}
    {job.taskId && <button type="button" disabled={busy} onClick={() => openTask(job.taskId)}>查看已保存计划</button>}
    {['failed','ready'].includes(job.state) && <button type="button" disabled={busy} onClick={() => submit('retry')}>{job.state === 'ready' ? '按最新课表重新拟定' : '重试委托'}</button>}
    {canChange && <details><summary>原文与授权</summary>
      {correcting ? <form onSubmit={async e => {
        e.preventDefault();
        if (await submit('correct', {text:text.trim()})) setCorrecting(false);
      }}>
        <label>更正原文<textarea value={text} maxLength={4000} required onChange={e=>setText(e.target.value)}/></label>
        <button disabled={busy || !text.trim()}>提交更正</button>
      </form> : <><p>{job.text}</p>
        <button type="button" disabled={busy} onClick={()=>{setText(job.text);setCorrecting(true);}}>更正原文</button></>}
      <button type="button" disabled={busy} onClick={()=>submit('revoke')}>撤回本次授权</button>
      {['queued','running','ready','failed','declined'].includes(job.state) &&
        <button type="button" disabled={busy} onClick={()=>submit('cancel')}>取消委托</button>}
    </details>}
  </article>;
}

export function BackgroundPlans({ context, write, reload, openTask, onClose, clearDraft, attempt }) {
  const [jobs, setJobs] = useState(null);
  const [cursor, setCursor] = useState(null), [older, setOlder] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const reading = useRef(0), writing = useRef(false);
  async function refresh() {
    const generation = ++reading.current;
    const result = await request(playerPath + 'shadow/jobs' + (cursor ? '?before=' + encodeURIComponent(cursor) : ''));
    if (generation === reading.current) {setJobs(result.jobs);setOlder(result.before);}
  }
  useEffect(() => {
    let closed = false;
    const poll = () => refresh().catch(e => { if (!closed && !e.sessionChanged) setError(e.message); });
    poll();
    const timer = setInterval(() => { if (!document.hidden && !writing.current) poll(); }, 2500);
    return () => {closed = true; reading.current++; clearInterval(timer);};
  }, [cursor]);
  async function change(action, body) {
    if (writing.current) return false;
    writing.current = true;
    setBusy(true);
    setError('');
    const signature = JSON.stringify([action, body]);
    if (signature !== attempt.current?.signature) attempt.current = {signature, key:newKey()};
    try {
      await write(action === 'delegate' ? 'shadow/delegate' : 'shadow/job-' + action, body, attempt.current.key);
      if (action === 'delegate') clearDraft(body.text);
      await refresh();
      if (action === 'confirm') await reload();
      attempt.current = null;
      return true;
    } catch (e) {
      if (!e.sessionChanged) setError(e.message);
      await refresh().catch(() => {});
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  return <Modal title="后台委托" onClose={onClose}>
    {context && <section className="shadow-job">
      <strong>按课表拟计划</strong><p>{context.text}</p>
      <p>授权本次委托读取课表。接单后可以离开，回来核对建议再保存。</p>
      <button type="button" disabled={busy} onClick={() => change('delegate', context)}>确认委托</button>
    </section>}
    {error && <p role="alert">{error}</p>}
    {jobs === null ? <p role="status">正在读取…</p> : !jobs.length && <p>还没有后台委托。</p>}
    {cursor && <button type="button" onClick={() => {setJobs(null);setCursor(null);}}>返回最新委托</button>}
    {jobs?.map(job => <JobCard key={job.id + ':' + job.version} job={job} busy={busy} change={change} openTask={openTask}/>)}
    {older && jobs && <button type="button" onClick={() => {setJobs(null);setCursor(older);}}>更早的委托</button>}
  </Modal>;
}
