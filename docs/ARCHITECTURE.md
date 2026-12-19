# 架构说明（ARCHITECTURE）

面向维护者：进程模型、模块职责、请求生命周期、状态文件、路由与防封状态机、DSH 集成契约。面向用户的完整功能说明见 [OVERVIEW.md](OVERVIEW.md)；改动前约束见 [../CONTRIBUTING.md](../CONTRIBUTING.md)。

## 1. 进程与部署拓扑

```text
DSH Host / Web Client
 ├─ 插件 Host 面：index.js → lib/index.js  (inject: ['webServer'])
 │    ├─ gate HTTP 127.0.0.1:18081（GATE_PORT）
 │    │    ├─ /v1/* ➜ 反向代理到引擎 127.0.0.1:18082
 │    │    └─ /dsh-webai-gateway/* ➜ 面板后端接口（直读共享状态，不拉起引擎）
 │    ├─ 通过 ctx.webServer.register 把同一组面板路由挂到 DSH 同源前缀
 │    └─ 生命周期：autoStart → 首次调用/手动点启动 spawn 引擎；空闲 idleStopMs 后 SIGTERM
 │
 ├─ 引擎进程：node server/server.mjs  (127.0.0.1:18082, ENGINE_PORT)
 │    ├─ HTTP API：/v1/chat/completions、/v1/messages、/v1/responses、/v1/images/generations、/v1/models、/health
 │    ├─ 管理员端点：/admin/overview|metrics|routing|channels|antiban|refresh-tokens|…
 │    ├─ DeepSeek 引擎：server/engine-http.mjs（browser/native/node 三档传输）
 │    ├─ 多渠道网关：server/multi-gateway.mjs → server/providers/*
 │    ├─ 路由：auto-router / cross-router / account-router
 │    └─ 防封：anti-ban-engine / adaptive-budget / human-rhythm / token-refresh / daily-probe
 │
 ├─ 浏览器客户端：lib/client.js（DSH client-modules 加载）
 │    ├─ 设置页入口：settings.section
 │    └─ 侧边栏入口：sidebar.panellist(id=dsw-v4-panel) + main(key=dsw-v4-panel)
 │
 └─ 状态目录（两进程共享）：$DSH_HOME/storages/dsh-webai-gateway/
      （可用 `DSH_WEBAI_GATEWAY_STATE` 覆盖；目录 0700 / 文件 0600；v4.2 前旧目录 `storages/dsh-deepseek-web` 首次启动自动迁移）
```

**关键约束**

- 两进程只通过**状态目录 + 回环 HTTP** 通信，不共享内存。gate 的 `/overview` 会优先请求 `http://127.0.0.1:18082/admin/overview` 取实时指标；引擎不在线时本地用共享状态生成降级总览（`engineOnline:false`）。
- 端口：`DSH_WEBAI_GATEWAY_PORT`（gate，默认 18081）、`DSH_WEBAI_GATEWAY_ENGINE_PORT`（引擎，默认 gate+1=18082）；旧 `DEEPSEEK_BRIDGE_PORT`/`DEEPSEEK_ENGINE_PORT` 仍回退、`DSH_DEEPSEEK_LOGIN_PORT`（登录代理 18090）。全部 bind `127.0.0.1`。
- 插件包升级不碰状态目录：`server/config.mjs` 启动时把旧版包内 `state/` 一次性迁移到用户目录（幂等）。

## 2. 模块分层与依赖

