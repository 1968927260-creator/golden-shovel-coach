#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把小程序的 S19 数据 + 确定性引擎 + 自写 H5 界面，打成小红书「小工具」可上传的 zip。

用法：
    python3 scripts/build_xhs_minitool.py            # 打包
    python3 scripts/build_xhs_minitool.py --no-icons # 跳过图标下载/转换（用本地缓存）

产出：
    minitool-xhs/dist/                       # 目录（index.html 在根）
    小红书小工具-金铲铲阵容教练.zip            # 上传用压缩包（index.html 在 zip 根）
"""
import argparse
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.request
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "minitool-xhs", "src")
DIST = os.path.join(ROOT, "minitool-xhs", "dist")
CACHE = os.path.join(ROOT, "minitool-xhs", ".cache-icons")
ZIP_PATH = os.path.join(ROOT, "小红书小工具-金铲铲阵容教练.zip")

SEASON_JS = os.path.join(ROOT, "miniprogram", "data", "season.js")
ENGINE_JS = os.path.join(ROOT, "miniprogram", "utils", "engine.js")

MAX_IMAGE_BYTES = 500 * 1024
RECOMMEND_TOTAL = 2 * 1024 * 1024


def die(msg):
    print("✗ " + msg)
    sys.exit(1)


def load_season():
    raw = open(SEASON_JS, encoding="utf-8").read()
    start = raw.index("{")
    end = raw.rstrip().rindex("}") + 1
    return json.loads(raw[start:end])


def ensure_dir(p):
    os.makedirs(p, exist_ok=True)
    return p


def slug(url):
    return hashlib.sha1(url.encode("utf-8")).hexdigest()[:16]


def download(url, dest, retries=3):
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return dest
    last = None
    for _ in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=30) as r:
                data = r.read()
            if not data:
                raise RuntimeError("空响应")
            with open(dest, "wb") as f:
                f.write(data)
            return dest
        except Exception as e:  # noqa: BLE001
            last = e
    raise RuntimeError("下载失败 %s: %s" % (url, last))


def convert_icon(src, dst, size):
    """优先 Pillow 转 webp，退回 macOS sips 转 png。"""
    try:
        from PIL import Image  # noqa: WPS433
    except ImportError:
        Image = None
    if Image is not None:
        im = Image.open(src).convert("RGBA")
        im.thumbnail((size, size))
        im.save(dst, "WEBP", quality=82, method=6)
        return dst
    png_dst = dst.replace(".webp", ".png")
    subprocess.run(["sips", "-Z", str(size), src, "--out", png_dst],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return png_dst


def build_assets_data(season):
    """把图标改成包内相对路径，并把数据写成浏览器可直接用的 window.SEASON。"""
    icons_dir = ensure_dir(os.path.join(DIST, "assets", "icons"))
    ensure_dir(CACHE)

    for i, u in enumerate(season["units"]):
        url = u.get("icon") or ""
        if url:
            cached = os.path.join(CACHE, "u%d_%s" % (i, slug(url)))
            download(url, cached)
            name = "u%d.webp" % i
            out = convert_icon(cached, os.path.join(icons_dir, name), 96)
            u["icon"] = "./assets/icons/" + os.path.basename(out)
        else:
            u["icon"] = ""

    for i, it in enumerate(season["items"]):
        url = it.get("icon") or ""
        if url:
            cached = os.path.join(CACHE, "i%d_%s" % (i, slug(url)))
            download(url, cached)
            name = "i%d.webp" % i
            out = convert_icon(cached, os.path.join(icons_dir, name), 72)
            it["icon"] = "./assets/icons/" + os.path.basename(out)
        else:
            it["icon"] = ""

    # 海克斯 351 条只用文字，不占包体
    for a in season["augments"]:
        a["icon"] = ""

    payload = "window.SEASON = " + json.dumps(season, ensure_ascii=False, separators=(",", ":")) + ";\n"
    with open(os.path.join(DIST, "assets", "data.js"), "w", encoding="utf-8") as f:
        f.write(payload)
    return len(payload.encode("utf-8"))


def build_engine():
    src = open(ENGINE_JS, encoding="utf-8").read()
    needle = "const season = require('../data/season.js');"
    if needle not in src:
        die("engine.js 的 require 行变了，请同步 build_xhs_minitool.py")
    src = src.replace(needle, "const season = window.SEASON;")
    if "\nmodule.exports = {" not in src:
        die("engine.js 的 module.exports 结构变了")
    src = src.replace("\nmodule.exports = {", "\nwindow.Engine = {")
    out = os.path.join(DIST, "assets", "engine.js")
    with open(out, "w", encoding="utf-8") as f:
        f.write(src)
    return len(src.encode("utf-8"))


def copy_ui():
    ensure_dir(os.path.join(DIST, "assets"))
    shutil.copyfile(os.path.join(SRC, "index.html"), os.path.join(DIST, "index.html"))
    shutil.copyfile(os.path.join(SRC, "style.css"), os.path.join(DIST, "assets", "style.css"))
    shutil.copyfile(os.path.join(SRC, "app.js"), os.path.join(DIST, "assets", "app.js"))
    shutil.copyfile(os.path.join(SRC, "analytics.js"), os.path.join(DIST, "assets", "analytics.js"))


BANNED_JS = [
    (r"\bfetch\s*\(", "fetch 网络请求"),
    (r"XMLHttpRequest", "XMLHttpRequest 网络请求"),
    (r"\beval\s*\(", "eval"),
    (r"new\s+Function\s*\(", "new Function"),
    (r"new\s+WebSocket\s*\(", "WebSocket"),
    (r"new\s+EventSource\s*\(", "EventSource"),
    (r"new\s+Worker\s*\(", "Web Worker"),
    (r"serviceWorker", "Service Worker"),
    (r"navigator\.clipboard", "剪贴板 API"),
    (r"navigator\.geolocation", "定位 API"),
    (r"window\.open\s*\(", "window.open"),
    (r"window\.prompt\s*\(", "window.prompt"),
    (r"document\.execCommand", "execCommand"),
    (r"requestFullscreen", "全屏 API"),
    (r"target\s*=\s*[\"']_blank", "target=_blank"),
]

ALLOWED_EXT = {".html", ".css", ".js", ".png", ".jpg", ".jpeg", ".gif", ".webp",
               ".svg", ".woff", ".woff2", ".json"}


def validate():
    problems = []
    html = open(os.path.join(DIST, "index.html"), encoding="utf-8").read()
    css = open(os.path.join(DIST, "assets", "style.css"), encoding="utf-8").read()
    js = open(os.path.join(DIST, "assets", "app.js"), encoding="utf-8").read()
    analytics = open(os.path.join(DIST, "assets", "analytics.js"), encoding="utf-8").read()
    engine = open(os.path.join(DIST, "assets", "engine.js"), encoding="utf-8").read()
    data = open(os.path.join(DIST, "assets", "data.js"), encoding="utf-8").read()

    if not os.path.exists(os.path.join(DIST, "index.html")):
        problems.append("index.html 不在 dist 根目录")
    for tag, txt in [("index.html", html), ("style.css", css)]:
        for m in re.finditer(r"https?://[^\s\"')]+", txt):
            problems.append("%s 含外部资源引用：%s" % (tag, m.group(0)))
    if re.search(r"\son[a-z]+\s*=", html):
        problems.append("index.html 含行内事件属性")
    for m in re.finditer(r"<script([^>]*)>", html):
        if "src=" not in m.group(1):
            problems.append("index.html 存在内联 script")
    if "javascript:" in html:
        problems.append("index.html 含 javascript: URI")
    if "<base" in html or "<iframe" in html or "<object" in html:
        problems.append("index.html 含 base / iframe / object")
    if "<form" in html:
        problems.append("index.html 含 form 提交")
    if "viewport-fit=cover" not in html:
        problems.append("viewport 缺 viewport-fit=cover")

    for name, txt in [("app.js", js), ("analytics.js", analytics), ("engine.js", engine), ("data.js", data)]:
        for pat, label in BANNED_JS:
            m = re.search(pat, txt)
            if m:
                problems.append("%s 命中被禁能力：%s（%s）" % (name, label, m.group(0)))

    # 脚本加载顺序：data → engine → app
    order = [m.group(1) for m in re.finditer(r'<script src="([^"]+)"', html)]
    if order != ["./assets/analytics.js", "./assets/data.js", "./assets/engine.js", "./assets/app.js"]:
        problems.append("脚本引用顺序不对：%s" % order)

    # 引用的资源都存在
    for m in re.finditer(r'(?:src|href)="([^"]+)"', html):
        ref = m.group(1)
        if ref.startswith("data:"):
            continue
        if ref.startswith("./"):
            if not os.path.exists(os.path.join(DIST, ref[2:])):
                problems.append("引用了不存在的资源：%s" % ref)
        else:
            problems.append("非相对路径引用：%s" % ref)

    # 图标文件存在且不过大
    for f in os.listdir(os.path.join(DIST, "assets", "icons")):
        p = os.path.join(DIST, "assets", "icons", f)
        if os.path.getsize(p) > MAX_IMAGE_BYTES:
            problems.append("单图超过 500KB：%s" % f)

    # 支持的文件类型
    for dirpath, _dirs, files in os.walk(DIST):
        for f in files:
            ext = os.path.splitext(f)[1].lower()
            if ext not in ALLOWED_EXT:
                problems.append("不支持的文件类型：%s" % f)
            if f in ("node_modules", ".DS_Store") or f.endswith(".map"):
                problems.append("含开发垃圾文件：%s" % f)

    # 语法检查（有 node 才做）
    node = shutil.which("node")
    if node:
        for name in ("data.js", "engine.js", "app.js", "analytics.js"):
            p = os.path.join(DIST, "assets", name)
            r = subprocess.run([node, "--check", p], capture_output=True, text=True)
            if r.returncode != 0:
                problems.append("%s 语法错误：%s" % (name, r.stderr.strip().splitlines()[:3]))

    total = 0
    for dirpath, _dirs, files in os.walk(DIST):
        for f in files:
            total += os.path.getsize(os.path.join(dirpath, f))
    return problems, total


def make_zip():
    if os.path.exists(ZIP_PATH):
        os.remove(ZIP_PATH)
    with zipfile.ZipFile(ZIP_PATH, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for dirpath, _dirs, files in os.walk(DIST):
            for f in files:
                abs_p = os.path.join(dirpath, f)
                rel = os.path.relpath(abs_p, DIST)
                if f == ".DS_Store":
                    continue
                z.write(abs_p, rel)
    with zipfile.ZipFile(ZIP_PATH) as z:
        top = sorted({n.split("/")[0] for n in z.namelist()})
        if "index.html" not in top:
            die("zip 根目录没有 index.html")
        return os.path.getsize(ZIP_PATH), z.namelist()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-icons", action="store_true", help="复用缓存，不重新下载")
    args = ap.parse_args()

    if not os.path.isdir(SRC):
        die("缺少 minitool-xhs/src")
    if os.path.isdir(DIST):
        shutil.rmtree(DIST)
    ensure_dir(os.path.join(DIST, "assets"))

    season = load_season()
    counts = {k: len(v) for k, v in season.items() if isinstance(v, list)}
    print("数据：%s" % counts)

    if args.no_icons and os.path.isdir(CACHE):
        # 直接用缓存里的图，避免重复下载
        print("图标：复用缓存")
    data_size = build_assets_data(season)
    engine_size = build_engine()
    copy_ui()

    problems, total = validate()
    print("data.js %.1fKB · engine.js %.1fKB · dist %.1fKB（%0.2fMB）"
          % (data_size / 1024, engine_size / 1024, total / 1024, total / 1024 / 1024))
    if problems:
        print("✗ 校验未通过：")
        for p in problems:
            print("  - " + p)
        sys.exit(1)
    print("✓ 规范校验通过（无内联脚本 / 无外链 / 无被禁 API）")

    size, names = make_zip()
    print("✓ 打包完成：%s（%.2fMB，%d 个文件）" % (ZIP_PATH, size / 1024 / 1024, len(names)))
    if total > RECOMMEND_TOTAL:
        print("! 提示：官方推荐总包 < 2MB，当前 %.2fMB；功能可用但建议压缩图标"
              % (total / 1024 / 1024))


if __name__ == "__main__":
    main()
