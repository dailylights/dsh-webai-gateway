/**
 * 统一渠道（Provider）抽象层
 * ---------------------------------------------------------------------------
 * 目标：把 DeepSeek / 豆包 / 千问 / Kimi / 元宝 / 讯飞星火 的网页版反代，
 * 收敛成一套统一接口，供本地网关（server.mjs）与跨渠道路由（cross-router.mjs）调用。
 *
 * 每个渠道适配器实现同一个契约（见 PROVIDER_CONTRACT）：
 *   - meta          : 静态元信息（id / 名称 / 能力 / 模型表）
 *   - chat(...)     : 统一对话，产出统一 chunk 流（与 OpenAI SSE 对齐）
 *   - imageGen(...) : 文生图（可选）
 *   - imageEdit(...) : 图生图 / 图片识别（可选）
 *   - quota(...)    : 额度查询（可选；不支持则返回 { supported: false, ... }）
 *   - validate(...) : 凭证探活（可选）
 *
 * 统一 chunk 形状（内部事件，网关再转成 OpenAI / Anthropic）：
 *   { type: 'delta',  text }        正文增量
 *   { type: 'reason', text }        思维链增量
 *   { type: 'image',  url }         生成的图片 URL
 *   { type: 'usage',  prompt, completion }
 *   { type: 'done',   reason }      结束（stop / length / error）
 *   { type: 'error',  message, status }
 *
 * 设计原则：
 *   1. 适配器不直接写 HTTP 响应，只 yield 事件；协议转换留在网关层。
 *   2. 凭证/账号来自统一账号池（accounts.mjs），按 channel 字段区分渠道。
 *   3. 任何渠道失败都可被跨渠道路由捕获并故障转移（failover）。
 */

/** 能力标记 */
export const CAP = {
  CHAT: 'chat',
  REASONING: 'reasoning',
  SEARCH: 'search',
  VISION: 'vision',      // 图片识别 / 图文对话
  IMAGE_GEN: 'imageGen', // 文生图
  IMAGE_EDIT: 'imageEdit', // 图生图 / 图片编辑
  TOOLS: 'tools',
};

/** 统一错误：携带 status 便于账号池判定冷却/失效 */
export class ProviderError extends Error {
  constructor(message, { status = 502, code = '', channel = '' } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
    this.code = code;
    this.channel = channel;
  }
}

/**
 * 判断错误是否为「凭证失效」（触发自动重登/摘号），而非普通限流。
 * 401/403/token invalid → 失效；429 → 冷却；5xx → 上游技术问题（不回撤预算）。
 */
export function failureKind(err) {
  const s = Number(err?.status || 0);
  const msg = String(err?.message || '');
  if (s === 401 || s === 403 || /unauthor|token.*invalid|invalid.*token|登录失效|凭证失效|未登录/i.test(msg)) return 'auth';
  if (s === 429 || /rate.?limit|too many|频繁|限流|429/i.test(msg)) return 'ratelimit';
  if (s >= 500 || /timeout|econn|enotfound|network|upstream/i.test(msg)) return 'technical';
  if (s === 400 || /invalid_argument|参数/i.test(msg)) return 'request';
  return 'unknown';
}

/** 统一的额度快照结构 */
export function quotaSnapshot({ channel, accountId, supported = false, limited = false, remaining = null, total = null, unit = 'req', note = '', updatedAt = Date.now() } = {}) {
  return { channel, accountId, supported, limited, remaining, total, unit, note, updatedAt };
}

/**
 * Provider 基类：适配器继承它，至少实现 meta 与 chat。
 * 未实现的可选能力返回「不支持」的默认值，保证网关调用不会崩。
 */
export class BaseProvider {
  constructor(meta) {
    this.meta = Object.freeze({
      id: 'unknown',
      name: 'unknown',
      capabilities: [],
      models: [],
      ...meta,
    });
  }

  has(cap) { return this.meta.capabilities.includes(cap); }

  async *chat(/* { model, messages, ...ctx } */) {
    throw new ProviderError(`${this.meta.id} 未实现 chat`, { channel: this.meta.id, status: 501 });
  }

  async *imageGen(/* { prompt, ... } */) {
    throw new ProviderError(`${this.meta.id} 不支持文生图`, { channel: this.meta.id, status: 501 });
  }

  async *imageEdit(/* { image, prompt, ... } */) {
    throw new ProviderError(`${this.meta.id} 不支持图生图/图片识别`, { channel: this.meta.id, status: 501 });
  }

  async quota(/* { account } */) {
    return quotaSnapshot({ channel: this.meta.id, supported: false, note: '该渠道未提供额度查询接口' });
  }

  async validate(/* { account } */) {
    return { ok: false, supported: false, note: '该渠道未实现凭据探活；以首次真实调用结果为准' };
  }
}

/** 能力描述合并工具：给 /v1/models 与跨渠道路由用 */
export function describeModel(provider, model) {
  return {
    ...model,
    channel: provider.meta.id,
    channelName: provider.meta.name,
    capabilities: [...provider.meta.capabilities],
    owned_by: `${provider.meta.id}-web`,
  };
}