```text
L0 基础          config.mjs / timezone.mjs / credentials.mjs / cookie-meta.mjs / groups.mjs / device.mjs
L1 纯逻辑+状态    usage.mjs（口径估算） · account-router.mjs（纯函数选号） · adaptive-budget.mjs（AIMD 文件状态）
                 anti-ban-engine.mjs（六类信号/熔断/配额/退避/指纹与设备审计） · auto-router.mjs · cross-router.mjs
                 request-mode.mjs（模式/节奏） · human-rhythm.mjs（打字/作息/日上限） · metrics.mjs（内存指标）
                 ledger.mjs（台账 jsonl） · daily-probe.mjs · token-refresh.mjs（续期调度）
L2 传输          http.mjs（请求头/PoW 会话/错误分类） · pow.mjs · engine-http.mjs（DeepSeek 引擎 + pace 节律）
                 browser-transport.mjs（真实 Chromium） · native-transport.mjs（curl_cffi） · device-browser.mjs · proxy.mjs（登录代理）
L3 渠道适配       providers/base.mjs（契约/错误/额度） · providers/registry.mjs（单一事实源 CHANNELS）
                 providers/{kimi,qwen,spark,doubao,yuanbao}.mjs · providers/manager.mjs（选号/故障转移/AIMD/防封）
L4 网关协议       multi-gateway.mjs · anthropic-bridge.mjs · responses-bridge.mjs · sse-heartbeat.mjs
                 stream-parser.mjs · json-stream.mjs · vision-adapter.mjs
L5 引擎入口       server.mjs（路由分派、handleChat、admin、启动调度器）
Host 面          lib/index.js（gate、面板接口、引擎 spawn、登录/账号操作）
Client 面        lib/client.js（单文件 React.createElement UI，只走 /dsh-webai-gateway/*）
```

依赖方向自上而下；`accounts.mjs` 依赖 `device.mjs` 与 `anti-ban-engine.mjs`（读 snapshot），`anti-ban-engine.mjs` 只依赖 `config` 与 `metrics`（单向、无环）。`config.mjs` 不依赖任何业务模块。

## 3. 请求生命周期

### 3.1 引擎路由分派（`server.mjs` 请求入口）

```text
请求进入 /v1/chat/completions
 1. 生成/沿用 X-DSW-Request-Id → req._requestId，响应头回传
 2. metrics.trace(req,res,'chat') 注册 finish 记账
 3. parseBodyOnce 只读一次 body 并缓存
 4. modelAliases 重写模型名（保留 @账号标签）
 5. strictModel 检查：显式新渠道无可用账号/停用 → 503 STRICT_MODEL
 6. 分流：
    ├─ wantsAuto（auto / deepseek-auto / 空模型，且 crossRouter 开启）
    │    → crossRoute() 规则或 LLM 判断 → 目标渠道
    │    ├─ deepseek → handleChat（把决策模型写回 body）
    │    └─ 其他渠道 → handleMultiChat
    ├─ explicitChannel 非 deepseek → handleMultiChat
    └─ 其他（deepseek-*）→ handleChat
```

`handleChat`（DeepSeek 原路径，`server.mjs`）要点：

1. `strictModel` 再检查（未知模型 / 无可用 DeepSeek 账号 → 503；具体模型不参与内容改派）。
2. `autoRouter`：`routeModel()` 按内容选 `flash/pro/-search/vision`；显式具体模型默认尊重。
3. 多模态：`extractImageUrls` → `prepareImages` 上传换 `file_id`（失败降级纯文本）。
4. 会话连续：`conversationKey(messages)` → `chat-map.json`；续聊复用同一网页会话（`sessionId`），历史被压缩时用最近回复指纹找回；同一会话固定归属账号（`preferAccount`）。
5. 调 `DeepSeekHttp.chat()`：内部 `pace()`（隔离/打字时间/人类节律/滚动窗口/防封 acquire+onSend）→ 选号（`routeAccount`：策略+预设+会话亲和）→ PoW/建会话/流式请求（browser/native/node）。
6. 流式输出：`createStreamParser` 与 `createJsonTextStreamer` 解析上游增量；DSML / `@@TOOL@@` 工具调用解析；`sendChunk` 触发 `createHeartbeat` 定时写 `: ping`。
7. 成功：`noteAdaptiveBudget(ok)`、`abNoteSuccess`（熔断 CLOSED、退避折半）；失败：`noteAdaptiveBudget(error)`、`abNoteFailure(六类信号)`、401 复检/自动重登、429 冷却等。
8. `res.once('finish')` 由 `metrics.trace` 入账（channel/model/rule/engine/account/tokens/requestId/status/ms）。

`handleMultiChat`（`multi-gateway.mjs`）要点：

