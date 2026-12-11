"""真实静态数据接入：CommunityDragon（Riot 官方公开 CDN）。

- 只拉取一次的元数据文件（zh_cn），裁剪成本地 fixture，之后离线可用。
- 输出严格按「赛季 + 版本」归档，写入 SQLite 快照。
- 该数据源仅提供英雄 / 羁绊 / 装备 / 海克斯等静态定义，不含强度榜。
  强度榜另见 remote_comps.py 与 demo comps。
"""

from __future__ import annotations

import hashlib
import json
import time
from datetime import datetime, timezone
from pathlib import Path

import httpx

from .. import db

CDRAGON_BASE = "https://raw.communitydragon.org/latest"
CDRAGON_URL = f"{CDRAGON_BASE}/cdragon/tft/zh_cn.json"
CACHE_DIR = db.DATA_DIR / "cache"
CACHE_FILE = CACHE_DIR / "cdragon_tft_zh_cn.json"
CACHE_TTL = 6 * 3600

# 目标赛季 -> CDN 内部的 set key
SEASON_SET_KEYS = {"S17": "17", "S18": "18"}
SEASON_LABELS = {"S17": "S17 赛季", "S18": "S18 赛季"}
# 赛季专属 apiName 前缀
SEASON_PREFIXES = {"S17": ("TFT17_",), "S18": ("DA_", "TFT18_")}

COMPONENTS = {
    "TFT_Item_BFSword": "暴风之剑",
    "TFT_Item_RecurveBow": "反曲之弓",
    "TFT_Item_NeedlesslyLargeRod": "无用大棒",
    "TFT_Item_TearOfTheGoddess": "女神之泪",
    "TFT_Item_ChainVest": "锁子甲",
    "TFT_Item_NegatronCloak": "负极斗篷",
    "TFT_Item_GiantsBelt": "巨人腰带",
    "TFT_Item_SparringGloves": "拳套",
    "TFT_Item_Spatula": "金铲铲",
    "TFT_Item_FryingPan": "煎锅",
}
SPATULA_LIKE = {"TFT_Item_Spatula", "TFT_Item_FryingPan"}


def _now() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def _download(force: bool = False) -> dict:
    """下载（带本地缓存与 TTL），返回原始 json。"""
    if not force and CACHE_FILE.exists() and time.time() - CACHE_FILE.stat().st_mtime < CACHE_TTL:
        return json.loads(CACHE_FILE.read_text(encoding="utf-8"))

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    with httpx.Client(timeout=90, follow_redirects=True,
                      headers={"User-Agent": "jcc-comp-coach/0.1 (local personal use)"}) as client:
        resp = client.get(CDRAGON_URL)
        resp.raise_for_status()
        raw = resp.json()
    CACHE_FILE.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
    return raw


def _thresholds(trait: dict) -> list[int]:
    vals = []
    for eff in trait.get("effects") or []:
        n = eff.get("minUnits")
        if isinstance(n, int) and 1 <= n <= 12:
            vals.append(n)
    return sorted(set(vals))


def _is_season_api(api: str, season: str) -> bool:
    return any(api.startswith(p) for p in SEASON_PREFIXES.get(season, ()))


def _infer_role(stats: dict) -> str:
    """官方数据里部分赛季（如开发中的 Set）缺 role 字段，用基础属性做确定性兜底推断。"""
    hp = float(stats.get("hp") or 0)
    dmg = float(stats.get("damage") or 0)
    mana = float(stats.get("mana") or 0)
    if hp >= 900:
        return "Tank"
    if dmg >= 55:
        return "ADCarry"
    if mana >= 75:
        return "APCarry"
    return "Support"


def slim(raw: dict) -> dict:
    """把 24MB 的原始文件裁剪成只含目标赛季的轻量结构。"""
    all_items = {i.get("apiName"): i for i in raw.get("items", []) if i.get("apiName")}
    out: dict = {"seasons": {}}

    for season, key in SEASON_SET_KEYS.items():
        s = raw["sets"].get(key)
        if not s:
            continue
        units, traits, items, augments = [], [], [], []

        for c in s.get("champions", []):
            api = c.get("apiName", "")
            if not c.get("traits") or not c.get("name"):
                continue
            if c.get("cost", 0) < 1:
                continue
            units.append({
                "api_name": api,
                "name": c["name"],
                "cost": int(c["cost"]),
                "role": c.get("role") or _infer_role(c.get("stats") or {}),
                "traits": [t for t in c.get("traits", []) if t],
            })

        for t in s.get("traits", []):
            th = _thresholds(t)
            if not th:
                continue
            desc = (t.get("desc") or "").replace("<br>", " ").replace("<br/>", " ")
            traits.append({
                "api_name": t.get("apiName", ""),
                "name": t["name"],
                "thresholds": th,
                "desc": desc[:400],
            })

        # 装备：8 件基础散件 + 金铲铲/煎锅 + 通用成装（双散件配方，不含铲）
        for api, name in COMPONENTS.items():
            it = all_items.get(api)
            items.append({
                "id": api, "name": (it or {}).get("name") or name,
                "type": "component", "composition": [], "season_id": None, "unique": False,
                "desc": "",
            })
        seen_names = {i["name"] for i in items}
        for api, it in all_items.items():
            comp = it.get("composition") or []
            if len(comp) != 2 or not all(c in COMPONENTS for c in comp):
                continue
            if any(c in SPATULA_LIKE for c in comp):
                continue
            if not it.get("name") or it.get("isAugment"):
                continue
            if it["name"] in seen_names:   # 同名不同 apiName 的去重，避免 UI 出现重复装备
                continue
            seen_names.add(it["name"])
            items.append({
                "id": api, "name": it["name"], "type": "completed",
                "composition": comp, "season_id": None, "unique": bool(it.get("unique")),
                "desc": "",
            })

        # 赛季专属：纹章 / 特殊道具 / 海克斯
        for api, it in all_items.items():
            if not _is_season_api(api, season):
                continue
            name = it.get("name") or ""
            comp = it.get("composition") or []
            if it.get("isAugment"):
                if not name or "@" in name or len(name) > 24:
                    continue  # 过滤模板化占位条目
                augments.append({"id": api, "name": name, "tier": _augment_tier(it), "desc": ""})
            elif "纹章" in name and len(comp) == 2:
                items.append({
                    "id": api, "name": name, "type": "emblem",
                    "composition": comp, "season_id": season,
                    "unique": True, "desc": "",
                })

        out["seasons"][season] = {
            "label": SEASON_LABELS[season],
            "units": units, "traits": traits, "items": items, "augments": augments,
        }
    return out


