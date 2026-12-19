# dsh-deepseek-web-v4

把 **DeepSeek / 豆包 / 千问 / Kimi / 腾讯元宝 / 讯飞星火** 六家网页版统一反代成 OpenAI / Anthropic 兼容接口的 **DeepSeek Harness（DSH）插件**。无需 API Key、无需浏览器常驻，随 DSH 引擎自动启动，带**跨渠道智能路由（判断模型可调）+ 双账号路由 + 文生图/识图 + 额度展示 + AIMD 自适应防封 + 实时总览面板**，并内置可视化管理面板。

> ⚠️ 本项目以网页版登录态承载自动化请求，处于服务条款边缘地带，可能触发限流/禁言/封号。**仅供个人学习与本地便利使用，请用自己的小号验证，不要绑定主账号，不要暴露到公网。** 长期稳定调用请走各平台官方 API。

---

## 能力

| 能力 | 说明 |
|---|---|
| **六渠道统一** | DeepSeek（V4 全族）+ 豆包 + 千问 + Kimi + 腾讯元宝 + 讯飞星火，共 31 个模型，全部注册进 DSH provider |
| **⓪ 跨渠道自动路由** | `auto` 模型按问题内容自动分配到合适渠道+模型：生图→生图渠道、识图→视觉模型、时效→联网、推理→推理模型。**独立开关 `crossRouter`** |
| **判断模型可调** | `routeJudge=rules`（零成本规则）/`llm`（用 `routeJudgeModel` 指定模型分类，失败自动回退规则）；`channelWeights` 调渠道偏好 |
| **① 内容自动路由** | `deepseek-auto` 按内容在 DeepSeek 内选模型（Flash/Pro/联网/视觉）。**独立开关 `autoRouter`** |
| **② 账号自动路由** | 每次请求按健康度/空闲时长从号池自动选最优账号，冷却/失效/禁言号自动退出，同一会话粘原账号。4 策略，**独立开关 `accountRouter`** |
| **图片生成/识别** | `/v1/images/generations` 文生图（豆包/元宝/千问/星火）；图生图与图片识别（vision 模型）；豆包/元宝支持 bridge 降级 |
| **双协议 + Responses** | OpenAI `/v1/chat/completions`、Anthropic `/v1/messages`（完整 SSE 事件流）、Responses `/v1/responses`（含 `previous_response_id` 续聊快照） |
| **严格模型模式** | `strictModel` 开启后，显式模型不可用返回 503（`STRICT_MODEL`）而非静默降级；响应头带 `X-DSW-Strict-Model` |
| **额度展示** | 每个渠道/账号后显示额度限制形态与本地用量；面板可添加任意渠道账号并标注额度上限 |
| **多账号管理** | 账号按渠道隔离；429 长冷却退避、401 自动重登、禁言/封号避让、设备指纹隔离、号池健康分 |
| **高级防封引擎（v4）** | 六类风控信号（技术/软限/硬限/疑似封禁/确证封禁/登录失效）各自独立动作；熔断器三态（CLOSED/OPEN/HALF_OPEN 单次探测）；三级配额（分/时/日）+ 账号级 RPM；失败退避；指纹与设备身份审计；夜间节律；全渠道覆盖 |
| **调度预设 + 自愈** | `balanced` / `anti_ban_first`（RPM 余量优先）/ `strict_interval`；Token 续期调度器（千问静默刷新，夜间跳过）；可选每日首请求探活；请求链路 ID + SSE 流式心跳 |
| **AIMD 自适应防封** | 命中真风控时账号日预算 ×0.6 回撤，连续成功 +0.1 回补；技术性问题不回撤；空流自动换号 |
| **模型别名/重定向** | `modelAliases` 把 `gpt-4o` 等客户端模型名映射到本插件模型，便于已有客户端无缝迁移 |
| **工具调用** | function calling + DSML 标记 + 6 种自然格式兜底解析 |
| **随引擎启动** | 选中模型/首次请求自动拉起网关（autoStart），空闲自动休眠 |
| **实时总览与指标（v4）** | 请求总数/成功率/延迟分位/Token；分渠道·分模型·分规则；最近请求流水（含请求 ID）；资源占用；风控信号计数、熔断三态、Token 续期、严格模式拒绝、设备身份覆盖率；渠道能力矩阵（含 OpenAI/Anthropic/Responses/Tools 协议列） |
| **管理面板** | DSH 设置 →「DeepSeek 网页版 V4」：**总览** / 账号 / 登录 / 用量 / **模型·路由** / **防封** / 运行 七个页签；总览看指标，模型·路由看双路由与渠道额度，防封看水位与指纹审计 |
| **资源占用** | 请求指标固定上限（40 条流水 + 200 延迟样本），无常驻定时器；元宝 QIMEI 签名模块 gzip + 惰性加载，包体约 3.5MB |
| **可验证** | `node test/verify.mjs --full`：静态+单元+协议+网关+总览指标+DSH 加载全量检查 |

---

## 安装

在 DSH 里打开「插件 → 安装插件」，粘贴：

```text
file:/绝对路径/dsh-deepseek-web-v4
```

或命令行：

```bash
dsh plugin --profile web add file:/绝对路径/dsh-deepseek-web-v4
```

安装后**重启 DSH**，模型列表会多出 31 个模型：`auto`（全渠道自动路由）、`deepseek-*`（V4 全族+旧别名）、`doubao/*`、`qwen/*`、`kimi/*`、`yuanbao/*`、`spark/*`。

