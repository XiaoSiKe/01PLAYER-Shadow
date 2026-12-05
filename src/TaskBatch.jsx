import { PriorityChoices } from './TaskChoices';
import { useState } from 'react';
import './task-batch.css';
import { priorityLabels,currentPriority } from '../shared/task-priority.js';

export default function TaskBatch({ batch, busy, saving, confirm, openTask }) {
  const [rows, setRows] = useState(() => batch.items.map(({title, dueDate, priority}, index) =>
    ({index, title, dueDate:dueDate || '', priority:currentPriority(priority), selected:true})));
  function change(index, values) {
    setRows(current => current.map(row => row.index === index ? { ...row, ...values } : row));
  }
  if (batch.saved) return <section className="shadow-batch-receipt shadow-committed" aria-label="已保存的计划">
    <p><span className="shadow-receipt-check" aria-hidden="true">✓</span> 已保存 {batch.saved.length} 项计划</p>
    {batch.saved.map(item => <button type="button" key={item.id} onClick={() => openTask(item.id)}>
      {item.title} · {priorityLabels[currentPriority(item.priority)]}
    </button>)}
  </section>;
  const selected = rows.filter(row => row.selected);
  return <form className="task-batch" aria-label="核对计划清单" onSubmit={event => {
    event.preventDefault();
    if (selected.length && !busy) confirm({items:selected.map(({index, title, dueDate, priority}) =>
      ({index, title:title.trim(), dueDate:dueDate || null, priority}))});
  }}>
    {rows.map(row => <fieldset key={row.index} disabled={!!busy}>
      <legend><label><input type="checkbox" checked={row.selected} onChange={event=>change(row.index,{selected:event.target.checked})}/>
        保存第 {row.index + 1} 项</label></legend>
      <label>计划内容<input value={row.title} maxLength={300} required={row.selected}
        onChange={event=>change(row.index,{title:event.target.value})}/></label>
      <label>截止日期<input type="date" value={row.dueDate} onChange={event=>change(row.index,{dueDate:event.target.value})}/></label>
      <PriorityChoices label={'第 '+(row.index+1)+' 项优先级'} value={row.priority} onChange={priority=>change(row.index,{priority})}/>
      <small>原文「{batch.items[row.index].source}」 · {batch.items[row.index].reason}</small>
    </fieldset>)}
    <button type="submit" disabled={!!busy || !selected.length || selected.some(row => !row.title.trim())}>
      {saving ? '正在保存' : '确认保存'} {selected.length} 项计划
    </button>
  </form>;
}
