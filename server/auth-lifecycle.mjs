/**
 * 登录态生命周期与自动续期能力（v4.3）
 * ===========================================================================
 * 调研结论（2026-12 核实）：
 *   - 千问 chat.qwen.ai：支持 `/api/v2/auths/refresh`（cookie 鉴权）静默换 access_token；
 *   - Kimi（kimi.com / moonshot）：支持 refresh token 接口（/api/auth/token/refresh），
 *     用 refresh_token 换 access_token + 新 refresh_token；access_token 寿命很短；
 *   - DeepSeek：无公开 refresh 接口，但支持「保存邮箱+密码，失效后用 device_id 自动重登」
 *     （relogin.mjs，可能触发邮箱验证码/设备风控一次）；
 *   - 豆包：只有 sessionid Cookie（约 30 天），平台不提供 refresh，过期需重新扫码/粘贴；
 *   - 腾讯元宝 / 讯飞星火：仅有登录 Cookie，无公开静默续期接口；
 * 因此本模块提供：
 *   - AUTH_CAPABILITIES 能力矩阵（面板展示，告诉用户哪些渠道能自动续期、哪些只能提前预警）；
 *   - accountAuthStatus()：按 tokenExpiresAt / cookie 到期 / loginAt 估算状态与建议动作；
 *   - 可插拔 refresher（token-refresh.mjs 注册 kimi / qwen）。
 */
import { shapeForCookie } from './cookie-meta.mjs';

export const AUTH_CAPABILITIES = {
  deepseek: {
    name: 'DeepSeek',
    credential: 'userToken',
    silentRefresh: false,
    autoRelogin: true,
    keepalive: false,
    estimatedLifetime: '约 30 天（token 过期后可密码重登）',
    note: '保存邮箱+密码后，登录失效可自动重登；新设备首次可能需要邮箱验证码，完成一次后设备会被信任。',
  },
  qwen: {
    name: '通义千问',
    credential: 'access_token + refresh cookie',
    silentRefresh: true,
    autoRelogin: false,
    keepalive: true,
    estimatedLifetime: 'access_token 约 1 小时（到期前自动刷新）',
    note: '已内置静默续期（/api/v2/auths/refresh）；只要 refresh cookie 未失效，无需反复登录。',
  },
  kimi: {
    name: 'Kimi',
    credential: 'kimi-auth / refresh_token',
    silentRefresh: true,
    autoRelogin: false,
    keepalive: true,
    estimatedLifetime: 'access_token 约 10 分钟（用 refresh_token 自动续期）',
    note: '在账号里填写 refresh_token 后自动换取 access_token；未填时只能等过期后重新粘贴登录态。',
  },
  doubao: {
    name: '豆包',
    credential: 'sessionid Cookie',
    silentRefresh: false,
    autoRelogin: false,
    keepalive: false,
    estimatedLifetime: '约 30 天（sid_guard）',
    note: '平台不提供 refresh 接口；建议到期前 7 天面板会提醒，提前从浏览器重新复制 sessionid。',
  },
  yuanbao: {
    name: '腾讯元宝',
    credential: '登录 Cookie / token',
    silentRefresh: false,
    autoRelogin: false,
    keepalive: false,
    estimatedLifetime: '数天~数周（随平台策略）',
    note: '无公开静默续期接口；请使用浏览器登录/导出 Cookie 更新。',
  },
  spark: {
    name: '讯飞星火',
    credential: '登录 Cookie',
    silentRefresh: false,
    autoRelogin: false,
    keepalive: false,
    estimatedLifetime: '数天~数周（随平台策略）',
    note: '无公开静默续期接口；失效后需重新登录并粘贴 Cookie。',
  },
};

/** 面板能力矩阵 */
export function capabilitiesMatrix() {
  return Object.entries(AUTH_CAPABILITIES).map(([channel, c]) => ({ channel, ...c }));
}

/** 渠道是否支持静默续期（含需要 refreshToken 的 Kimi） */
export function canSilentRefresh(channel, account = null) {
  const ch = String(channel || 'deepseek');
  if (ch === 'qwen') return true;
  if (ch === 'kimi') return Boolean(account && (account.refreshToken || account.token));
  return false;
}

