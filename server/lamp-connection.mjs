export const lampOnlineMs = 10_000;
const iso = ms => new Date(ms).toISOString();

export function lampPaired(db, owner, deviceId) {
  return !!db.prepare('SELECT 1 FROM lamp_links WHERE owner_id=? AND device_id=? AND token_hash IS NOT NULL').get(owner, deviceId);
}

export function lampOnline(db, owner, deviceId, now = Date.now(), atDue = now) {
  return !!db.prepare(`SELECT 1 FROM lamp_links WHERE owner_id=? AND device_id=? AND session_hash IS NOT NULL
    AND connected_at<=? AND last_seen_at>? AND last_seen_at<=?`)
    .get(owner, deviceId, iso(atDue), iso(now-lampOnlineMs), iso(now));
}

export function lampLinkState(db, owner, deviceId, now) {
  const row = db.prepare('SELECT last_seen_at FROM lamp_links WHERE owner_id=? AND device_id=? AND token_hash IS NOT NULL').get(owner,deviceId);
  return { paired: !!row, online: !!row && lampOnline(db,owner,deviceId,now), lastSeenAt: row?.last_seen_at ?? null };
}

export function markLampStop(db, owner, deviceId, now, ambientOnly = false) {
  // Save the cutoff in the stopping transaction. A delayed report describes a prior actuation only.
  db.prepare(`UPDATE lamp_link_deliveries SET interrupted_at=? WHERE owner_id=? AND device_id=? AND interrupted_at IS NULL
    AND checked_at IS NOT NULL AND command_id IN (SELECT id FROM lamp_commands
      WHERE device_id=? AND status='delivered' AND (?=0 OR basis_kind='ambient'))`)
    .run(iso(now),owner,deviceId,deviceId,+ambientOnly);
}
