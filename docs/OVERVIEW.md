# dsh-webai-gateway 功能与机制总览

> 版本：v4.7.0　|　形态：DeepSeek Harness（DSH）设置页插件 + 侧边栏整页面板 + 本地 OpenAI/Anthropic/Responses/Gemini/Images 兼容网关
> 一句话：把 **DeepSeek / 豆包 / 千问 / Kimi / 讯飞星火** 五家网页版统一反代成 API（腾讯元宝自 v4.6.0 起临时封禁），带跨渠道智能路由、双账号路由、v4 防封引擎（六类信号 + 熔断三态 + 账号 RPM）和实时总览面板。

## v4.2 项目更名与兼容迁移

> 原 `dsh-deepseek-web-v4` → **`dsh-webai-gateway`**（WebAI Gateway，设置/面板显示「网页版 AI 网关」）。功能、协议与防封机制不变，只改身份与命名。

| 项 | 旧 | 新 |
|---|---|---|
| npm 包名 / 客户端模块 id / bin 命令 | `dsh-deepseek-web-v4` | `dsh-webai-gateway` |
| 插件导出 `name` | `deepseek-web` | `webai-gateway` |
| `cordis.patch.yml` insert id / provider id | `deepseek-web-v4` | `webai-gateway` |
| 面板后端前缀 | `/dsh-deepseek-web/*` | `/dsh-webai-gateway/*` |
| 状态目录 | `$DSH_HOME/storages/dsh-deepseek-web` | `$DSH_HOME/storages/dsh-webai-gateway` |
| 主环境变量 | `DSH_DEEPSEEK_WEB_STATE` / `DEEPSEEK_BRIDGE_PORT` / `DEEPSEEK_ENGINE_PORT` / `DEEPSEEK_BRIDGE_LOG` / `DSH_DEEPSEEK_LOGIN_PORT` | `DSH_WEBAI_GATEWAY_*`（旧名保留为回退） |
| 设置页 / 侧边栏 / 面板标题 | DeepSeek 网页版 / DeepSeek V4 | 网页版 AI 网关 / AI 网关 / 网页版 AI 网关 |
| DeepSeek 渠道显示名 | DeepSeek 网页版 V4 | DeepSeek 网页版 |

- **自动迁移**：`server/config.mjs#ensureStateDir` 在新状态目录为空时，按「旧默认目录 → 包内 `state/`」顺序复制数据（账号/配置/台账/设备/AIMD/防封/映射），不覆盖新目录已有内容，旧目录保留。
- **兼容回退**：旧环境变量在新变量未设置时继续生效；`lib/index.js` 的 `llm/stream` 预热同时识别新 provider id 与旧 `deepseek-web*`。
- **刻意不改**：`/v1/*` 路径与既有模型 id（v4.2.1 扩展至 35 个；v4.6.0 封禁元宝后 29 个）、响应头 `X-DSV4-*`/`X-DSW-*`、`PANEL_ID='dsw-v4-panel'`、locale 命名空间 `dswV4`、CSS 类 `dswx-*`、DeepSeek 上游请求体 `model: 'deepseek-web'`。
- **仓库地址与双渠道同步**：主仓库为 GitHub `https://github.com/dailylights/dsh-webai-gateway`，备用仓库为 Gitee `https://gitee.com/dailylights/dsh-webai-gateway`（owner `dailylights`）。**每一项更改（提交、标签、发版）都同时推送到两个渠道**，用 `bash scripts/sync-remotes.sh`（`npm run sync`）执行并校验双端 SHA 一致；Gitee 历史默认分支 `master` 与 `main` 始终同提交。`package.json#repository/homepage/bugs`、`lib/index.js#fetchLatestRelease`（GitHub Releases 优先、Gitee OpenAPI 回退）、`lib/client.js#REPO_URL` 指向主仓库，面板同时展示 Gitee 备用仓库入口。`.github/` 工作流与 Issue/PR 模板用于主仓库。

## v4.1 升级要点（分发 / 部署 / 移动端 / 侧边栏）

| 维度 | 内容 |
|---|---|
| 侧边栏入口 | `sidebar.panellist`（左栏「插件」组，id=`dsw-v4-panel`）+ `main`（整页面板，key 同名）双注册；关闭 `layout.selectPanel(null)`；保留设置页入口；locale 自有命名空间 `dswV4`，标题回退防原始 key |
| 发布形态 | 根入口 `index.js` 转发 name/inject/apply；`files` 含 `cordis.patch.yml`/docs/scripts/assets；`engines.node>=22`、`engines.dsh>=0.3.0-rc.2 <0.4.0`；`dsh.client.inject` 声明 locale/ui-slots/ui-sidebar/ui-settings；客户端模块 id 对齐包名 |
| 移动端 | ≤640px 页签横向滚动、卡片收窄、统计 2 列、矩阵横滚；coarse 指针按钮 44px；标题栏窄屏隐藏副标题；复制统一 `copyText` 降级；不依赖 `crypto.randomUUID` |
| 文档/脚本 | README 五问速查（含真实截图）；SECURITY、DEPLOYMENT、MOBILE、SIDEBAR、ANTI-BAN；setup.sh / setup.ps1 / check-dsh.sh |
| CI/CD | test.yml（push/PR → verify --full）；release.yml（tag → 校验 → 测试 → npm pack + SHA256 → npm publish --provenance → GitHub Release） |
| 实测 | 全新 profile 安装 + dump-config；真实 dsh web + 无头 Chromium：左栏出现 AI 网关 → 点击打开整页面板（标题/7 页签/总览），375px 无横向溢出，0 console error |

## v4.0 升级要点（先看这里）

| 维度 | v4.0 新增机制 |
|---|---|
| 风控信号 | 六类：`technical` / `soft_rate` / `hard_rate` / `ban_suspected` / `ban_confirmed`（永久摘除）/ `auth_expired`，各自独立冷却与动作 |
| 熔断器 | 三态 `CLOSED / OPEN / HALF_OPEN`：冷却到期单次探测，成功恢复，失败延长 ×1.5 |
| 限流 | 三级配额（分/时/日）之外新增 **账号级 RPM**（默认 20/min，可按账号覆盖） |
| 调度预设 | `balanced` / `anti_ban_first`（RPM 余量优先）/ `strict_interval`（最久未用优先） |
| 设备身份 | 每账号独立 device_id 审计（独立/缺失/疑似复用 + 覆盖率），删除账号同步清理 |
| 自愈 | Token 续期调度器（千问静默刷新，过期前 10min、夜间跳过）；可选每日首请求探活 |
| 协议 | 新增 OpenAI **Responses API**（`/v1/responses`，`previous_response_id` 续聊）；**严格模型模式**（不可用返回 503 而非静默降级） |
| 可观测 | 请求链路 ID `X-DSW-Request-Id`；SSE 流式心跳 `: ping`；metrics 新增六类信号/续期/严格拒绝计数与熔断三态 |

