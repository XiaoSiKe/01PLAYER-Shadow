import { randomUUID } from 'node:crypto';
import { problem } from './domain-common.mjs';

const selectTurn = `SELECT seq,conversation_id AS conversationId,request_key AS requestKey,
  prompt,answer,attachments,mode,created_at AS createdAt FROM shadow_turns WHERE owner_id=?`;
const decode = row => ({ ...row, attachments: JSON.parse(row.attachments) });

function checkedId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) problem(400, '对话编号无效。');
  return id;
}

function pageEnd(before) {
  const cursor = before == null ? Number.MAX_SAFE_INTEGER : Number(before);
  if (!Number.isSafeInteger(cursor) || cursor < 1) problem(400, '对话页码无效。');
  return cursor;
}

export function shadowConversations(db, owner, before = null, query = '') {
  const text = (query || '').trim();
  if (text.length > 200) problem(400, '搜索内容最多 200 字。');
  const pinnedCursor = typeof before === 'string' && before.startsWith('p');
  const rank = before == null ? 2 : Number(pinnedCursor);
  const cursor = pageEnd(pinnedCursor ? before.slice(1) : before);
  const search = text ? ` AND EXISTS (SELECT 1 FROM shadow_turns t WHERE t.owner_id=c.owner_id
    AND t.conversation_id=c.id AND (instr(lower(t.prompt),lower(?)) OR instr(lower(t.answer),lower(?))))` : '';
  const conversations = db.prepare(`SELECT c.id,substr(trim(f.prompt),1,60) AS title,c.pinned,
    c.last_seq AS lastSeq,l.created_at AS updatedAt FROM shadow_conversations c
    JOIN shadow_turns f ON f.owner_id=c.owner_id AND f.seq=c.first_seq
    JOIN shadow_turns l ON l.owner_id=c.owner_id AND l.seq=c.last_seq
    WHERE c.owner_id=? AND (c.pinned < ? OR (c.pinned=? AND c.last_seq<?))` + search +
    ' ORDER BY c.pinned DESC,c.last_seq DESC LIMIT 21').all(owner, rank, rank, cursor, ...(text ? [text, text] : []));
  const more = conversations.length > 20;
  if (more) conversations.pop();
  const last = conversations.at(-1);
  return { conversations, before: more ? (last.pinned ? 'p' + last.lastSeq : last.lastSeq) : null };
}

export function manageConversations(db, owner, { ids, action }) {
  if (!['pin','unpin','delete'].includes(action) || !Array.isArray(ids) || !ids.length || ids.length > 100)
    problem(400, '请选择 1 至 100 段对话及操作。');
  const uniqueIds = [...new Set(ids.map(checkedId))];
  const selected = JSON.stringify(uniqueIds);
  const selection = 'owner_id=? AND id IN (SELECT value FROM json_each(?))';
  const count = db.prepare('SELECT count(*) AS n FROM shadow_conversations WHERE ' + selection).get(owner, selected).n;
  if (count !== uniqueIds.length) problem(404, '部分对话已不可用，请刷新。');
  if (action === 'delete') {
    db.prepare('INSERT INTO shadow_deleted_conversations(owner_id,id,last_seq) SELECT owner_id,id,last_seq FROM shadow_conversations WHERE ' +
      selection).run(owner, selected);
    db.prepare('DELETE FROM shadow_conversations WHERE ' + selection).run(owner, selected);
  } else db.prepare('UPDATE shadow_conversations SET pinned=? WHERE ' + selection).run(Number(action === 'pin'), owner, selected);
  return { ok: true, count };
}

export function shadowHistory(db, owner, before = null, id = null) {
  const cursor = pageEnd(before);
  if (id != null && !db.prepare('SELECT 1 FROM shadow_conversations WHERE owner_id=? AND id=?').get(owner, checkedId(id)))
    problem(404, '对话不存在。');
  const rows = db.prepare(selectTurn + (id != null ? ' AND conversation_id=?' : '') +
    ' AND seq<? ORDER BY seq DESC LIMIT 21').all(owner, ...(id != null ? [id] : []), cursor);
  const more = rows.length > 20;
  if (more) rows.pop();
  const turns = rows.reverse().map(decode);
  return { turns, before: more ? turns[0].seq : null };
}

export function shadowExcerpt(db, owner, seq, id = null) {
  const row = db.prepare('SELECT prompt AS title,answer AS text FROM shadow_turns WHERE owner_id=? AND seq=?' +
    (id != null ? ' AND conversation_id=?' : '')).get(owner, Number(seq), ...(id != null ? [checkedId(id)] : []));
  if (!row) problem(404, '对话不存在。');
  return row;
}

export function turnByRequest(db, owner, reqKey) {
  const row = db.prepare(selectTurn + ' AND request_key=?').get(owner, reqKey);
  if (!row) problem(410, '这段对话已删除。');
  return decode(row);
}

export function sendConversation(db, owner, { conversationId, after }) {
  if (!Number.isSafeInteger(after) || after < 0) problem(400, '对话进度无效。');
  if (conversationId !== undefined) return checkedId(conversationId);
  // Before threading, clients used the last account-wide seq as their cursor.
  if (!after) return randomUUID();
  const row = db.prepare('SELECT conversation_id FROM shadow_turns WHERE owner_id=? AND seq=?').get(owner, after);
  if (!row) problem(409, '对话记录已更改，请同步后继续。');
  return row.conversation_id;
}

function lastAllocatedSeq(db, owner) {
  return db.prepare(`SELECT max(coalesce((SELECT max(seq) FROM shadow_turns WHERE owner_id=?),0),
    coalesce((SELECT max(last_seq) FROM shadow_deleted_conversations WHERE owner_id=?),0)) AS latest`).get(owner, owner).latest;
}

export function checkConversationHead(db, owner, id, after, legacy) {
  const row = db.prepare('SELECT owner_id,last_seq FROM shadow_conversations WHERE id=?').get(id);
  if (!row && db.prepare('SELECT 1 FROM shadow_deleted_conversations WHERE owner_id=? AND id=?').get(owner,id))
    problem(410, '这段对话已删除。');
  if ((row && row.owner_id !== owner) || (!row && after > 0)) problem(404, '对话不存在。');
  const latestVisible = legacy && db.prepare('SELECT coalesce(max(seq),0) AS seq FROM shadow_turns WHERE owner_id=?').get(owner).seq;
  if ((row?.last_seq ?? 0) !== after || (legacy && latestVisible !== after))
    problem(409, '这段对话已更新，请同步后继续。');
}

export function saveConversationTurn(db, owner, id, reqKey, { after, mode }, prompt, answer, attachments) {
  // Called inside the same writer transaction as the task and command receipt.
  const seq = lastAllocatedSeq(db, owner) + 1;
  if (after === 0) {
    db.prepare('INSERT INTO shadow_conversations(id,owner_id,first_seq,last_seq) VALUES(?,?,?,?)').run(id, owner, seq, seq);
  } else {
    db.prepare('UPDATE shadow_conversations SET last_seq=? WHERE owner_id=? AND id=?').run(seq, owner, id);
  }
  db.prepare(`INSERT INTO shadow_turns(owner_id,seq,request_key,prompt,answer,attachments,mode,created_at,conversation_id)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(owner, seq, reqKey, prompt, answer, JSON.stringify(attachments), mode, new Date().toISOString(), id);
  return seq;
}
