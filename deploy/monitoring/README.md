# Shadow 独立监控

Prometheus 每 10 秒通过 Bearer 令牌抓取 Shadow 的 `/api/player/v1/ops/metrics`，保存 15 天时序数据并在独立容器评估规则。Grafana 使用已配置的 Prometheus 数据源。应用停止后，两个监控服务继续运行。这里使用官方的 Prometheus v3.16.0 和 Grafana OSS 13.3.2 镜像。[Prometheus 容器说明](https://prometheus.io/docs/prometheus/latest/installation/) · [Grafana 容器说明](https://grafana.com/docs/grafana/latest/setup-grafana/configure-docker/)

## 启动

先启动当前 Shadow 实例并确认其 HTTP 端口。在装有 Docker Engine / Docker Desktop 和 Docker Compose 的同一台主机上，从 Shadow 工程根目录 目录执行下列命令。若 Shadow 设置了 `PLAYER_DATA_DIR`，在相同环境下运行它们。

```sh
node scripts/ops-stack.mjs up
node scripts/ops-stack.mjs status
node scripts/ops-stack.mjs down
```

| 配置 | 默认值 | 用途 |
| --- | --- | --- |
| `PLAYER_DATA_DIR` | Shadow 实例的默认私人目录 | 每个实例有独立凭据、Compose 项目和命名卷 |
| `PLAYER_OPS_SCRAPE_URL` | 同机抓取 | 异机应用暴露的 HTTPS 指标地址 |
| `PLAYER_OPS_TARGET_PORT` | `PORT` 或 4186 | 此实例在宿主机监听的 HTTP 端口 |
| `PLAYER_OPS_PROM_PORT` | 19090 | 本机访问 Prometheus |
| `PLAYER_OPS_GRAFANA_PORT` | 13000 | 本机访问 Grafana |

首次启动会创建管理员账号 `admin` 的初始密码，保存在本实例的 `operations/grafana-admin-password`。指标令牌默认取自 `operations/metrics-token`。如果 Shadow 使用环境变量 `PLAYER_OPS_METRICS_TOKEN`，启动监控时应使用同一项设置。两个容器分别只挂载自身需要的配置和凭证。Grafana 初始密码只在新卷初始化时生效，之后在 Grafana 内修改的密码跟随该卷。

成功启动后，访问 [Grafana 运行看板](http://127.0.0.1:13000/d/shadow-health) 或 [Prometheus 告警](http://127.0.0.1:19090/alerts)。脚本把本机链接写入 `operations/external-monitor.json`，Shadow 运营页可据此显示告警和看板入口。在手机上访问服务时，回环链接指向手机自身。如果管理员已有独立的受保护访问入口，可以通过 `PLAYER_OPS_GRAFANA_URL` 指定该入口。

macOS/Windows 的 Docker Desktop 通过 `host.docker.internal` 抓宿主应用，两个容器端口只发布到 `127.0.0.1`。原生 Linux 采用 host 网络，并显式把两个服务的监听地址限制为 `127.0.0.1`，可抓取只在宿主回环上运行的 Shadow。

`down` 仅停止当前数据目录对应的项目，保留 Grafana 与 Prometheus 命名卷。下次 `up` 继续使用这些数据。不同 Shadow 实例同时运行监控时，为它们分别设置三个不冲突的端口。Docker 停止或宿主关机时，本机的独立监控也会停止。

## 从第二台机器监测

将同一份监控脚本和配置放在第二台机器，按该机环境安装 Node.js 与 Docker。应用服务器应通过 HTTPS 反向代理暴露 `/api/player/v1/ops/metrics`，证书须受 Prometheus 容器信任。应用端和监控端使用同一项 Bearer 令牌，由管理员通过受保护的配置或秘密存储配对。该 URL 仅接受 HTTPS 和指定路径，Prometheus 不跟随重定向。令牌通过独立文件送入容器。

在监控机上将 `PLAYER_DATA_DIR` 指向自己的私有监控目录，设置 `PLAYER_OPS_SCRAPE_URL=https://app.example.org/api/player/v1/ops/metrics`（把域名替换为应用入口），通过环境变量注入应用端的 `PLAYER_OPS_METRICS_TOKEN`，然后执行 `node scripts/ops-stack.mjs up`。在这台机器上不需要运行 Shadow 或复制玩家数据库。`status` 会显示当前抓取目标。以后重启沿用已保存的目标和令牌；切换到新地址时须重新提供对应令牌。将 `PLAYER_OPS_SCRAPE_URL` 显式设为空字符串，再运行 `up`，即可改回同机抓取。

Grafana 和 Prometheus 仍绑定监控机回环。管理员直接在监控机或通过自己的 SSH 隧道查看。要在应用内显示独立告警，请在应用机设置 `PLAYER_OPS_PROMETHEUS_URL` 为应用服务能访问的受保护 Prometheus 入口，`PLAYER_OPS_GRAFANA_URL` 为运营人员浏览器能访问的看板。在应用端用 `PLAYER_OPS_PROMETHEUS_INSTANCE` 指定这台应用在 Prometheus 中的 instance 标签。告警读取接口可选用 `PLAYER_OPS_PROMETHEUS_READ_TOKEN` 通过 HTTPS 认证。第二台机器写出的本机回环地址仅在它自己使用。应用服务器掉电时，从监控机查看 `ShadowServiceDown` 与抓取错误；应用恢复后再从 Shadow 内查看。

## 判读

- `up{job="shadow"}` 连续 30 秒为零时，Prometheus 报告 `ShadowServiceDown`。停服务、目标端口错误或抓取令牌不匹配都可能导致抓取失败。在 Prometheus 的 Targets 页面可查看原因。
- SQLite 只读查询和周期性 `quick_check` 分别判断。读取成功时，快检仍可能发现损坏。快检失败需要进一步核对数据和备份。[SQLite 的检查范围](https://sqlite.org/pragma.html#pragma_quick_check)
- 最近一次采样超过 5 分钟、磁盘可用比例低于 10%、缺少可辨认的同实例备份或备份超过 24 小时均有对应告警。备份时间描述本地文件和清单，恢复验证继续使用既有恢复命令。
- 请求分组以 `scope` 和 `outcome` 为维度。P95、请求速率与 5xx 阈值取最近 5 分钟的数据，低流量或刚启动时可能没有足够样本。完成过上游扫描后会出现扫描错误数及时间。
- 所有规则带 `suite="01player"`。告警可在 Prometheus 和 Shadow 运营页查看；向企业微信、邮件等外部目的地发送通知需要另行配置 Alertmanager 通知路由。

看板及数据源由项目文件配置。修改后重新执行 `up`。配置内容变更后，`up` 会重建受影响的容器并保留数据卷。[Prometheus 规则说明](https://prometheus.io/docs/prometheus/latest/configuration/alerting_rules/) · [Grafana 配置式交付](https://grafana.com/docs/grafana/latest/administration/provisioning/)

### 验证配置

在系统目录使用 Node 24.16 运行 `node --test tests/ops-stack-config.test.mjs`，可验证 HTTPS 地址约束和令牌配对。官方规则测试可独立运行。

```sh
docker run --rm --entrypoint=/bin/promtool --mount "type=bind,src=$PWD/deploy/monitoring,dst=/rules,readonly" -w /rules prom/prometheus:v3.16.0 test rules alerts.test.yml
```

2026-11-30 在 macOS Docker Desktop 用独立的目录、端口和官方镜像实测：Grafana 的预置数据源从真实 Shadow 查到 SQLite 读探针、快检和磁盘指标，载入 14 个面板和 8 条规则。两次停掉 Shadow 后分别约 36 秒和 53 秒出现 `ShadowServiceDown`，重启后均解除。停止监控栈后验证两个数据卷仍保留。异机 HTTPS 路径已做配置回归，实际部署需在目标两台机器复验 TLS、路由与目标断电。
