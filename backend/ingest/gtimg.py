"""S19（棱彩音乐盛典）静态数据：国服官方 CDN（game.gtimg.cn）。

为什么用国服 CDN 而不是 CommunityDragon：
- 国服版本号与 Riot 的 set 编号不同步，CDragon 的 zh_cn 只到 S18；
- game.gtimg.cn 的 chess/race/job/equip.js 明确标注 season=2026.S19，且带中文名、
  费用、羁绊归属、羁绊档位、装备配方，是同一份客户端数据的官方静态导出。

输出结构与 ingest/cdragon.py 的 fixture 完全一致，便于推荐引擎与前端复用。
"""

from __future__ import annotations

import json
import re
import time
from datetime import datetime, timezone
from pathlib import Path

import httpx

from .. import db
from .augment_meta import classify

BASE = "https://game.gtimg.cn/images/lol/act/img/tft/js"
TARGETS = ("chess", "race", "job", "equip", "hex")
CACHE_DIR = db.DATA_DIR / "cache"
CACHE_TTL = 6 * 3600
SEASON = "S19"
LABEL = "S19 · 棱彩音乐盛典"
CHAMPION_IMG = "https://game.gtimg.cn/images/lol/act/img/tft/champions/{name}"


def _now() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def _cache_path(kind: str) -> Path:
    return CACHE_DIR / f"gtimg_{kind}.json"


def _fetch(kind: str, force: bool = False) -> dict:
    p = _cache_path(kind)
    if not force and p.exists() and time.time() - p.stat().st_mtime < CACHE_TTL:
        return json.loads(p.read_text(encoding="utf-8"))
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    with httpx.Client(timeout=30, follow_redirects=True,
                      headers={"User-Agent": "jcc-comp-coach/0.1 (local personal use)"}) as client:
        resp = client.get(f"{BASE}/{kind}.js")
        resp.raise_for_status()
        raw = resp.json()
    p.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
    return raw


def _trait_levels(levels: dict) -> dict:
    """把官方 level 里的档位效果洗成纯文本，去掉标签与图标占位。"""
    out: dict[str, str] = {}
    for k, v in (levels or {}).items():
        if not str(k).isdigit():
            continue
        txt = re.sub(r"<[^>]+>", "", v or "")
        txt = txt.replace("%i:scaleAP%", "法术强度").replace("%i:scaleAD%", "攻击力")
        txt = re.sub(r"\s+", " ", txt).strip()
        out[str(k)] = txt[:160]
    return out


def _traits_index(races: list[dict], jobs: list[dict]) -> tuple[dict, list[dict]]:
    """把 chess 里的 raceIds/jobIds 引用映射到中文羁绊，并整理阈值。"""
    index: dict[str, str] = {}
    out: list[dict] = []
    seen: set[str] = set()

    for group, kind in ((races, "race"), (jobs, "job")):
        for t in group:
            name = (t.get("name") or "").strip()
            if not name:
                continue
            cid = t.get("characterid") or ""
            alias = (t.get("alias") or "").rsplit(".", 1)[0]
            for key in (cid, alias, t.get("jobId"), t.get("raceId"), t.get("traitId")):
                if key:
                    index[str(key)] = name
            levels = t.get("level") or {}
            th = sorted({int(k) for k in levels if str(k).isdigit()})
            if name in seen:
                continue
            seen.add(name)
            desc = (t.get("introduce") or "").replace("<br>", " ").replace("<br/>", " ").strip()
            out.append({
                "api_name": cid or alias or name,
                "name": name,
                "kind": kind,
                "thresholds": th,
                "desc": desc[:400],
                "icon": t.get("imagePath") or "",
                "levels": _trait_levels(levels),
            })
    return index, out


ROLE_HINTS = (
    ("坦克", "Tank"), ("守卫", "Tank"),
    ("刺客", "ADCarry"), ("射手", "ADCarry"), ("枪手", "ADCarry"), ("狙击", "ADCarry"),
    ("战士", "ADCarry"), ("斗士", "ADCarry"), ("决斗", "ADCarry"),
    ("术师", "APCarry"), ("法师", "APCarry"), ("巫师", "APCarry"), ("法师", "APCarry"),
    ("辅助", "Support"), ("吟唱", "Support"), ("召唤", "Support"),
)


