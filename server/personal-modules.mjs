import { focusAction } from './focus.mjs';
import { createHash } from 'node:crypto';
import { adjacentDay, date, id, localDay, now, problem, zoneOf } from './domain-common.mjs';

export function personalSummary(db, owner, zone, stamp = Date.now()) {
  const today = localDay(stamp, zone);
  const last = db.prepare(`SELECT local_date,streak FROM personal_checkins
    WHERE owner_id=? AND local_date BETWEEN ? AND ? ORDER BY local_date DESC LIMIT 1`)
    .get(owner, adjacentDay(today, -1), today);
  return { today, checkedIn: last?.local_date === today, streak: last?.streak ?? 0 };
}

function checkIn(db, owner, day, stamp) {
  const zone = zoneOf(db, owner);
  const { today, checkedIn, streak } = personalSummary(db, owner, zone, stamp);
  if (day !== today) problem(409, '档案日期已更新，请核对今天的打卡。');
  const personal = { today, checkedIn: true, streak: checkedIn ? streak : streak + 1 };
  if (checkedIn) return { created: 0, personal };
  const insert = db.prepare('INSERT INTO personal_checkins VALUES(?,?,?,?,?)');
  insert.run(owner, day, zone, stamp, personal.streak);
  // A change of timezone can fill yesterday after today has already been stamped.
  const extend = db.prepare('UPDATE personal_checkins SET streak=? WHERE owner_id=? AND local_date=?');
  let length = personal.streak;
  let next = adjacentDay(day, 1);
  while (extend.run(++length, owner, next).changes) next = adjacentDay(next, 1);
  return { created: 1, personal };
}

function label(value, max, name) {
  if (typeof value !== 'string' || value.length > max || !value.trim() || /[\r\n\0]/.test(value))
    problem(400, name + '格式无效。');
  return value.trim();
}

function documents(body) {
  if (!Array.isArray(body?.documents) || !body.documents.length || body.documents.length > 50)
    problem(400, '每次请选择 1 至 50 份资料。');
  let bytes = 0;
  return body.documents.map((doc) => {
    if (!doc || typeof doc.text !== 'string' || !doc.text.trim() || doc.text.includes('\0'))
      problem(400, '资料正文须为非空文本。');
    const size = Buffer.byteLength(doc.text);
    bytes += size;
    if (size > 65536 || bytes > 524288) problem(400, '每份资料最多 64 KiB，每批最多 512 KiB。');
    const canonical = doc.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').normalize('NFC').trim();
    const firstLine = canonical.split('\n', 1)[0].replace(/^#{1,6}\s+/, '').slice(0, 120).trim();
    return {
      title: label(doc.title ?? (firstLine || '未命名资料'), 160, '标题'),
      source: label(doc.source ?? '手动粘贴', 240, '来源'),
      text: doc.text,
      date: date(doc.date),
      hash: createHash('sha256').update(canonical).digest('hex'),
    };
  });
}

export function previewKnowledge(db, owner, body) {
  const seen = new Set();
  const existing = db.prepare('SELECT id FROM knowledge_documents WHERE owner_id=? AND content_hash=?');
  return {
    documents: documents(body).map((doc) => {
      const duplicate = seen.has(doc.hash) || Boolean(existing.get(owner, doc.hash));
      seen.add(doc.hash);
      return { title: doc.title, source: doc.source, date: doc.date, excerpt: doc.text.slice(0, 160), duplicate };
    }),
  };
}

function importKnowledge(db, owner, body, stamp) {
  const list = documents(body);
  const today = localDay(stamp, zoneOf(db, owner));
  const insert = db.prepare(`INSERT INTO knowledge_documents
    (owner_id,id,title,source,text,local_date,imported_at,content_hash) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(owner_id,content_hash) DO NOTHING`);
  let created = 0;
  for (const doc of list) {
    created += insert.run(owner, id(), doc.title, doc.source, doc.text, doc.date || today, stamp, doc.hash).changes;
  }
  return { created, skipped: list.length - created };
}

export function personalAction(db, owner, action, body, stamp = now()) {
  if (action === 'focus.start' || action === 'focus.stop') return focusAction(db, owner, action, body, Date.parse(stamp));
  if (action === 'checkin') return checkIn(db, owner, body.day, stamp);
  if (action === 'import') return importKnowledge(db, owner, body, stamp);
  if (action === 'delete') {
    const row = db.prepare('DELETE FROM knowledge_documents WHERE owner_id=? AND id=?').run(owner, label(body.id, 100, '编号'));
    if (!row.changes) problem(404, '资料不存在。');
    return { deleted: 1 };
  }
  problem(404, '操作不存在。');
}

export function knowledgePage(db, owner, cursor) {
  let after;
  if (cursor != null) {
    try {
      if (typeof cursor !== 'string' || cursor.length > 180 || !/^[a-zA-Z0-9_-]+$/.test(cursor)) throw Error();
      after = JSON.parse(Buffer.from(cursor, 'base64url').toString());
      if (!Array.isArray(after) || after.length !== 2 || typeof after[0] !== 'string' ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(after[0]) ||
        !Number.isFinite(Date.parse(after[0])) || typeof after[1] !== 'string' ||
        !/^[\da-f-]{36}$/.test(after[1])) throw Error();
    } catch {
      problem(400, '资料页码无效。');
    }
  }
  const rows = db.prepare(`SELECT id,title,source,local_date AS date,imported_at AS importedAt FROM knowledge_documents
    WHERE owner_id=? ${after ? 'AND (imported_at,id)<(?,?)' : ''} ORDER BY imported_at DESC,id DESC LIMIT 21`)
    .all(owner, ...(after || []));
  const more = rows.length > 20;
  if (more) rows.pop();
  const last = rows.at(-1);
  return { records: rows, nextCursor: more ? Buffer.from(JSON.stringify([last.importedAt,last.id])).toString('base64url') : null };
}

export function knowledgeDocument(db, owner, documentId) {
  const doc = db.prepare(`SELECT id,title,source,text,local_date AS date,imported_at AS importedAt
    FROM knowledge_documents WHERE owner_id=? AND id=?`).get(owner, label(documentId, 100, '编号'));
  if (!doc) problem(404, '资料不存在。');
  return doc;
}
