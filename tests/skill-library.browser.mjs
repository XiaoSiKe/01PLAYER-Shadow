import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { devices } from 'playwright-core';
import { createSuite } from '../server/api.mjs';
import { saveProvider } from '../server/model-providers.mjs';
import { playerBuild } from '../server/paths.mjs';
import { loadKey } from '../server/secrets.mjs';
import { serveAssets } from '../server/static.mjs';
import { parseSkillFile, recommendedSkills } from '../shared/shadow-skill-library.js';
import { launchBrowser } from './browser.mjs';
import { shadowProvider } from './shadow-provider.fixture.mjs';

test('推荐技能可以独立下载、导入，按账号保存并由聊天模型调用', { timeout: 45000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'shadow-skill-library-'));
  const suite = createSuite({ env: { PLAYER_DATA_DIR: dir, PLAYER_OPS_SCAN_ENABLED: '0' } });
  const provider = await shadowProvider(t);
  saveProvider(suite.db, loadKey(dir), { name:'技能验收模型', baseURL:provider.url + '/v1',
    apiKey:'fixture-shadow-token', protocol:'chat', models:['shadow-fixture'] });
  const serve = serveAssets(playerBuild);
  const server = createServer((req, res) => suite.handle(req, res, () =>
    serve(req.url === '/player/' ? '/index.html' : req.url.slice(7), req, res)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await suite.close();
    await rm(dir, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const address = origin + '/player/#settings-skills';
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const phone = await browser.newContext({ ...devices['iPhone 13'], viewport: { width:320, height:700 }, reducedMotion:'reduce' });
  const desktop = await browser.newContext({ reducedMotion:'reduce' });
  const guest = await browser.newContext({ reducedMotion:'reduce' });
  const phonePage = await phone.newPage(), desktopPage = await desktop.newPage(), guestPage = await guest.newPage();
  const credentials = { name:'技能验收玩家', email:'skills@example.test', password:randomUUID() };
  async function account(context, action, data = credentials) {
    const response = await context.request.post(origin + '/api/community/' + action, {
      data, headers: { Origin:origin, 'X-Community-Request':'1' },
    });
    assert.ok(response.ok(), await response.text());
  }
  const catalog = page => page.getByRole('region', { name:'推荐技能', exact:true });
  const button = (scope, name) => scope.getByRole('button', { name, exact:typeof name === 'string' });
  async function saved(context) {
    const response = await context.request.get(origin + '/api/player/v1/state');
    assert.ok(response.ok(), await response.text());
    return (await response.json()).shadow.skills;
  }

  await guestPage.goto(address);
  async function browse(page) {
    const header = page.getByRole('banner');
    await header.getByRole('heading', {name:'玩家技能',exact:true}).waitFor();
    await button(header, '添加技能').click();
    await button(page, '安装社区技能').click();
  }
  await browse(guestPage);
  const links = catalog(guestPage).getByRole('link', { name:/^下载/ });
  await links.first().waitFor();
  assert.equal(await links.count(), 3);
  assert.equal(await button(catalog(guestPage), /^添加/).count(), 0);
  const [download] = await Promise.all([
    guestPage.waitForEvent('download'), catalog(guestPage).getByRole('link', { name:'下载shadow-weekly-review' }).click(),
  ]);
  assert.equal(download.suggestedFilename(), 'SKILL.md');
  const downloaded = await readFile(await download.path());
  const weekly = recommendedSkills.find(skill => skill.name === '每周行动回顾');
  assert.deepEqual(downloaded, await readFile(new URL('../shared/skills/' + weekly.id + '/SKILL.md', import.meta.url)));
  assert.equal(parseSkillFile(downloaded.toString(), 'SKILL.md').name, weekly.name);

  await account(phone, 'register');
  await account(desktop, 'login');
  await phonePage.goto(address);
  const builtins = phonePage.getByRole('region', {name:'我的技能'}).locator('strong');
  await builtins.first().waitFor();
  assert.deepEqual(await builtins.allTextContents(), ['read_agenda','search_notes','find_decisions','practice','decision','learning','review']);
  await browse(phonePage);
  assert.deepEqual(await saved(phone), []);
  assert.ok(await phonePage.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await button(catalog(phonePage), '添加shadow-daily-planning').click();
  await phonePage.getByText('技能已添加。').waitFor();
  const file = phonePage.getByLabel('导入 SKILL.md', {exact:true}).and(phonePage.locator('input'));
  await file.setInputFiles({ name:'SKILL.md', mimeType:'text/markdown', buffer:Buffer.from('---\nname: empty\n---') });
  await phonePage.getByRole('status').getByText(/请提供/).waitFor();
  await file.setInputFiles({ name:'SKILL.md', mimeType:'text/markdown', buffer:downloaded });
  assert.equal(await phonePage.getByLabel('技能名称').inputValue(), weekly.id);
  await button(phonePage, '保存技能').click();
  await phonePage.getByRole('heading',{name:weekly.id,exact:true}).waitFor();
  assert.deepEqual((await saved(phone)).map(skill => skill.name), ['今日行动规划',weekly.name]);
  const toggle = phonePage.getByRole('switch',{name:'启用'+weekly.id});
  await toggle.uncheck();
  await phonePage.getByText('已停用',{exact:true}).waitFor();
  await phonePage.reload();
  await phonePage.getByText('已停用',{exact:true}).waitFor();
  assert.ok(await button(phonePage,'使用').isDisabled());
  await button(phonePage,'编辑').click();
  assert.equal(await phonePage.getByLabel('技能名称').inputValue(),weekly.id);
  await button(phonePage.getByRole('dialog'),'关闭').click();
  await button(phonePage,'删除').click();await button(phonePage,'确认删除').click();
  await phonePage.getByRole('region',{name:'我的技能'}).waitFor();
  assert.deepEqual((await saved(phone)).map(skill=>skill.name),['今日行动规划']);
  await desktopPage.goto(address);
  await button(desktopPage,/^shadow-daily-planning/).click();
  await button(desktopPage,'使用').click();
  const composer = desktopPage.getByLabel('给 Shadow 发消息');
  assert.equal(await composer.inputValue(), '/今日行动规划 ');
  await composer.fill('/今日行动规划 我只有三十分钟');
  await button(desktopPage, '发送').click();
  await desktopPage.getByRole('log').getByText('OK', { exact:true }).waitFor();
  const prompt = provider.requests.at(-1).body.messages.findLast(message => message.role === 'user').content;
  assert.match(prompt, /# 今日行动规划[\s\S]+我只有三十分钟/);

  await account(guest, 'register', { ...credentials, name:'另一位玩家', email:'other-skills@example.test' });
  assert.deepEqual(await saved(guest), []);
});
