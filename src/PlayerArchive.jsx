import Avatar from './Avatar';
import { Icon } from './icons';
import { Button } from './kit';
import { DailyCheckin } from './PersonalModules';
import { FocusTimer } from './Focus';
import { academicFields } from '../shared/academic-profile';
import './me.css';

function focusTime(totalMs) {
  const minutes = Math.floor(totalMs / 60000);
  if (totalMs > 0 && minutes === 0) return totalMs < 1000 ? <>不足 1<small>秒</small></> : <>{Math.floor(totalMs / 1000)}<small>秒</small></>;
  return <>{minutes >= 60 && <>{Math.floor(minutes / 60)}<small>小时</small></>}{minutes % 60}<small>分</small></>;
}

// 我的: who I am and one edit action, a few numbers, today's check-in and focus.
export function PlayerArchive({ s, session, login, open, command, write, refresh }) {
  const p = s.player || {},
    d = s.domains || {};
  const academics = academicFields.map(({ key }) => p.preferences?.[key]).filter(Boolean).join(' · ');
  const goal = d.goals?.find((g) => g.status === 'active');
  const earned = (d.achievements || []).filter((a) => a.unlocked).length;
  const name = p.avatar?.nickname || p.name || (session ? '我的角色' : '访客');
  return (
    <div className="me">
      <section className="me-profile" aria-label="个人资料">
        <button type="button" className="me-avatar" aria-label={session ? '装扮角色' : '登录后装扮角色'}
          onClick={() => (session ? open('avatar') : login())}>
          <Avatar appearance={p.avatar || {}} />
        </button>
        <div className="me-profile-copy">
          <h2>{name}</h2>
          {academics && <p>{academics}</p>}
          {p.preferences?.bio && <p className="me-bio">{p.preferences.bio}</p>}
          {!session && <p>登录后同步你的档案与记录。</p>}
        </div>
        <Button kind={session ? 'small' : 'small primary'} onClick={() => (session ? open('profile') : login())}>
          {session ? '编辑资料' : '登录'}
        </Button>
      </section>
      <dl className="me-stats">
        <div><dt>累计专注</dt><dd>{focusTime(s.focus?.totalMs || 0)}</dd></div>
        <div><dt>连续打卡</dt><dd>{s.personal?.streak ?? 0}<small>天</small></dd></div>
        <div><dt>已达成成就</dt><dd>{earned}<small>枚</small></dd></div>
      </dl>
      <section className="me-today" aria-label="今天">
        <DailyCheckin state={s} write={write} refresh={refresh} />
        <details className="me-focus" open={Boolean(s.focus?.active)}>
          <summary><Icon name="clock" size={20} /><span>专注记录</span><small>{s.focus?.active ? "进行中" : "开始一次专注"}</small><Icon name="chevron" size={16} /></summary>
          <FocusTimer focus={s.focus} timezone={p.timezone} goal={goal} command={command} session={session} login={login} />
        </details>
      </section>
    </div>
  );
}
