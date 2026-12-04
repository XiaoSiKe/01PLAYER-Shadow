import { calendarText } from './calendar-labels';
import { DetailBack } from './PageTools';
import { useEffect, useRef, useState } from 'react';
import { Button, Empty, Heading, Row } from './kit';
import { playerPath, request } from './api';

export function ImportDocuments({ write, onImported }) {
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [source, setSource] = useState('');
  const [batch, setBatch] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef(null);

  function changed() {
    setPreview(null);
    setError('');
  }
  async function readFile(file) {
    changed();
    if (!file) return;
    setBusy(true);
    try {
      if (/\.(pdf|docx)$/i.test(file.name)) {
        const { parseOfficeDocument } = await import('./document-parser');
        const documents = await parseOfficeDocument(file);
        setBatch(documents);
        setText('');
        setTitle('');
        setSource(file.name);
        return;
      }
      if (file.size > 600 * 1024) throw Error('文件过大，请拆成较小的资料批次。');
      const raw = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (/\.json$/i.test(file.name)) {
        let data;
        try { data = JSON.parse(raw); } catch { throw Error('JSON 文件无法解析，请检查文件内容。'); }
        if (!Array.isArray(data?.documents) || data.documents.length < 1 || data.documents.length > 50)
          throw Error('JSON 文件需包含 documents 数组，每批 1 至 50 份。');
        const documents = data.documents.map((doc) => {
          if (!doc || typeof doc.text !== 'string') throw Error('每份资料都需要 text 正文。');
          return { ...doc, source: doc.source ?? file.name };
        });
        setBatch(documents);
        setText('');
        setTitle('');
      } else {
        if (!/\.(md|markdown|txt)$/i.test(file.name)) throw Error('请选择 PDF、DOCX、TXT、Markdown 或 JSON 文件。');
        setBatch(null);
        setText(raw);
        setTitle(file.name.replace(/\.(md|markdown|txt)$/i, ''));
      }
      setSource(file.name);
    } catch (e) {
      setBatch(null);
      setSource('');
      setError(e instanceof TypeError && !/\.(pdf|docx)$/i.test(file.name) ? '请选择 UTF-8 编码的文本文件。' : e.message);
      if (input.current) input.current.value = '';
    } finally {
      setBusy(false);
    }
  }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (preview) {
        const result = await write('personal/import', preview.body);
        const msg = '已导入 ' + result.created + ' 份，重复 ' + result.skipped + ' 份。';
        reset();
        await onImported(msg);
      } else {
        const body = { documents: batch || [{ text, ...(title.trim() && { title }), ...(source && { source }) }] };
        const result = await write('personal/preview', body);
        setPreview({ body, rows: result.documents });
      }
    } catch (e) {
      if (!e.sessionChanged && e.status !== 401) setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  function reset() {
    changed();
    setText('');
    setTitle('');
    setSource('');
    setBatch(null);
    if (input.current) input.current.value = '';
  }
  return <form onSubmit={submit}>
    <label className="community-field field"><span>选择 PDF、DOCX、TXT、Markdown 或 JSON 文件</span>
      <input ref={input} type="file" accept=".pdf,.docx,.txt,.md,.markdown,.json" disabled={busy}
        onChange={(e) => readFile(e.target.files?.[0])} />
    </label>
    {batch ? <p className="knowledge-source">{source} · {batch.length} 份资料</p> : <>
      <label className="community-field field"><span>资料标题</span>
        <input maxLength={160} value={title} disabled={busy} placeholder="可留空，默认取正文首行"
          onChange={(e) => { setTitle(e.target.value); changed(); }} />
      </label>
      <label className="community-field field"><span>资料正文</span>
        <textarea rows={5} value={text} required disabled={busy}
          placeholder="粘贴笔记，或选择文件" onChange={(e) => { setText(e.target.value); changed(); }} />
      </label>
    </>}
    <details className="panel"><summary>批量导入格式</summary>
      <div className="panel-content"><p>每份正文最多 64 KiB，每批最多 50 份、合计 512 KiB。日期和来源可选。</p>
        <pre className="knowledge-body">{JSON.stringify({ documents: [{ title: '跑步笔记', text: '晨跑后记录感受。', source: '训练手记', date: '2026-11-22' }] }, null, 2)}</pre>
      </div>
    </details>
    {preview && <section aria-label="资料导入预览">
      <h3>导入预览</h3>
      <ul className="knowledge-preview">{preview.rows.map((row, i) => <li key={i}>
        <strong>{row.title}</strong> · {row.duplicate ? '内容已存在' : '将新增'}
        <small className="meta">{row.source}{row.date ? ' · ' + calendarText(row.date) : ''}</small>
        <p>{row.excerpt}</p>
      </li>)}</ul>
    </section>}
    <div className="actions">
      <Button type="submit" kind="primary" disabled={busy || (!batch && !text.trim())}>
        {busy ? '正在处理…' : preview ? '确认导入' : '预览资料'}
      </Button>
      {(batch || text || source) && <Button disabled={busy} onClick={reset}>清空输入</Button>}
    </div>
    {error && <p role="alert" className="error">{error}</p>}
  </form>;
}