---

## 目录

1. [整体架构与进程模型](#1-整体架构与进程模型)
2. [一次请求的完整链路](#2-一次请求的完整链路)
3. [渠道与模型清单](#3-渠道与模型清单)
4. [路由机制](#4-路由机制)
5. [防封与风控体系](#5-防封与风控体系)
6. [账号池与登录体系](#6-账号池与登录体系)
7. [协议兼容与工具调用](#7-协议兼容与工具调用)
8. [管理面板](#8-管理面板)
9. [可观测性与指标](#9-可观测性与指标)
10. [配置项全表](#10-配置项全表)
11. [HTTP 端点清单](#11-http-端点清单)
12. [资源优化与设计取舍](#12-资源优化与设计取舍)
13. [安全边界与风险提示](#13-安全边界与风险提示)
14. [测试与验证](#14-测试与验证)
15. [模块地图与快速上手](#15-模块地图与快速上手)

---

## 1. 整体架构与进程模型

```text
DSH 宿主
 ├─ 插件入口 lib/index.js（gate，127.0.0.1:18081）
 │   ├─ 注册设置界面路由 /dsh-webai-gateway/*  ← 面板 lib/client.js
 │   ├─ 账号/配置/登录/分组/台账/防封 等直接读写共享状态
 │   └─ 首次请求或点「启动」时 spawn 引擎；空闲 idleStopMs 后自动关停
 │
 ├─ 网关引擎 server/server.mjs（127.0.0.1:18082）
 │   ├─ DeepSeek HTTP 引擎 server/engine-http.mjs（传输层 browser/native/node）
 │   ├─ 多渠道网关 server/multi-gateway.mjs → server/providers/*
 │   ├─ Anthropic 桥 server/anthropic-bridge.mjs
 │   ├─ 路由：auto-router / cross-router / account-router
 │   └─ 防封：anti-ban-engine + adaptive-budget + human-rhythm
 │
 └─ 模型注册 cordis.patch.yml → 29 个模型/别名进入 DSH provider
```

**关键设计**

| 机制 | 说明 |
|---|---|
| gate + 按需引擎 | gate 只做路由与轻量状态；引擎在首次调用或手动启动时拉起，空闲 `idleStopMs`（默认 10 分钟）后退出，降低常驻占用 |
| 只监听回环 | gate `127.0.0.1:18081`、引擎 `127.0.0.1:18082`，不对公网暴露 |
| 状态目录 | `$DSH_HOME/storages/dsh-webai-gateway/`（可用 `DSH_WEBAI_GATEWAY_STATE` 覆盖）：`config.json`、`accounts.json`、`groups.json`、`usage.json`、`chat-map.json`、`antiban-engine.json`、`ledger/`、`engine.log` 等；插件包升级不丢数据 |
| 双协议同端口 | OpenAI `/v1/chat/completions` 与 Anthropic `/v1/messages` 都由引擎提供 |
| DSH 原生注册 | `cordis.patch.yml` 声明 provider 与 29 个模型，`lib/client.js` 注册设置页分区 |

---

## 2. 一次请求的完整链路

### 2.1 OpenAI Chat（`/v1/chat/completions`）

1. **请求体只读一次**并缓存，后续复用，避免重复读流。
2. **模型别名映射**：若 `modelAliases[model]` 命中，重写为映射目标（保留 `@账号标签` 后缀）。
3. **渠道判定**：
   - `auto` / `deepseek-auto` / 未填模型 且 `crossRouter` 开启 → **跨渠道自动路由**（规则或 LLM 判断）选出渠道+模型；
   - 显式新渠道模型（`doubao/*`、`qwen/*`、`kimi/*`、`yuanbao/*`、`spark/*`）→ 多渠道网关；
   - 其余（`deepseek-*`）→ DeepSeek 原路径。
4. **DeepSeek 路径**（`handleChat`）：
   - 若 `autoRouter` 开启 → 按内容在 Flash / Pro / 联网 / 视觉之间选择（显式能力模型尊重用户选择）；
   - 多模态：提取 messages 里的图片 URL → 上传到网页版换 `file_id`（失败降级纯文本）；
   - 会话连续性：按首条用户消息生成会话 key，持久化 `chat-map.json`，同一对话复用同一网页会话；历史被压缩时通过「最近回复指纹」找回会话；
   - 提示词形态：`human`（默认，把我/你写成真人对话）或 `api`（旧整段 JSON）；
   - 传输层：browser（真实 Chromium）/ native（curl_cffi TLS）/ node（直连兜底），默认 `auto` 按可用性降级；
   - 流式解析：SSE 增量 → `stream-parser` 拆正文/思考/工具调用（支持 DSML 标记与 6 种自然格式兜底）；
   - 空回复自动换新会话重试（最多 3 次，每次间隔 10s）；站点明确报错则直接返回原因不盲重试。
5. **多渠道路径**（`multi-gateway`）：
   - `manager.routeChat` 按渠道选号 → provider 产出统一事件（delta/reason/image/usage/done/error）；
   - 失败自动尝试下一个账号（最多 4 次）；空流视为软限流换号；
   - 统一转成 OpenAI SSE 或 JSON，并回传路由响应头。
6. **记账**：`metrics.trace` 在响应 `finish` 时记录渠道/模型/规则/耗时/Token/状态；`ledger` 记录调用台账；`usage.json` 累计 DeepSeek 用量。

### 2.2 Anthropic Messages（`/v1/messages`）

- `anthropic-bridge` 把 Anthropic 请求翻译成内部 `/v1/chat/completions` 回环调用，再把响应/SSE 翻译回 Anthropic 事件（`message_start` / `content_block_delta` / `message_stop` 等）。
- Claude 模型名自动映射到 DeepSeek V4-Pro 等模型；支持 `system`、工具调用、流式与非流式。

### 2.3 图片生成（`/v1/images/generations`）

- 显式渠道生图模型或 `auto`：按 `imageChannelOrder`（配置默认值保留 豆包 → 元宝 → 千问 → 星火，运行时跳过已封禁元宝，因此实际顺序为豆包 → 千问 → 星火）挑选可用渠道；
- 走 provider `imageGen`，返回 OpenAI `data[].url` 结构；失败返回明确错误。

---

## 3. 渠道与模型清单

共 **5 渠道、29 个模型/别名**（`cordis.patch.yml` 全部注册进 DSH provider；腾讯元宝自 v4.6.0 起临时封禁，不注册、不路由）。

| 渠道 | 模型（id） | 能力 | 额度形态（网页版） |
|---|---|---|---|
| **DeepSeek** | `deepseek-auto`、`deepseek-v4-flash`、`deepseek-v4-pro`、`deepseek-v4-flash-search`、`deepseek-v4-pro-search`、`deepseek-v4-flash-vision-exp`，别名 `deepseek-chat` / `deepseek-reasoner` | 对话、思考、联网、视觉 | 网页版每日额度与输入字数限制，精确余量上游不提供 |
| **豆包** | `doubao/chat`、`doubao/thinking`、`doubao/expert`、`doubao/seedream` | 对话/思考/视觉、文生图 | 每日免费额度；生图单独计数 |
| **千问** | `qwen/plus`、`qwen/max`、`qwen/omni`、`qwen/image` | 对话/联网、思考、视觉、文生图 | 网页版免费额度，每日请求软上限 |
| **Kimi** | `kimi/k2`、`kimi/k2.5`、`kimi/k3`、`kimi/vision` | 对话/联网、思考、视觉；256K 上下文 | 免费账号探索额度与消息条数限制 |
| **腾讯元宝**（v4.6.0 起封禁） | `yuanbao/hy4`、`yuanbao/deepseek`、`yuanbao/search`、`yuanbao/vision`、`yuanbao/t2i` | 对话/思考/联网/视觉、文生图/图生图（当前不可调用） | 免费额度；生图约 4 张/次单独计数 |
| **讯飞星火** | `spark/chat`、`spark/x2`、`spark/agent`、`spark/draw`、`spark/vision` | 对话/联网、思考、智能体、文生图、图像解析 | 免费额度与单次/每日字数限制 |
| **全渠道入口** | `auto` | 对话/思考/联网/视觉/生图 | 按最终路由到的渠道计 |

**各渠道协议接入方式**

| 渠道 | 协议/实现要点 | 降级/双模 |
|---|---|---|
| DeepSeek | `engine-http`：PoW、SSE 解析、会话复用 | 传输层 browser → native → node |
| Kimi | Connect 帧（5 字节帧头）+ `kimi-auth` | — |
| 千问 | `chat.qwen.ai` v2 OpenAI 风格 SSE + `chat_id` 复用 | 可配置 `qwenBase` |
| 星火 | 类 OpenAI 路径 + 宽松解析，`ssoSessionId` | 可配置 `sparkBase` |
| 豆包 | direct（sessionid + msToken）或 **bridge**（自部署 doubao2api） | `doubaoBridgeUrl` |
| 元宝（封禁） | 内置 QIMEI 签名器（`vendor/yuanbao`，gzip 惰性加载）或 **bridge**（yuanbao-openai-api）；当前不参与调度 | `yuanbaoBridgeUrl` |

> 豆包签名易失效，推荐配置 bridge：`doubaoBridgeUrl` 指向自部署 free-api 的 `/v1`（元宝已封禁，`yuanbaoBridgeUrl` 保留但当前不生效）。

---

## 4. 路由机制

### 4.1 三层路由与开关

| 层 | 入口 | 开关（默认） | 作用 |
|---|---|---|---|
| 跨渠道内容路由 | `auto` | `crossRouter`（开） | 按问题内容选渠道+模型，5 家可用渠道统一调度（元宝封禁） |
| DeepSeek 内容路由 | `deepseek-auto` / 通用 `deepseek-v4-*` | `autoRouter`（开） | 在 Flash / Pro / 联网 / 视觉之间选 |
| 账号级路由 | 每次请求 | `accountRouter`（开） | 在账号池中选健康、空闲、未冷却的账号 |

另有 `smartUpgrade`（默认关）：显式选 flash 时是否按复杂度升级到 pro。

### 4.2 跨渠道路由（`cross-router.mjs`）

- **规则引擎**（`routeJudge=rules`，零成本）：按关键词/特征打分，识别生图、识图、时效联网、复杂推理、简单对话等意图，结合渠道权重与可用性选出 `channel + model`。
- **LLM 判断**（`routeJudge=llm`）：用 `routeJudgeModel`（可调，任意已接入模型）对请求分类，输出 `{channel, model, reason}`；失败自动回退规则引擎，不影响主请求。
- **避让与权重**：`channelsEnabled` 关闭的渠道、无可用账号、全部账号冷却中的渠道自动避让；`channelWeights` 叠加人工偏好；`preferFreeQuota` 优先空闲渠道；全部不可用时回退 DeepSeek。
- **故障转移**：选定渠道后若调用失败，多渠道网关自动换号重试（最多 4 个账号）；空流按限流处理。

### 4.3 DeepSeek 内容路由（`auto-router.mjs`）

- 含图片 → 强制视觉模型（不受显式选择限制）；
- 时效/联网线索 → `*-search` 变体；
- 复杂推理信号 / 长上下文 / 多工具 → `pro`；
- 其余 → `flash`；
- 显式带能力后缀的模型（如 `deepseek-v4-pro-search`）尊重用户选择，不降级。

### 4.4 账号级路由（`account-router.mjs` + `adaptive-budget.mjs`）

- **4 种策略**：`idle-first`（默认，空闲最久优先）、`health-first`（健康分最高）、`least-fail`（失败最少）、`round-robin`（轮询）。
- **健康分**：基础 100；空闲每分钟 +1（封顶 +30）；失败扣分；可自动重登/有真实指纹的号加分。
- **会话亲和**：同一网页会话固定回到原账号（跨号续聊会 `invalid chat session`，也是机器特征）。
- **可用性过滤**：禁用、`authExpired`、冷却中、禁言/封号、被排除的账号不参与选号。
- **AIMD 自适应日预算**：命中真风控 ×0.6 回撤，连续成功缓慢 +0.1 回补，下限 `adaptiveBudgetFloor`（默认 60 条/日）；技术性问题不回撤。
- **响应头回显**：`accountRouterHeader`（默认开）通过 `X-DSW-Account` 返回本次实际账号，便于观测。

### 4.5 模型别名

`modelAliases`（如 `{"gpt-4o":"deepseek-v4-pro","claude-sonnet-4":"kimi/k2.5"}`）在路由前重写模型名，兼容已有客户端；`@账号标签` 后缀保留。

---

## 5. 防封与风控体系

设计原则：**行为层是主判据，指纹一致性优先于随机化；只审计与降频，不伪造指纹、不做机房代理池**。

### 5.1 六道防线（`anti-ban-engine.mjs`，全渠道覆盖）

#### v4.0：六类信号 → 六种动作

| 信号 | 判定 | 动作 |
|---|---|---|
| `technical` | PoW/签名/网络/5xx/40301 | 不退避冷却、不换号，仅轻微退避 |
| `soft_rate` | 空流、429 带 retry-after、配额、普通 403 | 软限流：冷却 base×连续倍数，换号 |
| `hard_rate` | 429 无 retry-after、403 限流语义、40029 | 长冷却 30min×倍数，AIMD 回撤 |
| `ban_suspected` | 封禁/禁言/风险设备关键词 | 6h 冷却，标记待验证 |
| `ban_confirmed` | biz_code 10/50006/40012、USER_IS_BANNED、永久封禁 | 永久摘除，不自动恢复 |
| `auth_expired` | 401 / INVALID_TOKEN | 停止轮询，进入自动重登 |

#### 熔断器三态

`CLOSED`（正常）→ 命中 hard_rate/ban 等 → `OPEN`（拒绝并倒计时）→ 到期转 `HALF_OPEN`（放行**单次**探测）→ 成功回 `CLOSED`；失败回 `OPEN` 并延长冷却（×1.5）。

#### 原有六道防线（仍生效）

| 防线 | 机制 | 关键参数（默认） |
|---|---|---|
| ① 三级配额 | 分/时/日滑动窗口；分钟级最强挡突发；有界等待（打满最多等 `abQuotaWaitMaxMs` 25s，超时直接失败不硬闯） | `abMaxPerMinute=3`、`abMaxPerHour=45`、`maxPerDay=dailyMsgs` |
| ② 熔断绝对时钟 | 软限流 15min、疑似封号 6h；`cooldownUntilWall` 持久化，重启不加刑；成功一次即解除 | `cooldownRateMs / cooldownBanMs / banAfterFails=3` |
| ③ 失败退避 | 连续失败间隔 ×2（封顶 8×），成功折半，带 jitter | `maxIntervalScale=8` |
| ④ 风控信号分级 | 技术性错误（PoW/token/网络/5xx/40301）**不计风控**；429 优先于封禁；空流=软限流；本地主动熔断不计入上游风控 | `classifyRisk` |
| ⑤ 指纹自洽审计 | UA ↔ Sec-CH-UA ↔ platform ↔ 时区 ↔ deviceMemory 一致性检查，只提示不改请求 | 可选配置项 |
| ⑥ 夜间节律 + 会话复用 | 01:00–07:00 配额 ×0.25；会话连续复用 20 次减少建会话往返 | `quietStartHour/EndHour/quietRatio/sessionReuseCalls` |

### 5.2 节奏与行为层

| 机制 | 说明 |
|---|---|
| 打字时间 + 随机间隔 | `sendGapMs=2500` ~ `sendGapMaxMs=4500` 随机区间（非固定定时器），并按本次输入字数增加等待 |
| 人类节律（`human-rhythm`） | 凌晨间隔拉长、小概率「走神」停顿、24h 每日上限、本地作息曲线 |
| 请求模式（`request-mode`） | `raw` 原始（默认）/ `safe` 保险（提示词加规范、更保守的节奏） |
| 提示词形态 | `human` 人话对话（默认）/ `api` 旧 JSON 信封；降低「一看就是代理」的形状特征 |
| 并发限制 | 全局 `maxConcurrency=4`；**单账号并发强制 1**（不提供调大入口） |
| 滚动窗口限速 | `rateWindowMs=30min` 内最多 `rateMaxInWindow=20` 次 |
| 429 冷却 | `rateCooldownBaseMs=5min` 起步，连续命中翻倍、封顶 30min |
| 新号预热 | 首次发消息前像人一样闲聊 `warmupMsgs=2` 句（可关） |
| 定时换号 | `switchIntervalMin`（默认 0 关闭） |
| 自动换号 | `autoSwitch` 默认关（多号短时交替活跃反而是强特征，需手动开启） |

### 5.3 其他韧性机制

- **空流防线**：渠道返回无内容 `done` 视为软限流，抛错换号而非伪装成功（保持流式实时性：有内容立即下发，仅 `done` 暂存判断）。
- **401 摘号 + 自动重登**：`authExpired` 账号退出轮询；`autoRelogin` 用本地加密保存的邮箱密码重登（需验证码时提示手动完成一次）。
- **token 探活**：`probeIntervalMs=30min` 定时检测登录态；登录失效自动恢复流程。
- **设备指纹隔离**：旧账号沿用原设备身份，新账号自动分配独立设备 ID（`device.mjs`），避免多号关联。
- **指纹审计**：面板「防封」页展示 UA/ClientHints/时区/平台参数自洽结果与内置直连请求头基线。

---

## 6. 账号池与登录体系

### 6.1 多账号管理（`accounts.mjs`）

- 账号字段：渠道 `channel`（默认 deepseek）、令牌/ Cookie、`status`、`failures`、`cooldownUntil`、`mutedUntil`、`lastUsedAt`、`quotaTotal/quotaUnit`、`groupId` 等。
- **渠道隔离**：DeepSeek 引擎只选 `channel==='deepseek'` 的账号；其他渠道由 provider 管理器按渠道选号，绝不串号。
- 状态自动维护：429 冷却 5min、连续失败计数、401 标 `authExpired`、成功清零失败并回补 AIMD。
- 账号操作：设为当前账号、检查（单号/全部）、登录/重登、清除设备痕迹、禁用/启用、改名、删除、批量操作、导入/导出、重复检测与合并、拖拽排序、分组（最多 12 组，仅影响展示）。
- 额度标注：每账号可设置 `quotaTotal` 与单位，面板渠道区按账号展示「上限 N req / 额度未标注」，并附失败次数、冷却剩余、最近使用时间。

### 6.2 登录方式（`lib/index.js` + `login.mjs` / `relogin.mjs`）

| 方式 | 说明 |
|---|---|
| 内嵌登录窗 | 设置页内嵌窗口（`embedLogin`，实验性，可回滚） |
| 系统浏览器 | 打开登录页，登录后 token 自动回填（书签脚本兜底） |
| 手动 Token | 粘贴 `userToken` |
| 邮箱验证码 | 发送验证码并登录 |
| 密码登录 / MFA | 支持密码 + 二次验证码；批量导入粘贴多行凭证 |
| Apple 登录 | 支持 Apple ID Token |
| 扫码/浏览器登录会话 | 管理登录会话（cookie 罐）、恢复/忘记/清理 |

- 凭证保护：保存的邮箱密码本地加密（`credentials.mjs`）；状态文件仅本机可读（目录 0700）。
- 第三方渠道账号：面板「模型·路由 → 渠道与额度」直接粘贴各渠道 token 与可选 Cookie 添加（Kimi `kimi-auth`、千问 `access_token`、星火 `ssoSessionId`、豆包 `sessionid`）。这是手动凭据导入，不是浏览器 OAuth 自动登录；添加时仅做字段校验，首次真实调用才验证上游登录态。元宝已封禁，不再开放添加。

---

## 7. 协议兼容与工具调用

### 7.1 OpenAI 兼容

- `POST /v1/chat/completions`（及 `/chat/completions`）：流式 SSE / 非流式 JSON；`stream` 默认 true。
- `GET /v1/models`：返回全部 29 个模型，含 `channel`、`capabilities`、`contextWindow` 与兼容旧字段 `metadata`。
- `POST /v1/images/generations`：文生图（可带 `image` 参考图与 `search` 联网生图）；`POST /v1/images/edits`：图生图（JSON / multipart）。

### 7.2 Anthropic 兼容

- `POST /v1/messages`：支持 `system`、`max_tokens`、流式 SSE、工具调用；Claude 模型名自动映射。

### 7.3 能力细节

| 能力 | 实现 |
|---|---|
| 工具调用 | 完整 function calling；DSML 标记解析 + 6 种自然格式兜底；参数修补（类型纠正、description 推导）；重复调用去重；无效调用透传给工具层自行报错 |
| 思维链 | `reasoning_content` 增量输出（Kimi/千问/星火等按 provider 映射；DeepSeek 深度思考；元宝代码保留但封禁不可调用） |
| 联网搜索 | 模型名带 `-search` / `search_enabled` / 路由自动选中支持联网的模型 |
| 视觉识别 | DeepSeek 走图片上传换 `file_id`；其他渠道走 provider 多模态消息 |
| 文生图 / 图生图 | `/v1/images/generations`（含联网生图）与 `/v1/images/edits`；当前可用图生图渠道为豆包/千问，失败可按渠道配置回退 bridge；元宝实现保留但封禁不可调用 |
| Usage 口径 | prompt_tokens 用「本次实际发送内容」估算并做窗口上限保护；**不使用**上游会话累计 token（避免误判上下文溢出） |
| 流式解包 | `json-stream` 边收边吐顶层 content；`stream-parser` 兼容两种 SSE 增量格式 |
| 路由响应头 | `X-DSV4-Routed-Channel`、`X-DSV4-Routed-Model`、`X-DSV4-Route-Engine`、`X-DSV4-Route-Rule`、`X-DSV4-Account`、`X-DSW-Account` |

---

## 8. 管理面板

DSH → 设置 →「网页版 AI 网关」，共 **7 个页签**（卡片可拖拽排序、顺序本机记忆）：

| 页签 | 主要内容 |
|---|---|
| **总览**（v3.2，默认首页） | 核心指标卡（请求/成功率/延迟 P50·P95/Token/渠道/账号/模型/运行时长）；资源占用（RSS/堆/CPU/Node/平台/PID/负载）；渠道流量与就绪度；渠道能力矩阵（6×6）；路由规则命中；请求类型；最近请求流水（40 条中显示前 20）；最近错误；模型目录芯片；已具备能力清单（4 组 20 项）；差异化亮点；「刷新」「重置统计」 |
| **账号** | 账号库、分组、当前账号、健康/失效状态、每号检查与登录、批量操作、导入导出、重复合并、拖拽排序、添加账号 |
| **登录** | 登录方式（内嵌/系统浏览器/手动 token/邮箱/密码/MFA/Apple）、登录会话（cookie 罐）管理、登录状态自检（可带 `verify` 实际探活） |
| **用量** | 各渠道用量统计（总量/按对话）、调用台账（按小时/天滚动 jsonl，失败码、耗时、账号），可重置用量/清痕迹 |
| **模型·路由** | 跨渠道自动路由开关/判断引擎（rules/llm）/判断模型/渠道权重；渠道与额度（启用开关、模式、能力标签、账号列表含额度上限/失败次数/冷却/最近使用、添加渠道账号与设额度）；V4 模型矩阵与协议说明；内容自动路由、账号自动路由双开关、策略选择、号池实时健康分与预算水位 |
| **防封** | 三级配额水位、熔断倒计时、退避倍数、风控类型；指纹自洽审计（含内置请求头基线）；按账号重置防封；分钟/小时上限可调 |
| **运行** | 引擎启停与状态、传输层探测（浏览器/原生）、浏览器内核管理与下载、页面设置、维护（更新检查/安装、配置重置、清空账号、工厂重置、日志） |

---

## 9. 可观测性与指标

### 9.1 实时请求指标（`server/metrics.mjs`，内存态）

| 数据 | 说明 |
|---|---|
| 总量 | 请求总数、成功、失败、成功率 |
| 分组统计 | `byKind`（chat/image）、`byChannel`、`byModel`、`byRule`（含成功/失败、耗时和、Token 和） |
| 延迟 | 样本上限 200：avg / P50 / P95 / max |
| Token | prompt / completion / total 累计 |
| 最近流水 | 上限 40 条：时间、类型、渠道、模型、规则、引擎、账号标签、流式、状态码、成功、耗时、Token、错误摘要（**不含正文/凭据**） |
| 资源 | RSS、heapUsed、heapTotal、external、CPU user/system ms、负载、PID、Node、平台 |

- 通过 `res.once('finish')` 自动记账；处理函数只需写 `res._metric`（回退读取路由响应头）。
- 固定容量，无常驻定时器；重启/休眠清零。

### 9.2 其他观测

| 设施 | 说明 |
|---|---|
| 调用台账 `ledger` | 按天 jsonl，记录 at/ms/ok/code/accountId/purpose，回答「节流是否生效」 |
| 用量 `usage.json` | DeepSeek prompt/completion/cached/turns 累计与按会话明细 |
| 总览聚合 `overview.mjs` | 渠道就绪度、能力矩阵、模型目录、规则命中、防封摘要、功能清单、亮点；引擎休眠时 gate 本地降级生成 |
| 管理端点 | `/admin/overview`、`/admin/metrics`、`/admin/metrics/reset`、`/admin/routing`、`/admin/channels`、`/admin/antiban`、`/admin/usage`、`/admin/sessions`、`/admin/state` |
| 日志 | `engine.log`（gate 与引擎共用），面板可看尾部 |

---

## 10. 配置项全表

> 全部存于 `config.json`，面板可改；改后即时生效（个别需重启引擎）。

**启动与引擎**

| 配置 | 默认 | 说明 |
|---|---|---|
| `autoStart` | true | 首次调用自动拉起引擎 |
| `idleStopMs` | 600000 | 空闲多久关停引擎 |
| `port` | 18081（gate） | 引擎为门端口 +1（默认 18082） |
| `maxConcurrency` | 4 | 全局并发上限 |
| `perAccountConcurrency` | 1 | 单账号并发（固定 1） |
| `transport` | `auto` | 传输层：auto / browser / native / node |
| `browserPath` / `nativePython` | 空 | 自定义浏览器 / Python 路径 |
| `engineThreads` | 0 | 内核下载分片（0 自动） |
| `sectionOrder` | 见源码 | 面板卡片顺序 |

**路由**

| 配置 | 默认 | 说明 |
|---|---|---|
| `autoRouter` | true | DeepSeek 内容自动选模型 |
| `smartUpgrade` | false | 显式 flash 是否按复杂度升级 |
| `crossRouter` | true | 跨渠道自动路由总开关 |
| `routeJudge` | `rules` | `rules` / `llm` |
| `routeJudgeModel` | `deepseek-v4-flash` | LLM 判断模型 |
| `routeJudgeTemperature` | 0 | 判断温度 |
| `channelsEnabled` | 全 true | 各渠道启用开关 |
| `channelWeights` | {} | 渠道偏好权重 |
| `preferFreeQuota` | true | 优先空闲渠道 |
| `imageChannelOrder` | 豆包/元宝/千问/星火 | 生图渠道优先级 |
| `accountRouter` | true | 账号级自动路由 |
| `accountRouterStrategy` | `idle-first` | idle-first / health-first / least-fail / round-robin |
| `accountRouterHeader` | true | 响应头回显账号 |
| `adaptiveBudget` / `adaptiveBudgetFloor` | true / 60 | AIMD 日预算与下限 |
| `modelAliases` | {} | 模型别名/重定向 |
| `defaultAccount` / `activeAccountId` | null / '' | 指定账号与当前账号 |

**节奏与防封**

| 配置 | 默认 | 说明 |
|---|---|---|
| `sendGapMs` / `sendGapMaxMs` | 2500 / 4500 | 请求随机间隔区间 |
| `humanRhythm` | true | 人类节律（打字时间/作息/走神/每日上限） |
| `dailyMsgs` | 240 | 每账号 24h 上限 |
| `nightQuiet` | true | 夜间降频 |
| `rateWindowMs` / `rateMaxInWindow` | 30min / 20 | 滚动窗口限速 |
| `rateCooldownBaseMs` | 300000 | 429 冷却基数（连续翻倍，封顶 30min） |
| `requestMode` | `raw` | raw / safe |
| `promptStyle` | `human` | human / api |
| `antibanEngine` | true | 高级防封引擎总开关 |
| `abMaxPerMinute` / `abMaxPerHour` | 3 / 45 | 分钟/小时配额 |
| `abQuotaWaitMaxMs` | 25000 | 配额打满最大等待 |
| `autoSwitch` | false | 失败自动换号（默认关） |
| `switchIntervalMin` | 0 | 定时换号 |
| `autoRelogin` | true | token 失效自动重登 |
| `probeIntervalMs` | 1800000 | 登录态探活间隔（0 关） |
| `warmup` / `warmupMsgs` | true / 2 | 新号预热 |
| `fingerprintUA` 等 7 项 | 空 | 指纹审计参数（留空跳过；只审计） |

**v4.0 新增配置**

| 配置 | 默认 | 说明 |
|---|---|---|
| `routingPreset` | `balanced` | 调度预设：balanced / anti_ban_first / strict_interval |
| `strictModel` | false | 严格模型模式：不可用返回 503，不静默降级 |
| `abPerAccountRpm` | 20 | 账号级 RPM 上限（每分钟） |
| `hardRateCooldownMs` | 1800000 | 硬限流冷却基数（30min，连续命中放大） |
| `streamHeartbeatMs` | 15000 | SSE 流式心跳间隔（0 关闭） |
| `refreshScheduler` | true | token 续期调度器开关 |
| `refreshLeadMs` | 600000 | 过期前多久触发续期（10min） |
| `refreshCheckMs` | 60000 | 调度检查间隔 |
| `dailyProbe` | false | 每日首请求探活（可选） |

**登录与其他**

| 配置 | 默认 | 说明 |
|---|---|---|
| `loginRegion` | `auto` | auto / cn / global |
| `loginHost` | 空 | 登录页上游域名覆盖 |
| `embedLogin` | true | 内嵌登录窗口 |
| `saveLoginCredential` | true | 保存加密邮箱密码 |
| `showToolNarration` | false | 是否显示工具调用前说明文字 |
| `kimiBase` / `qwenBase` / `sparkBase` | 空 | 上游 base 覆盖 |
| `doubaoBridgeUrl` / `yuanbaoBridgeUrl` | 空 | 自部署 free-api bridge |

---

## 11. HTTP 端点清单

### 数据面（引擎 `127.0.0.1:18082`，同时也经 gate 代理对外提供）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health`（`?deep=1` 深度） | 健康检查、引擎/渠道/账号摘要 |
| GET | `/v1/models` | 模型目录（29 条，含能力/上下文） |
| POST | `/v1/chat/completions`、`/chat/completions` | OpenAI 对话（流式/非流式） |
| POST | `/v1/images/generations`、`/images/generations` | 文生图 / 带参考图生图 |
| POST | `/v1/images/edits`、`/images/edits` | 图生图 / 图片编辑（JSON 或 multipart） |
| POST | `/v1/messages`、`/messages` | Anthropic Messages |
| POST | `/v1/responses`、`/responses` | OpenAI Responses API（非流式/流式，支持 `previous_response_id`） |
| POST | `/v1beta/models/{model}:generateContent`、`:streamGenerateContent` | Gemini 兼容（翻译到同一条对话路由；支持 systemInstruction/多轮/图片/tools/用量） |
| GET | `/admin/cache`、`POST /admin/cache/reset` | 响应缓存状态 / 清空 |
| GET | `/admin/apikeys` | 接入密钥掩码与今日用量 |
| GET | `/admin/overview`、`/admin/metrics` | 总览 / 原始指标（含六类信号、熔断三态、设备审计） |
| POST | `/admin/metrics/reset` | 重置指标 |
| POST | `/admin/refresh-tokens` | 手动触发一次 token 续期检查 |
| GET | `/admin/routing`、`/admin/channels`、`/admin/antiban`、`/admin/usage`、`/admin/sessions`、`/admin/state` | 路由/渠道/防封/用量/会话/浏览器状态 |
| POST | `/admin/antiban/reset`、`/admin/sessions/purge` | 重置防封 / 清理会话 |

### 面板接口（DSH 宿主前缀 `/dsh-webai-gateway`）

| 类别 | 路径 |
|---|---|
| 状态与总览 | `/state`、`/overview`、`/metrics/reset`、`/runtime`、`/ledger`、`/diagnostics` |
| 路由与渠道 | `/routing`、`/channels`、`/channels/account/add`、`/channels/account/update`、`/antiban`、`/antiban/reset` |
| 账号管理 | `/groups`、`/groups/create`、`/groups/rename`、`/groups/delete`、`/accounts/export`、`/accounts/import`、`/accounts/purge`、`/accounts/check-all`、`/accounts/duplicates`、`/accounts/duplicates/merge`、`/accounts/bulk`、`/accounts/reorder` |
| 登录 | `/login/embed`、`/login/browser`、`/login/guided/start`（半自动：打开可见浏览器，用户自己扫码/验证码，插件只读 cookie）、`/login/guided/status`、`/login/guided/cancel`、`/login/guided/list`、`/login/guided/supported`、`/login/password`、`/login/password/batch`、`/login/email`、`/login/verify`、`/login/token`、`/login/token/batch`、`/login/mfa/send`、`/login/mfa/verify`、`/login/apple`、`/login/sessions`、`/login/restore`、`/login/sessions/forget`、`/apple` |
| 接入密钥 | `/apikeys`（GET 掩码 / POST create·rotate·delete·update）；完整 key 只在生成时返回一次 |
| 引擎与运行 | `/engine/start`、`/engine/stop`、`/browser/engine`、`/browser/engine/install`、`/browser/engine/remove`、`/transport/probe`、`/transport/probe-native` |
| 配置与维护 | `/config`、`/config/reset`、`/usage/reset`、`/reset-trace`、`/factory-reset`、`/update/check`、`/update/install` |
| 诊断回传与检查更新 | `/telemetry/status`、`/telemetry/preview`、`POST /telemetry/upload`、`POST /telemetry/clear`、`POST /telemetry/client-error`、`/support/bundle`、`/update/status` |
| 体验洞察与反馈 | `/insights?window=day\|week\|all`、`/insights/report`、`POST /insights/reset`、`POST /feedback`、`POST /feedback/clear` |

---

## 12. 资源优化与设计取舍

**已做的优化**

- 元宝 QIMEI 模块 13MB JSON → gzip 3MB + 惰性加载，包体约 3.4MB。
- 请求指标固定容量（40 条流水 + 200 延迟样本），无常驻采样定时器。
- 引擎按需拉起、空闲休眠；gate 常驻但只做路由和轻量读写。
- 台账按天滚动、单日文件软上限 2MB；聊天会话映射上限管理。
- 不引入数据库/Redis/外部依赖，全部 Node 原生能力。

**明确不做 / 取舍**

| 项目 | 原因 |
|---|---|
| 代理池换 IP | 机房 IP 权重更差，同 token 短时跨 IP 是强异常信号 |
| 随机化 UA/头、伪造设备指纹 | 跨层不一致比一致更可疑；只做自洽审计 |
| 多租户 / 计费 / 支付 / 兑换码 | 个人本地插件无运营场景；只提供单机 `apiKeys` 访问控制 |
| 视频/音乐生成、账号级代理 | 上游网页版无稳定公开入口或复杂度高，列为后续可选 |
| 全自动 OAuth / 自动签到 / 精确额度 | 登录需要真人扫码/验证码，自动化解属于绕过风控；额度上游不提供精确余量 |
| 单账号并发调大 | 实测并发是封号最硬诱因，固定为 1 |

**v4.7 已补齐（此前列为「部分/未实现」）**

| 能力 | 实现方式 | 验证边界 |
|---|---|---|
| 另外四家渠道登录 | 半自动：打开真实可见浏览器 → 用户自己扫码/验证码 → 插件通过 CDP 只读 cookie 保存账号（`server/guided-login.mjs`） | 本地流程与凭据提取有单测；真实扫码登录需用户在自己机器上完成 |
| Gemini GenerateContent | `server/gemini-bridge.mjs` 双向翻译，复用现有对话路由 | 翻译/流式/错误映射有单测，引擎路由有集成测试 |
| 响应缓存 | `server/response-cache.mjs`，默认关闭，只缓存确定性非流式请求 | 命中/TTL/LRU/跳过条件有单测 |
| 访问控制 | `server/api-keys.mjs`：Bearer / x-api-key、按 key 每日额度与 RPM | 鉴权/限额/掩码有单测 + 真实引擎集成测试 |

---

## 13. 安全边界与风险提示

- 所有监听均为 `127.0.0.1`；面板接口做同源/回环 Origin 守卫（非回环来源返回 403），仅 `POST /login/token` 对 `https://chat.deepseek.com` 书签脚本开放受控 CORS，不对外暴露。
- 凭据仅保存在本地状态目录（目录权限 0700），响应/指标/日志不含 token、cookie、请求正文。
- 匿名错误回传与使用体验洞察默认开启（opt-out，可一键关闭或改为「仅本地收集」）；只上报脱敏错误摘要、匿名体验聚合（成功率/延迟/渠道可用性/功能使用/满意度）与白名单枚举，绝不含凭据、提示词、账号或用户身份；无回传凭据时不联网；面板可预览回传内容、导出脱敏诊断包与体验报告，详见 [TELEMETRY.md](TELEMETRY.md)。
- 网页版登录态自动化处于各平台服务条款边缘，**可能触发限流、禁言或封号**：请只用小号验证、不要绑定主账号、不要公网暴露、避免频繁切换网络/IP。
- 防封机制只能降低概率、不能消除风险；长期稳定使用请使用官方 API。

---

## 14. 测试与验证

- 命令：`cd dsh-webai-gateway && node test/verify.mjs`（无需安装 DSH CLI）；安装 DSH CLI 并准备 profile 后可运行 `node test/verify.mjs --full`
- 本次工作树结果（不含 L4）：**392 通过 / 0 失败**；`--full` 另增 3 项真实 DSH 加载检查，结果以命令实时输出为准
  - L1 静态：manifest、许可证、dsh.bundle、cordis 29 模型唯一性、配置声明、面板功能检查、社区规范文件（AGENTS/locale/icon/screenshots/行为准则）、全模块语法
  - L2+L3 单测与集成：**235 项**，由 `verify.mjs` 自动发现全部 `test/*.test.mjs`，强制 TAP 汇总并检查子进程退出码；覆盖体验洞察、匿名回传、登录回传鉴权/非 JSON/超时、路由、防封、协议与网关、Gemini 翻译、响应缓存、接入密钥、半自动登录凭据提取、真实引擎进程鉴权等
  - L4 DSH 加载：真实安装下 `dsh --dump-config` 确认插件与模型进入 provider
  - 引擎 e2e：`/health`、`/admin/overview` 结构、失败请求指标记账
- 待用户完成：各渠道真实 token 的 L5 端到端实测（用小号）。
- 相关文档：`docs/COMPETITIVE-ANALYSIS.md`（20+ 项目三层对标）、`docs/ANTI-BAN-RESEARCH.md`（防封调研）。

---

## 15. 模块地图与快速上手

```text
dsh-webai-gateway/
├─ lib/
│  ├─ index.js           DSH 插件入口：gate、面板后端路由、引擎生命周期、登录
│  └─ client.js          设置页 UI（总览/账号/登录/用量/模型·路由/防封/运行）
├─ server/
│  ├─ server.mjs         网关引擎主进程：路由、端点、DeepSeek handleChat
│  ├─ config.mjs         配置默认值与读写；state 目录
│  ├─ accounts.mjs       账号池；account-router.mjs 选号与健康分
│  ├─ metrics.mjs        请求指标（v3.2）；overview.mjs 总览聚合（v3.2）
│  ├─ multi-gateway.mjs  多渠道 OpenAI 输出；anthropic-bridge.mjs
│  ├─ auto-router.mjs    DeepSeek 内容路由；cross-router.mjs 跨渠道
│  ├─ adaptive-budget.mjs AIMD；anti-ban-engine.mjs 六道防线；human-rhythm.mjs
│  ├─ request-mode.mjs   请求模式；usage.mjs token 口径；ledger.mjs 台账
│  ├─ responses-bridge.mjs Responses API；sse-heartbeat.mjs 流式心跳
│  ├─ token-refresh.mjs 续期调度；daily-probe.mjs 每日探活
│  ├─ telemetry.mjs     匿名错误日志定时回传（默认开启/脱敏/去重/队列/预览/诊断包）
│  ├─ insights.mjs      使用体验洞察（成功率/延迟/渠道/功能使用/满意度/健康度建议）
│  ├─ update-check.mjs  检查更新（GitHub 主仓库优先、Gitee 备用回退）
│  ├─ engine-http.mjs    DeepSeek HTTP 引擎；http/native/browser transport
│  ├─ providers/         base / registry / manager / kimi / qwen / spark / doubao / yuanbao
│  ├─ login / relogin / credentials / token-check / device / groups / warmup
│  ├─ anthropic-protocol / tool-call-parser  独立实现（净室重写，见 THIRD-PARTY-NOTICES）
│  └─ stream-parser / json-stream / vision-adapter
├─ vendor/               yuanbao QIMEI 签名器（gzip；元宝渠道自 v4.6.0 封禁，模块保留但不加载；GPL 衍生目录 vendor/keb 已于 v4.5.0 移除）
├─ test/                 verify.mjs + 21 个 *.test.mjs 测试文件
├─ docs/                 OVERVIEW / COMPETITIVE-ANALYSIS / ANTI-BAN-RESEARCH 等
├─ scripts/              setup.sh / setup.ps1 / check-dsh.sh / sync-remotes.sh
└─ cordis.patch.yml      DSH provider 模型注册（29 个；元宝模型 v4.6.0 起移除）
```

**快速上手**

```bash
# 安装
dsh plugin --profile web add file:/绝对路径/dsh-webai-gateway
# 重启 DSH → 设置 →「网页版 AI 网关」→ 总览

# 验证
cd dsh-webai-gateway && node test/verify.mjs --full
```

1. 「登录」页登录 DeepSeek（内嵌窗口/浏览器/手动 token 任选）。
2. 「模型·路由 → 渠道与额度」添加其他渠道账号（粘贴 token，可标注额度上限）。
3. DSH 里选择 `auto`（全渠道自动路由）或任意具体模型即可使用。
4. 出问题先看「总览」最近请求流水与「防封」页配额/熔断状态。
