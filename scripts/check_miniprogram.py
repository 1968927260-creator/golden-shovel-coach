"""小程序工程静态校验：配置、引用、WXML 标签与事件绑定是否都对得上。

用法：python3 scripts/check_miniprogram.py
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MP = ROOT / "miniprogram"

VOID_TAGS = {"image", "input", "icon", "switch", "slider", "textarea"}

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


def check_pages() -> list[str]:
    app = json.loads((MP / "app.json").read_text(encoding="utf-8"))
    if "lazyCodeLoading" not in app:
        problems.append("app.json 缺 lazyCodeLoading")
    pages = app.get("pages") or []
    if not pages:
        problems.append("app.json pages 为空")
    for page in pages:
        for ext in ("js", "json", "wxml", "wxss"):
            f = MP / f"{page}.{ext}"
            if not f.exists():
                problems.append(f"{page}.{ext} 缺失")
        if not (MP / f"{page}.json").exists():
            continue
        cfg = json.loads((MP / f"{page}.json").read_text(encoding="utf-8"))
        for comp in (cfg.get("usingComponents") or {}):
            problems.append(f"{page}.json: 未使用的自定义组件 {comp}（本工程无组件）")
    return pages


def local_refs(wxml: str) -> list[str]:
    refs = []
    for m in re.finditer(r'\bsrc="([^"{}]+)"', wxml):
        refs.append(m.group(1))
    for m in re.finditer(r'@import\s+"([^"]+)"', wxml):
        refs.append(m.group(1))
    return refs


def check_wxml(page: str) -> None:
    path = MP / f"{page}.wxml"
    text = path.read_text(encoding="utf-8")
    # 标签配对（wxml 里 <image/> 自闭合，其余必须成对）
    stack: list[str] = []
    for m in re.finditer(r"<(/?)([a-zA-Z][\w-]*)([^>]*?)(/?)>", text):
        closing, tag, attrs, selfclose = m.groups()
        if tag in ("block",) and selfclose:
            continue
        if selfclose:
            continue
        if closing:
            if not stack or stack[-1] != tag:
                problems.append(f"{page}.wxml: 结束标签 </{tag}> 与 <{stack[-1] if stack else '?'}> 不匹配")
                return
            stack.pop()
        else:
            stack.append(tag)
    if stack:
        problems.append(f"{page}.wxml: 未闭合的标签 {stack}")

    # 事件处理函数必须在页面 JS 中定义
    js = (MP / f"{page}.js").read_text(encoding="utf-8")
    handlers = set(re.findall(r"^\s{4}([A-Za-z_]\w*)\s*\(", js, re.M))
    for m in re.finditer(r'\b(?:bind|catch)[a-z]+="([A-Za-z_]\w*)"', text):
        name = m.group(1)
        if name not in handlers:
            problems.append(f"{page}.wxml: 绑定的事件 {name} 在 {page}.js 里没有定义")

    for ref in local_refs(text):
        if ref.startswith("/") or ref.startswith("http"):
            continue
        if "{{" in ref:
            continue
        if not (path.parent / ref).exists():
            problems.append(f"{page}.wxml: 引用了不存在的本地资源 {ref}")


def check_wxss() -> None:
    for p in sorted(MP.rglob("*.wxss")):
        text = p.read_text(encoding="utf-8")
        for m in re.finditer(r"url\((['\"]?)([^)'\"]+)\1\)", text):
            ref = m.group(2)
            if ref.startswith("data:") or ref.startswith("http") or ref.startswith("/"):
                continue
            problems.append(f"{p.relative_to(MP)}: WXSS 不应引用本地背景图 {ref}（改用 <image>）")

        # 花括号配平：多余的 } 会被开发者工具拒收（发布校验报 error at token `}`）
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
                    problems.append(f"{p.relative_to(MP)}:{line}:1: 多余的 `}}`（花括号不配平）")
                    depth = 0
        if depth:
            problems.append(f"{p.relative_to(MP)}: 结尾还有 {depth} 个 `{{` 没有闭合")


def main() -> int:
    if not (MP / "app.json").exists():
        print("找不到 miniprogram/app.json")
        return 1
    check_json()
    check_js()
    pages = check_pages()
    for page in pages:
        if (MP / f"{page}.wxml").exists():
            check_wxml(page)
    check_wxss()

    if problems:
        print(f"FAIL {len(problems)} 处问题")
        for p in problems:
            print("  - " + p)
        return 1
    size = sum(p.stat().st_size for p in MP.rglob("*") if p.is_file())
    print(f"PASS {len(pages)} 个页面 · {size / 1024:.1f} KB（含数据模块）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
