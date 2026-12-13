"""把微信小程序版本（miniprogram/）转换成小红书小程序版本（miniprogram-xhs/）。

小红书原生小程序与微信小程序写法高度一致，差异集中在四处：
1. 页面结构文件 .wxml -> .xhsml；样式文件 .wxss -> .css（app.wxss -> app.css）
2. 模板指令前缀 wx: -> xhs:（xhs:if / xhs:elif / xhs:else / xhs:for / xhs:key ...）
3. JS API 命名空间 wx. -> xhs.
4. app.json 去掉微信专有字段（style / sitemapLocation / lazyCodeLoading），
   去掉 sitemap.json，模板里去掉 enhanced / show-scrollbar 这类微信专有属性

用法：python3 scripts/port_to_xhs.py
产物可重复生成：每次先清空 miniprogram-xhs/ 再写。
"""

from __future__ import annotations

import json
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "miniprogram"
DST = ROOT / "miniprogram-xhs"

SKIP_DIRS = {".workbuddy", "node_modules"}
SKIP_FILES = {"sitemap.json", "project.config.json", "app.json", "app.wxss"}

# 小红书不支持 / 无意义的微信专有模板属性
DROP_ATTR_RE = re.compile(r"\s(?:enhanced|show-scrollbar)(?:=\"[^\"]*\")?(?=[\s/>])")

APP_JSON = {
    "pages": [
        "pages/index/index",
        "pages/comp/comp",
        "pages/board/board",
        "pages/recommend/recommend",
    ],
    "window": {
        "navigationBarTitleText": "阵容个性化推荐",
        "navigationBarBackgroundColor": "#0b0e14",
        "navigationBarTextStyle": "white",
        "backgroundColor": "#0b0e14",
    },
}

PROJECT_CONFIG = {
    "description": "阵容个性化推荐（S19 强度榜 / 摆盘 / 确定性推荐）· 小红书小程序版",
    "projectname": "jcc-xhs",
    "compileType": "miniprogram",
    "miniprogramRoot": "./",
    "appid": "",
    "setting": {
        "es6": True,
        "minified": True,
        "urlCheck": True,
    },
}


def convert_wxml(text: str) -> str:
    text = text.replace("wx:", "xhs:")
    text = DROP_ATTR_RE.sub("", text)
    return text


def convert_js(text: str) -> str:
    # 只替换 API 命名空间，不动字符串里的普通单词
    return re.sub(r"\bwx\.", "xhs.", text)


def convert_css(text: str) -> str:
    return text


def main() -> int:
    if not SRC.exists():
        print(f"找不到源目录 {SRC}")
        return 1
    keep_readme = (DST / "README.md").read_text(encoding="utf-8") if (DST / "README.md").exists() else None
    if DST.exists():
        shutil.rmtree(DST)
    DST.mkdir(parents=True)

    count = 0
    for path in sorted(SRC.rglob("*")):
        rel = path.relative_to(SRC)
        if any(part in SKIP_DIRS for part in rel.parts):
            continue
        if path.is_dir():
            continue
        if rel.name in SKIP_FILES:
            continue

        target = DST / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        suffix = path.suffix

        if suffix == ".wxml":
            target = target.with_suffix(".xhsml")
            target.write_text(convert_wxml(path.read_text(encoding="utf-8")), encoding="utf-8")
        elif suffix == ".wxss":
            target = target.with_suffix(".css")
            target.write_text(convert_css(path.read_text(encoding="utf-8")), encoding="utf-8")
        elif suffix == ".js":
            target.write_text(convert_js(path.read_text(encoding="utf-8")), encoding="utf-8")
        else:
            shutil.copy2(path, target)
        count += 1

    (DST / "app.json").write_text(
        json.dumps(APP_JSON, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    (DST / "app.css").write_bytes((SRC / "app.wxss").read_bytes())
    (DST / "project.config.json").write_text(
        json.dumps(PROJECT_CONFIG, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    if keep_readme:
        (DST / "README.md").write_text(keep_readme, encoding="utf-8")

    size = sum(p.stat().st_size for p in DST.rglob("*") if p.is_file())
    print(f"生成 {DST.relative_to(ROOT)}：{count + 3} 个文件 · {size / 1024:.1f} KB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
