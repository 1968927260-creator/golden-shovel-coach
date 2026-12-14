"""把 S19 静态数据与强度榜导出成小程序可直接 require 的数据模块。

来源：
- data/fixtures/static_S19.json  英雄（含官方头像 CDN 直链）
- data/jcc.db                    羁绊档位文本 / 装备（含图标）/ 海克斯 / 阵容榜

输出：miniprogram/data/season.js   module.exports = { meta, units, traits, items, augments, comps }

榜单口径：comps 的 rank / trend / prevRank 来自 data/tierlist/S19/latest.json
（scripts/refresh_tierlist.py 每日生成），没有该文件时退回按梯队排序、trend 全部 keep。

只在两处做加工：清理官方文本里的 HTML 标签与 %i:scaleX% 图标占位符；
其余字段保持原样，方便与 Python 端规则逐字段对拍。
"""

from __future__ import annotations

import json
import re
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "miniprogram" / "data" / "season.js"
SEASON = "S19"

ICON_WORD = {
    "scaleArmor": "护甲", "scaleMR": "魔抗", "scaleAD": "攻击力", "scaleAP": "法强",
    "scaleAS": "攻速", "scaleCrit": "暴击", "scaleMana": "法力", "scaleHP": "生命值",
    "scaleRange": "射程", "scaleArmorPen": "护甲穿透", "scaleOmnivamp": "全能吸血",
    "scaleDamageAmp": "伤害增幅", "scaleDamageReduction": "伤害减免",
}


def clean_text(text: str | None) -> str:
    if not text:
        return ""
    s = re.sub(r"<[^>]+>", " ", str(text))
    s = re.sub(r"%i:([A-Za-z]+)%", lambda m: ICON_WORD.get(m.group(1), ""), s)
    s = re.sub(r"%%.{0,2}%", "%", s)
    s = s.replace("护甲魔抗", "护甲和魔抗").replace("攻击力法强", "攻击力和法强")
    return re.sub(r"\s+", " ", s).strip()


def load_static() -> dict:
    path = ROOT / "data" / "fixtures" / f"static_{SEASON}.json"
    return json.loads(path.read_text(encoding="utf-8"))


def build_units(static: dict) -> list[dict]:
    out = []
    for u in static["units"]:
        out.append({
            "name": u["name"],
            "cost": int(u.get("cost") or 1),
            "role": u.get("role") or "",
            "traits": list(u.get("traits") or []),
            "icon": u.get("icon") or "",
        })
    return out


def build_traits(conn, static: dict) -> list[dict]:
    # fixture 提供 kind，DB 提供档位阈值 / 官方图标 / 各档效果原文
    kind_map = {t["name"]: t.get("kind") for t in static["traits"]}
    threshold_map = {t["name"]: t.get("thresholds") for t in static["traits"]}
    out = []
    rows = conn.execute(
        "SELECT name, thresholds_json, levels_json, desc, icon, intro FROM traits WHERE season_id=?",
        (SEASON,),
    ).fetchall()
    for r in rows:
        thresholds = json.loads(r["thresholds_json"] or "[]") or threshold_map.get(r["name"]) or []
        levels = json.loads(r["levels_json"] or "{}")
        out.append({
            "name": r["name"],
            "kind": kind_map.get(r["name"]) or "",
            "thresholds": [int(x) for x in thresholds],
            "levels": {str(k): clean_text(v) for k, v in levels.items() if str(k).isdigit()},
            "desc": clean_text(r["desc"]),
            "icon": r["icon"] or "",
        })
    out.sort(key=lambda t: (-len(t["thresholds"]), t["name"]))
    return out


