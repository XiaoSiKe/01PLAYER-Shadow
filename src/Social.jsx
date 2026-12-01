import { useEffect, useState } from 'react';
import { Button, fmt } from './kit';
import { Icon } from './icons';
import { PixelIcon } from './PixelIcon';
import Avatar from './Avatar';
import { socialChannels } from './navigation';
import { useSocialPage, useSocialWrite } from './useSocial';
import PostInteractions from './PostInteractions';
import './social.css';

const channelTitles = { friends: socialChannels.circle, square: socialChannels.square };

function SocialPosts({ feed, write, zone, showProfile, label, empty, active = true }) {
  const [notice, setNotice] = useState('');
  const [openPost, setOpenPost] = useState(null);
  function updatePost(id, fields) {
    feed.change(data => ({ ...data, rows: data.rows.map(row => row.id === id ? { ...row, ...fields } : row) }));
  }
  function forget(id) {
    feed.change(data => ({ ...data, rows: data.rows.filter(row => row.id !== id) }));
    setNotice('动态已撤回。');
  }
  return <section className="square-feed" aria-label={label}>
    {notice && <p className="square-note" role="status">{notice}</p>}
    {feed.data?.rows?.map(row => (
      <article className={'square-post' + (showProfile ? '' : ' profile-post')} key={row.id} aria-label={row.authorName + '的动态'}>
        <header>
          {showProfile ? <button type="button" className="social-author" id={'post-' + row.id}
            aria-label={'查看' + row.authorName + '的主页'} onClick={event => showProfile(row.authorId, event.currentTarget.id)}>
            <Avatar appearance={row.authorAvatar || {}} /><strong>{row.authorName}</strong>
          </button> : <span>{channelTitles[row.audience]}</span>}
          <time dateTime={row.createdAt}>{fmt(row.createdAt, zone)}</time>
        </header>
        <div className="square-post-body">
          <p>{row.text}</p>
          <PostInteractions row={row} write={write} active={active} open={openPost === row.id}
            toggle={() => setOpenPost(openPost === row.id ? null : row.id)} onChange={fields => updatePost(row.id, fields)}
            refresh={() => feed.read()} onWithdraw={() => forget(row.id)} />
        </div>
      </article>
    ))}
    {feed.loading && <p className="square-note" role="status">正在读取动态…</p>}
    {feed.error && <p className="error" role="alert">{feed.error}</p>}
    {feed.error || feed.data?.nextCursor ? <Button kind="small" disabled={feed.loading}
      onClick={() => feed.read(feed.error ? null : feed.data.nextCursor)}>
      {feed.error ? '重新读取' : '更早的动态'}
    </Button> : feed.data && !feed.loading && !feed.data.rows?.length && <p className="square-note">{empty}</p>}
  </section>;
}

const destinations = [
  ['circle', socialChannels.circle, 'friends', '与好友分享近况'],
  ['square', socialChannels.square, 'compass', '看看其他玩家的生活'],
  ['friends', '好友', 'ticket', '查找玩家与查看邀请'],
];

function SocialHub({ go, active }) {
  const counts = useSocialPage('square/count', active);
  return <div className="page-body square-page social-hub">
    <header className="square-heading">
      <h1 className="page-title">社交</h1>
      {counts.data && <p><span><strong>{counts.data.playerCount.toLocaleString('zh-CN')}</strong> 位玩家已建立档案</span>
        {counts.data.onlineCount != null && <span> · 近两分钟 <strong>{counts.data.onlineCount.toLocaleString('zh-CN')}</strong> 人在线</span>}</p>}
      {counts.error && <button className="text-action" onClick={() => counts.read()}>重新读取人数</button>}
    </header>
    <div className="social-entrances" role="group" aria-label="社交入口">
      {destinations.map(([id, title, icon, hint]) => <a key={id} id={'enter-' + id} href={'#' + id} aria-label={title}
        onClick={event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          go(id, { originId: event.currentTarget.id });
        }}>
        <span className="social-entry-icon"><PixelIcon name={icon} size={28} /></span>
        <span className="social-entry-copy"><strong>{title}</strong><small>{hint}</small></span>
        <Icon name="chevron" size={16} />
      </a>)}
    </div>
  </div>;
}

