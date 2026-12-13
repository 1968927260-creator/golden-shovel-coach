"""小红书小程序版静态校验：目录结构、后缀、指令前缀、API 命名空间、模板与事件绑定。

用法：python3 scripts/check_xhs_miniprogram.py
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MP = ROOT / "miniprogram-xhs"

# 小红书小程序支持的 xhs.* 同步/异步接口（本项目只用这些）
ALLOWED_API = {
    "xhs.showToast",
    "xhs.navigateTo",
    "xhs.navigateBack",
    "xhs.setStorageSync",
    "xhs.getStorageSync",
    "xhs.removeStorageSync",
    "xhs.createSelectorQuery",
    "xhs.vibrateShort",
}

problems: list[str] = []


def check_json() -> None:
    for p in sorted(MP.rglob("*.json")):
        try:
            json.loads(p.read_text(encoding="utf-8"))
        except Exception as e:
            problems.append(f"{p.relative_to(MP)}: JSON 非法（{e}）")


def check_js() -> None:
    for p in sorted(MP.rglob("*.js")):
        r = subprocess.run(["node", "--check", str(p)], capture_output=True, text=True)
        if r.returncode != 0:
            problems.append(f"{p.relative_to(MP)}: JS 语法错误\n{r.stderr.strip()}")
        text = p.read_text(encoding="utf-8")
        if re.search(r"\bwx\.", text):
            problems.append(f"{p.relative_to(MP)}: 还残留 wx.* 调用")
        for api in set(re.findall(r"\bxhs\.[A-Za-z]+", text)):
            if api not in ALLOWED_API:
                problems.append(f"{p.relative_to(MP)}: 未确认的接口 {api}")


def check_pages() -> list[str]:
    app = json.loads((MP / "app.json").read_text(encoding="utf-8"))
    pages = app.get("pages") or []
    if not pages:
        problems.append("app.json pages 为空")
    for key in ("style", "sitemapLocation", "lazyCodeLoading"):
        if key in app:
            problems.append(f"app.json 仍有微信专有字段 {key}")
    for page in pages:
        for ext in ("js", "json", "xhsml", "css"):
            if not (MP / f"{page}.{ext}").exists():
                problems.append(f"{page}.{ext} 缺失")
    return pages


def check_tree() -> None:
    for p in sorted(MP.rglob("*")):
        if p.is_file() and p.suffix in {".wxml", ".wxss"}:
            problems.append(f"{p.relative_to(MP)}: 小红书工程里不应有 {p.suffix} 文件")
    if (MP / "sitemap.json").exists():
        problems.append("sitemap.json 是微信专有配置，小红书版不应包含")


def check_xhsml(page: str) -> None:
    path = MP / f"{page}.xhsml"
    text = path.read_text(encoding="utf-8")

    if "wx:" in text:
        problems.append(f"{page}.xhsml: 指令前缀仍是 wx:")
    for attr in ("enhanced", "show-scrollbar"):
        if attr in text:
            problems.append(f"{page}.xhsml: 仍有微信专有属性 {attr}")
    if re.search(r'\s="', text):
        problems.append(f"{page}.xhsml: 有属性名被删掉、只剩 `=\"...\"` 的残片")

    stack: list[str] = []
    for m in re.finditer(r"<(/?)([a-zA-Z][\w-]*)([^>]*?)(/?)>", text):
        closing, tag, _attrs, selfclose = m.groups()
        if selfclose:
            continue
        if closing:
            if not stack or stack[-1] != tag:
                problems.append(f"{page}.xhsml: 结束标签 </{tag}> 与 <{stack[-1] if stack else '?'}> 不匹配")
                return
            stack.pop()
        else:
            stack.append(tag)
    if stack:
        problems.append(f"{page}.xhsml: 未闭合的标签 {stack}")

    js = (MP / f"{page}.js").read_text(encoding="utf-8")
    handlers = set(re.findall(r"^\s{4}([A-Za-z_]\w*)\s*\(", js, re.M))
    for m in re.finditer(r'\b(?:bind|catch)[a-z]+="([A-Za-z_]\w*)"', text):
        if m.group(1) not in handlers:
            problems.append(f"{page}.xhsml: 绑定的事件 {m.group(1)} 在 {page}.js 里没有定义")

    for m in re.finditer(r'\bsrc="([^"{}]+)"', text):
        ref = m.group(1)
        if ref.startswith(("/", "http", "data:")):
            continue
        if not (path.parent / ref).exists():
            problems.append(f"{page}.xhsml: 引用了不存在的本地资源 {ref}")


def check_assets() -> None:
    for p in sorted(MP.rglob("*.css")):
        text = p.read_text(encoding="utf-8")
        body = re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), text, flags=re.S)
        depth = 0
        line = 1
        for ch in body:
            if ch == "\n":
                line += 1
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth < 0:
                    problems.append(f"{p.relative_to(MP)}:{line}:1: 多余的 `}}`")
                    depth = 0
        if depth:
            problems.append(f"{p.relative_to(MP)}: 结尾还有 {depth} 个 `{{` 没有闭合")
        for m in re.finditer(r"url\((['\"]?)([^)'\"]+)\1\)", text):
            ref = m.group(2)
            if ref.startswith(("data:", "http", "/")):
                continue
            problems.append(f"{p.relative_to(MP)}: CSS 引用本地图片 {ref}（改用 <image>）")


def main() -> int:
    if not (MP / "app.json").exists():
        print("找不到 miniprogram-xhs/app.json，先跑 python3 scripts/port_to_xhs.py")
        return 1
    check_json()
    check_js()
    check_tree()
    pages = check_pages()
    for page in pages:
        if (MP / f"{page}.xhsml").exists():
            check_xhsml(page)
    check_assets()

    if problems:
        print(f"FAIL {len(problems)} 处问题")
        for p in problems:
            print("  - " + p)
        return 1
    size = sum(p.stat().st_size for p in MP.rglob("*") if p.is_file())
    print(f"PASS {len(pages)} 个页面 · {size / 1024:.1f} KB · 接口全部为 xhs.*")
    return 0


if __name__ == "__main__":
    sys.exit(main())
