// v4.4 测试：每日签到/余额领取（能力矩阵 / 默认关闭 / 星火登录奖励 / 豆包只读探测 / 每日幂等 / 夜间跳过）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsv4-checkin-'));
process.env.DSH_WEBAI_GATEWAY_STATE = TMP;

const checkin = await import('../server/checkin.mjs');
const cfgMod = await import('../server/config.mjs');

const TZ = 480; // +08:00
const noon = Date.UTC(2026, 11, 23, 4, 0, 0); // 2026-12-23 12:00 +08:00
const acctSpark = { id: 's1', label: '星火号', channel: 'spark', token: 'sso-1', cookie: 'ssoSessionId=sso-1' };
const acctDoubao = { id: 'd1', label: '豆包号', channel: 'doubao', token: 'sess-1' };

function sparkFetch(counter, popups = [{ componentType: 'DAILY_REWARD_DIALOG', popupId: 'p1', instanceKey: 'k1' }]) {
  return async (url, init = {}) => {
    const u = new URL(url);
    const p = u.pathname.replace('/xingchen-studio/', '');
    const json = (obj, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(obj) });
    if (p === 'membership/plan-config') return json({ code: 0, data: { dailyLoginEnabled: true } });
    if (p === 'points/balance') {
      counter.balance++;
      const after = counter.balance > 1;
      return json({ code: 0, data: after ? { totalBalance: 120, sparkTotalBalance: 60 } : { totalBalance: 100, sparkTotalBalance: 50 } });
    }
    if (p === 'tenant-app/v2/init-app') return json({ code: 0, data: { banned: false } });
    if (p === 'client-popups/pending') return json({ code: 0, data: { list: popups } });
    if (p === 'client-popups/complete') {
      counter.complete++;
      const body = JSON.parse(init.body);
      assert.equal(body.completed, true);
      assert.equal(body.popupId, 'p1');
      return json({ code: 0, data: { ok: true } });
    }
    throw new Error('unexpected ' + url);
  };
}

test('签到能力矩阵与时间助手', () => {
  const caps = checkin.capabilityList();
  assert.equal(caps.length, 6);
  const map = Object.fromEntries(caps.map((c) => [c.channel, c]));
  assert.equal(map.spark.checkin, true);
  assert.equal(map.doubao.checkin, true);
  assert.equal(map.deepseek.checkin, false);
  assert.equal(map.qwen.checkin, false);
  assert.equal(map.kimi.checkin, false);
  assert.equal(map.yuanbao.checkin, false);
  assert.ok(map.spark.note.includes('星辰'));
  assert.ok(map.yuanbao.note.includes('App'));
  assert.equal(checkin.localDate(noon, TZ), '2026-12-23');
  assert.equal(checkin.localHour(noon, TZ), 12);
  assert.equal(checkin.localDate(Date.UTC(2026, 11, 22, 20, 0, 0), TZ), '2026-12-23');
});

test('默认关闭：未开启时 runCheckin 直接跳过', async () => {
  const cfg = cfgMod.loadConfig();
  assert.equal(cfg.autoCheckinEnabled, false);
  assert.equal(cfg.checkinHour, 9);
  const out = await checkin.runCheckin({ cfg, accounts: [acctSpark], now: noon, tzOffsetMin: TZ });
  assert.equal(out.skipped, 'disabled');
  assert.equal(out.ran, 0);
  assert.ok(out.message.includes('未开启'));
});

test('讯飞星火：领取后余额增长为 observed，状态落盘 0600 且面板汇总为已处理', async () => {
  cfgMod.saveConfig({ autoCheckinEnabled: true });
  checkin.resetCheckinState();
  const counter = { balance: 0, complete: 0 };
  let waited = 0;
  const out = await checkin.runCheckin({
    cfg: cfgMod.loadConfig(), accounts: [acctSpark], now: noon, tzOffsetMin: TZ,
    fetchImpl: sparkFetch(counter), waitImpl: async (ms) => { waited += ms; }, gapMs: 0,
  });
  assert.equal(out.ran, 1);
  assert.equal(out.failed, 0);
  assert.equal(out.results[0].status, 'observed');
  assert.ok(out.results[0].message.includes('到账'));
  assert.equal(counter.complete, 1);
  assert.equal(waited, 2500);
  const st = checkin.loadCheckinState();
  assert.equal(st.accounts.s1.lastStatus, 'observed');
  assert.equal(st.accounts.s1.balance.total, 120);
  const mode = fs.statSync(checkin.CHECKIN_FILE).mode & 0o777;
  assert.equal(mode, 0o600);
  const ov = checkin.checkinOverview({ cfg: cfgMod.loadConfig(), accounts: [acctSpark], now: noon, tzOffsetMin: TZ });
  assert.equal(ov.enabled, true);
  assert.equal(ov.doneTodayCount, 1);
  assert.equal(ov.accounts[0].doneToday, true);
  // 同一天再次执行：跳过，不重复请求
  const again = await checkin.runCheckin({
    cfg: cfgMod.loadConfig(), accounts: [acctSpark], now: noon + 3600_000, tzOffsetMin: TZ,
    fetchImpl: sparkFetch(counter), waitImpl: async () => {}, gapMs: 0,
  });
  assert.equal(again.ran, 0);
  assert.equal(again.skippedToday, 1);
});

