import { useCallback, useEffect, useRef, useState } from 'react';
import { isCurrentPlayer, playerPath, request } from './api';
import { browserRun, detachWebRun } from './run-browser';
import { isNativeRunner, runNative } from './run-native';
import { createRunIdentity } from './run-identity';

const inApp = () =>
  isNativeRunner() ||
  typeof window.ReactNativeWebView?.postMessage === 'function';
const control = (action, owner, args) =>
  (inApp() ? runNative : browserRun)(action, owner, args);
const nativeIdentity = createRunIdentity(
  () => isNativeRunner() && window.__lingyiRunToken, runNative,
);

export function forgetRunIdentity(owner) {
  detachWebRun();
  nativeIdentity.confirm(null);
  nativeIdentity.sync().catch(() => {});
  if (!inApp() && owner) browserRun('pause', owner).catch(() => {});
}

export function useRunRecorder(owner, reload) {
  const [view, setView] = useState(null);
  const [notice, setNotice] = useState(null);
  const [revision, bump] = useState(0);
  const syncing = useRef(new Map());
  const uploaded = useRef(new Map());
  const current = () => owner && isCurrentPlayer(owner);
  const update = useCallback(async () => {
    if (!owner || !isCurrentPlayer(owner)) return;
    const value = await control('status', owner);
    if (isCurrentPlayer(owner)) setView({ owner, ...value });
  }, [owner]);
  const sync = useCallback(() => {
    if (!owner || !isCurrentPlayer(owner) || navigator.onLine === false) return;
    if (syncing.current.has(owner)) return syncing.current.get(owner);
    const job = (async () => {
      const { runs } = await control('pending', owner);
      let acknowledged = 0, held = 0, firstError, interrupted;
      for (const run of runs) {
        const { id, segments, endedAt, timezone, pointCount, chunkCount, targetMeters } = run;
        const checkpoint = owner + '/' + id;
        let index = uploaded.current.get(checkpoint) || 0;
        try {
          for (; index < chunkCount; index++) {
            if (!isCurrentPlayer(owner)) return;
            const { points } = await control('chunk', owner, { id, index });
            if (!isCurrentPlayer(owner)) return;
            await request(
              playerPath + 'runs/chunk',
              { runId: id, index, points },
              id + '-p-' + index,
            );
            uploaded.current.set(checkpoint, index + 1);
          }
          if (!isCurrentPlayer(owner)) return;
          await request(
            playerPath + 'runs/finish',
            { runId: id, timezone, segments, endedAt, pointCount, chunkCount, ...(targetMeters && { targetMeters }) },
            id + '-finish',
          );
        } catch (error) {
          if (error.status === 409) uploaded.current.delete(checkpoint);
          if ([400, 409, 413, 422].includes(error.status)) {
            held++;
            firstError ??= error.message;
            continue;
          }
          // A purged run's durable tombstone is also a final acknowledgement.
          if (error.status !== 410) {
            interrupted = error;
            break;
          }
        }
        if (!isCurrentPlayer(owner)) return;
        await control('ack', owner, { id });
        uploaded.current.delete(checkpoint);
        if (!isCurrentPlayer(owner)) return;
        acknowledged++;
      }
      if (!isCurrentPlayer(owner)) return;
      if (held) {
        setNotice({ owner, text: `${held} 场跑步尚未同步，原始记录已保留在本机。${firstError}` });
      } else if (acknowledged && !interrupted) setNotice(null);
      if (acknowledged) {
        bump((n) => n + 1);
        await update();
        if (isCurrentPlayer(owner)) await reload();
      }
      if (interrupted) throw interrupted;
    })()
      .catch((e) => {
        if (isCurrentPlayer(owner) && !e.sessionChanged)
          setNotice({
            owner,
            text: e.message || '暂未同步，记录已保存在本机。',
          });
      })
      .finally(() => syncing.current.delete(owner));
    syncing.current.set(owner, job);
    return job;
  }, [owner, reload, update]);
  useEffect(() => {
    let alive = true;
    if (owner && isCurrentPlayer(owner)) nativeIdentity.confirm(owner);
    const retry = () => {
      if (alive && !document.hidden && isCurrentPlayer(owner))
        update()
          .then(() => {
            if (alive) void sync();
          })
          .catch((e) => {
            if (alive && isCurrentPlayer(owner))
              setNotice({ owner, text: e.message });
          });
    };
    const bind = () => {
      if (inApp() && !isNativeRunner()) return;
      nativeIdentity.sync().then(retry).catch((e) => {
        if (alive && isCurrentPlayer(owner)) setNotice({ owner, text: e.message });
      });
    };
    bind();
    window.addEventListener('lingyi-run-ready', bind);
    window.addEventListener('lingyi-run-foreground', bind);
    window.addEventListener('online', bind);
    document.addEventListener('visibilitychange', bind);
    const timer = setInterval(bind, 30000);
    return () => {
      alive = false;
      detachWebRun();
      clearInterval(timer);
      window.removeEventListener('lingyi-run-ready', bind);
      window.removeEventListener('lingyi-run-foreground', bind);
      window.removeEventListener('online', bind);
      document.removeEventListener('visibilitychange', bind);
    };
  }, [owner, sync, update]);
  const snapshot = view?.owner === owner ? view : null;
  useEffect(() => {
    if (!owner || !snapshot?.active) return;
    const tick = setInterval(() => {
      if (!document.hidden) update().catch(() => {});
    }, 1000);
    return () => clearInterval(tick);
  }, [owner, !!snapshot?.active, update]);
  async function act(action, options) {
    if (!current()) throw Error('请先登录自己的档案。');
    const status = await control(action, owner, options);
    if (!current()) return;
    setView({ owner, ...status });
    setNotice(null);
    if (action === 'finish') void sync();
  }
  return {
    active: snapshot?.active,
    ready: !!snapshot,
    pendingCount: snapshot?.pendingCount || 0,
    revision,
    notice: notice && notice.owner === owner ? notice.text : '',
    locationNotice: snapshot?.locationNotice,
    native: inApp(),
    act,
    sync,
  };
}
