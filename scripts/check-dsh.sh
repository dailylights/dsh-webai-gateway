#!/usr/bin/env bash
# 检查本机 DSH 版本、profile 与插件安装状态（只读，不改任何文件）
set -eu

DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
OK=0

echo "== dsh-deepseek-web-v4 · 环境检查 =="

if ! command -v node >/dev/null 2>&1; then
  echo "[✗] 未找到 node。请安装 Node.js >= 22：https://nodejs.org/"
  exit 1
fi
NODE_V="$(node -v)"
NODE_MAJOR="$(printf '%s' "$NODE_V" | sed -E 's/^v([0-9]+).*/\1/')"
if [ "${NODE_MAJOR:-0}" -ge 22 ]; then
  echo "[✓] Node.js $NODE_V（>= 22）"
else
  echo "[✗] Node.js $NODE_V 过低，需要 >= 22"
  OK=1
fi

if ! command -v dsh >/dev/null 2>&1; then
  echo "[✗] 未找到 dsh 命令。请先安装 DeepSeek Harness（DSH）并确保 dsh 在 PATH 中"
  exit 1
fi
DSH_V="$(dsh --version 2>/dev/null | head -n 1 | tr -d '\r')"
echo "[i] DSH 版本：$DSH_V（本插件要求 >=0.3.0-rc.3 <0.4.0）"
case "$DSH_V" in
  0.3.*) echo "[✓] DSH 版本在支持范围内" ;;
  *) echo "[!] 当前 DSH 版本不在声明范围（0.3.x）内；如安装被拒绝，请升级 DSH 或使用兼容版本" ;;
esac

echo "[i] DSH_HOME：$DSH_HOME"
PROFILES_DIR="$DSH_HOME/profiles"
if [ -d "$PROFILES_DIR" ]; then
  echo "[i] 已有 profiles：$(ls -1 "$PROFILES_DIR" 2>/dev/null | tr '\n' ' ')"
else
  echo "[!] 尚未发现 $PROFILES_DIR（首次运行 dsh 后会自动创建）"
fi

for P in desktop web; do
  PJ="$PROFILES_DIR/$P/package.json"
  if [ -f "$PJ" ]; then
    if node -e 'const p=require(process.argv[1]);const b=p?.dsh?.profile?.bundles||p?.dependencies||{};process.exit((Array.isArray(b)?b.includes("dsh-deepseek-web-v4"):Object.prototype.hasOwnProperty.call(b,"dsh-deepseek-web-v4"))?0:1)' "$PJ" 2>/dev/null; then
      echo "[✓] profile '$P' 已包含 dsh-deepseek-web-v4"
    else
      echo "[i] profile '$P' 尚未安装 dsh-deepseek-web-v4"
    fi
  else
    echo "[i] profile '$P' 未创建（$PJ 不存在）"
  fi
done

exit "$OK"
