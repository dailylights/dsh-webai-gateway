/**
 * 对支持静默续期的渠道（千问 / Kimi），在 token 过期前 refreshLeadMs 触发刷新：
 *   - 千问：GET /api/v2/auths/refresh（cookie 鉴权），换新 access_token；
 *   - Kimi：GET /api/auth/token/refresh（Bearer refresh_token），换新 access_token + refresh_token，
 *     access_token 寿命很短，因此支持按 refreshIntervalMs 周期续期保活；
 *   - 使用与正常请求相同的传输层/指纹上下文（复用凭据，不新建浏览器实例）；
 *   - 不删除账号：刷新失败标记 auth_expired，交给 autoRelogin / 手动重登；
 *   - 受夜间节律约束（01:00-07:00 不续期，避免"凌晨自动刷新"这种机器节律）；
 *   - 串行执行（同一时刻只跑一个 tick），受全局并发约束，避免续期风暴。
 *
 * 豆包 / 元宝 / 星火没有公开 refresh 接口，不会进入本调度器（见 auth-lifecycle.mjs 能力矩阵）。
 */

import path from 'node:path';
import { loadConfig, STATE_DIR } from './config.mjs';
import * as accounts from './accounts.mjs';
import { noteRefresh } from './metrics.mjs';
import { tzOffsetMinutes } from './timezone.mjs';
import { isChannelBanned } from './channel-ban.mjs';

/** 当前支持静默续期的渠道实现（qwen：GET /api/v2/auths/refresh，cookie 鉴权） */
export async function refreshQwen(account, { cfg = {}, fetchImpl = fetch, now = Date.now() } = {}) {
  const base = String(cfg.qwenBase || 'https://chat.qwen.ai').replace(/\/+$/, '');
  const headers = {
    accept: 'application/json',
    authorization: 'Bearer ' + String(account.token || ''),
    ...(account.cookie ? { cookie: String(account.cookie) } : {}),
  };
  try {
    const resp = await fetchImpl(base + '/api/v2/auths/refresh', { method: 'GET', headers });
    const data = await resp.json().catch(() => null);
    const tok = data?.data?.access_token || data?.data?.token || data?.access_token;
    if (resp.ok && tok) {
      const expiresIn = Number(data?.data?.expires_in || data?.expires_in || 3600);
      return { ok: true, token: String(tok), expiresAt: now + Math.max(60, expiresIn) * 1000 };
    }
    return { ok: false, status: resp.status || 0, message: String(data?.detail || data?.message || ('HTTP ' + (resp.status || 0))) };
  } catch (e) {
    return { ok: false, message: String(e?.message || e) };
  }
}

/**
 * Kimi 静默续期：用 refresh_token 换 access_token + 新 refresh_token。
 * 端点：GET {base}/api/auth/token/refresh，Authorization: Bearer <refresh_token>。
 * 兼容 kimi.com 与 kimi.moonshot.cn 两个域名（优先配置的 kimiBase，其次 kimi.com，再回退 moonshot）。
 */
export async function refreshKimi(account, { cfg = {}, fetchImpl = fetch, now = Date.now() } = {}) {
  const refreshToken = String(account.refreshToken || account.token || '').replace(/^Bearer\s+/i, '').trim();
  if (!refreshToken) return { ok: false, message: '缺少 refresh_token' };
  const configured = String(cfg.kimiBase || '').replace(/\/+$/, '');
  const bases = Array.from(new Set([configured, 'https://www.kimi.com', 'https://kimi.moonshot.cn'].filter(Boolean)));
  let last = { ok: false, message: '未请求' };
  for (const base of bases) {
    try {
      const resp = await fetchImpl(base + '/api/auth/token/refresh', {
        method: 'GET',
        headers: {
          accept: 'application/json',
          authorization: 'Bearer ' + refreshToken,
          origin: base,
          referer: base + '/',
        },
      });
      const text = await resp.text().catch(() => '');
      let data = null;
      try { data = JSON.parse(text); } catch {}
      const access = data?.access_token || data?.data?.access_token || '';
      const nextRefresh = data?.refresh_token || data?.data?.refresh_token || refreshToken;
      if (resp.ok && access) {
        const expiresIn = Number(data?.expires_in || data?.data?.expires_in || 600);
        return {
          ok: true,
          token: String(access).replace(/^Bearer\s+/i, ''),
          refreshToken: String(nextRefresh).replace(/^Bearer\s+/i, ''),
          expiresAt: now + Math.max(60, expiresIn) * 1000,
        };
      }
      last = { ok: false, status: resp.status || 0, message: 'HTTP ' + (resp.status || 0) };
      // 404/网络错误继续尝试下一个域名；401/403 说明 refresh_token 已失效，直接返回
      if (resp.status === 401 || resp.status === 403) break;
    } catch (e) {
      last = { ok: false, message: String(e?.message || e) };
    }
  }
  return last;
}

export const REFRESHERS = { qwen: refreshQwen, kimi: refreshKimi };

/** Kimi access_token 寿命很短：有 refresh_token 的账号按周期（默认 8 分钟）保活续期 */
const DEFAULT_PERIODIC_MS = 8 * 60 * 1000;

