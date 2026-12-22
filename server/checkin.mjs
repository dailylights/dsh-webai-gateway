/**
 * 每日签到 / 余额领取（v4.4，可选功能，默认关闭）
 * ===========================================================================
 * 调研结论（2026-12 核实，依据公开接口与实测记录）：
 *   - 豆包：电脑版/网页版有「每日签到 +200 额度（周一翻倍）」活动，接口在
 *     www.doubao.com/alice/ug/campaign/*；但领取请求带字节页面安全 SDK 签名
 *     （a_bogus / msToken），纯 HTTP 直连会被 710010702 拒绝，且无签名反复写请求
 *     可能消耗当天领取资格。本模块只做只读探测，必要时提示用户到官方页面手动签到。
 *   - 讯飞星火（星辰 AStudio）：有每日登录奖励，账号面在
 *     agent.xfyun.cn/xingchen-studio/（plan-config / points/balance /
 *     tenant-app/v2/init-app / client-popups/pending / client-popups/complete），
 *     用讯飞 SSO Cookie 即可完成，可读到通用积分与星火积分。
 *   - 千问 / Kimi / DeepSeek：网页版与开放平台都没有每日签到。
 *   - 腾讯元宝：签到在 App「福利中心」（网页端无入口），只能手动去 App 签到。
 *
 * 设计约束：
 *   1) 默认关闭（autoCheckinEnabled=false）；开启后才会进入定时调度。
 *   2) 每账号每天最多一次，先读后写、写后回读；不重试写请求，避免触发风控。
 *   3) 串行执行、可配间隔，不并发；夜间静默（01:00-07:00）不执行。
 *   4) 只处理已启用的渠道账号；本地只记录状态与余额摘要，不保存响应原文/凭据。
 */
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR, loadConfig } from './config.mjs';
import { tzOffsetMinutes } from './timezone.mjs';
import { isChannelBanned } from './channel-ban.mjs';

export const CHECKIN_FILE = path.join(STATE_DIR, 'checkin.json');

/** 各渠道签到/余额能力矩阵（面板展示与文档引用） */
export const CHECKIN_CAPABILITIES = {
  deepseek: {
    channel: 'deepseek',
    name: 'DeepSeek',
    checkin: false,
    balance: false,
    mode: 'none',
    label: '无签到',
    note: 'DeepSeek 网页版与开放平台均无每日签到/积分领取；额度以官方公告或活动为准。',
  },
  qwen: {
    channel: 'qwen',
    name: '通义千问',
    checkin: false,
    balance: false,
    mode: 'none',
    label: '无签到',
    note: '网页版无每日签到（仅学生/教师等限时活动，需额外认证）。',
  },
  kimi: {
    channel: 'kimi',
    name: 'Kimi',
    checkin: false,
    balance: false,
    mode: 'none',
    label: '无签到',
    note: '网页版没有每日签到或积分领取入口。',
  },
  yuanbao: {
    channel: 'yuanbao',
    name: '腾讯元宝',
    checkin: false,
    balance: false,
    mode: 'app-only',
    label: '仅 App',
    note: '每日签到在“腾讯元宝”App 福利中心（积分可兑权益），网页端无入口；请到手机 App 手动签到。',
  },
  doubao: {
    channel: 'doubao',
    name: '豆包',
    checkin: true,
    balance: true,
    mode: 'probe',
    label: '实验性',
    note: '电脑版/网页版每日签到 +200 额度（周一翻倍），领取接口需要官方页面安全签名（a_bogus/msToken）；本插件只做只读状态探测，确认未签时会提示到官方页面手动点一次，避免无签名写请求被风控。',
  },
  spark: {
    channel: 'spark',
    name: '讯飞星火',
    checkin: true,
    balance: true,
    mode: 'cookie',
    label: '支持',
    note: '讯飞星辰/AStudio 每日登录奖励：初始化账号 + 领取待领奖励弹窗 + 回读通用积分/星火积分；使用讯飞 SSO Cookie（在账号里填完整 Cookie 最稳）。',
  },
};

