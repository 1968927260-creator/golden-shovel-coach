"""Python ↔ 小程序引擎对拍：同一份局面，两边算出的分数 / 核验 / 建议必须一致。

用法：
  python3 scripts/parity_check.py > /tmp/parity_py.json
  node tests/parity_check.js /tmp/parity_py.json
"""

from __future__ import annotations

import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend.engine import recommend as R  # noqa: E402
from backend.engine import score, verify  # noqa: E402

SEASON = "S19"


def load_json(raw, default):
    if not raw:
        return default
    try:
        return json.loads(raw)
    except Exception:
        return default


def load_ctx(conn) -> dict:
    units = conn.execute("SELECT * FROM units WHERE season_id=?", (SEASON,)).fetchall()
    traits = conn.execute("SELECT * FROM traits WHERE season_id=?", (SEASON,)).fetchall()
    items = conn.execute("SELECT * FROM items").fetchall()
    augments = conn.execute("SELECT * FROM augments WHERE season_id=?", (SEASON,)).fetchall()

    comps_rows = [r for r in items if (r["type"] or "") == "component"]
    by_stem = {}
    for r in comps_rows:
        stem = str(r["id"]).split("_")[-1].lower()
        prev = by_stem.get(stem)
        if prev is None or (str(r["id"]).startswith("DA_Component_")
                            and not str(prev["id"]).startswith("DA_Component_")):
            by_stem[stem] = r
    stem_by_name = {r["name"]: str(r["id"]).split("_")[-1].lower() for r in comps_rows}

    def norm(x) -> str:
        key = str(x)
        stem = stem_by_name.get(key) or key.split("_")[-1].lower()
        row = by_stem.get(stem)
        return row["name"] if row else key

    return {
        "units": {r["name"]: {"name": r["name"], "cost": r["cost"], "role": r["role"],
                              "traits": load_json(r["traits_json"], [])} for r in units},
        "traits": {r["name"]: load_json(r["thresholds_json"], []) for r in traits},
        "items": {r["name"]: {"name": r["name"], "type": r["type"],
                              "composition": [norm(c) for c in load_json(r["composition_json"], [])],
                              "unique": bool(r["unique_flag"]),
                              "canonical": norm(r["name"]) if r["type"] == "component" else r["name"]}
                  for r in items},
        "augments": {r["name"]: {"name": r["name"], "tier": r["tier"], "desc": r["desc"]}
                     for r in augments},
    }


def load_comps(conn) -> list[dict]:
    rows = conn.execute(
        "SELECT * FROM comps WHERE season_id=? AND mode=?", (SEASON, "classic")).fetchall()
    out = []
    for row in rows:
        out.append({
            "id": row["id"], "name": row["name"], "tier": row["tier"],
            "core_units": load_json(row["core_units_json"], []),
            "board": load_json(row["board_json"], []),
            "traits": load_json(row["traits_json"], []),
            "items": load_json(row["items_json"], {}),
            "variants": load_json(row["variants_json"], []),
            "avg_placement": row["avg_placement"], "top4_rate": row["top4_rate"],
            "win_rate": row["win_rate"], "sample_size": row["sample_size"],
        })
    return out


def board_units(*pairs):
    return [{"name": n, "star": s, "items": list(items)} for n, s, items in pairs]


def build_boards(comps: list[dict]) -> list[dict]:
    """一组固定局面：空盘、按阵容摆盘、超人口、装备违规、带海克斯。"""
    comp0 = comps[0]
    comp1 = comps[1] if len(comps) > 1 else comps[0]
    board0 = [{"name": u["name"], "star": u.get("star", 2), "items": u.get("items") or []}
              for u in comp1["board"]]

    return [
        {"label": "空盘 7 级 20 金", "board": {
            "level": 7, "gold": 20, "stage": "3-2", "hp": 60,
            "units": [], "bench": [], "owned_items": [], "augments": []}},
        {"label": "整盘套用 8 级", "board": {
            "level": 8, "gold": 40, "stage": "4-1", "hp": 48,
            "units": board0, "bench": [], "owned_items": ["无用大棒", "锁子甲"], "augments": []}},
        {"label": "半成品 + 海克斯", "board": {
            "level": 6, "gold": 55, "stage": "3-2", "hp": 30,
            "units": board_units(
                (comp0["core_units"][0]["name"], 1, comp0["core_units"][0].get("items") or []),
                (comp0["core_units"][-1]["name"], 1, []),
            ),
            "bench": board_units((comp0["core_units"][0]["name"], 2, [])),
            "owned_items": ["暴风大剑", "反曲之弓", "女神之泪"],
            "augments": []}},
        {"label": "超人口 5 级 9 人", "board": {
            "level": 5, "gold": 12, "stage": "2-5", "hp": 70,
            "units": board0[:9], "bench": [], "owned_items": [], "augments": []}},
        {"label": "装备违规（4 件 + 重复）", "board": {
            "level": 9, "gold": 60, "stage": "5-1", "hp": 20,
            "units": [{"name": "艾希", "star": 3,
                       "items": ["无尽之刃", "无尽之刃", "巨人杀手", "海妖之怒"]}],
            "bench": [], "owned_items": [], "augments": []}},
    ]


def pick_augments(conn) -> list[str]:
    rows = conn.execute(
        "SELECT name, desc FROM augments WHERE season_id=? AND category='combat'"
        " ORDER BY length(desc) DESC LIMIT 3", (SEASON,)).fetchall()
    return [r["name"] for r in rows]


def main() -> int:
    conn = sqlite3.connect(ROOT / "data" / "jcc.db")
    conn.row_factory = sqlite3.Row
    ctx = load_ctx(conn)
    comps = load_comps(conn)
    boards = build_boards(comps)
    augs = pick_augments(conn)
    boards[2]["board"]["augments"] = augs

    out = []
    for case in boards:
        board = case["board"]
        per_comp = {}
        for comp in comps:
            s = score.score_comp(board, comp, ctx)
            v = verify.verify(board, comp, ctx, s)
            per_comp[comp["id"]] = {
                "score": s["score"],
                "breakdown": s["breakdown"],
                "reasons": s["reasons"],
                "missing": s["missing_units"],
                "pivot": s["pivot_cost"],
                "augment_hits": s["augment_hits"],
                "verify_status": v["status"],
                "checks": v["checks"],
            }
        res = R.recommend(board, comps, ctx)
        out.append({
            "label": case["label"],
            "board": board,
            "per_comp": per_comp,
            "current_traits": res["current_traits"],
            "matches": [{"comp_id": m["comp_id"], "score": m["score"],
                         "tier": m.get("tier")} for m in res["matches"]],
            "rejected": res["rejected"],
            "advice": res["advice"],
            "notes": res["notes"],
        })

    json.dump({"augments": augs, "cases": out}, sys.stdout, ensure_ascii=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
