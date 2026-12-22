/**
 * Provider 管理器：实例化 / 调度 / 额度聚合。
 * ---------------------------------------------------------------------------
 * DeepSeek 继续走现有 handleChat（零回归）；新渠道走本管理器。
 * 管理器负责：按 channel 拿到适配器、按账号池选号、失败转移、额度快照聚合。
 */

import { loadConfig } from '../config.mjs';
import * as accounts from '../accounts.mjs';
import { KimiProvider } from './kimi.mjs';
import { QwenProvider } from './qwen.mjs';
import { SparkProvider } from './spark.mjs';
import { DoubaoProvider } from './doubao.mjs';
import { YuanbaoProvider } from './yuanbao.mjs';
import { failureKind, ProviderError, quotaSnapshot, CAP } from './base.mjs';
import { isChannelBanned, bannedChannelMessage } from '../channel-ban.mjs';

/** v4.6.0：被封禁渠道在 provider 层兜底拒绝（任何入口都绕不过） */
function assertNotBanned(channel) {
  if (isChannelBanned(channel)) {
    throw new ProviderError(bannedChannelMessage(channel), { status: 403, code: 'CHANNEL_BANNED', channel });
  }
}
// 高级防封引擎：新渠道也要受三级配额/熔断/退避/风控分级保护（与 DeepSeek pace 一致）
import { acquire as abAcquire, onSend as abOnSend, noteFailure as abNoteFailure, noteSuccess as abNoteSuccess, classifySignal, antibanSnapshot, AB_DEFAULTS as AB_DEF } from '../anti-ban-engine.mjs';
import { noteAdaptiveBudget } from '../adaptive-budget.mjs';
import { tzOffsetMinutes } from '../timezone.mjs';

/** 把全局配置映射为防封引擎参数 */
function abConfig(cfg, account = null) {
  return {
    ...AB_DEF,
    enabled: cfg.antibanEngine !== false,
    maxPerMinute: cfg.abMaxPerMinute || AB_DEF.maxPerMinute,
    maxPerHour: cfg.abMaxPerHour || AB_DEF.maxPerHour,
    maxPerDay: cfg.dailyMsgs || AB_DEF.maxPerDay,
    quietRatio: cfg.nightQuiet === false ? 1 : AB_DEF.quietRatio,
    quotaWaitMaxMs: cfg.abQuotaWaitMaxMs || AB_DEF.quotaWaitMaxMs,
    hardRateCooldownMs: cfg.hardRateCooldownMs || AB_DEF.hardRateCooldownMs,
    perAccountRpm: Number(account?.rpmLimit) || Number(cfg.abPerAccountRpm) || AB_DEF.perAccountRpm,
  };
}

let _providers = null;

/** 按当前配置构建 provider 实例（懒加载，配置变更后可调 resetProviders） */
export function getProviders(log = console.log) {
  if (_providers) return _providers;
  const cfg = loadConfig();
  _providers = {
    kimi: new KimiProvider(cfg.kimiBase || undefined),
    qwen: new QwenProvider(cfg.qwenBase || undefined),
    spark: new SparkProvider(cfg.sparkBase || undefined),
    doubao: new DoubaoProvider({ bridgeUrl: cfg.doubaoBridgeUrl || '' }),
    yuanbao: new YuanbaoProvider({ bridgeUrl: cfg.yuanbaoBridgeUrl || '', log }),
  };
  return _providers;
}

export function resetProviders() { _providers = null; }

/** 列出某渠道可用账号（含 token/cookie/profile），跳过禁用/失效/冷却 */
export function accountsFor(channel, { exclude = new Set() } = {}) {
  const now = Date.now();
  return accounts.listAccountsRaw().filter((a) => {
    const ch = a.channel || 'deepseek';
    if (ch !== channel) return false;
    if (a.disabled) return false;
    if (a.status === 'authExpired') return false;
    if (a.cooldownUntil && a.cooldownUntil > now) return false;
    if (exclude.has(a.id)) return false;
    if (!a.token) return false;
    // v4.0：确证封禁 / 登录失效（防封引擎持久态）不再作为候选，避免反复选中再失败
    try {
      const snap = antibanSnapshot(a.id, now);
      if (snap.permanentBan || snap.authExpired) return false;
    } catch {}
    return true;
  });
}

