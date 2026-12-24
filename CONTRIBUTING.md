# 贡献指南（CONTRIBUTING）

感谢愿意改进 `dsh-webai-gateway`。本文件面向**后续维护者与扩展开发者**：如何在本地跑起来、改什么文件、遵守哪些不变量、如何验证与提交。

> 先读：[架构说明](docs/ARCHITECTURE.md) · [开发与调试](docs/DEVELOPMENT.md) · [新增渠道](docs/ADDING-A-PROVIDER.md) · [API 参考](docs/API.md) · [配置手册](docs/CONFIGURATION.md)

## 1. 环境与本地运行

- Node.js **>= 22**（ESM，无构建链、零第三方运行时依赖）。
- 可选：DSH CLI `0.3.x`（跑 L4 加载检查与真实界面验证）。
- 克隆后无需 `npm install` 即可跑测试：

```bash
git clone <repo> && cd dsh-webai-gateway
node test/verify.mjs          # L1 静态 + L2/L3 单元/协议/网关（快速）
node test/verify.mjs --full   # 额外 L4：真实 dsh --dump-config（需要 dsh）
```

- 本地直接启动引擎（不经过 DSH，便于调 API）：

```bash
rm -rf /tmp/dsv4-dev && mkdir -p /tmp/dsv4-dev
DSH_WEBAI_GATEWAY_STATE=/tmp/dsv4-dev DSH_WEBAI_GATEWAY_PORT=19181 node server/server.mjs
```

详见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)（含调试环境变量、无头浏览器 UI 验证、常见坑）。

## 2. 代码地图（先看这里再改）

| 位置 | 职责 | 改动注意 |
|---|---|---|
| `index.js` | 包根入口，转发 `name/inject/apply` | 不要在这里放逻辑 |
| `lib/index.js` | DSH 插件 Host 面：gate、`/dsh-webai-gateway/*` 面板接口、引擎生命周期、登录代理 | 面板数据接口优先放这里（直读共享状态目录，无需拉起引擎） |
| `lib/client.js` | Web 面板 UI（单文件 `__ModuleLoader__`，无构建） | 模块 id **必须等于包名**；只用 `React.createElement`；不加新依赖；不依赖 `crypto.randomUUID` |
| `server/server.mjs` | 引擎 HTTP 入口：路由分派、协议端点、admin | 新增 `/v1/*` 时记得 `metrics.trace(...)` 与响应头 |
| `server/providers/*` | 渠道适配器 + 注册表 + 管理器 | 新增渠道见 [docs/ADDING-A-PROVIDER.md](docs/ADDING-A-PROVIDER.md) |
| `server/anti-ban-engine.mjs` | 六类信号 / 熔断三态 / 配额 / 退避 / 指纹审计 | 改动必须补 `test/anti-ban-engine.test.mjs` 或 `test/v4-upgrade.test.mjs` |
| `server/account-router.mjs` | 账号选择纯函数（策略/预设/健康分） | 保持纯函数、可注入 `now`，不改全局状态 |
| `server/metrics.mjs` / `overview.mjs` | 请求指标 / 总览聚合 | 新指标必须固定上限、无泄漏；总览字段兼容 gate 降级路径 |
| `server/config.mjs` | 配置默认值与读写 | 新增配置必须同步 `test/verify.mjs` 的 config 键清单与 `docs/CONFIGURATION.md` |
| `cordis.patch.yml` | DSH provider 与 29 个模型/别名注册 | YAML 用**块序列**（不要 `input: [text]` 这类内联序列） |
| `test/verify.mjs` | 一键验证入口 | 新功能必须加静态/单测覆盖，不得绕过 |
| `docs/*` | 文档 | 用户向（README/OVERVIEW/DEPLOYMENT/MOBILE/SIDEBAR）与开发向（ARCHITECTURE/DEVELOPMENT/ADDING-A-PROVIDER/API/CONFIGURATION）分开维护 |

完整的数据流、状态文件、模块依赖见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 3. 硬约束（不得突破）