def build_items(conn, static: dict) -> list[dict]:
    # 客户端两套命名：散件是 DA_Component_X，成装 formula 引用 TFT_Item_X，按词干对齐
    zh_by_stem: dict[str, str] = {}
    for it in static["items"]:
        if it["type"] != "component":
            continue
        api = it.get("id") or ""
        for stem in (
            api.replace("DA_Component_", "").lower(),
            api.replace("TFT_Item_", "").lower(),
        ):
            if stem:
                zh_by_stem[stem] = it["name"]
    component_names = {it["name"] for it in static["items"] if it["type"] == "component"}

    def to_zh(ref: str) -> str | None:
        if ref in component_names:          # 库里已经是中文散件名
            return ref
        stem = ref.replace("TFT_Item_", "").replace("DA_Component_", "").lower()
        return zh_by_stem.get(stem)

    out = []
    rows = conn.execute(
        "SELECT name, type, composition_json, icon, unique_flag, desc FROM items"
        " WHERE type IN ('component','completed') ORDER BY type, name"
    ).fetchall()
    seen = set()
    for r in rows:
        name = r["name"]
        if name in seen:
            continue
        # 兼容历史赛季的重复散件名（暴风之剑 / 暴风大剑），只保留当前赛季有图标的那个
        if r["type"] == "component" and name not in component_names and not r["icon"]:
            continue
        raw = json.loads(r["composition_json"] or "[]")
        comp = [to_zh(x) for x in raw]
        if r["type"] == "completed":
            if len(raw) != 2 or any(c is None for c in comp):
                continue
        else:
            comp = []
        seen.add(name)
        out.append({
            "name": name,
            "type": r["type"],
            "composition": comp,
            "icon": r["icon"] or "",
            "unique": bool(r["unique_flag"]),
            "desc": clean_text(r["desc"]),
        })
    return out


def build_augments(conn) -> list[dict]:
    out = []
    for r in conn.execute(
        "SELECT name, tier, category, icon, desc FROM augments WHERE season_id=?"
        " ORDER BY tier, category, name",
        (SEASON,),
    ):
        out.append({
            "name": r["name"],
            "tier": r["tier"] or "silver",
            "category": r["category"] or "other",
            "icon": r["icon"] or "",
            "desc": clean_text(r["desc"]),
        })
    return out


def grade_of(note: str, tier: str) -> str:
    """从测评备注里取出细分梯队（S+ / S / S- / A+ / A / A- …）。

    源站给的 tier 只有 S/A/B/C 粗档，细分标记写在备注里；取不到就退回粗档。
    """
    text = note or ""
    m = re.search(r"梯队\s*([SABCD])\s*([+\-])?", text)
    if not m:
        m = re.search(r"([SABCD])\s*([+\-])", text)
    if m:
        return m.group(1) + (m.group(2) or "")
    return tier if tier in ("S", "A", "B", "C", "D") else "C"


# 细分梯队 -> T 档位：S+/S=T0、S-=T0.5、A+/A=T1、A-=T1.5 …
GRADE_RANK = {
    "S+": 0.0, "S": 0.0, "S-": 0.5,
    "A+": 1.0, "A": 1.0, "A-": 1.5,
    "B+": 2.0, "B": 2.0, "B-": 2.5,
    "C+": 3.0, "C": 3.0, "C-": 3.5,
    "D": 4.0,
}


def tier_rank(grade: str) -> float:
    return GRADE_RANK.get(grade, 3.0)


def tier_label(rank: float) -> str:
    return "T%g" % rank


TIERLIST_LATEST = ROOT / "data" / "tierlist" / SEASON / "latest.json"


def load_tier_snapshot() -> dict:
    """读取每日榜单快照（缺失时返回空，导出仍可用）。"""
    if not TIERLIST_LATEST.exists():
        return {}
    try:
        return json.loads(TIERLIST_LATEST.read_text(encoding="utf-8"))
    except Exception:
        return {}


