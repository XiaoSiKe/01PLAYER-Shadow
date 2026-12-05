import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSuite } from '../server/api.mjs';
import { playerBuild } from '../server/paths.mjs';
import { serveAssets } from '../server/static.mjs';
import { launchBrowser } from './browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const text = (scope, value) => scope.getByText(value, { exact: true });
const summary = (scope, label) => scope.locator('summary').filter({ hasText: label });

test('玩家在浏览器设置作息、确认短期语音观察并预演虚拟台灯，能独立导出和清除', { timeout: 100_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'shadow-lamp-workspace-'));
  const suite = createSuite({ env: { PLAYER_DATA_DIR: dir } });
  const assets = serveAssets(playerBuild);
  const server = createServer((req, res) => suite.handle(req, res, () =>
    assets(req.url === '/player/' ? '/index.html' : req.url.slice(7), req, res)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    suite.close();
    await rm(dir, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const open = (page, hash) => page.goto(origin + '/player/#' + hash);
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
  const phone = await browser.newContext({ viewport: { width: 360, height: 740 }, timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
  const page = await desktop.newPage(), other = await phone.newPage();
  const errors = [];
  for (const tab of [page, other]) {
    tab.setDefaultTimeout(8000);
    tab.on('pageerror', error => errors.push(error.message));
  }
  async function api(context, route, data) {
    const url = origin + '/api/' + route;
    const response = data === undefined ? await context.request.get(url) : await context.request.post(url, {
      data, headers: { Origin: origin, 'X-Community-Request': '1', 'X-Player-Request': '1', 'Idempotency-Key': randomUUID() },
    });
    assert.ok(response.ok(), await response.text());
    return response.json();
  }
  async function exported(tab) {
    const pending = tab.waitForEvent('download');
    await button(tab, '导出我的档案（JSON）').click();
    const file = await pending;
    assert.equal(await file.failure(), null);
    assert.equal(file.suggestedFilename(), '01player-export.json');
    return JSON.parse(await readFile(await file.path(), 'utf8'));
  }
  async function capturePhone(region, filename) {
    if (!process.env.SHADOW_SCREENSHOTS) return;
    const original = page.viewportSize();
    await page.setViewportSize({width:360,height:800});
    await page.locator('.toast').waitFor({state:'hidden'});
    await region.evaluate(element => element.scrollIntoView({block:'start',behavior:'instant'}));
    await page.screenshot({path:join(process.env.SHADOW_SCREENSHOTS,filename),animations:'disabled'});
    await page.setViewportSize(original);
  }

  await open(page, 'lamp');
  await page.getByRole('dialog',{name:'登录「零一玩家 Shadow」'}).waitFor();
  await button(page, '还没有零一账号，先注册').click();
  const signup = page.getByRole('dialog', { name: '注册「零一玩家」' });
  await signup.getByLabel('玩家昵称').fill('台灯验收');
  await signup.getByLabel('邮箱').fill('lamp-owner@example.test');
  await signup.locator('[name=password]').fill(randomUUID());
  await button(signup, '注册并登录').click();
  await signup.waitFor({ state: 'hidden' });

  const plan = page.getByRole('region', { name: '作息安排' });
  const lamp = page.getByRole('region', { name: '虚拟台灯' });
  await plan.getByLabel('希望几点起床').fill('07:30');
  await plan.getByLabel('睡眠小时').fill('8');
  await plan.getByLabel('额外分钟').fill('0');
  await button(plan, '生成我的作息安排').click();
  await text(plan, '预留 8 小时 · Asia/Shanghai').waitFor();
  assert.deepEqual(await plan.locator('time').allTextContents(), ['23:00', '23:30', '07:30']);
  assert.equal((await api(desktop, 'player/v1/state')).config.aiConfigured, false);
  await summary(plan, '有事情必须做到很晚？').click();
  const wakeDay = (await plan.locator('time').last().getAttribute('datetime')).slice(0, 10);
  await plan.getByLabel('必须做的事最早几点结束').fill(wakeDay + 'T00:00');
  await plan.getByText(/留 30 分钟收尾，可用睡眠窗口为 7 小时，比你的目标少 1 小时/).waitFor();
  await plan.getByText(/若起床固定，需要把收工时间提前 1 小时/).waitFor();
  assert.equal((await api(desktop, 'player/v1/rhythm/state')).plan.sleepMinutes, 480);
  assert.deepEqual(await plan.locator('time').allTextContents(), ['23:00', '23:30', '07:30']);
  await summary(plan, '有事情必须做到很晚？').click();

  await button(lamp, '绑定虚拟台灯').click();
  await text(lamp, '尚无回执').waitFor();
  assert.equal(await button(lamp, '发送场景').isDisabled(), true);
  await lamp.getByLabel('允许读取模拟环境光').click();
  const luxInput = lamp.getByRole('spinbutton', { name: /环境照度/ });
  await luxInput.waitFor();
  await lamp.getByLabel('允许下发灯光指令').click();
  await button(plan, '预演收尾灯光').waitFor();
  await luxInput.fill('50');
  await button(lamp, '上报模拟读数').click();
  await text(lamp, '50 lx').waitFor();
  await lamp.getByLabel('预演场景').selectOption('focus');
  await button(lamp, '发送场景').click();
  await text(lamp, '专注读写 · 待领取').waitFor();
  await lamp.getByText(/目标 85% · 4500 K.*50 lx/).waitFor();
  await text(lamp, '尚无回执').waitFor();
  await button(lamp, '模拟设备执行并回报').click();
  await text(lamp, '专注读写 · 已执行').waitFor();
  await text(lamp, '85% · 4500 K').waitFor();
  await capturePhone(lamp, '虚拟台灯-360.png');
  await summary(lamp, '手动调光与解绑').click();
  await lamp.getByLabel('亮度（%）').fill('25');
  await lamp.getByLabel('色温（K）').fill('3100');
  await button(lamp, '手动接管').click();
  await text(lamp, '手动 · 待领取').waitFor();
  assert.equal(await button(lamp, '发送场景').isDisabled(), true);
  assert.equal(await button(plan, '预演收尾灯光').count(), 0);
  await button(lamp, '模拟设备执行并回报').click();
  await text(lamp, '25% · 3100 K').waitFor();
  await button(lamp, '恢复场景控制').click();
  await button(plan, '预演收尾灯光').click();
  await text(lamp, '睡前放松 · 待领取').waitFor();
  await button(lamp, '模拟设备执行并回报').click();
  await text(lamp, '睡前放松 · 已执行').waitFor();

  await summary(plan, '调整作息和数据权限').click();
  await summary(plan, '选择可参考的数据和城市').click();
  await plan.getByLabel('我确认的短期语音观察').check();
  await button(plan, '保存作息设置').click();
  await plan.getByText(/^(?:今天|本次睡眠前|下一晚的安排中)没有已确认的语音观察。$/).waitFor();

  // The recognized task request can save the transcript without committing a task.
  const conversationId = randomUUID();
  const quote = '今晚还有图纸要整理';
  const prefix = '新建待办：';
  const prompt = prefix + quote + '，请先保留明早的起床时间。';
  const voiceSource = { sessionId: randomUUID(), model: 'X-ASR-480ms-punct-int8-2026-06-05/sherpa-onnx-2.0.3',
    span: { start: prefix.length, end: prefix.length + quote.length } };
  const seeded = await api(desktop, 'player/v1/shadow/send', {
    conversationId, after: 0, text: prompt, scopes: ['agenda'], allowWrite: false, voiceSource,
  });
  assert.equal(seeded.turn.mode, 'local');
  assert.deepEqual(seeded.turn.attachments.voiceSource, voiceSource);
  await open(page, 'chat?conversation=' + conversationId);
  assert.equal(await page.getByRole('log').getByText('选取作息观察', {exact:true}).count(), 0);
  await button(page.getByRole('banner'), '对话设置').click();
  const settings = page.getByRole('dialog', {name:'对话设置'});
  await summary(settings, '选取作息观察').click();
  await button(settings, quote).click();
  const observation = page.getByRole('dialog', { name: '选取作息观察' });
  assert.equal(await observation.locator('blockquote').innerText(), quote);
  await observation.getByLabel('这段原话的用途').selectOption('evening-task');
  await observation.getByLabel('引用原话').fill('请先保留明早的起床时间');
  assert.equal(await button(observation, '保存为候选').isDisabled(), true);
  await observation.getByLabel('引用原话').fill(quote);
  await button(observation, '保存为候选').click();
  await button(observation, '去核对观察').click();
  await text(page, '晚间有事务 · 待核对').waitFor();
  await plan.getByText(/^(?:今天|本次睡眠前|下一晚的安排中)没有已确认的语音观察。$/).waitFor();
  await button(page, '确认这条观察').click();
  await text(page, '晚间有事务 · 已确认').waitFor();
  await plan.getByText(/你已确认(?:今天|本次睡眠前|下一晚的安排中)原话中的记录/).waitFor();
  assert.deepEqual(await plan.locator('time').allTextContents(), ['22:45', '23:30', '07:30']);
  for (const width of [360,390]) {
    await page.setViewportSize({ width, height: 740 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '作息页溢出 ' + width + ' px');
    for (const control of [button(plan, '预演收尾灯光'), button(lamp, '发送场景'), button(page, '个人数据与导出')]) {
      const box = await control.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, '窄屏按钮超出边缘');
    }
  }
  await capturePhone(plan, '作息安排-360.png');
  await page.setViewportSize({ width: 1280, height: 800 });

  await button(page, '个人数据与导出').click();
  await summary(page, '飞书知识库').click();
  await page.getByText(/等待管理员配置/).waitFor();
  assert.equal(await button(page, '前往飞书授权').count(), 0);
  const archive = await exported(page);
  assert.equal(archive.records.rhythm.settings.sleepMinutes, 480);
  assert.equal(archive.records.rhythm.settings.grants.wellbeing, false);
  assert.equal(archive.records.rhythm.observations[0].quote, quote);
  assert.equal(archive.records.rhythm.observations[0].status, 'confirmed');
  assert.equal(archive.records.lamp.device.reported.scene, 'relax');
  assert.ok(archive.records.lamp.commands.some(row => row.scene === 'focus' && row.brightness === 85));
  assert.ok(!JSON.stringify(archive.records.lamp).includes(quote));
  assert.deepEqual(archive.records.feishu_documents, []);

  await api(phone, 'community/register', { name: '独立玩家', email: 'lamp-other@example.test', password: randomUUID() });
  await open(other, 'lamp');
  await button(other, '生成我的作息安排').waitFor();
  await button(other, '绑定虚拟台灯').waitFor();
  assert.ok(await other.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal(await text(other, quote).count(), 0);
  await button(other, '绑定虚拟台灯').click();
  await text(other, '尚无回执').waitFor();
  await open(other, 'connections');
  const isolated = await exported(other);
  assert.notEqual(isolated.records.lamp.device.id, archive.records.lamp.device.id);
  assert.deepEqual(isolated.records.lamp.commands, []);
  assert.equal(isolated.records.rhythm.settings, null);
  assert.ok(!JSON.stringify(isolated).includes(quote));

  await open(page, 'lamp');
  await summary(page, '清除作息数据').click();
  await button(page, '清除我的作息数据').click();
  await button(plan, '生成我的作息安排').waitFor();
  await text(lamp, '睡前放松 · 已执行').waitFor();
  await summary(lamp, '手动调光与解绑').click();
  await button(lamp, '解绑并清除设备记录').click();
  await button(lamp, '绑定虚拟台灯').waitFor();
  await open(page, 'connections');
  const cleared = await exported(page);
  assert.equal(cleared.records.lamp.device, null);
  assert.equal(cleared.records.lamp.commands.length, 0);
  assert.equal(cleared.records.rhythm.settings, null);
  assert.deepEqual(cleared.records.rhythm.observations, []);
  assert.ok(cleared.records.shadow_turns.some(turn => turn.prompt === prompt));
  assert.equal((await api(phone, 'player/v1/lamp/state')).device.id, isolated.records.lamp.device.id);
  assert.deepEqual(errors, []);
  t.diagnostic('浏览器 ' + browser.version() + '；照度 50 lx，专注 85%，手动 25%；两个独立账号完成真实下载。');
});
