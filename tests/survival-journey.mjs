import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { devices } from 'playwright-core';

export async function survivalJourney(browser, address, register, captureDir) {
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
  try {
    await register(context, address, '点灯玩家', 'lantern@01player.test');
    const page = await context.newPage();
    await page.goto(address + '#health');
    const dialog = page.getByRole('dialog');
    const click = (scope, name) => scope.getByRole('button', { name, exact: true }).click();
    async function save() {
      await click(dialog, '保存');
      await dialog.waitFor({ state: 'hidden' });
    }
    async function money(balance) {
      await page.evaluate(() => { location.hash = 'ledger'; });
      await click(page, balance === '30' ? '设置起始余额' : '校准余额');
      await dialog.getByLabel('当前可用余额（元）').fill(balance);
      await dialog.getByLabel('每日必要开销（元）').fill('30');
      await save();
      await page.evaluate(() => { location.hash = 'health'; });
      await page.waitForURL(/#health$/);
    }
    async function health(score) {
      await click(page, '记录此刻状态');
      await dialog.locator('[name=life]').fill(score);
      await save();
    }
    async function capture(name) {
      if (!captureDir) return;
      mkdirSync(captureDir, { recursive: true });
      await page.screenshot({ path: join(captureDir, name), animations: 'disabled' });
    }
    const bar = page.getByRole('complementary',{name:'今日提醒'});
    // Seed chapter history through the existing delivery protocol used by older clients.
    const origin = new URL(address).origin;
    async function reward(action, data) {
      const response = await context.request.post(origin + '/api/player/v1/rewards/' + action, {
        headers: { Origin:origin, 'X-Player-Request':'1', 'Idempotency-Key':randomUUID() }, data,
      });
      assert.ok(response.ok(), await response.text());
      return response.json();
    }
    async function chapter(title) {
      const { notice } = await reward('pulse', {interactive:false});
      assert.equal(notice.kind, 'chapter');
      assert.equal(notice.title, title);
      assert.ok((await reward('ack', {id:notice.id})).ok);
      return notice;
    }
    await money('30');
    assert.equal(await page.getByRole('group',{name:'状态事件'}).count(),0);
    await page.locator('header .shadow-return').click();
    await click(bar,'今日打卡');
    await bar.getByRole('status').waitFor();
    await bar.waitFor({state:'detached'});
    await chapter('卸下行囊');
    await page.goto(address + '#health');
    await health('15');
    assert.equal((await chapter('任务目标《存活》')).eyebrow, '即将到达新副本');
    await page.goto(address + '#badges');
    await page.reload();
    await page.locator('.reward-chapter-entry').getByText('任务目标《存活》',{exact:true}).waitFor();
    await capture('survival-chapter.png');
    await page.goto(address + '#health');
    await health('45');
    await money('250');
    await page.waitForURL(/#health$/);
    assert.equal(await page.getByRole('group', { name: '获得隐藏成就' }).count(), 0);
    await page.locator('header .shadow-return').click();
    await page.getByRole('heading',{name:'点灯玩家',exact:true}).waitFor();
    assert.equal(await bar.count(),0);
    assert.equal(await page.locator('.reward-popup[data-kind=achievement]').count(), 0);
    assert.equal(new URL(page.url()).hash, '#today');
    await page.goto(address + '#badges');
    const achievement = page.locator('.reward-chapter-entry[data-achievement=own-savior]');
    await achievement.getByText('自己的救世主', { exact:true }).waitFor();
    await achievement.locator('time[datetime]').waitFor();
    assert.equal(await page.getByText('进行中的副本').count(),0);
    const exported = await (await context.request.get(new URL('/api/player/v1/export', address).href)).json();
    assert.deepEqual(exported.records.supply_reports.map((r) => r.available_cents), [3000, 25000]);
  } finally {
    await context.close();
  }
}