- `routeChat()`（manager）：`pickForChannel` 选号（跳过禁用/authExpired/冷却/永久封禁/当前轮已试）→ `abAcquire` 防封 → `provider.chat()` → 统一事件流（`delta/reason/image/usage/done/error`，meta 带 account）→ 空流视为软限流抛错换号（最多 4 个账号）。
- 输出 OpenAI SSE/JSON，响应头 `X-DSV4-Routed-Channel/Model/Route-Engine/Route-Rule/Account`；SSE 期间启用心跳。
- 失败进 AIMD（仅真实信号）与防封信号分类；`abCfg.perAccountRpm` 支持账号 `rpmLimit` 覆盖。

### 3.2 其他协议

- **Anthropic** `/v1/messages`：`anthropic-bridge.mjs` 把请求译成内部 `/v1/chat/completions` 回环调用，再把 JSON/SSE 译回 Anthropic 事件（支持 system、tools、流式）。外层不单独 `metrics.trace`，由内部 chat 调用计入指标。
- **Responses** `/v1/responses`：`responses-bridge.mjs` 接收 Responses 请求（`input/instructions/previous_response_id/tools/stream`），从 `responses-map.json` 取历史快照拼接消息，内部回环调用 chat completion，输出 Responses 对象或 SSE 事件（`response.created` / `output_text.delta` / `output_text.done` / `completed`），完成后写入新快照（最多 100 条）。
- **图片** `/v1/images/generations`：显式渠道或 `auto` 按 `imageChannelOrder` 选可用渠道，走 provider `imageGen`，统一 OpenAI images 格式。

### 3.3 面板请求（gate）

```text
浏览器面板 (lib/client.js)
   api('/state'|'/overview'|'/routing'|'/channels'|'/antiban'|'/config'|...)
        │ 同源 /dsh-webai-gateway/*
        ▼
lib/index.js  route(prefix /dsh-webai-gateway)
   ├─ 直接调用 server/* 模块读写 STATE_DIR（账号/配置/分组/台账/登录/防封快照）
   ├─ /overview：尝试 fetch 引擎 /admin/overview（1.5s 超时），失败则本地 buildOverview(metrics:null)
   └─ /engine/start|stop、/browser/*、/update/* 等生命周期操作
```

## 4. 路由子系统

| 模块 | 类型 | 输入 | 输出 | 备注 |
|---|---|---|---|---|
| `auto-router.mjs` | 纯函数 | requestedModel、messages、tools、config | `{model, rule, detail}` | 仅 DeepSeek 模型族；显式能力模型不降级 |
| `cross-router.mjs` | 纯函数 + 可选 LLM | messages/tools/config/unusableChannels/judgeFn | `{channel, model, rule, engine, reason}` | `rules` 打分；`llm` 失败回退 rules；`channelWeights`、`preferFreeQuota` |
| `account-router.mjs` | 纯函数 | accounts(+rpm 字段)、strategy、preset、exclude、prefer、sessionAccountId、now | `{account, strategy, preset, reason, health}` | 预设 `balanced/anti_ban_first/strict_interval`；`routeAccount()` 在 `accounts.mjs` 注入 rpmUsed/rpmLimit 并过滤永久封禁/authExpired |
| `modelAliases` | 路由前重写 | 客户端模型名 | 映射后的模型 + `@标签` | 在 `server.mjs` 入口执行 |

## 5. 防封引擎状态机（`anti-ban-engine.mjs`）

状态按账号存于 `antiban-engine.json`：

```text
circuit: CLOSED ──(soft_rate/hard_rate/ban_suspected/ban_confirmed)──▶ OPEN(冷却至 cooldownUntilWall)
CLOSED ◀── noteSuccess ── HALF_OPEN ◀── acquire(now ≥ cooldownUntilWall, 放行单次探测, probePending=true)
                              │ 探测失败 noteFailure：回 OPEN，冷却 ×1.5（并叠加命中倍数）
                              └ 探测中再次 acquire → 拒绝；probePending 超时 2min 自动释放
永久态：ban_confirmed → bannedPermanent=true（acquire 永久拒绝，选号跳过）
        auth_expired → authExpired=true（acquire 拒绝，等待重登；noteSuccess 可清）
```

