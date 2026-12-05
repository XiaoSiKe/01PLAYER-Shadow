import { useEffect, useState } from 'react';
import Home, { ModuleDirectory } from './Home';
import LifeOverview from './LifeOverview';
import { FundsLedger } from './LivingFunds';
import { Button } from './kit';
import { Icon } from './icons';
import { pageModuleFor } from './page-modules';
import { requiresLogin } from './navigation';
import { inspirationGroups } from './inspiration';
// The composer and provider forms share the settings controls.
import './shadow-settings.css';

function DeferredPage({ pageModule, props }) {
  const Component = pageModule.Component;
  const [error, setError] = useState(false);
  const [, ready] = useState(0);
  useEffect(() => {
    if (Component) return;
    let active = true;
    pageModule.load().then(() => {
      if (!active) return;
      ready(n => n + 1);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [pageModule, Component]);
  if (Component) return <Component {...props} />;
  const feedback = error
    ? <div role="alert"><Button kind="wide" onClick={() => location.reload()}>请检查网络，重新载入页面</Button></div>
    : <p className="hint" role="status">正在载入…</p>;
  if (!pageModule.ownsHeading) return feedback;
  return <div className="page-body">
    {feedback}
  </div>;
}

function Inspiration({ askShadow }) {
  const [category, setCategory] = useState('推荐');
  const visible = category === '推荐'
    ? inspirationGroups.map(group => ({ ...group, prompts:group.prompts.slice(0, group.recommendedCount) }))
    : inspirationGroups.filter(group => group.title === category);
  return <>
    <nav className="page-tabs" aria-label="灵感分类">
      {['推荐', ...inspirationGroups.map(group => group.title)].map(title =>
        <button key={title} type="button" aria-pressed={category === title} onClick={() => setCategory(title)}>{title}</button>
      )}
    </nav>
    <section className="inspiration-groups" aria-label="对话灵感">
      {visible.map(({ title, icon, prompts }) => <section key={title} aria-label={title}>
        <h2 className="hub-title"><Icon name={icon} size={18}/>{title}</h2>
        <div className="module-list inspiration-list">
          {prompts.map(prompt => <button key={prompt} type="button" className="module-link"
            onClick={() => askShadow({ prompt, send:true })}>
            <span className="module-name">{prompt}</span>
          </button>)}
        </div>
      </section>)}
    </section>
  </>;
}

export function Pages(props) {
  const { page, s, go, open, login, applyFunds, askShadow } = props;
  if (requiresLogin(page) && !props.session) return <div className="page-body">
    {props.sessionCheck === 'checking' ? <p role="status">正在确认登录状态…</p> :
      <Button onClick={login}>登录后继续</Button>}
  </div>;
  if (page === 'today' || page === 'overview' || page === 'chat') return <Home {...props} />;
  const screen = pageModuleFor(page);
  const deferred = screen && <DeferredPage pageModule={screen} props={props} />;
  if (screen?.ownsHeading) return deferred;
  return <div className="page-body">
    {page === 'inspiration' ? <Inspiration askShadow={askShadow}/>
      : page === 'growth' ? (props.mobile ? <LifeOverview s={s} /> : <ModuleDirectory go={go} />) : page === 'ledger'
      ? <FundsLedger key={s.player?.id || 'guest'} state={s} open={open} login={login} applyFunds={applyFunds} openingLedger={props.openingLedger} />
      : deferred}
  </div>;
}
