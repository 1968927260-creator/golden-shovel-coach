"""确定性引擎与解析器的单元测试：python3 -m unittest discover -s tests -v"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend.engine import rules, score, verify
from backend.engine.recommend import recommend
from backend.ingest import web_review


CTX = {
    "units": {
        "剑客": {"name": "剑客", "cost": 4, "role": "ADCarry", "traits": ["战士", "刺客"]},
        "弓手": {"name": "弓手", "cost": 3, "role": "ADCarry", "traits": ["战士", "游侠"]},
        "坦克": {"name": "坦克", "cost": 2, "role": "Tank", "traits": ["战士", "重装"]},
        "法师": {"name": "法师", "cost": 5, "role": "APCarry", "traits": ["秘术"]},
        "杂兵": {"name": "杂兵", "cost": 1, "role": "Support", "traits": ["游侠"]},
    },
    "traits": {"战士": [2, 4], "游侠": [2], "重装": [2], "秘术": [1], "刺客": [1]},
    "items": {
        "暴风之剑": {"name": "暴风之剑", "type": "component", "composition": [], "unique": False},
        "拳套": {"name": "拳套", "type": "component", "composition": [], "unique": False},
        "无尽之刃": {"name": "无尽之刃", "type": "completed", "composition": ["暴风之剑", "拳套"], "unique": False},
        "纹章": {"name": "纹章", "type": "emblem", "composition": ["暴风之剑", "拳套"], "unique": True},
    },
}

COMP = {
    "id": "T-1", "name": "战士主C", "tier": "S",
    "core_units": [{"name": "剑客", "star": 2, "items": ["无尽之刃"]},
                   {"name": "弓手", "star": 2, "items": []}],
    "board": [{"name": "剑客", "star": 2, "items": []}, {"name": "弓手", "star": 2, "items": []},
              {"name": "坦克", "star": 2, "items": []}, {"name": "杂兵", "star": 2, "items": []}],
    "traits": [{"name": "战士", "count": 3, "tier_index": 0}, {"name": "游侠", "count": 2, "tier_index": 0}],
    "items": {"剑客": ["无尽之刃"]},
    "variants": [],
    "avg_placement": None, "top4_rate": None, "win_rate": None, "sample_size": None,
}


def board(units, level=7, gold=30):
    return {"season": "T", "mode": "classic", "units": units, "bench": [],
            "level": level, "gold": gold, "stage": "4-1", "hp": 50}


class RulesTest(unittest.TestCase):
    def test_pop_cap(self):
        self.assertEqual(rules.pop_cap(7), 7)
        self.assertEqual(rules.pop_cap(10), 10)
        self.assertEqual(rules.pop_cap(99), 10)

    def test_trait_counts_and_tier(self):
        counts = rules.trait_counts(["剑客", "弓手", "坦克"], CTX["units"])
        self.assertEqual(counts["战士"], 3)
        self.assertEqual(rules.trait_tier_index(3, [2, 4]), 0)
        self.assertEqual(rules.trait_tier_index(4, [2, 4]), 1)
        self.assertIsNone(rules.trait_tier_index(1, [2, 4]))

    def test_can_build(self):
        self.assertTrue(rules.can_build("无尽之刃", {"暴风之剑": 1, "拳套": 1}, CTX["items"])[0])
        ok, missing = rules.can_build("无尽之刃", {"暴风之剑": 1}, CTX["items"])
        self.assertFalse(ok)
        self.assertEqual(missing, ["拳套"])

    def test_audit_items_hard_constraints(self):
        issues = rules.audit_items(
            [{"name": "剑客", "items": ["无尽之刃", "无尽之刃", "无尽之刃", "无尽之刃"]}], CTX["items"])
        codes = {i["code"] for i in issues}
        self.assertIn("item_overflow", codes)
        self.assertIn("item_duplicate", codes)

        issues = rules.audit_items(
            [{"name": "剑客", "items": ["纹章"]}, {"name": "弓手", "items": ["纹章"]}], CTX["items"])
        self.assertIn("item_unique_conflict", {i["code"] for i in issues})

        self.assertEqual(rules.audit_items([{"name": "剑客", "items": ["无尽之刃"]}], CTX["items"]), [])


class ScoreVerifyTest(unittest.TestCase):
    def test_core_units_raise_score(self):
        low = score.score_comp(board([{"name": "杂兵", "star": 1, "items": []}]), COMP, CTX)
        high = score.score_comp(board([{"name": "剑客", "star": 2, "items": []},
                                       {"name": "弓手", "star": 2, "items": []}]), COMP, CTX)
        self.assertGreater(high["score"], low["score"])
        self.assertEqual(high["missing_units"], [])

    def test_verify_warns_over_cap_but_keeps_comp(self):
        """摆盘不限制人口：超出等级上限只提示，不否决阵容（见 verify.py 规则 1）。"""
        many = [{"name": "杂兵", "star": 1, "items": []} for _ in range(9)]
        s = score.score_comp(board(many, level=6), COMP, CTX)
        v = verify.verify(board(many, level=6), COMP, CTX, s)
        self.assertEqual(v["status"], "warn")
        self.assertFalse(v["filtered"])
        cap_check = [c for c in v["checks"] if c["name"] == "上阵人数"][0]
        self.assertEqual(cap_check["status"], "warn")

    def test_verify_flags_high_cost_core_at_low_level(self):
        comp = dict(COMP, core_units=[{"name": "法师", "star": 2, "items": []}])
        s = score.score_comp(board([], level=6), comp, CTX)
        v = verify.verify(board([], level=6), comp, CTX, s)
        self.assertTrue(any(c["name"] == "核心搜卡" and c["status"] == "warn" for c in v["checks"]))

    def test_recommend_filters_fail_and_returns_top3(self):
        comps = [COMP, dict(COMP, id="T-2", name="第二套", tier="A"),
                 dict(COMP, id="T-3", name="第三套", tier="B"),
                 dict(COMP, id="T-4", name="第四套", tier="C")]
        r = recommend(board([{"name": "剑客", "star": 2, "items": ["无尽之刃"]}]), comps, CTX)
        self.assertLessEqual(len(r["matches"]), 3)
        self.assertTrue(r["advice"]["d_or_level"])
        self.assertIn("current_traits", r)


class ReviewParseTest(unittest.TestCase):
    HTML = """
    <div><p>第一梯队：战士剑客、弓手双C</p>
    <p>第二梯队：法师九五</p>
    <p>剑客 弓手 坦克 杂兵 法师</p>
    <p>主C 剑客：无尽之刃、暴风之剑</p>
    """

    def test_parse_tiers_and_names(self):
        names = [n["name"] for n in web_review.parse_review(
            self.HTML, list(CTX["units"]), list(CTX["items"]))]
        self.assertIn("战士剑客", names)
        tiers = {n["name"]: n["tier"] for n in web_review.parse_review(
            self.HTML, list(CTX["units"]), list(CTX["items"]))}
        self.assertEqual(tiers.get("法师九五"), "A")

    def test_clean_name_strips_noise(self):
        self.assertEqual(web_review._clean_name("T0 📊 运营 灵魂莲花阿狸"), "灵魂莲花阿狸")
        self.assertNotIn("（", web_review._clean_name("重装皎月（需要有转职）"))


if __name__ == "__main__":
    unittest.main()
