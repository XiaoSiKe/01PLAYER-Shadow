import assert from 'node:assert/strict';
import { devices } from 'playwright-core';

async function checkFooterAction(panel, action, mobile) {
  const [area, link] = await Promise.all([panel.boundingBox(), action.boundingBox()]);
  assert.ok(area && link && link.width < area.width);
  assert.ok(Math.abs(link.x + link.width - area.x - area.width) <= 1, '登录入口贴齐面板右侧');
  if (mobile) assert.ok(Math.abs(link.y + link.height - area.y - area.height) <= 1, '手机登录入口贴齐面板底部');
  return link;
}

export async function guestHomeJourney(browser, address) {
  for (const mobile of [true, false]) {
    const context = await browser.newContext(mobile
      ? { ...devices['iPhone 13'], reducedMotion: 'no-preference' }
      : { viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      await page.addInitScript(() => {
        document.addEventListener('animationstart', event => {
          const intro = event.target.closest('.brand-intro');
          if (!intro || window.startupBrand) return;
          window.startupBrand = {
            logo: Boolean(intro.querySelector('img.brand-intro-player')),
            shadow: Boolean(intro.querySelector('svg.brand-intro-shadow')),
            hidden: intro.getAttribute('aria-hidden'),
            pointer: getComputedStyle(intro).pointerEvents,
            duration: Math.max(...intro.getAnimations({ subtree: true }).map(animation => animation.effect.getComputedTiming().endTime)),
          };
        }, true);
      });
      await page.goto(address);
      const profile = page.getByRole('region', { name: '个人信息' });
      const name = profile.getByRole('heading', { name: '玩家', exact: true });
      const panel = page.getByRole('tabpanel', { name: '待办', exact: true });
      const login = panel.getByRole('button', { name: '登录后查看待办', exact: true });
      await name.waitFor();
      await login.waitFor();
      assert.equal(await profile.getByText('登录', { exact: true }).count(), 0);
      assert.equal(await name.evaluate(node => Boolean(node.closest('a,button'))), false);
      await page.getByRole('region', { name: '人生主线' }).getByText('你想去哪，你知道吗？', { exact: true }).waitFor();
      const notice = page.getByRole('complementary', { name: '今日提醒' });
      await notice.getByText('偶尔停一停，让眼睛歇一会儿。', { exact: true }).waitFor();
      assert.equal(await notice.locator('button, a').count(), 0);
      assert.ok(await notice.evaluate(node => node.previousElementSibling.matches('.home-mainline') &&
        node.nextElementSibling.matches('.home-tabs')), '通用提醒位于人生主线与待办之间');
      if (mobile) {
        const intro = await page.waitForFunction(() => window.startupBrand);
        const { duration, ...brand } = await intro.jsonValue();
        assert.deepEqual(brand, { logo: true, shadow: true, hidden: 'true', pointer: 'none' });
        assert.ok(duration > 0 && duration < 1000, '品牌动效短于一秒');
        await page.locator('.brand-intro').waitFor({ state: 'detached', timeout: 2000 });
        await page.reload();
        await login.waitFor();
      }
      assert.equal(await page.locator('.brand-intro').count(), 0);
      assert.equal(await page.evaluate(() => Boolean(window.startupBrand)), false, '减少动态效果或刷新时不播放开场');
      const taskAction = await checkFooterAction(panel, login, mobile);
      const dialog = page.getByRole('dialog', { name: '登录「零一玩家 Shadow」' });
      await login.click();
      await dialog.waitFor();
      if (!mobile) continue;
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      await page.getByRole('tab', { name: '日程', exact: true }).click();
      await page.getByRole('region', { name: '待办与日程' }).getByText('你的日程', { exact: true }).waitFor();
      const schedule = page.getByRole('tabpanel', { name: '日程', exact: true });
      const scheduleLogin = schedule.getByRole('button', { name: '登录后可查看全部日程', exact: true });
      const overview = schedule.getByRole('button', { name: '今日概览', exact: true });
      await scheduleLogin.click({ trial: true });
      assert.equal(await schedule.getByText('登录后查看课程与日程', { exact: false }).count(), 0);
      const right = await checkFooterAction(schedule, scheduleLogin, mobile);
      const [left, area] = await Promise.all([overview.boundingBox(), schedule.boundingBox()]);
      assert.ok(Math.abs(taskAction.y + taskAction.height - right.y - right.height) <= 1, '切换待办和日程后登录入口的底边保持一致');
      assert.ok(Math.abs(taskAction.x + taskAction.width - right.x - right.width) <= 1, '切换待办和日程后登录入口的右边保持一致');
      assert.ok(Math.abs(left.x - area.x) <= 1 && left.x + left.width <= right.x, '今日概览在日程面板左侧');
      assert.ok(Math.abs(left.y + left.height / 2 - right.y - right.height / 2) <= 1, '两个日程入口在同一水平线');
      await scheduleLogin.click();
      await dialog.waitFor();
    } finally {
      await context.close();
    }
  }
}
