"""推荐结果契约测试（跑真实 S19 数据）：python3 -m unittest discover -s tests -v

守的是三件曾经真出过问题的事：
1. matches 必须带 board/core_units/items —— 否则"一键摆盘"拿到空棋盘（历史 bug：返回未 enrich 的 chosen）；
2. 同名弈子上场不叠加羁绊 —— 场上 2 个伊莉丝只算 1 个羁绊人口；
3. 同一局面两次调用结果稳定 —— 引擎是确定性的，不接受浮点抖动导致的排序变化。
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend import db, main as api
from backend.engine import recommend as recommend_engine


SEASON = "S19"


def _ctx_ready() -> bool:
    if not db.DB_PATH.exists():
        return False
    with db.session() as conn:
        row = conn.execute("SELECT COUNT(*) AS n FROM comps WHERE season_id=?", (SEASON,)).fetchone()
    return bool(row and row["n"])


@unittest.skipUnless(_ctx_ready(), "本地无 S19 数据快照（data/jcc.db），跳过真实数据契约测试")
class RecommendContractTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ctx = api.load_ctx(SEASON)
        cls.comps = api.load_comps(SEASON, "classic")
        cls.board = {
            "season": SEASON, "mode": "classic", "level": 7, "gold": 20, "stage": "4-1", "hp": 50,
            "units": [{"name": "伊莉丝", "star": 2, "items": []},
                      {"name": "伊莉丝", "star": 2, "items": []},
                      {"name": "佐伊", "star": 2, "items": []}],
            "bench": [], "owned_items": [], "augments": [],
        }

    def test_matches_are_enriched(self):
        res = recommend_engine.recommend(self.board, self.comps, self.ctx)
        self.assertTrue(res["matches"], "S19 榜单非空，应该出推荐")
        for m in res["matches"]:
            self.assertTrue(m.get("board"), f"{m['name']} 的 board 为空，前端一键摆盘会拿到空棋盘")
            self.assertTrue(m.get("core_units"), f"{m['name']} 的 core_units 为空")
            self.assertIsInstance(m.get("items"), dict)
            self.assertIn("verification", m)

    def test_duplicate_unit_does_not_stack_traits(self):
        res = recommend_engine.recommend(self.board, self.comps, self.ctx)
        counts = {t["name"]: t["count"] for t in res["current_traits"]}
        traits_of_elise = set(self.ctx["units"]["伊莉丝"]["traits"])
        for name in traits_of_elise:
            if name in counts:
                self.assertEqual(counts[name], 1, f"{name} 被两个伊莉丝叠加成了 {counts[name]}")

    def test_deterministic(self):
        a = recommend_engine.recommend(self.board, self.comps, self.ctx)
        b = recommend_engine.recommend(self.board, self.comps, self.ctx)
        self.assertEqual([m["comp_id"] for m in a["matches"]], [m["comp_id"] for m in b["matches"]])
        self.assertEqual([round(m["score"], 6) for m in a["matches"]], [round(m["score"], 6) for m in b["matches"]])


if __name__ == "__main__":
    unittest.main()
