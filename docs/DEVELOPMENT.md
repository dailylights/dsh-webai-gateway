# 开发与调试指南（DEVELOPMENT）

面向需要在本地改代码、加渠道/模型/协议、排查线上问题的开发者。先读 [ARCHITECTURE.md](ARCHITECTURE.md) 与 [../CONTRIBUTING.md](../CONTRIBUTING.md)。

## 1. 环境与命令

| 需求 | 说明 |
|---|---|
| Node.js | >= 22（ESM，无构建步骤，运行时零 npm 依赖） |
| DSH CLI | 可选，`0.3.x`，仅用于 L4 `--full` 与真实 Web UI 验证 |
| 浏览器 | 可选：`auto` 传输层优先真实 Chromium（`browser`），其次 `native`（curl_cffi），最后 `node` |

```bash
node test/verify.mjs             # 快速：L1 静态 + 自动发现全部 test/*.test.mjs（无需 DSH）
node test/verify.mjs --full      # 全量：额外真实 dsh --dump-config（需先准备 profile，见下）
node --test test/v4-upgrade.test.mjs          # 单个测试文件
node --test --test-name-pattern="熔断器" test/v4-upgrade.test.mjs
```

`verify --full` 的 L4 使用 `DSH_VERIFY_HOME`（默认 `/tmp/dsh-verify-home-webai`）作为 `DSH_HOME` 调 `dsh --profile web --dump-config`，因此需要该 profile 已安装本包：

```bash
export DSH_VERIFY_HOME=/tmp/dsh-dev-home
rm -rf "$DSH_VERIFY_HOME"
DSH_HOME="$DSH_VERIFY_HOME" dsh plugin --profile web add "$PWD"
DSH_HOME="$DSH_VERIFY_HOME" node test/verify.mjs --full
```

## 2. 本地直接运行引擎

不经过 DSH，用临时状态目录启动网关进程，适合调 API / 协议 / 脚本：

```bash
rm -rf /tmp/dsv4-dev && mkdir -p /tmp/dsv4-dev
DSH_WEBAI_GATEWAY_STATE=/tmp/dsv4-dev \
DSH_WEBAI_GATEWAY_PORT=19181 \
node server/server.mjs
# 日志：/tmp/dsv4-dev/engine.log（同时输出到 stdout）
```

> 注意：直接启动的是**引擎**（`server/server.mjs`），它监听 `DSH_WEBAI_GATEWAY_PORT`；在 DSH 插件模式下这个变量被 gate 设为 `ENGINE_PORT`（默认 18082），gate 自己监听 18081 并代理 `/v1/*`。

冒烟（无账号也可工作）：

```bash
curl -s http://127.0.0.1:19181/health | head -c 300
curl -s http://127.0.0.1:19181/admin/overview | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(Object.keys(JSON.parse(s))))"
curl -s http://127.0.0.1:19181/v1/models | head -c 300
```

模拟「严格模型模式」拒绝（无需真实 token）：

```bash
echo '{"strictModel":true}' > /tmp/dsv4-dev/config.json
curl -s -i -X POST http://127.0.0.1:19181/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"kimi/k2","messages":[{"role":"user","content":"hi"}]}'
# 期望 503 + code=STRICT_MODEL + X-DSW-Strict-Model: true + X-DSW-Request-Id
```

本地配置放在 `$DSH_WEBAI_GATEWAY_STATE/config.json`（自动与 `DEFAULTS` 合并）。账号/防封状态也在该目录，可随时删目录重置。

## 3. 真实 DSH Web / 面板 UI 调试

```bash
export DSH_HOME=/tmp/dsh-ui-dev
rm -rf "$DSH_HOME"
dsh plugin --profile web add "$PWD"
DSH_WEBAI_GATEWAY_PORT=19181 dsh --profile web --no-open --port 38499
```

- 启动日志会打印带 token 的 URL：`http://127.0.0.1:38499/?token=...`，浏览器打开一次写入 cookie。
- 左栏「插件」组 → **AI 网关**；或 设置 →「网页版 AI 网关」。
- 启动图/客户端 bundle 可静态核查：
  - 首页 HTML 内含 `__DSH_BOOT__`，其中应有 `{"id":"dsh-webai-gateway","url":"plugins/??dsh-webai-gateway/client.js&rev=..."}` 与 `inject` 列表；
  - 请求该 URL 应返回 200 且内容含 `dsw-v4-panel` / `sidebar.panellist`。

无头 Chromium 自动化（本机已装 Playwright 时可用；参考脚本）：

