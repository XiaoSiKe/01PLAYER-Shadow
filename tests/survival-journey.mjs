import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { devices } from 'playwright-core';

export async function survivalJourney(browser, address, register, captureDir) {
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
  try {
    await register(context, address, '点灯玩家', 'lantern@01player.test');
    const page = await context.newPage();
    await page.goto(address + '#badges');
    await page.getByRole('region', { name: '成就图鉴' }).waitFor();
    assert.equal(await page.getByText('自己的救世主', { exact: true }).count(), 0);
    await page.goto(address + '#health');
    const dialog = page.getByRole('dialog');
    const click = (scope, name) => scope.getByRole('button', { name, exact: true }).click();
    async function save() {
      await click(dialog, '保存');
      await dialog.waitFor({ state: 'hidden' });
    }
    async function money(balance) {
      const row = page.getByRole('button', { name: /生活费账本/ });
      await row.filter({ hasNotText: '正在读取' }).click();
      await click(page, balance === '30' ? '设置起始余额' : '校准余额');
      await dialog.getByLabel('当前可用余额（元）').fill(balance);
      await dialog.getByLabel('每日必要开销（元）').fill('30');
      await save();
      await page.getByRole('button', {name:'返回健康记录'}).click();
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
    const chapter = page.getByRole('complementary', { name: '状态事件' });
    await money('30');
    await chapter.getByText('卸下行囊').waitFor();
    await click(chapter, '收起提示');
    await health('15');
    await chapter.getByText('任务目标《存活》').waitFor();
    await chapter.getByText('即将到达新副本').waitFor();
    await capture('survival-chapter.png');
    await click(chapter, '查看我的记录');
    await health('45');
    await money('250');
    const award = page.getByRole('complementary', { name: '获得隐藏成就' });
    await award.getByText('自己的救世主', { exact: true }).waitFor();
    await award.getByText('当你意识到世界上根本不存在什么救世主，真正的救世主就在这一刻降临了。').waitFor();
    await capture('survival-award.png');
    await click(award, '查看成就');
    await page.waitForURL(/#badges$/);
    const book = page.getByRole('region', { name: '成就图鉴' });
    await book.getByText('自己的救世主', { exact: true }).waitFor();
    await page.reload();
    await book.getByText('自己的救世主', { exact: true }).waitFor();
    const exported = await (await context.request.get(new URL('/api/player/v1/export', address).href)).json();
    assert.deepEqual(exported.records.supply_reports.map((r) => r.available_cents), [3000, 25000]);
    assert.equal(exported.records.reward_unlocks.filter((r) => r.achievement_id === 'own-savior').length, 1);
  } finally {
    await context.close();
  }
}
