import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { devices } from 'playwright-core';
import { launchBrowser } from './browser.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const button = (surface, name) => surface.getByRole('button', { name, exact: true });
const entry = (surface, name) => surface.getByRole('link', { name, exact: true });

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), '01player-friends-'));
  const server = spawn(process.execPath, ['server/start.mjs'], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      TMPDIR: tmpdir(),
      PLAYER_DATA_DIR: join(dir, 'instance'),
      PLAYER_DEMO: '0',
      PLAYER_OPS_SCAN_ENABLED: '0',
      HOST: '127.0.0.1',
      PORT: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stopped = once(server, 'exit');
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) server.kill();
    await stopped;
    await rm(dir, { recursive: true, force: true });
  });
  const origin = await new Promise((resolve, reject) => {
    let data = '',
      errors = '';
    server.stdout.on('data', (part) => {
      data = (data + part).slice(-1000);
      const port = data.match(/http:\/\/127\.0\.0\.1:(\d+)\/player\//)?.[1];
      if (port) resolve('http://127.0.0.1:' + port);
    });
    server.stderr.on('data', (part) => {
      errors = (errors + part).slice(-1000);
    });
    server.once('error', reject);
    server.once('exit', (code) => reject(Error('本地服务退出 ' + code + ' ' + errors)));
  });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  return { browser, origin };
}

