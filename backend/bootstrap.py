"""启动引导：建库 -> 静态数据入库 -> 模式注册 -> 强度榜入库 -> 快照。

数据源分工：
- S19（棱彩音乐盛典）：国服官方 CDN game.gtimg.cn 的 chess/race/job/equip；
  强度榜取 tftnotes 的版本测评（梯队 + 体系均名/前四率/夺冠率/样本）。
- S17/S18：CommunityDragon 的 zh_cn 静态数据 + 中文测评文章梯队。
- 全链路失败才回退示例榜（comps_demo），并在接口里标注「示例数据」。

推荐引擎只消费标准化的 comps 表，不关心榜单来源（强度榜与推荐逻辑解耦）。
"""

from __future__ import annotations

from datetime import datetime, timezone

from . import db
from .ingest import cdragon, gtimg, tftnotes, web_review
from .seed import comps_demo

MODE_DEFS = {
    "classic": ("经典模式（排位）", "ready", "最常用通道，梯队榜取自版本公开测评"),
    "frenzy": ("狂暴模式", "developing", "节奏更快、经济曲线不同，榜单暂未接入"),
    "double": ("双人作战", "developing", "组队共享棋子，需要配合阵容，榜单暂未接入"),
    "carnival": ("无尽狂欢", "developing", "特殊玩法规则，榜单暂未接入"),
}

CDRAGON_SEASONS = ("S17", "S18")


def _now() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def _ctx(payload: dict) -> dict:
    return {
        "units": {u["name"]: u for u in payload.get("units", [])},
        "traits": {t["name"]: t["thresholds"] for t in payload.get("traits", [])},
        "items": {i["name"]: i for i in payload.get("items", [])},
    }


def _upsert_modes(conn, season: str, status_override: str | None = None) -> None:
    for code, (name, status, note) in MODE_DEFS.items():
        st = status if status_override is None else status_override
        conn.execute(
            "INSERT OR REPLACE INTO modes (id,season_id,code,name,status,note) VALUES (?,?,?,?,?,?)",
            (f"{season}:{code}", season, code, name, st, note),
        )


def insert_comps(conn, season: str, snapshot_id: str | None, comps: list[dict],
                 mode: str = "classic") -> int:
    conn.execute("DELETE FROM comps WHERE season_id=? AND mode=?", (season, mode))
    for c in comps:
        conn.execute(
            "INSERT OR REPLACE INTO comps (id,season_id,snapshot_id,name,core_units_json,board_json,"
            "traits_json,items_json,variants_json,avg_placement,top4_rate,win_rate,sample_size,tier,"
            "source,note,mode,source_url) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (c["id"], season, snapshot_id, c["name"], db.dump_json(c["core_units"]),
             db.dump_json(c["board"]), db.dump_json(c["traits"]), db.dump_json(c["items"]),
             db.dump_json(c["variants"]), c.get("avg_placement"), c.get("top4_rate"),
             c.get("win_rate"), c.get("sample_size"), c.get("tier"), c.get("source"),
             c.get("note"), mode, c.get("source_url")),
        )
    return len(comps)


def _fallback(season: str, ctx: dict) -> list[dict]:
    return comps_demo.build_comps(
        season, list(ctx["units"].values()),
        [{"name": k, "thresholds": v} for k, v in ctx["traits"].items()],
        list(ctx["items"].values()))


