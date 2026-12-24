# dsh-webai-gateway

[![version](https://img.shields.io/badge/version-4.7.0-blue.svg)](package.json)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](package.json)
[![dsh](https://img.shields.io/badge/DSH-0.3.x-0b7285.svg)](package.json)
[![tests](https://img.shields.io/badge/verify-392%20passed-brightgreen.svg)](test/verify.mjs)
[![English](https://img.shields.io/badge/docs-English-lightgrey.svg)](README.en.md)

> 把 **DeepSeek / 豆包 / 千问 / Kimi / 腾讯元宝 / 讯飞星火** 六家网页版统一反代成 OpenAI / Anthropic / Responses 兼容接口的 **DeepSeek Harness（DSH）插件**。随 DSH 引擎按需启动，带设置页与**侧边栏常驻整页面板**。
>
> **v4.2 项目更名**：原 `dsh-deepseek-web-v4` → `dsh-webai-gateway`，面板显示名改为「网页版 AI 网关」；首次启动会自动把旧状态目录 `~/.dsh/storages/dsh-deepseek-web` 迁移到 `~/.dsh/storages/dsh-webai-gateway`，旧环境变量仍兼容（见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#从-v41-旧包名升级)）。
>
> 主仓库：<https://github.com/dailylights/dsh-webai-gateway> · Gitee 备用仓库：<https://gitee.com/dailylights/dsh-webai-gateway> · [English README](README.en.md)

![总览页](assets/overview.png)

> ⚠️ 本项目以网页版登录态承载自动化请求，处于各平台服务条款边缘，可能触发限流、禁言或封号。**仅供个人学习与本地便利使用：请只用小号，不要绑定主账号，不要暴露公网。** 防封机制只能降低概率、延迟封禁，不能承诺“不会被封”。长期稳定使用请使用官方 API。详见 [SECURITY.md](SECURITY.md)。

- **每日签到与余额领取（v4.4，可选、默认关闭）**：开启后每天定时处理支持渠道——讯飞星火（星辰 AStudio 每日登录奖励：通用/星火积分，读余额→初始化→领奖励弹窗→回读确认）、豆包（每日签到活动只读探测并提示手动领取，领取接口需官方签名）；千问 / Kimi / DeepSeek 无签到，元宝仅 App 且渠道已封禁。每账号每天最多一次、串行执行、夜间静默，详见 [docs/CHECKIN.md](docs/CHECKIN.md)。
- **v4.7 新增**：**半自动浏览器登录**（豆包/千问/Kimi/星火：打开真实可见的 Chrome，用户自己扫码或输验证码，插件只读取登录后的 cookie 保存账号；不代填密码、不破解验证码）、**Gemini generateContent 兼容层**、**响应缓存**（默认关闭，只缓存确定性非流式请求）、**OpenAI 兼容接入密钥**（`apiKeys`，支持按 key 的每日额度与每分钟上限；为空时不鉴权，保持本机旧行为）。

---

## 1. 这是什么

- **5 个渠道、29 个模型/别名**：DeepSeek V4 全族 + 豆包 + 千问 + Kimi + 讯飞星火，一次安装全部注册进 DSH 模型选择器（含 `auto` 全渠道自动路由）。补齐豆包联网与图生图、千问图生图等能力。腾讯元宝自 v4.6.0 起临时封禁（不注册、不路由、不可调用）。
- **3 套协议、1 个本地端口**：`/v1/chat/completions`（OpenAI）、`/v1/messages`（Anthropic）、`/v1/responses`（Responses API，支持 `previous_response_id` 续聊）、`/v1/images/generations`（文生图 / 带参考图生图）、`/v1/images/edits`（图生图，支持 JSON 与 multipart）；v4.7 新增 **Gemini** `/v1beta/models/{model}:generateContent` 与 `:streamGenerateContent`（复用同一条路由管线）。
- **智能路由**：按问题内容自动选渠道+模型（规则零成本 / 可调 LLM 判断模型）；按健康度/RPM 余量/空闲度自动选账号（4 策略 + 3 调度预设），双开关可独立关闭。
- **防封引擎 v4**：六类风控信号（技术/软限/硬限/疑似封禁/确证封禁/登录失效）+ 熔断三态（CLOSED/OPEN/HALF_OPEN）+ 三级配额 + 账号级 RPM + AIMD 日预算 + 指纹与设备身份审计 + 夜间节律 + token 续期调度。
- **可观测与韧性（v4.3）**：总览页展示请求量/成功率/延迟分位/Token/渠道流量/能力矩阵/最近请求流水/风控信号计数/熔断三态/设备独立覆盖率/严格模式拒绝/**并发水位**；每个请求带 `X-DSW-Request-Id`，面板可按 ID 搜索并展开完整决策链（内容路由→账号选择→传输层→结果）；传输层降级事件（browser→native→node）按渠道审计，可配置每渠道降级顺序；并发有界信号量 + 排队上限，满载立即 503 + `Retry-After`；错误响应分层（人话原因 + 预计恢复时间 + `error.type`/`code`/`retry_after`/`request_id`），兼容 OpenAI 与 Anthropic；路由决策带 5 秒 TTL 缓存并在账号变更时立即失效。
- **匿名诊断、使用体验洞察与检查更新**：默认开启（可一键关闭或改为「仅本地收集」）脱敏错误日志定时回传与匿名体验统计（成功率、P50/P95 延迟、渠道可用性、功能使用、满意度微反馈、体验健康度评分与优化建议）；回传按 **GitHub 主 → Gitee 备 → 多个 HTTPS Webhook 备** 自动故障转移；无可用凭据时不联网，面板可预览全部将发送内容、导出脱敏体验报告与诊断包；自动检查最新 release（GitHub 主仓库优先、Gitee 备用回退）。开关集中在「运行 → 使用体验·洞察」与「运行 → 诊断·回传与检查更新」，详见 [docs/TELEMETRY.md](docs/TELEMETRY.md)。
- **面板新增（v4.4）**：运行页新增「每日签到与余额领取」卡片（总开关默认关闭、执行时间、能力徽章、逐账号状态/余额与立即签到）；
- **面板新增（v4.3）**：运行页新增「一键接入片段」（curl / OpenAI Python / Node / LangChain / Cursor / Claude Code，自动填充端口与模型）、「登录态与自动续期」、「请求链路追踪」、「服务条款与凭据安全」四张卡片；详见 [docs/AUTH-LIFECYCLE.md](docs/AUTH-LIFECYCLE.md) 与 [docs/CONFIGURATION.md](docs/CONFIGURATION.md)。
- **两个入口**：设置 →「网页版 AI 网关」；以及左栏「插件」组的 **AI 网关** 常驻图标（整页面板）。

## 2. 我需要什么

| 项 | 要求 |
|---|---|
| Node.js | **>= 22** |
| DSH | **>= 0.3.0-rc.2 < 0.4.0**（`package.json` 的 `engines.dsh`；不满足范围会被拒绝安装/激活） |
| 操作系统 | Linux / macOS / Windows；手机端通过 dsh-go 访问 Web 面板 |
| 浏览器内核 | **非必需**。传输层默认 `auto`：真实 Chromium → native（curl_cffi TLS）→ node 兜底；也可不装浏览器直接用原生/直连 |
| dsh-go | 可选（仅手机/局域网访问需要）；本插件自身只监听 `127.0.0.1`，不监听 `0.0.0.0` |

## 3. 怎么装

> **先分清 profile**：**Desktop 用 `desktop`**，`dsh web` / dsh-go / 手机用 **`web`**。装错 profile 的现象是“装上了但界面没有本插件”。可用 `bash scripts/check-dsh.sh` 先检查环境。

### 方式一（推荐）· 从 GitHub / Gitee 拉取安装

主仓库 GitHub，备用仓库 Gitee（GitHub 不可达时自动改用 Gitee）：

```bash
# 主仓库：https://github.com/dailylights/dsh-webai-gateway
git clone --depth 1 https://github.com/dailylights/dsh-webai-gateway.git
# 备用仓库：git clone --depth 1 https://gitee.com/dailylights/dsh-webai-gateway.git
cd dsh-webai-gateway
dsh plugin --profile web add ./              # Desktop 用 --profile desktop
# 或直接安装 Release 安装包：
# dsh plugin --profile web add file:/绝对路径/dsh-webai-gateway-4.7.0.tgz
```

### 方式二（新手友好）· 复制提示词给 AI，让它自主安装并配置

不想敲命令？直接把 [AI-INSTALL-PROMPT.md](AI-INSTALL-PROMPT.md) 中的提示词**整段复制**给任意 AI 助手（Claude / ChatGPT / DeepSeek / Gemini / Cursor / CodeBuddy 等）。它会自主完成：

1. 探测 Node.js / DSH 版本与目标 profile（`desktop` / `web`）；
2. 优先从 GitHub 拉取源码，失败自动切换 Gitee 备用仓库；
3. 调用 DSH 官方命令安装插件，按实际 CLI 语法自适应；
4. 运行 `--dump-config` 与验证脚本，输出安装清单与重启指引；
5. 遵守内置安全约束：不写 token 到任何日志或公开文件、不改 `0.0.0.0` 监听、不执行未审阅管道脚本、提醒只用小号。

插件面板「运行 → 诊断·回传与检查更新 → 复制 AI 安装提示词」也可一键复制这段提示词。

### 补充方式 · 官方插件命令 / 一键脚本

```bash
# DSH Desktop
dsh plugin --profile desktop add dsh-webai-gateway
# dsh web（浏览器）
dsh plugin --profile web add dsh-webai-gateway
dsh --profile web
```

```bash
# 一键脚本（只做检查 + 调官方命令，遇错即停）
bash scripts/setup.sh --profile web          # Linux / macOS；Desktop 用 --profile desktop
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 -Profile web   # Windows PowerShell
```

### 安装后验证

```bash
dsh --profile web --dump-config | grep -E 'webai-gateway|deepseek-auto'
```

应看到插件 `dsh-webai-gateway` 以及模型 `deepseek-auto` 等 29 个模型/别名。若看不到，检查 `~/.dsh/profiles/<name>/package.json` 的 `dsh.profile.bundles` 是否包含 `dsh-webai-gateway`。

**手机 / dsh-go**：先按方式一或方式二安装本插件，再由独立插件 dsh-go 负责局域网暴露（本插件不改监听地址）。完整步骤与安全边界见 [docs/MOBILE.md](docs/MOBILE.md)。

## 4. 怎么用（四步）

1. **打开面板**：左栏「插件」组点击 **AI 网关**（整页面板），或 设置 →「网页版 AI 网关」。
   ![侧边栏入口](assets/sidebar.png)
2. **登录 DeepSeek**：进入「账号」页签的「登录新账号」，用内嵌窗口 / 系统浏览器 / 手动 token 任一方式登录，token 自动保存。
3. **添加其它渠道（可选）**：「模型·路由 → 渠道与额度」选渠道、粘贴 token 与可选 Cookie、添加账号并标注额度上限。其它渠道是**手动凭据导入**，不是浏览器 OAuth 自动登录；保存后由首次真实调用验证上游登录态。
   - Kimi = `kimi-auth`；千问 = `access_token`；星火 = `ssoSessionId`；豆包 = `sessionid`
   - 豆包签名失效时可自部署 doubao2api 并配置 `doubaoBridgeUrl`；元宝自 v4.6.0 起封禁，不能添加或调用
4. **选模型开始用**：在 DSH 模型选择器选 `auto`（跨渠道自动路由）或任意具体模型；打开「总览」页签看请求/延迟/成功率和防封水位。

![手机端面板](assets/mobile.png)

> 手机访问：按 [docs/MOBILE.md](docs/MOBILE.md) 通过 dsh-go 扫码/打开地址后，7 个页签在窄屏下横向滚动、卡片单列、按钮 44px 触控目标。

### 更多界面实况（v4.5.0 实拍）

![模型·路由](assets/models.png)

*模型·路由：渠道模型矩阵、内容 / 账号双路由、协议端点与号池健康。*

![运行 · 每日签到与余额领取](assets/checkin.png)

*运行：每日签到与余额领取（v4.4 可选默认关闭）、能力徽章与逐账号状态；截图由真实面板在浏览器中实拍。*

![运行 · 诊断·回传与检查更新](assets/diagnostics.png)

*运行：回传通道链（GitHub 主 → Gitee 备 → 多个 Webhook 备）、故障转移、AI 安装提示词与检查更新。*

![运行 · 使用体验·洞察](assets/insights.png)

*运行：体验健康度、脱敏聚合指标、满意度微反馈与一键生成体验报告。*

## 5. 出问题怎么办

| 现象 | 原因与处理 |
|---|---|
| 装完界面没有本插件 | profile 装错：Desktop 用 `--profile desktop`，web/手机用 `--profile web`；装完要重启 DSH 或 Ctrl+R |
| `dump-config` 看不到本插件/模型 | 检查 profile 的 `dsh.profile.bundles` 是否含 `dsh-webai-gateway`；检查 `package.json` 是否含 `cordis.patch.yml`（发布包 `files` 已包含） |
| 安装被拒：版本不满足 | 升级/切换 DSH 到 `0.3.x`（`engines.dsh >=0.3.0-rc.2 <0.4.0`）；确认 `dsh --version` |
| 节点启动失败 | 需要 Node.js >= 22；`node -v` 检查 |
| 面板空白/接口 404 | 确认已重启 DSH；看「运行 → 日志」与 `$DSH_HOME/storages/dsh-webai-gateway/engine.log` |
| 401/403 登录失效 | 「登录」页重新登录；账号会自动标记 `authExpired` 并尝试保存密码自动重登 |
| 429/频繁限流 | 防封引擎已自动冷却/换号；查看「防封」页配额水位与熔断状态；可降 `abMaxPerMinute` 或开 `strictModel` |
| 生图失败 | 是否配置了有生图能力的渠道账号（豆包/元宝/千问/星火）；签名失效改用 bridge 模式 |
| 手机访问 401 | 通过 dsh-go 的局域网地址访问，不要直接访问 `127.0.0.1`；确认 dsh-go 访问密码/Host 栅栏正常 |
| 流式卡住 | 默认开启 `streamHeartbeatMs=15000` SSE 心跳；检查网络与客户端是否支持 SSE |

更多：部署手册与错误表 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)；面板协议/机制总览 [docs/OVERVIEW.md](docs/OVERVIEW.md)；防封参数 [docs/ANTI-BAN.md](docs/ANTI-BAN.md)。

---

## 能力矩阵（摘要）

| 能力 | 说明 |
|---|---|
| 5 渠道 29 模型 | `deepseek-auto`、`deepseek-v4-*`、`doubao/*`（含联网/图生图）、`qwen/*`（含图生图）、`kimi/*`、`spark/*`，全部经 `cordis.patch.yml` 注册（元宝自 v4.6.0 起封禁） |
| 路由（独立开关） | `crossRouter` 跨渠道内容路由、`autoRouter` 内容选模型、`accountRouter` 账号路由；`routeJudge=rules/llm`，`routeJudgeModel` 可调 |
| 调度预设 | `balanced`（默认）/ `anti_ban_first`（RPM 余量）/ `strict_interval`（最久未用优先） |
| 防封 | 六类信号、熔断三态、三级配额（分/时/日）、账号 RPM、AIMD 日预算、指纹与设备身份审计、夜间节律、token 续期、每日探活（可选） |
| 协议 | OpenAI Chat / Images Generations / Images Edits（JSON + multipart 图生图）、Anthropic Messages、Responses API（`previous_response_id`）；`strictModel` 拒绝静默降级 |
| 多账号 | 渠道隔离、会话亲和、冷却/失效/禁言/永久封禁摘除、分组、导入导出/去重、批量登录、自动重登 |
| 观测 | 总览指标/流量/流水/资源占用；请求 ID `X-DSW-Request-Id`；台账与用量；`/admin/overview`、`/admin/metrics` |
| 面板 | 总览 / 账号 / 登录 / 用量 / 模型·路由 / 防封 / 运行 七个页签；设置页 + 侧边栏整页面板双入口；v4.2.1 设计系统（Hero / 分段导航 / 语义 Token / 状态徽章，见 [docs/DESIGN-SYSTEM.md](docs/DESIGN-SYSTEM.md)） |

## 路由规则速查

**跨渠道（选 `auto`）**：带参考图的图生图意图 → 图生图渠道与模型（豆包 `doubao/seedream-edit` / 元宝 `yuanbao/i2i` / 千问 `qwen/image-edit`）；纯生图意图 → 生图渠道（豆包/元宝/千问/星火）；带图/识图 → 视觉模型；时效词 → 联网模型（含豆包 `doubao/search`）；复杂推理 → 推理模型；其它 → 空闲最久可用渠道。无号/禁用渠道自动避让，全部不可用回退 DeepSeek。

**DeepSeek 内部（`deepseek-auto`）**：图片 → 视觉；时效 → `-search`；复杂推理/超长上下文/多工具 → `-pro`；其它 → `-flash`。显式具体模型默认尊重（`smartUpgrade` 可选）。

**账号路由策略**：`idle-first`（默认）/ `health-first` / `least-fail` / `round-robin`；显式 `模型@标签` 与会话归属账号始终优先。

## 客户端接入

```python
from openai import OpenAI
c = OpenAI(base_url="http://127.0.0.1:18081/v1", api_key="any")
print(c.chat.completions.create(
    model="auto",
    messages=[{"role": "user", "content": "今天北京天气如何？"}],
).choices[0].message.content)
```

```bash
# Responses API（续聊）
curl http://127.0.0.1:18081/v1/responses -H 'Content-Type: application/json' \
  -d '{"model":"deepseek-v4-flash","input":"你好"}'

# Anthropic Messages
curl http://127.0.0.1:18081/v1/messages -H 'Content-Type: application/json' \
  -d '{"model":"deepseek-v4-pro","max_tokens":256,"messages":[{"role":"user","content":"hi"}]}'

# 文生图（可选联网生图 search）
curl http://127.0.0.1:18081/v1/images/generations -H 'Content-Type: application/json' \
  -d '{"model":"auto","prompt":"画一只戴帽子的猫"}'

# 图生图（JSON 或 OpenAI SDK multipart/form-data）
curl http://127.0.0.1:18081/v1/images/edits -H 'Content-Type: application/json' \
  -d '{"model":"auto","prompt":"改成水彩风格","image":"https://example.com/cat.png"}'
```

Claude Code 等客户端把 Base URL 指向 `http://127.0.0.1:18081` 即可；模型名可用 `claude-3-5-sonnet-*` 自动映射 V4-Pro，或在面板配置 `modelAliases`。

## 开发 / 维护 / 发布

```bash
node test/verify.mjs          # 静态 + 235 项单测/协议/网关（392 项检查，无需安装依赖）
node test/verify.mjs --full   # 额外真实 dsh --dump-config 加载检查（需先准备 profile，见 docs/DEVELOPMENT.md）
npm pack                      # 生成 dsh-webai-gateway-4.7.0.tgz（prepublishOnly 会再跑 verify）
```

**新开发者阅读顺序**

1. [AGENTS.md](AGENTS.md) · [CONTRIBUTING.md](CONTRIBUTING.md)：协作者/AI 快速指南、环境、代码地图、硬约束、常见改动步骤、编码/测试/PR 规范
2. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)：进程模型、模块分层、请求链路、路由/防封状态机、状态文件、DSH 集成
3. [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)：本地起引擎、调试环境变量、真实 DSH web + 无头浏览器验证、测试写法、历史踩坑
4. [docs/ADDING-A-PROVIDER.md](docs/ADDING-A-PROVIDER.md)：Provider 契约、新增渠道/模型的 8 步与硬编码同步清单
5. [docs/API.md](docs/API.md) · [docs/CONFIGURATION.md](docs/CONFIGURATION.md) · [docs/TELEMETRY.md](docs/TELEMETRY.md)：HTTP API/错误码/响应头 · 全部配置项与环境变量 · 匿名诊断、体验洞察与检查更新
6. [docs/DESIGN-SYSTEM.md](docs/DESIGN-SYSTEM.md) · [AI-INSTALL-PROMPT.md](AI-INSTALL-PROMPT.md)：面板设计系统（组件库调研与 Token）· 复制给 AI 的自主安装提示词
7. 完整文档索引：[docs/README.md](docs/README.md)

**改动约束（摘要）**：只监听回环；不伪造/随机化跨层指纹、不内置代理池；不静默降级（`strictModel` 明确 503）；新机制必须可被 metrics/ledger/面板观测；状态只写 `$DSH_HOME/storages/dsh-webai-gateway/`。详见 CONTRIBUTING。

- **双渠道同步**：GitHub 为主仓库、Gitee 为备用仓库，任何提交/标签都同时推送两边：`npm run sync`（需 `GITHUB_TOKEN` / `GITEE_TOKEN` 环境变量）。
- CI：`.github/workflows/test.yml`（push/PR 全量验证）；`.github/workflows/release.yml`（tag `v*`：校验版本/提交 → 测试 → pack+SHA256 → npm publish --provenance → GitHub Release）。**发版只走 CI，不本地手动 publish。**
- 问题反馈：Issue 模板（`.github/ISSUE_TEMPLATE/`）与 PR 模板（`.github/PULL_REQUEST_TEMPLATE.md`）；安全问题按 [SECURITY.md](SECURITY.md) 私下披露。

## 不做什么

- 不监听 `0.0.0.0`；对外可达由 dsh-go 等独立插件负责。
- 不做代理池/IP 轮换、不随机化或伪造跨层指纹、不静默降级掩盖模型不可用；自动签到/余额领取为 v4.4 **可选功能且默认关闭**，开启后仅支持有公开入口的渠道（讯飞星火每日登录奖励 / 豆包只读探测），并受每日幂等、串行与夜间静默约束。
- 不承诺“不会被封”；防封只降低概率、延迟到达，封禁后快速恢复。

## 许可

本项目采用 **MIT + NO CLAUDE License（MITNC-1.0）**（详见 [LICENSE](LICENSE)）：对所有人保留 MIT 式的免费使用、修改、分发与商用授权，唯独将 **Anthropic, PBC** 及其关联方、代表其行事的员工/外包，以及 Claude、Claude Code、ClaudeBot 等产品、爬虫与内部研究模型排除在授权之外，并明确保留文本与数据挖掘权（含欧盟 DSM 指令第 4(3) 条 opt-out）。该协议属 **source-available（源码可用）**，因含特定主体限制而不符合 OSI 开源定义。

> 上游与第三方组件的版权与许可声明见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。自 v4.5.0 起，仓库已移除全部 GPL-3.0 衍生代码，协议层与工具调用解析为本项目净室独立实现。
