# 面板设计系统（v4.2.1）

插件页运行在 DSH 宿主 WebView 中，**无构建链、无外部 CSS/组件库依赖**，只由宿主提供 `react`。因此本项目不直接引入 npm 组件包，而是调研主流组件库与设计系统，提炼其经过验证的 **Design Token 与组件模式**，用内联样式 + 一段注入式 CSS（`UI_CSS`）实现一套自包含、深浅色自适应、移动端友好的视觉体系。

## 1. 调研来源

| 库 / 规范 | 借鉴点 |
|---|---|
| [Ant Design 5/6](https://ant.design/components/overview-cn) | Seed/Map Token 分层、`Segmented` 分段控制器、`Statistic` 统计数值、`Card` 卡片、`Tag/Badge` 状态徽章、`Grid` 响应式栅格、`Progress`、`Empty`、`Switch`；`controlHeight` / `borderRadius` / `boxShadowTertiary` / `motionDurationMid` 的数值阶梯 |
| [shadcn/ui](https://ui.shadcn.com/) + Tailwind CSS | 语义化 CSS 变量（surface / foreground / muted / border / primary）、「源码归自己所有」的组件组织、克制的描边与阴影、紧凑圆角 |
| [Radix UI](https://www.radix-ui.com/) | 可访问性优先：焦点环 `:focus-visible`、键盘可达、`aria-label` / `title` 提示、弹层 Escape 关闭 |
| [Mantine 7](https://mantine.dev/) | 深色层级表面（layer-1/3）、`SegmentedControl`、`Badge` 色调系统、卡片分节与数据密集型仪表盘布局 |
| [Material Design 3](https://m3.material.io/) | 高程（elevation）三层阴影、圆角阶梯、状态色调（success / warning / danger） |
| Arco Design / TDesign | 中文企业级信息密度、表单标签对齐、表格横向滚动与窄屏降级 |
| GitHub Primer | 状态徽章、危险操作二次确认与清晰的描述文案 |

## 2. 设计 Token

所有颜色优先回退到 DSH 宿主变量（`--dsw-alias-*`），宿主未定义时使用内置语义色，保证在桌面端、Android WebView、浅色/深色模式下都可读：

- **表面**：`--dswx-surface`（卡片底）、`--dswx-surface-raised`（浮层）、`--dswx-track`（分段轨道）
- **描边**：`--dswx-border` / `--dswx-border-strong`
- **文字**：`--dswx-text`（主）、`--dswx-muted`（辅助）
- **强调与状态**：`--dswx-accent`（#6aa2ff）、`--dswx-success`（#3ddc97）、`--dswx-warning`（#ffb056）、`--dswx-danger`（#ff6470）
- **圆角**：`sm=8px` / `md=12px` / `lg=16px` / `pill=999px`
- **阴影**：`sm=0 1px 2px`、`md=0 8px 24px -18px`、`lg=0 18px 50px`（弹层）
- **间距**：4px 网格（4 / 8 / 12 / 16 / 20）
- **动效**：`160ms ease`，仅对 transform / opacity / border-color / box-shadow 过渡，尊重 `prefers-reduced-motion`

## 3. 组件清单（`S` 与 `UI_CSS`）

| 组件 | 形态 | 说明 |
|---|---|---|
| Hero | `S.hero` | 顶部品牌条：图标 + 名称 + 版本 + 引擎状态 + 快捷入口，轻渐变描边 |
| Segmented Tabs | `.dswx-tabs` / `.dswx-tab` | 粘性分段导航，激活态抬升 + 渐变高亮条，窄屏横向滚动且隐藏滚动条 |
| Card | `S.card` / `.dswx-card` | 顶部高光渐变 + 细描边 + 分层阴影；悬停微抬升 |
| Badge | `S.badge(tone)` | `ok` / `warn` / `danger` / `info` / `neutral` 五态胶囊 |
| Stat | `S.statBox` / `S.statNum` | 等宽数字（`tabular-nums`），自适应 2~4 列网格 |
| Button | `S.button` + `S.primary` / `S.danger` | 主按钮渐变、次按钮描边、危险按钮柔和红；44px 触控目标 |
| Switch | `S.switchTrack` / `S.switchThumb` | 现代滑动开关，与原生 checkbox 语义等价（保留 checkbox 便于测试与无障碍） |
| Field | `S.input` / `S.select` / `S.textarea` | 统一高度、聚焦环、自绘下拉箭头 |
| Progress | `S.progressTrack` / `S.progressFill` | 水位条，采用语义色 |
| Empty | `S.empty` | 空状态虚线框 + 说明 |
| Toast | `notice` 浮层 | 固定在视口底部，带关闭按钮与自动淡入 |

## 4. 响应式与性能

- `@media (max-width:640px)`：卡片内边距收窄、页签横滚、统计卡 2 列、输入框 16px 防 iOS 缩放、表格横滚；
- `@media (max-width:400px)`：极窄屏压缩留白；
- `@media (pointer:coarse)`：按钮最小 44px、checkbox 22px；
- `@media (prefers-reduced-motion:reduce)`：关闭过渡动画；
- 全部样式内联或一次性 `<style>` 注入，不请求外部 CDN，离线可用、无 CSP 冲突。

## 5. 与旧样式的兼容

`S` 对象的原有键名全部保留，新增 token/组件以增量方式加入；现有 4700 行渲染逻辑无需大规模重写即可获得统一的卡片、徽章、按钮、统计与焦点视觉升级。
