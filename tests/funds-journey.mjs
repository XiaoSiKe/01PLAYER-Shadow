import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { devices } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export async function fundsJourney(browser, address, register, captures) {
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
  try {
    await register(context, address, '账本玩家', 'ledger@01player.test');
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const button = name => page.getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    const total = page.getByLabel('月度收支');
    const account = page.getByRole('region', { name: '账本余额' });
    await page.goto(address + '#ledger');
    await button('设置起始余额').click();
    await dialog.getByLabel('当前可用余额（元）').fill('300');
    await dialog.getByLabel('每日必要开销（元）').fill('20');
    await button('保存').click();
    await account.getByText('¥300.00', { exact: true }).waitFor();
    async function entry(kind, category, amount, note) {
      await button('记一笔').click();
      await dialog.getByText(kind, { exact: true }).click();
      await dialog.getByText(category, { exact: true }).click();
      await dialog.getByLabel('金额（元）').fill(amount);
      await dialog.getByLabel('备注（选填）').fill(note);
      await button('保存').click();
      await dialog.waitFor({ state: 'hidden' });
      await page.locator('summary').filter({ hasText: note }).waitFor();
    }
    await entry('收入', '兼职', '80', '周末兼职');
    // A foreground state read started before this save may arrive after its receipt.
    const pendingState = Promise.withResolvers(), releaseState = Promise.withResolvers();
    await page.route('**/api/player/v1/state', async route => {
      const response = await route.fetch();
      pendingState.resolve();
      await releaseState.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await pendingState.promise;
    const reads = [];
    const countRead = req => {
      const path = new URL(req.url()).pathname;
      if (req.method() === 'GET' && ['/api/player/v1/state', '/api/player/v1/ledger'].includes(path)) reads.push(path);
    };
    page.on('request', countRead);
    try {
      await entry('支出', '餐饮', '18.50', '食堂午饭');
      assert.deepEqual(reads, [], '已提交的月结和新流水应直接使用回执');
    } finally {
      page.off('request', countRead);
      const released = page.waitForResponse(res => new URL(res.url()).pathname.endsWith('/v1/state'));
      releaseState.resolve();
      await released;
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await account.getByText('¥361.50', { exact: true }).waitFor();
    await total.getByText('¥18.50', { exact: true }).waitFor();
    await page.reload();
    await total.getByText('¥61.50', { exact: true }).waitFor();
    const meal = page.locator('details.ledger-entry').filter({ hasText: '食堂午饭' });
    await meal.locator('summary').click();
    await meal.getByRole('button', { name: '修改流水' }).click();
    assert.equal(await dialog.getByLabel('金额（元）').inputValue(), '18.5');
    await dialog.getByLabel('金额（元）').fill('16.25');
    await button('保存').click();
    await total.getByText('¥16.25', { exact: true }).waitFor();
    if (captures) {
      mkdirSync(captures, { recursive: true });
      for (const [name, viewport] of [['手机', { width: 390, height: 844 }], ['电脑', { width: 1280, height: 900 }]]) {
        await page.setViewportSize(viewport);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.screenshot({ path: join(captures, '生活费账本-' + name + '.png'), animations: 'disabled' });
      }
    }
    await button('上个月').click();
    await page.getByText('这个月还没有收支记录。').waitFor();
    const checking = Promise.withResolvers(), releaseCheck = Promise.withResolvers();
    await page.route('**/api/player/v1/ledger?*', async route => {
      checking.resolve();
      await releaseCheck.promise;
      await route.fulfill({ response: await route.fetch() });
    }, { times: 1 });
    await button('下个月').click();
    await checking.promise;
    try {
      await total.getByText('¥16.25', { exact: true }).waitFor();
      await meal.locator('summary').waitFor();
    } finally { releaseCheck.resolve(); }
    await meal.locator('summary').click();
    await meal.getByRole('button', { name: '删除流水' }).click();
    await button('确认删除').click();
    await account.getByText('¥380.00', { exact: true }).waitFor();
    await page.goto(address + '#today');
    await page.getByRole('region',{name:'个人信息'}).getByRole('button', { name: /如影随形.*零一灵感/ }).waitFor();
    assert.equal(await page.getByText('¥380.00', { exact: true }).count(), 0);
    const archive = await (await context.request.get(new URL('/api/player/v1/export', address).href)).json();
    assert.equal(archive.records.fund_entries.filter(r => r.kind === 'income').length, 1);
    assert.equal(archive.records.fund_entries.some(r => r.note === '食堂午饭'), false);
    await page.goto(address + '#ledger');
    await total.getByText('¥80.00', { exact: true }).first().waitFor();
    const origin = new URL(address).origin;
    const otherSave = await context.request.post(origin + '/api/player/v1/ledger/save', {
      headers: { Origin: origin, 'X-Player-Request': '1', 'Idempotency-Key': randomUUID() },
      data: { kind: 'expense', category: '日用', amount: 1, localDate: archive.records.fund_entries[0].local_date },
    });
    assert.ok(otherSave.ok());
    await page.route('**/api/player/v1/state', route => route.abort('internetdisconnected'));
    await button('上个月').click();
    await account.getByText('¥379.00', { exact: true }).waitFor();
    // Exercise the same cursor as a large month using a short first page.
    await page.route('**/api/player/v1/ledger?*', async route => {
      const response = await route.fetch(), first = await response.json();
      const [row] = first.rows;
      await route.fulfill({ response, json: { ...first, rows: [row], next: row.localDate + '.' + row.id } });
    }, { times: 1 });
    await button('下个月').click();
    await button('更早的流水').waitFor();
    const removed = await context.request.post(origin + '/api/player/v1/ledger/delete', {
      headers: { Origin: origin, 'X-Player-Request': '1', 'Idempotency-Key': randomUUID() },
      data: { id: (await otherSave.json()).id, version: 1 },
    });
    assert.ok(removed.ok());
    await page.route('**/api/player/v1/ledger?*cursor=*', route => route.abort('internetdisconnected'), { times: 1 });
    await button('更早的流水').click();
    await page.getByRole('alert').waitFor();
    await account.getByText('¥379.00', { exact: true }).waitFor();
    await button('更早的流水').click();
    await account.getByText('¥380.00', { exact: true }).waitFor();
    await total.getByText('¥0.00', { exact: true }).waitFor();
    assert.equal(await button('更早的流水').count(), 0);
    await page.unroute('**/api/player/v1/state');
    await page.setViewportSize({ width: 1280, height: 900 });
    for (const [route, entrance] of [
      ['growth', page.getByRole('link', { name: '生活费账本' })],
      ['health', page.getByRole('button', { name: /生活费账本/ })],
    ]) {
      const reads = [];
      const track = req => { if (new URL(req.url()).pathname.endsWith('/v1/ledger')) reads.push(req.url()); };
      page.on('request', track);
      try {
        await page.goto(address + '#' + route);
        await entrance.waitFor();
        assert.equal(reads.length, 0, '进入目录或首页不应提前读取私人账单');
        await entrance.click();
        await page.getByText('周末兼职', { exact: true }).waitFor();
        assert.equal(reads.length, 1, route + '入口只应读取一次当前月份');
      } finally { page.off('request', track); }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const today = archive.records.fund_entries.find(row => row.kind === 'opening').local_date;
    const previous = new Date(today.slice(0, 7) + '-01T00:00:00Z');
    previous.setUTCDate(0);
    const priorDay = previous.toISOString().slice(0, 10);
    const backdated = page.locator('details.ledger-entry').filter({ hasText: '补记车票' });
    await button('记一笔').click();
    await dialog.getByText('交通', { exact: true }).click();
    await dialog.getByLabel('金额（元）').fill('3');
    await dialog.getByLabel('备注（选填）').fill('补记车票');
    await dialog.getByLabel('记账日期').fill(priorDay);
    await button('保存').click();
    await backdated.locator('summary').waitFor();
    assert.equal(await page.locator('.ledger-month time').getAttribute('datetime'), priorDay.slice(0, 7));
    await total.getByText('¥3.00', { exact: true }).waitFor();
    await backdated.locator('summary').click();
    await backdated.getByRole('button', { name: '修改流水' }).click();
    await dialog.getByLabel('记账日期').fill(today);
    await button('保存').click();
    await dialog.waitFor({ state: 'hidden' });
    await backdated.locator('summary').waitFor();
    assert.equal(await page.locator('.ledger-month time').getAttribute('datetime'), today.slice(0, 7));
    await account.getByText('¥377.00', { exact: true }).waitFor();
    await backdated.locator('summary').click();
    await backdated.getByRole('button', { name: '修改流水' }).click();
    const latest = await (await context.request.get(origin + '/api/player/v1/ledger?month=' + today.slice(0, 7))).json();
    const ticket = latest.rows.find(row => row.note === '补记车票');
    assert.ok((await context.request.post(origin + '/api/player/v1/ledger/delete', {
      headers: { Origin: origin, 'X-Player-Request': '1', 'Idempotency-Key': randomUUID() },
      data: { id: ticket.id, version: ticket.version },
    })).ok());
    await page.route('**/api/player/v1/state', route => route.abort('internetdisconnected'));
    await button('保存').click();
    await dialog.getByText('这笔流水已删除或不存在。', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: '关闭' }).click();
    await account.getByText('¥380.00', { exact: true }).waitFor();
    assert.equal(await backdated.count(), 0);
    await total.getByText('¥0.00', { exact: true }).waitFor();
  } finally { await context.close(); }
}
