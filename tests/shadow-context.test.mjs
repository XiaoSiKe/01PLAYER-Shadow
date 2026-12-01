import assert from 'node:assert/strict';
import test from 'node:test';
import { contextInputBudget, estimateRequest, fitRequest } from '../server/shadow-context.mjs';
import { runShadowHarness } from '../server/shadow-harness.mjs';
import { completion } from '../server/shadow-protocol.mjs';
import { shadowJsonTool } from '../server/shadow-tool-definition.mjs';
import { ensurePlayer, openStore } from '../server/db.mjs';
import { domainAction } from '../server/domains.mjs';
import { modelService, saveProvider } from '../server/model-providers.mjs';
import { createShadowJobs } from '../server/shadow-jobs.mjs';
import { planScheduleTask, schedulePlanRevision } from '../server/shadow-schedule-plan.mjs';
import { scheduleActionText, tentativeTask } from '../shared/shadow-task.js';
import { shadowProvider } from './shadow-provider.fixture.mjs';
import { setTimeout as wait } from 'node:timers/promises';

function limits(t, entries) {
  const old = process.env.SHADOW_MODEL_CONTEXT_WINDOWS;
  process.env.SHADOW_MODEL_CONTEXT_WINDOWS = JSON.stringify(entries);
  t.after(() => {
    if (old === undefined) delete process.env.SHADOW_MODEL_CONTEXT_WINDOWS;
    else process.env.SHADOW_MODEL_CONTEXT_WINDOWS = old;
  });
}

const model = 'context-fixture', system = '只允许读取已获准的证据、准备草稿。提交和发送需要本人另行确认。';
const question = '请按这份委托核对两个编号。' + '保留原有计划。'.repeat(64) + '先别发给老师。';
const ok = value => Response.json(value);
const failure = () => Response.json({ error: { code: 'context_length_exceeded' } }, { status: 400 });
const previous = Array.from({ length: 60 }, (_, i) => [
  { role: 'user', content: '历史问题' + i + '？' },
  { role: 'assistant', content: '旧回答' + i + '。'.repeat(12) },
]).flat();

for (const protocol of ['chat', 'responses']) {
  test(protocol + ' · 当前模型步超窗后用精简证据恢复，两次工具各只执行一次', async t => {
    limits(t, { [model]: 32768 });
    const packets = [], executions = [];
    const responses = protocol === 'responses';
    const calls = ['东', '西'].map((side, i) => ({ id: 'call-' + i, name: 'read_fact', arguments: JSON.stringify({ side }) }));
    const service = { protocol, endpoint: 'https://fixture.invalid', check() {}, async fetch(_url, options) {
      const body = JSON.parse(options.body);
      packets.push(body);
      if (packets.length === 1) return responses
        ? ok({ status: 'completed', output: [
            { type: 'reasoning', encrypted_content: 'opaque', summary: [] },
            ...calls.map(call => ({ type: 'function_call', call_id: call.id, name: call.name, arguments: call.arguments })),
          ] })
        : ok({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', reasoning_content: 'opaque',
            tool_calls: calls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } })),
          } }] });
      if (packets.length === 2) return responses
        ? ok({ status: 'failed', error: { code: 'context_length_exceeded' } }) : failure();
      return responses ? ok({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '已核对。' }] }] })
        : ok({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '已核对。' } }] });
    } };
    const tool = shadowJsonTool('read_fact', '按编号读取。',
      { type: 'object', properties: { side: { type: 'string' } }, required: ['side'], additionalProperties: false },
      ({ side }) => {
        executions.push(side);
        return { id: side, note: '事实'.repeat(1000), source: '来源-' + side };
      });
    const result = await runShadowHarness({ model, system, history: previous, text: question, tools: [tool],
      maxSteps: 3, complete: completion(service) });
    assert.equal(result.text, '已核对。');
    assert.deepEqual(executions.sort(), ['东', '西']);
    assert.equal(packets.length, 3);
    const full = packets[1], compact = packets[2];
    assert.ok(estimateRequest(compact) < estimateRequest(full));
    assert.deepEqual(compact.tools, full.tools);
    assert.deepEqual(compact.tools.map(tool => tool.name ?? tool.function.name), ['read_fact']);
    const items = compact.input ?? compact.messages;
    assert.ok(items.some(m => m.role === 'system' && m.content.includes(system)));
    assert.ok(items.some(m => m.role === 'user' && m.content === question));
    assert.ok(items.some(m => m.encrypted_content === 'opaque' || m.reasoning_content === 'opaque'));
    const replayCalls = responses ? items.filter(m => m.type === 'function_call').map(m => m.call_id)
      : items.find(m => m.tool_calls).tool_calls.map(m => m.id);
    const results = items.filter(m => m.type === 'function_call_output' || m.role === 'tool');
    assert.deepEqual(replayCalls, calls.map(c => c.id));
    assert.deepEqual(results.map(m => m.call_id ?? m.tool_call_id), replayCalls);
    for (const item of results) {
      const clipped = JSON.parse(item.output ?? item.content);
      assert.equal(clipped.truncated, true);
      assert.match(clipped.excerpt, /来源-/);
    }
  });
}

