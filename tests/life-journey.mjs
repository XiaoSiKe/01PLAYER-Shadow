import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { devices } from 'playwright-core';

export async function lifeJourney(browser, address, register) {
  const context = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(address + '#growth');
    const life = page.getByRole('region', { name: '生活概览' });
    await page.getByRole('dialog',{name:'登录「零一玩家 Shadow」'}).waitFor();
    assert.equal(await life.count(),0,'未登录时不展示个人生活页');

    await register(context, address, '自由记录玩家', 'life-overview@01player.test');
    await page.reload();
    await life.waitFor();
    assert.deepEqual(await life.getByRole('term').allTextContents(), ['健康', '体力', '饥饿', '恢复']);
    assert.deepEqual(await life.locator('.health-status-value').allTextContents(), Array(4).fill('—'), '没有记录时保持空白');
    assert.equal(await life.getByRole('textbox').count(), 0);
    const origin = new URL(address).origin;
    const api = origin + '/api/player/v1/';
    const post = (route, data) => context.request.post(api + route, {
      headers: { Origin: origin, 'X-Player-Request': '1', 'Idempotency-Key': randomUUID() }, data,
    });
    const response = await post('health/log', { kind: 'health', title: '自己的身体记录', details: { life: 72, energy: 0, satiety: 35, recovery: 81 } });
    assert.equal(response.status(), 200);
    await page.reload();
    await life.waitFor();
    await life.locator('.health-status-value').filter({ hasText: /^72/ }).waitFor();
    const values = await life.locator('.health-status-value').allTextContents();
    assert.deepEqual(values, ['72/ 100', '0/ 100', '65/ 100', '81/ 100'], '保留零值并沿用饥饿值换算');
    assert.equal(await life.locator('time[datetime]').count(), 4, '每项状态保留记录时间');
    const sources = await life.locator('.health-status-meta').allTextContents();
    assert.ok(sources.every(value => value.includes('自评')));

    const setTheme = theme => page.evaluate(value => {
      localStorage.setItem('01ai-theme', value);
      dispatchEvent(new StorageEvent('storage', { key: '01ai-theme', newValue: value }));
    }, theme);
    for (const theme of ['dark', 'light']) {
      await setTheme(theme);
      for (const [width, height] of [[320, 568], [390, 844], [699, 900]]) {
        await page.setViewportSize({ width, height });
        assert.equal(await life.getByRole('link').count(), 0);
        assert.equal(await life.getByRole('button').count(), 0, '状态展示不变成功能按钮');
        assert.doesNotMatch(await life.innerText(), /书架|决定手记|回顾与分析|生活费|私人日记|个人知识库|个人档案/);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${theme} ${width} 无横向溢出`);
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const { player } = await (await context.request.get(api + 'state')).json();
    const bio = '每天留一点时间读书。';
    const profileSave = await post('profile/save', { version: player.version, preferences: { bio } });
    assert.equal(profileSave.status(), 200);
    await page.goto(address + '#me');
    await page.reload();
    await page.getByRole('region', { name: '个人资料' }).getByText(bio, { exact: true }).waitFor();
    const status = page.getByRole('navigation', {name:'身体状态'});
    assert.equal(await status.evaluate(el => el.previousElementSibling?.classList.contains('me-profile')), true);
    assert.deepEqual(await status.locator('a > span').allTextContents(), ['睡眠','情绪','心率','步数']);
    assert.deepEqual(await status.locator('strong').allTextContents(), Array(4).fill('—'));
    assert.doesNotMatch(await status.innerText(), /自评/);
    for (const [key,label,field,value,display] of [
      ['sleep','睡眠','睡眠时长（分钟）','456','7时36分'], ['mood','情绪','心情','平静','平静'],
      ['heart','心率','心率（次/分）','62','62次/分'], ['steps','步数','当日累计步数','0','0步'],
    ]) {
      await status.getByRole('link',{name:new RegExp(label)}).click();
      await page.waitForURL(url => url.hash === '#vital-' + key);
      await page.getByRole('banner').getByRole('heading',{name:label,exact:true}).waitFor();
      const detail = page.getByRole('region',{name:label + '记录',exact:true});
      const [header,card] = await Promise.all([page.getByRole('banner').boundingBox(),detail.locator('.vital-current').boundingBox()]);
      assert.ok(card.y-header.y-header.height>=23, label+'卡片与顶栏保留24px间距');
      await detail.getByRole('button',{name:'记录'+label}).click();
      const form = page.getByRole('dialog');
      await form.getByRole(key === 'mood' ? 'textbox' : 'spinbutton', {name:field,exact:true}).fill(value);
      await form.getByRole('button',{name:'保存',exact:true}).click();
      await detail.locator('li strong').filter({hasText:display}).first().waitFor();
      await page.getByRole('button',{name:'返回我的',exact:true}).click();
      await status.locator('a[data-vital="'+key+'"] strong').filter({hasText:display}).waitFor();
    }
    for (const theme of ['dark', 'light']) {
      await setTheme(theme);
      for (const [width, height] of [[320, 568], [375, 667], [844, 390], [1280, 900]]) {
        await page.setViewportSize({ width, height });
        const tops = await status.getByRole('link').evaluateAll(cells => cells.map(cell => cell.getBoundingClientRect().top));
        assert.equal(new Set(tops).size, 1, `${theme} ${width} 四项状态同排`);
        assert.equal(await status.evaluate(el => el.scrollWidth <= el.clientWidth), true, `${theme} ${width} 状态栏无横向溢出`);
        const voice = await page.getByRole('button',{name:'录音',exact:true}).boundingBox();
        const navigation = await page.getByRole('navigation',{name:'一级导航'}).boundingBox();
        assert.ok(voice && navigation && voice.y + voice.height <= navigation.y + 1 && voice.x + voice.width <= width,
          `${theme} ${width} 右下角录音位于底栏上方且不溢出`);
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const space = page.getByRole('region', {name:'玩家空间'});
    assert.deepEqual(await space.locator('.row-copy > strong').allTextContents(), ['个人数据','人生主线','玩家生活','专注闹钟']);
    assert.equal(await space.locator('.row:not(.me-focus-card) small').count(), 0);
    const connections = page.getByRole('region',{name:'我的连接',exact:true});
    assert.deepEqual(await connections.locator('.row-copy > strong').allTextContents(), ['零一订阅','模型接入','零一互联','玩家技能']);
    assert.equal(await connections.evaluate(el=>el.previousElementSibling?.getAttribute('aria-labelledby')),'me-space-title');
    assert.doesNotMatch(await connections.innerText(),/到期/);
    for (const [route,title] of [['subscription','零一订阅'],['providers','模型接入'],['interconnect','零一互联'],['settings-skills','玩家技能']]) {
      const entry = connections.locator('#me-connection-' + route);
      await entry.click();
      await page.getByRole('banner').getByRole('heading',{name:title,exact:true}).waitFor();
      if (route === 'interconnect') {
        await page.getByRole('button',{name:'搜索零一互联',exact:true}).click();
        await page.getByRole('searchbox',{name:'搜索零一互联',exact:true}).fill('节律台灯');
        await page.getByText('没有找到匹配的服务。',{exact:true}).waitFor();
      }
      if (route === 'interconnect') {
        await page.goBack();
      } else await page.getByRole('button',{name:'返回我的',exact:true}).click();
      await connections.waitFor();
      assert.equal(await entry.evaluate(el=>el === document.activeElement),true,'返回恢复我的连接入口焦点');
    }
    await space.getByRole('button',{name:'个人数据',exact:true}).click();
    await page.getByRole('banner').getByRole('heading',{name:'个人数据',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:/作息与台灯|回顾与分析/}).count(),0);
    assert.equal(await page.locator('summary').filter({hasText:'导入 ICS 课表'}).count(),0);
    await page.locator('summary').filter({hasText:'导入 Hevy 训练 CSV'}).waitFor();
    await page.getByRole('button',{name:'返回我的',exact:true}).click();
    await space.waitFor();
    await space.getByRole('button', { name:'玩家生活', exact:true }).click();
    await life.waitFor();
    assert.doesNotMatch(await life.innerText(), /零一互联|和 Shadow 聊聊/);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}
