# 防封机制调研与同类项目对比（2026-12）

> 本文记录本插件防封设计的依据：DeepSeek 风控的分层原理、业界实测结论、同类方案对比，以及每一项如何落到本插件的代码里。全部基于公开资料（见文末来源），仅用于理解风险、降低误触发概率——**不能消除风险，逆向私有协议本身处于服务条款边缘**。

---

## 1. 封号是怎么发生的：分层模型

综合 DeepEtherProxy 的反封禁设计文档、百度开发者风控解析与多个社区实测，DeepSeek 的风控是多维信号融合判定，按「最容易触发 → 最不容易」排序：

| 层 | 判定依据 | 典型处罚 | 插件能否干预 |
|---|---|---|---|
| **行为层** | QPS、日调用量、并发数、会话创建频率、失败率 | 429 → 累积 → 封号（3 天起） | **能，收益最大** |
| **网络层** | IP / ASN 信誉、机房 IP、同一 IP 挂几十个 token | 验证码、限流 | 部分（本插件不做代理池，见 §4） |
| **指纹层** | TLS JA3/JA4、HTTP/2 vs 1.1、请求头集合与顺序 | 静默降级 / 挑战 | 部分（真实浏览器传输 + 头自洽） |
| **协议层** | PoW 挑战、必需请求头、业务码（40003/40301） | 单请求失败 | 能（已实现 PoW + 指纹头） |
| **内容层** | 滥用 / 敏感内容 | 直接封号 | 不能（由使用场景决定） |

**结论：行为层是主战场。** 请求节奏、会话模式、失败率、账号选择，比任何指纹技巧都重要。

---

## 2. 关键实测结论（用于定参数）

| 事实 | 来源实测 | 本插件的对应设计 |
|---|---|---|
| 同账号并发是负优化 | 6 并发 170s vs 串行 6s；DeepSeek 服务端同账号串行处理并额外惩罚 | `perAccountConcurrency=1` 强制，不给调大的口子 |
| 固定间隔 = 定时器特征 | 固定 8s 方差为 0，统计上可检出 | `sendGapMs~sendGapMaxMs` 随机区间（2500~4500ms） |
| 分/时/日三级配额 | 3/min、45/h、400/day；日总量是最易判「自动化」的启发式 | 30min 滚动窗口 + `dailyMsgs` 每日上限 + **AIMD 自适应回撤** |
| 429 后冷却 15 分钟 / 封号 6 小时 | 429 重试只会延长风控窗口 | `rateCooldownBaseMs` 默认 5min（连续翻倍，封顶 30min）；禁言按站点给的 `mute_until` |
| 风控信号必须分类 | 40301/INVALID_POW 是技术问题，不算风控；否则一次算法升级锁死所有号 | `classifyFailure()`：技术问题不回撤预算、不冷却；只有真风控才收紧 |
| 深夜匀速调用是强机器特征 | 01:00–07:00 真人睡觉 | `nightQuiet` + `humanGapPlan` 作息曲线放大夜间间隔 |
| 连续追问复用同一会话 | 每轮新建 `chat_session` 会留一堆「一句话会话」，很显眼 | `chatMap` 一条对话复用同一 web 会话；只发增量消息 |
| 会话属于账号，跨号续聊会失败 | `invalid chat session id` + 机器特征 | 会话亲和：`preferAccount=prev.accountId`，强制回原账号 |
| device_id 一号一指纹，共用会关联禁言 | 数美 SDK 生成，伪造会 `RISK_DEVICE_DETECTED`；多号共用 → `biz_code=5` | 每账号独立设备身份 `deviceIdFor(id)` + 采集真实页面指纹头，绝不伪造共用 |
| 软限流：受理但不出字，恢复可达数小时 | 频繁探针延长窗口；继续打会三级升级到强制下线 | 空流 3 次重试 + idle 超时；429 长冷却避免「继续猛打」 |
| 多号高频交替 = 多开小号特征 | 关联封禁可能波及全部账号 | 账号路由默认 `idle-first`（空闲最久优先），自然摊薄而非同时打高频 |
| 失败不重试（交给上层调度） | 网页通道是「省钱额度」不是可用性依赖 | 技术性失败快速失败；auth 复检后才原地重试，避免把好号标失效 |

---

## 3. 同类项目对比

| 项目 | 定位 / 协议 | 账号路由 | 防封亮点 | 本插件对标情况 |
|---|---|---|---|---|
| **DeepEtherProxy**（ANTIBAN 设计） | MaiBot 网页通道，Python | token 池轮换（二期） | 三级配额 + AIMD 自适应 + 夜间节律 + 风控信号分类 + 会话复用 20 次 + 失败不重试 | ✅ 三级配额、AIMD、夜间、风控分类、会话复用均已实现；token 池轮换 → 本插件的**账号级智能路由**（更完整） |
| **DeepSeek Browser Bridge**（djt889） | Chrome 真浏览器反代，OpenAI/Anthropic/Responses 三协议 | 空闲最久优先 + 失败摘号 + 自动复活 + 会话归属 | headed 静默窗口、每号独立 Chrome、空流三层防线、`biz_code 5/429` 长冷却 | ✅ 空闲最久优先（默认策略）、会话归属、失败/冷却避让、空流防线、长冷却均已实现 |
| **DS-Free-API / ds-free-proxy** | Rust/Node 网页反代，双协议 | 账号池 | device_id 一号一指纹、PoW、业务码分类 | ✅ 独立设备身份、PoW、指纹头自洽（真实浏览器传输） |
| **keb-ght/dsh-web-proxy** | DSH 插件，实验性 | 基础账号池 | 双协议 + 工具 6 格式兜底 + 多模态 | ✅ 双协议与工具调用解析为参考后独立实现（server/anthropic-protocol.mjs / server/tool-call-parser.mjs），并补齐工程化防封 |
| **irerc/dsh-deepseek-web** | DSH 插件，工程化主干 | 轮询 + 冷却避让 | 随机间隔、滚动限速、人类节律、429 退避、401 重登、指纹隔离 | ✅ 本插件直接 fork 它作为主干，保留全部防封能力并升级 |

