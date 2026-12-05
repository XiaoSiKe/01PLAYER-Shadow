import { dateLabel, deadlineLabel } from './calendar-labels';
import { PriorityChoices } from './TaskChoices';
import { useEffect, useRef, useState } from 'react';
import { day, playerPath, request, sessionVersion } from './api';
import { Button, Modal } from './kit';
import { normalPriority, currentPriority } from '../shared/task-priority.js';
import './tasks.css';

const createKeys = ['title', 'dueDate', 'priority'];
const fieldKeys = [...createKeys, 'plannedTime'];
const fieldValues = row => Object.fromEntries(fieldKeys.map(key => [key, key === 'priority' ? String(currentPriority(row.priority) ?? normalPriority) : row[key] ?? '']));
function taskReturnFocus(origin) {
  const item = origin?.closest('.task-list-row');
  if (!item) return;
  const heading = (item.closest('.agenda-day-sheet') || item.closest('.task-group'))?.querySelector('h2');
  return () => document.getElementById(item.id)?.querySelector('.task-open') || heading;
}

function DueDate({ zone, value, setValue }) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickedDate, setPickedDate] = useState(null);
  const [clock, tick] = useState(0);
  useEffect(() => {
    const update = () => tick(n => n + 1);
    // Re-label the quick choices at the start of each minute, including local midnight.
    const timer = setTimeout(update, 60000 - (Date.now() % 60000));
    document.addEventListener('visibilitychange', update);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', update); };
  }, [clock]);
  const today = day(zone), tomorrow = day(zone, 1);
  const specific = Boolean(value && (pickedDate === value || (value !== today && value !== tomorrow)));
  const customSelected = pickerOpen || specific;
  function select(value, fromPicker = false) {
    setPickedDate(fromPicker && value ? value : null);
    setPickerOpen(false);
    setValue(value);
  }
  return <fieldset className="task-date">
    <legend>截止日期</legend>
    <div className="task-date-choices">
      {[[today, '今天'], [tomorrow, '明天']].map(([date, label]) =>
        <button key={label} type="button" aria-pressed={!customSelected && value === date} onClick={() => select(date)}>{label}</button>)}
      <button type="button" aria-expanded={pickerOpen} aria-pressed={customSelected}
        onClick={() => setPickerOpen(open => !open)}>{specific ? dateLabel(value,true) : '选择日期'}</button>
      <button type="button" aria-pressed={!customSelected && !value} onClick={() => select('')}>不设日期</button>
    </div>
    {pickerOpen && <input className="task-custom-date" aria-label="选择日期" name="dueDate" type="date" value={value}
      onChange={e => select(e.target.value, true)}/>}
  </fieldset>;
}

