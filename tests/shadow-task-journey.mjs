import { waitForPlayer } from './player-ui.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

async function checkLoginDraft(browser, origin, post) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const draft = page.getByLabel('给 Shadow 发消息');
    const credentials = { name: '草稿玩家', email: 'draft-' + randomUUID() + '@example.test', password: randomUUID() };
    let sends = 0;
    page.on('request', r => { if (r.url().endsWith('/shadow/send')) sends++; });
    await page.goto(origin + '/player/#today');
    await page.getByRole('button', { name: '新建日程', exact: true }).waitFor();
    await draft.fill('帮我回顾今天的安排');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: '还没有零一账号，先注册' }).click();
    await dialog.locator('[name=name]').fill(credentials.name);
    await dialog.locator('[name=email]').fill(credentials.email);
    await dialog.locator('[name=password]').fill(credentials.password);
    await dialog.getByRole('button', { name: '注册并登录' }).click();
    await waitForPlayer(page, credentials.name);
    assert.equal(await draft.inputValue(), '帮我回顾今天的安排', '主动登录后保留刚输入的消息，交给用户确认发送');
    assert.equal(sends, 0);

    const second = { ...credentials, name: '另一位玩家', email: 'next-' + randomUUID() + '@example.test' };
    await post(context, 'community/register', second);
    await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: '01player-account-change' })));
    await waitForPlayer(page, second.name);
    assert.equal(await draft.inputValue(), '', '切换账号必须清掉之前的私人草稿');

    const releaseSession = Promise.withResolvers();
    await page.route('**/api/community/session', async route => {
      await releaseSession.promise;
      await route.continue();
    }, { times: 1 });
    try {
      await page.goto(origin + '/player/#today');
      await page.reload();
      await page.getByRole('region', {name:'日程待办',exact:true}).getByText('正在读取计划…').waitFor();
      await draft.fill('打开首页时先写下的问题');
    } finally {
      releaseSession.resolve();
    }
    await waitForPlayer(page, second.name);
    assert.equal(await draft.inputValue(), '打开首页时先写下的问题', '初次会话确认保留当前页面刚输入的文字');
    assert.equal(sends, 0);
  } finally {
    await context.close();
  }
}

