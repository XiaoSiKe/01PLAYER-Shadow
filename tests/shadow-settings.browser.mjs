import assert from 'node:assert/strict';
import { openSettings } from './player-ui.mjs';
import { choose } from './choices.mjs';
import test from 'node:test';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { devices } from 'playwright-core';
import { launchBrowser } from './browser.mjs';
import { zipSync, strToU8 } from 'fflate';
import { createSuite } from '../server/api.mjs';
import { serveAssets } from '../server/static.mjs';
import { playerBuild } from '../server/paths.mjs';

function pdfWithText(text) {
  const stream = 'BT /F1 12 Tf 20 90 Td (' + text + ') Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 150] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = ['0000000000 65535 f '];
  for (const [i, obj] of objects.entries()) {
    offsets.push(String(body.length).padStart(10, '0') + ' 00000 n ');
    body += i + 1 + ' 0 obj\n' + obj + '\nendobj\n';
  }
  const xref = body.length;
  body +=
    'xref\n0 6\n' +
    offsets.join('\n') +
    '\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' +
    xref +
    '\n%%EOF\n';
  return Buffer.from(body);
}

test(
  'Shadow 设置：跨设备偏好、文档、技能与 MCP',
  { timeout: 160000 },
  async (t) => {
    const temp = mkdtempSync(join(tmpdir(), 'shadow-settings-'));
    const email = 'settings@example.test',
      password = randomUUID();
    const suite = createSuite({
      env: {
        PLAYER_DATA_DIR: temp,
        COMMUNITY_ADMIN_EMAIL: email,
        COMMUNITY_ADMIN_PASSWORD: password,
      },
    });
    const assets = serveAssets(playerBuild);
    const server = http.createServer((req, res) =>
      suite.handle(req, res, () =>
        assets(
          req.url === '/player/' ? '/index.html' : req.url.slice(7),
          req,
          res,
        ),
      ),
    );
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      suite.close();
      rmSync(temp, { force: true, recursive: true });
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const [pc, phone] = await Promise.all(
      [{ viewport: { width: 1366, height: 900 } }, devices['iPhone 13']].map(
        async (options) => {
          const ctx = await browser.newContext({ ...options, locale: 'zh-CN' });
          const res = await ctx.request.post(origin + '/api/community/login', {
            data: { email, password },
            headers: { origin, 'X-Community-Request': '1' },
          });
          assert.ok(res.ok(), await res.text());
          const page = await ctx.newPage();
          page.setDefaultTimeout(9000);
          return page;
        },
      ),
    );
    const errors = [];
    for (const page of [pc, phone])
      page.on('pageerror', (e) => errors.push(e.message));
    const open = (p, id) => p.goto(origin + '/player/#' + id);
    const btn = (p, label) =>
      p.getByRole('button', { name: label, exact: typeof label === 'string' });
    async function save(page) {
      await btn(page, '保存设置').click();
      await page.getByText('设置已保存。').waitFor();
    }
    async function sendWithEnter(input) {
      const page = input.page();
      await btn(page, /^发送(?:并保存计划)?$/).and(page.locator(':enabled')).waitFor();
      await input.press('Enter');
    }
    await open(phone, 'today');
    await openSettings(phone);
    const index=phone.locator('.shadow-settings');
    const account = btn(index,'玩家账号'), invite = btn(index,'邀请玩家');
    await invite.waitFor();
    const [accountBox, inviteBox] = await Promise.all([account.boundingBox(), invite.boundingBox()]);
    assert.equal(inviteBox.y, accountBox.y);
    assert.ok(inviteBox.x >= accountBox.x + accountBox.width);
    await invite.click();
    await phone.getByRole('heading',{name:'邀请玩家',exact:true}).waitFor();
    await btn(phone,'复制链接').waitFor();
    await btn(phone,'返回设置').click();
    await account.waitFor();
    assert.equal(await index.getByRole('button',{name:/玩家服务|文档解析器/}).count(),0);
    await btn(index,'MCP').click();
    await phone.waitForURL('**/#settings-mcp');
    await btn(phone,'返回设置').click();
    await account.waitFor();
    assert.deepEqual(await index.getByRole('heading',{level:2}).allTextContents(),['通用','系统']);
    assert.equal(await index.getByRole('button',{name:/零一订阅|模型接入|零一互联|玩家技能/}).count(),0);
    for (const [group,items] of [
      ['通用',['应用外观','接收通知','后台服务','Agent 与记忆','上下文与压缩','MCP']],
      ['系统',['关于 Shadow','联系零一']],
    ]) {
      assert.deepEqual(await index.getByRole('region',{name:group,exact:true}).locator('.setting-title').allTextContents(),items);
    }
    for (const width of [320, 390]) {
      await phone.setViewportSize({width,height:844});
      const descriptions = index.locator('.setting-description');
      assert.deepEqual(await descriptions.evaluateAll(nodes => nodes.map(node =>
        node.closest('button').getAttribute('aria-label'))), ['接收通知','后台服务']);
      assert.ok(await descriptions.evaluateAll(nodes => nodes.every(node => {
        const rect = node.getBoundingClientRect();
        const title = node.previousElementSibling.getBoundingClientRect();
        const style = getComputedStyle(node);
        return node.closest('button').getBoundingClientRect().height >= 62 &&
          rect.top >= title.bottom && rect.left === title.left &&
          rect.height <= Math.ceil(parseFloat(style.lineHeight)) && Math.abs(parseFloat(style.fontSize) - 11.7) < 0.01;
      })), '仅两个开关显示单行小字简介');
    }
    assert.ok(
      await phone.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    if (process.env.SHADOW_SCREENSHOTS)
      await phone.screenshot({
        path: join(process.env.SHADOW_SCREENSHOTS, 'Shadow-手机设置.png'),
      });
    await phone.getByRole('banner').getByRole('heading', {name:'设置', exact:true}).waitFor();
    assert.equal(await phone.locator('.settings-group button').filter({hasText:'联网搜索'}).count(), 0);
    const searchToggle = btn(phone.getByRole('banner'), '搜索设置');
    assert.equal(await btn(phone.getByRole('main'),'搜索设置').count(),0);
    const searchBox = phone.getByRole('searchbox', {name:'搜索设置'});
    assert.equal(await searchBox.count(), 0);
    const [backBox, toggleBox] = await Promise.all([btn(phone,'返回我的').boundingBox(), searchToggle.boundingBox()]);
    assert.ok(toggleBox.x > backBox.x + backBox.width && backBox.y > toggleBox.y + toggleBox.height);
    await searchToggle.click();
    await searchBox.focus();
    assert.equal(await searchBox.evaluate(input=>getComputedStyle(input.closest('label'),'::after').content),'none');
    await searchBox.fill('不存在的设置');
    await phone.getByText('没有找到匹配的设置。').waitFor();
    await searchBox.press('Escape');
    assert.ok(await searchToggle.evaluate(node => node === document.activeElement));
    await open(phone, 'settings-web');
    await phone.waitForURL('**/#settings');
    await searchToggle.click();
    await searchBox.fill('压缩');
    assert.equal(await phone.locator('.settings-group button').count(), 1);
    await btn(phone, /上下文与压缩/).click();
    const threshold = phone.getByRole('combobox', { name: '压缩阈值' });
    const compression = phone.getByRole('checkbox', { name: '启用早期对话摘录' });
    await compression.uncheck();
    assert.equal(await threshold.isDisabled(), true);
    await compression.check();
    await choose(threshold, '50%');
    await save(phone);

    await open(pc, 'settings-context');
    await pc.getByRole('combobox', { name: '压缩阈值' }).filter({ hasText: '50%' }).waitFor();
    await open(pc, 'settings-agent');
    await pc.getByLabel('Agent 回答偏好').fill('先给出下一步');
    await pc.getByLabel('启用个人记忆').check();
    await pc.getByLabel('个人记忆', { exact: true }).fill('每周四整理笔记');
    await save(pc);
    await open(pc, 'settings-chat');
    await choose(pc.getByRole('combobox', { name: '键盘发送方式' }), 'Enter 发送，Shift + Enter 换行');
    await save(pc);

    await open(pc, 'settings-parser');
    await pc.waitForURL('**/#settings');
    await open(pc, 'knowledge');
    const file = pc.locator('input[type=file]');
    for (const [name, mimeType, buffer, body] of [
      [
        '校园记录.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        Buffer.from(
          zipSync({
            'word/document.xml': strToU8(
              '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>雨后的北入口</w:t></w:r></w:p></w:body></w:document>',
            ),
          }),
        ),
        '雨后的北入口',
      ],
      [
        'Field notes.pdf',
        'application/pdf',
        pdfWithText('Field notes from the riverside'),
        'Field notes from the riverside',
      ],
    ]) {
      await file.setInputFiles({ name, mimeType, buffer });
      await pc.getByText(name + ' · 1 份资料').waitFor();
      await btn(pc, '预览资料').click();
      await pc
        .getByRole('region', { name: '资料导入预览' })
        .getByText(body)
        .waitFor();
      await btn(pc, '确认导入').click();
      await pc.getByText('已导入 1 份，重复 0 份。').waitFor();
    }
    await open(phone, 'today');
    await phone.reload();
    const input = phone.getByLabel('给 Shadow 发消息');
    await input.fill('我的记忆');
    await sendWithEnter(input);
    await phone.locator('.shadow-answer').getByText('每周四整理笔记').waitFor();
    await input.fill('查找笔记：校园记录');
    await sendWithEnter(input);
    await phone
      .locator('.shadow-answer')
      .filter({ hasText: '雨后的北入口' })
      .waitFor();

    await open(pc, 'settings-skills');
    await btn(pc, /^practice/).click();
    await btn(pc, '使用').click();
    const methodInput = pc.getByLabel('给 Shadow 发消息');
    assert.equal(await methodInput.inputValue(), '/毛选方法 ');
    await methodInput.fill('/毛选方法 我的小组作业总是拖到最后一天');
    await sendWithEnter(methodInput);
    await btn(pc, /在「我的 → 模型接入」配置 API/).waitFor();
    await btn(pc, /前往「零一订阅」查看会员方案/).waitFor();
    assert.equal(await methodInput.inputValue(), '/毛选方法 我的小组作业总是拖到最后一天');
    await btn(pc, '对话设置').click();
    assert.equal(await btn(pc.getByRole('dialog'), '主动学习').count(), 0);
    await btn(pc.getByRole('dialog'), '关闭').click();
    await open(pc, 'settings-skills');
    await btn(pc, '添加技能').click();
    await btn(pc, '安装社区技能').click();
    await pc.getByLabel('导入 SKILL.md').setInputFiles({
      name: 'SKILL.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('---\nname: 记事\n---\n新建待办：{{输入}}'),
    });
    await btn(pc, '保存技能').click();
    await btn(pc, '使用').click();
    const pcInput = pc.getByLabel('给 Shadow 发消息');
    assert.equal(await pcInput.inputValue(), '/记事 ');
    await pcInput.fill('/记事 去北入口踏勘');
    await sendWithEnter(pcInput);
    await btn(pc, '确认保存').click();
    await pc.getByRole('log').getByText('已创建计划').waitFor();
    await phone.reload();
    await btn(phone, '聊天记录').click();
    await phone.getByRole('dialog', { name: '聊天记录' }).getByRole('button', { name: /记事 去北入口踏勘/ }).click();
    await phone.getByRole('log').getByText('已创建计划').waitFor();
    await input.fill('改到明天');
    await sendWithEnter(input);
    const changeTurn = phone.getByRole('log').locator('article').filter({hasText:'改到明天'});
    await btn(changeTurn,'确认改期').click();
    await btn(changeTurn,'查看 / 修改').waitFor();
    const tasks = suite.db.prepare('SELECT title,due_date FROM tasks').all();
    const [today] = suite.db
      .prepare('SELECT timezone FROM players LIMIT 1')
      .all();
    const date = new Intl.DateTimeFormat('en-CA', {
      timeZone: today.timezone,
    }).format(new Date());
    const tomorrow = new Date(Date.parse(date + 'T12:00:00Z') + 86400000)
      .toISOString()
      .slice(0, 10);
    assert.deepEqual(
      tasks.map((r) => [r.title, r.due_date]),
      [['去北入口踏勘', tomorrow]],
    );

    await open(pc, 'settings-mcp');
    const url = 'https://mcp.example.test/api/mcp';
    await pc.route(url, async (route) => {
      const req = route.request();
      const headers = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, DELETE',
        'Access-Control-Allow-Headers': '*',
      };
      if (req.method() === 'OPTIONS')
        return route.fulfill({ status: 204, headers });
      if (req.method() !== 'POST')
        return route.fulfill({ status: 405, headers });
      const b = req.postDataJSON();
      if (b.method.startsWith('notifications/'))
        return route.fulfill({ status: 202, headers });
      const reply = {
        initialize: {
          protocolVersion: b.params?.protocolVersion,
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: 'test', version: '1' },
        },
        'tools/list': {
          tools: [
            {
              name: 'echo_note',
              inputSchema: { type: 'object' },
              annotations: { readOnlyHint: true },
            },
            { name: 'edit_note', inputSchema: { type: 'object' } },
          ],
        },
        'resources/list': {
          resources: [{ uri: 'note://record', name: '工作记录' }],
        },
        'resources/read': {
          contents: [{ uri: 'note://record', text: '最近的工作记录' }],
        },
        'tools/call': {
          content: [
            {
              type: 'text',
              text: '找到 ' + (b.params?.arguments?.query || ''),
            },
          ],
        },
      };
      return route.fulfill({
        headers,
        json: { jsonrpc: '2.0', id: b.id, result: reply[b.method] },
      });
    });
    await pc.getByLabel('服务名称').fill('测试文库');
    await pc.getByLabel('MCP 端点').fill(url);
    await btn(pc, '加入服务列表').click();
    await save(pc);
    await open(pc,'interconnect');
    const savedService = pc.getByRole('button',{name:/测试文库/});
    await savedService.locator('[data-connected=true]').waitFor();
    await savedService.click();
    await pc.waitForURL('**/#settings-mcp');
    await btn(pc, '连接').click();
    await pc.getByText(/连接成功。可读取 1 份资源/).waitFor();
    const toolChoice = pc.getByRole('combobox', { name: '只读工具' });
    await toolChoice.click();
    const toolList = pc.getByRole('listbox');
    await toolList.getByRole('option', { name: 'echo_note' }).waitFor();
    assert.equal(await toolList.getByRole('option').count(), 1);
    await pc.keyboard.press('Escape');
    await toolList.waitFor({ state: 'hidden' });
    await btn(pc, '读取 工作记录').click();
    await pc.getByText('最近的工作记录').waitFor();
    await pc.getByLabel('工具参数 JSON').fill('{"query":"北入口"}');
    await btn(pc, '运行只读工具').click();
    await pc.getByText('找到 北入口').waitFor();
    await btn(pc, '把这次结果存为笔记').click();
    await pc.getByText('已保存到个人知识库。').waitFor();
    await btn(pc, '在 Shadow 查这份笔记').click();
    await sendWithEnter(pcInput);
    await pc
      .locator('.shadow-answer')
      .filter({ hasText: '找到 北入口' })
      .waitFor();

    if (process.env.SHADOW_LIVE_SEARCH === '1') {
      const text = '微软文档：OneNote documentation';
      await open(pc, 'settings-mcp');
      await pc.getByLabel('启用 Microsoft Learn MCP').check();
      await save(pc);
      await btn(pc, '检查工具连接').click();
      await pc.getByText(/已连接，可调用/).waitFor({ timeout: 30000 });
      await open(phone, 'today');
      await phone.reload();
      await input.fill(text);
      await sendWithEnter(input);
      const row = phone.getByRole('log').locator('article').filter({ hasText: text });
      await row.locator('a[href^="https://"]').first().waitFor({ timeout: 35000 });
    }
    assert.deepEqual(errors, []);
  },
);
