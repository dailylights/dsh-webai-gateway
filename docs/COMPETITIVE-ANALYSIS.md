# 同类项目对比分析（v3.2 · 扩展调研）

> 调研时间：2026-12-19（v3.2 补充）。对比对象覆盖三层生态：
> ① **网页版反代 / free-api 系列**（与本插件同一技术路线）；② **LLM 网关 / 模型中转站**（New API、One API、LiteLLM 等）；③ **凭据池 / 调度型网关**（GPT-Load、CLIProxyAPI、sub2api 等）。
> 目的：逐项比对功能与**面板可观测性**，确认 dsh-webai-gateway 的覆盖度与差距，指导迭代。
>
> 本文外部项目结论保留 2026-12-19 的调研口径；本插件列已按当前 v4.6.2 代码校正：5 个可用渠道、29 个模型/别名，元宝代码保留但全链路封禁。

---

## 一、对比对象总览

### A. 网页版反代 / free-api（同路线）

| 项目 | 定位 | 语言 | 协议/形态 | 说明 |
|---|---|---|---|---|
| **dsh-webai-gateway**（本插件） | DSH 插件，5 渠道统一反代（元宝 v4.6.0 起封禁） | Node / DSH cordis | OpenAI + Anthropic，随引擎启动 | 跨渠道路由 + 双账号路由 + 防封引擎 + 原生面板 |
| LLM-Red-Team **free-api 系列**（deepseek / kimi / qwen / glm / spark / metaso / hailuo / step / emohaa 等） | 单平台网页版逆向 | TypeScript | OpenAI 兼容，Docker 独立部署 | 多 token 拼接（`TOKEN1,TOKEN2`）轮询；会话痕迹清理；流式/联网/识图 |
| **doubao-free-api / doubao2api** | 豆包全功能逆向 | Python | OpenAI 兼容 | 含生图/生视频/识图；部分渠道需专门签名 |
| **doubao-web2api** | 豆包网页 Playwright 驱动 | Python | OpenAI 兼容 | 浏览器自动化，资源重 |
| **Qwen2API**（社区多实现） | 千问三协议网关 | Go / FastAPI + React | OpenAI / Anthropic / Gemini | 多账号、额度、前端面板 |
| **Kimi2API** | Kimi Web 反代 | Python + React 面板 | OpenAI 兼容 | refresh token 刷新、账号池 |
| **yuanbao-openai-api** | 元宝纯 Node 协议（QIMEI 搬迁） | Node | OpenAI 兼容 | 官方智能体、生图 |
| **spark-free-api** | 星火网页逆向 | TypeScript | OpenAI 兼容 | ssoSessionId 多号 |
| **webai2api** | DeepSeek/智谱/Kimi/Qwen 四平台统一 | Python | OpenAI 兼容，可挂 Magpie | 多平台但无智能路由 |

### B. LLM 网关 / 模型中转站（自建分发）

| 项目 | 定位 | 语言 / 协议 | 核心能力 |
|---|---|---|---|
| **New API** | One API 分支，功能最全的中转站 | Go，OpenAI + Anthropic + Gemini 互转 | 渠道优先级/权重/重试、分组倍率、令牌额度、订阅、OAuth、用量日志、Web 控制台 |
| **One API** | 经典统一网关 | Go，OpenAI 兼容为主 | 用户/令牌/额度/渠道负载均衡、兑换码 |
| **LiteLLM** | 国际化网关 + SDK | Python，OpenAI 兼容 | 100+ 供应商、成本/延迟/负载路由、fallbacks、预算、护栏、虚拟 Key |
| **Portkey Gateway** | 面向生产的 AI 网关 | TypeScript，MIT | 路由/回退/缓存/护栏/可观测 |
| **sub2api** | 订阅共享与分发 | — | 订阅配额、限流、并发控制、支付后台 |
| **OmniRoute** | 多供应商自动路由网关 | npm / Docker | 大量 provider、多种路由策略、免费额度看板 |
| **AxonHub** | 高性能 AI 网关 | — | 多渠道 + 弹性调度 |
| **Magpie** | 面向编程工具的模型网关 | 桌面 | 菜单栏切换 Codex / Claude Code 等上游 |

### C. 凭据池 / 调度型网关（重账号/密钥管理）

| 项目 | 定位 | 核心能力 |
|---|---|---|
| **GPT-Load（2.0）** | 自托管 AI 网关，多凭据统一调度 | 加权轮询、重试、冷却、黑名单、会话亲和、健康判定、用量/成本/请求日志、AccessKey 分组、参数覆盖 |
| **CLIProxyAPI（CPA）** | 把 Codex / Claude 等订阅账号代理成 API | OAuth 订阅接入、凭据轮换、模型映射 |
| **gpt-load（1.x）** | OpenAI 兼容多密钥轮询 | 多目标负载均衡、智能拉黑（永久/临时错误区分）、实时监控、健康检查 |

