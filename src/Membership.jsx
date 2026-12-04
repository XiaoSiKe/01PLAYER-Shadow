import { calendarText } from './calendar-labels';
import { Icon } from './icons';

export default function Membership({ membership, zone }) {
  if (!membership || membership.expiresAt <= Date.now()) return '未订阅';
  const expiry = new Intl.DateTimeFormat('zh-CN', {
    timeZone:zone, year:'numeric', month:'2-digit', day:'2-digit',
  }).format(membership.expiresAt);
  return <span className="membership-status"><Icon name="award" size={16} />
    {membership.plan}会员 · <time dateTime={new Date(membership.expiresAt).toISOString()}>{calendarText(expiry)} 到期</time>
  </span>;
}