function TaskFields({ record, zone, saveTask, changeTaskTrash, readLatest, onClose, setBusy, busy, taskIssue }) {
  const [base, setBase] = useState(record);
  const [edits, setEdits] = useState({});
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [needsRead, setNeedsRead] = useState(false);
  const [missing, setMissing] = useState(false);
  const [unconfirmedBody, setUnconfirmedBody] = useState(null);
  const [copyStatus, setCopyStatus] = useState('');
  const [localIssue, setLocalIssue] = useState(null);
  const [deleteFailed, setDeleteFailed] = useState(false);
  const beforeDelete = useRef(null);
  const submitting = useRef(false);
  const mounted = useRef(true);
  const title = useRef(null);
  const composing = useRef(false);
  const compositionEnded = useRef(0);
  const initial = fieldValues(base);
  const values = { ...initial, ...edits, priority:String(currentPriority(Number(edits.priority ?? initial.priority))) };
  const issue = localIssue || (deleteFailed && taskIssue !== beforeDelete.current ? taskIssue : null);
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
  function set(key, value) {
    const next = { ...edits, [key]: value };
    if (value === initial[key]) delete next[key];
    setEdits(next);
    setError('');
    setLocalIssue(null);
    setDeleteFailed(false);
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
      const changed = latest.updatedAt !== base.updatedAt || latest.completionSource !== base.completionSource;
      if (changed) setMessage('这条计划已更新，请核对最新内容和当前填写后再保存。');
      else setError('计划操作未确认。已重新读取当前状态，可再次提交。');
      setNeedsRead(false);
    } catch (e) {
      if (!e.sessionChanged) {
        setMissing(e.status === 404);
        setError(e.status === 404 ? '这条计划已不在清单中。' : '暂时无法读取最新计划，请重试。');
      }
    }
  }
  async function submit(event) {
    event.preventDefault();
    if (submitting.current || needsRead || composing.current) return;
    if (!values.title.trim()) { setError('请填写计划内容。'); title.current.focus(); return; }
    let payload = base.id ? { id: base.id, expectedUpdatedAt: base.updatedAt } : {};
    for (const key of (base.id ? fieldKeys : createKeys)) {
      const value = values[key].trim();
      if (base.id ? value !== initial[key] : value !== '') payload[key] = key === 'priority' ? Number(value) : value || null;
    }
    if (unconfirmedBody) payload = unconfirmedBody;
    if (base.id && Object.keys(payload).length === 2) {
      onClose();
      return;
    }
    setError('');
    setCopyStatus('');
    setLocalIssue(null);
    setDeleteFailed(false);
    setBusy(true);
    submitting.current = true;
    const session = sessionVersion;
    try {
      const saved = await saveTask(payload);
      if (saved && mounted.current && session === sessionVersion) onClose();
    } catch (e) {
      if (!mounted.current || session !== sessionVersion || e.sessionChanged) return;
      setLocalIssue(e.taskReport || null);
      if (e.taskReport && (!e.status || e.status >= 500)) {
        setUnconfirmedBody(payload);
        setError('尚未核对到本次保存的回执。可以重试同一次保存。');
      } else {
        setUnconfirmedBody(null);
        if (base.id && (e.status === 409 || e.status === 404)) await reconcile();
        else setError(e.message);
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  async function deleteRecord() {
    if (submitting.current || unconfirmedBody || needsRead) return;
    submitting.current = true;
    beforeDelete.current = taskIssue;
    setDeleteFailed(false);
    setLocalIssue(null);
    setBusy(true);
    setError('');
    const session = sessionVersion;
    try {
      const saved = await changeTaskTrash(base, true);
      if (!mounted.current || session !== sessionVersion) return;
      if (saved) onClose();
      else {
        setDeleteFailed(true);
        await reconcile();
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return <form className="task-form" onSubmit={submit} aria-busy={busy}>
    <fieldset className="entry-fields" disabled={busy || Boolean(unconfirmedBody) || needsRead}>
      {message && <div className="task-conflict" role="status"><p>{message}</p>
        <p>最新计划 · {base.title}</p><p>{deadlineLabel(base.dueDate)}</p></div>}
      <PriorityChoices value={values.priority} onChange={rank=>set('priority',String(rank))}/>
      <label className="community-field field">
        <span>计划内容</span><textarea name="title" ref={title} data-task-focus="" required maxLength={300} rows={2}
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
      <DueDate zone={zone} value={values.dueDate} setValue={value => set('dueDate', value)} />
      {base.plannedTime && values.dueDate && <label className="community-field field">
        <span>计划时间</span><input type="time" name="plannedTime" value={values.plannedTime} onChange={e=>set('plannedTime',e.target.value)}/>
      </label>}
    </fieldset>
    {error && <div className="error" role="alert">{error} {needsRead && !missing && <button type="button" onClick={reconcile}>重试</button>}</div>}
    {(error || message) && issue && <div className="task-form-diagnostic">
      <button type="button" className="task-text-button" onClick={async () => {
        try { await navigator.clipboard.writeText(JSON.stringify(issue)); setCopyStatus('诊断信息已复制。'); }
        catch { setCopyStatus('诊断编号 ' + issue.traceId); }
      }}>复制诊断信息</button><span role="status">{copyStatus}</span>
    </div>}
    <div className="task-form-footer">
      {base.id ? <Button disabled={busy || needsRead || Boolean(unconfirmedBody)} onClick={deleteRecord}>删除</Button> :
        <Button disabled={busy} onClick={onClose}>取消</Button>}
      <Button type="submit" kind="primary" disabled={busy || needsRead}>{busy ? '正在提交…' : '保存'}</Button></div>
  </form>;
}

export default function TaskEditor({ row, ...actions }) {
  const [record, setRecord] = useState(row.id ? null : row);
  const [error, setError] = useState('');
  const [retry, refresh] = useState(0);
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
          setError(e.status === 404 ? '这条计划已不在清单中。' : e.message);
        }
      });
    return () => { active = false; requestRef.current?.abort(); };
  }, [row.id, retry]);
  return <Modal title={row.id ? '修改计划' : '新建计划'} onClose={actions.onClose} busy={busy}
    className="task-editor" initialFocus="[data-task-focus]" returnFocusFallback={taskReturnFocus}>
    {record ? <TaskFields record={record} {...actions} busy={busy} setBusy={setBusy} readLatest={readLatest} />
      : error ? <div className="task-feedback" role="alert">{error}
        <button type="button" onClick={() => refresh(n => n + 1)}>重试</button></div>
      : <p role="status">正在读取计划…</p>}
  </Modal>;
}
