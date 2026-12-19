// 一键验证脚本：L1 静态 / L2 单元 / L3 网关 / L4 DSH 加载
// 用法：node test/verify.mjs        （单元与网关）
//      node test/verify.mjs --full  （额外检查 dsh dump-config，需安装 dsh）
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const full = process.argv.includes('--full');
let pass = 0, fail = 0;
const ok = (m) => { console.log('  ✓ ' + m); pass++; };
const no = (m) => { console.log('  ✗ ' + m); fail++; };

console.log('=== DSH DeepSeek Web V4 · 验证报告 ===\n');

console.log('[L1] 静态检查');
// manifest
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
pkg.name === 'dsh-deepseek-web-v4' ? ok('package.json 名称正确') : no('package.json 名称');
pkg.license === 'GPL-3.0-only' ? ok('许可证 GPL-3.0-only') : no('许可证');
pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch === './cordis.patch.yml' ? ok('dsh.bundle.patch 声明正确') : no('dsh.bundle.patch 缺失或路径错误');
fs.existsSync(path.join(ROOT, 'cordis.patch.yml')) ? ok('cordis.patch.yml 存在') : no('cordis.patch.yml 不存在');
{
  const patchText = fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8');
  const ids = [...patchText.matchAll(/^\s*-\s+id:\s*(\S+)\s*$/gm)].map((m) => m[1]);
  const modelIds = ids.filter((x) => x !== 'deepseek-web-v4' && x !== 'llm-pi-ai' && x !== 'compaction-basic');
  const uniq = new Set(ids);
  ids.length === uniq.size ? ok('cordis.patch.yml 模型 id 全局唯一') : no('cordis.patch.yml 存在重复 id');
  modelIds.length === 31 ? ok('cordis.patch.yml 注册 31 个模型/别名') : no('cordis.patch.yml 模型数=' + modelIds.length + '（期望 31）');
}
// cordis patch 含全部模型
const patch = fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8');
for (const id of ['deepseek-auto', 'deepseek-v4-flash', 'deepseek-v4-pro', 'deepseek-v4-flash-search', 'deepseek-v4-pro-search', 'deepseek-v4-flash-vision-exp', 'deepseek-chat', 'deepseek-reasoner']) {
  patch.includes('id: ' + id) ? ok('cordis.patch.yml 含模型 ' + id) : no('缺少模型 ' + id);
}
// 多渠道模型进 DSH provider
for (const id of ['auto', 'doubao/chat', 'doubao/seedream', 'qwen/max', 'qwen/image', 'kimi/k2', 'kimi/k3', 'yuanbao/t2i', 'yuanbao/vision', 'spark/chat', 'spark/draw', 'spark/vision']) {
  patch.includes('id: ' + id) ? ok('cordis.patch.yml 含渠道模型 ' + id) : no('缺少渠道模型 ' + id);
}
// 双路由开关与防封配置声明存在
const cfgSrc = fs.readFileSync(path.join(ROOT, 'server', 'config.mjs'), 'utf8');
for (const key of ['accountRouter:', 'accountRouterStrategy:', 'routingPreset:', 'strictModel:', 'abPerAccountRpm:', 'hardRateCooldownMs:', 'refreshScheduler:', 'refreshLeadMs:', 'streamHeartbeatMs:', 'dailyProbe:', 'autoRouter:', 'adaptiveBudget:', 'rateCooldownBaseMs:', 'crossRouter:', 'routeJudge:', 'routeJudgeModel:', 'channelsEnabled:', 'channelWeights:', 'doubaoBridgeUrl:', 'yuanbaoBridgeUrl:', 'antibanEngine:', 'abMaxPerMinute:', 'abMaxPerHour:', 'abQuotaWaitMaxMs:']) {
  cfgSrc.includes(key) ? ok('config 含 ' + key) : no('config 缺少 ' + key);
}
const panelSrc = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8');
panelSrc.includes('账号自动路由') && panelSrc.includes('内容自动选模型') ? ok('面板含双路由开关') : no('面板双路由开关缺失');
panelSrc.includes('跨渠道自动路由') && panelSrc.includes('渠道与额度') && panelSrc.includes('判断引擎') ? ok('面板含跨渠道路由与额度') : no('面板跨渠道区缺失');
panelSrc.includes('高级防封引擎') && panelSrc.includes('指纹自洽审计') && panelSrc.includes('三级配额') ? ok('面板含高级防封引擎卡片') : no('面板防封卡片缺失');
// v3.2 总览页：实时指标 / 资源 / 渠道能力矩阵 / 模型目录 / 能力清单
panelSrc.includes('运行总览') && panelSrc.includes('渠道能力矩阵') && panelSrc.includes('最近请求流水') && panelSrc.includes('模型目录') && panelSrc.includes('已具备能力清单') && panelSrc.includes('差异化亮点')
  ? ok('面板含总览页（指标 / 能力矩阵 / 模型目录 / 功能清单）') : no('面板总览页缺失');
panelSrc.includes("api('/overview')") && panelSrc.includes("api('/metrics/reset'") ? ok('面板已接入 /overview 与指标重置') : no('面板总览接口未接入');
// v4.0 面板：严格模型 / 调度预设 / 设备审计 / 六类信号与熔断
panelSrc.includes('严格模型模式') && panelSrc.includes('调度预设') && panelSrc.includes('设备身份独立性') && panelSrc.includes('HALF_OPEN') && panelSrc.includes('风控信号')
  ? ok('面板含 v4.0 严格模式 / 调度预设 / 设备审计 / 熔断三态') : no('面板 v4.0 新增项缺失');