---

## 二、核心功能矩阵（同路线：网页版反代）

图例：✅ 完整　🟡 部分/降级　❌ 不支持

| 功能 | 本插件当前（v4.6.2） | free-api 系列 | doubao2api | Qwen2API | Kimi2API | yuanbao | webai2api |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| 多平台统一（≥4 家） | ✅ 5 家可用（元宝封禁） | ❌ 各自独立 | ❌ | ❌ | ❌ | ❌ | ✅ 4 家 |
| OpenAI Chat Completions | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Anthropic Messages | ✅ | ❌ | 🟡 | ✅ | ❌ | ✅ | ✅ |
| 随宿主引擎启动（DSH） | ✅ | ❌ 独立进程 | ❌ | ❌ | ❌ | ❌ | 🟡 Magpie |
| 多账号池 + 轮换 | ✅ 5 个可用渠道 | 🟡 token 拼接 | ✅ | ✅ | ✅ | 🟡 | ✅ |
| 账号健康度/冷却/失效避让 | ✅ | 🟡 | 🟡 | ✅ | ✅ | 🟡 | ✅ |
| 设备指纹隔离 | 🟡 每账号 device_id + 自洽审计（不伪造指纹） | 🟡 | 🟡 | ✅ | 🟡 | ✅ QIMEI | ✅ |
| 工具调用（function calling） | ✅ | ❌ | ❌ | ✅ | ❌ | 🟡 | ✅ |
| 图片识别 / 图文对话 | ✅ 3+ 渠道 | 🟡 部分 | ✅ | ✅ | 🟡 | ✅ | 🟡 2 家 |
| 文生图 | ✅ 3 个可用渠道 | ❌ | ✅ | ✅ | ❌ | ✅ | ❌ |
| 图生图 / 图片编辑 | ✅ 豆包/千问 | ❌ | ✅ | ✅ | ❌ | ✅ | ❌ |
| 视频 / 音乐生成 | ❌ | ❌ | ✅ | ✅ 视频 | ❌ | ❌ | ❌ |
| 联网搜索 | ✅ | 🟡 部分 | 🟡 | ✅ | ✅ | ✅ | 🟡 |
| 思维链输出 | ✅ | ✅ 部分 | ✅ | ✅ | ✅ | ✅ | ✅ |
| 官方智能体接入 | ❌ 当前不可用（元宝实现保留但封禁） | 🟡 部分 | 🟡 bot_id | ❌ | ❌ | ✅ | ❌ |
| 内容级自动选模型 | ✅ 可配 | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| **跨渠道自动路由** | ✅ 独有 | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| **路由判断模型可调** | ✅ rules/llm | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| 账号级自动路由（双开关） | ✅ 独有 | 🟡 轮询 | 🟡 | 🟡 | 🟡 | 🟡 | 🟡 |
| 额度展示（每渠道/账号） | ✅ | 🟡 用量 | ❌ | 🟡 | 🟡 | ❌ | 🟡 |
| **AIMD 自适应预算** | ✅ 独有 | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| **三级配额（分/时/日）** | ✅ 独有 | 🟡 | ❌ | 🟡 限流 | 🟡 | ❌ | ❌ |
| **熔断绝对时钟（重启不加刑）** | ✅ 独有 | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| **风控信号分级（技术≠风控）** | ✅ 独有 | 🟡 | ❌ | ❌ | ❌ | ❌ | ❌ |
| **指纹自洽审计** | ✅ 独有 | ❌ | ❌ | 🟡 | ❌ | ❌ | ❌ |
| **夜间节律 + 失败退避** | ✅ | 🟡 夜间 | ❌ | ❌ | ❌ | ❌ | ❌ |
| 空流防线 / 自动故障转移 | ✅ | ✅ 粘性转移 | ❌ | 🟡 | ❌ | ❌ | ✅ |
| Web 管理面板 | ✅ DSH 原生 7 页签 | 🟡 部分 | ✅ | ✅ | ✅ | ❌ | 🟡 |
| refresh token 自动刷新 | ✅ 千问/Kimi | 🟡 部分 | ❌ | ✅ | ✅ | ❌ | ❌ |
| 账号级代理 IP | ❌ 仅文档提示，不内置代理池 | ❌ | ❌ | ✅ | ❌ | ❌ | ✅ |

---

## 三、网关 / 模型中转站能力对标

对照 New API / One API / LiteLLM / GPT-Load / Portkey 等分发层能力（与本插件定位不同：它们接官方 API，本插件反代网页版，但「运营能力」可互相对标）：

