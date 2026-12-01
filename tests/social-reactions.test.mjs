import assert from 'node:assert/strict';
import test from 'node:test';
import { ensurePlayer, openStore } from '../server/db.mjs';
import { domainAction } from '../server/domains.mjs';
import { socialProfile, squarePage } from '../server/domain-social.mjs';
import { postComments } from '../server/social-reactions.mjs';

test('圈内、广场和主页复用互动计数；撤回动态与删除账号会清理互动', t => {
  const db = openStore(':memory:');
  t.after(() => db.close());
  for (const name of ['春', '夏', '秋']) ensurePlayer(db, name);
  const act = (owner, action, body) => domainAction(db, owner, action, body);
  const relation = act('春', 'relationship.request', { playerId: '夏' });
  act('夏', 'relationship.respond', { id: relation.id, accept: true });
  const { id: privatePost } = act('春', 'square.publish', { text: '早晨操场的树变黄了。', audience: 'friends' });
  const { id: publicPost } = act('春', 'square.publish', { text: '图书馆多了一排靠窗的座位。' });
  for (const id of [privatePost, publicPost]) {
    const viewer = id === privatePost ? '夏' : '秋';
    for (const liked of [true, true, false, false, true]) {
      const result = act(viewer, 'square.like', { id, liked });
      assert.equal(result.likeCount, Number(liked));
      assert.equal(result.liked, liked);
    }
    assert.throws(() => act(viewer, 'square.like', { id, liked: 'true' }), { status: 400 });
    for (const text of ['', '   ', '过长'.repeat(151), 42, 'a\0b'])
      assert.throws(() => act(viewer, 'square.comment', { id, text }), { status: 400 });
    const { comment } = act(viewer, 'square.comment', { id, text: '  我今天也看见了。 ' });
    assert.equal(comment.text, '我今天也看见了。');
    assert.equal(comment.authorId, viewer);
    assert.equal(comment.mine, true);
    assert.deepEqual(postComments(db, '春', id).rows, [{ ...comment, mine: false }]);
    const row = squarePage(db, viewer, null, id === privatePost ? 'friends' : 'square').rows[0];
    assert.equal(row.liked, true);
    assert.equal(row.likeCount, 1);
    assert.equal(row.commentCount, 1);
    assert.deepEqual(socialProfile(db, viewer, '春').rows.find(p => p.id === id), row);
    assert.equal(socialProfile(db, '春', '春').rows.find(p => p.id === id).liked, false);
  }
  assert.throws(() => postComments(db, '秋', privatePost), { status: 404 });
  act('春', 'relationship.remove', { id: relation.id });
  assert.throws(() => postComments(db, '夏', privatePost), { status: 404 });
  assert.throws(() => act('夏', 'square.comment', { id: privatePost, text: '晚霞' }), { status: 404 });
  assert.throws(() => act('夏', 'square.like', { id: privatePost, liked: false }), { status: 404 });
  act('春', 'square.withdraw', { id: privatePost });
  for (const table of ['square_likes', 'square_comments'])
    assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table + ' WHERE post_id=?').get(privatePost).n, 0);
  db.prepare('DELETE FROM players WHERE id=?').run('秋');
  const [publicRow] = squarePage(db, '春').rows;
  assert.equal(publicRow.likeCount, 0);
  assert.equal(publicRow.commentCount, 0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('评论分页同一时间也不重复，不接受别的动态或账号的游标', t => {
  const db = openStore(':memory:');
  t.after(() => db.close());
  for (const owner of ['a', 'b']) ensurePlayer(db, owner);
  const publish = text => domainAction(db, 'a', 'square.publish', { text }).id;
  const first = publish('今天和同学去了图书馆。');
  const second = publish('下午一起跑步。');
  const put = db.prepare("INSERT INTO square_comments(id,post_id,owner_id,body,created_at) VALUES(?,?,'b','读书笔记',?)");
  for (let i = 0; i < 26; i++) put.run('c' + String(i).padStart(2, '0'), first, '2026-11-23');
  const page = postComments(db, 'a', first);
  assert.equal(page.rows.length, 20);
  assert.equal(page.commentCount, 26);
  assert.throws(() => postComments(db, 'a', second, page.nextCursor), { status: 400 });
  assert.throws(() => postComments(db, 'b', first, page.nextCursor), { status: 400 });
  db.prepare("DELETE FROM square_comments WHERE id='c18'").run();
  put.run('new', first, '2026-11-24');
  const older = postComments(db, 'a', first, page.nextCursor);
  assert.equal(older.nextCursor, null);
  assert.deepEqual(older.rows.map(r => r.id), ['c20','c21','c22','c23','c24','c25']);
});
