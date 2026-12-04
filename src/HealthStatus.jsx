import { fmt } from './kit';
import { metricSummaries } from './metrics';
import './health-status.css';

const labels = { life: '健康', energy: '体力', hunger: '饥饿', recovery: '恢复' };

export default function HealthStatus({ states, timezone }) {
  return <dl className="health-status" aria-label="身体状态">
    {metricSummaries(states).map(metric => <div className="health-status-cell" key={metric.key}>
      <dt>{labels[metric.key]}</dt>
      <dd className="health-status-value">{metric.value ?? '—'}{metric.value !== null && <small>/ 100</small>}</dd>
      <dd className="health-status-meta">{metric.value === null ? '暂无记录' : <>
        {metric.source === 'rule' ? '记录估算' : '自评'}<span aria-hidden="true"> · </span>
        <time dateTime={metric.at}>{fmt(metric.at, timezone)}</time>
      </>}</dd>
    </div>)}
  </dl>;
}
