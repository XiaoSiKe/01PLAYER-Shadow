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
    const notice = page.getByRole('complementary', { name:'今日提醒' });
    const checkin = button(notice, '今日打卡');
    await checkin.click();
    await checkin.waitFor({state:'hidden'});
    await page.goto(address + '#me');
    await page.getByRole('region', {name:'个人资料',exact:true}).getByText('已坚持打卡 1 天', {exact:true}).waitFor();
    await page.reload();
    await page.getByRole('region', {name:'个人资料',exact:true}).getByText('已坚持打卡 1 天', {exact:true}).waitFor();
    await page.goto(address + '#today');
    await openOverview(page);
    const character = page.getByRole('region', { name: '玩家角色', exact: true });
    await character.getByRole('heading', { name: '晨跑玩家' }).waitFor();
    assert.equal(await button(page, '今日打卡').count(), 0);
    const rollover = await context.newPage();
    const { personal } = await (await context.request.get(new URL('/api/player/v1/state', address).href)).json();
    await rollover.clock.install({ time: new Date(personal.today + 'T23:59:00+08:00') });
    await rollover.goto(address + '#today');
    await rollover.locator('.app[data-session-name="晨跑玩家"]').waitFor();
    await rollover.getByRole('heading', { name:'晨跑玩家', exact:true }).waitFor();
    const nextDayCheckin = button(rollover.getByRole('complementary', { name:'今日提醒' }), '今日打卡');
    assert.equal(await nextDayCheckin.count(), 0);
    await rollover.clock.fastForward(61000);
    await nextDayCheckin.waitFor();
    await rollover.close();
    await page.goto(address + '#knowledge');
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