async function account(browser, origin, name, slug, width) {
  const context = await browser.newContext({
    ...devices['iPhone 13'],
    viewport: { width, height: width === 320 ? 680 : 844 },
    screen: { width, height: width === 320 ? 680 : 844 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const failures = [];
  page.on('pageerror', (error) => failures.push(error.message));
  const response = await context.request.post(origin + '/api/community/register', {
    headers: { Origin: origin, 'X-Community-Request': '1' },
    data: { name, email: slug + '@01player.test', password: 'local-friends-acceptance-2026' },
  });
  assert.equal(response.status(), 200, await response.text());
  const { user } = await response.json();
  return { context, page, name, id: user.id, origin, failures };
}

async function read(person) {
  const response = await person.context.request.get(person.origin + '/api/player/v1/state');
  assert.equal(response.status(), 200);
  const state = await response.json();
  assert.equal(state.player.id, person.id);
  return state;
}

// Real API fixtures supply the control contact, portrait colors and private journal.
// Both participants perform the friend and sharing workflows through the UI.
async function create(person, route, data) {
  const response = await person.context.request.post(person.origin + '/api/player/v1/' + route, {
    headers: {
      Origin: person.origin,
      'X-Player-Request': '1',
      'X-Player-Identity': person.id,
      'X-Player-Timezone': 'Asia/Shanghai',
      'Idempotency-Key': randomUUID(),
    },
    data,
  });
  assert.equal(response.status(), 200, route + ' ' + (await response.text()));
  return response.json();
}

async function openFriends(person) {
  await person.page.goto(person.origin + '/player/');
  await button(person.page.locator('nav'), '广场').click();
  await entry(person.page.locator('main'), '好友').click();
  await person.page.waitForURL(/#friends$/);
  await person.page.locator('main h1').waitFor();
}

async function theme(page, expected) {
  const documentTheme = await page.locator('html').getAttribute('data-theme');
  if (documentTheme !== expected)
    await page
      .locator('header')
      .getByRole('button', { name: expected === 'light' ? /浅色/ : /深色/ })
      .click();
  await page.waitForFunction((mode) => document.documentElement.dataset.theme === mode, expected);
  assert.equal(
    await page.locator('html').evaluate((el) => getComputedStyle(el).colorScheme),
    expected,
  );
}

async function inspectScreen(person, label) {
  const page = person.page;
  const geometry = await page.evaluate(() => ({
    viewport: innerWidth,
    content: document.documentElement.scrollWidth,
    nav: document.querySelector('nav').getBoundingClientRect().bottom,
    bottom: innerHeight,
  }));
  assert.ok(geometry.content <= geometry.viewport, label + '不应横向溢出');
  assert.ok(geometry.nav <= geometry.bottom + 1, label + '底部导航在可见区域');
  assert.deepEqual(person.failures, []);
  if (process.env.PLAYER_CAPTURE_DIR) {
    await mkdir(process.env.PLAYER_CAPTURE_DIR, { recursive: true });
    await page.screenshot({
      path: join(process.env.PLAYER_CAPTURE_DIR, label + '.png'),
      animations: 'disabled',
    });
  }
}

async function mutation(person, route, click) {
  const result = person.page.waitForResponse(
    (response) =>
      response.url() === person.origin + '/api/player/v1/' + route &&
      response.request().method() === 'POST',
  );
  const [response] = await Promise.all([result, click()]);
  assert.equal(response.status(), 200, route + ' ' + (await response.text()));
  return response.json();
}

async function dismissAward(page) {
  const close = page
    .getByRole('complementary', { name: '成就解锁' })
    .getByRole('button', { name: '收起提示' });
  if (await close.isVisible()) await close.click();
}

async function openPlayer(person, name) {
  await button(person.page, '查看' + name + '的主页').first().click();
  await person.page.getByRole('heading', { level: 1, name, exact: true }).waitFor();
}

async function findPlayer(person, query, name) {
  await button(person.page, '添加好友').click();
  await person.page.getByLabel('昵称或玩家编号', { exact: true }).fill(query);
  await button(person.page, '搜索').click();
  await openPlayer(person, name);
}

async function invite(alice, bob) {
  await dismissAward(alice.page);
  await findPlayer(alice, bob.id, bob.name);
  const relation = await mutation(alice, 'domains/relationship.request', () =>
    button(alice.page, '添加好友').click(),
  );
  await alice.page.goBack();
  await alice.page.waitForURL(/#friends$/);
  await button(alice.page, '返回好友').click();
  return relation;
}

async function invitations(person) {
  await dismissAward(person.page);
  await button(person.page, '邀请').click();
}

async function peerDetails(person, peer) {
  await dismissAward(person.page);
  await button(person.page, '好友列表').click();
  const toggle = button(person.page, '查看' + peer.name + '的好友详情');
  await toggle.waitFor();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await button(person.page, '约去散步').waitFor();
}

async function privateRecord(owner, title) {
  await create(owner, 'domains/journal.add', { title, text: '只有记录本人可以看见这段文字。' });
}

async function sharingIds(person) {
  const { domains } = await read(person);
  return [...domains.sharedGoals, ...domains.shares].map((item) => item.id).sort();
}

async function tryIdea(alice, bob) {
  const original = await Promise.all([sharingIds(alice), sharingIds(bob)]);
  await alice.page.locator('summary').filter({ hasText: '抽个约定点子' }).click();
  const idea = alice.page.getByRole('region', { name: '约定灵感' });
  const proposed = await idea.locator('[aria-live] p').innerText();
  await button(idea, '用这个点子邀请').click();
  const form = alice.page.getByRole('dialog');
  await form.getByText('邀请对象 · ' + bob.name, { exact: true }).waitFor();
  assert.equal(await form.locator('[name=playerId]').count(), 0);
  const editable = form.locator('input[name=title]');
  assert.equal(await editable.inputValue(), proposed);
  await editable.fill('换成自己想说的邀请');
  assert.equal(await editable.inputValue(), '换成自己想说的邀请');
  await button(form, '关闭').click();
  await form.waitFor({ state: 'hidden' });
  assert.deepEqual(await Promise.all([sharingIds(alice), sharingIds(bob)]), original);
}

test('手机社交页：搜索玩家、好友邀请、定向共享、朋友圈与玩家广场', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await fixture(t);
  const guestContext = await browser.newContext({
    ...devices['iPhone 13'],
    viewport: { width: 320, height: 680 },
    screen: { width: 320, height: 680 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'reduce',
  });
  const guest = { page: await guestContext.newPage(), origin, failures: [] };
  guest.page.on('pageerror', (error) => guest.failures.push(error.message));
  guest.page.setDefaultTimeout(8000);
  await openFriends(guest);
  await guest.page.getByRole('heading', { level: 1, name: '好友', exact: true }).waitFor();
  await button(guest.page, '登录后添加好友').waitFor();
  const ideas = guest.page.getByRole('region', { name: '约定灵感' });
  const firstIdea = await ideas.locator('[aria-live] p').innerText();
  await button(ideas, '换个点子').click();
  await ideas.getByText(firstIdea, { exact: true }).waitFor({ state: 'hidden' });
  assert.notEqual(await ideas.locator('[aria-live] p').innerText(), firstIdea);
  for (const mode of ['light', 'dark']) {
    await theme(guest.page, mode);
    await inspectScreen(guest, 'friends-guest-' + mode);
  }
  await button(guest.page, '登录后添加好友').click();
  await guest.page.getByRole('dialog', { name: '登录「零一玩家 Shadow」' }).waitFor();
  await guestContext.close();

  const alice = await account(browser, origin, '林夏', 'friends-alice', 320);
  const bob = await account(browser, origin, '宋青', 'friends-bob', 390);
  const control = await account(browser, origin, '阿梨', 'friends-control', 390);
  try {
    await openFriends(alice);
    await openFriends(bob);
    await theme(alice.page, 'light');
    await button(alice.page, '添加好友').waitFor();
    await inspectScreen(alice, 'friends-member-empty-light');
    await button(bob.page, '我的玩家名片').click();
    const card = bob.page.getByRole('dialog');
    await mutation(bob, 'profile/save', () => button(card, '启用我的好友编号').click());
    const playerNumber = card.getByLabel('我的玩家编号');
    await playerNumber.waitFor();
    assert.equal(await playerNumber.inputValue(), bob.id);
    await button(card, '复制玩家编号').waitFor();
    await button(card, '关闭').click();

    const first = await invite(alice, bob);
    await invitations(alice);
    await button(alice.page, '撤回邀请').click();
    await mutation(alice, 'domains/relationship.remove', () =>
      button(alice.page.getByRole('dialog'), '确认撤回').click(),
    );
    assert.ok(!(await read(bob)).domains.relationships.some((row) => row.id === first.id));

    const relationship = await invite(alice, bob);
    await bob.page.reload();
    await invitations(bob);
    await bob.page.getByText(alice.name, { exact: true }).first().waitFor();
    await inspectScreen(bob, 'friends-invitation-dark');
    await mutation(bob, 'domains/relationship.respond', () => button(bob.page, '接受').click());
    for (const [member, peer] of [
      [alice, bob],
      [bob, alice],
    ]) {
      const match = (await read(member)).domains.relationships.find(
        (row) => row.id === relationship.id,
      );
      assert.equal(match.status, 'accepted');
      assert.equal(match.playerId, peer.id);
    }

    // Put a second, later friendship into Alice's list. Selecting Song Qing
    // must still direct the invite to Song Qing, regardless of list ordering.
    await create(bob, 'profile/save', {
      version: (await read(bob)).player.version,
      avatar: { color: '#627da4', headwear: 'visor' },
      preferences: { bio: '喜欢沿河画速写。', school: '江城大学', schoolVisibility: 'players', major: '只在个人档案的专业' },
    });
    await create(control, 'profile/save', { version: 0, avatar: { color: '#b86c58', headwear: 'beanie' } });
    const second = await create(control, 'domains/relationship.request', { playerId: alice.id });
    await create(alice, 'domains/relationship.respond', { id: second.id, accept: true });
    const privateTitle = '只写在宋青私人手记里的句子';
    await privateRecord(bob, privateTitle);
    await alice.page.reload();
    await button(alice.page, '好友列表').click();
    const portraits = new Set();
    for (const person of [bob, control]) {
      const contact = button(alice.page, '查看' + person.name + '的主页');
      const portrait = await contact.locator('.avatar-personal').innerHTML();
      portraits.add(portrait);
      await openPlayer(alice, person.name);
      const profileAvatar = alice.page.locator('.social-profile .avatar-personal').first();
      assert.equal(await profileAvatar.innerHTML(), portrait, '名单与玩家主页使用同一个头像');
      await alice.page.goBack();
      await contact.waitFor();
    }
    assert.equal(portraits.size, 2);
    for (const mode of ['light', 'dark']) {
      await theme(alice.page, mode);
      await dismissAward(alice.page);
      await inspectScreen(alice, 'friends-roster-' + mode);
    }
    await peerDetails(alice, bob);
    assert.doesNotMatch(await alice.page.locator('main').innerText(), new RegExp(privateTitle));
    await tryIdea(alice, bob);
    await button(alice.page, '约去散步').click();
    const walk = alice.page.getByRole('dialog', { name: '约去散步' });
    assert.equal(await walk.locator('[name=playerId]').count(), 0);
    const title = '沿河走到周末集市';
    await walk.getByLabel('约定内容').fill(title);
    const share = await mutation(alice, 'domains/share.offer', () =>
      button(walk, '发送邀请').click(),
    );
    await walk.waitFor({ state: 'hidden' });
    const pending = (await read(bob)).domains.shares.find((row) => row.id === share.id);
    assert.equal(pending.status, 'pending');
    assert.equal(pending.playerId, alice.id);
    assert.equal(pending.kind, 'walk');
    assert.ok(!(await read(control)).domains.shares.some((row) => row.id === share.id));

    await bob.page.reload();
    await invitations(bob);
    await bob.page.getByText(title, { exact: true }).first().waitFor();
    await mutation(bob, 'domains/share.respond', () => button(bob.page, '接受').click());
    const accepted = (await read(alice)).domains.shares.find((row) => row.id === share.id);
    assert.equal(accepted.playerId, bob.id);
    assert.equal(accepted.status, 'accepted');
    assert.equal(accepted.aiMutualConsent, false);
    await alice.page.reload();
    await peerDetails(alice, bob);
    await alice.page.getByText(title, { exact: true }).click();
    await button(alice.page, '撤回共享').waitFor();
    await inspectScreen(alice, 'friends-shared-dark');
    await button(alice.page, '撤回共享').click();
    await mutation(alice, 'domains/share.revoke', () =>
      button(alice.page.getByRole('dialog'), '确认撤回').click(),
    );
    for (const member of [alice, bob, control]) {
      const state = await read(member);
      assert.ok(!state.domains.shares.some((row) => row.id === share.id));
      if (member !== bob) assert.ok(!JSON.stringify(state).includes(privateTitle));
    }
    await bob.page.reload();
    await peerDetails(bob, alice);
    assert.equal(await bob.page.getByText(title, { exact: true }).count(), 0);

    // The other friend receives a goal, which has a distinct server response route.
    await peerDetails(alice, control);
    await button(alice.page, '共同目标').click();
    const goal = alice.page.getByRole('dialog', { name: '发起共同目标' });
    await goal.getByLabel('共同目标').fill('周末各带一本书');
    const proposed = await mutation(alice, 'domains/shared.create', () =>
      button(goal, '发送邀请').click(),
    );
    await goal.waitFor({ state: 'hidden' });
    await openFriends(control);
    await invitations(control);
    const goalInvite = control.page.getByRole('article', { name: '周末各带一本书' });
    await mutation(control, 'domains/shared.respond', () => button(goalInvite, '接受').click());
    assert.ok(
      (await read(control)).domains.sharedGoals.some(
        (row) => row.id === proposed.id && row.playerId === alice.id && row.status === 'accepted',
      ),
    );
    assert.ok(!(await read(bob)).domains.sharedGoals.some((row) => row.id === proposed.id));
    // Bob and Alice are friends. The third player is Alice's friend only.
    for (const person of [alice, bob, control]) {
      await button(person.page.locator('nav'), '广场').click();
      await entry(person.page, '朋友圈').waitFor();
    }
    const circle = '只写给朋友的周末速写计划。';
    const square = '校园广场里的第一条近况。';
    async function publish(channel, fieldLabel, text) {
      await entry(bob.page, channel).click();
      const input = bob.page.getByLabel(fieldLabel, { exact: true });
      await input.click();
      assert.equal(await input.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
      await input.fill(text);
      await mutation(bob, 'domains/square.publish', () => button(bob.page, '发布').click());
      await bob.page.getByText(text, { exact: true }).waitFor();
    }
    await entry(bob.page, '朋友圈').click();
    await bob.page.waitForURL(/#circle$/);
    await bob.page.getByLabel('朋友圈动态', { exact: true }).fill('只留在朋友圈的草稿');
    await button(bob.page, '返回广场').click();
    await entry(bob.page, '玩家广场').click();
    await bob.page.waitForURL(/#square$/);
    assert.equal(await bob.page.getByLabel('广场动态', { exact: true }).inputValue(), '');
    await button(bob.page, '返回广场').click();
    await entry(bob.page, '朋友圈').click();
    assert.equal(await bob.page.getByLabel('朋友圈动态', { exact: true }).inputValue(), '只留在朋友圈的草稿');
    await button(bob.page, '返回广场').click();
    await publish('朋友圈', '朋友圈动态', circle);
    await button(bob.page, '返回广场').click();
    await publish('玩家广场', '广场动态', square);
    assert.equal(await bob.page.getByText(circle, { exact: true }).count(), 0);
    await inspectScreen(bob, 'square-author');

    await alice.page.reload();
    await entry(alice.page, '朋友圈').click();
    await alice.page.getByText(circle, { exact: true }).waitFor();
    async function react(person, postText, reply) {
      const article = person.page.getByRole('article').filter({ hasText: postText });
      await mutation(person, 'domains/square.like', () => button(article, '点赞').click());
      await button(article, '取消赞').waitFor();
      assert.match(await button(article, '取消赞').innerText(), /1/);
      await mutation(person, 'domains/square.like', () => button(article, '取消赞').click());
      await mutation(person, 'domains/square.like', () => button(article, '点赞').click());
      await button(article, '评论').click();
      const input = article.getByLabel('写评论', { exact: true });
      if (person === alice) {
        const rejected = '免费领取优惠券，请扫码下单';
        await input.fill(rejected);
        const [response] = await Promise.all([
          person.page.waitForResponse(r => r.url().endsWith('/domains/square.comment') && r.request().method() === 'POST'),
          button(article, '发送').click(),
        ]);
        assert.equal(response.status(), 422);
        await article.getByRole('alert').waitFor();
        assert.equal(await input.inputValue(), rejected);
      }
      await input.fill(reply);
      await mutation(person, 'domains/square.comment', () => button(article, '发送').click());
      await article.getByRole('list', { name: '评论列表' }).getByText(reply, { exact: false }).waitFor();
      assert.equal(await input.inputValue(), '');
      assert.equal(await person.page.getByRole('dialog').count(), 0);
      await inspectScreen(person, 'post-inline-' + (person === alice ? 'circle' : 'square'));
      await button(article, '评论').click();
      assert.equal(await article.getByLabel('写评论').count(), 0);
    }
    const circleReply = '我带两支铅笔，周末桥边见。';
    await react(alice, circle, circleReply);
    await openPlayer(alice, bob.name);
    const profileCircle = alice.page.locator('.social-profile').getByRole('article').filter({ hasText: circle });
    await button(profileCircle, '取消赞').waitFor();
    await button(profileCircle, '评论').click();
    await profileCircle.getByRole('list', { name: '评论列表' }).getByText(circleReply, { exact: false }).waitFor();
    await alice.page.locator('.social-profile').getByText('喜欢沿河画速写。', { exact: true }).waitFor();
    await alice.page.locator('.social-profile').getByText('江城大学', { exact: true }).waitFor();
    await alice.page.locator('.social-profile').getByText(circle, { exact: true }).waitFor();
    await alice.page.locator('.social-profile').getByText(square, { exact: true }).waitFor();
    const profileURL = alice.page.url();
    await alice.page.reload();
    await alice.page.locator('.social-profile').getByText(circle, { exact: true }).waitFor();
    await inspectScreen(alice, 'friends-profile');
    await alice.page.goBack();
    await alice.page.getByText(circle, { exact: true }).waitFor();

    await control.page.reload();
    await entry(control.page, '玩家广场').click();
    await control.page.getByText(square, { exact: true }).waitFor();
    assert.equal(await control.page.getByText(circle, { exact: true }).count(), 0);
    await inspectScreen(control, 'square-reader');
    const squareReply = '傍晚的光线也很适合画画。';
    await react(control, square, squareReply);
    await openPlayer(control, bob.name);
    await control.page.locator('.social-profile').getByText(square, { exact: true }).waitFor();
    assert.equal(await control.page.locator('.social-profile').getByText(circle, { exact: true }).count(), 0);
    await control.page.goto(profileURL);
    await control.page.locator('.social-profile').getByText(square, { exact: true }).waitFor();
    assert.doesNotMatch(await control.page.locator('main').innerText(), /只写给朋友|只在个人档案的专业|只写在宋青私人手记/);
    assert.equal(await button(control.page, '撤回').count(), 0);
    await openFriends(control);
    await findPlayer(control, bob.name, bob.name);
    await control.page.locator('.social-profile').getByText('江城大学', { exact: true }).waitFor();
    await control.page.goBack();
    assert.equal(await control.page.getByLabel('昵称或玩家编号').inputValue(), bob.name);
    await button(control.page, '查看' + bob.name + '的主页').first().waitFor();

    await bob.page.reload();
    const ownPost = bob.page.getByRole('article').filter({ hasText: square });
    await button(ownPost, '评论').click();
    await ownPost.getByRole('list', { name: '评论列表' }).getByText(squareReply, { exact: false }).waitFor();
    assert.match(await button(ownPost, '点赞').innerText(), /1/);
    await button(ownPost, '更多操作').click();
    await mutation(bob, 'domains/square.report', () => button(ownPost, '举报评论').click());
    await ownPost.getByText('已提交审核。', { exact: true }).waitFor();
    await button(ownPost, '撤回动态').click();
    await mutation(bob, 'domains/square.withdraw', () => button(bob.page, '确认撤回').click());
    await control.page.goto(profileURL);
    await control.page.getByRole('heading', { name: bob.name, exact: true }).waitFor();
    await control.page.locator('.social-profile').getByText('暂无可见动态。', { exact: true }).waitFor();
    assert.equal(await control.page.getByText(square, { exact: true }).count(), 0);
    await create(alice, 'domains/relationship.remove', { id: relationship.id });
    await alice.page.goto(profileURL);
    await alice.page.locator('.social-profile').getByRole('heading', { name: bob.name, exact: true }).waitFor();
    await alice.page.locator('.social-profile').getByText('暂无可见动态。', { exact: true }).waitFor();
    assert.equal(await alice.page.locator('.social-profile').getByText(circle, { exact: true }).count(), 0);
    await create(bob, 'profile/save', {
      version: (await read(bob)).player.version,
      preferences: { schoolVisibility: 'friends', majorVisibility: 'players', major: '艺术史', allowSquareRequests: false },
    });
    await alice.page.goto(origin + '/player/#square?player=' + encodeURIComponent(bob.id));
    const stranger = alice.page.locator('.social-profile');
    await stranger.getByText('艺术史', { exact: true }).waitFor();
    assert.equal(await stranger.getByText('江城大学', { exact: true }).count(), 0);
    assert.equal(await button(stranger, '添加好友').count(), 0);
    await openFriends(alice);
    await findPlayer(alice, bob.id, bob.name);
    await mutation(alice, 'domains/relationship.request', () =>
      button(alice.page.locator('.social-profile'), '添加好友').click(),
    );
    assert.deepEqual(alice.failures, []);
    assert.deepEqual(bob.failures, []);
    assert.deepEqual(control.failures, []);
  } finally {
    await Promise.all([alice, bob, control].map((person) => person.context.close()));
  }
});
