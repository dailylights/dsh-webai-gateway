# 每日签到与余额领取（可选）

v4.4 新增的**默认关闭**功能：开启后可以每天定时处理支持渠道的签到/每日奖励，并在面板查看余额与结果。设计原则是「可开可不开、先读后写、每日一次、不重试写请求」。

## 1. 调研结论（2026-12）

| 渠道 | 是否有签到/余额领取 | 入口与协议 | 本插件支持 |
|---|---|---|---|
| 讯飞星火（星辰 AStudio） | ✅ 每日登录奖励 + 积分余额 | `agent.xfyun.cn/xingchen-studio/`：`membership/plan-config`、`points/balance`、`tenant-app/v2/init-app`、`client-popups/pending`、`client-popups/complete`，用讯飞 SSO Cookie | **支持**：先读余额 → 初始化账号 → 领取待领奖励弹窗 → 回读通用积分/星火积分确认到账 |
| 豆包 | ✅ 电脑版/网页版每日签到（+200 额度，周一翻倍） | `www.doubao.com/alice/ug/campaign/*`；领取请求需要字节页面安全 SDK 生成的 `a_bogus` / `msToken` 签名 | **实验性**：只做只读状态探测；无签名直连会被 `710010702` 拒绝（反复写还可能消耗当天资格），因此确认未签时只提示到官方页面手动点一次 |
| 腾讯元宝（渠道已封禁） | ⚠️ 仅 App | App「福利中心」每日签到得分（网页端无入口，接口由腾讯 midas 风控签名保护） | 不支持自动；v4.6.0 起整个渠道封禁，签到调度也会跳过 |
| 千问 | ❌ | 网页版无每日签到（仅学生/教师等限时活动） | 不支持 |
| Kimi | ❌ | 网页端无签到/积分领取 | 不支持 |
| DeepSeek | ❌ | 网页版与开放平台均无每日签到 | 不支持 |

> 注：以上为公开资料与社区实测调研结论，平台活动会随时调整；以官方页面为准。

## 2. 配置

| 键 | 默认 | 说明 |
|---|---|---|
| `autoCheckinEnabled` | `false` | 总开关。**默认关闭**；开启后才允许调度与手动执行 |
| `checkinHour` | `9` | 本地时间几点后开始自动签到（0–23）；凌晨 01:00–07:00 始终跳过 |
| `checkinCheckMs` | `600000` | 调度检查间隔 |
| `checkinGapMs` | `1500` | 多账号之间的串行间隔 |
| `sparkCheckinBase` | 空（默认 `https://agent.xfyun.cn/xingchen-studio`） | 覆盖讯飞星辰基地址（自建代理/调试用） |
| `doubaoCheckinBase` | 空（默认 `https://www.doubao.com`） | 覆盖豆包活动探测基地址 |

## 3. 使用方式

- 面板「运行 → 每日签到与余额领取」：打开总开关、选择每天执行时间、点「立即执行今日签到」，或对单个账号点「立即签到」。
- 每账号记录 `lastDate`，按本地日期每天只处理一次；同一天再次触发会跳过（不重复请求）。
- 讯飞星火：账号里粘贴完整 Cookie（至少包含 `ssoSessionId`）最稳；只填 token 时会尝试构造 `ssoSessionId=<token>`。
- 豆包：使用 `sessionid` Cookie；若接口要求签名会返回 `manual`，请到豆包电脑版/网页版活动页手动点「立即签到」。
- 记录文件：`<STATE_DIR>/checkin.json`（权限 0600），只保存日期、状态、摘要与余额，不保存响应原文与凭据。

## 4. 接口

- `GET /admin/checkin/status`（gate 侧 `/dsh-webai-gateway/checkin/status`）：能力矩阵、各账号今日状态、余额与最近记录。
- `POST /admin/checkin/run`（可带 `{id}` 或 `{channel}`）：立即执行；未开启开关或夜间静默时会返回 `skipped`。
