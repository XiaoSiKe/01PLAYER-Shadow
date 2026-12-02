import { useEffect, useId, useRef, useState } from 'react';
import { Button, Frame } from './OfficialUi';
import { Modal } from './kit';
import { Icon } from './icons';
import { PixelIcon } from './PixelIcon';
import FriendScene from './FriendScene';
import Avatar from './Avatar';
import { playerPath, request } from './api';
import { useFriendPage } from './useFriendPage';
import './friends.css';

const empty = [];
const kinds = {
  friend: ['好友', 'friends'],
  partner: ['伴侣', 'heart'],
  goal: ['共同目标', 'flag'],
  walk: ['散步', 'compass'],
  availability: ['空档', 'clock'],
  anniversary: ['纪念日', 'calendar'],
};
const label = (row) => row.playerName || row.playerId;

function portraitSeed(id) {
  let seed = 0;
  for (const letter of id) seed = (Math.imul(seed, 31) + letter.charCodeAt(0)) >>> 0;
  return seed;
}

function NameCard({ player, command, close }) {
  const field = useRef(null);
  const [copied, setCopied] = useState('');
  const [busy, setBusy] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(player.id);
      setCopied('玩家编号已复制。');
    } catch {
      field.current?.focus();
      field.current?.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {}
      setCopied(ok ? '玩家编号已复制。' : '编号已选中，可以手动复制。');
    }
  }
  const inviteUrl = new URL('/player/', location.origin);
  inviteUrl.hash = 'friend-invite?' + new URLSearchParams({ player: player.id });
  const [showLink, setShowLink] = useState(false);
  async function shareInvite() {
    try {
      if (navigator.share) {
        await navigator.share({ title: '零一玩家 · 好友邀请', text: '在 Shadow 加我为好友', url: inviteUrl.href });
        return;
      }
      await navigator.clipboard.writeText(inviteUrl.href);
      setCopied('邀请链接已复制。');
    } catch (error) {
      if (error.name !== 'AbortError') setShowLink(true);
    }
  }
  async function activate() {
    setBusy(true);
    try {
      await command('profile/save', { version: player.version || 0 }, '好友编号已启用。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="我的玩家名片" onClose={close} busy={busy}>
      <div className="friend-pass">
        <Avatar appearance={player.avatar || {}} />
        <strong>{player.avatar?.nickname || player.name}</strong>
      </div>
      {player.persisted ? (
        <>
          <label className="community-field field">
            <span>我的玩家编号</span>
            <input ref={field} readOnly value={player.id} onFocus={(e) => e.target.select()} />
          </label>
          <p className="hint">把编号发给朋友，对方就能邀请你。</p>
          <Button kind="primary wide" onClick={copy}>
            复制玩家编号
          </Button>
          <Button kind="wide" onClick={shareInvite}>分享好友邀请链接</Button>
          {showLink && <label>我的好友邀请链接<input readOnly value={inviteUrl.href} onFocus={event => event.target.select()} /></label>}
          <p className="friend-feedback" role="status">
            {copied}
          </p>
        </>
      ) : (
        <>
          <p className="hint">启用编号后，朋友就能通过编号找到你并发送邀请。</p>
          <Button kind="primary wide" onClick={activate} disabled={busy || !player.id}>
            {busy ? '正在启用…' : '启用我的好友编号'}
          </Button>
        </>
      )}
    </Modal>
  );
}

const ideas = [
  { action: 'walk', icon: 'compass', title: '晚饭后走一圈，各挑一条没走过的路。' },
  { action: 'shared', icon: 'book', title: '各读一页书，下次见面交换喜欢的那句话。' },
  { action: 'walk', icon: 'map', title: '散步时各拍一张同色的东西，碰面再揭晓。' },
  {
    action: 'share',
    kind: 'availability',
    icon: 'clock',
    title: '这周留出十分钟，交换一件最近的小发现。',
  },
  { action: 'shared', icon: 'flag', title: '各练会一个小技能，周末轮流当老师。' },
  {
    action: 'share',
    kind: 'anniversary',
    icon: 'calendar',
    title: '定下一个属于你们的日子，明年再一起过。',
  },
];

function IdeaPicker({ target, open }) {
  const [index, setIndex] = useState(() => portraitSeed(target?.playerId || '') % ideas.length);
  const idea = ideas[index];
  function draw() {
    const step = 1 + Math.floor(Math.random() * (ideas.length - 1));
    setIndex((previous) => (previous + step) % ideas.length);
  }
  return (
    <section className="friend-ideas" aria-label="约定灵感">
      <div className="friend-idea-heading">
        <h2>约定灵感</h2>
        <button type="button" onClick={draw}>
          <Icon name="refresh" size={14} />
          换个点子
        </button>
      </div>
      <div className="friend-idea-body" aria-live="polite" aria-atomic="true">
        <PixelIcon key={index} name={idea.icon} size={25} />
        <p>{idea.title}</p>
      </div>
      {target && (
        <Button
          kind="small"
          onClick={() =>
            open(idea.action, {
              ...target,
              title: idea.title,
              ...(idea.kind ? { kind: idea.kind } : {}),
            })
          }
        >
          用这个点子邀请
        </Button>
      )}
    </section>
  );
}

function Welcome({ session, invite }) {
  return (
    <>
      <Frame className="friend-welcome">
        <div className="friend-screen">
          <FriendScene />
        </div>
        <div className="friend-welcome-copy">
          <h2>找个搭子，一起玩。</h2>
          <p>交换玩家编号，邀请朋友加入。下次散步、想完成的小目标，都可以约在这里。</p>
          <Button kind="primary" onClick={invite}>
            <Icon name="plus" size={16} />
            {session ? '添加好友' : '登录后添加好友'}
          </Button>
        </div>
      </Frame>
      <IdeaPicker />
    </>
  );
}

function PageControls({ pages, text }) {
  const failed = pages.filter((p) => p.error);
  const more = pages.filter((p) => p.hasMore);
  const busy = pages.some((p) => p.busy);
  if (!failed.length && !more.length && !busy) return null;
  return (
    <div className="friend-paging">
      {failed.length > 0 && (
        <p role="alert">{failed[0].error?.message || String(failed[0].error)}</p>
      )}
      <Button
        kind="small"
        disabled={busy}
        onClick={() =>
          failed.length ? failed.forEach((p) => p.retry()) : more.forEach((p) => p.loadMore())
        }
      >
        {busy ? '正在读取…' : failed.length ? '重新读取' : text}
      </Button>
    </div>
  );
}

function revoke(open, row, group, actionLabel) {
  const friend = group === 'relationship' && row.kind === 'friend' && row.status === 'accepted';
  open('revoke', {
    id: row.id,
    group,
    actionLabel,
    confirmHint: friend
      ? '与' + label(row) + '解除好友后，双方的伴侣关系、约定和共享授权也会移除。'
      : '确认' + actionLabel + '？对方也会看到这项变更。',
  });
}

function TogetherItem({ row, open, command }) {
  const [title, icon] = kinds[row.kind];
  const goal = row.kind === 'goal';
  return (
    <details className="together-item">
      <summary>
        <PixelIcon name={icon} size={22} />
        <span>
          <strong>{row.title}</strong>
          <small>{goal ? '共同目标 · 已推进 ' + row.progress + ' 次' : title}</small>
        </span>
        <Icon name="down" size={15} />
      </summary>
      <div className="together-settings">
        {goal && (
          <Button
            kind="small"
            onClick={() =>
              command('domains/shared.advance', { id: row.id }, '共同目标已推进一次。')
            }
          >
            推进一次
          </Button>
        )}
        <p>
          {row.aiMutualConsent ? '双方均已允许此项用于外部 AI 分析。' : '此项目前仅用于本地分析。'}
        </p>
        <div className="friend-tools">
          <Button
            kind="small"
            onClick={() =>
              command(
                'domains/share.ai-consent',
                { id: row.id, allow: !row.aiMyConsent },
                '本项分析授权已更新。',
              )
            }
          >
            {row.aiMyConsent ? '撤回本项 AI 授权' : '允许本项用于外部 AI'}
          </Button>
          <Button kind="small" onClick={() => revoke(open, row, 'share', '撤回共享')}>
            撤回共享
          </Button>
        </div>
      </div>
    </details>
  );
}

function FriendDetails({ peer, domains, open, command }) {
  const playerId = peer.playerId;
  const target = { playerId, playerName: label(peer) };
  const rel = useFriendPage({
    section: 'relationships',
    rows: domains.relationships || empty,
    playerId,
  });
  const goals = useFriendPage({
    section: 'sharedGoals',
    rows: domains.sharedGoals || empty,
    playerId,
    status: 'accepted',
  });
  const shares = useFriendPage({
    section: 'shares',
    rows: domains.shares || empty,
    playerId,
    status: 'accepted',
  });
  const together = [...goals.items, ...shares.items].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
  );
  const partner = rel.items.find((r) => r.kind === 'partner');
  const friend = rel.items.find((r) => r.kind === 'friend' && r.status === 'accepted');
  return (
    <div className="friend-detail">
      <div className="friend-shortcuts">
        {[
          ['shared', 'flag', '共同目标'],
          ['walk', 'compass', '约去散步'],
          ['share', 'calendar', '其他约定'],
        ].map(([id, icon, text]) => (
          <Button key={id} kind="small" onClick={() => open(id, target)}>
            <PixelIcon name={icon} size={20} />
            {text}
          </Button>
        ))}
      </div>
      <details className="friend-idea-fold">
        <summary>
          <PixelIcon name="ticket" size={18} />
          抽个约定点子 <Icon name="down" size={14} />
        </summary>
        <IdeaPicker target={target} open={open} />
      </details>
      {together.map((row) => (
        <TogetherItem key={row.id} row={row} open={open} command={command} />
      ))}
      <PageControls pages={[goals, shares]} text="查看更多约定" />
      {friend && (
        <details className="friend-manage">
          <summary>
            管理关系 <Icon name="down" size={13} />
          </summary>
          <div className="friend-tools">
            {partner ? (
              <Button
                kind="small"
                onClick={() =>
                  revoke(
                    open,
                    partner,
                    'relationship',
                    partner.status === 'accepted' ? '解除伴侣关系' : '取消伴侣邀请',
                  )
                }
              >
                {partner.status === 'accepted' ? '解除伴侣关系' : '取消伴侣邀请'}
              </Button>
            ) : (
              <Button kind="small" onClick={() => open('partner', target)}>
                邀请成为伴侣
              </Button>
            )}
            <Button kind="small" onClick={() => revoke(open, friend, 'relationship', '解除好友')}>
              解除好友
            </Button>
          </div>
        </details>
      )}
      <PageControls pages={[rel]} text="查看更多关系" />
    </div>
  );
}

