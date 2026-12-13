"""金铲铲阵容教练 · 本地 FastAPI 服务。

接口：
- GET  /api/health               健康检查 + 数据状态
- GET  /api/seasons              赛季列表（含各模式与可用状态）
- GET  /api/comps                强度榜（可按字段排序）
- GET  /api/comps/{comp_id}      单套阵容详情
- GET  /api/units | /api/items | /api/augments   录入面板用的静态数据
- POST /api/recommend            局面 -> 推荐（确定性引擎）
- POST /api/recognize            截图 -> BoardState（本地视觉识别）
- POST /api/admin/refresh        重新采集静态数据与榜单
"""

from __future__ import annotations

import json
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import bootstrap, db, models
from .engine import recommend as recommend_engine
from .engine import rules
from .vision import recognize

FRONTEND_DIR = db.BASE_DIR / "frontend"

TIER_SQL = "CASE tier WHEN 'S' THEN 0 WHEN 'A' THEN 1 WHEN 'B' THEN 2 WHEN 'C' THEN 3 ELSE 9 END"


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.init_db()          # 幂等建表，老库升级后自动补出 events 等新表
    with db.session() as conn:
        n = conn.execute("SELECT COUNT(*) AS n FROM comps").fetchone()["n"]
    if n == 0:
        bootstrap.bootstrap()
    yield


app = FastAPI(title="金铲铲阵容教练", version="0.1", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=600)
app.add_middleware(
    CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"],
)


# ---------- 数据读取 ----------

def _row_to_comp(row) -> dict:
    return {
        "id": row["id"], "season_id": row["season_id"], "mode": row["mode"],
        "name": row["name"],
        "core_units": db.load_json(row["core_units_json"], []),
        "board": db.load_json(row["board_json"], []),
        "traits": db.load_json(row["traits_json"], []),
        "items": db.load_json(row["items_json"], {}),
        "variants": db.load_json(row["variants_json"], []),
        "avg_placement": row["avg_placement"], "top4_rate": row["top4_rate"],
        "win_rate": row["win_rate"], "sample_size": row["sample_size"],
        "tier": row["tier"], "source": row["source"], "note": row["note"],
        "source_url": row["source_url"],
    }


def _item_normalizer(rows):
    """不同赛季对同一散件译名不同（暴风之剑/暴风大剑），按 API 词干归一到最新赛季的名字。"""
    comps = [r for r in rows if (r["type"] or "") == "component"]
    by_stem: dict[str, dict] = {}
    for r in comps:
        stem = str(r["id"]).split("_")[-1].lower()
        prev = by_stem.get(stem)
        if prev is None or (str(r["id"]).startswith("DA_Component_")
                            and not str(prev["id"]).startswith("DA_Component_")):
            by_stem[stem] = r
    stem_by_name = {r["name"]: str(r["id"]).split("_")[-1].lower() for r in comps}

    def norm(x) -> str:
        key = str(x)
        stem = stem_by_name.get(key) or key.split("_")[-1].lower()
        row = by_stem.get(stem)
        return row["name"] if row else key

    return norm, by_stem


def load_ctx(season: str) -> dict:
    with db.session() as conn:
        units = conn.execute("SELECT * FROM units WHERE season_id=?", (season,)).fetchall()
        traits = conn.execute("SELECT * FROM traits WHERE season_id=?", (season,)).fetchall()
        items = conn.execute("SELECT * FROM items").fetchall()
        augments = conn.execute("SELECT * FROM augments WHERE season_id=?", (season,)).fetchall()
    if not units:
        raise HTTPException(404, f"{season} 的静态数据暂未接入")
    norm_item, _ = _item_normalizer(items)
    return {
        "units": {r["name"]: {"name": r["name"], "cost": r["cost"], "role": r["role"],
                              "traits": db.load_json(r["traits_json"], [])} for r in units},
        "traits": {r["name"]: db.load_json(r["thresholds_json"], []) for r in traits},
        "items": {r["name"]: {"name": r["name"], "type": r["type"],
                              "composition": [norm_item(c) for c in db.load_json(r["composition_json"], [])],
                              "unique": bool(r["unique_flag"]),
                              "canonical": norm_item(r["name"]) if r["type"] == "component" else r["name"]}
         for r in items},
        "augments": {r["name"]: {"name": r["name"], "tier": r["tier"], "desc": r["desc"]}
                     for r in augments},
    }


