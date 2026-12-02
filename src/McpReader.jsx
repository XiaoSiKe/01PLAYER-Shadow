import { useEffect, useRef, useState } from 'react';
import { addMcpEndpoints, mcpEndpoint, parseMcpConfig } from '../shared/mcp-config';
import ChoiceSelect from './ChoiceSelect';

async function connect(address, signal) {
  const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/index.js'),
    import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
  ]);
  const client = new Client({ name: 'shadow-web', version: '1.0' });
  const endpoint = new URL(address);
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: (url, options = {}) => {
      if (new URL(url).origin !== endpoint.origin)
        throw Error('服务更改了连接地址。');
      return fetch(url, {
        ...options,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: options.signal
          ? AbortSignal.any([options.signal, signal])
          : signal,
      });
    },
  });
  try {
    await client.connect(transport);
    return client;
  } catch (e) {
    await client.close().catch(() => {});
    throw e;
  }
}

export default function McpReader({ servers, change, write, askShadow, saveImmediately = false }) {
  const [label, setLabel] = useState(''),
    [url, setUrl] = useState(''),
    [method, setMethod] = useState('url'), [code, setCode] = useState(''), [preview, setPreview] = useState(null),
    [active, setActive] = useState(''),
    [tools, setTools] = useState([]),
    [resources, setResources] = useState([]),
    [tool, choose] = useState(''),
    [args, setArgs] = useState('{}'),
    [output, show] = useState(''),
    [note, setNote] = useState(null),
    [saved, setSaved] = useState(false),
    [saveMessage, setSaveMessage] = useState(''),
    [busy, lock] = useState(false);
  const controller = useRef(null);
  useEffect(() => () => controller.current?.abort(), []);
  function clearNote() {
    setNote(null);
    setSaved(false);
    setSaveMessage('');
  }
  function offerNote(address, label, text) {
    const body = text.slice(0, 16000);
    show(body);
    if (body.trim())
      setNote({
        title: (label + ' · ' + body.trim().split('\n')[0]).slice(0, 90),
        source: address.slice(0, 200),
        text: body,
      });
  }
  async function saveNote() {
    lock(true);
    try {
      const result = await write('personal/import', { documents: [note] });
      setSaved(true);
      setSaveMessage(
        result.created ? '已保存到个人知识库。' : '这份内容已在知识库中。',
      );
    } catch (error) {
      setSaveMessage(error.message);
    } finally {
      lock(false);
    }
  }
  function reset() {
    clearNote();
    setActive('');
    setTools([]);
    setResources([]);
    choose('');
    setArgs('{}');
    show('');
  }
  async function add(entries) {
    try {
      const updated = addMcpEndpoints(servers, entries);
      lock(true);
      await change(updated);
      setCode(''); setLabel(''); setUrl(''); setPreview(null);
      show(saveImmediately ? 'MCP 服务已保存。' : '已加入列表，保存设置后可在下次使用。');
    } catch (error) { show(error.message); }
    finally { lock(false); }
  }
  function submitUrl() {
    try { void add([mcpEndpoint(label,url.trim())]); }
    catch (error) { show(error.message); }
  }
  function previewConfig() {
    try {
      const entries = parseMcpConfig(code);
      addMcpEndpoints(servers, entries);
      setPreview(entries); show('');
    } catch (error) { setPreview(null); show(error.message); }
  }
  async function run(address, operation, uri) {
    controller.current?.abort();
    const ctl = new AbortController();
    controller.current = ctl;
    const timer = setTimeout(() => ctl.abort(), 20000);
    lock(true);
    clearNote();
    show('');
    let client;
    try {
      client = await connect(address, ctl.signal);
      if (operation === 'list') {
        const caps = client.getServerCapabilities();
        const listed = caps?.tools ? (await client.listTools()).tools : [];
        const reads = caps?.resources
          ? (await client.listResources()).resources
          : [];
        const allowed = listed.filter(
          (t) => t.annotations?.readOnlyHint === true,
        );
        setActive(address);
        setTools(allowed);
        setResources(reads);
        choose(allowed[0]?.name || '');
        setArgs('{}');
        show(
          '连接成功。可读取 ' +
            reads.length +
            ' 份资源，可运行 ' +
            allowed.length +
            ' 个标记为只读的工具。',
        );
      } else if (operation === 'resource') {
        const result = await client.readResource({ uri });
        const text = result.contents
          .flatMap((r) => (typeof r.text === 'string' ? [r.text] : []))
          .join('\n');
        if (text)
          offerNote(
            address,
            resources.find((r) => r.uri === uri)?.name || 'MCP 资源',
            text,
          );
        else show('此资源没有可展示的文本。');
      } else {
        const input = JSON.parse(args);
        if (!input || typeof input !== 'object' || Array.isArray(input))
          throw Error('参数须为 JSON 对象。');
        const current = (await client.listTools()).tools.find(
          (t) => t.name === tool && t.annotations?.readOnlyHint === true,
        );
        if (!current) throw Error('此工具已变更，请重新连接。');
        const result = await client.callTool({ name: tool, arguments: input });
        const text =
          (result.content || []).map((v) => v.text || '').join('\n') ||
          JSON.stringify(result.structuredContent ?? {});
        if (result.isError) show('工具返回错误。\n' + text.slice(0, 16000));
        else offerNote(address, tool, text);
      }
    } catch (e) {
      if (!ctl.signal.aborted || controller.current === ctl)
        show(
          e instanceof SyntaxError
            ? '请输入有效的 JSON 参数。'
            : '连接或读取失败。' +
                e.message +
                ' 请确认端点允许浏览器跨域访问。',
        );
    } finally {
      clearTimeout(timer);
      await client?.close().catch(() => {});
      if (controller.current === ctl) lock(false);
    }
  }
  const selected = tools.find((t) => t.name === tool);
  return (
    <section className="mcp-custom">
      <h2>自定义 MCP 服务</h2>
      <p>
        浏览器直接连接公开的 Streamable HTTP
        端点，可查看资源并手动运行只读工具。
      </p>
      {servers.map((s) => (
        <div className="skill-row" key={s.url}>
          <strong>{s.name}</strong>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              reset();
              run(s.url, 'list');
            }}
          >
            连接
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              lock(true);
              try { await change(servers.filter((v) => v.url !== s.url)); reset(); }
              catch (error) { show(error.message); }
              finally { lock(false); }
            }}
          >
            移除
          </button>
        </div>
      ))}
      <div className="mcp-editor">
        <div className="connect-tabs mcp-method" role="group" aria-label="添加 MCP 方式">
          {[['url','通过链接添加'],['json','粘贴配置代码']].map(([id,text]) =>
            <button type="button" key={id} aria-pressed={method===id} onClick={() => { setMethod(id); show(''); }}>{text}</button>)}
        </div>
        {method === 'url' ? <><label>
          服务名称
          <input
            placeholder="例如：个人知识库"
            maxLength={60}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
        <label>
          MCP 端点
          <input
            autoCapitalize="none"
            spellCheck={false}
            type="url"
            maxLength={400}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/mcp"
          />
        </label>
        <button type="button" className="settings-secondary" disabled={busy} onClick={submitUrl}>
          {saveImmediately ? '保存 MCP 服务' : '加入服务列表'}
        </button></> : <>
          <label>配置 JSON<textarea value={code} maxLength={8192} spellCheck={false}
            placeholder={'{"mcpServers":{"我的服务":{"url":"https://example.com/mcp"}}}'}
            onChange={e => { setCode(e.target.value); setPreview(null); }} /></label>
          <button type="button" disabled={busy || !code.trim()} className="settings-secondary" onClick={previewConfig}>预览配置</button>
          {preview && <><ul>{preview.map(row => <li key={row.url}>{row.name} · {row.url}</li>)}</ul>
            <button type="button" disabled={busy} className="settings-secondary" onClick={() => add(preview)}>确认添加 {preview.length} 个服务</button></>}
        </>}
      </div>
      {resources.map((r) => (
        <button
          type="button"
          disabled={busy}
          key={r.uri}
          onClick={() => run(active, 'resource', r.uri)}
        >
          读取 {r.name}
        </button>
      ))}
      {selected && (
        <>
          <label>
            只读工具
            <ChoiceSelect
              aria-label="只读工具"
              value={tool}
              onChange={(e) => {
                choose(e.target.value);
                setArgs('{}');
              }}
            >
              {tools.map((t) => (
                <option key={t.name}>{t.name}</option>
              ))}
            </ChoiceSelect>
          </label>
          <details>
            <summary>工具说明与参数格式</summary>
            <p>{selected.description}</p>
            <pre>{JSON.stringify(selected.inputSchema, null, 2)}</pre>
          </details>
          <label>
            工具参数 JSON
            <textarea
              value={args}
              maxLength={4000}
              onChange={(e) => setArgs(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="settings-secondary"
            disabled={busy}
            onClick={() => run(active, 'call')}
          >
            运行只读工具
          </button>
        </>
      )}
      {busy && <p role="status">正在连接…</p>}
      {output && <pre role="status">{output}</pre>}
      {note &&
        (saved ? (
          <button
            type="button"
            className="settings-link"
            onClick={() => askShadow({ text: '查找笔记：' + note.text.trim().split('\n')[0].slice(0, 80) })}
          >
            在 Shadow 查这份笔记
          </button>
        ) : (
          <button
            type="button"
            className="settings-secondary"
            disabled={busy}
            onClick={saveNote}
          >
            把这次结果存为笔记
          </button>
        ))}
      {saveMessage && <p role="status">{saveMessage}</p>}
    </section>
  );
}
