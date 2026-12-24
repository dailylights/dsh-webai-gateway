# 配置手册（CONFIGURATION）

所有配置保存在状态目录的 `config.json`（`$DSH_HOME/storages/dsh-webai-gateway/config.json`，可用 `DSH_WEBAI_GATEWAY_STATE` 覆盖目录）。读取逻辑：`server/config.mjs#loadConfig()` 把文件值与 `DEFAULTS` 深合并；`saveConfig(patch)` 原子写入（0600）。引擎与 gate 各自读文件，所以改配置后**下一次读取即生效**（个别缓存项见备注）。

修改方式：

- 面板「模型·路由 / 防封 / 运行」页直接改（`POST /dsh-webai-gateway/config`，注意面板是整体合并写）；
- 或编辑 `config.json`（改前先备份）；
- 恢复默认：面板「运行 → 维护 → 重置设置」或 `POST /dsh-webai-gateway/config/reset`。

> 表中「面板」指是否已有 UI 控件；带「重启生效」的项修改后需重启引擎/DSH。

## 1. 核心与引擎

| 键 | 默认 | 说明 |
|---|---|---|
| `configVersion` | `2` | 配置迁移版本（内部使用，勿手改） |
| `autoStart` | `true` | 首次调用/选中模型时自动拉起引擎；关闭后需面板手动「启动」 |
| `idleStopMs` | `600000` | 引擎空闲多久自动退出（毫秒） |
| `port` | `18081` | gate 端口；引擎默认 `port+1`。**重启生效**，也可用 `DSH_WEBAI_GATEWAY_PORT`/`DSH_WEBAI_GATEWAY_ENGINE_PORT` 覆盖 |
| `transport` | `'auto'` | 传输层：`auto`（browser→native→node）/`browser`/`native`/`node`。面板「运行」可改 |
| `browserPath` | `''` | 自定义浏览器可执行文件路径（空=自动探测） |
| `nativePython` | `''` | native 传输使用的 Python 路径（空=自动找 `python3`） |
| `engineThreads` | `0` | 下载浏览器内核并发分片（0 自动，1 单流，2~16 强制） |
| `maxConcurrency` | `4` | 全局并发上限 |
| `perAccountConcurrency` | `1` | 单账号并发；**固定 1（不建议改）**，双窗口并发是最硬封号诱因 |
| `requestMode` | `'raw'` | `raw` 原始提示词 / `safe` 保险（加使用规范、更保守的节奏） |
| `promptStyle` | `'human'` | 提示词形态：`human` 人话对话（默认）/ `api` 旧整段 JSON |
| `showToolNarration` | `false` | 工具调用轮是否显示模型前置说明文字 |
| `sectionOrder` | 见源码 | 面板卡片排序（由面板拖拽写回） |

## 2. 路由与模型

| 键 | 默认 | 说明 |
|---|---|---|
| `autoRouter` | `true` | DeepSeek 内容自动选模型（`deepseek-auto` 按内容选 flash/pro/search/vision）；独立开关 |
| `smartUpgrade` | `false` | 显式选 flash 时是否允许按复杂度升级到 pro |
| `crossRouter` | `true` | 跨渠道自动路由总开关（`auto` 入口） |
| `routeJudge` | `'rules'` | 跨渠道判断引擎：`rules`（零成本规则）/ `llm`（用判断模型分类，失败回退规则） |
| `routeJudgeModel` | `'deepseek-v4-flash'` | LLM 判断模式使用的模型（可调为任意已接入模型） |
| `routeJudgeTemperature` | `0` | 判断模型温度 |
| `channelsEnabled` | `{deepseek:true,doubao:true,qwen:true,kimi:true,yuanbao:false,spark:true}` | 各渠道启用开关；`false` 时渠道不参与路由、账号不调度。元宝自 v4.6.0 起被 `server/channel-ban.mjs` 封禁，写入 `true` 也会被归一化为 `false` |
| `channelWeights` | `{}` | 渠道人工权重（数字越大越优先，叠加到路由打分） |
| `preferFreeQuota` | `true` | 路由时跳过无可用账号/全部冷却中的渠道 |
| `imageChannelOrder` | `['doubao','yuanbao','qwen','spark']` | `auto` 生图按顺序选第一个可用渠道（封禁渠道自动跳过） |
| `accountRouter` | `true` | 账号级自动路由开关（关闭回退简单轮询） |
| `accountRouterStrategy` | `'idle-first'` | 选号策略：`idle-first` / `health-first` / `least-fail` / `round-robin` |
| `routingPreset` | `'balanced'` | 调度预设：`balanced` / `anti_ban_first`（RPM 余量优先）/ `strict_interval`（最久未用优先） |
| `accountRouterHeader` | `true` | 是否用响应头回显本次账号（`X-DSW-Account`） |
| `modelAliases` | `{}` | 模型别名/重定向，例 `{"gpt-4o":"deepseek-v4-pro","claude-sonnet-4":"kimi/k2.5"}`；保留 `@账号` 后缀 |
| `strictModel` | `false` | 严格模型模式：显式模型不可用/未知/渠道停用返回 503 `STRICT_MODEL`，不静默降级；响应头 `X-DSW-Strict-Model` |
| `activeAccountId` | `''` | 面板「设为当前账号」；账号路由时优先（可用时） |
| `defaultAccount` | `null` | 旧的默认账号指定（保留兼容） |

