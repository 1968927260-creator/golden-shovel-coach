"""海克斯（强化符文）的附加元信息：官方图标 + 粗略类别。

类别只用于选择器分组，不影响推荐打分；规则按名称与描述的关键词判定，
命中顺序为 羁绊 → 装备 → 经济 → 战力，都不命中归 other。
"""
from __future__ import annotations

CATEGORY_ORDER = ("econ", "combat", "item", "trait", "other")
CATEGORY_ZH = {
    "econ": "经济",
    "combat": "战力",
    "item": "装备",
    "trait": "羁绊",
    "other": "其它",
}

_KEYWORDS = (
    ("trait", ("纹章", "羁绊", "职业")),
    ("item", ("装备", "散件", "成装", "神器", "光明", "重铸", "锻造", "装备栏")),
    ("econ", ("金币", "刷新", "商店", "经验", "等级", "利息", "经济", "复制器",
              "连胜", "连败", "掉落", "宝箱", "收入", "购买", "免费")),
    ("combat", ("伤害", "攻击", "法强", "护甲", "魔抗", "生命", "暴击", "攻速",
                "治疗", "吸血", "护盾", "全能", "减伤")),
)


def classify(name: str, desc: str) -> str:
    text = f"{name or ''} {desc or ''}"
    for cat, words in _KEYWORDS:
        if any(w in text for w in words):
            return cat
    return "other"
