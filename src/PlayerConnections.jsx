import { builtinSkills } from '../shared/shadow-preferences';
import { useInterconnectStatus } from './interconnect-status';
import { Row } from './kit';
import Membership from './Membership';
import { connectionSettings } from './shadow-settings-nav';

export default function PlayerConnections({ s, session, go }) {
  const { label } = useInterconnectStatus(session?.id, s);
  const config = s.config || {};
  const status = session ? {
    interconnect: label,
    subscription: <Membership membership={s.membership}/>,
    providers: config.providerSource === 'personal' ? config.defaultModel : config.aiConfigured ? '站点默认' : '按需接入',
    'settings-skills': builtinSkills.length + (s.shadow?.skills?.length || 0) + ' 个',
  } : { interconnect:label };
  return <section className="hub-group me-hub me-connections" aria-labelledby="me-connections-title">
    <h2 className="hub-title" id="me-connections-title">我的连接</h2>
    <div className="list-group">
      {connectionSettings.map(([page, title, icon]) => {
        const id = 'me-connection-' + page;
        return <Row key={page} id={id} icon={icon} title={title} onClick={() => go(page, { originId: id })}>
          {status[page] && <span className="me-connection-status">{status[page]}</span>}
        </Row>;
      })}
    </div>
  </section>;
}