## 3. 渠道上游 / Bridge

| 键 | 默认 | 说明 |
|---|---|---|
| `doubaoBridgeUrl` | `''` | 豆包 bridge 地址（自部署 doubao2api 的 `/v1`）；签名失效时优先用 bridge。**改后重启引擎生效** |
| `yuanbaoBridgeUrl` | `''` | 元宝 bridge 地址（yuanbao-openai-api 的 `/v1`）。**改后重启引擎生效**；元宝渠道自 v4.6.0 封禁，当前配置不生效 |
| `kimiBase` | `''` | Kimi 上游 base 覆盖（协议改版/测试 mock） |
| `qwenBase` | `''` | 千问上游 base 覆盖（同时用于 token 续期地址） |
| `sparkBase` | `''` | 星火上游 base 覆盖 |

> provider 实例在 `providers/manager.mjs#getProviders` 中按配置懒加载并缓存，修改 base/bridge 后请重启引擎（面板「运行 → 停止/启动」或重启 DSH）。

## 4. 防封引擎与自愈

| 键 | 默认 | 说明 |
|---|---|---|
| `antibanEngine` | `true` | 高级防封引擎总开关（关闭退回节奏层） |
| `abMaxPerMinute` | `3` | 每账号分钟配额（分钟级最强约束；不建议调大） |
| `abMaxPerHour` | `45` | 每账号小时配额 |
| `abQuotaWaitMaxMs` | `25000` | 分/时配额打满时的最大有界等待（超过则本次直接失败，不硬闯） |
| `abPerAccountRpm` | `20` | 账号级 RPM 上限（每分钟）；账号对象可用 `rpmLimit` 覆盖 |
| `hardRateCooldownMs` | `1800000` | 硬限流冷却基数（30 分钟，连续命中放大≤3 倍） |
| `adaptiveBudget` | `true` | AIMD 日预算开关 |
| `adaptiveBudgetFloor` | `60` | AIMD 回撤下限（条/24h），避免一次误判锁死 |
| `dailyMsgs` | `240` | 每账号 24h 上限（`maxPerDay`） |
| `rateWindowMs` | `1800000` | 滚动窗口时长（30 分钟） |
| `rateMaxInWindow` | `20` | 滚动窗口内最大请求数 |
| `rateCooldownBaseMs` | `300000` | 429 冷却基数（5 分钟，连续翻倍封顶 30 分钟；40000 可复原旧 40s） |
| `sendGapMs` | `2500` | 同账号随机间隔下限（毫秒） |
| `sendGapMaxMs` | `4500` | 随机间隔上限 |
| `humanRhythm` | `true` | 人类节律（按字数加打字时间、夜间拉长、走神停顿） |
| `nightQuiet` | `true` | 夜间 01:00–07:00 配额 ×0.25 / 间隔放大 |
| `warmup` | `true` | 新账号首次发消息前自然闲聊预热 |
| `warmupMsgs` | `2` | 预热句数（≤4） |
| `autoSwitch` | `false` | 失败自动换号（默认关：多号短时交替是强机器特征；面板高风险开关可开） |
| `switchIntervalMin` | `0` | 定时换号间隔（分钟，0 关） |

