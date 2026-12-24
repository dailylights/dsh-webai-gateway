# HTTP API 参考（API）

面向客户端接入与维护者排障。所有监听均在本机回环：gate `127.0.0.1:18081`（`/v1/*` 代理到引擎、`/dsh-webai-gateway/*` 面板接口），引擎 `127.0.0.1:18082`（直接提供下列数据面与 admin 端点）。

- Base URL（OpenAI/Anthropic/Responses 客户端）：`http://127.0.0.1:18081/v1`（或 DSH 设置页展示的地址）
- 鉴权：**默认不校验密钥**（`apiKeys` 为空，保持本机零打扰）。在面板「渠道 → OpenAI 兼容接入密钥」添加 key 后，所有 `/v1/*` 与 `/v1beta/*` 必须带 `Authorization: Bearer <key>` 或 `x-api-key: <key>`，否则返回 **JSON** 格式的 `401`（`code=API_KEY_REQUIRED`）。可选按 key 设 `dailyQuota`（每日请求数）与 `rpm`（每分钟）。不要暴露到公网。
- 请求/响应均为 JSON（流式接口为 SSE）。编码 UTF-8。

## 1. 通用请求头

| 请求头 | 说明 |
|---|---|
| `Authorization` | 可选占位；内容不校验 |
| `content-type: application/json` | 必须 |
| `X-DSW-Request-Id` | 可选，≤64 字符；不传则网关生成 `req_<hex>`。会出现在响应头、metrics 最近流水与台账 |

## 2. 通用响应头

| 响应头 | 说明 |
|---|---|
| `X-DSW-Request-Id` | 本次请求链路 ID（贯穿 gate → 引擎 → provider → 台账 → metrics） |
| `X-DSW-Strict-Model` | `true`/`false`（当前配置 `strictModel`） |
| `X-DSW-Original-Model` | 客户端传入的原始模型（别名重写前） |
| `X-DSV4-Routed-Channel` | 实际渠道：`deepseek`/`doubao`/`qwen`/`kimi`/`spark`（元宝自 v4.6.0 封禁，不再出现） |
| `X-DSV4-Routed-Model` | 实际生效模型（别名/自动路由后的 id） |
| `X-DSV4-Route-Engine` | 路由引擎：`rules`/`llm`/`explicit`/`cross` 等 |
| `X-DSV4-Route-Rule` | 命中规则：`explicit`/`image`/`vision`/`search`/`complex`/`strict-reject` 等 |
| `X-DSV4-Account` | 多渠道网关实际账号（id）；DeepSeek 路径见 `X-DSW-Account`（`accountRouterHeader` 开时） |
| `X-DSW-Cache` | 响应缓存状态：`HIT`（命中，直接返回上次结果）/ `MISS`（未命中，已请求上游）；缓存关闭时不返回该头 |
| `X-DSW-Auth` | 配置了 `apiKeys` 时出现：`key`（本次带有效 key）；鉴权失败为 `required` |
| `X-DSW-Key-Id` | 本次使用的接入密钥 id（不含 key 本身），便于按 key 统计 |
| `Content-Type` | 流式：`text/event-stream; charset=utf-8`；普通：`application/json; charset=utf-8` |

## 3. 数据面端点

### 3.1 GET `/v1/models`

返回统一模型目录（29 个模型/别名；含 `auto`；元宝自 v4.6.0 封禁不再返回）。字段：`id/object/name/owned_by/channel/capabilities[]/contextWindow/metadata{thinking,search,vision}`。显式请求元宝模型会返回 `403 CHANNEL_BANNED`。

```json
{
  "object": "list",
  "data": [
    {
      "id": "doubao/seedream", "object": "model", "name": "豆包 · 豆包 文生图(Seedream)",
      "owned_by": "doubao-web", "channel": "doubao",
      "capabilities": ["imageGen"], "contextWindow": 4096,
      "metadata": { "thinking": false, "search": false, "vision": false }
    }
  ]
}
```

### 3.2 POST `/v1/chat/completions`（亦 `/chat/completions`）

OpenAI Chat Completions 兼容；支持流式/非流式、`messages`、`tools`（function calling）、`stream`、`search_enabled`。

