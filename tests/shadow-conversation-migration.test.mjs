import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openStore } from '../server/db.mjs';
import { shadowConversations, shadowExcerpt, shadowHistory } from '../server/shadow-conversations.mjs';

test('旧版无分组的消息按原问答恢复为可独立续聊的历史，重启后编号、附件和账号保持一致', t => {
  const folder = mkdtempSync(join(tmpdir(), 'shadow-old-chats-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'player.sqlite');
  const old = new DatabaseSync(file);
  const stamp = '2026-11-23T09:00:00.000Z';
  try {
    const migrations = new URL('../server/migrations/', import.meta.url);
    old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at TEXT NOT NULL) STRICT');
    for (const name of readdirSync(migrations).filter(name => parseInt(name, 10) <= 20).sort()) {
      old.exec(readFileSync(new URL(name, migrations), 'utf8'));
      old.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(parseInt(name, 10), name, stamp);
    }
    old.exec("INSERT INTO players VALUES ('owner-a','甲','UTC'),('owner-b','乙','UTC')");
    const insert = old.prepare('INSERT INTO shadow_turns VALUES(?,?,?,?,?,?,?,?)');
    insert.run('owner-a', 1, 'old-key', '第一次输入', '第一份答复', '{"sources":[]}', 'local', stamp);
    insert.run('owner-a', 2, 'old-key-2', '第二次输入', '第二份答复', JSON.stringify({
      task: { id: 'task-2' }, sources: [{ kind: 'turn', id: '1', title: '第一次输入' }],
    }), 'model', stamp);
    insert.run('owner-b', 1, 'old-key', '另一位玩家', '私人答复', '{}', 'local', stamp);
  } finally { old.close(); }

  function inspect() {
    const db = openStore(file);
    try {
      const list = shadowConversations(db, 'owner-a').conversations;
      assert.deepEqual(list.map(({ title, lastSeq }) => [title, lastSeq]), [['第二次输入', 2], ['第一次输入', 1]]);
      const first = list[1].id, second = list[0].id;
      assert.notEqual(first, second);
      const turns = shadowHistory(db, 'owner-a', null, second).turns;
      assert.deepEqual(turns.map(({ seq, requestKey, prompt, answer, attachments }) =>
        [seq, requestKey, prompt, answer, attachments]), [[2, 'old-key-2', '第二次输入', '第二份答复', {
        task: { id: 'task-2' }, sources: [{ kind: 'turn', id: '1', title: '第一次输入', conversationId: first }],
      }]]);
      const [source] = turns[0].attachments.sources;
      assert.equal(shadowExcerpt(db, 'owner-a', source.id, source.conversationId).text, '第一份答复');
      assert.throws(() => shadowExcerpt(db, 'owner-b', source.id, source.conversationId), { status: 404 });
      const other = shadowConversations(db, 'owner-b').conversations;
      assert.deepEqual(other.map(chat => chat.title), ['另一位玩家']);
      assert.notEqual(other[0].id, first);
      assert.throws(() => shadowHistory(db, 'owner-b', null, first), { status: 404 });
      return list;
    } finally { db.close(); }
  }
  assert.deepEqual(inspect(), inspect());
});
