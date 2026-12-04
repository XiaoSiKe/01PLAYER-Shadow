import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, ensurePlayer } from '../server/db.mjs';
import { projectHistory, replayShadowHistory } from '../server/shadow-history.mjs';
import { loadSkillTool } from '../server/shadow-skills.mjs';
import { Session, SessionId } from '@deepseek-ai/dsh-session';
import { parseSkillFile, skillDescriptionLimit } from '../shared/shadow-skill-library.js';
import {
  saveShadowPreferences,
  shadowPreferences,
} from '../server/shadow-preferences.mjs';
import {
  availableSkills,
  librarySkills,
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
    memoryEnabled: true,
    memory: '采访在周五',
    skills: [{ name: '准备', prompt: '新建待办：{{输入}}' }],
  });
  assert.throws(() => update(0, { memory: '' }), { status: 409 });
  assert.throws(() => update(1, { unrecognized: true }), { status: 400 });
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

test('停用的技能同时退出自动匹配和斜杠调用', () => {
  const skills = [{name:'整理阅读',prompt:'将读书笔记整理为问题。'}];
  const disabled = ['custom:整理阅读'];
  const tool = loadSkillTool({installed:skills,disabled,text:'整理我的阅读笔记'});
  assert.ok(!tool.parameters.properties.name.enum.includes('整理阅读'));
  assert.ok(skillInvocation('/整理阅读',skills,disabled).disabled);
  assert.ok(loadSkillTool({installed:skills,text:'整理阅读'}).parameters.properties.name.enum.includes('整理阅读'));
  const allDisabled = librarySkills(skills).map(item=>item.id);
  assert.equal(loadSkillTool({installed:skills,disabled:allDisabled,text:'整理阅读'}),null);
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

test('导入和编辑技能时保留可选用途，旧格式可继续保存', t => {
  const db = openStore(':memory:');
  t.after(() => db.close());
  ensurePlayer(db, 'a');
  const imported = parseSkillFile('---\nname: desk-01\ndescription: "整理课堂笔记，提取待核对的问题。"\n---\n把新材料分组。', 'SKILL.md');
  assert.deepEqual(imported, { name: 'desk-01', prompt: '把新材料分组。', description: '整理课堂笔记，提取待核对的问题。' });
  const update = (revision, skills) => saveShadowPreferences(db, 'a', { revision, patch: { skills } });
  update(0, [{...imported, originalName:'desk-01'}]);
  update(1, [{ name: imported.name, prompt: '把修改后的材料分组。' }]);
  assert.equal(shadowPreferences(db, 'a').skills[0].description, imported.description);
  assert.equal(shadowPreferences(db, 'a').skills[0].originalName, 'desk-01');
  assert.throws(() => update(2, [{ ...imported, description: '长'.repeat(skillDescriptionLimit + 1) }]), { status: 400 });
  update(2, [{ ...imported, description: '' }]);
  assert.equal(shadowPreferences(db, 'a').skills[0].description, undefined);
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
