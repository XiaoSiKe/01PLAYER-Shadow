import Avatar from './Avatar';
import './personal-modules.css';

export function HomeCharacter({ state = {} }) {
  const appearance = state.player?.avatar || {};
  return <section className="home-character" aria-label="玩家角色">
    <Avatar appearance={appearance} />
    <div>
      <h2>{appearance.nickname || state.player?.name || '我的角色'}</h2>
    </div>
  </section>;
}
