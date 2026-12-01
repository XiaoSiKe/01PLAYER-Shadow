import React, { useEffect, useState } from 'react';
import { playerPath, request } from './api';
import { Button } from './kit';
import Friends from './Friends';
import Social, { SocialProfile } from './Social';

function FriendInvite(props) {
  const { session, login, socialPlayerId, go } = props;
  const [found, setFound] = useState(null), [error, setError] = useState(''), [attempt, retry] = useState(0);
  useEffect(() => {
    if (!session || !socialPlayerId || socialPlayerId === session.id) return;
    const controller = new AbortController();
    request(playerPath+'social/search?q='+encodeURIComponent(socialPlayerId), undefined, undefined, { signal:controller.signal })
      .then(({rows}) => {
        if (controller.signal.aborted) return;
        const player = rows.find(p => p.id===socialPlayerId);
        if (player) setFound(player); else setError('没有找到邀请你的玩家。');
      }).catch(e => { if (!controller.signal.aborted && !e.sessionChanged) setError(e.message); });
    return () => controller.abort();
  }, [session?.id, socialPlayerId, attempt]);
  if (found) return <SocialProfile {...props} playerId={socialPlayerId} searchProof={found.searchProof}/>;
  return <div className="page-body"><h1 className="page-title">好友邀请</h1>
    {!socialPlayerId ? <p>邀请链接缺少玩家编号。</p> : !session ? <>
      <p>登录后可以查看邀请人的名片，发送好友申请。</p><Button onClick={login}>登录或注册</Button></> :
      socialPlayerId === session.id ? <><p>这是你自己的邀请链接。</p><Button onClick={() => go('friends')}>我的好友</Button></> :
      error ? <><p role="alert">{error}</p><Button onClick={() => { setError(''); retry(n => n+1); }}>重试</Button></> :
      <p role="status">正在查找邀请人…</p>}
  </div>;
}

export default function SocialPages(props) {
  const { page, session, go } = props;
  const selected = props.socialPlayerId;
  if (page === 'friend-invite') return <FriendInvite key={JSON.stringify([session?.id,selected])} {...props}/>;
  const Directory = page === 'friends' ? Friends : Social;
  const access = history.state?.searchAccess;
  const searchProof = page === 'friends' && access?.owner === session?.id && access?.playerId === selected
    ? access.proof : null;
  function showProfile(playerId, originId, proof) {
    const searchAccess = proof && page === 'friends' ? { owner: session.id, playerId, proof } : null;
    go(page, { playerId, originId, searchAccess });
  }
  return <React.Fragment key={session?.id || 'guest'}>
    {selected && <SocialProfile key={page + ':' + selected} {...props} playerId={selected} searchProof={searchProof} />}
    <div hidden={Boolean(selected)}>
      <Directory {...props} showProfile={showProfile} active={!selected} />
    </div>
  </React.Fragment>;
}
