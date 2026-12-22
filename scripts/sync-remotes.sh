#!/usr/bin/env bash
# 双渠道同步：GitHub（主仓库）+ Gitee（备用仓库）
# ============================================================================
# 约定：任何提交、标签改动都必须在同一批次同步到两个渠道，不允许只推一边。
# 用法：
#   export GITHUB_TOKEN='ghp_...'   # 需要 repo 权限
#   export GITEE_TOKEN='...'        # 需要 projects:read/write 权限
#   bash scripts/sync-remotes.sh [分支名]   # 默认推送当前分支
#
# 说明：Gitee 仓库的历史默认分支为 master（Gitee OpenAPI 暂不支持改默认分支），
# 因此推送时同时更新 Gitee 的 main 与 master，使两者始终与 GitHub main 一致。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BRANCH="${1:-$(git rev-parse --abbrev-ref HEAD)}"
if [ "$BRANCH" = "HEAD" ]; then
  echo "错误：当前处于 detached HEAD，请指定分支名" >&2
  exit 1
fi

: "${GITHUB_TOKEN:?请设置 GITHUB_TOKEN 环境变量（不要写入仓库）}"
: "${GITEE_TOKEN:?请设置 GITEE_TOKEN 环境变量（不要写入仓库）}"

GH_REMOTE="$(git remote get-url origin || true)"
GITEE_REMOTE="$(git remote get-url gitee || true)"
case "$GH_REMOTE" in
  *github.com/dailylights/dsh-webai-gateway*) ;;
  *) echo "错误：origin 不是 GitHub 主仓库：$GH_REMOTE" >&2; exit 1 ;;
esac
case "$GITEE_REMOTE" in
  *gitee.com/dailylights/dsh-webai-gateway*) ;;
  *) echo "错误：gitee 不是 Gitee 备用仓库：$GITEE_REMOTE" >&2; exit 1 ;;
esac

GH_AUTH="$(printf 'dailylights:%s' "$GITHUB_TOKEN" | base64 -w0)"
GITEE_AUTH="$(printf 'dailylights:%s' "$GITEE_TOKEN" | base64 -w0)"
unset GITHUB_TOKEN GITEE_TOKEN

push_with_auth() {
  local remote="$1"; shift
  local auth="$GH_AUTH"
  [ "$remote" = "gitee" ] && auth="$GITEE_AUTH"
  git -c http.extraheader="Authorization: Basic $auth" \
      -c "credential.helper=" push "$remote" "$@" 2>&1 | sed "s/${GH_AUTH}/***/g; s/${GITEE_AUTH}/***/g"
}

echo "==> 同步分支 $BRANCH 到 GitHub 主仓库（main）"
push_with_auth origin "$BRANCH:main" --tags

echo "==> 同步分支 $BRANCH 到 Gitee 备用仓库（main + master）与标签"
git -c http.extraheader="Authorization: Basic $GITEE_AUTH" \
    -c "credential.helper=" push gitee "$BRANCH:main" "$BRANCH:master" --tags

echo "==> 核验双端 SHA"
LOCAL="$(git rev-parse "$BRANCH")"
GH_SHA="$(GIT_TERMINAL_PROMPT=0 git -c http.extraheader="Authorization: Basic $GH_AUTH" ls-remote origin refs/heads/main | awk '{print $1}')"
GITEE_MAIN="$(GIT_TERMINAL_PROMPT=0 git -c http.extraheader="Authorization: Basic $GITEE_AUTH" ls-remote gitee refs/heads/main | awk '{print $1}')"
GITEE_MASTER="$(GIT_TERMINAL_PROMPT=0 git -c http.extraheader="Authorization: Basic $GITEE_AUTH" ls-remote gitee refs/heads/master | awk '{print $1}')"
unset GH_AUTH GITEE_AUTH

echo "  local      $LOCAL"
echo "  github/main $GH_SHA"
echo "  gitee/main  $GITEE_MAIN"
echo "  gitee/master $GITEE_MASTER"
if [ "$LOCAL" != "$GH_SHA" ] || [ "$LOCAL" != "$GITEE_MAIN" ] || [ "$LOCAL" != "$GITEE_MASTER" ]; then
  echo "错误：双端 SHA 不一致，同步失败" >&2
  exit 1
fi
echo "✓ GitHub 主仓库与 Gitee 备用仓库已完全同步"
