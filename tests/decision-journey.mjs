import { waitForPlayer } from './player-ui.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { devices } from 'playwright-core';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const options = ['午饭后散步', '傍晚散步'];
const question = '明天想试哪一个散步时段？';
const trial = '午饭后先走十分钟，回来记下感受。';

// Only the model is a fixture. The mobile UI, consent, SDK HTTP request,
// citations, saving the draft and reopening its SQLite record are real.
export async function decisionJourney(t, browser, address, admin, registerMobile) {
  const origin = new URL(address).origin;
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  const staff = await browser.newContext();
  t.after(() => Promise.all([context.close(), staff.close()]));
  const prompts = [];
  const model = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') throw Error();
      let body = '';
      for await (const part of req) body += part;
      const prompt = JSON.parse(JSON.parse(body).messages.at(-1).content);
      prompts.push(prompt);
      const id = prompt.evidence[0].id;
      const answer = {
        summary: '可以从一次短路程开始比较。', citations: [id],
        comparison: prompt.options.map((option, i) => ({
          option, benefit: '可结合当天行程安排。', tradeoff: '需要留意下一项活动的时间。',
          nextStep: i === 0 ? trial : '傍晚试走同一路线，记下出门时间。', citations: [id],
        })),
        uncertainty: '还缺少傍晚的实际体验。',
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'fixture', object: 'chat.completion', created: 1, model: 'local-compare',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(answer) } }] }));
    } catch {
      res.writeHead(400);
      res.end();
    }
  });
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  async function post(client, path, data) {
    const response = await client.request.post(origin + '/api/' + path, {
      headers: { Origin: origin, 'X-Community-Request': '1', 'X-Player-Request': '1',
        'X-Player-Timezone': 'Asia/Shanghai', 'Idempotency-Key': randomUUID() },
      data,
    });
    assert.equal(response.status(), 200, await response.text());
    return response.json();
  }
  const currentDecisions = async () => {
    const response = await context.request.get(origin + '/api/player/v1/state');
    assert.equal(response.status(), 200);
    return (await response.json()).domains.decisions;
  };
  try {
    await post(staff, 'community/login', admin);
    await post(staff, 'player/v1/ai/config', {
      baseURL: 'http://127.0.0.1:' + model.address().port + '/v1', model: 'local-compare', apiKey: 'test-only',
    });
    await registerMobile(context, address, '决定验收玩家', 'decision-journey@01player.test');
    const source = await post(context, 'player/v1/health/log', {
      kind: 'workout', title: '午饭后的校园散步', notes: '走到图书馆再回来，花了十五分钟。',
      startedAt: new Date().toISOString(), durationMinutes: 15,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    await page.goto(address);
    await waitForPlayer(page, '决定验收玩家');
    await button(page.locator('nav'), '生活').click();
    await page.getByRole('link', { name: '决定手记' }).click();
    await button(page, '用个人记录比较选项').click();
    await page.getByLabel('你在考虑什么？').fill(question);
    await page.getByLabel('备选方案（每行一个）').fill(options.join('\n'));
    for (const category of ['主线', '思考与决定']) await page.getByRole('checkbox', { name: category, exact: true }).uncheck();
    await page.getByRole('checkbox', { name: '健康', exact: true }).check();
    await button(page, '查看决定依据').click();
    const receipt = page.locator('.receipt');
    await receipt.getByRole('heading', { name: '本地统计' }).waitFor();
    assert.equal(prompts.length, 0, '查看本地依据不联系模型');
    await button(receipt, '根据这些记录起草决定').click();
    let dialog = page.getByRole('dialog', { name: '记录决定' });
    assert.equal(await dialog.locator('[name=title]').inputValue(), question);
    assert.equal(await dialog.locator('[name=optionsText]').inputValue(), options.join('\n'));
    assert.equal(await dialog.locator('[name=choice]').inputValue(), '');
    await button(dialog, '关闭').click();
    assert.equal((await currentDecisions()).length, 0);

    await page.getByRole('checkbox', { name: /允许将/ }).check();
    await button(page, '用 AI 比较选项').click();
    await receipt.getByRole('heading', { name: 'AI 选项比较' }).waitFor();
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].question, question);
    assert.deepEqual(prompts[0].options, options);
    assert.deepEqual(prompts[0].evidence.map((r) => r.id), ['activity:' + source.id]);
    const selected = receipt.getByRole('region', { name: options[0] });
    await selected.getByText(trial).waitFor();
    await receipt.getByRole('region', { name: options[1] }).getByText('傍晚试走同一路线，记下出门时间。').waitFor();
    await selected.getByRole('button', { name: /午饭后的校园散步/ }).click();
    await receipt.getByRole('status').getByText(/走到图书馆再回来/).waitFor();
    await button(selected, '用这个选项起草决定').click();
    dialog = page.getByRole('dialog', { name: '记录决定' });
    assert.equal(await dialog.locator('[name=choice]').inputValue(), options[0]);
    assert.equal(await dialog.locator('[name=nextStep]').inputValue(), trial);
    assert.equal(await dialog.locator('[name=keepEvidence]').inputValue(), 'yes');
    assert.equal((await currentDecisions()).length, 0, '须在草稿中确认才写入决定');
    await dialog.locator('[name=reason]').fill('午饭后试走过，打算再观察一次。');
    await button(dialog, '保存').click();
    await dialog.waitFor({ state: 'hidden' });
    await page.reload();
    const record = page.locator('details.panel').filter({ has: page.locator('summary').getByText(question, { exact: true }) });
    await record.locator('summary').click();
    await record.getByText('下一步 · ' + trial).waitFor();
    await button(record, '查看决定依据').click();
    await record.getByText('午饭后的校园散步', { exact: true }).waitFor();
    await record.getByText(/走到图书馆再回来/).waitFor();
    await button(record, '编辑与回看').click();
    const review = page.getByRole('dialog', { name: '回看决定' });
    await review.locator('[name=result]').fill('午饭后走了十分钟，回到教室刚好。');
    await button(review, '保存').click();
    await review.waitFor({ state: 'hidden' });
    const rows = await currentDecisions();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].choice, options[0]);
    assert.equal(rows[0].nextStep, trial);
    assert.equal(rows[0].result, '午饭后走了十分钟，回到教室刚好。');
    assert.ok(rows[0].hasEvidence);
    assert.equal(prompts.length, 1);
  } finally {
    try {
      await post(staff, 'player/v1/ai/config', { clear: true });
    } finally {
      await new Promise((resolve) => model.close(resolve));
    }
  }
}
