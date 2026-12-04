import { useCalendarDrag } from './useCalendarDrag';
import { useLayoutEffect, useRef } from 'react';
import { adjacentDay, isCalendarDay } from '../shared/calendar-week';

// The pager owns horizontal motion. Each date has its own vertical reading position.
export default function AgendaDayPager({date, onPick, children}) {
  const drag = useCalendarDrag(true);
  const pane = useRef(null);
  const current = useRef(null);
  const nextPage = useRef(null);
  const pick = useRef(onPick);
  useLayoutEffect(() => { pick.current = onPick; });
  const previous = adjacentDay(date, -1), next = adjacentDay(date, 1);
  useLayoutEffect(() => {
    const el = pane.current;
    el.scrollLeft = current.current.offsetLeft;
    for (const sheet of el.children) {
      if (sheet !== current.current) sheet.scrollTop = 0;
    }
    let idle, origin, intended = 0, touching = false, changed = false;
    const settle = () => {
      if (changed || touching || el.dataset.dragging || !el.clientWidth) return;
      if (intended && Math.abs(el.scrollLeft-current.current.offsetLeft)<2) {
        const target = intended > 0 ? nextPage.current : current.current.previousElementSibling;
        intended = 0;
        if (target) el.scrollTo({left:target.offsetLeft, behavior:matchMedia('(prefers-reduced-motion:reduce)').matches ? 'instant' : 'smooth'});
        return;
      }
      const atPrevious = isCalendarDay(previous) && el.scrollLeft <= 2;
      const atNext = nextPage.current && el.scrollLeft >= nextPage.current.offsetLeft - 2;
      if (atPrevious || atNext) {
        changed = true;
        pick.current(atPrevious ? previous : next);
      }
    };
    const later = () => { clearTimeout(idle); idle = setTimeout(settle, 140); };
    const start = event => {
      touching = true;
      intended = 0;
      clearTimeout(idle);
      origin = event.touches.length === 1 && !event.target.closest('.task-swipe-row') ? event.touches[0] : null;
    };
    const end = event => {
      touching = event.touches.length > 0;
      if (origin && !touching && event.type === 'touchend') {
        const dx = origin.clientX-event.changedTouches[0].clientX;
        const dy = Math.abs(origin.clientY-event.changedTouches[0].clientY);
        if (Math.abs(dx) > Math.max(52,el.clientWidth*.22) && dy < Math.abs(dx)*.6) intended = Math.sign(dx);
      }
      origin = null;
      later();
    };
    el.addEventListener('touchstart', start, {passive:true});
    el.addEventListener('touchend', end, {passive:true});
    el.addEventListener('touchcancel', end, {passive:true});
    el.addEventListener('scroll', later, {passive:true});
    el.addEventListener('scrollend', settle);
    return () => {
      clearTimeout(idle);
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
      el.removeEventListener('scroll', later);
      el.removeEventListener('scrollend', settle);
    };
  }, [date, previous, next]);
  return <div className="agenda-day-pager" ref={pane} {...drag} role="region" aria-label="按天翻阅计划" tabIndex={0}
    onKeyDown={event => {
      if (event.target !== event.currentTarget || !['ArrowLeft','ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      const target = event.key === 'ArrowLeft' ? previous : next;
      if (isCalendarDay(target)) onPick(target);
    }}>
    {[previous,date,next].filter(isCalendarDay).map(value => <div key={value} className="agenda-day-sheet"
      data-date={value} inert={value !== date} aria-hidden={value !== date || undefined}
      ref={value === date ? current : value === next ? nextPage : undefined}>
      {children(value, value === date)}
    </div>)}
  </div>;
}
