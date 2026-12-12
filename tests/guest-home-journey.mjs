import assert from 'node:assert/strict';
import { devices } from 'playwright-core';

async function checkinOpensLogin(page, dialog) {
  const checkin = page.getByRole('complementary', { name: '今日提醒' });
  await checkin.getByRole('button', { name: '今日打卡', exact: true }).click();
  await dialog.getByLabel('账号或邮箱').waitFor();
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  assert.equal(await checkin.getByRole('alert').count(), 0, '访客打卡直接打开登录');
}

export async function guestHomeJourney(browser, address) {
  for (const mobile of [true, false]) {
    const context = await browser.newContext(mobile
      ? { ...devices['iPhone 13'], reducedMotion: 'no-preference' }
      : { viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    try {
      await context.addInitScript(() => {
        document.addEventListener('animationstart', event => {
          const intro = event.target.closest('.brand-intro');
          if (!intro || window.startupBrand) return;
          const animations = intro.getAnimations({ subtree: true });
          const startedAt = Math.min(performance.now(), ...animations.map(animation => animation.startTime).filter(Number.isFinite));
          const ends = animations.map(animation => animation.effect.getComputedTiming().endTime);
          window.startupBrand = {
            logo: Boolean(intro.querySelector('img.brand-intro-player')),
            shadow: Boolean(intro.querySelector('svg.brand-intro-shadow')),
            hidden: intro.getAttribute('aria-hidden'),
            pointer: getComputedStyle(intro).pointerEvents,
            duration: Math.max(...ends.filter(Number.isFinite)),
          };
          intro.addEventListener('animationend', end => {
            if (end.target === intro && !end.pseudoElement) window.startupBrand.endedAfter = performance.now() - startedAt;
          });
          const observer = new MutationObserver(() => {
            if (intro.isConnected) return;
            window.startupBrand.removedAfter = performance.now() - startedAt;
            observer.disconnect();
          });
          observer.observe(document.documentElement, { childList: true, subtree: true });
        }, true);
      });
      const page = await context.newPage();
      await page.goto(mobile ? new URL('/', address).href : address);
      await page.waitForURL(url => url.pathname === '/player/' && url.hash === '#today');
      const navigation = page.getByRole('navigation', { name: '一级导航' });
      assert.equal(await navigation.getByRole('button', { name: '今天', exact: true }).getAttribute('aria-current'), 'page');
      const profile = page.getByRole('region', { name: '个人信息' });
      const name = profile.getByRole('heading', { name: '玩家', exact: true });
      const panel = page.getByRole('region', {name:'日程待办',exact:true});
      const tabs = page.getByRole('group', {name:'首页内容'});
      const calendar = page.getByRole('banner').getByRole('button', { name: '日历', exact: true });
      await name.waitFor();
      await calendar.waitFor();
      assert.equal(await profile.getByText('登录', { exact: true }).count(), 0);
      assert.equal(await name.evaluate(node => Boolean(node.closest('a,button'))), false);
      await page.getByRole('region', { name: '人生主线' }).getByText('你想去哪，你知道吗？', { exact: true }).waitFor();
      const notice = page.getByRole('complementary', { name: '今日提醒' });
      await notice.getByRole('button', { name:'今日打卡', exact:true }).waitFor();
      assert.equal(await notice.getByText(/已坚持打卡/).count(),0);
      assert.ok(await notice.evaluate(node => node.previousElementSibling.matches('.home-mainline') &&
        node.nextElementSibling.matches('.home-tabs')), '通用提醒位于人生主线与待办之间');
      if (mobile) {
        const intro = await page.waitForFunction(() => window.startupBrand?.removedAfter != null && window.startupBrand,
          undefined, { timeout: 5000 });
        const { duration, endedAfter, removedAfter, ...brand } = await intro.jsonValue();
        assert.deepEqual(brand, { logo: true, shadow: true, hidden: 'true', pointer: 'none' });
        assert.equal(Math.round(duration), 1780, '品牌开场总时长为 1.78 秒');
        assert.ok(removedAfter >= duration - 125 && removedAfter <= duration + 550,
          `品牌开场自然退场，实际经过 ${Math.round(removedAfter)} 毫秒`);
        assert.ok(Number.isFinite(endedAfter) && removedAfter - endedAfter < 175, '开场动画结束后立即移除');
      }
      if (!mobile) assert.equal(await page.evaluate(() => Boolean(window.startupBrand)), false, '减少动态效果时不播放开场');
      assert.equal(await panel.getByRole('button', {name:'查看所有',exact:true}).count(),0);
      const dialog = page.getByRole('dialog', { name: '登录「零一玩家 Shadow」' });
      assert.deepEqual(await tabs.getByRole('button').allTextContents(), ['日程', '待办', '日报']);
      assert.equal(await tabs.getByRole('button', {pressed:true}).innerText(), '日程');
      assert.deepEqual(await navigation.getByRole('button').allTextContents(), ['互联', '今天', '我的']);
      await checkinOpensLogin(page, dialog);
      await page.reload();
      await name.waitFor();
      assert.equal(await page.locator('.brand-intro').count(), 0);
      assert.equal(await page.evaluate(() => Boolean(window.startupBrand)), false, '刷新时不播放开场');
      assert.equal(await notice.count(), 0, '刷新后不重复展示打卡入口');
      for (const name of ['日程', '待办', '日报']) {
        await tabs.getByRole('button', {name, exact:true}).click();
        await tabs.getByRole('button', {name,exact:true,pressed:true}).waitFor();
        assert.equal(await dialog.count(), 0);
        const region = name === '日报' ? page.getByRole('region', {name, exact:true}) : panel;
        await region.getByRole('button', {name:name === '日报' ? '日报设置' : '新建' + name, exact:true}).click();
        await dialog.waitFor();
        await dialog.getByRole('button', { name: '关闭', exact: true }).click();
        const login = region.getByRole('button', {name:'登录「Shadow」，让一切，从此刻发生！', exact:true});
        await login.click();
        await dialog.waitFor();
        await dialog.getByRole('button', {name:'关闭', exact:true}).click();
        const row = await region.locator('.home-panel').boundingBox();
        const button = await login.boundingBox();
        assert.ok(Math.abs(row.width - button.width) <= 1 && button.height >= 44);
      }
      await tabs.getByRole('button',{name:'日程',exact:true}).click();
      assert.equal(new URL(page.url()).hash,'#today');
      assert.equal(await panel.getByRole('button', {name:'今日概览'}).count(), mobile ? 0 : 1);
      await profile.getByRole('button',{name:/如影随形.*零一灵感/}).click();
      await page.getByRole('region',{name:'对话灵感'}).waitFor();
      assert.equal(new URL(page.url()).hash,'#inspiration');
      assert.equal(await navigation.count(), 0);
      await page.locator('header .shadow-return').click();
      for (const entry of [calendar, page.getByRole('region',{name:'人生主线'}).getByRole('button'),
        panel.getByRole('button',{name:'今日概览',exact:true})].slice(0,mobile?2:3)) {
        await entry.click();
        await dialog.waitFor();
        assert.equal(new URL(page.url()).hash,'#today','未登录时直接打开登录，不进入个人模块');
        await dialog.getByRole('button',{name:'关闭',exact:true}).click();
      }
      const composerControls = await page.locator('.shadow-form').evaluate(el => [...el.children].map(control => {
        const {top,height,bottom} = control.getBoundingClientRect();
        return {top,height,bottom};
      }));
      assert.ok(composerControls.every(control => control.height === 44),'首页单行输入栏三个控件等高');
      await navigation.getByRole('button', { name: '我的', exact: true }).click();
      await page.getByRole('region', { name:'个人资料', exact:true }).waitFor();
      const personalVoice = await page.getByRole('button',{name:'录音',exact:true}).boundingBox();
      assert.equal(personalVoice.height,44);
      if (mobile) assert.ok(composerControls.every(control => Math.abs(control.top-personalVoice.y)<=1),
        '首页输入栏与我的页录音按钮位于同一水平');
      const vitals = page.getByRole('navigation',{name:'身体状态'});
      for (const entry of [
        ...['睡眠','情绪','心率','步数'].map(label=>vitals.getByRole('link',{name:new RegExp(label)})),
        page.getByRole('button',{name:/^专注闹钟/}),
        ...['人生主线','玩家生活','个人数据'].map(label=>page.getByRole('button',{name:label,exact:true})),
      ]) {
        await entry.click();
        await dialog.waitFor();
        assert.equal(new URL(page.url()).hash,'#me','未登录时个人功能直接打开登录');
        await dialog.getByRole('button',{name:'关闭',exact:true}).click();
      }
      assert.equal(await page.getByRole('button', {name:'今日打卡'}).count(), 0);
      await navigation.getByRole('button', { name:'互联',exact:true }).click();
      await page.getByRole('group',{name:'零一互联分类'}).waitFor();
      assert.equal(await dialog.count(),0);
      const connectVoice = await page.getByRole('button',{name:'录音',exact:true}).boundingBox();
      assert.equal(connectVoice.height,44);
      if (mobile) assert.ok(composerControls.every(control => Math.abs(control.top-connectVoice.y)<=1),
        '首页输入栏与互联页录音按钮位于同一水平');
      await navigation.getByRole('button', { name: '今天', exact: true }).click();
      await name.waitFor();
      assert.equal(await page.locator('.brand-intro').count(), 0, '同一标签页返回首页不会重播');
      const direct = await context.newPage();
      try {
        await direct.goto(address+'#vital-sleep');
        await direct.getByRole('dialog',{name:'登录「零一玩家 Shadow」'}).waitFor();
        assert.equal(await direct.getByRole('region',{name:'睡眠记录'}).count(),0,'直接链接也不展示未登录的个人详情');
      } finally { await direct.close(); }

      if (mobile) {
        const fresh = await context.newPage();
        try {
          await fresh.goto(address, { waitUntil: 'commit' });
          await fresh.waitForFunction(() => Boolean(window.startupBrand));
          await fresh.getByRole('button', { name: '日历', exact: true }).click();
          await fresh.getByRole('dialog',{name:'登录「零一玩家 Shadow」'}).waitFor();
          assert.equal(new URL(fresh.url()).hash,'#today');
          await fresh.locator('.brand-intro').waitFor({ state: 'detached' });
          const elapsed = await fresh.evaluate(() => window.startupBrand.removedAfter);
          assert.ok(Number.isFinite(elapsed) && elapsed < 1650, '点击实际控件可提前收起开场，并正常导航');
        } finally {
          await fresh.close();
        }
      }
    } finally {
      await context.close();
    }
  }
}