请求字段（本网关关心的）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `model` | string | 省略默认 `deepseek-auto`；支持 `auto`、`deepseek-auto`、具体模型、别名 `modelAliases`、`模型@账号标签` |
| `messages` | array | OpenAI messages；`content` 可为 string 或 parts（`text`/`image_url`） |
| `tools` | array | OpenAI tools；DeepSeek 引擎完整支持 function calling（DSML/自然格式兜底） |
| `stream` | boolean | 默认 `true`（与 OpenAI 默认 false 不同，注意） |
| `search_enabled` | boolean | 覆盖联网开关（模型自带 `-search` 时始终开） |
| `max_tokens` / `temperature` | number | 透传给 Responses/Anthropic 桥；聊天上游以 prompt 模式为主，非硬约束 |

响应：

- 非流式：标准 `chat.completion` 对象，`choices[0].message`（可能含 `reasoning_content`、`tool_calls`）、`usage{prompt_tokens,completion_tokens,total_tokens}`。
- 流式：`data: {"id","object":"chat.completion.chunk","created","model","choices":[{"index":0,"delta":{...},"finish_reason":...}]}\n\n`，结束 `data: [DONE]\n\n`；末尾可能带一条 `choices:[]` 的 usage chunk。delta 可含 `content` / `reasoning_content` / `tool_calls`。
- **SSE 心跳**：流式响应头发出后，若增量间隔超过 `streamHeartbeatMs`（默认 15000ms，0 关闭），服务器写入注释行 `: ping\n\n`（客户端应忽略非 `data:` 行）。

示例：

```bash
curl -s http://127.0.0.1:18081/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"auto","stream":false,"messages":[{"role":"user","content":"你好"}]}'
```

### 3.3 POST `/v1/messages`（亦 `/messages`）— Anthropic Messages

把 Anthropic 请求翻译成内部 chat completion 回环调用，再翻译回 Anthropic 响应/SSE。支持 `model`、`system`、`messages`、`max_tokens`、`stream`、`tools`。

- 模型名：`claude-3-5-sonnet-*` 等会映射到 V4-Pro（见 `anthropic-bridge.mjs`）；也接受本插件模型 id。
- 流式事件：`message_start`、`content_block_start`、`content_block_delta`（`text_delta` / `thinking_delta` / `input_json_delta`）、`content_block_stop`、`message_delta`、`message_stop`。
- 非流式：`{type:'message', role:'assistant', content:[{type:'text', text}], usage:{input_tokens,output_tokens}}`。

### 3.4 POST `/v1/responses`（亦 `/responses`）— OpenAI Responses API

请求字段：

| 字段 | 说明 |
|---|---|
| `model` | 默认 `auto`；或具体模型 |
| `input` | 字符串，或 message/items 数组（`role`+`content`；content parts 支持 `input_text`/`text`、`input_image`、`image_url`）；支持 `function_call_output` / `function_call` |
| `instructions` | system 指令（内部提升为最前 system 消息） |
| `previous_response_id` | 取 `responses-map.json` 历史快照续聊（最多保留 100 条响应） |
| `tools` | `{type:'function', name, description, parameters}`（自动转 chat tools） |
| `stream` | `true` 时返回 SSE 事件流 |

响应（非流式 / `response.completed.response`）：

```json
{
  "id": "resp_xxxxxxxx",
  "object": "response",
  "created_at": 1760000000,
  "status": "completed",
  "model": "auto",
  "output": [{ "id": "msg_xxx", "type": "message", "status": "completed", "role": "assistant",
               "content": [{ "type": "output_text", "text": "你好", "annotations": [] }] }],
  "output_text": "你好",
  "usage": { "input_tokens": 11, "output_tokens": 7, "total_tokens": 18 },
  "previous_response_id": null
}
```

流式事件：`response.created`、`response.output_text.delta`（`delta`）、`response.output_text.done`、`response.completed`（或 `response.failed`），末尾 `data: [DONE]`。

### 3.5 POST `/v1/images/generations`（亦 `/images/generations`）

```json
{ "model": "auto", "prompt": "画一只戴帽子的猫", "size": "1024x1024", "search": false }
```