def attach_rank(comps: list[dict], snapshot: dict) -> list[dict]:
    """给每套阵容补上今日排名与趋势：rank / prevRank / rankDelta / trend / avgDelta。"""
    snap_comps = snapshot.get("comps") or []
    by_id = {c["id"]: c for c in snap_comps}
    by_name = {c["name"]: c for c in snap_comps}
    ordered = sorted(comps, key=lambda c: (c["tierRank"], c["name"]))
    for i, c in enumerate(ordered, start=1):
        s = by_id.get(c["id"]) or by_name.get(c["name"])
        c["rank"] = s.get("rank") if s and s.get("rank") else i
        c["prevRank"] = (s or {}).get("prevRank")
        c["rankDelta"] = (s or {}).get("rankDelta")
        c["trend"] = (s or {}).get("trend") or "keep"
        c["avgDelta"] = (s or {}).get("avgDelta")
    return sorted(ordered, key=lambda c: c["rank"])


def build_comps(conn, unit_names: set[str]) -> list[dict]:
    out = []
    for r in conn.execute("SELECT * FROM comps WHERE season_id=? AND mode='classic'", (SEASON,)):
        board = [u for u in json.loads(r["board_json"] or "[]") if u.get("name") in unit_names]
        if not board:
            continue
        grade = grade_of(r["note"], r["tier"] or "")
        rank = tier_rank(grade)
        out.append({
            "id": r["id"],
            "name": r["name"],
            "tier": r["tier"] or "",
            "grade": grade,
            "tierRank": rank,
            "tierLabel": tier_label(rank),
            "core_units": json.loads(r["core_units_json"] or "[]"),
            "board": board,
            "traits": json.loads(r["traits_json"] or "[]"),
            "items": json.loads(r["items_json"] or "{}"),
            "variants": json.loads(r["variants_json"] or "[]"),
            "avg_placement": r["avg_placement"],
            "top4_rate": r["top4_rate"],
            "win_rate": r["win_rate"],
            "sample_size": r["sample_size"],
            "note": r["note"] or "",
            "source": r["source"] or "",
            "source_url": r["source_url"] or "",
        })
    out.sort(key=lambda c: (c["tierRank"], c["name"]))
    return out


def main() -> int:
    static = load_static()
    conn = sqlite3.connect(ROOT / "data" / "jcc.db")
    conn.row_factory = sqlite3.Row

    units = build_units(static)
    traits = build_traits(conn, static)
    items = build_items(conn, static)
    augments = build_augments(conn)
    comps = build_comps(conn, {u["name"] for u in units})
    snapshot = load_tier_snapshot()
    comps = attach_rank(comps, snapshot)

    missing_icons = [i["name"] for i in items if not i["icon"]]
    payload = {
        "meta": {
            "season": SEASON,
            "label": static.get("label") or SEASON,
            "clientVersion": (static.get("meta") or {}).get("client_version") or "",
            "staticSource": "game.gtimg.cn chess/race/job/equip/hex",
            "rankSource": "tftnotes 版本测评榜（转载口径）",
            "rankUpdatedAt": (snapshot.get("meta") or {}).get("fetchedAt") or "",
            "rankDate": (snapshot.get("meta") or {}).get("date") or "",
            "rankDiff": (snapshot.get("meta") or {}).get("diff") or {},
            "rankWeeklyHint": "榜单每日刷新；线上版本按变化幅度提审",
            "generatedAt": datetime.now().strftime("%Y-%m-%d %H:%M"),
            "counts": {
                "units": len(units), "traits": len(traits),
                "items": len(items), "augments": len(augments), "comps": len(comps),
            },
        },
        "units": units,
        "traits": traits,
        "items": items,
        "augments": augments,
        "comps": comps,
    }

    OUT.parent.mkdir(parents=True, exist_ok=True)
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    OUT.write_text(
        "// 由 scripts/export_miniprogram_data.py 生成，请勿手工修改\n"
        "module.exports = " + body + ";\n",
        encoding="utf-8",
    )

    size = OUT.stat().st_size
    print(f"wrote {OUT.relative_to(ROOT)}  {size / 1024:.1f} KB")
    print(f"units={len(units)} traits={len(traits)} items={len(items)} augments={len(augments)} comps={len(comps)}")
    if missing_icons:
        print(f"items without icon ({len(missing_icons)}): {', '.join(missing_icons)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
