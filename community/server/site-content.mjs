import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { editorialDir, readSnapshot } from './editorial-snapshot.mjs';
import { guideContent } from './guide-content.mjs';

const guides = new WeakMap();
function guideFor(snapshot) {
  let guide = guides.get(snapshot);
  if (!guide) {
    const content = guideContent(JSON.parse(snapshot.data).sections?.earthGuide ?? []);
    const revision = createHash('sha256').update(JSON.stringify(content)).digest('hex');
    guide = { etag: '"' + revision + '"', data: Buffer.from(JSON.stringify({ revision, ...content })) };
    guides.set(snapshot, guide);
  }
  return guide;
}

export async function serveSiteContent(req, res, next) {
  const path = req.url?.split('?')[0];
  const manifest = path === '/site-content/manifest.json';
  if (!manifest && path !== '/site-content/earth-guide.json') return next();
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }
  try {
    const snapshot = await readSnapshot(resolve(editorialDir(), 'manifest.json'));
    const { data, etag } = manifest ? snapshot : guideFor(snapshot);
    const tags = req.headers['if-none-match'];
    const matched = tags === '*' || tags?.split(',').some(tag => tag.trim().replace(/^W\//, '') === etag);
    res.writeHead(matched ? 304 : 200, {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff', ETag: etag,
      ...(manifest && !matched ? { 'Content-Length': data.length } : {}),
    });
    res.end(req.method === 'HEAD' || matched ? undefined : data);
  } catch {
    res.writeHead(503, manifest ? {} : { 'Cache-Control': 'no-store' });
    res.end();
  }
}
