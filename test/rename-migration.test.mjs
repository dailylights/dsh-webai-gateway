// v4.2 项目更名与兼容迁移测试：包/标识/路由/状态目录/环境变量/旧数据迁移
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_URL = pathToFileURL(path.join(ROOT, 'server', 'config.mjs')).href;

function withHome(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-webai-rename-'));
  try { return fn(dir); } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
}

/** 在隔离 DSH_HOME 下启动子进程加载 config.mjs，避免模块级 STATE_DIR 缓存 */
function runConfig(home, extraEnv = {}, body = '') {
  const env = { ...process.env, DSH_HOME: home };
  for (const k of ['DSH_WEBAI_GATEWAY_STATE', 'DSH_DEEPSEEK_WEB_STATE', 'DSH_WEBAI_GATEWAY_PORT', 'DEEPSEEK_BRIDGE_PORT']) delete env[k];
  Object.assign(env, extraEnv);
  const code = `
    const m = await import(${JSON.stringify(CONFIG_URL)});
    m.ensureStateDir();
    const cfg = m.loadConfig();
    ${body}
    console.log(JSON.stringify({ stateDir: m.STATE_DIR, configFile: m.CONFIG_FILE, port: cfg.port, dailyMsgs: cfg.dailyMsgs }));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, '子进程加载 config.mjs 失败：' + r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

test('包名 / 命令 / 客户端模块 id / provider id / 显示名已统一为新品牌', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'dsh-webai-gateway');
  assert.equal(pkg.version, '4.7.0');
  assert.ok(pkg.bin && pkg.bin['dsh-webai-gateway'] === 'bin/cli.mjs');
  assert.ok(pkg.repository.url.includes('dsh-webai-gateway'));

  const client = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8');
  assert.ok(client.includes("id: 'dsh-webai-gateway'"));
  assert.ok(client.includes("const BASE = '/dsh-webai-gateway'"));
  assert.ok(client.includes("label: () => '网页版 AI 网关'"));
  assert.ok(client.includes("label: () => translate('panelShort', 'AI 网关')"));
  assert.ok(!client.includes("'DeepSeek 网页版 V4'"));

  const cordis = fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8');
  assert.ok(cordis.includes("name: 'dsh-webai-gateway'"));
  assert.ok(cordis.includes('- id: webai-gateway'));
  assert.ok(cordis.includes('provider: webai-gateway'));
  assert.ok(cordis.includes("name: '@deepseek-ai/dsh-llm-pi-ai/provider'"));
  assert.ok(cordis.includes('displayName: 网页版 AI 网关（五渠道）'));
  assert.ok(cordis.includes('authorization: Bearer dsh-webai-gateway'));
  assert.ok(cordis.includes('apiKeyEnv: WEBAI_GATEWAY_API_KEY'));
});

test('首次启动：旧状态目录 storages/dsh-deepseek-web 自动迁移到 dsh-webai-gateway', () => {
  withHome((home) => {
    const oldDir = path.join(home, 'storages', 'dsh-deepseek-web');
    fs.mkdirSync(oldDir, { recursive: true });
    fs.writeFileSync(path.join(oldDir, 'config.json'), JSON.stringify({ dailyMsgs: 123 }));
    fs.writeFileSync(path.join(oldDir, 'accounts.json'), JSON.stringify({ accounts: [{ id: 'acc-1' }] }));
    fs.mkdirSync(path.join(oldDir, 'ledger'), { recursive: true });
    fs.writeFileSync(path.join(oldDir, 'ledger', '2026-12.jsonl'), '{"k":1}\n');

    const out = runConfig(home);
    const newDir = path.join(home, 'storages', 'dsh-webai-gateway');
    assert.equal(out.stateDir, newDir);
    assert.equal(out.port, 18081);
    assert.equal(out.dailyMsgs, 123, '旧配置值应迁移并生效');
    assert.ok(JSON.parse(fs.readFileSync(path.join(newDir, 'config.json'), 'utf8')).dailyMsgs === 123);
    assert.equal(fs.readFileSync(path.join(newDir, 'accounts.json'), 'utf8'), JSON.stringify({ accounts: [{ id: 'acc-1' }] }));
    assert.equal(fs.readFileSync(path.join(newDir, 'ledger', '2026-12.jsonl'), 'utf8'), '{"k":1}\n');
    // 旧目录保留（只复制不删除），新目录权限 0700
    assert.ok(fs.existsSync(path.join(oldDir, 'config.json')));
    if (process.platform !== 'win32') assert.equal(fs.statSync(newDir).mode & 0o777, 0o700);
  });
});

test('新状态目录已有数据时不覆盖（迁移只做一次且不破坏现有账号）', () => {
  withHome((home) => {
    const oldDir = path.join(home, 'storages', 'dsh-deepseek-web');
    const newDir = path.join(home, 'storages', 'dsh-webai-gateway');
    fs.mkdirSync(oldDir, { recursive: true });
    fs.mkdirSync(newDir, { recursive: true });
    fs.writeFileSync(path.join(oldDir, 'accounts.json'), '{"accounts":[{"id":"old"}]}');
    fs.writeFileSync(path.join(oldDir, 'old-only.json'), '{}');
    fs.writeFileSync(path.join(newDir, 'accounts.json'), '{"accounts":[{"id":"new"}]}');

    runConfig(home);
    assert.equal(fs.readFileSync(path.join(newDir, 'accounts.json'), 'utf8'), '{"accounts":[{"id":"new"}]}');
    assert.ok(!fs.existsSync(path.join(newDir, 'old-only.json')), '新目录非空时应整体跳过迁移');
  });
});

test('环境变量兼容：旧变量作为回退，新变量优先', () => {
  withHome((home) => {
    const legacyState = path.join(home, 'legacy-state');
    const newState = path.join(home, 'new-state');
    const legacy = runConfig(home, {
      DSH_DEEPSEEK_WEB_STATE: legacyState,
      DEEPSEEK_BRIDGE_PORT: '19001',
    });
    assert.equal(legacy.stateDir, legacyState);
    assert.equal(legacy.port, 19001);

    const preferred = runConfig(home, {
      DSH_WEBAI_GATEWAY_STATE: newState,
      DSH_DEEPSEEK_WEB_STATE: legacyState,
      DSH_WEBAI_GATEWAY_PORT: '19002',
      DEEPSEEK_BRIDGE_PORT: '19001',
    });
    assert.equal(preferred.stateDir, newState);
    assert.equal(preferred.port, 19002);
  });
});