function Invitation({ row, command, open, showProfile }) {
  const relationship = row.kind === 'friend' || row.kind === 'partner';
  const incoming = row.direction === 'incoming';
  const group = relationship ? 'relationship' : row.kind === 'goal' ? 'shared' : 'share';
  const [kind, icon] = kinds[row.kind];
  const subject = relationship ? label(row) : row.title;
  return (
    <article className="friend-invite-row" aria-label={subject}>
      <div className="friend-invite-title">
        <span className="friend-invite-stamp">
          <PixelIcon name={icon} size={24} />
        </span>
        <div>
          <h3>{relationship ? <button type="button" id={'inviter-' + row.id}
              aria-label={'查看' + label(row) + '的主页'} onClick={event => showProfile(row.playerId, event.currentTarget.id)}>
              {subject} <Icon name="chevron" size={13} />
            </button> : subject}</h3>
          <p>
            {relationship
              ? incoming
                ? '邀请你成为' + kind
                : '等待对方接受' + kind + '邀请'
              : (incoming ? '来自 ' : '邀请 ') + label(row) + ' · ' + kind}
          </p>
        </div>
      </div>
      <div className="friend-invite-buttons">
        {incoming ? (
          <>
            <Button
              kind="primary small"
              onClick={() =>
                command(
                  'domains/' + group + '.respond',
                  { id: row.id, accept: true },
                  '已接受邀请。',
                )
              }
            >
              接受
            </Button>
            <Button
              kind="small"
              onClick={() =>
                command(
                  'domains/' + group + '.respond',
                  { id: row.id, accept: false },
                  '已婉拒邀请。',
                )
              }
            >
              婉拒
            </Button>
          </>
        ) : (
          <Button kind="small" onClick={() => revoke(open, row, group, '撤回邀请')}>
            撤回邀请
          </Button>
        )}
      </div>
    </article>
  );
}

