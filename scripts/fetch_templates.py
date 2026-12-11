"""生成离线识别用的英雄头像模板库。

数据来源：CommunityDragon（Riot 公开 CDN）里各赛季弈子的方型头像（.tex 对应的 .png）。
用法：
    python3 scripts/fetch_templates.py            # 抓 S17 + S18
    python3 scripts/fetch_templates.py S18        # 只抓一个赛季

产物：
    data/templates/<season>/<apiName>.png
    data/templates/manifest.json    {season: {filename: 中文弈子名}}
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend import db                     # noqa: E402
from backend.ingest import cdragon         # noqa: E402

TEMPLATE_DIR = db.DATA_DIR / "templates"
MANIFEST = TEMPLATE_DIR / "manifest.json"
UA = {"User-Agent": "jcc-comp-coach/0.1 (local personal use)"}


def build(seasons: list[str]) -> dict:
    raw = json.loads(cdragon.CACHE_FILE.read_text(encoding="utf-8"))
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8")) if MANIFEST.exists() else {}
    downloaded = 0
    for season in seasons:
        set_key = cdragon.SEASON_SET_KEYS[season]
        payload = raw["sets"].get(set_key, {})
        out_dir = TEMPLATE_DIR / season
        out_dir.mkdir(parents=True, exist_ok=True)
        manifest.setdefault(season, {})
        for champ in payload.get("champions", []):
            name = champ.get("name")
            tile = champ.get("tileIcon") or champ.get("squareIcon")
            if not name or not tile or not tile.endswith(".tex"):
                continue
            api = champ.get("apiName", "unit").replace("/", "_")
            filename = f"{api}.png"
            dest = out_dir / filename
            if dest.exists():
                manifest[season][filename] = name
                continue
            url = f"{cdragon.CDRAGON_BASE}/game/{tile[:-4]}.png"
            try:
                resp = httpx.get(url, timeout=20, headers=UA)
                if resp.status_code != 200 or not resp.content:
                    continue
                dest.write_bytes(resp.content)
                manifest[season][filename] = name
                downloaded += 1
                time.sleep(0.12)      # 控制频率，避免给 CDN 压力
            except Exception as exc:
                print(f" 跳过 {name}: {exc}")
    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    return {"downloaded": downloaded,
            "templates": {k: len(v) for k, v in manifest.items()}}


if __name__ == "__main__":
    seasons = sys.argv[1:] or ["S17", "S18"]
    print(build(seasons))
