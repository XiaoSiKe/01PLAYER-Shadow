import { connectionSettings, settingsTitles } from './shadow-settings-nav';
import { profileVitals } from '../shared/profile-vitals';

export const nav = [
  ['interconnect', '互联'],
  ['today', '今天'],
  ['me', '我的'],
];

const publicPages = new Set([
  'today','inspiration','interconnect','me','chat','settings','subscription',
  'settings-appearance','settings-about','settings-support',
  'settings-skills','settings-skill-community','settings-skill-detail',
]);
export const requiresLogin = page => !publicPages.has(page);

const vitalNames = Object.fromEntries(Object.entries(profileVitals).map(([id, {label}]) => [id, label]));
const sectionNames = { ...Object.fromEntries(nav), ...vitalNames, focus:'专注闹钟', tasks:'日程待办', growth: '生活', interconnect: '零一互联', goals: '主线', settings: '设置', subscription:settingsTitles.subscription, 'settings-skills':settingsTitles['settings-skills'] };
export function pageTitle(page) {
  return sectionNames[page] || sections[page];
}

export const moduleGroups = [
  {
    title: '日常生活',
    items: [
      {
        id: 'health',
        icon: 'heart',
        label: '健康记录',
      },
      { id: 'ledger', icon: 'chest', label: '生活费账本' },
      { id: 'schedule', icon: 'calendar', label: '校园课表' },
      { id: 'reflection', icon: 'leaf', label: '每日思考' },
      { id: 'journal', icon: 'write', label: '私人日记' },
    ],
  },
  {
    title: '学习与成长',
    items: [
      {
        id: 'goals',
        icon: 'flag',
        label: '人生主线',
      },
      { id: 'books', icon: 'book', label: '书架与摘录' },
      { id: 'skills', icon: 'growth', label: '学习与复习' },
      { id: 'decisions', icon: 'branch', label: '决定手记' },
      { id: 'analysis', icon: 'chart', label: '回顾与分析' },
    ],
  },
  {
    title: '个人档案',
    items: [
      { id: 'knowledge', icon: 'book', label: '个人知识库' },
      { id: 'connections', icon: 'disk', label: '个人数据' },
    ],
  },
];

const modules = moduleGroups.flatMap(({ items }) => items);
export const sections = Object.fromEntries([
  ...nav,
  ...modules.map(({ id, label }) => [id, label]),
]);
export const parentOf = Object.fromEntries(modules.map(({ id }) => [id, 'growth']));
Object.assign(sections, vitalNames, { lamp: '作息与台灯', timeline: '私人时间线' });
Object.assign(parentOf, { lamp: 'growth', timeline: 'growth' });
for (const id of Object.keys(vitalNames)) parentOf[id] = 'me';
sections.badges = '成就图鉴';
parentOf.badges = 'today';
sections.running = '户外跑步';
parentOf.running = 'health';

Object.assign(sections, settingsTitles, { settings: '设置' });
parentOf.settings = 'me';
for (const id of Object.keys(settingsTitles)) parentOf[id] = 'settings';

sections.operations = '运营后台';
parentOf.operations = 'me';
sections.subscription = sectionNames.subscription;
for (const [id] of connectionSettings) if (id !== 'interconnect') parentOf[id] = 'me';
parentOf['settings-chat'] = 'settings-appearance';
parentOf['settings-skill-detail'] = 'settings-skills';
parentOf['settings-skill-community'] = 'settings-skills';
sections.me = '个人档案馆';
sections.growth = sectionNames.growth;
parentOf.growth = 'me';
sections.goals = sectionNames.goals;
sections.inspiration = '灵感';
parentOf.inspiration = 'today';
sections.chat = 'Shadow 对话';
parentOf.chat = 'today';
sections.overview = '今日概览';
parentOf.overview = 'today';
sections.focus = sectionNames.focus;
parentOf.focus = 'me';
sections.tasks = '日程待办';
parentOf.tasks = 'today';
export const taskViews = { timeline: '日程', pending: '待办' };
parentOf.schedule = 'tasks';
Object.assign(sections, {
  interconnect: '零一互联', 'interconnect-whoop': 'WHOOP',
  'interconnect-feishu': '飞书',
});
delete parentOf.interconnect;
for (const id of ['interconnect-whoop','interconnect-feishu']) parentOf[id] = 'interconnect';