def load_comps(season: str, mode: str = "classic") -> list[dict]:
    with db.session() as conn:
        rows = conn.execute(
            "SELECT * FROM comps WHERE season_id=? AND mode=?", (season, mode)).fetchall()
    return [_row_to_comp(r) for r in rows]


# ---------- 基础接口 ----------

@app.get("/api/health")
def health():
    with db.session() as conn:
        comps = conn.execute("SELECT COUNT(*) AS n FROM comps").fetchone()["n"]
        units = conn.execute("SELECT COUNT(*) AS n FROM units").fetchone()["n"]
    return {"status": "ok", "comps": comps, "units": units,
            "vision": recognize.capability()}


@app.get("/api/seasons")
def seasons():
    with db.session() as conn:
        srows = conn.execute("SELECT * FROM seasons ORDER BY id DESC").fetchall()
        modrows = conn.execute("SELECT * FROM modes").fetchall()
        counts = {r["season_id"]: r["n"] for r in conn.execute(
            "SELECT season_id, COUNT(*) AS n FROM comps WHERE mode='classic' GROUP BY season_id")}
        src = {r["season_id"]: r["source"] for r in conn.execute(
            "SELECT season_id, source FROM comps WHERE mode='classic' GROUP BY season_id")}
    modes_by_season: dict[str, list] = {}
    for m in modrows:
        modes_by_season.setdefault(m["season_id"], []).append({
            "code": m["code"], "name": m["name"], "status": m["status"], "note": m["note"],
        })
    out = []
    for s in srows:
        out.append({
            "id": s["id"], "name": s["name"], "version": s["version"],
            "data_status": s["data_status"], "updated_at": s["updated_at"],
            "unit_count": None, "comp_count": counts.get(s["id"], 0),
            "rank_source": src.get(s["id"]),
            "modes": sorted(modes_by_season.get(s["id"], []), key=lambda m: m["status"] != "ready"),
        })
    return out


@app.get("/api/comps")
def comps(season: str = Query("S18"), mode: str = "classic",
          sort: str = "tier", order: str = "asc", limit: int = 50):
    allowed = {
        "tier": TIER_SQL, "avg_placement": "avg_placement", "top4_rate": "top4_rate",
        "win_rate": "win_rate", "sample_size": "sample_size", "name": "name",
    }
    if sort not in allowed:
        raise HTTPException(400, f"不支持的排序字段：{sort}")
    direction = "DESC" if order.lower() == "desc" else "ASC"
    col = allowed[sort]
    with db.session() as conn:
        rows = conn.execute(
            f"SELECT * FROM comps WHERE season_id=? AND mode=? ORDER BY {col} {direction} LIMIT ?",
            (season, mode, limit)).fetchall()
    return {"season": season, "mode": mode, "sort": sort, "order": order,
            "comps": [_row_to_comp(r) for r in rows]}


@app.get("/api/comps/{comp_id}")
def comp_detail(comp_id: str):
    with db.session() as conn:
        row = conn.execute("SELECT * FROM comps WHERE id=?", (comp_id,)).fetchone()
    if not row:
        raise HTTPException(404, "阵容不存在")
    return _row_to_comp(row)


@app.get("/api/units")
def units(season: str = "S18"):
    with db.session() as conn:
        rows = conn.execute("SELECT * FROM units WHERE season_id=? ORDER BY cost, name", (season,)).fetchall()
    return [{"name": r["name"], "cost": r["cost"], "role": r["role"],
             "traits": db.load_json(r["traits_json"], [])} for r in rows]


