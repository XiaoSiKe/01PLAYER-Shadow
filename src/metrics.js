export const METRICS = [
  { key: 'life', storageKey: 'life', label: '健康值' },
  { key: 'energy', storageKey: 'energy', label: '体力值' },
  { key: 'hunger', storageKey: 'satiety', label: '饥饿值' },
  { key: 'recovery', storageKey: 'recovery', label: '恢复值' },
];

// The stored scale measures fullness. The interface measures hunger in the
// opposite direction. Neither representation assumes a value on an empty day.
function convertScore(metric, value) {
  if (!Number.isFinite(value) || value < 0 || value > 100) return null;
  return metric.key === 'hunger' ? Number((100 - value).toFixed(12)) : value;
}

export function recordedMetrics(details = {}) {
  return METRICS.map((metric) => ({
    ...metric,
    value: convertScore(metric, details?.[metric.storageKey]),
  }));
}

export function storedMetrics(form, original = {}) {
  const result = {};
  for (const metric of METRICS) {
    const input = form[metric.key];
    if (input == null || input === '') continue;
    const entered = Number(input);
    const value = convertScore(metric, entered);
    if (value === null) throw Error(metric.label + '应在 0 至 100 之间。');
    const old = original?.[metric.storageKey];
    result[metric.storageKey] =
      convertScore(metric, old) === entered ? old : value;
  }
  return result;
}

function displayReason(metric, reason) {
  if (metric.key !== 'hunger' || !reason?.includes('饱食度')) return reason;
  if (reason === '本餐自定饱食度调整') return '按本餐记录调整饥饿值';
  if (reason === '一次已记录餐食预计增加 12 点饱食度')
    return '每次已记录餐食预计减少 12 点饥饿值';
  return '根据餐食记录估算饥饿值';
}

function summary(metric, state) {
  const value = convertScore(metric, state?.value);
  return {
    ...metric,
    value,
    at: value === null ? null : state.at,
    source: value === null ? null : state.source,
  };
}

export function metricSummaries(rawStates = []) {
  return METRICS.map((metric) =>
    summary(metric, rawStates.find((s) => s.metric === metric.storageKey)),
  );
}

export function metricEvidence(metric, state) {
  const current = summary(metric, state);
  const recorded = current.value !== null;
  return {
    ...current,
    activityId: recorded ? state.activityId : null,
    reason: recorded ? displayReason(metric, state.reason) : null,
    baseline: recorded && state.baseline
      ? { ...state.baseline, value: convertScore(metric, state.baseline.value) }
      : null,
    changes: (recorded ? state.changes || [] : []).map((change) => ({
      ...change,
      delta: metric.key === 'hunger' && change.delta !== 0 ? -change.delta : change.delta,
      reason: displayReason(metric, change.reason),
    })),
  };
}
