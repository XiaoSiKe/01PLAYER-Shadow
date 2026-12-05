import { shortBio } from '../shared/profile-bio';
import Avatar from './Avatar';
import { Button } from './kit';
import { ProfileVitals } from './ProfileVitals';
import './me.css';

export function PlayerArchive({ s, session, login, open, go }) {
  const p = s.player || {};
  const name = p.avatar?.nickname || p.name || (session ? '我的角色' : '玩家');
  const streak = s.personal?.streak;
  return (
    <div className="me">
      <section className="me-profile" aria-label="个人资料">
        <button type="button" className="me-avatar" aria-label={session ? '编辑玩家资料' : '登录后编辑玩家资料'}
          onClick={() => (session ? open('avatar') : login())}>
          <Avatar appearance={p.avatar || {}} />
        </button>
        <div className="me-profile-copy">
          <h2>{name}</h2>
          {session && streak != null && <p className="me-streak">已坚持打卡 {streak} 天</p>}
          {p.preferences?.bio && <p className="me-bio">{shortBio(p.preferences.bio)}</p>}
          {!session && <p>欢迎加入「零一玩家：Shadow」</p>}
        </div>
        {!session && <Button kind="small primary" onClick={login}>登录</Button>}
      </section>
      <ProfileVitals readings={s.health?.profileReadings} go={go} />
    </div>
  );
}
