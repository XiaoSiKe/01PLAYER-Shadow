import assert from 'node:assert/strict';
import { choose } from './choices.mjs';
import { openNewPlan } from './player-ui.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { devices } from 'playwright-core';

async function assertMainlinePage(page) {
  await page.getByRole('banner').getByRole('heading', { name: '主线', level: 1, exact: true }).waitFor();
  assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1);
  const content = page.getByRole('main').locator('.mainline-page');
  await content.getByRole('heading', { name: '人生方向', exact: true }).waitFor();
  assert.deepEqual((await content.getByRole('heading', { level: 2 }).allTextContents()).map(s => s.trim()),
    ['当前主线', '我的主线', '人生方向']);
  assert.doesNotMatch(await content.textContent(), /待办|完成这一步|安排下一步|每日思考/);
}

async function assertPlanningFirstScreen(page, viewport) {
  await page.setViewportSize(viewport);
  const dashboard = page.locator('.home-dashboard');
  const [profile, goal, notice, tasks] = await Promise.all([
    '.home-profile', '.home-mainline', '.home-notice', '.home-tabs',
  ].map(selector => dashboard.locator(selector).boundingBox()));
  assert.ok(profile && goal && notice && tasks, '首页主要区域已渲染');
  assert.ok(goal.y >= profile.y + profile.height - 1 && notice.y >= goal.y + goal.height - 1 &&
    tasks.y >= notice.y + notice.height - 1, '个人信息、主线、提醒和待办/日程按顺序排列');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), '首页没有横向溢出');
  const create = page.getByRole('button', { name: '新建日程', exact: true });
  const box = await create.boundingBox();
  assert.ok(box && box.width >= 44 && box.height >= 44, '新增保持可点击的触控区域');
  if (viewport.width < 700) {
    assert.equal(await page.getByRole('button', { name: '今日概览', exact: true }).count(), 0, '已登录的手机首页也不显示今日概览');
    await page.getByRole('banner').getByRole('button', { name: '日历', exact: true }).click({ trial: true });
  }
}

