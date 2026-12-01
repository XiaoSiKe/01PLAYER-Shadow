import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { problem } from './domain-common.mjs';

const services = {
  web: {
    name: 'Exa',
    url: 'https://mcp.exa.ai/mcp?tools=web_search_exa',
    tool: 'web_search_exa',
  },
  docsMcp: {
    name: 'Microsoft Learn',
    url: 'https://learn.microsoft.com/api/mcp',
    tool: 'microsoft_docs_search',
  },
};

export function searchSources(service, content) {
  const rows = [];
  for (const block of content ?? []) {
    if (block.type !== 'text') continue;
    if (service === 'docsMcp') {
      const data = JSON.parse(block.text);
      for (const r of data.results ?? [])
        rows.push({
          title: r.title,
          url: r.contentUrl ?? r.url,
          excerpt: r.content,
        });
    } else {
      for (const part of block.text.split(/^Title: /m).slice(1)) {
        const lines = part.split('\n');
        const url = lines.find((s) => s.startsWith('URL: '))?.slice(5);
        const start = lines.findIndex((s) =>
          /^(Highlights|Text|Summary|Content):/.test(s),
        );
        rows.push({
          title: lines[0],
          url,
          excerpt:
            start >= 0
              ? lines
                  .slice(start)
                  .join(' ')
                  .replace(/^\w+:\s*/, '')
              : '',
        });
      }
    }
  }
  const unique = new Map();
  for (const r of rows) {
    if (
      !URL.canParse(r.url) ||
      !['https:', 'http:'].includes(new URL(r.url).protocol) ||
      !r.title
    )
      continue;
    unique.set(r.url, {
      kind: 'web',
      id: r.url,
      title: String(r.title).slice(0, 200),
      excerpt: String(r.excerpt ?? '')
        .replace(/\s+/g, ' ')
        .slice(0, 400),
    });
  }
  return [...unique.values()].slice(0, 5);
}

export async function networkAction(serviceName, query, signal) {
  const service = Object.hasOwn(services, serviceName) && services[serviceName];
  if (!service) problem(400, '请选择已配置的 MCP 服务。');
  if (
    query !== undefined &&
    (typeof query !== 'string' || !query.trim() || query.trim().length > 300)
  )
    problem(400, '请填写 1 至 300 字的搜索词。');
  const timeout = AbortSignal.timeout(22000);
  const lifetime = signal ? AbortSignal.any([timeout, signal]) : timeout;
  const client = new Client({ name: 'shadow-player', version: '1.0' });
  const transport = new StreamableHTTPClientTransport(new URL(service.url), {
    fetch: (url, opts = {}) =>
      fetch(url, {
        ...opts,
        redirect: 'error',
        signal: opts.signal
          ? AbortSignal.any([lifetime, opts.signal])
          : lifetime,
      }),
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    if (!tools.some((t) => t.name === service.tool))
      problem(502, service.name + ' 没有提供所需的检索工具。');
    if (query === undefined) return { name: service.name, tool: service.tool };
    const args =
      serviceName === 'web'
        ? { query: query.trim(), numResults: 4 }
        : { query: query.trim() };
    const result = await client.callTool({
      name: service.tool,
      arguments: args,
    });
    if (result.isError)
      problem(502, service.name + ' 暂时无法返回结果，请稍后重试。');
    return {
      name: service.name,
      sources: searchSources(serviceName, result.content),
    };
  } catch (e) {
    if (e.status) throw e;
    problem(502, service.name + ' 连接失败或超时，请检查网络后重试。');
  } finally {
    await client.close().catch(() => {});
  }
}
