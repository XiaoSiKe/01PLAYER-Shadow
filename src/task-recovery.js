import {isCurrentPlayer, newKey, playerPath, request, sessionVersion, submitPlayerWrite} from './api';
import { taskReceiptRoutes } from '../shared/task-operations.js';

const storageKey = '01player-task-receipts-v1';
const validTrace = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(value);

function read() {
  try {
    const rows = JSON.parse(sessionStorage.getItem(storageKey) || '[]');
    return rows.filter(row => row && identifier(row.key) && validTrace(row.traceId) && taskReceiptRoutes.includes(row.route) && typeof row.owner === 'string');
  } catch { return []; }
}

function save(rows) {
  try {
    if (rows.length) sessionStorage.setItem(storageKey, JSON.stringify(rows));
    else sessionStorage.removeItem(storageKey);
  } catch { /* The operation can still complete when browser storage is unavailable. */ }
}

export const pendingTaskWrites = owner => read().filter(row => row.owner === owner);
let journalOwner;
const recentEvents = [];
export function retainTaskOwner(owner) {
  if (journalOwner !== owner) recentEvents.length = 0;
  journalOwner = owner;
  save(pendingTaskWrites(owner));
}
export function beginTaskWrite(owner, route, body, key, traceId) {
  if (!taskReceiptRoutes.includes(route)) return null;
  if (route === 'shadow/send' && !body.allowWrite && !body.taskId && !/待办|计划|改到|完成了/.test(body.text)) return null;
  key ||= newKey();
  const rows = pendingTaskWrites(owner);
  const prior = rows.find(row => row.key === key && row.route === route);
  if (prior) return prior;
  const row = {owner,route,key,traceId:validTrace(traceId) && traceId !== key ? traceId : newKey()};
  save([...rows,row]);
  return row;
}
export function finishTaskWrite(row) {
  save(read().filter(item=>item.owner !== row.owner || item.route !== row.route || item.key !== row.key));
}
export async function readTaskReceipt(row, signal) {
  if (!isCurrentPlayer(row.owner)) throw Object.assign(new Error('登录状态已更新。'),{sessionChanged:true});
  const result = await request(playerPath+'tasks/receipt',undefined,row.key,{operation:row.route,traceId:row.traceId,expectedIdentity:row.owner,signal});
  return result.receipt;
}

async function recoverTaskResult(row, signal) {
  const receipt = await readTaskReceipt(row, signal);
  if (!receipt || row.route !== 'shadow/send') return receipt;
  const query = new URLSearchParams({ conversationId: receipt.conversationId, before: receipt.seq + 1 });
  const history = await request(playerPath + 'shadow/history?' + query, undefined, undefined,
    { signal, expectedIdentity: row.owner });
  const turn = history.turns.find(turn => turn.seq === receipt.seq && turn.requestKey === row.key);
  return turn ? { turn, replayed: true } : null;
}

export async function submitTaskWrite(row, body, options = {}) {
  const marker = sessionVersion;
  const navigation = new AbortController();
  const signal = options.signal ? AbortSignal.any([navigation.signal, options.signal]) : navigation.signal;
  const leave = () => navigation.abort();
  let responseMeta, result;
  window.addEventListener('beforeunload', leave);
  window.addEventListener('pagehide', leave);
  recordTaskEvent(row, 'submit', 'started');
  try {
    result = await submitPlayerWrite(row.route, body, row.key, {
      ...options, signal, traceId: row.traceId, onResponse: meta => { responseMeta = meta; },
    });
    if (marker === sessionVersion) recordTaskEvent(row, 'submit', result.replayed ? 'receipt_replayed' : 'acknowledged', responseMeta);
  } catch (error) {
    if (navigation.signal.aborted) {
      // Leave the original receipt for the next page to reconcile.
      throw Object.assign(new Error('页面已离开，重新打开后可核对本次结果。'), { pageLeaving: true });
    }
    if (marker !== sessionVersion) throw error;
    if (error.status >= 400 && error.status < 500) finishTaskWrite(row);
    else if (!error.sessionChanged && !signal.aborted) {
      result = await recoverTaskResult(row, signal).catch(() => null);
      if (marker !== sessionVersion) throw error;
    }
    if (!result) {
      if (error.status !== 401) error.taskReport = taskReport(row, 'submit', error.status ? 'rejected' : 'unconfirmed',
        { ...responseMeta, status: error.status ?? responseMeta?.status, reason: error.reason });
      throw error;
    }
    recordTaskEvent(row, 'lookup', 'receipt_recovered');
  } finally {
    window.removeEventListener('beforeunload', leave);
    window.removeEventListener('pagehide', leave);
  }
  finishTaskWrite(row);
  return result;
}

const reportReasons = new Set([
  'task_version_conflict', 'task_practice_completed', 'task_cursor_expired', 'model_timeout',
  'invalid_request', 'session_invalid', 'permission_denied', 'not_found', 'conflict',
  'rate_limited', 'response_interrupted', 'upstream_failed', 'request_failed',
]);

function taskEvent(row, stage, result, meta = {}) {
  const traceId = validTrace(meta.traceId) ? meta.traceId : row.traceId;
  return {
    version: 1, at: new Date().toISOString(), route: row.route, traceId, stage, result,
    ...(validTrace(meta.requestId) && {requestId: meta.requestId}),
    ...(meta.status && {httpStatus: meta.status}),
    ...(reportReasons.has(meta.reason) && {reason: meta.reason}),
  };
}

export function recordTaskEvent(row, stage, result, meta) {
  if (!row || !journalOwner || !isCurrentPlayer(journalOwner)) return;
  const event = taskEvent(row, stage, result, meta);
  recentEvents.push(event);
  if (recentEvents.length > 64) recentEvents.shift();
}

export function taskReport(row, stage, result, meta) {
  const report = taskEvent(row, stage, result, meta);
  const events = recentEvents.filter(event => event.traceId === report.traceId);
  return events.length ? {...report, events} : report;
}