### 4.1 Token 续期 / 每日探活 / 心跳

| 键 | 默认 | 说明 |
|---|---|---|
| `refreshScheduler` | `true` | token 续期调度器开关 |
| `refreshLeadMs` | `600000` | 过期前多久触发续期（10 分钟） |
| `refreshCheckMs` | `60000` | 调度器检查间隔（毫秒，最小 5000；也可 `DSW_REFRESH_CHECK_MS` 覆盖） |
| `streamHeartbeatMs` | `15000` | SSE 流式心跳间隔（毫秒；0 关闭）；移动网络建议保持开启 |
| `dailyProbe` | `false` | 每日首请求探活（每天首次用某账号前 `probeToken`，失效跳过并摘除） |

### 4.2 指纹审计（只审计不伪造）

| 键 | 默认 | 说明 |
|---|---|---|
| `fingerprintUA` | `''` | 期望的 UA（留空跳过该项审计） |
| `fingerprintPlatform` | `''` | `navigator.platform`（如 `Win32`） |
| `fingerprintSecChPlatform` | `''` | `Sec-CH-UA-Platform`（如 `Windows`） |
| `fingerprintSecChUa` | `''` | `Sec-CH-UA`（如 `"Chromium";v="131", "Google Chrome";v="131"`） |
| `fingerprintDeviceMemory` | `0` | `navigator.deviceMemory`（规范 ≤8；0=跳过） |
| `fingerprintTimezone` | `''` | 时区（如 `Asia/Shanghai`） |
| `fingerprintLanguage` | `''` | 语言（如 `zh-CN`） |

## 5. 登录与账号

| 键 | 默认 | 说明 |
|---|---|---|
| `autoRelogin` | `true` | token 失效时用本地加密保存的邮箱密码自动重登 |
| `loginRegion` | `'auto'` | 登录线路：`auto` / `cn`（国内登录页）/ `global`（英文登录页） |
| `loginHost` | `''` | 登录页上游域名覆盖（默认 `chat.deepseek.com`） |
| `embedLogin` | `true` | 设置页内嵌登录窗口（实验性，可回滚为系统浏览器） |
| `saveLoginCredential` | `true` | 登录成功时本地加密保存邮箱+密码（供自动重填/重登） |
| `probeIntervalMs` | `1800000` | 登录态主动探活间隔（30 分钟；0 关闭） |

### 5.1 匿名错误日志定时回传与检查更新

### v4.3 并发、路由缓存、传输降级与护栏

| 键 | 默认 | 作用 / 调优影响 |
|---|---|---|
| `maxConcurrency` | `4` | 同时执行的上游请求数。调高吞吐上升但更容易触发平台限流；调低更稳但排队变长 |
| `maxQueue` | `24` | 并发已满时的最大排队数；队列满立即返回 503 + `Retry-After`，避免无限堆积拖垮所有客户端。`0` = 不排队 |
| `routingCacheTtlMs` | `5000` | 路由决策缓存 TTL；账号池任何写入会立即失效。调大减少重复评分开销，调小更实时。`0` = 关闭 |
| `transportFallbackOrder` | `["browser","native","node"]` | auto 模式的全局传输降级顺序 |
| `channelTransportPolicy` | `{}` | 按渠道覆盖降级顺序，如 `{"kimi":{"order":["native","node"]}}`；每次降级写入传输健康事件 |
| `tosWarnDailyRequests` | `300` | 累计请求超过该值在面板提示使用强度；超过 2 倍并要求二次确认（确认后 30 天有效） |
| `tosAckAt` | `0` | 用户确认风险的时间戳（面板「我已知晓」写入） |
| `refreshIntervalMs` | `480000` | Kimi 短寿命令牌的周期续期保活间隔（需账号填写 `refreshToken`） |
| `refreshLeadMs` | `600000` | 千问等有明确过期时间的 token 提前多久续期 |
| `refreshCheckMs` | `60000` | 续期调度检查间隔 |
| `refreshScheduler` | `true` | 是否启用自动续期调度（夜间 01:00–07:00 自动跳过） |

### v4.4 每日签到与余额领取（可选，默认关闭）

