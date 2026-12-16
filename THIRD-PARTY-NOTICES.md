# 第三方组件与许可证声明

本插件 `dsh-deepseek-web-v4` 整体以 **GPL-3.0-only** 发布，因为包含了下列 GPL-3.0 组件的衍生代码。

## 组件清单

| 组件 | 来源 | 许可证 | 在本项目中的用途 |
|---|---|---|---|
| dsh-deepseek-web | https://github.com/irerc/dsh-deepseek-web | MIT | 主干：引擎、PoW、传输层、防风控、账号池、设置面板骨架 |
| dsh-web-proxy | https://github.com/keb-ght/dsh-web-proxy | MIT（其 tool-parser.mjs 为 GPL-3.0） | `vendor/keb/anthropic.mjs`（Anthropic 协议层）、`vendor/keb/vision.mjs`（参考）、`vendor/keb/models.mjs`（参考）、`vendor/keb/tool-parser.mjs` |
| ds-free-api | https://github.com/NIyueeE/ds-free-api | GPL-3.0 | `vendor/keb/tool-parser.mjs` 的原始来源（工具调用解析，1:1 移植为 JS） |

## GPL-3.0 义务履行

- 本项目完整源码（含上述衍生文件）随分发一并提供。
- 保留了原始版权与许可证声明（`vendor/keb/LICENSE`）。
- 衍生文件头部保留了来源与许可证说明。
- 修改处已在文件注释中标注。

## MIT 组件声明

MIT 许可的 `dsh-deepseek-web`（Copyright (c) 2026 irerc）与 `dsh-web-proxy`（Copyright (c) keb-ght）的原始许可文本随其代码保留。MIT 许可允许在保留版权声明的前提下并入 GPL 作品并以 GPL 发布，符合双方条款。