| 维度 | 中转站/网关的通用做法 | 本插件当前（v4.6.2） 现状 |
|---|---|---|
| 统一入口 + 模型目录 | `/v1/models` 列出全部模型与元数据 | ✅ `/v1/models` 输出 29 个模型/别名，含 channel / capabilities / contextWindow；面板「总览」展示模型目录与能力 |
| 模型重定向 / 别名 | New API 模型重定向、LiteLLM model alias | ✅ `modelAliases`，保留 `@账号` 后缀 |
| 多渠道/多上游调度 | 优先级 + 权重 + 重试 + 冷却 | ✅ 跨渠道内容路由（规则/LLM）+ 渠道权重 + 账号健康分与冷却 |
| 多密钥/多账号池 | GPT-Load 加权轮询、黑名单、会话亲和 | ✅ 账号路由 4 策略、会话粘原号、401 摘号、429 冷却、连续失败退避 |
| 分级限流 / 配额 | 令牌额度、分组倍率、RPM/TPM | ✅ 三级配额（分/时/日）+ AIMD 日预算（每号） |
| 健康检查 | /health、/stats、/blacklist | ✅ `/health`、`/admin/overview`、`/admin/metrics`、`/admin/routing`、`/admin/antiban` |
| 请求日志 / 观测 | 请求日志、Token、耗时、成功率 | ✅ v3.2 新增：请求总数/成功率/P50·P95/Token 累计/最近 40 条请求流水/分渠道·分模型·分规则统计 |
| 用量看板 | 趋势图、Top 模型/Key | ✅ 已有台账；v3.2 总览含分渠道流量占比条、请求类型、规则命中 |
| 成本估算 / 计费 | New API 倍率计费；LiteLLM 成本表 | ❌ 网页版无计费含义，不引入 |
| 参数覆盖 | GPT-Load 按协议/模型改写参数 | 🟡 仅联网开关、视觉适配、工具 schema 修补 |
| 多租户 / 用户体系 | New API 用户、令牌、分组、OAuth | ❌ 本地个人插件，不需要 |
| 缓存 | LiteLLM/Portkey 语义缓存 | ❌ 网页版会话本身有上下文，不做响应缓存 |
| 支付 / 充值 / 兑换码 | New API、sub2api | ❌ 非运营场景 |
| 部署形态 | Docker / 单二进制 | ✅ DSH 插件，随宿主启动、空闲休眠 |

**结论**：在「运营层通用能力」上，本插件已覆盖模型目录、重定向、调度、限流、健康检查、日志指标；有意不做的只有计费/多租户/缓存等与个人本地反代无关的模块。

---

## 四、面板可观测性对比（本轮重点）

| 信息展示项 | 同类常见面板（New API / GPT-Load / Kimi2API / Qwen2API） | 本插件当前（v4.6.2）「总览」 |
|---|---|---|
| 服务/引擎状态 | 部分有 | ✅ 引擎在线/休眠、版本、运行时长、端口 |
| 请求量 / 成功率 / 延迟分位 | GPT-Load 有请求日志与成功率 | ✅ 请求总数、成功率、平均延迟、P50、P95、最大延迟 |
| Token 累计 | GPT-Load 有 Token 分类 | ✅ prompt/completion 总量 |
| 分渠道流量 | 部分渠道列表 | ✅ 每渠道就绪度、账号数、请求数、成功率、平均耗时、流量占比条 |
| 分模型统计 | 部分 | ✅ byModel 统计（接口 `/admin/metrics`） |
| 路由规则命中 | ❌ 多数没有 | ✅ 规则命中次数与成功率 |
| 最近请求流水 | GPT-Load 请求日志 | ✅ 最近 40 条（时间/渠道/模型/规则/耗时/Token/错误），面板显示前 20 条 |
| 渠道能力矩阵 | ❌ | ✅ 5 个可用渠道 + 1 个封禁渠道 × 6 能力（对话/思考/联网/视觉/生图/图生图） |
| 模型目录 | New API 模型页 | ✅ 模型芯片列表 + 能力标签 + 上下文 tooltip |
| 资源占用 | GPT-Load 运行观测有限 | ✅ RSS/堆内存/CPU ms/Node/平台/PID/负载 |
| 号池健康 | GPT-Load 凭据健康 | ✅ 已有「模型·路由」号池健康 + 每号额度 |
| 防封状态 | ❌ 独有 | ✅ 已有「防封」页签（配额水位/熔断/退避/指纹审计） |
| 能力清单 / 亮点 | ❌ | ✅ 4 组功能清单 + 4 项差异化亮点 |

---

## 五、差距与取舍（保持「不损害核心功能 + 最小化资源占用」）

