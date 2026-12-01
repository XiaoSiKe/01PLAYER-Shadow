import { addMcpEndpoints } from '../shared/mcp-config.js';
import { problem } from './domain-common.mjs';
import { shadowDefaults, builtinSkills, thinkingModes } from '../shared/shadow-preferences.js';

export function shadowPreferences(db, owner) {
  const row = db
    .prepare(
      'SELECT revision,settings FROM shadow_preferences WHERE owner_id=?',
    )
    .get(owner);
  return {
    ...shadowDefaults,
    ...(row && JSON.parse(row.settings)),
    revision: row?.revision ?? 0,
  };
}

function cleanText(value, limit) {
  if (typeof value !== 'string' || value.length > limit)
    problem(400, '文本格式或长度无效。');
  return value.trim();
}
function cleanSkills(value, previous) {
  if (!Array.isArray(value) || value.length > 16)
    problem(400, '最多保存 16 个自定义技能。');
  const names = new Set();
  const reserved = new Set(builtinSkills.map(s => s.name.toLowerCase()));
  for (const skill of previous) reserved.delete(skill.name.toLowerCase());
  return value.map((row) => {
    const name = cleanText(row?.name, 48),
      prompt = cleanText(row?.prompt, 2400);
    if (!name || !prompt || names.has(name.toLowerCase()) || reserved.has(name.toLowerCase()))
      problem(400, '请填写不重复的技能名及指令。');
    names.add(name.toLowerCase());
    return { name, prompt };
  });
}
export function saveShadowPreferences(db, owner, body) {
  const { revision, ...current } = shadowPreferences(db, owner);
  if (body.revision !== revision)
    problem(409, '设置已在另一台设备更新，请重新载入。');
  const patch = body.patch;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch))
    problem(400, '设置格式无效。');
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(shadowDefaults, key)) problem(400, '未知设置项。');
    if (typeof shadowDefaults[key] === 'boolean' && typeof value === 'boolean')
      current[key] = value;
    else if (key === 'memory' || key === 'agent')
      current[key] = cleanText(value, key === 'memory' ? 2400 : 1000);
    else if (key === 'mcpServers') {
      try { current.mcpServers = addMcpEndpoints([], value); }
      catch (error) { problem(400, error.message); }
    } else if (key === 'skills') current.skills = cleanSkills(value, current.skills);
    else if (key === 'thinking' && typeof value === 'string' && Object.hasOwn(thinkingModes, value))
      current.thinking = value;
    else if (key === 'threshold' && [50, 75, 90].includes(value))
      current.threshold = value;
    else if (key === 'contextChars' && [4000, 12000, 24000].includes(value))
      current.contextChars = value;
    else if (key === 'sendKey' && ['enter', 'modifier'].includes(value))
      current.sendKey = value;
    else problem(400, '设置值无效。');
  }
  db.prepare(
    `INSERT INTO shadow_preferences VALUES(?,?,?) ON CONFLICT(owner_id)
    DO UPDATE SET revision=excluded.revision,settings=excluded.settings`,
  ).run(owner, revision + 1, JSON.stringify(current));
  return { revision: revision + 1 };
}
