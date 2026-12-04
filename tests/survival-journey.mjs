import assert from 'node:assert/strict';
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
    const chapter = bar.getByRole('group',{name:'状态事件'});
    await money('30');
    assert.equal(await page.getByRole('group',{name:'状态事件'}).count(),0);
    await page.locator('header .shadow-return').click();
    await click(bar,'今日打卡');
    await chapter.getByText('卸下行囊').waitFor();
    await click(chapter, '下一条提醒');
    await page.goto(address + '#health');
    await health('15');
    await page.locator('header .shadow-return').click();
    await chapter.getByText('任务目标《存活》').waitFor();
    await chapter.getByText('即将到达新副本').waitFor();
    await capture('survival-chapter.png');
    await chapter.getByText('查看我的记录 ›',{exact:true}).click();
    await health('45');
    await money('250');
    await page.waitForURL(/#health$/);
    assert.equal(await page.getByRole('group', { name: '获得隐藏成就' }).count(), 0);
    await page.locator('header .shadow-return').click();
    const achievement = page.locator('.home-notice').getByRole('group', { name:'获得隐藏成就' });
    await achievement.getByText('自己的救世主', { exact:true }).waitFor();
    assert.equal(await page.locator('.reward-popup[data-kind=achievement]').count(), 0);
    await achievement.getByRole('button', { name:/自己的救世主/ }).press('Enter');
    await achievement.waitFor({ state:'hidden' });
    assert.equal(new URL(page.url()).hash, '#today');
    await page.goto(address + '#badges');
    await page.locator('.reward-chapter-entry[data-achievement=own-savior]').waitFor();
    const exported = await (await context.request.get(new URL('/api/player/v1/export', address).href)).json();
    assert.deepEqual(exported.records.supply_reports.map((r) => r.available_cents), [3000, 25000]);
  } finally {
    await context.close();
  }
}