def _bootstrap_s19(conn, force_static: bool, force_review: bool) -> dict:
    try:
        payload, source = gtimg.load_static(force=force_static)
    except Exception as exc:
        conn.execute(
            "INSERT OR REPLACE INTO seasons (id,name,set_number,version,source,data_status,updated_at)"
            " VALUES (?,?,?,?,?,?,?)",
            ("S19", gtimg.LABEL, 19, None, None, "missing", _now()))
        _upsert_modes(conn, "S19", status_override="developing")
        return {"S19": {"data_status": "missing", "comps": 0, "error": str(exc)[:120]}}

    snapshot_id = gtimg.upsert(conn, payload, source)
    gtimg.ensure_templates(payload)
    _upsert_modes(conn, "S19")
    ctx = _ctx(payload)

    review = tftnotes.fetch_comps("S19", ctx, payload, force=force_review)
    if review["comps"]:
        comps, rank_source = review["comps"], "web-review:tftnotes"
    else:
        comps, rank_source = _fallback("S19", ctx), "demo-seed"

    n = insert_comps(conn, "S19", snapshot_id, comps, mode="classic")
    return {"S19": {
        "units": len(payload.get("units", [])),
        "traits": len(payload.get("traits", [])),
        "items": len(payload.get("items", [])),
        "augments": len(payload.get("augments", [])),
        "comps": n,
        "rank_source": rank_source,
        "static_source": source,
        "snapshot": snapshot_id,
        "sources": [s["host"] for s in review["sources"]],
        "errors": review["errors"][:3],
    }}


def _bootstrap_cdragon(conn, force_static: bool, force_review: bool) -> dict:
    report: dict[str, dict] = {}
    try:
        data, source = cdragon.load_static(force=force_static)
    except Exception:
        data, source = {"seasons": {}}, "missing"

    for season in CDRAGON_SEASONS:
        payload = data["seasons"].get(season)
        existing_units = conn.execute(
            "SELECT COUNT(*) AS n FROM units WHERE season_id=?", (season,)).fetchone()["n"]
        existing_comps = conn.execute(
            "SELECT COUNT(*) AS n FROM comps WHERE season_id=? AND mode='classic'", (season,)).fetchone()["n"]

        if payload is None and existing_units and existing_comps:
            # 离线且已有数据：保留原样，不重抓
            _upsert_modes(conn, season)
            report[season] = {"units": existing_units, "comps": existing_comps,
                              "rank_source": "cached", "static_source": "cached"}
            continue

        if payload is None:
            continue

        snapshot_id = cdragon.upsert_season(conn, season, payload, source)
        _upsert_modes(conn, season)
        ctx = _ctx(payload)

        if existing_comps and not force_review:
            comps, rank_source, sources, errors = [], "cached", [], []
            n = existing_comps
        else:
            review = web_review.refresh_season(season, ctx, force=force_review)
            if review["comps"]:
                comps, rank_source = review["comps"], "web-review"
            else:
                comps, rank_source = _fallback(season, ctx), "demo-seed"
            n = insert_comps(conn, season, snapshot_id, comps, mode="classic")
            sources = [s["host"] for s in review["sources"]]
            errors = review["errors"][:3]

        report[season] = {
            "units": len(payload.get("units", [])),
            "traits": len(payload.get("traits", [])),
            "items": len(payload.get("items", [])),
            "augments": len(payload.get("augments", [])),
            "comps": n,
            "rank_source": rank_source,
            "static_source": source,
            "snapshot": snapshot_id,
            "sources": sources,
            "errors": errors,
        }
    return report


def bootstrap(force_static: bool = False, force_review: bool = False) -> dict:
    db.init_db()
    report: dict[str, dict] = {}
    with db.session() as conn:
        # 先跑 S17/S18：cdragon 会清空 season_id IS NULL 的通用装备池，S19 必须最后写
        report.update(_bootstrap_cdragon(conn, force_static, force_review))
        report.update(_bootstrap_s19(conn, force_static, force_review))

        for season in CDRAGON_SEASONS:
            if season in report:
                continue
            conn.execute(
                "INSERT OR REPLACE INTO seasons (id,name,set_number,version,source,data_status,updated_at)"
                " VALUES (?,?,?,?,?,?,?)",
                (season, cdragon.SEASON_LABELS.get(season, season),
                 int(season[1:]) if season[1:].isdigit() else None, None, None, "missing", _now()))
            _upsert_modes(conn, season, status_override="developing")
            report[season] = {"data_status": "missing", "comps": 0}

    return {"generated_at": _now(), "seasons": report}
