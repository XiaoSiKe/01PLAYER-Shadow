import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWorkflowModel, workflowFocus, workflowPrompt, workflowSkill, workflowTask } from '../scripts/workflow-model.mjs';
import { createSuite } from '../server/api.mjs';
import { saveProvider } from '../server/model-providers.mjs';
import { loadKey } from '../server/secrets.mjs';
import { parseSkillFile } from '../shared/shadow-skill-library.js';

test('模拟校园工作流按需选用技能，在对话里直接创建待办和专注', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'shadow-workflow-test-'));
  const mock = await startWorkflowModel();
  const suite = createSuite({ env:{ PLAYER_DATA_DIR:directory, PLAYER_OPS_SCAN_ENABLED:'0' } });
  const server = createServer((req, res) => suite.handle(req, res, () => res.writeHead(404).end()));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
    await suite.close();
    await mock.close();
    await rm(directory, { recursive:true, force:true });
  });
  saveProvider(suite.db, loadKey(directory), mock.provider);
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function register(name, email) {
    let cookie = '';
    async function request(path, data) {
      const response = await fetch(origin + '/api/' + path, {
        method:data === undefined ? 'GET' : 'POST',
        headers: { Origin:origin, Cookie:cookie, 'X-Community-Request':'1', 'X-Player-Request':'1',
          'X-Player-Timezone':'Asia/Shanghai', 'Idempotency-Key':randomUUID(), 'Content-Type':'application/json' },
        ...(data !== undefined && { body:JSON.stringify(data) }),
      });
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie;
      const result = await response.json();
      assert.ok(response.ok, JSON.stringify(result));
      return result;
    }
    const { user } = await request('community/register', { name, email, password:randomUUID() });
    return { id:user.id, request };
  }
  const [student, other] = await Promise.all([
    register('虚拟学生甲', 'student-a@workflow.test'), register('虚拟学生乙', 'student-b@workflow.test'),
  ]);
  const api = 'player/v1/';
  const taskTitle = '检查北街观察草图';
  const otherTitle = '另一位学生的私人待办';
  await student.request(api + 'domains/task.save', { title:taskTitle });
  await other.request(api + 'domains/task.save', { title:otherTitle });
  const { config, shadow } = await student.request(api + 'state');
  const markdown = await readFile(new URL('../shared/skills/shadow-daily-planning/SKILL.md', import.meta.url), 'utf8');
  await student.request(api + 'shadow/preferences', {
    revision:shadow.revision, patch:{ skills:[parseSkillFile(markdown, 'SKILL.md')] },
  });
  async function send(player, text, scopes, options = {}) {
    const start = mock.requests.length;
    const { turn } = await player.request(api + 'shadow/send', {
      text, scopes, conversationId:randomUUID(), after:0, mode:'model', providerRevision:config.providerRevision, ...options,
    });
    const requests = mock.requests.slice(start);
    return { turn, requests, calls:requests.flatMap(request => request.tool ? [request.tool] : []) };
  }
  const tools = request => (request.body.tools || []).map(entry => entry.function);
  const tasks = player => suite.db.prepare('SELECT title FROM active_tasks WHERE owner_id=? ORDER BY title').all(player.id).map(row => row.title);

  const brief = await send(student, workflowPrompt, []);
  assert.deepEqual(brief.calls, ['load_skill']);
  assert.deepEqual(brief.turn.attachments.usedSkills, [workflowSkill]);
  assert.match(brief.turn.answer, /20 分钟/);
  assert.doesNotMatch(brief.turn.answer, new RegExp(taskTitle));

  const plan = await send(student, workflowPrompt, ['agenda']);
  assert.deepEqual(plan.calls, ['load_skill', 'read_agenda']);
  assert.deepEqual(plan.turn.attachments.usedSkills, [workflowSkill]);
  assert.match(plan.turn.answer, new RegExp(taskTitle));
  assert.doesNotMatch(plan.turn.answer, new RegExp(otherTitle));
  assert.ok(plan.requests.some(request => request.body.messages.some(message =>
    message.role === 'tool' && JSON.parse(message.content).instructions === parseSkillFile(markdown, 'SKILL.md').prompt)));
  assert.deepEqual(tasks(student), [taskTitle]);

  const nonmatch = await send(student, '你可以做什么？', ['agenda']);
  assert.deepEqual(nonmatch.calls, []);
  assert.equal(nonmatch.turn.attachments.usedSkills, undefined);
  const optedOut = await send(student, '这轮不要使用任何技能，' + workflowPrompt, ['agenda']);
  assert.deepEqual(optedOut.calls, ['read_agenda']);
  assert.ok(optedOut.requests.every(request => tools(request).every(tool => tool.name !== 'load_skill')));
  assert.equal(optedOut.turn.attachments.usedSkills, undefined);
  assert.match(optedOut.turn.answer, new RegExp(taskTitle));
  const separated = await send(other, workflowPrompt, ['agenda']);
  assert.deepEqual(separated.calls, ['read_agenda']);
  assert.equal(separated.turn.attachments.usedSkills, undefined);
  assert.ok(separated.requests.every(request => !JSON.stringify(tools(request)).includes(workflowSkill)));
  assert.match(separated.turn.answer, new RegExp(otherTitle));
  assert.doesNotMatch(separated.turn.answer, new RegExp(taskTitle));

  const state = await student.request(api + 'state');
  const created = await send(student, workflowTask, [], {
    allowWrite:true, displayDay:state.personal.today, displayZone:state.player.timezone,
  });
  assert.deepEqual(created.calls, ['prepare_task']);
  assert.deepEqual(tools(created.requests[0]).map(tool => tool.name), ['prepare_task']);
  assert.equal(created.turn.attachments.task.title, '读完建筑史第三章');
  assert.equal(created.turn.attachments.proposal, undefined);
  assert.deepEqual(tasks(student), [taskTitle, '读完建筑史第三章']);
  assert.deepEqual(tasks(other), [otherTitle]);

  const focus = await send(student, workflowFocus, []);
  assert.equal(focus.requests.length, 0);
  assert.match(focus.turn.answer, /已开始「阅读」，专注 20 分钟/);
  const active = (await student.request(api + 'state')).focus.active;
  assert.equal(active.id, focus.turn.attachments.focus.id);
  assert.equal(active.endsAt - active.startedAt, 20 * 60000);
  assert.equal((await other.request(api + 'state')).focus.active, null);
});
