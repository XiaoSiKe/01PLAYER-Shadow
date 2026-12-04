import { useEffect, useState } from 'react';
import { newKey, playerPath, request } from './api';
import { Button, fmt, Row } from './kit';

export default function CourseSubscriptions({ write, onDone, zone }) {
  const [url, setUrl] = useState('');
  const [preview, setPreview] = useState(null);
  const [feeds, setFeeds] = useState([]);
  const [revision, reload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [listError, setListError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    request(playerPath+'course-feeds/list',undefined,undefined,{signal:controller.signal})
      .then(result=>{ if (!controller.signal.aborted) { setFeeds(result.feeds); setListError(false); } })
      .catch(e=>{ if (!controller.signal.aborted && !e.sessionChanged) setListError(true); });
    return ()=>controller.abort();
  },[revision]);

  async function run(action, body) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const key = action === 'subscribe' ? preview.previewId : newKey();
      const result = await write('course-feeds/'+action,body,key);
      if (action === 'preview') {
        setPreview(body.offset ? {...result,rows:[...preview.rows,...result.rows]} : result);
      } else {
        if (action === 'subscribe') { setUrl(''); setPreview(null); }
        reload(n=>n+1);
        await onDone(action === 'remove' ? '已取消订阅，已导入的课程保留。' : '课表已同步，共 '+result.count+' 节课。');
      }
    } catch (e) {
      if (!e.sessionChanged) {
        setError(e.message);
        if (e.status === 409) setPreview(null);
      }
    } finally { setBusy(false); }
  }
  return <section aria-label="链接订阅">
    <form onSubmit={event=>{event.preventDefault(); if (preview) void run('subscribe',{previewId:preview.previewId});
      else void run('preview',{url:url.trim()});}}>
      <label className="community-field field"><span>日历订阅地址</span>
        <input type="url" autoComplete="off" spellCheck={false} autoCapitalize="none" required
          placeholder="粘贴 HTTPS 或 webcal 链接" disabled={busy} value={url}
          onChange={e=>{setUrl(e.target.value);setPreview(null);setError('');}}/>
      </label>
      {preview && <div className="receipt"><strong>预览 · {preview.count} 节课</strong>
        {preview.rows.map(row=><Row key={JSON.stringify([row.uid,row.key])} title={row.title}
          detail={[fmt(row.startsAt,zone),row.location].filter(Boolean).join(' · ')}/>)}
        {preview.nextOffset != null && <Button disabled={busy} onClick={()=>run('preview',{
          previewId:preview.previewId,offset:preview.nextOffset})}>查看更多预览</Button>}
      </div>}
      <Button type="submit" kind="primary" disabled={busy || !url.trim()}>{busy ? '处理中…' : preview ? '确认订阅' : '预览链接'}</Button>
    </form>
    {error && <p className="error" role="alert">{error}</p>}
    {listError && <Button onClick={()=>reload(n=>n+1)}>重新读取订阅</Button>}
    {feeds.map(feed=><div key={feed.id} className="receipt">
      <strong>{feed.host}</strong><p className="hint">{feed.failed ? '上次同步失败 · ' : ''}最近同步 {fmt(feed.syncedAt,zone)}</p>
      <div className="actions"><Button disabled={busy} onClick={()=>run('refresh',{id:feed.id})}>立即同步</Button>
        <Button disabled={busy} onClick={()=>run('remove',{id:feed.id})}>取消订阅</Button></div>
    </div>)}
  </section>;
}
