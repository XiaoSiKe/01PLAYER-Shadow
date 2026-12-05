import assert from 'node:assert/strict';
import { devices } from 'playwright-core';

export async function subscriptionJourney(browser, address, captures) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const writes = [];
    page.on('request', request => {
      if (request.method() !== 'GET' && request.url().includes('/api/')) writes.push(request.url());
    });
    await page.goto(address + '#me');
    await page.getByRole('button', { name: /^零一订阅/ }).click();
    await page.getByRole('banner').getByRole('heading', { name: '零一订阅', exact: true }).waitFor();
    const cards = page.getByRole('article');
    await cards.first().waitFor();
    const prices = cards.locator('.pricing-amount > [aria-hidden]');
    const monthly = page.getByRole('button', { name: '月付', exact: true });
    const annual = page.getByRole('button', { name: '年付', exact: true });
    const waitForPrices = expected => page.waitForFunction(values =>
      Array.from(document.querySelectorAll('.pricing-amount > [aria-hidden]')).map(node => node.textContent).join(',') === values.join(','), expected);
    assert.equal(new URL(page.url()).hash, '#subscription');
    assert.deepEqual(await cards.getByRole('heading').allTextContents(), ['基础版', '进阶版', '互联版']);
    assert.doesNotMatch(await page.locator('.subscription-page').innerText(), /[a-z]/i, '订阅页全部使用中文');
    assert.deepEqual(await cards.locator('ul').evaluateAll(lists => lists.map(list => list.children.length)), [3, 3, 3], '每档只展示三条核心权益');
    await cards.nth(0).getByText('计划、课表与专注', { exact: true }).waitFor();
    await cards.nth(1).getByText('个人知识库', { exact: true }).waitFor();
    await cards.nth(2).getByText('飞书知识库与设备接入', { exact: true }).waitFor();
    assert.deepEqual(await prices.allTextContents(), ['$50', '$99', '$299']);
    assert.equal(await monthly.getAttribute('aria-pressed'), 'true');
    await annual.click();
    await waitForPrices(['$40', '$79', '$239']);
    assert.equal(await annual.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await prices.allTextContents(), ['$40', '$79', '$239']);
    await page.getByText('按年付费，以下为每月折算价', { exact: true }).waitFor();
    for (const [index, label, total] of [[0, '选择基础版', '$480'], [1, '选择进阶版', '$948'], [2, '选择互联版', '$2,868']]) {
      const action = cards.nth(index).getByRole('button', { name: label, exact: true });
      await action.click();
      const dialog = page.getByRole('dialog');
      await dialog.waitFor();
      assert.match(await dialog.innerText(), /暂未开放购买/);
      assert.doesNotMatch(await dialog.innerText(), /[a-z]/i, '方案弹层全部使用中文');
      assert.ok((await dialog.innerText()).includes(total));
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(await action.evaluate(node => node === document.activeElement), true, '关闭方案弹层后恢复按钮焦点');
    }
    await monthly.click();
    await waitForPrices(['$50', '$99', '$299']);
    assert.deepEqual(await prices.allTextContents(), ['$50', '$99', '$299']);

    for (const theme of ['dark', 'light']) {
      await page.evaluate(value => {
        localStorage.setItem('01ai-theme', value);
        dispatchEvent(new StorageEvent('storage', { key: '01ai-theme', newValue: value }));
      }, theme);
      for (const [width, height] of [[320, 640], [375, 812], [390, 844], [699, 900], [768, 900], [844, 390], [1024, 900], [1440, 1000]]) {
        await page.setViewportSize({ width, height });
        const boxes = await cards.evaluateAll(nodes => nodes.map(node => {
          const rect = node.getBoundingClientRect();
          return { x: rect.x, y: rect.y, width: rect.width, bottom: rect.bottom };
        }));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${theme} ${width} 无横向溢出`);
        if (width <= 699) {
          assert.ok(await cards.evaluateAll(nodes => nodes.every(card => {
            const summary = card.querySelector('.pricing-summary').getBoundingClientRect();
            const features = card.querySelector('ul').getBoundingClientRect();
            return Math.abs(summary.top-features.top) < 1 && features.left >= summary.right;
          })), '手机卡片的名称和价格在左，功能清单与它们顶部对齐');
        }
        if (width >= 1024) {
          assert.ok(boxes[0].x < boxes[1].x && boxes[1].x < boxes[2].x, '桌面三卡并排');
          assert.ok(Math.abs(boxes[0].y - boxes[1].y - 20) <= 1, '桌面推荐卡上提 20px');
        } else {
          assert.ok(Math.abs(boxes[0].x - boxes[1].x) <= 1 && boxes[0].bottom < boxes[1].y, '小屏按原顺序纵向排列');
        }
        const popular = await cards.nth(1).locator('.pricing-popular').boundingBox();
        assert.ok(popular.x >= boxes[1].x && popular.x + popular.width <= boxes[1].x + boxes[1].width, '推荐标签在卡片范围内');
        const targets = await page.locator('.pricing-toggle button, .pricing-action').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
        assert.ok(targets.every(height => height >= 44), '切换和方案按钮触控高度至少 44px');
        await cards.nth(2).getByRole('button').click({ trial: true });
        const moving = await page.locator('.pricing-section').evaluate(node => node.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running').length);
        assert.equal(moving, 0, '减少动态效果时不播放订阅动效');
        if (captures && (width === 390 || width === 1440)) {
          await page.evaluate(() => scrollTo(0, 0));
          await page.screenshot({ path: `${captures}/subscription-${theme}-${width}.png`, fullPage: true });
        }
      }
    }
    // Billing changes remain responsive with animation enabled, including rapid reversals.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => scrollTo(0, 0));
    await annual.click();
    await monthly.click();
    await annual.click();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.pricing-amount > [aria-hidden]')).map(node => node.textContent).join(',') === '$40,$79,$239');
    await page.reload();
    await monthly.waitFor();
    assert.deepEqual(await prices.allTextContents(), ['$50', '$99', '$299'], '重开页面默认月付');
    await page.getByRole('button', { name: '返回个人档案馆', exact: true }).click();
    await page.waitForURL(/#me$/);
    assert.deepEqual(writes, [], '方案预览与选择不提交业务或扣费请求');
    assert.deepEqual(errors, [], '订阅、刷新与返回没有脚本错误');
  } finally {
    await context.close();
  }
  const phone = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, reducedMotion: 'no-preference' });
  try {
    const page = await phone.newPage();
    await page.goto(address + '#subscription');
    const firstAction = page.getByRole('button', { name: '选择基础版', exact: true });
    await firstAction.waitFor();
    const actionBox = await firstAction.boundingBox();
    assert.equal(await page.getByRole('navigation',{name:'一级导航'}).count(),0);
    assert.ok(actionBox.y + actionBox.height <= 844, '手机首屏完整显示首个方案按钮');
    await page.getByRole('button', { name: '年付', exact: true }).tap();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, '触屏切换年付无横向溢出');
    await firstAction.tap();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('全年合计 $480。', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: '返回方案', exact: true }).tap();
    await dialog.waitFor({ state: 'hidden' });
  } finally {
    await phone.close();
  }
}