export function capabilityList() {
  return Object.values(CHECKIN_CAPABILITIES).map((c) => ({ ...c }));
}

/** 本地日期 YYYY-MM-DD（按站点时区，避免容器 UTC 把一天切错） */
export function localDate(now = Date.now(), tzOffsetMin = tzOffsetMinutes(now)) {
  const d = new Date(now + tzOffsetMin * 60000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 本地小时 0-23 */
export function localHour(now = Date.now(), tzOffsetMin = tzOffsetMinutes(now)) {
  return Math.floor((((now + tzOffsetMin * 60000) / 3600000) % 24 + 24) % 24);
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function emptyState() {
  return { version: 1, accounts: {}, runs: [] };
}

export function loadCheckinState() {
  try {
    const raw = JSON.parse(fs.readFileSync(CHECKIN_FILE, 'utf8'));
    if (!raw || typeof raw !== 'object') return emptyState();
    return {
      version: 1,
      accounts: raw.accounts && typeof raw.accounts === 'object' ? raw.accounts : {},
      runs: Array.isArray(raw.runs) ? raw.runs.slice(0, 60) : [],
    };
  } catch {
    return emptyState();
  }
}

function saveCheckinState(state) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(CHECKIN_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
    try { fs.chmodSync(CHECKIN_FILE, 0o600); } catch {}
  } catch {}
}

function noteRun(state, entry) {
  state.runs.unshift({ ...entry, at: entry.at || Date.now() });
  if (state.runs.length > 60) state.runs.length = 60;
}

/** 从账号取 Cookie：优先完整 cookie 字段，否则按渠道常见 Cookie 名拼 */
export function cookieFor(account = {}) {
  const raw = String(account.cookie || '').trim();
  if (raw) return raw.includes('=') ? raw : `sessionid=${raw}`;
  const tok = String(account.token || '').trim();
  if (!tok) return '';
  const ch = account.channel || 'deepseek';
  if (ch === 'spark') return `ssoSessionId=${tok}`;
  if (ch === 'doubao') return `sessionid=${tok}`;
  return tok;
}

function isQuietHour(hour) {
  return hour >= 1 && hour < 7;
}

function envelopeOk(data) {
  if (!data || typeof data !== 'object') return false;
  if (typeof data.code === 'number' && data.code !== 0 && data.code !== 200) return false;
  if (data.success === false) return false;
  return true;
}

function unwrap(data) {
  if (data && typeof data === 'object' && 'data' in data && data.data != null) return data.data;
  return data;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 讯飞星火 / 星辰 AStudio 每日登录奖励。
 * 流程严格按公开协议：plan-config → points/balance(前) → init-app → client-popups/pending
 * → client-popups/complete → 等待 2.5s → points/balance(后)。
 */
export async function checkinSpark(account, { cfg = {}, fetchImpl = fetch, now = Date.now(), waitImpl = sleep, log = () => {} } = {}) {
  const base = String(cfg.sparkCheckinBase || 'https://agent.xfyun.cn/xingchen-studio').replace(/\/+$/, '');
  const cookie = cookieFor(account);
  if (!cookie) return { ok: false, status: 'skipped', message: '缺少讯飞登录 Cookie / ssoSessionId' };
  const headers = {
    accept: 'application/json',
    cookie,
    'user-agent': 'AStudio/3.6.0',
    origin: 'https://agent.xfyun.cn',
    referer: base + '/',
    studioVersion: '3.6.0',
    clientType: '21',
  };
  const call = async (method, rel, body) => {
    const h = body !== undefined ? { ...headers, 'content-type': 'application/json' } : headers;
    const resp = await fetchImpl(`${base}/${rel.replace(/^\/+/, '')}`, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await resp.text().catch(() => '');
    let data = null;
    try { data = JSON.parse(text); } catch {}
    return { status: resp.status || 0, ok: !!resp.ok, data };
  };
  const readBalances = async () => {
    const r = await call('GET', 'points/balance');
    if (!r.ok || !envelopeOk(r.data)) return { ok: false, status: r.status, raw: r.data };
    const d = unwrap(r.data) || {};
    return {
      ok: true,
      total: num(d.totalBalance),
      spark: num(d.sparkTotalBalance),
      activity: num(d.activityBalance),
    };
  };
  try {
    const plan = await call('GET', 'membership/plan-config');
    if (plan.status === 401 || plan.status === 403) return { ok: false, status: 'auth_expired', message: '讯飞登录态已失效（HTTP ' + plan.status + '），请重新登录' };
    if (plan.ok && envelopeOk(plan.data)) {
      const pd = unwrap(plan.data) || {};
      if (pd.dailyLoginEnabled === false) return { ok: true, status: 'disabled', message: '平台当前未开启每日登录奖励' };
    }
    const before = await readBalances();
    if (!before.ok) {
      if (before.status === 401 || before.status === 403) return { ok: false, status: 'auth_expired', message: '讯飞登录态已失效（HTTP ' + before.status + '），请重新登录' };
      return { ok: false, status: 'failed', message: '读取星火积分失败（HTTP ' + (before.status || '?') + '）' };
    }

    const init = await call('POST', 'tenant-app/v2/init-app');
    if (init.status === 401 || init.status === 403) return { ok: false, status: 'auth_expired', message: '讯飞登录态已失效（HTTP ' + init.status + '），请重新登录' };
    if (!init.ok || !envelopeOk(init.data)) {
      const msg = init.data?.message || init.data?.msg || ('HTTP ' + (init.status || '?'));
      return { ok: false, status: 'failed', message: '初始化账号失败：' + String(msg).slice(0, 100), before };
    }
    const idata = unwrap(init.data) || {};
    if (idata.banned === true) return { ok: false, status: 'banned', message: '讯飞账号处于封禁/限制状态' };

    const pend = await call('GET', 'client-popups/pending');
    let items = [];
    if (pend.ok && envelopeOk(pend.data)) {
      const d = unwrap(pend.data);
      items = Array.isArray(d) ? d : (Array.isArray(d?.list) ? d.list : Array.isArray(d?.popups) ? d.popups : Array.isArray(d?.items) ? d.items : []);
    }
    const rewards = items.filter((p) => {
      if (!p || typeof p !== 'object') return false;
      const t = String(p.componentType || p.component_type || p.type || '');
      const c = String(p.popupCode || p.popup_code || p.code || '');
      const n = String(p.name || p.title || p.popupName || '');
      return t === 'DAILY_REWARD_DIALOG' || /REWARD/i.test(c) || /每日|签到|奖励|reward/i.test(n);
    }).slice(0, 3);

    let claimed = false;
    let claimError = '';
    for (const p of rewards) {
      const body = {
        popupId: p.popupId || p.popup_id || p.id || '',
        instanceKey: p.instanceKey || p.instance_key || p.instanceId || p.instance_id || '',
        completed: true,
      };
      const c = await call('POST', 'client-popups/complete', body);
      if (c.ok && envelopeOk(c.data)) claimed = true;
      else claimError = String(c.data?.message || c.data?.msg || ('HTTP ' + (c.status || '?'))).slice(0, 100);
    }

    if (claimed) await waitImpl(2500);
    const after = claimed ? await readBalances() : before;
    const afterOk = after.ok ? after : before;
    const deltaTotal = (before.total != null && afterOk.total != null) ? afterOk.total - before.total : null;
    const deltaSpark = (before.spark != null && afterOk.spark != null) ? afterOk.spark - before.spark : null;
    const grew = (deltaTotal != null && deltaTotal > 0) || (deltaSpark != null && deltaSpark > 0);

    if (grew) {
      return {
        ok: true,
        status: 'observed',
        message: `每日奖励已到账（通用积分 +${Math.max(0, deltaTotal || 0)}，星火积分 +${Math.max(0, deltaSpark || 0)}）`,
        before: { total: before.total, spark: before.spark },
        after: { total: afterOk.total, spark: afterOk.spark },
        reward: { total: deltaTotal, spark: deltaSpark },
      };
    }
    if (claimed) {
      return {
        ok: true,
        status: 'claimed',
        message: '已提交领取，余额暂未刷新' + (claimError ? '（' + claimError + '）' : ''),
        before: { total: before.total, spark: before.spark },
        after: { total: afterOk.total, spark: afterOk.spark },
      };
    }
    if (claimError) return { ok: false, status: 'failed', message: '领取失败：' + claimError, before: { total: before.total, spark: before.spark } };
    log('[checkin] spark 账号 ' + (account.label || account.id) + ' 今日无待领奖励');
    return {
      ok: true,
      status: 'done',
      message: '今日登录奖励已完成或暂无待领奖励',
      before: { total: before.total, spark: before.spark },
      after: { total: afterOk.total, spark: afterOk.spark },
    };
  } catch (e) {
    return { ok: false, status: 'failed', message: '星火签到请求失败：' + String(e?.message || e).slice(0, 120) };
  }
}

/**
 * 豆包（实验性）：只读探测今日签到状态，不发送无签名的写请求。
 * 领取需要官方页面注入的 a_bogus / msToken 签名；直连会被 710010702 拒绝，
 * 反复写还可能消耗当天资格，因此这里只读、并在未签时提示到官方页面手动签到。
 */
export async function probeDoubao(account, { cfg = {}, fetchImpl = fetch } = {}) {
  const base = String(cfg.doubaoCheckinBase || 'https://www.doubao.com').replace(/\/+$/, '');
  const cookie = cookieFor(account);
  if (!cookie) return { ok: false, status: 'skipped', message: '缺少豆包 sessionid Cookie' };
  const headers = {
    accept: 'application/json',
    'content-type': 'application/json',
    'agw-js-conv': 'str',
    cookie,
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
    referer: base + '/chat/',
    origin: base,
  };
  try {
    const resp = await fetchImpl(base + '/alice/ug/campaign/v3/detail/', { method: 'POST', headers, body: '{}', redirect: 'manual' });
    const text = await resp.text().catch(() => '');
    let data = null;
    try { data = JSON.parse(text); } catch {}
    const code = Number(data?.code);
    if (resp.status === 401 || resp.status === 403 || code === 710012001) {
      return { ok: false, status: 'auth_expired', message: '豆包登录态已失效，请重新获取 sessionid' };
    }
    if (code === 710010702) {
      return { ok: true, status: 'manual', message: '豆包签到接口需要官方页面安全签名（a_bogus/msToken），已跳过自动领取；请到豆包电脑版/网页版活动页手动点一次“立即签到”。' };
    }
    if (resp.ok && code === 0) {
      const d = unwrap(data) || {};
      const checked = d.checked_in_today === true || d.checkedInToday === true || d.todayChecked === true || d.checked_in === true;
      if (checked) return { ok: true, status: 'already', message: '今日已签到' };
      const reward = num(d.reward_amount) ?? num(d.rewardAmount);
      return { ok: true, status: 'manual', message: '检测到今日尚未签到' + (reward ? `（预计 +${reward} 额度）` : '') + '；受官方签名限制，请到豆包电脑版/网页版活动页手动领取。' };
    }
    return { ok: true, status: 'manual', message: '豆包活动接口未返回可自动领取状态（code=' + (Number.isFinite(code) ? code : '?') + '），请到官方页面手动签到。' };
  } catch (e) {
    return { ok: false, status: 'failed', message: '豆包状态探测失败：' + String(e?.message || e).slice(0, 120) };
  }
}

export const CHECKIN_ADAPTERS = {
  spark: checkinSpark,
  doubao: probeDoubao,
};

function publicAccountView(a, state, today) {
  const cap = CHECKIN_CAPABILITIES[a.channel || 'deepseek'] || CHECKIN_CAPABILITIES.deepseek;
  const rec = state.accounts[a.id] || {};
  const doneToday = rec.lastDate === today;
  return {
    id: a.id,
    label: a.label,
    channel: a.channel || 'deepseek',
    disabled: !!a.disabled,
    supported: !isChannelBanned(a.channel || 'deepseek') && !!CHECKIN_ADAPTERS[a.channel || 'deepseek'],
    banned: isChannelBanned(a.channel || 'deepseek'),
    capability: cap.label,
    mode: cap.mode,
    note: cap.note,
    doneToday,
    lastDate: rec.lastDate || '',
    lastStatus: rec.lastStatus || '',
    lastMessage: rec.lastMessage || '',
    lastAt: rec.lastAt || 0,
    balance: rec.balance || null,
  };
}

/** 面板状态汇总 */
export function checkinOverview({ cfg = loadConfig(), accounts = [], now = Date.now(), tzOffsetMin = null } = {}) {
  const tz = tzOffsetMin == null ? tzOffsetMinutes(now) : tzOffsetMin;
  const today = localDate(now, tz);
  const state = loadCheckinState();
  const list = (Array.isArray(accounts) ? accounts : []).map((a) => publicAccountView(a, state, today));
  const supported = list.filter((a) => a.supported);
  const done = supported.filter((a) => a.doneToday).length;
  const hour = Math.max(0, Math.min(23, Number(cfg.checkinHour) || 0));
  return {
    enabled: cfg.autoCheckinEnabled === true,
    today,
    currentHour: localHour(now, tz),
    scheduleHour: hour,
    quietHours: { from: 1, to: 7, active: isQuietHour(localHour(now, tz)) },
    supportedCount: supported.length,
    doneTodayCount: done,
    pendingCount: Math.max(0, supported.length - done),
    summary: !supported.length
      ? '当前账号中没有支持自动签到的渠道（仅豆包/讯飞星火有入口）'
      : cfg.autoCheckinEnabled
        ? `已开启 · 今日已处理 ${done}/${supported.length}`
        : `未开启 · 支持 ${supported.length} 个账号`,
    capabilities: capabilityList(),
    accounts: list,
    runs: state.runs.slice(0, 12),
  };
}

/**
 * 执行一次签到（定时 tick 或手动触发共用）。
 * 仅在 autoCheckinEnabled=true 时执行；每账号每天最多一次（按本地日期）。
 */
export async function runCheckin({
  cfg = loadConfig(),
  accounts = [],
  now = Date.now(),
  fetchImpl = fetch,
  waitImpl = sleep,
  gapMs = null,
  id = '',
  channel = '',
  tzOffsetMin = null,
  log = () => {},
} = {}) {
  if (cfg.autoCheckinEnabled !== true) {
    return { ok: true, skipped: 'disabled', checked: 0, ran: 0, failed: 0, message: '自动签到未开启（默认关闭，请在面板开启后再执行）' };
  }
  const tz = tzOffsetMin == null ? tzOffsetMinutes(now) : tzOffsetMin;
  const hour = localHour(now, tz);
  if (isQuietHour(hour)) {
    return { ok: true, skipped: 'night', checked: 0, ran: 0, failed: 0, message: '夜间静默时段（01:00-07:00）不执行签到' };
  }
  const today = localDate(now, tz);
  const state = loadCheckinState();
  const list = (Array.isArray(accounts) ? accounts : []).filter((a) => {
    if (!a || a.disabled || a.status === 'authExpired') return false;
    if (id && a.id !== id && a.label !== id) return false;
    if (channel && (a.channel || 'deepseek') !== channel) return false;
    if (isChannelBanned(a.channel || 'deepseek')) return false;
    return !!CHECKIN_ADAPTERS[a.channel || 'deepseek'];
  });
  const gap = gapMs == null ? Math.max(0, Number(cfg.checkinGapMs ?? 1500)) : Math.max(0, Number(gapMs));
  let ran = 0, failed = 0, skipped = 0, lastError = '';
  const results = [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    const prev = state.accounts[a.id] || {};
    if (prev.lastDate === today) {
      skipped++;
      results.push({ id: a.id, label: a.label, channel: a.channel || 'deepseek', status: 'skipped', message: '今日已处理，跳过' });
      continue;
    }
    const fn = CHECKIN_ADAPTERS[a.channel || 'deepseek'];
    let r;
    try {
      r = await fn(a, { cfg, fetchImpl, now, waitImpl, log });
    } catch (e) {
      r = { ok: false, status: 'failed', message: String(e?.message || e).slice(0, 120) };
    }
    const rec = {
      lastDate: today,
      lastStatus: r.status || (r.ok ? 'done' : 'failed'),
      lastMessage: String(r.message || '').slice(0, 200),
      lastAt: now,
      balance: r.after || r.before || (r.balance ?? null) || null,
    };
    // 失败不标记“今日已完成”？仍记录日期，避免一天内反复重试写请求；手动可强制覆盖
    state.accounts[a.id] = { ...prev, ...rec };
    noteRun(state, { id: a.id, label: a.label, channel: a.channel || 'deepseek', status: rec.lastStatus, ok: !!r.ok, message: rec.lastMessage, at: now });
    ran++;
    if (!r.ok) { failed++; lastError = rec.lastMessage; }
    results.push({ id: a.id, label: a.label, channel: a.channel || 'deepseek', status: rec.lastStatus, ok: !!r.ok, message: rec.lastMessage, balance: rec.balance });
    log('[checkin] ' + (a.channel || 'deepseek') + ' 账号 ' + (a.label || a.id) + ' → ' + rec.lastStatus + '：' + rec.lastMessage);
    if (i < list.length - 1 && gap > 0) await waitImpl(gap);
  }
  saveCheckinState(state);
  return {
    ok: failed === 0,
    today,
    checked: list.length,
    ran,
    skippedToday: skipped,
    failed,
    results,
    ...(lastError ? { message: lastError } : {}),
  };
}

let timer = null;
let ticking = false;

/** 定时调度器：开启 autoCheckinEnabled 后，每天到 checkinHour 起自动处理当天未完成的账号（串行、幂等） */
export function startCheckinScheduler({ log = () => {}, accountsProvider = () => [] } = {}) {
  if (timer) return timer;
  let checkMs = 10 * 60 * 1000;
  try { checkMs = Math.max(60000, Number(loadConfig().checkinCheckMs) || 10 * 60 * 1000); } catch {}
  timer = setInterval(async () => {
    if (ticking) return;
    ticking = true;
    try {
      const cfg = loadConfig();
      if (cfg.autoCheckinEnabled !== true) return;
      const now = Date.now();
      const tz = tzOffsetMinutes(now);
      const hour = localHour(now, tz);
      const dueHour = Math.max(0, Math.min(23, Number(cfg.checkinHour) || 0));
      if (hour < dueHour || isQuietHour(hour)) return;
      const today = localDate(now, tz);
      const state = loadCheckinState();
      const accts = accountsProvider();
      const pending = accts.some((a) => CHECKIN_ADAPTERS[a.channel || 'deepseek'] && !a.disabled && a.status !== 'authExpired' && (state.accounts[a.id] || {}).lastDate !== today);
      if (!pending) return;
      await runCheckin({ cfg, accounts: accts, now, log });
    } catch (e) {
      log('[checkin] tick error ' + String(e?.message || e));
    } finally {
      ticking = false;
    }
  }, checkMs);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

export function stopCheckinScheduler() {
  if (timer) { clearInterval(timer); timer = null; }
}

/** 测试用：清空本地状态文件 */
export function resetCheckinState() {
  try { fs.unlinkSync(CHECKIN_FILE); } catch {}
}
