import { Icon } from './icons';

export default function Membership({ membership }) {
  if (!membership || membership.expiresAt <= Date.now()) return '未订阅';
  return <span className="membership-status"><Icon name="award" size={16} />
    {membership.plan}会员
  </span>;
}
