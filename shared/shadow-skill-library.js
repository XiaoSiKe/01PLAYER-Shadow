export const recommendedSkills = [
  { id: 'shadow-daily-planning', name: '今日行动规划', brief:'排出今天的行动顺序', description: '结合课表、计划和可用时间，排出今天的行动顺序。' },
  { id: 'shadow-reading-review', name: '专注阅读复盘', brief:'梳理阅读收获和疑问', description: '把一场专注阅读整理成可复述的理解、待核对的问题和下一步。' },
  { id: 'shadow-weekly-review', name: '每周行动回顾', brief:'回顾本周，安排下周', description: '结合已完成的行动与主线进展，归纳本周结果和下周安排。' },
];

export const skillDescriptionLimit = 300;

function frontmatterDescription(header) {
  const field = header?.match(/^description:[ \t]*(.*)((?:\n[ \t]+[^\n]*)*)/m);
  if (!field) return '';
  const [, first, continuation] = field;
  const scalar = /^[|>](?:[+-]\d?|\d[+-]?)?\s*$/u.test(first) ? continuation : first + continuation;
  const value = scalar.trim();
  const text = value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1).replace(/\\"/g, '"') :
    value.startsWith("'") && value.endsWith("'") ? value.slice(1, -1).replaceAll("''", "'") : value;
  return text.replace(/\s+/gu, ' ').slice(0, skillDescriptionLimit).toWellFormed();
}

export function parseSkillFile(markdown, fileName) {
  const data = markdown.replace(/\r\n?/g, '\n').trim();
  const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(data);
  if (!header && /^---\n(?:name|description):/.test(data)) throw Error('技能文件顶部的说明缺少结束分隔线。');
  const prompt = data.slice(header?.[0].length || 0).trim();
  const id = header?.[1].match(/^name:[ \t]*(\S.*)$/m)?.[1].trim().replace(/^["']|["']$/g, '');
  const recommended = recommendedSkills.find(skill => skill.id === id);
  const name = (recommended?.name || id || prompt.match(/^#[ \t]+(.+)$/m)?.[1] ||
    fileName.replace(/\.(?:md|markdown)$/i, '')).trim();
  if (!prompt || !name || prompt.length > 2400 || name.length > 48) {
    throw Error('请提供 1 至 2400 字的技能指令和不超过 48 字的名称。');
  }
  const description = frontmatterDescription(header?.[1]);
  return { name, prompt, ...(recommended && { originalName:recommended.id }), ...(description && { description }) };
}