// v4.0 后端协议与机制静态检查
const srvSrc = fs.readFileSync(path.join(ROOT, 'server', 'server.mjs'), 'utf8');
srvSrc.includes("'/v1/responses'") && srvSrc.includes('handleResponses') && srvSrc.includes('STRICT_MODEL') && srvSrc.includes("'X-DSW-Strict-Model'") && srvSrc.includes("'X-DSW-Request-Id'") && srvSrc.includes('createHeartbeat')
  ? ok('引擎含 Responses API / strictModel / 请求 ID / 流式心跳') : no('引擎 v4.0 协议增强缺失');
const abSrc = fs.readFileSync(path.join(ROOT, 'server', 'anti-ban-engine.mjs'), 'utf8');
['classifySignal', 'ban_confirmed', 'auth_expired', 'HALF_OPEN', 'probePending', 'perAccountRpm'].every((k) => abSrc.includes(k))
  ? ok('防封引擎含六类信号 / 熔断三态 / 账号 RPM') : no('防封引擎 v4.0 机制缺失');
// 元宝 QIMEI 签名模块存在
fs.existsSync(path.join(ROOT, 'vendor', 'yuanbao', 'qimei-standalone.cjs')) && fs.existsSync(path.join(ROOT, 'vendor', 'yuanbao', 'qimei-modules.json.gz'))
  ? ok('元宝 QIMEI 签名模块齐全') : no('元宝 QIMEI 模块缺失');
// 所有 JS 语法
for (const f of ['lib/index.js', 'lib/client.js', 'server/server.mjs', 'server/engine-http.mjs', 'server/anthropic-bridge.mjs', 'server/responses-bridge.mjs', 'server/vision-adapter.mjs', 'server/auto-router.mjs', 'server/account-router.mjs', 'server/adaptive-budget.mjs', 'server/accounts.mjs', 'server/request-mode.mjs', 'server/config.mjs', 'server/cross-router.mjs', 'server/multi-gateway.mjs', 'server/anti-ban-engine.mjs', 'server/metrics.mjs', 'server/overview.mjs', 'server/token-refresh.mjs', 'server/daily-probe.mjs', 'server/sse-heartbeat.mjs', 'server/providers/base.mjs', 'server/providers/registry.mjs', 'server/providers/manager.mjs', 'server/providers/kimi.mjs', 'server/providers/qwen.mjs', 'server/providers/spark.mjs', 'server/providers/doubao.mjs', 'server/providers/yuanbao.mjs', 'vendor/keb/anthropic.mjs', 'vendor/keb/tool-parser.mjs']) {
  const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
  r.status === 0 ? ok('语法通过 ' + f) : no('语法失败 ' + f + ': ' + r.stderr.slice(0, 120));
}

console.log('\n[L2+L3] 单元测试 + 协议/网关集成');
const t = spawnSync(process.execPath, ['--test',
  path.join(ROOT, 'test', 'auto-router.test.mjs'),
  path.join(ROOT, 'test', 'protocol.test.mjs'),
  path.join(ROOT, 'test', 'gateway.test.mjs'),
  path.join(ROOT, 'test', 'account-router.test.mjs'),
  path.join(ROOT, 'test', 'adaptive-budget.test.mjs'),
  path.join(ROOT, 'test', 'multi-channel.test.mjs'),
  path.join(ROOT, 'test', 'multi-gateway.test.mjs'),
  path.join(ROOT, 'test', 'anti-ban-engine.test.mjs'),
  path.join(ROOT, 'test', 'overview.test.mjs'),
  path.join(ROOT, 'test', 'v4-upgrade.test.mjs'),
], { encoding: 'utf8', timeout: 120000 });
const m = t.stdout.match(/# pass (\d+)/);
const f2 = t.stdout.match(/# fail (\d+)/);
const passes = m ? Number(m[1]) : 0;
const fails = f2 ? Number(f2[1]) : 0;
pass += passes; fail += fails;
console.log(t.stdout.split('\n').filter((l) => l.startsWith('# tests') || l.startsWith('# pass') || l.startsWith('# fail')).map((l) => '  ' + l).join('\n'));

if (full) {
  console.log('\n[L4] DSH 加载检查');
  const dsh = spawnSync('dsh', ['--profile', 'web', '--dump-config'], { encoding: 'utf8', env: { ...process.env, DSH_HOME: process.env.DSH_VERIFY_HOME || '/tmp/dsh-verify-home' }, timeout: 60000 });
  if (dsh.status !== 0) {
    no('dsh dump-config 执行失败：' + String(dsh.stderr || '').slice(0, 160));
  } else {
    dsh.stdout.includes('deepseek-web-v4') ? ok('插件本体已注册') : no('插件本体未注册');
    dsh.stdout.includes('id: deepseek-auto') ? ok('自动路由模型已进入 provider') : no('自动路由模型缺失');
    dsh.stdout.includes('id: deepseek-v4-pro') ? ok('V4-Pro 已进入 provider') : no('V4-Pro 缺失');
  }
}

console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
process.exit(fail ? 1 : 0);
