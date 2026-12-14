"""每日刷新 S19 强度榜：抓取 -> 入库 -> 快照 -> 与前一日做差 -> 导出 -> 打包。

用法：
    python3 scripts/refresh_tierlist.py                 # 抓最新榜单 + 导出 + 打包
    python3 scripts/refresh_tierlist.py --no-build      # 只抓取与导出，不重新打 zip
    python3 scripts/refresh_tierlist.py --offline       # 只用本地缓存（断网时不打穿）

产物：
    data/tierlist/S19/latest.json           最新榜（含排名、趋势、统计）
    data/tierlist/S19/history/YYYY-MM-DD.json  当日快照（同一天重跑覆盖）
    miniprogram/data/season.js              导出给小程序/小工具的数据（由 export 脚本生成）
    minitool-xhs/dist + 小红书小工具-金铲铲阵容教练.zip   重新打包（除非 --no-build）

失败不降级：抓不到就保留旧榜、返回非 0 退出码，绝不写入伪造数据。
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import subprocess
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

SEASON = "S19"
SNAPSHOT_DIR = ROOT / "data" / "tierlist" / SEASON
HISTORY_DIR = SNAPSHOT_DIR / "history"
DB_PATH = ROOT / "data" / "jcc.db"

GRADE_ORDER = {"S+": 0.0, "S": 0.0, "S-": 0.5, "A+": 1.0, "A": 1.0, "A-": 1.5,
               "B+": 2.0, "B": 2.0, "B-": 2.5, "C+": 3.0, "C": 3.0, "C-": 3.5, "D": 4.0}


def _grade(tier: str, note: str) -> str:
    import re
    m = re.search(r"梯队\s*([SABCD])\s*([+\-])?", note or "")
    if not m:
        m = re.search(r"([SABCD])\s*([+\-])", note or "")
    if m:
        return m.group(1) + (m.group(2) or "")
    return tier if tier in ("S", "A", "B", "C", "D") else "C"


def _rank_key(c: dict) -> tuple:
    """排序口径：细分梯队 -> 前四率 -> 均名（缺失垫底） -> 名字。

    和 UI 上的「今日最强」保持一致：梯队优先，其次看真实统计，最后用名字保证确定性。
    """
    top4 = c.get("top4_rate")
    avg = c.get("avg_placement")
    return (
        GRADE_ORDER.get(c.get("grade") or "C", 3.0),
        -(top4 if top4 is not None else -1),
        avg if avg is not None else 99,
        c.get("name") or "",
    )


def _brief(c: dict) -> dict:
    return {
        "id": c["id"],
        "name": c["name"],
        "tier": c.get("tier") or "",
        "grade": _grade(c.get("tier") or "", c.get("note") or ""),
        "avgPlacement": c.get("avg_placement"),
        "top4Rate": c.get("top4_rate"),
        "winRate": c.get("win_rate"),
        "sampleSize": c.get("sample_size"),
        "core": [u["name"] for u in (c.get("core_units") or [])],
        "board": [u["name"] for u in (c.get("board") or [])],
        "sourceUrl": c.get("source_url") or "",
    }


def _from_season_js(path: Path | None = None) -> dict | None:
    """首跑没有快照时，把现有/指定的 season.js 当成「昨日榜」，保证第一次就能算出排名变化。"""
    path = path or (ROOT / "miniprogram" / "data" / "season.js")
    if not path.exists():
        return None
    try:
        text = path.read_text(encoding="utf-8")
        body = text.split("module.exports = ", 1)[1].strip().rstrip(";")
        data = json.loads(body)
    except Exception:
        return None
    comps = sorted((data.get("comps") or []), key=lambda c: (c.get("tierRank", 9), c.get("name", "")))
    brief = [{
        "id": c.get("id"), "name": c.get("name"), "rank": i,
        "tier": c.get("tier"), "grade": c.get("grade"),
        "avgPlacement": c.get("avg_placement"), "prevRank": None,
    } for i, c in enumerate(comps, start=1)]
    meta = data.get("meta") or {}
    return {"meta": {"fetchedAt": meta.get("generatedAt") or meta.get("rankUpdatedAt") or "", "comps": 1},
            "comps": brief}


def load_previous(baseline: str | None = None) -> dict | None:
    """对比基线 = 「上一日」的榜单快照，同一天重跑不会把差分冲成 0。

    顺序：--baseline 指定的 season.js > history 里早于今天的最近一份（跳过今天自己）
    > latest.json（日期早于今天）> 上次导出的 season.js。
    """
    if baseline:
        return _from_season_js(Path(baseline))

    today = datetime.now().date().isoformat()

    if HISTORY_DIR.exists():
        older = [f for f in sorted(HISTORY_DIR.glob("*.json")) if f.stem < today]
        if older:
            try:
                return json.loads(older[-1].read_text(encoding="utf-8"))
            except Exception:
                pass

    path = SNAPSHOT_DIR / "latest.json"
    if path.exists():
        try:
            snap = json.loads(path.read_text(encoding="utf-8"))
            if (snap.get("meta", {}).get("date") or "") < today:
                return snap
        except Exception:
            pass

    return _from_season_js()

    path = SNAPSHOT_DIR / "latest.json"
    if path.exists():
        try:
            snap = json.loads(path.read_text(encoding="utf-8"))
            if (snap.get("meta", {}).get("date") or "") < today:
                return snap
        except Exception:
            pass

    return _from_season_js()


def diff_snapshots(prev: dict | None, comps: list[dict]) -> dict:
    """给每套阵容打上 rank / prevRank / trend，并给出整体变化摘要。"""
    prev_by_id = {c["id"]: c for c in (prev or {}).get("comps", [])}
    prev_by_name = {c["name"]: c for c in (prev or {}).get("comps", [])}

    for i, c in enumerate(comps, start=1):
        c["rank"] = i
        old = prev_by_id.get(c["id"]) or prev_by_name.get(c["name"])
        if old is None:
            c["prevRank"] = None
            c["rankDelta"] = None
            c["trend"] = "new"
            c["avgDelta"] = None
        else:
            c["prevRank"] = old.get("rank")
            c["rankDelta"] = (old["rank"] - i) if old.get("rank") else None
            c["avgDelta"] = (round(old["avgPlacement"] - c["avgPlacement"], 2)
                             if (old.get("avgPlacement") is not None and c.get("avgPlacement") is not None)
                             else None)
            if c["rankDelta"] is None or c["rankDelta"] == 0:
                c["trend"] = "keep"
            else:
                c["trend"] = "up" if c["rankDelta"] > 0 else "down"

    now_ids = {c["id"] for c in comps}
    gone = [{"name": c["name"], "rank": c.get("rank")} for c in (prev or {}).get("comps", [])
            if c["id"] not in now_ids]

    up = [c for c in comps if c.get("trend") == "up"]
    down = [c for c in comps if c.get("trend") == "down"]
    new = [c for c in comps if c.get("trend") == "new"]
    top3_ids = [c["id"] for c in comps[:3]]
    prev_top3_ids = [c["id"] for c in (prev or {}).get("comps", [])[:3]] if prev else []

    reasons: list[str] = []
    if prev:
        if new:
            reasons.append("新上榜：" + "、".join(c["name"] for c in new))
        if gone:
            reasons.append("掉榜：" + "、".join(c["name"] for c in gone))
        if set(top3_ids) != set(prev_top3_ids):
            reasons.append("前三换位：" + "→".join(c["name"] for c in comps[:3]))
        if up:
            reasons.append("上升：" + "、".join(f"{c['name']}(+{c['rankDelta']})" for c in up[:4]))
        if down:
            reasons.append("下降：" + "、".join(f"{c['name']}({c['rankDelta']})" for c in down[:4]))
        big = [c for c in comps if c.get("avgDelta") is not None and abs(c["avgDelta"]) >= 0.15]
        if big:
            reasons.append("均名波动：" + "、".join(f"{c['name']}({c['avgDelta']:+.2f})" for c in big[:4]))
    else:
        reasons.append("首次生成快照")

    significant = bool(
        not prev
        or new or gone
        or set(top3_ids) != set(prev_top3_ids)
        or len(up) + len(down) >= 4
    )
    return {
        "up": len(up), "down": len(down), "new": len(new), "gone": len(gone),
        "significant": significant, "reasons": reasons,
    }


def fetch_comps(offline: bool = False) -> list[dict]:
    from backend.ingest import gtimg  # noqa: E402
    from backend.ingest import tftnotes  # noqa: E402
    from backend.bootstrap import _ctx  # noqa: E402

    payload, _source = gtimg.load_static(force=False)
    ctx = _ctx(payload)
    result = tftnotes.fetch_comps(SEASON, ctx, payload, force=not offline)
    return result


def persist(comps: list[dict]) -> int:
    from backend import db  # noqa: E402
    from backend.bootstrap import insert_comps  # noqa: E402

    db.init_db()
    with db.session() as conn:
        row = conn.execute(
            "SELECT id FROM snapshots WHERE season_id=? ORDER BY fetched_at DESC LIMIT 1", (SEASON,)
        ).fetchone()
        snap = row["id"] if row else None
        n = insert_comps(conn, SEASON, snap, comps, mode="classic")
    return n


def write_snapshot(comps: list[dict], diff: dict, source: str, errors: list[str]) -> dict:
    SNAPSHOT_DIR.mkdir(parents=True, exist_ok=True)
    HISTORY_DIR.mkdir(parents=True, exist_ok=True)
    now = datetime.now()
    payload = {
        "meta": {
            "season": SEASON,
            "fetchedAt": now.strftime("%Y-%m-%d %H:%M"),
            "date": now.strftime("%Y-%m-%d"),
            "source": source,
            "count": len(comps),
            "tierCounts": {
                g: sum(1 for c in comps if c.get("grade", "C")[0] == g) for g in ("S", "A", "B", "C")
            },
            "diff": diff,
            "errors": errors[:5],
        },
        "comps": comps,
    }
    text = json.dumps(payload, ensure_ascii=False, indent=1)
    (SNAPSHOT_DIR / "latest.json").write_text(text, encoding="utf-8")
    (HISTORY_DIR / f"{now:%Y-%m-%d}.json").write_text(text, encoding="utf-8")
    return payload


def build_interpreter() -> str:
    """打包必须用带 Pillow 的解释器，否则图标退回 PNG，包体从 0.46MB 涨到 3MB。"""
    import importlib.util
    if importlib.util.find_spec("PIL"):
        return sys.executable
    for cand in (Path("/tmp/imgvenv/bin/python"), Path.home() / ".venv-img/bin/python"):
        if cand.exists():
            return str(cand)
    return sys.executable


def export_and_build(build: bool) -> None:
    subprocess.run([sys.executable, str(ROOT / "scripts" / "export_miniprogram_data.py")],
                   cwd=ROOT, check=True)
    if not build:
        return
    subprocess.run([build_interpreter(), str(ROOT / "scripts" / "build_xhs_minitool.py")],
                   cwd=ROOT, check=True)


def main() -> int:
    ap = argparse.ArgumentParser(description="每日刷新 S19 强度榜")
    ap.add_argument("--offline", action="store_true", help="只用本地缓存，不联网")
    ap.add_argument("--no-build", action="store_true", help="不重新打包小工具 zip")
    ap.add_argument("--baseline", help="首跑时指定上一版 season.js 作为对比基线")
    args = ap.parse_args()

    prev = load_previous(args.baseline)
    fetched = fetch_comps(offline=args.offline)
    comps = fetched.get("comps") or []
    errors = fetched.get("errors") or []
    if not comps:
        print("✗ 榜单抓取失败，保留上一次快照：" + "；".join(errors[:2] or ["无有效数据"]))
        return 2

    comps.sort(key=_rank_key)
    brief = [_brief(c) for c in comps]
    diff = diff_snapshots(prev, brief)
    snap = write_snapshot(brief, diff, "tftnotes", errors)
    n = persist(comps)

    print(f"✓ {snap['meta']['fetchedAt']} 榜单 {n} 套（S {snap['meta']['tierCounts']['S']} / "
          f"A {snap['meta']['tierCounts']['A']} / B {snap['meta']['tierCounts']['B']} / "
          f"C {snap['meta']['tierCounts']['C']}）")
    for c in brief[:5]:
        arrow = {"up": "↑", "down": "↓", "new": "★", "keep": "＝"}.get(c["trend"], "＝")
        print(f"  #{c['rank']} {arrow} {c['name']} [{c['grade']}] "
              f"{'均名 ' + str(c['avgPlacement']) if c['avgPlacement'] else '无逐局统计'}")
    print("  变化：" + ("；".join(diff["reasons"]) or "无"))
    print(f"  是否值得提审：{'是' if diff['significant'] else '否（等榜单明显变化再发版）'}")

    export_and_build(build=not args.no_build)
    print("✓ 已导出 season.js" + ("并重新打包 zip" if not args.no_build else ""))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
