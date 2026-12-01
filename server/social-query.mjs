import { problem } from './domain-common.mjs';

// Use the same unordered pair expression as the database's uniqueness index.
export const pairMatch =
  'min(requester,recipient)=min($owner,$peer) AND max(requester,recipient)=max($owner,$peer)';

export const displayName = `coalesce(CASE WHEN json_type(ps.avatar,'$.nickname')='text'
  THEN nullif(trim(json_extract(ps.avatar,'$.nickname')),'') END,p.name)`;

export function parseCursor(cursor, scope, label = '好友列表') {
  if (cursor == null) return null;
  if (typeof cursor === 'string' && cursor.length <= 1024 && /^[A-Za-z0-9_-]+$/.test(cursor)) {
    try {
      const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
      if (
        Array.isArray(decoded) &&
        decoded.length === 3 &&
        decoded[0] === scope &&
        typeof decoded[1] === 'string' &&
        decoded[1].length > 0 &&
        decoded[1].length <= 80 &&
        typeof decoded[2] === 'string' &&
        decoded[2].length > 0 &&
        decoded[2].length <= 160
      )
        return decoded.slice(1);
    } catch {
      /* Report malformed cursors in the same way as mismatched scopes. */
    }
  }
  problem(400, label + '页码无效。');
}
