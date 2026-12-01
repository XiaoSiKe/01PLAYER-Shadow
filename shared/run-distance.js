import { distance } from '@turf/distance';

// Coordinates are [epoch milliseconds, latitude, longitude, horizontal accuracy in metres].
export function runDistanceStep(anchor, point) {
  if (point[3] > 50) return { anchor: null, meters: 0, draw: 'break' };
  if (!anchor || point[0] - anchor[0] > 120000) return { anchor: point, meters: 0, draw: 'start' };
  const step = distance([anchor[2], anchor[1]], [point[2], point[1]], { units: 'meters' });
  const elapsed = (point[0] - anchor[0]) / 1000;
  if (step < Math.max(3, Math.min(anchor[3], point[3]) / 2) || step > 15 * elapsed)
    return { anchor, meters: 0, draw: 'skip' };
  return { anchor: point, meters: step, draw: 'line' };
}

// Consume successive pages without connecting across pauses or discarded fixes.
export function createRunDistance(segments, onDistance) {
  let index = 0,
    anchor = null,
    total = 0,
    previousActiveMs = 0;
  return {
    add(point) {
      while (index < segments.length && point[0] > segments[index].end) {
        previousActiveMs += segments[index].end - segments[index].start;
        index++;
        anchor = null;
      }
      if (index >= segments.length || point[0] < segments[index].start) return 'outside';
      const step = runDistanceStep(anchor, point);
      if (onDistance && step.meters > 0) {
        const offset = previousActiveMs - segments[index].start;
        onDistance(total, step.meters, anchor[0] + offset, point[0] + offset);
      }
      anchor = step.anchor;
      total += step.meters;
      return step.draw;
    },
    get distanceMeters() {
      return Math.round(total);
    },
  };
}
