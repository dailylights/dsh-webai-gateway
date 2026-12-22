# 新增渠道 / 模型指南（ADDING-A-PROVIDER）

面向要接入第 7 个渠道或给现有渠道加模型的开发者。先读 [ARCHITECTURE.md](ARCHITECTURE.md) 的「模块分层」与「请求生命周期」。

## 1. Provider 契约

所有渠道适配器继承 `server/providers/base.mjs#BaseProvider`，实现以下方法：

```js
import { BaseProvider, ProviderError, CAP } from './base.mjs';

export class FooProvider extends BaseProvider {
  constructor({ bridgeUrl = '' } = {}) {
    super({
      id: 'foo',
      name: 'Foo',
      capabilities: [CAP.CHAT, CAP.REASONING, CAP.SEARCH, CAP.VISION, CAP.IMAGE_GEN],
      models: [{ id: 'foo/chat', name: '对话' }, { id: 'foo/draw', name: '绘图' }],
    });
    this.bridgeUrl = bridgeUrl;
  }

  /**
   * 必须 async generator，直接 yield 统一事件（不要返回生成器对象）。
   * @param {{ model:string, messages:Array, account:object, search?:boolean, convKey?:string, signal?:AbortSignal }} ctx
   */
  async *chat({ model, messages, account, search, signal }) {
    // 1. 用 account.token / account.cookie 调上游（fetch 或 bridgeUrl）
    // 2. 失败时抛 ProviderError 并带 status/code：
    //    401/403 凭证失效、429 限流、5xx 上游故障、400 参数错误
    // 3. 正常流式解析后逐条 yield：
    yield { type: 'meta' }; // 可选，manager 会补 {type:'meta', accountId, channel}
    yield { type: 'reason', text: '思考增量' };
    yield { type: 'delta', text: '正文增量' };
    yield { type: 'usage', prompt: 12, completion: 8 };
    yield { type: 'done', reason: 'stop' };
  }

  // 可选：文生图（支持时才声明 CAP.IMAGE_GEN）
  async *imageGen({ model, prompt, size, account, signal }) {
    yield { type: 'image', url: 'https://...' };
    yield { type: 'done', reason: 'stop' };
  }

  // 可选：图生图 / 图片编辑
  // async *imageEdit({ image, prompt, account, signal }) { ... }

  // 可选：额度快照（不支持返回 base 默认即可）
  // async quota({ account }) { return quotaSnapshot({ channel:'foo', supported:false }); }

  // 可选：凭证探活（用于失败复检/扩展，不允许在探活里改账号状态）
  // async validate({ account }) { return { ok: true }; }
}
```

**统一事件表**

| type | 字段 | 说明 |
|---|---|---|
| `meta` | 由 manager 注入 `accountId/accountLabel/channel` | 渠道可省略 |
| `delta` | `text` | 正文增量（实时 yield，网关立刻写 SSE） |
| `reason` | `text` | 思维链增量 |
| `image` | `url` | 生成图片 URL（网关转为 markdown 图片/正文） |
| `usage` | `prompt`, `completion` | 估算用量；不要用上游“会话累计 token” |
| `done` | `reason` | 流结束（`stop`/`length` 等） |
| `error` | `message`, `status` | 流中途错误（更适合直接 throw `ProviderError`） |

**错误约定（很重要）**：`ProviderError(message, { status, code, channel })`；`failureKind()`（base.mjs）按 401/403→auth、429→ratelimit、5xx/网络→technical 分类；manager 会据此冷却/标记 `authExpired` 并调用 AIMD/防封引擎。**不要吞掉错误返回空流**——空流会被 manager 当作软限流换号（这是防线，不是正常路径）。

## 2. 接入步骤（8 步）

