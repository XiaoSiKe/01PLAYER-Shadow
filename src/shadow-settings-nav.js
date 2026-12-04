export const settingsGroups = [
  ['连接', [
    ['subscription', '订阅', 'award', '会员方案、到期时间与价格'],
    ['providers', '模型接入', 'settings', '模型与 API 接入、API Key、提供方、连接检查与默认模型'],
    ['interconnect', '零一互联', 'branch', '应用、设备、外部服务与自定义 MCP 连接'],
    ['settings-skills', '玩家技能', 'flag', '零一技能 Skill、快捷指令、社区技能与 SKILL.md 导入'],
  ]],
  ['通用', [
    ['settings-appearance', '外观', 'gear', '深浅主题与左手、右手操作偏好'],
    ['settings-notices', '接收通知', 'today', '首页通知与提醒偏好'],
    ['settings-services', '后台服务', 'disk', '后台委托、空间设计教练与服务配置'],
  ]],
  ['系统', [
    ['settings-about', '关于 Shadow', 'info', '产品与版本'],
    ['settings-support', '联系零一', 'mail', '联系支持、使用帮助与问题反馈'],
  ]],
];

export const serviceSettings = [
  ['settings-agent', 'Agent 与记忆', 'me', '回答偏好、个人记忆与历史对话'],
  ['settings-context', '上下文与压缩', 'clock', '历史预算、摘录与压缩阈值'],
  ['settings-mcp', 'MCP', 'disk', '远程工具、连接检查与微软文档检索'],
  ['settings-parser', '文档解析器', 'book', 'PDF、Word、文本与个人知识库'],
];
export const chatSetting = ['settings-chat', '聊天', 'write', '发送快捷键与输入方式'];
export const settingsTitles = {
  ...Object.fromEntries([...settingsGroups.flatMap(([, rows]) => rows), ...serviceSettings, chatSetting]
    .map(([id, label]) => [id, label])),
  'settings-account':'账号', 'settings-invite':'邀请玩家',
  'settings-skill-detail':'技能详情', 'settings-skill-community':'社区技能',
};
