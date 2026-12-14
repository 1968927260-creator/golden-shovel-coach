#!/usr/bin/env bash
# 把每日榜单 latest.json 发布到 GitHub Pages（gh-pages 分支），得到一个公网 HTTPS 地址。
# 用途：开发版/应用卡验证「启动联网拉取榜单」；微信真机正式版请改用已备案域名（见 docs/DAILY_RANKLIST.md）。
#
# 前置：本项目已关联 GitHub 远程（origin），且 gh 已登录并有 push 权限。
# 发布后地址：https://<用户名>.github.io/<仓库名>/latest.json
# 拿到地址后填入 miniprogram/utils/config.js 的 rankSourceUrl。

set -euo pipefail
cd "$(dirname "$0")/.."

SRC="data/tierlist/S19/latest.json"
if [ ! -f "$SRC" ]; then
  echo "✗ 找不到 $SRC，请先运行 python3 scripts/refresh_tierlist.py --no-build"
  exit 1
fi

# 读取 origin 的 HTTPS 地址，推导 Pages 根 URL
ORIGIN=$(git remote get-url origin)
REPO_PATH=$(echo "$ORIGIN" | sed -E 's#^https://github.com/([^/]+/[^/.]+)(\.git)?$#\1#')
USER=$(echo "$REPO_PATH" | cut -d/ -f1)
REPO=$(echo "$REPO_PATH" | cut -d/ -f2)
PAGES_URL="https://${USER}.github.io/${REPO}/latest.json"

WORK_DIR=$(mktemp -d)
trap 'rm -rf "$WORK_DIR"' EXIT

# 在临时目录构造纯净的 gh-pages 内容（只放 latest.json + 首页说明）
cp "$SRC" "$WORK_DIR/latest.json"
cat > "$WORK_DIR/index.html" <<EOF
<!doctype html><meta charset="utf-8"><title>JCC tierlist feed</title>
<pre>This is the daily ranklist feed for the JCC mini program.
GET /latest.json — see data/tierlist/S19/latest.json in the repo.
</pre>
EOF

cd "$WORK_DIR"
git init -q
git checkout -q -b gh-pages
git add .
git -c user.name="daily-tierlist-bot" -c user.email="bot@users.noreply.github.com" \
  commit -qm "publish daily tierlist $(date -u +%Y-%m-%d)"

REMOTE="https://x-access-token:$(gh auth token)@github.com/${REPO_PATH}.git"
git push -qf "$REMOTE" gh-pages

echo "✓ 榜单已发布：$PAGES_URL"
echo "  把该地址填入 miniprogram/utils/config.js 的 rankSourceUrl 即可启用联网拉取。"
