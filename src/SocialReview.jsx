import { useEffect, useState } from 'react';
import { playerPath, request } from './api';

export default function SocialReview({ write }) {
  const [revision, refresh] = useState(0);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    request(playerPath + 'social/reports', undefined, undefined, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setRows(result.rows); })
      .catch(e => {
        if (controller.signal.aborted) return;
        setRows(null);
        setError(e.message);
      });
    return () => controller.abort();
  }, [revision]);

  async function review({ kind, id }, decision) {
    setBusy(true);
    try {
      await write('social/review', { kind, id, decision });
      setConfirming('');
      setRows(list => list?.filter(row => row.id !== id || row.kind !== kind) ?? null);
      refresh(n => n + 1);
    } catch (e) {
      setError(e.message);
      if (e.status === 401 || e.status === 403) setRows(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="settings-tool" aria-label="举报审核">
      <h2>举报审核</h2>
      {error && <p role="alert">{error}</p>}
      {rows?.length === 0 && <p>目前没有待处理的举报。</p>}
      {!rows && !error && <p role="status">正在读取举报…</p>}
      {rows?.map(row => {
        const key = row.kind + row.id;
        const removing = confirming === key;
        return <article key={key}>
          <strong>{row.audience === 'friends' ? '朋友圈' : '玩家广场'} · {row.kind === 'post' ? '动态' : '评论'}</strong>
          <small>{row.reportCount} 人举报</small>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{row.text}</p>
          {removing && <p>{row.kind === 'post' ? '下架后，这条动态和下面的评论将一并移除。' : '下架后，这条评论将被移除。'}</p>}
          <div className="settings-shortcuts">
            <button type="button" disabled={busy} onClick={() => removing ? setConfirming('') : review(row, 'dismiss')}>
              {removing ? '取消' : '保留内容'}
            </button>
            <button type="button" disabled={busy} onClick={() => removing ? review(row, 'remove') : setConfirming(key)}>
              {removing ? '确认下架' : '下架内容'}
            </button>
          </div>
        </article>;
      })}
      <button type="button" className="settings-link" disabled={busy} onClick={() => refresh(n => n + 1)}>刷新举报</button>
    </section>
  );
}
