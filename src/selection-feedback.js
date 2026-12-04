export function selectionFeedback() {
  try {
    if (typeof window.__lingyiTaskSelection === 'function') {
      window.__lingyiTaskSelection();
    } else if (typeof navigator.vibrate === 'function') {
      // Some touch browsers activate vibration only upon release of the first gesture.
      return navigator.vibrate(12) === false && navigator.userActivation?.hasBeenActive === false;
    }
  } catch {}
  return false;
}
