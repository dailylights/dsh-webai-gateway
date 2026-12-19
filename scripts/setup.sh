#!/usr/bin/env bash
# 一键安装脚本（Linux / macOS）：只做版本检查 + 执行官方 dsh plugin add，不做“魔法安装”
# 用法：bash scripts/setup.sh [--profile web|desktop] [--spec <安装源>] [--yes]
#   --spec 可填本地路径（默认本仓库）、npm 包名、github:<user>/repo 或 .tgz 路径
set -eu

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PROFILE="web"
SPEC="$REPO_DIR"
YES=0

while [ $# -gt 0 ]; do
  case "$1" in
    --profile) PROFILE="${2:-}"; shift 2 ;;
    --spec) SPEC="${2:-}"; shift 2 ;;
    --yes|-y) YES=1; shift ;;
    -h|--help)
      echo "用法：bash scripts/setup.sh --profile web|desktop [--spec <安装源>] [--yes]"
      exit 0 ;;
    *) echo "未知参数：$1（用 --help 查看用法）" >&2; exit 2 ;;
  esac
done

case "$PROFILE" in
  desktop|web) ;;
  *) echo "[✗] --profile 只支持 desktop 或 web（收到：$PROFILE）。Desktop 用 desktop，浏览器/手机桥用 web。" >&2; exit 2 ;;
esac

fail() { echo "[✗] $1" >&2; shift; for l in "$@"; do echo "    $l" >&2; done; exit 1; }

command -v node >/dev/null 2>&1 || fail "未找到 node" "请安装 Node.js >= 22：https://nodejs.org/"
NODE_MAJOR="$(node -v | sed -E 's/^v([0-9]+).*/\1/')"
[ "${NODE_MAJOR:-0}" -ge 22 ] || fail "Node.js 版本过低（当前 $(node -v)，需要 >= 22）" "请升级 Node.js 后重试"

command -v dsh >/dev/null 2>&1 || fail "未找到 dsh 命令" "请先安装 DeepSeek Harness（DSH），并确认 dsh 在 PATH 中"
DSH_V="$(dsh --version 2>/dev/null | head -n 1 | tr -d '\r')"
echo "[i] Node $(node -v) · DSH $DSH_V"
case "$DSH_V" in
  0.3.*) ;;
  *) echo "[!] 当前 DSH 版本为 $DSH_V，本插件声明 engines.dsh 为 >=0.3.0-rc.3 <0.4.0；如被拒绝请升级/切换 DSH。" ;;
esac

if [ -f "$SPEC/package.json" ] && [ "$(basename "$SPEC")" != "dsh-deepseek-web-v4" ]; then
  echo "[!] --spec 指向的目录名不是 dsh-deepseek-web-v4，DSH 可能按 package.json name 解析；可改用 'dsh plugin add file:<路径>'。"
fi

echo "[i] 即将执行：dsh plugin --profile $PROFILE add $SPEC"
if [ "$YES" -ne 1 ]; then
  printf "继续？[y/N] "
  read -r ANS
  case "$ANS" in y|Y|yes|YES) ;; *) echo "已取消。"; exit 0 ;; esac
fi

dsh plugin --profile "$PROFILE" add "$SPEC"

cat <<NEXT

[✓] 安装命令已执行完成。下一步：
  1. 完全重启 DSH（Desktop 关掉应用重开；dsh web 重新执行启动命令），或按 Ctrl+R 重载界面。
  2. 左栏「插件」组应出现「DeepSeek V4」图标；也可在 设置 →「DeepSeek 网页版 V4」打开。
  3. 面板内先「登录」DeepSeek，再在「模型·路由 → 渠道与额度」添加其它渠道账号。
  4. DSH 里选择 auto（全渠道自动路由）或任意模型开始对话；打开「总览」查看指标与防封水位。

  Desktop 注意：Desktop 使用 desktop profile；若装到了 web profile，界面里不会出现本插件。
  自检：dsh --profile $PROFILE --dump-config | grep -E 'deepseek-web-v4|deepseek-auto'
NEXT
