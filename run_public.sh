#!/usr/bin/env bash
# 对外开一个局域网/内网可访问的实例：同一 WiFi 的电脑手机直接打开网址就能用，无需安装任何东西。
# 想给不在同一网络的朋友用，再套一层穿透（见 DEPLOY.md）。
set -e
cd "$(dirname "$0")"

PY="${PYTHON:-python3}"
PORT="${PORT:-8000}"

while "$PY" - "$PORT" <<'EOF'
import socket, sys
s = socket.socket()
sys.exit(0 if s.connect_ex(("127.0.0.1", int(sys.argv[1]))) == 0 else 1)
EOF
do
    PORT=$((PORT + 1))
done

IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)"

echo
echo "    本机访问：   http://127.0.0.1:$PORT"
[ -n "$IP" ] && echo "    同一 WiFi：  http://$IP:$PORT   （手机浏览器直接打开）"
echo "    数据来自本地库，不联网也不会缺内容；点「刷新数据」才会去抓版本更新。"
echo "    停止： Ctrl+C"
echo

exec "$PY" -m uvicorn backend.main:app --host 0.0.0.0 --port "$PORT"