`model` 为 `auto` 时按 `imageChannelOrder`（默认 doubao→yuanbao→qwen→spark）选第一个可用渠道；带 `image`（URL / data URI）时优先图生图渠道，自动转 `/v1/images/edits`。`search: true` 可为豆包 Seedream 开启联网生图（`tools: [{type:'web_search'}]`）。响应标准 OpenAI images：`{created, data:[{url, revised_prompt}]}`。

### 3.6 POST `/v1/images/edits`（亦 `/images/edits`）

图生图 / 图片编辑，兼容 OpenAI SDK 的 `images.edit`（`multipart/form-data`）与 JSON：

```json
{ "model": "auto", "prompt": "改成水彩风格", "image": "https://example.com/cat.png", "size": "1024x1024" }
```

- `image` 必填，支持公网 URL 或 `data:image/...;base64,...`；multipart 上传的文件字段 `image` 会自动转成 data URI（上限 24MB）。
- `model=auto` 时按 `doubao → yuanbao → qwen` 顺序选第一个可用渠道，分别映射到 `doubao/seedream-edit`、`yuanbao/i2i`、`qwen/image-edit`。
- 响应与 `/v1/images/generations` 一致；不支持图生图的渠道返回 400 并列出可用渠道。

### 3.7 POST `/v1beta/models/{model}:generateContent` / `:streamGenerateContent` — Gemini 兼容

给只会说 Gemini 协议的客户端（Google GenAI SDK、部分 IDE 插件、LangChain 的 GoogleGenerativeAI 适配器）使用。网关把 Gemini 请求翻译成 OpenAI 对话请求，**复用同一条路由管线**（渠道选择、账号池、防封、缓存、API Key 全部一致），再把结果翻译回 Gemini 结构。

```bash
curl -s 'http://127.0.0.1:18081/v1beta/models/auto:generateContent' \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $DSW_KEY" \
  -d '{"contents":[{"role":"user","parts":[{"text":"你好"}]}]}'
```

支持：

| Gemini 字段 | 映射 |
|---|---|
| `systemInstruction.parts[].text` | 首条 `system` 消息 |
| `contents[].role` | `user` → user；`model` → assistant |
| `parts[].text` | 文本（`thought:true` 的思维链不回灌上下文） |
| `parts[].inlineData` | `image_url`（`data:<mime>;base64,...`）→ 走视觉模型 |
| `generationConfig.temperature/topP/maxOutputTokens/stopSequences` | `temperature/top_p/max_tokens/stop` |
| `tools[].functionDeclarations` | OpenAI `tools[]`；非流式响应里的 `tool_calls` 会翻译成 `functionCall` parts |

响应：`{candidates:[{content:{role:'model',parts:[...]},finishReason,index}],usageMetadata:{promptTokenCount,candidatesTokenCount,totalTokenCount},modelVersion}`。
`:streamGenerateContent` 返回 SSE：每个 `data: {json}` 是一条增量，最后一帧带 `finishReason` 与 `usageMetadata`（不发 `[DONE]`）。

明确不支持（返回 400/501，而不是假装成功）：`candidateCount>1`、`safetySettings` 语义、grounding、Files API。模型名只接受本网关认识的 id（如 `deepseek-v4-flash`、`doubao/chat`）；`gemini-*` 等外部名字统一走 `auto` 路由。

### 3.8 GET `/health`

轻量：`{ok:true, busy, queued, uptime, engine:'http', channels:[...], accounts:[...]}`；`?deep=1` 额外返回 `loggedIn` 与浏览器 `detail`。

## 4. 错误格式

统一为：

```json
{ "error": { "message": "人类可读原因", "type": "invalid_request_error|server_error|model_unavailable|rate_limit", "code": "STRICT_MODEL|AB_QUOTA|..." } }
```

常见状态/码：

