# 防封机制与参数（ANTI-BAN）

> 目标：在不伪造底层指纹、不使用代理池的前提下，让请求画像更接近“一个正常使用网页版的人”，并在触发风控时快速隔离、延迟封禁到达、封禁后快速恢复。
> **防封只能降低概率，不能消除风险。** 请只用小号、不暴露公网、避免机房 IP。

## 1. 设计原则

- **行为层 > 网络层 > 指纹层 > 协议层**：账号级风控主判据是频率、体量、作息、并发，其次才是 TLS/UA 等指纹。
- **一致性优于随机化**：跨层不一致（UA 与 ClientHints、时区与地区、平台与 navigator.platform）比“随机值”更可疑；本插件只做自洽审计与提示，不伪造、不随机化。
- **技术错误 ≠ 风控**：PoW 过期、签名失败、token 失效、网络/5xx 不计入风控、不回撤预算、不冷却账号。
- **每个机制可观测**：全部落入 metrics（`/admin/metrics`）、台账（`ledger/`）与面板水位（总览/防封页）。

## 2. 六类风控信号 → 六种动作（`server/anti-ban-engine.mjs`）

| 信号 | 判定线索（示例） | 动作 |
|---|---|---|
| `technical` | 40301 / INVALID_POW / 网络错误 / 5xx | 不退避冷却、不换号、不标记账号；轻微退避间隔（×1.25） |
| `soft_rate` | 空流、429 且带 `Retry-After`、配额词、普通 403 | 软限流冷却 `cooldownRateMs`（15min）× 连续命中倍数（≤4）；换号 |
| `hard_rate` | 429 无 Retry-After、403 带限流语义、40029 | 硬限流冷却 `hardRateCooldownMs`（30min）× 命中倍数（≤3）；AIMD ×0.6 回撤 |
| `ban_suspected` | 封禁/禁言/风险设备关键词（无确证码） | 冷却 6h（`cooldownBanMs`）；`suspectedBan=true`；连续失败达 `banAfterFails` 也升级 |
| `ban_confirmed` | biz_code `10` / `50006` / `40012`、`USER_IS_BANNED`、永久封禁 | **永久摘除**：不自动恢复，`acquire` 永久拒绝，选号自动跳过 |
| `auth_expired` | 401 / `INVALID_TOKEN` | 停止轮询、标记 `authExpired`，进入 autoRelogin / 手动重登 |

所有风控信号计数进入 metrics `riskSignals`，总览页实时展示。

## 3. 熔断器三态（替代单一冷却时钟）

| 状态 | 行为 | 进入 | 退出 |
|---|---|---|---|
| `CLOSED` | 正常放行 | 初始 / 探测成功 | 命中 soft/hard/ban 信号 |
| `OPEN` | 拒绝并快速失败，返回剩余冷却 | 命中风险信号，`cooldownUntilWall = now + cooldown` | 绝对时钟到期 → `HALF_OPEN` |
| `HALF_OPEN` | 仅放行**单次探测**请求（其余请求拒绝） | `OPEN` 到期（或探测超时 2min 后重试） | 成功 → `CLOSED`；失败 → `OPEN` 且冷却 ×1.5 |

- 冷却使用**绝对时钟**持久化（`antiban-engine.json`），重启不加刑、不重算整段。
- 成功一次即清零冷却、退避折半、熔断回 `CLOSED`。
- 面板「防封」页展示 CLOSED/OPEN/HALF_OPEN 计数与每号状态；`/admin/metrics` 汇总到 `circuitStates`。

## 4. 三层限流 + 自适应预算

| 层 | 参数（默认） | 说明 |
|---|---|---|
| 分钟配额 | `abMaxPerMinute=3` | 全局三级配额最强约束，挡突发；满则**有界等待** `abQuotaWaitMaxMs=25000`，超时直接失败不硬闯 |
| 小时配额 | `abMaxPerHour=45` | 覆盖真人持续对话 |
| 日配额 | `dailyMsgs=240`（`maxPerDay`） | 每账号 24h；日级打满直接拒绝（不等一天） |
| 账号级 RPM | `abPerAccountRpm=20`（账号 `rpmLimit` 可覆盖） | 独立于三级配额；`rpmUsed/rpmLimit` 在封禁页展示 |
| AIMD 日预算 | `adaptiveBudget=true`，`adaptiveBudgetFloor=60` | 命中真风控 ×0.6 回撤，连续成功 30 次 +0.1 回补；技术错误不回撤 |
| 滚动窗口 | `rateWindowMs=30min` / `rateMaxInWindow=20` | 超限即长休到最老请求滑出 |
| 429 冷却基数 | `rateCooldownBaseMs=5min`（连续翻倍，封顶 30min） | 旧 40s 行为可设 40000 复原 |
| 夜间节律 | 01:00–07:00 配额 ×0.25（`nightQuiet=true`） | 深夜匀速=强机器特征 |
| 人类节律 | `humanRhythm=true` | 间隔按本轮字数加“打字时间”、深夜拉长、小概率走神停顿、24h 上限 |
| 并发 | 全局 `maxConcurrency=4`；单账号强制 `1` | 双窗口并发是最硬封号诱因，不提供调大入口 |
| 新号预热 | `warmup=true`，`warmupMsgs=2` | 首次发消息前先自然闲聊两句（空闲后台补，不阻塞首条） |

