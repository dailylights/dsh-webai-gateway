// 自适应日预算（AIMD：Additive Increase / Multiplicative Decrease）
//
// 为什么需要：日总量是最容易被判「自动化」的启发式特征。固定上限要么太松（有风险）、
// 要么太紧（不好用）。AIMD 让每个账号自己收敛到安全水位：
//   - 命中「真·风控信号」（限流/禁言/封号）→ 预算乘性回撤（×0.6），立刻收紧；
//   - 连续成功一段时间 → 预算加性回补（每 N 次 +0.1），缓慢恢复；
//   - 有下限保护（adaptiveBudgetFloor），不会一次误判就把号锁死到没法用。
//
// 关键（对标 DeepEtherProxy ANTIBAN §3/§8.4）：**技术性问题不算风控**。
// PoW 失败、token 失效、网络抖动、5xx 都不回撤——否则一次上游算法升级会让所有号被自己锁死。
//
// 状态落盘在 STATE_DIR，原子替换；读失败只影响统计，不影响对话。

import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR, ensureStateDir, loadConfig } from './config.mjs';
import { classifyFailure, shouldReduceBudget } from './account-router.mjs';

const BUDGET_FILE = path.join(STATE_DIR, 'adaptive-budget.json');
const MAX_SCALE = 1;
const SUCCESS_PER_STEP = 30; // 每连续成功 30 次回补一档
const INCREASE_STEP = 0.1;
const DECREASE_FACTOR = 0.6;

let cache = null;

function readState() {
  if (cache) return cache;
  ensureStateDir();
  try {
    cache = JSON.parse(fs.readFileSync(BUDGET_FILE, 'utf8'));
    if (!cache || typeof cache !== 'object' || !cache.accounts) cache = { version: 1, accounts: {} };
  } catch {
    cache = { version: 1, accounts: {} };
  }
  if (!cache.accounts || typeof cache.accounts !== 'object') cache.accounts = {};
  return cache;
}

function writeState() {
  try {
    ensureStateDir();
    const tmp = BUDGET_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, BUDGET_FILE);
  } catch {}
}

function entryOf(accountId) {
  const st = readState();
  if (!st.accounts[accountId]) {
    st.accounts[accountId] = { scale: 1, successStreak: 0, riskHits: 0, updatedAt: Date.now() };
  }
  return st.accounts[accountId];
}

/** 当前生效的日预算上限（baseLimit × scale），并受下限保护 */
export function effectiveDailyLimit(accountId, baseLimit) {
  let cfg = {};
  try { cfg = loadConfig(); } catch {}
  if (cfg.adaptiveBudget === false) return Math.max(0, Number(baseLimit) || 0);
  const base = Math.max(0, Number(baseLimit) || 0);
  if (base === 0) return 0; // 0 = 用户关闭每日上限
  const e = entryOf(accountId);
  const floor = Math.max(0, Number(cfg.adaptiveBudgetFloor) || 60);
  const scaled = Math.round(base * Math.max(0, Math.min(MAX_SCALE, Number(e.scale) || 1)));
  return Math.max(Math.min(floor, base), scaled);
}

/**
 * 记一次调用结果，按 AIMD 更新预算水位。
 * @param {string} accountId
 * @param {{ok:boolean, error?:object}} result
 * @returns {{scale:number, changed:boolean, action:string}}
 */
export function noteAdaptiveBudget(accountId, { ok = true, error = null } = {}) {
  let cfg = {};
  try { cfg = loadConfig(); } catch {}
  if (cfg.adaptiveBudget === false) return { scale: 1, changed: false, action: 'disabled' };

  const e = entryOf(accountId);
  const before = e.scale;
  let action = 'success';

  if (!ok && error) {
    const kind = classifyFailure(error);
    if (shouldReduceBudget(kind)) {
      // 乘性回撤：真·风控信号才收紧
      e.scale = Math.max(0.15, Number(e.scale || 1) * DECREASE_FACTOR);
      e.riskHits = (e.riskHits || 0) + 1;
      e.successStreak = 0;
      action = 'decrease:' + kind;
    } else {
      // 技术性问题：不动预算，但也不算成功（清零连击，避免靠失败刷回补）
      e.successStreak = 0;
      action = 'technical:' + kind;
    }
  } else if (ok) {
    e.successStreak = (e.successStreak || 0) + 1;
    if (e.successStreak >= SUCCESS_PER_STEP && e.scale < MAX_SCALE) {
      e.scale = Math.min(MAX_SCALE, Number(e.scale || 1) + INCREASE_STEP);
      e.successStreak = 0;
      action = 'increase';
    } else {
      action = 'success';
    }
  }
  e.updatedAt = Date.now();
  writeState();
  return { scale: e.scale, changed: Math.abs(e.scale - before) > 1e-6, action };
}

/** 供面板/状态展示：某账号的预算水位快照 */
export function budgetSnapshot(accountId) {
  let cfg = {};
  try { cfg = loadConfig(); } catch {}
  const e = readState().accounts[accountId];
  return {
    enabled: cfg.adaptiveBudget !== false,
    scale: e ? Number(e.scale) || 1 : 1,
    successStreak: e ? e.successStreak || 0 : 0,
    riskHits: e ? e.riskHits || 0 : 0,
    updatedAt: e ? e.updatedAt || 0 : 0,
  };
}

/** 重置某账号的预算水位（面板「清除状态」用） */
export function resetBudget(accountId) {
  const st = readState();
  delete st.accounts[accountId];
  writeState();
}
