import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSuite } from '../server/api.mjs';
import { playerBuild } from '../server/paths.mjs';
import { serveAssets } from '../server/static.mjs';
import { launchBrowser } from './browser.mjs';

test('待办滑过阈值反馈一次，回退或取消不提交，松手复用完成按钮', {
  skip: process.env.PLAYER_WEBKIT === '1' && '通过 Chromium 的触摸输入协议验证真实手势',
  timeout: 45_000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'shadow-task-swipe-'));
  const suite = createSuite({ env: { PLAYER_DATA_DIR: dir } });
  const assets = serveAssets(playerBuild);
  const server = createServer((req, res) => suite.handle(req, res,
    () => assets(req.url === '/player/' ? '/index.html' : req.url.slice(7), req, res)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    suite.close();
    await rm(dir, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const post = async (path, data) => {
    const result = await context.request.post(origin + '/api/' + path, {
      data, headers: { origin, 'X-Community-Request': '1', 'X-Player-Request': '1',
        'X-Player-Timezone': 'Asia/Shanghai', 'Idempotency-Key': randomUUID() },
    });
    assert.equal(result.ok(), true, await result.text());
    return result.json();
  };
  const { user } = await post('community/register', { name: '手势测试', email: randomUUID() + '@example.test', password: randomUUID() });
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const title = '排练答辩';
  await post('player/v1/domains/task.save', { title, dueDate: today });
  const current = () => suite.db.prepare('SELECT status FROM tasks WHERE owner_id=? AND title=?').get(user.id, title).status;
  const page = await context.newPage();
  const client = await context.newCDPSession(page);
  await page.addInitScript(() => {
    window.feedback = [];
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: ms => { window.feedback.push(ms); return true; } });
  });
  await page.goto(origin + '/player/');
  const home = page.getByRole('tabpanel', { name: '待办', exact: true });
  await home.getByText('右滑完成', { exact: true }).filter({ visible: true }).waitFor();
  const touch = (type, point) => client.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
  const first = async (row, fromRight = false) => {
    await row.scrollIntoViewIfNeeded();
    const box = await row.boundingBox();
    const point = { x: box.x + (fromRight ? box.width - 80 : 80), y: box.y + box.height / 2 };
    await touch('touchStart', point);
    return (dx, dy = 0) => touch('touchMove', { x: point.x + dx, y: point.y + dy });
  };
  const row = home.locator('.task-swipe-row').filter({ hasText: title });
  const ticks = () => page.evaluate(() => window.feedback);
  let move = await first(row);
  await move(38);
  await touch('touchEnd');
  assert.deepEqual(await ticks(), []);
  assert.equal(current(), 'open');
  move = await first(row);
  await move(15, 36);
  await touch('touchEnd');
  assert.deepEqual(await ticks(), []);
  assert.equal(current(), 'open');

  move = await first(row);
  await move(86);
  await row.getByText('松手完成').waitFor();
  assert.equal(current(), 'open');
  await move(48);
  await move(82);
  await touch('touchCancel');
  assert.deepEqual(await ticks(), [12]);
  assert.equal(current(), 'open');
  move = await first(row);
  await move(80);
  await move(36);
  await touch('touchEnd');
  assert.deepEqual(await ticks(), [12, 12]);
  assert.equal(current(), 'open');
  assert.equal(await page.getByRole('dialog').count(), 0);

  move = await first(row);
  await move(84);
  await touch('touchEnd');
  const undo = page.getByRole('button', { name: '撤销', exact: true });
  await undo.waitFor();
  assert.equal(current(), 'done');
  await undo.click();
  await row.waitFor();
  assert.equal(current(), 'open');
  await home.getByRole('button', { name: '查看全部待办' }).click();
  await page.getByRole('navigation', { name: '待办视图' }).getByRole('button', { name: '待处理' }).click();
  const listed = page.locator('.task-list-row').filter({ hasText: title });
  const complete = listed.getByRole('button', { name: '完成' + title, exact: true });
  await complete.waitFor();
  await page.evaluate(() => { window.__lingyiTaskSelection = () => window.feedback.push('native'); });
  move = await first(listed);
  await move(86);
  await touch('touchEnd');
  await listed.waitFor({ state: 'detached' });
  assert.equal(current(), 'done');
  assert.deepEqual(await ticks(), [12, 12, 12, 'native']);
  await undo.click();
  await complete.waitFor();
  await complete.focus();
  await complete.press('Enter');
  await listed.waitFor({ state: 'detached' });
  assert.equal(current(), 'done');
  assert.deepEqual(await ticks(), [12, 12, 12, 'native']);
  await undo.click();
  await page.locator('header').getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: /外观与操作/ }).click();
  await page.getByRole('radio', { name: '左手' }).check();
  await page.getByText('操作偏好已保存。').waitFor();
  await page.goto(origin + '/player/#today');
  await home.getByText('左滑完成', { exact: true }).filter({ visible: true }).waitFor();
  const [add, tabs] = await Promise.all([page.getByRole('button', { name: '新建待办' }).boundingBox(), page.getByRole('tablist').boundingBox()]);
  assert.ok(add.x > tabs.x + tabs.width, '左手布局将切换移到左端，新增移到右端');
  move = await first(row, true);
  await move(-86);
  await row.getByText('松手完成').waitFor();
  await touch('touchEnd');
  await undo.waitFor();
  assert.equal(current(), 'done');
});
