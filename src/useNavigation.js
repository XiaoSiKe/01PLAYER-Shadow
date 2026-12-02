import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { mobilePageName, parentOf, sections, taskViews } from './navigation';
import { isCalendarDay } from '../shared/calendar-week.js';

function pageRoute(page, playerId, conversationId, { taskView, taskGroup, taskDate, goalId } = {}) {
  if (page === 'tasks') {
    const query = new URLSearchParams();
    if (taskView !== 'timeline' && Object.hasOwn(taskViews, taskView)) query.set('view', taskView);
    if (goalId) query.set('goalId', goalId);
    if ((!query.has('view') || taskView === 'today') && taskGroup === 'overdue') query.set('group', taskGroup);
    if (!query.has('view') && !query.has('group') && isCalendarDay(taskDate)) query.set('date', taskDate);
    return query.size ? page + '?' + query : page;
  }
  if (page === 'chat' && conversationId) return page + '?' + new URLSearchParams({ conversation: conversationId });
  return (page === 'social' || parentOf[page] === 'social') && playerId
    ? page + '?' + new URLSearchParams({ player: playerId })
    : page;
}

function locationRoute() {
  const [id, query] = location.hash.slice(1).split('?');
  if (id === 'settings-default') return 'providers';
  const params = new URLSearchParams(query);
  if (Object.hasOwn(sections, id)) return pageRoute(id, params.get('player'), params.get('conversation'), {
    taskView: params.get('view'), goalId: params.get('goalId'), taskGroup: params.get('group'), taskDate: params.get('date'),
  });
  return id.startsWith('settings-') ? 'settings' : 'today';
}

function routeMotion(from, to, reverse) {
  if (!parentOf[to] && (!reverse || !parentOf[from])) return 'switch';
  return reverse ? 'back' : 'forward';
}

export function useNavigation(closeForm, mobile) {
  const [view, setView] = useState(() => ({ route: locationRoute() }));
  const mainRef = useRef(null);
  const current = useRef(view.route);
  const index = useRef(history.state?.playerIndex || 0);
  const [page, query] = view.route.split('?');
  const params = new URLSearchParams(query);
  const socialPlayerId = params.get('player');
  const conversationId = page === 'chat' ? params.get('conversation') : null;
  const taskRoute = {
    view: params.get('view') || (params.has('group') ? 'today' : 'timeline'),
    goalId: params.get('goalId'), group: params.get('group'), date: params.get('date'),
  };
  useLayoutEffect(() => {
    const title = mobile ? mobilePageName(page) : sections[page];
    document.title = '零一玩家 Shadow · ' + (socialPlayerId ? '玩家主页' : title);
  }, [page, socialPlayerId, mobile]);
  useLayoutEffect(() => {
    if (!view.position || view.keepFocus) return;
    const links = mainRef.current.querySelectorAll('a.module-link');
    const socialOrigin = document.getElementById(view.position.originId);
    const origin = socialOrigin || Array.from(links).find(
      (link) => link.hash === view.position.playerModule,
    );
    const heading = mainRef.current.querySelector('h1') || document.querySelector('.topbar h1');
    if (heading) heading.tabIndex = -1;
    (origin || heading)?.focus({ preventScroll: true });
    window.scrollTo(0, view.position.playerScroll || 0);
  }, [view]);

  useEffect(() => {
    const restoration = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    function syncLocation() {
      const next = locationRoute();
      if (location.hash !== '#' + next)
        history.replaceState(null, '', '#' + next);
      if (current.current === next) return;
      const position = history.state || {};
      const nextIndex = position.playerIndex ?? index.current + 1;
      const motion = position.playerScroll
        ? undefined
        : routeMotion(current.current.split('?')[0], next.split('?')[0], nextIndex < index.current);
      index.current = nextIndex;
      current.current = next;
      closeForm(null);
      setView({ route: next, position, motion });
    }
    if (
      location.hash !== '#' + current.current ||
      history.state?.playerIndex == null
    )
      history.replaceState(
        { ...history.state, playerIndex: index.current },
        '',
        '#' + current.current,
      );
    window.addEventListener('hashchange', syncLocation);
    window.addEventListener('popstate', syncLocation);
    return () => {
      history.scrollRestoration = restoration;
      window.removeEventListener('hashchange', syncLocation);
      window.removeEventListener('popstate', syncLocation);
    };
  }, [closeForm]);

  function go(nextPage, { module, replace = false, playerId, conversationId, originId, searchAccess, ...options } = {}) {
    const next = pageRoute(nextPage, playerId, conversationId, options);
    closeForm(null);
    const previous = current.current;
    if (previous === next) {
      window.scrollTo(0, 0);
      return;
    }
    const sameTaskPage = nextPage === 'tasks' && previous.split('?')[0] === 'tasks';
    if (replace)
      history.replaceState(sameTaskPage ? history.state : { playerIndex: index.current }, '', '#' + next);
    else {
      history.replaceState(
        {
          ...history.state,
          playerIndex: index.current,
          playerScroll: window.scrollY,
          originId,
          playerModule: module
            ? '#' + module
            : document.activeElement?.closest('a.module-link')?.hash,
        },
        '',
      );
      index.current += 1;
      history.pushState(
        { playerFrom: previous.split('?')[0], playerIndex: index.current, ...(searchAccess && { searchAccess }) },
        '',
        '#' + next,
      );
    }
    current.current = next;
    setView({
      route: next,
      motion: routeMotion(previous.split('?')[0], nextPage, replace),
      position: {},
      keepFocus: sameTaskPage,
    });
  }

  const from = history.state?.playerFrom;
  const fallback = socialPlayerId ? page : parentOf[page];
  const previous = Object.hasOwn(sections, from) ? from : fallback;
  function back() {
    if (from && previous === from) {
      history.replaceState(
        { ...history.state, playerScroll: window.scrollY },
        '',
      );
      history.back();
    } else go(fallback || 'today', { replace: true });
  }
  return { page, socialPlayerId, conversationId, taskRoute, motion: view.motion, mainRef, previous, go, back };
}
