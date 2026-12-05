import './scroll-marker.css';

export function installScrollMarker() {
  const media = matchMedia('(max-width: 699px) and (forced-colors: none), (pointer: coarse) and (forced-colors: none)');
  const root = document.documentElement;
  const marker = document.createElement('span');
  marker.className = 'shadow-scroll-marker';
  marker.setAttribute('aria-hidden', 'true');
  const lastTop = new WeakMap();
  let hideTimer;

  function show({ target }) {
    const page = target === document;
    const scroller = page ? document.scrollingElement : target;
    if (!(scroller instanceof HTMLElement) || scroller.matches('input, textarea, select')) return;
    const top = scroller.scrollTop;
    if (top === (lastTop.get(scroller) ?? 0)) return;
    lastTop.set(scroller, top);
    const range = scroller.scrollHeight - scroller.clientHeight;
    if (range <= 0 || (!page && !['auto', 'scroll', 'overlay'].includes(getComputedStyle(scroller).overflowY))) return;

    const rect = page ? null : scroller.getBoundingClientRect();
    const viewport = window.visualViewport;
    const viewTop = viewport?.offsetTop ?? 0;
    const viewBottom = viewTop + (viewport?.height ?? innerHeight);
    const viewRight = (viewport?.offsetLeft ?? 0) + (viewport?.width ?? innerWidth);
    const header = page && document.querySelector('.app > header');
    const footer = page && document.querySelector('.app > .bottom');
    const start = Math.max(viewTop, rect?.top ?? viewTop, header ? header.getBoundingClientRect().bottom : viewTop) + 6;
    const end = Math.min(viewBottom, rect?.bottom ?? viewBottom, footer?.offsetHeight ? footer.getBoundingClientRect().top : viewBottom) - 6;
    const right = Math.min(viewRight - 6, (rect?.right ?? viewRight) + (scroller.matches('.shadow-log') ? 6 : -6));

    // A modal lives in the browser's top layer, above any marker in the page body.
    const host = scroller.closest('dialog[open]') ?? document.body;
    if (marker.parentNode !== host) host.append(marker);
    const height = marker.offsetHeight;
    if (end - start < height) {
      delete marker.dataset.visible;
      return;
    }
    const progress = Math.min(1, Math.max(0, top / range));
    const y = start + progress * (end - start - height);
    marker.style.transform = `translate(${Math.round(right)}px, ${Math.round(y)}px)`;
    marker.dataset.visible = '';
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { delete marker.dataset.visible; }, 360);
  }

  function stop() {
    document.removeEventListener('scroll', show, true);
    root.classList.remove('compact-scroll');
    clearTimeout(hideTimer);
    marker.remove();
    delete marker.dataset.visible;
  }
  function sync() {
    if (!media.matches) return stop();
    root.classList.add('compact-scroll');
    document.addEventListener('scroll', show, { capture: true, passive: true });
  }
  sync();
  media.addEventListener('change', sync);
  return () => {
    media.removeEventListener('change', sync);
    stop();
  };
}