def _role(unit: dict) -> str:
    """客户端自带 chessRole（如“物理刺客”“魔法坦克”），比按属性猜更准。"""
    hint = unit.get("chessRole") or ""
    for kw, role in ROLE_HINTS:
        if kw in hint:
            return role
    life = float(unit.get("life") or 0)
    rng = float(unit.get("attackRange") or 0)
    atk = float(unit.get("attack") or 0)
    if life >= 1100 and rng <= 2 and atk < 55:
        return "Tank"
    if rng >= 3:
        return "APCarry" if atk < 45 else "ADCarry"
    return "ADCarry" if atk >= 55 else "Support"


def _items(equips: list[dict]) -> list[dict]:
    """整理装备。注意客户端有两套命名：散件 englishName 是 DA_Component_X，
    成装 formula 里引用的却是 TFT_Item_X，需要按词干对齐成中文散件名。"""
    out: list[dict] = []
    components: dict[str, str] = {}
    stem_zh: dict[str, str] = {}
    for e in equips:
        if e.get("type") == "1":
            api = e.get("englishName") or ""
            if api:
                components[api] = e.get("name") or ""
                stem_zh[api.replace("DA_Component_", "").lower()] = e.get("name") or ""
                out.append({"id": api, "name": e.get("name") or "", "type": "component",
                            "composition": [], "season_id": None, "unique": False, "desc": "",
                            "icon": e.get("imagePath") or ""})

    def to_zh(ref: str) -> str | None:
        if ref in components:
            return components[ref]
        return stem_zh.get(ref.replace("TFT_Item_", "").replace("DA_Component_", "").lower())

    unmapped: set[str] = set()
    seen = {i["name"] for i in out}
    for e in equips:
        if e.get("type") != "2":
            continue
        api = e.get("englishName") or ""
        raw = [x.strip() for x in (e.get("formula") or "").split(",") if x.strip()]
        comp = [to_zh(x) for x in raw]
        if len(comp) != 2:
            continue
        for x, zhc in zip(raw, comp):
            if zhc is None:
                unmapped.add(x)
        if any(c is None for c in comp):
            continue
        comp = [c for c in comp if c]
        name = e.get("name") or ""
        if not name or name in seen:
            continue
        seen.add(name)
        out.append({"id": api, "name": name, "type": "completed", "composition": comp,
                    "season_id": None, "unique": False,
                    "desc": (e.get("effect") or "")[:200],
                    "icon": e.get("imagePath") or ""})

    for e in equips:
        if e.get("type") != "5":
            continue
        api = e.get("englishName") or ""
        name = e.get("name") or ""
        if not api or not name:
            continue
        out.append({"id": f"{SEASON}:{api}", "name": name, "type": "emblem", "composition": [],
                    "season_id": SEASON, "unique": True, "desc": (e.get("effect") or "")[:200],
                    "icon": e.get("imagePath") or ""})
    return out


AUGMENT_TIER = {"1": "silver", "2": "gold", "3": "prismatic"}


def _augments(raw: dict) -> list[dict]:
    """hex.js → 强化符文。type 1/2/3 依次对应银/金/棱彩阶位。"""
    rows = (raw or {}).get("data") or {}
    if not isinstance(rows, dict):
        return []
    out: list[dict] = []
    seen: set[str] = set()
    for key, v in rows.items():
        if not isinstance(v, dict):
            continue
        name = (v.get("name") or "").strip()
        desc = re.sub(r"<br\s*/?>", " ", v.get("description") or "")
        desc = re.sub(r"\s+", " ", desc).strip()[:180]
        if not name or not desc or name in seen or v.get("isShow") == "0":
            continue                      # 空描述=未上线占位，不收
        seen.add(name)
        out.append({
            "id": f"{SEASON}:{v.get('hexId') or key}",
            "name": name,
            "tier": AUGMENT_TIER.get(str(v.get("type") or ""), "unknown"),
            "desc": desc,
            "icon": v.get("imgUrl") or "",
            "category": classify(name, desc),
            "season_id": SEASON,
        })
    out.sort(key=lambda x: (x["tier"], x["name"]))
    return out