export async function planningJourney(browser, address, register, databasePath) {
  // Keep the three same-day test slots on the player's calendar even when CI runs late.
  const hourInShanghai = (new Date().getUTCHours() + 8) % 24;
  const timezoneId = hourInShanghai >= 20 ? 'UTC' : 'Asia/Shanghai';
  const context = await browser.newContext({
    ...devices['iPhone 13'],
    timezoneId,
    locale: 'zh-CN',
  });
  try {
    await register(
      context,
      address,
      '林知夏',
      'planning-journey@01player.test',
    );
    const page = await context.newPage();
    const origin = new URL(address).origin;
    const button = (name, scope = page) =>
      scope.getByRole('button', { name, exact: true });
    const state = async () =>
      (await context.request.get(origin + '/api/player/v1/state')).json();
    const post = async (route, data) => {
      const res = await context.request.post(
        origin + '/api/player/v1/' + route,
        {
          data,
          headers: {
            Origin: origin,
            'X-Player-Request': '1',
            'Idempotency-Key': randomUUID(),
          },
        },
      );
      assert.ok(res.ok(), await res.text());
      return res.json();
    };
    const shot = async (name) => {
      if (process.env.SHADOW_SCREENSHOTS)
        await page.screenshot({
          path: join(process.env.SHADOW_SCREENSHOTS, name + '.png'),
        });
    };
    const form = page.getByRole('dialog');
    const save = async () => {
      await button('保存', form).click();
      await form.waitFor({ state: 'hidden' });
    };
    const signals = page.getByRole('complementary', { name: '今日提醒' });
    const noticeTitle = signals.locator('.notice-live strong');
    const academics = { school: '江城大学', grade: '大三', major: '城市设计' };
    await post('profile/save', { timezone:timezoneId, preferences: academics });
    await page.goto(address + '#today');
    await page.getByRole('heading', { name: '林知夏', exact: true }).waitFor();
    await button('今日打卡', signals).click();
    await signals.getByRole('status').getByText('已坚持打卡 1 天',{exact:true}).waitFor();
    await signals.waitFor({state:'detached'});
    await page.goto(address + '#goals');
    await assertMainlinePage(page);
    await button('写下方向').click();
    await form.getByLabel('长期想走向哪里').fill('用设计改善日常生活');
    await save();
    await button('添加主线').click();
    for (const [key, value] of Object.entries({
      title: '完成第一本街区观察手册',
      reason: '把观察变成设计依据',
      nextStep: '走访北街的三家小店',
      criteria: '整理成册并交给同学试读',
    }))
      await form.locator('[name=' + key + ']').fill(value);
    await save();
    await page.goto(address + '#today');
    await page.locator('.home-mainline-link').getByText('完成第一本街区观察手册', { exact:true }).waitFor();
    assert.equal(await signals.count(), 0, '主线不再占用日程提醒');
    assert.equal(new URL(page.url()).hash, '#today');
    assert.equal(await button('安排下一步').count(), 0);
    await page.locator('.home-mainline-link').click();
    await assertMainlinePage(page);
    await page.locator('header .shadow-return').click();
    await openNewPlan(page);
    const taskTitle = '给北街店主打电话';
    await form.locator('[name=title]').fill(taskTitle);
    assert.equal(await form.getByText('关联',{exact:true}).count(),0);
    await save();
    await page.goto(address + '#today');
    const now = Date.now();
    await post('domains/course.save', {
      title: '城市设计工作坊',
      location: '设计楼 302',
      important: 1,
      startsAt: new Date(now - 60000).toISOString(),
      endsAt: new Date(now + 45 * 60000).toISOString(),
    });
    for (const [title, location, start, end] of [
      ['建筑摄影', '美术楼 105', 50, 95],
      ['材料与构造', '实验室 201', 160, 185],
      ['明日讨论课', '讨论室', 1440, 1485],
    ]) {
      await post('domains/course.save', {
        title, location,
        startsAt: new Date(now + start * 60000).toISOString(),
        endsAt: new Date(now + end * 60000).toISOString(),
      });
    }
    await page.reload();
    const schedule = page.getByRole('region', {name:'日程待办',exact:true});
    const courses = schedule.getByRole('list', { name: '今日日程', exact: true });
    const slots = courses.getByRole('listitem');
    await slots.first().locator('.schedule-item').filter({hasText:'城市设计工作坊'}).waitFor();
    await slots.first().getByText('重要', { exact: true }).waitFor();
    assert.match(await slots.first().innerText(), /进行中.*设计楼 302/);
    assert.match(await slots.nth(1).innerText(), /下一项.*美术楼 105/);
    assert.equal(await slots.count(), 3);
    const untimed = schedule.getByRole('button', {name:taskTitle,exact:true});
    await untimed.waitFor();
    assert.ok(await courses.evaluate(el=>el.compareDocumentPosition(el.closest('.home-panel').querySelector('.home-task-detail')) & Node.DOCUMENT_POSITION_FOLLOWING),
      '今日先显示定时计划，再显示仅有日期的计划');
    assert.equal(await courses.locator('.schedule-item').count(), 3);
    assert.equal(await courses.getByRole('button',{name:/^完成/}).count(),3);
    assert.equal(await slots.locator('time[datetime]').count(), 6);

    const link = page.getByRole('button', { name: /如影随形.*零一灵感/ });
    await button('互联',page.getByRole('navigation',{name:'一级导航'})).click();
    await page.waitForURL(/#interconnect$/);
    const search = button('搜索零一互联',page.getByRole('banner'));
    await search.click();
    const searchInput = page.getByRole('searchbox',{name:'搜索零一互联'});
    await searchInput.fill('飞书');
    assert.equal(await page.locator('.connect-list li').count(),1);
    await searchInput.press('Escape');
    assert.ok(await search.evaluate(el=>el===document.activeElement));
    await button('办公',page.getByRole('group',{name:'零一互联分类'})).click();
    await page.getByRole('button',{name:/Microsoft Learn MCP/}).click();
    await page.waitForURL(/#settings-mcp$/);
    await page.locator('.mcp-editor').waitFor();
    await button('返回零一互联').click();
    await page.waitForURL(/#interconnect$/);
    await page.goto(address + '#ledger');
    await button('设置起始余额').click();
    const balance = form.getByLabel('当前可用余额（元）');
    const daily = form.getByLabel('每日必要开销（元）');
    await balance.fill('316.50');
    await daily.fill('30');
    await save();
    await page.goto(address + '#today');
    await link.waitFor();
    assert.equal((await state()).supplyReport.availableCents, 31650);

    await post('shadow/send', { conversationId: randomUUID(), text: '查找笔记：上周的踏勘记录', after: 0, scopes: ['knowledge'] });
    await page.reload();
    await link.waitFor();
    await button('聊天记录').click();
    await page.getByRole('dialog', { name: '聊天记录' }).getByRole('button', { name: /上周的踏勘记录/ }).click();
    await page.getByRole('log').getByText('查找笔记：上周的踏勘记录', { exact: true }).waitFor();
    await Promise.all([
      page.waitForResponse(res => new URL(res.url()).pathname.endsWith('/shadow/history') && res.ok()),
      page.reload(),
    ]);
    await page.getByRole('log').getByText('查找笔记：上周的踏勘记录', { exact: true }).waitFor();
    await button('返回首页').click();
    await link.waitFor();
    assert.equal(await page.getByRole('log').count(), 0, '手机首屏保留今日安排，历史由聊天记录打开');

    await assertPlanningFirstScreen(page, { width: 320, height: 568 });
    await assertPlanningFirstScreen(page, { width: 390, height: 844 });
    await shot('人生主线与课程-手机');
    await assertPlanningFirstScreen(page, { width: 1280, height: 900 });
    await shot('人生主线与课程-电脑');
    await button('日历', page.getByRole('banner')).click();
    await page.waitForURL('**/#tasks');
    await page.goto(address + '#today');

    // Clock travel is scoped to a separate context so reminders and focus timers
    // in the remainder of this journey keep using real time.
    const later = await browser.newContext({ timezoneId, storageState: await context.storageState() });
    try {
      const timetable = await later.newPage();
      await timetable.clock.install({ time: new Date(now) });
      await timetable.goto(address + '#today');
      const laterSlots = timetable.locator('.schedule-list li');
      await laterSlots.first().locator('.schedule-item').filter({hasText:'城市设计工作坊'}).waitFor();
      await timetable.clock.fastForward(46 * 60000);
      await laterSlots.first().getByText('建筑摄影', { exact: true }).waitFor();
      assert.match(await laterSlots.first().innerText(), /下一项/);
      assert.match(await laterSlots.nth(1).innerText(), /材料与构造/);
      const laterNotice = timetable.getByRole('complementary',{name:'今日提醒'});
      await laterNotice.locator('.notice-live').getByText('即将开始 · 建筑摄影', {exact:true}).waitFor();
      assert.match(await laterNotice.locator('.notice-live').innerText(), /[1-4] 分钟后 · 美术楼 105/);
      await timetable.clock.fastForward(50 * 60000);
      await laterSlots.first().getByText('材料与构造', {exact:true}).waitFor();
      await laterNotice.waitFor({ state:'detached' });
      await timetable.clock.fastForward(6 * 60000);
      await laterNotice.locator('.notice-live').getByText('即将开始 · 材料与构造', {exact:true}).waitFor();
      await timetable.clock.fastForward(84 * 60000);
      await laterNotice.waitFor({ state:'detached' });
      await timetable.locator('.schedule-list').waitFor({ state: 'detached' });
    } finally { await later.close(); }

    await post('health/log', {
      kind: 'health',
      title: '晨间自评',
      localDate: (await state()).personal.today,
      details: { life: 24 },
    });
    await page.goto(address + '#ledger');
    await button('校准余额').click();
    assert.equal(await balance.inputValue(), '316.5');
    assert.equal(await daily.inputValue(), '30');
    await balance.fill('60');
    await save();
    await page.goto(address + '#today');
    await page.reload();
    await page.setViewportSize({ width: 390, height: 844 });
    const current = noticeTitle.filter({hasText:'正在进行 · 城市设计工作坊'});
    await current.waitFor();
    const courseBox = await courses.boundingBox();
    const alertBox = await signals.boundingBox();
    assert.ok(alertBox.y + alertBox.height <= courseBox.y + 1, '当前提醒位于日程之前');
    assert.equal(await signals.getByRole('button').count(), 0, '日程提醒静态展示，没有下一条控件');
    assert.match(await signals.locator('.notice-live').innerText(), /\d\d:\d\d–\d\d:\d\d · 设计楼 302/);
    const recorded = await state();
    assert.equal(recorded.supplyReport.availableCents, 6000);
    assert.equal(recorded.supplyReport.dailyCents, 3000);
    assert.equal(recorded.health.states.find(item => item.metric === 'life').value, 24);
    assert.doesNotMatch(await signals.textContent(), /健康自评|生活费|走访北街|下一条提醒/);
    await current.click();
    assert.equal(new URL(page.url()).hash, '#today');
    assert.ok(await current.isVisible());
    await page.reload();
    await current.waitFor();
    await button('我的',page.getByRole('navigation',{name:'一级导航'})).click();
    await page.getByRole('region',{name:'玩家空间'}).waitFor();
    assert.equal(await button('首页提醒偏好').count(),0);
    await button('今天',page.getByRole('navigation',{name:'一级导航'})).click();
    await current.waitFor();
    await page.locator('.home-mainline-link').click();
    await assertMainlinePage(page);
    assert.ok(!(await page.getByRole('main').textContent()).includes(taskTitle), '关联的计划标题不进入主线详情');
    await page.goto(address + '#today');
    const completeTask = button('完成' + taskTitle);
    const [completion] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/domains/task.save')),
      completeTask.click(),
    ]);
    assert.ok(completion.ok());
    await completeTask.waitFor({ state: 'hidden' });
    assert.equal((await state()).domains.tasks[0].status, 'done');
    await page.goto(address + '#me');
    const identity = page.getByRole('region', { name: '个人资料', exact: true });
    const editIdentity = identity.getByRole('button', { name: '编辑玩家资料', exact: true });
    const bio = '喜欢用脚步认识城市。';
    await editIdentity.waitFor();
    assert.doesNotMatch(await identity.textContent(), /江城大学|大三|城市设计/);
    assert.equal(await button('编辑资料', identity).count(), 0);
    await editIdentity.click();
    for (const label of ['学校', '年级', '专业', '肤色', '发色', '发型'])
      assert.equal(await form.getByLabel(label, { exact: true }).count(), 0);
    await form.getByLabel('玩家昵称').fill('北街观察员');
    await form.getByLabel('个人简介').fill(bio);
    await save();
    await identity.getByRole('heading', { name: '北街观察员' }).waitFor();
    await identity.getByText(bio, { exact: true }).waitFor();
    await editIdentity.click();
    assert.equal(await form.getByLabel('个人简介').inputValue(), bio);
    await form.getByLabel('玩家昵称').fill('');
    await save();
    await identity.getByRole('heading', { name: '林知夏' }).waitFor();
    const { avatar, preferences } = (await state()).player;
    assert.equal(avatar.nickname, '', '清空玩家昵称后显示账号名');
    assert.equal(preferences.bio, bio);
    assert.deepEqual(Object.fromEntries(Object.keys(academics).map(key => [key, preferences[key]])), academics, '旧学业资料仍保存在档案中');
    await identity.getByText('已坚持打卡 1 天', { exact:true }).waitFor();
    await page.getByRole('button',{name:/^专注闹钟/}).click();
    await page.waitForURL(/#focus$/);
    await page.getByRole('heading',{level:1,name:'专注闹钟',exact:true}).waitFor();
    assert.equal(await page.locator('nav.bottom').count(),0);
    const focus = page.getByRole('region', { name: '专注记录' });
    await focus.getByLabel('这次想做什么？').fill('整理北街访谈笔记');
    await choose(focus.getByRole('combobox', { name: '计划时长' }), '自定时长');
    await focus.getByLabel('分钟数').fill('18');
    await button('开始专注').click();
    await button('提前结束并保存').waitFor();
    const firstFocus = (await state()).focus.active;
    assert.equal(firstFocus.goalTitle, null);
    assert.ok(await focus.locator('.focus-total').evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 22));
    assert.equal(firstFocus.title, '整理北街访谈笔记');
    assert.equal(firstFocus.endsAt - firstFocus.startedAt, 18 * 60000);
    await page.reload();
    await button('提前结束并保存').waitFor();
    await focus.getByRole('heading', { name: '整理北街访谈笔记' }).waitFor();
    await page.getByRole('button',{name:'返回我的',exact:true}).click();
    await identity.getByText(bio,{exact:true}).waitFor();
    await shot('个人档案馆-手机');
    await page.getByRole('button',{name:/^专注闹钟/}).click();
    await button('提前结束并保存').click();
    await button('提前结束并保存').waitFor({ state: 'hidden' });
    await button('开始专注').waitFor();
    assert.equal((await state()).focus.count, 1);
    await focus.getByText('最近投入', { exact: false }).first().click();
    await focus.getByText('整理北街访谈笔记', { exact: true }).waitFor();
    await focus.getByText(/此事项累计/).waitFor();
    await focus.getByLabel('这次想做什么？').fill('整理北街访谈笔记');
    await choose(focus.getByRole('combobox', { name: '计划时长' }), '15 分钟');
    assert.equal(await focus.getByRole('checkbox').count(), 0);
    await button('开始专注').click();
    await button('提前结束并保存').waitFor();
    // Move this isolated fixture's clock near the planned end, then reload
    // through the normal API and let the real deadline expire on another page.
    const snapshot = await state();
    const testDb = new DatabaseSync(databasePath);
    try {
      const shift = snapshot.focus.active.endsAt - Date.now() - 3000;
      testDb.prepare(`UPDATE focus_sessions SET started_ms=started_ms-?,planned_end_ms=planned_end_ms-?,
        ended_ms=ended_ms-? WHERE owner_id=?`).run(shift, shift, shift, snapshot.player.id);
    } finally { testDb.close(); }
    let missedDeadline = false;
    const stateRoute = '**/api/player/v1/state';
    await page.route(stateRoute, async route => {
      const response = await route.fetch();
      const state = await response.json();
      if (!missedDeadline && state.focus?.latest?.id === snapshot.focus.active.id) {
        missedDeadline = true;
        return route.abort('internetdisconnected');
      }
      return route.fulfill({ response });
    });
    const completedFocus = page.waitForResponse(async response =>
      response.url().endsWith('/api/player/v1/state') && response.ok() &&
      (await response.json()).focus?.latest?.id === snapshot.focus.active.id, { timeout:12000 });
    await page.goto(address + '#today');
    await completedFocus;
    await page.locator('.pinned-focus').waitFor({state:'hidden'});
    assert.equal(missedDeadline, true, '到点的首次响应丢失后，仍应自行重试并归档');
    assert.equal(await page.locator('.toast,.player-notices').count(),0,'专注结束不显示浮层提示');
    await page.unroute(stateRoute);
    assert.equal((await state()).focus.count, 2);
    const archive = (await state()).focus;
    assert.ok(archive.totalMs >= 15 * 60000);
    assert.equal(archive.latest.titleTotalMs, archive.totalMs);
    assert.equal(archive.latest.goalTitle, null);
    await page.goto(address + '#running');
    await button('5 公里').click();
    await button('开始跑步').click();
    await page.getByText('本场目标 5 公里').waitFor();
    await button('暂停跑步').click();
    await page.reload();
    await page.getByText('本场目标 5 公里').waitFor();
    await button('结束跑步').click();
    await button('确认结束并保存').click();
    const history = page.getByRole('region', { name: '跑步记录' });
    await history.getByText(/5 公里目标/).waitFor();
  } finally {
    await context.close();
  }
}
