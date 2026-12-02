import { settingsTitles } from './shadow-settings-nav';

export const nav = [
  ['today', '今天'],
  ['growth', '生活'],
  ['social', '广场'],
  ['me', '我的'],
];

const sectionNames = { ...Object.fromEntries(nav), interconnect: '零一互联', goals: '主线' };
const mobileNames = { ...sectionNames, 'interconnect-mcp': 'MCP 连接' };

export function mobilePageName(page) {
  return mobileNames[page] || sections[page];
}

export function mobileSection(page) {
  let id = page;
  while (parentOf[id] && !sectionNames[id] && parentOf[id] !== 'today') id = parentOf[id];
  return { title: mobilePageName(id), isLanding: page !== 'today' && Object.hasOwn(sectionNames, page) };
}

export const moduleGroups = [
  {
    title: '日常生活',
    items: [
      {
        id: 'health',
        icon: 'heart',
        label: '健康记录',
        hint: '查看状态依据、训练与生活记录',
      },
      { id: 'ledger', icon: 'chest', label: '生活费账本' },
      { id: 'lamp', icon: 'clock', label: '作息与台灯', hint: '安排今晚的收尾时间，预演台灯场景' },
      { id: 'schedule', icon: 'calendar', label: '校园课表' },
      { id: 'reflection', icon: 'leaf', label: '每日思考' },
      { id: 'journal', icon: 'write', label: '私人日记' },
      { id: 'garage', icon: 'bike', label: '我的车库' },
    ],
  },
  {
    title: '学习与成长',
    items: [
      {
        id: 'goals',
        icon: 'flag',
        label: '人生主线',
        hint: '查看主线与人生方向',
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
      {
        id: 'timeline',
        icon: 'clock',
        label: '私人时间线',
        hint: '按日期查看、核对和更正记录',
      },
      { id: 'wardrobe', icon: 'wardrobe', label: '我的衣橱' },
      { id: 'knowledge', icon: 'book', label: '个人知识库' },
      { id: 'connections', icon: 'disk', label: '数据连接' },
    ],
  },
];

const modules = moduleGroups.flatMap(({ items }) => items);
export const sections = Object.fromEntries([
  ...nav,
  ...modules.map(({ id, label }) => [id, label]),
]);
export const parentOf = Object.fromEntries(modules.map(({ id }) => [id, 'growth']));
sections.running = '户外跑步';
parentOf.running = 'health';

Object.assign(sections, settingsTitles, { settings: '设置' });
parentOf.settings = 'me';
for (const id of Object.keys(settingsTitles)) parentOf[id] = 'settings';

sections.operations = '运营后台';
parentOf.operations = 'me';
sections.me = '个人档案馆';
sections.growth = '个人数据库';
sections.goals = sectionNames.goals;
sections.chat = 'Shadow 对话';
parentOf.chat = 'today';
sections.overview = '今日概览';
parentOf.overview = 'today';
sections.tasks = '待办';
parentOf.tasks = 'today';
export const taskViews = { timeline: '时间线', today: '今天', pending: '待处理', completed: '已完成', search: '搜索', deleted: '回收站' };
export const socialChannels = { circle: '朋友圈', square: '玩家广场' };
Object.assign(sections, socialChannels, { friends: '好友' });
for (const id of [...Object.keys(socialChannels), 'friends']) parentOf[id] = 'social';

Object.assign(sections, {
  interconnect: '零一互联', 'interconnect-mcp': '自定义 MCP', 'interconnect-whoop': 'WHOOP',
  'interconnect-feishu': '飞书个人知识库',
});
parentOf.interconnect = 'today';
for (const id of ['interconnect-mcp','interconnect-whoop','interconnect-feishu']) parentOf[id] = 'interconnect';

sections['friend-invite'] = '好友邀请';
parentOf['friend-invite'] = 'social';