@app.get("/api/items")
def items(season: str = "S18"):
    with db.session() as conn:
        rows = conn.execute(
            "SELECT * FROM items WHERE season_id IS NULL OR season_id=? ORDER BY type, name",
            (season,)).fetchall()
    norm_item, by_stem = _item_normalizer(rows)
    out: list[dict] = []
    seen: set[str] = set()
    canonical_names = {r["name"] for r in by_stem.values()}
    icon_by_name = {r["name"]: (r["icon"] or "") for r in rows}
    for r in rows:
        if r["type"] == "component" and r["name"] not in canonical_names:
            continue                              # 旧译名散件不进下拉，统一显示最新名
        if r["name"] in seen:
            continue
        seen.add(r["name"])
        icon = r["icon"] if "icon" in r.keys() else ""
        if not icon and r["type"] == "component":
            icon = icon_by_name.get(norm_item(r["name"]), "")
        out.append({"name": r["name"], "type": r["type"],
                    "composition": [norm_item(c) for c in db.load_json(r["composition_json"], [])],
                    "icon": icon or ""})
    return out


@app.get("/api/augments")
def augments(season: str = "S18"):
    with db.session() as conn:
        rows = conn.execute("SELECT * FROM augments WHERE season_id=? ORDER BY name", (season,)).fetchall()
    return [{"name": r["name"], "tier": r["tier"], "desc": r["desc"],
             "icon": r["icon"] or "", "category": r["category"] or "other"} for r in rows]


@app.get("/api/traits")
def traits(season: str = "S18"):
    with db.session() as conn:
        rows = conn.execute("SELECT * FROM traits WHERE season_id=? ORDER BY name", (season,)).fetchall()
    return [{"name": r["name"], "thresholds": db.load_json(r["thresholds_json"], []),
             "desc": r["desc"], "icon": r["icon"] or "",
             "levels": db.load_json(r["levels_json"], {}),
             "intro": r["intro"] or r["desc"] or ""} for r in rows]


# ---------- 推荐 ----------

@app.post("/api/recommend")
def recommend(board: models.BoardState):
    ctx = load_ctx(board.season)
    comps_list = load_comps(board.season, board.mode)
    if not comps_list:
        return JSONResponse(status_code=200, content={
            "season": board.season, "mode": board.mode, "engine": "deterministic-v1",
            "board": board.model_dump(), "current_traits": [], "matches": [],
            "advice": {"d_or_level": "数据未接入", "d_or_level_reason": "该模式榜单暂未接入",
                       "item_priority": [], "tempo": [], "augments": [], "pivots": []},
            "notes": ["该赛季/模式的强度榜暂未接入，请先刷新数据"],
            "data_status": "missing",
        })

    result = recommend_engine.recommend(board.model_dump(), comps_list, ctx)
    result.update({"season": board.season, "mode": board.mode, "engine": "deterministic-v1",
                   "board": board.model_dump()})

    # 记录一次请求，便于本地复盘
    with db.session() as conn:
        conn.execute(
            "INSERT INTO recommendation_logs (created_at,season_id,board_json,result_json) VALUES (?,?,?,?)",
            (datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"), board.season,
             db.dump_json(board.model_dump()),
             db.dump_json({"matches": [m["name"] for m in result["matches"]]})),
        )
        # 服务端埋点：推荐请求本身就是最关键的漏斗入口，不依赖客户端上报
        top = result["matches"][0] if result.get("matches") else None
        _write_events(conn, [{
            "name": "recommend_served",
            "props": {"season": board.season, "mode": board.mode,
                      "units": len(board.units), "level": board.level,
                      "top_comp": top["name"] if top else None,
                      "top_score": round(top["score"], 1) if top else None,
                      "matches": len(result.get("matches") or [])},
            "session_id": None,
            "source": "server",
        }])
    return result


