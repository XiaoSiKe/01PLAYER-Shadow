import React, { useEffect, useLayoutEffect, useRef } from 'react';

// List motion for the task screens: FLIP for rows that stay, a short fade for rows
// the server removed, and an interruptible disclosure. Only transform and opacity animate.
export const motionEase = 'cubic-bezier(.2, .8, .2, 1)';
// Long slides (into or out of the done group) start softer so the first frames do not snap.
const longEase = 'cubic-bezier(.3, .7, .1, 1)';
const exitDuration = 180;
const maxGhosts = 8;

export function reducedMotion() {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const running = new WeakMap();
function stop(node, kind) {
  const slot = running.get(node);
  if (slot?.[kind]) {
    slot[kind].cancel();
    slot[kind] = null;
  }
}
function play(node, kind, keyframes, options) {
  stop(node, kind);
  const animation = node.animate(keyframes, options);
  const slot = running.get(node) || {};
  slot[kind] = animation;
  running.set(node, slot);
  const clear = () => { if (slot[kind] === animation) slot[kind] = null; };
  animation.onfinish = clear;
  animation.oncancel = clear;
  return animation;
}

const shown = rect => rect.width > 0 || rect.height > 0;
const items = root => root.querySelectorAll('[data-flip-key]');

function neighbour(node, step) {
  for (let next = node[step]; next; next = next[step]) if (next.dataset?.flipKey) return next.dataset.flipKey;
  return null;
}

export class FlipList extends React.Component {
  root = React.createRef();
  layer = React.createRef();
  ghosts = new Map();

  getSnapshotBeforeUpdate(previous) {
    const root = this.root.current;
    if (!root || reducedMotion() || !root.getClientRects().length) return null;
    const present = new Set();
    const before = new Map();
    const active = document.activeElement;
    let focus = null;
    for (const node of items(root)) {
      const key = node.dataset.flipKey;
      present.add(key);
      // Includes any running transform, so an interrupted move continues from what is on screen.
      const rect = node.getBoundingClientRect();
      if (!shown(rect)) continue;
      before.set(key, { node, rect });
      if (!focus && active && active !== document.body && node.contains(active)) {
        focus = {
          node, list: node.parentElement, next: neighbour(node, 'nextElementSibling'), previous: neighbour(node, 'previousElementSibling'),
          control: active.matches('[data-swipe-action]') ? '[data-swipe-action]' : ':is(.task-open, .home-task-detail)',
          heading: node.closest('section')?.querySelector('h2[tabindex], .home-tabs-add'),
        };
      }
    }
    return { present, before, focus, swap: previous.swapKey !== this.props.swapKey };
  }

  componentDidUpdate(previous, state, snapshot) {
    const root = this.root.current;
    if (!snapshot || !root) return;
    const { present, before, focus, swap } = snapshot;
    const lostFocus = focus && !focus.node.isConnected && (!document.activeElement || document.activeElement === document.body);
    const after = [...items(root)];
    const keyed = new Map(after.map(node => [node.dataset.flipKey, node]));
    if (swap || !present.size) {
      // A different day or the first read: fade the list in once instead of animating every row.
      this.clearGhosts();
      if (after.length) play(root, 'fade', [{ opacity: swap ? .35 : 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
      if (lostFocus && focus.heading?.isConnected) focus.heading.focus({ preventScroll: true });
      return;
    }
    // A commit that leaves a node's layout unchanged (e.g. a refresh flag) keeps its move running.
    const keep = new Set();
    for (const node of after) {
      const slot = running.get(node);
      if (slot?.move && slot.layout === node.offsetLeft + ',' + node.offsetTop) keep.add(node);
      else stop(node, 'move');
    }
    const measured = new Map();
    for (const node of after) {
      const rect = node.getBoundingClientRect();
      if (shown(rect)) measured.set(node.dataset.flipKey, { node, rect });
    }
    // Also an exit when the row moved into a collapsed group, where it is present but hidden.
    const exits = [];
    for (const [key, entry] of before) if (!measured.has(key) && !entry.node.isConnected) exits.push([key, entry]);
    const moves = [], enters = [];
    for (const [key, { node, rect }] of measured) {
      if (keep.has(node)) continue;
      let old = before.get(key);
      let from = 0;
      const ghost = this.ghosts.get(key);
      if (!old && ghost) {
        // An undo arrived while the row was still fading out: continue from that frame.
        old = { rect: ghost.node.getBoundingClientRect() };
        from = Number(getComputedStyle(ghost.node).opacity) || 0;
        this.dropGhost(key);
        enters.push({ node, from });
      }
      if (old) {
        const dx = old.rect.left - rect.left, dy = old.rect.top - rect.top;
        if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) moves.push({ node, dx, dy });
      } else if (!node.closest('.task-collapse[data-moving]')) {
        // New, or back from a hidden group. Rows revealed by an opening group are left to it.
        enters.push({ node, from: 0 });
        if (this.props.homePreview && node === after.at(-1) && node.tagName === 'LI')
          moves.push({ node, dx: 0, dy: rect.height });
      }
    }
    if (!this.props.homePreview && exits.length <= maxGhosts) {
      const layerRect = this.layer.current.getBoundingClientRect();
      for (const [key, { node, rect }] of exits) this.addGhost(key, node, rect, layerRect);
    }
    const delay = !this.props.homePreview && exits.length ? 50 : 0;
    for (const { node, dx, dy } of moves) {
      const distance = Math.hypot(dx, dy);
      play(node, 'move', [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], {
        duration: this.props.homePreview ? 280 : Math.min(360, 220 + distance * .12), delay, easing: distance > 120 ? longEase : motionEase, fill: 'backwards',
      });
      running.get(node).layout = node.offsetLeft + ',' + node.offsetTop;
    }
    for (const { node, from } of enters) {
      play(node, 'fade', [{ opacity: from }, { opacity: 1 }], {
        duration: 200, delay: from || this.props.homePreview ? 0 : moves.length || exits.length ? 90 : 0, easing: 'ease-out', fill: 'backwards',
      });
    }
    if (lostFocus) {
      const target = [focus.next, focus.previous].map(key => key && keyed.get(key)).find(node => node?.parentElement === focus.list);
      const usable = ':not(:disabled):not([aria-disabled="true"])';
      const control = target && (target.querySelector(focus.control + usable) || target.querySelector('button' + usable));
      (control || (focus.heading?.isConnected ? focus.heading : null))?.focus({ preventScroll: true });
    }
  }

  componentWillUnmount() {
    this.clearGhosts();
  }

  // React has already detached the removed row. Show that exact node, inert, where it was.
  addGhost(key, node, rect, layerRect) {
    this.dropGhost(key);
    stop(node, 'move');
    stop(node, 'fade');
    for (const element of [node, ...node.querySelectorAll('[id]')]) element.removeAttribute('id');
    for (const name of ['data-flip-key', 'data-swipe', 'data-ready']) node.removeAttribute(name);
    node.style.removeProperty('--task-shift');
    node.setAttribute('aria-hidden', 'true');
    node.inert = true;
    node.classList.add('task-ghost');
    Object.assign(node.style, {
      position: 'absolute', margin: '0', top: rect.top - layerRect.top + 'px', left: rect.left - layerRect.left + 'px',
      width: rect.width + 'px', height: rect.height + 'px',
    });
    this.layer.current.append(node);
    const animation = node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: exitDuration, easing: 'ease-out', fill: 'forwards' });
    const ghost = { node, animation };
    this.ghosts.set(key, ghost);
    animation.onfinish = () => this.dropGhost(key, ghost);
  }

  dropGhost(key, only) {
    const ghost = this.ghosts.get(key);
    if (!ghost || (only && ghost !== only)) return;
    this.ghosts.delete(key);
    ghost.animation.onfinish = null;
    ghost.animation.cancel();
    ghost.node.remove();
  }

  clearGhosts() {
    for (const key of [...this.ghosts.keys()]) this.dropGhost(key);
  }

  render() {
    const { className = '', layerClassName = '', children } = this.props;
    return <div ref={this.root} className={('task-flip ' + className).trim()}>
      <div ref={this.layer} className={('task-ghost-layer ' + layerClassName).trim()} aria-hidden="true" />
      {children}
    </div>;
  }
}

// Height follows the content through a 0fr -> 1fr grid track, so a reversal mid-way
// continues from the current height. Hidden and inert once fully closed.
export function Collapse({ open, id, children }) {
  const ref = useRef(null);
  const timer = useRef(0);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    const element = ref.current;
    clearTimeout(timer.current);
    element.inert = !open;
    if (!mounted.current || reducedMotion()) {
      mounted.current = true;
      element.hidden = !open;
      element.toggleAttribute('data-open', open);
      element.removeAttribute('data-moving');
      return;
    }
    if (open && element.hidden) {
      element.hidden = false;
      element.getBoundingClientRect();
    }
    element.setAttribute('data-moving', '');
    element.toggleAttribute('data-open', open);
    timer.current = setTimeout(() => {
      element.removeAttribute('data-moving');
      if (!open) element.hidden = true;
    }, 300);
  }, [open]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <div ref={ref} id={id} className="task-collapse"><div className="task-collapse-body">{children}</div></div>;
}
