import { useState } from 'react';
import { newKey, playerPath, request } from './api';
import { Button, fmt, Modal } from './kit';

const outcomes = {
  sent: '企业微信已接收这条群提醒。',
  unknown: '未能确认送达，请先在目标群核对。',
  rejected: '企业微信拒绝了这条提醒。处理原因后可重新预览并发送。',
};

export function FeishuTasks({ state, busy, perform }) {
  const [page, setPage] = useState(null);
  const [channel, setChannel] = useState(null);
  const [preview, setPreview] = useState(null);
  const [notice, setNotice] = useState('');

  async function load(next) {
    setNotice('');
    const result = await request(playerPath + 'feishu/tasks', next ? { next } : {});
    setPage(previous => {
      const records = new Map((next && previous ? previous.rows : []).map(row => [row.id, row]));
      for (const row of result.rows) records.set(row.id, row);
      return { rows: Array.from(records.values()), next: result.next };
    });
    if (!next) {
      setChannel(await request(playerPath + 'wecom/status')
        .catch(error => ({ ready: false, setup: error.message })));
    }
  }

  async function openPreview(task, repeat) {
    setNotice('');
    const data = await request(playerPath + 'wecom/preview', { selection: task.selection, ...(repeat && { repeat }) });
    setPreview({ ...data, selection: task.selection, key: newKey() });
  }

  async function send() {
    const { selection, confirmation, key } = preview;
    try {
      const result = await request(playerPath + 'wecom/send', { selection, confirmation }, key);
      setPreview({ ...preview, state: result.state });
    } catch (error) {
      if (error.sessionChanged) throw error;
      // A lost HTTP response can follow a committed group delivery.
      if (!error.status || error.status >= 500) {
        setPreview({ ...preview, state: 'unknown' });
      } else {
        setPreview(null);
        setNotice(error.message);
      }
    }
  }

  const connected = state.state === 'connected';
  const ready = connected && state.taskAuthorized && !state.taskSetup;
  if (!connected && !state.taskSetup) return null;
  return <section className="feishu-library feishu-tasks" aria-label="飞书任务清单">
    <h3>飞书任务清单</h3>
    {state.taskSetup ? <p>{state.taskSetup}</p> : connected && !state.taskAuthorized ?
      <p>当前已授权知识库。要读取任务清单，请先撤销本次授权，再勾选「同时授权读取飞书任务清单」。</p> : null}
    {ready && <>
      <Button disabled={busy} onClick={() => perform(() => load())}>{page ? '刷新任务清单' : '读取任务清单'}</Button>
      {page && <>
        {channel?.setup && <p>企微提醒 · {channel.setup}</p>}
        {!page.rows.length && <p>任务清单中没有可见记录。</p>}
        <ul>{page.rows.map(task => <li key={task.id}>
          <strong>{task.title}</strong>
          <small>负责人　{task.owner || '未指定'}　·　{task.status || '未设状态'}</small>
          <small>截止　{task.deadline ? fmt(task.deadline, 'Asia/Shanghai') + '（北京时间）' : '未设置'}</small>
          <div className="actions">
            <a href={task.sourceUrl} target="_blank" rel="noopener noreferrer">打开飞书原记录</a>
            {channel?.ready && <Button disabled={busy} onClick={() => perform(() => openPreview(task))}>预览企微提醒</Button>}
          </div>
        </li>)}</ul>
        {page.next && <Button disabled={busy} onClick={() => perform(() => load(page.next))}>加载更多任务</Button>}
      </>}
      {notice && <p role="status">{notice}</p>}
      {preview && <Modal title="企微群提醒" busy={busy} onClose={() => setPreview(null)}>
        <div className="feishu-reminder">
          <p>接收群　<strong>{preview.destination}</strong></p>
          <pre aria-label="将发送的消息">{preview.content}</pre>
          {preview.state !== 'ready' && <p role="status">{outcomes[preview.state] || outcomes.unknown}</p>}
          <div className="actions">
            <Button disabled={busy} onClick={() => setPreview(null)}>{preview.state === 'ready' ? '取消' : '关闭提醒'}</Button>
            {preview.repeat && ['sent', 'unknown'].includes(preview.state) && <Button disabled={busy}
              onClick={() => perform(() => openPreview(preview, preview.repeat))}>
              {preview.state === 'unknown' ? '已核对群消息，重新准备提醒' : '再次准备提醒'}
            </Button>}
            {preview.state === 'ready' && <Button kind="primary" disabled={busy}
              onClick={() => perform(send)}>{busy ? '正在提交…' : '确认发送到该群'}</Button>}
          </div>
        </div>
      </Modal>}
    </>}
  </section>;
}
