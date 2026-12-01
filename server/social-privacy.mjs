import { createHmac, timingSafeEqual } from 'node:crypto';
import { problem } from './domain-common.mjs';

export function socialSiteSettings(db) {
  const row = db.prepare('SELECT allow_square_requests,revision FROM social_site_settings WHERE singleton=1').get();
  return { allowSquareRequests: !!row.allow_square_requests, revision: row.revision };
}

export function saveSocialSiteSettings(db, body) {
  if (typeof body.allowSquareRequests !== 'boolean' || !Number.isSafeInteger(body.revision))
    problem(400, '请检查广场加好友设置。');
  const result = db.prepare('UPDATE social_site_settings SET allow_square_requests=?,revision=revision+1 WHERE singleton=1 AND revision=?')
    .run(Number(body.allowSquareRequests), body.revision);
  if (!result.changes) problem(409, '全站设置已更新，请重新载入。');
  return socialSiteSettings(db);
}

// A search result can authorize a direct invitation. A copied profile link carries no such grant.
const keys = new WeakMap();
function signature(db, viewer, player, expires) {
  if (!keys.has(db)) keys.set(db, db.prepare('SELECT search_key FROM social_site_settings WHERE singleton=1').get().search_key);
  return createHmac('sha256', keys.get(db)).update(JSON.stringify(['friend-search', viewer, player, expires])).digest('hex');
}
export function friendSearchProof(db, viewer, player) {
  const expires = Date.now() + 30 * 60_000;
  return expires + '.' + signature(db, viewer, player, expires);
}
export function validFriendSearch(db, viewer, player, proof) {
  if (typeof proof !== 'string' || !/^\d{13}\.[0-9a-f]{64}$/.test(proof)) return false;
  const [stamp, mac] = proof.split('.');
  const expires = Number(stamp);
  return expires > Date.now() && timingSafeEqual(Buffer.from(mac, 'hex'), Buffer.from(signature(db, viewer, player, expires), 'hex'));
}
