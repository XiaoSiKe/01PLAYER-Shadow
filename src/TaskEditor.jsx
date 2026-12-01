import ChoiceSelect from './ChoiceSelect';
import { useEffect, useRef, useState } from 'react';
import { day, newKey, playerPath, request, sessionVersion } from './api';
import { Button, Fields, formDrafts, Modal, rememberDraft, TaskSource } from './kit';
import { taskAssociationFields } from './specs';
import { completionLabel, PracticeLink } from './TaskPractice';
import { normalPriority, priorityLabels } from '../shared/task-priority.js';
import './tasks.css';

const fieldKeys = ['title', 'dueDate', 'priority', 'goalId', 'courseId', 'practiceId', 'projectId'];
const fieldValues = row => Object.fromEntries(fieldKeys.map(key => [key, key === 'priority' ? String(row.priority ?? normalPriority) : row[key] ?? '']));
function taskReturnFocus(origin) {
  const item = origin?.closest('.task-list-row');
  if (!item) return;
  const heading = item.closest('.task-group')?.querySelector('h2');
  return () => document.getElementById(item.id)?.querySelector('.task-open') || heading;
}

function DueDate({ zone, value, setValue }) {
  const input = useRef(null);
  const [clock, tick] = useState(0);
  useEffect(() => {
    const update = () => tick(n => n + 1);
    // Re-label the quick choices at the start of each minute, including local midnight.
    const timer = setTimeout(update, 60000 - (Date.now() % 60000));
    document.addEventListener('visibilitychange', update);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', update); };
  }, [clock]);
  const today = day(zone), tomorrow = day(zone, 1);
  return <fieldset className="task-date">
    <legend>截止日期</legend>
    <div className="task-date-choices">
      {[[today, '今天'], [tomorrow, '明天']].map(([date, label]) =>
        <button key={label} type="button" aria-pressed={value === date} onClick={() => setValue(date)}>{label}</button>)}
      <button type="button" aria-pressed={Boolean(value && value !== today && value !== tomorrow)}
        onClick={() => {
          input.current.focus();
          try { input.current.showPicker?.(); } catch { /* The focused date input remains editable. */ }
        }}>选择日期</button>
      <button type="button" aria-pressed={!value} onClick={() => setValue('')}>不设日期</button>
    </div>
    <label className="community-field field task-date-field"><span>具体截止日期</span>
      <input ref={input} name="dueDate" type="date" value={value} onChange={e => setValue(e.target.value)} />
    </label>
  </fieldset>;
}

