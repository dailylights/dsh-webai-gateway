# 登录态生命周期与自动续期

> 目标：尽量不让用户反复登录。本文记录各渠道网页端登录态的续期能力（2026-12 核实）、本项目的自动续期实现，以及无法自动续期时的缓解方案。

## 1. 能力矩阵

| 渠道 | 认证形态 | 静默续期 | 自动重登 | 估计寿命 | 说明 |
|---|---|---|---|---|---|
| DeepSeek | `userToken`（localStorage） | — | ✅ 保存邮箱+密码 | 约 30 天 | 失效后用 `device_id` 自动密码登录；新设备首次可能要邮箱验证码，通过一次后被信任 |
| 通义千问 | `access_token` + refresh cookie | ✅ `/api/v2/auths/refresh` | — | access_token 约 1 小时 | 过期前 `refreshLeadMs`（默认 10 分钟）自动刷新；依赖 refresh cookie 未失效 |
| Kimi | `kimi-auth` / `refresh_token` | ✅ `/api/auth/token/refresh` | — | access_token 约 10 分钟 | 用 `refresh_token` 换新 access_token + 新 refresh_token；access_token 寿命短，调度器按 `refreshIntervalMs`（默认 8 分钟）周期保活 |
| 豆包 | `sessionid` Cookie | — | — | 约 30 天（`sid_guard`） | 平台无公开 refresh 接口；只能到期前提醒并提前更新 |
| 腾讯元宝（已封禁） | 登录 Cookie / token | — | — | 当前不调度 | v4.6.0 起渠道封禁；保留历史账号数据，但不续期、不调用 |
| 讯飞星火 | 登录 Cookie | — | — | 数天~数周 | 无公开静默续期接口 |

> 结论：**只有千问与 Kimi 支持真正意义上的静默续期**；DeepSeek 支持「保存密码自动重登」；豆包/星火只能靠到期预警与手动更新，任何声称能自动刷新它们的脚本都只是定期撞接口，容易触发风控。元宝自 v4.6.0 起封禁，不参与续期或调用。

## 2. 自动续期调度

实现在 `server/token-refresh.mjs`，由引擎进程启动（`unref` 定时器）：

- 检查间隔 `refreshCheckMs`（默认 60 秒），可关闭 `refreshScheduler: false`；
- 夜间静默：本地 01:00–07:00 不续期（避免「凌晨自动刷新」的机器节律）；
- 提前量：`refreshLeadMs`（默认 10 分钟）；
- Kimi：账号需填写 `refreshToken`（面板「添加账号」的 refresh_token 字段或导入账号 JSON），调度器按 `refreshIntervalMs` 周期续期；
- 失败处理：不删除账号，标记 `authExpired` 并记录 `lastRefreshError`，交给自动重登或用户手动处理；
- 面板「运行 → 登录态与自动续期」展示每个账号的到期状态（正常 / 即将到期 / 已过期 / 未知）、建议动作与一键续期。

## 3. 到期预警

`server/auth-lifecycle.mjs` 按以下顺序估算到期时间：

1. `tokenExpiresAt`（续期接口返回）；
2. Cookie 元信息（登录代理记录过 Set-Cookie 的 Max-Age/Expires）；
3. 无明确时间时，用登录时间 + 经验寿命给出保守估计，并标注来源 `estimate`（状态仍为未知/提醒，不制造假精确）。

剩余 ≤ 3 天标记「即将到期」，可在面板点击续期（能续的渠道）或看到手动更新提示（不能续的渠道）。

## 4. 手动更新登录态

- **豆包**：在浏览器登录 doubao.com → 复制 Cookie 中的 `sessionid` → 面板「添加账号」粘贴；
- **星火**：重新登录后导出 Cookie/token 更新账号；**元宝**已封禁，当前只能保留或删除历史账号，不能新增或恢复调用；
- **Kimi**：除 `kimi-auth` 外，可在 Local Storage 找到 `refresh_token` 一并填入，之后即可自动续期；
- **DeepSeek**：在账号行点「改密码」保存完整邮箱+密码，失效后自动重登；若设备风控拦截，用「浏览器登录」完成一次即可。

## 5. 减少反复登录的实践

1. 尽量为千问 / Kimi 配置 refresh 能力，其余渠道提前 3 天处理预警；
2. 不要频繁退出登录或清理浏览器数据（会删掉 refresh cookie）；
3. 同一个账号固定使用同一设备身份（插件已按账号隔离 `device_id`）；
4. 不要把 `credentials.key` 与 `accounts.json` 分开拷走（密码无法解密）；状态目录权限保持 700/600；
5. 面板「服务条款与凭据安全」可一键收紧权限，并查看当前凭据存储探测结果。
