import { useLayoutEffect, useRef } from 'react';

// The production CSS build can serialize the same token as 200ms or .2s.
function milliseconds(cssTime, fallback) {
  const time = cssTime.trim();
  const value = parseFloat(time);
  if (!Number.isFinite(value)) return fallback;
  return time.endsWith('ms') ? value : value * 1000;
}

// Reward notices arrive through a portal. Observe the visible row so that a
// portal handoff, a tap and a check-in receipt all use the same transition.
export default function NoticeSurface({owner,children}) {
  const live = useRef(null), exit = useRef(null);
  useLayoutEffect(() => {
    const content = live.current, outgoing = exit.current, surface = content.parentElement;
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const style = getComputedStyle(surface);
    const enterMs = milliseconds(style.getPropertyValue('--dur-base'), 200);
    const exitMs = milliseconds(style.getPropertyValue('--dur-fast'), 150);
    let previous, animations = [], sizeAnimation;
    function clear() {
      animations.forEach(animation => animation.cancel());
      animations = [];
      sizeAnimation = null;
      outgoing.replaceChildren();
    }
    function sample() {
      const row = content.querySelector('.home-notice-host')?.firstElementChild || content.firstElementChild;
      if (!row) return;
      const key = (row.dataset.noticeKey || '') + '/' + row.textContent;
      if (previous?.key === key) return;
      const next = {key, height:content.offsetHeight, visual:row.cloneNode(true)};
      const last = previous;
      previous = next;
      if (!last || media.matches || document.hidden || !content.animate) { clear(); return; }

      // A second tap can arrive mid-fade. Fade out whichever layer is still
      // dominant, starting at its actual opacity and position.
      const keepExit = outgoing.firstChild && Number(getComputedStyle(outgoing).opacity) > Number(getComputedStyle(content).opacity);
      const visual = keepExit ? outgoing.firstChild : last.visual;
      const from = getComputedStyle(keepExit ? outgoing : content);
      const opacity = from.opacity, transform = from.transform;
      const oldHeight = sizeAnimation?.playState === 'running' ? surface.getBoundingClientRect().height : last.height;
      clear();
      visual.removeAttribute('id');
      visual.querySelectorAll('[id]').forEach(el=>el.removeAttribute('id'));
      outgoing.appendChild(visual);
      const fade = outgoing.animate([{opacity,transform},{opacity:0,transform:'translateY(-4px)'}],{duration:exitMs,easing:'ease-out',fill:'forwards'});
      fade.onfinish = () => { if (animations.includes(fade) && outgoing.firstChild === visual) { outgoing.replaceChildren(); fade.cancel(); } };
      animations.push(fade,content.animate([{opacity:0,transform:'translateY(5px)'},{opacity:1,transform:'none'}],{duration:enterMs,easing:'ease-out'}));
      if (Math.abs(oldHeight-next.height) >= 1) {
        sizeAnimation = surface.animate([{height:oldHeight+'px'},{height:next.height+'px'}],{duration:enterMs,easing:'ease-in-out'});
        animations.push(sizeAnimation);
      }
    }
    sample();
    const observer = new MutationObserver(sample);
    observer.observe(content,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['data-notice-key']});
    const resize = new ResizeObserver(() => { if (previous) previous.height = content.offsetHeight; });
    resize.observe(content);
    media.addEventListener('change',clear);
    return () => { observer.disconnect(); resize.disconnect(); media.removeEventListener('change',clear); clear(); };
  }, [owner]);
  return <aside className="home-notice" aria-label="今日提醒">
    <div className="notice-live" ref={live} aria-live="polite" aria-atomic="true">{children}</div>
    <div className="notice-exit" ref={exit} aria-hidden="true" inert/>
  </aside>;
}
