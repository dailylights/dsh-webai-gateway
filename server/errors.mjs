/**
 * 分层错误响应（v4.3）
 * ===========================================================================
 * 目标：同一个错误，终端用户能看到「人话 + 预计多久恢复」，开发者能拿到
 * 机器可读的 error.type / code / retry_after / request_id，且兼容协议。
 *
 * 输出形态：
 *   OpenAI Chat/Images/Responses: { error: { message, type, code, param, request_id, retry_after, expected_recovery_at, hint } }
 *   Anthropic Messages:           { type: 'error', error: { type, message }, request_id, retry_after }
 * 仅纯函数，不读文件、不发网络，便于单测与复用。
 */

const TYPE_BY_STATUS = {
  400: 'invalid_request_error',
  401: 'authentication_error',
  403: 'permission_error',
  404: 'not_found_error',
  409: 'conflict_error',
  413: 'request_too_large',
  422: 'invalid_request_error',
  429: 'rate_limit_error',
  500: 'server_error',
  502: 'upstream_error',
  503: 'service_unavailable',
  504: 'timeout_error',
};

const ANTHROPIC_TYPE = {
  invalid_request_error: 'invalid_request_error',
  authentication_error: 'authentication_error',
  permission_error: 'permission_error',
  not_found_error: 'not_found_error',
  conflict_error: 'invalid_request_error',
  request_too_large: 'request_too_large',
  rate_limit_error: 'rate_limit_error',
  server_error: 'api_error',
  upstream_error: 'api_error',
  service_unavailable: 'overloaded_error',
  timeout_error: 'api_error',
  model_unavailable: 'not_found_error',
};

/** HTTP 状态 → 机器可读 error.type（未知状态退化为 server_error） */
export function typeForStatus(status = 500) {
  return TYPE_BY_STATUS[Number(status)] || (Number(status) >= 500 ? 'server_error' : 'invalid_request_error');
}

/**
 * 把技术性错误翻译成人类可读的原因与恢复预期。
 * @param {object} opts
 * @param {number} opts.status
 * @param {string} opts.message 原始上游/内部消息
 * @param {string} opts.channel 渠道 id
 * @param {number} opts.retryAfterSec 建议等待秒数
 */
export function friendlyMessage({ status = 500, message = '', channel = '', retryAfterSec = 0, kind = '' } = {}) {
  const raw = String(message || '').slice(0, 240);
  const wait = Number(retryAfterSec) > 0 ? `，预计 ${Math.ceil(Number(retryAfterSec))} 秒后恢复` : '';
  const ch = channel ? `（${channel}）` : '';
  if (Number(status) === 429 || kind === 'rate_limit' || kind === 'quota') {
    return `请求过于频繁或已达渠道配额${ch}${wait}。${raw ? '上游信息：' + raw : ''}`.trim();
  }
  if (Number(status) === 503) {
    if (/冷却|cooldown|circuit|熔断/i.test(raw)) {
      return `所有可用渠道当前都在冷却中${ch}${wait}，稍后再试，或到面板查看账号状态。`;
    }
    if (/并发|queue|busy/i.test(raw)) {
      return `网关并发已满，请求排队超时${ch}${wait}，请降低并发或稍后重试。`;
    }
    return `服务暂时不可用${ch}${wait}。${raw ? '原因：' + raw : ''}`.trim();
  }
  if (/没有可用账号|no usable account|请先.*登录/i.test(raw)) {
    return `当前没有可用的渠道账号${ch}，请先到面板「账号」登录，或到「运行 → 登录态与自动续期」查看失效原因。`;
  }
  if (Number(status) === 401 || /token|登录态|auth|未登录/i.test(raw)) {
    return `渠道登录态失效${ch}，请到面板重新登录或等待自动续期。${raw ? '（' + raw + '）' : ''}`;
  }
  if (Number(status) >= 500) {
    return `上游服务暂时异常${ch}${wait}${raw ? '：' + raw : ''}`;
  }
  return raw || '请求无法完成';
}

/**
 * 从账号池里估算「最早恢复时间」：存在冷却中的账号时给出剩余秒数，
 * 全冷却时用于生成 503 的 retry_after。
 */
export function estimateRecovery(accounts = [], now = Date.now()) {
  const list = Array.isArray(accounts) ? accounts : [];
  const cooling = list
    .map((a) => Number(a && (a.cooldownUntil || a.mutedUntil)) || 0)
    .filter((t) => t > now);
  if (!cooling.length) return { retryAfterSec: 0, recoveryAt: 0, cooling: 0 };
  const next = Math.min(...cooling);
  return { retryAfterSec: Math.max(1, Math.ceil((next - now) / 1000)), recoveryAt: next, cooling: cooling.length };
}

/**
 * 生成协议兼容的分层错误体。
 * @param {object} opts
 * @param {number} opts.status
 * @param {string} opts.message        面向用户的已翻译消息（不传则由 friendlyMessage 生成）
 * @param {string} opts.raw            原始技术消息（仅用于 message 拼接，不单独外泄堆栈）
 * @param {string} opts.type           error.type（默认按 status 推导）
 * @param {string} opts.code           业务错误码（如 STRICT_MODEL / BACKPRESSURE）
 * @param {string} opts.channel
 * @param {number} opts.retryAfterSec
 * @param {string} opts.requestId
 * @param {string} opts.hint           可操作建议
 * @param {'openai'|'anthropic'} opts.format
 */
export function buildError(opts = {}) {
  const status = Number(opts.status) || 500;
  const type = opts.type || typeForStatus(status);
  const retryAfter = Math.max(0, Math.ceil(Number(opts.retryAfterSec) || 0));
  const raw = String(opts.raw || opts.message || '').slice(0, 400);
  const friendly = opts.friendly || friendlyMessage({ status, message: raw, channel: opts.channel, retryAfterSec: retryAfter });
  const body = {
    error: {
      message: friendly,
      type,
      code: String(opts.code || ''),
      param: null,
      request_id: String(opts.requestId || ''),
      retry_after: retryAfter || null,
      ...(opts.recoveryAt ? { expected_recovery_at: new Date(Number(opts.recoveryAt)).toISOString() } : {}),
      ...(opts.hint ? { hint: String(opts.hint) } : {}),
    },
  };
  if (opts.format === 'anthropic') {
    return {
      type: 'error',
      error: { type: ANTHROPIC_TYPE[type] || 'api_error', message: friendly },
      request_id: String(opts.requestId || ''),
      ...(retryAfter ? { retry_after: retryAfter } : {}),
    };
  }
  return body;
}