function TaskFields({ record, s, saveTask, changeTaskStatus, changeTaskTrash, openTrash, readLatest, onClose, open, onDiscuss, setBusy, busy, taskIssue }) {
  const draftKey = s.player?.id && JSON.stringify([s.player.id, 'task', record.id || 'new', record.id ? null : record.goalId || null]);
  const [prior, setPrior] = useState(() => formDrafts.get(draftKey));
  const [base, setBase] = useState(record);
  const [edits, setEdits] = useState(prior?.edits || {});
  const [message, setMessage] = useState(prior?.version && prior.version !== record.updatedAt ? '这条待办已更新，请核对最新内容和刚才的填写。' : '');
  const [error, setError] = useState('');
  const [needsRead, setNeedsRead] = useState(false);
  const [missing, setMissing] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(!!prior?.attempt?.unconfirmed);
  const [copyStatus, setCopyStatus] = useState('');
  const [localIssue, setLocalIssue] = useState(prior?.attempt?.issue || null);
  const [statusFailed, setStatusFailed] = useState(false);
  const beforeStatus = useRef(null);
  const retry = useRef(prior?.attempt || null);
  const submitting = useRef(false);
  const mounted = useRef(true);
  const title = useRef(null);
  const composing = useRef(false);
  const compositionEnded = useRef(0);
  const initial = fieldValues(base);
  const values = { ...initial, ...edits };
  const associationFields = taskAssociationFields(s.domains || {}, base);
  const hasPractice = base.practiceId && ['both', 'practice'].includes(base.completionSource);
  const issue = localIssue || (statusFailed && taskIssue !== beforeStatus.current ? taskIssue : null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const dialog = title.current?.closest('dialog');
    if (dialog?.open) title.current.focus({ preventScroll: true });
    const viewport = window.visualViewport;
    if (!viewport || !dialog) return;
    const fitKeyboard = () => {
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      dialog.style.setProperty('--task-keyboard-inset', inset + 'px');
      dialog.style.setProperty('--task-visual-height', viewport.height + 'px');
    };
    fitKeyboard();
    viewport.addEventListener('resize', fitKeyboard);
    viewport.addEventListener('scroll', fitKeyboard);
    return () => {
      viewport.removeEventListener('resize', fitKeyboard);
      viewport.removeEventListener('scroll', fitKeyboard);
    };
  }, []);
  function remember(changes, attempt, version = base.updatedAt) {
    if (!Object.keys(changes).length && !attempt) formDrafts.delete(draftKey);
    else rememberDraft(draftKey, {
      // Store the concrete date of a new draft even when the title is its only edit.
      edits: base.id ? changes : { ...initial, ...changes }, version, attempt,
    });
  }
  function set(key, value) {
    const next = { ...edits, [key]: value };
    if (value === initial[key]) delete next[key];
    setEdits(next);
    retry.current = null;
    remember(next, null);
    setError('');
    setLocalIssue(null);
    setStatusFailed(false);
  }
  function discard() {
    formDrafts.delete(draftKey);
    setEdits({});
    retry.current = null;
    setPrior(null);
    setMessage('');
    setError('');
    setUnconfirmed(false);
    setCopyStatus('');
    setLocalIssue(null);
    setStatusFailed(false);
  }
  async function reconcile() {
    const session = sessionVersion;
    setNeedsRead(true);
    try {
      const latest = await readLatest();
      if (!mounted.current || session !== sessionVersion) return;
      setBase(latest);
      setMissing(false);
      setError('');
      retry.current = null;
      remember(edits, null, latest.updatedAt);
      const changed = latest.updatedAt !== base.updatedAt || latest.completionSource !== base.completionSource;
      if (changed) setMessage('这条待办已更新，请核对最新内容和当前填写后再保存。');
      else setError('待办操作未确认。已重新读取当前状态，可再次提交。');
      setNeedsRead(false);
    } catch (e) {
      if (!e.sessionChanged) {
        setMissing(e.status === 404);
        setError(e.status === 404 ? '这条待办已不在清单中。' : '暂时无法读取最新待办，请重试。');
      }
    }
  }
  async function submit(event) {
    event.preventDefault();
    if (submitting.current || needsRead || composing.current) return;
    if (!values.title.trim()) { setError('请填写待办内容。'); title.current.focus(); return; }
    let payload = base.id ? { id: base.id, expectedUpdatedAt: base.updatedAt } : {};
    for (const key of fieldKeys) {
      const value = values[key].trim();
      if (base.id ? value !== initial[key] : value !== '') payload[key] = key === 'priority' ? Number(value) : value || null;
    }
    if (unconfirmed) payload = retry.current.body;
    if (base.id && Object.keys(payload).length === 2) {
      formDrafts.delete(draftKey);
      onClose();
      return;
    }
    const signature = JSON.stringify(payload);
    if (retry.current?.signature !== signature) retry.current = { signature, key: newKey(), body: payload };
    remember(edits, retry.current);
    setError('');
    setCopyStatus('');
    setLocalIssue(null);
    setStatusFailed(false);
    setBusy(true);
    submitting.current = true;
    const session = sessionVersion;
    try {
      await saveTask(payload, retry.current.key);
      if (session !== sessionVersion) return;
      if (formDrafts.get(draftKey)?.attempt === retry.current) formDrafts.delete(draftKey);
      if (!mounted.current) return;
      onClose();
    } catch (e) {
      if (!mounted.current || session !== sessionVersion || e.sessionChanged) return;
      setLocalIssue(e.taskReport || null);
      if (e.taskReport && (!e.status || e.status >= 500)) {
        retry.current.unconfirmed = true;
        retry.current.issue = e.taskReport;
        remember(edits, retry.current);
        setUnconfirmed(true);
        setError('尚未核对到本次保存的回执。可以重试同一次保存。');
      } else {
        setUnconfirmed(false);
        retry.current.unconfirmed = false;
        remember(edits, retry.current);
        if (base.id && (e.status === 409 || e.status === 404)) await reconcile();
        else setError(e.message);
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  async function changeRecord(deleting = false) {
    if (submitting.current) return;
    submitting.current = true;
    beforeStatus.current = taskIssue;
    setStatusFailed(false);
    setLocalIssue(null);
    setBusy(true);
    setError('');
    const session = sessionVersion;
    try {
      const saved = deleting ? await changeTaskTrash(base, true) :
        await changeTaskStatus(base, base.canComplete ? 'done' : 'open');
      if (!mounted.current || session !== sessionVersion) return;
      if (saved) onClose();
      else {
        setStatusFailed(true);
        await reconcile();
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return <form className="task-form" onSubmit={submit} aria-busy={busy}>
    <fieldset className="entry-fields" disabled={busy || unconfirmed || needsRead}>
      {prior && <div className="draft-restore"><small role="status">已恢复刚才填写的草稿。</small>
        <button type="button" onClick={discard}>舍弃草稿</button></div>}
      {message && <div className="task-conflict" role="status"><p>{message}</p>
        <p>最新待办 · {base.title}</p><p>{base.dueLabel} · {completionLabel(base) || '待处理'}</p></div>}
      <label className="community-field field">
        <span>待办内容</span><textarea name="title" ref={title} data-task-focus="" required maxLength={300} rows={2}
          value={values.title} placeholder="记下要做的事" onChange={e => set('title', e.target.value)}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={() => { composing.current = false; compositionEnded.current = performance.now(); }}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || composing.current || event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229 || performance.now() - compositionEnded.current < 30) return;
            event.preventDefault();
            event.currentTarget.form.requestSubmit();
          }}/>
      </label>
      <label className="community-field field"><span>优先级</span>
        <ChoiceSelect aria-label="优先级" name="priority" value={values.priority} onChange={e => set('priority', e.target.value)}>
          {priorityLabels.map((label, rank) => <option key={rank} value={rank}>{label}</option>)}
        </ChoiceSelect>
      </label>
      <DueDate zone={s.player?.timezone} value={values.dueDate} setValue={value => set('dueDate', value)} />
      <details className="advanced task-associations"><summary>关联</summary>
        <Fields fields={associationFields} values={values} set={set} />
      </details>
      {base.id && <section className="task-record-actions" aria-label="待办操作">
        <p>{completionLabel(base) || '待处理'}</p>
        {hasPractice && <><p className="hint">此项有有效练习反馈。更正练习反馈后可核对完成状态。</p>
          <PracticeLink task={base} open={open} /></>}
        {(base.canComplete || base.canRestore) && <button type="button" className="task-text-button" disabled={needsRead}
          onClick={() => changeRecord()}>{base.canComplete ? '完成' : '恢复为待办'}</button>}
        <button type="button" className="task-text-button" onClick={() => onDiscuss(base)}>和 Shadow 聊这件事</button>
        <TaskSource id={base.id} />
        <button type="button" className="task-text-button" onClick={() => changeRecord(true)}>移到回收站</button>
      </section>}
    </fieldset>
    {error && <div className="error" role="alert">{error} {missing && <button type="button" onClick={openTrash}>查看回收站</button>} {needsRead && !missing && <button type="button" onClick={reconcile}>重试</button>}</div>}
    {unconfirmed && !error && <p role="status">上次保存的结果尚待核对。可以重试同一次保存。</p>}
    {(error || message || unconfirmed) && issue && <div className="task-form-diagnostic">
      <button type="button" className="task-text-button" onClick={async () => {
        try { await navigator.clipboard.writeText(JSON.stringify(issue)); setCopyStatus('诊断信息已复制。'); }
        catch { setCopyStatus('诊断编号 ' + issue.traceId); }
      }}>复制诊断信息</button><span role="status">{copyStatus}</span>
    </div>}
    <div className="task-form-footer"><Button disabled={busy} onClick={onClose}>取消</Button>
      <Button type="submit" kind="primary" disabled={busy || needsRead}>{busy ? '正在提交…' : '保存'}</Button></div>
  </form>;
}

export default function TaskEditor({ row, s, ...actions }) {
  const [record, setRecord] = useState(row.id ? null : row);
  const [error, setError] = useState('');
  const [retry, refresh] = useState(0);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const requestRef = useRef(null);
  function readLatest() {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    return request(playerPath + 'shadow/task?' + new URLSearchParams({ id: row.id }),
      undefined, undefined, { signal: controller.signal });
  }
  useEffect(() => {
    if (!row.id) return;
    let active = true;
    setError('');
    readLatest().then(task => { if (active) setRecord(task); })
      .catch(e => {
        if (active && !e.sessionChanged) {
          setMissing(e.status === 404);
          setError(e.status === 404 ? '这条待办已不在清单中。' : e.message);
        }
      });
    return () => { active = false; requestRef.current?.abort(); };
  }, [row.id, retry]);
  return <Modal title={row.id ? '修改待办' : '新建待办'} onClose={actions.onClose} busy={busy}
    className="task-editor" initialFocus="[data-task-focus]" returnFocusFallback={taskReturnFocus}>
    {record ? <TaskFields record={record} s={s} {...actions} busy={busy} setBusy={setBusy} readLatest={readLatest} />
      : error ? <div className="task-feedback" role="alert">{error}
        {missing && <button type="button" onClick={actions.openTrash}>查看回收站</button>}
        <button type="button" onClick={() => refresh(n => n + 1)}>重试</button></div>
      : <p role="status">正在读取待办…</p>}
  </Modal>;
}
