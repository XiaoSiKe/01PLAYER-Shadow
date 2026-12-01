import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, ensurePlayer } from '../server/db.mjs';
import { projectHistory, replayShadowHistory } from '../server/shadow-history.mjs';
import { Session, SessionId } from '@deepseek-ai/dsh-session';
import {
  saveShadowPreferences,
  shadowPreferences,
} from '../server/shadow-preferences.mjs';
import {
  availableSkills,
  skillInvocation,
  externalCommand,
  shadowDefaults,
  skillPrompt,
} from '../shared/shadow-preferences.js';

test('设置按账号隔离，陈旧版本拒绝覆盖，非法服务及重复技能拒绝写入', (t) => {
  const db = openStore(':memory:');
  t.after(() => db.close());
  for (const owner of ['a', 'b']) ensurePlayer(db, owner);
  const update = (revision, patch) =>
    saveShadowPreferences(db, 'a', { revision, patch });
  update(0, {
    thinking: 'deep',
    memoryEnabled: true,
    memory: '采访在周五',
    skills: [{ name: '准备', prompt: '新建待办：{{输入}}' }],
  });
  assert.throws(() => update(0, { memory: '' }), { status: 409 });
  assert.throws(() => update(1, { thinking: 'unknown' }), { status: 400 });
  assert.equal(shadowPreferences(db, 'a').thinking, 'deep');
  assert.equal(shadowPreferences(db, 'b').thinking, 'quick');
  assert.throws(
    () =>
      update(1, {
        mcpServers: [
          { name: '资料', url: 'https://admin:password@example.test/' },
        ],
      }),
    { status: 400 },
  );
  assert.throws(
    () => update(1, { skills: [{ name: '找笔记', prompt: '1' }] }),
    { status: 400 },
  );
  assert.equal(shadowPreferences(db, 'a').revision, 1);
  assert.equal(shadowPreferences(db, 'b').memory, '');
  assert.equal(
    skillPrompt('/准备 采购$&', shadowPreferences(db, 'a').skills),
    '新建待办：采购$&',
  );
  assert.equal(skillPrompt('/找笔记 访谈', []), '查找笔记：访谈');
  assert.equal(externalCommand('记下这段：联网搜索：私人信息'), null);
  assert.deepEqual(externalCommand('微软文档：OneNote'), {
    service: 'docsMcp',
    query: 'OneNote',
  });
});

test('压缩只影响投递的历史，保留近期原文且受字符预算限制', () => {
  const turns = Array.from({ length: 25 }, (_, i) => ({
    prompt: '问题' + i + '甲'.repeat(170),
    answer: '回答' + i + '乙'.repeat(330),
  }));
  const original = structuredClone(turns);
  for (const threshold of [50, 75, 90]) {
    for (const compression of [true, false]) {
      const history = projectHistory(turns, {
        ...shadowDefaults,
        contextChars: 4000,
        threshold,
        compression,
      });
      assert.ok(history.reduce((sum, m) => sum + m.content.length, 0) <= 4000);
      assert.equal(history[0].content.includes('早期对话摘录'), compression);
      assert.equal(history.at(-1).content, turns.at(-1).answer);
    }
  }
  const history = projectHistory(turns, shadowDefaults);
  const session = Session.create(SessionId('test-shadow-replay'));
  replayShadowHistory(session, history);
  const messages = session.deriveMessages().map(({ role, content }) => ({role, content: content[0].text}));
  assert.deepEqual(messages, history);
  assert.deepEqual(original, turns);
});


test('原账号的同名自定义技能继续可调用和编辑，内置技能保留独立命令', t => {
  const db = openStore(':memory:');
  t.after(() => db.close());
  ensurePlayer(db, 'a');
  const skills = [{ name: '毛选方法', prompt: '原指令：{{输入}}' }];
  db.prepare('INSERT INTO shadow_preferences VALUES(?,?,?)').run('a', 2, JSON.stringify({ skills }));
  const update = { revision: 2, patch: { skills: [...skills, { name: '新方法', prompt: '后续可编辑' }] } };
  saveShadowPreferences(db, 'a', update);
  const saved = shadowPreferences(db, 'a').skills;
  assert.equal(skillPrompt('/毛选方法 题目', saved), '原指令：题目');
  const method = availableSkills(saved).find(s => s.method === 'practice');
  assert.equal(method.name, '内置·毛选方法');
  assert.deepEqual(skillInvocation('/' + method.name + '\n题目', saved), { skill: method, input: '题目' });
  assert.equal(skillInvocation('/主线复盘会', saved), null);
});