test('完整请求预算保留当前问题和指令，按整轮移除较旧历史，调用前检查工具定义', async t => {
  limits(t, { [model]: 2048, '*': 4096 });
  assert.equal(contextInputBudget(model), 1792);
  assert.equal(contextInputBudget('another'), 3584);
  const input = { model, messages: [{ role: 'system', content: system }, ...previous, { role: 'user', content: question }] };
  const copy = structuredClone(input), packed = fitRequest(input, contextInputBudget(model));
  assert.deepEqual(input, copy);
  assert.ok(estimateRequest(packed) <= contextInputBudget(model));
  assert.ok(packed.messages.length < input.messages.length);
  assert.deepEqual(packed.messages.slice(1), input.messages.slice(-(packed.messages.length - 1)));
  assert.equal(packed.messages[1].role, 'user');
  let calls = 0;
  const service = { protocol: 'chat', check() {}, fetch() { calls++; return ok({}); } };
  const messages = [{ role: 'user', content: [{ type: 'text', text: question }] }];
  await assert.rejects(completion(service)({ model, messages,
    tools: [{ name: 'read', parameters: {}, description: '模式'.repeat(900) }], signal: AbortSignal.timeout(2000) }),
    { reason: 'model_context_limit' });
  assert.equal(calls, 0);
});

test('明确的窗口拒绝最多重试两次，普通参数错误不重试', async t => {
  limits(t, { [model]: 32768 });
  const messages = [...previous, { role: 'user', content: question }].map(m => ({
    role: m.role, source: {}, content: [{ type: 'text', text: m.content }],
  }));
  const sizes = [];
  const service = { protocol: 'chat', check() {}, async fetch(_url, options) {
    sizes.push(Buffer.byteLength(options.body));
    return Response.json({ error: { type: 'invalid_request_error', message: "This model's maximum context length is 512 tokens" } }, { status: 400 });
  } };
  const args = { model, messages, tools: [], signal: AbortSignal.timeout(2000) };
  await assert.rejects(completion(service)(args), { reason: 'model_context_limit' });
  assert.equal(sizes.length, 3);
  assert.ok(sizes[0] > sizes[1] && sizes[1] > sizes[2]);
  let badRequests = 0;
  service.fetch = async () => { badRequests++; return Response.json({ error: { message: 'Unsupported tool schema' } }, { status: 400 }); };
  await assert.rejects(completion(service)(args), { status: 502 });
  assert.equal(badRequests, 1);
});