/**
 * 估算单个账号的登录态状态。
 * @param {object} a 原始或公开账号（字段：channel, tokenExpiresAt, lastRefreshedAt, cookie, loginAt, status）
 * @param {object} opts { now, staleDays }
 * @returns { state: 'ok'|'expiring'|'expired'|'unknown'|'authExpired', daysLeft, expiresAt, action, hint }
 */
export function accountAuthStatus(a = {}, { now = Date.now(), expiringDays = 3, staleDays = { deepseek: 30, doubao: 30, yuanbao: 14, spark: 14 } } = {}) {
  const channel = String(a.channel || 'deepseek');
  const cap = AUTH_CAPABILITIES[channel] || AUTH_CAPABILITIES.deepseek;
  if (a.status === 'authExpired') {
    return {
      state: 'expired', daysLeft: 0, expiresAt: 0,
      action: cap.autoRelogin && a.hasPassword ? 'relogin' : cap.silentRefresh ? 'refresh' : 'manual',
      hint: cap.autoRelogin && a.hasPassword ? '登录已失效：已保存密码，将自动重登；也可手动点「重新登录」' : '登录已失效：请重新登录 / 更新凭证',
    };
  }
  const explicit = Number(a.tokenExpiresAt) || 0;
  let expiresAt = explicit || 0;
  let source = explicit ? 'token' : '';
  // Cookie 到期（仅当 cookie-meta 有过期信息）
  if (!expiresAt) {
    try {
      const shape = shapeForCookie(a.cookie || '');
      if (shape?.latest?.expiresAt) {
        expiresAt = shape.latest.expiresAt;
        source = 'cookie';
      }
    } catch {}
  }
  // 没有明确到期时间：用登录时间 + 经验寿命给一个「保守估计」，标 unknown 不制造假精确
  if (!expiresAt && (a.loginAt || a.addedAt)) {
    const days = Number(staleDays[channel] ?? 21);
    expiresAt = Number(a.loginAt || a.addedAt) + days * 86400000;
    source = 'estimate';
  }
  if (!expiresAt) {
    return {
      state: 'unknown', daysLeft: null, expiresAt: 0, source: '',
      action: cap.autoRelogin && a.hasPassword ? 'relogin' : cap.silentRefresh ? 'refresh' : 'manual',
      hint: '暂无到期信息（手动粘贴的凭证通常不带到期时间）；失效时面板会提示',
    };
  }
  const daysLeft = Math.max(0, Math.round(((expiresAt - now) / 86400000) * 10) / 10);
  if (expiresAt <= now) {
    return {
      state: 'expired', daysLeft: 0, expiresAt, source,
      action: cap.autoRelogin && a.hasPassword ? 'relogin' : cap.silentRefresh ? 'refresh' : 'manual',
      hint: '凭证已过期：请重新登录或更新凭证',
    };
  }
  if (daysLeft <= expiringDays) {
    return {
      state: 'expiring', daysLeft, expiresAt, source,
      action: cap.autoRelogin && a.hasPassword ? 'relogin' : cap.silentRefresh ? 'refresh' : 'manual',
      hint: `凭证预计 ${daysLeft} 天后过期：` + (cap.silentRefresh ? '会自动尝试续期' : cap.autoRelogin && a.hasPassword ? '失效时会用保存的密码自动重登' : '请提前更新登录态'),
    };
  }
  return {
    state: 'ok', daysLeft, expiresAt, source,
    action: 'none',
    hint: '登录态正常',
  };
}

/** 汇总所有账号的登录态风险（面板「登录态与自动续期」卡片） */
export function authOverview(accounts = [], opts = {}) {
  const now = opts.now || Date.now();
  const list = (Array.isArray(accounts) ? accounts : []).map((a) => ({
    id: a.id,
    label: a.label,
    channel: a.channel || 'deepseek',
    status: a.status || 'ok',
    ...accountAuthStatus(a, { now, ...opts }),
  }));
  const counts = { ok: 0, expiring: 0, expired: 0, unknown: 0 };
  for (const a of list) counts[a.state] = (counts[a.state] || 0) + 1;
  const needsAction = list.filter((a) => a.state === 'expiring' || a.state === 'expired');
  return {
    generatedAt: now,
    capabilities: capabilitiesMatrix(),
    accounts: list,
    counts,
    needsAction,
    summary: `正常 ${counts.ok} · 即将到期 ${counts.expiring} · 已过期/失效 ${counts.expired} · 未知 ${counts.unknown}`,
  };
}
