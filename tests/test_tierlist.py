"""每日强度榜：快照结构与「与前一日做差」的逻辑测试。

跑法：python -m unittest tests.test_tierlist -v
"""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

import refresh_tierlist as T  # noqa: E402


def comp(name: str, grade: str, rank: int, avg: float | None = None, top4: float | None = None) -> dict:
    return {"id": "S19-classic-wr-" + name, "name": name, "rank": rank, "tier": grade[0],
            "grade": grade, "avgPlacement": avg, "top4Rate": top4}


class DiffTest(unittest.TestCase):
    def test_detects_rank_moves_and_new_entries(self) -> None:
        prev = {"comps": [comp("甲", "S", 1, 4.1), comp("乙", "A", 2, 4.3), comp("丙", "B", 3, 4.6)]}
        now = [comp("乙", "S", 1, 4.0), comp("甲", "A", 2, 4.2), comp("丁", "A", 3, 4.35)]

        diff = T.diff_snapshots(prev, now)

        self.assertEqual([c["rank"] for c in now], [1, 2, 3])
        self.assertEqual(now[0]["trend"], "up")       # 2 -> 1
        self.assertEqual(now[0]["rankDelta"], 1)
        self.assertEqual(now[1]["trend"], "down")     # 1 -> 2
        self.assertEqual(now[2]["trend"], "new")
        self.assertEqual(diff["new"], 1)
        self.assertEqual(diff["gone"], 1)             # 丙 掉榜
        self.assertTrue(diff["significant"])          # 前三换位 + 新增 + 掉榜
        self.assertTrue(any("新上榜" in r for r in diff["reasons"]))
        self.assertTrue(any("掉榜" in r for r in diff["reasons"]))

    def test_keeps_when_order_unchanged(self) -> None:
        prev = {"comps": [comp("甲", "S", 1, 4.1), comp("乙", "A", 2, 4.3)]}
        now = [comp("甲", "S", 1, 4.1), comp("乙", "A", 2, 4.3)]
        diff = T.diff_snapshots(prev, now)
        self.assertEqual([c["trend"] for c in now], ["keep", "keep"])
        self.assertFalse(diff["significant"])
        self.assertEqual(diff["reasons"], [])

    def test_average_placement_delta(self) -> None:
        prev = {"comps": [comp("甲", "S", 1, 4.2), comp("乙", "A", 2, 4.3)]}
        now = [comp("甲", "S", 1, 4.0), comp("乙", "A", 2, 4.3)]
        diff = T.diff_snapshots(prev, now)
        self.assertAlmostEqual(now[0]["avgDelta"], 0.2, places=6)
        self.assertTrue(any("均名波动" in r for r in diff["reasons"]))


class SnapshotTest(unittest.TestCase):
    def test_latest_snapshot_schema(self) -> None:
        path = ROOT / "data" / "tierlist" / "S19" / "latest.json"
        if not path.exists():
            self.skipTest("还没有跑过 refresh_tierlist.py")
        snap = json.loads(path.read_text(encoding="utf-8"))
        meta, comps = snap["meta"], snap["comps"]
        self.assertEqual(meta["season"], "S19")
        self.assertIn("fetchedAt", meta)
        self.assertIn("diff", meta)
        self.assertGreaterEqual(len(comps), 8)
        for i, c in enumerate(comps, start=1):
            self.assertEqual(c["rank"], i)                    # 名次连续且从 1 开始
            self.assertIn(c["trend"], ("up", "down", "new", "keep"))
            self.assertIn(c["grade"][0], "SABC")
            self.assertTrue(c["name"])

    def test_export_keeps_rank_and_trend(self) -> None:
        season_js = ROOT / "miniprogram" / "data" / "season.js"
        body = season_js.read_text(encoding="utf-8").split("module.exports = ", 1)[1].strip().rstrip(";")
        data = json.loads(body)
        self.assertIn("rankDate", data["meta"])
        for c in data["comps"][:5]:
            self.assertIsInstance(c.get("rank"), int)
            self.assertIn(c.get("trend"), ("up", "down", "new", "keep"))


if __name__ == "__main__":
    unittest.main()