| 状态 | code / 场景 | 说明 |
|---|---|---|
| 400 | 参数/未知渠道（非 strict） | 请求体不合法、未知模型（非 strict 时未必报错） |
| 401 | `API_KEY_REQUIRED` / `API_KEY_INVALID` | 已配置 `apiKeys` 但请求没带或带错 key；**响应体一定是 JSON**（不会出现纯文本 `unauthorized`） |
| 401 | 无可用账号 / 凭证失效 | 例：`kimi 无可用账号（请先在面板添加该渠道账号）`；DeepSeek 登录失效 |
| 429 | `API_KEY_QUOTA` / `API_KEY_RPM` | 该 key 今日额度用完 / 触发每分钟上限；带 `Retry-After` |
| 429 | `AB_QUOTA` / 限流 / 冷却 | 本地防封配额阻止或上游限流；面板/指标可查原因 |
| 502 | 上游错误 / 内部调用失败 | 协议桥内部回环失败等 |
| 503 | `STRICT_MODEL` | `strictModel=true` 且显式模型不可用/未知/渠道停用：不静默降级 |

`/v1beta/*`（Gemini）的错误体是 Gemini 结构：`{"error":{"code":401,"message":"...","status":"UNAUTHENTICATED","details":[{"reason":"API_KEY_REQUIRED"}]}}`。

> 流式请求若在响应头已发出后出错：DeepSeek 路径写错误内容并结束；多渠道路径写一条 `content: "[错误] ..."` 的 chunk（`finish_reason:'error'`）后发 `[DONE]`，不挂起连接。

## 5. 引擎 Admin 端点（默认 `http://127.0.0.1:18082`）

| 方法 | 路径 | 返回摘要 |
|---|---|---|
| GET | `/admin/overview` | 总览：`meta`（version/gateway/engineOnline/port）、`summary`（渠道/账号/请求/成功率/延迟/Token/deviceCoverage/strictRejections/refresh/openCircuits）、`resource`（内存/CPU/PID/负载）、`metrics`（byChannel/byModel/byRule/byKind/latency/recent/riskSignals/refresh/strictModelRejections/circuitStates/deviceAudit）、`routing`（开关/预设/strictModel/ruleStats）、`channels[]`（就绪度/模型/流量）、`capabilityMatrix[]`（flags + protocols）、`modelCatalog[]`、`antiban`（冷却/疑似/指纹审计/设备审计/熔断三态）、`features`、`highlights` |
| GET | `/admin/metrics` | 原始指标快照（同上 metrics + circuitStates/deviceAudit） |
| POST | `/admin/metrics/reset` | `{ok:true}` 清空内存指标 |
| GET | `/admin/routing` | 路由状态：`modelRouter/accountRouter/crossRouter/channels/accounts`（含 health/failures/cooldown/budget） |
| GET | `/admin/channels` | 渠道 + 账号额度总览（`mode/accounts/quotaTotal/quotaUnit/cooldownUntil` 等；不含 token） |
| GET | `/admin/antiban` | 防封状态：`enabled/defaults/accounts{s...}/fingerprintAudit/builtinAudit` |
| POST | `/admin/antiban/reset` | body `{accountId?}`（缺省/空 = 全部重置） |
| POST | `/admin/refresh-tokens` | 手动跑一次 token 续期 tick；返回 `{ok, skipped?, checked, refreshed, failed}` |
| GET | `/admin/usage` | `usage.json` 内容（DeepSeek 用量累计） |
| GET | `/admin/sessions` / POST `/admin/sessions/purge` | 浏览器登录会话列表 / 清理痕迹 |
| GET | `/admin/state` | 浏览器引擎状态（browser 模式用；http 引擎返回轻量状态） |
| GET | `/admin/cache` | 响应缓存：`{config, hits, misses, stores, evictions, bypass, size}` |
| POST | `/admin/cache/reset` | 清空缓存与计数 |
| GET | `/admin/apikeys` | 接入密钥快照：`{required, day, keys:[{id,label,masked,dailyQuota,rpm,usedToday}]}`；**只回掩码** |

所有 admin 返回**不含 token/cookie/密码**。

## 6. 面板后端端点（DSH 宿主前缀 `/dsh-webai-gateway`，同源）

面板 `lib/client.js` 全部通过 `api('/xxx')` 请求；JSON `{ok, ...}` 或业务对象，失败 `{ok:false, message}` / HTTP 4xx-5xx。

