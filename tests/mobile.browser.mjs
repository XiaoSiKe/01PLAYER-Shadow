import { openSettings } from './player-ui.mjs';
import { openOverview, waitForPlayer, waitForSession } from './player-ui.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { choose } from './choices.mjs';
import { devices } from 'playwright-core';
import { launchBrowser } from './browser.mjs';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { decisionJourney } from './decision-journey.mjs';
import { runningJourney } from './running-journey.mjs';
import { planningJourney } from './planning-journey.mjs';
import { guestHomeJourney } from './guest-home-journey.mjs';
import { subscriptionJourney } from './subscription-journey.mjs';
import { pageMotionJourney } from './page-motion-journey.mjs';
import { lifeJourney } from './life-journey.mjs';
import { achievementsJourney } from './achievements-journey.mjs';
import { semesterJourney } from './schedule-journey.mjs';
import { personalJourney } from './personal-journey.mjs';
import { fundsJourney } from './funds-journey.mjs';
import { survivalJourney } from './survival-journey.mjs';
import { HIDDEN_EVENTS } from '../shared/reward-catalog.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const captures = process.env.PLAYER_CAPTURE_DIR;
const sample = join(root, 'examples', 'hevy-workouts.csv');
const account = {
  name: '手机体验玩家',
  email: 'acceptance@01player.test',
  password: 'mobile-ui-testing-password',
};

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const directory = (page) => page.getByRole('region', { name: '全部模块' });
const moduleLink = (page, id) => directory(page).locator('a[href="#' + id + '"]');
async function openLife(page) {
  if (await page.locator('.app[data-page="growth"]').count()) return;
  if (await page.locator('.app[data-detail]').count()) await page.locator('header .shadow-return').click();
  await button(page.getByRole('navigation', { name: '一级导航' }), '我的').click();
  await page.getByRole('button', { name: '玩家生活', exact: true }).click();
}
async function visitModule(page, id) {
  // Capabilities hidden from the mobile life overview retain their existing routes.
  await page.evaluate(id => { location.hash = id; }, id);
  await page.waitForURL(url => url.hash === '#' + id);
  await page.getByRole('banner').getByRole('heading').waitFor();
}


async function tabTo(page, locator, tabKey) {
  const maxTabs = 80;
  for (let step = 0; step < maxTabs; step++) {
    await page.keyboard.press(tabKey);
    if (await locator.evaluate((el) => document.activeElement === el)) return;
  }
  assert.fail('Tab 顺序未到达目标控件：' + (await locator.innerText()));
}

async function assertRestored(page, id, before, via) {
  await page.waitForURL((url) => url.hash === '#growth');
  const link = moduleLink(page, id);
  await link.waitFor();
  const frame = await link.evaluate(async (el) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const box = el.getBoundingClientRect();
    const x = box.left + box.width / 2,
      y = box.top + box.height / 2;
    return {
      focused: document.activeElement === el,
      y: window.scrollY,
      visible: y >= 0 && y < innerHeight && el.contains(document.elementFromPoint(x, y)),
    };
  });
  assert.equal(frame.focused, true, via + '应将焦点交还给实际触发的模块链接');
  assert.ok(
    Math.abs(frame.y - before) <= 6,
    via + '应恢复目录位置；原 ' + before + '，返回 ' + frame.y,
  );
  assert.equal(frame.visible, true, via + '返回后的模块链接应在可操作区域');
  return link;
}

async function assertReducedMotion(page) {
  const active = await page.evaluate(() => {
    function seconds(v) {
      return v
        .split(',')
        .some((part) => parseFloat(part) * (part.trim().endsWith('ms') ? 0.001 : 1) > 0.01);
    }
    const nodes = [
      document.documentElement,
      document.body,
      ...document.querySelectorAll('main,main *,header,nav,dialog[open],dialog[open] *'),
    ];
    const moving = [];
    for (const node of nodes)
      for (const pseudo of [null, '::before', '::after']) {
        const style = getComputedStyle(node, pseudo);
        if (pseudo && (style.content === 'none' || style.content === 'normal')) continue;
        if (
          style.scrollBehavior === 'smooth' ||
          (style.animationName !== 'none' && seconds(style.animationDuration)) ||
          (style.transitionProperty !== 'none' && seconds(style.transitionDuration))
        ) {
          moving.push(node.tagName + (pseudo || ''));
        }
      }
    return moving;
  });
  assert.deepEqual(active, [], '减少动态效果时，导航和表单应可即时操作');
}

async function navigationAt(browser, address, width, height, motion, credentials) {
  const context = await browser.newContext({
    ...devices['iPhone 13'],
    viewport: { width, height },
    screen: { width, height },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    reducedMotion: motion,
  });
  try {
    await loginMobile(context,address,credentials);
    const page = await context.newPage();
    // macOS WebKit's default full-link traversal shortcut is Option-Tab.
    // https://support.apple.com/guide/safari/keyboard-shortcuts-and-gestures-cpsh003/mac
    const tabKey =
      process.platform === 'darwin' && browser.browserType().name() === 'webkit'
        ? 'Alt+Tab'
        : 'Tab';
    page.setDefaultTimeout(7000);
    const startupErrors = [];
    page.on('pageerror', (error) => startupErrors.push(error.message));
    page.on('requestfailed', (req) => startupErrors.push(req.url() + ' ' + req.failure()?.errorText));
    page.on('response', (res) => {
      if (res.status() >= 400 && res.request().resourceType() === 'script') {
        startupErrors.push(res.url() + ' ' + res.status());
      }
    });
    await page.goto(address);
    await openLife(page);
    if (width < 700) {
      const life = page.getByRole('region', { name: '生活概览' });
      await life.waitFor();
      assert.equal(await life.getByRole('term').count(), 4);
      assert.doesNotMatch(await life.innerText(), /书架|决定手记|回顾与分析|生活费|私人日记|个人知识库|个人档案/);
      assert.equal(await life.getByRole('link').count(), 0);
      assert.equal(await life.getByRole('textbox').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    } else {
    try {
      await directory(page).waitFor();
    } catch (cause) {
      throw new Error('模块目录未载入 ' + JSON.stringify(startupErrors), { cause });
    }
    const prefs = await page.evaluate(() => ({
      width: innerWidth,
      overflow: document.documentElement.scrollWidth > innerWidth,
      reduce: matchMedia('(prefers-reduced-motion: reduce)').matches,
    }));
    assert.deepEqual(prefs, { width, overflow: false, reduce: motion === 'reduce' });
    if (motion === 'reduce') await assertReducedMotion(page);
    const links = directory(page).getByRole('link');
    const ids = await links.evaluateAll((nodes) => nodes.map((n) => n.hash.slice(1)));
    const id = 'books',
      pos = ids.indexOf(id);
    assert.ok(pos > 0 && pos < ids.length - 1);
    const target = moduleLink(page, id);
    await tabTo(page, target, tabKey);
    assert.equal(
      await target.evaluate((el) => el.matches(':focus-visible')),
      true,
      '纯键盘操作应有可见焦点',
    );
    // Centering explicitly models the reader's chosen directory scroll position.
    // The route should preserve that choice even if scrolling to focus would differ.
    await target.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const position = await page.evaluate(() => scrollY);
    assert.ok(position > 0, '目录应可滚动以验证返回位置');
    await page.keyboard.press('Enter');
    await page.waitForURL((url) => url.hash === '#' + id);
    await page.waitForFunction(() => document.activeElement === document.querySelector('.topbar h1'));
    await page.goBack();
    await assertRestored(page, id, position, '浏览器后退');
    const next = moduleLink(page, ids[pos + 1]);
    await page.keyboard.press(tabKey);
    assert.equal(
      await next.evaluate((el) => document.activeElement === el),
      true,
      '返回后可以继续向下浏览模块',
    );

    const touchId = 'connections',
      touchTarget = moduleLink(page, touchId);
    await touchTarget.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const touchedAt = await page.evaluate(() => scrollY);
    await touchTarget.tap();
    await page.waitForURL((url) => url.hash === '#' + touchId);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    await page.getByRole('button', { name: /^返回/ }).first().tap();
    await assertRestored(page, touchId, touchedAt, '触控页内返回');
    }

    await page.locator('header .shadow-return').click();
    await openOverview(page);
    const status = button(page, '记录');
    await tabTo(page, status, tabKey);
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    assert.equal(
      await dialog.evaluate((el) => el.contains(document.activeElement)),
      true,
      '对话框获取焦点',
    );
    await page.keyboard.press('Shift+' + tabKey);
    assert.equal(
      await dialog.evaluate((el) => el.contains(document.activeElement)),
      true,
      '反向 Tab 留在打开的对话框',
    );
    await dialog.getByRole('button', { name: '关闭', exact: true }).focus();
    await page.keyboard.press('Shift+' + tabKey);
    assert.ok(await dialog.locator('button[type=submit]').evaluate((el) => el === document.activeElement));
    await page.keyboard.press(tabKey);
    assert.ok(await dialog.getByRole('button', { name: '关闭', exact: true }).evaluate((el) => el === document.activeElement));
    if (motion === 'reduce') await assertReducedMotion(page);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(
      await status.evaluate((el) => document.activeElement === el),
      true,
      '关闭对话框后恢复原按钮',
    );
  } finally {
    await context.close();
  }
}

async function assertTheme(page, expected) {
  await page.waitForFunction((theme) => document.documentElement.dataset.theme === theme, expected);
  assert.equal(
    await page.locator('html').evaluate((el) => getComputedStyle(el).colorScheme),
    expected,
  );
  const brand = page.locator('header .brand-image');
  const image = await brand.evaluate(async el => {
    await el.decode();
    return { src: new URL(el.currentSrc).pathname, width: el.getBoundingClientRect().width };
  });
  assert.ok(image.src.endsWith(expected === 'dark' ? '/brand/01player-white.svg' : '/brand/01player.svg'));
  assert.ok(image.width >= 84, '320px 仍显示横版零一玩家标识');
}
async function switchTheme(page, expected) {
  const original = page.url();
  await openSettings(page);
  await page.getByRole('button', { name: /^应用外观/ }).tap();
  await page.getByRole('button', { name: expected === 'light' ? '切换到浅色背景' : '切换到深色背景' }).tap();
  await assertTheme(page, expected);
  await page.goto(original);
}

// Hold only the first successful server reply. Subsequent operations use the
// real backend while the first mobile request is still waiting for delivery.
async function withDelayedReply(page, pattern, act, whileWaiting) {
  const captured = Promise.withResolvers();
  const release = Promise.withResolvers();
  let held = false;
  const intercept = async (route) => {
    if (held) return route.continue();
    held = true;
    try {
      const response = await route.fetch();
      assert.ok(response.ok(), await response.text());
      captured.resolve(await response.json());
      await release.promise;
      await route.fulfill({ response, headers: { ...response.headers(), 'x-delayed-fixture': 'yes' } });
    } catch (error) {
      captured.reject(error);
    }
  };
  await page.route(pattern, intercept);
  try {
    await act();
    await whileWaiting(await captured.promise);
    const delivered = page.waitForResponse((r) => r.headers()['x-delayed-fixture'] === 'yes');
    release.resolve();
    await (await delivered).finished();
    await page.evaluate(
      () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))),
    );
  } finally {
    release.resolve();
    await page.unroute(pattern, intercept);
  }
}

