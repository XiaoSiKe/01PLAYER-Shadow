import assert from 'node:assert/strict';
import { choose } from './choices.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { devices } from 'playwright-core';

async function assertPlanningFirstScreen(page, viewport) {
  await page.setViewportSize(viewport);
  await page.getByRole('tab', { name: '待办', exact: true }).click();
  const dashboard = page.locator('.home-dashboard');
  const [profile, goal, metrics, tasks] = await Promise.all([
    '.home-profile', '.home-mainline', '.status-grid', '.home-tabs',
  ].map(selector => dashboard.locator(selector).boundingBox()));
  assert.ok(profile && goal && metrics && tasks, '首页主要区域已渲染');
  assert.ok(goal.y >= profile.y + profile.height - 1 && metrics.y >= goal.y + goal.height - 1
    && tasks.y >= metrics.y + metrics.height - 1, '个人信息、主线、状态和待办/日程按顺序排列');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), '首页没有横向溢出');
  const create = page.getByRole('button', { name: '新建待办', exact: true });
  const box = await create.boundingBox();
  assert.ok(box && box.width >= 44 && box.height >= 44, '新增保持可点击的触控区域');
  if (viewport.width < 700) {
    const all = page.getByRole('button', { name: '查看全部待办', exact: true });
    await all.scrollIntoViewIfNeeded();
    const reachable = await all.evaluate(el => {
      const footer = el.getBoundingClientRect();
      const workbench = el.closest('.home-tabs').getBoundingClientRect();
      const summary = el.closest('.mobile-player-summary');
      const availableEnd = summary.getBoundingClientRect().bottom - parseFloat(getComputedStyle(summary).paddingBottom);
      const target = document.elementFromPoint(footer.x + footer.width / 2, footer.y + footer.height / 2);
      return el.contains(target) && Math.abs(workbench.bottom - footer.bottom) <= 1 && workbench.bottom >= availableEnd - 1;
    });
    assert.ok(reachable, '查看全部待办位于工作区底部，可以滚动到输入框上方点击');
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
    await page.goto(address + '#goals');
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
    await page.locator('.home-mainline-link').waitFor();
    assert.equal(await button('安排下一步').count(), 0);
    await page.locator('.home-mainline-link').click();
    await button('新建待办').click();
    await form.locator('[name=title]').fill('走访北街的三家小店');
    await form.getByText('关联', { exact: true }).click();
    await choose(form.getByRole('combobox', { name: '所属主线' }), '完成第一本街区观察手册');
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
      ['材料与构造', '实验室 201', 110, 155],
      ['明日讨论课', '讨论室', 1440, 1485],
    ]) {
      await post('domains/course.save', {
        title, location,
        startsAt: new Date(now + start * 60000).toISOString(),
        endsAt: new Date(now + end * 60000).toISOString(),
      });
    }
    await page.reload();
    await page.getByRole('tab', { name: '日程', exact: true }).click();
    const signals = page.getByRole('complementary', { name: '今日提醒' });
    const schedule = page.getByRole('tabpanel', { name: '日程', exact: true });
    const courses = schedule.getByRole('list', { name: '今日课程', exact: true });
    const slots = courses.getByRole('listitem');
    await slots.first().getByRole('button', { name: /城市设计工作坊/ }).waitFor();
    await slots.first().getByText('重要', { exact: true }).waitFor();
    assert.match(await slots.first().innerText(), /正在上课.*设计楼 302/);
    assert.match(await slots.nth(1).innerText(), /下一节.*美术楼 105/);
    assert.equal(await slots.count(), 3);
    await page.getByRole('status').filter({ hasText: '今日日程 3 项' }).waitFor();
    assert.equal(await courses.getByRole('button').count(), 3);
    assert.equal(await slots.locator('time[datetime]').count(), 6);

    const link = page.getByRole('button', { name: /零一互联.*如影随形/ });
    await link.click();
    await page.waitForURL(/#interconnect$/);
    await page.goto(address + '#health');
    await page.getByRole('button', { name: /生活费账本/ }).click();
    await button('设置起始余额').click();
    const balance = form.getByLabel('当前可用余额（元）');
    const daily = form.getByLabel('每日必要开销（元）');
    await balance.fill('316.50');
    await daily.fill('30');
    await save();
    await page.goto(address + '#today');
    await link.waitFor();
    assert.equal((await state()).supplyReport.availableCents, 31650);

    await post('shadow/send', { conversationId: randomUUID(), text: '上周的踏勘记录', after: 0, mode: 'local', scopes: [] });
    await page.reload();
    await link.waitFor();
    await button('聊天记录').click();
    await page.getByRole('dialog', { name: '聊天记录' }).getByRole('button', { name: /上周的踏勘记录/ }).click();
    await page.getByRole('log').getByText('上周的踏勘记录', { exact: true }).waitFor();
    await Promise.all([
      page.waitForResponse(res => new URL(res.url()).pathname.endsWith('/shadow/history') && res.ok()),
      page.reload(),
    ]);
    await page.getByRole('log').getByText('上周的踏勘记录', { exact: true }).waitFor();
    await button('返回首页').click();
    await link.waitFor();
    assert.equal(await page.getByRole('log').count(), 0, '手机首屏保留今日安排，历史由聊天记录打开');

    await assertPlanningFirstScreen(page, { width: 320, height: 568 });
    await assertPlanningFirstScreen(page, { width: 390, height: 844 });
    await shot('人生主线与课程-手机');
    await assertPlanningFirstScreen(page, { width: 1280, height: 900 });
    await shot('人生主线与课程-电脑');
    await page.getByRole('tab', { name: '日程', exact: true }).click();
    await button('查看全部日程', schedule).click();
    await page.waitForURL('**/#schedule');
    await page.goto(address + '#today');

    // Clock travel is scoped to a separate context so reminders and focus timers
    // in the remainder of this journey keep using real time.
    const later = await browser.newContext({ timezoneId, storageState: await context.storageState() });
    try {
      const timetable = await later.newPage();
      await timetable.clock.install({ time: new Date(now) });
      await timetable.goto(address + '#today');
      await timetable.getByRole('tab', { name: '日程', exact: true }).click();
      const laterSlots = timetable.locator('.schedule-list li');
      await laterSlots.first().getByRole('button', { name: /城市设计工作坊/ }).waitFor();
      await timetable.clock.fastForward(46 * 60000);
      await laterSlots.first().getByText('建筑摄影', { exact: true }).waitFor();
      assert.match(await laterSlots.first().innerText(), /下一节/);
      assert.match(await laterSlots.nth(1).innerText(), /材料与构造/);
      await timetable.clock.fastForward(115 * 60000);
      await timetable.locator('.schedule-list').waitFor({ state: 'detached' });
    } finally { await later.close(); }

    await post('health/log', {
      kind: 'health',
      title: '晨间自评',
      localDate: (await state()).personal.today,
      details: { life: 24 },
    });
    await page.goto(address + '#health');
    await page.getByRole('button', { name: /生活费账本/ }).click();
    await button('校准余额').click();
    assert.equal(await balance.inputValue(), '316.5');
    assert.equal(await daily.inputValue(), '30');
    await balance.fill('60');
    await save();
    await page.goto(address + '#today');
    await page.reload();
    await page.getByRole('tab', { name: '日程', exact: true }).click();
    const healthWarning = signals.getByRole('button', { name: /健康自评偏低.*24/ });
    await healthWarning.waitFor();
    assert.equal(await page.getByText('生活费约够 2 天', { exact: true }).count(), 0);
    const courseBox = await courses.boundingBox();
    const alertBox = await healthWarning.boundingBox();
    assert.ok(alertBox.y + alertBox.height <= courseBox.y + 1, '健康提醒位于日程之前');
    await signals.getByRole('button', { name: '今天不再显示这条提醒' }).click();
    await healthWarning.waitFor({ state: 'hidden' });
    await page.reload();
    await link.waitFor();
    assert.equal(await healthWarning.count(), 0, '关闭后刷新当天不再展示同类提醒');
    const dismiss = button('收起提示');
    if (await dismiss.isVisible()) await dismiss.click();
    await page.locator('.home-mainline-link').click();
    await button('完成这一步').click();
    await page.locator('.mainline-progress').filter({ hasText: '1/1' }).waitFor();
    assert.equal((await state()).domains.tasks[0].status, 'done');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(address + '#me');
    await button('编辑资料').click();
    await form.getByLabel('学校').fill('江城大学');
    await form.getByLabel('年级').fill('大三');
    await form.getByLabel('专业').fill('城市设计');
    await form.getByLabel('个人简介').fill('设计学生，喜欢用脚步认识城市。');
    await save();
    await page.getByText('江城大学 · 大三 · 城市设计', { exact: true }).waitFor();
    await button('编辑资料').click();
    await form.getByLabel('年级').fill('');
    await save();
    await page.getByText('江城大学 · 城市设计', { exact: true }).waitFor();
    const identity = page.getByRole('region', { name: '个人资料', exact: true });
    await identity.getByRole('button', { name: '装扮角色' }).click();
    await form.getByLabel('角色昵称').fill('北街观察员');
    await save();
    await identity.getByRole('heading', { name: '北街观察员' }).waitFor();
    await identity.getByRole('button', { name: '装扮角色' }).click();
    await form.getByLabel('角色昵称').fill('');
    await save();
    await identity.getByRole('heading', { name: '林知夏' }).waitFor();
    assert.equal((await state()).player.avatar.nickname, '', '清空角色昵称后显示账号名');
    await button('今日打卡').click();
    await button('今日已打卡').waitFor();
    await page.locator('.me-focus > summary').click();
    const focus = page.getByRole('region', { name: '专注记录' });
    await focus.getByLabel('这次想做什么？').fill('整理北街访谈笔记');
    await choose(focus.getByRole('combobox', { name: '计划时长' }), '自定时长');
    await focus.getByLabel('分钟数').fill('18');
    await button('开始专注').click();
    await button('提前结束并保存').waitFor();
    assert.equal(
      (await state()).focus.active.goalTitle,
      '完成第一本街区观察手册',
    );
    const firstFocus = (await state()).focus.active;
    assert.equal(firstFocus.title, '整理北街访谈笔记');
    assert.equal(firstFocus.endsAt - firstFocus.startedAt, 18 * 60000);
    await page.reload();
    await button('提前结束并保存').waitFor();
    await focus.getByRole('heading', { name: '整理北街访谈笔记' }).waitFor();
    await page.getByText('设计学生，喜欢用脚步认识城市。').waitFor();
    await shot('个人档案馆-手机');
    await button('提前结束并保存').click();
    await button('提前结束并保存').waitFor({ state: 'hidden' });
    if (!await page.locator('.me-focus').evaluate(node => node.open)) await page.locator('.me-focus > summary').click();
    await button('开始专注').waitFor();
    assert.equal((await state()).focus.count, 1);
    await focus.getByText('最近投入', { exact: false }).first().click();
    await focus.getByText('整理北街访谈笔记', { exact: true }).waitFor();
    await focus.getByText(/此事项累计/).waitFor();
    await focus.getByLabel('这次想做什么？').fill('整理北街访谈笔记');
    await choose(focus.getByRole('combobox', { name: '计划时长' }), '15 分钟');
    await focus.getByLabel(/关联主线/).uncheck();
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
    await page.goto(address + '#today');
    await page.getByText('专注时间到，休息一下吧。', { exact: true }).waitFor({ timeout: 12000 });
    assert.equal(missedDeadline, true, '到点的首次响应丢失后，仍应自行重试并提示');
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
