#!/usr/bin/env bash
# 一键把本地服务开成公网地址：跑完把打印出来的网址发给任何人，
# 对方用浏览器/手机直接打开就能用，不用下载、不用装任何东西。
# 代价：链接在你电脑关机/合盖休眠后失效，重启会换一个新地址。
set -e
cd "$(dirname "$0")"

PORT="${PORT:-8770}"
LOG="/tmp/jcc-share-$PORT.log"

if ! curl -s -m 2 -o /dev/null "http://127.0.0.1:$PORT/"; then
    echo "==> 启动服务（端口 $PORT）"
    PORT="$PORT" nohup ./run_public.sh > "/tmp/jcc-$PORT.log" 2>&1 &
    sleep 5
fi

echo "==> 建立公网隧道…"
rm -f "$LOG"
nohup ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
    -o ServerAliveInterval=30 -o ExitOnForwardFailure=yes \
    -R 80:localhost:"$PORT" serveo.net > "$LOG" 2>&1 &

URL=""
for _ in $(seq 1 25); do
    URL=$(grep -oE "https://[a-z0-9-]+\.serveousercontent\.com" "$LOG" | head -1 || true)
    [ -n "$URL" ] && break
    sleep 1
done

if [ -z "$URL" ]; then
    echo "隧道没建起来，看一下 $LOG"; exit 1
fi

echo
echo "    ┌────────────────────────────────────────────"
echo "    │ 发给别人： $URL"
echo "    └────────────────────────────────────────────"
echo "    首次打开会出现一个 Serveo 提示页，点「Continue to Site」就能进。"
echo "    你的电脑关掉或合盖休眠，链接立刻失效。"
echo
