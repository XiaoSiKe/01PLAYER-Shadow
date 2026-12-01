import { openOverview } from './player-ui.mjs';
import assert from 'node:assert/strict';
import { devices } from 'playwright-core';

const button = (page, name) => page.getByRole('button', { name, exact: true });

export async function personalJourney(browser, address, registerMobile) {
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  try {
    await registerMobile(context, address, '晨跑玩家', 'personal-journey@01player.test');
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    await page.goto(address + '#today');
    await openOverview(page);
    const character = page.getByRole('region', { name: '玩家角色', exact: true });
    await character.getByRole('heading', { name: '晨跑玩家' }).waitFor();
    await button(page, '今日打卡').click();
    await button(page, '今日已打卡').waitFor();
    assert.equal(await button(page, '今日已打卡').isDisabled(), true);
    await page.getByText('已连续 1 天', { exact: true }).waitFor();
    await page.getByRole('navigation').getByRole('button', { name: '生活', exact: true }).click();
    await page.getByRole('link', { name: /我的衣橱/ }).click();
    await page.getByRole('radio', { name: '田径夹克' }).check();
    await page.getByRole('radio', { name: '运动遮阳帽' }).check();
    await button(page, '穿上这套').click();
    await page.getByText('装扮已保存', { exact: true }).waitFor();
    await page.goto(address + '#today');
    await openOverview(page);
    await character.getByText('田径夹克', { exact: true }).waitFor();
    assert.ok(await character.locator('path[fill="#adccc2"]').count(), '首页人物显示帽檐');
    await page.getByRole('navigation').getByRole('button', { name: '生活', exact: true }).click();
    await page.getByRole('link', { name: /个人知识库/ }).click();
    await page.getByLabel('选择 PDF、DOCX、TXT、Markdown 或 JSON 文件')
      .setInputFiles({ name: '晨跑备忘.md', mimeType: 'text/markdown', buffer: Buffer.from('# 晨跑备忘\n带上水，出发后记录体感。') });
    await button(page, '预览资料').click();
    await page.getByRole('region', { name: '资料导入预览' }).getByText(/将新增/).waitFor();
    await button(page, '确认导入').click();
    await page.getByText('已导入 1 份，重复 0 份。').waitFor();
    await page.getByRole('button', { name: /晨跑备忘.*\.md/ }).click();
    await page.getByText('来源 · 晨跑备忘.md', { exact: false }).waitFor();
    await page.getByText('# 晨跑备忘 带上水，出发后记录体感。', { exact: true }).waitFor();
    await button(page, '返回资料列表').click();
    await page.getByLabel('资料正文').fill('# 晨跑备忘\n带上水，出发后记录体感。');
    await button(page, '预览资料').click();
    await page.getByRole('region', { name: '资料导入预览' }).getByText(/内容已存在/).waitFor();
    await button(page, '确认导入').click();
    await page.getByText('已导入 0 份，重复 1 份。').waitFor();
    await page.getByRole('button', { name: /晨跑备忘.*\.md/ }).click();
    await button(page, '删除资料').click();
    await button(page, '确认删除这份资料').click();
    await page.getByText('尚未导入资料。').waitFor();
  } finally {
    await context.close();
  }
}