function Inbox({ domains, command, open, showProfile }) {
  const status = 'pending';
  const rel = useFriendPage({
    section: 'relationships',
    rows: domains.relationships || empty,
    status,
  });
  const goals = useFriendPage({
    section: 'sharedGoals',
    rows: domains.sharedGoals || empty,
    status,
  });
  const shares = useFriendPage({ section: 'shares', rows: domains.shares || empty, status });
  const pages = [rel, goals, shares];
  const invitations = pages
    .flatMap((p) => p.items)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  return (
    <>
      {['incoming', 'outgoing'].map((direction) => {
        const rows = invitations.filter((r) => r.direction === direction);
        return (
          rows.length > 0 && (
            <section className="friend-inbox" key={direction}>
              <h2>{direction === 'incoming' ? '收到的邀请' : '我发出的邀请'}</h2>
              {rows.map((row) => (
                <Invitation key={row.id} row={row} open={open} command={command} showProfile={showProfile} />
              ))}
            </section>
          )
        );
      })}
      {!invitations.length && pages.every((p) => !p.busy && !p.error) && (
        <p className="friend-quiet">
          <PixelIcon name="ticket" size={24} />
          当前没有待处理的邀请。
        </p>
      )}
      <PageControls pages={pages} text="查看更多邀请" />
    </>
  );
}

