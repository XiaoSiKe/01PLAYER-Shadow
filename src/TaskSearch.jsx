import { useEffect, useMemo, useState } from 'react';
import { playerPath } from './api';
import { ReadFeedback, TaskRow, useTaskListQuery } from './TaskAgenda';

export default function TaskSearch({ goalId, open, changeTaskStatus, taskRevision, summary }) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [revision, refresh] = useState(0);
  const [composing, setComposing] = useState(false);
  const trimmed = text.trim();

  useEffect(() => {
    if (composing || !trimmed) return;
    const timer = setTimeout(() => setQuery(trimmed), 180);
    return () => clearTimeout(timer);
  }, [trimmed, composing]);
  useEffect(() => {
    const visible = () => { if (!document.hidden) refresh(n => n + 1); };
    window.addEventListener('online', visible);
    window.addEventListener('focus', visible);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener('online', visible);
      window.removeEventListener('focus', visible);
      document.removeEventListener('visibilitychange', visible);
    };
  }, []);

  const params = new URLSearchParams({ q:query });
  if (goalId) params.set('goalId', goalId);
  const url = trimmed && !composing && query === trimmed ? playerPath + 'tasks/search?' + params : null;
  const version = useMemo(() => ({}), [taskRevision, summary, revision]);
  const results = useTaskListQuery(url, version);
  return <section className="task-group task-search" aria-label="待办搜索">
    <form role="search" onSubmit={event => { event.preventDefault(); if (!composing) setQuery(trimmed); }}>
      <label htmlFor="task-search-field">搜索待办标题</label>
      <div><input type="search" id="task-search-field" value={text} maxLength={300}
        autoFocus autoComplete="off" placeholder="输入关键词" onChange={event => setText(event.target.value)}
        onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)} />
        <button type="submit" disabled={!trimmed}>搜索</button></div>
    </form>
    {url && <>
      <ReadFeedback query={results} />
      {results.data && <>
        <h2 id="task-search-results" tabIndex={-1}>搜索结果 <span>{results.data.count} 件</span></h2>
        {!results.data.count && <p role="status" className="task-empty">没有找到相关待办。</p>}
        <ul className="task-rows">{results.data.items.map(row => <TaskRow key={row.id} row={row}
          open={open} changeTaskStatus={changeTaskStatus} groupId="task-search-results" />)}</ul>
        {results.data.nextCursor && <button type="button" className="task-more" disabled={results.busy || !!results.error}
          onClick={results.loadMore}>继续加载搜索结果</button>}
      </>}
    </>}
  </section>;
}