- 每账号字段：`starts[]`（24h 滑窗，模型名+时间戳）、`intervalScale`、`successStreak`、`consecutiveFailures`、`suspectedBan`、`cooldownUntilWall`、`lastRiskKind`（旧 kind 兼容面板）、`lastSignal`（六类）、`circuit/probePending/probeAt`、`bannedPermanent/authExpired`。
- `acquire()` 顺序：enabled → 永久/失效拒绝 → OPEN 冷却拒绝 → 半开探测资格 → RPM 检查（`perAccountRpm`，超限返回 `rpmLimited` 与滑出 wait）→ 三级配额（分/时/日，夜间 ×0.25；分钟/小时有界等待，日级直接拒绝）→ 返回 `{ok, waitMs, probe, circuit, usage{rpm,caps}}`。**不 sleep**，由调用方等待。
- `onSend()`：登记 starts（保留 24h）并计算随机基础间隔 × 退避 × jitter，写入结果供调用方参考。
- `noteFailure()`/`noteSuccess()`：见 CONTRIBUTING §4.5；技术问题仅轻退避、不改熔断。
- **AIMD**（`adaptive-budget.mjs`）：`adaptive-budget.json` 每账号 `scale`，真风控 ×0.6 回撤（下限由 `adaptiveBudgetFloor` 约束日上限），连续成功 30 次 +0.1 回补；技术错误不触碰。`effectiveDailyLimit()` 被 DeepSeek 引擎用于日预算检查。
- **人类节律**（`human-rhythm.mjs`）：`human-budget.json` 记录每日发送与打字/深夜/走神停顿；`pace()` 组合随机间隔、人类计划、滚动窗口、长休与防封 acquire。
- **Token 续期**（`token-refresh.mjs`）：引擎启动后 unref `setInterval` 每分钟 tick（`refreshCheckMs`），选 `tokenExpiresAt - now <= refreshLeadMs` 且渠道有 refresher（当前 qwen）的账号，夜间 01–07 跳过，失败标记 `authExpired` 并 `noteRefresh('fail')`。`POST /admin/refresh-tokens` 可手动触发。
- **每日探活**（`daily-probe.mjs`，`dailyProbe` 默认关）：DeepSeek 引擎在选号后、发请求前检查 `needsDailyProbe()`，调 `probeToken`，记录在 `daily-probe.json`。

## 6. 状态目录文件

| 文件/目录 | 写入方 | 内容与说明 |
|---|---|---|
| `config.json` | `config.mjs` | 用户配置（覆盖 DEFAULTS；不含凭据） |
| `accounts.json` | `accounts.mjs` | 账号池：token/cookie/渠道/状态/冷却/额度标注/密码密文（`credentials.mjs` 加密）等 |
| `groups.json` | `groups.mjs` | 面板展示分组（≤12 组，不参与调度） |
| `device.json` / `devices.json` | `device.mjs` | 全局默认 device_id 与每账号独立 UUID v4 映射；删除账号时清理 |
| `cookie-meta.json` | `cookie-meta.mjs` | cookie 元信息缓存 |
| `antiban-engine.json` | `anti-ban-engine.mjs` | 每号熔断三态/配额窗口/退避/信号/永久状态 |
| `adaptive-budget.json` | `adaptive-budget.mjs` | AIMD scale 与命中统计 |
| `human-budget.json` | `human-rhythm.mjs` | 人类节律的每日用量记录 |
| `daily-probe.json` | `daily-probe.mjs` | 每号最近一次探活的本地日期 |
| `chat-map.json` | `server.mjs` | DeepSeek 会话映射（sessionId/账号/历史摘要/最近回复指纹） |
| `responses-map.json` | `responses-bridge.mjs` | Responses API 响应 id → 消息快照（最多 100 条） |
| `usage.json` | `server.mjs` | DeepSeek 用量累计（prompt/completion/cached/turns + 会话明细） |
| `ledger/` | `ledger.mjs` | 按天 jsonl 调用台账（at/ms/ok/code/accountId/requestId/purpose） |
| `login-sessions.json`、`jar-*.json`、`login-diag.json` | `proxy.mjs` / `login.mjs` | 登录代理 cookie 罐与会话诊断 |
| `engine.log` / `proxy.log` / `browser.log` | 各进程 | 运行日志（面板「运行 → 日志」可看尾部） |
| `browser-profile/`、`assets/` | 传输/登录代理 | Chromium profile 与登录静态资源 |

