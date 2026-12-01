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

export function shadowConversations(db, owner, before = null) {
  const conversations = db.prepare(`SELECT c.id,substr(trim(f.prompt),1,60) AS title,
    c.last_seq AS lastSeq,l.created_at AS updatedAt FROM shadow_conversations c
    JOIN shadow_turns f ON f.owner_id=c.owner_id AND f.seq=c.first_seq
    JOIN shadow_turns l ON l.owner_id=c.owner_id AND l.seq=c.last_seq
    WHERE c.owner_id=? AND c.last_seq<? ORDER BY c.last_seq DESC LIMIT 21`).all(owner, pageEnd(before));
  const more = conversations.length > 20;
  if (more) conversations.pop();
  return { conversations, before: more ? conversations.at(-1).lastSeq : null };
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
  return decode(db.prepare(selectTurn + ' AND request_key=?').get(owner, reqKey));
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

function latestSeq(db, owner) {
  return db.prepare('SELECT coalesce(max(seq),0) AS latest FROM shadow_turns WHERE owner_id=?').get(owner).latest;
}

export function checkConversationHead(db, owner, id, after, legacy) {
  const row = db.prepare('SELECT owner_id,last_seq FROM shadow_conversations WHERE id=?').get(id);
  if ((row && row.owner_id !== owner) || (!row && after > 0)) problem(404, '对话不存在。');
  if ((row?.last_seq ?? 0) !== after || (legacy && latestSeq(db, owner) !== after))
    problem(409, '这段对话已更新，请同步后继续。');
}

export function saveConversationTurn(db, owner, id, reqKey, { after, mode }, prompt, answer, attachments) {
  // Called inside the same writer transaction as the task and command receipt.
  const seq = latestSeq(db, owner) + 1;
  if (after === 0) {
    db.prepare('INSERT INTO shadow_conversations(id,owner_id,first_seq,last_seq) VALUES(?,?,?,?)').run(id, owner, seq, seq);
  } else {
    db.prepare('UPDATE shadow_conversations SET last_seq=? WHERE owner_id=? AND id=?').run(seq, owner, id);
  }
  db.prepare(`INSERT INTO shadow_turns(owner_id,seq,request_key,prompt,answer,attachments,mode,created_at,conversation_id)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(owner, seq, reqKey, prompt, answer, JSON.stringify(attachments), mode, new Date().toISOString(), id);
  return seq;
}