## 5. 调度预设与账号路由

- 策略 `accountRouterStrategy`：`idle-first`（默认）/ `health-first` / `least-fail` / `round-robin`。
- 预设 `routingPreset`：`balanced`（默认，空闲+健康+RPM 余量）/ `anti_ban_first`（RPM 余量优先，接近账号 RPM 上限的号降权）/ `strict_interval`（最久未用优先）。
- 会话亲和：同一网页会话固定回原账号（跨号会 `invalid chat session` 且是机器特征）；显式 `模型@标签` 优先。
- 默认 `autoSwitch=false`：失败不自动换号（多号短时交替活跃反而像“多开小号”），需要时可手动开启。

## 6. 指纹与设备身份审计

- **指纹自洽审计**（只审计不伪造）：UA 的 Chrome 版本 ↔ `Sec-CH-UA`；UA 系统 ↔ `navigator.platform` ↔ `Sec-CH-UA-Platform`；`deviceMemory ≤ 8`；时区与语言地理合理；同时展示内置直连请求头基线自洽结果。
- **设备身份独立性审计**（`device.mjs`）：每个账号应有独立 UUID v4 `device_id`（存 `devices.json`）；审计输出 `independent / shared / missing` 与覆盖率，面板「防封」页列出每号状态；删除/清空账号时同步清理 device_id，避免“删除再导入”身份混用。
- 缺少 `device_id` 的账号上游可见性更高，建议重新登录生成独立身份；`shared` 表示多号共用同一 device_id，建议对相关号「清除设备痕迹」重新分配。

## 7. 自愈：Token 续期与每日探活

- **续期调度器**（`token-refresh.mjs`）：支持静默续期的渠道（当前：千问 `GET /api/v2/auths/refresh`）在过期前 `refreshLeadMs=10min` 触发；夜间 01–07 跳过；串行执行；失败不删号，标记 `authExpired` 并计数；引擎启动时自动运行，`POST /admin/refresh-tokens` 可手动触发。
- **每日首请求探活**（`daily-probe.mjs`，`dailyProbe=false` 默认关）：每天首次使用账号前 `probeToken`，失效直接跳过并摘除。
- 不默认开启自动签到/余额领取（v4.4 提供可选开关，默认关闭；开启会引入额外定时请求节律，与低活跃可解释目标冲突，请自行权衡）。

## 8. 面板与观测

| 位置 | 内容 |
|---|---|
| 总览 | 六类风控信号计数、熔断三态、Token 续期成败、设备独立覆盖率、严格模式拒绝、最近请求流水（含请求 ID） |
| 防封页 | 引擎开关、分钟/小时上限、熔断三态统计、设备身份审计、指纹审计、每号配额水位/RPM/退避倍数/信号/circuit/冷却剩余、重置防封 |
| 模型·路由 | 调度预设、账号路由策略、AIMD 开关、严格模型模式 |
| 端点 | `GET /admin/overview`、`GET /admin/metrics`、`POST /admin/antiban/reset`、`POST /admin/refresh-tokens` |

## 9. 明确不采用

| 做法 | 不采用原因 |
|---|---|
| 代理池 / 住宅代理 / IP 轮换 | 机房 IP 权重更差；同 token 短时跨 IP 是强异常信号；且引入外部依赖 |
| 随机化 UA / TLS 指纹 / WebRTC | 跨层不一致比一致更可疑；只做自洽审计 |
| 伪造设备指纹 / 注入伪造底层参数 | 失败即被定性为“作弊”；本插件保持真实传输层 |
| 自动签到 / 余额领取 | 默认关闭；开启后引入额外定时请求节律，与低活跃可解释冲突（详见 CHECKIN.md） |
| 调高参数到无法观测 | 每个参数都对应指标/台账/面板水位；无法观测的“更安全”是伪安全 |