### 步骤 1：写适配器 `server/providers/foo.mjs`
- 鉴权头/协议按目标站点实现；支持 `base` 覆盖（构造函数参数，便于测试 mock 与上游改版）。
- 若签名/风控复杂（如豆包、元宝），采用**双模**：direct + `bridgeUrl` 指向自部署 free-api 的 `/v1`（参考 `doubao.mjs`、`yuanbao.mjs`）。
- 用 `AbortSignal` 透传取消；不打印 token/cookie；日志走传入的 `log` 或 `console.warn`（注意元宝 QIMEI 加载时会临时静默 stdout，见其文件）。

### 步骤 2：注册渠道与模型 `server/providers/registry.mjs`
```js
foo: {
  id: 'foo',
  name: 'Foo',
  display: 'Foo（示例）',
  enabledByDefault: true,
  quotaNote: '网页版免费额度说明（无精确 API）',
  models: [
    { id: 'foo/chat', name: 'Foo 对话', caps: [CAP.CHAT, CAP.SEARCH], ctx: 131072 },
    { id: 'foo/draw', name: 'Foo 绘图', caps: [CAP.IMAGE_GEN], ctx: 4096 },
  ],
},
```
能力常量见 `base.mjs#CAP`（`chat/reasoning/search/vision/imageGen/imageEdit/tools`）。`cross-router.mjs` 会**自动**按能力打分选渠道；`overview.mjs` 能力矩阵/模型目录自动跟随。`AUTO_MODEL` 的能力位如需更新请同步。

### 步骤 3：管理器实例化 `server/providers/manager.mjs`
```js
import { FooProvider } from './foo.mjs';
// getProviders():
foo: new FooProvider({ base: cfg.fooBase || undefined, bridgeUrl: cfg.fooBridgeUrl || '' }),
```
- `routeChat` / `pickForChannel` / `routeImageGen` 是通用实现，渠道隔离由账号 `channel` 字段保证，无需为渠道写特殊路由。
- **防封自动生效**：`routeChat` 已统一调用 `abAcquire/abOnSend/abNoteFailure/abNoteSuccess` 与 `noteAdaptiveBudget`；只要用 `routeChat` 就无需重复接。

### 步骤 4：DSH 模型注册 `cordis.patch.yml`
在 `cordis.patch.yml` 的 `llm-pi-ai-webai-gateway` 这一 provider 行（`config.models`）下加模型（**`input` 必须块序列**，避免 Store 预检 `SUBMISSION_PATCH_AMBIGUOUS`）：
```yaml
          - id: foo/chat
            name: Foo 对话
            contextWindow: 131072
            maxTokens: 16384
            input:
              - text
```
`cordis.patch.yml` 位于 `files` 白名单内（漏了会“装上了却没挂载”）。

### 步骤 5：同步硬编码渠道列表（grep 清单）
```bash
grep -rn "'kimi'\|'yuanbao'\|'spark'\|'doubao'" \
  server/server.mjs lib/index.js lib/client.js \
  server/config.mjs test/verify.mjs docs/*.md README.md
```
通常需要改：
| 位置 | 改什么 |
|---|---|
| `server/config.mjs#DEFAULTS.channelsEnabled` | 加 `foo: true`（面板渠道开关/路由避让都读它） |
| `server/server.mjs#unusableChannelsNow` 的渠道数组 | 加入 `'foo'`，否则不可用时路由不会避让 |
| `server/server.mjs` `/health` 的 `channels` 数组 | 加入 `'foo'` |
| `lib/index.js` `/channels/account/add` 的允许渠道数组 | 加入 `'foo'`，否则面板无法添加该渠道账号 |
| `lib/client.js` 添加渠道 `<select>` 的选项数组与中文映射 | 加 `foo` 与显示名；若新能力，补 `capLabel/capList` |
| `server/token-refresh.mjs#REFRESHERS` | 若该渠道支持静默续期，实现 `refreshFoo()` 并加入；否则维持 unsupported |
| `server/overview.mjs#capabilityMatrix` | `protocols.tools` 目前仅 DeepSeek 为 true；如新渠道完整支持工具调用可调整 |
| `test/verify.mjs` | 模型总数断言（当前 31 → N）、新增模型清单检查、可选渠道静态检查 |
| `docs/CONFIGURATION.md`、`README.md` 能力表、`CHANGELOG.md` | 文档同步 |

