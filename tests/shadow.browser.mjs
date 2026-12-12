import { openSettings } from './player-ui.mjs';
import assert from 'node:assert/strict';
import { checkVoiceInput } from './voice-journey.mjs';
import { choose } from './choices.mjs';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { devices } from 'playwright-core';
import { launchBrowser } from './browser.mjs';
import { createSuite } from '../server/api.mjs';
import { serveAssets } from '../server/static.mjs';
import { playerBuild } from '../server/paths.mjs';
import { checkShadowTaskEdits } from './shadow-task-journey.mjs';
import { shadowProvider } from './shadow-provider.fixture.mjs';
import { saveConversationTurn } from '../server/shadow-conversations.mjs';

async function checkArchivedTimetable(page, db, owner, post) {
  const answer = [
    '今天的课表如下：', '',
    '| 时间 | 课程 | 教室 | 状态 |', '|---|---|---|---|',
    '| 08:00–09:40 | **城市设计工作坊** | 设计楼 302 | 已结束 |',
    '| 14:00–15:40 | 设计表达与制图 | 绘图室 205 | 未开始 |', '',
    '请到**设计楼（北门）**集合。手册里的原始记号是 `A|B*C`。',
  ].join('\n');
  const conversationId = randomUUID();
  const { turn: { seq } } = await post(page.context(), 'player/v1/shadow/send', {
    conversationId, after: 0, text: '今天有什么课？', mode: 'local', scopes: [],
  });
  db.prepare("UPDATE shadow_turns SET mode='model',answer=? WHERE owner_id=? AND seq=?").run(answer, owner, seq);
  for (let i = 1; i <= 20; i++) {
    saveConversationTurn(db, owner, conversationId, randomUUID(), { after: seq + i - 1, mode: 'local' },
      '课表后续记录 ' + i, '已记录', { sources: [] });
  }
  await page.goto(new URL('/player/#chat?conversation=' + conversationId, page.url()).href);
  const reply = page.locator(`article[data-seq="${seq}"] .shadow-answer`);
  const earlier = page.getByRole('button', { name: '更早的消息' });
  await earlier.waitFor();
  assert.equal(await reply.count(), 0);
  await earlier.click();
  const table = reply.getByRole('table');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await table.waitFor();
    assert.deepEqual(await table.getByRole('columnheader').allTextContents(), ['时间','课程','教室','状态']);
    assert.deepEqual(await table.locator('tbody tr').last().locator('td').allTextContents(),
      ['14:00–15:40','设计表达与制图','绘图室 205','未开始']);
    assert.deepEqual(await reply.locator('strong').allTextContents(), ['城市设计工作坊', '设计楼（北门）']);
    assert.equal(await reply.locator('code').innerText(), 'A|B*C');
    assert.doesNotMatch(await reply.innerText(), /\|---|\*\*/);
    assert.ok(await table.evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1));
  }
}
async function checkComposerControls(page, { desktop = false } = {}) {
  const navigation = page.getByRole('navigation', { name: '一级导航' });
  const form = page.locator('.shadow-form');
  const voice = form.getByRole('button', { name: '录音', exact: true });
  const plus = form.getByRole('button', { name: '添加附件', exact: true });
  const input = form.getByRole('textbox');
  const todayTab = navigation.getByRole('button', { name: '今天', exact: true });
  await voice.waitFor();
  assert.equal(await input.getAttribute('placeholder'), '点击输入或按住说话');
  assert.equal(await voice.innerText(), '');
  assert.deepEqual(await navigation.getByRole('button').allTextContents(), ['互联', '今天', '我的']);
  assert.equal(await navigation.locator('.bottom-tab svg').count(), 0);
  assert.equal(await page.getByRole('button', { name: '对话设置', exact: true }).count(), desktop ? 1 : 0);
  const [bar, home, left, middle, right] = await Promise.all([
    navigation.boundingBox(), todayTab.boundingBox(), plus.boundingBox(), input.boundingBox(), voice.boundingBox(),
  ]);
  assert.ok(Math.abs(bar.x + bar.width / 2 - home.x - home.width / 2) < 1);
  const todaySize = desktop ? 52 : 48;
  assert.deepEqual([home.width, home.height], [todaySize, todaySize]);
  const todayPaint = await todayTab.evaluate(el => {
    const style = getComputedStyle(el);
    return [style.backgroundColor, style.color, style.borderRadius, style.fontSize];
  });
  assert.deepEqual(todayPaint, ['rgb(255, 255, 255)', 'rgb(23, 23, 23)', desktop ? '16px' : '14px', '16px']);
  assert.ok(left.x + left.width <= middle.x && middle.x + middle.width <= right.x);
  assert.ok(left.width >= 44 && right.width >= 44);
  assert.equal(await form.evaluate(el => getComputedStyle(el).boxShadow), 'none');
  assert.ok(left.x + left.width < middle.x && middle.x + middle.width < right.x);
}


