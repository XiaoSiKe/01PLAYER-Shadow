import { selectionFeedback } from './selection-feedback';
import { useEffect, useRef } from 'react';
import { Icon } from './icons';
import './task-swipe.css';

const threshold = 72;
const slop = 10;
const settleTime = 240;
const availableAction = '[data-swipe-action]:not(:disabled):not([aria-disabled="true"])';

// 1:1 with the finger up to the threshold, then a soft rubber band.
function resist(distance) {
  if (distance <= threshold) return Math.max(0, distance);
  return threshold + 26 * (1 - Math.exp((threshold - distance) / 64));
}

export default function TaskSwipeRow({ action, className = '', children, ...props }) {
  const row = useRef(null);
  const gesture = useRef(null);
  const suppressClick = useRef(false);
  const frame = useRef(0);
  const settleTimer = useRef(0);
  const shift = useRef(0);

  useEffect(() => () => {
    cancelAnimationFrame(frame.current);
    clearTimeout(settleTimer.current);
  }, []);

  // Pointer events only record the latest distance; one style write per frame.
  function paint() {
    frame.current = 0;
    const element = row.current;
    if (!element || !gesture.current?.dragging) return;
    element.style.setProperty('--task-shift', shift.current.toFixed(1) + 'px');
    element.toggleAttribute('data-ready', shift.current >= threshold);
  }

  function follow(element, distance) {
    if (element.dataset.swipe !== 'drag') {
      clearTimeout(settleTimer.current);
      element.dataset.swipe = 'drag';
    }
    shift.current = resist(distance);
    if (!frame.current) frame.current = requestAnimationFrame(paint);
  }

  function settle(committed = false) {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    shift.current = 0;
    const element = row.current;
    if (!element?.dataset.swipe) return;
    if (!committed) element.removeAttribute('data-ready');
    element.dataset.swipe = 'settle';
    element.style.setProperty('--task-shift', '0px');
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => {
      if (element.dataset.swipe !== 'settle') return;
      element.removeAttribute('data-swipe');
      element.removeAttribute('data-ready');
      element.style.removeProperty('--task-shift');
    }, settleTime);
  }

  function start(event) {
    if (event.button !== 0) { suppressClick.current = false; return; }
    if (!event.isPrimary) {
      if (gesture.current) {
        suppressClick.current = true;
        gesture.current = null;
        settle();
      }
      return;
    }
    suppressClick.current = false;
    if (!action || !event.currentTarget.querySelector(availableAction)) return;
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false, signalled: false };
  }

  function move(event) {
    const track = gesture.current;
    if (!track || event.pointerId !== track.id) return;
    const dx = track.x - event.clientX;
    const dy = Math.abs(event.clientY - track.y);
    if (!track.dragging && Math.max(Math.abs(dx), dy) < slop) return;
    suppressClick.current = true;
    if (dy > Math.max(slop, dx * 0.65) || dx < -slop) {
      gesture.current = null;
      settle();
      return;
    }
    if (!track.dragging) {
      track.dragging = true;
      // Let taps keep their original button target. Capture only after a horizontal drag.
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    if (dx >= threshold && !track.signalled) {
      track.signalled = true;
      track.retryFeedback = selectionFeedback();
    }
    follow(event.currentTarget, dx);
  }

  function end(event) {
    const track = gesture.current;
    if (!track || track.id !== event.pointerId) return;
    const dx = track.x - event.clientX;
    const commit = action && track.dragging && track.signalled && dx >= threshold &&
      Math.abs(event.clientY - track.y) <= dx * 0.65;
    gesture.current = null;
    settle(commit);
    if (commit) {
      if (track.retryFeedback && navigator.userActivation?.hasBeenActive) selectionFeedback();
      event.currentTarget.querySelector(availableAction)?.click();
    }
  }

  function cancel(event) {
    if (gesture.current?.id !== event.pointerId) return;
    suppressClick.current = true;
    gesture.current = null;
    settle();
  }

  return <li {...props} ref={row} className={className + (action ? ' task-swipe-row' : '')}
    onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel}
    onLostPointerCapture={event => { if (event.target === event.currentTarget) cancel(event); }}
    onClickCapture={event => {
      if (suppressClick.current && event.detail > 0) { event.preventDefault(); event.stopPropagation(); }
    }}>
    {action && <span className="task-swipe-indicator" aria-hidden="true">
      <Icon name={action==='恢复' ? 'refresh' : 'check'} size={18}/>
    </span>}
    {children}
  </li>;
}