function holdOldState(page, saveNewState) {
  return withDelayedReply(page, '**/api/player/v1/state',
    () => page.evaluate(() => window.dispatchEvent(new Event('focus'))),
    async (old) => {
      assert.deepEqual(old.health.states, []);
      await saveNewState();
    },
  );
}

async function themeJourney(browser, address, credentials) {
  const context = await browser.newContext({
    ...devices['iPhone 13'],
    viewport: { width: 320, height: 640 },
    screen: { width: 320, height: 640 },
    locale: 'zh-CN',
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  try {
    const page = await context.newPage();
    const second = await context.newPage();
    for (const tab of [page, second]) {
      await tab.goto(address);
      await tab.locator('.home-dashboard').waitFor();
      await assertTheme(tab, 'dark');
    }
    async function colors() {
      return page
        .locator('.home-feed-selector button[aria-pressed="true"]')
        .evaluate((el) => {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 1;
          const paint = canvas.getContext('2d', { willReadFrequently: true });
          function layer(color) {
            paint.fillStyle = color;
            paint.fillRect(0, 0, 1, 1);
          }
          const layers = [];
          for (let node = el; node; node = node.parentElement) {
            layers.push(getComputedStyle(node).backgroundColor);
          }
          // Resolve color(srgb …) and translucent surfaces with the browser's
          // own sRGB compositor instead of parsing engine-specific CSS strings.
          layers.reverse().forEach(layer);
          const background = paint.getImageData(0, 0, 1, 1).data;
          layer(getComputedStyle(el).color);
          const foreground = paint.getImageData(0, 0, 1, 1).data;
          const luminance = (channels) =>
            [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
              const x = channels[i] / 255;
              return sum + weight * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
            }, 0);
          return [luminance(foreground), luminance(background)];
        });
    }
    const [darkInk, darkPaper] = await colors();
    assert.ok((darkInk + 0.05) / (darkPaper + 0.05) >= 4.5, '深色模式的待办数量必须可读');
    if (captures) {
      mkdirSync(captures, { recursive: true });
      await page.screenshot({ path: join(captures, 'today-theme-dark-320.png') });
    }
    await switchTheme(page, 'light');
    for (const tab of [page, second]) await assertTheme(tab, 'light');
    assert.equal(await page.evaluate(() => localStorage.getItem('01ai-theme')), 'light');
    const [lightInk, lightPaper] = await colors();
    assert.ok((lightPaper + 0.05) / (lightInk + 0.05) >= 4.5, '浅色模式的待办数量必须可读');
    if (captures) await page.screenshot({ path: join(captures, 'today-theme-light-320.png') });
    await page.reload();
    await assertTheme(page, 'light');
    await loginMobile(context,address,credentials);
    await page.reload();
    await waitForSession(page,'ready');
    await visitModule(page, 'health');
    await switchTheme(page, 'dark');
    for (const tab of [page, second]) await assertTheme(tab, 'dark');
    assert.equal(await page.evaluate(() => localStorage.getItem('01ai-theme')), 'dark');
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    assert.equal(
      await page.locator('header').getByRole('link', { name: '零一玩家官网' }).getAttribute('href'),
      'https://club.01aiedu.com/',
    );
  } finally {
    await context.close();
  }
}


async function longImportJourney(browser, address) {
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
  try {
    await registerMobile(context, address, '长导入验收', 'long-import@01player.test');
    const page = await context.newPage();
    await page.goto(address + '#health');
    await page.locator('summary').filter({ hasText: '导入 Hevy 训练 CSV' }).tap();
    const title = (i) => '长批次训练' + String(i + 1).padStart(2, '0');
    const csv = [
      'title,start_time,end_time,exercise_title,set_index,set_type,reps',
      ...Array.from({ length: 41 }, (_, i) => {
        const prefix = new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10);
        return [
          title(i),
          prefix + 'T10:00:00Z',
          prefix + 'T10:30:00Z',
          '划船',
          0,
          'normal',
          8,
        ].join(',');
      }),
    ].join('\n');
    for (let round = 0; round < 2; round++) {
      await page
        .getByLabel('Hevy 训练 CSV')
        .setInputFiles({ name: '长批次.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
      await button(page, '预览文件').tap();
      const preview = page.locator('.receipt');
      await preview.getByText('预览 · 41 场训练').waitFor();
      assert.equal(await preview.locator('.row').count(), 30);
      await button(preview, '查看更多预览').tap();
      assert.equal(await preview.locator('.row').count(), 41);
      assert.equal(await button(preview, '查看更多预览').count(), 0);
      const last = preview.locator('.row').filter({ hasText: title(40) });
      assert.match(await last.innerText(), round ? /已存在/ : /新增/);
      await button(page, '确认导入').tap();
      await preview.waitFor({ state: 'hidden' });
      await button(page, '预览文件').waitFor();
      const state = await (
        await context.request.get(new URL('/api/player/v1/state', address).href)
      ).json();
      assert.equal(state.health.records.filter((r) => r.kind === 'workout').length, 40);
    }
    await page.goto(address + '#timeline');
    const more = button(page, '加载更早记录');
    const earliest = page.locator('summary').filter({ hasText: title(0) });
    await more.waitFor();
    assert.equal(await earliest.count(), 0);
    await withDelayedReply(page, '**/timeline?cursor=*',
      () => more.click(),
      async (old) => {
        assert.equal(old.records[0].title, title(0));
        assert.equal(Object.hasOwn(old, 'timeline'), false, '手机精简响应只传一份记录列表');
        assert.equal(old.nextCursor, null);
        const refresh = page.waitForResponse((r) => r.url().endsWith('/v1/state') && r.ok());
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await (await refresh).finished();
        await page.waitForFunction(() =>
          [...document.querySelectorAll('button')].some((b) => b.textContent === '加载更早记录' && !b.disabled),
        );
      },
    );
    assert.equal(await earliest.count(), 0, '刷新前的分页回执不可拼入新时间线');
    await more.click();
    await earliest.waitFor();
    await page.goto(address + '#schedule');
    await page.getByRole('group',{name:'课表导入方式'}).waitFor();
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:term',
      'DTSTART:20261101T090000',
      'DTEND:20261101T100000',
      'SUMMARY:学期课程',
      'LOCATION:A101',
      'RRULE:FREQ=DAILY;COUNT=61',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    await page
      .getByLabel('ICS 课表文件')
      .setInputFiles({ name: '学期.ics', mimeType: 'text/calendar', buffer: Buffer.from(ics) });
    await button(page, '预览文件').tap();
    const calendar = page.locator('.receipt');
    await calendar.getByText('预览 · 61 节课').waitFor();
    for (const n of [30, 60, 61]) {
      await calendar
        .locator('.row')
        .nth(n - 1)
        .waitFor();
      assert.equal(await calendar.locator('.row').count(), n);
      if (n < 61) await button(calendar, '查看更多预览').tap();
    }
    assert.equal(await button(calendar, '查看更多预览').count(), 0);
  } finally {
    await context.close();
  }
}

async function healthEvidenceJourney(browser, address) {
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  try {
    const origin = new URL(address).origin;
    const nickname = '状态依据玩家';
    await registerMobile(context, address, nickname, 'health-evidence@01player.test');
    const { user } = await (await context.request.get(origin + '/api/community/session')).json();
    async function post(route, data) {
      const response = await context.request.post(origin + '/api/player/v1/' + route, {
        headers: { Origin: origin, 'X-Player-Timezone': 'Asia/Shanghai', 'X-Player-Identity': user.id,
          'X-Player-Request': '1', 'Idempotency-Key': randomUUID() },
        data,
      });
      assert.equal(response.status(), 200, await response.text());
      return response.json();
    }
    const meal = (i) => post('health/log', {
      kind: 'meal', title: '依据餐食' + i,
      startedAt: new Date(Date.UTC(2026, 0, i + 1, 3)).toISOString(),
      details: { satietyGain: 1 },
    });
    await post('health/log', { kind: 'health', title: '最初的四分量表',
      startedAt: '2026-01-01T00:00:00Z', details: { life: 84, satiety: 20 } });
    for (let i = 1; i <= 22; i++) await meal(i);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const reads = [];
    page.on('request', (r) => {
      const url = new URL(r.url());
      if (url.pathname.endsWith('/health/evidence')) reads.push(url.searchParams.get('metric'));
    });
    const homeState = page.waitForResponse((r) => r.url().endsWith('/v1/state') && r.ok());
    await page.goto(address);
    const compact = await (await homeState).json();
    for (const row of compact.health.states)
      assert.deepEqual(Object.keys(row).sort(), ['at', 'metric', 'source', 'value']);
    await openOverview(page);
    const hungerCell = page.locator('.status-cell').filter({ hasText: '饥饿值' });
    await hungerCell.locator('.status-value').filter({ hasText: '58' }).waitFor();
    await button(page, '明细').click();
    const panel = (label) => page.locator('details.panel').filter({ has: page.locator('summary').getByText(label, { exact: true }) });
    const hunger = panel('饥饿值'), life = panel('健康值'), recovery = panel('恢复值');
    await hunger.locator('summary').waitFor();
    assert.deepEqual(reads, [], '只看首页和收起的明细不应下载状态依据');
    await page.route('**/health/evidence?metric=satiety', (route) => route.abort('internetdisconnected'), { times: 1 });
    await hunger.locator('summary').click();
    await button(hunger, '重试读取依据').click();
    const count = (total, shown = 20) => hunger.getByText('已显示 ' + shown + ' / ' + total + ' 条变化 · 最近在前');
    await count(22).waitFor();
    assert.ok(reads.every((m) => m === 'satiety'));
    const changes = hunger.locator('li button');
    assert.equal(await changes.count(), 20);
    assert.match(await changes.first().innerText(), /-1 · 按本餐记录调整饥饿值/);
    assert.equal(await changes.first().locator('time').getAttribute('datetime'), '2026-01-23T03:00:00.000Z');
    await hunger.getByRole('button', { name: /查看自评依据 · 80/ }).click();
    await hunger.getByText('最初的四分量表', { exact: true }).waitFor();
    await changes.first().click();
    await hunger.getByText('依据餐食22', { exact: true }).waitFor();

    await meal(23);
    const more = button(hunger, '加载更早变化');
    const conflict = page.waitForResponse((r) => r.url().includes('/health/evidence?') && r.status() === 409);
    await more.click();
    await conflict;
    await count(23).waitFor();
    assert.match(await hunger.locator('summary').innerText(), /57 \/ 100/);
    assert.equal(await hunger.getByText('依据餐食22', { exact: true }).count(), 0);

    await withDelayedReply(page, '**/health/evidence?metric=satiety&cursor=*', () => more.click(), async (old) => {
      assert.equal(old.changes.length, 3);
      const fresh = page.waitForResponse((r) => r.url().endsWith('/health/evidence?metric=satiety') && r.ok());
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await (await fresh).finished();
      await count(23).waitFor();
    });
    assert.equal(await changes.count(), 20, '刷新前的更早分页不得拼入新证据链');
    await more.click();
    await count(23, 23).waitFor();
    const timestamps = await changes.locator('time').evaluateAll((nodes) => nodes.map((t) => t.dateTime));
    assert.equal(new Set(timestamps).size, 23);
    assert.deepEqual(timestamps, [...timestamps].sort().reverse());
    assert.equal(await more.count(), 0);
    await recovery.locator('summary').click();
    await recovery.getByText('还没有恢复值自评记录。').waitFor();

    await withDelayedReply(page, '**/health/evidence?metric=life', () => life.locator('summary').click(), async (old) => {
      assert.equal(old.value, 84);
      await registerMobile(context, address, '新状态玩家', 'health-evidence-next@01player.test');
      await page.evaluate(() =>
        window.dispatchEvent(new StorageEvent('storage', { key: '01player-account-change' })),
      );
      await waitForPlayer(page, '新状态玩家');
      await life.locator('summary').filter({ hasText: '未记录' }).waitFor();
    });
    assert.doesNotMatch(await life.innerText(), /84 \/ 100/);
    await life.locator('summary').click();
    await life.getByText('还没有健康值自评记录。').waitFor();
  } finally {
    await context.close();
  }
}

async function registerMobile(context, address, name, email) {
  const url = new URL('/api/community/register', address);
  const res = await context.request.post(url.href, {
    headers: { Origin: url.origin, 'X-Community-Request': '1' },
    data: { name, email, password: 'test-mobile-reward-9630' },
  });
  assert.ok(res.ok(), await res.text());
}

async function loginMobile(context, address, credentials) {
  const url = new URL('/api/community/login',address);
  const response = await context.request.post(url.href,{
    headers:{Origin:url.origin,'X-Community-Request':'1'},data:credentials,
  });
  assert.ok(response.ok(),await response.text());
}

async function pixelArt(icon, expected) {
  await icon.waitFor();
  const paint = await icon.evaluate((el) => ({
    key: el.getAttribute('data-pixel'),
    viewBox: el.getAttribute('viewBox'),
    colors: [...el.querySelectorAll('path')].map((p) => getComputedStyle(p).fill),
    shape: [...el.querySelectorAll('path')].map((p) => p.getAttribute('d')).join('|'),
    width: el.getBoundingClientRect().width,
    filter: getComputedStyle(el).filter,
  }));
  assert.equal(paint.key, expected);
  assert.equal(paint.viewBox, '0 0 16 16');
  assert.ok(paint.width >= 24 && paint.shape.length > 50);
  assert.ok(!/grayscale\(1\)/.test(paint.filter));
  assert.ok(
    paint.colors.some((c) => {
      const rgb = c.match(/\d+/g)?.slice(0, 3).map(Number);
      return rgb?.length === 3 && Math.max(...rgb) - Math.min(...rgb) > 12;
    }),
    '实际使用一项具有明显色相的像素填色',
  );
  return paint.shape;
}

async function retiredModulesJourney(context, address) {
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  try {
    await registerMobile(context, address, '模块精简验收', 'retired-modules@01player.test');
    await page.goto(address + '#badges');
    await page.getByRole('region', { name: '成就图鉴' }).waitFor();
    assert.equal(await page.locator('.reward-row').count(), 98);
    const currentRoutes = await page.locator('nav a,nav button').allTextContents();
    assert.ok(currentRoutes.every((label) => !/随机事件|偶遇|彩蛋/.test(label)));
    await page.goto(address + '#events');
    await page.waitForURL(/#today$/);
    await openLife(page);
    assert.doesNotMatch(await page.getByRole('region', { name: '生活概览' }).innerText(), /随机事件|偶遇|彩蛋/);
    for (const id of ['wardrobe', 'garage']) {
      await page.goto(address + '#' + id);
      await page.waitForURL(/#today$/);
      await page.locator('.home-dashboard').waitFor();
    }
    await openLife(page);
    assert.doesNotMatch(await page.getByRole('region', { name: '生活概览' }).innerText(), /衣橱|车库/);
    await page.reload();
    await waitForPlayer(page, '模块精简验收');
    const retiredNotice = page.getByRole('group', { name: /成就解锁|获得隐藏成就/ });
    await page.locator('header .shadow-return').tap();
    await visitModule(page, 'goals');
    await button(page, '添加主线').click();
    const goalForm = page.getByRole('dialog');
    for (const [field, value] of Object.entries({
      title: '整理路线笔记',
      reason: '让下次出门有据可查',
      nextStep: '选一条路线',
      criteria: '写完第一条',
    }))
      await goalForm.locator('[name=' + field + ']').fill(value);
    await button(goalForm, '保存').click();
    await goalForm.waitFor({ state: 'hidden' });
    await page.getByText('整理路线笔记', { exact: true }).first().waitFor();
    assert.equal(await retiredNotice.count(), 0);
    assert.equal(new URL(page.url()).hash, '#goals');
    await page.locator('header .shadow-return').click();
    await button(page.getByRole('navigation',{name:'一级导航'}), '我的').click();
    await page.getByRole('region', { name: '个人资料', exact: true }).waitFor();
    assert.doesNotMatch(await page.locator('main').innerText(), /我的成就|成就图鉴|我的衣橱|我的车库/);
  } finally {
    await page.close();
  }
}

async function encounterAt(context, address, editorKind) {
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  // Keep genuine browser input and modal state; control the event delivery timing.
  const card = HIDDEN_EVENTS[0];
  const notice = {
    kind: 'event',
    id: 'fixture-foreground-encounter-' + editorKind,
    itemId: card.id,
    title: card.title,
    description: card.message,
    icon: card.icon,
    actionLabel: card.actionLabel,
    outcome: card.outcome,
  };
  const release = Promise.withResolvers();
  // During a rolling upgrade, a cached player session may still receive an old delivery.
  const legacyAward = { id: 'keyring', title: '旧版本的成就', description: '已有一辆载具', icon: 'key' };
  const retired = { ...legacyAward, id: 'previous-release', kind: 'achievement', items: [legacyAward] };
  let sendRetired = editorKind === 'inline';
  let eligible = 0,
    acknowledgments = 0;
  try {
    await page.clock.install({ time: new Date() });
    await page.route('**/rewards/pulse', async (route) => {
      if (!route.request().postDataJSON().interactive) {
        if (!sendRetired) return route.fulfill({json:{notice:null}});
        sendRetired = false;
        return route.fulfill({ json: { notice: retired } });
      }
      eligible++;
      await release.promise;
      await route.fulfill({ json: { notice: eligible === 1 ? notice : null } });
    });
    await page.route('**/rewards/ack', async (route) => {
      if (route.request().postDataJSON().id !== notice.id) return route.continue();
      acknowledgments++;
      await route.fulfill({ json: { ok: true } });
    });
    const baseline = page.waitForResponse((r) => r.url().endsWith('/rewards/pulse') && r.ok());
    await page.goto(address);
    const bar = page.getByRole('complementary', {name:'今日提醒'});
    const snapshot = await (await context.request.get(new URL('/api/player/v1/state',address).href)).json();
    if (!snapshot.personal.checkedIn) await button(bar,'今日打卡').click();
    await (await baseline).finished();
    if (editorKind === 'inline') {
      await page.clock.runFor(200);
      assert.equal(await page.locator('.reward-popup').count(), 0, '成就提示不出现在顶部，也不被渲染为偶遇');
      await page.getByRole('group', { name: '成就解锁' }).getByRole('button', { name: /旧版本的成就/ }).click();
    }
    const draw = page.waitForRequest(
      (r) => r.url().endsWith('/rewards/pulse') && r.postDataJSON().interactive,
    );
    for (const label of ['我的', '灵感', '今天']) {
      await page.clock.fastForward(1800);
      await button(page.locator('nav'), label).tap();
    }
    await page.clock.fastForward(31000);
    await draw;
    const encounter = bar.getByRole('group', {name:'偶遇',exact:true});
    const editor = page.getByRole('dialog');
    const modal = editorKind === 'dialog';
    if (modal) {await openOverview(page); await button(page, '记一件事').click();}
    else await visitModule(page, 'analysis');
    const input = modal ? editor.locator('[name=title]') : page.getByLabel('想问什么（可选）');
    await input.fill('正在输入的私密手记');
    const returned = page.waitForResponse(
      (r) => r.url().endsWith('/rewards/pulse') && r.request().postDataJSON().interactive,
    );
    release.resolve();
    await returned;
    await page.clock.runFor(500);
    assert.equal(await page.getByRole('group',{name:'偶遇',exact:true}).count(), 0, '在途偶遇返回时，打开的编辑表单应继续独占交互');
    assert.equal(await input.inputValue(), '正在输入的私密手记');
    assert.ok(await input.evaluate((el) => document.activeElement === el));
    assert.equal(acknowledgments, 0, '在真正展示前不确认送达');
    if (modal) await button(editor, '关闭').click();
    assert.equal(acknowledgments,0);
    await page.locator('header .shadow-return').tap();
    await encounter.getByText(card.title, { exact: true }).waitFor();
    await encounter.getByText(card.message, { exact: true }).waitFor();
    await pixelArt(encounter.locator('.pixel-icon'), card.icon);
    if (modal) {
      await encounter.getByText(card.actionLabel + ' ›',{exact:true}).click();
      await encounter.getByText(card.outcome, { exact: true }).waitFor();
    }
    await page.clock.fastForward(15000);
    assert.ok(await encounter.isVisible(), '偶遇留在通知栏供玩家处理');
    if (modal) await encounter.getByText(card.outcome,{exact:true}).click();
    else await button(encounter, '下一条提醒').click();
    await encounter.waitFor({ state: 'hidden' });
    assert.equal(eligible, 1);
    assert.equal(acknowledgments, 1);
    assert.equal(new URL(page.url()).hash, '#today');
    const state = await (
      await context.request.get(new URL('/api/player/v1/state', address).href)
    ).json();
    assert.deepEqual(state.health.states, [], '隐藏事件与草稿都不应制造健康状态');
  } finally {
    release.resolve();
    await page.close();
  }
}

test('手机浏览器实操：状态首页、全部模块、手记与跨设备导入', { timeout: 210000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), '01player-browser-'));
  const staffSecret = randomUUID();
  const admin = { email: 'isolated-mobile-admin@01player.test', password: randomUUID() };
  let server;
  async function startServer(port = '0') {
    const child = spawn(process.execPath, ['server/start.mjs'], {
      cwd: root,
      env: {
        ...process.env,
        PLAYER_DATA_DIR: join(dir, 'private'),
        COMMUNITY_STAFF_BRIDGE_SECRET: staffSecret,
        COMMUNITY_ADMIN_EMAIL: admin.email,
        COMMUNITY_ADMIN_PASSWORD: admin.password,
        PLAYER_DEMO: '0',
        PLAYER_OPS_SCAN_ENABLED: '0',
        HOST: '127.0.0.1',
        PORT: port,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const closed = once(child, 'exit');
    server = {
      stop: async () => {
        child.kill();
        await closed;
      },
    };
    child.stderr.on('data', (chunk) => t.diagnostic(String(chunk)));
    return new Promise((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += chunk;
        const url = out.match(/http:\/\/127\.0\.0\.1:\d+\/player\//);
        if (url) resolve(url[0]);
      });
      child.once('error', reject);
      child.once('exit', (code) => reject(Error('本地服务退出 ' + code)));
    });
  }
  t.after(async () => {
    await server?.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const address = await startServer();
  const browser = await launchBrowser();
  t.after(() => browser.close());
  await t.test('访客首页、品牌开场与待办登录入口', () => guestHomeJourney(browser, address));
  await t.test('手机切页虚化、连续切换、返回与减少动态效果', () => pageMotionJourney(browser, address));
  await t.test('生活身体状态与精简的个人模块入口', () => lifeJourney(browser, address, registerMobile));
  await t.test('成就图鉴、自动解锁与首页通知栏', () => achievementsJourney(browser, address, registerMobile));
  await t.test('订阅入口、默认价格、双端布局与购买预览', () => subscriptionJourney(browser, address, captures));
  await t.test('慢网切换模块保留导航，返回已加载的页面不再请求代码', async () => {
    const context = await browser.newContext({ ...devices['iPhone 13'] });
    const release = Promise.withResolvers();
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(7000);
      let requests = 0;
      await page.route(/\/assets\/PersonalPages-[^/]+\.js$/, async route => {
        requests++;
        await release.promise;
        await route.continue();
      });
      await page.goto(address);
      const nav = page.getByRole('navigation', { name: '一级导航' });
      await button(nav, '我的').click();
      await page.getByText('正在载入…', { exact: true }).waitFor();
      await button(nav, '灵感').click();
      await page.getByRole('region', { name: '对话灵感' }).waitFor();
      release.resolve();
      await button(nav, '我的').click();
      await page.getByRole('region', { name: '玩家空间' }).waitFor();
      await button(nav, '灵感').click();
      await button(nav, '我的').click();
      await page.getByRole('region', { name: '玩家空间' }).waitFor();
      assert.equal(requests, 1);
      await button(nav, '灵感').click();
      const prompt = page.getByRole('region',{name:'对话灵感'}).getByRole('button').first();
      await prompt.click();
      const draft = page.getByRole('textbox', { name: '给 Shadow 发消息' });
      await page.getByRole('dialog',{name:'登录「零一玩家 Shadow」'}).waitFor();
      assert.equal(await draft.inputValue(), '');
      assert.equal(await page.getByRole('log').locator('article').count(), 0);
    } finally {
      release.resolve();
      await context.close();
    }
  });
  await t.test('320 像素手机切换明暗，主题键、跨标签、模块和刷新一致', () =>
    themeJourney(browser, address, admin),
  );
  await t.test('跑步暂停、离线结束和回执丢失后的补传', () => runningJourney(browser,address,registerMobile));
  await t.test('跨页预览和幂等导入41场训练，时间线刷新期间忽略旧分页', () =>
    longImportJourney(browser, address),
  );
  await t.test('按指标分页读取健康依据、原始记录及过期游标恢复', () =>
    healthEvidenceJourney(browser, address),
  );
  await t.test('课表入口直接选择文件，导入完整十六周课程', () => semesterJourney(browser, address, registerMobile));
  await t.test('主线推进、当前提醒、档案与专注记录', () => planningJourney(browser, address, registerMobile, join(dir, 'private', 'player.sqlite')));
  await t.test('首页打卡与知识库导入', () => personalJourney(browser, address, registerMobile));
  await t.test('生活费账本收支、更正、按月查看和入口同步', () => fundsJourney(browser, address, registerMobile, captures));
  await t.test('生活费与健康状态事件，副本结束后可正常恢复', () => survivalJourney(browser, address, registerMobile, captures));
  await t.test('决定手记：本地依据、授权模型逐项比较、本人确认保存并回看结果', (caseTest) =>
    decisionJourney(caseTest, browser, address, admin, registerMobile),
  );
  await t.test('启动遇到断续网络时可重连，保留表单并恢复到原账号', async () => {
    const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
    try {
      const nickname = '断续网络玩家';
      await registerMobile(context, address, nickname, 'unstable-session@01player.test');
      const page = await context.newPage();
      page.setDefaultTimeout(7000);
      await page.clock.install({ time: new Date() });
      let reachable = false;
      let profileReachable = true;
      let saves = 0;
      const firstAttempt = Promise.withResolvers();
      await page.route('**/api/community/session', async (route) => {
        await firstAttempt.promise;
        return reachable ? route.continue() : route.abort('internetdisconnected');
      });
      await page.route('**/api/player/v1/state', (route) =>
        profileReachable ? route.continue() : route.abort('internetdisconnected'),
      );
      page.on('request', (request) => {
        if (request.url().endsWith('/health/log')) saves++;
      });

      await page.goto(address);
      const retry = button(page, '重新连接');
      await waitForSession(page, 'checking');
      await button(page,'新建计划').click();
      assert.equal(await page.getByRole('dialog').count(),0,'身份未确认时不开放个人记录表单');
      firstAttempt.resolve();
      await waitForSession(page, 'unavailable');
      const failedRecheck = page.waitForEvent('requestfailed', {
        predicate: (r) => r.url().endsWith('/api/community/session'),
      });
      await retry.click();
      await failedRecheck;
      assert.equal(await page.getByRole('dialog', { name: '登录「零一玩家 Shadow」' }).count(), 0);

      // Recovery without a browser online event exercises the foreground heartbeat.
      reachable = true;
      const privateState = page.waitForResponse((r) => r.url().endsWith('/v1/state') && r.ok());
      await page.clock.fastForward(31000);
      await (await privateState).finished();
      await waitForPlayer(page,nickname);
      await openOverview(page);
      await button(page,'记录餐食').click();
      const entry = page.getByRole('dialog',{name:'记一件事'});
      await entry.locator('[name=title]').fill('连接恢复后的一碗面');
      reachable = false;
      const interrupted = page.waitForEvent('requestfailed',{
        predicate:request=>request.url().endsWith('/api/community/session'),
      });
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await interrupted;
      reachable = true;
      await page.clock.fastForward(31000);
      assert.equal(await entry.locator('[name=title]').inputValue(), '连接恢复后的一碗面');
      assert.equal(saves, 0, '身份恢复只读取资料，表单须由本人再次提交');
      await button(entry, '保存').click();
      await entry.waitFor({ state: 'hidden' });
      await waitForPlayer(page, nickname);
      assert.equal(saves, 1);
      const state = await context.request.get(new URL('/api/player/v1/state', address).href);
      assert.deepEqual((await state.json()).health.records.map((r) => r.title), ['连接恢复后的一碗面']);

      // Session lookup recovers first. The private state can still be unavailable.
      reachable = false;
      profileReachable = false;
      await page.goto(address + '#timeline');
      await page.reload();
      await retry.waitFor();
      reachable = true;
      await retry.click();
      await waitForPlayer(page, nickname);
      const retryProfile = button(page, '重新读取档案');
      await retryProfile.waitFor();
      const meal = page.locator('summary').filter({ hasText: '连接恢复后的一碗面' });
      assert.equal(await meal.count(), 0);
      profileReachable = true;
      await page.clock.fastForward(31000);
      await meal.waitFor();
      await retryProfile.waitFor({ state: 'hidden' });

      // A different session must never reuse the previously loaded profile.
      profileReachable = false;
      await registerMobile(context, address, '另一个弱网玩家', 'unstable-switch@01player.test');
      await page.evaluate(() =>
        window.dispatchEvent(new StorageEvent('storage', { key: '01player-account-change' })),
      );
      await waitForPlayer(page, '另一个弱网玩家');
      await retryProfile.waitFor();
      assert.equal(await meal.count(), 0);
      profileReachable = true;
      await retryProfile.click();
      await page.getByText('记录生活后，在这里按发生时间回看。').waitFor();
      assert.equal(await meal.count(), 0);
      assert.equal(saves, 1);
    } finally {
      await context.close();
    }
  });
  await t.test('私有导出会响应会话撤销，清除已打开的玩家档案并可重新登录', async () => {
    const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(7000);
      const nickname = '会话切换验收';
      const email = 'session-browser@01player.test';
      await registerMobile(context, address, nickname, email);
      const { user } = await (
        await context.request.get(new URL('/api/community/session', address).href)
      ).json();
      const change = async (action) => {
        const response = await fetch(
          new URL('/api/community/staff/users/' + user.id + '/' + action, address),
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-01-staff-secret': staffSecret,
              'x-01-staff-role': 'owner',
              'x-01-staff-id': 'browser-fixture',
            },
            body: '{}',
          },
        );
        assert.equal(response.status, 200, await response.text());
      };
      await page.goto(address + '#analysis');
      await waitForPlayer(page, nickname);
      const analysis = button(page, '查看本地统计');
      await withDelayedReply(page, '**/ai/analyze',
        () => analysis.click(),
        async (completed) => {
          assert.equal(completed.mode, 'local');
          await page.getByLabel('想问什么（可选）').fill('只看本次修改后的问题');
        },
      );
      const receipt = page.getByRole('heading', { name: '本地统计', exact: true });
      assert.equal(await receipt.count(), 0, '更改问题后晚到的旧分析应保持隐藏');
      await analysis.click();
      await receipt.waitFor();

      await page.goto(address + '#reflection');
      await button(page, '先写下主线').click();
      const form = page.getByRole('dialog');
      await form.locator('[name=title]').fill('读完手边这本书');
      await form.locator('[name=reason]').fill('了解课程背景');
      await form.locator('[name=nextStep]').fill('读第一章');
      await form.locator('[name=criteria]').fill('写下自己的读书笔记');
      await button(form, '保存').click();
      await form.waitFor({ state: 'hidden' });
      await button(page, '写下回答').click();
      const savedAnswer = '今天为阅读留出二十分钟';
      await form.getByRole('textbox').fill(savedAnswer);
      await button(form, '保存').click();
      await form.waitFor({ state: 'hidden' });
      await withDelayedReply(page, '**/domains/day.confirm',
        () => button(page, '确认当天计划').click(),
        async () => {
          await button(page, '完成当天回顾').click();
          await button(page, '回顾已完成').waitFor();
        },
      );
      await button(page, '计划已确认').waitFor();

      await page.goto(address + '#connections');
      const archive = button(page, '导出我的档案（JSON）');
      const [file] = await Promise.all([page.waitForEvent('download'), archive.click()]);
      assert.equal(file.suggestedFilename(), '01player-export.json');
      assert.equal(JSON.parse(readFileSync(await file.path(), 'utf8')).player.id, user.id);
      // Pause the second download at dispatch so the export itself observes
      // revocation, irrespective of a concurrent session or focus refresh.
      await page.route('**/api/player/v1/export', async (route) => {
        await change('revoke-sessions');
        await route.continue();
      }, { times: 1 });
      const [denied] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith('/v1/export')),
        archive.click(),
      ]);
      assert.equal(denied.status(), 401);
      const login = page.getByRole('dialog', { name: '登录「零一玩家 Shadow」' });
      await login.getByText('登录状态已失效，请重新登录后继续。').waitFor();
      assert.equal(await page.locator('.app').getAttribute('data-session-name'), null);
      assert.equal(await archive.count(), 0);
      await login.locator('[name=email]').fill(email);
      await login.locator('[name=password]').fill('test-mobile-reward-9630');
      await button(login, '欢迎加入地球Online：零一玩家').click();
      await waitForPlayer(page, nickname);
      await page.goto(address + '#reflection');
      await button(page, '修改今天的回答').click();
      await page.getByRole('dialog').getByRole('textbox').fill('尚未保存的私人草稿');
      await change('disable');
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await login.getByText('登录状态已失效，请重新登录后继续。').waitFor();
      assert.equal(await page.locator('textarea').count(), 0);
      await change('restore');
      assert.equal(
        (await (await context.request.get(new URL('/api/community/session', address).href)).json())
          .user,
        null,
      );
      await login.locator('[name=email]').fill(email);
      await login.locator('[name=password]').fill('test-mobile-reward-9630');
      await button(login, '欢迎加入地球Online：零一玩家').click();
      await waitForPlayer(page, nickname);
      await button(page, '修改今天的回答').click();
      assert.equal(await page.getByRole('dialog').getByRole('textbox').inputValue(), savedAnswer);
      await button(page.getByRole('dialog'), '关闭').click();
      await page.goto(address + '#settings');
      // Another tab switches accounts while the one-click logout request is in flight.
      let releaseLogout;
      const blockedLogout = new Promise(resolve => { releaseLogout = resolve; });
      let logoutStarted;
      const startedLogout = new Promise(resolve => { logoutStarted = resolve; });
      await page.route('**/api/community/logout', async route => {
        logoutStarted();
        await blockedLogout;
        await route.continue();
      }, { times: 1 });
      await button(page, '退出登录').click();
      await startedLogout;
      assert.equal(await button(page, '退出登录').isDisabled(), true);
      assert.equal(await page.getByRole('dialog').count(), 0, '退出登录无需确认弹窗');
      await registerMobile(context, address, '新标签账号', 'session-next@01player.test');
      const logout = page.waitForResponse((r) => r.url().endsWith('/api/community/logout'));
      releaseLogout();
      const refused = await logout;
      assert.equal(refused.status(), 401);
      assert.equal(refused.request().headers()['x-community-account'], user.id);
      await waitForPlayer(page, '新标签账号');
      const active = await context.request.get(new URL('/api/community/session', address).href);
      assert.equal((await active.json()).user.name, '新标签账号');
    } finally {
      await context.close();
    }
  });
  for (const [width, height] of [
    [320, 640],
    [390, 844],
    [1280, 640],
  ]) {
    for (const motion of ['no-preference', 'reduce']) {
      await t.test('目录返回、键盘与动态偏好 ' + width + '×' + height + ' ' + motion, () =>
        navigationAt(browser, address, width, height, motion, admin),
      );
    }
  }
  await t.test('下线模块的旧链接回到首页，主线与偶遇继续正常使用', async () => {
    const context = await browser.newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
    });
    try {
      await retiredModulesJourney(context, address);
      const origin = new URL(address).origin;
      const pending = await context.request.post(origin + '/api/player/v1/rewards/pulse', {
        headers: { Origin:origin, 'X-Player-Request':'1', 'Idempotency-Key':randomUUID() }, data:{interactive:false},
      });
      const { notice } = await pending.json();
      if (notice) {
        assert.equal(notice.kind, 'achievement');
        await context.request.post(origin + '/api/player/v1/rewards/ack', {
          headers: { Origin:origin, 'X-Player-Request':'1', 'Idempotency-Key':randomUUID() }, data:{id:notice.id},
        });
      }
      await encounterAt(context, address, 'dialog');
      await encounterAt(context, address, 'inline');
    } finally {
      await context.close();
    }
  });
  const phone = await browser.newContext({
    ...devices['iPhone 13'],
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  const page = await phone.newPage();
  const jsErrors = [];
  page.on('pageerror', (e) => jsErrors.push(e.message));
  await page.goto(address);
  const metricLabels = ['健康值', '体力值', '饥饿值', '恢复值'];
  const home = page.locator('.home-dashboard');
  const cell = (label) =>
    home.locator('.status-cell').filter({ has: page.getByText(label, { exact: true }) });
  const todayTab = (p) => p.locator('header .shadow-return');
  const state = async (client) =>
    (await client.request.get(new URL('/api/player/v1/state', address).href)).json();
  await home.waitFor();
  assert.equal(
    await (await phone.request.get(new URL('/api/player/v1/state', address).href)).status(),
    401,
  );
  await loginMobile(phone,address,admin);
  await page.reload();
  await openOverview(page);
  assert.equal(await home.locator('.status-cell').count(), 4);
  for (const label of metricLabels) {
    await cell(label).waitFor();
    assert.match(
      await cell(label).locator('.status-value').innerText(),
      /^\s*[—–-]\s*(?:[/／]\s*100)?\s*$/,
      '没有依据时只呈现空值及量表范围',
    );
    assert.match(await cell(label).getAttribute('aria-label'), /未记录|暂无|待记录|还没有|无记录/);
  }
  const logo = page.locator('header').getByRole('img', { name: '零一玩家', exact: true });
  const brandColor =
    (await page.locator('html').getAttribute('data-theme')) === 'dark' ? '白色' : '黑色';
  // Digests checked against the official brand originals when Shadow became independent.
  const canonical = brandColor === '白色'
    ? 'f8944af523027186df3c0a43f8ed2354e56f5cf054c73ada65691542871275b3'
    : '0dd9178175141c64f2f47592148746acb35f267028d0e9d84b24ea5913e2449a';
  const original = readFileSync(join(root, 'public/brand', brandColor === '白色' ? '01player-white.svg' : '01player.svg'), 'utf8');
  assert.equal(createHash('sha256').update(original).digest('hex'), canonical);
  const brand = await logo.evaluate(async (img, expected) => {
    await img.decode();
    const shape = (xml) => {
      const svg = new DOMParser().parseFromString(xml, 'image/svg+xml').documentElement;
      return [
        svg.getAttribute('viewBox'),
        ...Array.from(svg.querySelectorAll('g,path,rect,polygon,polyline')).map((e) =>
          [
            e.tagName,
            ...Array.from(e.attributes)
              .map((a) => a.name + '=' + a.value)
              .sort(),
          ].join('|'),
        ),
      ];
    };
    return {
      same:
        JSON.stringify(shape(await (await fetch(img.currentSrc)).text())) ===
        JSON.stringify(shape(expected)),
      width: img.getBoundingClientRect().width,
      left: img.getBoundingClientRect().left,
      screen: innerWidth,
    };
  }, original);
  assert.ok(
    brand.same && brand.width >= 120 && brand.left < brand.screen / 3,
    '左上方按主题显示可读的正式横版 Logo',
  );
  const nonNeutral = await home.evaluate((el) => {
    const elements = [el, ...el.querySelectorAll('h1,h2,p,small,button,a,span,div')];
    return elements.flatMap((n) => {
      const style = getComputedStyle(n);
      return ['color', 'backgroundColor', 'borderTopColor']
        .filter((k) => {
          const channels = style[k].match(/[\d.]+/g)?.map(Number);
          return (
            channels?.length >= 3 &&
            channels[3] !== 0 &&
            Math.max(...channels.slice(0, 3)) - Math.min(...channels.slice(0, 3)) > 3
          );
        })
        .map((k) => [n.tagName, k, style[k]].join(' '));
    });
  });
  assert.deepEqual(nonNeutral, [], '首页文字、边框和按钮使用黑白灰');
  assert.equal(await page.locator('canvas:not(.specular-button__fx canvas)').count(), 0);
  assert.equal(await page.getByRole('button', { name: /进入房间|开灯|关灯|拨车铃/ }).count(), 0);
  if (captures) {
    mkdirSync(captures, { recursive: true });
    await page.screenshot({ path: join(captures, 'today-empty.png') });
  }
  // Old bookmarks should enter the normal, accessible dashboard.
  await page.goto(address + '#room');
  await page.waitForURL(/#today$/);
  await home.waitFor();
  assert.equal(await directory(page).count(), 0, '首页不承载系统目录');
  // Desktop keeps the full capability directory; mobile now has a quiet life overview.
  await page.setViewportSize({ width: 1280, height: 900 });
  await openLife(page);
  await directory(page).waitFor();
  const destinations = await directory(page)
    .getByRole('link')
    .evaluateAll((links) => links.map((l) => l.hash.slice(1)));
  assert.equal(new Set(destinations).size, destinations.length);
  for (const [group, expected] of [
    ['日常生活', ['health', 'ledger', 'schedule', 'reflection', 'journal']],
    ['学习与成长', ['goals', 'skills', 'books', 'decisions', 'analysis']],
    ['个人档案', ['knowledge', 'connections']],
  ]) {
    const ids = await directory(page)
      .getByRole('region', { name: group, exact: true })
      .getByRole('link')
      .evaluateAll((links) => links.map((l) => l.hash.slice(1)));
    assert.deepEqual(
      [...ids].sort(),
      [...expected].sort(),
      '目录分组中每个模块都是一个真实链接：' + group,
    );
  }
  for (const required of [
    'health',
    'reflection',
    'schedule',
    'goals',
    'books',
    'skills',
    'decisions',
    'connections',
    'analysis',
    'journal',
  ])
    assert.ok(destinations.includes(required), '首页模块缺少 ' + required);
  for (const id of destinations) {
    await moduleLink(page, id).click();
    await page.waitForURL((url) => url.hash === '#' + id);
    await page.getByRole('banner').getByRole('heading').waitFor();
    await logo.waitFor();
    assert.equal(await page.locator('canvas:not(.specular-button__fx canvas)').count(), 0);
    await openLife(page);
    await directory(page).waitFor();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await todayTab(page).click();
  await home.waitFor();
  const signedOut = await phone.request.post(new URL('/api/community/logout',address).href,{
    headers:{Origin:new URL(address).origin,'X-Community-Request':'1'},data:{},
  });
  assert.equal(signedOut.status(),200);
  await page.reload();
  await button(page, '新建计划').click();
  await button(page, '还没有零一账号，先注册').click();
  await page.getByRole('dialog', { name: '注册「零一玩家」' }).waitFor();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('玩家昵称').fill(account.name);
  await dialog.getByLabel('邮箱').fill(account.email);
  await dialog.locator('[name=password]').fill(account.password);
  await button(dialog, '注册并登录').click();
  await dialog.waitFor({ state: 'hidden' });
  await openOverview(page);
  await holdOldState(page, async () => {
    await button(page, '记录').click();
    dialog = page.getByRole('dialog');
    for (const [name, value] of Object.entries({ life: 82, energy: 0, hunger: 73, recovery: 64 }))
      await dialog.locator('[name="' + name + '"]').fill(String(value));
    await button(dialog, '保存').click();
    await dialog.waitFor({ state: 'hidden' });
    for (const [index, value] of [82, 0, 73, 64].entries()) {
      const tile = cell(metricLabels[index]);
      await tile
        .locator('.status-value')
        .filter({ hasText: new RegExp('^\\s*' + value + '(?:\\s*[/／]\\s*100)?\\s*$') })
        .waitFor();
      assert.match(await tile.getAttribute('aria-label'), /自评/);
    }
  });
  assert.match(
    await cell('健康值').locator('.status-value').innerText(),
    /^82$/,
    '晚到旧响应不会覆盖刚保存的状态',
  );
  const observed = (await state(phone)).health.states;
  assert.equal(observed.find((m) => m.metric === 'satiety').value, 27);
  assert.equal(observed.find((m) => m.metric === 'energy').value, 0);
  assert.ok(observed.every((m) => m.at && m.source === 'self'));
  if (captures) await page.screenshot({ path: join(captures, 'today-recorded.png') });
  await button(page, '记录餐食').click();
  dialog = page.getByRole('dialog');
  assert.equal(await dialog.locator('[name=kind]').inputValue(), 'meal', '快捷记录应预选餐食');
  await dialog.locator('[name=title]').fill('今天的午饭');
  await button(dialog, '关闭').click();
  await dialog.waitFor({ state: 'hidden' });
  await button(page, '记录餐食').click();
  dialog = page.getByRole('dialog');
  await dialog.getByText('已恢复刚才填写的草稿。', { exact: true }).waitFor();
  assert.equal(await dialog.locator('[name=title]').inputValue(), '今天的午饭');
  let firstKey;
  await page.route('**/health/log', async (route) => {
    firstKey = route.request().headers()['idempotency-key'];
    const committed = await route.fetch();
    assert.equal(committed.status(), 200);
    // Simulate an interrupted JSON body after SQLite has accepted the record.
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{' });
  }, { times: 1 });
  await button(dialog, '保存').click();
  await dialog.getByRole('alert').filter({ hasText: '没有收到完整的响应，请重试。' }).waitFor();
  const retry = page.waitForRequest((r) => r.url().endsWith('/health/log'));
  await button(dialog, '保存').click();
  assert.ok(firstKey);
  assert.equal((await retry).headers()['idempotency-key'], firstKey);
  await dialog.waitFor({ state: 'hidden' });
  const meals = (await state(phone)).health.records.filter((r) => r.title === '今天的午饭');
  assert.equal(meals.length, 1, '回执丢失后的重试应保存同一条餐食');
  const meal = meals[0];
  assert.equal(meal?.kind, 'meal');
  assert.equal(meal.durationMinutes, null, '快捷记一餐不应推测经过的分钟数');
  await page.goto(address + '#timeline');
  const mealRecord = page.locator('details.panel').filter({ has: page.getByText('今天的午饭', { exact: true }) });
  await mealRecord.locator('summary').click();
  await button(mealRecord, '更正').click();
  dialog = page.getByRole('dialog');
  await dialog.locator('[name=durationMinutes]').fill('12');
  await button(dialog, '保存').click();
  await dialog.waitFor({ state: 'hidden' });
  let revisedMeal = (await state(phone)).health.records.find((r) => r.id === meal.id);
  assert.equal(revisedMeal.durationMinutes, 12);
  assert.deepEqual(revisedMeal.sources[0].correctedFields, ['durationMinutes']);
  await button(mealRecord, '更正').click();
  dialog = page.getByRole('dialog');
  await dialog.locator('[name=durationMinutes]').fill('');
  await button(dialog, '保存').click();
  await dialog.waitFor({ state: 'hidden' });
  revisedMeal = (await state(phone)).health.records.find((r) => r.id === meal.id);
  assert.equal(revisedMeal.durationMinutes, null);
  await page.goto(address + '#today');
  await openOverview(page);
  await page
    .getByRole('button', { name: /记一件事/ })
    .first()
    .click();
  dialog = page.getByRole('dialog');
  await dialog.locator('[name=title]').fill('下午练了背');
  await dialog.locator('details.advanced > summary').click();
  await choose(dialog.getByRole('combobox', { name: '记录类别' }), '训练');
  await dialog.locator('[name=localDate]').fill('2026-11-22');
  await choose(dialog.getByRole('combobox', { name: '大致时段' }), '下午');
  await button(dialog, '保存').click();
  await dialog.waitFor({ state: 'hidden' });
  const workouts = async (ctx) =>
    (await state(ctx)).health.records.filter((r) => r.kind === 'workout');
  assert.equal((await workouts(phone)).length, 1);

  const other = await browser.newContext({
    ...devices['Pixel 7'],
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  const importer = await other.newPage();
  importer.on('pageerror', (e) => jsErrors.push(e.message));
  await importer.goto(address);
  await button(importer, '新建计划').click();
  dialog = importer.getByRole('dialog');
  await dialog.getByLabel('邮箱').fill(account.email);
  await dialog.locator('[name=password]').fill(account.password);
  await button(dialog, '欢迎加入地球Online：零一玩家').click();
  await dialog.waitFor({ state: 'hidden' });
  await visitModule(importer, 'health');
  await importer.locator('summary').filter({ hasText: '导入 Hevy 训练 CSV' }).click();
  for (let round = 0; round < 2; round++) {
    await importer.locator('input[type=file]').setInputFiles(sample);
    await button(importer, '预览文件').click();
    await button(importer, '确认导入').waitFor();
    if (round === 0) {
      await choose(importer.getByRole('combobox', { name: '关联已有训练' }), '下午练了背');
    } else {
      await importer.getByText(/已存在/).waitFor();
    }
    await Promise.all([
      importer.waitForResponse((r) => r.url().endsWith('/health/import') && r.status() === 200),
      button(importer, '确认导入').click(),
    ]);
    await button(importer, '预览文件').waitFor();
    const merged = await workouts(phone);
    assert.equal(merged.length, 1, '每次提交后立即是同一场训练');
    assert.equal(merged[0].durationMinutes, 45);
    assert.equal(merged[0].sources.length, 2);
    assert.deepEqual(
      merged[0].details.exercises[0].sets.map((set) => set.reps),
      [12, 10],
    );
  }
  await page.reload();
  await visitModule(page, 'reflection');
  await button(page, '写下回答').click();
  dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('今天想把骑车的路线记下来。');
  await button(dialog, '保存').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal((await state(phone)).domains.reflections[0].answer, '今天想把骑车的路线记下来。');
  await page.locator('header .shadow-return').click();
  for (const tab of ['灵感', '我的']) {
    await page.locator('nav').getByRole('button', { name: tab }).click();
    await page.locator('header.topbar h1').filter({hasText:tab}).waitFor();
    const layout = await page.evaluate(() => ({
      viewport: innerWidth,
      width: document.documentElement.scrollWidth,
      overflow: [...document.querySelectorAll('main,main *,header,nav')]
        .filter((el) => el.getBoundingClientRect().right > innerWidth + 0.5)
        .slice(0, 6)
        .map((el) => [el.tagName, el.className, Math.round(el.getBoundingClientRect().right)]),
    }));
    assert.ok(
      layout.width <= layout.viewport,
      '底栏切到' + tab + '出现横向溢出 ' + JSON.stringify(layout),
    );
  }
  assert.equal(await page.locator('.me-hub').getByRole('button',{name:/生活偏好|作息与台灯|私人时间线|设置/}).count(),0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.locator('header .shadow-return').click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  // Reopen the same on-disk identity and database with a fresh server process.
  const beforeRestart = await state(phone);
  assert.deepEqual(jsErrors, [], '两台设备在应用运行期间均无脚本错误');
  // Leave the application before stopping its server so a reminder in an old
  // document cannot start a network request during the intentional outage.
  await Promise.all([page.goto('about:blank'), importer.goto('about:blank')]);
  await server.stop();
  const restarted = await startServer(new URL(address).port);
  assert.equal(restarted, address);
  await page.goto(address);
  await page.getByRole('heading', { name: account.name, exact: true }).waitFor();
  assert.deepEqual((await state(phone)).health.records, beforeRestart.health.records);
  assert.deepEqual(await workouts(other), await workouts(phone));
  await page.getByRole('link', { name: '查看' + account.name + '的个人资料', exact: true }).click();
  assert.equal(await button(page, '退出登录').count(), 0);
  await button(page.getByRole('banner'), '设置').click();
  await button(page, '退出登录').click();
  await page.waitForURL(/#today$/);
  assert.equal(await page.getByRole('dialog').count(), 0, '退出登录直接返回首页');
  assert.equal(await page.locator('.toast,.player-notices').count(), 0, '退出登录不显示浮层提示');
  await button(page, '新建计划').waitFor();
  assert.equal(
    (await phone.request.get(new URL('/api/player/v1/state', address).href)).status(),
    401,
  );
  assert.equal((await workouts(other)).length, 1, '本机退出不关闭另一设备的会话');
  await page.reload();
  await button(page, '新建计划').click();
  const login = page.getByRole('dialog', { name: '登录「零一玩家 Shadow」' });
  await login.getByLabel('邮箱').fill(account.email);
  await login.locator('[name=password]').fill(account.password);
  await button(login, '欢迎加入地球Online：零一玩家').click();
  await page.getByRole('heading', { name: account.name, exact: true }).waitFor();
  const reopened = await state(phone);
  assert.equal(reopened.player.id, beforeRestart.player.id);
  assert.deepEqual(reopened.health.records, beforeRestart.health.records);
  assert.equal(reopened.domains.reflections[0].answer, beforeRestart.domains.reflections[0].answer);
  assert.deepEqual(jsErrors, []);
});
