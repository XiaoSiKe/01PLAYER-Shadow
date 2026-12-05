import assert from 'node:assert/strict';
import { devices } from 'playwright-core';
import { randomUUID } from 'node:crypto';
import { waitForPlayer } from './player-ui.mjs';

export async function pageMotionJourney(browser, address) {
  const context = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, reducedMotion: 'no-preference' });
  try {
    const origin = new URL(address).origin;
    const registered = await context.request.post(origin+'/api/community/register',{
      headers:{Origin:origin,'X-Community-Request':'1'},
      data:{name:'切页玩家',email:randomUUID()+'@example.test',password:randomUUID()},
    });
    assert.ok(registered.ok());
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.pageMotionChecks = [];
      const start = document.startViewTransition?.bind(document);
      if (!start) return;
      document.startViewTransition = update => {
        const check = { direction: document.documentElement.dataset.routeMotion };
        window.pageMotionChecks.push(check);
        const transition = start(update);
        transition.ready.then(() => {
          check.animations = document.getAnimations().filter(animation => /^page-soft-/.test(animation.animationName))
            .map(animation => ({ name: animation.animationName, duration: animation.effect.getTiming().duration }));
          check.live = getComputedStyle(document.querySelector('main')).viewTransitionName;
          const nav = document.querySelector('nav.bottom');
          if (nav) {
            const box = nav.getBoundingClientRect();
            check.navigationReachable = nav.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
          }
        }).catch(() => { check.skipped = true; });
        return transition;
      };
    });
    await page.goto(address);
    await waitForPlayer(page,'切页玩家');
    const nav = page.getByRole('navigation', { name: '一级导航' });
    const directory = page.getByRole('region', { name: '生活概览' });
    const settle = () => page.waitForFunction(() => !document.documentElement.dataset.routeMotion);
    await nav.getByRole('button', { name: '我的', exact: true }).click();
    await page.getByRole('button', { name: '玩家生活', exact: true }).click();
    await directory.waitFor();
    await settle();
    const checks = await page.evaluate(() => window.pageMotionChecks);
    if (await page.evaluate(() => typeof document.startViewTransition === 'function')) {
      assert.ok(checks.length > 0, '手机点按启用页面转场');
      const visible = checks.find(check => check.animations?.length);
      assert.ok(visible, '实际播放旧页淡出与新页淡入');
      assert.deepEqual(visible.animations.map(animation => animation.name), ['page-soft-out']);
      assert.ok(visible.animations.every(animation => animation.duration <= 250));
      assert.equal(visible.live, 'none', '新页面保留真实可点击内容，不参与截图');
      assert.equal(visible.navigationReachable, true, '动效期间底部导航仍可点击');
    }
    await page.getByRole('button',{name:'返回我的',exact:true}).click();
    const focusEntry = page.getByRole('button',{name:/^专注闹钟/});
    await focusEntry.scrollIntoViewIfNeeded();
    const scroll = await page.evaluate(() => scrollY);
    await focusEntry.click();
    await page.getByRole('region',{name:'专注记录'}).waitFor();
    await settle();
    await page.getByRole('button',{name:'返回我的',exact:true}).click();
    await focusEntry.waitFor();
    await settle();
    assert.ok(Math.abs(await page.evaluate(() => scrollY) - scroll) <= 6, '转场后恢复原目录滚动位置');
    assert.equal(await focusEntry.evaluate(node => node === document.activeElement), true, '返回后焦点回到原按钮');
    for (const label of ['灵感', '今天'])
      await nav.getByRole('button', { name: label, exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.app').dataset.page === 'today');
    await settle();
    assert.equal(new URL(page.url()).hash, '#today', '连续点按以最后一个页面为准');
    assert.equal(await page.locator('main').count(), 1, '转场不复制页面或业务组件');
    await page.goBack();
    await page.getByRole('region', { name: '对话灵感' }).waitFor();
    await settle();
    assert.equal(new URL(page.url()).hash, '#inspiration', '连续切换后浏览器返回仍按历史顺序');

    const count = await page.evaluate(() => window.pageMotionChecks.length);
    await nav.getByRole('button', { name: '我的', exact: true }).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.app').dataset.page === 'me');
    assert.equal(await page.evaluate(() => window.pageMotionChecks.length), count, '键盘导航直接响应');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('button', { name: '玩家生活', exact: true }).click();
    await directory.waitFor();
    assert.equal(await page.evaluate(() => window.pageMotionChecks.length), count, '减少动态效果时跳过转场');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }

  const fallback = await browser.newContext({ ...devices['iPhone 13'], reducedMotion: 'no-preference' });
  try {
    const page = await fallback.newPage();
    await page.addInitScript(() => { Object.defineProperty(document, 'startViewTransition', { value: undefined }); });
    await page.goto(address);
    await page.getByRole('navigation', { name: '一级导航' }).getByRole('button', { name: '灵感', exact: true }).click();
    await page.getByRole('region', { name: '对话灵感' }).waitFor();
    assert.equal(new URL(page.url()).hash, '#inspiration', '旧浏览器仍可正常切页');
    assert.equal(await page.locator('main').evaluate(node => getComputedStyle(node).transform), 'none', '退化动效不移动触控位置');
  } finally { await fallback.close(); }
}
