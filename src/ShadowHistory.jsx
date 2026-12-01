import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { request, playerPath } from './api';
import { Modal } from './kit';
import { Icon } from './icons';

export default function ShadowHistory({ owner, close, login, select, zone, desk, currentId }) {
  const [items, setItems] = useState([]);
  const [before, setBefore] = useState(null);
  const [busy, setBusy] = useState(Boolean(owner));
  const [error, setError] = useState('');
  const controller = useRef(null);
  const [inFlightAtOpen] = useState(() => new Set([...desk.all()].filter(([, chat]) => chat.newConversation).map(([id]) => id)));
  const local = useSyncExternalStore(desk.subscribe, desk.all);

  async function load(cursor) {
    controller.current?.abort();
    const task = new AbortController();
    controller.current = task;
    setBusy(true);
    setError('');
    try {
      const data = await request(playerPath + 'shadow/conversations' + (cursor ? '?before=' + cursor : ''),
        undefined, undefined, { signal: task.signal });
      if (task.signal.aborted) return;
      setItems(previous => cursor
        ? [...previous, ...data.conversations.filter(item => !previous.some(row => row.id === item.id))]
        : data.conversations);
      setBefore(data.before);
    } catch (e) {
      if (!task.signal.aborted && !e.sessionChanged && e.status !== 401) setError(e.message);
    } finally {
      if (!task.signal.aborted) setBusy(false);
    }
  }
  useEffect(() => {
    if (owner) void load(null);
    return () => controller.current?.abort();
  }, [owner]);

  // First turns can still be in flight when the player opens the drawer.
  const unlisted = [...local].filter(([id, chat]) => id && chat.title && (chat.newConversation || inFlightAtOpen.has(id)) && !items.some(item => item.id === id));
  const visible = [...unlisted.reverse().map(([id, chat]) => ({ id, title: chat.title, updatedAt: chat.updatedAt })), ...items];
  const when = new Intl.DateTimeFormat('zh-CN', { timeZone: zone, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return <Modal title="聊天记录" className="shadow-history-drawer" onClose={close}>
    {!owner ? <>
      <p>登录后可以查看自己的对话。</p>
      <button className="drawer-action" onClick={() => { close(); login(); }}>登录玩家档案</button>
    </> : <>
      {!busy && !error && !visible.length && <p>发送第一条消息后，对话会出现在这里。</p>}
      <ul className="history-items">
        {visible.map(item => <li key={item.id}>
          <button type="button" aria-current={item.id === currentId ? 'true' : undefined} onClick={() => select(item.id)}>
            <span>{item.title}</span>
            <time dateTime={item.updatedAt}>{when.format(new Date(item.updatedAt))}</time>
            <Icon name="chevron" size={16} />
          </button>
        </li>)}
      </ul>
      {before && <button className="drawer-action" disabled={busy} onClick={() => load(before)}>更早的对话</button>}
      {busy && <p role="status">正在读取聊天记录…</p>}
      {error && <p className="error" role="alert">{error} <button onClick={() => load(before)}>重试</button></p>}
    </>}
  </Modal>;
}
