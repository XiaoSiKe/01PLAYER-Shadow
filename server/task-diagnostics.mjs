import { randomUUID } from 'node:crypto';
import { taskReceiptRoutes } from '../shared/task-operations.js';

const routes = new Set([...taskReceiptRoutes, 'tasks', 'tasks/timeline', 'tasks/day', 'tasks/search', 'tasks/receipt', 'shadow/task', 'state']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function validTrace(value) {
  return typeof value === 'string' && uuid.test(value);
}

export function taskDiagnostics(req, res, route, enabled) {
  if (!routes.has(route)) return null;
  const started = performance.now();
  const requestId = randomUUID();
  const supplied = req.headers['x-player-trace'];
  const excluded = new Set([req.headers['idempotency-key'], req.headers['x-player-identity']]);
  const traceId = validTrace(supplied) && !excluded.has(supplied) ? supplied : randomUUID();
  const active = enabled && (route !== 'state' || validTrace(supplied));
  res.setHeader('X-Player-Request-Id', requestId);
  res.setHeader('X-Player-Trace', traceId);
  const diagnostic = {
    traceId,
    exclude(value) {
      excluded.add(value);
      if (this.traceId === value) this.bind(randomUUID());
    },
    bind(value) {
      if (validTrace(value) && !excluded.has(value)) {
        this.traceId = value;
        if (!res.headersSent) res.setHeader('X-Player-Trace', value);
      }
    },
    event(stage, outcome, status, reason) {
      if (!active) return;
      try {
        console.info('[player:task]', JSON.stringify({ at: new Date().toISOString(), version: 1,
          traceId: this.traceId, requestId, route, stage, outcome, status, reason,
          elapsedMs: Math.round(performance.now() - started) }));
      } catch {}
    },
    failure(e, rolledBack = false) {
      const status = e.status || 500;
      const reason = ['task_version_conflict', 'task_practice_completed', 'task_cursor_expired', 'model_timeout', 'model_required'].includes(e.reason)
        ? e.reason : ({ 400:'invalid_request', 401:'session_invalid', 403:'permission_denied', 404:'not_found',
          409:'conflict', 429:'rate_limited', 499:'response_interrupted', 502:'upstream_failed',
          504:'model_timeout' }[status] || 'request_failed');
      if (rolledBack) this.event('transaction', 'rolled_back', status, reason);
      this.event('request', 'rejected', status, reason);
      return reason;
    },
  };
  if (active) {
    res.once('finish', () => diagnostic.event('response', 'finished', res.statusCode));
    res.once('close', () => {
      if (!res.writableFinished) diagnostic.event('response', 'interrupted', res.statusCode, 'response_interrupted');
    });
  }
  return diagnostic;
}
