export function mcpEndpoint(name, input) {
  let url;
  if (typeof input === 'string' && input.length <= 400) {
    try { url = new URL(input); } catch { /* Fall through to the shared validation message. */ }
  }
  if (typeof name !== 'string' || !name.trim() || name.length > 60 || !url || url.protocol !== 'https:' ||
    url.username || url.password || url.search || url.hash)
    throw Error('请提供服务名称和 HTTPS 端点，地址中不能包含凭据、查询参数或片段。');
  return { name: name.trim(), url: url.href };
}

export function addMcpEndpoints(existing, additions) {
  if (!Array.isArray(additions) || existing.length + additions.length > 8) throw Error('最多保存 8 个 MCP 服务。');
  const seen = new Set();
  return [...existing, ...additions].map(row => {
    const entry = mcpEndpoint(row?.name, row?.url);
    if (seen.has(entry.url)) throw Error('MCP 服务地址不能重复。');
    seen.add(entry.url);
    return entry;
  });
}

export function parseMcpConfig(input) {
  if (typeof input !== 'string' || input.length > 8192) throw Error('配置超过 8 KB。');
  let config;
  try { config = JSON.parse(input); } catch { throw Error('请输入有效的 MCP JSON 配置。'); }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error('配置须为 JSON 对象。');
  const wrapped = Object.hasOwn(config, 'mcpServers');
  if (wrapped && (Object.keys(config).length !== 1 || !config.mcpServers || typeof config.mcpServers !== 'object' || Array.isArray(config.mcpServers)))
    throw Error('mcpServers 须为以服务名称为键的对象。');
  const entries = wrapped ? Object.entries(config.mcpServers) : [[config.name,config]];
  if (!entries.length) throw Error('配置中没有 MCP 服务。');
  return addMcpEndpoints([], entries.map(([name,row]) => {
    if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).some(k => !(wrapped ? ['url','type','transport'] : ['name','url','type','transport']).includes(k)) ||
      [row.type,row.transport].some(t => t !== undefined && !['http','streamable-http','streamableHttp'].includes(t)))
      throw Error('支持公开 Streamable HTTP 端点。请移除本地启动命令、密钥及其他不受支持的配置。');
    return mcpEndpoint(name,row.url);
  }));
}