1. **监听只回环**：gate/引擎/登录代理全部 `127.0.0.1`；不提供 `0.0.0.0` 开关；局域网暴露交给独立插件（dsh-go）。
2. **不伪造指纹**：不随机化 UA/TLS/WebRTC，不内置代理池/住宅代理；只做一致性审计与提示。
3. **不静默降级**：`strictModel` 语义是明确报错（503 `STRICT_MODEL`），不要改成悄悄换模型。
4. **每个防封机制可观测**：新增限流/冷却/拒绝逻辑必须进入 `metrics`（`riskSignals` / `circuitStates` / `refresh` / `strictModelRejections` 等）或台账/面板。
5. **状态目录**：运行时数据只写 `$DSH_HOME/storages/dsh-webai-gateway/`（可用 `DSH_WEBAI_GATEWAY_STATE` 覆盖，旧 `DSH_DEEPSEEK_WEB_STATE` 仍兼容）；不要写到包目录。
6. **安全**：日志/指标/响应头绝不输出 token、cookie、密码、请求正文。
7. **许可**：项目采用 MITNC-1.0（MIT + NO CLAUDE License）；不要引入不兼容许可的代码，也不要移除 LICENSE 中的 NO CLAUDE 排除条款。

## 4. 常见改动怎么做

### 4.1 新增配置项
1. `server/config.mjs` 的 `DEFAULTS` 加默认值与注释；
2. 在消费处 `loadConfig()` 读取（引擎与 gate 各自读，不要跨进程共享内存）；
3. 若属于防封参数，同步 `engine-http.mjs` 的 `abCfg` 与 `providers/manager.mjs#abConfig`；
4. 面板加控件（`lib/client.js`，注意移动端布局）；
5. `test/verify.mjs` 的 config 键数组加入该键；`docs/CONFIGURATION.md` 加一行；写/改测试。

### 4.2 新增 HTTP 端点
- 数据面 `/v1/*`：写在 `server/server.mjs`；若走对话/生图，入口 `metrics.trace(req, res, 'chat'|'image')`，处理器里通过 `res._metric` 补 `channel/model/rule/engine/tokens/account`。
- 协议桥（如 Responses/Anthropic）：独立模块 `server/*-bridge.mjs`，内部回环 `POST http://127.0.0.1:${PORT}/v1/chat/completions`，参考 `responses-bridge.mjs`、`anthropic-bridge.mjs`，并写 mock upstream 测试。
- 引擎 admin：`/admin/*` 直接读写/汇总，不暴露凭据。
- 面板接口：`lib/index.js` 的 `ROUTE`（`/dsh-webai-gateway`）前缀下加 `sub === '/xxx'`，返回 `send(req,res,200,obj)`；面板在 `lib/client.js` 用 `api('/xxx')` 调用。

### 4.3 新增模型 / 渠道
- 加模型：`server/providers/registry.mjs` 的 `CHANNELS` 增加条目（`id/name/caps/ctx`）→ `cordis.patch.yml` 同步（块序列 `input:`）→ 若面板有模型矩阵文案可补 → `test/verify.mjs` 中模型计数断言（当前 31）与清单同步 → 跑 `verify --full`。
- 加渠道：按 [docs/ADDING-A-PROVIDER.md](docs/ADDING-A-PROVIDER.md) 的 8 步清单。

### 4.4 新增面板页签 / 卡片
1. `TABS` 加 `{key,label,sections}`；
2. 卡片根节点用 `{ className:'dswx-card', style: cardStyle('<section>') }`，保证移动端样式与分页显隐生效；
3. 在 `refresh()` 里拉数据（独立端点失败不影响主状态）；
4. 不要引入仅 hover 可见的操作；按钮触控目标交给统一 CSS（`@media (pointer:coarse)`）；
5. 侧边栏/设置页共用同一 `DeepSeekWebSection` 组件，不需要改注册代码；若改 `apply(ctx)`，必须保持 `sidebar.panellist` 的 `id` 与 `main` 的 `key` 同名（`PANEL_ID`）。

### 4.5 修改防封逻辑
- 先写/改纯函数测试（`anti-ban-engine.mjs` 不读配置、不发网络；`now` 可注入）。
- 注意兼容：老面板字段 `snapshot.risk`（旧 kind）与 v4 字段 `signal/circuit` 并存。
- 本地主动熔断（`AB_QUOTA` / `HUMAN_DAILY_BUDGET`）**不是**上游风控信号，不要传进 `noteFailure`。
- 任何新冷却都必须用绝对时钟持久化（`cooldownUntilWall`），不得用"进程内剩余秒数"重启加刑。