test('讯飞星火：无待领奖励 → done；封禁 → banned', async () => {
  cfgMod.saveConfig({ autoCheckinEnabled: true, checkinHour: 0 });
  checkin.resetCheckinState();
  const counter = { balance: 0, complete: 0 };
  const out = await checkin.runCheckin({
    cfg: cfgMod.loadConfig(), accounts: [acctSpark], now: noon, tzOffsetMin: TZ,
    fetchImpl: sparkFetch(counter, []), waitImpl: async () => {}, gapMs: 0,
  });
  assert.equal(out.results[0].status, 'done');
  assert.equal(counter.complete, 0);

  checkin.resetCheckinState();
  const bannedFetch = async (url) => {
    const p = new URL(url).pathname.replace('/xingchen-studio/', '');
    const json = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
    if (p === 'membership/plan-config') return json({ code: 0, data: { dailyLoginEnabled: true } });
    if (p === 'points/balance') return json({ code: 0, data: { totalBalance: 1, sparkTotalBalance: 1 } });
    if (p === 'tenant-app/v2/init-app') return json({ code: 0, data: { banned: true } });
    return json({ code: 0, data: {} });
  };
  const out2 = await checkin.runCheckin({
    cfg: cfgMod.loadConfig(), accounts: [acctSpark], now: noon, tzOffsetMin: TZ,
    fetchImpl: bannedFetch, waitImpl: async () => {}, gapMs: 0,
  });
  assert.equal(out2.results[0].status, 'banned');
  assert.equal(out2.failed, 1);
});

test('豆包：只读探测，710010702 提示手动签到且不发送 landing/checkin 写请求', async () => {
  cfgMod.saveConfig({ autoCheckinEnabled: true, checkinHour: 0 });
  checkin.resetCheckinState();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method });
    return { ok: true, status: 200, text: async () => JSON.stringify({ code: 710010702, msg: '系统错误' }) };
  };
  const out = await checkin.runCheckin({
    cfg: cfgMod.loadConfig(), accounts: [acctDoubao], now: noon, tzOffsetMin: TZ,
    fetchImpl, waitImpl: async () => {}, gapMs: 0,
  });
  assert.equal(out.ran, 1);
  assert.equal(out.results[0].status, 'manual');
  assert.ok(out.results[0].message.includes('手动'));
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.endsWith('/alice/ug/campaign/v3/detail/'));
  assert.ok(!calls.some((c) => c.url.includes('landing/checkin')));

  checkin.resetCheckinState();
  const doneFetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data: { checked_in_today: true } }) });
  const out2 = await checkin.runCheckin({
    cfg: cfgMod.loadConfig(), accounts: [acctDoubao], now: noon, tzOffsetMin: TZ,
    fetchImpl: doneFetch, waitImpl: async () => {}, gapMs: 0,
  });
  assert.equal(out2.results[0].status, 'already');
});

test('频道过滤 / 夜间静默 / 配置清洗', async () => {
  cfgMod.saveConfig({ autoCheckinEnabled: true, checkinHour: 25 });
  assert.equal(cfgMod.loadConfig().checkinHour, 23);
  cfgMod.saveConfig({ autoCheckinEnabled: true, checkinHour: 9 });
  const night = Date.UTC(2026, 11, 23, 18, 30, 0); // 次日 02:30 +08:00
  const outNight = await checkin.runCheckin({ cfg: cfgMod.loadConfig(), accounts: [acctSpark], now: night, tzOffsetMin: TZ });
  assert.equal(outNight.skipped, 'night');
  const outFiltered = await checkin.runCheckin({
    cfg: cfgMod.loadConfig(), accounts: [acctSpark, acctDoubao], now: noon, tzOffsetMin: TZ, channel: 'spark',
    fetchImpl: sparkFetch({ balance: 0, complete: 0 }), waitImpl: async () => {}, gapMs: 0,
  });
  assert.equal(outFiltered.checked, 1);
  assert.equal(outFiltered.results[0].channel, 'spark');
});