def _augment_tier(item: dict) -> str:
    tags = item.get("tags") or []
    joined = " ".join(str(t) for t in tags).lower()
    for tier in ("prismatic", "gold", "silver"):
        if tier in joined:
            return tier
    return "unknown"


def fixture_path(season: str) -> Path:
    return db.DATA_DIR / "fixtures" / f"static_{season}.json"


def load_static(force: bool = False) -> tuple[dict, str]:
    """优先网络，失败则回落到本地 fixture。返回 (slim 数据, 来源标记)。"""
    try:
        slim_data = slim(_download(force=force))
        for season, payload in slim_data["seasons"].items():
            p = fixture_path(season)
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
        return slim_data, "communitydragon"
    except Exception as exc:  # 网络/解析失败 -> 离线降级
        fixtures = {}
        for season in SEASON_SET_KEYS:
            p = fixture_path(season)
            if p.exists():
                fixtures[season] = json.loads(p.read_text(encoding="utf-8"))
        if not fixtures:
            raise RuntimeError(f"无法获取静态数据（网络与本地 fixture 均不可用）：{exc}") from exc
        return {"seasons": fixtures}, "fixture"


def upsert_season(conn, season: str, payload: dict, source: str) -> str:
    """写入一个赛季的静态数据，并生成快照记录。返回 snapshot_id。"""
    version = _guess_version()
    snapshot_id = f"{season}-{version}-{int(time.time())}"
    sha = hashlib.sha1(json.dumps(payload, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:12]

    conn.execute(
        "INSERT OR REPLACE INTO seasons (id,name,set_number,version,source,data_status,updated_at)"
        " VALUES (?,?,?,?,?,?,?)",
        (season, payload.get("label") or season, int(season[1:]) if season[1:].isdigit() else None,
         version, source, "live" if payload.get("units") else "missing", _now()),
    )
    conn.execute("DELETE FROM units WHERE season_id=?", (season,))
    conn.execute("DELETE FROM traits WHERE season_id=?", (season,))
    conn.execute("DELETE FROM augments WHERE season_id=?", (season,))
    conn.execute("DELETE FROM items WHERE season_id=?", (season,))
    # 通用装备每次刷新都重写，但赛季专属已在上面删除
    conn.execute("DELETE FROM items WHERE season_id IS NULL")

    for u in payload.get("units", []):
        conn.execute(
            "INSERT OR IGNORE INTO units (id,season_id,api_name,name,cost,role,traits_json) VALUES (?,?,?,?,?,?,?)",
            (f"{season}:{u['api_name']}", season, u["api_name"], u["name"], u["cost"], u.get("role"),
             db.dump_json(u["traits"])),
        )
    for t in payload.get("traits", []):
        conn.execute(
            "INSERT OR IGNORE INTO traits (id,season_id,api_name,name,thresholds_json,desc) VALUES (?,?,?,?,?,?)",
            (f"{season}:{t['api_name']}", season, t["api_name"], t["name"],
             db.dump_json(t["thresholds"]), t.get("desc")),
        )
    for it in payload.get("items", []):
        conn.execute(
            "INSERT OR IGNORE INTO items (id,name,type,composition_json,season_id,unique_flag,desc)"
            " VALUES (?,?,?,?,?,?,?)",
            (it["id"], it["name"], it["type"], db.dump_json(it["composition"]),
             it.get("season_id"), 1 if it.get("unique") else 0, it.get("desc")),
        )
    for a in payload.get("augments", []):
        conn.execute(
            "INSERT OR IGNORE INTO augments (id,name,season_id,tier,desc,icon,category)"
            " VALUES (?,?,?,?,?,?,?)",
            (a["id"], a["name"], season, a.get("tier", "unknown"), a.get("desc"),
             a.get("icon"), a.get("category")),
        )

    conn.execute(
        "INSERT INTO snapshots (id,season_id,version,source,fetched_at,payload_sha,note) VALUES (?,?,?,?,?,?,?)",
        (snapshot_id, season, version, source, _now(), sha,
         f"{len(payload.get('units', []))} 英雄 / {len(payload.get('traits', []))} 羁绊"),
    )
    return snapshot_id


def _guess_version() -> str:
    """用本地缓存文件的月份生成版本标识；CDN 的 latest 目录本身没有版本号。"""
    ts = CACHE_FILE.stat().st_mtime if CACHE_FILE.exists() else time.time()
    return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y.%m.%d")
