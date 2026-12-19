# 手机版与 dsh-go 适配（MOBILE）

## 1. 定位与边界

- **DSH Go 是社区开发的 Android 客户端**（非官方产品），配套一个 DSH 插件：把只监听 `127.0.0.1` 的 `dsh web` 暴露到局域网，并处理 Host/Origin 栅栏、cookie authority、`crypto.randomUUID` polyfill 等移动端 WebView 兼容问题。
- **本插件自身不负责对外暴露**：始终只监听回环；局域网可达由 dsh-go 完成。本插件不把 dsh-go 写进依赖，桌面/纯浏览器用户无需安装它。
- 移动端适配分两层：
  1. 服务端层：dsh-go 插件（外部）负责局域网暴露与访问控制；
  2. 面板层：本插件的 Web UI 适配手机浏览器与 Android WebView。

## 2. 面板移动端适配清单

| 要求 | 实现 |
|---|---|
| 响应式布局 | `@media (max-width:640px)`：7 个页签改为横向滚动（不折叠成下拉，避免隐藏「防封」等关键页签）；卡片 `dswx-card` 收窄内边距并单列堆叠；指标网格 `dswx-stats` 在窄屏变 2 列；能力矩阵外层 `overflow-x:auto`，表格可横向滚动 |
| 窄屏无横向溢出 | `.dswx-app{max-width:100%;overflow-x:hidden}` + 全局 `box-sizing:border-box`；≤400px 进一步压缩页签与卡片内边距 |
| 触控目标 | `@media (pointer:coarse)`：按钮 `min-height:44px`；select/输入框 `min-height:40px`；复选框 22×22；页签 44px；输入字号 16px 避免 iOS 自动缩放 |
| 禁止依赖 hover | 面板所有操作均为常驻按钮/下拉/复选，不依赖 hover 才出现的行内编辑或更多菜单 |
| 流式兼容 | 服务端 `streamHeartbeatMs=15000` 在 delta 间隔过长时写 SSE `: ping` 注释，降低移动网络 NAT/代理超时断流；流式请求出错会明确输出错误事件/文本，不静默挂起 |
| 剪贴板与文件 | 复制统一走 `copyText`：优先 `navigator.clipboard`，不可用时回退临时 textarea + `execCommand`，仍失败则提示长按手动复制；导入导出使用 textarea/文件选择，不假设 WebView 的 clipboard 权限 |
| `crypto.randomUUID` | 面板代码不依赖该 API；若连接层需要，由 dsh-go 的 polyfill 兜底，本插件不重复注入 |
| 侧边栏入口 | 通过官方 `sidebar.panellist` + `main` 双注册；若 dsh-go 的 WebView 支持 slots，手机端同样可见「DeepSeek V4」图标；不支持时仍可从 设置 →「DeepSeek 网页版 V4」进入 |

## 3. dsh-go 部署步骤

```text
1. 在运行 dsh web 的机器上安装本插件：
   dsh plugin --profile web add dsh-deepseek-web-v4
2. 安装 dsh-go 插件（负责局域网暴露）：
   dsh plugin --profile web add github:xiazhi88/dshgo -w
3. 启动 dsh web，打开「设置 → 局域网访问」，获取地址和二维码。
4. 手机 App 扫码连接，或手机浏览器打开地址。
5. 进入「DeepSeek V4」面板（左栏图标或设置页），完成登录与渠道配置。
6. 在手机浏览器测试一次 auto 模型对话与「总览」页加载。
```

> 端口：本插件 gate 18081 / 引擎 18082 只监听 127.0.0.1；dsh-go 将 dsh web 与回环端口桥接到局域网，本插件不需要也不建议改成 0.0.0.0。

## 4. 安全边界（必须遵守）

- **仅在可信局域网使用**；不要在公共 Wi-Fi、公司开放网络或公网端口映射下开启。
- 启用 dsh-go 的访问密码；不要关闭其 Host/Origin 栅栏或鉴权。
- 手机丢失或更换设备后，在 dsh-go 侧吊销访问并重新生成地址/密码。
- 本插件不会因此改变监听地址；若发现本机 18081/18082 对非回环地址监听，请立即检查是否被其它进程/插件改写。

## 5. 验收标准

- [ ] 手机浏览器（Chrome Android / Safari iOS）打开面板，7 个页签全部可切换，无控制台报错。
- [ ] 375px 宽度下总览指标卡、最近请求流水可读，无横向滚动。
- [ ] 通过 dsh-go 地址访问时，面板 `/state`、`/overview` 返回 200（不因 Host/Origin 栅栏 401）。
- [ ] 流式对话在移动网络下持续输出（心跳保活生效），不出现“卡住但连接仍在”的假死。
- [ ] 「运行 → 日志」可在手机端打开并看到最近日志。

## 6. 已知限制

- dsh-go 是社区项目，其 WebView 对 slots 的支持取决于版本；不支持时侧边栏图标可能不显示，设置页入口始终可用。
- iOS Safari 的 SSE 与后台标签页可能被系统挂起，长时间对话请保持页面在前台。
- 移动端仅做面板适配，不改变模型路由/防封参数；移动网络频繁切换 IP 会增加风控概率，建议小号使用。
