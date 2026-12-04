import assert from 'node:assert/strict';
import test from 'node:test';
import { command, ensurePlayer, openStore } from '../server/db.mjs';
import { personalAction, personalSummary, knowledgePage, previewKnowledge } from '../server/personal-modules.mjs';

function fixture(t, zone = 'UTC') {
  const db = openStore(':memory:');
  t.after(() => db.close());
  ensurePlayer(db, 'a', { timezone: zone });
  ensurePlayer(db, 'b', { timezone: zone });
  return db;
}

test('每日打卡按档案时区，跨午夜和重试保留唯一记录，回填前一天后连续天数一致', (t) => {
  const db = fixture(t, 'Pacific/Honolulu');
  const act = (day, stamp, key = day) => command(db, 'a', key, { day },
    () => personalAction(db, 'a', 'checkin', { day }, stamp));
  const morning = '2026-11-21T08:00:00Z';
  assert.equal(personalSummary(db, 'a', 'Pacific/Honolulu', morning).today, '2026-11-20');
  const personal = { today: '2026-11-20', checkedIn: true, streak: 1 };
  assert.deepEqual(act('2026-11-20', morning), { created: 1, personal });
  assert.equal(act('2026-11-20', morning).replayed, true);
  assert.deepEqual(act('2026-11-20', morning, 'other-device'), { created: 0, personal });
  assert.throws(() => act('2026-11-21', morning), (e) => e.status === 409);
  const on22 = '2026-11-22T19:00:00Z';
  assert.equal(act('2026-11-22', on22).created, 1);
  assert.equal(personalSummary(db, 'a', 'Pacific/Honolulu', on22).streak, 1);
  act('2026-11-21', '2026-11-21T19:00:00Z');
  assert.deepEqual(personalSummary(db, 'a', 'Pacific/Honolulu', on22),
    { today: '2026-11-22', checkedIn: true, streak: 3 });
  assert.equal(personalSummary(db, 'a', 'Pacific/Honolulu', '2026-11-23T19:00:00Z').streak, 3);
  assert.equal(personalSummary(db, 'a', 'Pacific/Honolulu', '2026-11-24T19:00:00Z').streak, 0);
  assert.equal(personalSummary(db, 'b', 'Pacific/Honolulu', on22).streak, 0);
});

test('文本导入保留原文，独立摘要判重，批量失败全回滚且分页稳定不跨账号', (t) => {
  const db = fixture(t);
  const stamp = '2026-11-22T12:00:00Z';
  const docs = Array.from({ length: 41 }, (_,i) => ({ title: '资料 ' + i, text: '内容 ' + i }));
  const act = (owner, documents, key) => command(db, owner, key, { documents },
    () => personalAction(db, owner, 'import', { documents }, stamp));
  assert.equal(act('a', docs, 'batch').created, 41);
  assert.equal(act('a', docs, 'batch').replayed, true);
  assert.equal(act('b', [{ text: '只有 B 看得到' }], 'other').created, 1);
  const original = { source: '日记.md', title: '原文', text: '\uFEFF# 咖啡\r\ncafe\u0301  ' };
  const same = { text: '# 咖啡\ncafé' };
  assert.deepEqual(previewKnowledge(db, 'a', { documents: [original, same] }).documents.map(r => r.duplicate), [false, true]);
  assert.deepEqual(act('a', [original, same], 'canonical'), { created: 1, skipped: 1 });
  assert.equal(db.prepare('SELECT text FROM knowledge_documents WHERE owner_id=? AND title=?').get('a','原文').text, original.text);
  assert.deepEqual(act('a', [same], 'retry-outside-command'), { created: 0, skipped: 1 });
  assert.throws(() => act('a', [{text:'须回滚'}, {text:'过'.repeat(24000)}], 'bad'), (e) => e.status === 400);
  const p1 = knowledgePage(db,'a');
  const p2 = knowledgePage(db,'a',p1.nextCursor);
  const p3 = knowledgePage(db,'a',p2.nextCursor);
  assert.deepEqual([p1.records.length,p2.records.length,p3.records.length,p3.nextCursor], [20,20,2,null]);
  assert.equal(new Set([...p1.records,...p2.records,...p3.records].map(r => r.id)).size, 42);
  assert.ok(p1.records.every(r => !('text' in r)));
  assert.deepEqual(knowledgePage(db,'b').records.map(r => r.title), ['只有 B 看得到']);
  assert.throws(() => knowledgePage(db,'a','bad'), (e) => e.status === 400);
});