| 差距 | 取舍理由 |
|---|---|
| Gemini GenerateContent 协议 | 仅部分客户端使用；DSH 以 OpenAI/Anthropic 为主，新增协议收益低 |
| 视频/音乐生成 | 耗时高、失败率高，且非对话核心；同类 doubao2api 也标注未完全验收 |
| 非千问/Kimi 渠道的静默续期 | 千问/Kimi 已实现 token 续期；DeepSeek 可保存密码重登；豆包/星火只能预警并手动更新，元宝封禁 |
| 账号级代理 IP | 机房代理权重更差，且同 token 跨 IP 是强异常信号；保持设备指纹隔离 + 降频 |
| 计费/多租户/支付 | 个人本地插件无运营需求 |
| 响应缓存 | 网页版会话自带上下文，缓存收益低且占内存 |
| 参数覆盖规则引擎 | 现有联网开关 / 视觉适配 / 工具 schema 修补已覆盖主要场景，通用覆盖规则属低频 |

## 六、本版（v3.2）增量对标结论

1. **可观测性补齐**：新增内存态请求指标（固定上限，无常驻定时器，资源占用恒定）与「总览」页，使面板信息量对齐 GPT-Load 的用量看板 + New API 的模型/渠道管理。
2. **能力展示体系化**：渠道能力矩阵、模型目录、功能清单、差异化亮点全部进入面板，替代「只有文字说明」的旧形态。
3. **引擎休眠降级**：总览接口由引擎实时提供，引擎休眠时 gate 本地生成（标注「降级数据」），不额外拉起引擎，兼顾信息完整与资源占用。
4. **对比面扩展**：从 8 个项目扩展到 20+ 个（free-api 系列、New API/One API/LiteLLM/Portkey、GPT-Load/CLIProxyAPI/sub2api/OmniRoute/AxonHub/Magpie），并按「同路线 / 转发网关 / 凭据池」三层拆分对比。

---

## 七、调研来源

- kimi-free-api 与 free-api 家族：https://github.com/RipperTs/kimi-free-api 、https://github.com/LLM-Red-Team/deepseek-free-api
- doubao2api / doubao-web2api / yuanbao-openai-api / Qwen2API / Kimi2API / spark-free-api：各项目 GitHub 仓库 README
- New API / One API / LiteLLM 选型对比：https://router.one/zh/blog/one-api-vs-new-api-vs-litellm 、https://www.apiseven.com/ai-gateway-comparison
- GPT-Load 2.0：https://github.com/tbphp/gpt-load 、https://linux.do/t/topic/2843455
- 自建站点管理（CLIProxyAPI / Sub2API / AxonHub / OmniRoute / gpt-load / Magpie 等适配）：https://github.com/xiaosongfei/all-api-hub/blob/main/docs/docs/self-hosted-site-management.md
- AI API 网关横评：https://sanbot.top/reviews

## 迭代记录

- **v3.2**：面板新增「总览」页（实时指标、资源占用、渠道流量、能力矩阵、模型目录、能力清单、差异化亮点）；
  新增 `server/metrics.mjs` 请求指标（内存态固定上限）、`server/overview.mjs` 总览聚合；
  新增 `/admin/overview`、`/admin/metrics`、`/admin/metrics/reset` 与 gate `/overview`、`/metrics/reset`；
  对比文档扩展至三层生态 20+ 项目。
- v3.1：高级防封引擎（三级配额/熔断绝对时钟/失败退避/风控分级/指纹自洽审计/夜间节律），全渠道覆盖；
  模型别名/重定向；面板「防封」页签。防封升级为当时最重要工作。
- v3.0：新增 5 渠道（豆包/千问/Kimi/元宝/星火）+ 跨渠道自动路由 + 可调节判断模型 + 渠道额度展示；
  修复渠道账号隔离；QIMEI 模块 gzip 压缩；新增空流防线与自动故障转移。

## v4.0 对标补记（2026-12-19）

- 吸收 deepseek-web2api-free：Responses API + `previous_response_id` 续聊快照 → 本版新增 `/v1/responses`。
- 吸收 gemini-web2api-go：`strict_model` 明确报错 → 本版新增 `strictModel`（503 + `STRICT_MODEL`）。
- 吸收 ds-free-api：错误码语义化（USER_IS_BANNED / 50006 / 40012）与 device_id 硬信号 → 本版六类信号 + 设备身份审计。
- 吸收 OmniRoute / aegis-gate：熔断器三态 → 本版 CLOSED/OPEN/HALF_OPEN 单次探测。
- 吸收 aimod-cc/agent2api：账号级 RPM、调度预设、上下游请求 ID、流式心跳 → 本版 `perAccountRpm` / `routingPreset` / `X-DSW-Request-Id` / `streamHeartbeatMs`。
- 吸收 gemini2api：Cookie 自动续期思路 → 本版千问 token 续期调度器（夜间跳过、串行、失败标记 authExpired；不做浏览器新建与签到）。
