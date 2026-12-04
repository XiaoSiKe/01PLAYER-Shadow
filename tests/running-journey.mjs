import { openOverview } from './player-ui.mjs';
import assert from 'node:assert/strict';
import { devices } from 'playwright-core';

const button = (scope, name) =>
  scope.getByRole('button', { name, exact: true });

async function verifyLongPauseAndQueue(page, context, address, owner) {
  await page.goto(address);
  await openOverview(page);
    await button(page, '去跑步').click();
    await page.waitForURL('**/#running');
  await button(page, '开始跑步').waitFor();
  await context.setOffline(true);
  const day = 86400000, start = Date.now() - 31 * day;
  // The index returns these snapshots in ID order. The first is irreparable,
  // the second has only a legacy late finish stamp, and the third is still paused.
  const ids = [1, 2, 3].map(n => '00000000-1234-4321-8765-' + String(n).padStart(12, '0'));
  await page.evaluate(async ({ owner, start, day, ids }) => {
    const opened = indexedDB.open('01player-foreground-runs');
    const db = await new Promise((resolve, reject) => {
      opened.onsuccess = () => resolve(opened.result);
      opened.onerror = () => reject(opened.error);
    });
    const tx = db.transaction('runs', 'readwrite');
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    for (const [index, id] of ids.entries()) {
      const end = start + (index === 0 ? 31 * day : 60000);
      tx.objectStore('runs').put({
        owner, id, status: index === 2 ? 'paused' : 'finished', timezone: 'UTC',
        segments: [{ start, end }], endedAt: start + 31 * day,
        pointCount: 0, distanceMeters: 0, last: null,
      });
    }
    await done;
    db.close();
    document.dispatchEvent(new Event('visibilitychange'));
  }, { owner, start, day, ids });
  await button(page, '继续跑步').click();
  await page.getByRole('alert').filter({ hasText: '本场已达 30 天上限，请先结束并保存。' }).waitFor();
  await button(page, '结束跑步').click();
  await button(page, '确认结束并保存').click();
  await page.getByText('3 场已保存在设备，等待同步。').waitFor();
  await context.setOffline(false);
  await page.getByText('1 场跑步尚未同步，原始记录已保留在本机。单场跑步不能跨越 30 天。').waitFor();
  await page.getByText('1 场已保存在设备，等待同步。').waitFor();
  const list = await (await context.request.get(new URL('/api/player/v1/runs', address).href)).json();
  assert.ok(!list.records.some(run => run.runId === ids[0]));
  for (const id of ids.slice(1)) {
    const run = list.records.find(row => row.runId === id);
    assert.equal(run.activeSeconds, 60);
    assert.equal(Date.parse(run.endedAt), start + 30 * day);
  }
}

export async function runningJourney(browser, address, register) {
  const context = await browser.newContext({
    ...devices['iPhone 13'],
    locale: 'zh-CN',
  });
  try {
    await register(context, address, '跑步验收', 'runner@01player.test');
    // Only GPS is simulated. IndexedDB, offline transitions, HTTP and SQLite are real.
    await context.addInitScript(() => {
      let listener;
      Object.defineProperty(navigator, 'geolocation', {
        value: {
          watchPosition(fn) {
            listener = fn;
            return 1;
          },
          clearWatch() {
            listener = undefined;
          },
        },
      });
      window.sendRunFix = (lat) =>
        listener?.({
          timestamp: Date.now(),
          coords: { latitude: lat, longitude: 106, accuracy: 3 },
        });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const origin = new URL(address).origin + '/api/player/v1/';
    await page.goto(address);
    await openOverview(page);
    await button(page, '去跑步').click();
    await page.waitForURL('**/#running');
    await button(page, '开始跑步').click();
    await button(page, '暂停跑步').waitFor();
    await page.evaluate(() => window.sendRunFix(30));
    await page.waitForTimeout(650);
    await page.evaluate(() => window.sendRunFix(30.00005));
    const pace = page.locator('.run-numbers > div').filter({ hasText: '当前配速' }).locator('strong');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.run-numbers strong')).some(n => n.textContent.includes('′')));
    assert.match(await pace.innerText(), /′/);
    await button(page, '暂停跑步').click();
    await button(page, '继续跑步').waitFor();
    assert.equal(await pace.innerText(), '—');
    await page.reload();
    await button(page, '继续跑步').waitFor();
    await context.setOffline(true);
    await button(page, '继续跑步').click();
    await button(page, '暂停跑步').waitFor();
    await page.evaluate(() => window.sendRunFix(30.3));
    await page.waitForTimeout(650);
    await page.evaluate(() => window.sendRunFix(30.30005));
    await button(page, '结束跑步').click();
    await button(page, '确认结束并保存').click();
    await page.getByText('1 场已保存在设备，等待同步。').waitFor();
    // The server commits, then the acknowledgement is lost on the wire.
    await page.route(
      '**/runs/finish',
      async (route) => {
        const result = await route.fetch();
        assert.equal(result.status(), 200);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: '{',
        });
      },
      { times: 1 },
    );
    await context.setOffline(false);
    await page.getByText('没有收到完整的响应，请重试。').waitFor();
    await button(page, '重试同步').click();
    const history = page.getByRole('region', { name: '跑步记录' });
    await history.getByRole('button', { name: /跑步/ }).click();
    await page.getByRole('img', { name: '本页跑步轨迹' }).waitFor();
    await page.getByRole('table', { name: '每公里分段' }).getByText(/末段.*米/).waitFor();
    const list = await (await context.request.get(origin + 'runs')).json();
    assert.equal(list.records.length, 1);
    const run = list.records[0];
    assert.equal(run.pointCount, 4);
    assert.ok(
      run.distanceMeters >= 9 && run.distanceMeters <= 13,
      '暂停期间位移不可计入',
    );
    await page.goto(address + '#running');
    await page
      .getByRole('region', { name: '跑步记录' })
      .getByRole('button', { name: /跑步/ })
      .waitFor();
    await page.goto(address + '#health');
    await page.getByText(/跑步 1 场/).waitFor();
    const state = await (await context.request.get(origin + 'state')).json();
    assert.equal(
      state.health.weekly.running.distanceMeters,
      run.distanceMeters,
    );
    await verifyLongPauseAndQueue(page, context, address, state.player.id);
  } finally {
    await context.close();
  }
}
