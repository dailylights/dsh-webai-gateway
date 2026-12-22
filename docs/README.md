# 文档导航（docs/）

本目录同时面向**使用者**与**维护者**。按角色选择阅读顺序；标注「历史/调研」的文档保留背景与证据，具体行为以当前版本代码与规范文档为准。

## 我是使用者

| 顺序 | 文档 | 内容 |
|---|---|---|
| 1 | [../README.md](../README.md) · [English](../README.en.md) | 这是什么、需要什么、三条命令安装（Desktop/web/dsh-go）、四步使用、常见错误表 |
| 2 | [OVERVIEW.md](OVERVIEW.md) | 全功能与机制总览（路由/防封/协议/面板/状态/端点） |
| 3 | [DEPLOYMENT.md](DEPLOYMENT.md) | Desktop / dsh web / GitHub / 远程主机部署，完整错误表，端口与环境变量 |
| 4 | [MOBILE.md](MOBILE.md) | 手机与 dsh-go 适配、安全边界、验收清单 |
| 5 | [SIDEBAR.md](SIDEBAR.md) | 侧边栏常驻入口实现与手动验证步骤 |
| 6 | [ANTI-BAN.md](ANTI-BAN.md) | 防封六类信号、熔断三态、全部参数与不采用清单 |
| 7 | [TELEMETRY.md](TELEMETRY.md) | 匿名错误日志定时回传、脱敏边界、检查更新与双渠道同步约定 |
| — | [../SECURITY.md](../SECURITY.md) · [../CHANGELOG.md](../CHANGELOG.md) | 风险/披露渠道 · 版本变化 |

## 我是开发者 / 维护者

| 顺序 | 文档 | 内容 |
|---|---|---|
| 1 | [../AGENTS.md](../AGENTS.md) · [../CONTRIBUTING.md](../CONTRIBUTING.md) | AI 协作者快速指南、环境、代码地图、硬约束、常见改动步骤、编码/测试/PR 规范、发布 |
| 2 | [ARCHITECTURE.md](ARCHITECTURE.md) | 进程模型、模块分层、请求生命周期、路由/防封状态机、状态文件、DSH 集成 |
| 3 | [DEVELOPMENT.md](DEVELOPMENT.md) | 本地运行引擎、调试环境变量、真实 DSH web + 无头浏览器验证、测试写法、历史踩坑 |
| 4 | [ADDING-A-PROVIDER.md](ADDING-A-PROVIDER.md) | Provider 契约与 8 步接入新渠道 / 加模型（含必须同步的硬编码位置 grep 清单） |
| 5 | [API.md](API.md) | OpenAI/Anthropic/Responses/Images、admin、面板接口、响应头、错误码、示例 |
| 6 | [CONFIGURATION.md](CONFIGURATION.md) | 全部配置键（默认值/面板/重启要求）、环境变量、与验证联动 |

### 5 分钟上手（新开发者）

```bash
node test/verify.mjs                              # 先确认基线全绿（无需安装依赖）
node -e "import('./server/config.mjs').then(m=>console.log(Object.keys(m.DEFAULTS).length))"
DSH_WEBAI_GATEWAY_STATE=/tmp/webai-dev DSH_WEBAI_GATEWAY_PORT=19181 node server/server.mjs &
curl -s http://127.0.0.1:19181/health
```

然后按任务跳转：改渠道 → [ADDING-A-PROVIDER.md](ADDING-A-PROVIDER.md)；改协议 → [ARCHITECTURE.md](ARCHITECTURE.md) §3 + [DEVELOPMENT.md](DEVELOPMENT.md) §6；改防封 → [ARCHITECTURE.md](ARCHITECTURE.md) §5 + [ANTI-BAN.md](ANTI-BAN.md)；改面板 → [../CONTRIBUTING.md](../CONTRIBUTING.md) §4.4 + [SIDEBAR.md](SIDEBAR.md)。

## 什么是权威来源

| 问题 | 权威来源（优先） | 历史/背景（可能过期） |
|---|---|---|
| 安装/使用/排障 | README、DEPLOYMENT、MOBILE、SIDEBAR | — |
| 当前功能全貌 | OVERVIEW.md、代码、`test/verify.mjs` | DETAILS.md（早期 DeepSeek 单渠道时期的细节与登录说明，部分被新文档取代） |
| 防封机制与参数 | ANTI-BAN.md、`server/anti-ban-engine.mjs`、`server/config.mjs` | ANTI-BAN-RESEARCH.md（调研与依据） |
| 架构/扩展 | ARCHITECTURE、CONTRIBUTING、DEVELOPMENT、ADDING-A-PROVIDER、API、CONFIGURATION | BROWSER-EMBEDDING.md（登录内嵌实现背景） |
| 竞品对比 | COMPETITIVE-ANALYSIS.md（含迭代记录） | — |
| 版本变化 | CHANGELOG.md、git log | — |

## 仓库其他入口

- `cordis.patch.yml`：DSH provider 与 29 个模型注册（改模型必须同步；元宝模型自 v4.6.0 移除）。
- `test/verify.mjs`：一键验证；`test/*.test.mjs`：单元/协议/网关/侧边栏测试。
- `scripts/`：`setup.sh`、`setup.ps1`、`check-dsh.sh`、`sync-remotes.sh`（GitHub 主仓库 + Gitee 备用仓库双渠道同步）。
- `.github/`：`workflows/{test,release,stable-tarball}.yml`、Issue 模板、PR 模板。
- `vendor/`：第三方/搬迁代码与许可（见 `THIRD-PARTY-NOTICES.md`）。
- `locale/{zh,en}.json` · `icon.svg` · `screenshots.json`：DSH 插件市场元数据、图标与截图清单。
- `CODE_OF_CONDUCT.md`：社区行为准则；安全问题见 `SECURITY.md`。
- `AUTH-LIFECYCLE.md`：各渠道登录态续期能力矩阵、自动续期调度与减少反复登录实践。
- `AI-INSTALL-PROMPT.md`：复制给任意 AI 的自主安装配置提示词；`docs/DESIGN-SYSTEM.md`：面板设计系统与组件库调研。
- [CHECKIN.md](CHECKIN.md) · 每日签到与余额领取（v4.4，可选默认关闭，能力矩阵与调研结论）