function FriendSearch({ showProfile }) {
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const work = useRef(null);
  useEffect(() => () => work.current?.abort(), []);
  function update(value) {
    work.current?.abort();
    setBusy(false);
    setQuery(value);
    setError('');
    setRows(null);
  }
  async function search(event) {
    event.preventDefault();
    const term = query.trim();
    if (!term) return;
    work.current?.abort();
    const controller = new AbortController();
    work.current = controller;
    setBusy(true);
    setRows(null);
    setError('');
    try {
      const data = await request(playerPath + 'social/search?q=' + encodeURIComponent(term),
        undefined, undefined, { signal: controller.signal });
      if (!controller.signal.aborted) setRows(data.rows);
    } catch (err) {
      if (!controller.signal.aborted && !err.sessionChanged) setError(err.message);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return <section className="friend-search" aria-label="查找玩家">
    <form onSubmit={search} role="search">
      <label><Icon name="search" size={18} />
        <input autoFocus type="search" aria-label="昵称或玩家编号" placeholder="昵称或玩家编号" value={query}
          maxLength={100} enterKeyHint="search" onChange={event => update(event.target.value)} />
      </label>
      <Button kind="small primary" type="submit" disabled={busy || !query.trim()}>搜索</Button>
    </form>
    {error && <p className="error" role="alert">{error}</p>}
    {busy && <p className="square-note" role="status">正在查找…</p>}
    {rows && (rows.length ? <ul className="friend-search-results" aria-label="玩家搜索结果">
      {rows.map(row => <li key={row.id}><button type="button" className="friend-person" id={'search-' + row.id}
        aria-label={'查看' + row.name + '的主页'} onClick={event => showProfile(row.id, event.currentTarget.id, row.searchProof)}>
        <Avatar appearance={row.avatar || {}} /><span className="friend-person-copy"><strong>{row.name}</strong>
          {(row.school || row.major) && <small>{[row.school, row.major].filter(Boolean).join(' · ')}</small>}</span>
        {row.relationship === 'friend' && <small>好友</small>}
        <Icon name="chevron" size={15} />
      </button></li>)}
    </ul> : <p className="square-note" role="status">没有找到匹配的玩家。可以换个昵称，或输入完整玩家编号。</p>)}
  </section>;
}

function Roster({ domains, open, command, showProfile }) {
  const [expanded, setExpanded] = useState(null);
  const contacts = useFriendPage({
    section: 'relationships',
    rows: domains.relationships || empty,
    status: 'accepted',
  });
  const unique = new Map();
  for (const row of contacts.items) {
    const found = unique.get(row.playerId);
    if (!found || row.kind === 'partner') unique.set(row.playerId, row);
  }
  const shared = new Map();
  for (const item of [...(domains.sharedGoals || []), ...(domains.shares || [])]) {
    if (item.status !== 'accepted') continue;
    const previous = shared.get(item.playerId);
    if (!previous || item.createdAt > previous.createdAt) shared.set(item.playerId, item);
  }
  const listId = useId();
  return (
    <>
      {unique.size === 0 && !contacts.busy && !contacts.error && (
        <p className="friend-quiet">
          <PixelIcon name="friends" size={24} />
          好友邀请被接受后，对方会出现在这里。
        </p>
      )}
      <ul className="friend-roster">
        {[...unique.values()].map((peer) => {
          const active = expanded === peer.playerId,
            latest = shared.get(peer.playerId);
          const detailsId = listId + '-' + peer.id;
          return (
            <li key={peer.playerId}>
              <div className="friend-contact">
              <button type="button" className="friend-person" id={'contact-' + peer.playerId}
                aria-label={'查看' + label(peer) + '的主页'} onClick={event => showProfile(peer.playerId, event.currentTarget.id)}>
                <Avatar appearance={peer.playerAvatar || { color: peer.playerAvatarColor }} />
                <span className="friend-person-copy">
                  <strong>
                    {label(peer)}
                    {peer.kind === 'partner' && (
                      <span className="partner-mark">
                        <PixelIcon name="heart" size={13} />
                        伴侣
                      </span>
                    )}
                  </strong>
                  <small>
                    {latest
                      ? kinds[latest.kind][0] + ' · ' + latest.title
                      : '编号末位 · ' + peer.playerId.slice(-6)}
                  </small>
                </span>
              </button>
              <button type="button" className="friend-contact-detail" aria-expanded={active}
                aria-controls={active ? detailsId : undefined} aria-label={'查看' + label(peer) + '的好友详情'}
                onClick={() => setExpanded(active ? null : peer.playerId)}>
                约定 <Icon name="down" size={14} />
              </button>
              </div>
              {active && (
                <div id={detailsId}>
                  <FriendDetails peer={peer} domains={domains} open={open} command={command} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <PageControls pages={[contacts]} text="查看更多好友" />
    </>
  );
}

export default function Friends({ s, session, login, command, open, reload, refresh, showProfile }) {
  const p = s.player || {},
    d = s.domains || {};
  const [tab, setTab] = useState(null),
    [card, setCard] = useState(false),
    [searching, setSearching] = useState(false),
    [updating, setUpdating] = useState(false);
  const dataOnEntry = useRef(!!s.player?.id);
  useEffect(() => {
    if (dataOnEntry.current) reload().catch(() => {});
  }, [reload]);
  const rows = [...(d.relationships || []), ...(d.sharedGoals || []), ...(d.shares || [])];
  const pending = rows.filter((r) => r.status === 'pending');
  const incoming = pending.filter((r) => r.direction === 'incoming').length;
  const screen =
    tab ||
    (pending.length && !d.relationships?.some((r) => r.status === 'accepted')
      ? 'invitations'
      : 'roster');
  const populated = session && rows.length > 0;
  const invite = () => (session ? setSearching(true) : login());
  async function update() {
    setUpdating(true);
    try {
      await refresh('好友列表已刷新。');
    } finally {
      setUpdating(false);
    }
  }
  return (
    <div className="page-body friends-page">
      <header className="friends-heading">
        <h1 className="page-title">{searching ? '查找玩家' : '好友'}</h1>
        {searching && <Button kind="small" onClick={() => setSearching(false)}>返回好友</Button>}
        {!searching && populated && (
          <Button kind="small" onClick={invite}>
            <Icon name="plus" size={15} />
            添加好友
          </Button>
        )}
        {!searching && session && !populated && p.id && (
          <Button kind="small" aria-label="我的玩家名片" onClick={() => setCard(true)}>
            <PixelIcon name="ticket" size={17} />
            我的名片
          </Button>
        )}
      </header>
      {searching ? <FriendSearch showProfile={showProfile} /> : session && !s.player ? (
        <p className="friend-quiet" role="status">
          正在读取好友资料…
        </p>
      ) : !populated ? (
        <Welcome session={session} invite={invite} />
      ) : (
        <>
          <Frame className="friend-pass-frame">
            <button
              className="friend-id-strip"
              onClick={() => setCard(true)}
              aria-label="我的玩家名片"
              type="button"
            >
              <span>
                <strong>我的玩家名片</strong>
                <small>{p.persisted ? '查看或复制玩家编号' : '启用编号，让朋友找到你'}</small>
              </span>
              <span className="friend-card-art">
                <FriendScene />
              </span>
              <Icon name="chevron" size={15} />
            </button>
          </Frame>
          <div className="friend-switch">
            <div role="group" aria-label="好友视图">
              {[
                ['roster', '好友列表'],
                ['invitations', '邀请'],
              ].map(([key, text]) => (
                <button
                  type="button"
                  key={key}
                  aria-label={text}
                  aria-pressed={screen === key}
                  onClick={() => setTab(key)}
                >
                  {text}
                  {key === 'invitations' && incoming > 0 && (
                    <span aria-hidden="true" className="friend-unread">
                      •
                    </span>
                  )}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="friend-reload"
              aria-label="刷新好友列表"
              disabled={updating}
              onClick={update}
            >
              <Icon name="refresh" size={16} />
            </button>
          </div>
          {screen === 'roster' ? (
            <Roster domains={d} open={open} command={command} showProfile={showProfile} />
          ) : (
            <Inbox domains={d} command={command} open={open} showProfile={showProfile} />
          )}
        </>
      )}
      {!searching && session && !populated && p.id && (
        <button type="button" className="friend-refresh-empty" disabled={updating} onClick={update}>
          <Icon name="refresh" size={15} />
          {updating ? '正在刷新…' : '刷新好友邀请'}
        </button>
      )}
      {card && session && p.id && (
        <NameCard player={p} close={() => setCard(false)} command={command} />
      )}
    </div>
  );
}
