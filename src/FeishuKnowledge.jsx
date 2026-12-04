import { calendarText } from './calendar-labels';
import { DetailBack } from './PageTools';
import { useEffect, useRef, useState } from 'react';
import { request, playerPath } from './api';
import { Button } from './kit';
import { openProviderBrowser } from './provider-browser';
import { Icon } from './icons';
import { FeishuTasks } from './FeishuTasks';
import { FeishuPublish } from './FeishuPublish';
import './feishu-knowledge.css';

const endpoint = playerPath + 'feishu/';
const results = {
  connected: '飞书已授权。',
  cancelled: '已取消飞书授权。',
  invalid: '授权链接已过期或登录账号已变更，请重新授权。',
  failed: '绑定未完成，请检查本次申请的权限并重新授权。',
};
const labels = { connected: '已连接', disconnected: '未连接', expired: '授权已过期', revoking: '已停止读取 · 等待撤销' };
function downloadDoc(doc) {
  const blob = new Blob([JSON.stringify({format:'01player-feishu-document-v1',...doc}, null, 2)], { type: 'application/json;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = (doc.title.replace(/[^\p{L}\p{N} _-]/gu, '').slice(0,80) || '飞书文档') + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function FeishuKnowledge({ signedIn, onUseInShadow, initialOpen = false }) {
  const [state, setState] = useState(null), [notice, message] = useState(''), [busy, lock] = useState(false);
  const [expanded,setExpanded] = useState(initialOpen);
  const [trail, setTrail] = useState([]), [page, showPage] = useState(null), [doc, showDoc] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [includeTasks, setIncludeTasks] = useState(false);
  const [includeWrite, setIncludeWrite] = useState(false);
  const panel = useRef(null), mounting = useRef(null);
  function resetBrowser() { setTrail([]); showPage(null); }
  async function refresh() { setState(await request(endpoint + 'status')); }
  useEffect(() => {
    let live = true;
    if (signedIn) request(endpoint + 'status').then(v => {
      if (!live) return;
      setState(v);
      const url = new URL(location.href);
      const callbackMessage = results[url.searchParams.get('feishu')];
      if (callbackMessage) {
        message(callbackMessage);
        url.searchParams.delete('feishu');
        history.replaceState(history.state, '', url);
        if (panel.current) panel.current.open = true;
      }
    }).catch(e => { if (live) message(e.message); });
    const foreground = () => { if (signedIn) refresh().catch(e => { if (live && !e.sessionChanged) message(e.message); }); };
    window.addEventListener('lingyi-run-foreground', foreground);
    return () => { live = false; window.removeEventListener('lingyi-run-foreground', foreground); };
  }, [signedIn]);
  async function perform(fn) {
    if (mounting.current) return;
    mounting.current = true; lock(true); message('');
    try { await fn(); }
    catch (e) { message(e.message); await refresh().catch(() => {}); }
    finally { mounting.current = false; lock(false); }
  }
  async function browse(nextTrail, cursor) {
    const last = nextTrail.at(-1);
    const view = await request(endpoint + (last ? 'nodes' : 'spaces'), {
      ...(last && { selection: last.folder }), ...(cursor && { next: cursor }),
    });
    setTrail(nextTrail);
    showPage(cursor ? { ...view, rows: [...page.rows, ...view.rows] } : view);
  }
  async function authorize(options) {
    if (openProviderBrowser('feishu')) {
      message('请在系统浏览器登录同一 Shadow 账号并授权，完成后返回此页。');
      return;
    }
    const data = await request(endpoint + 'start', {...options, from: initialOpen ? 'interconnect-feishu' : 'connections'});
    location.assign(data.authorizationUrl);
  }
  function act(label, fn) { return <Button disabled={busy} onClick={() => perform(fn)}>{label}</Button>; }
  function accountAction(name, text) {
    return async () => {
      await request(endpoint + name, {}); resetBrowser(); await refresh(); message(text);
    };
  }
  return <details className="panel feishu-knowledge" ref={panel} open={initialOpen || undefined} onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary><span className="row-icon"><Icon name="book" /></span><span><strong>飞书知识库与任务清单</strong>
      <small>{!signedIn ? '登录后连接' : state?.setup ? '等待配置' : labels[state?.state] || '连接状态'}</small></span><Icon name="down" size={15} /></summary>
    <div className="panel-content">
      {!signedIn ? <p>登录玩家账号后，可以连接自己的飞书知识库。</p> : <>
        <p>导入副本仅本人可查看、导出和删除。正文不会自动发送给模型。</p>
        {notice && <p role="status">{notice}</p>}
        {!state && act('刷新连接状态', refresh)}
        {state && <>
          {state.setup && <p>{state.setup}</p>}
          {(state.state === 'disconnected' || state.state === 'expired') && !state.setup && <>
            <p>授权读取空间列表、节点列表与信息、新版文档正文。请在飞书确认账号，返回后逐份选择导入。</p>
            {!state.taskSetup && state.taskScope && <label className="feishu-task-optin">
              <input type="checkbox" checked={includeTasks} disabled={busy}
                onChange={event => setIncludeTasks(event.target.checked)} />
              同时授权读取飞书任务清单
            </label>}
            <label className="feishu-task-optin"><input type="checkbox" disabled={busy} checked={includeWrite}
              onChange={e => setIncludeWrite(e.target.checked)} />同时授权写入飞书个人知识库</label>
            <details><summary>查看申请的权限</summary><ul>{[...state.scopes, ...(includeTasks && !state.taskSetup && state.taskScope ? [state.taskScope] : []),
              ...(includeWrite ? state.writeScopes : [])].map(s => <li key={s}><code>{s}</code></li>)}</ul></details>
            {act(state.state === 'expired' ? '重新授权飞书' : '前往飞书授权', () => authorize({ includeTasks:includeTasks && !state.taskSetup, includeWrite }))}
          </>}
          {state.pending && act('取消本次授权', accountAction('cancel', '本次授权已取消。'))}
          {state.state === 'connected' && <>
            <p>本次授权有效至 {calendarText(new Date(state.expiresAt).toLocaleString('zh-CN'))}。</p>
            {!page && !state.setup && act('选择知识空间', () => browse([]))}
            {!state.setup && !state.writeAuthorized && <div><p>写入个人知识库需要另外授权创建节点和编辑文档。</p>
              {act('授权写入个人知识库', () => authorize({ includeWrite:true }))}</div>}
            {state.writeAuthorized && <FeishuPublish key={state.expiresAt} busy={busy} perform={perform} />}
          </>}
          {!state.setup && state.taskScope && <FeishuTasks key={state.state + String(state.expiresAt)}
            state={state} perform={perform} busy={busy} />}
          {page && state.state === 'connected' && <section aria-label="飞书目录" className="feishu-library">
            <p><strong>{trail.at(-1)?.title || '可访问的知识空间'}</strong></p>
            {expanded && trail.length > 0 && <DetailBack label="上一级" disabled={busy}
              onClick={() => perform(() => browse(trail.slice(0,-1)))}/>}
            {page.rows.length === 0 && <p>当前目录没有可见条目。</p>}
            <ul>{page.rows.map((item, i) => <li key={i}><span>{item.title}</span><div className="actions">
              {item.folder && act(trail.length ? '查看子页面' : '打开空间', () => browse([...trail, item]))}
              {item.document && act('导入文档', async () => {
                const imported = await request(endpoint + 'import', { selection: item.document });
                await refresh(); message('已保存《' + (imported.title || item.title) + '》的私人副本。');
              })}
              {!item.folder && !item.document && <small>此格式或快捷方式暂不支持导入</small>}
            </div></li>)}</ul>
            {page.next && act('加载更多', () => browse(trail, page.next))}
          </section>}
          {['connected','expired','revoking'].includes(state.state) && <div className="actions">
            {act(state.state === 'revoking' ? '重试撤销授权' : '撤销授权并断开',
              accountAction('disconnect', '飞书连接已断开。已导入的副本仍可查看。'))}
            {state.state === 'revoking' && act('仅移除本地凭证', accountAction('forget',
              '已移除本地凭证。飞书端未确认撤销，请在飞书管理此应用的授权。'))}
          </div>}
          {state.documents.length > 0 && <section className="feishu-library" aria-label="我的飞书副本"><h3>我的飞书副本</h3>
            <ul>{state.documents.map(item => <li key={item.id}><strong>{item.title}</strong><small>{item.spaceName}</small>
              <div className="actions">
                {act('查看', async () => showDoc(await request(endpoint + 'document?id=' + item.id)))}
                {onUseInShadow && act('带入 Shadow 草稿', async () => {
                  const source = await request(endpoint + 'document?id=' + item.id);
                  await onUseInShadow(source);
                })}
                {act('导出', async () => downloadDoc(await request(endpoint + 'document?id=' + item.id)))}
                {act('删除副本', () => setRemoving(item.id))}
              </div>
              {removing === item.id && <div><p>从玩家档案删除《{item.title}》的导入副本？</p><div className="actions">
                {act('确认删除', async () => { await request(endpoint + 'delete', { id: item.id });
                  if (doc?.id === item.id) showDoc(null); setRemoving(null); await refresh(); message('已删除导入副本。'); })}
                {act('取消删除', () => setRemoving(null))}
              </div></div>}
            </li>)}</ul>
          </section>}
          {doc && <section className="feishu-document"><h3>{doc.title}</h3>{act('关闭正文', () => showDoc(null))}<pre>{doc.text}</pre></section>}
        </>}
      </>}
    </div>
  </details>;
}
export default FeishuKnowledge;
