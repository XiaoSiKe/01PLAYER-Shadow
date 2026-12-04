import { shortBio } from '../shared/profile-bio';
import Avatar from './Avatar';
import { Icon } from './icons';
import { Button } from './kit';
import { FocusCountdown, durationText } from './Focus';
import { ProfileVitals } from './ProfileVitals';
import './me.css';

export function PlayerArchive({ s, session, login, open, go }) {
  const p = s.player || {};
  const name = p.avatar?.nickname || p.name || (session ? '我的角色' : '访客');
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
          {!session && <p>登录后同步你的档案与记录。</p>}
        </div>
        {!session && <Button kind="small primary" onClick={login}>登录</Button>}
      </section>
      <ProfileVitals readings={s.health?.profileReadings} go={go} />
      <button type="button" id="me-focus-entry" className="me-focus-card" onClick={()=>go('focus',{originId:'me-focus-entry'})}>
        <Icon name="clock" size={20}/><span>专注闹钟</span>
        {s.focus?.active && <FocusCountdown focus={s.focus}/>}
        <small>累计 {durationText(s.focus?.totalMs || 0)}</small><Icon name="chevron" size={16}/>
      </button>
    </div>
  );
}
