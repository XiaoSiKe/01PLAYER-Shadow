export const settingsGroups = [
  ['界面', [
    ['settings-appearance', '外观与操作', 'gear', '深浅主题与左手、右手操作偏好'],
    ['settings-notices', '首页通知', 'today', '选择首页提醒优先关注的模块'],
  ]],
  ['社交', [
    ['settings-social', '社交与隐私', 'friends', '学校、专业、广场好友申请与内容审核'],
  ]],
  [
    '模型',
    [
      [
        'providers',
        '模型与 API 接入',
        'settings',
        '个人 AI、API Key、提供方、连接检查与默认模型',
      ],
    ],
  ],
  [
    '能力',
    [
      ['settings-web', '联网搜索', 'search', 'Exa 网页检索与来源链接'],
      ['settings-mcp', 'MCP', 'disk', '远程工具、连接检查与微软文档检索'],
      ['settings-skills', 'Skills', 'flag', '技能、快捷指令与 SKILL.md 导入'],
      ['settings-agent', 'Agent 与记忆', 'me', '回答偏好、个人记忆与历史对话'],
      ['settings-parser', '文档解析器', 'book', 'PDF、Word、文本与个人知识库'],
    ],
  ],
  [
    '聊天',
    [
      ['settings-chat', '聊天', 'write', '发送快捷键与输入方式'],
      ['settings-context', '上下文与压缩', 'clock', '历史预算、摘录与压缩阈值'],
    ],
  ],
];
export const settingsTitles = Object.fromEntries(
  settingsGroups.flatMap(([, rows]) => rows.map(([id, label]) => [id, label])),
);
