#!/usr/bin/env node
/**
 * 升级 / 部署前自检（v4.3）
 * ===========================================================================
 * 用法：
 *   node scripts/preflight.mjs          # 人类可读
 *   node scripts/preflight.mjs --json   # 机器可读（CI / 脚本）
 * 检查项：Node 版本、DSH 可用性、profile 目录、端口占用、状态目录与旧目录迁移、
 *        敏感文件权限、浏览器/内核可用性、配置可读性与版本。
 * 只读检查：不修改文件、不启动引擎、不发起网络请求。
 */
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JSON_OUT = process.argv.includes('--json');
const checks = [];
const add = (name, level, ok, detail, fix = '') => checks.push({ name, level, ok, detail, ...(fix ? { fix } : {}) });

function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

async function main() {
  // 1) Node 版本
  const major = Number(String(process.versions.node).split('.')[0]);
  add('node', 'error', major >= 22, `Node ${process.versions.node}（要求 >= 22）`, '升级 Node 到 22 或更高');

  // 2) 包与 DSH
  let pkg = {};
  try { pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')); } catch {}
  add('package', 'error', Boolean(pkg.name && pkg.version), `包 ${pkg.name || '?'}@${pkg.version || '?'}`);

  let dshVersion = '';
  try { dshVersion = String(execFileSync('dsh', ['--version'], { timeout: 4000, encoding: 'utf8' })).trim(); } catch {}
  add('dsh', 'warn', Boolean(dshVersion), dshVersion ? `dsh ${dshVersion}` : '未找到 dsh 命令（仅安装插件时需要）', '先安装 DeepSeek Harness，或确认 PATH');

  // 3) profile 目录
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const profiles = ['web', 'desktop'];
  for (const p of profiles) {
    const dir = path.join(dshHome, 'profiles', p);
    add(`profile:${p}`, 'info', fs.existsSync(dir), fs.existsSync(dir) ? `已存在 ${dir}` : `未发现 ${dir}（未使用该 profile 可忽略）`);
  }

  // 4) 端口占用
  const base = Number(process.env.DSH_WEBAI_GATEWAY_PORT || process.env.DEEPSEEK_BRIDGE_PORT || 18081);
  for (const port of [base, base + 1, Number(process.env.DSH_WEBAI_GATEWAY_LOGIN_PORT || 18090)]) {
    const free = await portFree(port);
    add(`port:${port}`, free ? 'info' : 'warn', free, free ? '空闲' : `已被占用（本插件或其他进程可能正在运行）`, '如非本插件占用，改端口或停止占用进程');
  }

  // 5) 状态目录与旧目录
  const stateDir = process.env.DSH_WEBAI_GATEWAY_STATE || process.env.DSH_DEEPSEEK_WEB_STATE || path.join(dshHome, 'storages', 'dsh-webai-gateway');
  const oldDir = path.join(dshHome, 'storages', 'dsh-deepseek-web');
  add('state-dir', 'info', true, fs.existsSync(stateDir) ? `状态目录：${stateDir}` : `尚未创建（首次启动会自动创建）：${stateDir}`);
  if (fs.existsSync(oldDir) && !fs.existsSync(stateDir)) {
    add('legacy-state', 'warn', false, `发现旧状态目录 ${oldDir}，首次启动 v4.2+ 会自动迁移`, '备份后启动一次插件完成迁移');
  } else if (fs.existsSync(oldDir)) {
    add('legacy-state', 'info', true, `检测到旧目录 ${oldDir}（数据已迁移，可备份后手动清理）`);
  }

  // 6) 敏感文件权限
  const sensitive = ['accounts.json', 'config.json', 'credentials.key', 'cookie-meta.json'];
  let permIssues = 0;
  for (const f of sensitive) {
    const full = path.join(stateDir, f);
    if (!fs.existsSync(full)) continue;
    try {
      const mode = fs.statSync(full).mode & 0o777;
      const ok = (mode & 0o077) === 0;
      if (!ok) permIssues++;
      add(`perm:${f}`, ok ? 'info' : 'warn', ok, ok ? `0${mode.toString(8)}` : `权限过宽 0${mode.toString(8)}，建议 600`, `chmod 600 "${full}"`);
    } catch {}
  }
  if (permIssues === 0) add('perm', 'info', true, '敏感文件权限检查通过（或文件尚未创建）');

  // 7) 浏览器可用性（只探测，不启动）
  try {
    const { browserAvailability } = await import('../server/browser-transport.mjs');
    const b = await browserAvailability();
    add('browser', b.ok ? 'info' : 'warn', !!b.ok, b.ok ? `浏览器：${b.path || 'auto'}` : `未检测到可用 Chromium（${b.reason || '未知'}）；auto 会降级 native/node`, '在面板运行页下载内置内核或安装 Chrome');
  } catch (e) {
    add('browser', 'warn', false, '浏览器探测失败：' + String(e.message || e));
  }

  // 8) 配置可读
  try {
    const cfgFile = path.join(stateDir, 'config.json');
    if (fs.existsSync(cfgFile)) {
      const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      add('config', 'info', true, `config.json 可读（transport=${cfg.transport || 'auto'}, maxConcurrency=${cfg.maxConcurrency || 4}）`);
    } else {
      add('config', 'info', true, 'config.json 尚未创建（将使用默认值）');
    }
  } catch (e) {
    add('config', 'error', false, 'config.json 解析失败：' + String(e.message || e), '恢复备份或删除损坏的 config.json（账号数据在 accounts.json）');
  }

  const failed = checks.filter((c) => !c.ok && c.level === 'error');
  const warns = checks.filter((c) => !c.ok && c.level === 'warn');
  const result = { ok: failed.length === 0, summary: failed.length ? '存在阻塞问题' : warns.length ? '可继续，但有警告' : '全部通过', checks };

  if (JSON_OUT) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log('\nDSH 网页版 AI 网关 · 升级/部署前自检\n');
    for (const c of checks) {
      const mark = c.ok ? '✓' : c.level === 'error' ? '✗' : '!';
      console.log(`${mark} ${c.name.padEnd(16)} ${c.detail}${!c.ok && c.fix ? '\n    → ' + c.fix : ''}`);
    }
    console.log(`\n结果：${result.summary}（错误 ${failed.length}，警告 ${warns.length}）\n`);
  }
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error('preflight 异常：' + String(e.stack || e));
  process.exit(2);
});