**综合定位**：本插件 = irerc 的工程化主干 + keb 的双协议/工具/多模态 + DeepEtherProxy 的 AIMD/风控分类 + browser-bridge 的账号级智能路由/会话归属。在「防封维度覆盖度」上达到同类最全之一。

---

## 4. 明确不采用的「反封」手段（及其原因）

| 手段 | 不采用的原因 |
|---|---|
| 代理池换 IP | 机房 IP 权重更差；同一 token 短时间跨多个 IP/ASN 本身就是强异常信号 |
| 随机化 UA / 请求头 | 头之间必须自洽（UA 版本 vs sec-ch-ua），不一致比一致更可疑 |
| 伪造 device_id / 设备指纹 | 需真实浏览器上下文，伪造失败率高，一旦识别就是「作弊」定性 → 关联封号 |
| 多实例共用同一 token | 立刻制造并发与多 IP，等于主动触发行为检测 |
| PoW 抢跑 / 缓存堆量 | 让请求速率脱离节奏约束，等于绕过最重要的行为防线 |

这些不是「技术做不到」，而是**做了反而更容易被封**。真正有效的只有：把行为做像人 + 分摊到多账号 + 出问题就长冷却。

---

## 5. 本插件防封能力清单（代码落点）

| 能力 | 配置 / 代码 | 默认 |
|---|---|---|
| 账号级智能路由（4 策略） | `accountRouter` / `accountRouterStrategy` → `server/account-router.mjs` | 开 / idle-first |
| 内容级模型路由 | `autoRouter` → `server/auto-router.mjs` | 开 |
| 会话归属亲和 | `server.mjs` `preferAccount=prev.accountId` + `selectAccount(sessionAccountId)` | 强制 |
| AIMD 自适应日预算 | `adaptiveBudget` / `adaptiveBudgetFloor` → `server/adaptive-budget.mjs` | 开 / 60 |
| 风控信号分类 | `classifyFailure()` / `shouldReduceBudget()` | 技术信号不回撤 |
| 429 长冷却 | `rateCooldownBaseMs` → `request-mode.throttleBackoffMs()` | 5min（翻倍封顶 30min） |
| 随机发送间隔 | `sendGapMs~sendGapMaxMs` | 2500~4500ms |
| 三级窗口限速 | `rateWindowMs` / `rateMaxInWindow` + 每日 `dailyMsgs` | 30min/20 + 240/day |
| 人类节律（作息/打字/走神） | `humanRhythm` / `nightQuiet` → `human-rhythm.mjs` | 开 |
| 登录预热闲聊 | `warmup` / `warmupMsgs` | 开 / 2 |
| 401 自动重登 + token 复检 | `autoRelogin` + `probeToken` | 开 |
| 设备指纹隔离 | `deviceIdFor(id)` + 真实页面指纹头 | 一号一指纹 |
| 真实浏览器传输 | `transport` → `auto/browser/native/device` | auto（优先真浏览器） |
| 单账号串行 | `perAccountConcurrency=1` | 强制 |

---

## 6. 残留风险（必须知道）

1. **单账号 = 单点**：任何节流都只能降低概率，不能消除。网页版只是「省钱通道」，可用性应由官方 API 兜底。
2. **内容线无法干预**：提示词/生成内容过分类器，判定整个会话上下文；政治、违法、色情、自伤等类别触发直接封号，与请求节奏无关。本插件的「保险模式」只在提示词前插一段使用规范，**不能保证**模型不越界。
3. **上游协议随时变更**：PoW 算法、SSE 格式、工具标记任何一处改动都可能让插件整体失效。
4. **IP / ASN 信誉不可控**：机房 IP、代理出口的权重更差，这一层插件无能为力。

**建议**：只用自己注册的少量小号（2~4 个），控制频率、提示词多样化、避免深夜持续高频；把本插件当省额度工具，不要把关键业务押在它上面。

---

## 来源

- DeepEtherProxy `docs/design/ANTIBAN.md`（反封禁风险控制设计，2026-10）
- DeepSeek Browser Bridge README（多账号池 / 保号节流 / 风控识别，2026-12）
- 百度开发者中心《大模型服务风控趋严：账号封禁机制与合规使用解析》
- AI 百事知《DeepSeek 网页端被封号后怎么办：违规判定逻辑》（2026-12）
- DS-Free-API 账号准备教程（device_id / `RISK_DEVICE_DETECTED`，2026-09）
- irerc/dsh-deepseek-web `docs/DETAILS.md`（人类节律 / 429 退避实测）
