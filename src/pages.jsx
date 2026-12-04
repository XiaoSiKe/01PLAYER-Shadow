import { useEffect, useState } from 'react';
import Home, { ModuleDirectory } from './Home';
import LifeOverview from './LifeOverview';
import { FundsLedger } from './LivingFunds';
import { Button } from './kit';
import { Icon } from './icons';
import { pageModuleFor } from './page-modules';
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

const prompts = [
  ['calendar', '今天先做什么？'],
  ['flag', '我的主线，下一步可以做什么？'],
  ['book', '帮我找找知识库里的相关笔记。'],
  ['branch', '回看我最近做过的决定。'],
];

export function Pages(props) {
  const { page, s, go, open, login, applyFunds, askShadow } = props;
  if (page === 'today' || page === 'overview' || page === 'chat') return <Home {...props} />;
  const screen = pageModuleFor(page);
  const deferred = screen && <DeferredPage pageModule={screen} props={props} />;
  if (screen?.ownsHeading) return deferred;
  return <div className="page-body">
    {page === 'inspiration' ? <section className="module-list inspiration-list" aria-label="对话灵感">
      {prompts.map(([icon, prompt]) => <button key={prompt} type="button" className="module-link"
        onClick={() => askShadow({ prompt })}>
        <span className="module-icon"><Icon name={icon} /></span>
        <span className="module-copy"><strong className="module-name">{prompt}</strong></span>
        <Icon name="chevron" size={16} />
      </button>)}
    </section> : page === 'growth' ? (props.mobile ? <LifeOverview s={s} /> : <ModuleDirectory go={go} />) : page === 'ledger'
      ? <FundsLedger key={s.player?.id || 'guest'} state={s} open={open} login={login} applyFunds={applyFunds} openingLedger={props.openingLedger} />
      : deferred}
  </div>;
}
