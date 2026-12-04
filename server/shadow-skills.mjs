import { readFileSync } from 'node:fs';
import { librarySkills } from '../shared/shadow-preferences.js';
import { parseSkillFile, recommendedSkills } from '../shared/shadow-skill-library.js';
import { shadowJsonTool } from './shadow-tool-definition.mjs';

const methods = {
  practice: {
    question: '最近哪一次尝试没有达到预期？你原本想得到什么，实际看到了什么？',
    steps: [
      '调查。选最近一次具体经历，写下可观察的事实、自己的解释和缺少的证据。找一个可以当面询问的人，或一份可以核对的原始记录。',
      '找主要矛盾。列出两组互相牵制的条件。假设先缓解其中一组，哪一组最能改变当前结果？说出理由，以及什么反例会推翻这个判断。',
      '用实践检验。选一个低成本、可撤回的小改动，其他条件尽量保持一致。先写下预期、观察指标和回看时点，再根据结果决定保留还是调整。',
    ],
    guidance: '围绕个人学习和工作，用上述方法提出可以检验的暂定判断。事实不足就列待调查项。这里是对调查研究、矛盾分析和实践检验的应用，不要编造毛泽东原话、篇名或页码。',
  },
  decision: {
    question: '你在什么选项之间犹豫？各自最让你舍不得的是什么？',
    steps: [
      '界定取舍。把选择写成一句话，列出可行选项，可包括暂缓。指出期限、硬性约束，以及你最想保住的两种价值。',
      '替另一边辩护。分别写出每个选项最强的理由和代价。找一个反例检验你最依赖的前提，区分事实判断和个人偏好。',
      '决定如何验证。说明在什么条件下倾向哪个选项。若决定可逆，先做最小试验；若影响难以撤回，先补最能改变判断的证据。约定重看决定的条件。',
    ],
    guidance: '把同一组标准用于各选项，用玩家表达过的偏好解释取舍，不替玩家虚构价值排序。',
  },
  learning: {
    question: '你想掌握哪个知识点？合上资料时，你能用自己的话解释到哪一步？',
    steps: [
      '先回忆。合上资料，回答一个能检验理解的小问题，或独立完成一道短题。把卡住的位置圈出来，再核对原文或例题。',
      '定位错因。辨别是没记住事实、混淆相近概念，还是不会选用步骤。针对这一处补一个对比例子，然后让自己再解释一遍。',
      '迁移与复习。换一个表面不同、考点相同的情境再次作答。写下判断正确的标准，隔一天闭卷重试；若仍卡在同一处，再回到对应的例子。',
    ],
    guidance: '有主题时直接出一道具体诊断题，等待玩家先作答；已有作答时指出一个明确错因，给一条提示和一道迁移题。标准答案留到作答或主动索要后再给。',
  },
  review: {
    question: '这次原计划交付什么，实际留下了什么可以检查的成果？',
    steps: [
      '对照产出。并排写下原目标、验收标准和实际交付物。用一项可检查的证据描述差距。时间花在哪里，和完成了什么，分别记录。',
      '还原偏差。定位首次偏离预期的环节，列出一个可控因素和一个外部条件。用一次已发生的具体事件检查解释是否成立。',
      '安排下一轮。只改一个可控因素，把下一步写成动作、完成标准和回看时间。决定下次看到什么结果时继续、调整或停止。',
    ],
    guidance: '优先用玩家给出的产出或本轮获准的相关主线资料，区分事实和推测。以一项建议收尾。',
  },
};

const recommendations = new Map(recommendedSkills.map(skill => [skill.name, { ...skill }]));

export function methodInstructions(skill) {
  const { steps, guidance, question } = methods[skill.method];
  return [skill.name, ...steps, guidance,
    '请把方法应用到玩家的具体情况，用本轮已有信息先做能做的部分。缺少题目时从这个问题开始：' + question,
  ].join('\n');
}

function skillDescription(skill) {
  if (skill.description) return skill.description;
  const recommended = recommendations.get(skill.name);
  if (recommended) {
    if (!recommended.prompt) {
      const markdown = readFileSync(new URL('../shared/skills/' + recommended.id + '/SKILL.md', import.meta.url), 'utf8');
      recommended.prompt = parseSkillFile(markdown, 'SKILL.md').prompt;
    }
    if (recommended.prompt === skill.prompt) return recommended.description;
  }
  return skill.prompt?.match(/^#[ \t]+([^\r\n]{1,80})[ \t]*(?:\r?\n|$)/u)?.[1];
}

const skillOptOut = /(?:^|[，,。；;\n])\s*(?:本轮|这轮|这次)?\s*(?:请\s*)?(?:不要|别|不用|不必|不需要)\s*(?:自动\s*)?(?:使用|调用|加载|应用|套用|用)?\s*(?:任何|任何一个|自定义|已安装的)?\s*(?:技能|skills?)(?=$|[，,。！？.!?；;\s])/iu;

export function loadSkillTool({ installed, disabled = [], text, check, record }) {
  if (skillOptOut.test(text)) return null;
  const catalog = librarySkills(installed, disabled).filter(skill => skill.enabled && (skill.method || !skill.builtin));
  if (!catalog.length) return null;
  const byName = new Map(catalog.map(skill => [skill.name, skill]));
  const descriptions = catalog.map(skill => ({ name: skill.name, installed: !skill.method, description: skillDescription(skill) }));
  return shadowJsonTool('load_skill',
    '当前问题符合某个技能的用途时，用准确名称加载指令。优先匹配玩家已添加的技能，普通问题可以直接回答。可用技能：' + JSON.stringify(descriptions),
    { type: 'object', properties: { name: { type: 'string', enum: [...byName.keys()] } },
      required: ['name'], additionalProperties: false },
    ({ name }) => {
      check();
      const skill = byName.get(name);
      const instructions = skill.method ? methodInstructions(skill) : skill.prompt.replaceAll('{{输入}}', () => text);
      record(name);
      return { name, instructions };
    },
  );
}
