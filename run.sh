#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

PY="${PYTHON:-python3}"
PORT="${PORT:-8765}"

echo "==> 检查依赖"
"$PY" -m pip install -q -r requirements.txt

echo "==> 选择可用端口"
while "$PY" - "$PORT" <<'EOF'
import socket, sys
s = socket.socket()
sys.exit(0 if s.connect_ex(("127.0.0.1", int(sys.argv[1]))) == 0 else 1)
EOF
do
    echo "    端口 $PORT 已被占用，顺延到 $((PORT + 1))"
    PORT=$((PORT + 1))
done

echo "==> 初始化数据（首次会联网采集，失败自动用本地 fixture）"
"$PY" - <<'EOF' || true
from backend import bootstrap
bootstrap.bootstrap()
EOF

echo
echo "    服务地址： http://127.0.0.1:$PORT"
echo "    停止服务： Ctrl+C"
echo

exec "$PY" -m uvicorn backend.main:app --host 127.0.0.1 --port "$PORT"
