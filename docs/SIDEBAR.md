# 侧边栏入口：实现与验证（SIDEBAR）

## 1. 为什么是“双注册”

DSH 左栏「插件」组的常驻入口由两个独立注册组成，缺一不可：

1. **`sidebar.panellist`**（root list slot）：注册左栏图标按钮（`id`、`order`、`label`、图标组件）。
2. **`main`**（root keyed slot）：注册点击后打开的整页面板，**`key` 必须与 `sidebar.panellist` 的 `id` 完全一致**（本插件均为 `dsw-v4-panel`）。

只注册 `settings.section` 只产生设置页入口；只注册其中一个会在 `layout.selectPanel(id)` 时抛错或图标无响应。

## 2. 实现位置

- `lib/client.js` 的 `apply(ctx)`（**在桌面门之前、无桌面端 return 分支**）：
  - 保留 `settings.section` 注册（设置页「DeepSeek 网页版」）；
  - `ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name, id: 'dsw-v4-panel', order: 45, label }, DeepSeekV4Icon))`
  - `ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'dsw-v4-panel', locale: 'dswV4', label }, DeepSeekV4Panel))`
  - 组件 `DeepSeekV4Panel` 自带标题栏与滚动区；关闭按钮调用 `ctx.layout.selectPanel(null)` 返回会话；卸载时若当前激活面板是本插件才退出。
- 本地化命名空间使用自有 `dswV4`（`ctx.locale.register('dswV4','zh'|'en',...)`），不是包名，不会出现原始 key；未注册成功时回退中文字面量。
- 客户端模块 id 已修正为包名 `dsh-deepseek-web-v4`（DSH 0.3 的 client-modules 要求加载脚本通过 `__ModuleLoader__.load` 注册与包名一致的模块 id）。
- 图标组件仅返回内联 SVG（`size` 跟随侧边栏），不导入其它插件内部组件，不依赖未公开内部 API。

> 移动端/窄屏：侧边栏打开的是整页面板，7 个页签保持横向滚动，不折叠为下拉；详情见 [MOBILE.md](MOBILE.md)。

## 3. 验证步骤

```text
1. 安装插件后完全重启 DSH（或 Ctrl+R 重载渲染进程）。
2. 左栏「插件」组出现「DeepSeek V4」图标（与 Plugins / 定时任务并列）。
3. 点击图标，主区域打开整页面板：顶部标题「DeepSeek V4」、返回会话按钮、7 个页签（总览/账号/登录/用量/模型·路由/防封/运行）。
4. 页签逐个切换，/state 或 /overview 能拉到数据（总览指标卡有内容，不是空白）。
5. 点击右上角「✕ 返回会话」，面板关闭并回到原会话；再次点击左栏图标可重新打开。
6. 设置 →「DeepSeek 网页版 V4」入口仍可用，内容与侧边栏整页面板一致。
7. 通过 dsh-go 手机访问时，若 WebView 支持 slots，左栏同样可见；否则用设置页入口。
```

自动化静态检查（`test/verify.mjs`）：确认 `lib/client.js` 含 `sidebar.panellist`、`name: 'main'`、同一 `PANEL_ID`、`selectPanel(null)`，且客户端模块 id 等于包名 `dsh-deepseek-web-v4`、`package.json` 的 `dsh.client.inject` 声明了 locale / ui-slots / ui-sidebar / ui-settings。
