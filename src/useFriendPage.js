import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { playerPath, request, sessionVersion } from './api';

const PAGE_SIZE = 60;
const MAX_REFRESH_PAGES = 4;
const EMPTY = Object.freeze([]);

function matches(row, playerId, status) {
  return (
    (!playerId || row.playerId === playerId) &&
    (!status || row.status === status)
  );
}

export function useFriendPage({
  section,
  rows,
  playerId,
  status,
  enabled = true,
}) {
  const version = sessionVersion;
  const input = rows?.length ? rows : EMPTY;
  const lastInput = useRef(null);
  // A session change can render before its /state reply. An array from the old
  // session must stay hidden until the parent supplies the new owner's snapshot.
  const oldOwner =
    lastInput.current?.rows === input && lastInput.current.version !== version;
  const seed = oldOwner ? EMPTY : input;
  const peer = playerId || '';
  const filter = status && status !== 'all' ? status : '';
  const queryKey = JSON.stringify([version, section, peer, filter]);

  const source = useMemo(() => {
    const items = !enabled
      ? EMPTY
      : peer || filter
        ? seed.filter((row) => matches(row, peer, filter))
        : seed;
    return { items, remote: enabled && seed.length >= PAGE_SIZE };
  }, [enabled, seed, peer, filter, queryKey]);

  const controls = useRef(null);
  const depth = useRef({ queryKey: null, pages: 0 });
  const [snapshot, setSnapshot] = useState(null);

  useLayoutEffect(() => {
    if (lastInput.current?.rows !== input)
      lastInput.current = { rows: input, version };
  }, [input, version]);

  useLayoutEffect(() => {
    if (!source.remote) {
      controls.current = null;
      if (enabled) depth.current = { queryKey, pages: 0 };
      setSnapshot(null);
      return;
    }

    // New state snapshots replace the visible list immediately. Re-read from
    // page one so a revoked item cannot linger in a previously loaded tail.
    const restore =
      depth.current.queryKey === queryKey
        ? Math.min(depth.current.pages, MAX_REFRESH_PAGES)
        : 0;
    depth.current = { queryKey, pages: restore };

    let live = true,
      busy = false,
      pages = 0,
      cursor,
      failure = '',
      failedTarget = 0;
    let items = source.items;
    const byId = new Map();
    const active = () => live && sessionVersion === version;
    function publish() {
      if (active())
        setSnapshot({
          source,
          items,
          busy,
          error: failure,
          hasMore: cursor !== null,
        });
    }

    async function fetchThrough(target) {
      if (!active() || busy || cursor === null || target <= pages) return;
      busy = true;
      failure = '';
      publish();
      try {
        while (active() && pages < target && cursor !== null) {
          const params = new URLSearchParams({ section });
          if (peer) params.set('playerId', peer);
          if (filter) params.set('status', filter);
          if (cursor) params.set('cursor', cursor);
          const next = await request(playerPath + 'friends?' + params);
          if (!active()) return;
          if (
            !Array.isArray(next?.rows) ||
            (next.nextCursor != null &&
              (typeof next.nextCursor !== 'string' ||
                !next.nextCursor ||
                next.nextCursor === cursor))
          ) {
            throw Error('好友列表未能继续加载，请重试。');
          }
          for (const row of next.rows) {
            if (row?.id && matches(row, peer, filter)) byId.set(row.id, row);
          }
          items = [...byId.values()];
          cursor = next.nextCursor ?? null;
          pages++;
          depth.current.pages =
            cursor === null ? pages : Math.max(restore, pages);
          publish();
        }
      } catch (error) {
        if (!active()) return;
        failure = error?.message || '好友列表暂时无法加载。';
        failedTarget = target;
      } finally {
        busy = false;
        publish();
      }
    }
    controls.current = {
      // An unfiltered seed contains page one but has no opaque server cursor.
      // One tap obtains that cursor and continues to the first unseen page.
      more: () => fetchThrough(failure ? failedTarget : Math.max(1, pages) + 1),
      retry: () => failure && fetchThrough(failedTarget),
    };
    const initial = Math.max(restore, peer || filter ? 1 : 0);
    if (initial) void fetchThrough(initial);
    return () => {
      live = false;
      controls.current = null;
    };
  }, [source, queryKey, section, peer, filter, version, enabled]);

  const loadMore = useCallback(() => controls.current?.more(), []);
  const retry = useCallback(() => controls.current?.retry(), []);
  const current = snapshot?.source === source ? snapshot : null;
  return {
    items: current?.items ?? source.items,
    hasMore: current?.hasMore ?? source.remote,
    busy: current?.busy ?? Boolean(source.remote && (peer || filter)),
    error: current?.error || '',
    loadMore,
    retry,
  };
}