| 类别 | 端点（GET 除标注 POST 外） |
|---|---|
| 状态/总览 | `/state`、`/overview`（引擎在线取实时，休眠本地降级）、`POST /metrics/reset`、`/runtime`、`/ledger?hours=24`、`/diagnostics?verify=1` |
| 路由/渠道 | `/routing`、`/channels`、`POST /channels/account/add`（`{channel,token,label,cookie?}`）、`POST /channels/account/update`（`{id,quotaTotal?,quotaUnit?,label?}`）、`/antiban`、`POST /antiban/reset` |
| 账号/分组 | `/groups`、`POST /groups/create|rename|delete`、`POST /accounts/export|import|purge|check-all|bulk|reorder|duplicates/merge`、`/accounts/duplicates` |
| 登录 | `POST /login/embed|browser|password|password/batch|email|verify|token|token/batch|mfa/send|mfa/verify|apple`、`POST /login/guided/start`（`{channel,label?}` 打开可见浏览器窗口，扫码/验证码由用户完成）、`GET /login/guided/status?id=`、`POST /login/guided/cancel`、`GET /login/guided/list`、`GET /login/guided/supported`（本机浏览器/图形界面可用性）、`/login/sessions`、`POST /login/restore|sessions/forget`、`/apple` |
| 接入密钥（v4.7） | `GET /apikeys`（掩码 + 今日用量）、`POST /apikeys`（`{action:'create'\|'rotate'\|'delete'\|'update', ...}`；完整 key 只在 create/rotate 响应里返回一次） |
| 引擎/运行 | `POST /engine/start|stop`、`/browser/engine`、`POST /browser/engine/install|remove`、`POST /transport/probe|probe-native` |
| 配置/维护 | `POST /config`（合并 patch 写 `config.json`）、`POST /config/reset`、`POST /usage/reset`、`POST /reset-trace`、`POST /factory-reset`、`/update/check`、`POST /update/install` |
| 签到（v4.4） | `GET /checkin/status`（能力矩阵 + 各账号今日状态 + 最近记录）、`POST /checkin/run`（立即执行，可带 `{id}` 或 `{channel}`；需先在配置开启 `autoCheckinEnabled`） |
| 接入与诊断（v4.3） | `GET /connect/snippets?model=`（客户端接入片段）、`GET /traces?q=&channel=&ok=`、`GET /traces/<id>`、`POST /traces/clear`、`GET /transport/health`、`GET /backpressure`、`GET /compliance`、`POST /compliance/ack`、`GET /auth/status`、`POST /auth/refresh`（可带 `{id}` 单账号）、`GET /security/audit`、`POST /security/harden`、`GET /strategies` |
| 诊断回传 | `/telemetry/status`（回传与更新检查状态、通道链与故障转移开关）、`/telemetry/preview`（待回传脱敏报告预览，含 `ux` 聚合）、`POST /telemetry/upload`（立即回传；可传 `{"target":"github\|gitee\|webhook"}` 指定单通道）、`POST /telemetry/clear`（清空待回传队列）、`/support/bundle`（下载脱敏诊断包）、`GET /ai-install-prompt`（获取 AI 自主安装提示词） |
| 体验洞察与反馈 | `/insights?window=day\|week\|all`（健康度/成功率/延迟/渠道/功能使用/Markdown 报告）、`/insights/report`（下载报告）、`POST /insights/reset`（清空洞察）、`POST /feedback`（提交 1–5 星脱敏反馈）、`POST /feedback/clear`（清空反馈） |
| 检查更新 | `/update/status`（自动检查开关、周期、上次结果、主/备仓库地址）、`/update/check`（手动检查，GitHub 主仓库优先、Gitee 备用回退，只读不自动安装） |

> `/config` 是整体合并写：面板发 `{...cfg, ...patch}`；外部脚本调用建议先 GET `/state` 取 `config` 再合并后 POST。

## 7. 面板与外部客户端示例

```bash
# 查看路由/号池健康
curl -s http://127.0.0.1:18081/dsh-webai-gateway/routing | head -c 400

# 查看总览摘要
curl -s http://127.0.0.1:18081/dsh-webai-gateway/overview | head -c 400

# 手动触发一次 token 续期检查
curl -s -X POST http://127.0.0.1:18081/dsh-webai-gateway/refresh-tokens
```

OpenAI SDK / Cursor / Cline 等把 Base URL 设为 `http://127.0.0.1:18081/v1`，API Key 填任意非空字符串即可。详见 [OVERVIEW.md](OVERVIEW.md) 的路由与客户端接入章节。
