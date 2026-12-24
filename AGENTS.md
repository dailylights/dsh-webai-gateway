# AGENTS.md — dsh-webai-gateway 协作者指南

本文件供 AI 编程助手与人类贡献者快速进入本项目。权威行为以代码与 `test/verify.mjs` 为准；详细设计见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [docs/README.md](docs/README.md)。

## 项目一句话

DSH（DeepSeek Harness）插件：把 DeepSeek / 豆包 / 千问 / Kimi / 讯飞星火 **5 家可用网页版**统一反代为 OpenAI Chat / Anthropic Messages / Responses / Images 兼容接口（腾讯元宝代码保留但自 v4.6.0 起封禁），带三层路由、号池调度、v4 防封引擎和 7 页签实时总览面板。

- 主仓库：<https://github.com/dailylights/dsh-webai-gateway>
- 备用仓库（双渠道同步）：<https://gitee.com/dailylights/dsh-webai-gateway>
- 版本：v4.7.0 · 许可：MITNC-1.0（MIT + NO CLAUDE） · Node >= 22 · DSH `>=0.3.0-rc.2 <0.4.0`

## 目录地图

| 路径 | 职责 |
|---|---|
| `index.js` | 根入口，转发 `name/inject/apply` |
| `lib/index.js` | DSH 宿主半身：gate（`127.0.0.1:18081`）、面板后端 `/dsh-webai-gateway/*`、引擎生命周期、登录、更新检查 |
| `lib/client.js` | 浏览器半身：设置页 + 侧边栏整页面板（7 页签，自有命名空间 `dswV4`、CSS 类 `dswx-*`） |
| `server/server.mjs` | 网关引擎主进程（默认 `127.0.0.1:18082`）：路由、数据面与 admin 端点 |
| `server/engine-http.mjs` | DeepSeek HTTP 引擎（PoW、SSE、会话复用、传输层调度） |
| `server/providers/*` | 豆包 / 千问 / Kimi / 元宝 / 星火 provider 与统一管理器 |
| `server/*-router.mjs` | `auto-router`（内容选模型）、`cross-router`（跨渠道）、`account-router`（选号） |
| `server/anti-ban-engine.mjs` 等 | 六类风控信号、熔断三态、账号 RPM、三级配额、AIMD、指纹/设备审计、夜间节律、续期/探活 |
| `cordis.patch.yml` | DSH provider 与 **29 个模型/别名**注册（元宝自 v4.6.0 封禁）；改模型必须同步此文件 |
| `locale/{zh,en}.json` | 插件市场元数据（`meta.title/description/detail`） |
| `docs/TELEMETRY.md` | 默认开启的匿名诊断、体验洞察、脱敏边界、检查更新与双渠道同步约定 |
| `icon.svg` / `screenshots.json` / `assets/` | 图标与面板截图 |
| `server/telemetry.mjs` / `server/update-check.mjs` | 匿名错误日志定时回传（默认开启/脱敏/去重/回传/诊断包）/ 检查更新（GitHub 主、Gitee 备） |
| `scripts/sync-remotes.sh` | GitHub 主仓库 + Gitee 备用仓库双渠道同步与 SHA 一致性校验 |
| `server/insights.mjs` | 使用体验洞察（默认开启：脱敏聚合/健康度/自动建议/满意度反馈/体验报告） |
| `test/verify.mjs` + `test/*.test.mjs` | 一键静态/单测/协议/网关验证（235 项单测，392 项检查） |
| `docs/` | 用户与维护者文档（见 `docs/README.md` 权威来源表） |

## 硬约束（改动前必读）

1. **只监听回环**：gate `18081`、引擎 `18082`、登录代理均为 `127.0.0.1`，不得监听 `0.0.0.0`；对外可达由 dsh-go 等独立插件负责。
2. **面板同源隔离**：`/dsh-webai-gateway/*` 只接受回环 Origin；`https://chat.deepseek.com` 仅允许跨域回填 `POST /login/token`。不得放宽 CORS 到其它面板端点。
3. **状态目录固定**：`$DSH_HOME/storages/dsh-webai-gateway/`（0700），不得写入其它位置；旧目录 `dsh-deepseek-web` 启动时自动迁移且不覆盖。
4. **防封边界**：不内置代理池/IP 轮换、不伪造或随机化跨层指纹（只做自洽审计）、不默认开启自动签到/余额领取（v4.4 可选开关默认关闭，仅支持公开入口渠道）。**半自动登录**（`server/guided-login.mjs`）只允许「打开真实可见浏览器 → 用户本人扫码/验证码 → 插件只读 cookie」，不得代填密码、不得破解或绕过人机验证、不得实现全自动 OAuth。
5. **不静默降级**：显式模型不可用时 `strictModel=true` 必须返回 `503 code=STRICT_MODEL`；空流按软限流处理，不伪装成功。
6. **可观测**：新机制必须能在 `metrics` / `ledger` / `overview` / 面板中查到；指标与日志不得包含 token、cookie 或请求正文。
7. **单账号并发固定 1**：不提供调大入口。
8. **许可一致**：项目采用 MITNC-1.0（MIT + NO CLAUDE License，source-available），对所有人 MIT 式授权但排除 Anthropic 及其关联方/Claude 系列；不得改回 GPL/Apache，也不得移除 LICENSE 中的 Section 2 排除条款。旧 GPL 衍生目录 `vendor/keb/` 已删除，协议层与工具解析为 `server/anthropic-protocol.mjs`、`server/tool-call-parser.mjs` 的净室实现，不得重新引入 GPL/Apache 源码。
9. **双渠道同步（强制）**：GitHub 是主仓库（`origin`），Gitee 是备用仓库（`gitee`）。**每一项更改（提交、标签、发版）都必须同时同步到两个渠道**，禁止只推一边。提交后运行 `bash scripts/sync-remotes.sh`（或 `npm run sync`，需 `GITHUB_TOKEN` / `GITEE_TOKEN` 环境变量），脚本会推 `origin main` 与 `gitee main`/`gitee master` + 全部标签并逐项校验 SHA 一致。Gitee 历史默认分支为 `master`，始终与 `main` 保持同一提交。

## 常用命令

```bash
node test/verify.mjs          # 静态 + 235 项单测/协议/网关（392 项检查，零外部依赖）
npm test                      # 仅运行 node:test 单元测试
node test/verify.mjs --full   # 额外 L4：需先装 DSH CLI 并准备 profile
npm pack --dry-run            # 检查发布包内容（prepublishOnly 会跑 verify）
bash scripts/check-dsh.sh     # 检查本机 DSH 与 profile 环境
npm run sync                  # 双渠道同步（GitHub 主仓库 + Gitee 备用仓库，需两个令牌环境变量）
```

## 改动检查清单

- 新增/修改模型或渠道：同步 `cordis.patch.yml`、`server/providers/registry.mjs`、`docs/OVERVIEW.md`、`docs/CONFIGURATION.md`，并补 `test/*.test.mjs`。
- 新增配置键：同步 `server/config.mjs#DEFAULTS`、面板控件、`docs/CONFIGURATION.md`、`docs/OVERVIEW.md`。
- 新增端点：同步 `server/server.mjs` 或 `lib/index.js`、`docs/API.md`、`docs/OVERVIEW.md`。
- 新增文档：确认 `test/verify.mjs` 的 Markdown 本地链接检查通过；用户文档同步 `docs/README.md` 索引。
- 发版：只走 `.github/workflows/release.yml`（tag `v*` → 校验 → 测试 → pack + SHA256 → npm publish --provenance → GitHub Release），不要在本地手动 `npm publish`。GitHub 与 Gitee 双仓库同步推送。
