# 更新日志

完整版本历史。装哪个版本看 [GitHub Releases](https://github.com/dailylights/dsh-webai-gateway/releases)（[Gitee 备用仓库 Releases](https://gitee.com/dailylights/dsh-webai-gateway/releases)）。

> 注：v4.2.0 起项目由 **dsh-deepseek-web-v4** 更名为 **dsh-webai-gateway**（显示名「网页版 AI 网关」），历史条目中的旧包名均指现项目。

### v4.7.0 · 半自动登录 / Gemini 兼容 / 响应缓存 / 接入密钥

- **半自动浏览器登录（豆包 / 千问 / Kimi / 星火）**：新增 `server/guided-login.mjs` 与面板接口 `POST /login/guided/start`、`GET /login/guided/status`、`POST /login/guided/cancel`、`GET /login/guided/list`、`GET /login/guided/supported`。点按钮打开**真实可见**的 Chrome（每渠道独立 profile），用户本人扫码/输验证码，插件通过 CDP 只读 cookie 并保存账号；不代填密码、不破解验证码、不做全自动 OAuth。无图形界面或找不到浏览器时明确报错并引导手动凭据导入。
- **Gemini 兼容层**：新增 `server/gemini-bridge.mjs` 与 `POST /v1beta/models/{model}:generateContent`、`:streamGenerateContent`；翻译 systemInstruction/多轮/图片/`generationConfig`/`functionDeclarations`，复用现有渠道路由、账号池、防封、缓存与鉴权。`candidateCount>1`、safetySettings、grounding、Files API 明确返回 400 而不是假装成功。
- **响应缓存**：新增 `server/response-cache.mjs` 与配置 `responseCache{enabled,ttlSec,maxEntries}`（默认关闭）。只缓存非流式、无 tools、无图片、temperature≤0 的对话结果；命中回 `X-DSW-Cache: HIT`；`GET/POST /admin/cache` 可观测与清空。
- **OpenAI 兼容接入密钥**：新增 `server/api-keys.mjs` 与配置 `apiKeys[]`（为空 = 不鉴权，保持本机旧行为）。支持 `Authorization: Bearer` / `x-api-key`、按 key 每日额度与每分钟上限（429 + Retry-After），错误统一为 JSON 401（杜绝纯文本 `unauthorized` 导致的客户端 JSON 解析失败）；面板可生成/轮换/删除，完整 key 只显示一次。
- **面板**：渠道卡片新增「浏览器扫码登录（半自动）」与「OpenAI 兼容接入密钥」区块（含响应缓存开关、TTL、条数）；密钥列表只显示掩码与今日用量。
- **测试**：新增 `test/guided-login.test.mjs`、`test/gemini-bridge.test.mjs`、`test/response-cache.test.mjs`、`test/api-keys.test.mjs`、`test/gateway-v47.test.mjs`（真实引擎进程验证鉴权 JSON 错误体、Gemini 路由、管理端点）；`node test/verify.mjs` 为 **392 通过 / 0 失败**（235 项单测）。

### v4.6.2 · provider 改用独立行，修复用户 profile 的 providers 覆盖

- **问题**：插件的 `cordis.patch.yml` 之前按 `- id: llm-pi-ai` 覆盖整个 `providers` 字典。DSH 的 patch 规则是「按 id 命中就整块替换 config，不做深合并」；只要用户 profile 的 `cordis.patch.yml` 里也有 `- id: llm-pi-ai`（例如自己配了 openai-codex / new-api），用户层就会后应用并整段替换，`webai-gateway` provider 随之消失（设置页有「网页版 AI 网关」，模型列表里却没有模型）。
- **修复**：`cordis.patch.yml` 改为 `insert` 一行独立的 provider 行：`id: llm-pi-ai-webai-gateway`、`name: '@deepseek-ai/dsh-llm-pi-ai/provider'`、`config.provider: webai-gateway`，不再改写 `llm-pi-ai.config.providers`。该入口在 `@deepseek-ai/dsh-llm-pi-ai` 0.3.0-rc.2 起即已导出（`./provider`），与用户自己的 providers 完全并存。
- **文档**：重写 `docs/DETAILS.md`「与用户层 providers 共存」章节，说明新机制与旧片段清理；`docs/ADDING-A-PROVIDER.md` 模型注册路径改为 provider 行的 `config.models`；`docs/DEPLOYMENT.md` 同步。
- **测试**：`verify.mjs` 增加「不再按 id 覆盖 llm-pi-ai」与「使用独立 provider 行」断言，测试断言同步版本 4.6.2；`node test/verify.mjs` 为 **347 通过 / 0 失败**（193 项单测）。

### v4.6.1 · 兼容 DSH 0.3.0-rc.2

- **放宽宿主范围**：`engines.dsh` 由 `>=0.3.0-rc.3 <0.4.0` 调整为 `>=0.3.0-rc.2 <0.4.0`。`0.3.0-rc.2 → rc.3` 上游只改了 Computer Use（CUA）默认启用/虚拟指针与若干修复，没有插件 API 变更；本插件不依赖任何 `@deepseek-ai/dsh*` npm 包，只使用 `webServer`、`slots`、`locale`、`sidebar` 等 0.2/0.3 通用宿主接口，因此 rc.2 可直接运行。
- **文档同步**：README / README.en、`docs/OVERVIEW.md`、`docs/DEPLOYMENT.md`、`AGENTS.md`、`AI-INSTALL-PROMPT.md`、`scripts/setup.sh`、`scripts/check-dsh.sh`、issue 模板与测试断言全部改为 `>=0.3.0-rc.2`。
- 测试：`node test/verify.mjs` 仍为 **346 通过 / 0 失败**（193 项单测）。

### v4.6.0 · 元宝渠道全方位临时封禁

- **封禁单一事实源**：新增 `server/channel-ban.mjs`（`BANNED_CHANNELS` 记录元宝的封禁版本 v4.6.0、日期与原因）；解封只需移除条目，同步 `cordis.patch.yml` 与测试后重新发布。
- **配置与模型目录**：`loadConfig` / `saveConfig` 强制 `channelsEnabled.yuanbao=false`（磁盘、面板、环境变量写入 `true` 均会被归一化）；`allModels()` 与 `cordis.patch.yml` 不再暴露 6 个元宝模型（DSH 注册模型 35 → 29）；`channelSummaries` / 总览返回 `banned`、`banSince`、`banReason`，元宝模型数为 0。
- **请求与路由**：显式请求元宝模型（chat / images / edits）返回 403 `CHANNEL_BANNED` 并给出原因，不静默降级；`server/providers/manager.mjs` 三个入口兜底拒绝；跨渠道路由（rules / LLM）、生图与图生图候选、`auto` 路由全部跳过元宝。
- **调度与面板**：token 续期与每日签到跳过元宝账号（签到状态标记 `banned`）；`POST /channels/account/add` 拒绝元宝（403）；面板渠道卡片显示「已封禁」徽章与原因，开关禁用、账号显示「已冻结」、添加账号下拉移除元宝。
- **数据保留**：`vendor/yuanbao/` 与既有元宝账号数据原样保留（只冻结、不删除）；元宝 `bridge` 配置项保留但当前版本不参与任何调度，等待后续独立评估。
- **文档与测试**：新增 `test/channel-ban.test.mjs`（8 项：封禁表、模型目录、配置归一化、provider 兜底、续期/签到跳过），`node test/verify.mjs` 为 **346 通过 / 0 失败**（193 项单测）；同步 README / README.en、`docs/OVERVIEW.md`、`docs/API.md`、`docs/CONFIGURATION.md`、`docs/COMPETITIVE-ANALYSIS.md`、`AGENTS.md`、`THIRD-PARTY-NOTICES.md`。

### v4.5.0 · 移除 GPL 衍生代码，全仓库统一 MITNC-1.0

- **移除 GPL 衍生目录**：删除 `vendor/keb/`（`tool-parser.mjs`、`anthropic.mjs`、`models.mjs`、`vision.mjs`、`LICENSE`）。这些文件来自 GPL-3.0 的 `ds-free-api` 与 `dsh-web-proxy`，与 MITNC-1.0 不兼容；此前 `THIRD-PARTY-NOTICES.md` 将 `dsh-web-proxy` 误标为 MIT，现一并更正。
- **净室重写**：新增 `server/tool-call-parser.mjs`（工具调用标记解析：JSON 数组/单对象/XML invoke、DSML 归一、代码块防误判、JSON 容错修复、stripMarkers）与 `server/anthropic-protocol.mjs`（Anthropic Messages 协议翻译、非流式 message 构造、SSE 事件流），均依据公开协议与行为契约独立实现，不复制上游源码；`server/anthropic-bridge.mjs` 与测试改为引用新模块。
- **行为兼容与修正**：对旧实现做了差异基线比对（46 组固定语料 + 16 万轮随机差分，输出全部一致）；唯一有意修正是旧实现在单个 `<invoke>` 含多个 `<parameter>` 时会漏掉间隔参数，新实现完整保留全部参数（重复参数名以最后一个为准）。
- **文档与测试**：重写 `THIRD-PARTY-NOTICES.md`（组件清单、净室重写记录、更正许可标注）；同步 `AGENTS.md`、`CONTRIBUTING.md`、README / README.en、`docs/ANTI-BAN-RESEARCH.md`；新增 `test/tool-parser.test.mjs`（13 项）与 `test/anthropic-protocol.test.mjs`（8 项），`node test/verify.mjs` 为 **338 通过 / 0 失败**（185 项单测）。

### v4.4.1 · 许可证改为 MIT + NO CLAUDE（MITNC-1.0）

- **许可证变更**：`LICENSE` 由 GPL-3.0 替换为 **MIT + NO CLAUDE License（MITNC-1.0）**，版权行改为 `Copyright (c) 2026 dailylights`。对所有人保留 MIT 式免费使用、修改、分发与商用授权，唯独将 Anthropic, PBC 及其关联方、代表其行事的员工/外包，以及 Claude、Claude Code、ClaudeBot 等产品、爬虫与内部研究模型排除在授权之外，并明确保留文本与数据挖掘权（含欧盟 DSM 指令第 4(3) 条 opt-out）。该协议属 source-available（源码可用），因含特定主体限制而不符合 OSI 开源定义。
- **元数据与文档**：`package.json` 的 `license` 改为 `SEE LICENSE IN LICENSE`；README（中/英）徽章改为 MITNC-1.0 并更新「许可」章节；`AGENTS.md` 许可约束、`CONTRIBUTING.md`、`THIRD-PARTY-NOTICES.md` 同步；`test/community-standards.test.mjs` 与 `test/verify.mjs` 的许可断言同步更新。
- **上游 GPL 衍生文件说明**：`vendor/keb/tool-parser.mjs` 源自 GPL-3.0 项目（1:1 移植），其原始 GPL-3.0 声明继续保留，分发该文件时仍需履行 GPL-3.0 义务；后续可重写为独立实现以彻底统一为 MITNC-1.0。
- 测试：`node test/verify.mjs` 为 **317 通过 / 0 失败**（164 项单测）。

### v4.4.0 · 可选每日签到/余额领取与实况截图更新

- **签到/余额领取能力调研**：核实六渠道网页端入口（详见 [docs/CHECKIN.md](docs/CHECKIN.md)）——讯飞星火（星辰 AStudio）有每日登录奖励且协议可用 Cookie 完成；豆包电脑版/网页版有每日签到（+200 额度，周一翻倍）但领取接口要求官方页面安全签名（`a_bogus`/`msToken`），纯 HTTP 直连会 `710010702` 且可能消耗当天资格；腾讯元宝仅 App「福利中心」有签到；千问 / Kimi / DeepSeek 无签到。
- **签到模块（可选，默认关闭）**：新增 `server/checkin.mjs`，包含能力矩阵、`autoCheckinEnabled` 总开关（默认 `false`）、`checkinHour`（默认 9 点）、每日幂等（按本地日期每账号一次）、串行间隔、夜间静默（01:00–07:00 跳过）、状态落盘 `<STATE_DIR>/checkin.json`（0600，仅摘要与余额）。讯飞星火按「读余额 → init-app → 领奖励弹窗 → 回读通用/星火积分」确认到账；豆包只做只读状态探测并在未签时提示手动领取，不发送无签名写请求。
- **面板与接口**：新增「运行 → 每日签到与余额领取（可选）」卡片（总开关、执行时间、能力徽章、逐账号状态/余额与立即签到、最近记录）；新增 `GET /admin/checkin/status`、`POST /admin/checkin/run`（gate 侧同一路径 `/dsh-webai-gateway/checkin/status|run`），并在引擎启动时接入调度器（默认关闭不会触发）。
- **配置与合规边界**：`server/config.mjs` 新增 `autoCheckinEnabled` / `checkinHour` / `checkinCheckMs` / `checkinGapMs` / `sparkCheckinBase` / `doubaoCheckinBase`；文档与面板明确提示签到会增加额外定时请求节律、与低活跃防封目标冲突，默认关闭，由用户自行权衡。
- **实况截图**：`assets/` 全部截图改为真实面板代码在 Chromium 中的实拍（1280×800 桌面 / 900×800 侧栏 / 750×1624 移动端），新增 `assets/checkin.png` 展示签到卡片，`screenshots.json` 同步登记；版本徽章与总览实拍显示 4.4.0。
- **文档与测试**：新增 `docs/CHECKIN.md`，同步 `docs/CONFIGURATION.md`、`docs/API.md`、`docs/ANTI-BAN.md`、`docs/README.md`、README / README.en、`AGENTS.md`、`docs/OVERVIEW.md`；新增 `test/checkin.test.mjs`（6 项，覆盖能力矩阵、默认关闭、星火完整流程/无奖励/封禁、豆包只读探测、夜间静默与频道过滤），`node test/verify.mjs` 为 **317 通过 / 0 失败**（164 项单测）。

### v4.3.0 · 登录态自动续期、可观测性与韧性升级

- **登录态自动续期调研**：核实六渠道网页版凭据续期能力并产出 `docs/AUTH-LIFECYCLE.md`——千问（`/api/v2/auths/refresh`，cookie 鉴权）与 Kimi（`/api/auth/token/refresh`，`Bearer <refresh_token>` 换新 access/refresh token，兼容 `www.kimi.com`、`kimi.moonshot.cn`）支持静默续期；DeepSeek 无 refresh，但可用保存的邮箱 + 密码 + `device_id` 自动重登；豆包、元宝、星火仅有 Cookie，无公开静默续期，只能到期预警。新增 `server/auth-lifecycle.mjs` 能力矩阵与到期预警（`/admin/auth/status`），`server/token-refresh.mjs` 新增 Kimi 续期与周期保活（默认 8 分钟）、`refreshToken`/`tokenExpiresAt` 字段与账号 600 权限落盘，`/admin/auth/refresh` 可手动触发；面板「运行 → 登录态与自动续期」展示能力徽章、逐账号状态与续期 / 重新登录入口。
- **分层错误响应**：新增 `server/errors.mjs`，统一人话原因、类型（`AUTH_REQUIRED`、`RATE_LIMITED`、`UPSTREAM_ERROR`、`BACKPRESSURE` 等）、`retry_after`、预计恢复时间与 `request_id`，兼容 OpenAI 与 Anthropic 错误格式；无可用账号时给出面板登录 / 续期指引。
- **请求链路追踪**：新增 `server/request-trace.mjs`，每个请求生成 `req_<12hex>` 并在响应头返回 `X-DSW-Request-Id`，环形保存最近 200 条脱敏决策链（route / account / transport / result 阶段）；`/admin/traces`、`/admin/traces/<id>`、`/admin/traces/clear` 支持按 ID 搜索展开，面板「请求链路追踪」卡片可查询展开。
- **并发背压与有界排队**：新增 `server/backpressure.mjs`，FIFO 信号量（`maxConcurrency`、`maxQueue`，默认队列 24），满载立即返回 503 + `Retry-After`，支持 `resize`；`/health` 暴露 `backpressure` 水位，面板总览新增「并发水位」，`/admin/backpressure` 可查看快照。
- **传输层健康与按渠道降级**：新增 `server/transport-health.mjs`，记录 browser / native / node 传输的崩溃、TLS、超时、网络事件并计数，`channelTransportPolicy[channel].order` / `transportFallbackOrder` 支持按渠道编排降级顺序与 strict 模式；`/admin/transport/health` 查看健康快照。
- **可插拔策略接口**：新增 `server/strategies.mjs`，定义 `SignalDetector`、`CircuitBreakerPolicy`、`RouteStrategy` 三类策略的注册 / 切换 / 列表接口（`/admin/strategies`），内置默认熔断策略与按健康度、空闲度、RPM 余量加权的路由策略。
- **路由与账号调度缓存**：`routingCacheTtlMs`（默认 5000ms）缓存路由评分与账号选择结果，账号池变更（`poolVersion` 递增）立即失效，减少高频调度重复评估。
- **服务条款护栏**：新增 `server/compliance.mjs`，按渠道风险矩阵与使用强度（`tosWarnDailyRequests`，默认 300）分级 ok / notice / warn，warn 时响应头带 `X-DSW-Usage-Notice`，需二次确认（`tosAckAt` 30 天有效）并提供「仅使用官方 API」引导；`/admin/compliance`、`/admin/compliance/ack` 与面板「服务条款与凭据安全」卡片。
- **凭据存储与安全审计**：新增 `server/security-audit.mjs`，启动与保存时收紧状态目录 700 / 敏感文件 600，探测 macOS `security` 与 Linux `secret-tool` 密钥链可用性，`/admin/security/audit` 输出文件权限与问题清单，`/admin/security/harden` 一键收紧。
- **一键接入片段**：新增 `server/connect-snippets.mjs`，生成 curl、OpenAI Python/Node SDK、LangChain、Cursor、Claude Code（`ANTHROPIC_BASE_URL`）与环境变量 7 种片段；`/admin/connect/snippets` 与面板「一键接入片段」卡片支持选模型 / 客户端复制。
- **部署与运维**：新增 `scripts/preflight.mjs`（`npm run preflight`，只读检查 Node、DSH、端口、状态目录、权限、浏览器可用性与配置解析），新增 `scripts/deploy/dsh-webai-gateway.service`（systemd）与 `com.dailylights.dsh-webai-gateway.plist`（launchd）模板，`docs/DEPLOYMENT.md` 补充 §8.5。
- **文档与测试**：新增 `docs/AUTH-LIFECYCLE.md`，同步 `docs/CONFIGURATION.md`、`docs/API.md`、`docs/DEPLOYMENT.md`、`docs/OVERVIEW.md`、`docs/README.md`、README / README.en、`AGENTS.md`；新增 `test/v430.test.mjs`（10 项）与 Kimi 续期测试，`node test/verify.mjs` 为 **311 通过 / 0 失败**（158 项单测）。

### v4.2.2 · Gitee 空间地址统一与实况截图更新

- **Gitee 路径统一**：Gitee 个人空间地址由 `daylights` 迁移为 `dailylights` 后，仓库内全部链接、更新检查 `GITEE_OWNER`、遥测 `REPO.gitee`、同步脚本的路径校验与 Basic 认证用户名、面板「Gitee 备用仓库 / 反馈」入口及测试断言全部改为 `dailylights`；git `gitee` 远端同步更新。
- **实况截图更新**：使用仓库真实面板组件与演示数据重新生成 `assets/overview.png`、`assets/sidebar.png`、`assets/mobile.png`，展示 v4.2.2 Hero 品牌条、分段导航、35 模型能力矩阵（含豆包联网 / 图生图）与活跃运行指标；`screenshots.json` 与 README 同步引用。
- **文案一致性**：总览「已具备能力清单」徽章由 `31 模型` 更新为 `35 模型`。
- **体验洞察首屏与主按钮对比度**：修正首次进入「运行」页时「使用体验·洞察」误显示「暂无数据（0/100）」的问题（`/state` 扁平摘要与 `/insights` 的 `{summary}` 双兼容）；主按钮改为实色渐变 + 白色文字，浅色主题下更清晰。
- **验证**：`node test/verify.mjs` 为 **301 通过 / 0 失败**（148 项单测）。

### v4.2.1 · 备用回传通道、渠道能力补齐、AI 安装提示词与界面美化

- **回传备用通道与故障转移**：核查确认此前 `auto` 仅优先 GitHub 且无故障转移；现改为 `resolveTargets` 按 **GitHub Issues（主）→ Gitee Issues（备）→ 多个自定义 HTTPS Webhook（备）** 顺序自动切换，任一通道失败自动尝试下一个并在 `attempts` 中记录逐通道结果。新增 `telemetryFallbackEnabled`（默认开）、`telemetryEndpoints`（多个备用 Webhook）、`telemetryGithubToken` / `telemetryGiteeToken`（独立令牌）；面板「运行 → 诊断·回传与检查更新」展示「回传通道链」徽章、备用 Webhook 输入、故障转移开关与手动回传通道选择器。
- **渠道能力补齐（31 → 35 个模型/别名）**：核实各渠道网页版与开源适配器能力后，补齐豆包联网搜索（`doubao/search`，bridge 传 `web_search_options` / `web_search`）与 Seedream 图生图（`doubao/seedream-edit`，`imageEdit` 支持 `/images/edits` 及 404 回退 `/images/generations` + `image`/`ref_image_key`、联网生图 `tools.web_search`）；补齐千问图生图（`qwen/image-edit`，`qwen-image-edit-plus` 多模态内容）与元宝图生图（`yuanbao/i2i`，bridge/direct 双模）；Kimi 多模态消息保留图片数组不丢图。跨渠道路由新增 `image-edit` 规则与打分；新增 OpenAI 兼容 `/v1/images/edits`（支持 JSON 与 `multipart/form-data` 文件上传），`/v1/images/generations` 支持参考图与 `search` 联网生图。
- **两种安装方式**：README 与 README.en 将「从 GitHub / Gitee 拉取安装」调整为方式一，新增方式二「复制提示词给 AI 自主安装并配置」；新增独立可复制文件 `AI-INSTALL-PROMPT.md` 与 `/ai-install-prompt` 端点，面板提供「复制 AI 安装提示词」一键按钮。提示词内置环境探测、双仓库回退、真实 CLI 自适应、验证清单与安全约束。
- **面板视觉与组件库调研**：联网调研 Ant Design、shadcn/ui、Radix UI、Mantine、Material Design 3、Arco/TDesign、GitHub Primer 的 Design Token 与组件模式，产出 `docs/DESIGN-SYSTEM.md`；面板新增语义 Token（`TK`）、顶部 Hero 品牌条、分段导航激活态与渐变指示条、卡片顶部高光、五态徽章、统计卡与表格悬停态、Toast 淡入动画、焦点环与 `prefers-reduced-motion` 支持，保持移动端 44px 触控与深浅色兼容。
- **发版与双端资产**：版本升至 `4.2.1`，同步 GitHub 主仓库与 Gitee 备用仓库代码、标签及 Release 资产。验证 `node test/verify.mjs` 为 **301 通过 / 0 失败**（148 项单测，新增 `test/capabilities.test.mjs` 与故障转移测试）。

### v4.2.1 · 默认开启匿名诊断与使用体验洞察

- **默认开启（opt-out）**：`telemetryEnabled`、`uxInsightsEnabled`、`uxFeedbackEnabled` 默认改为 `true`；老用户若已显式关闭则保持关闭。面板显著展示「默认开启」标记、采集清单与一键关闭入口；无回传凭据时依旧只留本地、不联网。
- **使用体验洞察**：新增 `server/insights.mjs`，通过 `server/metrics.mjs` 的脱敏 sink 零侵入聚合请求成功率、P50/P95 延迟、渠道/模型可用性、错误分类、功能使用频次，落盘 `<STATE_DIR>/insights.json`（0600，保留 14 天）；提供体验健康度评分（0–100）与基于聚合数据的可执行优化建议。
- **满意度微反馈与体验报告**：新增 `POST /feedback`、`POST /feedback/clear`、`/insights?window=day|week|all`、`/insights/report`、`POST /insights/reset`；面板「运行 → 使用体验·洞察」新增打分（1–5 星 + 固定标签 + ≤160 字强脱敏一句话）、渠道可用性表、错误分类、功能使用、健康度建议，以及生成/下载/复制脱敏体验报告与 GitHub/Gitee 反馈入口。
- **回传与诊断包联动**：`telemetry` 回传报告新增 `ux` 匿名体验聚合字段，`/support/bundle` 新增 `insights` 字段，均严格不含凭据、提示词、账号或请求正文。
- **文档与测试**：重写 `docs/TELEMETRY.md`，同步 `docs/CONFIGURATION.md`、`docs/API.md`、`docs/OVERVIEW.md`、README/README.en、`AGENTS.md` 与 Issue 模板；新增 `test/insights.test.mjs`（6 项），`node test/verify.mjs` 现为 **282 通过 / 0 失败**（142 项单测，CI `--full` 为 285）。

### v4.2.1 · 匿名错误日志定时回传、检查更新与双渠道同步

- **仓库角色与双渠道同步**：明确 GitHub 为主仓库、Gitee 为备用仓库；约定**每一项更改（提交、标签、发版）都同时同步两个渠道**。新增 `scripts/sync-remotes.sh` 与 `npm run sync`（推送 `origin main` 与 `gitee main`/`gitee master` + 全部标签并校验双端 SHA 一致）；`AGENTS.md`、`CONTRIBUTING.md`、`docs/OVERVIEW.md`、`docs/TELEMETRY.md` 同步记录该约定，Gitee 默认分支 `master` 与 `main` 保持一致。
- **匿名错误日志定时回传（opt-in）**：新增 `server/telemetry.mjs`，采集 gate 与引擎的脱敏错误摘要（分类/错误码/渠道/模型/状态码/短消息），强脱敏抹除 token、cookie、邮箱、IP、路径、URL、凭据与用户内容；5 分钟同指纹去重计数，队列上限 500 条、单批 30 条，失败指数退避并保留队列。支持 `auto / github / gitee / webhook / offline` 五种目标（初版默认 `telemetryEnabled=false`，后续已改为默认开启，见上方条目；无回传凭据时始终不联网）。
- **诊断与透明度**：面板「运行 → 诊断·回传与检查更新」新增回传总开关、目标、周期、Webhook、凭据、匿名安装 ID 开关，以及「预览回传内容」「立即回传」「清空队列」「导出脱敏诊断包」与状态行；新增 `/telemetry/status|preview|upload|clear`、`/support/bundle`。
- **检查更新增强**：抽出 `server/update-check.mjs`，统一 GitHub 主仓库与 Gitee 备用仓库 owner 为 `dailylights`（Gitee 空间地址后由 `daylights` 迁移）；新增 `updateCheckEnabled`（默认开）、`updateCheckIntervalMs`、`updateIgnoredVersion`，启动与定时自动检查、5 分钟结果缓存、连续失败退避，并新增 `/update/status`；面板展示自动检查开关、周期、忽略版本、上次检查时间与手动「检查更新」。
- **文档与测试**：新增 `docs/TELEMETRY.md`，更新 `docs/CONFIGURATION.md`、`docs/API.md`、`docs/OVERVIEW.md`、`docs/README.md`、README/README.en 与 `test/telemetry.test.mjs`；`node test/verify.mjs` 现为 **271 通过 / 0 失败**（136 项单测，CI `--full` 为 274）。

### v4.2.1 · 社区标准化、双仓库与安全加固

- **双仓库与包元数据**：主仓库迁至 GitHub `dailylights/dsh-webai-gateway`，Gitee `dailylights/dsh-webai-gateway` 保留为镜像；`package.json` 补齐 `homepage`、`bugs` 与 `deepseek-harness`/`cordis`/`llm-gateway`/`model-router` 等生态关键词；面板「关于」与更新检查改为 GitHub Releases 优先、Gitee OpenAPI 回退。
- **社区约定对齐**：新增 `AGENTS.md`、`CODE_OF_CONDUCT.md`、`README.en.md`、`icon.svg`、`screenshots.json`、`locale/{zh,en}.json`（DSH 插件市场元数据）、`.gitattributes`；`package.json#files` 同步覆盖以上文件；README 增加徽章与英文入口。
- **安全加固**：面板 `/dsh-webai-gateway/*` 增加同源/回环 Origin 守卫（非回环来源返回 403），CORS 白名单从全路由收窄到仅 `POST /login/token` 书签脚本回填，避免外部网页借浏览器调用 `/config`、`/accounts/export`、`/factory-reset` 等敏感端点。
- **一致性修复**：面板「模型·路由」页签文案与全部文档统一；修正 `docs/OVERVIEW.md` 中硬编码的本机路径；`docs/DEPLOYMENT.md` 给出 GitHub/Gitee 直装命令。
- **验证增强**：`test/verify.mjs` 与新增 `test/community-standards.test.mjs` 覆盖社区规范文件、locale/screenshots 合法性、双仓库地址与 Origin/CORS 守卫；`node test/verify.mjs` 现为 **248 通过 / 0 失败**（129 项单测，CI 安装 DSH 后 `--full` 为 251）。

### v4.2.0（dsh-webai-gateway）—— 项目更名与兼容迁移

**原 `dsh-deepseek-web-v4` → `dsh-webai-gateway`（WebAI Gateway，显示名「网页版 AI 网关」），功能与防封等级不变。**

- **包与标识**：`package.json#name`、`bin`（CLI 命令 `dsh-webai-gateway`）、`author`、`repository`、客户端 `__ModuleLoader__.load` 模块 id、插件 `name`（`webai-gateway`）、`cordis.patch.yml` 的 insert id 与 `llm-pi-ai` provider id（均由 `deepseek-web-v4` 改为 `webai-gateway`）、模型注册总数仍为 31 个。
- **地址与状态**：面板接口前缀 `/dsh-deepseek-web/*` → `/dsh-webai-gateway/*`；默认状态目录 `$DSH_HOME/storages/dsh-deepseek-web` → `$DSH_HOME/storages/dsh-webai-gateway`；浏览器本地偏好键改为 `dsh-webai-gateway:*`；日志默认 `/tmp/webai-gateway.log`。
- **环境变量**：主变量改为 `DSH_WEBAI_GATEWAY_STATE` / `DSH_WEBAI_GATEWAY_PORT` / `DSH_WEBAI_GATEWAY_ENGINE_PORT` / `DSH_WEBAI_GATEWAY_LOG` / `DSH_WEBAI_GATEWAY_LOGIN_PORT`；旧变量 `DSH_DEEPSEEK_WEB_STATE` / `DEEPSEEK_BRIDGE_PORT` / `DEEPSEEK_ENGINE_PORT` / `DEEPSEEK_BRIDGE_LOG` / `DSH_DEEPSEEK_LOGIN_PORT` 保留为回退。
- **数据迁移**：首次启动若新状态目录为空，会自动从旧目录 `storages/dsh-deepseek-web`（或包内 `state/`）复制全部数据（账号、配置、台账、设备身份、AIMD、防封状态、chat/responses 映射等），不覆盖新目录已有内容；旧目录保留不删除。
- **显示名与文案**：设置页分区「网页版 AI 网关」；侧边栏左栏图标与整页面板标题「网页版 AI 网关」（侧栏短标签 `AI 网关`，英文 `WebAI Gateway` / `WebAI`）；关于卡片、安装脚本提示、README/文档/截图同步；DeepSeek 渠道显示名改为「DeepSeek 网页版」。
- **刻意保持不变（兼容）**：对外协议路径与 31 个模型 id、响应头 `X-DSV4-*` 与 `X-DSW-*`、面板 `PANEL_ID`/locale 命名空间与 CSS 类 `dswx-*`、DeepSeek 上游请求体模型名 `deepseek-web`、`/v1` 端口默认值（18081/18082）。
- **仓库与更新**：`repository`、面板「关于」链接、更新检查与一键安装地址统一指向当前主仓库 `https://gitee.com/dailylights/dsh-webai-gateway`（GitHub 镜像/CI 模板保留在 `.github/`，待 GitHub 仓库创建后再切换）。
- **测试**：新增 `test/rename-migration.test.mjs`（4 项），覆盖旧状态目录自动迁移、新目录非空不覆盖、旧环境变量回退与 provider/包名静态断言；全量 `node test/verify.mjs --full` **238 通过 / 0 失败**（123 项测试）。

### 未发布 · 开发者文档与维护体验

- 新增面向后续开发者的文档：`CONTRIBUTING.md`（环境/代码地图/硬约束/常见改动步骤/编码与 PR 规范）、`docs/ARCHITECTURE.md`（进程、模块分层、请求链路、路由/防封状态机、状态文件、DSH 集成）、`docs/DEVELOPMENT.md`（本地引擎/DSH web 调试、环境变量、测试写法、历史踩坑）、`docs/ADDING-A-PROVIDER.md`（Provider 契约与新增渠道/模型 8 步及硬编码同步 grep 清单）、`docs/API.md`（全部协议/admin/面板接口、响应头、错误码）、`docs/CONFIGURATION.md`（全部配置键默认值与生效方式、环境变量）、`docs/README.md`（按角色/权威来源的文档索引）。
- 新增协作基础设施：`.editorconfig`、`.nvmrc`、`.github/PULL_REQUEST_TEMPLATE.md`、`.github/ISSUE_TEMPLATE/{bug_report.yml,feature_request.yml,config.yml}`。
- 修复 `package.json` 中指向不存在文件的 `selftest` 脚本；scripts 改为 `test / verify / verify:full / check / prepublishOnly`；`files` 加入 `CONTRIBUTING.md`。
- `test/verify.mjs` 增加开发者文档存在性、Issue/PR 模板、scripts 有效性、Markdown 本地链接有效性（18 个文档）与 README 开发者入口检查；当时全量 **234 通过 / 0 失败**（加入 v4.2 更名迁移测试后为 235，`--full` 238）。

### v4.1.0（dsh-webai-gateway）
**可分发、可部署、可移动、侧边栏常驻（不削弱 v4.0 防封等级）**

- **侧边栏常驻入口**（`lib/client.js`）：官方 slot 双注册 `sidebar.panellist`（左栏「插件」组图标）+ `main`（整页面板），二者共用 `PANEL_ID='dsw-v4-panel'`；整页面板自带标题栏与滚动区，关闭调用 `layout.selectPanel(null)` 返回会话，卸载时仅在当前选中本插件面板时退出；保留设置页 `settings.section` 入口。自有 locale 命名空间 `dswV4`（zh/en），不出现原始 key。
- **客户端模块 id 修正**：`__ModuleLoader__.load` 的 id 改为包名 `dsh-webai-gateway`（DSH 0.3 `client-modules` 要求）。
- **发布形态**：新增根入口 `index.js`（转发 name/inject/apply）；`package.json` → v4.1.0、`main: index.js`、`files` 含 `index.js/cordis.patch.yml/docs/scripts/assets/test`、`engines.dsh >=0.3.0-rc.3 <0.4.0`、`engines.node >=22`、`dsh.plugin/kind`、`dsh.client.inject` 补齐 locale/ui-slots/ui-sidebar/ui-settings。
- **移动端响应式面板**：新增 `dswx-tabs / dswx-tab / dswx-stats / dswx-card / dswx-page-*` 类与媒体查询——≤640px 页签横向滚动、卡片单列收窄、指标 2 列、表格可横滚；`pointer:coarse` 下按钮 44px 触控、输入 ≥40px、复选框 22px、输入字号 16px；`copyText` 降级覆盖书签脚本复制，不假设 WebView clipboard；不依赖 `crypto.randomUUID`。
- **部署与文档**：`README.md` 按小白五问重写（含总览/手机/侧边栏示意图、Desktop 用 `desktop` profile、web/dsh-go 用 `web` profile、三步安装、四步使用、常见错误表）；新增 `SECURITY.md`、`docs/DEPLOYMENT.md`、`docs/MOBILE.md`、`docs/SIDEBAR.md`、`docs/ANTI-BAN.md`；`scripts/setup.sh`、`setup.ps1`、`check-dsh.sh`；`assets/overview.png`、`mobile.png`、`sidebar.png`。
- **CI/CD**：`.github/workflows/test.yml`（push/PR：单测 + 安装 DSH + 装包 + `verify.mjs --full`）；`release.yml`（tag `v*`：校验 tag=version 且 Release 不存在且指向当前提交 → 全量测试 → `npm pack` + SHA256 → `npm publish --provenance --access public`（`NPM_TOKEN`，`npm-release` environment 串行）→ GitHub Release）。
- **验证扩展**：`verify.mjs` 新增 dsh.bundle / 31 模型唯一性 / 侧边栏双注册与同名 / 客户端模块 id / files 含 cordis.patch.yml / engines / 移动端 CSS / 文档与脚本存在性等静态检查，全量通过（见交付说明）。

### v4.0.0（dsh-webai-gateway）
**防封引擎 V2（六类信号 + 熔断三态 + 账号 RPM + 调度预设）+ 协议/可观测性全面升级**

- **六类风控信号与独立动作**（`anti-ban-engine.mjs`）：
  `technical`（PoW/5xx/网络：不冷却、不退避、不换号）/ `soft_rate`（空流、429 带 retry-after、配额、普通 403：短冷却、换号）/
  `hard_rate`（429 无 retry-after、403 限流语义、40029：长冷却 30min、连续命中放大、AIMD 回撤）/
  `ban_suspected`（封禁/禁言/风险设备关键词：6h 冷却）/ `ban_confirmed`（biz_code 10 / 50006 / 40012、USER_IS_BANNED、永久封禁：永久摘除不恢复）/
  `auth_expired`（401/INVALID_TOKEN：停止轮询、走自动重登）。
- **熔断器三态**：`CLOSED / OPEN / HALF_OPEN`；冷却到期进入 HALF_OPEN 放行**单次探测**（探测中其余请求拒绝），成功→CLOSED，失败→OPEN 且冷却 ×1.5；探测超时保护 2min。
- **账号级 RPM**：`perAccountRpm`（默认 20/min，可按账号 `rpmLimit` 覆盖），独立于全局三级配额，超限拒绝并给出滑出时间。
- **调度预设**（`routingPreset`）：`balanced`（默认）/ `anti_ban_first`（RPM 余量优先）/ `strict_interval`（最久未用优先）；面板「模型·路由」可选。
- **设备身份独立性审计**：`auditAccountDevices` 标出 独立 / 缺失 / 疑似复用 与覆盖率；删除账号/清空账号时一并清理 device_id，避免删除再导入导致身份混用。
- **Token 续期调度器**（`token-refresh.mjs`）：千问 `GET /api/v2/auths/refresh` 静默刷新；过期前 `refreshLeadMs`（10min）触发、夜间 01-07 跳过、串行执行；失败标记 `authExpired` 并计数；引擎启动时自动运行（unref 定时器），支持 `POST /admin/refresh-tokens` 手动触发。
- **每日首请求探活**（`daily-probe.mjs`，`dailyProbe` 默认关）：每天首次使用账号前 `probeToken`，失效直接跳过并摘除。
- **OpenAI Responses API 兼容层**（`responses-bridge.mjs`）：`POST /v1/responses` 与非流式/流式（`response.created` / `output_text.delta` / `output_text.done` / `completed`）；`previous_response_id` 映射本地会话快照实现续聊。
- **严格模型模式**（`strictModel`）：显式模型不可用（渠道停用/无可用账号/未知模型）返回 `503 code=STRICT_MODEL`，不静默降级；响应头 `X-DSW-Strict-Model` / `X-DSW-Original-Model`；严格模式拒绝计数。
- **请求链路 ID + 流式心跳**：`X-DSW-Request-Id` 贯穿指标/台账/响应头；`streamHeartbeatMs`（默认 15s）在 delta 间隔过长时写 SSE `: ping` 注释保活（DeepSeek 与多渠道网关均已接入）。
- **可观测性扩展**：metrics 新增 `riskSignals`（六类计数）、`refresh`（成功/失败/跳过）、`strictModelRejections`、recent 带 `requestId`；总览新增 熔断三态统计、设备身份审计、Token 续期、严格模式拒绝、渠道能力矩阵新增协议覆盖列（OpenAI/Anthropic/Responses/Tools）。
- **面板**：「防封」页新增熔断器三态统计、设备身份独立性审计、每账号 RPM 与六类信号；「模型·路由」新增调度预设按钮与严格模型开关；协议端点补 Responses。
- **验证**：新增 `test/v4-upgrade.test.mjs`（13 项）；`node test/verify.mjs --full` **207 项全部通过**（114 项测试）；引擎冒烟验证 strictModel 503/响应头/请求 ID/Responses 路由/总览矩阵协议列。

### v3.2.0（dsh-webai-gateway）
**实时总览面板 + 请求指标 + 扩展对标（20+ 项目）**

- **请求指标采集**（`server/metrics.mjs`，纯内存、固定上限）：
  请求总数 / 成功 / 失败 / 成功率；分渠道、分模型、分路由规则、分请求类型统计；
  延迟均值 / P50 / P95 / 最大值；Token 累计（prompt/completion）；
  最近 40 条请求流水（时间、渠道、模型、规则、耗时、Token、账号标签、错误摘要，**不含正文与凭据**）；
  进程资源（RSS / 堆 / CPU ms / Node / 平台 / PID / 负载）。
- **总览聚合**（`server/overview.mjs`）：6 渠道就绪度与流量、渠道 × 6 能力矩阵、模型目录（31+ 模型与别名）、
  路由配置与规则命中分布、防封摘要、4 组功能清单、4 项差异化亮点；引擎休眠时由 gate 本地降级生成（`engineOnline=false`）。
- **新端点**：引擎 `/admin/overview`、`/admin/metrics`、`/admin/metrics/reset`；
  gate `/dsh-webai-gateway/overview`（优先取引擎实时数据）、`/dsh-webai-gateway/metrics/reset`。
  聊天/生图入口通过 `res.once('finish')` 自动记账，不侵入业务返回路径。
- **面板「总览」页签**（默认首页）：核心指标卡、资源占用、渠道流量占比条、能力矩阵表、
  路由规则命中、最近请求流水、模型目录芯片、能力清单、差异化亮点；支持「刷新」「重置统计」。
  原有账号 / 登录 / 用量 / 模型·路由 / 防封 / 运行 页签保持不变。
- **对标文档扩展**：`docs/COMPETITIVE-ANALYSIS.md` 重写为三层生态对比（网页版 free-api 系列、New API/One API/LiteLLM/Portkey 等网关中转站、GPT-Load/CLIProxyAPI/sub2api/OmniRoute/AxonHub 等凭据池），新增「面板可观测性对比」章节。
- **验证**：新增 `test/overview.test.mjs`（5 项：指标聚合、trace 记账、响应头兜底、总览聚合、防封透传）；全量 `node test/verify.mjs --full` 通过。

### v3.1.0（dsh-webai-gateway）
**高级防封引擎（最高强度）+ 中转站功能补齐**（本轮最重要升级）

- **高级防封引擎**（`server/anti-ban-engine.mjs`，六道防线）：
  1. **三级配额**（分/时/日滑动窗口，分钟级最强约束 3/min）；有界等待（配额打满最多等 25s，超时直接失败而非硬闯）。
  2. **熔断绝对时钟**：软限流 15min、疑似封号 6h；绝对时钟持久化，重启不加刑；成功一次即解除。
  3. **失败退避**：连续失败间隔 ×2 放大（封顶 8×），成功折半；带 ±jitter 抖动。
  4. **风控信号分级**：技术性问题（PoW/token/网络/5xx）不计风控；429 优先于封禁；空流=软限流；本地主动熔断不算上游风控。
  5. **指纹自洽审计**：UA ↔ Sec-CH-UA ↔ platform ↔ 时区 ↔ deviceMemory 一致性审计（只审计与提示，不伪造、不改真实请求头）。
  6. **夜间节律 + 会话复用**：深夜 01:00-07:00 配额 ×0.25；会话连续复用 20 次减少建会话往返。
- **全渠道覆盖**（关键修复）：防封引擎不仅接入 DeepSeek 引擎，也接入多渠道网关（manager.routeChat）——端到端实测第 4 次请求被分钟配额正确阻止，且本地熔断不误锁账号。
- **中转站功能补齐**：模型别名/重定向 `modelAliases`（如把 `gpt-4o` 映射到 `deepseek-v4-pro`），便于已有客户端无缝迁移。
- **面板「防封」页签**：三级配额水位、熔断倒计时、退避倍数、风控信号、指纹自洽审计（含内置请求头基线）、按账号重置防封状态、可调分钟/小时上限。
- **验证**：96 项单测（新增防封引擎 15 项），`node test/verify.mjs --full` 共 166 项通过；真实引擎 e2e 验证三级配额阻止第 4 次请求、熔断不误锁。

### v3.0.0（dsh-webai-gateway）
**六渠道统一反代 + 跨渠道智能路由 + 可调节判断模型**（以 v2.0 为核心，融合现有同类项目协议）

- **六渠道**（新）：在原 DeepSeek 之上新增 豆包 / 千问 / Kimi / 腾讯元宝 / 讯飞星火 五个渠道，共 31 个模型（含 `auto` 全渠道自动路由、旧别名），全部注册进 DSH provider。
- **跨渠道自动路由**（新）：`auto` 模型按问题内容自动分配到合适的渠道+模型（生图→有生图能力的渠道；识图→视觉模型；时效→联网；复杂推理→推理模型）；独立开关 `crossRouter`。
- **判断模型可调**（新）：`routeJudge=rules|llm`；LLM 模式用 `routeJudgeModel` 指定的模型做分类，失败自动回退规则引擎；`channelWeights` 可调渠道偏好。
- **图片生成/识别**（新）：`/v1/images/generations` 文生图（豆包/元宝/千问/星火）；图片识别走各渠道 vision 模型；豆包/元宝支持图生图与 bridge 降级。
- **额度展示**（新）：每个渠道/账号后展示额度限制形态与本地用量，面板新增「跨渠道自动路由 + 渠道与额度」区，可添加任意渠道账号、标注额度上限。
- **渠道账号隔离**（关键修复）：DeepSeek 引擎仅使用 deepseek 渠道账号，绝不会误用其他渠道 token；多渠道账号仅由 provider 管理器调度。
- **空流防线 + 故障转移**（新）：渠道返回空流（疑似软限流）自动换号，保持流式实时性。
- **资源优化**：元宝 QIMEI 签名模块（11MB JSON）改为 gzip 存储（3MB）+ 惰性解压加载，包体积从 12MB 降至 4.3MB。
- **DSH 适配**：cordis.patch.yml 模型 `input` 全部改为块序列（规避插件市场 `SUBMISSION_PATCH_AMBIGUOUS` 预检）；真实 `dsh --dump-config` 验证 15/15 目标模型进 provider。
- **验证**：81 项单元测试/协议/端到端测试，`node test/verify.mjs --full` 共 145 项通过；真实引擎 e2e 验证 auto 路由、显式渠道、文生图、bridge 对话全链路。
- 详见 [功能对比分析](./docs/COMPETITIVE-ANALYSIS.md) 与 [防封调研](./docs/ANTI-BAN-RESEARCH.md)。

### v2.0.0（dsh-webai-gateway）
**账号级智能路由 + 双开关 + AIMD 自适应防封**（基于 irerc 主干 + keb 能力合并）

- **账号自动路由**（新）：4 策略（idle-first / health-first / least-fail / round-robin），按健康度与空闲时长自动选可用号，冷却/失效/禁言号自动退出、健康号不受拖累，会话归属强亲和。独立开关 `accountRouter`。
- **内容自动路由**（保留）：`deepseek-auto` 按内容选模型，独立开关 `autoRouter`。两套路由可任意组合。
- **AIMD 自适应日预算**（新）：命中真风控（限流/禁言/封号）×0.6 回撤，连续成功 30 次 +0.1 回补，有下限保护；PoW/token/网络等技术问题不回撤。
- **风控信号分类**：`classifyFailure()` 严格区分技术性问题与真风控，避免一次上游算法升级让所有号被自己锁死。
- **429 长冷却**：默认 5 分钟起步（连续翻倍、封顶 30 分钟），可配置；旧 40s 行为可复原。
- **管理面板**：「模型·路由」页签新增双开关、策略选择、号池实时健康分与预算水位；新增 `/admin/routing` 状态端点。
- **验证**：51 项单元测试，`node test/verify.mjs --full` 共 84 项通过（含真实 DSH 加载）。
- 详见 [防封调研与同类对比](./docs/ANTI-BAN-RESEARCH.md)。

### v1.0.79
**修 bundle patch 的写法，让插件市场能过静态预检**

DSH-Store 的自动预检报 `SUBMISSION_PATCH_AMBIGUOUS`：`cordis.patch.yml` 里用了 YAML 内联序列（`input: [text]`）和空映射（`config: {}`），扫描器判成「Patch 内联序列需要人工审核」。

| 位置 | 以前 | 现在 |
|---|---|---|
| 模型 `input` | `input: [text]` | 块序列 `input:` + `- text` |
| 插件 insert 的 `config` | `config: {}` | 整行去掉（默认值等价） |

语义完全不变（本地用 yaml 解析器比对过前后对象全等），只是写法改成纯块结构，扫描器不再需要人工复核。

### v1.0.78
**「按新设备重置」：一条命令把这个账号在本机的身份清成全新设备**

| 环节 | 以前 | 现在 |
|---|---|---|
| 设备 id | 换 UUID，但只换了聊天那条 | 换 UUID，**登录页与聊天用同一个 id**（登录时用哪个 id，之后聊天就用哪个） |
| 登录会话设备 | 所有登录页共用全局 id | **每个登录会话一套 id**：换一次登录就是一台全新设备 |
| 登录 cookie | 留着 | 删掉 `jar-*.json` / `cookie-meta.json` / `login-sessions.json`，下次登录是全新浏览器会话 |
| 请求头指纹 | 清空 | 清空（下次登录重新采集） |
| 热身标记 / 最近使用 / 24h 发送计数 | 清空（计数是全局的） | 清空，**只清这个账号**，别的号不受影响 |

入口：账号卡片 →「更多」→**「按新设备重置」**（红色那颗，带二次确认）。

站点侧清不掉的三样，插件不会假装能清：**账号历史、对话内容、出口 IP、已下发的处置记录**。想真正像新设备，网络也要换（手机流量 / 另一条宽带）。

### v1.0.77
**登录页减负：一颗主按钮，其余折进「更多登录方式」**

以前的「账号」页第一屏堆了 4 行按钮（自动/推荐徽章、登录线路、登录方式、打开浏览器/系统浏览器、Apple），手机上几乎占满一屏。

| 以前 | 现在 |
|---|---|
| 自动 / 推荐 两个徽章 + 说明 | 去掉，改成两行说人话的提示 |
| 登录线路（自动/国内/英文页） | 折进「更多登录方式」 |
| 登录方式四连（内嵌/浏览器/粘贴/邮箱密码） | 折进「更多登录方式」 |
| Apple 登录、手动添加、批量导入 | 折进「更多登录方式」 |
| 主操作混在按钮堆里 | 顶部一颗蓝色大按钮「登录（打开浏览器）」 |

折叠区默认收起，要换路线/粘贴 token 再点开；内嵌窗口打开时仍然自动显示在下方。

### v1.0.76
**账号级设备隔离：一个号被封，不再牵连这台机器上的其它号**

以前 `state/device.json` 里只有一个 `x-device-id`，所有账号共用——站点按设备归因，封一个号等于给这台设备记了一笔，同机其它号迟早跟着被处理。

| 位置 | 以前 | 现在 |
|---|---|---|
| `x-device-id` | 全局一个 UUID | **每个账号一个 UUID**（`state/devices.json`） |
| 密码登录 / 自动重登 | 用全局设备 id | 用该账号自己的设备 id，登录设备和聊天设备一致 |
| 浏览器传输 | 全局 id | 该账号的 id |
| 「清除设备痕迹」 | 全局换 id（所有号一起变新设备） | **只换这个账号**的设备 id，其它号不动 |

迁移策略（不制造突发风险）：老账号第一次启动时**沿用原来的设备身份**，不一次性发新 id（同时冒出多台"新设备"更容易触发验证）。想换就逐个点「清除设备痕迹」，建议一次换一个、间隔几小时；此后新登录的账号自动分配独立设备 id。

### v1.0.75
**所有登录动作默认拉起浏览器**

| 入口 | 以前 | 现在 |
|---|---|---|
| 登录 Tab 主按钮 | 内嵌窗口 | **登录（打开浏览器）** |
| 账号卡片「重新登录」 | 内嵌窗口 | 浏览器登录 |
| 「更多」里的登录按钮 | 内嵌登录 | **登录（浏览器）** |

内嵌窗口只作为兜底：浏览器那条调不起来（接口报错 / 宿主拦 window.open 且地址也打不开）才自动切回内嵌，并明确提示。

### v1.0.74
**「重新登录」默认走浏览器登录**

登录失效账号上那颗蓝底按钮，点击后直接调 `浏览器登录`：真实浏览器打开登录页，你手动登一次，token 原地回填。内嵌窗口只在浏览器那条打不开时才作为兜底——WebView 里内嵌登录经常白屏，反而更慢。

| 情况 | 行为 |
|---|---|
| 正常 | 系统浏览器/新标签页打开登录页 |
| 宿主拦了 `window.open` | 把地址摊出来（可复制/长按），照样能登 |
| 浏览器那条失败 | 自动退回内嵌登录窗口 |

### v1.0.73
**登录失效的账号直接把「重新登录」摆出来；账号列表按「当前 → 可用 → 不可用」排**

| 改动 | 细节 |
|---|---|
| 重新登录前置 | `authExpired` / `needBrowserLogin` 的账号，卡片上第一颗按钮就是**重新登录**：打开真实登录页让你**手动**登一次，成功后 token 原地回填（不依赖保存的密码，脱敏邮箱/风控都拦不住） |
| 自动重登改名 | 「更多」里那颗用存密码的按钮改叫**自动重登（用存密码）**，和手动那条明确区分 |
| 排序 | 当前账号 → 可用 → 不可用（登录失效 > 禁言按到期时间从短到长 > 停用/手动禁用垫底） |
| 稳定 | 同组内按原有顺序，不随机跳位 |

### v1.0.72
**设置面板里一半按钮「点了没反应」——不是坏了，是原生对话框被宿主掐了**

手机 WebView 里 `window.prompt` / `window.confirm` 通常直接返回 `null` / `false`，不弹窗。改名、清除设备痕迹、删除、分组、清空用量这些操作全卡在这个判断上，表现就是「点了没反应」；「恢复上次登录」不用对话框，所以只有它能用。

| 问题 | 以前 | 现在 |
|---|---|---|
| 改名 / 删除 / 分组 / 清痕迹 | `window.prompt/confirm`，WebView 里静默返回 null | 自绘弹层（同源 DOM），输入框 + 取消/确定 |
| 打开登录页 | `window.open` 被拦 → 什么都不发生 | 拦下来就把地址摊出来，可复制、可长按 |
| 操作结果提示 | 横幅在最上面，滚到账号卡片就看不见 | 固定在视口底部的浮层，15s 自动消失 |
| 复制账号密码 / 导出 | 剪贴板被拦只报一句「复制失败」 | 直接把内容显示出来让你手动复制 |

### v1.0.71
**「模型返回空」其实是被要求做人机验证**

排查到你截图里那句 `returned a completed response with no content` 的真正来源：站点根本不回正文，只回

```json
{"code":40303,"msg":"CHALLENGE_REQUIRED","data":{"provider":"shumei","extras":{"expected_mode":"spatial_select"}}}
```

边界情况：这个 JSON **没有 SSE 空行**，以前只按 `\n\n` 切块的循环根本看不到它，于是变成「空回复」→ 重试 3 次 → 前端报 no content。用户看到的是「插件坏了」，实际是风控要你点一次空间选择。

| 以前 | 现在 |
|---|---|
| 空回复 × 3 次重试，最后 `no content` | 直接翻成人话，**不重试** |
| 报错看不出要做什么 | 「在『登录』页用真实浏览器完成一次验证」 |
| 每发一条都继续撞站点 | 挑战后**冷却 5 分钟**，冷却期内本地直接拒绝（撞一次只会拖长冷却） |

### v1.0.70
**第一条消息不再等了，整轮也不再被「假打字」拖慢**

三条实测出来的慢因，逐条拆掉：

| 慢在哪 | 以前 | 现在 |
|---|---|---|
| 首条消息 | `await` 两句 warmup 闲聊 + 节律，重启后第一句能等一分钟 | warmup 移到**空闲后台**（25s 无请求才跑），首句直接发 |
| 间歇后开口 | 不管隔了多久，都按 30s+ 的「输出间隔」摆着等 | 距上次请求 >90s 视为「人回来了」，**跳过间隔**（实测首字 2.4s） |
| 每一轮 | 打字时间按 prompt 字符数算，DSH 动辄几万字符 → 假打字 11~14s | prompt >800 字符不算打字（真人不会敲两万字），只留基数间隔 |

还顺手修了一个真问题：容器时区是 UTC，手机是 +08:00。

- `x-client-timezone-offset` 一直发成 `0`（UTC），和 `zh_CN` + 移动端 UA 自相矛盾 → 现在按设备时区发 `28800`
- 「深夜静默」用 UTC 判断，**下午两点被当成凌晨**，间隔凭空 ×2.6 → 现在用设备时区

日志也更诚实了：只在**真的等**的时候打 `[pace] 人类节律：等 Ns`，跳过时打 `[pace] 首轮/间歇后，跳过 Ns 间隔`。

### v1.0.69
**给「到底有没有流式」装上证据**

排查结论（实测，不是猜）：

| 检查 | 结果 |
|---|---|
| 网关直连 SSE（`/v1/chat/completions`, stream=true） | 314 个增量，首字 +2.8s，总 6.7s —— **确实在流** |
| 深度思考模式（`deepseek-reasoner`） | reasoning 首字 +1.4s，正文首字 +2.5s，总 3.6s —— **也在流** |
| 你那一轮 1 分 44 秒的日志 | `[pace] 人类节律：等 34s` + 首次使用 2 句闲聊 + thinking，**前 ~40 秒本来就没有任何输出** |

所以「看起来完全不流式」至少有三种可能：上游没流、网关没转发、客户端没渲染。这版把前两种变成可查的日志：

```
[stream] 首个增量 +2831ms
[stream] 收尾 chunks=314 firstMs=2831 total=6745ms
```

`chunks` 只有 1、或 `firstMs` 接近 `total` → 真没流；两者都正常而界面仍一次性出现 → 问题在客户端渲染，不在插件。

### v1.0.68
**「浏览器」这一档不再假装可用**

现象：传输层选了「浏览器」，界面写着「当前：真实浏览器 · /usr/bin/chromium」，下面却报 SIGTRAP、退出码 null。看着像「配好了却不工作」，实际是这一档在本机永远起不来（容器缺 dbus、`/dev/shm` 不可写、GL 初始化失败——`--headless=old`、`--single-process`、`--use-angle=swiftshader` 全部同样崩）。

改动：
- 探测失败时按钮直接标成 `浏览器（本机不可用）`，并降低透明度，鼠标悬停给出原因；
- 「当前：…」那行补一句 `（这一档在本机起不来：「自动」会跳过它落到本地伪装）`，不再让人以为它已经配好；
- 按钮仍可点（需要看日志时用），只是不再误导。

真要用真浏览器，请选「手机浏览器」——它接管的是你手机上那台 Chrome，不是容器里的 Chromium。前提是 `adb forward tcp:9222 localabstract:chrome_devtools_remote`（Termux 里跑，见 v1.0.66 说明）。

### v1.0.67
**流式真的流起来了：JSON 信封边收边解，不再等整段回复**

原因：模型回的是 `{"content":"…","tool_calls":[…]}` 这种信封，旧逻辑要等 `}` 到齐才 `JSON.parse`，然后把正文一次性发出去——前端看到的是「卡 20 秒 → 唰一下全出来」，首字延迟等于整段生成时间。

现在的做法（`server/json-stream.mjs`）：

| 环节 | 行为 |
|---|---|
| 收到 `{` | 进信封模式，同时开一个增量解包器 |
| 扫到顶层 `"content": "` | 逐字符解转义（`\n` `\"` `\uXXXX`），解多少发多少 |
| 转义被切开发 | 攒够 2/6 个字符再吐，不会漏出半截 `\u4e` |
| `tool_calls` 等其它字段 | 完全不碰，收尾统一 `JSON.parse` |
| 收尾 | 已流出去的不再重发；解析失败也不重复 |
| 非信封（用户真要一段 JSON） | 照旧整段返回，不误伤 |

顺带把契约收紧了一句：**要调工具的那一轮 `content` 必须是 `null`**——原来模型爱写「我先看看」，关掉过程话时那段已经被流出去收不回来了，现在从源头就不生成。

测试：新增 `json-stream` 一套（整段/3 字符切分/逐字符/`content` 在 `tool_calls` 之后/半截 JSON/结尾半个转义），11 套全过。

### v1.0.66
**浏览器起不来时不再只给一段红字：三个一键走法 + 日志折叠**

现象：手机上（容器里）自带 Chromium 一开页面就 `SIGTRAP`（退出码 133）。实测日志依次是 `Failed to connect to dbus` → `ANGLE … EGL initialize failed` → `Trace/breakpoint trap`，`--headless=old`、`--single-process --no-zygote`、`--use-angle=swiftshader`、`--disable-software-rasterizer`、`--mute-audio` 全部同样崩；`/dev/shm` 连 `df` 都 `Permission denied`。这是运行环境限制，不是路径/参数问题。

界面改动：
- 红字盒子压成三行：一句原因（截断）+ 一句结论 + 三个按钮；
- 按钮分别是 `用本地伪装`（native/curl_cffi）、`用手机浏览器`（device/真机 Chrome）、`自动选`；
- 原始 stderr 收进「为什么起不来（日志）」，需要排查时再展开。

真机浏览器这条路（最不容易被判自动化）已经在本机装好前置文件：
`/data/local/tmp/chrome-command-line` = `chrome --remote-debugging-port=9222 --remote-allow-origins=*`（644，shell 可读）。
剩下的只能你在手机上做：Chrome 打开 `chrome://flags` → 搜 `Enable command line on non-rooted devices` → 设 Enabled → 彻底退出 Chrome（划掉全部标签和后台）→ 重开 → 访问一次 chat.deepseek.com → 回来点「检测连接」。

### v1.0.65
**提示词改成人类对话：不再把 OpenAI 请求体 JSON 灌进聊天框**

之前每轮发出去的消息长这样（站点侧一眼就是代理）：
```json
{"model":"deepseek-web","messages":[{"role":"tool","content":"=== git status ===..."}]}
```
现在默认写成人和助手说话的样子：

```text
接着往下做，不用重新自我介绍。
（我之前的设定：你是一个写代码的助手…）
需要我跑命令或读文件时，你就只回一行这样的 JSON，我照做然后把输出贴回来：
{"tool_calls":[{"name":"bash","arguments":{"command":"ls"}}]}
能用的工具：bash{command,timeoutMs?}、read{file_path}、edit{file_path,old_string,new_string}…

我：帮我修一下 VSCode 移植崩溃
你：先看现状。
你（让我跑）：bash {"command":"git status"}
（我按你的意思跑了 bash）结果：
clean
…（省略 4820 字）…
我：继续，把 kotlin-stdlib 修好
（照旧：要跑东西就回那行 JSON，别贴代码块。不要重复我已经知道的设定。）
```

具体做了什么：

| 变化 | 为什么 |
|---|---|
| 去掉 `{"model":…,"messages":…}` 外壳 | 这个形状本身就是「我是反代」的自白，比频率更容易被抓 |
| system 压成一句「我之前的设定：…」 | 真人也会说「按之前说的来」，不会贴一整段 system prompt |
| 历史写成 `我：/你：` 对话体 | 网页聊天记录本来就是这么长的 |
| 工具调用写成「你（让我跑）：bash …」 | 不再出现 `tool_call_id` / `tool_calls` 字段名 |
| 工具输出截断到 1200 + 200 字，中间标「省略 N 字」 | 真人贴日志也会截断，5000 字原文是最明显的机器特征 |
| 工具清单只留短签名 `bash{command}` | 不再把整个 JSON Schema 铺进去 |
| 续聊只发新增内容 | 设定与工具说明只出现一次，之后就是正常聊天 |

回退开关：「运行设置 → 提示词形态 → API 原样」恢复旧行为（排查兼容问题时用）。

**也说清楚边界**：这只改变「发出去的文字长什么样」，不改变「用网页版聊天窗口跑 Agent」这件事本身；工具调用这件事仍然存在，只是不再以 API JSON 的形式出现。

### v1.0.64
**界面瘦身 + 「像人一样」亮到明面 + 打字节奏换成对数正态（参考开源人化库）**

一、**账号页不再吃掉半屏**
- 每个账号默认只有「检查」「更多」两个按钮；原来三行元信息（来源 / 登录时间 / cookie 项数）收进「更多」；
- 「更多」面板从「一行行大按钮」改成紧凑网格（约 88px 一格，小号字），展开也不占几行；
- 「添加账号」整块改成可折叠：没账号时自动展开，有账号时默认收起，标题写清里面有什么（登录线路 / 登录方式 / 内嵌窗口 / 邮箱密码）。

二、**「像人一样」一行说清**
账号区顶部新增一行状态：`像人一样：节律开 · 闲聊 2 句 · 本地伪装`。三个关键开关（人类节律、登录后先闲聊、出站传输）不用再点进「运行」里翻。

三、**打字节奏 v2：对数正态逐字累加**
旧实现是「整体一个随机字速」，方差形状不像人。现在按 [humanization-playwright](https://github.com/zvadizz01/humanization-playwright) 的做法改：
- 每个字的间隔取**对数正态**（中位 ~285ms，尾部能到 1s+），逐字累加；
- 标点后额外停 180~600ms（选词 / 想下一句），空格与换行停 60~220ms；
- 整段再叠一次 8% 概率的「犹豫」（+0.6~2.5s）；
- 发送前「读一遍」的停顿保留。
效果：100 字的中位耗时 20~45s（约 2.2~5 字/秒），样本有真实抖动，而不是每次都在 27 秒附近。

### v1.0.63
**真·手机浏览器档位 + 登录后闲聊热身 + 一键清除设备痕迹**

一、**手机浏览器（最真的那条路）**
新增传输档 `device`：接管手机上**已经在跑**的 Chrome / Edge 的调试端口，对话请求从**那台真浏览器**里发出去——
真进程、真证书链、真 HTTP/2 帧、真 cookie、真 DNS。代价是慢（每次请求多几十到几百毫秒）、页面要一直开着、更耗电，所以做成显式开关，不默认开。
- 自动探测 127.0.0.1 的 9222/9223/9224/9333，取 `chat.deepseek.com` 的页面目标，经 CDP 驱动；
- 用不了时**不静默降级**：界面直接给原因（例如「检测到 @chrome_devtools_remote 但被 SELinux 拒绝（EACCES）→ 只能走 TCP 端口」）和一次性配置步骤（chrome://flags 开命令行长、写 `/data/local/tmp/chrome-command-line`、`chrome --remote-debugging-port=9222`、彻底退出重开、先访问一次站点）；
- 「自动」档顺位变为：手机浏览器 → 本机浏览器 → 本地伪装（curl_cffi）→ Node 直连并亮红字。

二、**登录后先闲聊热身**
新账号第一次真正发消息之前，先按同一出站路径、同一套人类节律随便聊 1~2 句（内置 12 条短句随机挑，例如「你好呀」「今天有点累，你呢」），然后才发真实请求。
- 每个账号只做一次（记 `warmupAt`），失败不阻塞真实请求；
- 开关在「运行设置 → 登录后先闲聊」，句数 0~4 可调；
- 它改变不了「用聊天界面跑工具」的性质，只是让账号的前几条消息看起来像人，而不是「登录 → 立刻结构化请求」。

三、**清除设备痕迹**
账号「更多」里新增「清除设备痕迹」：换新设备 id（UUID v4）、清空请求头指纹、清空热身标记、把 24h 发送计数归零。
服务端只有 `/accounts/:id/reset-trace` 与 `/reset-trace` 两个入口，token / 密码保留，不会把你踢下线。
**必须说清它治什么**：治的是「本机这一侧的设备关联」；站点上的账号历史、对话内容、IP、处置记录不会因此消失，而且「换新设备」这个动作本身也可能触发一次额外验证。

四、**账号行减负**
每个账号默认只留「检查」「更多」两个按钮；登录、设为当前、打开登录页、改名、清除设备痕迹、删除全部收进「更多」。原来三行的元信息（来源 / 登录时间 / cookie 项数）并成一行。

### v1.0.62
**统一出站：同一账号只有一套 TLS 栈（这是最像「反代」的痕迹）**

真实浏览器只有一个网络栈。插件以前把「对话」交给 native（curl_cffi，JA4 = Chrome、HTTP/2），
却把「token 体检 / 密码登录 / PoW / 建会话」交给 Node 的 undici（HTTP/1.1、JA4 完全不同）。
同一账号、同一 IP、同一时间窗里出现两套指纹 —— 这比任何单个指纹细节都更像「中间有人在转」。

现在：`server/http.mjs` 增加统一出站钩子（`setUpstreamHook`），引擎初始化时把自己接上去，
**所有 chat.deepseek.com 出站一律走当前解析出的传输档**（浏览器 → native → node，只有前两档都不可用时才回落 node，并打日志）；
native sidecar 增加 GET 支持（体检/只读接口以前只能 Node 直连）。
回退链保证只回退一次、不递归，body 不会被二次 `JSON.stringify`。

### v1.0.61
**禁言/封禁识别升级：显示站点原文 + 精确到期时间**

之前只报「账号被站点禁言」，用户既不知道封了多久、也不知道为什么 —— 结果就是反复重试，把账号越推越深。这一版：

- 从上游返回里捞出站点**原文**（「由于违反用户使用规范，你的账号已被禁言至 2027 年 11 月 2 日 09:15，如有疑问请联系我们。」），存进账号并显示在账号行，前缀「站点原文：」。
- 中文日期兜底解析到期时间：「YYYY 年 M 月 D 日 HH:MM」→ 毫秒时间戳；站点没给 `end_at` 时也能算出确切期限。
- **时区修正**：站点文案是北京时间，之前按本机时区解释，容器里 `TZ=UTC` 时会算成「09:15Z」，比真实到期晚 8 小时。
- `50006`（禁言）与 `40012`（封号）继续分开：禁言只是不能发消息，别误判成封号去删号。

### v1.0.60
**人类节律：把「等距定时器」变成「有作息、要打字、偶尔走神的人」**

风控的主判据不是指纹，是行为统计。这一版把行为层补上（默认开，可关）：

| 维度 | 做法 | 为什么 |
|---|---|---|
| 打字时间 | 间隔按本轮消息字数增加（3.4 字/秒 + 发送前停顿，45s 封顶） | 真人不会 2000 字一秒打完；「长提示词秒发」是最容易被抓的模式 |
| 作息曲线 | 本地时间 01:00~06:30 间隔再 ×2.6，凌晨 3 点系数最低 | 24 小时均匀发包的账号一眼就是机器 |
| 走神停顿 | 每轮 5% 概率插入 8~75 秒 | 真人会去看别的窗口 |
| 每日上限 | 每账号 24h 滑动窗口默认 240 条，超了**报错停住** | 真人有「今天问够了」的边界；换号硬闯才像多开小号 |

同时给 native / node 两条路补上 Chrome 页内 fetch 才有的一组头：`sec-ch-ua`（与 UA / impersonate 同为 Chrome 131）、`sec-ch-ua-mobile: ?1`、`sec-ch-ua-platform: "Android"`、`sec-fetch-site/mode/dest`、`accept: */*`、`accept-language`。浏览器档不动（由 Chrome 自己生成）。

设置页只加一行：「人类节律」勾选 + 「每日上限 N 条/24h」，默认开。

**边界不变**：这套东西只降低「被统计特征识别」的概率，不构成不会被封的保证。

### v1.0.59
**界面简化为「一个档位 + 一个按钮」**
- 传输层主界面从 4 个按钮 + 2 行检测 + 3 条红字警告，收敛成：`自动`／`浏览器` 两个档位 + 一个「检测连接」+ 一行「当前：本地伪装 · python3 · curl_cffi 0.17.0」。
- 「检测连接」按当前生效档位自动选路（浏览器→测浏览器，本地伪装→测 JA4），不再需要记两个按钮的区别。
- `Node 直连`、浏览器路径、Python 路径、自动换号全部收进「高级选项（高危）」——旧实现仍在，但默认不可见。
- 红字警告去重：只有真正降级到 Node 时才提示（并给出一步修复路径），「浏览器起不来」只在强制浏览器档下单独提示。

### v1.0.58

「如何在所有手机上实现」的答案：**不依赖浏览器，也能拿到浏览器级指纹**。

**1. 新增 native 传输层（本地伪装）**
- `server/fingerprint-sidecar.py`（约 150 行）：常驻本地代理，用 **curl_cffi**（BoringSSL impersonate `chrome131`）发请求，SSE 原样 chunked 直通、不缓冲；只接受 `GET /__ping`、`GET /__ja4`、`POST /__fetch`，且 `__fetch` 只放行 `/api/*`，不会变成开放代理。
- `server/native-transport.mjs`（约 250 行）：找解释器 → 探测 `curl_cffi` → 缺依赖就自动装（`pip --target <状态目录>/native-libs`，没有 pip 就自建 venv + `get-pip.py`）→ 拉起 sidecar → 提供 `request/call`。
- 实测指纹（就在这台手机上）：`JA4 = t13d1516h2_8daaf6152771_02713d6af862`、HTTP/2 Akamai `52d84b11737d980aef856699f885ca86`、`http_version = h2` —— 和 Chrome 一致；Node 直连是 `t13d5212h1_…` + HTTP/1.1。
- 为什么这条路能覆盖**所有** DSH 客户端：它只需要 CPU 和 Python，不需要显示器、`/dev/shm`、可执行浏览器 —— 也不碰之前把 Chromium 搞崩的那些系统限制。

**2. 传输层选路变成三级链（默认 `auto`）**
- `auto = browser → native → node`：桌面端有能跑的 Chrome 仍走 CDP（最真实）；手机/容器里浏览器起不来就落到 native；native 也装不上才 Node，并亮红字说明风险。
- 设置页传输层多一档「本地伪装（手机首选）」，另有「检测本地伪装」按钮：真起一次 sidecar，把 **JA4 / H2 指纹 / 耗时**打在界面上。
- 新增 `nativePython`（解释器路径）与 `DSW_PIP_INDEX`（pip 镜像）两个口子。

**3. 引擎改动**
- 对话流解析抽成 `_readChatStream()`，`node` / `native` 两条路共用（限流 40029、禁言 50006/40012 判定不分叉）。
- `powHeader` / `createSession` 增加 `native` 分支，PoW 挑战也走同一条指纹通道。

**验证**：新增 `native-test.mjs`（11 组：配置三档 / 依赖探测与安装指引 / sidecar 起停 / 路径白名单 400 / SSE 状态码+content-type+分块完整 / **真 JA4 = Chrome** / 残块保留 / 限流 40029 / 禁言 50006 / 显式 native 不探测 / auto 顺序），配合更新后的 `transport-test.mjs`，全套 41 个用例通过。本机从「裸 python3 无 pip」实测自动装成功（venv + get-pip + `--target`，42MB 落在状态目录）。

**边界**：native 只解决「网络栈像不像浏览器」。频率、体量、行为模式仍然是风控主判据，这套改动不构成「不会被封」的保证。

### v1.0.57

修「明明有浏览器，插件却说检测不到 / 用不了」。三件事：

**1. 检测范围扩到真的能找到浏览器**
- 以前只扫 `/usr/bin/google-chrome`、`/usr/bin/chromium` 等几个固定路径。现在按 `PATH` 逐个找，再兜 `/opt/google/chrome/chrome`、`/opt/microsoft/msedge/msedge`、`/usr/lib/chromium{,-browser}/chrome`、`/snap/bin/chromium`、flatpak，以及 **Playwright（`~/.cache/ms-playwright/chromium-*/chrome-linux*/chrome`）/ Puppeteer（`~/.cache/puppeteer/...`）缓存**。很多机器（包括这台）的 `/usr/bin/chromium` 只是软链到这些缓存，只扫 `/usr/bin` 就会「明明有浏览器却检测不到」。
- 新增 `browserPath` 设置（高级选项里可填，等价 `DSW_BROWSER_PATH`）：自动探测不中时手填可执行文件路径。

**2. 区分「没有浏览器」和「有但起不来」**
- 检测分两级：① 冒烟启动（`--dump-dom about:blank`，12 秒超时）；② 真的起 `BrowserTransport` 连 CDP、开页面。
- 设置页显示：**找到的路径 + 版本 + 可启动 / 起不来**；起不来时给信号 / 退出码 / 最后几行日志。以前只显示「没找到 Chrome / Edge / Chromium」，把「装是装了，但环境跑不起来」也说成「没检测到」—— 这才是这次要修的真问题。

**3. 传输层从两档改成三档（默认 `auto`）**
- `auto`（默认）：优先真实浏览器；浏览器不可用时**自动回退 Node 直连**，同时在设置页亮红字「TLS 指纹可被识破，风险更高」。理由：`browser` 强制模式下，手机上/受限容器里插件会**完全不能用**——那不该是我替用户做的选择。
- `browser`（强制）：起不来就明确报错，绝不静默降级（保留 v1.0.56 的「不许骗我」语义）。
- `node`（高危）：旧实现。
- 配置迁移：v1.0.56 及以前的配置没有 `configVersion`，`transport: browser` 视为旧默认值，一次性迁成 `auto`（其它设置一项不动）；想改回强制浏览器点一下就行。

**本机实测**：这个 Android 容器里 Chromium **文件在、`--version` 能打，一开页面就 `SIGTRAP`**（Chrome for Testing 156 和 Chrome Stable 157 都一样；`/dev/shm` 不可读、`/proc/sys/fs/inotify/*` 被 mask）。所以这台机器上 `auto` 会解析成 `node` 并亮红字，`browser` 会给出「浏览器找到了但起不来：/usr/bin/chromium（…156.0.8078.4）—— 一开页面就崩溃（信号 SIGTRAP）」而不是「检测不到」。用例 `transport-test.mjs` 重写为 11 组断言（默认值 / 老配置迁移 / 三档切换 / `browserPath` / Playwright 缓存命中 / 版本与可用性 / auto 判定与可用性一致 / 强制 browser 不回退 / 起不来时的错误文案 / `transportStatus` 回退标记 / 收尸），全套 40 个用例通过。

### v1.0.56

把参考实现里**最硬的两条**落地了（用户确认：默认用新的，旧实现全部收进「高级选项」并加高危提示）。这两条都属于破坏性变更，所以每条都有独立回滚开关。

**1. 传输层：默认走真实浏览器（TLS/JA4 指纹 = 浏览器）**
- 默认 `transport: browser`：对话请求由本机 Chrome / Edge 的**真实页面**发出（CDP 驱动），页面是**真的登录着**的（cookie + `localStorage.userToken` 都装进去，装完 reload 让站点自己的 JS 跑起来）。
- **PoW 改到页面上下文里解**：官方自己的 wasm 在官方自己的页面里跑 —— 公开文档把「Node 里 WebAssembly 解挑战」列为明确的封号触发条件。
- 找不到浏览器 ⇒ **明确报错**，不静默退回 Node；设置页有「测试浏览器传输」按钮（真起一次浏览器再收尸，给可用/不可用 + 耗时）。
- 回滚：设置页切「Node 直连（高危）」，或 `DS_NETWORK_TRANSPORT=node`（立即生效）。要过人机验证时 `DSW_BROWSER_HEADED=1` 开可见窗口。
- 新增 `server/browser-transport.mjs`（约 400 行，零第三方依赖，用 Node 自带 WebSocket 说 CDP）。

**2. 自动换号默认关闭**
- 旧的「失效/被限流就换下一个号」收进「运行设置 → 高级选项（高危，默认关闭）」；默认直接报错停下。
- 理由（参考实现原话）：几分钟内换号继续发是极强的机器行为特征，多号交替活跃更像「有组织的规避」，会加剧账号关联。

**还没做的（仍然是破坏性）**：会话清理策略（`immediate` / `deferred` 批量删）—— 我们本来就是「按 DSH 会话复用、不删」，相当于参考实现里请求最少的 `keep` 档，所以没有改。

**本机实测**：这个容器里 Chromium 起不来（`SIGTRAP`，`/proc/sys/fs/inotify/*` 被 mask），所以浏览器传输在这台机器上会**明确报错**并提示切回 Node —— 这恰好验证了「不静默降级」那条。桌面端装了 Chrome/Edge 就是默认可用。用例 `transport-test.mjs`（8 组断言：默认值 / 切换保存 / 环境变量回滚 / 找浏览器 / 不可用时错误信息必须带操作路径 / 自检接口 / 收尸）全绿；既有 31 个用例重跑通过。

### v1.0.55

学参考实现（`cv-superding/dsh-deepseek-web-login`）的防风控做法，把「请求形状」这一层也管起来。背景是账号又被禁言（截图里的站点提示），这类处置通常同时看**频率**和**体量**，所以两边一起改。

**节奏：从「固定间隔」改成「随机区间 + 三道闸门」**
- 同一账号的发送间隔在区间里**随机取**（默认 2500~4500ms；保险模式 5000~8000ms）。固定间隔方差≈0，统计上就是「定时器特征」，真人打字不是等距的。
- 滚动窗口限速收紧到 **30 分钟 20 次**（保险模式 12 次）——参考实现被吊销那晚是 22 分钟 49 次、间隔 8~12 秒。
- 长任务保护：阈值 10 → **15 轮**，长休 25~70 秒 → **60~180 秒**；「距上次请求超过 10 分钟」才算人歇过（以前 2 分钟门槛会被「隔一两分钟再来一波」洗掉，长休永远不触发）。
- 顺手修掉一个真 bug：设置页改完「发送间隔」后引擎仍用旧值（启动时把配置注入了环境变量，之后改文件不生效）。现在状态下发即生效，不用重启引擎。

**提示词：把「发给 AI 的内容」也瘦下来**
- 技能目录压缩成**只留名字**一行（45 条约 11k → ~500 字符，省 90%），模型仍能用 `skill` 工具按名字加载。
- 工具描述上限 **220 字符**（以前逐字照发，单个工具可到 2000+）；参数说明压缩到 40~60 字符，`sandbox_permissions` / `justification` 这类「只在被拒后才用」的参数不再带描述。属性名/类型/必填一个不少，否则模型拼不出合法参数。
- 剥掉站点注入的 `<ds_safety>…</ds_safety>Safe` 安全分类块（真机实测它会被当正文吐出来，那一轮既没回答也没工具调用）。

**回滚开关**（环境变量，不用降级版本）：`DSW_WEB_COMPACT_TOOLS=0`（工具描述逐字照发）、`DSW_WEB_STRIP_SKILLS=off|all`（技能目录原样/整块删）、`DSW_WEB_TOOL_DESC_CHARS=<n>`。

**这不是万灵药**：以上只降低被识别为自动化的概率，不构成「不会被封」的保证。参考实现还有两件这里**没做**（需要你确认，属于破坏性变更）：PoW 改到真实浏览器页面里解（现在仍在 Node 里用官方 wasm 解）、请求走 Chromium 网络栈（现在是 Node 的 TLS 指纹）。

用例：新增 `prompt-slim-test.mjs`（7 组断言：技能压成名字 / 工具描述 220 字 / 元参数无描述 / 两个开关能回滚且省 ≥30% / `all` 档 / `ds_safety` 三种形态 / 间隔区间随机 200 次抽样方差>0 + 窗口与长休参数）。既有 31 个用例全部重跑通过。

### v1.0.54

**主题：功能不减，界面收口 —— 顶部页面切换条 + 账号操作折叠 + 登录方式切换。**

- **页面切换条**：设置页顶部新增吸顶页签（账号 / 登录 / 用量 / 运行），7 张卡按用途分组，一次只渲染显示一页（不在当前页的卡 `display:none`，DOM 状态保留，切回来不用重新拉数据）。当前页写入 `localStorage`（`dsh-webai-gateway:tab`），刷新不跳页；「结果条」「需要重启」提醒在所有页都可见。
- **账号卡精简**：每个账号默认只露 **检查 / 登录 / 设为当前 / 更多**，其余 12 个操作收进「更多」（按账号独立展开，可同时展开多个）。新增主登录入口：「登录」= 存了密码走内嵌自动填表，没存密码走登录页原地回填 token。
- **标题栏精简**：默认 **新建分组 / 全部体检 / 更多**；导出备份、导入备份、查重复、多选收进「更多」。
- **登录方式切换条**（学 `dsh-deepseek-web-login` 的登录方式列表）：内嵌窗口 / 系统浏览器 / 粘贴 token / 邮箱密码，一次只展开一种，选择记在 `localStorage`（`dsh-webai-gateway:loginMethod`）。原来的三条线路、手动 token、批量导入、批量邮箱密码登录**全部保留**。
- **测试**：新增 `tabs-ui-test.mjs`（33 项：页签分组与切换、卡片显隐、折叠展开、登录方式切换、localStorage 持久化）；`account-layout-test.mjs` / `sessions-ui-test.mjs` 按新布局更新断言（先展开「更多」再验功能仍在，功能项一条没删）。

> 升级说明：只改 `lib/client.js`（前端）与 `package.json`，刷新设置页即可；若看到旧界面，重启 DSH 一次即可加载新包。

### v1.0.53

**主题：登录与账号管理补全到「不用再问怎么办」的程度。**

- **登录会话（jar）可恢复**：`server/proxy.mjs` 新增 `listLoginSessions()` / `noteLoginSession()` / `forgetLoginSession()`，只记元信息（归属账号、时间、回传次数、cookie 名），**cookie 值永不外传**。登录页回传 token 时会带上会话 id（`x-dsweb-sid`），账号记录里存下 `loginSid`。新增「登录会话」卡：列出本机会话、一键「用这次会话登录」、「清理」。站点没掉登录时重开同一会话即可把 token 抓回来，不用密码和验证码。
- **显式会话复用**：登录代理支持 `?__dsweb_sid=xxx`，只在浏览器没带 `dsweb_sid` 时生效，绝不覆盖当前会话；会打一行 `SESSION reuse` 日志便于排查。
- **重复账号检测与合并**：`duplicates()` 按 `user_id` / 完整邮箱分组；`mergeDuplicates()` 每组保留「存密码 + 有指纹 + 最近使用」的那个，把 cookie / 密码 / 分组 / 指纹先并过去再删除，并把指向被删账号的「当前账号」改成保留者。面板提示 + 「一键合并」。
- **批量操作与排序**：`bulkAccounts()` 支持 enable / disable / delete / group，`moveAccount()` / `reorderAccounts()` 持久化 `order` 字段；面板加「多选」勾选条与每账号 `↑` `↓`、单账号「导出」（`exportAccount()`，不含密码）。
- **删除账号的连带清理**：删掉当前账号时清空 `activeAccountId`，不再留下指向幽灵账号的配置；批量删除同样处理。
- **路由**：`GET /accounts/duplicates`、`POST /accounts/duplicates/merge`、`POST /accounts/bulk`、`POST /accounts/reorder`、`POST /accounts/:id/move`、`GET /accounts/:id/export`、`GET /login/sessions`、`POST /login/restore`、`POST /login/sessions/forget`。
- 新增测试 `account-mgmt-test.mjs`（44 项：order/move/reorder、重复检测与合并、单账号导出、批量、删除清凭证、会话列表/记录上限/非法 sid 拦截）、`mgmt-route-test.mjs`（33 项：以上路由端到端）、`sessions-ui-test.mjs`（26 项：会话卡、恢复按钮、勾选批量、排序按钮、重复提示）。

> 升级说明：改了 `server/*` 与 `lib/*`，需**重启 DSH**；UI 刷新设置页即可。新增的「登录会话」卡在旧配置下会自动排进卡片顺序（`sectionOrder` 已含 `sessions`）。

### v1.0.52

**主题：把参考仓库剩下的功能补齐，并把面板做成现代的样子。**

- **账号分组**：`groups.json` 只存组的定义，账号记录里只放一个 `groupId`。新建 / 改名 / 删组都在账号卡里；每个账号多一个分组下拉。排序规则：当前账号所在的组置顶 → 其余按顺序 → 「未分组」垫底（`groupId` 指向已删除组的账号也归到未分组）；空组照样显示，组可以折叠。**分组只影响显示**，不参与切号、会话复用与凭证，删组只删定义、不动账号。
- **调用台账**：新增 `server/ledger.mjs`，按天写 `ledger/YYYY-MM-DD.jsonl`（单日文件 2MB 软上限，保留 7 天，写失败一律吞掉）。记录结束时刻、耗时、成功失败、失败分类（限流 / 登录态 / 网络超时 / 上下文超限 / 被取消）、账号。面板新增「调用台账」卡：1/6/24/72 小时窗口、调用/成功/失败/间隔中位/间隔 p90 五个数字、每小时调用量直方图、失败分类 chip、磁盘占用。间隔口径：**本次开始 − 上次结束**（`at - ms`），只统计对话调用、按账号分组统计，失败的调用也计入（它同样占了等待窗口）。
- **cookie 过期构成**：登录代理现在会顺手记下站点 `Set-Cookie` 的**名字与到期形态**（不存 value），账号卡与登录状态卡显示「N 项 · X 会话级 · Y 持久级 · smidV2 还剩 M 天」。会话级 cookie 是「又要重登」的常见原因，现在能直接看见。
- **登录状态卡**：插件版本、引擎状态、适配器注册与模型列表、PoW wasm 自检（带耗时）、登录代理健康（缓存资源数/登录页是否已缓存）、账号池指纹与存密码覆盖、当前账号、cookie 构成；点「重新检测」额外做站点连通 + 当前 token 只读校验，结果用红/绿/灰圆点标出。
- **界面现代化**：标题前加细渐变条、标题/数字统一字重与等宽数字（`tnum`）、下拉框自绘箭头、键盘焦点环（`focus-visible`）、细滚动条、台账五个统计块用响应式网格、小时直方图用块字符（`▁▂▃▄▅▆▇█`）画 —— 仍然只在插件面板内生效。
- 新增测试 `dsw-feature-test.mjs`（33 项：分组规整/重名/悬挂指针/置顶、台账间隔与失败分类、hours 取整夹紧、cookie 构成、导出导入带 groupId）+ `groups-ui-test.mjs`（24 项：分组分区与置顶、折叠、下拉、台账卡、状态卡渲染）。老 20 个测试文件全过。

> 升级说明：改了 `server/*` 与 `lib/*`，需**重启 DSH**；UI 刷新设置页即可。台账从这版开始记，历史调用没有记录。

### v1.0.51

**主题：账号为什么容易被封，这版直接对着原因改 —— 并顺手把面板做得更像样。**

- **同号并发强制 1（最重要的一条）**：以前 `perAccountConcurrency` 默认 2，同一账号允许两条请求同时在跑。参考实现实测「双窗口并发 6 分钟内被限流 1 天」—— 这是所有封号原因里最硬的一条，现在配置层强制为 1，不给调大的口子（全局并发仍可调，多账号照样能并行）。
- **回放真实浏览器指纹头**：脚本直接发请求永远没有 `x-hif-dliq` / `x-hif-leim` / `x-client-*` 这些站点前端自己加的头，这是「机器味」最硬的证据之一。现在登录页会把页面自己发出的这些头抄一份，随 token 一起回传，插件白名单校验后存到账号上，PoW / 建会话 / 对话三个请求全部原样带上。白名单外的头（尤其 `authorization`）一律丢弃，不会复用也不会泄露。
- **账号卡显示登录来源 / 登录时间 / 是否已采集指纹**，一眼看出哪个号还是「裸奔」状态（没采集指纹的号登录一次就自动补上）。
- **「退出并登录其它」按钮**：把这个号从账号库移除（token / cookie / 保存的密码一起删）并立刻打开登录页去登另一个号，对应参考实现里「退出并登录其它账号」的语义，不用先删再找入口。
- **界面统一升级**：卡片改圆角 + 轻投影 + 顶部微渐变，标题层级拉开，按钮/输入框加 hover 与焦点环（`focus` 时蓝色描边 + 光圈），代码片段改成圆角底色，整体留白收紧一点 —— 只在插件面板内生效，不碰 DSH 自己的样式。
- 新增测试 `fingerprint-test.mjs`（17 项：指纹采集白名单、`authorization` 拒绝、超长值拒绝、落库与回放链路、同号并发强制 1）。

> 升级说明：改了 `server/*` 与 `lib/*` —— 需**重启 DSH**；UI 部分刷新设置页即可。指纹要**重新登录一次**才会采集到（老账号显示「未采集指纹」）。

### v1.0.50

**主题：先把登录做成「一定打得开」—— 登录页和静态资源都改成缓存优先。**

- **修「内嵌登录白屏 / 一直转圈」的真正瓶颈**：上游拿一次登录页要 12 秒 × 3 次重试，`main.js` 实测要 **47 秒**才回来；以前的顺序是「先等上游、失败才回缓存」，浏览器早就白屏了。现在只要本地有缓存就**毫秒级直接返回**（实测登录页 29ms、`main.js` 22ms、CSS 10ms），再在后台更新一份。
  - 页面缓存超过 5 分钟就在后台用一个带 `x-dsweb-refresh` 标记的「自我请求」刷新，用户永远不用等上游；
  - 页面缓存键按 path 归一（`__dsweb_acct` / `__dsweb_auto` 只是前端运行时读的），不同账号的登录链接共用同一份缓存，命中率更高；
  - 静态资源缓存键本来就丢掉 `?t=`，现在同一份缓存对所有加载都有效。
- **新增诊断接口** `GET http://127.0.0.1:18090/__dsweb/health`：返回 `{ ok, port, uptimeSec, cachedAssets, pageCached, site }`。以后再出现「打不开」，先看一眼 `pageCached` 和 `cachedAssets`，就能分清是缓存空、还是上游/风控在拦。
- 登录页请求在风控 202 时仍未变：重试 3 次（1.2s / 2.5s）→ 页面缓存 → 友好错误页；静态资源 2 次快速重试 → 缓存 → 502，不会返回 200 空内容。
- 新增测试 `proxy-cache-test.mjs`（7 项：页面缓存命中、静态资源命中含任意 `?t=`、content-type 正确、未命中不伪装成功）与 `proxy-health-test.mjs`（4 项）。

> 升级说明：只改了 `server/proxy.mjs`，但它是被 DSH 主进程加载的 —— **需要重启 DSH** 后生效（重启后第一次打开登录页会走缓存；缓存空时会自动抓一次，之后就快了）。

### v1.0.49

**主题：照 `dsh-deepseek-web-login` 的账号库补齐登录侧功能（原有实现全部保留）。**

- **「设为当前账号」**：账号卡上新增按钮，设完立即生效（不发任何请求），下一轮请求优先用它；它不可用（冷却 / 失效 / 禁言）时自动落回原来的轮询逻辑。账号名旁边有绿色「当前」标记。以前只有轮询，想固定用某个号只能靠 `defaultAccount`。
- **改备注**：账号卡「改名」只改显示名，不动 token / cookie / 密码；导入备份时备注会一起带过来。
- **导出 / 导入备份**：账号管理右上角新增「导出备份」「导入备份」。导出是带时间戳的 JSON（含 token / cookie / 备注 / 邮箱，**不含明文密码**），导入按 token 去重、已存在的只补 cookie 和邮箱，不会覆盖账号状态。换机器 / 重装 DSH 搬账号库就靠它。
- **登录态探活间隔可配**：运行设置里新增输入框，默认 30 分钟（参考实现的 `probeIntervalMs`），0 = 关闭定时探活、只靠「全部体检」手动查；改完立刻按新间隔重排。启动后 15 秒那一次仍会跑。
- **「失效 / 被限流时自动换号」开关**：默认**开着**，行为与之前完全一致（某个号失效或被限流，本轮自动换下一个）；关掉就明确报错停住，不再悄悄换号 —— 参考实现的建议是几分钟内频繁换号机器特征太强，容易被当成多开小号。
- **登录状态信息更全**：账号记录里补上「登录来源」和「最近一次登录成功时间」；禁言/封禁那行显示**倒计时**（还剩 X 小时 Y 分），不用自己算。
- 新增测试 `accounts-library-test.mjs`（34 项：当前账号优先与回落、改名、导出/导入 round-trip 与去重、非法条目跳过、探活间隔与自动换号配置的夹取、路由与界面入口）。

> 升级说明：改了 `server/accounts.mjs`、`server/config.mjs`、`server/engine-http.mjs`、`lib/index.js` —— 需**重启 DSH**；`lib/client.js`（按钮 / 开关 / 倒计时）刷新设置页即可。账号库备份文件等同于账号本身（含 token），别外传。

### v1.0.48

**主题：内嵌登录「白屏 + 登录成功却没存下来」修到底，顺手把节奏改成不容易被限流的。**

- **修内嵌登录存不进去（关键）**：登录页一直是在本机独立 origin（`127.0.0.1:18090`）里打开的，但 token 回传却直接 POST 到 DSH 的 `127.0.0.1:38445` —— 跨域预检一旦被浏览器/系统 WebView 拦掉，页面只显示一句「网络失败 … Failed to fetch」，token 明明抓到了却没进账号池。现在改成本机代理上的同源接口 `/__dsweb/report`，由代理在服务端转发给插件：没有跨域、没有预检，网关挂了也会回一句能读的 JSON 错误而不是白屏。
- **登录代理加固**：上游 TLS 断开、WAF 返回 202 挑战、偶发 5xx 都不再直接把白页丢给用户 —— 页面请求最多重试 3 次（1.2s / 2.5s），仍失败就发 30 分钟内缓存过的整页 HTML，最后才是一张说人话的错误页（含「重新加载 / 用系统浏览器打开」的指引）；静态资源保留磁盘缓存兜底。
- **不再每次点「内嵌登录」都重启代理**：以前每点一次都会关掉旧代理再起新的，正在加载的 iframe 直接被掐断（表现就是白屏），页面缓存和 keep-alive 连接也一起丢掉。现在只在 `server/proxy.mjs` 真的改过时才重载，并在启动后预热一次登录页，把整页缓存和连接先建好。
- **cookie 兜底**：登录页回传 token 时一并把页面自己的 cookie 带回来（排除插件自己的 `dsweb_sid`）。服务端按 `dsweb_sid` 读本地 cookie 罐偶尔会读不到 —— 电脑端全新安装后「登录成功但没有 cookie」基本就是这条路径。
- **异常账号的两个出口更明确**：登录失效 / 被禁言 / 被封禁 / 设备风控拦住的账号，卡片上会直接说明「点『存账号密码』填一次完整邮箱+密码 → 之后『内嵌登录』自动填表、失效也能自动重登；不想存就点『内嵌登录』自己输一次」；存过密码的账号仍然有「复制账号密码」（复制到剪贴板去 Chrome 手动登）。没存密码的异常账号按钮文案也从「存密码」改成「存账号密码」，密码输入框提示写明用途。
- **防限流（参考 `dsh-deepseek-web-login` 的做法）**：
  - **滚动窗口限速**：任意 10 分钟内最多 16 次（保险模式 8 次），超了就等最老那次滑出窗口 —— 小间隔洗不掉「十分钟发二十次」这种计数，账号级静默限流多半撞在这上面。
  - **连续轮次长休**：连着跑满 10 轮插一次 25~70 秒的长休，真人不会一口气几十条。
  - **认出站点自己的限流**：业务码 `40029`、HTTP 429、错误信封里的「操作过于频繁 / Too Many Requests / rate limit」现在都归为「被限流」（以前被当成普通上游错误直接抛，既不冷却也不退避，紧接着再发只会再撞一次）。
  - **退避改成 40s 起翻倍、90s 封顶、+0~30% 抖动**（连续被限流会翻倍，5 分钟内没再被限流就清零），冷却用的是算好的具体时长，不再按失败次数二次翻倍。
- **界面**：内嵌窗口下方加了一句白屏说明（先「重新加载」，再不行「用系统浏览器打开」，token 一样回填）。
- 新增测试：`ratelimit-test.mjs`（21 项：限流分类、SSE 限流识别、间隔抖动、滚动窗口、长休、退避曲线）与 `proxy-report-test.mjs`（8 项：同源回传转发、cookie 字段透传、插件 400 原样透传、网关挂掉时的可读错误）。

> 升级说明：这次改了 `server/proxy.mjs`、`server/inject.html`、`server/engine-http.mjs`、`server/http.mjs`、`server/request-mode.mjs`、`server/accounts.mjs`、`lib/index.js` —— 需要**重启 DSH** 才会生效；`lib/client.js`（白屏说明、存账号密码文案）刷新设置页即可。

### v1.0.47

**主题：把「经常登录失效」查清楚 —— 主动体检，并且只对真失效动手。**

- **新增登录态主动体检**：启动后 15 秒扫一遍、之后每 20 分钟一次，逐个账号请求只读接口 `/api/v0/users/current`（不消耗对话额度）。以前只有「对话整轮失败」才会发现掉登录；现在一失效就在账号卡上显示出来，存了密码的账号当场自动重登。
- **修「检查」按钮的误判**：账号卡的「检查」以前只要请求失败就调 `markAuthExpired` —— 网络抖动、站点 WAF 拦截页（HTTP 202 一段 HTML）、5xx 都会把好账号标成「登录失效」，用户看到的就是「又掉登录了」。现在统一走新增的 `server/token-check.mjs`（`probeToken()` → `valid` / `invalid` / `unknown`）：只有站点明确回 `INVALID_TOKEN`（401 / 40002 / 40003）才算失效，`unknown` 只记日志、不动账号状态，界面如实回一句「这次没验出来，没有改动账号状态」。
- **对话中的 401 先复检再下结论**：引擎遇到 auth 类错误先复检 token —— 复检有效就按临时故障原地重试一次（不标失效，也不去撞自动重登触发风控）；没验出来就换号继续，同样不标失效；只有明确失效才走「自动重登 → 标记失效」。日志顺带带上账号 id + 邮箱，下次出问题能直接定位是哪个号。
- **自动恢复被误标的账号**：体检发现某账号其实还有效、却被历史上的误判标成「登录失效」时，自动改回正常并记一条日志。
- **账号卡新增「全部体检」**：一次验完所有账号，一句话汇总（检查几个 / 失效几个 / 恢复几个 / 重登成功几个 / 没验出来几个）。
- 新增测试 `token-check-test.mjs`（12 项：200 / 401 / 40003 / 40002 / 202 WAF / 429 / 502 / 网络异常 / 空 token）与 `engine-auth-test.mjs`（7 项：401 但 token 有效、401 但没验出来、401 且明确失效，三条处理路径都守住）。

> 升级说明：`server/token-check.mjs`、`server/login.mjs`、`server/engine-http.mjs`、`lib/index.js` 需要**重启 DSH** 后生效；`lib/client.js`（「全部体检」按钮）刷新设置页即可。自动重登依赖账号里保存的密码 —— 账号卡上没有「已存密码」标签的号，失效后仍需手动登一次。

### v1.0.46

- **修「本轮运行失败 / CONTEXT_WINDOW_EXCEEDED」**：DSH 的 pi-ai 适配器有一层「静默溢出」判定 —— 成功返回（`stop`）但 `usage.input + cacheRead > contextWindow` 时，会把这一轮判成上下文溢出并整轮丢弃。插件之前把站点 SSE 里的 `response.accumulated_token_usage` 当成「本轮上下文 + 输出」来算 `prompt_tokens`，但它其实是**本次网页会话累计消耗**（每轮都在上一轮基础上继续加，日志里从 1527 一路涨到 459441）；长对话里 `prompt_tokens` 就被算成 40 万+，于是明明成功的回复被误杀成 `CONTEXT_WINDOW_EXCEEDED`。
  - 新增 `server/usage.mjs`：`prompt_tokens` 改为按**本次真正发给站点的请求**（messages + tools）估算，站点累计值只留作诊断日志（`[usage] ... accumulated=...`）；
  - 上报值再按声明的 131072 做一次上限钳制，任何情况下都不会因为自己的 usage 越界把成功回复判死；
  - 顺带修正上下文仪表：以前长对话动辄显示 100%+，现在反映真实请求大小；插件累计用量统计也不再被放大。
- **上下文窗口改成真实 128K（131072）**：以前为了抬高自动压缩阈值，把窗口虚报成 192K（196608），导致 DSH 上下文仪表一直偏低（100K 只显示 51%）。现在 `contextWindow / defaultContextWindow` 如实写 131072，压缩阈值改由 `compaction-basic` 配置抬到约 110K（`thresholdRatio: 0.85`、`headroomTokens: 4096`），既显示真实又不会几轮就压一次。
- **修「模型回 JSON 工具调用却不执行」**：模型有时不按约定吐 `@@TOOL@@`，而是直接回一段 OpenAI 信封 `{"content":null,"tool_calls":[{"name":"bash","arguments":{...}}]}`（甚至带 ```json 围栏）。以前这段 JSON 会原样显示在聊天里、命令不执行。现在：
  - `parseApiReply` 兼容信封式回复：`tool_calls` / 扁平参数（`command` 直接放外层）、`arguments` 是字符串或对象、未知工具名过滤；
  - 流式输出一旦发现回复以 `{` / `[` / ```json 开头就先缓冲，解析成功再当工具调用发出去，避免前半段 JSON 泄漏成正文；
  - 流结束后再兜底扫一次正文里的 `"tool_calls"`，仍然解析成真正的工具调用（`json-calls-test.mjs` 8 个用例守住）。
- **设置界面：灰色小字说明收进「?」按钮**：运行设置、请求模式、登录线路、内嵌窗口、Apple 线路、邮箱密码登录、维护操作等处的次要说明文字，不再各占一整行，统一变成对应控件旁的一个小 `?` 圆点；点一下展开浮层（再点收起，同一时间只开一个），悬停也有 `title` 提示。常用操作和状态（点击展开/收起、脱敏、最后使用、错误提示）仍保持直显。
- 新增测试 `usage-test.mjs`：长对话不再被累计值污染、pi-ai `isContextOverflow` 不再误判（同时复现旧口径确实会被判溢出）、极端超长请求的钳制、缓存合计不超过 prompt。

> 升级说明：`lib/client.js` 刷新设置页即可；`server/server.mjs`、`server/usage.mjs`、`server/stream-parser.mjs`、`cordis.patch.yml` 需要**重启 DSH** 后生效（重启后上下文仪表和历史会话的用量口径才是新的）。

### v1.0.45

- **修「一个账号多设备登录，容易被风控踢下线」**：根因是插件里存在**三套设备身份** —— 密码登录用 `state/device.json`（还是 32 位 hex，站点只认 UUID v4，会判 `INVALID_DEVICE_INFO`），登录页由站点前端自己随机生成 device id，而 node 引擎的 HTTP 请求**完全不带** `x-device-id`。同一个账号在站点看来就是三台设备反复登录。
  - 新增 `server/device.mjs`：统一生成/持久化 UUID v4 设备身份（旧的 hex 一次性迁移），并额外支持重置；
  - 引擎请求（`server/http.mjs` 的 `baseHeaders()`）统一带 `x-device-id` + `x-device-model: ""`，和站点前端一致；
  - 登录代理在 `<head>` 里预置 `localStorage["deepseek-device-id:chat"] = 插件 UUID`，并给页面里的 `fetch` / `XMLHttpRequest` 补上 `x-device-id`，登录页从此固定是这台「设备」；
  - 密码登录、内嵌登录、引擎请求、token 校验全部共用同一个 UUID。
- **并发重登合并**：同一账号同时多个请求 401 时，以前会各自发起一次密码登录（站点上多出多次会话/设备）。现在 `reloginAccount` 按账号做单飞（inflight），并发调用共享同一次结果。
- **升级提示**：设备 id 变化后站点可能要求一次邮箱验证码（当成新设备登录），在内嵌/浏览器登录页输一次即可；账号安全里的旧设备列表建议顺手清一下。
- 新增测试 `device-test.mjs`：UUID v4 校验、旧 hex 迁移、三处身份一致、代理登录页预置与占位符替换、iframe 不被 XFO/CSP 挡。

> 升级说明：`lib/client.js` 刷新设置页即可；`lib/index.js`、`server/*`（device/http/login/proxy/relogin）需要**重启 DSH** 后生效。

### v1.0.44

- **登录时自动保存账号密码到本机**：内嵌窗口（以及走本机代理的浏览器登录）登录成功时，插件会把登录表单里的邮箱 + 密码一起回传，并 **AES-256-GCM 加密**保存在 `state/credentials.key` 管的本地凭据里，挂到对应账号上：
  - 注入脚本从两处拿：站点自己的登录请求体（`/api/v0/users/*` 里的 `email` / `password`），以及提交/点「登录」时从表单输入框里再抄一份（有的自定义组件不发 submit）；
  - 新账号：`addAccount` 直接带着密码入库；
  - 指定账号（URL 带 `__dsweb_acct`）：`replaceToken` 之后再用 `setCredential` 原地补存，不会多出重复账号；
  - 开关：「运行设置 → 登录时自动保存账号密码到本机」（`saveLoginCredential`，默认开，也可 `DS_SAVE_LOGIN_CREDENTIAL=0` 关掉）；密码不会写进日志，`/state` 也不会返回密码（有测试守着）。
- **内嵌登录自动填表**：存过密码的账号点「内嵌登录」会**自动填好账号密码并自动提交**；只存了完整邮箱的账号会先自动填邮箱，密码输一次后就被保存，下次全自动。密码自动填好后如果站点要邮箱验证码，仍需在这一页手动输入。
- **提示与状态同步**：登录成功的横幅会说「账号密码已加密保存在本机」，账号行立刻出现「已存密码」徽标；之后 token 失效可以靠它自动重登，也能用「复制账号密码」导出。

> 升级说明：`lib/client.js` 刷新设置页即可；`lib/index.js`、`server/inject.html`、`server/config.mjs` 需要**重启 DSH** 后生效。

### v1.0.43

- **修「打开登录页」登录后拿不到 token**：账号行的「打开登录页」以前直接 `window.open('https://chat.deepseek.com/sign_in')`，那是**站点官网**，页面上没有插件注入脚本，登录完 token 不会回传，插件永远等不到。现在改成走本机登录代理（`127.0.0.1:18090/sign_in`，也就是 `/login/browser` 背后的真实地址）：
  - 系统浏览器能接（手机端）就交给系统浏览器；桌面端 `window.open` 新标签页；
  - 登录成功后注入脚本照常回传 token，账号状态原地更新 —— 不用再手动复制 token；
  - URL 带上 `__dsweb_acct=<账号id>`，回传的 token **原地替换这个账号**，不会在账号池里多出一个重复账号。
- **`/login/browser` 返回值更诚实**：以前固定回 `opened: true`（桌面端其实没开），现在真的去等设备桥 `/app/open` 的结果：`opened: false` 时前端才知道要自己开新标签页。
- **没存密码的异常账号也能内嵌登录**：登录失效 / 被封 / 禁言 / 需要浏览器登录、且没保存密码的账号，现在也显示「内嵌登录」按钮（不自动填表），登录成功后 token 原地替换该账号，不用再走「复制 token → 手动添加」。
- **注入脚本识别 `__dsweb_acct`**：登录页从这个参数知道「这次登录的是哪个账号」，回传时带上 `accountId`，宿主用 `replaceToken` 原地更新。

> 升级说明：`lib/client.js` 刷新设置页即可；`lib/index.js`、`server/inject.html`、`server/config.mjs` 需要**重启 DSH**（或等宿主热重载）后生效。

### v1.0.42

- **新增内嵌登录窗口（实验）**：设置页「添加账号」现在可以把真实登录页直接嵌在页内，不用再切浏览器 / 等系统浏览器弹出来。
  - 新增宿主路由 `POST /login/embed`：复用同一个本机登录代理（18090），把 `/sign_in` 地址交给设置页；带 `accountId` 时顺带签发一次性票据，账号密码自动填好。这条路由**不调用** `openOnDevice`，不会弹系统浏览器。
  - 设置页里是一个 iframe（登录页跑在独立 origin，cookie 只在本机），带「重新加载 / 用系统浏览器打开 / 关闭」；登录页里的脚本登录成功后 `postMessage` 通知设置页，设置页自动关闭窗口并刷新账号列表。
  - 账号行有保存密码时同时给「内嵌登录」（自动填表）和「浏览器登录」（新标签页，旧方式）两个按钮，互不影响。
  - 注入脚本在 iframe 里会把 `target=_blank` 链接改成当前窗口跳转、`window.open` 兜底，避免点了链接被浏览器拦掉卡在中间页。
- **系统浏览器线路完整保留**：`/login/browser` + `openOnDevice` 原样不动，内嵌窗口旁边就有「用系统浏览器打开」；内嵌白屏、被站点风控挡住或需要走 Apple 授权时都能退回旧路。
- **回滚开关**：设置页「运行设置」新增「在设置页里内嵌登录窗口（实验）」，取消勾选立即回到 v1.0.41 的行为（登录页走新标签页/系统浏览器）；也支持环境变量 `DS_EMBED_LOGIN=0`。配置项 `embedLogin` 默认 `true`。
- **Apple 登录标为实验性**：Apple 授权页禁止被内嵌（`frame-ancestors 'none'` + 顶层窗口校验），所以 Apple 只能走外部窗口。按钮改为「Apple 账号登录（实验）」，`/apple` 页面也加了「实验性 · 优先级低」标记，说明这条线路不是主路径。
- **旧版本后台兼容**：宿主还是旧版（没有 `/login/embed`）时点内嵌登录会明确提示「重启 DSH 后再试」，不会偷偷改成弹窗口。
- 本轮改动：`lib/client.js` 是客户端热更（刷新设置页即可）；`lib/index.js`、`server/config.mjs`、`server/inject.html` 需要**重启 DSH** 后才生效。

### v1.0.41

- **修「各对话详情」全叫同一个名字**：对话标签以前直接取第一条 `user` 消息，而 DSH 的自动续跑/检查会把每个会话的第一条消息都写成同一句「This is an automatically generated check」，于是 5 个对话看起来一模一样。
  - 现在优先取「第一条真正有内容的用户消息」当标题（跳过自动检查/续跑这类套话，至少 6 个字符）；
  - 老记录没法回溯，显示时把这类套话统一显示成「自动检查 / 续跑会话」；
  - 每行补上网页会话 id 和更新时间（`#8d3af0b6 · 11/01 10:42`），一眼能分清是哪一条；
  - 加了一行说明：按网页会话统计，同一会话续聊会累计到一起，所以「轮次」比对话条数多。

### v1.0.40

- **账号行布局重做**：以前邮箱、徽标、6~7 个按钮全挤在一个 flex 行里，窄一点就把「删除」单独挤到第二行，看着很别扭。现在拆成三层：
  - 第一行：完整邮箱 + 「已存密码」/「正常」/「禁言中」等徽标；
  - 第二行：状态说明（禁言至…、登录失效、风控提示等）单独占一行；
  - 第三行：操作按钮统一 `6px 10px` 紧凑样式、文字强制不换行，按钮行整体可折行 —— 现在 8 个按钮也排得下，不会再出现孤零零的「删除」。
- **新增「复制账号密码」**：实测站点风控会把插件内的登录一起拦掉（连真实网页自动填表都可能过不去）。现在账号行直接提供「复制账号密码」，把保存的完整邮箱和密码写进剪贴板：
  - 复制内容就是 `账号：xxx@qq.com` + `密码：xxx` 两行，手机剪贴板可直接粘进 Chrome；
  - 另配「打开登录页」按钮，一键打开 `chat.deepseek.com/sign_in`；
  - 登录成功后在「手动添加」里贴 token 回填即可（或直接把 token 贴回同一个账号）；
  - 没存密码的账号不会显示这个按钮，先点「存密码」。
- 禁言/封号账号的提示文案也补上了「点复制账号密码去 Chrome 手动登录」，不再只让你干等或删号。

### v1.0.39

- **新增「请求模式」（原始 / 保险）**：设置页「运行设置」里多了一个二选一开关，两套提示词真的不一样：
  - **原始模式**：提示词就是你原本的请求 —— messages 原样、工具 schema 完整、不加任何额外说明（只在末尾保留一行回复格式约定），历史预算约 118k tokens。
  - **保险模式**：提示词最前面插入一段「【使用规范】」（不输出违法违规、色情、暴力、仇恨、攻击性内容，遇到就礼貌拒绝并给合规替代），工具描述压到 200 字、历史预算约 48k，并在末尾要求「输出前先自检」；同时发送间隔抬到 5~8 秒随机区间、窗口次数更紧、同账号并发强制 1。
  - 两种模式共用同一个账号池、工具协议和流式解析，随时切换，改动下一轮对话生效。
- **Apple 登录白屏有救**：Apple 自己的授权页在 Edge / 微信内嵌窗口里经常白屏且不报错。`/apple` 页现在会显示「用 Chrome 打开」的提示和一键复制本页地址，并加了 45 秒看门狗 —— 超时会明确告诉你「可能白屏了，换 Chrome」，不会再无声卡住。
- **Apple 登录按钮在需要重启时禁用**：避免在旧版本后台里点开 404 页面。

### v1.0.38

- **新增「Apple 账号登录」**：添加账号卡片里多了一个「Apple 账号登录」按钮，点开是本机的一个授权页，用 Apple ID 授权后直接把 id_token 换成 DeepSeek 登录态并入库（和站点自己的 `/oauth/apple/login` 同一条路），不用再去站点登录页里找按钮。
  - 新 Apple 账号被站点要求「绑定手机号」时，会明确提示去浏览器登录页完成绑定（这一步只能人工做），不会把失败伪装成成功。
  - Apple 返回风控 `RISK_DEVICE_DETECTED`、封号、凭证失效等错误都分别翻译成了人话。
- **禁言 / 封号识别**：站点现在会 `禁言`（错误码 50006，返回 `end_at`）或 `封号`（40012）来处置违规账号。插件会：
  - 从 `users/current` 的 `chat.is_muted` / `mute_until` 和对话流里的 50006 认出来，记下到期时间；
  - 到期前**账号池不会再用它发消息**，自动切到别的号，不再一调用就报错；
  - 账号行显示「禁言中」徽标和「禁言至 2026/11/4 08:27」的说明，封号显示「已封禁」；点「检查」会如实返回禁言状态。
- **密码登录被站点前置风控拦住时不再误报**：`users/login` 现在经常直接回 HTTP 202（WAF 挑战）或 403（Request Blocked），以前会被显示成「未知原因（{}）」。现在识别成「站点前置风控拦截」，按风控处理（6 小时冷却 + 提示改用浏览器登录），并在登录请求被 40029（按 IP 限流）拦时按限流处理，不再反复空撞。

### v1.0.37

- **被设备风控拦下时改用「浏览器登录」（自动填表）**：站点的 `users/login` 会回 `RISK_DEVICE_DETECTED`（设备风控），脚本密码登录这条路从此一直是死的。现在认得出这个错误：账号行直接提示「站点设备风控拦住了脚本密码登录」，并给出「浏览器登录」按钮 —— 点一下就在真实网页里打开登录页，**保存的邮箱和密码会自动填进表单并提交**（站点的 JS 自己完成风控/PoW），登录成功后 token **原地回填到同一个账号**，不会多出一个重复账号。需要邮箱验证码时在这一页输入 6 位码即可。
- **风控期间不再反复撞**：命中风控后该账号冷却 6 小时，后台扫描（启动时 + 每 10 分钟）也不会再拿它去试密码登录，避免越撞越黑；点「改密码」重新保存凭证或「浏览器登录」成功后标记自动清除。
- **自动重登的退避更合理**：验证码 30 分钟、风控 6 小时、限流 10 分钟、密码错 5 分钟，各自分开处理，不再把「密码错」和「被风控」混成一个模糊的失败提示。
- **登录请求体对齐站点前端**：`users/login` 补上 `mobile` / `area_code` 空字段、`os` 改成 `web`，少字段的请求更容易被当成脚本。
- 顺手修掉：浏览器登录回填 token 时按账号 id 原地更新，之前会新增一个「浏览器登录」账号。

### v1.0.36

- **账号列表显示完整邮箱**：站点的用户接口只返回脱敏地址（如 `262*****77@qq.com`），以前就把它当账号名存了下来，看着分不清是谁、拿去自动重登还会必然失败。现在邮箱分两个字段：`emailFull` 只存用户自己填过的完整地址并优先显示；上游回的脱敏地址只作兜底，并在旁边标「（脱敏）」。
- **补邮箱不用带密码**：账号行按钮变成「填邮箱」（脱敏时）/「存密码」，只填一个完整邮箱也能保存（会做格式校验，拒绝保存带 `*` 的地址）；保存后列表立刻显示完整地址。
- **脱敏地址不再空跑重登**：如果保存的邮箱是带 `*` 的地址，自动重登会直接给出「请填完整邮箱和密码」的提示，不会每两分钟拿一个必然失败的地址去登录一次。
- 用邮箱 + 密码登录时，`users/login` 拿到的是脱敏邮箱，但登录表单里填的是完整地址，现在会存成 `emailFull`，所以新登录的账号一开始就显示完整邮箱。
- **浏览器登录也会带上完整邮箱**：登录页注入脚本会记住表单里填的邮箱（并拦截 `/api/v0/users/login` 的请求体），回传 token 时一起回传，所以「在插件里登录」的账号也直接显示完整地址，不用再手填。

### v1.0.35

- **修正「邮箱登录要挂 VPN」的错误说法**：邮箱 + 密码登录在中国大陆网络下本来就能直连使用，不需要 VPN / 代理。界面上的「海外账号需 VPN」徽标改成「国内网络可用」，「海外（邮箱注册）」线路改名为「邮箱（英文页）」，说明文字也改清楚了：邮箱 / Google 账号选「邮箱（英文页）」，国内手机号账号选「国内」，两者都只是登录页语言不同。

### v1.0.34

- **保存账号密码，token 失效自动重登**：用「邮箱 + 密码」登录时可以勾选「保存账号密码」，密码用本机密钥 AES-256-GCM 加密后存在 `state/accounts.json`（密钥单独放 `credentials.key`，权限 0600），接口永远不会把密码回传前端。
  - **失效即重登**：对话中途撞到 401 时，先用保存的密码换一个新 token，然后**同一个账号原地重试**，不会打断对话、也不会白白浪费一次轮换。
  - **点「检查」也会自动补登**：token 失效的账号不必手动操作；启动后与之后每 2 分钟还会扫一遍「失效且存了密码」的账号。
  - **需要验证码的情况**：新设备首次密码登录可能被要求邮箱验证码，此时不会硬撞上游（避免反复发码），账号行会提示去手动「重新登录」一次；设备被站点记住后，后续就是全自动了。
  - **给老账号补密码**：已有账号行多了「存密码」按钮，填一次邮箱+密码会立刻验证（验证通过才算存好）；也可以「改密码」「删除已存密码」。
  - 账号列表里存了密码的账号会显示蓝色「已存密码」徽标，并多一个「重新登录」按钮。
  - 运行设置里新增开关「token 失效时用保存的密码自动重新登录」（默认开）。

### v1.0.33

- **token 统计改用上游真实数字**：网页接口的流里其实带了 `accumulated_token_usage`（站点自己分词算出来的「上下文 + 输出」合计），以前没用上、全靠按字数估。现在优先用它反推 `prompt_tokens`，上下文越大越准，不会再把长对话的输入量估小。
- **缓存读取修对了**：以前只认「插件自己记的那条网页会话还在不在」，一旦换了账号、站点回收了会话、或者 DSH 压缩历史换了指纹，缓存读取就直接掉成 0。现在按前缀语义算：除了最后一条 assistant 之后新追加的内容，其余都已经在上下文里，算缓存命中；全新对话（还没有 assistant 消息）才记 0。长对话实测能到 99%+，和官方 API 的 `prompt_cache_hit_tokens` 语义一致。
- **续聊固定回到同一个账号**：网页会话属于某个账号，多账号轮换时第二句换了号，上游会回 `invalid chat session id`。现在每条对话都会记住自己的账号，续聊照着回；万一那个号不可用，会自动换新会话 + 完整上下文重试一次，不再把 502 甩给用户。
- **分词系数校准**：中文 0.52、英文 1/3.8，跟着 DeepSeek 真实分词器走（原来 0.7 把中文估多了三成）。
- **设置页用量卡片显示缓存读取**：`总 tokens / 输入 / 输出 / 缓存读取（命中率）/ 轮次`，各对话详情里也加了「缓存」一列。

### v1.0.32

- **安装后明确提示需要重启**：插件会比对「磁盘上装好的版本」和「正在运行的版本」，只要不一致，设置页顶部就出现橙色横幅：「已安装 vX，需要重启 DSH 后生效（当前运行 vY）」，并写明重启方法。装完即刻出现，不会再让人以为没生效。
- **「维护」拆成两块**：上半「版本更新」（检查更新 / 复制链接 / 安装），下半「数据与还原」（清空用量 / 重置设置），中间分隔线，更新和还原不再混在同一排按钮里。

### v1.0.31

- **安装链接可以直接复制**：Release 说明里的安装地址改成代码块（GitHub 自带复制按钮），不再是被自动识别成超链接、换行后没法选中的样子。
- **插件界面加「复制链接」**：查到新版本时，「维护」卡片里多一个「复制链接」（复制 gh-proxy 镜像地址，一键粘贴到别的设备）；「关于」卡片的仓库地址旁边也能一键复制。

### v1.0.30

- 一键安装补两道保护：装之前先看磁盘上已有的版本，已经是最新就不重复下载；link 安装（开发模式）直接拒绝并给出下载地址，不会动链接。

### v1.0.29

- **检查更新后可以一键安装**：查到新版本时，「维护」卡片会多出一个绿色「安装 vX.Y.Z」按钮。
  - 从 gh-proxy 镜像下载（失败自动回退 GitHub 直链），解压后只替换 `<DSH_HOME>/profiles/<profile>/node_modules/dsh-webai-gateway` 这一个目录；
  - 旧目录先备份成 `dsh-webai-gateway.bak-<时间戳>`，替换失败自动回滚，只保留最近一份备份；
  - 安装前会先停掉引擎子进程；装完提示「重启 DSH 后生效」。
  - 如果当前是 link 安装（开发模式），不会动链接，只把安装包下好并提示路径。
- 安装包和进度都在「维护」卡片里直接看得到，不用再去 GitHub 手动下载。

### v1.0.28

- **「已是最新版本」不再显示在运行设置中间**：操作结果以前统一塞在「运行设置」卡片里，点「检查更新」后提示就夹在勾选框和空闲休眠之间，位置很怪。现在结果横幅固定在整块设置最上方（可点 × 关闭，15 秒自动消失），「维护」卡片里也会常驻显示「当前版本 vX.Y.Z / 最新版本」。
- **账号显示账号名**：账号以前全叫「浏览器登录」，失效时分不清是哪个号。现在会自动补上邮箱（启动时补、检查时补），账号列表直接显示邮箱；登录失效的账号会额外提示「登录已失效，需要重新登录（邮箱）」。

### v1.0.27

- **修复「浏览器登录抓不到 token」的真正原因**：v1.0.26 里为了从网络层抓 token 写的那段注入脚本，正则里的 `/` 没转义，被模板字符串吃掉后整段脚本语法错误 —— 于是状态栏、提示、抓取全部失效。现在注入脚本拆成独立文件 `server/inject.html`（不再受转义影响），并在发布前做了语法校验。
- **抓取来源扩到四条**：请求头 `Authorization: Bearer …`、登录/MFA 响应里的 `token`、`localStorage`（含 `{value:…}` 包一层的老格式）、Cookie 与 **IndexedDB**（站点新版把登录态搬到这里）。随便哪条能拿到就立刻回传。
- **新增「提取并保存 token」按钮**：登录页右上角，已登录状态下点一下就会从当前页面把所有来源扫一遍，不用重新登录。
- **抓不到时有诊断**：页面 12 秒内没抓到 token，会把「localStorage / Cookie / IndexedDB 清单」回传给插件（只记 key 名，不记值），日志里可查，方便定位。
- **「检查更新」修好了**：之前 `res` 变量名把 HTTP 响应对象盖住，一点就报 `res.writeHead is not a function`。现在正常返回，没有新版本时明确显示「当前已是最新版本 vX.Y.Z（无需更新）」。
- **风控拦截不再白屏**：登录页返回 AWS WAF 人机验证（202 challenge）时自动重试两次，仍失败会显示中文说明页（等 30 秒重试，或改用邮箱+密码登录）。

### v1.0.26

- **修复 v1.0.24 的编辑事故**：维护 / 页面设置 / 关于 三张卡片被误删（表现为「之前的数据全都没了」），已恢复。
- **数据不再随插件升级丢失**：状态目录从「插件包内 `state/`」迁移到「`~/.dsh/storages/dsh-webai-gateway/`」，首次启动自动把老数据复制过去（已有数据不会被覆盖）。
- **浏览器登录能抓到 token 了**：站点新版本把 token 存进 IndexedDB，原来只轮询 `localStorage.userToken` 抓不到；现在直接从网络层取（请求头 `Authorization: Bearer …`，以及登录/MFA 响应里的 `user.token`），新旧存储方式都覆盖。
- **维护卡片新增「检查更新」**：查 GitHub 最新 release，与当前版本比较，给出下载链接（含 gh-proxy 镜像）。
- **接口 404 有明确提示**：返回 `HTTP 404：该功能需要重启 DSH 后才会加载`，不再静默无反应。

### v1.0.25

- **批量登录支持验证码排队**：粘贴多行 `邮箱----密码` 后，需要验证码的账号会自动发码并列入「待填验证码」清单，每个账号一行输入框，逐个填 6 位码即可完成登录，不用重新走一遍密码流程。
- 批量结果会区分「已登录 / 待验证码 / 失败（含服务端原因）」。

### v1.0.24

- **新增「邮箱 + 密码登录」**（不再依赖浏览器）：设置 → 网页版 AI 网关 → 添加账号 →「邮箱 + 密码登录」。
  - 邮箱登录在中国大陆网络下**可以直连使用，不需要 VPN**；邮箱 / Google 注册的账号把「登录线路」选成「邮箱（英文页）」即可。
  - 新设备首次登录会被要求邮箱验证码，界面会自动多出发码/填码两栏（支持 MFA 流程）。
  - 登录成功后自动加入账号池，失败会返回服务端原文（如 `PASSWORD_OR_USER_NAME_IS_WRONG`）。
- **批量登录**：一次粘贴多行 `邮箱----密码` 或 `备注----邮箱----密码`，逐个登录并加入账号池，需要验证码的行会单独列出。
- **批量导入 token**：手动添加区块支持多行 `备注----token----cookie`，一次导入多个已有账号。

### v1.0.23

- **注册页可用性提示**：`/sign_up` 会做人机验证，在本地反代域名（127.0.0.1）下常常过不了，表现是「注册」按钮一直转圈。现在注册页顶部会提示改用**邮箱验证码登录**（首次登录自动创建账号，效果等同注册），并给出返回登录的路径。
- **登录按钮不再遮挡页面**：注入的「没有账号？邮箱注册 / 退出本页登录」移到右上角竖排，注册页自动隐藏注册入口，不再压在「返回登录」上。
- **登录/注册失败有据可查**：所有 `/api/v0/users/*` 请求只要返回的 code 非 0（或 biz_code 非 0），页面底部就会显示服务端原文；请求超过 15 秒没返回也会提示。

### v1.0.22

- **登录页不再白屏**：静态资源（main.js 等）带 2 次快速重试（6s/次），失败立刻回磁盘缓存；缓存键去掉了页面每次加载都会变的 `?t=`，同一份 main.js 现在能真正命中缓存；缓存目录只保留最近 30 个文件。
- **CDN 响应分级**：只有「200 + javascript/css」才当作成功并写缓存；503/502、WAF 挑战页（200 但返回 text/html）一律走重试→缓存→报错，不会再把坏内容写进缓存或当脚本执行。
- **站点页重试预算收紧**：从 3×30s 改成 2×8s，弱网下快速失败而不是干等 90 秒。
- **登录失败能看到真实原因**：登录/注册/发码接口返回非成功时，页面底部会显示上游返回的原文（例如字段校验失败、风控拒绝）。
- **安装链接固定到 tag**：README 与各旧发行版的说明都改成 `releases/download/v<版本>/…`，不会再因为发新版本而 404。

### v1.0.21

- 历史对话没有名称时显示「未命名对话 xxxxxxxx」（老记录产生时还没有存名称），新对话一律显示首条提问。

### v1.0.20

- **token 数量带单位显示**：累计用量和单对话用量过万显示 `K`、百万显示 `M`、十亿显示 `B`（如 `3.67M tok`、`1.25B tok`），鼠标悬停可看完整数字；万以下仍显示原数字。

### v1.0.19

- **登录线路支持国内 / 邮箱两种登录页**：设置 → 网页版 AI 网关 → 添加账号 → 「登录线路」三选一。
  - **自动**：跟随浏览器语言（默认）。
  - **国内**：中文登录页，手机号 / 微信 / 邮箱都能登。
  - **邮箱（英文页）**：英文登录页，邮箱或 Google 注册的账号用它；大陆网络同样可用，不需要代理。
  - 发验证码的 `locale` 也会跟着线路切换（zh_CN / en_US），登录页状态栏会显示当前线路。
- **对话详情显示对话名称**：用量卡片里的各对话详情不再显示一串哈希 ID，改成该对话第一条用户消息（如「帮我统计一下这个仓库里 mjs 文件的数量…」），最多 40 字；老记录没有名称时仍回退显示 ID。

### v1.0.18

- **引擎日志并入「维护」卡片**：不再单独占一张卡，改成维护卡片里的一行「▸ 引擎日志（最近 40 行）」，点开才显示；「页面设置」的可排序列表里也同步去掉了它。

### v1.0.17

- 「网页版用量」里的各对话详情默认收起，点「▸ 各对话详情（N）」才展开，卡片更短。

### v1.0.16

- 「显示任务执行中的说明文字」的说明收进开关后面的 **?** 气泡里，点击展开/收起，默认不占版面。

### v1.0.15

- 设置项文案改写：开关改为「显示任务执行中的说明文字」，解释改成两句人话——「模型在动手前常会先写一句说明……开启后这句说明会显示；关闭只保留命令执行记录和最终回答」。

### v1.0.14

- **新增开关「显示执行任务过程中的思考输出」**（设置 → 网页版 AI 网关 → 运行设置）：
  默认关闭。关闭时，调用工具的轮次只显示工具调用本身，不再显示模型先写的那段大号白字说明（「我先看看 XX / 继续排查 YY」）；思考块与最终回答不受影响，打开后恢复原样。

### v1.0.13

- **内部标记不再漏进正文**：网页模型会吐 `<|DSML|tool_calls>`、写成歪格式的 `<DSML||calls>`（全角竖线）、甚至整段 `{"role":"assistant",...}` JSON。现在这些一律解析成 `tool_calls` 或被吞掉，任何情况下都不会出现在对话里。
- **参数修不好也不再丢弃调用**：以前缺必填参数会丢掉调用、并在正文里写一句「参数不完整，已忽略」，用户只能手动说「继续」；现在照原样透传给宿主工具层，由工具报错、模型在同一轮里自己改（与官方 API 行为一致）。
- **写坏的 JSON 自动修复**：字符串里漏转义的换行/制表符会被补回；实在解析不了就按 `"name"`/`"arguments"` 逐字段抠出调用。
- **支持同时跑多个对话**：去掉全局串行锁，改为「全局并发 `maxConcurrency` + 每账号并发 `perAccountConcurrency`（默认 2）」。两个对话同时请求实测 7.3s（串行需 12.0s）。

### v1.0.12

- **大幅减少「上下文已压缩」的频率**：DSH 的自动压缩阈值是
  `min(窗口×0.8, 窗口 − 回复预留 − 65536)`，而默认 headroom 固定 65536。之前窗口声明 131072、回复预留 32768，
  阈值只剩 **32768 token** —— 每多几轮就压一次，还常常只压掉 1 条记录（约 3~4k token），上下文被反复切碎。
  现在改为声明窗口 196608（192K）、回复预留 16384，阈值抬到 **约 114688 token**，压缩频率降到原来的 1/3.5。
- 插件自身的 prompt 预算同步放宽到 **118K token / 330K 字符**（仍低于网页版真实 128K 上限），避免刚放宽阈值就被插件自己截断。

### v1.0.11

- **工具参数按 schema 自动纠正类型**：网页模型没有约束解码，常把 `timeoutMs: 60000` 写成 `"60000"`、`run_in_background: true` 写成 `"true"`，导致 DSH 报 `invalid arguments: "timeoutMs" must be a number` 并空转重试。
  现在按 tools 里的 JSON Schema 逐层纠正：数字字符串 → 数字（含科学计数法）、`"true"`/`"false"` → 布尔、JSON 字符串 → 数组/对象，嵌套对象与数组元素同样处理；纠正后再做必填校验，日志里会打印 `[tool] coerced args`。
- 回复契约里补一句「参数类型严格按 schema，数字/布尔写裸值」，从源头减少此类错误。

### v1.0.10

- **仓库迁移**：GitHub 用户名由 `wsxuyue` 改为 `irerc`，仓库地址变为 `https://github.com/irerc/dsh-deepseek-web`。
  旧的 `wsxuyue` 链接会被 GitHub 自动 301 跳转到新地址，已安装的用户无需重装。
- 安装命令、徽章、`package.json` 的 repository/homepage/issues 与插件「关于」页链接全部同步为新地址。

### v1.0.9

- **请求体 100% 是 API JSON**：发出去的整段内容就是
  `{"model":"deepseek-web","messages":[…],"tools":[…],"tool_choice":"auto"}`，
  JSON 外面不再有任何中文包装；「按 assistant JSON 回复」的要求改成 messages 里的一条 system 消息。

### v1.0.8

- **请求体就是真正的 API JSON**：发给网页模型的是标准 OpenAI 请求体
  `{"model":"deepseek-web","messages":[...],"tools":[...]}`（消息里保留 role / content / tool_calls / tool_call_id），后面再附一小段「按 assistant 消息 JSON 回复」的要求。
- 回复解析兼容两种形状：`{"role":"assistant",...}` 与完整响应 `{"choices":[{"message":{...}}]}`。

### v1.0.7

- **空参数的工具调用直接拦下**：模型信息不足时经常甩一个 `{}` 调用（截图里 `输入 {}` → 无障碍服务报 `ACCESSIBILITY_UNAVAILABLE`）。现在参数为空但工具需要参数时判为无效，返回「参数不完整，请补全」提示，不再把坏调用丢给工具层。
- 配合 v1.0.6：工具调用缺 `description` 自动补全，缺其它必填则丢弃并回提示。

### v1.0.6

- **按 API 格式收发**：发给网页模型的是 API 请求体形状的内容（`messages[]` 带 role / tool_calls / tool_call_id，加工具清单），并要求模型按 **OpenAI assistant 消息格式**回复：
  `{"role":"assistant","content":...,"tool_calls":[{"name":...,"arguments":{...}}]}`
  - 桥接器解析后翻译成标准 OpenAI 响应（正文 + tool_calls），解析失败自动退回纯文本，不会把 JSON 漏给用户。
  - 需要旧式「正文 + 标记」协议时：环境变量 `DSW_REPLY_FORMAT=text`。
- **上游报错不再静默**：网页端返回「消息发送过于频繁」等提示时直接回 `429/502` 说明原因，不再空回复重试三次、越retry越被限流。

### v1.0.5

- **一段 DSH 对话只用一条网页对话**：首轮新建，之后一直复用，不再因为历史对不上、重试、压缩就新开。
- **压缩后能认回原会话**：DSH 压缩上下文、首条消息变了时，用「最近几轮回复的指纹」把原来的网页会话找回来，并补最近 8 条继续（日志里是 `adopted existing web session by reply digest` / `continuation+resync`）。
- **超长交给网页端**：不再本地整段重发或新开会话，上下文超过网页端上限时由网页端自行清理。

### v1.0.4

- **行为对齐官方 API**：同一段对话能复用网页会话时只补「网页会话里还没有的那部分」（省 token、命中缓存）；一旦历史对不上（编辑/压缩/换会话），整段重发 —— 效果与无状态 API 一致。
- **工具参数校验与修补**：DSH 的工具会拒收缺必填参数的调用，模型收到报错后会反复重试坏调用（截图里的 `missing required property "description"` 循环）。
  - `description` 缺失时由 `command` 自动推导补全；
  - 其他必填缺失或参数不是合法 JSON 时丢弃该调用，并回一句「参数不完整，请补全重试」，不再把坏调用交给工具层。
- **工具说明标注「必填：…」**，并在协议里强调缺参数会被拒绝。

### v1.0.3

- **修复「满屏 \n」的乱码回复**：模型给出的工具调用块参数过长、被上游截断（没有结束标记）时，旧代码会把整段 JSON 当正文吐出来，用户就看到带 `\n` 转义的乱码。
  - 现在：能解析就照常当工具调用；解析不了只给一句「工具调用内容过长被截断，请拆成更小步骤」，不再把原始 JSON 当正文。
  - 正文里成片出现的 `\n` 转义会自动还原成真实换行。
- **提示词约束**：正文必须用真实换行 / 普通 Markdown，禁止输出 JSON 转义写法；工具参数里的长文本要求分块（单次约 2000 字）。
- 历史里展示工具参数时会把转义还原成可读文本，避免模型跟着模仿。

### v1.0.2

- **上下文不再被截断**：以前 prompt 超过 6 万字符会把工具说明整段丢掉，导致模型「不会用工具、看不到提问功能」。现在按 **token** 预算（默认 96K，可用 `DSW_MAX_PROMPT_TOKENS` 调）分配：
  - 系统设定与工具说明**永远保留**（工具说明放不下时先降级压缩，而不是删除）
  - 只从最旧的历史开始裁剪，并在正文里标注省略了多少条
- **工具结果可见**：最后一条用户消息之后的 `assistant(tool_calls)` 与 `tool` 结果现在会一起发给网页模型，并在历史里标成「（我调用了工具 X）／（X 的返回结果）」，模型不会再重复调用同一个工具。
- **工具调用协议更明确**：提示词要求「整条回复只输出工具块」，并点明需要用户选择时调用 `ask_user_question` 这类提问工具。
- 流式返回补充 `role: assistant` 起始块，兼容更多 OpenAI 客户端。
- 工具说明默认给出更完整的描述与参数（600 字描述 / 2400 字参数），预算不足时自动压缩。
