// Pace is measured in seconds per kilometre. A fresh fix starts a new estimate
// after a pause, low-accuracy reading or GPS gap.
export function updatePace(previous, step, elapsedMs) {
  if (step.draw === 'skip') return previous ?? null;
  if (step.draw !== 'line' || !(elapsedMs > 0)) return null;
  const speed = step.meters / (elapsedMs / 1000);
  const weight = 1 - Math.exp(-elapsedMs / 10000);
  const smoothed =
    previous > 0 ? (1000 / previous) * (1 - weight) + speed * weight : speed;
  return 1000 / smoothed;
}

export function formatPace(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  const rounded = Math.round(seconds);
  return (
    Math.floor(rounded / 60) + '′' + String(rounded % 60).padStart(2, '0') + '″'
  );
}

export function averagePace(seconds, meters) {
  return meters > 0 && seconds > 0 ? (seconds * 1000) / meters : null;
}

export const runTargets = [3000, 5000, 10000];