function DocumentList({ revision, onChange, write }) {
  const [page, setPage] = useState(null);
  const [detail, setDetail] = useState(null);
  const [confirming, confirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const ticket = useRef(0);

  useEffect(() => {
    const current = ++ticket.current;
    setBusy(true);
    setPage(null);
    setDetail(null);
    setError('');
    confirm(false);
    request(playerPath + 'personal/knowledge')
      .then((p) => { if (current === ticket.current) setPage(p); })
      .catch((e) => { if (current === ticket.current && !e.sessionChanged) setError(e.message); })
      .finally(() => { if (current === ticket.current) setBusy(false); });
    return () => { ticket.current++; };
  }, [revision, retry]);

  async function load(callback) {
    if (busy) return;
    const current = ++ticket.current;
    setError('');
    setBusy(true);
    try {
      const update = await callback();
      if (current === ticket.current) update();
    } catch (e) {
      if (current === ticket.current && !e.sessionChanged && e.status !== 401) setError(e.message);
    } finally {
      if (current === ticket.current) setBusy(false);
    }
  }
  function readDocument(id) {
    load(async () => {
      const row = await request(playerPath + 'personal/document?id=' + encodeURIComponent(id));
      return () => { confirm(false); setDetail(row); };
    });
  }
  function readMore() {
    load(async () => {
      const more = await request(playerPath + 'personal/knowledge?cursor=' + encodeURIComponent(page.nextCursor));
      return () => setPage({ records: [...page.records, ...more.records], nextCursor: more.nextCursor });
    });
  }
  function remove() {
    load(async () => {
      await write('personal/delete', { id: detail.id });
      return () => onChange('已删除资料。');
    });
  }
  return <section>
    <Heading title={detail ? detail.title : '已存资料'} />
    {detail ? <>
      <p className="meta knowledge-source">来源 · {detail.source} · {calendarText(detail.date)}</p>
      <p className="knowledge-body">{detail.text}</p>
      <div className="actions">
        <DetailBack disabled={busy} label="资料列表" onClick={() => { setDetail(null); confirm(false); }}/>
        <Button disabled={busy} onClick={() => confirming ? remove() : confirm(true)}>
          {confirming ? '确认删除这份资料' : '删除资料'}
        </Button>
        {confirming && <Button disabled={busy} onClick={() => confirm(false)}>取消删除</Button>}
      </div>
    </> : <>
      {page?.records.map(row => <Row key={row.id} title={row.title} detail={row.source + ' · ' + calendarText(row.date)}
        onClick={() => readDocument(row.id)} />)}
      {page?.records.length === 0 && <Empty>尚未导入资料。</Empty>}
      {page?.nextCursor && <Button disabled={busy} onClick={readMore}>更多资料</Button>}
    </>}
    {busy && <p role="status">读取中…</p>}
    {error && <p role="alert" className="error">{error} {!page && <Button onClick={() => setRetry(n => n + 1)}>重试</Button>}</p>}
  </section>;
}

export default function Knowledge({ state = {}, write, login }) {
  const [revision, setRevision] = useState(0);
  const [message, showMessage] = useState('');
  function changed(msg) {
    setRevision(n => n + 1);
    showMessage(msg);
  }
  return <>
    <Heading title="个人知识库" />
    <p className="hint">保存笔记与资料。在「决定手记」或「回顾与分析」勾选个人知识库，可引用所选日期的资料。</p>
    {state.player?.id ? <>
      <ImportDocuments write={write} onImported={changed} />
      {message && <p role="status">{message}</p>}
      <DocumentList write={write} revision={revision} onChange={changed} />
    </> : <Button onClick={login}>登录后导入资料</Button>}
  </>;
}
