import { useEffect, useRef, useState } from 'react';
import { request, playerPath } from './api';
import { openProviderBrowser } from './provider-browser';
import { Button } from './kit';
import { whoopCategories, whoopGrantActions } from '../shared/whoop.js';

const endpoint = playerPath + 'whoop/';
const callbackText = { connected: 'WHOOP 已授权。', cancelled: '已取消 WHOOP 授权。', invalid: '授权链接已失效，请重新发起。', failed: 'WHOOP 未完成授权，请检查应用配置及权限。' };
const units = { sleep: '睡眠表现', recovery: '恢复分数', workout: '训练强度' };

function downloadSnapshot(snapshot) {
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([JSON.stringify(snapshot,null,2)],{type:'application/json'}));
  link.download='WHOOP-'+new Date(snapshot.syncedAt).toISOString().slice(0,10)+'.json';
  link.click(); setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}

export default function Whoop({ session, login, reload, askShadow, composeFriends }) {
  const [status, setStatus] = useState(null), [message, say] = useState(''), [busy, setBusy] = useState(false);
  const [types, setTypes] = useState(['sleep','recovery','workout']), [saveCopy, setSaveCopy] = useState(false), [auto, setAuto] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [selected,setSelected] = useState(null), [preview,setPreview] = useState(null);
  const [replacement,review] = useState(null), [previous,showPrevious] = useState(null), [deleting,confirmPreviousDelete] = useState(null);
  const inFlight = useRef(false);
  async function refresh() { setStatus(await request(endpoint + 'status')); }
  useEffect(() => {
    if (!session) return;
    const ctl = new AbortController();
    request(endpoint + 'status', undefined, undefined, { signal: ctl.signal }).then(setStatus).catch(e => { if (!ctl.signal.aborted) say(e.message); });
    const url = new URL(location.href);
    const result = callbackText[url.searchParams.get('whoop')];
    if (result) { say(result); url.searchParams.delete('whoop'); history.replaceState(history.state, '', url); }
    function foreground() { Promise.all([refresh(),reload()]).catch(e => { if (!e.sessionChanged) say(e.message); }); }
    window.addEventListener('lingyi-run-foreground', foreground);
    return () => { ctl.abort(); window.removeEventListener('lingyi-run-foreground', foreground); };
  }, [session?.id]);
  function begin(options) {
    if (status.replacementKey) {
      review({ ...options,replacementKey:status.replacementKey });
      return;
    }
    void act('start',options,'');
  }
  async function fetchPrevious(id,download) {
    try {
      const snapshot = await request(endpoint+'previous?id='+encodeURIComponent(id));
      if (download) downloadSnapshot(snapshot); else showPrevious(snapshot);
    } catch (error) { if (!error.sessionChanged) say(error.message); }
  }
  async function act(name, body, success) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); say('');
    try {
      if (name === 'start' && openProviderBrowser('whoop')) {
        say('请在系统浏览器登录同一 Shadow 账号并授权，完成后返回此页。');
        return;
      }
      const data = await request(endpoint + name, {
        ...(whoopGrantActions.includes(name) && {grant:status.generation ?? null}), ...body,
      });
      if (data.authorizationUrl) { location.assign(data.authorizationUrl); return; }
      if (name === 'excerpt') {
        setPreview({...data,purpose:body.purpose}); return;
      }
      review(null); setPreview(null); setSelected(null);
      if (name === 'delete-previous') { showPrevious(null); confirmPreviousDelete(null); }
      await refresh(); await reload(); say(success);
    } catch (e) {
      if (e.status === 409 && name === 'start') review(null);
      if (!e.sessionChanged) { say(e.message); await refresh().catch(() => {}); }
    } finally { inFlight.current = false; setBusy(false); }
  }
  if (!session) return <Button onClick={login}>登录后连接 WHOOP</Button>;
  return <section className="connect-detail">
    <p>通过 WHOOP 授权读取你选择的指标。副本保存在当前 Shadow 实例，仅本人可查看，可随个人档案导出。</p>
    {message && <p role="status">{message}</p>}
    {!status && <Button onClick={() => refresh().catch(e => say(e.message))}>刷新连接状态</Button>}
    {status?.setup && <p>{status.setup}</p>}
    {status?.state === 'disconnected' && !status.setup && <fieldset disabled={busy}>
      <legend>选择授权范围</legend>
      {Object.entries(whoopCategories).map(([type,label]) => <label key={type}><input type="checkbox" checked={types.includes(type)}
        onChange={e => setTypes(e.target.checked ? [...types,type] : types.filter(t => t!==type))} />{label}</label>)}
      <label><input type="checkbox" checked={saveCopy} onChange={e => setSaveCopy(e.target.checked)} />允许在我的个人档案中保存近七天的指标副本</label>
      <label><input type="checkbox" checked={auto} onChange={e => setAuto(e.target.checked)} />允许关闭页面后自动同步，每四小时更新一次</label>
      <p>{auto ? '将额外申请离线权限。断开后停止后台更新。' : '手动同步，仅在你点同步时更新。'}</p>
      <Button disabled={!types.length || !saveCopy} onClick={() => begin({categories:types,autoSync:auto,saveCopy})}>前往 WHOOP 授权</Button>
    </fieldset>}
    {replacement && <section aria-label="重新授权前确认"><h2>重新授权前确认</h2>
      {status.copy && <p>上次同步于 {new Date(status.copy.syncedAt).toLocaleString('zh-CN')} 的 {status.copy.records.length} 条记录将保留在「以前授权的副本」，仍可查看、导出或删除。</p>}
      <p>新授权会按本次选择读取{replacement.categories.map(k=>whoopCategories[k]).join('、')}。WHOOP 账号可能不同，首页提醒、Shadow 和好友分享需要分别重新开启。</p>
      <p>原授权已开启的用途：{[['notice','首页提醒'],['model','Shadow'],['friends','好友分享']].filter(([id])=>status.uses[id]).map(([,label])=>label).join('、') || '无'}。</p>
      {status.copy && <Button onClick={()=>downloadSnapshot(status.copy)}>先导出当前副本</Button>}
      <Button disabled={busy} onClick={()=>act('start',replacement,'')}>确认并前往 WHOOP</Button>
      <Button disabled={busy} onClick={()=>review(null)}>保留当前设置并取消</Button>
    </section>}
    {status?.pending && <Button disabled={busy} onClick={() => act('cancel', {}, '已取消本次授权。')}>取消本次授权</Button>}
    {status && status.state !== 'disconnected' && <>
      <p>{status.categories.map(k => whoopCategories[k]).join('、')} · {status.state === 'revoking' ? '已停止同步，等待远端撤销' :
        status.state === 'expired' ? '授权已失效' : status.autoSync ? '自动同步' : '手动同步'}</p>
      {status.lastError && <p>{status.lastError}</p>}
      <div className="actions">
        {status.state === 'expired' && <Button disabled={busy} onClick={()=>begin({categories:status.categories,saveCopy:true,autoSync:false})}>重新授权手动同步</Button>}
        {status.state === 'connected' && <Button disabled={busy} onClick={() => act('sync', {}, 'WHOOP 指标已更新。')}>立即同步</Button>}
        <Button disabled={busy} onClick={() => act('disconnect', {}, 'WHOOP 连接已断开。')}>{status.state === 'revoking' ? '重试撤销' : '撤销授权并断开'}</Button>
        {status.state === 'revoking' && <Button disabled={busy} onClick={() => act('forget', {}, '已清除本地凭据，请在 WHOOP 应用中撤销授权。')}>仅清除本地凭据</Button>}
      </div>
    </>}
    {status?.state === 'connected' && <>
      <fieldset disabled={busy}><legend>数据用途</legend>
        {Object.entries({notice:'在首页提醒我查看新记录',model:'允许我选择单条指标带入 Shadow',friends:'允许我选择单条指标分享给好友'}).map(([purpose,label]) =>
          <label key={purpose}><input type="checkbox" checked={status.uses[purpose]} onChange={e=>{
            const enabled=e.target.checked;
            setStatus(current=>({...current,uses:{...current.uses,[purpose]:enabled}}));
            void act('uses',{purpose,enabled},'已更新此项授权。');
          }}/>{label}</label>)}
      </fieldset>
      {status.autoSync ? <Button disabled={busy} onClick={()=>act('pause',{},'已停止后台同步；当前授权有效期内仍可手动同步。')}>关闭自动同步</Button> :
        <Button disabled={busy} onClick={()=>begin({categories:status.categories,saveCopy:true,autoSync:true})}>重新授权并开启自动同步</Button>}
    </>}
    {status?.copy && <section aria-label="我的 WHOOP 数据"><h2>我的 WHOOP 数据</h2>
      <p>上次同步 {new Date(status.copy.syncedAt).toLocaleString('zh-CN')}</p>
      {status.copy.records.length ? <ul className="connect-records">{status.copy.records.map(r => <li key={r.category+r.id}>
        <time dateTime={r.at}>{new Date(r.at).toLocaleDateString('zh-CN')}</time><span>{units[r.category]}</span><strong>{r.value === null ? '待评分' : r.value + (r.category==='workout' ? '' : '%')}</strong>
        {status.state === 'connected' && (status.uses.model || status.uses.friends) && r.value!==null &&
          <Button kind="small" disabled={busy} onClick={()=>{setSelected(r);setPreview(null);}}>选择</Button>}</li>)}</ul> : <p>近七天没有已选类别的记录。</p>}
      {selected && status.state === 'connected' && <div className="connect-selection"><h3>使用一条指标</h3>
        <p>{new Date(selected.at).toLocaleString('zh-CN')} · {units[selected.category]} {selected.value}</p>
        {!preview ? <div className="actions">{[['model','预览给 Shadow 的内容'],['friends','预览好友分享']].map(([purpose,label])=>
          status.uses[purpose] && <Button key={purpose} disabled={busy} onClick={()=>act('excerpt',{purpose,ref:{id:selected.id,category:selected.category,syncedAt:status.copy.syncedAt,grant:status.generation}},'')}>{label}</Button>)}</div> :
          <><p>{preview.text}</p><p>{preview.purpose === 'model' ? '进入草稿后，可编辑提问。点击发送时所选模型可收到这条指标。' : '进入朋友圈草稿后，可编辑文字。点击发布后，已确认的好友可查看。'}</p>
            <Button onClick={()=> preview.purpose === 'model' ? askShadow({appendText:preview.text,whoopRef:preview.ref}) : composeFriends(preview)}>加入{preview.purpose==='model'?'对话':'朋友圈'}草稿</Button></>}
        <Button onClick={()=>{setSelected(null);setPreview(null);}}>取消选择</Button>
      </div>}
      {confirmDelete ? <><p>删除此实例保存的 WHOOP 指标？{status.autoSync && '下次自动同步会生成新的副本。'}</p>
        <Button disabled={busy} onClick={() => { setConfirmDelete(null); void act('delete',confirmDelete,'已删除 WHOOP 副本。'); }}>确认删除</Button>
        <Button disabled={busy} onClick={() => setConfirmDelete(null)}>取消</Button></> :
        <Button disabled={busy} onClick={() => setConfirmDelete({grant:status.generation ?? null,revision:status.copy.revision})}>删除我的 WHOOP 副本</Button>}
    </section>}
    {status?.previous?.length > 0 && <section aria-label="以前授权的副本"><h2>以前授权的副本</h2>
      <p>这些记录仅供本人查阅，与当前 WHOOP 连接分别保存。</p>
      <ul className="connect-records">{status.previous.map(item=><li key={item.id}>
        <time>{new Date(item.syncedAt).toLocaleString('zh-CN')}</time><div className="actions">
          <Button disabled={busy} onClick={()=>fetchPrevious(item.id,false)}>查看</Button>
          <Button disabled={busy} onClick={()=>fetchPrevious(item.id,true)}>导出</Button>
          <Button disabled={busy} onClick={()=>confirmPreviousDelete(item.id)}>删除</Button>
          {deleting===item.id && <><Button disabled={busy} onClick={()=>act('delete-previous',{id:item.id},'已删除这份历史副本。')}>确认删除这份历史副本</Button>
            <Button onClick={()=>confirmPreviousDelete(null)}>取消</Button></>}
        </div></li>)}</ul>
      {previous && <><h3>{new Date(previous.syncedAt).toLocaleDateString('zh-CN')} 同步的记录</h3>
        <ul>{previous.records.map(r=><li key={r.category+r.id}>{new Date(r.at).toLocaleString('zh-CN')} · {units[r.category]} {r.value===null ? '待评分' : r.value+(r.category==='workout'?'':'%')}</li>)}</ul>
        <Button onClick={()=>showPrevious(null)}>收起历史副本</Button></>}
    </section>}
  </section>;
}
