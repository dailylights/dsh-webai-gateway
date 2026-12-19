// AIMD 自适应预算 单元测试（隔离 STATE_DIR，避免污染真实状态）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 在 import 之前设置隔离状态目录（config.mjs 在模块加载时读取 DSH_HOME）
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsw-ab-test-'));
process.env.DSH_WEBAI_GATEWAY_STATE = TMP;
process.env.DSH_HOME = TMP;

const { noteAdaptiveBudget, effectiveDailyLimit, budgetSnapshot, resetBudget } = await import('../server/adaptive-budget.mjs');
const { saveConfig } = await import('../server/config.mjs');

// 确保开关开启、回撤下限 60
saveConfig({ adaptiveBudget: true, adaptiveBudgetFloor: 60 });

test('AIMD: 初始预算 = 基准上限', () => {
  assert.equal(effectiveDailyLimit('a1', 240), 240);
});

test('AIMD: 命中限流 → 乘性回撤到 60%', () => {
  noteAdaptiveBudget('a2', { ok: false, error: { kind: 'rate' } });
  const snap = budgetSnapshot('a2');
  assert.ok(Math.abs(snap.scale - 0.6) < 1e-6, 'scale 应回撤到 0.6，实际 ' + snap.scale);
  assert.equal(snap.riskHits, 1);
  assert.equal(effectiveDailyLimit('a2', 240), 144);
});

test('AIMD: 技术问题（PoW）不回撤', () => {
  noteAdaptiveBudget('a3', { ok: false, error: { code: '40301' } });
  const snap = budgetSnapshot('a3');
  assert.equal(snap.scale, 1);
  assert.equal(snap.riskHits, 0);
});

test('AIMD: auth 失效不回撤', () => {
  noteAdaptiveBudget('a4', { ok: false, error: { kind: 'auth' } });
  assert.equal(budgetSnapshot('a4').scale, 1);
});

test('AIMD: 连续成功 30 次 → 回补一档（+0.1）', () => {
  // 先回撤
  noteAdaptiveBudget('a5', { ok: false, error: { kind: 'rate' } }); // 0.6
  for (let i = 0; i < 29; i++) noteAdaptiveBudget('a5', { ok: true });
  assert.ok(Math.abs(budgetSnapshot('a5').scale - 0.6) < 1e-6, '29 次还不够');
  noteAdaptiveBudget('a5', { ok: true }); // 第 30 次
  assert.ok(Math.abs(budgetSnapshot('a5').scale - 0.7) < 1e-6, '第 30 次回补到 0.7');
});

test('AIMD: 回撤有下限保护，不会归零', () => {
  for (let i = 0; i < 12; i++) noteAdaptiveBudget('a6', { ok: false, error: { kind: 'banned' } });
  const lim = effectiveDailyLimit('a6', 240);
  assert.ok(lim >= 60, '应受 adaptiveBudgetFloor=60 保护，实际 ' + lim);
});

test('AIMD: 关闭开关后预算恒等于基准', () => {
  saveConfig({ adaptiveBudget: false });
  noteAdaptiveBudget('a7', { ok: false, error: { kind: 'rate' } });
  assert.equal(effectiveDailyLimit('a7', 240), 240);
  saveConfig({ adaptiveBudget: true });
});

test('AIMD: 日上限为 0（用户关闭）时恒为 0', () => {
  assert.equal(effectiveDailyLimit('a8', 0), 0);
});

test('AIMD: resetBudget 清除水位', () => {
  noteAdaptiveBudget('a9', { ok: false, error: { kind: 'rate' } });
  assert.ok(budgetSnapshot('a9').scale < 1);
  resetBudget('a9');
  assert.equal(budgetSnapshot('a9').scale, 1);
});
