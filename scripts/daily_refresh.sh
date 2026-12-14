#!/usr/bin/env zsh
# 本地每日榜单刷新（launchd 调用；也可手动跑）
# 抓榜 -> 写快照 -> 导出 season.js -> 重新打包小工具 zip -> 提交到 git
# 不自动提审：小红书每次提审都要人工确认并排队，脚本只准备「待发布」的包。
set -u

REPO="/Users/qiuguoqiang/Desktop/vibecoding 金铲铲阵容推荐"
LOG_DIR="$REPO/data/logs"
STAMP=$(date +%Y%m%d-%H%M)
LOG="$LOG_DIR/daily-$STAMP.log"
mkdir -p "$LOG_DIR"

cd "$REPO" || exit 1

{
  echo "=== 榜单日更 $(date '+%Y-%m-%d %H:%M:%S') ==="
  /usr/bin/env python3 scripts/refresh_tierlist.py
  STATUS=$?
  if [ $STATUS -ne 0 ]; then
    echo "!! 刷新失败（exit $STATUS），保留旧榜，不做任何提交"
    exit $STATUS
  fi

  if [ -f 小红书小工具-金铲铲阵容教练.zip ]; then
    SIZE=$(stat -f %z "小红书小工具-金铲铲阵容教练.zip")
    echo "zip: $(( SIZE / 1024 )) KB"
    if [ "$SIZE" -gt 1500000 ]; then
      echo "!! 包体超过 1.5MB，多半是 Pillow 没装、图标退化成 PNG，先别提审"
    fi
  fi

  git add data/tierlist miniprogram/data/season.js 小红书小工具-金铲铲阵容教练.zip 2>/dev/null
  if git diff --cached --quiet; then
    echo "榜单无变化，跳过提交"
  else
    git -c user.name="FzuGuoqiangQiu" -c user.email="3121540361@qq.com" \
      commit -q -m "榜单日更：$(date +%Y-%m-%d)（tftnotes 自动抓取）"
    git -c http.proxy= push origin HEAD:main
    echo "已提交并推送"
  fi
} 2>&1 | tee "$LOG"

# 只留最近 30 天的日志
find "$LOG_DIR" -name 'daily-*.log' -mtime +30 -delete 2>/dev/null
