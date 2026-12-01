import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { command, ensurePlayer, openStore } from '../server/db.mjs';
import { domainAction } from '../server/domains.mjs';
import { createPlayerPresence, friendDirectory, searchPlayers, socialProfile, socialView, squarePage } from '../server/domain-social.mjs';
import { createSuite } from '../server/api.mjs';

const errorStatus = (status) => (error) => error.status === status;
const when = '2026-11-22T08:00:00.000Z';
function seedDirectory(db, owner, count) {
  const addPlayer = db.prepare("INSERT INTO players VALUES(?,?,'Asia/Shanghai')");
  const addRelation = db.prepare("INSERT INTO relationships VALUES(?,?,?,'friend','accepted',?)");
  const addItem = db.prepare(
    "INSERT INTO shared_items(id,requester,recipient,friendship_id,kind,title,status,created_at,updated_at) VALUES(?,?,?,?,?,?,'accepted',?,?)",
  );
  db.exec('BEGIN');
  try {
    for (let i = 0; i < count; i++) {
      const key = String(i).padStart(3, '0'),
        peer = 'peer-' + key;
      addPlayer.run(peer, '联系人' + key);
      const [sender, receiver] = i % 2 ? [peer, owner] : [owner, peer];
      addRelation.run('f-' + key, sender, receiver, when);
      for (const kind of ['goal', 'anniversary'])
        addItem.run(kind + '-' + key, receiver, sender, 'f-' + key, kind, '事项' + key, when, when);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

test('联系人和事项超过60条仍能逐页访问，同一时刻的记录有稳定顺序', (t) => {
  const db = openStore(':memory:');
  t.after(() => db.close());
  ensurePlayer(db, 'owner');
  ensurePlayer(db, 'other');
  seedDirectory(db, 'owner', 143);
  const expected = [
    ['relationships', 'relationships', null],
    ['sharedGoals', 'shared_items', 'goal'],
    ['shares', 'shared_items', 'other'],
  ];
  for (const [section, table, kind] of expected) {
    const known = socialView(db, 'owner', table, true, kind);
    const first = friendDirectory(db, 'owner', { section });
    assert.deepEqual(first.rows, known.slice(0, 60));
    assert.deepEqual(first.rows, socialView(db, 'owner', table, false, kind));
    const second = friendDirectory(db, 'owner', { section, cursor: first.nextCursor });
    const third = friendDirectory(db, 'owner', { section, cursor: second.nextCursor });
    assert.deepEqual([first.rows.length, second.rows.length, third.rows.length], [60, 60, 23]);
    assert.equal(third.nextCursor, null);
    assert.deepEqual([...first.rows, ...second.rows, ...third.rows], known);
    assert.deepEqual(friendDirectory(db, 'other', { section }), { rows: [], nextCursor: null });
    assert.throws(
      () => friendDirectory(db, 'other', { section, cursor: first.nextCursor }),
      errorStatus(400),
    );
    const different = section === 'shares' ? 'relationships' : 'shares';
    assert.throws(
      () => friendDirectory(db, 'owner', { section: different, cursor: first.nextCursor }),
      errorStatus(400),
    );
  }
  for (const [section] of expected) {
    const early = friendDirectory(db, 'owner', {
      section,
      playerId: 'peer-140',
      status: 'accepted',
    });
    assert.equal(early.rows.length, 1);
    assert.equal(early.rows[0].playerId, 'peer-140');
    assert.deepEqual(friendDirectory(db, 'owner', { section, playerId: 'missing' }), {
      rows: [],
      nextCursor: null,
    });
    const filtered = friendDirectory(db, 'owner', { section, status: 'accepted' });
    assert.throws(
      () =>
        friendDirectory(db, 'owner', { section, status: 'pending', cursor: filtered.nextCursor }),
      errorStatus(400),
    );
    assert.throws(
      () =>
        friendDirectory(db, 'owner', {
          section,
          status: 'accepted',
          playerId: 'peer-140',
          cursor: filtered.nextCursor,
        }),
      errorStatus(400),
    );
  }
  const earlier = db.prepare(
    "INSERT INTO shared_items(id,requester,recipient,friendship_id,kind,title,status,created_at,updated_at) VALUES(?,'peer-140','owner','f-140','goal','早期约定','pending','2020','2020')",
  );
  for (let i = 0; i < 73; i++) earlier.run('prior-' + String(i).padStart(3, '0'));
  const filter = { section: 'sharedGoals', playerId: 'peer-140', status: 'pending' };
  const earlyFirst = friendDirectory(db, 'owner', filter);
  const earlyLast = friendDirectory(db, 'owner', { ...filter, cursor: earlyFirst.nextCursor });
  assert.equal(earlyFirst.rows.length, 60);
  assert.equal(earlyLast.rows.length, 13);
  assert.equal(earlyLast.nextCursor, null);
  assert.ok(
    [...earlyFirst.rows, ...earlyLast.rows].every(
      (row) =>
        row.direction === 'incoming' && row.status === 'pending' && row.playerId === 'peer-140',
    ),
  );
  assert.throws(
    () =>
      friendDirectory(db, 'owner', {
        ...filter,
        playerId: 'peer-141',
        cursor: earlyFirst.nextCursor,
      }),
    errorStatus(400),
  );
  assert.deepEqual(friendDirectory(db, 'other', { ...filter }), { rows: [], nextCursor: null });
  assert.throws(() => friendDirectory(db, 'owner', { status: 'archived' }), errorStatus(400));
  // Removing a row before the cursor and adding a newer invitation leaves
  // the next pre-existing contact at exactly the same key.
  const first = friendDirectory(db, 'owner');
  domainAction(db, 'owner', 'relationship.remove', { id: 'f-001' });
  domainAction(db, 'owner', 'relationship.request', { playerId: 'other' });
  const next = friendDirectory(db, 'owner', { cursor: first.nextCursor });
  assert.equal(next.rows[0].id, 'f-060');
  assert.ok(next.rows.every((row) => row.playerId !== 'other'));
  assert.throws(() => friendDirectory(db, 'owner', { section: 'unknown' }), errorStatus(400));
  for (const cursor of ['', 'invalid', 'a'.repeat(1025)])
    assert.throws(() => friendDirectory(db, 'owner', { cursor }), errorStatus(400));
});

test('解除好友后重新邀请：旧请求重放不复活共享，不能接受旧关系或读取私人生活', (t) => {
  const db = openStore(':memory:');
  t.after(() => db.close());
  for (const id of ['a', 'b', 'c']) ensurePlayer(db, id);
  const act = (who, op, body, key = randomUUID()) =>
    command(db, who, key, { op, body }, () => domainAction(db, who, op, body));
  const invite = act('a', 'relationship.request', { playerId: 'b' }, 'first');
  assert.equal(act('b', 'relationship.request', { playerId: 'a' }).id, invite.id);
  assert.equal(friendDirectory(db, 'b').rows[0].direction, 'incoming');
  assert.throws(
    () => act('c', 'relationship.respond', { id: invite.id, accept: true }),
    errorStatus(404),
  );
  act('b', 'relationship.respond', { id: invite.id, accept: false });
  assert.deepEqual(friendDirectory(db, 'a').rows, []);
  const accepted = act('b', 'relationship.request', { playerId: 'a' });
  act('a', 'relationship.respond', { id: accepted.id, accept: true });
  const partner = act('a', 'relationship.request', { playerId: 'b', kind: 'partner' });
  act('b', 'relationship.respond', { id: partner.id, accept: true });
  const goal = act('b', 'shared.create', { playerId: 'a', title: '过去的共同目标' });
  act('a', 'shared.respond', { id: goal.id, accept: true });
  for (const who of ['a', 'b']) act(who, 'share.ai-consent', { id: goal.id, allow: true });
  act('b', 'journal.add', { kind: 'diary', title: '只给本人', text: '私人正文' });
  assert.ok(friendDirectory(db, 'a', { section: 'sharedGoals' }).rows[0].aiMutualConsent);
  assert.equal(new Set(friendDirectory(db, 'a').rows.map((row) => row.playerId)).size, 1);
  act('a', 'relationship.remove', { id: accepted.id });
  const replay = act('a', 'relationship.request', { playerId: 'b' }, 'first');
  assert.equal(replay.id, invite.id);
  assert.equal(replay.replayed, true);
  assert.deepEqual(friendDirectory(db, 'b').rows, []);
  const again = act('a', 'relationship.request', { playerId: 'b' });
  assert.notEqual(again.id, accepted.id);
  assert.throws(
    () => act('b', 'relationship.respond', { id: accepted.id, accept: true }),
    errorStatus(404),
  );
  assert.throws(() => act('b', 'shared.advance', { id: goal.id }), errorStatus(404));
  assert.throws(() => act('c', 'relationship.remove', { id: again.id }), errorStatus(404));
  act('b', 'relationship.respond', { id: again.id, accept: true });
  for (const who of ['a', 'b']) {
    assert.deepEqual(
      friendDirectory(db, who).rows.map((row) => row.kind),
      ['friend'],
    );
    assert.deepEqual(friendDirectory(db, who, { section: 'sharedGoals' }).rows, []);
    assert.ok(!JSON.stringify(friendDirectory(db, who)).includes('私人正文'));
  }
  assert.equal(db.prepare('SELECT count(*) n FROM shared_ai_consents').get().n, 0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('官网身份读好友分页；未登录、跨账号、无档案和退出后保持相应权限', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'player-friends-'));
  const suite = createSuite({ env: { PLAYER_DATA_DIR: join(dir, 'private'), PLAYER_DEMO: '0' } });
  const server = http.createServer((req, res) =>
    suite.handle(req, res, () => {
      res.writeHead(404);
      res.end();
    }),
  );
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(async () => {
    await new Promise((ok) => server.close(ok));
    suite.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const get = (path, cookie = '', displayed) =>
    fetch(origin + '/api/player/v1/' + path, {
      headers: { Cookie: cookie, ...(displayed ? { 'X-Player-Identity': displayed } : {}) },
    });
  const post = (path, body, cookie = '') =>
    fetch(origin + '/api/community/' + path, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        Origin: origin,
        'X-Community-Request': '1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  assert.equal((await get('friends')).status, 401);
  assert.equal((await get('square')).status, 401);
  assert.equal((await get('social/profile?id=owner')).status, 401);
  assert.equal((await get('social/search?q=owner')).status, 401);
  assert.deepEqual(await (await get('square/count')).json(), { playerCount: 0, onlineCount: 0 });
  async function register(name) {
    const r = await post('register', {
      name,
      email: name + '@01player.test',
      password: 'community-friends-fixture',
    });
    assert.equal(r.status, 200);
    const { user } = await r.json();
    return { user, cookie: r.headers.get('set-cookie').split(';')[0] };
  }
  const a = await register('owner'),
    b = await register('stranger');
  assert.deepEqual(await (await get('square/count', b.cookie)).json(), { playerCount: 0, onlineCount: 1 });
  assert.deepEqual(await (await get('friends', b.cookie)).json(), { rows: [], nextCursor: null });
  assert.equal(suite.db.prepare('SELECT count(*) n FROM players').get().n, 0);
  assert.deepEqual(await (await get('square', b.cookie)).json(), { playerCount: 0, onlineCount: 1, rows: [], nextCursor: null });
  ensurePlayer(suite.db, a.user.id);
  seedDirectory(suite.db, a.user.id, 65);
  assert.deepEqual(await (await get('square/count')).json(), { playerCount: 66, onlineCount: 1 });
  // The existing visible-app session heartbeat also counts a signed-in person who
  // is reading a different screen. An anonymous session check cannot raise it.
  const heartbeat = cookie => fetch(origin + '/api/community/session', { headers: { Cookie: cookie } });
  await (await heartbeat(a.cookie)).json();
  await (await heartbeat(a.cookie)).json();
  await (await heartbeat('')).json();
  assert.deepEqual(await (await get('square/count')).json(), { playerCount: 66, onlineCount: 2 });
  const first = await (await get('friends?section=relationships', a.cookie)).json();
  assert.equal(first.rows.length, 60);
  const oldest = await (
    await get('friends?section=sharedGoals&status=accepted&playerId=peer-064', a.cookie)
  ).json();
  assert.deepEqual(
    oldest.rows.map((row) => row.id),
    ['goal-064'],
  );
  assert.equal((await get('friends?section=relationships&status=archived', a.cookie)).status, 400);
  const path = 'friends?cursor=' + encodeURIComponent(first.nextCursor);
  const last = await (await get(path, a.cookie)).json();
  assert.equal(last.rows.length, 5);
  assert.equal(last.nextCursor, null);
  assert.equal((await get(path, b.cookie)).status, 400);
  assert.equal((await get('friends', b.cookie, a.user.id)).status, 401);
  assert.equal((await get('square', b.cookie, a.user.id)).status, 401);
  assert.deepEqual((await (await get('state', a.cookie)).json()).domains.relationships, first.rows);
  const target = 'social/profile?id=' + encodeURIComponent(a.user.id);
  assert.equal((await get(target, b.cookie, a.user.id)).status, 401);
  assert.equal((await get('social/profile?id=missing', a.cookie)).status, 404);
  domainAction(suite.db, a.user.id, 'square.publish', { text: '广场留字' });
  domainAction(suite.db, a.user.id, 'square.publish', { text: '朋友留字', audience: 'friends' });
  const card = await (await get(target, b.cookie)).json();
  assert.deepEqual(card.rows.map(row => row.text), ['广场留字']);
  assert.equal(card.profile.relationship, 'none');
  assert.equal((await (await get('social/search?q=' + a.user.id, b.cookie)).json()).rows[0].id, a.user.id);
  assert.deepEqual((await (await get('square?audience=friends', b.cookie)).json()).rows, []);
  assert.equal((await get('square?audience=other', a.cookie)).status, 400);
  await post('logout', {}, a.cookie);
  assert.equal((await get(path, a.cookie)).status, 401);
  assert.equal((await get('square', a.cookie)).status, 401);
});

test('广场按玩家档案计数，文字幂等发布、稳定翻页，只有作者能撤回', (t) => {
  const db = openStore(':memory:');
  t.after(() => db.close());
  ensurePlayer(db, 'a', { name: '春', timezone: 'Asia/Shanghai' });
  ensurePlayer(db, 'b', { name: '秋', timezone: 'Asia/Shanghai' });
  const publish = (text, key = randomUUID()) => command(db, 'a', key, { text }, () =>
    domainAction(db, 'a', 'square.publish', { text }));
  for (const text of ['', '   ', '\0abc', 23, '长'.repeat(501)]) assert.throws(() => publish(text), errorStatus(400));
  const sample = publish('  路上遇见一株开花的树。  ', 'same');
  assert.equal(publish('  路上遇见一株开花的树。  ', 'same').id, sample.id);
  domainAction(db, 'a', 'journal.add', { kind: 'diary', title: '我的私密手记', text: '个人资料内容' });
  db.prepare("INSERT INTO player_settings(owner_id,avatar) VALUES('a',?)").run(JSON.stringify({ nickname: '木木' }));
  const feed = squarePage(db, 'b');
  assert.equal(feed.playerCount, 2);
  assert.equal(feed.rows.length, 1);
  assert.deepEqual(feed.rows[0], {
    id: sample.id, createdAt: feed.rows[0].createdAt, text: '路上遇见一株开花的树。', authorName: '木木',
    authorId: 'a', authorAvatar: {}, audience: 'square', mine: false, liked: false, likeCount: 0, commentCount: 0,
  });
  assert.equal(squarePage(db, 'a').rows[0].mine, true);
  assert.throws(() => domainAction(db, 'b', 'square.withdraw', { id: sample.id }), errorStatus(404));
  assert.ok(!JSON.stringify(squarePage(db, 'b')).includes('个人资料内容'));
  assert.throws(() => squarePage(db, 'b', 'bad-cursor'), errorStatus(400));
  const put = db.prepare("INSERT INTO square_posts(id,owner_id,body,created_at) VALUES(?,'b',?,'2020-01-01T00:00:00.000Z')");
  for (let i = 0; i < 22; i++) put.run('old-' + String(i).padStart(2, '0'), '广场文字');
  const first = squarePage(db, 'a');
  assert.equal(first.rows.length, 20);
  domainAction(db, 'a', 'square.withdraw', { id: sample.id });
  publish('另一条新动态');
  const next = squarePage(db, 'a', first.nextCursor);
  assert.deepEqual(next.rows.map(r => r.id), ['old-19', 'old-20', 'old-21']);
  assert.equal(next.nextCursor, null);
  assert.ok(!squarePage(db, 'b').rows.some(row => row.id === sample.id));
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('玩家主页与朋友圈每次分页检查当前好友关系，搜索和动态只投递公开资料', (t) => {
  const db = openStore(':memory:');
  t.after(() => db.close());
  for (const id of ['a', 'b', 'c']) ensurePlayer(db, id, { name: '账号' + id });
  const avatar = { nickname: '木木', color: '#879975', headwear: 'visor', privateNote: '不应公开' };
  const preferences = { bio: '喜欢观察街区。', school: '江城大学', schoolVisibility: 'players', grade: '私人年级', major: '私人专业', lifeDirection: '私人方向' };
  db.prepare('INSERT INTO player_settings(owner_id,avatar,preferences) VALUES(?,?,?)')
    .run('a', JSON.stringify(avatar), JSON.stringify(preferences));
  const makePost = (owner, audience, text) => domainAction(db, owner, 'square.publish', { audience, text });
  for (const invalid of ['all', '', null]) assert.throws(() => makePost('a', invalid, '测试'), errorStatus(400));
  makePost('a', 'square', '全体玩家的树洞');
  makePost('b', 'friends', '自己的朋友圈');
  makePost('c', 'friends', '陌生人的朋友圈');
  const seed = db.prepare("INSERT INTO square_posts(id,owner_id,body,created_at,audience) VALUES(?,'a',?,?,'friends')");
  for (let i = 0; i < 25; i++) seed.run('history-' + i, '朋友留字 ' + i, when);
  const page = (who, cursor) => socialProfile(db, who, 'a', cursor);
  const circle = (who, cursor) => squarePage(db, who, cursor, 'friends');
  const expectedAvatar = { color: '#879975', headwear: 'visor' };
  const search = searchPlayers(db, 'b', '木').rows[0];
  assert.deepEqual(search, { id: 'a', name: '木木', school: '江城大学', major: '', allowSquareRequests: true, relationship: 'none',
    relationshipId: null, avatar: expectedAvatar });
  assert.deepEqual(searchPlayers(db, 'b', '账号a').rows, [search]);
  assert.deepEqual(searchPlayers(db, 'b', '').rows, []);
  assert.equal(searchPlayers(db, 'a', '木').rows[0].relationship, 'self');
  const stranger = page('b');
  assert.deepEqual(stranger.profile, { ...search, bio: '喜欢观察街区。' });
  assert.deepEqual(stranger.rows.map(row => row.text), ['全体玩家的树洞']);
  assert.deepEqual(stranger.rows[0].authorAvatar, expectedAvatar);
  assert.deepEqual(circle('b').rows.map(row => row.text), ['自己的朋友圈']);
  const invite = domainAction(db, 'b', 'relationship.request', { playerId: 'a' });
  assert.equal(page('b').profile.relationship, 'outgoing');
  assert.deepEqual(friendDirectory(db, 'b').rows[0].playerAvatar, expectedAvatar);
  assert.equal(socialProfile(db, 'a', 'b').profile.relationship, 'incoming');
  assert.deepEqual(page('b').rows, stranger.rows);
  domainAction(db, 'a', 'relationship.respond', { id: invite.id, accept: true });
  assert.equal(page('b').profile.relationship, 'friend');
  const feed = circle('b');
  const later = circle('b', feed.nextCursor);
  const both = [...feed.rows, ...later.rows];
  assert.equal(both.length, 26);
  assert.equal(new Set(both.map(row => row.id)).size, 26);
  assert.ok(both.every(row => row.audience === 'friends' && ['a','b'].includes(row.authorId)));
  const first = page('b');
  assert.equal(first.rows.length, 20);
  assert.equal(page('b', first.nextCursor).rows.length, 6);
  assert.equal(squarePage(db, 'b').rows.length, 1);
  assert.throws(() => circle('a', feed.nextCursor), errorStatus(400));
  assert.throws(() => squarePage(db, 'b', feed.nextCursor), errorStatus(400));
  assert.throws(() => socialProfile(db, 'b', 'c', first.nextCursor), errorStatus(400));
  domainAction(db, 'a', 'relationship.remove', { id: invite.id });
  assert.deepEqual(page('b').rows, stranger.rows);
  assert.ok(page('b', first.nextCursor).rows.every(row => row.audience === 'square'));
  assert.ok(circle('b', feed.nextCursor).rows.every(row => row.authorId === 'b'));
  assert.deepEqual(circle('b').rows.map(row => row.text), ['自己的朋友圈']);
  assert.ok(page('a').rows.every(row => row.mine));
});

test('近两分钟在线人数按账号去重，通过前台心跳续期并自动到期', () => {
  let stamp = 0;
  const presence = createPlayerPresence(() => stamp);
  presence.touch('a');
  presence.touch('a');
  presence.touch('b');
  assert.equal(presence.count(), 2);
  stamp = 60_000;
  presence.touch('a');
  stamp = 120_000;
  assert.equal(presence.count(), 1);
  stamp = 180_000;
  assert.equal(presence.count(), 0);
});
