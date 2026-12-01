import { useCallback, useEffect, useRef, useState } from 'react';
import { newKey, playerPath, request } from './api';

export function useSocialPage(path, active = true) {
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const enabled = useRef(false);
  const pending = useRef(null);
  const loadedPath = useRef(null);
  const read = useCallback(async (cursor = null) => {
    if (!path || !enabled.current) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setError('');
    try {
      const query = cursor ? (path.includes('?') ? '&' : '?') + 'cursor=' + encodeURIComponent(cursor) : '';
      const next = await request(playerPath + path + query, undefined, undefined, { signal: controller.signal });
      if (controller.signal.aborted) return;
      loadedPath.current = path;
      setResult(previous => {
        const old = previous?.path === path ? previous.data : null;
        if (cursor && old && old.profile?.relationship === next.profile?.relationship) {
          const seen = new Set(old.rows.map(row => row.id));
          return { path, data: { ...next, rows: [...old.rows, ...next.rows.filter(row => !seen.has(row.id))] } };
        }
        return { path, data: next };
      });
    } catch (err) {
      if (!controller.signal.aborted && !err.sessionChanged) {
        if ([403, 404].includes(err.status)) setResult(null);
        setError(err.message);
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  }, [path]);
  useEffect(() => {
    enabled.current = Boolean(active && path);
    if (!enabled.current) return;
    if (loadedPath.current !== path || window.scrollY < 8) void read();
    const refresh = () => {
      if (!pending.current && !document.hidden && window.scrollY < 8 && document.activeElement?.tagName !== 'TEXTAREA') void read();
    };
    const timer = window.setInterval(refresh, 55_000 + Math.random() * 10_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      enabled.current = false;
      pending.current?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active, path, read]);
  function change(update) {
    pending.current?.abort();
    setLoading(false);
    setResult(previous => previous?.path === path ? { path, data: update(previous.data) } : previous);
  }
  return { data: result?.path === path ? result.data : null, loading, error, read, change };
}

export function useSocialWrite(write) {
  const attempt = useRef(null);
  const mounted = useRef(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  async function save(route, data) {
    if (attempt.current?.busy) return false;
    const signature = JSON.stringify([route, data]);
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: newKey() };
    const job = attempt.current;
    job.busy = true;
    setBusy(true);
    setError('');
    try {
      const result = await write('domains/' + route, data, job.key);
      attempt.current = null;
      return result;
    } catch (err) {
      if (mounted.current && !err.sessionChanged) setError(err.message);
      if (err.status >= 400 && err.status < 500 && ![408, 429].includes(err.status)) attempt.current = null;
      return false;
    } finally {
      job.busy = false;
      if (mounted.current) setBusy(false);
    }
  }
  return { save, busy, error };
}