**账号配置**：
- DeepSeek：设置 →「DeepSeek 网页版 V4」→「登录」→ 浏览器登录，token 自动回填。
- 其他渠道：设置 →「模型·路由」→「渠道与额度」→ 选择渠道 → 粘贴 token → 添加账号。
  - Kimi = kimi.com 的 `kimi-auth`；千问 = chat.qwen.ai 的 `access_token`；星火 = xinghuo.xfyun.cn 的 `ssoSessionId`；元宝 = `hy_token`；豆包 = `sessionid`。
  - 豆包/元宝签名可能被上游风控拦截：可自部署 doubao2api / yuanbao-openai-api，在「运行」页把 `doubaoBridgeUrl` / `yuanbaoBridgeUrl` 指向它的 `/v1`，走 bridge 模式。

---

## 模型路由规则

### 跨渠道自动路由（选 `auto`）

`auto` 模型按问题内容自动选渠道+模型（规则引擎零成本；也可在面板切到 LLM 判断并指定判断模型）：

| 请求特征 | 路由到（候选渠道，按可用性避让） |
|---|---|
| 明确生图意图（"画一只…"/"生成图片"） | `doubao/seedream`、`yuanbao/t2i`、`qwen/image`、`spark/draw` |
| 携带图片 / "识别/这是什么图" | 各渠道 vision 模型（豆包/千问/元宝/星火/Kimi） |
| 时效词（"今天/最新/股价/天气"） | 支持联网的模型（元宝 search、千问 plus、Kimi K2） |
| 复杂推理 / 长文 / 多工具 | 推理模型（Kimi K3、千问 Max、V4-Pro、豆包专家） |
| 其它 | 任一可用渠道的对话模型（空闲最久优先） |

无账号/被禁用的渠道自动避让；全部不可用时回退 DeepSeek。可用 `channelWeights` 调渠道偏好。

### DeepSeek 内部路由（选 `deepseek-auto`）

| 请求特征 | 路由到 |
|---|---|
| 携带图片 | `deepseek-v4-flash-vision-exp` |
| 时效词 | `deepseek-v4-flash-search`（复杂时 `-pro-search`） |
| 推理词 / 超长上下文 / ≥20 工具 | `deepseek-v4-pro` |
| 其它 | `deepseek-v4-flash` |

显式选择具体模型时默认尊重（智能升级 `smartUpgrade` 可在「运行」页开启）。

---

## 文生图

```bash
curl http://127.0.0.1:18081/v1/images/generations \
  -H 'Content-Type: application/json' \
  -d '{"model":"doubao/seedream","prompt":"画一只戴帽子的猫","size":"1024x1024"}'
```

`model` 也可填 `auto`，会按 `imageChannelOrder`（默认豆包→元宝→千问→星火）选第一个可用渠道。返回标准 OpenAI images 格式。

网关在响应头 `X-DSV4-Routed-Model` / `X-DSV4-Route-Rule` 中返回实际生效的模型与规则，便于观测。

---

## 双路由开关（相互独立，可任意组合）

在「模型·路由」页签顶部，两套路由各有独立开关：

| 开关 | 配置键 | 默认 | 关闭后行为 |
|---|---|---|---|
| ① 内容自动选模型 | `autoRouter` | 开 | `deepseek-auto` 退化为固定 V4-Flash；显式选的具体模型不受影响 |
| ② 账号自动路由 | `accountRouter` | 开 | 回退到旧的简单轮询（round-robin）选号 |
| AIMD 自适应预算 | `adaptiveBudget` | 开 | 日预算固定为 `dailyMsgs`，不随风控回撤 |

**账号路由策略**（`accountRouterStrategy`，开关②开启时生效）：

| 策略 | 行为 | 适用 |
|---|---|---|
| `idle-first`（默认） | 选空闲最久的账号，同等空闲比健康分 | 最像人、号池自然摊薄，推荐 |
| `health-first` | 选健康分最高的账号 | 某号状态不佳时优先用好号 |
| `least-fail` | 选失败次数最少的账号 | 有号刚出问题时的短期避让 |
| `round-robin` | 按账号库顺序轮询 | 兼容旧行为 |

无论哪种策略，**显式指定的账号**（`模型名@标签`）和**会话归属账号**都优先——保证同一网页会话不会被跨号打散。选号决策写入日志 `[account-router]`，面板「模型·路由」卡片实时显示每个号的健康分、可用状态与预算水位。

---

## 客户端接入

OpenAI 兼容客户端（Cursor / Cline / OpenAI SDK）：

```python
from openai import OpenAI
c = OpenAI(base_url="http://127.0.0.1:18081/v1", api_key="any")
print(c.chat.completions.create(
    model="deepseek-auto",
    messages=[{"role": "user", "content": "今天北京天气如何？"}],
).choices[0].message.content)
```

Anthropic 客户端（Claude Code 等）：

```bash
export ANTHROPIC_BASE_URL=http://127.0.0.1:18081/v1
export ANTHROPIC_API_KEY=any
# 模型填 deepseek-v4-pro 或任意 claude-* （自动映射）
```

模型列表：`curl http://127.0.0.1:18081/v1/models`

> 网关只监听 `127.0.0.1`。**不要**改成 `0.0.0.0` 暴露公网。

---

## 验证

```bash
node test/verify.mjs --full   # 需先安装 dsh 并 add 到 web profile
```

覆盖：manifest/许可证/YAML/全模块语法（L1）、路由与协议单测（L2）、Anthropic 网关集成（L3）、DSH dump-config 加载（L4）。L5（真实登录端到端）需你自己在环境里用小号实测。

---

## 许可证

**GPL-3.0-only**。因包含移植自 ds-free-api（GPL-3.0）的工具调用解析代码。详见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。
