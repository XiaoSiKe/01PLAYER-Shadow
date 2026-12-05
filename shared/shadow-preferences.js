export const shadowDefaults = {
  docsMcp: false,
  mcpServers: [],
  history: true,
  memoryEnabled: false,
  memory: '',
  agent: '',
  sendKey: 'modifier',
  compression: true,
  threshold: 75,
  contextChars: 12000,
  skills: [],
  disabledSkills: [],
};

export const builtinSkills = [
  { name: '今日安排', originalName:'read_agenda', brief:'选出今天先做的事', description: '看看今天有哪些计划，选出先做的一件事。', prompt: '今天先做什么？' },
  { name: '找笔记', originalName:'search_notes', brief:'按关键词找回笔记', description: '用关键词从自己的笔记中找回相关记录。', prompt: '查找笔记：' },
  { name: '回看决定', originalName:'find_decisions', brief:'回看决定与理由', description: '重读最近的决定，回顾当时的理由和后续结果。', prompt: '帮我回看最近的决定。' },
  { name: '毛选方法', method: 'practice', brief:'用小实践检验判断', description: '用调查、主要矛盾和一次小实践拆解学习或工作难题。' },
  { name: '哲学决策', method: 'decision', brief:'厘清选择中的取舍', description: '厘清价值冲突，用反例检验选择，写下改主意的条件。' },
  { name: '主动学习', method: 'learning', brief:'从错题出发练习迁移', description: '先闭卷回忆，再针对错因练习，用一道新题检验迁移。' },
  { name: '主线复盘', method: 'review', brief:'复盘进展，定下一步', description: '对照目标和实际产出，找出偏差，选定下一次行动。' },
];

// Keep a player's older slash command if a later release adds a method with the same name.
export function availableSkills(custom = []) {
  const names = new Set(custom.map(s => s.name.toLowerCase()));
  const builtins = builtinSkills.map(skill => {
    let name = skill.name;
    while (names.has(name.toLowerCase())) name = '内置·' + name;
    names.add(name.toLowerCase());
    return name === skill.name ? skill : { ...skill, name };
  });
  return [...builtins, ...custom];
}

export function librarySkills(custom = [], disabled = []) {
  return availableSkills(custom).map((skill, index) => {
    const builtin = index < builtinSkills.length;
    const id = builtin ? 'builtin:' + builtinSkills[index].name : 'custom:' + skill.name;
    return { ...skill, id, builtin, enabled:!disabled.includes(id) };
  });
}

export function skillInvocation(text, skills, disabled = []) {
  if (!text.startsWith('/')) return null;
  const skill = availableSkills(skills)
    .filter(s => text.startsWith('/' + s.name) && /^($|\s)/u.test(text.slice(s.name.length + 1)))
    .sort((a, b) => b.name.length - a.name.length)[0];
  if (!skill) return null;
  const unavailable = disabled.length && librarySkills(skills, disabled).some(row => row.name === skill.name && !row.enabled);
  return { skill, input: text.slice(skill.name.length + 1).trim(), ...(unavailable && {disabled:true}) };
}

export function expandSkill({ skill, input }) {
  if (!skill.prompt) return null;
  return skill.prompt.includes('{{输入}}')
    ? skill.prompt.replaceAll('{{输入}}', () => input)
    : skill.prompt.endsWith('：')
      ? skill.prompt + input
      : [skill.prompt, input].filter(Boolean).join('\n');
}

export function skillPrompt(text, skills) {
  const invocation = skillInvocation(text, skills);
  return invocation && expandSkill(invocation);
}

export function externalCommand(text) {
  const match = /^微软文档[：:]\s*([\s\S]+)$/u.exec(text.trim());
  return match && { service: 'docsMcp', query: match[1].trim() };
}