**持久化不变量**：状态文件只在 `STATE_DIR`；删除账号同步清理 `devices.json`；指标只在内存（重启清零）；`responses-map.json` 与 chatMap 均有界裁剪；写入使用 `mode:0o600`（关键文件）或可容错覆盖。

## 7. 可观测性链路

```text
请求入口 metrics.trace(req,res,kind)
   ↓ res._metric 由处理器写入 {channel, model, rule, engine, account, tokens, stream, error, ok}
res finish → metrics.record(...) → 内存固定上限（40 流水 / 200 延迟）
   ├─ /admin/metrics：snapshot + circuitStates（来自 antiban 快照）+ deviceAudit
   ├─ /admin/overview：buildOverview({cfg, accounts, metrics, antiban:{fingerprintAudit, circuitStates, deviceAudit}, extra})
   └─ gate /overview：引擎在线取上述；离线用本地 antiban 快照 + metrics=null 生成兼容结构
```

- 响应头：`X-DSW-Request-Id`、`X-DSW-Strict-Model`、`X-DSW-Original-Model`、`X-DSV4-Routed-Channel/Model/Route-Engine/Route-Rule/Account`、`X-DSW-Account`（DeepSeek 账号路由回显，配置开时）。
- 日志：`engine.log` 关键事件前缀 `[route] [cross-router] [account-router] [antiban] [stream] [chat] [multi] [refresh] [strict] [alias] [usage]`。

## 8. 客户端插件与 DSH 集成

- `lib/client.js` 顶部 `window.__ModuleLoader__.load({ id:'dsh-webai-gateway', factory })`，**id 必须等于包名**（DSH `client-modules` 校验），`package.json#exports['./client']` 指向该文件。
- `dsh.client.inject = [locale, ui-slots, ui-sidebar, ui-settings]`，`platform:'web'`；无构建链，仅 `require('react')`。
- `apply(ctx)` 注册三处：
  - `settings.section`：id `deepseek-web`，order 40；
  - `sidebar.panellist`：id `dsw-v4-panel`，order 45，`DeepSeekV4Icon`；
  - `main`：key `dsw-v4-panel`（必须同名），`DeepSeekV4Panel` 包裹 `DeepSeekWebSection`，关闭调 `ctx.layout.selectPanel(null)`。
- 自有 locale 命名空间 `dswV4`；未命中时用中文字面量回退，绝不把原始 key 显示给用户。
- 面板所有数据请求走同源 `/dsh-webai-gateway/*`；`refresh()` 每 4 秒轮询 `/state` 并异步拉取 `/routing /channels /antiban /overview`（单个失败不影响主数据）。
- 移动端：CSS 类 `dswx-tabs/dswx-tab/dswx-stats/dswx-card/dswx-page-*` + `@media (max-width:640px)` 与 `(pointer:coarse)`；不使用 hover-only 操作；`copyText` 降级；不依赖 `crypto.randomUUID`。

## 9. 扩展点速查

| 想改什么 | 入口文件 | 必读 |
|---|---|---|
| 新渠道 | `providers/registry.mjs`、`providers/<id>.mjs`、`providers/manager.mjs`、`cordis.patch.yml`、`server.mjs` 渠道列表、`lib/index.js` 允许渠道/渠道展示 | [ADDING-A-PROVIDER.md](ADDING-A-PROVIDER.md) |
| 新模型 | `providers/registry.mjs` + `cordis.patch.yml` + `verify.mjs` 模型计数 | [ADDING-A-PROVIDER.md](ADDING-A-PROVIDER.md) §5 |
| 新协议 | `server/*-bridge.mjs` + `server.mjs` 路由 + mock 测试 | `responses-bridge.mjs` 模板 |
| 新面板页签/卡片 | `lib/client.js`（TABS/refresh/卡片）+ `lib/index.js` 接口 | CONTRIBUTING §4.4 |
| 新配置 | `server/config.mjs` + 消费处 + `verify.mjs` 键清单 + `docs/CONFIGURATION.md` | CONTRIBUTING §4.1 |
| 新防封信号 | `anti-ban-engine.mjs#classifySignal/noteFailure` + 测试 | [ANTI-BAN.md](ANTI-BAN.md) |
| 新可观测指标 | `metrics.mjs`（固定容量）→ `overview.mjs` → 面板 | CONTRIBUTING §3 |
