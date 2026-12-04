import { useRef } from 'react';

// Touch and trackpads use native scrolling. Mouse drags share the same scroll position.
export function useCalendarDrag(horizontal = false) {
  const gesture = useRef(null), suppressClick = useRef(false);
  function finish(event, cancelled) {
    const drag = gesture.current;
    if (drag?.id !== event.pointerId) return;
    gesture.current = null;
    if (!drag.moved) return;
    const el = event.currentTarget;
    delete el.dataset.dragging;
    if (horizontal) {
      const delta = drag.x - event.clientX;
      const target = !cancelled && Math.abs(delta) >= Math.min(55,el.clientWidth*.18)
        ? drag.start + Math.sign(delta)*el.clientWidth : drag.start;
      el.scrollTo({left:target,behavior:matchMedia('(prefers-reduced-motion:reduce)').matches ? 'instant' : 'smooth'});
    }
  }
  return {
    onPointerDown(event) {
      suppressClick.current = false;
      if (event.pointerType !== 'mouse' || event.button !== 0 || event.target.closest('[data-swipe-action],.task-swipe-row')) return;
      gesture.current = {id:event.pointerId,x:event.clientX,y:event.clientY,start:horizontal ? event.currentTarget.scrollLeft : event.currentTarget.scrollTop};
    },
    onPointerMove(event) {
      const drag=gesture.current;
      if (drag?.id !== event.pointerId) return;
      const dx=drag.x-event.clientX,dy=drag.y-event.clientY;
      const distance=horizontal ? dx : dy, cross=horizontal ? dy : dx;
      if (!drag.moved && Math.max(Math.abs(distance),Math.abs(cross))<8) return;
      if (!drag.moved && Math.abs(cross)>Math.abs(distance)) { gesture.current=null; return; }
      const el=event.currentTarget;
      drag.moved=true; suppressClick.current=true;
      el.dataset.dragging='true';
      el.setPointerCapture(event.pointerId);
      event.preventDefault(); event.stopPropagation();
      if (horizontal) el.scrollLeft=drag.start+distance;
      else el.scrollTop=drag.start+distance;
    },
    onPointerUp:e=>finish(e,false), onPointerCancel:e=>finish(e,true),
    onClickCapture(event) {
      if (suppressClick.current && event.detail) {event.preventDefault();event.stopPropagation();}
    },
  };
}