/** 为某渠道选账号：简单轮询 + 空闲优先（复用各渠道自己的账号池语义，此处做基础调度） */
export function pickForChannel(channel, { exclude = new Set(), prefer = null } = {}) {
  const pool = accountsFor(channel, { exclude });
  if (!pool.length) return null;
  if (prefer) {
    const hit = pool.find((a) => a.id === prefer || a.label === prefer);
    if (hit) return hit;
  }
  // 空闲最久优先（与 deepseek account-router 的 idle-first 对齐）
  pool.sort((a, b) => (a.lastUsedAt || 0) - (b.lastUsedAt || 0));
  return pool[0];
}

/**
 * 统一 chat 调用：选账号 → provider.chat → 失败转移下一个账号/渠道。
 * yield 统一事件；额外产出 { type:'meta', accountId, channel }。
 */
export async function* routeChat({ channel, model, messages, search, convKey, signal, log }) {
  assertNotBanned(channel);
  const provider = getProviders(log)[channel];
  if (!provider) throw new ProviderError(`未知渠道：${channel}`, { status: 400, channel });
  const tried = new Set();
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    const account = pickForChannel(channel, { exclude: tried });
    if (!account) break;
    tried.add(account.id);
    // 高级防封引擎：三级配额 + 熔断绝对时钟（新渠道与 DeepSeek 同一套防封）
    const cfg = loadConfig();
    const abCfg = abConfig(cfg, account);
    try {
      if (abCfg.enabled) {
        const dec = abAcquire(account.id, abCfg, Date.now(), tzOffsetMinutes());
        if (!dec.ok) {
          throw new ProviderError(`防封引擎：${dec.reason}（本次阻止；约 ${Math.round(dec.waitMs / 1000)}s 后恢复）`, { status: 429, code: 'AB_QUOTA', channel });
        }
        if (dec.waitMs > 0) await new Promise((r) => setTimeout(r, dec.waitMs));
        abOnSend(account.id, model, abCfg);
      }
      accounts.markUsed?.(account.id);
      // 流式 + 空流防线：内容事件（delta/reason/image）立即 yield 保持实时性；
      // done 事件暂存到流结束再决定——若全程无内容则视为软限流，抛错换号而非伪装成功。
      let metaSent = false;
      let doneEvent = null;
      let sawContent = false;
      const sendMeta = () => {
        if (!metaSent) { metaSent = true; return { type: 'meta', accountId: account.id, accountLabel: account.label, channel }; }
        return null;
      };
      for await (const ev of provider.chat({ model, messages, account, search, convKey, signal })) {
        if (ev.type === 'done') { doneEvent = ev; continue; }
        if (ev.type === 'delta' || ev.type === 'reason' || ev.type === 'image' || ev.type === 'usage') sawContent = true;
        const m = sendMeta();
        if (m) yield m;
        yield ev;
      }
      if (!sawContent) {
        throw new ProviderError(`${channel} 返回空流（疑似限流/账号异常），已自动切换账号`, { status: 429, channel });
      }
      if (doneEvent) yield doneEvent;
      // 成功：清除失败计数 + 防封引擎解除冷却/退避折半 + AIMD 回补
      try { accounts.updateAccount(account.id, { failures: 0, status: 'ok' }); } catch {}
      try { if (abCfg.enabled) abNoteSuccess(account.id, abCfg); } catch {}
      try { noteAdaptiveBudget(account.id, { ok: true }); } catch {}
      return;
    } catch (e) {
      lastErr = e;
      // 本地主动熔断（AB_QUOTA）不是上游风控信号，不计入失败/冷却，避免正常高频调用误锁 15min
      try {
        if (abCfg?.enabled && e?.code !== 'AB_QUOTA') {
          const sig = classifySignal({ status: e?.status || 0, code: e?.code || '', message: String(e?.message || '') });
          abNoteFailure(account.id, { status: e?.status || 0, code: e?.code || '', message: String(e?.message || '') }, abCfg);
          // v4.0：AIMD 只对真实风控信号回撤（硬限流/疑似封禁/确证封禁），技术性问题不回撤
          if (sig && sig !== 'technical' && sig !== 'auth_expired') {
            const pseudo = { kind: sig === 'soft_rate' ? 'rate' : 'banned', code: e?.code || '' };
            try { noteAdaptiveBudget(account.id, { ok: false, error: pseudo }); } catch {}
          }
        }
      } catch {}
      const kind = failureKind(e);
      if (kind === 'auth') {
        try { accounts.updateAccount(account.id, { status: 'authExpired' }); } catch {}
        log?.('[provider] ' + channel + ' 账号 ' + account.label + ' 凭证失效');
      } else if (kind === 'ratelimit') {
        const until = Date.now() + 5 * 60 * 1000;
        try { accounts.updateAccount(account.id, { cooldownUntil: until, failures: (account.failures || 0) + 1 }); } catch {}
        log?.('[provider] ' + channel + ' 账号 ' + account.label + ' 限流冷却 5min');
      } else {
        try { accounts.updateAccount(account.id, { failures: (account.failures || 0) + 1 }); } catch {}
      }
      log?.('[provider] ' + channel + ' 失败：' + String(e.message || e));
    }
  }
  throw lastErr || new ProviderError(`${channel} 无可用账号（请先在面板添加该渠道账号）`, { status: 401, channel });
}