def slim(raws: dict[str, dict]) -> dict:
    hex_raw = raws.get("hex", {}) if isinstance(raws.get("hex"), dict) else {}
    raws = {k: v for k, v in raws.items() if isinstance(v, dict) and isinstance(v.get("data"), list)}
    races = raws.get("race", {}).get("data") or []
    jobs = raws.get("job", {}).get("data") or []
    chess = raws.get("chess", {}).get("data") or []
    equips = raws.get("equip", {}).get("data") or []

    index, traits = _traits_index(races, jobs)

    units: list[dict] = []
    unknown_refs: set[str] = set()
    seen_names: set[str] = set()
    dup_count = {}
    for c in chess:
        if c.get("price") != "0":
            dup_count[c.get("displayName") or ""] = dup_count.get(c.get("displayName") or "", 0) + 1
    for c in chess:
        price = c.get("price") or "0"
        name = (c.get("displayName") or "").strip()
        if price == "0" or not name or name in seen_names:
            continue          # 0 费是乐器/召唤物，不是玩家可上场弈子
        refs = []
        for field in ("raceIds", "jobIds"):
            for ref in (c.get(field) or "").split(","):
                ref = ref.strip()
                if not ref:
                    continue
                name_zh = index.get(ref)
                if name_zh is None:
                    unknown_refs.add(ref)
                elif name_zh not in refs:
                    refs.append(name_zh)
        if dup_count.get(name, 0) > 1:
            key = c.get("hero_EN_name") or ""
            suffix = "K/DA" if "KDA" in key else "真实伤害" if "TrueDamage" in key else ""
            if suffix:
                name = f"{name}（{suffix}）"
            if name in seen_names:
                name = f"{name}·{c.get('chessId')}"
        seen_names.add(name)
        cost = int(price) if price.isdigit() else 1
        units.append({
            "api_name": c.get("hero_EN_name") or c.get("name") or name,
            "name": name,
            "cost": cost,
            "role": _role(c),
            "traits": refs,
            "icon": CHAMPION_IMG.format(name=c.get("name") or ""),
            "key": c.get("hero_EN_name") or "",
        })

    return {
        "label": LABEL,
        "season": SEASON,
        "units": units,
        "traits": traits,
        "items": _items(equips),
        "augments": _augments(hex_raw),
        "meta": {
            "source": "game.gtimg.cn",
            "client_version": raws.get("chess", {}).get("version"),
            "client_season": raws.get("chess", {}).get("season"),
            "generated_at": _now(),
            "unmapped_trait_refs": sorted(unknown_refs),
        },
    }


TEMPLATE_DIR = db.DATA_DIR / "templates"


def ensure_templates(payload: dict, force: bool = False) -> int:
    """把客户端头像下载成本地模板库（供 /api/icon 与截图识别复用）。返回新增数量。"""
    manifest_path = TEMPLATE_DIR / "manifest.json"
    manifest: dict = {}
    if manifest_path.exists():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except Exception:
            manifest = {}
    season_map: dict[str, str] = manifest.setdefault(SEASON, {})
    out_dir = TEMPLATE_DIR / SEASON
    out_dir.mkdir(parents=True, exist_ok=True)

    added = 0
    with httpx.Client(timeout=20, follow_redirects=True,
                      headers={"User-Agent": "jcc-comp-coach/0.1"}) as client:
        for u in payload.get("units", []):
            url = u.get("icon") or ""
            if not url:
                continue
            fname = url.rsplit("/", 1)[-1]
            if not fname:
                continue
            target = out_dir / fname
            if not force and target.exists() and fname in season_map:
                continue
            try:
                resp = client.get(url)
                resp.raise_for_status()
                target.write_bytes(resp.content)
                added += 1
            except Exception:
                continue
            season_map[fname] = u["name"]

    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=0), encoding="utf-8")
    return added


def fixture_path() -> Path:
    return db.DATA_DIR / "fixtures" / f"static_{SEASON}.json"


