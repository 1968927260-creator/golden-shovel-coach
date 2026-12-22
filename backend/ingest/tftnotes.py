"""S19 强度榜：tftnotes.com（中文社区版本测评 + 逐局统计）。

与只用梯队评级的文章不同，这个站点每套阵容同时给出：
- 梯队（data-tier：S- / A+ / A / OP…）
- 体系均名、前四率、夺冠率、样本场次（aria-label，明确标注 Ranked 19.1c 数据）
- 主 C / 主坦 / 副 C
- 独立详情页里的完整棋盘（弈子 + 三件装备）

因此 S19 的强度榜可以同时有「梯队」和「真实统计指标」，不用留空。
抓取仍走 web_review.fetch_text（robots + 缓存 + 限速），只取阵容结构与指标，不复刻正文。
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from urllib.parse import urljoin

from .web_review import build_comp, fetch_text

HOME_URL = "https://tftnotes.com/"
TIER_FROM_SITE = {"OP": "S", "S": "S", "S-": "S", "S+": "S",
                  "A+": "A", "A": "A", "A-": "A",
                  "B+": "B", "B": "B", "B-": "B",
                  "C+": "C", "C": "C", "C-": "C"}


def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (text or "").lower())


def slug_from_key(key: str) -> str:
    """DA_19_Ahri -> ahri；DA_Akali_TrueDamage19 -> akalitruedamage。"""
    k = (key or "").replace("DA_", "").replace("TFT", "").replace("19", "")
    return _norm(k)


def build_maps(payload: dict) -> tuple[dict, dict]:
    unit_map, item_map = {}, {}
    for u in payload.get("units", []):
        slug = slug_from_key(u.get("key") or u.get("api_name") or "")
        if slug:
            unit_map[slug] = u["name"]
    for it in payload.get("items", []):
        aid = str(it.get("id") or "")
        slug = _norm(aid.split(":")[-1].replace("DA_", ""))
        if slug:
            item_map[slug] = it["name"]
    # 国服 payload 只给散件 + 部分成装；tftnotes 详情页用 TFT_Item_* 英文 slug，
    # 用本地 cdragon 缓存补齐成装中文名（仅填 payload 没有的键，不覆盖国服译名）。
    cdragon_cache = Path(__file__).resolve().parents[2] / "data" / "cache" / "cdragon_tft_zh_cn.json"
    if cdragon_cache.exists():
        try:
            data = json.loads(cdragon_cache.read_text(encoding="utf-8"))
            for it in data.get("items", []):
                api = it.get("apiName") or ""
                name = it.get("name") or ""
                if api.startswith("TFT_Item_") and not api.endswith("Radiant") and name:
                    slug = _norm(api)
                    if slug:
                        item_map.setdefault(slug, name)
        except (OSError, ValueError):
            pass
    return unit_map, item_map


def _parse_metrics(label: str) -> dict:
    out = {"avg_placement": None, "top4_rate": None, "win_rate": None, "sample_size": None}
    m = re.search(r"均名\s*([0-9.]+)", label)
    if m:
        out["avg_placement"] = float(m.group(1))
    m = re.search(r"前四\s*([0-9.]+)%", label)
    if m:
        out["top4_rate"] = round(float(m.group(1)) / 100, 3)
    m = re.search(r"夺冠率\s*([0-9.]+)%", label)
    if m:
        out["win_rate"] = round(float(m.group(1)) / 100, 3)
    m = re.search(r"([0-9.]+)([KM]?)\s*场", label)
    if m:
        n = float(m.group(1))
        mult = {"K": 1000, "M": 1000000}.get(m.group(2), 1)
        out["sample_size"] = int(n * mult)
    return out


def parse_home(html: str) -> list[dict]:
    cards = []
    for block in re.findall(r"<article[^>]*home-patch-card[^>]*>.*?</article>", html, re.S):
        tier_raw = re.search(r'data-tier="([^"]+)"', block)
        title = re.search(r"<h3[^>]*>(.*?)</h3>", block, re.S)
        href = re.search(r'<a[^>]+href="([^"]+)"', block)
        label = re.search(r'aria-label="([^"]*均名[^"]*)"', block)
        cores = re.findall(r'data-core="([^"]+)">\s*<img[^>]*title="([^"]+)"', block)
        if not (tier_raw and title and href):
            continue
        cards.append({
            "tier_raw": tier_raw.group(1).strip(),
            "name": re.sub(r"<[^>]+>", "", title.group(1)).replace("&amp;", "&").strip(),
            "guide": urljoin(HOME_URL, href.group(1).replace("&amp;", "&")),
            "metrics": _parse_metrics(label.group(1) if label else ""),
            "cores": [{"name": n, "role": r} for r, n in cores],
        })
    return cards


BOARD_IMG = re.compile(
    r'<img[^>]+src="([^"]+)"'
    r'[^>]*(?:class="([^"]*)")?',
    re.S,
)


def parse_guide(html: str, unit_map: dict, item_map: dict) -> list[dict]:
    """从详情页棋盘区解析「弈子 + 装备」。"""
    # 只在棋盘区域解析，避免把推荐栏、对照表里的头像也算进来
    start = html.find("guide-board")
    body = html[start:] if start >= 0 else html
    body = body.split("</section>")[0] if "</section>" in body else body[:200_000]

    tokens = re.findall(
        r'<img[^>]+src="/assets/(datatft/[^"]+-portrait\.(?:webp|jpg|png)|(?:compact/)?items/[^"]+\.webp)"[^>]*?(?:class="([^"]*)")?[^>]*/?>',
        body, re.S,
    )
    units: list[dict] = []
    pending: dict | None = None
    for src, cls in tokens:
        if src.startswith("datatft/"):
            slug = _norm(src.rsplit("/", 1)[-1].replace("-portrait", "").rsplit(".", 1)[0])
            name = unit_map.get(slug)
            if not name:
                pending = None
                continue
            if any(u["name"] == name for u in units):
                pending = None      # 同一页里重复出现的头像（如“下位替代”栏）不算第二只
                continue
            pending = {"name": name, "star": 2, "items": []}
            units.append(pending)
        elif "/items/" in src and pending:
            slug = _norm(src.rsplit("/", 1)[-1].rsplit(".", 1)[0])
            item = item_map.get(slug) or item_map.get(slug.replace("tftitem", ""))
            if item and item not in pending["items"] and len(pending["items"]) < 3:
                pending["items"].append(item)
    return units


def fetch_comps(season: str, ctx: dict, payload: dict, force: bool = False,
                limit: int = 30) -> dict:
    unit_map, item_map = build_maps(payload)
    errors: list[str] = []
    home = fetch_text(HOME_URL, force=force)
    if not home:
        return {"comps": [], "sources": [], "errors": ["tftnotes 首页抓取失败或被 robots.txt 拒绝"]}

    cards = parse_home(home)
    if not cards:
        return {"comps": [], "sources": [], "errors": ["tftnotes 首页未解析出阵容卡片"]}

    comps: list[dict] = []
    seen: set[str] = set()
    for card in cards:
        if len(comps) >= limit:
            break
        if card["name"] in seen:
            continue
        guide = fetch_text(card["guide"], force=force)
        board: list[dict] = []
        if guide:
            board = parse_guide(guide, unit_map, item_map)
        if len(board) < 3:
            # 详情页失败时退回「主C/主坦/副C + 确定性补位」，但会标注
            seed = [{"name": c["name"]} for c in card["cores"] if c["name"] in ctx["units"]]
            if len(seed) < 3:
                continue
            board = seed
            errors.append(f"{card['name']} 详情页阵容解析失败，退回核心三人补位")

        entry = {
            "name": card["name"],
            "tier": TIER_FROM_SITE.get(card["tier_raw"], "C"),
            "units": [u["name"] for u in board],
            "items": [],
        }
        comp = build_comp(season, "classic", entry, {"url": card["guide"], "host": "tftnotes"}, ctx)
        if not comp:
            continue

        # 用详情页的真实名单与真实指标覆盖补位结果
        real_board = [dict(u) for u in board]
        comp["board"] = real_board[:9]
        cores = [c["name"] for c in card["cores"] if c["name"] in ctx["units"]]
        if cores:
            by_name = {u["name"]: u for u in real_board}
            comp["core_units"] = [
                {"name": n, "star": by_name.get(n, {}).get("star", 2),
                 "items": by_name.get(n, {}).get("items", [])} for n in cores[:3]
            ]
        items_map = {u["name"]: u["items"] for u in real_board if u.get("items")}
        comp["items"] = items_map
        comp.update(card["metrics"])
        comp["source"] = "web-review:tftnotes"
        comp["note"] = (f"tftnotes 版本测评梯队 {card['tier_raw']} · 体系均名/前四/夺冠率为其统计口径")
        comp["variants"] = [{"label": c["role"], "change": c["name"]} for c in card["cores"]]
        seen.add(card["name"])
        comps.append(comp)

    return {"comps": comps, "sources": [{"host": "tftnotes", "url": HOME_URL}], "errors": errors}