```js
import { chromium } from 'playwright';
const page = await (await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true })).newPage();
await page.goto(tokenUrl, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(4000);
// 处理首次弹窗（Escape），点击左栏入口（移动端可能需先展开 sidebar）
await page.evaluate(() => document.querySelector('button[aria-label="AI 网关"]')?.click());
// 断言：文字含「运行总览」「返回会话」，7 个 .dswx-tab；375px 下 scrollWidth === clientWidth；console error 为 0
```

## 4. 调试环境变量

| 变量 | 作用 |
|---|---|
| `DSH_WEBAI_GATEWAY_STATE` | 状态目录覆盖（强烈建议本地/测试使用临时目录） |
| `DSH_HOME` | DSH 根目录（默认 `~/.dsh`），状态默认在其 `storages/dsh-webai-gateway` |
| `DSH_WEBAI_GATEWAY_PORT` / `DSH_WEBAI_GATEWAY_ENGINE_PORT` | gate / 引擎端口（默认 18081 / 18082） |
| `DSH_WEBAI_GATEWAY_LOGIN_PORT` | 登录辅助代理端口（默认 18090；旧 `DSH_DEEPSEEK_LOGIN_PORT` 兼容） |
| `BRIDGE_STATE_DIR` | `server.mjs` 的 `chat-map.json` 位置覆盖 |
| `DSW_REFRESH_CHECK_MS` | token 续期调度器检查间隔（默认 60000，最小 5000） |
| `DSW_DEBUG_STREAM=1` | 日志打印上游流式增量（text/reasoning 预览） |
| `DSW_DEBUG_RAW=1` | 日志打印原始流块（截断 300 字符） |
| `DSW_DEBUG_JSON=1` | 日志打印 API 格式 JSON 解析前后摘要 |
| `DSW_DUMP_PROMPT=<file>` | 把本次构造的 prompt 写到文件（**含对话内容，勿提交**） |
| `DSW_SELFTEST_PROMPT=<json>` | 不监听端口，只跑 prompt/tool 解析自检（见 `server.mjs` 底部） |
| `DSW_BROWSER_PATH` / `DSW_BROWSER_HEADED=1` | 指定浏览器路径 / 有头模式调试 browser 传输 |
| `DSW_CONTEXT_WINDOW` | 覆盖上下文窗口（默认 131072） |
| `DSW_HUMAN_TOOL_HEAD` / `DSW_HUMAN_TOOL_TAIL` | 工具结果在 human prompt 中保留的头/尾字符 |
| `DSW_IMPERSONATE` | native 传输 curl_cffi impersonate 目标（默认 `chrome131`） |
| `DSH_TZ` / `TZ` | 设备时区覆盖（IANA 名，如 `Asia/Shanghai`；影响夜间节律/日期键/请求头时区偏移，纯 UTC 会被忽略并回退 `Asia/Shanghai`） |
| `DS_DAILY_MSGS`、`DS_NIGHT_QUIET`、`DS_HUMAN_RHYTHM`、`DS_WARMUP*`、`DS_SEND_GAP*` 等 | 早期版本的配置环境变量；仍在 `DEFAULTS` 初始化时读取，新代码优先用 `config.json` 字段 |

排查顺序建议：`/admin/overview`（最近错误 lastError、recent 请求流水含 requestId）→ `engine.log` 按 `[strict]/[route]/[antiban]/[chat]/[multi]` 过滤 → 「防封」页每号 circuit/signal/RPM 水位。

## 5. 写测试的约定

- 使用 `node:test` + `node:assert/strict`，文件命名 `test/*.test.mjs`；`verify.mjs` 会自动发现并按 TAP 汇总全部测试文件，同时检查测试进程退出码，无需维护硬编码列表。
- **隔离状态目录**：在文件最顶部设置环境变量，再用顶层 `await import()` 动态加载被测模块（静态 import 会在设置 env 之前求值 `config.mjs`）：

```js
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsv4-test-'));
process.env.DSH_WEBAI_GATEWAY_STATE = TMP;
const ab = await import('../server/anti-ban-engine.mjs');
```

- 时间相关测试注入 `now`（所有纯逻辑模块都接受 `now = Date.now()`），不要依赖真实等待；确需定时器的测试用短超时并清理。
- 渠道适配器/网关协议测试用本地 `http.createServer` mock 上游（参考 `test/multi-channel.test.mjs`、`test/multi-gateway.test.mjs`、`test/v4-upgrade.test.mjs` 的 Responses 用例），不要访问真实网页版。
- 面板注册测试直接加载 `lib/client.js`，用 `globalThis.window.__ModuleLoader__` 捕获 factory，模拟 `ctx.slots/locale/layout/effect`（参考 `test/sidebar-registration.test.mjs`）；组件不实际渲染，`ReactMock.createElement` 返回普通对象即可断言标题/文案。
- 防封状态机测试必须覆盖：六类信号分类、熔断三态（HALF_OPEN 单次探测/成功/失败延长）、永久封禁拒绝、RPM 限流、绝对时钟不回退。

