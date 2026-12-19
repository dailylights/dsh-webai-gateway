/**
 * v4.0 每日首请求探活（可选，默认关闭 dailyProbe=false）
 * ===========================================================================
 * 每天首次使用某个账号前，先用低成本的 token 有效性检查探一次：
 *   - 先发现失效账号 → 直接跳过并进入重登流程，避免把请求浪费在死号上；
 *   - 不做自动签到 / 余额领取（那会引入额外请求节律与定时器，与"低活跃可解释"冲突）。
 * 状态按本地日期记录在 daily-probe.json，逐账号一个日期字符串。
 */

import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR, ensureStateDir } from './config.mjs';
import { tzOffsetMinutes } from './timezone.mjs';

const FILE = path.join(STATE_DIR, 'daily-probe.json');

function read() {
  try {
    const doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
  } catch { return {}; }
}
function write(doc) {
  try {
    ensureStateDir();
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(doc), { mode: 0o600 });
    fs.renameSync(tmp, FILE);
  } catch {}
}

/** 本地日期键（YYYY-MM-DD），按 tz 偏移换算 */
export function localDayKey(now = Date.now(), tzOffsetMin = null) {
  const tz = tzOffsetMin == null ? tzOffsetMinutes() : tzOffsetMin;
  const d = new Date(now + tz * 60000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 该账号今天是否还没有探活过 */
export function needsDailyProbe(accountId, { now = Date.now(), tzOffsetMin = null } = {}) {
  if (!accountId) return false;
  const doc = read();
  return doc[accountId] !== localDayKey(now, tzOffsetMin);
}

/** 记录该账号今天已探活（无论成功失败都记，避免死号反复探） */
export function markDailyProbe(accountId, { now = Date.now(), tzOffsetMin = null, ok = true } = {}) {
  if (!accountId) return;
  const doc = read();
  doc[accountId] = localDayKey(now, tzOffsetMin);
  // 只保留最近 200 个账号的条目，避免文件无限增长
  const keys = Object.keys(doc);
  if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete doc[k];
  write(doc);
}

export function resetDailyProbe(accountId = '') {
  if (!accountId) { write({}); return; }
  const doc = read();
  delete doc[accountId];
  write(doc);
}
