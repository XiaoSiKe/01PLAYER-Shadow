import { useCalendarDrag } from './useCalendarDrag';
import { useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { monthName, dateLabel, weekday } from './calendar-labels';
import { TodayArrow } from './PlanCalendar';
import { selectionFeedback } from './selection-feedback';

const dayMs = 86400000;
const rowHeight = 176;
const bufferDays = 364;
const ordinal = (date) => Date.parse(date) / dayMs;
const isoDay = (index) => new Date(index * dayMs).toISOString().slice(0, 10);
const min = ordinal('0000-01-01'),
  max = ordinal('9999-12-31');
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

// The browser owns touch momentum. Only the nearby weeks have DOM rows and data reads.
export default function AgendaTimeline({
  start,
  today,
  visible,
  onJump,
  onChoose,
  renderWeek,
  browseDateRef,
  alignDate,
  jumpToDateRef,
  rail = false,
  onBrowse,
  onRest,
}) {
  const drag = useCalendarDrag();
  const [anchor, setAnchor] = useState(() => ({ day: ordinal(start) }));
  const [cursor, setCursor] = useState(anchor.day);
  const callbacks = useRef({});
  useLayoutEffect(() => { callbacks.current = {onBrowse,onRest}; });
  const [axisDate,setAxisDate] = useState(start);
  const [moving, setMoving] = useState(false);
  const [fast, setFast] = useState(false);
  const scroller = useRef(null),
    fingerDown = useRef(false),
    touch = useRef(false),
    lastTick = useRef(-Infinity);
  const showScrollDate = useRef(true);
  const position = useRef(anchor.day),
    fractional = useRef(0),
    ignoreTop = useRef(null);
  const first = Math.max(min, anchor.day - bufferDays),
    last = Math.min(max, anchor.day + bufferDays);
  const current = isoDay(cursor);
  const distance = cursor - ordinal(today);
  const todayDirection = -Math.sign(distance);
  const daysAway = Math.abs(distance);
  const weeks = Math.floor(daysAway / 7), rest = daysAway % 7;
  const distanceLabel = daysAway ? (weeks ? weeks+'周' : '') + (rest ? rest+'天' : '') + (distance>0 ? '后' : '前') : '今天';
  function positionAt(date) {
    if (!date) return;
    const n = clamp(ordinal(date), min, max);
    if (!Number.isFinite(n)) return;
    touch.current = false;
    fractional.current = 0;
    position.current = n;
    setMoving(false);
    if (browseDateRef) browseDateRef.current = isoDay(n);
    setCursor(n);
    setAnchor({ day: n });
  }
  function jump(date) {
    positionAt(date);
    onJump(date);
  }
  useImperativeHandle(jumpToDateRef, () => jump);
  useLayoutEffect(() => {
    if (alignDate && ordinal(alignDate) !== position.current) positionAt(alignDate);
  }, [alignDate]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!visible) return;
    if (browseDateRef) browseDateRef.current = isoDay(position.current);
    setMoving(false);
    const frameBox = el.parentElement;
    let initialized = false;
    function syncAxisDate(units) {
      if (rail) return;
      const middle = first + Math.floor(units + frameBox.clientHeight / (2 * rowHeight));
      setAxisDate(isoDay(clamp(middle, first, last)));
    }
    const syncCover = () => {
      if (!frameBox.clientHeight) return;
      const cover = rail ? 0 : frameBox.getBoundingClientRect().top - el.closest('.app').getBoundingClientRect().top;
      frameBox.style.setProperty('--agenda-cover', Math.max(0, cover) + 'px');
      frameBox.style.setProperty('--agenda-view-height', frameBox.clientHeight + 'px');
      if (!initialized) {
        // A modal rail mounts before showModal gives it a layout box.
        initialized = true;
        el.scrollTop = (position.current - first + fractional.current) * rowHeight;
        ignoreTop.current = el.scrollTop;
      }
      syncAxisDate(el.scrollTop / rowHeight);
    };
    syncCover();
    const observer = new ResizeObserver(syncCover);
    observer.observe(frameBox);
    let previousTop = el.scrollTop, previousTime = performance.now();
    let frame = 0,
      idle = 0;
    function settle() {
      touch.current = fingerDown.current;
      setMoving(false);
      setFast(false);
      frameBox.style.removeProperty('--scroll-emphasis');
      const n = position.current;
      callbacks.current.onRest?.(isoDay(n));
      // Recenter only at rest so a long fling never has its momentum cancelled.
      if (
        !fingerDown.current &&
        ((n - first < 28 && first > min) || (last - n < 28 && last < max))
      )
        setAnchor({ day: n });
    }
    function sample() {
      frame = 0;
      const units = el.scrollTop / rowHeight;
      syncAxisDate(units);
      const offset = clamp(Math.floor(units), 0, last - first);
      const n = first + offset;
      fractional.current = units - offset;
      const crossedDay = n !== position.current;
      if (crossedDay) {
        position.current = n;
        if (browseDateRef) browseDateRef.current = isoDay(n);
        setCursor(n);
        callbacks.current.onBrowse?.(isoDay(n));
      }
      const now = performance.now();
      const speed = Math.abs(el.scrollTop - previousTop) / Math.max(1, now - previousTime);
      if (!rail && speed >= 1.1) setFast(true);
      frameBox.style.setProperty('--scroll-emphasis', String(1 + Math.min(speed, 4) * .035));
      previousTop = el.scrollTop;
      previousTime = now;
      if (crossedDay && touch.current && now - lastTick.current >= 65 &&
          !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        lastTick.current = now;
        selectionFeedback();
      }
    }
    function scroll() {
      if (!initialized) return;
      if (
        ignoreTop.current !== null &&
        Math.abs(ignoreTop.current - el.scrollTop) < 1
      )
        return;
      ignoreTop.current = null;
      if (!frame) frame = requestAnimationFrame(sample);
      setMoving(showScrollDate.current);
      clearTimeout(idle);
      idle = setTimeout(settle, 150);
    }
    el.addEventListener('scroll', scroll, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', scroll);
      cancelAnimationFrame(frame);
      clearTimeout(idle);
    };
  }, [anchor, visible, first, last, rail, browseDateRef]);

  const week = Math.floor((cursor - first) / 7);
  const blocks = [];
  for (
    let i = Math.max(0, week - 1);
    i <= Math.min(Math.floor((last - first) / 7), week + 2);
    i++
  ) {
    const index = first + i * 7;
    blocks.push(
      <div
        className="agenda-week-block"
        key={index}
        style={{ top: (index - first) * rowHeight }}
      >
        {renderWeek(
          isoDay(index),
          Math.min(7, last - index + 1),
          isoDay(cursor),
        )}
      </div>,
    );
  }
  return (
    <section className={rail ? 'agenda-timeline calendar-rail' : 'agenda-timeline'} data-scrolling={visible && moving || undefined}
      aria-label={rail ? '日期滚轮' : '计划时间线'}>
      <div className="agenda-stream-frame">
        <div
          className="agenda-stream" {...drag}
          ref={scroller}
          data-last-day={last === max || undefined}
          style={{ '--agenda-row': rowHeight + 'px' }}
          tabIndex={0}
          role="region"
          aria-label={rail ? '滚动选择日期' : '按日期滚动浏览'}
          onTouchStart={() => {
            touch.current = true;
            fingerDown.current = true;
            showScrollDate.current = true;
          }}
          onTouchEnd={() => {
            fingerDown.current = false;
          }}
          onTouchCancel={() => {
            fingerDown.current = false;
          }}
          onWheel={() => {
            touch.current = false;
            showScrollDate.current = true;
          }}
          onKeyDown={(event) => {
            touch.current = false;
            showScrollDate.current = false;
            if (
              event.target !== event.currentTarget &&
              !event.target.closest('.agenda-day')
            )
              return;
            if (event.key === 'Enter' && event.target === event.currentTarget) {
              event.preventDefault();
              onChoose(isoDay(position.current));
              return;
            }
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.scrollBy(
              0,
              event.key === 'ArrowDown' ? rowHeight : -rowHeight,
            );
          }}
        >
          <div
            className="agenda-stream-track"
            style={{ height: (last - first + 1) * rowHeight }}
          >
            {blocks}
          </div>
        </div>
        {!rail && <>
          <div className="timeline-month-rail" aria-label={weekday(axisDate) + '，' + axisDate.slice(0,4) + '年' + monthName(axisDate)}>
            <span>{weekday(axisDate)}</span><span>{axisDate.slice(0,4)}年</span><strong>{monthName(axisDate)}</strong>
          </div>
          <TodayArrow direction={todayDirection} onClick={() => jump(today)}/>
          <div className="agenda-scroll-date" data-moving={visible && moving || undefined} aria-hidden="true">
            <small>{fast ? dateLabel(current) : current.slice(0,4)+'年'}</small>
            <strong>{fast ? distanceLabel : dateLabel(current)}</strong><span>{weekday(current)}</span>
          </div>
        </>}
      </div>
    </section>
  );
}
