<p align="center">
  <a href="https://club.01aiedu.com/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="public/brand/01player-white.svg">
      <img src="public/brand/01player.svg" width="280" alt="零一玩家 · 01PLAYER 横版 Logo">
    </picture>
  </a>
</p>

<h1 align="center">🎮 零一玩家 Shadow</h1>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/shadow-white.svg">
    <img src="public/brand/shadow.svg" width="360" alt="Shadow Logo">
  </picture>
</p>

<p align="center">一款如影随形的主角式 AI，从极致的个人主义出发，探索以你为中心的软硬件生态。</p>

<p align="center"><a href="#本地运行">运行</a> · <a href="#使用-shadow">使用</a> · <a href="#开发与接入">开发</a> · <a href="#部署与数据">部署与数据</a></p>

> [!IMPORTANT]
> 使用 Node.js **24.16.0**。本仓库可独立运行，个人实例和密钥保存在 `.local/`；换机时按完整实例备份和恢复。[接手已有工程](开发交接.md)

你的目标、选择和记录，是 Shadow 理解你的起点。你用语言记下想法、安排生活，Shadow 根据你允许读取的资料整理依据，并按你的明确指令创建计划或开始专注。计划、课表、健康、生活费与知识库围绕同一份个人档案积累，逐步连接软件、专业 Agent 和设备。

| 能力 | 当前可以做什么 |
| --- | --- |
| 日常行动 | 用语音或文字创建计划，在「今天」切换日程、待办和日报，点右上角日历按日期查看安排 |
| 个人档案 | 记录健康、跑步、生活费、阅读与生活；导入课表、笔记、PDF 和 DOCX，按本轮授权供 Shadow 查阅 |
| 软件协同 | 接入个人模型、Skills、MCP 与专业教练；授权读取飞书资料，核对后发送企微提醒 |
| 设备探索 | 以节律台灯为首个硬件模块，已验证模拟灯配对与定时调光，实物与真实外部服务仍需现场验收 |

## 本地运行

```sh
nvm use
npm run setup
npm run build
npm start
```