/** 统一文生图（带参考图时自动走图生图；支持联网生图 search） */
export async function* routeImageGen({ channel, model, prompt, image, size, search, signal, log }) {
  assertNotBanned(channel);
  const provider = getProviders(log)[channel];
  if (!provider || !provider.has('imageGen')) {
    throw new ProviderError(`渠道 ${channel} 不支持文生图`, { status: 400, channel });
  }
  const account = pickForChannel(channel);
  if (!account) throw new ProviderError(`${channel} 无可用账号`, { status: 401, channel });
  for await (const ev of provider.imageGen({ model, prompt, image, size, search, account, signal })) yield ev;
}

/** 统一图生图 / 图片编辑：支持 OpenAI /v1/images/edits */
export async function* routeImageEdit({ channel, model, prompt, image, size, search, signal, log }) {
  assertNotBanned(channel);
  const provider = getProviders(log)[channel];
  if (!provider || !provider.has(CAP.IMAGE_EDIT)) {
    throw new ProviderError(`渠道 ${channel} 不支持图生图（可用渠道：豆包 / 千问 / 元宝）`, { status: 400, channel });
  }
  const account = pickForChannel(channel);
  if (!account) throw new ProviderError(`${channel} 无可用账号`, { status: 401, channel });
  for await (const ev of provider.imageEdit({ model, prompt, image, size, search, account, signal })) yield ev;
}

/** 聚合所有渠道的额度快照（面板用） */
export function quotaOverview() {
  const cfg = loadConfig();
  const providers = getProviders();
  const out = {
    channels: {},
    accounts: [],
    note: '网页版额度由服务端控制；此处展示限制形态 + 本地累计用量，非精确余量',
  };
  for (const [id, provider] of Object.entries(providers)) {
    out.channels[id] = {
      name: provider.meta.name,
      enabled: isChannelBanned(id) ? false : cfg.channelsEnabled?.[id] !== false,
      banned: isChannelBanned(id),
      mode: provider.mode || 'native',
    };
  }
  for (const a of accounts.listAccountsRaw()) {
    const ch = a.channel || 'deepseek';
    out.accounts.push(quotaSnapshot({
      channel: ch,
      accountId: a.id,
      supported: true,
      limited: !!(a.cooldownUntil && a.cooldownUntil > Date.now()) || a.status === 'authExpired',
      note: a.label,
    }));
  }
  return out;
}
