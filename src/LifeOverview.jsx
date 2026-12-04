import HealthStatus from './HealthStatus';
import './life-overview.css';

export default function LifeOverview({ s }) {
  return <section className="life-overview" aria-label="生活概览">
    <h2>身体状态</h2>
    <HealthStatus states={s.health?.states} timezone={s.player?.timezone} />
  </section>;
}
