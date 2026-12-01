import { useEffect, useRef, useState } from 'react';
import { playerPath, request } from './api';

export function completionLabel(task) {
  return { manual: '手动完成', practice: '由练习完成', both: '手动和练习均已完成' }[task.completionSource];
}

export function PracticeLink({ task, open }) {
  const pending = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => pending.current?.abort(), []);
  async function visit() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setError('');
    setBusy(true);
    try {
      const practice = await request(playerPath + 'practice?' + new URLSearchParams({ id: task.practiceId }),
        undefined, undefined, { signal: controller.signal });
      if (!controller.signal.aborted) open('practice', practice);
    } catch (e) {
      if (!controller.signal.aborted && !e.sessionChanged) setError(e.message);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      pending.current = null;
    }
  }
  return <><button type="button" className="task-text-button" disabled={busy} onClick={visit}>
    {busy ? '正在读取练习…' : '查看原练习'}
  </button>{error && <small role="alert">{error}</small>}</>;
}