| 键 | 默认 | 作用 |
|---|---|---|
| `autoCheckinEnabled` | `false` | 是否开启每日签到调度；**默认关闭**，开启后每天到 `checkinHour` 起串行处理支持渠道，每账号每天最多一次 |
| `checkinHour` | `9` | 本地时间几点后允许自动签到（0–23）；凌晨 01:00–07:00 始终静默跳过 |
| `checkinCheckMs` | `600000` | 调度器检查间隔（下限 60 秒） |
| `checkinGapMs` | `1500` | 多账号之间的串行间隔，降低请求突发特征 |
| `sparkCheckinBase` | `` | 讯飞星辰签到基地址覆盖（默认 `https://agent.xfyun.cn/xingchen-studio`） |
| `doubaoCheckinBase` | `` | 豆包活动探测基地址覆盖（默认 `https://www.doubao.com`） |

面板入口：**「运行」→「每日签到与余额领取」**；详见 [CHECKIN.md](CHECKIN.md)。

面板入口：**「运行」→「诊断·回传与检查更新」**。默认开启本地采集，**未配置回传凭据时不联网**，详见 [TELEMETRY.md](TELEMETRY.md)。

| 键 | 默认 | 作用 |
|---|---|---|
| `telemetryEnabled` | `true` | 是否开启错误日志定时回传（默认开启、opt-out，可在面板一键关闭）；关闭时仅本地采集，不联网 |
| `telemetryIntervalMs` | `21600000`（6 小时） | 回传周期；下限 `300000`（5 分钟），失败自动指数退避（上限 24 小时） |
| `telemetryTarget` | `'auto'` | `auto` / `github`（GitHub Issues 主仓库）/ `gitee`（Gitee Issues 备用仓库）/ `webhook`（自定义 HTTPS Webhook）/ `offline`（仅本地收集）；`auto` 按 GitHub → Gitee → Webhook 顺序故障转移，无凭据时自动保持离线 |
| `telemetryFallbackEnabled` | `true` | 是否启用备用通道自动故障转移（主通道失败自动切换 Gitee / Webhook） |
| `telemetryEndpoint` | `''` | 主自定义 Webhook 地址（仅 HTTPS，回环调试允许 `http://127.0.0.1` / `localhost`） |
| `telemetryEndpoints` | `[]` | 多个备用 Webhook 地址（数组或逗号/换行分隔），前一个失败自动尝试下一个 |
| `telemetryToken` | `''` | 通用回传凭据；留空则读取环境变量 `DSH_WEBAI_GATEWAY_TELEMETRY_TOKEN` / `GITHUB_TOKEN` / `GITEE_TOKEN`；仅存本机 `config.json`（0600） |
| `telemetryGithubToken` | `''` | 单独指定 GitHub Issues 回传令牌（优先级高于通用凭据） |
| `telemetryGiteeToken` | `''` | 单独指定 Gitee Issues 回传令牌（优先级高于通用凭据） |
| `telemetryInstanceId` | `true` | 是否附带匿名随机 UUID（不含设备/网络标识），便于合并同一安装的重复反馈 |
| `uxInsightsEnabled` | `true` | 是否采集本地脱敏体验指标（成功率/延迟/渠道可用性/功能使用/健康度建议），默认开启 |
| `uxFeedbackEnabled` | `true` | 是否允许面板提交 1–5 星满意度与脱敏一句话反馈，默认开启 |
| `updateCheckEnabled` | `true` | 启动时与按周期自动检查最新 release（GitHub 主仓库优先、Gitee 备用仓库回退） |
| `updateCheckIntervalMs` | `21600000`（6 小时） | 自动检查周期；下限 30 分钟，连续失败自动退避 |
| `updateIgnoredVersion` | `''` | 忽略某个版本号（如 `4.3.0`），仍可在面板手动检查 |

## 6. 环境变量（覆盖/调试）

配置之外的运行时变量（多数在进程启动时读取）：

