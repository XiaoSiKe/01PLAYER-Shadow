import { useState } from 'react';
import { playerPath, request } from './api';
import { Button, Modal } from './kit';

const endpoint = playerPath + 'feishu/';
export function FeishuPublish({busy, perform}) {
  const [target, choose] = useState(null), [trail, setTrail] = useState([]);
  const [directory, setDirectory] = useState(null), [notes, setNotes] = useState(null);
  const [noteId, setNoteId] = useState(''), [preview, setPreview] = useState(null), [receipt, setReceipt] = useState(null);
  const [error, setError] = useState('');
  const action = (label, fn) => <Button disabled={busy} onClick={() => perform(fn)}>{label}</Button>;
  async function open() {
    const [library, firstPage] = await Promise.all([
      request(endpoint + 'write-library', {}), request(playerPath + 'personal/knowledge'),
    ]);
    choose(library); setTrail([library]); setNotes(firstPage); setReceipt(null);
  }
  async function browse(path, next) {
    const page = await request(endpoint + 'nodes', {selection:path.at(-1).folder, ...(next && {next})});
    setTrail(path);
    setDirectory(next ? {...page,rows:[...directory.rows,...page.rows]} : page);
  }
  async function moreNotes() {
    const page = await request(playerPath + 'personal/knowledge?cursor=' + encodeURIComponent(notes.nextCursor));
    setNotes({...page, records:[...notes.records,...page.records]});
  }
  async function confirm() {
    setError('');
    try {
      const done = await request(endpoint + 'publish', {confirmation:preview.confirmation});
      setReceipt(done); setPreview(null);
    } catch (e) { setError(e.message); }
  }
  if (!target) return action('写入个人知识库', open);
  return <section className="feishu-tasks" aria-label="写入个人知识库">
    <h3>写入飞书个人知识库</h3>
    <p>目标位置　<strong>{target.title}</strong></p>
    {action('选择目录', () => browse([trail[0]]))}
    {directory && <div className="feishu-library">
      <p>{trail.map(item => item.title).join(' / ')}</p>
      {action('使用当前目录', () => {choose(trail.at(-1)); setDirectory(null); setReceipt(null);})}
      {trail.length > 1 && action('上一级', () => browse(trail.slice(0,-1)))}
      <ul>{directory.rows.filter(row => row.target).map(row => <li key={row.target}>
        <span>{row.title}</span><div className="actions">
          {action('选此页面', () => {choose(row); setDirectory(null); setReceipt(null);})}
          {row.folder && action('进入子目录', () => browse([...trail,row]))}
        </div></li>)}</ul>
      {directory.next && action('更多页面', () => browse(trail,directory.next))}
    </div>}
    {notes?.records.length ? <label>Shadow 资料
      <select disabled={busy} value={noteId} onChange={e => {setNoteId(e.target.value); setReceipt(null);}}>
        <option value="">选择一份资料</option>
        {notes.records.map(note => <option key={note.id} value={note.id}>{note.title}</option>)}
      </select></label> : <p>个人知识库还没有资料。先在 Shadow 的知识库中导入或粘贴一份笔记。</p>}
    {notes?.nextCursor && action('更多 Shadow 资料', moreNotes)}
    {noteId && action('预览写入', async () => {
      setError('');
      setPreview(await request(endpoint + 'publish-preview', {noteId, target:target.target}));
    })}
    {preview && <Modal title="核对飞书写入" busy={busy} onClose={() => setPreview(null)}>
      <div className="feishu-reminder"><p>{preview.createsNotebook ? '将创建并写入' : '将追加到'}　<strong>{preview.path}</strong></p>
        <p>{preview.audience}</p>
        {preview.retryNotice && <p role="status">{preview.retryNotice}</p>}
        {preview.link && <a href={preview.link} target="_blank" rel="noreferrer">在飞书核对目标页面</a>}
        <h3>{preview.title}</h3><pre>{preview.text}</pre>
        {error && <p role="alert">{error}</p>}
        <div className="actions">{action('确认写入飞书', confirm)}
          <Button disabled={busy} onClick={() => setPreview(null)}>取消</Button></div>
      </div></Modal>}
    {receipt && <p role="status">已写入《{receipt.title}》。 <a href={receipt.link} target="_blank" rel="noreferrer">在飞书打开</a></p>}
  </section>;
}