# ---------- 埋点 ----------

EVENT_NAMES = {
    "app_open",          # 页面打开
    "board_change",      # 摆盘/增删单位
    "recommend_click",   # 点了"推荐"
    "apply_comp",        # 采纳某套阵容（一键摆盘）
    "equip_item",        # 给单位装装备
    "augment_pick",      # 选择海克斯
    "recognize_upload",  # 上传截图识别
    "share_card",        # 生成战绩分享卡
}


def _write_events(conn, rows: list[dict]) -> int:
    now = datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")
    conn.executemany(
        "INSERT INTO events (created_at,name,session_id,props_json,source) VALUES (?,?,?,?,?)",
        [(now, r["name"], r.get("session_id"), db.dump_json(r.get("props") or {}), r.get("source", "web"))
         for r in rows],
    )
    return len(rows)


@app.post("/api/track")
def track(batch: models.TrackBatch):
    """客户端埋点入口。白名单外的名字只记不报错，方便先埋点后治理。"""
    events = batch.events
    if not events:
        return {"ok": True, "accepted": 0}
    rows = [{"name": e.name, "props": e.props, "session_id": batch.session_id,
             "source": batch.source} for e in events]
    with db.session() as conn:
        accepted = _write_events(conn, rows)
    return {"ok": True, "accepted": accepted,
            "unknown": sorted({e.name for e in events if e.name not in EVENT_NAMES})}


@app.get("/api/stats/events")
def stats_events(days: int = Query(7, ge=1, le=90)):
    """近 N 天的埋点聚合：每个事件的出现次数、独立会话数、最近一次时间。"""
    since = (datetime.now(timezone.utc).astimezone() - timedelta(days=days)).isoformat(timespec="seconds")
    with db.session() as conn:
        rows = conn.execute(
            """SELECT name, COUNT(*) AS n, COUNT(DISTINCT session_id) AS sessions, MAX(created_at) AS last_at
               FROM events WHERE created_at >= ? GROUP BY name ORDER BY n DESC""",
            (since,),
        ).fetchall()
        total = conn.execute("SELECT COUNT(*) AS n FROM events WHERE created_at >= ?", (since,)).fetchone()["n"]
    return {"days": days, "since": since, "total": total,
            "events": [{"name": r["name"], "count": r["n"], "sessions": r["sessions"], "last_at": r["last_at"]}
                       for r in rows]}


# ---------- 截图识别 ----------

@app.post("/api/recognize")
async def recognize_api(file: UploadFile = File(...), season: str = Form("S18")):
    data = await file.read()
    if len(data) > 12 * 1024 * 1024:
        raise HTTPException(413, "图片过大，请压缩后再传（建议 1920×1080 PNG）")
    ctx = load_ctx(season)
    return recognize.recognize_bytes(data, season, ctx)


# ---------- 运维 ----------

@app.post("/api/admin/refresh")
def refresh(season: str | None = None, force_review: bool = True):
    report = bootstrap.bootstrap(force_review=force_review)
    return report


# ---------- 图标 ----------

_ICON_CACHE: dict[str, dict[str, str]] = {}


@app.get("/api/icon")
def icon(season: str, name: str):
    if season not in _ICON_CACHE:
        path = db.DATA_DIR / "templates" / "manifest.json"
        manifest = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
        _ICON_CACHE[season] = {v: k for k, v in manifest.get(season, {}).items()}
    filename = _ICON_CACHE[season].get(name)
    if not filename:
        raise HTTPException(404, "没有该弈子的头像")
    file_path = db.DATA_DIR / "templates" / season / filename
    if not file_path.exists():
        raise HTTPException(404, "头像文件缺失")
    return FileResponse(str(file_path), media_type="image/png",
                        headers={"Cache-Control": "public, max-age=86400"})


# ---------- 前端 ----------

if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")

    @app.get("/")
    def index():
        return FileResponse(str(FRONTEND_DIR / "index.html"))
    
