import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Home, { ModuleDirectory } from './Home';
import { FundsLedger } from './LivingFunds';
import { Button } from './kit';
import { pageModuleFor } from './page-modules';
import { sections } from './navigation';
// The composer and provider forms share the settings controls.
import './shadow-settings.css';

function DeferredPage({ pageModule, props }) {
  const Component = pageModule.Component;
  const [error, setError] = useState(false);
  const [, ready] = useState(0);
  const placeholder = useRef(null);
  const focusMain = useRef(null);
  useEffect(() => {
    if (Component) return;
    let active = true;
    pageModule.load().then(() => {
      if (!active) return;
      if (placeholder.current && document.activeElement === placeholder.current)
        focusMain.current = placeholder.current.closest('main');
      ready(n => n + 1);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [pageModule, Component]);
  useLayoutEffect(() => {
    if (focusMain.current) {
      const title = focusMain.current.querySelector('h1');
      if (title) {
        title.tabIndex = -1;
        title.focus({ preventScroll: true });
      }
      focusMain.current = null;
    }
  }, [Component]);
  if (Component) return <Component {...props} />;
  const feedback = error
    ? <><p role="alert">页面未能载入，请检查网络连接。</p><Button onClick={() => location.reload()}>重新载入页面</Button></>
    : <p className="hint" role="status">正在载入…</p>;
  if (!pageModule.ownsHeading) return feedback;
  return <div className="page-body">
    {!props.headerOwnsTitle && <h1 className="page-title" ref={placeholder}>{props.socialPlayerId ? '玩家主页' : sections[props.page]}</h1>}
    {feedback}
  </div>;
}

export function Pages(props) {
  const { page, s, go, open, login, applyFunds } = props;
  if (page === 'today' || page === 'overview' || page === 'chat') return <Home {...props} />;
  const screen = pageModuleFor(page);
  const deferred = screen && <DeferredPage pageModule={screen} props={props} />;
  if (screen?.ownsHeading) return deferred;
  return <div className="page-body">
    {!props.headerOwnsTitle && <h1 className="page-title">{sections[page] || '今天'}</h1>}
    {page === 'growth' ? <ModuleDirectory go={go} /> : page === 'ledger'
      ? <FundsLedger key={s.player?.id || 'guest'} state={s} open={open} login={login} applyFunds={applyFunds} openingLedger={props.openingLedger} />
      : deferred}
  </div>;
}
