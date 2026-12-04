import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { day, newKey, playerPath, request } from './api';
import { Button, Modal } from './kit';
import Avatar from './Avatar';
import { groupConversations } from './shadow-history-groups';
import { Icon } from './icons';
import './shadow-history.css';

function subscribeToDate(notify) {
  const timer = setInterval(notify, 60000);
  document.addEventListener('visibilitychange', notify);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', notify);
  };
}

export default function ShadowHistory({ mobile, owner, displayName, appearance, close, login, select, zone, desk, currentId, write, onSettings, onInspiration, onDeleted }) {
  const [items, setItems] = useState([]);
  const [before, setBefore] = useState(null);
  const [busy, setBusy] = useState(Boolean(owner));
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [manage, setManage] = useState(false);
  const [selection, setSelection] = useState([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const controller = useRef(null);
  const attempt = useRef(null);
  const touch = useRef(null);
  const [inFlight] = useState(() => new Set([...desk.all()].filter(([, c]) => c.newConversation).map(([id]) => id)));
  const local = useSyncExternalStore(desk.subscribe, desk.all);

  async function load(cursor, term) {
    controller.current?.abort();
    const task = new AbortController();
    controller.current = task;
    setBusy(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (cursor != null) params.set('before', cursor);
      if (term.trim()) params.set('q', term.trim());
      const data = await request(playerPath + 'shadow/conversations?' + params, undefined, undefined, { signal: task.signal });
      if (task.signal.aborted) return;
      setItems(previous => cursor == null ? data.conversations :
        [...previous, ...data.conversations.filter(item => !previous.some(row => row.id === item.id))]);
      setBefore(data.before);
    } catch (e) {
      if (!task.signal.aborted && !e.sessionChanged && e.status !== 401) setError(e.message);
    } finally {
      if (!task.signal.aborted) setBusy(false);
    }
  }
  useEffect(() => {
    setItems([]); setBefore(null); setSelection([]); setConfirmDelete(false);
    if (!owner) return;
    setBusy(true);
    const timer = setTimeout(() => load(null, query), query ? 160 : 0);
    return () => { clearTimeout(timer); controller.current?.abort(); };
  }, [owner, query]);

  const unlisted = [...local].filter(([id, c]) => id && c.title && (c.newConversation || inFlight.has(id)) &&
    !items.some(row => row.id === id) && c.title.toLowerCase().includes(query.trim().toLowerCase()));
  const visible = [...unlisted.reverse().map(([id, c]) => ({ id, title:c.title, updatedAt:c.updatedAt, pending:c.newConversation })), ...items];
  const today = useSyncExternalStore(subscribeToDate, () => day(zone));
  const populated = groupConversations(visible, today, zone);
  const canManage = visible.some(item => !item.pending);
  const allPinned = selection.length > 0 && selection.every(id => items.find(row => row.id === id)?.pinned);
  async function apply(action) {
    if (saving || !selection.length) return;
    setSaving(true); setError('');
    try {
      const signature = JSON.stringify([action,...selection]);
      if (attempt.current?.signature !== signature) attempt.current = {signature,key:newKey()};
      await write('shadow/manage-conversations', { ids:selection, action }, attempt.current.key);
      attempt.current = null;
      if (action === 'delete') {
        desk.forget(selection);
        onDeleted?.(selection);
      }
      setSelection([]); setConfirmDelete(false); setManage(false);
      await load(null, query);
    } catch (e) {
      if (!e.sessionChanged) {
        if (e.status === 404) {
          setSelection([]); setConfirmDelete(false);
          await load(null, query);
        }
        setError(e.message);
      }
    } finally { setSaving(false); }
  }
  function toggle(id) {
    setConfirmDelete(false);
    setSelection(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  }
  function exitManage() {
    setManage(false);
    setSelection([]);
    setConfirmDelete(false);
  }

  function startSwipe(event) {
    touch.current = event.touches.length === 1 && !event.target.closest('input,textarea,[contenteditable=true]')
      ? event.touches[0] : null;
  }
  function trackSwipe(event) {
    const start = touch.current, point = event.touches[0];
    if (!start || !point) return;
    const dy = Math.abs(point.clientY - start.clientY);
    if (event.touches.length !== 1 || (dy > 12 && dy > Math.abs(point.clientX - start.clientX))) touch.current = null;
  }
  function finishSwipe(event) {
    const start = touch.current;
    touch.current = null;
    if (!start || saving || event.touches.length) return;
    const point = event.changedTouches[0];
    const left = start.clientX - point.clientX;
    if (point.identifier === start.identifier && left >= 48 && left > Math.abs(start.clientY - point.clientY) * 1.5) {
      event.preventDefault();
      close();
    }
  }

  const playerName = [appearance?.nickname, displayName].find(name =>
    typeof name === 'string' && name.trim() && !/^[^\s@]+@[^\s@]+$/.test(name.trim())) || '已登录玩家';
  const title = manage ? '选择对话' : '聊天记录';
  const searchField = !manage && <div className="history-search"><Icon name="search" size={18}/>
    <input type="search" aria-label="搜索对话内容" placeholder="搜索对话内容…" maxLength={200}
      value={query} disabled={!owner || saving} onChange={e => setQuery(e.target.value)}/></div>;

  function mobileHeader(titleId) {
    return <header className="history-mobile-header">
      <h2 id={titleId} tabIndex={-1} className={searchField ? 'history-accessible-title' : undefined}>{title}</h2>
      {searchField}
      <button type="button" className="history-accessible-dismiss" onClick={close} disabled={saving}>关闭聊天记录</button>
      {manage && <button type="button" className="history-mode-button" aria-label="退出管理"
        disabled={saving} onClick={exitManage}><Icon name="close" size={20}/></button>}
    </header>;
  }

  return <Modal title={title} className={'shadow-history-drawer' + (manage ? ' is-managing' : '')}
    onClose={manage ? exitManage : close} busy={saving} onBackdropClose={close}
    {...(mobile && {onTouchStart:startSwipe, onTouchMove:trackSwipe, onTouchEnd:finishSwipe, onTouchCancel:()=>{touch.current=null;}})}
    initialFocus={mobile ? 'h2' : undefined} renderHeader={mobile ? mobileHeader : undefined}>
    {!mobile && searchField}
    {mobile && !manage && canManage && <div className="history-management-entry">
      <button type="button" className="history-manage" onClick={() => setManage(true)}><Icon name="manage-list" size={18}/>管理</button>
    </div>}
    <div className="history-scroll">
      {!owner && <p>登录后可以查看自己的对话。</p>}
      {!busy && !error && !visible.length && (query.trim() ? <p>没有匹配的对话。</p> :
        <Button kind="wide" className="history-inspiration" onClick={onInspiration}>暂无记录，尝试灵感！</Button>)}
      {populated.map(([label, rows], index) => (
        <section key={label}>
          <div className="history-group-heading">
            <h3>{label}</h3>
            {!mobile && !manage && index === 0 && <button type="button" className="history-manage" onClick={()=>setManage(true)}>
              <Icon name="manage-list" size={18}/>管理
            </button>}
          </div>
          <ul className="history-items">
          {rows.map(item => <li key={item.id}><button type="button" aria-current={item.id === currentId ? 'true' : undefined}
            aria-pressed={manage ? selection.includes(item.id) : undefined} disabled={saving || (manage && item.pending)}
            onClick={() => manage ? toggle(item.id) : select(item.id)}>
            {manage && <i className="history-check" aria-hidden="true">{selection.includes(item.id) && <Icon name="check" size={14}/>}</i>}
            <span>{item.title}</span></button></li>)}
          </ul>
        </section>
      ))}
      {before && <button className="drawer-action" disabled={busy || saving} onClick={() => load(before, query)}>更早的对话</button>}
      {busy && <p role="status">正在读取聊天记录…</p>}
      {error && <p role="alert" className="error">{error} <button onClick={() => load(null, query)}>重试</button></p>}
    </div>
    {manage ? <footer className={'history-footer' + (confirmDelete ? '' : ' history-bulk-actions')}>{confirmDelete ?
      <><span>删除选中的 {selection.length} 段对话？</span>
        <button disabled={saving} onClick={() => setConfirmDelete(false)}>取消</button>
        <button disabled={saving} onClick={() => apply('delete')}>确认删除</button></> :
      <><button disabled={!selection.length || saving} onClick={() => apply(allPinned ? 'unpin' : 'pin')}><Icon name="pin" size={18}/>{allPinned ? '取消置顶' : '置顶'}</button>
        <button disabled={!selection.length || saving} onClick={() => setConfirmDelete(true)}><Icon name="trash" size={18}/>删除</button></>}</footer> :
      <footer className="history-footer history-account">{owner ? <Avatar appearance={appearance}/> : <Icon name="me"/>}{owner ? <span>{playerName}</span> :
        <button onClick={() => { close(); login(); }}>登录玩家档案</button>}
        <button className="history-settings" aria-label="设置" onClick={onSettings}><Icon name="gear"/></button>
      </footer>}
  </Modal>;
}