## 6. 常见坑（历史踩坑记录）

| 坑 | 说明 / 正确做法 |
|---|---|
| Provider 的 `chat` 返回普通 Promise\<asyncIterator\> | 统一契约要求 `async *chat(...)` 直接 `yield` 事件；包装上游生成器用 `yield*`，否则 `for await` 报不可迭代 |
| 调用外部生成器未 `yield*` | 直接 `yield provider.chat()` 会产出生成器对象而非事件 |
| DSH Store 预检 `SUBMISSION_PATCH_AMBIGUOUS` | `cordis.patch.yml` 的 `input` 一律块序列（`input:\n  - text`），不要 `input: [text]` 或 `config: {}` |
| 客户端模块报 `loaded without registering "<包名>"` | `lib/client.js` 的 `__ModuleLoader__.load({id})` 必须等于 `package.json#name`（`dsh-webai-gateway`） |
| 侧边栏 icon 点击报 `layout.selectPanel` 抛错 | `sidebar.panellist` 的 `id` 与 `main` 的 `key` 必须完全相同（本仓库 `PANEL_ID='dsw-v4-panel'`），且注册不能放在桌面门之后 |
| 面板标题显示 `panel` 等原始 key | 不用未注册 namespace 的 `t()` 结果直接渲染；按 `translate()` 回退中文字面量（见 `DeepSeekV4Panel`） |
| 面板在 WebView 报错 `crypto.randomUUID is not a function` | 客户端代码禁止依赖该 API；复制用 `copyText`（clipboard → textarea 降级） |
| 测试污染真实账号 | 忘记在 import 前设置 `DSH_WEBAI_GATEWAY_STATE` 临时目录 |
| `verify.mjs` 静态检查失败 | 新增配置键必须同步 `verify.mjs` 的 config 键数组；新增模型数量变化需改 29 计数与 `sidebar-registration.test.mjs` 的版本/字段断言 |
| 本地主动熔断被计成上游风控 | `AB_QUOTA` / `HUMAN_DAILY_BUDGET` 是本地拒绝，调用处不要传进 `noteFailure`；技术错误（40301/5xx/网络）也不冷却、不回撤 AIMD |
| Usage 报出超上下文窗口 | 上游 `accumulated_token_usage` 是会话累计值，不能当 `prompt_tokens`；沿用 `server/usage.mjs#computeUsage` 的估算口径 |
| 流式写心跳时 headers 还没发 | 仅在 `headersSent`/`ensureHeaders` 之后创建 `createHeartbeat(res, ms)`；每次写出 `touch()`，结束前 `stop()`；定时器已 unref |
| Responses API 续聊时 `instructions` 跑到历史中间 | `buildMessages` 先产出 system，`handleResponses` 把它提升到最前（`sysMsg`），再拼历史与新输入 |
| gate `/overview` 引擎休眠时字段缺失 | `buildOverview(metrics:null)` 提供空指标结构；前端所有新字段读取要带默认值/可选链 |
| 端口占用 / 旧引擎残留 | 本地排查用 `lsof -i :18081` / `:18082`；测试与脚本使用独立端口与临时状态目录 |

## 7. 调试某个模块的入口

- 路由：`node -e "import('./server/auto-router.mjs').then(m=>console.log(m.routeModel({...})))"`；跨渠道见 `cross-router.mjs#route`（可注入 `judgeFn` 模拟 LLM 失败回退）。
- 防封：直接调用 `classifySignal` / `noteFailure` / `acquire`（注入 `now`、临时 state）。
- 协议：`responses-bridge.mjs#handleResponses`、`anthropic-bridge.mjs#handleAnthropic` 可挂到本地 `http.createServer`，指向 mock chat 端口。
- 渠道：`new KimiProvider('http://127.0.0.1:port')` 之类注入 mock base，遍历 `provider.chat()` 事件断言。
- 面板：参考 §3 的 Playwright 流程；只看静态注册可跑 `node --test test/sidebar-registration.test.mjs`。

更多扩展步骤：新增渠道/模型 [ADDING-A-PROVIDER.md](ADDING-A-PROVIDER.md)；接口字段 [API.md](API.md)；全部配置 [CONFIGURATION.md](CONFIGURATION.md)。