## 5. 编码约定

- ESM（`import`/`export`），2 空格缩进，单引号，语句末尾分号；不引入新运行时依赖（Node 内置 API 优先）。
- 注释解释**为什么**（尤其防封/指纹/流式兼容），不要只复述代码；保留已有重要历史注释（如 `usage.mjs` 的累计 token 口径）。
- 纯逻辑模块（`account-router` / `anti-ban-engine` / `metrics` / `overview`）不读网络、不依赖 UI；时间用参数 `now = Date.now()` 便于测试。
- 面板 UI 保持单文件、无 JSX、`React.createElement`；所有文案中文直出（如需 locale 用自有命名空间，不要用包名当 namespace）。
- 文件读写用原子写（临时文件 + rename）或 `writeFileSync` 容错；目录权限 0700 / 文件 0600（参考 `anti-ban-engine.mjs`、`accounts.mjs`）。
- 不在日志中打印完整 prompt / token / cookie；调试打印用 `DSW_DEBUG_*` 开关。

## 6. 测试要求

- 新功能必须至少满足其一：单元测试（`test/*.test.mjs`，node:test）、`verify.mjs` 静态检查、或可重复的引擎 e2e（写进 PR 说明）。
- 测试使用独立临时状态目录（参考 `test/v4-upgrade.test.mjs` 顶部设置 `DSH_WEBAI_GATEWAY_STATE` 后动态 import），**不要污染真实 `~/.dsh`**。
- 提 PR 前本地必须通过：

```bash
node test/verify.mjs --full   # 当前基线：235 断言 / 123 测试
```

- 若新增文件，记得加进 `test/verify.mjs` 的语法检查文件列表（`lib/index.js`、`server/*` 等）。

## 7. 提交与 PR

- 提交信息：`<area>: <一句话说明>`，例如 `anti-ban: 增加 hard_rate 冷却测试`、`docs: 补充架构说明`。一次提交只做一件事，避免把格式化/重构与功能混在一起。
- PR 模板会自动列出检查项；请在 PR 描述中说明：
  1. 改了什么、为什么；
  2. 影响的协议/配置/面板入口；
  3. 验证方式与输出摘要（`verify --full`、手工步骤）；
  4. 是否有状态格式/兼容性变化（如新增 `config.json` 字段、state 文件字段）。
- 涉及防封/指纹/凭据的改动，请额外说明对既有账号状态与冷却时钟的兼容性。
- 破坏性变更必须更新 `CHANGELOG.md` 并在 `docs/` 标注迁移步骤。

## 8. 发布与双渠道同步（维护者）

**仓库角色**：GitHub `https://github.com/dailylights/dsh-webai-gateway` 为**主仓库**，Gitee `https://gitee.com/dailylights/dsh-webai-gateway` 为**备用仓库**。**每一项提交、标签、发版都必须同时同步到两个渠道**，不允许只更新一边。

- 每次提交后执行 `bash scripts/sync-remotes.sh`（或 `npm run sync`），提供 `GITHUB_TOKEN` 与 `GITEE_TOKEN` 环境变量；脚本推送 `origin main` 与 `gitee main`/`gitee master` + 全部标签，并校验双端 SHA 一致。令牌不要写入仓库或提交信息。
- Gitee 历史默认分支为 `master`（OpenAPI 暂不支持改默认分支），脚本会同时更新 `main` 与 `master`，确保与 GitHub `main` 同提交。
- 只通过 CI 发布：推送 `v<version>` tag（双渠道同步）→ `.github/workflows/release.yml` 校验 tag/版本/提交/Release → 全量测试 → `npm pack` + SHA256 → `npm publish --provenance` → GitHub Release。流程与失败处理见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) §9。不要本地手动 `npm publish`。

## 9. 安全披露

不要用公开 Issue 贴 token/cookie/日志。按 [SECURITY.md](SECURITY.md) 私下披露。贡献代码即表示同意以项目许可（MITNC-1.0）发布。