| 变量 | 默认 | 作用 |
|---|---|---|
| `DSH_HOME` | `~/.dsh` | DSH 根目录；状态目录默认在其下 |
| `DSH_WEBAI_GATEWAY_STATE` | `$DSH_HOME/storages/dsh-webai-gateway` | 状态目录覆盖（测试/多实例） |
| `DSH_WEBAI_GATEWAY_PORT` | `18081` | gate 端口（也是默认的 `port` 初始值） |
| `DSH_WEBAI_GATEWAY_ENGINE_PORT` | gate+1 | 引擎端口覆盖 |
| `DSH_WEBAI_GATEWAY_LOGIN_PORT` | `18090` | 登录辅助代理端口 |
| `DSH_WEBAI_GATEWAY_LOG` | `/tmp/webai-gateway.log` | 引擎日志路径 |
| `DSH_WEBAI_GATEWAY_TELEMETRY_TOKEN` / `GITHUB_TOKEN` / `GITEE_TOKEN` | 空 | 匿名错误回传凭据（仅 `telemetryEnabled=true` 时使用；不会写入回传内容） |
| `DSW_REFRESH_CHECK_MS` | `60000` | 续期调度检查间隔 |
| 旧变量（v4.2 前） | — | `DSH_DEEPSEEK_WEB_STATE` / `DEEPSEEK_BRIDGE_PORT` / `DEEPSEEK_ENGINE_PORT` / `DSH_DEEPSEEK_LOGIN_PORT` / `DEEPSEEK_BRIDGE_LOG` 仍兼容（新变量未设置时生效） |
| `DSW_CONTEXT_WINDOW` | `131072` | 上下文窗口覆盖（usage 保护） |
| `DSW_DEBUG_STREAM` / `DSW_DEBUG_RAW` / `DSW_DEBUG_JSON` / `DSW_DUMP_PROMPT` | 空 | 调试日志/落盘（见 DEVELOPMENT.md） |
| `DSH_TZ` / `TZ` | 系统时区，纯 UTC 回退 `Asia/Shanghai` | 时区（夜间节律、日期键、请求头偏移） |
| `NODE_ENV` | — | 未用于行为分支 |

> 早期 `DS_*`（`DS_DAILY_MSGS`、`DS_HUMAN_RHYTHM`、`DS_NIGHT_QUIET`、`DS_WARMUP*`、`DS_EMBED_LOGIN`、`DS_SAVE_LOGIN_CREDENTIAL` 等）仅在首次初始化 `DEFAULTS` 时读取；已落盘到 `config.json` 的值优先，新部署请用配置文件/面板。

## 7. 与代码/验证的联动

- 新增/修改配置键：同步 `server/config.mjs#DEFAULTS`、`docs/CONFIGURATION.md`、`test/verify.mjs` 的 config 键清单（若有）、消费处（防封参数需同时映射到 `server/engine-http.mjs#abCfg` 与 `server/providers/manager.mjs#abConfig`）。
- 配置与状态文件的关系、各状态文件写入方见 [ARCHITECTURE.md](ARCHITECTURE.md) §6；防封参数原理见 [ANTI-BAN.md](ANTI-BAN.md)。

## 8. 访问控制与响应缓存（v4.7）

| 键 | 默认 | 说明 |
|---|---|---|
| `apiKeys` | `[]` | OpenAI 兼容接入密钥：`[{id,key,label,dailyQuota,rpm}]`。**为空 = 不鉴权**（保持本机旧行为）。非空时 `/v1/*` 与 `/v1beta/*` 必须带 `Authorization: Bearer <key>` 或 `x-api-key`；错误统一返回 JSON `401`。`dailyQuota`/`rpm` 为 0 表示不限。面板「渠道 → OpenAI 兼容接入密钥」可生成/轮换/删除，完整 key 只显示一次 |
| `responseCache.enabled` | `false` | 响应缓存开关：只缓存**非流式、无 tools、无图片、temperature≤0** 的 `/v1/chat/completions` 结果；命中回 `X-DSW-Cache: HIT` |
| `responseCache.ttlSec` | `300` | 缓存有效期（秒，1~86400） |
| `responseCache.maxEntries` | `200` | 最大缓存条数（1~5000，超出按 LRU 淘汰） |

- 缓存 key = `sha256(model + messages + max_tokens + stop + search_enabled + response_format)`；相同请求在 TTL 内直接复用，不消耗上游额度。
- 缓存只存在内存里，引擎重启即清空；`POST /admin/cache/reset` 可手动清空。
- 密钥计数（今日用量）落盘到状态目录 `api-key-usage.json`（0600），跨重启保留，按本地日期归零；每分钟计数只在内存（重启清零）。
