// v4.1 侧边栏双注册测试：直接加载 lib/client.js，用模拟 ctx 断言官方 slot 注册契约
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

// 最小 React mock：组件不会被渲染，只需顶层 factory 解构得到函数
const ReactMock = {
  createElement: (...args) => ({ args }),
  useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
  useEffect: () => {},
  useCallback: (fn) => fn,
};

let loaded = null;
globalThis.window = {
  __ModuleLoader__: {
    load(cfg) { loaded = cfg; },
  },
};

await import('../lib/client.js');

test('客户端模块 id 必须等于包名（DSH 0.3 client-modules 要求）', () => {
  assert.ok(loaded, '应调用 __ModuleLoader__.load');
  assert.equal(loaded.id, pkg.name);
  assert.equal(loaded.id, 'dsh-webai-gateway');
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8');
  assert.ok(!/id:\s*'@irerc\/dsh-deepseek-web'/.test(src), '不应残留旧包名模块 id');
});

test('apply() 通过官方 slot 注册设置行 + 侧边栏入口 + main 面板，且 id/key 同名', () => {
  assert.equal(typeof loaded.factory, 'function');
  const mod = loaded.factory((name) => {
    if (name === 'react') return ReactMock;
    return {};
  });
  assert.equal(typeof mod.apply, 'function');

  const regs = [];
  let effectCleanup = 0;
  const ctx = {
    slots: {
      inject(key, cb) {
        const r = cb();
        return typeof r === 'function' ? r : () => {};
      },
      register(meta, comp) {
        regs.push({ meta, comp });
        return () => {};
      },
    },
    locale: {
      register(ns, loc, dict) {
        assert.ok(ns && loc && dict && typeof dict === 'object');
        return () => {};
      },
      bind() { return (k) => k; },
    },
    effect(fn) { fn(); return () => { effectCleanup++; }; },
    layout: { selectPanel() {} },
  };

  mod.apply(ctx);

  const byName = (n) => regs.filter((r) => r.meta.name === n);
  const settings = byName('settings.section');
  assert.equal(settings.length, 1);
  assert.equal(settings[0].meta.id, 'webai-gateway');

  const sidebar = byName('sidebar.panellist');
  const main = byName('main');
  assert.equal(sidebar.length, 1, '应注册 sidebar.panellist');
  assert.equal(main.length, 1, '应注册 main');
  const panelId = mod.PANEL_ID || sidebar[0].meta.id;
  assert.equal(panelId, 'dsw-v4-panel');
  assert.equal(sidebar[0].meta.id, panelId);
  assert.equal(main[0].meta.key, panelId, 'sidebar.panellist 的 id 与 main 的 key 必须同名');
  assert.equal(typeof sidebar[0].comp, 'function', '图标组件可调用');
  assert.equal(typeof main[0].comp, 'function', '主面板组件可调用');
  assert.equal(typeof sidebar[0].meta.label(), 'string');
  assert.ok(sidebar[0].meta.label().length > 0);

  // 图标组件返回 SVG
  const icon = sidebar[0].comp({ size: 18 });
  assert.equal(icon.args[0], 'svg');

  // 主面板组件：t('panel') 返回原始 key 时不得把 "panel" 直接显示为标题
  const el = main[0].comp({ t: (k) => k });
  const serialized = JSON.stringify(el);
  assert.ok(serialized.includes('网页版 AI 网关'), '标题应回退为 网页版 AI 网关');
  assert.ok(!serialized.includes('"panel"'), '不应把原始 locale key 渲染进标题');
  assert.ok(serialized.includes('返回会话'), '应含关闭返回会话按钮');
});

test('apply() 在缺少 layout/sidebar 槽的旧宿主下不会抛错（降级安全）', () => {
  const mod = loaded.factory((name) => (name === 'react' ? ReactMock : {}));
  const regs = [];
  const ctx = {
    slots: {
      inject(key, cb) { return cb(); },
      register(meta) { regs.push(meta.name); return () => {}; },
    },
    locale: { register() { return () => {}; }, bind() { return (k) => k; } },
    effect(fn) { fn(); },
  };
  assert.doesNotThrow(() => mod.apply(ctx));
  assert.ok(regs.includes('settings.section'));
  // inject 对未知 slot 仍会调用回调；真实宿主由 inject 等待声明，这里只验证不崩溃
});

test('package.json v4.2 发布字段完整（files 含 cordis.patch.yml / 客户端注入 / engines）', () => {
  assert.equal(pkg.version, '4.7.0');
  assert.equal(pkg.main, 'index.js');
  assert.ok(pkg.files.includes('cordis.patch.yml'));
  assert.ok(pkg.files.includes('index.js'));
  assert.ok(pkg.files.includes('docs'));
  assert.ok(pkg.files.includes('scripts'));
  assert.ok(pkg.files.includes('assets'));
  assert.equal(pkg.dsh.plugin, true);
  assert.equal(pkg.dsh.kind, 'server');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  const inj = pkg.dsh.client.inject;
  for (const dep of ['@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-ui-sidebar']) {
    assert.ok(inj.includes(dep), '缺少客户端注入 ' + dep);
  }
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.match(pkg.engines.node, />=\s*22/);
  assert.match(pkg.engines.dsh, />=0\.3\.0-rc\.2/);
});

test('面板 CSS 含移动端响应式与 44px 触控目标', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8');
  assert.match(src, /@media \(max-width:640px\)/);
  assert.match(src, /@media \(pointer:coarse\)/);
  assert.ok(src.includes('min-height:44px'));
  assert.ok(src.includes('dswx-tabs'));
  assert.ok(src.includes('dswx-stats'));
  assert.ok(src.includes('dswx-card'));
  assert.ok(src.includes('input[type="checkbox"]:checked::after'), '勾选框必须有明确的选中对勾');
  assert.ok(src.includes('input[type="checkbox"]:focus-visible'), '勾选框必须有键盘焦点态');
  assert.ok(src.includes('input[type="checkbox"]:disabled'), '勾选框必须有禁用态');
  const modelRowStart = src.indexOf("className: 'dswx-model-row'");
  const modelRow = src.slice(modelRowStart, src.indexOf('...tags.map', modelRowStart));
  assert.ok(modelRow.includes("flexWrap: 'wrap'"), '模型矩阵窄屏必须允许换行');
  assert.ok(!modelRow.includes('minWidth: 250'), '模型 id 不得用固定最小宽度裁切窄屏标签');
  assert.ok(!src.includes('crypto.randomUUID'), '面板不依赖 crypto.randomUUID');
  assert.ok(!src.includes('六渠道'), '面板不得继续宣传 6 个当前可用渠道');
  assert.ok(!src.includes('生图→豆包/元宝/千问/星火'), '路由帮助不得把封禁元宝列为可用生图渠道');
});