打开 [本机 Shadow](http://127.0.0.1:4186/player/)。首次启动创建本机实例，管理员凭据在数据目录的 `admin.local.json`。日常开发用 `npm run dev`；同网手机预览用 `npm start -- --lan`，地址以终端输出为准，端口可用 `PORT` 指定。

语音首次使用运行 `npm run setup:voice`。手机录音需要受信任的 HTTPS，代理部署时设置 `PLAYER_HTTPS=1`。校园合成示例用 `npm run preview:campus`，打开 [示例预览](http://127.0.0.1:4197/preview)。[换机与启动说明](开发交接.md) · [原生手机端](mobile/README.md)

构建后运行 `npm run preview:workflow`，可用合成账号和本机模拟模型体验选用技能、自动创建计划和启动专注。打开[虚拟工作流预览](http://127.0.0.1:4198/preview)，在「我的 → 我的连接 → 玩家技能」点右上角「＋」，进入「安装社区技能」添加「今日行动规划」，再回到首页输入「帮我安排一下今天」。

## 使用 Shadow

1. 在「我的 → 我的连接 → 模型接入」选择个人模型或站点默认模型。对话需要核实公开信息时，模型可自行调用网页检索并附上来源。开始专注、保存明确的计划等直接操作也可独立完成。
2. 在「对话设置」选择本轮允许查阅的资料。底部「互联」可接入应用和设备。点「今天」上方的「零一灵感」可查看五条推荐开场，也可按成长、效率、健康、财务筛选，点击后直接发送并开始工作。首页输入、灵感和页面录音默认继续当前会话；聊天记录搜索框右侧的图标可新建独立对话，也可选择旧记录继续。点录音后在面板点发送，或长按空输入框说话，松手发送、上滑取消。
3. 从「玩家技能」右上角的「＋」进入「安装社区技能」，按需添加或下载「今日行动规划」「专注阅读复盘」「每周行动回顾」，也可导入自己的 `SKILL.md`。例如，添加「今日行动规划」后，直接说「帮我安排一下今天」。Shadow 会按需调用已添加的技能，直接给出安排。
4. 试着说「看看明天的课表，找段时间画动线图，帮我拟一条计划」。核对依据、原文和具体日期后确认保存；后台委托接单后可关页，之后查回、更正或撤回。

在「今天 → 日报 → 日报设置」里，可以给早报、晚报改名，或新建自己的日报。最多可设 12 份，每份有独立的推送时间和提示词。同一时间可以收到多份，已读状态分别保存。

同一账号在手机与电脑共用记录，任务使用同一编号；误点完成可撤销，删除的计划可从回收站还原。资料外发与设备控制分别授权，本人陈述、设备观测和模型推断保留来源，支持更正与撤回。[计划规则](<设计/零一玩家 Shadow｜今日待办首版规格.md>) · [资料与权限](设计/数据库设计.md) · [语音输入](<设计/零一玩家 Shadow｜语音输入设计与识别选型.md>)

## 开发与接入

DSH 负责模型与工具循环，Shadow 管理玩家身份、资料授权、业务规则、SQLite 和操作回执。手工操作、模型工具与设备适配器共用业务域；模型和工具版本以锁文件为准。[总体架构](<设计/零一玩家 Shadow｜待办体验与薄客户端改造研究.md>) · [参与开发](CONTRIBUTING.md)

| 目录 | 用途 |
| --- | --- |
| `src/` | 网页界面，布局以[界面规范](设计/界面规范.md)为准 |
| `server/` · `shared/` | 服务端业务、数据库迁移与跨端规则 |
| `community/` | 账号与界面兼容副本，[来源与校验](community/SOURCE.json) |
| `mobile/` | 原生容器、定位与离线采集 |
| `设计/` · `deploy/` | 产品与硬件规格、接入和部署说明 |
| `scripts/` · `tests/` · `examples/` | 维护工具、回归测试与接入示例 |

[节律台灯](deploy/台灯硬件联调与验收.md) · [零一互联与 WHOOP](deploy/零一互联.md) · [飞书知识库](deploy/飞书知识库接入.md) · [飞书任务与企微](deploy/飞书任务与企微提醒.md) · [空间设计教练](deploy/空间设计教练接入.md) · [上游维护](deploy/上游版本与社区维护.md) · [来源治理](deploy/来源治理契约.md)

## 部署与数据

本仓库独立提供 Shadow 网页、账号、玩家 API 和监控后台。官网与内容运营后台由 [01PLAYER-website](https://github.com/XiaoSiKe/01PLAYER-website) 单独维护；构建与启动只依赖本工程。

同一实例由一个服务进程写入。默认数据目录为 `.local/personal/`，可用 `PLAYER_DATA_DIR` 指定；账号、报名库、玩家库和配套密钥须作为完整实例迁移。恢复到新的私有目录，验证后再启用。

```sh
npm run db:check
npm run backup
npm run restore -- /绝对路径/备份目录 /绝对路径/新的恢复目录
PLAYER_DATA_DIR=/绝对路径/新的恢复目录 npm start
```

PR 和 `main` 执行测试、构建与浏览器回归，`main` 全部通过后自动发布阿里云。备份默认位于数据目录同级的 `backups/`，应保存在网站公开目录之外。[生产部署与回滚](deploy/生产部署.md) · [运营后台](deploy/运营后台.md) · [Prometheus 与 Grafana](deploy/monitoring/README.md) · [模型上下文](deploy/模型上下文窗口.md)

## 验证

```sh
npm test
npm --prefix mobile test
npm run check:governance
npm run build
npm run test:mobile
```

浏览器回归使用本机 Chrome/Chromium，可用 `CHROME_PATH` 指定；安装 Playwright WebKit 后用 `PLAYER_WEBKIT=1` 复验。测试使用隔离账号与数据目录。实体手机、台灯样机和真实外部服务按对应环境单独验收。

## 许可

自有代码按 [MIT](LICENSE) 开源。品牌标识、GeoNames 数据与第三方依赖分别按有效授权使用，见[来源与授权](THIRD_PARTY_NOTICES.md)。