test('持久委托在日程读取超窗后仍只拟草稿，保留末尾的禁止外发指令', async t => {
  const provider = await shadowProvider(t);
  const db = openStore(':memory:'), key = Buffer.alloc(32), owner = 'context-owner';
  const jobs = createShadowJobs({ db, key, accountRevision: () => 1, plan: planScheduleTask, calendarRevision: schedulePlanRevision });
  t.after(() => { jobs.close(); db.close(); });
  ensurePlayer(db, owner, { timezone: 'UTC' });
  saveProvider(db, key, { name: '合成窗口测试', protocol: 'chat', baseURL: provider.url + '/v1',
    apiKey: 'fixture-shadow-token', models: ['shadow-fixture'] });
  limits(t, { 'shadow-fixture': 32768 });
  const day = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  for (let i = 0; i < 8; i++) {
    domainAction(db, owner, 'course.save', { title: i + '号课程的材料'.repeat(27),
      startsAt: day + 'T0' + i + ':00:00Z', endsAt: day + 'T0' + i + ':30:00Z' });
  }
  const original = '看看我明天的课表，找段时间画动线图，帮我拟一条明天到期的待办，但先别发给老师。';
  assert.equal(tentativeTask(original), false);
  assert.doesNotMatch(scheduleActionText(original), /发给老师/);
  for (const ambiguous of [
    original.replace('帮我拟', '先别帮我拟'), original.replace('帮我拟', '如果有空就帮我拟'),
    original.replace('发给老师', '发给老师或拟待办'), original + '也别做草稿。',
    original.replace('但先别发给老师', '要不要发给老师'), original.replace('看看', '除非批准，否则看看'),
    original + '也不能建待办。', original + '勿改现有记录。',
  ]) assert.equal(tentativeTask(ambiguous), true, ambiguous);

  const externalFetch = globalThis.fetch;
  const reads = [], mainRequests = [], foreign = [];
  let suggestForbiddenAction = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (new URL(url).origin !== new URL(provider.url).origin) {
      foreign.push(String(url));
      throw Error('出现未经授权的外部请求');
    }
    const body = JSON.parse(options.body);
    const names = (body.tools || []).map(tool => tool.function.name);
    if (names.includes('delegate_schedule')) mainRequests.push(body);
    if (names.includes('read_course_slots') && body.messages.some(msg => msg.role === 'tool')) {
      reads.push(body);
      if (reads.length === 1) return failure();
    }
    if (suggestForbiddenAction && names.includes('delegate_schedule') && body.messages.filter(msg => msg.role === 'tool').length === 1)
      return ok({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', reasoning_content: 'opaque-call-1',
        tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'delegate_plan', arguments: JSON.stringify({goal:'发给老师'}) } }],
      } }] });
    return externalFetch(url, options);
  });
  async function delegate() {
    const { id } = jobs.change(owner, 'delegate', { mode: 'model', providerRevision: modelService(db, key).revision,
      scopes: ['agenda'], text: original });
    const deadline = Date.now() + 8000;
    let job = jobs.get(owner, id);
    while (['queued', 'running'].includes(job.state) && Date.now() < deadline) {
      await wait(20);
      job = jobs.get(owner, id);
    }
    return job;
  }
  const job = await delegate();
  assert.equal(job.state, 'ready', JSON.stringify(job));
  assert.equal(job.text, original);
  assert.equal(job.proposal.title, '画动线图');
  assert.equal(reads.length, 2);
  assert.ok(estimateRequest(reads[1]) < estimateRequest(reads[0]));
  assert.ok(mainRequests.length >= 2);
  for (const request of mainRequests) {
    assert.ok(request.messages.some(msg => msg.role === 'user' && msg.content === original));
    assert.deepEqual(request.tools.map(tool => tool.function.name).sort(), ['delegate_plan', 'delegate_schedule']);
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM wecom_task_reminders').get().n, 0);
  assert.deepEqual(foreign, []);
  jobs.change(owner, 'job-confirm', { id: job.id, version: job.version });
  suggestForbiddenAction = true;
  const misread = await delegate();
  assert.equal(misread.state, 'declined');
  assert.equal(misread.taskId, null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n, 1);
  assert.deepEqual(foreign, []);
});
