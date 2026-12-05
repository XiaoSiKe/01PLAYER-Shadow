import { dateLabel } from '../src/calendar-labels.js';
import { adjacentDay } from '../shared/calendar-week.js';
import { openSettings } from './player-ui.mjs';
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
  const nextTitle = '准备讲义', thirdTitle = '检查投影';
  for (const name of [title, nextTitle, thirdTitle])
    await post('player/v1/domains/task.save', { title: name, dueDate: today });
  const current = () => suite.db.prepare('SELECT status FROM tasks WHERE owner_id=? AND title=?').get(user.id, title).status;
  const page = await context.newPage();
  const client = await context.newCDPSession(page);
  await page.addInitScript(() => {
    window.feedback = [];
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: ms => { window.feedback.push(ms); return true; } });
  });
  await page.goto(origin + '/player/');
  const home = page.getByRole('region', {name:'计划',exact:true});
  await post('player/v1/domains/task.save',{title:'隔日计划卡',dueDate:adjacentDay(today,1)});
  await home.getByRole('button', { name: title, exact: true }).waitFor();
  assert.equal(await home.getByText('右滑完成', { exact: true }).count(), 0);
  const touch = (type, point) => client.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
  const first = async (row, fromRight = true) => {
    await row.scrollIntoViewIfNeeded();
    const box = await row.boundingBox();
    const point = { x: box.x + (fromRight ? box.width - 80 : 80), y: box.y + box.height / 2 };
    await touch('touchStart', point);
    return (dx, dy = 0) => touch('touchMove', { x: point.x + dx, y: point.y + dy });
  };
  const row = home.locator('.task-swipe-row').filter({ hasText: title });
  const ticks = () => page.evaluate(() => window.feedback);
  const topCheck = home.getByRole('button', { name: '完成' + title, exact: true });
  const next = home.getByRole('button', { name: nextTitle, exact: true });
  const third = home.getByRole('button', { name: thirdTitle, exact: true });
  await third.waitFor();
  assert.equal(await home.getByRole('button',{name:/查看今天全部计划/}).count(),0);
  const [topBounds, nextBounds] = await Promise.all([topCheck.boundingBox(), next.boundingBox()]);
  const rowDistance = nextBounds.y - topBounds.y;
  assert.ok(rowDistance > 30);
  const releaseFailure = Promise.withResolvers();
  await page.route('**/domains/task.save', async route => {
    await releaseFailure.promise;
    await route.fulfill({ status: 400, json: { error: '本次修改未保存' } });
  }, { times: 1 });
  try {
    // Record the second title's real screen position while the first write is pending.
    await next.evaluate((button, distance) => {
      const list = button.closest('ul');
      const offset = () => button.getBoundingClientRect().top - list.getBoundingClientRect().top;
      const from = offset(), deadline = performance.now() + 3000;
      window.taskRise = new Promise(resolve => {
        let between = false;
        function sample() {
          const travel = from - offset();
          if (travel > 1 && travel < distance - 1) between = true;
          if (travel >= distance - 1 || performance.now() >= deadline) resolve({ travel, between });
          else requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      });
    }, rowDistance);
    await topCheck.tap();
    const rise = await page.evaluate(() => window.taskRise);
    assert.ok(rise.between && Math.abs(rise.travel - rowDistance) <= 1, '第二条应经过中间位置上移到首行：' + JSON.stringify(rise));
    await third.waitFor({ timeout: 2500 });
    await topCheck.waitFor({ state: 'hidden', timeout: 2500 });
    assert.equal(current(), 'open', '列表已补位时，慢网请求仍未提交');
  } finally {
    releaseFailure.resolve();
  }
  await topCheck.waitFor();
  await third.waitFor();
  assert.equal(current(), 'open', '失败时恢复原行');
  assert.equal(await page.locator('.toast').count(), 0);
  let move = await first(row);
  await move(-38);
  await touch('touchEnd');
  assert.deepEqual(await ticks(), []);
  assert.equal(current(), 'open');
  move = await first(row);
  await move(15, 36);
  await touch('touchEnd');
  assert.deepEqual(await ticks(), []);
  assert.equal(current(), 'open');

  move = await first(row);
  await move(-86);
  await row.locator('.task-swipe-indicator svg').waitFor();
  assert.equal(current(), 'open');
  await move(-48);
  await move(-82);
  await touch('touchCancel');
  assert.deepEqual(await ticks(), [12]);
  assert.equal(current(), 'open');
  move = await first(row);
  await move(-80);
  await move(-36);
  await touch('touchEnd');
  assert.deepEqual(await ticks(), [12, 12]);
  assert.equal(current(), 'open');
  assert.equal(await page.getByRole('dialog').count(), 0);

  move = await first(row);
  await move(-84);
  const homeRefresh = page.waitForResponse(r => r.url().endsWith('/player/v1/state') && r.ok());
  await touch('touchEnd');
  await homeRefresh;
  await row.waitFor({ state: 'hidden' });
  await third.waitFor();
  assert.equal(current(), 'done');
  assert.equal(await page.locator('.toast').count(), 0, '手机首页完成待办没有底部提示');
  const undo = page.getByRole('button', { name: '撤销', exact: true });
  await post('player/v1/domains/task.save', {title:'归档旧计划', dueDate:'2020-01-01', status:'done'});
  await post('player/v1/domains/task.save', {title:'归档无日期计划', status:'done'});
  await page.getByRole('banner').getByRole('button',{name:'日历',exact:true}).click();
  const tabs = page.getByRole('navigation', { name: '计划视图' });
  await page.locator('.agenda-day[aria-current=date]').waitFor();
  await touch('touchStart', { x:74, y:380 });
  for (let x = 90; x <= 218; x += 16) await touch('touchMove', { x, y:382 });
  await touch('touchEnd');
  const menu = page.getByRole('dialog', { name:'计划菜单' });
  const monthGrid = menu.locator('.agenda-month-grid');
  await monthGrid.getByRole('button',{name:today,exact:true}).waitFor();
  const selectedDate = menu.getByRole('button',{name:'查看'+today+'的计划',exact:true});
  await menu.locator('.calendar-summary-item').getByText(nextTitle,{exact:true}).waitFor();
  await selectedDate.click();
  const pager = page.getByRole('region',{name:'按天翻阅计划'});
  const nextCard = pager.locator('.agenda-day-sheet[data-date="'+adjacentDay(today,1)+'"] .task-list-row').filter({hasText:'隔日计划卡'});
  await nextCard.waitFor({state:'attached'});
  await nextCard.evaluate(el=>{window.adjacentPlanCard=el;});
  const bounds = await pager.boundingBox();
  const swipeDay = async direction => {
    const x = bounds.x + bounds.width * (direction > 0 ? .85 : .15);
    const y = bounds.y + bounds.height * .82;
    await touch('touchStart',{x,y});
    for (let i=1; i<=10; i++) await touch('touchMove',{x:x - direction * bounds.width * .065 * i,y});
    await touch('touchEnd');
  };
  for (const [offset,direction] of [[1,1],[2,1],[3,1],[2,-1],[1,-1],[0,-1],[-1,-1],[-2,-1],[-3,-1]]) {
    await swipeDay(direction);
    const expected = '#tasks?date=' + adjacentDay(today,offset);
    await page.waitForURL(url => url.hash === expected, {timeout:5000}).catch(async cause => {
      const trace=await pager.evaluate(el=>({left:el.scrollLeft,width:el.clientWidth,rect:el.getBoundingClientRect().toJSON(),sheets:[...el.children].map(child=>child.offsetLeft),hit:document.elementFromPoint(el.getBoundingClientRect().x+el.clientWidth*.5,el.getBoundingClientRect().y+el.clientHeight*.82)?.className}));
      throw new Error(expected+' / '+new URL(page.url()).hash+' '+JSON.stringify(trace)+' start '+ JSON.stringify(bounds),{cause});
    });
    if (offset===1 && direction===1) {
      await page.waitForFunction(()=>document.querySelector('.agenda-day-sheet:not([inert])')?.dataset.date===location.hash.split('date=')[1]);
      assert.ok(await nextCard.evaluate(el=>el===window.adjacentPlanCard && getComputedStyle(el,'::after').content==='none' &&
        getComputedStyle(el).borderBottomWidth==='0px' && getComputedStyle(el).borderRadius!=='0px'));
    }
  }
  const returnToday = page.getByRole('button',{name:'回到今天',exact:true});
  assert.equal(await returnToday.innerText(),'');
  assert.equal(await returnToday.getAttribute('data-direction'),'down');
  await returnToday.click();
  await page.waitForURL(url => url.hash === '#tasks?date=' + today);
  await page.getByRole('button',{name:'返回时间线',exact:true}).click();
  await page.waitForURL(url => url.hash === '#tasks');
  await page.getByRole('banner').getByRole('button',{name:'计划菜单'}).click();
  assert.equal(await menu.getByRole('navigation').count(),0);
  assert.equal(await menu.getByRole('button',{name:'聊天记录'}).count(),0);
  assert.equal(await menu.getByRole('button',{name:'关闭',exact:true}).count(),0);
  const wheelBox = await menu.locator('.calendar-rail .agenda-stream').boundingBox();
  const x = wheelBox.x + wheelBox.width*.75, y = wheelBox.y + wheelBox.height*.5;
  await touch('touchStart',{x,y});
  for (let i=1; i<=8; i++) await touch('touchMove',{x:x-i*14,y});
  await touch('touchEnd');
  await menu.waitFor({state:'hidden'});
  await page.getByRole('banner').getByRole('button',{name:'添加计划',exact:true}).click();
  await page.getByRole('button',{name:'添加课表',exact:true}).click();
  await page.getByRole('group',{name:'课表导入方式'}).waitFor();
  await page.getByRole('button',{name:'返回计划',exact:true}).click();
  await tabs.getByRole('button', { name: '已完成' }).click();
  const archive = page.locator('.task-completed-date');
  await archive.getByRole('heading',{name:dateLabel(today,true),exact:true}).waitFor();
  assert.deepEqual(await archive.locator('h3').allTextContents(), [dateLabel(today,true), dateLabel('2020-01-01',true), '未定日期']);
  const completedToday = archive.filter({has:page.getByRole('heading',{name:dateLabel(today,true),exact:true})});
  await completedToday.locator('.task-open').filter({hasText:title}).click();
  const editor = page.getByRole('dialog', { name: '修改计划' });
  await editor.getByRole('button', { name: '删除', exact: true }).waitFor();
  assert.equal(await editor.getByRole('button', { name:'恢复为计划', exact:true }).count(),0);
  await editor.getByRole('button', { name:'关闭', exact:true }).click();
  await editor.waitFor({ state: 'hidden' });
  await completedToday.getByRole('button', { name:'恢复'+title, exact:true }).click();
  await completedToday.getByRole('button', { name:'恢复'+title, exact:true }).waitFor({state:'hidden'});
  assert.equal(current(), 'open');
  await tabs.getByRole('button', { name: '待处理' }).click();
  const listed = page.locator('.task-list-row').filter({ hasText: title });
  const complete = listed.getByRole('button', { name: '完成' + title, exact: true });
  await complete.waitFor();
  await page.evaluate(() => { window.__lingyiTaskSelection = () => window.feedback.push('native'); });
  move = await first(listed);
  await move(-86);
  await touch('touchEnd');
  await listed.waitFor({ state: 'detached' });
  assert.equal(current(), 'done');
  assert.deepEqual(await ticks(), [12, 12, 12, 'native']);
  assert.equal(await undo.count(),0);
  await tabs.getByRole('button',{name:'已完成'}).click();
  await page.getByRole('button',{name:'恢复'+title,exact:true}).click();
  await tabs.getByRole('button',{name:'待处理'}).click();
  await complete.waitFor();
  await complete.focus();
  await complete.press('Enter');
  await listed.waitFor({ state: 'detached' });
  assert.equal(current(), 'done');
  assert.deepEqual(await ticks(), [12, 12, 12, 'native']);
  assert.equal(await undo.count(),0);
  await tabs.getByRole('button',{name:'已完成'}).click();
  await page.getByRole('button',{name:'恢复'+title,exact:true}).click();
  await tabs.getByRole('button',{name:'待处理'}).click();
  await openSettings(page);
  await page.getByRole('button', { name: /^应用外观/ }).click();
  await page.getByRole('radio', { name: '左手' }).check();
  await page.getByText('操作偏好已保存。').waitFor();
  await page.goto(origin + '/player/#today');
  await home.getByRole('button', { name: title, exact: true }).waitFor();
  assert.equal(await home.getByText('左滑完成', { exact: true }).count(), 0);
  const [add, homeTabs] = await Promise.all([page.getByRole('button', { name: '新建计划' }).boundingBox(), home.getByRole('button',{name:'计划',exact:true}).boundingBox()]);
  assert.ok(add.x > homeTabs.x + homeTabs.width, '左手布局将标题移到左端，新增移到右端');
  move = await first(row, true);
  await move(-86);
  await row.locator('.task-swipe-indicator svg').waitFor();
  const leftRefresh = page.waitForResponse(r => r.url().endsWith('/player/v1/state') && r.ok());
  await touch('touchEnd');
  await leftRefresh;
  await row.waitFor({ state: 'hidden' });
  assert.equal(current(), 'done');
  assert.equal(await undo.count(), 0);
});
