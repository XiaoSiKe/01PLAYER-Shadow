import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { devices } from 'playwright-core';
import { launchBrowser } from './browser.mjs';
import { createSuite } from '../server/api.mjs';
import { playerBuild } from '../server/paths.mjs';
import { serveAssets } from '../server/static.mjs';
import { choose } from './choices.mjs';

const button = (element, name) => element.getByRole('button', { name, exact: true });
const squareText = '午后的梧桐叶落了一地。';
const circleText = '今天一起绕湖散步。';
const replyText = '晚饭后见到了晚霞。';

test('手机社交设置：资料可见范围、个人和全站加好友开关、举报与管理员复核', { timeout: 100_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'player-social-settings-'));
  const adminEmail = 'reviewer@campus.test', password = randomUUID();
  const suite = createSuite({ env: { PLAYER_DATA_DIR: join(dir, 'data'), COMMUNITY_ADMIN_EMAIL: adminEmail, COMMUNITY_ADMIN_PASSWORD: password } });
  const assets = serveAssets(playerBuild);
  const server = http.createServer((req, res) => suite.handle(req, res,
    () => assets(req.url === '/player/' ? '/index.html' : req.url.slice(7), req, res)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    suite.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const errors = [];
  async function account(name, email, admin = false) {
    const ctx = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN', reducedMotion: 'reduce' });
    const res = await ctx.request.post(origin + '/api/community/' + (admin ? 'login' : 'register'), {
      headers: { Origin: origin, 'X-Community-Request': '1' }, data: { name, email, password },
    });
    assert.equal(res.status(), 200, await res.text());
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(6500);
    return page;
  }
  async function api(page, route, data, status = 200) {
    const res = await page.request.fetch(origin + '/api/player/v1/' + route, {
      method: data === undefined ? 'GET' : 'POST', data,
      headers: { Origin: origin, 'X-Player-Request': '1', 'Idempotency-Key': randomUUID() },
    });
    assert.equal(res.status(), status, route + ' ' + await res.text());
    return res.json();
  }
  const go = (page, route) => page.goto(origin + '/player/#' + route);
  async function enter(page, label) {
    await go(page, 'social');
    await page.getByRole('link', { name: label, exact: true }).click();
    await page.getByRole('heading', { name: label, level: 1, exact: true }).waitFor();
  }
  async function settings(page) {
    await go(page, 'me');
    await page.locator('header').getByRole('button', { name: '设置', exact: true }).click();
    await page.getByLabel('搜索设置').fill('社交');
    await page.getByRole('button', { name: /^社交与隐私/ }).click();
    await page.getByRole('heading', { name: '社交与隐私', exact: true }).waitFor();
  }
  async function save(page, route, click) {
    const [res] = await Promise.all([page.waitForResponse(r => r.url() === origin + '/api/player/v1/' + route &&
      r.request().method() === 'POST'), click()]);
    assert.equal(res.status(), 200, route + ' ' + await res.text());
    return res.json();
  }
  const authorName = '林川', readerName = '小林';
  const author = await account(authorName, 'author@campus.test');
  const reader = await account(readerName, 'reader@campus.test');
  const admin = await account('管理员', adminEmail, true);
  const school = '春江大学', major = '园林设计';
  await api(author, 'profile/save', { preferences: { school, major } });
  await api(author, 'domains/square.publish', { audience: 'square', text: squareText });
  const post = await api(author, 'domains/square.publish', { audience: 'friends', text: circleText });
  await api(author, 'domains/square.comment', { id: post.id, text: replyText });

  async function fromSquare() {
    await enter(reader, '玩家广场');
    await button(reader, '查看' + authorName + '的主页').click();
    await reader.getByRole('heading', { level: 1, name: authorName }).waitFor();
    return reader.locator('.social-identity');
  }

  let profile = await fromSquare();
  assert.ok(!await profile.getByText(school).count());
  assert.ok(!await profile.getByText(major).count());
  await button(profile, '添加好友').waitFor();
  await settings(author);
  assert.equal(await author.getByRole('region', { name: '管理员设置' }).count(), 0);
  await api(author, 'social/reports', undefined, 403);
  await api(author, 'social/site', { revision: 0, allowSquareRequests: false }, 403);
  const schoolChoice = author.getByRole('combobox', { name: '谁可以看我的学校' });
  const majorChoice = author.getByRole('combobox', { name: '谁可以看我的专业' });
  await choose(schoolChoice, '所有登录玩家');
  await choose(majorChoice, '仅好友');
  const allowPersonal = author.getByRole('checkbox', { name: '允许别人从广场加我为好友' });
  await allowPersonal.uncheck();
  async function savePersonal() {
    await save(author, 'profile/save', () => button(author, '保存设置').click());
    await author.getByText('社交隐私设置已保存。').waitFor();
    await author.reload();
    await schoolChoice.filter({ hasText: '所有登录玩家' }).waitFor();
    await majorChoice.filter({ hasText: '仅好友' }).waitFor();
  }
  await savePersonal();
  assert.equal(await allowPersonal.isChecked(), false);
  profile = await fromSquare();
  await profile.getByText(school, { exact: true }).waitFor();
  assert.equal(await profile.getByText(major).count(), 0);
  assert.equal(await button(profile, '添加好友').count(), 0);

  await allowPersonal.check();
  await savePersonal();
  await button(await fromSquare(), '添加好友').waitFor();
  await settings(admin);
  const globalSwitch = admin.getByRole('checkbox', { name: '开放广场好友申请' });
  await save(admin, 'social/site', () => globalSwitch.click());
  await admin.getByText('全站设置已保存。').waitFor();
  await admin.reload();
  await globalSwitch.waitFor();
  assert.equal(await globalSwitch.isChecked(), false);
  assert.equal(await button(await fromSquare(), '添加好友').count(), 0);
  await author.reload();
  await author.getByText('管理员已关闭全站广场好友申请。').waitFor();

  await enter(reader, '好友');
  await button(reader, '添加好友').click();
  await reader.getByLabel('昵称或玩家编号', { exact: true }).fill(authorName);
  await button(reader, '搜索').click();
  await button(reader, '查看' + authorName + '的主页').click();
  const invitation = await save(reader, 'domains/relationship.request', () => button(reader, '添加好友').click());
  await reader.getByText('已发送邀请', { exact: true }).waitFor();
  await api(author, 'domains/relationship.respond', { id: invitation.id, accept: true });
  profile = await fromSquare();
  await profile.getByText(school + ' · ' + major, { exact: true }).waitFor();

  await enter(reader, '玩家广场');
  await reader.getByLabel('广场动态', { exact: true }).fill('刷单返佣');
  await button(reader, '发布').click();
  await reader.getByRole('alert').filter({ hasText: '广告' }).waitFor();
  assert.equal(await reader.getByRole('article').filter({ hasText: '刷单返佣' }).count(), 0);
  const publicArticle = reader.getByRole('article').filter({ hasText: squareText });
  await button(publicArticle, '评论').click();
  await publicArticle.getByLabel('写评论', { exact: true }).fill('刷单返佣');
  await button(publicArticle, '发送').click();
  await publicArticle.getByRole('alert').filter({ hasText: '广告' }).waitFor();
  const verifiedPost = (await api(reader, 'square?audience=square')).rows.find(row => row.text === squareText);
  assert.equal(verifiedPost.commentCount, 0);

  async function report(channel, text, target) {
    await enter(reader, channel);
    const article = reader.getByRole('article').filter({ hasText: text });
    await button(article, '评论').click();
    await button(article, '更多操作').click();
    await save(reader, 'domains/square.report', () => button(article, target).click());
    await article.getByText('已提交审核。').waitFor();
  }
  await report('玩家广场', squareText, '举报动态');
  await report('朋友圈', circleText, '举报评论');
  await api(reader, 'social/review', { kind: 'post', id: post.id, decision: 'remove' }, 403);
  const reviews = admin.getByRole('region', { name: '举报审核' });
  await button(reviews, '刷新举报').click();
  const squareCase = reviews.getByRole('article').filter({ hasText: squareText });
  const commentCase = reviews.getByRole('article').filter({ hasText: replyText });
  await squareCase.getByText('玩家广场 · 动态').waitFor();
  await commentCase.getByText('朋友圈 · 评论').waitFor();
  assert.equal(await reviews.getByText(circleText).count(), 0);
  await save(admin, 'social/review', () => button(squareCase, '保留内容').click());
  await squareCase.waitFor({ state: 'hidden' });
  await button(commentCase, '下架内容').click();
  await button(commentCase, '取消').click();
  await button(commentCase, '下架内容').click();
  await save(admin, 'social/review', () => button(commentCase, '确认下架').click());
  await reviews.getByText('目前没有待处理的举报。').waitFor();
  await enter(reader, '朋友圈');
  const remaining = reader.getByRole('article').filter({ hasText: circleText });
  await button(remaining, '评论').click();
  const fresh = await api(reader, 'social/comments?id=' + post.id);
  assert.equal(fresh.commentCount, 0);
  assert.equal(await remaining.getByText(replyText).count(), 0);
  await enter(reader, '玩家广场');
  await reader.getByText(squareText, { exact: true }).waitFor();
  for (const page of [reader, admin, author])
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  assert.deepEqual(errors, []);
});
