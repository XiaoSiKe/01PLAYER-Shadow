// View transitions capture pixels, not a second React tree: requests, forms and
// recording state continue to have exactly one owner while the old view fades.
export function createPageMotion({ document, commit, flush, getMain }) {
  let active = null, entry = null, serial = 0, entering = false;
  function stop() {
    active?.skipTransition();
    active = null;
    entry?.cancel();
    entry = null;
    entering = false;
    delete document.documentElement.dataset.routeMotion;
    delete document.documentElement.dataset.routeMotionStage;
  }
  return {
    stop,
    dispose() { serial++; stop(); },
    show(view, animate) {
      const ticket = ++serial;
      stop();
      if (!animate) return commit(view);
      if (typeof document.startViewTransition !== 'function') {
        entering = true;
        return commit(view);
      }
      document.documentElement.dataset.routeMotion = view.motion;
      document.documentElement.dataset.routeMotionStage = 'old';
      try {
        const transition = document.startViewTransition(() => {
          // A skipped transition still invokes its update callback. A newer
          // navigation must win even when captures complete out of order.
          if (ticket !== serial) return;
          // Only the outgoing pixels participate in the native transition.
          // Captured live elements cannot be hit-tested while it animates.
          if (active) document.documentElement.dataset.routeMotionStage = 'new';
          entering = Boolean(active);
          flush(() => commit(view));
        });
        active = transition;
        // Skips, hidden documents and unsupported captures reject ready.
        transition.ready.catch(() => {});
        const clear = () => {
          if (active !== transition) return;
          active = null;
          delete document.documentElement.dataset.routeMotion;
          delete document.documentElement.dataset.routeMotionStage;
        };
        transition.finished.then(clear, clear);
      } catch {
        stop();
        entering = true;
        commit(view);
      }
    },
    enter() {
      if (!entering) return;
      entering = false;
      const main = getMain();
      if (!main?.animate) return;
      const content = main.querySelector?.('.home-workspace, .page-body, .shadow-chat-body') || main;
      const style = document.defaultView.getComputedStyle(content);
      // Fade real content without changing its hit boxes or the bottom navigation.
      entry = content.animate([{ opacity: .65 }, { opacity: 1 }], {
        duration: parseFloat(style.getPropertyValue('--dur-slow')) || 250,
        easing: style.getPropertyValue('--ease-link').trim() || 'ease-out',
      });
    },
  };
}
