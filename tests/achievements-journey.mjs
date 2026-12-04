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
    }
    await post('profile/save', { preferences:{ noticeFocus:'health' } });
    await post('health/log', { kind:'health', title:'记录此刻', details:{ life:75 } });
    const page = await context.newPage();
    await page.clock.install({ time: new Date() });
    const errors = [];
    const acknowledged = [];
    page.on('request', request => { if (request.url().endsWith('/rewards/ack')) acknowledged.push(request.postDataJSON().id); });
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
    assert.deepEqual(acknowledged, [], '打卡遮住成就时不确认未展示的通知');
    await checkin.click();
    const receipt = bar.getByRole('status').getByText(/已坚持打卡 \d+ 天/);
    await receipt.waitFor();
    await page.clock.fastForward(1000);
    assert.ok(await receipt.isVisible());
    assert.equal(await achievement.count(),0);
    await page.clock.fastForward(1000);
    const first = achievement.getByRole('button', {name:/留个点/});
    await first.waitFor();
    await page.clock.fastForward(15000);
    assert.equal(await first.isVisible(), true, '尚未翻阅的成就不会耗时消失');
    assert.equal(await bar.getByRole('button').count(), 1);
    assert.equal(await first.getAttribute('aria-description'), '下一条提醒');
    assert.equal(await page.locator('.reward-popup[data-kind=achievement]').count(), 0);
    assert.equal(await page.locator('.topbar').getByRole('button', {name:'成就图鉴'}).count(), 0);
    await first.getByText('留个点', {exact:true}).click();
    const second = achievement.getByRole('button', {name:/此刻的刻度/});
    const glyph = second.locator('svg').last();
    await glyph.waitFor();
    const [row, refresh] = await Promise.all([second.boundingBox(), glyph.boundingBox()]);
    assert.ok(refresh.x > row.x + row.width / 2, '成就沿用通知右侧的刷新图标');
    await glyph.click();
    const reminder = bar.getByText('今日健康自评 · 75 / 100', {exact:true});
    await reminder.waitFor();
    assert.equal(new URL(page.url()).hash, '#today');
    assert.equal(await achievement.count(), 0, '查看完待展示成就后回到首条日常提醒');
    assert.equal(await bar.getByRole('button').count(), 0, '单条日常提醒只展示文本');
    await page.goto(address + '#badges');
    const book = page.getByRole('region', {name:'成就图鉴'});
    await book.waitFor();
    await book.locator('.reward-row[data-unlocked=true]').nth(1).waitFor({state:'attached'});
    assert.equal(await book.locator('.reward-row').count(), 98);
    assert.equal(await book.locator('.reward-row[data-unlocked=true]').count(), 2);
    await book.getByRole('button', {name:'已解锁', exact:true}).click();
    assert.equal(await book.locator('.reward-row').count(), 2);
    await book.getByRole('button', {name:'未解锁', exact:true}).click();
    assert.equal(await book.locator('.reward-row').count(), 96);
    await page.locator('header .shadow-return').click();
    for (const [width,height] of [[320,640], [390,844], [699,900], [1280,800]]) {
      await page.setViewportSize({width,height});
      await reminder.waitFor();
      const box = await bar.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width + 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    }
    const nextPulse = page.waitForResponse(response => response.url().endsWith('/rewards/pulse') && response.ok());
    await page.reload();
    await reminder.waitFor();
    assert.equal((await (await nextPulse).json()).notice, null, '已确认的解锁不因刷新而重放');
    assert.equal(await achievement.count(), 0);
    const state = await (await context.request.get(origin + '/api/player/v1/state')).json();
    assert.equal(state.domains.achievements.filter(item => item.unlocked).length, 2);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}
