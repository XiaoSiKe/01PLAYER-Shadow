export const connectionSettings = [
  ['subscription', '零一订阅', 'award', '会员方案与价格'],
  ['providers', '模型接入', 'settings', '模型与 API 接入、API Key、提供方、连接检查与默认模型'],
  ['interconnect', '零一互联', 'branch', '应用、设备、外部服务与自定义 MCP 连接'],
  ['settings-skills', '玩家技能', 'flag', '零一技能 Skill、快捷指令、社区技能与 SKILL.md 导入'],
];

export const settingsGroups = [
  ['通用', [
    ['settings-appearance', '应用外观', 'gear', '深浅主题与左手、右手操作偏好'],
    ['notifications', '接收通知', 'today', '允许 Shadow 发送系统通知。'],
    ['background', '后台服务', 'disk', '保持后台连接，自动更新日报。'],
    ['settings-agent', 'Agent 与记忆', 'me', '回答偏好、个人记忆与历史对话'],
    ['settings-context', '上下文与压缩', 'clock', '历史预算、摘录与压缩阈值'],
    ['settings-mcp', 'MCP', 'disk', '远程工具、连接检查与微软文档检索'],
  ]],
  ['系统', [
    ['settings-about', '关于 Shadow', 'info', '产品与版本'],
    ['settings-support', '联系零一', 'mail', '联系支持、使用帮助与问题反馈'],
  ]],
];

export const chatSetting = ['settings-chat', '聊天', 'write', '发送快捷键与输入方式'];
export const settingsTitles = {
  ...Object.fromEntries([...connectionSettings, ...settingsGroups.flatMap(([, rows]) => rows), chatSetting]
    .filter(([id]) => !['notifications','background'].includes(id)).map(([id, label]) => [id, label])),
  'settings-notices':'首页提醒偏好',
  'settings-account':'玩家账号', 'settings-invite':'邀请玩家',
  'settings-skill-detail':'技能详情', 'settings-skill-community':'社区技能',
};
