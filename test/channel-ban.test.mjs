// v4.6.0 测试：元宝渠道全方位封禁（封禁表 / 模型目录 / 配置归一化 / provider 兜底 / 签到与续期跳过）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsv4-ban-'));
process.env.DSH_WEBAI_GATEWAY_STATE = TMP;

const ban = await import('../server/channel-ban.mjs');
const registry = await import('../server/providers/registry.mjs');
const cfgMod = await import('../server/config.mjs');
const manager = await import('../server/providers/manager.mjs');
const checkin = await import('../server/checkin.mjs');
const refresh = await import('../server/token-refresh.mjs');

test('封禁表：元宝被封禁，其余渠道正常', () => {
  assert.equal(ban.isChannelBanned('yuanbao'), true);
  assert.equal(ban.isChannelBanned('kimi'), false);
  assert.equal(ban.channelBan('yuanbao').since, '4.6.0');
  assert.ok(ban.channelBan('yuanbao').reason.length > 0);
  assert.equal(ban.channelBan('kimi'), null);
  assert.match(ban.bannedChannelMessage('yuanbao'), /封禁/);
  assert.equal(ban.bannedChannelMessage('kimi'), '');
});

test('封禁后有效启用状态恒为 false（即使配置写 true）', () => {
  const cfg = { channelsEnabled: { yuanbao: true, kimi: true } };
  assert.equal(ban.channelEffectivelyEnabled(cfg, 'yuanbao'), false);
  assert.equal(ban.channelEffectivelyEnabled(cfg, 'kimi'), true);
  assert.equal(ban.channelEffectivelyEnabled({ channelsEnabled: { kimi: false } }, 'kimi'), false);
});

test('模型目录：allModels 不再暴露元宝模型，其余渠道保留', () => {
  const models = registry.allModels();
  assert.ok(!models.some((m) => m.channel === 'yuanbao'));
  assert.ok(!models.some((m) => String(m.id).startsWith('yuanbao/')));
  assert.ok(models.some((m) => m.id === 'doubao/seedream'));
  assert.ok(models.some((m) => m.id === 'auto'));
  // findModel 仍能解析元宝模型 id（供显式请求返回 403 封禁错误时使用）
  assert.equal(registry.findModel('yuanbao/hy4').channel, 'yuanbao');
  assert.equal(registry.channelOf('yuanbao/hy4'), 'yuanbao');
});

test('channelSummaries：元宝标记 banned + enabled=false + 封禁原因', () => {
  const sums = registry.channelSummaries({ channelsEnabled: { yuanbao: true } });
  const yb = sums.find((c) => c.id === 'yuanbao');
  assert.equal(yb.banned, true);
  assert.equal(yb.enabled, false);
  assert.equal(yb.banSince, '4.6.0');
  assert.ok(yb.banReason.length > 0);
  const km = sums.find((c) => c.id === 'kimi');
  assert.equal(km.banned, false);
  assert.equal(km.enabled, true);
});

test('配置归一化：saveConfig/loadConfig 强制元宝关闭', () => {
  const saved = cfgMod.saveConfig({
    channelsEnabled: { deepseek: true, doubao: true, qwen: true, kimi: true, yuanbao: true, spark: true },
  });
  assert.equal(saved.channelsEnabled.yuanbao, false);
  assert.equal(saved.channelsEnabled.kimi, true);
  const disk = JSON.parse(fs.readFileSync(cfgMod.CONFIG_FILE, 'utf8'));
  assert.equal(disk.channelsEnabled.yuanbao, false);
  // 即使绕过 saveConfig 直接写盘 true，loadConfig 也必须强制 false
  disk.channelsEnabled.yuanbao = true;
  fs.writeFileSync(cfgMod.CONFIG_FILE, JSON.stringify(disk, null, 2));
  const loaded = cfgMod.loadConfig();
  assert.equal(loaded.channelsEnabled.yuanbao, false);
});

test('provider 兜底：routeChat / routeImageGen / routeImageEdit 对封禁渠道抛 403 CHANNEL_BANNED', async () => {
  const cases = [
    () => manager.routeChat({ channel: 'yuanbao', model: 'yuanbao/hy4', messages: [] }),
    () => manager.routeImageGen({ channel: 'yuanbao', model: 'yuanbao/t2i', prompt: '画一只猫' }),
    () => manager.routeImageEdit({ channel: 'yuanbao', model: 'yuanbao/i2i', prompt: '改图', image: 'data:image/png;base64,AA' }),
  ];
  for (const make of cases) {
    let err = null;
    try { for await (const _ of make()) { /* unreachable */ } } catch (e) { err = e; }
    assert.ok(err, '应当抛错');
    assert.equal(err.status, 403);
    assert.equal(err.code, 'CHANNEL_BANNED');
    assert.match(err.message, /封禁/);
  }
});

test('token 续期：封禁渠道账号不参与调度', () => {
  const list = [
    { id: 'y1', channel: 'yuanbao', token: 't', tokenExpiresAt: Date.now() + 1000 },
    { id: 'q1', channel: 'qwen', token: 't', tokenExpiresAt: Date.now() + 1000 },
  ];
  const due = refresh.selectRefreshable(list, { cfg: { refreshLeadMs: 60000 }, now: Date.now() });
  assert.equal(due.some((a) => a.channel === 'yuanbao'), false);
  assert.equal(due.some((a) => a.channel === 'qwen'), true);
});

test('签到：封禁渠道账号被跳过且标记 banned', async () => {
  const accounts = [
    { id: 'y1', label: '元宝号', channel: 'yuanbao', token: 'tok-12345678' },
    { id: 's1', label: '星火号', channel: 'spark', token: 'sso-12345678' },
  ];
  const cfg = { ...cfgMod.loadConfig(), autoCheckinEnabled: true, checkinGapMs: 0 };
  const now = Date.UTC(2026, 11, 23, 4, 0, 0); // 12:00 +08:00
  const r = await checkin.runCheckin({
    cfg, accounts, now, tzOffsetMin: 480, channel: 'yuanbao',
    fetchImpl: async () => { throw new Error('不应发请求'); },
  });
  assert.equal(r.checked, 0);
  const view = checkin.checkinOverview({ cfg, accounts, now, tzOffsetMin: 480 });
  const yv = (view.accounts || []).find((a) => a.id === 'y1');
  assert.equal(yv.banned, true);
  assert.equal(yv.supported, false);
});