/** 本地小时是否处于夜间静默时段（默认 01:00-07:00） */
export function isQuietHour(now = Date.now(), tzOffsetMin = 0) {
  const h = Math.floor((((now + tzOffsetMin * 60000) / 3600000) % 24 + 24) % 24);
  return h >= 1 && h < 7;
}

/** 选出即将过期、需要续期的账号 */
export function selectRefreshable(accountsList = [], { cfg = {}, now = Date.now() } = {}) {
  const lead = Math.max(0, Number(cfg.refreshLeadMs) || 10 * 60 * 1000);
  return (Array.isArray(accountsList) ? accountsList : []).filter((a) => {
    if (!a || a.disabled || a.status === 'authExpired') return false;
    const ch = a.channel || 'deepseek';
    if (isChannelBanned(ch)) return false;
    if (!REFRESHERS[ch]) return false;
    if (!a.token && !a.refreshToken) return false;
    // Kimi：只有保存了 refresh_token 才参与自动续期（按周期保活，access_token 寿命约 10 分钟）
    if (ch === 'kimi') {
      if (!a.refreshToken) return false;
      const period = Math.max(60000, Number(cfg.refreshIntervalMs) || DEFAULT_PERIODIC_MS);
      const last = Number(a.lastRefreshedAt) || 0;
      return !last || now - last >= period;
    }
    if (!a.token) return false;
    const exp = Number(a.tokenExpiresAt) || 0;
    if (!exp) return false;
    return exp - now <= lead;
  });
}

/** 续期单个账号：成功写回 token 与新的过期时间；失败不改账号状态（由 tick 标记） */
export async function refreshAccount(account, opts = {}) {
  const ch = account.channel || 'deepseek';
  const fn = REFRESHERS[ch];
  if (!fn) return { ok: false, unsupported: true, message: '该渠道不支持静默续期' };
  const now = opts.now || Date.now();
  const r = await fn(account, { ...opts, now });
  if (r.ok && r.token) {
    try {
      accounts.updateAccount(account.id, {
        token: r.token,
        ...(r.refreshToken ? { refreshToken: r.refreshToken } : {}),
        tokenExpiresAt: r.expiresAt || now + 3600 * 1000,
        status: account.status === 'authExpired' ? 'ok' : account.status,
        lastRefreshedAt: now,
        lastRefreshError: '',
      });
    } catch {}
  }
  return r;
}

/**
 * 执行一次续期检查（调度器每个 tick 调用；也可手动触发）。
 * 返回 { ok, skipped?, checked, refreshed, failed }
 */
export async function runRefreshTick({ cfg = loadConfig(), now = Date.now(), log = () => {}, fetchImpl = fetch, tzOffsetMin = null } = {}) {
  if (cfg.refreshScheduler === false) return { ok: true, skipped: 'disabled', checked: 0, refreshed: 0, failed: 0 };
  const tz = tzOffsetMin == null ? tzOffsetMinutes() : tzOffsetMin;
  if (isQuietHour(now, tz)) {
    noteRefresh('skipped');
    return { ok: true, skipped: 'night', checked: 0, refreshed: 0, failed: 0 };
  }
  const due = selectRefreshable(accounts.listAccountsRaw(), { cfg, now });
  let refreshed = 0, failed = 0;
  for (const a of due) {
    const r = await refreshAccount(a, { cfg, fetchImpl, now });
    if (r.ok) {
      refreshed++;
      noteRefresh('ok');
      log('[refresh] ' + (a.channel || 'deepseek') + ' 账号 ' + (a.label || a.id) + ' 续期成功');
    } else {
      failed++;
      noteRefresh('fail');
      // 续期失败不删除账号：标记 auth_expired，等待 autoRelogin / 手动重登
      try { accounts.updateAccount(a.id, { status: 'authExpired', lastRefreshError: String(r.message || '').slice(0, 120) }); } catch {}
      log('[refresh] ' + (a.channel || 'deepseek') + ' 账号 ' + (a.label || a.id) + ' 续期失败（已标记 auth_expired）：' + String(r.message || ''));
    }
  }
  return { ok: true, checked: due.length, refreshed, failed };
}

let timer = null;
let ticking = false;

/** 启动后台调度器（unref；引擎退出时自动停止） */
export function startRefreshScheduler({ log = () => {} } = {}) {
  if (timer) return timer;
  let checkMs = 60000;
  try { checkMs = Math.max(5000, Number(loadConfig().refreshCheckMs) || Number(process.env.DSW_REFRESH_CHECK_MS) || 60000); } catch {}
  timer = setInterval(async () => {
    if (ticking) return;
    ticking = true;
    try {
      const cfg = loadConfig();
      if (cfg.refreshScheduler === false) return;
      await runRefreshTick({ cfg, log });
    } catch (e) {
      log('[refresh] tick error ' + String(e?.message || e));
    } finally {
      ticking = false;
    }
  }, checkMs);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

export function stopRefreshScheduler() {
  if (timer) { clearInterval(timer); timer = null; }
}

/** 状态文件路径（供排障/文档引用） */
export const REFRESH_STATE_FILE = path.join(STATE_DIR, 'token-refresh.log');
