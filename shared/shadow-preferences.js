export const thinkingModes = { quick: '快速思考', deep: '深度思考' };

export const shadowDefaults = {
  thinking: 'quick',
  web: false,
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
};

export const builtinSkills = [
  { name: '今日安排', prompt: '今天先做什么？' },
  { name: '找笔记', prompt: '查找笔记：' },
  { name: '回看决定', prompt: '帮我回看最近的决定。' },
  { name: '毛选方法', method: 'practice', description: '用调查、主要矛盾和一次小实践拆解学习或工作难题。' },
  { name: '哲学决策', method: 'decision', description: '厘清价值冲突，用反例检验选择，写下改主意的条件。' },
  { name: '主动学习', method: 'learning', description: '先闭卷回忆，再针对错因练习，用一道新题检验迁移。' },
  { name: '主线复盘', method: 'review', description: '对照目标和实际产出，找出偏差，选定下一次行动。' },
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

export function skillInvocation(text, skills) {
  if (!text.startsWith('/')) return null;
  const skill = availableSkills(skills)
    .filter(s => text.startsWith('/' + s.name) && /^($|\s)/u.test(text.slice(s.name.length + 1)))
    .sort((a, b) => b.name.length - a.name.length)[0];
  return skill ? { skill, input: text.slice(skill.name.length + 1).trim() } : null;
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
  const match = /^(联网搜索|微软文档)[：:]\s*([\s\S]+)$/u.exec(text.trim());
  return (
    match && {
      service: match[1] === '联网搜索' ? 'web' : 'docsMcp',
      query: match[2].trim(),
    }
  );
}
