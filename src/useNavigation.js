import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { pageTitle, parentOf, sections, taskViews } from './navigation';
import { isCalendarDay } from '../shared/calendar-week.js';
import { createPageMotion } from './page-motion';
import './page-motion.css';

function pageRoute(page, conversationId, { taskView, taskGroup, taskDate, goalId, skillId, report, tab } = {}) {
  if (page === 'today' && (report || ['schedule','todo','report'].includes(tab)))
    return tab === 'schedule' ? 'today' : 'today?tab=' + (tab || 'report');
  if (page === 'tasks' && taskView === 'timetable') return 'schedule';
  if (page === 'calendar') return 'tasks';
  if (page === 'settings-skill-detail') return skillId ? page + '?' + new URLSearchParams({skill:skillId}) : 'settings-skills';
  if (page === 'tasks') {
    const query = new URLSearchParams();
    if (taskView !== 'timeline' && Object.hasOwn(taskViews, taskView)) query.set('view', taskView);
    if (goalId) query.set('goalId', goalId);
    if (taskGroup === 'overdue' && taskView !== 'completed') {
      query.set('view', 'pending');
      query.set('group', 'overdue');
    }
    if (!query.has('view') && !query.has('group') && isCalendarDay(taskDate)) query.set('date', taskDate);
    return query.size ? page + '?' + query : page;
  }
  if (page === 'chat' && conversationId) return page + '?' + new URLSearchParams({ conversation: conversationId });
  return page;
}

function locationRoute() {
  const [id, query] = location.hash.slice(1).split('?');
  if (id === 'calendar') return 'tasks';
  if (id === 'interconnect-mcp') return 'settings-mcp';
  if (id === 'settings-default') return 'providers';
  const params = new URLSearchParams(query);
  if (Object.hasOwn(sections, id)) return pageRoute(id, params.get('conversation'), {
    report:params.get('tab') === 'report', tab:params.get('tab'), skillId:params.get('skill'),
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
  const motionRef = useRef(null);
  const input = useRef('pointer');
  if (!motionRef.current) motionRef.current = createPageMotion({ document, commit: setView, flush: flushSync, getMain: () => mainRef.current });
  const presentView = useCallback(next => {
    const animate = mobile && next.motion && !next.keepFocus && input.current !== 'keyboard' && !document.hidden &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches;
    motionRef.current.show(next, animate);
  }, [mobile]);
  const current = useRef(view.route);
  const index = useRef(history.state?.playerIndex || 0);
  const [page, query] = view.route.split('?');
  const params = new URLSearchParams(query);
  const conversationId = page === 'chat' ? params.get('conversation') : null;
  const taskRoute = {
    view: params.get('view') || 'timeline',
    goalId: params.get('goalId'), group: params.get('group'), date: params.get('date'),
  };
  useLayoutEffect(() => {
    const title = pageTitle(page);
    document.title = '零一玩家 Shadow · ' + title;
  }, [page, mobile]);
  useLayoutEffect(() => {
    if (!view.position || view.keepFocus) return;
    const links = mainRef.current.querySelectorAll('a.module-link');
    const origin = document.getElementById(view.position.originId) || Array.from(links).find(
      (link) => link.hash === view.position.playerModule,
    );
    const heading = mainRef.current.querySelector('h1') || document.querySelector('.topbar h1');
    if (heading) heading.tabIndex = -1;
    (origin || heading)?.focus({ preventScroll: true });
    window.scrollTo(0, view.position.playerScroll || 0);
  }, [view]);
  useLayoutEffect(() => { motionRef.current.enter(); }, [view]);

  useEffect(() => {
    const pointer = () => { input.current = 'pointer'; motionRef.current.stop(); };
    const keyboard = () => { input.current = 'keyboard'; motionRef.current.stop(); };
    const stop = () => motionRef.current.stop();
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    document.addEventListener('pointerdown', pointer, true);
    document.addEventListener('keydown', keyboard, true);
    document.addEventListener('visibilitychange', stop);
    reduced.addEventListener('change', stop);
    return () => {
      motionRef.current.dispose();
      document.removeEventListener('pointerdown', pointer, true);
      document.removeEventListener('keydown', keyboard, true);
      document.removeEventListener('visibilitychange', stop);
      reduced.removeEventListener('change', stop);
    };
  }, []);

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
      const motion = !mobile && position.playerScroll ? undefined
        : routeMotion(current.current.split('?')[0], next.split('?')[0], nextIndex < index.current);
      index.current = nextIndex;
      current.current = next;
      closeForm(null);
      presentView({ route: next, position, motion });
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
  }, [closeForm, mobile, presentView]);

  function go(nextPage, { module, replace = false, conversationId, originId, ...options } = {}) {
    const next = pageRoute(nextPage, conversationId, options);
    closeForm(null);
    const previous = current.current;
    if (previous === next) {
      window.scrollTo(0, 0);
      return;
    }
    const sameTaskPage = nextPage === 'tasks' && previous.split('?')[0] === 'tasks';
    if (replace)
      history.replaceState(sameTaskPage || (page === 'chat' && nextPage === 'chat') ? history.state : { playerIndex: index.current }, '', '#' + next);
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
        { playerFrom: previous.split('?')[0], playerIndex: index.current },
        '',
        '#' + next,
      );
    }
    current.current = next;
    presentView({
      route: next,
      motion: routeMotion(previous.split('?')[0], nextPage, replace),
      position: {},
      keepFocus: sameTaskPage,
    });
  }

  const from = history.state?.playerFrom;
  const fallback = page === 'settings' ? 'today' : parentOf[page];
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
  const homeTab = ['todo','report'].includes(params.get('tab')) ? params.get('tab') : 'schedule';
  return { page, homeTab, showDailyReport:homeTab === 'report', conversationId, skillId:params.get('skill'), taskRoute, motion: view.motion, mainRef, previous, go, back };
}
