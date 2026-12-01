const metricsPath = '/api/player/v1/ops/metrics';

export function remoteScrapeTarget(value) {
  if (!value) return null;
  let url;
  try { url = new URL(value); }
  catch { throw Error('PLAYER_OPS_SCRAPE_URL 必须是完整的 HTTPS 指标地址。'); }
  if (!/^https:\/\/[^/]/i.test(value) || url.protocol !== 'https:' || /[\s?#\\]/u.test(value) || /@/.test(value.split('://')[1]?.split('/')[0] || '') ||
      url.username || url.password || url.pathname !== metricsPath)
    throw Error('异机抓取仅支持 HTTPS 的 /api/player/v1/ops/metrics，不得包含凭据、参数或片段。');
  return {scheme:'https', address:url.host, url:url.href};
}

export function renderScrapeConfig(template, target) {
  return template.replace('__SCHEME__', target.scheme).replace('__TARGET__', JSON.stringify(target.address));
}

export function pairedScrapeToken(target, provided, previousUrl, readPrevious) {
  if (provided !== undefined) {
    if (typeof provided !== 'string' || provided.length < 24 || /[\r\n]/.test(provided))
      throw Error('指标抓取令牌必须至少 24 个字符且不能有换行。');
    return provided;
  }
  if (target?.url !== previousUrl || !previousUrl)
    throw Error('首次设置或更换异机抓取目标时，请使用 PLAYER_OPS_METRICS_TOKEN 提供目标 Shadow 的指标令牌。');
  try {
    const saved = readPrevious().trim();
    if (saved.length >= 24 && !/[\r\n]/.test(saved)) return saved;
  } catch { /* Request a fresh pairing when the local secret has been removed. */ }
  throw Error('未找到此目标的配对令牌，请重新设置 PLAYER_OPS_METRICS_TOKEN。');
}
