// 社区规范与一致性测试：DSH 插件市场元数据 / 包元数据 / 文档一致性 / 同源门禁
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('package.json 符合 DSH 插件生态元数据约定', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, 'dsh-webai-gateway');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.license, 'SEE LICENSE IN LICENSE');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.repository.url, 'git+https://github.com/dailylights/dsh-webai-gateway.git');
  assert.ok(pkg.homepage.includes('github.com/dailylights/dsh-webai-gateway'));
  assert.ok(pkg.bugs.url.includes('/issues'));
  for (const kw of ['dsh', 'dsh-plugin', 'deepseek-harness', 'cordis', 'llm-gateway', 'openai-compatible', 'anthropic']) {
    assert.ok(pkg.keywords.includes(kw), '缺少关键词 ' + kw);
  }
  for (const f of ['AGENTS.md', 'CODE_OF_CONDUCT.md', 'README.en.md', 'locale', 'icon.svg', 'screenshots.json']) {
    assert.ok(pkg.files.includes(f), '发布包 files 缺少 ' + f);
  }
});

test('locale 市场元数据完整且多语言一致', () => {
  const zh = JSON.parse(read('locale/zh.json'));
  const en = JSON.parse(read('locale/en.json'));
  for (const loc of [zh, en]) {
    assert.ok(loc.meta && loc.meta.title && loc.meta.description && loc.meta.detail);
    assert.ok(fs.existsSync(path.join(ROOT, loc.meta.detail)), 'detail 文档不存在：' + loc.meta.detail);
  }
  assert.equal(zh.meta.detail, 'README.md');
  assert.equal(en.meta.detail, 'README.en.md');
});

test('插件图标与截图清单有效', () => {
  const svg = read('icon.svg');
  assert.match(svg, /^<svg[\s>]/);
  assert.match(svg, /viewBox="0 0 128 128"/);
  const shots = JSON.parse(read('screenshots.json'));
  assert.ok(Array.isArray(shots) && shots.length >= 3);
  for (const s of shots) {
    assert.ok(fs.existsSync(path.join(ROOT, s)), '截图不存在：' + s);
  }
});

test('双仓库地址一致：主仓库 GitHub、镜像 Gitee', () => {
  const client = read('lib/client.js');
  const gate = read('lib/index.js');
  const updater = read('server/update-check.mjs');
  const readme = read('README.md');
  assert.ok(client.includes('https://github.com/dailylights/dsh-webai-gateway'));
  assert.ok(client.includes('https://gitee.com/dailylights/dsh-webai-gateway'));
  assert.ok(updater.includes("const REPO_URL = 'https://github.com/'"));
  assert.ok(updater.includes("const GITEE_REPO_URL = 'https://gitee.com/'"));
  assert.ok(gate.includes("from '../server/update-check.mjs'"));
  assert.ok(readme.includes('https://github.com/dailylights/dsh-webai-gateway'));
  assert.ok(readme.includes('https://gitee.com/dailylights/dsh-webai-gateway'));
});

test('面板 Origin 守卫与 CORS 收窄', () => {
  const gate = read('lib/index.js');
  const guard = gate.slice(gate.indexOf('const isLoopbackOrigin'), gate.indexOf('if (req.method === \'OPTIONS\')'));
  assert.ok(guard.includes('127\\.0\\.0\\.1|localhost|\\[::1\\]'));
  assert.ok(guard.includes('forbidden origin'));
  assert.ok(guard.includes("sub === '/login/token'"));
  const cors = gate.slice(gate.indexOf('const corsFor'), gate.indexOf('const route ='));
  assert.ok(cors.includes("if (sub === '/login/token' && allowed.includes(origin))"));
  assert.equal((cors.match(/allowed\.includes\(origin\)/g) || []).length, 1, 'CORS 白名单只允许作用在单一端点');
});

test('文档与面板文案一致，且不含本机绝对路径', () => {
  const client = read('lib/client.js');
  assert.ok(client.includes("label: '模型·路由'"), '页签文案应统一为 模型·路由');
  assert.ok(!client.includes("label: '模型/路由'"));
  for (const f of ['README.md', 'README.en.md', 'AGENTS.md', 'CHANGELOG.md', ...fs.readdirSync(path.join(ROOT, 'docs')).filter((x) => x.endsWith('.md')).map((x) => 'docs/' + x)]) {
    assert.ok(!read(f).includes('/workspace/dsh-webai-gateway'), f + ' 含硬编码本机路径');
  }
});