### 步骤 6：配置项（如需 base/bridge URL）
`server/config.mjs#DEFAULTS` 增加 `fooBase: ''`（或 `fooBridgeUrl`）→ `docs/CONFIGURATION.md` → `verify.mjs` 的 config 键数组（若加入检查清单）→ 面板「运行」页如需配置入口再加输入框。

### 步骤 7：测试
- **适配器单测**（新增 `test/foo-provider.test.mjs` 并加入 `verify.mjs` 的 `--test` 列表）：
  - 用 `http.createServer` mock 上游（返回正常流、401、429、空流）；
  - 遍历 `for await (const ev of provider.chat({...}))`，断言事件序列/文本/usage/done；
  - 断言 401/429 抛出的 `ProviderError.status`。
- **网关级**：复用 `test/multi-gateway.test.mjs` 思路，或临时给 `manager` mock provider；至少验证 `/v1/models` 含新模型、`auto` 路由能选到新渠道（给个有能力的模型）。
- 跑 `node test/verify.mjs --full`（含 DSH dump-config，确认新模型进入 provider）。

### 步骤 8：文档与发布
更新 `docs/OVERVIEW.md` 渠道表/模型数、`README.md` 能力表、`CHANGELOG.md`；不要提交真实 token/cookie。发布走 tag + `release.yml`。

## 3. 只给现有渠道加模型（最短清单）

1. `server/providers/registry.mjs` 对应渠道 `models` 加 `{ id:'kimi/k4', name:'K4', caps:[...], ctx:... }`（同时在渠道适配器 `MODELS`/模型映射里实现该 id，若适配器有独立 `MODELS` 表）。
2. `cordis.patch.yml` 加模型块（块序列 `input`）。
3. `lib/client.js` 的模型矩阵文案若涉及该渠道可补（可选）。
4. `test/verify.mjs`：模型计数（31 → 32）、如被显式检查的模型清单补充；`test/sidebar-registration.test.mjs` 的版本断言仅版本变化时需要改。
5. 更新 `docs/OVERVIEW.md` / `README.md` 的模型数量；跑 `verify --full`。

## 4. 渠道协议实现参考

| 渠道 | 协议特征（可借鉴） | 文件 |
|---|---|---|
| Kimi | Connect 帧（1B flags + 4B 大端长度 + JSON）；`Authorization: Bearer <kimi-auth>`；事件 op=set/append，mask 以 `.content` 结尾 | `kimi.mjs` |
| 千问 | `chat.qwen.ai/api/v2/chat/completions?chat_id=...` SSE；`chat_id` 复用；`/api/v2/auths/refresh` 可静默续期 | `qwen.mjs`、`token-refresh.mjs` |
| 星火 | 类 OpenAI 路径 + 宽松解析；`Bearer <ssoSessionId>` | `spark.mjs` |
| 豆包 | direct（sessionid+msToken）易失效 → 推荐 bridge `doubaoBridgeUrl/v1` | `doubao.mjs` |
| 元宝 | QIMEI 签名头（vendor 模块惰性 gzip 加载）或 bridge `yuanbaoBridgeUrl/v1`；生图/识图走 bridge 更稳 | `yuanbao.mjs` |

**绑定账号隔离**：所有渠道账号存在同一 `accounts.json`，以 `channel` 字段区分；DeepSeek 引擎只选 `channel==='deepseek'`，多渠道由 `accountsFor(channel)` 过滤。新渠道的 `addAccount({..., channel:'foo'})` 会自动被隔离。

**任务结束前自检**：`node test/verify.mjs --full` 全绿；若新增了静态规则，同步更新 `test/verify.mjs` 与 [CONTRIBUTING](../CONTRIBUTING.md) 的约定。模型数/配置键等断言变更请写进 PR 说明。
