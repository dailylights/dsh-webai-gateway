# dsh-deepseek-web-v4

把 `chat.deepseek.com` 网页版反代成 OpenAI / Anthropic 兼容接口的 **DeepSeek Harness（DSH）插件**。无需 API Key、无需浏览器常驻，随 DSH 引擎自动启动，完整支持 V4-Flash / V4-Pro、联网、视觉，带多账号管理与**双智能路由（内容选模型 + 账号自动选择）**、AIMD 自适应防封，并内置可视化管理面板。

> ⚠️ 本项目以网页版登录态承载自动化请求，处于服务条款边缘地带，可能触发限流/禁言/封号。**仅供个人学习与本地便利使用，请用自己的小号验证，不要绑定主账号，不要暴露到公网。** 长期稳定调用请走官方 API（`api.deepseek.com`）。

---

## 能力

| 能力 | 说明 |
|---|---|
| **V4 模型族** | `deepseek-v4-flash`（极速）、`deepseek-v4-pro`（专家，1M 上下文）、`-search`（联网变体）、`deepseek-v4-flash-vision-exp`（视觉）；保留 `deepseek-chat/reasoner` 旧别名 |
| **① 内容自动路由** | `deepseek-auto` 按内容自动选模型：含图 → 视觉；时效问题 → 联网；复杂推理 → Pro；其它 → Flash。**独立开关 `autoRouter`** |
| **② 账号自动路由** | 每次请求按健康度/空闲时长从号池自动选最优账号，冷却/失效/禁言号自动退出、健康号不受拖累，同一会话粘在原账号。4 种策略（空闲最久优先/健康分/失败最少/轮询），**独立开关 `accountRouter`** |
| **双协议** | OpenAI `/v1/chat/completions` 与 Anthropic `/v1/messages`（含完整 SSE 事件流）；Claude 模型名自动映射到 V4 |
| **多账号管理** | 账号池轮换、429 长冷却退避（默认 5min，连续翻倍）、401 密码自动重登、禁言/封号自动避让、账号分组、设备指纹隔离、面板实时号池健康分 |
| **AIMD 自适应防封** | 命中真风控时该账号日预算 ×0.6 回撤，连续成功 30 次 +0.1 回补，有下限保护；技术性问题（PoW/token/网络）不回撤 |
| **工具调用** | function calling + DSML 标记 + 6 种自然格式兜底解析（移植自 ds-free-api，GPL-3.0） |
| **多模态图片** | 图片上传到网页版拿 `file_id`，视觉模型自动路由 |
| **随引擎启动** | 选中模型/首次请求自动拉起网关（autoStart），空闲自动休眠（idleStopMs） |
| **管理面板** | DSH 设置 →「DeepSeek 网页版 V4」：账号 / 登录 / 用量 / **模型·路由** / 运行 五个页签；双路由开关、策略选择、号池健康分与预算水位一目了然 |
| **防风控** | 三档传输层（真实浏览器 → curl_cffi JA4 对齐 → Node）、设备身份统一、人类节律、三级窗口限速、风控信号分类、会话复用、提示词压缩。详见 [防封调研与对比](./docs/ANTI-BAN-RESEARCH.md) |
| **可验证** | `node test/verify.mjs --full`：静态+单元+协议+网关+DSH 加载，84 项检查（51 单测） |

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

安装后**重启 DSH**，模型列表会多出 `DeepSeek 自动路由(推荐)`、`DeepSeek V4-Flash`、`DeepSeek V4-Pro` 等 8 个模型。

首次使用：设置 →「DeepSeek 网页版 V4」→「登录」→ 登录（打开浏览器），token 自动回填。

---

## 模型路由规则

选择 `deepseek-auto` 时：

| 请求特征 | 路由到 |
|---|---|
| 携带图片 | `deepseek-v4-flash-vision-exp` |
| 含"今天/最新/股价/天气/today/news"等时效词 | `deepseek-v4-flash-search`（复杂时 `-pro-search`） |
| 含"证明/深入分析/一步步/架构设计"等推理词，或超长上下文、≥20 个工具 | `deepseek-v4-pro` |
| 其它 | `deepseek-v4-flash` |

显式选择具体模型时默认尊重（智能升级 `smartUpgrade` 可在「运行」页开启）。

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
