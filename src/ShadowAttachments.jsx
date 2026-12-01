import { useEffect, useRef, useState } from 'react';
import { Modal } from './kit';

async function prepareImage(file) {
  if (file.size > 24 * 1024 * 1024) throw Error('图片超过 24 MiB，请选择较小的照片。');
  const src = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = src;
    await img.decode();
    const ratio = Math.min(1, 1280 / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1,Math.round(img.width * ratio));
    canvas.height = Math.max(1,Math.round(img.height * ratio));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(img,0,0,canvas.width,canvas.height);
    const data = canvas.toDataURL('image/jpeg',0.78);
    if (data.length > 1400000) throw Error('图片细节较多，请裁剪后再试。');
    return { kind:'image', name:file.name.slice(0,140), data, save:false };
  } finally { URL.revokeObjectURL(src); }
}

async function readDocument(file) {
  if (/\.(pdf|docx)$/i.test(file.name)) {
    const {parseOfficeDocument} = await import('./document-parser');
    return (await parseOfficeDocument(file)).map(part => part.text).join('\n');
  }
  if (!/\.(txt|md|markdown|csv|json)$/i.test(file.name)) throw Error('支持文字 PDF、DOCX、TXT、Markdown、CSV 和 JSON。');
  if (file.size > 512 * 1024) throw Error('文本超过 512 KiB，请先拆分。');
  return file.text();
}

export default function ShadowAttachments({ close, attach }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [doc, setDoc] = useState(null);
  const [excerpt, setExcerpt] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function choose(file, image) {
    if (!file || busy) return;
    setError(''); setBusy(true);
    try {
      if (image) {
        const value = await prepareImage(file);
        if (mounted.current) attach(value);
      } else {
        const text = (await readDocument(file)).trim();
        if (!text) throw Error('文件没有可读正文。');
        if (mounted.current) {
          setDoc({name:file.name.slice(0,140),text});
          setExcerpt(text.length <= 4000 ? text : '');
        }
      }
    } catch (e) {
      if (mounted.current) setError(e.name === 'EncodingError' ? '无法读取这张图片，请选择可在浏览器显示的照片。' : e.message);
    } finally { if (mounted.current) setBusy(false); }
  }
  const input = (name, accept, capture) => <label className="attachment-option" key={name}>
    {name}<input type="file" aria-label={name} accept={accept} capture={capture} disabled={busy} onChange={e => {
      const file = e.target.files?.[0]; e.target.value = ''; void choose(file, name !== '文件');
    }}/>
  </label>;
  return <Modal title={doc ? '选择文件正文' : '添加到对话'} onClose={close}>
    {doc ? <><strong>{doc.name}</strong>
      <label>原文<textarea readOnly value={doc.text} onSelect={e => {
        const f = e.currentTarget;
        if (f.selectionStart !== f.selectionEnd) setExcerpt(f.value.slice(f.selectionStart,f.selectionEnd));
      }}/></label>
      <label>本轮发送的选段<textarea value={excerpt} onChange={e=>setExcerpt(e.target.value)}/></label>
      <p>{excerpt.length} / 4000 字</p>
      <button type="button" disabled={!excerpt.trim() || excerpt.length > 4000} onClick={() => attach({kind:'document',name:doc.name,text:excerpt.trim()})}>加入本轮对话</button></> :
      <div className="attachment-options">{input('拍照','image/*','environment')}{input('相册','image/*')}{input('文件','.txt,.md,.markdown,.csv,.json,.pdf,.docx')}</div>}
    {busy && <p role="status">正在读取附件…</p>}
    {error && <p role="alert">{error}</p>}
  </Modal>;
}
