# 金铲铲阵容教练 —— 单容器部署
# 数据（S19 全部弈子/羁绊/装备/海克斯 + 17 套榜单）直接打进镜像，
# 启动时不联网、不抓取，别人打开网址就能用。
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    JCC_DATA_DIR=/app/data \
    PORT=8000

# opencv-headless 运行时需要 glib 与 libgomp
RUN apt-get update && apt-get install -y --no-install-recommends \
        libglib2.0-0 libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt ./
RUN pip install -r requirements.txt

COPY backend ./backend
COPY frontend ./frontend

# 只带已固化的数据：库 + 头像模板 + 兜底 fixture（不带 14M 抓取缓存）
COPY data/jcc.db ./data/jcc.db
COPY data/templates ./data/templates
COPY data/fixtures ./data/fixtures

EXPOSE 8000
CMD ["sh", "-c", "exec uvicorn backend.main:app --host 0.0.0.0 --port ${PORT}"]
