# dsh-webai-gateway

[![version](https://img.shields.io/badge/version-4.7.0-blue.svg)](package.json)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](package.json)
[![dsh](https://img.shields.io/badge/DSH-0.3.x-0b7285.svg)](package.json)
[![tests](https://img.shields.io/badge/verify-392%20passed-brightgreen.svg)](test/verify.mjs)

> A **DeepSeek Harness (DSH)** plugin that turns the web versions of **DeepSeek / Doubao / Qwen / Kimi / Tencent Yuanbao / iFlytek Spark** into unified **OpenAI / Anthropic / Responses** compatible APIs. Starts on demand with the DSH engine, ships with a settings section and a **persistent full-page sidebar panel**.
>
> **v4.2 rename**: `dsh-deepseek-web-v4` → `dsh-webai-gateway` (display name "WebAI Gateway"). On first launch the old state directory `~/.dsh/storages/dsh-deepseek-web` is migrated to `~/.dsh/storages/dsh-webai-gateway`, and legacy environment variables remain supported (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)).
>
> Primary repo: <https://github.com/dailylights/dsh-webai-gateway> · Backup repo (dual-channel sync): <https://gitee.com/dailylights/dsh-webai-gateway>

![Overview](assets/overview.png)

> ⚠️ This plugin drives web chat sessions with your own login state and sits near the edge of each platform's ToS. It may trigger rate limits, mutes, or account bans. **For personal learning and local convenience only: use a throwaway account, never bind your primary account, and never expose it to the public internet.** Anti-ban mechanisms only reduce probability and delay bans; they cannot guarantee immunity. For long-term stability, use official APIs. See [SECURITY.md](SECURITY.md).

---

## 1. What it does

- **5 channels, 29 models/aliases**: DeepSeek V4 family + Doubao + Qwen + Kimi + Spark, all registered in the DSH model picker (including `auto` cross-channel routing). Includes Doubao web search (`doubao/search`), Seedream image-to-image (`doubao/seedream-edit`), and Qwen image editing (`qwen/image-edit`). Yuanbao is temporarily banned since v4.6.0 (not registered, not routed, not callable).
- **3 protocols, 1 local port**: `/v1/chat/completions` (OpenAI), `/v1/messages` (Anthropic), `/v1/responses` (Responses API with `previous_response_id`), `/v1/images/generations` (text-to-image, with optional `image` reference), `/v1/images/edits` (image-to-image, JSON or multipart/form-data).
- **Anonymous telemetry with failover**: opt-out diagnostics default on; `auto` fails over GitHub Issues → Gitee Issues → multiple custom HTTPS Webhooks. See [docs/TELEMETRY.md](docs/TELEMETRY.md).
- **Smart routing**: content-based channel/model selection (zero-cost rules or configurable LLM judge); account selection by health / RPM headroom / idle time (4 strategies + 3 scheduling presets), each independently switchable.
- **Anti-ban engine v4**: six risk signals (technical / soft rate / hard rate / suspected ban / confirmed ban / auth expired) + three-state circuit breaker (CLOSED / OPEN / HALF_OPEN) + three-tier quotas + per-account RPM + AIMD daily budget + fingerprint & device identity audit + night rhythm + token refresh scheduling.
- **Observability**: live overview of requests, success rate, latency percentiles, tokens, channel traffic, capability matrix, recent traces, risk signal counters, circuit states, device independence coverage, and strict-model rejections.
- **v4.4 optional daily check-in (off by default)**: toggleable check-in / reward claim scheduler — Spark (iFlytek AStudio daily login reward via cookie, read balance → init-app → claim pending reward popup → verify balance), Doubao (read-only probe + manual guidance because the claim endpoint requires official page signatures); Qwen/Kimi/DeepSeek have no check-in; Yuanbao is App-only and its channel is disabled from v4.6.0. Once per account per day, serial, quiet hours. See [docs/CHECKIN.md](docs/CHECKIN.md).
- **v4.3 auth auto-renewal**: Qwen and Kimi support silent token refresh (Kimi exchanges `refresh_token` for a fresh access/refresh pair; periodic keepalive every 8 min), DeepSeek can auto re-login with saved email + password + device id; Doubao / Spark only get expiry warnings; Yuanbao is disabled from v4.6.0. See [docs/AUTH-LIFECYCLE.md](docs/AUTH-LIFECYCLE.md).
- **v4.3 resilience & observability**: layered errors with human-readable causes + machine-readable `error.type` / `retry_after` / `request_id`, `X-DSW-Request-Id` request tracing (last 200 traces searchable in the panel), bounded concurrency with FIFO queue and backpressure (`503 + Retry-After`), transport health & per-channel fallback order, pluggable strategies (`SignalDetector` / `CircuitBreakerPolicy` / `RouteStrategy`), routing TTL cache, ToS guardrails with usage-strength confirmation, credential permission audit (`700/600` + keychain probe), 7 one-click client snippets, `npm run preflight`, and systemd / launchd templates.
- **Two entry points**: Settings → "WebAI Gateway"; and the persistent **AI Gateway** icon in the left sidebar "Plugins" group (full-page panel).

## 2. Requirements

| Item | Requirement |
|---|---|
| Node.js | **>= 22** |
| DSH | **>= 0.3.0-rc.2 < 0.4.0** (`engines.dsh` in `package.json`) |
| OS | Linux / macOS / Windows; mobile via dsh-go Web panel |
| Browser kernel | **Optional**. Transport defaults to `auto`: real Chromium → native (curl_cffi TLS) → node fallback |
| dsh-go | Optional (only needed for LAN / mobile access); this plugin itself only binds `127.0.0.1` |

## 3. Install

> **Get the profile right**: Desktop uses `desktop`; `dsh web` / dsh-go / mobile uses **`web`**. A wrong profile installs the package without the UI. Run `bash scripts/check-dsh.sh` first to check your environment.

### Method 1 (recommended) · Clone from GitHub / Gitee

```bash
# Primary: https://github.com/dailylights/dsh-webai-gateway
git clone --depth 1 https://github.com/dailylights/dsh-webai-gateway.git
# Backup: git clone --depth 1 https://gitee.com/dailylights/dsh-webai-gateway.git
cd dsh-webai-gateway
dsh plugin --profile web add ./              # Desktop: --profile desktop
```

### Method 2 (beginner friendly) · Copy the AI install prompt

Copy the entire prompt from [AI-INSTALL-PROMPT.md](AI-INSTALL-PROMPT.md) into any AI assistant (Claude / ChatGPT / DeepSeek / Gemini / Cursor / CodeBuddy). It probes your Node/DSH environment, picks GitHub or Gitee, installs the plugin with the real CLI syntax, verifies `--dump-config`, and reports a checklist — with built-in security constraints. The panel also offers a one-click **Copy AI install prompt** button.

Helper scripts: `bash scripts/setup.sh --profile web` (macOS/Linux) or `powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 -Profile web` (Windows).

Verify with `dsh --profile web --dump-config | grep -E 'webai-gateway|deepseek-auto'`.

## 4. Quick start

1. Open the panel: click **AI Gateway** in the left sidebar, or Settings → "WebAI Gateway". ![Sidebar](assets/sidebar.png)
2. Log in to DeepSeek on the **Login** tab (embedded window / system browser / manual token).
3. *(Optional)* Add other channels under **Models · Routing → Channels & Quota** (Kimi `kimi-auth`, Qwen `access_token`, Spark `ssoSessionId`, Doubao `sessionid`). Yuanbao `hy_token` is unavailable while the channel is banned. Doubao can also use a self-hosted `doubaoBridgeUrl`.
4. Pick `auto` (cross-channel) or any specific model in the DSH model picker, then watch the **Overview** tab.

![Mobile panel](assets/mobile.png)

### More screenshots (v4.5.0)

![Models & Routing](assets/models.png)

*Models · Routing: six-channel model matrix, dual routing switches, protocol endpoints and pool health.*

![Run · Daily check-in and balance claim](assets/checkin.png)

*Run: optional daily check-in / balance claim (v4.4, off by default), capability badges and per-account status.*

![Run · Diagnostics, telemetry and update check](assets/diagnostics.png)

*Run: telemetry failover chain (GitHub → Gitee → multiple HTTPS webhooks), update check and AI install prompt.*

![Run · UX insights](assets/insights.png)

*Run: UX health score, anonymized aggregates, satisfaction feedback and one-click report.*

## 5. Capability matrix

| Capability | Details |
|---|---|
| 5 channels / 29 models | Registered via `cordis.patch.yml` (Yuanbao banned since v4.6.0) |
| Routing (independent switches) | `crossRouter`, `autoRouter`, `accountRouter`; `routeJudge=rules/llm` with configurable `routeJudgeModel` |
| Scheduling presets | `balanced` / `anti_ban_first` / `strict_interval` |
| Anti-ban | Six signals, three-state circuit breaker, per-minute/hour/day quotas, per-account RPM, AIMD daily budget, fingerprint & device audit, night rhythm, token refresh, optional daily probe |
| Protocols | OpenAI Chat & Images, Anthropic Messages, Responses API (`previous_response_id`); `strictModel` returns 503 instead of silent downgrade |
| Multi-account | Channel isolation, session affinity, cooldown/expiry/mute/permanent-ban removal, groups, import/export/dedup, batch login, auto relogin |
| Observability | Overview metrics, `X-DSW-Request-Id`, ledger & usage, `/admin/overview`, `/admin/metrics` |
| Panel | 7 tabs: Overview / Accounts / Login / Usage / Models · Routing / Anti-Ban / Runtime; settings + sidebar dual entry |

### Client example

```python
from openai import OpenAI
c = OpenAI(base_url="http://127.0.0.1:18081/v1", api_key="any")
print(c.chat.completions.create(
    model="auto",
    messages=[{"role": "user", "content": "What's the weather in Beijing today?"}],
).choices[0].message.content)
```

```bash
curl http://127.0.0.1:18081/v1/responses -H 'Content-Type: application/json' \
  -d '{"model":"deepseek-v4-flash","input":"Hello"}'

curl http://127.0.0.1:18081/v1/messages -H 'Content-Type: application/json' \
  -d '{"model":"deepseek-v4-pro","max_tokens":256,"messages":[{"role":"user","content":"hi"}]}'

curl http://127.0.0.1:18081/v1/images/generations -H 'Content-Type: application/json' \
  -d '{"model":"auto","prompt":"a cat wearing a hat"}'
```

## 6. Development & release

```bash
node test/verify.mjs          # static + 235 unit/protocol/gateway tests (392 checks, no deps)
node test/verify.mjs --full   # + real dsh --dump-config load check (requires a prepared profile)
npm pack                      # produces dsh-webai-gateway-4.7.0.tgz
```

Start with [AGENTS.md](AGENTS.md), [CONTRIBUTING.md](CONTRIBUTING.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md), [docs/ADDING-A-PROVIDER.md](docs/ADDING-A-PROVIDER.md), [docs/API.md](docs/API.md) and [docs/CONFIGURATION.md](docs/CONFIGURATION.md). Full doc index: [docs/README.md](docs/README.md).

Releases go through CI only: `.github/workflows/release.yml` (tag `v*` → verify → pack + SHA256 → `npm publish --provenance` → GitHub Release). Security issues: [SECURITY.md](SECURITY.md). Code of conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## 7. What it intentionally does not do

- Never binds `0.0.0.0`; LAN exposure belongs to dsh-go and other independent plugins.
- No proxy pool / IP rotation, no cross-layer fingerprint spoofing or randomization, and no silent downgrade to hide unavailable models. Optional daily check-in / balance claiming exists only for supported public-entry channels and is disabled by default.
- No fully automated OAuth or captcha bypass: the v4.7 guided login opens a real visible browser and only reads cookies after **you** complete the QR-code / SMS step. Gemini `generateContent`, optional response caching and optional API keys (`apiKeys`, empty = no auth) are implemented; video/music generation and account-level proxies are not.
- No guarantee against bans: anti-ban only lowers probability and speeds up recovery.

## 8. License

Licensed under **MIT + NO CLAUDE License (MITNC-1.0)** ([LICENSE](LICENSE)): MIT-style permissive terms for everyone — copy, modify, distribute, sell — except **Anthropic, PBC** and its affiliates, personnel acting on its behalf, and Claude / Claude Code / ClaudeBot / internal research models, which are excluded from any license grant with an express text-and-data-mining opt-out. This is a **source-available** license (not OSI open source) because it targets a specific entity. Upstream and third-party notices are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Since v4.5.0 all GPL-3.0 derived code has been removed; the protocol layer and tool-call parser are clean-room implementations of this project.
