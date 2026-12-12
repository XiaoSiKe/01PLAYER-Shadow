import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { devices } from 'playwright-core';

export async function achievementsJourney(browser, address, register) {
  const context = await browser.newContext({ ...devices['iPhone 13'], reducedMotion:'reduce' });
  try {
    await register(context, address, '成就玩家', 'restored-achievements@01player.test');
    const origin = new URL(address).origin;
    async function post(route, data) {
      const response = await context.request.post(origin + '/api/player/v1/' + route, {
        headers: { Origin:origin, 'X-Player-Request':'1', 'Idempotency-Key':randomUUID() },
        data,
      });
      assert.ok(response.ok(), await response.text());
      return response.json();
    }
    await post('profile/save', { preferences:{ noticeFocus:'health' } });
    await post('health/log', { kind:'health', title:'记录此刻', details:{ life:75 } });
    const page = await context.newPage();
    await page.clock.install({ time: new Date() });
    const errors = [];
    const deliveries = [];
    page.on('request', request => { if (/\/rewards\/(pulse|ack)$/.test(request.url())) deliveries.push(request.url()); });
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(address + '#growth');
    await page.getByRole('region', { name:'生活概览' }).waitFor();
    assert.equal(await page.getByRole('group', {name:'成就解锁'}).count(), 0);
    await page.locator('header .shadow-return').click();
    const bar = page.getByRole('complementary', {name:'今日提醒'});
    const achievement = bar.getByRole('group', {name:'成就解锁'});
    const checkin = bar.getByRole('button', {name:'今日打卡', exact:true});
    await checkin.waitFor();
    await page.clock.fastForward(15000);
    assert.equal(await achievement.count(), 0);
    assert.deepEqual(deliveries, [], '打卡期间不领用或确认成就通知');
    await checkin.click();
    const receipt = bar.getByRole('status').getByText(/已坚持打卡 \d+ 天/);
    await receipt.waitFor();
    await page.clock.fastForward(1000);
    assert.ok(await receipt.isVisible());
    assert.equal(await achievement.count(),0);
    await page.clock.fastForward(1000);
    await bar.waitFor({state:'detached'});
    await page.clock.fastForward(15000);
    assert.equal(await bar.count(),0,'解锁和健康自评不占用首页提醒栏');
    assert.deepEqual(deliveries, [], '首页不领用或确认未展示的成就');
    assert.equal(await page.locator('.reward-popup[data-kind=achievement]').count(), 0);
    assert.equal(await page.locator('.topbar').getByRole('button', {name:'成就图鉴'}).count(), 0);
    assert.equal(new URL(page.url()).hash, '#today');
    await page.goto(address + '#badges');
    const book = page.getByRole('region', {name:'成就图鉴'});
    await book.waitFor();
    await book.locator('.reward-row[data-unlocked=true]').nth(1).waitFor({state:'attached'});
    assert.equal(await book.locator('.reward-row').count(), 98);
    assert.equal(await book.locator('.reward-row[data-unlocked=true]').count(), 2);
    await book.getByRole('button', {name:'已解锁', exact:true}).click();
    assert.equal(await book.locator('.reward-row').count(), 2);
    assert.deepEqual(await book.locator('.reward-copy strong').allTextContents(), ['留个点', '此刻的刻度']);
    for (const title of ['留个点', '此刻的刻度']) {
      const row = book.locator('.reward-row').filter({hasText:title});
      await row.locator('summary').click();
      await row.locator('.reward-detail time[datetime]').waitFor();
    }
    await book.getByRole('button', {name:'未解锁', exact:true}).click();
    assert.equal(await book.locator('.reward-row').count(), 96);
    await book.getByRole('button', {name:'已解锁', exact:true}).click();
    for (const [width,height] of [[320,640], [390,844], [699,900], [1280,800]]) {
      await page.setViewportSize({width,height});
      const box = await book.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width + 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    }
    // Old clients still use the delivery API. The new home must leave it untouched.
    const {notice} = await post('rewards/pulse',{interactive:false});
    assert.deepEqual(notice.items.map(item=>item.title), ['留个点', '此刻的刻度']);
    assert.ok((await post('rewards/ack',{id:notice.id})).ok);
    assert.equal((await post('rewards/pulse',{interactive:false})).notice,null);
    await page.locator('header .shadow-return').click();
    await page.reload();
    await page.getByRole('heading',{name:'成就玩家',exact:true}).waitFor();
    assert.equal(await bar.count(), 0);
    assert.deepEqual(deliveries, []);
    const state = await (await context.request.get(origin + '/api/player/v1/state')).json();
    assert.equal(state.domains.achievements.filter(item => item.unlocked).length, 2);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}
