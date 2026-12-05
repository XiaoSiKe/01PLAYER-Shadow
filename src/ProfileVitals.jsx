import { dateLabel } from './calendar-labels';
import { profileVitals } from '../shared/profile-vitals';
import { Button } from './kit';
import { Icon } from './icons';
import './profile-vitals.css';

function Reading({ metric, value }) {
  if (value == null) return '—';
  if (metric === 'sleep') {
    const minutes = Math.round(value);
    return <>{Math.floor(minutes / 60)}<small>时</small>{minutes % 60}<small>分</small></>;
  }
  if (metric === 'heart') return <>{value}<small>次/分</small></>;
  if (metric === 'steps') return <>{value.toLocaleString('zh-CN')}<small>步</small></>;
  return value;
}

export function ProfileVitals({ readings, go }) {
  return <nav className="profile-vitals" aria-label="身体状态">
    {Object.entries(profileVitals).map(([route, { label, key }]) => {
      const latest = readings?.[key]?.[0];
      return <a key={route} href={'#' + route} data-vital={key} onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        go(route, {originId:route + '-link'});
      }} id={route + '-link'}>
        <Icon name={route} size={24} /><span>{label}</span>
        <strong><Reading metric={key} value={latest?.value} /></strong>
      </a>;
    })}
  </nav>;
}

export function VitalDetail({ page, readings, open, login, session }) {
  const { key, label } = profileVitals[page];
  const rows = readings?.[key] || [];
  return <section className="vital-detail" data-vital={key} aria-label={label + '记录'}>
    <div className="vital-current">
      <div className="vital-caption"><Icon name={page} size={24} /><span>最近一次{label}</span></div>
      <strong><Reading metric={key} value={rows[0]?.value} /></strong>
      {rows[0] && <time dateTime={rows[0].day}>{dateLabel(rows[0].day,true)}</time>}
      <Button kind="small" onClick={() => session ? open(page) : login()}>{session ? '记录' + label : '登录后记录'}</Button>
    </div>
    <h2>最近记录</h2>
    {rows.length ? <ul>{rows.map(row => <li key={row.id}>
      <time dateTime={row.day}>{dateLabel(row.day,true)}</time><strong><Reading metric={key} value={row.value} /></strong>
    </li>)}</ul> : <p className="hint">暂无{label}记录</p>}
  </section>;
}
