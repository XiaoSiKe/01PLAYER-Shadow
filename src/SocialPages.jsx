import React from 'react';
import Friends from './Friends';
import Social, { SocialProfile } from './Social';

export default function SocialPages(props) {
  const { page, session, go } = props;
  const selected = props.socialPlayerId;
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