test(
  'Shadow 网页：电脑配置，手机接续，原文与真实待办',
  { timeout: 90000 },
  async (t) => {
    const temp = mkdtempSync(join(tmpdir(), '01player-shadow-web-'));
    const email = 'shadow-admin@example.test',
      password = randomUUID();
    const suite = createSuite({
      env: {
        PLAYER_DATA_DIR: join(temp, 'private'),
        COMMUNITY_ADMIN_EMAIL: email,
        COMMUNITY_ADMIN_PASSWORD: password,
      },
    });
    const assets = serveAssets(playerBuild);
    const server = http.createServer((req, res) =>
      suite.handle(req, res, () =>
        assets(
          req.url.replace(/^\/player\//, '/') === '/'
            ? '/index.html'
            : req.url.slice(7),
          req,
          res,
        ),
      ),
    );
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(async () => {
      await new Promise((r) => server.close(r));
      suite.close();
      rmSync(temp, { recursive: true, force: true });
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const fixture = await shadowProvider(t);
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const desktop = await browser.newContext({
      viewport: { width: 1440, height: 950 },
      locale: 'zh-CN',
    });
    const mobile = await browser.newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
    });
    const pages = await Promise.all([desktop.newPage(), mobile.newPage()]),
      [pc, phone] = pages;
    const errors = [];
    for (const page of pages) {
      page.setDefaultTimeout(8500);
      page.on('pageerror', (e) => errors.push(e.message));
    }
    const post = async (ctx, path, data) => {
      const res = await ctx.request.post(origin + '/api/' + path, {
        data,
        headers: {
          origin,
          'X-Community-Request': '1',
          'X-Player-Request': '1',
          'Idempotency-Key': randomUUID(),
        },
      });
      assert.ok(res.ok(), await res.text());
      return res.json();
    };
    const capture = async (page, name) => {
      if (process.env.SHADOW_SCREENSHOTS)
        await page.screenshot({
          path: join(process.env.SHADOW_SCREENSHOTS, name + '.png'),
        });
    };
    const btn = (page, name) => page.getByRole('button', { name, exact: true });
    await checkShadowTaskEdits(browser, origin, post);
    await checkVoiceInput(browser, origin, post);
    for (const ctx of [desktop, mobile])
      await post(ctx, 'community/login', { email, password });
    const phoneState = await (await mobile.request.get(origin + '/api/player/v1/state')).json();
    await post(mobile, 'player/v1/profile/save', {
      version: phoneState.player.version,
      avatar: { nickname: '晨跑玩家' },
      preferences: { school: '江城大学', grade: '大三', major: '城市设计' },
    });
    await post(mobile, 'player/v1/health/log', {
      kind: 'health', title: '今日状态', localDate: new Intl.DateTimeFormat('en-CA', { timeZone: phoneState.player.timezone }).format(new Date()),
      details: { life: 86, energy: 75, satiety: 61, recovery: 82 },
    });
    await phone.goto(origin + '/player/#today');
    const summary = phone.locator('.mobile-player-summary');
    await summary.getByRole('heading', { name: '晨跑玩家' }).waitFor();
    assert.equal(await summary.getByText('江城大学', { exact: true }).count(), 0, '首页不展示学业资料');
    await summary.getByRole('link', { name: '查看晨跑玩家的个人资料' }).click();
    await phone.waitForURL('**/#me');
    const profile = phone.getByRole('region', { name: '个人资料', exact: true });
    await profile.getByRole('heading', { name: '晨跑玩家', exact: true }).waitFor();
    assert.doesNotMatch(await profile.textContent(), /江城大学|大三|城市设计/, '个人资料不显示已有学业信息');
    await phone.goBack();
    await summary.waitFor();
    assert.equal(await summary.getByRole('button', { name: '写下主线' }).count(), 0);
    assert.equal(await summary.getByText('添加一条待办').count(), 0);
    await btn(phone, '聊天记录').click();
    const mobileHistory = phone.getByRole('dialog', { name: '聊天记录' });
    await mobileHistory.waitFor();
    assert.equal(await btn(mobileHistory, '关闭').count(), 0);
    const drawer = await mobileHistory.boundingBox();
    await phone.touchscreen.tap(drawer.x + drawer.width + 8, drawer.y + 80);
    await mobileHistory.waitFor({ state: 'hidden' });
    const dueToday = new Intl.DateTimeFormat('en-CA', { timeZone: phoneState.player.timezone }).format(new Date());
    await post(mobile, 'player/v1/domains/task.save', { title: '整理校园踏勘笔记', dueDate: dueToday });
    await phone.reload();
    const firstTask = summary.getByRole('button', { name: '整理校园踏勘笔记', exact: true });
    await firstTask.waitFor();
    assert.equal(await summary.locator('.home-status').count(), 0);
    const homeField = phone.getByLabel('给 Shadow 发消息');
    const homeURL = phone.url();
    await homeField.tap();
    await homeField.and(phone.locator(':focus')).waitFor();
    await phone.keyboard.insertText('整理今天的笔记');
    assert.equal(await homeField.inputValue(), '整理今天的笔记');
    assert.equal(phone.url(), homeURL);
    const initialSize = phone.viewportSize();
    await phone.setViewportSize({ width: initialSize.width, height: 448 });
    await phone.waitForFunction(() => {
      const input = document.activeElement;
      return input.matches('.shadow-compose textarea') &&
        input.form.getBoundingClientRect().bottom <= window.visualViewport.height + 1;
    });
    await phone.setViewportSize(initialSize);
    await homeField.fill('');
    for (const [width, height] of [[320,568], [360,640], [390,844]]) {
      await phone.setViewportSize({ width, height });
      await firstTask.scrollIntoViewIfNeeded();
      const taskReachable = await firstTask.evaluate(el => {
        const box = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      });
      assert.ok(taskReachable, '较矮屏幕的待办可滚动到输入框上方并点击');
      const geometry = await phone.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const selectors = { summary: '.mobile-player-summary', profile: '.home-profile', link: '.home-interconnect', mainline: '.home-mainline',
          tasks: '.home-tabs', input: '.shadow-form', nav: 'nav[aria-label="一级导航"]' };
        return { ...Object.fromEntries(Object.entries(selectors).map(([key, selector]) => [key,
          document.querySelector(selector).getBoundingClientRect().toJSON()])),
          viewport: innerHeight, overflow: document.documentElement.scrollWidth - innerWidth };
      });
      const { summary: scrollArea, profile, link, mainline, tasks, input, nav } = geometry;
      assert.ok(input.height > 0
        && link.top >= profile.top - 1 && link.bottom <= profile.bottom + 1
        && mainline.top >= profile.bottom - 1 && tasks.top >= mainline.bottom - 1
        && input.top >= scrollArea.bottom - 1 && input.bottom <= nav.top + 1
        && nav.height >= 40 && Math.abs(nav.bottom - geometry.viewport) <= 1 && geometry.overflow <= 1,
        '手机首页各区块与输入框不重叠：' + JSON.stringify(geometry));
      // Exercise the same bottom-anchored list in both themes.
      const requestedTheme = width === 390 ? 'light' : 'dark';
      if (await phone.locator('html').getAttribute('data-theme') !== requestedTheme) {
        await openSettings(phone);
        await btn(phone, /^应用外观/).click();
        await btn(phone, requestedTheme === 'light' ? '切换到浅色背景' : '切换到深色背景').click();
        await phone.goto(origin + '/player/#today');
      }
      await checkComposerControls(phone);
      await capture(phone, 'Shadow-手机首屏-' + width + 'x' + height);
    }
    const mobileTabs = phone.getByRole('navigation', { name: '一级导航' });
    const tabAppearance = () => mobileTabs.evaluate(bar => ({
      barHeight: bar.offsetHeight,
      barPadding: getComputedStyle(bar).padding,
      barBackground: getComputedStyle(bar).backgroundColor,
      tabBackgrounds: Array.from(bar.querySelectorAll('.bottom-tab'), button => getComputedStyle(button).backgroundColor),
    }));
    const homeAppearance = await tabAppearance();
    assert.deepEqual(homeAppearance.tabBackgrounds, ['rgba(0, 0, 0, 0)', 'rgb(255, 255, 255)', 'rgba(0, 0, 0, 0)']);
    const headerCenters = () => phone.locator('header.topbar').evaluate(header =>
      ['.history-toggle svg', '.top-settings > :first-child'].map(selector => {
        const { x, y, width, height } = header.querySelector(selector).getBoundingClientRect();
        return [x + width / 2, y + height / 2];
      }));
    const centersAtHome = await headerCenters();
    for (const label of ['互联', '我的', '今天']) {
      await btn(mobileTabs, label).tap();
      await mobileTabs.locator('button[aria-current="page"]').filter({ hasText: label }).waitFor();
      const title = phone.locator('.topbar .shadow-return');
      if (label === '今天') await title.locator('.shadow-wordmark').waitFor();
      else await title.getByText(label === '互联' ? '零一互联' : label, { exact: true }).waitFor();
      assert.deepEqual(await tabAppearance(), homeAppearance, label + '的导航样式应与首页一致');
      const todayColor = label === '今天' ? 'rgb(23, 23, 23)' : 'rgb(102, 102, 102)';
      await phone.waitForFunction(color => getComputedStyle(document.querySelector('.bottom-tab--today')).color === color, todayColor);
      assert.ok(await mobileTabs.evaluate(bar => {
        const current = bar.querySelector('[aria-current="page"]');
        const style = getComputedStyle(current);
        return current.matches('.bottom-tab--today') ? style.fontWeight === '850' : style.fontSize === '17px';
      }), '当前模块以字重或字号标识');
      assert.deepEqual(await headerCenters(), centersAtHome, label + '的顶栏图标应在同一位置');
      if (label === '我的') {
        const viewport = phone.viewportSize();
        await phone.setViewportSize({ ...viewport, height:400 });
        await phone.evaluate(() => window.scrollTo(0, 200));
        await phone.waitForFunction(() => scrollY > 0);
        assert.deepEqual(await headerCenters(), centersAtHome, '滚动个人档案时两侧图标仍固定');
        await phone.setViewportSize(viewport);
      }
    }
    await phone.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await btn(mobileTabs, '今天').evaluate(el => getComputedStyle(el).transitionProperty), 'none');
    await phone.emulateMedia({ reducedMotion: 'no-preference' });
    const homeRefresh = phone.waitForResponse(r => r.url().endsWith('/player/v1/state') && r.ok());
    await btn(summary, '完成整理校园踏勘笔记').click();
    await firstTask.waitFor({ state: 'hidden' });
    await homeRefresh;
    assert.equal(await phone.locator('.toast').count(), 0, '手机首页点击完成后没有底部提示');
    await post(desktop, 'player/v1/personal/import', {
      documents: [
        { title: '校园踏勘', text: '北入口与食堂外的人流还没比较。' },
      ],
    });
    await pc.goto(origin + '/player/#today');
    await pc.getByLabel('给 Shadow 发消息').waitFor();
    for (const width of [700, 1440]) {
      await pc.setViewportSize({ width, height: 950 });
      const geometry = await pc.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const selectors = { profile: '.home-profile', mainline: '.home-mainline',
          tasks: '.home-tabs', summary: '.home-summary', form: '.shadow-form', nav: 'nav[aria-label="一级导航"]' };
        return { ...Object.fromEntries(Object.entries(selectors).map(([key, selector]) => [key,
          document.querySelector(selector).getBoundingClientRect().toJSON()])),
          overflow: document.documentElement.scrollWidth - innerWidth };
      });
      const { profile, mainline, tasks, summary, form, nav } = geometry;
      assert.ok(profile.height > 0 && mainline.top >= profile.bottom - 1
        && tasks.top >= mainline.bottom - 1
        && (form.left >= summary.right - 1 || form.top >= summary.bottom - 1)
        && nav.height >= 40 && geometry.overflow <= 1, '平板与电脑布局：' + JSON.stringify(geometry));
    }
    await checkComposerControls(pc, { desktop: true });
    await btn(pc, '添加附件').focus();
    // macOS Safari uses Option-Tab for full keyboard navigation between buttons.
    const tabKey = process.platform === 'darwin' && browser.browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab';
    await pc.keyboard.press(tabKey);
    await pc.getByRole('textbox', { name: '给 Shadow 发消息' }).and(pc.locator(':focus')).waitFor();
    await pc.keyboard.press(tabKey);
    await btn(pc, '录音').and(pc.locator(':focus')).waitFor();
    await pc.keyboard.press(tabKey);
    await btn(pc, '对话设置').and(pc.locator(':focus')).waitFor();

    await capture(pc, 'Shadow-电脑');
    await btn(pc.getByRole('navigation'), '我的').click();
    await btn(pc, /^模型接入/).click();
    await btn(pc, '站点默认').click();
    await pc.getByText('名称、协议与请求路径', {exact:true}).click();
    await pc.getByLabel('名称', { exact: true }).fill('零一测试');
    await pc.getByLabel('API 地址', { exact: true }).fill(fixture.url + '/v1');
    await choose(pc.getByRole('combobox', { name: 'API 协议' }), 'OpenAI Responses API 兼容');
    await pc.getByLabel('API Key').fill('fixture-shadow-token');
    await btn(pc, '保存并获取模型').click();
    await pc.getByText('获取到 2 个模型。', { exact: false }).waitFor();
    await btn(pc, '保存提供方').click();
    await pc.getByText('提供方已保存。', { exact: true }).waitFor();
    await btn(pc, '检查连接').click();
    await pc.getByText('连接检查通过，模型已返回文本。').waitFor();
    await btn(pc, '检查工具调用').click();
    await pc.getByText('工具检查通过，已调用测试工具并读回结果。').waitFor();
    await choose(pc.getByRole('combobox', { name: '测试或设为默认的模型' }), 'shadow-second');
    await btn(pc, '设为默认模型').click();
    await pc.getByText('默认模型已更新，下一轮对话生效。').waitFor();
    await pc.goto(origin + '/player/#settings-default');
    await pc.waitForURL('**/#providers');
    await btn(pc, '我的接入').click();
    await pc.getByText('站点默认 · shadow-second', {exact:true}).waitFor();
    await btn(pc, '站点默认').click();
    await pc.getByRole('combobox', {name:'测试或设为默认的模型'}).filter({hasText:'shadow-second'}).waitFor();
    await phone.goto(origin + '/player/#providers');
    await phone
      .getByText('站点默认 · shadow-second', { exact: true })
      .waitFor();
    await capture(phone, 'Shadow-手机模型设置');
    assert.equal(
      await phone.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    const member = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
    try {
      const registered = await member.request.post(origin + '/api/community/register', {
        data: {name:'个人测试', email:'own-ai@example.test', password:randomUUID()},
        headers: { origin, 'X-Community-Request':'1' },
      });
      assert.ok(registered.ok(), '注册普通玩家');
      const personal = await member.newPage();
      personal.setDefaultTimeout(8500);
      await personal.goto(origin + '/player/#me');
      await btn(personal, /^模型接入/).click();
      await personal.getByText('站点默认 · shadow-second', { exact:true }).waitFor();
      assert.equal(await personal.getByRole('alert').count(), 0, '首次添加个人模型时可直接填写');
      assert.equal(await btn(personal, '站点默认').count(), 0);
      await personal.getByLabel('API 地址', {exact:true}).fill('https://api.01yapi.com');
      await personal.getByLabel('API Key').fill('fixture-personal-key');
      await personal.getByPlaceholder('输入模型 ID').fill('my-test-model');
      await btn(personal, '保存提供方').click();
      await personal.getByText('api.01yapi.com / my-test-model', {exact:true}).waitFor();
      assert.equal(await personal.getByLabel('API Key').inputValue(), '');
      await personal.reload();
      await personal.getByText('api.01yapi.com / my-test-model', {exact:true}).waitFor();
      const providerErrors = [];
      personal.on('pageerror', error => providerErrors.push(error.message));
      await btn(personal, '添加提供方').click();
      await personal.getByRole('heading', {name:'添加模型提供方'}).waitFor();
      assert.equal(await personal.getByPlaceholder('输入模型 ID').inputValue(), '');
      assert.deepEqual(providerErrors, []);
      await btn(personal, /api\.01yapi\.com.*个模型/).click();
      await btn(personal, '恢复默认').click();
      await personal.getByText('站点默认 · shadow-second', {exact:true}).waitFor();
      await personal.getByLabel('API Key').getAttribute('placeholder').then(value=>assert.match(value,/已保存密钥/));
      await btn(personal, '设为默认模型').click();
      await personal.getByText('api.01yapi.com / my-test-model', {exact:true}).waitFor();
      await phone.reload();
      await phone.getByText('站点默认 · shadow-second', {exact:true}).waitFor();
    } finally {
      await member.close();
    }
    await btn(pc, /回到 Shadow$/).click();
    const grant = async (page, categories) => {
      await btn(page, '对话设置').click();
      const panel = page.getByRole('dialog', {name:'对话设置'});
      for (const name of ['主线、计划与课表', '笔记', '决定', '健康、生活费与专注'])
        assert.equal(await panel.getByLabel(name, {exact:true}).isChecked(), false, name);
      for (const name of categories) {
        if (name === '历史对话') await choose(panel.getByRole('combobox', { name }), '本段已授权的全部记录');
        else await panel.getByLabel(name, {exact:true}).check();
      }
      await btn(panel, '关闭').click();
    };
    await grant(pc, ['主线、计划与课表', '笔记']);
    const messageField = pc.getByLabel('给 Shadow 发消息');
    await messageField.click();
    assert.equal(await messageField.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
    await messageField.fill('翻一下踏勘笔记，帮我选一件事，加到今天待办。');
    assert.match(pc.url(), /#chat(?:\?conversation=[^&]+)?$/, '从对话设置进入的草稿仍可编辑');
    let resumeSend;
    const pendingSend = new Promise(resolve => { resumeSend = resolve; });
    const requestKeys = [];
    const holdSend = async route => {
      requestKeys.push(route.request().headers()['idempotency-key']);
      await pendingSend;
      await route.continue();
    };
    await pc.route('**/shadow/send', holdSend);
    try {
      await btn(pc, '发送').click();
      await pc.waitForURL(/#chat\?conversation=[^&]+$/);
      await pc.getByRole('log').getByText('翻一下踏勘笔记，帮我选一件事，加到今天待办。', { exact: true }).waitFor();
      await pc.locator('.shadow-form').getByRole('button', { name: '录音' }).waitFor();
      assert.equal(await pc.getByRole('region', { name: '个人信息' }).count(), 0);
      await pc.goBack();
      await pc.getByRole('region', { name: '个人信息' }).waitFor();
      await pc.goForward();
      await btn(pc, '返回首页').waitFor();
    } finally { resumeSend(); }
    await pc.getByRole('log').getByText('画北入口人流草图', { exact: true }).waitFor();
    assert.equal(suite.db.prepare('SELECT count(*) AS n FROM tasks WHERE owner_id=? AND title=?')
      .get(phoneState.player.id, '画北入口人流草图').n, 0);
    await btn(pc, '确认保存').click();
    await pc.getByRole('log').getByRole('button', { name: /查看.*(?:修改|编辑)/ }).waitFor();
    await pc.unroute('**/shadow/send', holdSend);
    assert.equal(requestKeys.length, 1, '第一条消息在切页/返回中仅发送一次');
    assert.ok(requestKeys[0]);
    assert.doesNotMatch(JSON.stringify(fixture.requests.at(-1).body.tools), /read_player_status|search_history|find_decisions/);
    assert.match(await pc.locator('.shadow-answer').innerText(), /北入口/);
    await btn(pc, '校园踏勘').click();
    await pc
      .getByRole('dialog')
      .getByText('北入口与食堂外的人流还没比较。')
      .waitFor();
    await btn(pc.getByRole('dialog'), '关闭').click();
    await btn(phone, /回到 Shadow$/).click();
    await phone.reload();
    assert.equal(await phone.getByRole('log').count(), 0);
    await btn(phone.getByRole('banner'), '日历').click();
    await phone.getByRole('button', { name: '待办', exact: true }).click();
    await phone.locator('.task-page').getByText('画北入口人流草图', { exact: true }).click();
    assert.equal(await phone.getByRole('dialog').locator('[name=title]').inputValue(), '画北入口人流草图');
    await btn(phone.getByRole('dialog'), '关闭').click();
    await phone.locator('header .shadow-return').click();
    await summary.waitFor();
    assert.ok(await phone.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+1));
    assert.ok(await phone.evaluate(()=>document.querySelector('.shadow-form').getBoundingClientRect().bottom<=innerHeight));
    await btn(phone,'聊天记录').click();
    const history=phone.getByRole('dialog',{name:'聊天记录'});
    await history.getByRole('button',{name:/翻一下踏勘笔记/}).click();
    await phone.waitForURL(/#chat\?conversation=[^&]+$/);
    await phone.getByRole('log').getByText('画北入口人流草图', { exact: true }).waitFor();
    await capture(phone, 'Shadow-手机对话');
    await phone.locator('.shadow-form').getByRole('button', { name: '录音' }).waitFor();
    assert.ok(await phone.evaluate(() => document.querySelector('.shadow-form').getBoundingClientRect().bottom <= innerHeight + 1));
    await phone.getByLabel('给 Shadow 发消息').fill('改到明天');
    await phone.getByText('当前对话没有本轮可引用的计划。').waitFor();
    assert.equal(await btn(phone, '发送并保存计划').count(), 0);
    await phone.getByLabel('给 Shadow 发消息').fill('');

    // The source turn used notes as well as agenda. Authorize both to refer to that turn.
    await grant(phone, ['主线、计划与课表', '笔记', '历史对话']);
    await btn(phone, '聊天记录').click();
    await history.getByRole('button',{name:/翻一下踏勘笔记/}).click();
    await phone.getByLabel('给 Shadow 发消息').fill('改到明天');
    const tomorrow = new Date(Date.parse(dueToday) + 86400000).toISOString().slice(0, 10);
    await phone.getByText('当前对话中的计划「画北入口人流草图」 · 目标日期 ' + tomorrow, { exact: true }).waitFor();
    const modelCallsBeforeChange = fixture.requests.length;
    await btn(phone, '发送').click();
    await btn(phone, '确认改期').click();
    await phone.getByRole('log').locator('article').last().getByRole('button', { name: /查看.*(?:修改|编辑)/ }).waitFor();
    assert.equal(fixture.requests.length, modelCallsBeforeChange, '指定待办的改期与确认直接使用待办域');
    const taskDate = suite.db.prepare("SELECT due_date FROM tasks WHERE owner_id=? AND title=? AND status='open'")
      .get(phoneState.player.id, '画北入口人流草图').due_date;
    await btn(phone, '返回首页').click();
    await phone.waitForURL('**/#today');
    assert.equal(taskDate, tomorrow);
    assert.equal(await btn(summary,'日程').getAttribute('aria-pressed'),'true');
    await btn(summary,'待办').click();
    await summary.getByText('恭喜你，今日事，今日毕！', { exact: true }).waitFor();
    await pc.reload();
    await pc.getByRole('log').locator('article').last().getByRole('button', { name: /查看.*(?:修改|编辑)/ }).click();
    assert.equal(
      await pc.getByRole('dialog').locator('[name=title]').inputValue(),
      '画北入口人流草图',
    );
    assert.equal(
      suite.db.prepare('SELECT count(*) AS n FROM tasks WHERE owner_id=?').get(phoneState.player.id).n,
      2,
    );
    assert.equal(
      suite.db.prepare('SELECT count(*) AS n FROM shadow_turns WHERE owner_id=?').get(phoneState.player.id).n,
      2,
    );
    for (let after = 2; after < 22; after++) {
      await post(desktop, 'player/v1/shadow/send', {
        text: '查找笔记：历史翻页校验 ' + (after + 1), conversationId: randomUUID(), after: 0,
        scopes: ['knowledge'],
      });
    }
    await btn(phone.getByRole('navigation'), '我的').click();
    await btn(phone, '聊天记录').click();
    await history.getByRole('button', { name: /历史翻页校验 22/ }).waitFor();
    assert.equal(await history.locator('li').count(), 20);
    await btn(history, '更早的对话').click();
    await history.getByRole('button', { name: /翻一下踏勘笔记/ }).click();
    const opened = phone.getByRole('log');
    await opened.getByText('改到明天', { exact: true }).waitFor();
    assert.doesNotMatch(await opened.innerText(), /历史翻页校验/);
    assert.equal(await opened.locator('article[data-seq]').count(), 2);
    assert.ok(await phone.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1));
    await checkArchivedTimetable(phone, suite.db, phoneState.player.id, post);
    assert.deepEqual(errors, []);
  },
);