function SocialFeed({ page, s, session, login, write, reload, showProfile, active, draft, setDraft, whoopRef, clearMetric }) {
  const channel = page === 'circle' ? 'friends' : 'square';
  const friends = channel === 'friends';
  const [notice, setNotice] = useState('');
  const feed = useSocialPage(session ? 'square?audience=' + channel : null, active);
  const mutation = useSocialWrite(write);
  async function publish(event) {
    event.preventDefault();
    if (!draft.trim()) return;
    if (await mutation.save('square.publish', { text: draft.trim(), audience: channel, ...(friends && whoopRef && {whoopRef}) })) {
      setDraft('', draft); if (friends) clearMetric();
      setNotice('已发布到' + socialChannels[page] + '。');
      await feed.read();
      if (!s.player?.persisted) void reload().catch(() => {});
    }
  }
  return <div className="page-body square-page social-timeline">
    <h1 className="page-title">{socialChannels[page]}</h1>
    {session ? <form className="square-compose" onSubmit={publish}>
      <textarea aria-label={friends ? '朋友圈动态' : '广场动态'} placeholder={friends ? '和好友聊聊近况…' : '想和大家分享什么？'}
        maxLength={500} value={draft} disabled={mutation.busy}
        onChange={event => { setDraft(event.target.value); if (friends && !event.target.value) clearMetric(); }} />
      <div className="square-compose-actions">
        <small>{friends ? '仅自己和好友可见' : '所有登录玩家可见'}</small>
        <Button kind="small primary" type="submit" disabled={mutation.busy || !draft.trim()}>发布</Button>
      </div>
    </form> : <div className="square-guest">
      <p>{friends ? '和好友分享近况，动态只在你们之间可见。' : '在广场看看其他玩家的近况，也可以分享自己的文字。'}</p>
      <Button kind="primary" onClick={login}>{friends ? '登录进入朋友圈' : '登录进入广场'}</Button>
    </div>}
    {notice && <p className="square-note" role="status">{notice}</p>}
    {mutation.error && <p className="error" role="alert">{mutation.error}</p>}
    {session && <SocialPosts feed={feed} write={write} active={active} zone={s.player?.timezone} showProfile={showProfile}
      label={friends ? '朋友圈动态列表' : '广场动态列表'} empty={friends ? '朋友圈还没有动态，和好友分享第一条近况吧。' : '广场还没有动态，留下一句近况吧。'} />}
  </div>;
}

export default function Social(props) {
  const [drafts, setDrafts] = useState({ circle: '', square: '' });
  const [metric, setMetric] = useState(null);
  const { page, friendsPrompt, consumeFriendsPrompt } = props;
  useEffect(() => {
    if (page !== 'circle' || !friendsPrompt) return;
    setDrafts(previous => ({...previous,circle:friendsPrompt.text}));
    setMetric(friendsPrompt.ref);
    consumeFriendsPrompt();
  }, [page, friendsPrompt]);
  if (page === 'social') return <SocialHub go={props.go} active={props.active} />;
  function setDraft(value, expected) {
    setDrafts(old => expected !== undefined && old[page] !== expected ? old : { ...old, [page]: value });
  }
  return <SocialFeed key={page} {...props} draft={drafts[page]} setDraft={setDraft} whoopRef={page === 'circle' ? metric : null} clearMetric={()=>setMetric(null)} />;
}

export function SocialProfile({ s, session, login, playerId, write, reload, searchProof }) {
  const feed = useSocialPage(session ? 'social/profile?id=' + encodeURIComponent(playerId) : null);
  const mutation = useSocialWrite(write);
  const person = feed.data?.profile;
  async function connect() {
    const incoming = person.relationship === 'incoming';
    const ok = await mutation.save(incoming ? 'relationship.respond' : 'relationship.request', incoming
      ? { id: person.relationshipId, accept: true } : { playerId: person.id, kind: 'friend', ...(searchProof && { searchProof }) });
    if (ok) {
      await feed.read();
      void reload().catch(() => {});
    }
  }
  return <div className="page-body social-profile">
    {person ? <>
      <header className="social-identity">
        <Avatar appearance={person.avatar || {}} />
        <div className="social-identity-copy"><h1>{person.name}</h1>{(person.school || person.major) && <p>{[person.school, person.major].filter(Boolean).join(' · ')}</p>}</div>
        {(person.relationship === 'incoming' || (person.relationship === 'none' && (person.allowSquareRequests || searchProof))) ?
          <Button kind="small" disabled={mutation.busy || feed.loading} onClick={connect}>
            {person.relationship === 'incoming' ? '接受邀请' : '添加好友'}
          </Button> : ['friend', 'outgoing'].includes(person.relationship) && <small>{person.relationship === 'friend' ? '已是好友' : '已发送邀请'}</small>}
      </header>
      {person.bio && <p className="social-bio">{person.bio}</p>}
      <h2 className="social-profile-feed-title">动态</h2>
    </> : <h1 className="page-title">玩家主页</h1>}
    {mutation.error && <p className="error" role="alert">{mutation.error}</p>}
    {session ? <SocialPosts feed={feed} write={write} zone={s.player?.timezone} label="玩家动态列表" empty="暂无可见动态。" /> :
      <Button kind="primary" onClick={login}>登录查看玩家主页</Button>}
  </div>;
}
