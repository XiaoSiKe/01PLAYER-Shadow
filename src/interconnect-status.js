import { useEffect, useState } from 'react';
import { playerPath, request } from './api';

export function useInterconnectStatus(owner, state) {
  const [snapshot, setSnapshot] = useState(null);
  useEffect(() => {
    if (!owner) return;
    let controller;
    function refresh() {
      if (document.hidden) return;
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      request(playerPath + 'interconnect/status', undefined, undefined, { signal, expectedIdentity: owner })
        .then(status => { if (!signal.aborted) setSnapshot({ owner, status }); })
        .catch(() => { if (!signal.aborted) setSnapshot({ owner, failed:true }); });
    }
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller?.abort();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [owner]);

  const current = snapshot?.owner === owner ? snapshot : null;
  const connected = {
    'interconnect-feishu': current?.status?.feishu === 'connected',
    'interconnect-whoop': current?.status?.whoop === 'connected',
    connections: Boolean(state.config?.hevyConnected),
    'settings-mcp': Boolean(state.shadow?.docsMcp),
  };
  let label = '待接入';
  if (owner) {
    if (current?.failed) label = '状态待更新';
    else if (!current?.status || state.player?.id !== owner) label = '读取中…';
    else {
      const count = Object.values(connected).filter(Boolean).length + (state.shadow?.mcpServers?.length || 0)
        + Number(current.status.lamp === 'paired');
      if (count) label = '已连接 ' + count + ' 个';
    }
  }
  return { connected, label };
}