export async function checkShadowTaskEdits(browser, origin, post) {
  await checkLoginDraft(browser, origin, post);
  const pc = await browser.newContext({ viewport: { width: 1440, height: 950 }, timezoneId: 'UTC' });
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'UTC' });
  try {
    const credentials = { name: '档案验收', email: 'task-' + randomUUID() + '@example.test', password: randomUUID() };
    await post(pc, 'community/register', credentials);
    await post(phone, 'community/login', credentials);
    const goal = await post(pc, 'player/v1/domains/goal.save', { title: '课程项目' });
    const desktop = await pc.newPage(), mobile = await phone.newPage();
    const path = origin + '/api/player/v1/';
    const read = async (ctx, suffix) => {
      const response = await ctx.request.get(path + suffix);
      assert.equal(response.status(), 200);
      return response.json();
    };
    const send = async (text, label = '发送并保存计划') => {
      await desktop.getByLabel('给 Shadow 发消息').fill(text);
      const response = desktop.waitForResponse(r => r.url() === path + 'shadow/send');
      await desktop.getByRole('button', { name: label, exact: true }).click();
      await (await response).finished();
      await desktop.waitForFunction(() => document.querySelector('.shadow-compose textarea').value === '');
      const id = new URLSearchParams(desktop.url().split('?')[1]).get('conversation');
      return (await read(pc, 'shadow/history?conversationId=' + encodeURIComponent(id))).turns.at(-1);
    };
    await desktop.goto(origin + '/player/#today');
    const { player } = await read(pc, 'state');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: player.timezone }).format(new Date());
    const a = (await send('新建今天待办：准备明天答辩')).attachments.task;
    await post(pc,'player/v1/domains/task.save',{id:a.id,expectedUpdatedAt:a.updatedAt,goalId:goal.id});
    const firstChat = desktop.url();
    await desktop.getByRole('button', { name: '返回首页' }).click();
    await desktop.waitForURL('**/#today');
    await desktop.getByRole('button',{name:'聊天记录',exact:true}).click();
    await desktop.getByRole('dialog',{name:'聊天记录'}).getByRole('button',{name:'新建对话',exact:true}).click();
    const b = (await send('把打印图纸加到今天待办')).attachments.task;
    const secondChat = desktop.url();
    assert.notEqual(firstChat, secondChat, '主动新建后发送消息使用另一个会话');
    assert.doesNotMatch(await desktop.getByRole('log').innerText(), /准备明天答辩/);
    assert.equal(a.dueDate, today);
    assert.equal(b.title, '打印图纸');
    assert.equal(b.dueDate, today);
    await mobile.goto(origin + '/player/#today');
    await mobile.getByRole('button', { name: '聊天记录' }).click();
    const history = mobile.getByRole('dialog', { name: '聊天记录' });
    await history.getByRole('button', { name: /把打印图纸加到今天待办/ }).waitFor();
    assert.equal(await history.getByRole('listitem').count(), 2);
    await history.getByRole('button', { name: /新建今天待办：准备明天答辩/ }).click();
    await mobile.waitForURL(firstChat);
    const [historyButton, backButton] = await Promise.all(['聊天记录', '返回首页'].map(name =>
      mobile.getByRole('button', { name, exact: true }).boundingBox()));
    assert.ok(historyButton && backButton && backButton.y >= historyButton.y + historyButton.height && backButton.x < 32,
      '手机对话页从左下角返回首页');
    const card = mobile.getByRole('log').locator('article').filter({ hasText: '新建今天待办：准备明天答辩' });
    const edit = mobile.getByRole('dialog', { name: '修改待办' });
    await card.getByRole('button', { name: '查看 / 修改' }).click();
    await edit.locator('[name=title]').fill('带模型答辩');
    assert.equal(await edit.getByText('关联', { exact:true }).count(),0);
    await edit.getByRole('button', { name: '保存', exact: true }).click();
    await edit.waitFor({ state: 'hidden' });
    const before = await read(phone, 'shadow/task?id=' + a.id);
    assert.equal(before.goalId,goal.id,'编辑标题保留已有的历史关系');
    await desktop.getByRole('button', { name: '聊天记录' }).click();
    await desktop.getByRole('dialog', { name: '聊天记录' }).getByRole('button', { name: /新建今天待办：准备明天答辩/ }).click();
    await desktop.getByRole('log').getByText('准备明天答辩', { exact: true }).waitFor();
    const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
    await desktop.getByLabel('给 Shadow 发消息').fill('改到明天');
    await desktop.getByText('当前对话中的计划「准备明天答辩」 · 目标日期 ' + tomorrow, { exact: true }).waitFor();
    const proposed = await send('改到明天', '发送');
    assert.equal(proposed.attachments.task, undefined);
    assert.equal(proposed.attachments.proposal.id, a.id);
    assert.deepEqual(await read(phone, 'shadow/task?id=' + a.id), before);
    const confirm = desktop.waitForResponse(r => r.url() === path + 'shadow/accept' && r.ok());
    await desktop.getByRole('button', { name: '确认改期', exact: true }).click();
    await (await confirm).finished();
    const changed = await read(phone, 'shadow/task?id=' + a.id);
    assert.equal(changed.id, a.id);
    assert.equal(changed.title, '带模型答辩');
    assert.equal(changed.goalId, before.goalId);
    assert.equal(changed.dueDate, tomorrow);
    const listPage = await phone.newPage();
    await listPage.goto(origin + '/player/#today');
    await listPage.getByRole('banner').getByRole('button',{name:'日历',exact:true}).click();
    await listPage.getByRole('button', { name: '待办', exact:true }).click();
    await listPage.getByRole('button', { name: /^带模型答辩/ }).click();
    const listEditor = listPage.getByRole('dialog', { name:'修改待办' });
    await listEditor.getByLabel('待办内容').waitFor();
    assert.equal(await listEditor.getByText('查看计划来源', { exact:true }).count(),0);
    assert.equal(await listEditor.getByText('待处理', { exact:true }).count(),0);
    await listPage.close();
    assert.partialDeepStrictEqual(await read(pc, 'shadow/task?id=' + b.id), b);
    assert.equal(desktop.url(), firstChat);
    await desktop.reload();
    await desktop.getByRole('log').getByText('改到明天', { exact: true }).waitFor();
    assert.doesNotMatch(await desktop.getByRole('log').innerText(), /打印图纸/);
    await desktop.getByRole('button', { name: '聊天记录' }).click();
    const chats = desktop.getByRole('dialog', { name: '聊天记录' });
    await chats.getByRole('button', { name: /把打印图纸加到今天待办/ }).waitFor();
    assert.equal(await chats.getByRole('listitem').count(), 2, '续聊仍属于原来的会话');
    await chats.getByRole('button', { name: /把打印图纸加到今天待办/ }).click();
    await desktop.waitForURL(secondChat);
    await desktop.getByRole('log').getByText('把打印图纸加到今天待办', { exact: true }).waitFor();
    assert.doesNotMatch(await desktop.getByRole('log').innerText(), /准备明天答辩|改到明天/);
    await card.getByRole('button', { name: '查看 / 修改' }).click();
    assert.equal(await edit.getByRole('button',{name:'明天',exact:true}).getAttribute('aria-pressed'),'true');
    assert.equal(await edit.getByRole('button',{name:'不设日期',exact:true}).count(),0);
    await edit.getByRole('button',{name:'今天',exact:true}).click();
    await edit.getByRole('button', { name: '保存', exact: true }).click();
    await edit.waitFor({ state: 'hidden' });
    const rescheduled = await read(pc,'shadow/task?id='+a.id);
    assert.equal(rescheduled.dueDate,today);
    assert.equal(rescheduled.goalId,goal.id);
    // An older client can still leave this same task undated. The chat card must read it back as such.
    await post(pc,'player/v1/domains/task.save',{id:a.id,expectedUpdatedAt:rescheduled.updatedAt,dueDate:null});
    const cleared = await read(pc, 'shadow/task?id=' + a.id);
    assert.equal(cleared.dueDate, null);
    assert.equal(cleared.goalId, goal.id);
    await card.getByRole('button', { name: '查看 / 修改' }).click();
    await edit.getByRole('button',{name:'选择日期',exact:true}).waitFor();
    assert.equal(await edit.locator('.task-date-choices [aria-pressed=true]').count(),0);
    assert.equal(await edit.getByLabel('待办内容').inputValue(),cleared.title);
    assert.equal(await edit.locator('[name=goalId],[name=courseId],[name=practiceId],[name=projectId]').count(),0);
    await desktop.goto(origin + '/player/#today');
    await desktop.getByRole('button',{name:'聊天记录',exact:true}).click();
    await desktop.getByRole('dialog',{name:'聊天记录'}).getByRole('button',{name:'新建对话',exact:true}).click();
    const intent = '新建今天待办：取回印样';
    const releaseFirstSend = Promise.withResolvers();
    const keys = [];
    await desktop.route('**/shadow/send', async route => {
      keys.push(route.request().headers()['idempotency-key']);
      if (keys.length === 1) await releaseFirstSend.promise;
      if (keys.length === 2) {
        const committed = await route.fetch();
        assert.ok(committed.ok());
      }
      // The first submission did not reach the service. The next one committed before its reply was lost.
      await route.fulfill({ status: 502, json: { error: '模拟连接中断' } });
    });
    const field = desktop.getByLabel('给 Shadow 发消息');
    const submit = desktop.getByRole('button', { name: '发送并保存计划', exact: true });
    await field.fill(intent);
    const receipt = desktop.getByRole('log').locator('.shadow-committed');
    const preview = desktop.getByRole('log').locator('.shadow-processing-turn');
    try {
      await submit.click();
      await preview.getByRole('status').filter({ hasText: '正在创建' }).locator('.shadow-status-mark').waitFor();
      await preview.getByText('取回印样', { exact:true }).waitFor();
      assert.equal(await preview.locator('time').getAttribute('datetime'), today);
      assert.ok(await preview.getByRole('button', { name:'停止' }).isEnabled());
      assert.equal(await receipt.count(), 0, '等待写入时不显示成功回执');
      assert.ok(!(await read(pc, 'state')).domains.tasks.some(task => task.title === '取回印样'));
    } finally { releaseFirstSend.resolve(); }
    await desktop.getByRole('alert').filter({ hasText: '模拟连接中断' }).waitFor();
    const retryURL = desktop.url();
    assert.equal(await field.inputValue(), intent, '请求失败时保留草稿');
    assert.equal(await preview.count(), 0, '失败后收起待处理卡');
    const freshReceipt = desktop.locator('article[data-live-receipt="true"] .shadow-committed');
    await submit.click();
    await receipt.getByText('取回印样', { exact: true }).waitFor();
    assert.equal(await receipt.count(), 1);
    assert.deepEqual(keys, [keys[0], keys[0]]);
    assert.ok(keys[0]);
    assert.equal(desktop.url(), retryURL);
    assert.equal((await read(pc, 'state')).domains.tasks.filter(task => task.title === '取回印样').length, 1);
    assert.equal((await read(pc, 'shadow/conversations')).conversations.filter(c => c.title === intent).length, 1);
    await desktop.unroute('**/shadow/send');
    await desktop.reload();
    await receipt.getByRole('button', { name: '查看 / 修改' }).waitFor();
    assert.equal(await freshReceipt.count(), 0, '重新打开历史时保留回执，且不重播成功动效');
    assert.equal(await preview.count(), 0, '历史只呈现写入结果');

    const held = Promise.withResolvers(), resume = Promise.withResolvers();
    const delayed = '查找笔记：周五复盘时再确认印样';
    await desktop.route('**/shadow/send', async route => {
      if (route.request().postDataJSON().text === delayed) {
        held.resolve();
        await resume.promise;
      }
      await route.continue();
    });
    const arrived = desktop.waitForResponse(res => res.url() === path + 'shadow/send' &&
      res.request().postDataJSON().text === delayed);
    try {
      await field.fill(delayed);
      await desktop.getByRole('button', { name: '发送', exact: true }).click();
      await held.promise;
      await desktop.getByRole('log').getByRole('status').filter({hasText:'正在生成'}).locator('.shadow-status-mark').waitFor();
      await desktop.getByRole('button', { name: '聊天记录' }).click();
      await chats.getByRole('button', { name: /把打印图纸加到今天待办/ }).click();
      await desktop.waitForURL(secondChat);
      await field.fill('查找笔记：图纸应该怎样收纳');
      await desktop.getByRole('button', { name: '发送', exact: true }).click();
      await desktop.getByRole('log').locator('article').filter({ hasText: '图纸应该怎样收纳' })
        .locator('.shadow-answer').waitFor();
    } finally { resume.resolve(); }
    assert.ok((await arrived).ok());
    assert.doesNotMatch(await desktop.getByRole('log').innerText(), /周五复盘时再确认印样/);
    await desktop.getByRole('button', { name: '聊天记录' }).click();
    await chats.getByRole('button', { name: /新建今天待办：取回印样/ }).click();
    await desktop.getByRole('log').locator('article').filter({ hasText: delayed }).locator('.shadow-answer').waitFor();
    assert.doesNotMatch(await desktop.getByRole('log').innerText(), /图纸应该怎样收纳/);
  } finally {
    await pc.close();
    await phone.close();
  }
}
