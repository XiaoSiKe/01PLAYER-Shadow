# 参与零一玩家 Shadow 开发

从 Shadow 独立工程根目录开始，使用 `.nvmrc` 指定的 Node。执行 `npm run setup`、`npm run dev`，打开终端输出的本机地址，使用自己的测试账号。[开发交接](开发交接.md)

| 想贡献什么 | 第一个可运行的例子 | 如何验收 |
| --- | --- | --- |
| 一个能给玩家建议的专业 Agent | [独立空间设计教练](deploy/空间设计教练接入.md) | 用合成反馈测试预览授权、丢回执重试、撤回和确认待办。通过对应的服务及浏览器测试后，再接实际服务 |
| 一个带来源的观测或资料 | [独立学习记录示例](examples/governance/study-session.mjs) | 运行 `npm run check:governance -- examples/governance/study-session.mjs`，再用自己的合成夹具运行同一套检查。[契约字段与适用范围](deploy/来源治理契约.md) |
| 一种灯具或网关 | [独立灯端与回执协议](deploy/台灯硬件联调与验收.md) | 先配对模拟灯，再验证重复送达、断线、撤权与手动接管；在交付中注明实物测过的能力 |
| 更新运行时或开源依赖 | [上游版本与社区维护](deploy/上游版本与社区维护.md) | 在独立副本验证准确版本，提交变更时附对应的模块、测试和真实环境覆盖范围 |

修改核心服务后在根目录执行 `npm test` 与 `npm run build`。网页或原生桥接有改动时，另执行 `npm run test:mobile`，并说明实体设备的验证情况。复现资料使用合成账号和数据。涉及个人资料的变更请说明谁能读取、如何撤回，以及撤回后保留哪些已确认记录。

源码在 [XiaoSiKe/01PLAYER-Shadow](https://github.com/XiaoSiKe/01PLAYER-Shadow) 维护，自有代码按 [MIT](LICENSE) 许可。品牌素材、城市数据与第三方组件各有独立使用条件，见[来源与授权](THIRD_PARTY_NOTICES.md)。
