import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from './icons';
import { useSocialPage, useSocialWrite } from './useSocial';

function CommentThread({ post, write, composer, draft, setDraft, onCount, onWithdraw, refreshPost }) {
  const comments = useSocialPage('social/comments?id=' + encodeURIComponent(post.id));
  const moderation = useSocialWrite(write);
  const [manage, setManage] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [reported, setReported] = useState([]);
  const [feedback, setFeedback] = useState('');
  const input = useRef(null);
  // Keep the feed badge current when someone else has commented since the feed loaded.
  const count = comments.data?.commentCount;
  useEffect(() => {
    if (count != null && count !== post.commentCount) onCount(count);
  }, [count]);

  async function submit(event) {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    const result = await composer.save('square.comment', { id: post.id, text });
    if (!result) return;
    setDraft('');
    setFeedback('评论已发送。');
    input.current?.focus({ preventScroll: true });
    if (result.comment && comments.data) {
      comments.change(data => ({
        ...data, commentCount: result.commentCount,
        rows: [result.comment, ...data.rows.filter(item => item.id !== result.comment.id)],
      }));
      onCount(result.commentCount);
    } else await comments.read();
  }
  async function report(kind, id) {
    if (await moderation.save('square.report', { kind, id })) {
      setReported(old => [...old, id]);
      setFeedback('已提交审核。');
    }
  }
  async function withdraw() {
    if (await moderation.save('square.withdraw', { id: post.id })) onWithdraw();
  }
  function reportButton(kind, id, label) {
    return <button type="button" className="post-secondary" disabled={moderation.busy || reported.includes(id)}
      onClick={() => report(kind, id)}>{reported.includes(id) ? '已举报' : label}</button>;
  }
  return <div className="post-thread">
    {comments.data?.rows?.length > 0 && <ul className="post-comments" aria-label="评论列表">
      {comments.data.rows.map(item => <li key={item.id}>
        <p><strong>{item.authorName}</strong><span className="comment-divider"> · </span>{item.text}</p>
        {manage && !item.mine && reportButton('comment', item.id, '举报评论')}
      </li>)}
    </ul>}
    {comments.loading && !comments.data && <p className="square-note" role="status">正在读取评论…</p>}
    {comments.error && <div className="comment-error"><p className="error" role="alert">{comments.error}</p>
      <button type="button" onClick={async () => { await comments.read(); await refreshPost(); }}>重新读取</button></div>}
    {comments.data?.nextCursor && <button type="button" className="post-secondary" disabled={comments.loading}
      onClick={() => comments.read(comments.data.nextCursor)}>更早的评论</button>}
    <form className="comment-compose" onSubmit={submit}>
      <input ref={input} aria-label="写评论" placeholder="写评论…" enterKeyHint="send" maxLength={300} value={draft}
        onChange={event => setDraft(event.target.value)} readOnly={composer.busy} />
      <button type="submit" disabled={composer.busy || !draft.trim()}>发送</button>
    </form>
    {composer.error && <p className="error" role="alert">{composer.error}</p>}
    <div className="thread-utilities">
      <button type="button" className="post-secondary" aria-expanded={manage}
        onClick={() => { setManage(!manage); setConfirm(false); }}>{manage ? '收起操作' : '更多操作'}</button>
      {manage && (post.mine ? confirm ? <>
        <button type="button" className="post-secondary" disabled={moderation.busy} onClick={() => setConfirm(false)}>取消</button>
        <button type="button" className="post-secondary" disabled={moderation.busy} onClick={withdraw}>确认撤回</button>
      </> : <button type="button" className="post-secondary" onClick={() => setConfirm(true)}>撤回动态</button>
        : reportButton('post', post.id, '举报动态'))}
      {feedback && <span role="status">{feedback}</span>}
    </div>
    {moderation.error && <p className="error" role="alert">{moderation.error}</p>}
  </div>;
}

export default function PostInteractions({ row, write, active, open, toggle, onChange, refresh, onWithdraw }) {
  const reaction = useSocialWrite(write);
  const composer = useSocialWrite(write);
  const [draft, setDraft] = useState('');
  const threadId = useId();
  async function like() {
    const result = await reaction.save('square.like', { id: row.id, liked: !row.liked });
    if (!result) return;
    if (typeof result.liked === 'boolean') onChange({ liked: result.liked, likeCount: result.likeCount });
    else await refresh();
  }
  return <>
    <div className="post-actions">
      <button type="button" aria-label={row.liked ? '取消赞' : '点赞'} aria-pressed={Boolean(row.liked)}
        aria-describedby={row.likeCount ? threadId + '-likes' : undefined} disabled={reaction.busy} onClick={like}>
        <Icon name="heart" size={16} /><span id={threadId + '-likes'}>{row.likeCount || '赞'}</span>
      </button>
      <button type="button" aria-label="评论" aria-expanded={open} aria-controls={open ? threadId : undefined} disabled={composer.busy}
        aria-describedby={row.commentCount ? threadId + '-count' : undefined} onClick={toggle}>
        <Icon name="comment" size={16} /><span id={threadId + '-count'}>{row.commentCount || '评论'}</span>
      </button>
    </div>
    {reaction.error && <p className="error" role="alert">{reaction.error}</p>}
    {open && active && <div id={threadId}><CommentThread post={row} write={write} composer={composer} draft={draft} setDraft={setDraft}
      onCount={commentCount => onChange({ commentCount })} onWithdraw={onWithdraw} refreshPost={refresh} /></div>}
  </>;
}
