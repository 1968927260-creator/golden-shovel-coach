#!/usr/bin/env zsh
# 安装 macOS launchd 定时任务：每天 08:30 跑 scripts/daily_refresh.sh
# 用法：./scripts/install_daily_job.sh          安装/覆盖
#       ./scripts/install_daily_job.sh --remove 卸载
set -eu

REPO="/Users/qiuguoqiang/Desktop/vibecoding 金铲铲阵容推荐"
LABEL="com.guqiang.jcc.tierlist"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

if [ "${1:-}" = "--remove" ]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "已卸载 $LABEL"
  exit 0
fi

mkdir -p "$HOME/Library/LaunchAgents" "$REPO/data/logs"
cat > "$PLIST" <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>$REPO/scripts/daily_refresh.sh</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key><integer>8</integer>
    <key>Minute</key><integer>30</integer>
  </dict>
  <key>RunAtLoad</key><false/>
  <key>StandardOutPath</key><string>$REPO/data/logs/launchd.out.log</string>
  <key>StandardErrorPath</key><string>$REPO/data/logs/launchd.err.log</string>
</dict>
</plist>
PLIST_EOF

chmod +x "$REPO/scripts/daily_refresh.sh"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl enable "gui/$(id -u)/$LABEL"
echo "已安装：$LABEL（每天 08:30 刷新榜单）"
echo "手动跑一次：zsh \"$REPO/scripts/daily_refresh.sh\""
echo "查看：launchctl print gui/$(id -u)/$LABEL | head -20"