def load_static(force: bool = False) -> tuple[dict, str]:
    """返回 (payload, 来源标记)。网络失败时回落到本地 fixture。"""
    try:
        raws = {k: _fetch(k, force=force) for k in TARGETS}
        payload = slim(raws)
        if not payload["units"]:
            raise RuntimeError("国服 CDN 返回的弈子列表为空")
        p = fixture_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
        return payload, "gtimg-s19"
    except Exception:
        p = fixture_path()
        if p.exists():
            return json.loads(p.read_text(encoding="utf-8")), "fixture-s19"
        raise


def upsert(conn, payload: dict, source: str) -> str:
    """写入 S19 静态数据。装备按名称去重合并到共享池，避免影响其它赛季。"""
    version = str(payload.get("meta", {}).get("client_version") or "16.24")
    snapshot_id = f"{SEASON}-{version}-{int(time.time())}"

    conn.execute(
        "INSERT OR REPLACE INTO seasons (id,name,set_number,version,source,data_status,updated_at)"
        " VALUES (?,?,?,?,?,?,?)",
        (SEASON, payload.get("label") or SEASON, 19, version, source, "live", _now()),
    )
    conn.execute("DELETE FROM units WHERE season_id=?", (SEASON,))
    conn.execute("DELETE FROM traits WHERE season_id=?", (SEASON,))
    conn.execute("DELETE FROM augments WHERE season_id=?", (SEASON,))
    conn.execute("DELETE FROM items WHERE season_id=?", (SEASON,))
    conn.execute("DELETE FROM items WHERE composition_json LIKE '%TFT_Item_%'")  # 旧版英文配方残留

    for u in payload.get("units", []):
        conn.execute(
            "INSERT OR IGNORE INTO units (id,season_id,api_name,name,cost,role,traits_json)"
            " VALUES (?,?,?,?,?,?,?)",
            (f"{SEASON}:{u['api_name']}", SEASON, u["api_name"], u["name"], u["cost"],
             u.get("role"), db.dump_json(u["traits"])),
        )
    for t in payload.get("traits", []):
        conn.execute(
            "INSERT OR IGNORE INTO traits (id,season_id,api_name,name,thresholds_json,desc,icon,levels_json,intro)"
            " VALUES (?,?,?,?,?,?,?,?,?)",
            (f"{SEASON}:{t['api_name']}", SEASON, t["api_name"], t["name"],
             db.dump_json(t["thresholds"]), t.get("desc"), t.get("icon"),
             db.dump_json(t.get("levels") or {}), t.get("desc")),
        )

    existing_names = {r["name"] for r in conn.execute("SELECT name FROM items").fetchall()}
    for it in payload.get("items", []):
        if it.get("season_id") is None and it["name"] in existing_names:
            continue
        existing_names.add(it["name"])
        conn.execute(
            "INSERT OR IGNORE INTO items (id,name,type,composition_json,season_id,unique_flag,desc,icon)"
            " VALUES (?,?,?,?,?,?,?,?)",
            (it["id"], it["name"], it["type"], db.dump_json(it["composition"]),
             it.get("season_id"), 1 if it.get("unique") else 0, it.get("desc"), it.get("icon")),
        )

    for a in payload.get("augments", []):
        conn.execute(
            "INSERT OR IGNORE INTO augments (id,name,season_id,tier,desc,icon,category)"
            " VALUES (?,?,?,?,?,?,?)",
            (a["id"], a["name"], a.get("season_id") or SEASON, a.get("tier"), a.get("desc"),
             a.get("icon"), a.get("category")),
        )

    conn.execute(
        "INSERT INTO snapshots (id,season_id,version,source,fetched_at,payload_sha,note) VALUES (?,?,?,?,?,?,?)",
        (snapshot_id, SEASON, version, source, _now(), "",
         f"{len(payload.get('units', []))} 英雄 / {len(payload.get('traits', []))} 羁绊"
         f" / {len(payload.get('items', []))} 装备 / {len(payload.get('augments', []))} 海克斯"),
    )
    return snapshot_id
