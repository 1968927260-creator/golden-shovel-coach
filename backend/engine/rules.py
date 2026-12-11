"""确定性规则层：所有有唯一正确答案的计算都在这里，不经过任何语言模型。

包含：羁绊计数、激活档位、人口上限、装备重复/唯一性、散件合成、每单位装备上限、
弈子价格与三星成本估算、阶段节奏表。
"""

from __future__ import annotations

from typing import Iterable

# 等级 -> 上场上限（云顶/金铲铲通用：4 级起上场数等于等级，1~3 级分别为 1/2/3）
POP_CAP = {1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10}
MAX_ITEMS_PER_UNIT = 3
MAX_STAR = 3

# 阶段节奏参考表：阶段 -> 通常目标等级 / 是否关键搜卡节点
TEMPO_TABLE = {
    "2-1": {"level": 4, "note": "开局，保留经济或小额 D 找 2 费"},
    "2-5": {"level": 5, "note": "常规拉 5，稳住血量"},
    "3-2": {"level": 6, "note": "关键节点：拉 6 或搜牌定阵容"},
    "3-5": {"level": 6, "note": "补关键 2 星，开始考虑转型"},
    "4-1": {"level": 8, "note": "关键节点：4-1 拉 8 搜核心"},
    "4-5": {"level": 8, "note": "补 2 星，考虑 9 人口"},
    "5-1": {"level": 9, "note": "拉 9 补三星或补强"},
}


def pop_cap(level: int) -> int:
    return POP_CAP.get(max(1, min(10, level)), 10)


def trait_counts(unit_names: Iterable[str], unit_lookup: dict[str, dict]) -> dict[str, int]:
    """场上羁绊计数。只统计场上（不含备战席），且每个单位只算一次。"""
    counts: dict[str, int] = {}
    seen: set[str] = set()
    for name in unit_names:
        u = unit_lookup.get(name)
        if not u or name in seen:
            continue
        seen.add(name)
        for t in u["traits"]:
            counts[t] = counts.get(t, 0) + 1
    return counts


def trait_tier_index(count: int, thresholds: list[int]) -> int | None:
    """返回 0-based 档位索引；未达最低档返回 None。"""
    idx = None
    for i, th in enumerate(thresholds):
        if count >= th:
            idx = i
    return idx


def next_threshold(count: int, thresholds: list[int]) -> int | None:
    for th in thresholds:
        if count < th:
            return th
    return None


def components(item_names: Iterable[str], items_lookup: dict[str, dict]) -> dict[str, int]:
    """统计手里的散件。传入的可能是装备名，统一解析为名称后计数。"""
    out: dict[str, int] = {}
    for name in item_names:
        it = items_lookup.get(name)
        if it and it["type"] == "component":
            key = it.get("canonical") or name      # 不同赛季译名（暴风之剑/暴风大剑）归一到同一键
            out[key] = out.get(key, 0) + 1
    return out


def can_build(target: str, comp_pool: dict[str, int], items_lookup: dict[str, dict]) -> tuple[bool, list[str]]:
    """判断目标成装能否用现有散件合成，返回 (是否可合成, 缺的散件)。"""
    it = items_lookup.get(target)
    if not it:
        return False, []
    recipe = it.get("composition") or []
    if len(recipe) != 2:
        return False, []
    need: dict[str, int] = {}
    for c in recipe:
        need[c] = need.get(c, 0) + 1
    missing = []
    for comp_name, n in need.items():
        have = comp_pool.get(comp_name, 0)
        if have < n:
            missing.extend([comp_name] * (n - have))
    return (not missing), missing


def audit_items(units: list[dict], items_lookup: dict[str, dict]) -> list[dict]:
    """装备硬约束核验：每单位 ≤3 件、同名不重复、唯一装备全队一件。"""
    issues: list[dict] = []
    unique_seen: dict[str, str] = {}

    for u in units:
        names = list(u.get("items") or [])
        if len(names) > MAX_ITEMS_PER_UNIT:
            issues.append({"level": "error", "code": "item_overflow",
                           "detail": f"{u['name']} 携带 {len(names)} 件装备，超过 {MAX_ITEMS_PER_UNIT} 件上限"})
        dup = {n for n in names if names.count(n) > 1}
        for n in dup:
            issues.append({"level": "error", "code": "item_duplicate",
                           "detail": f"{u['name']} 重复携带「{n}」"})
        for n in names:
            it = items_lookup.get(n)
            if it and it.get("unique"):
                if n in unique_seen and unique_seen[n] != u["name"]:
                    issues.append({"level": "error", "code": "item_unique_conflict",
                                   "detail": f"唯一装备「{n}」同时装在 {unique_seen[n]} 与 {u['name']}"})
                unique_seen.setdefault(n, u["name"])

    for n in units:
        if not n["name"]:
            issues.append({"level": "error", "code": "empty_unit", "detail": "存在未填名称的弈子"})
    return issues


def unit_price(cost: int, star: int) -> int:
    """复制一个指定星级单位所需金币（1/2/3 星分别需要 1/3/9 张）。"""
    copies = {1: 1, 2: 3, 3: 9}.get(star, 1)
    return cost * copies


def roll_cost(level: int, target_cost: int) -> int:
    """粗略估算在某个等级搜到目标费用棋子的期望金币（用于转型成本提示）。"""
    # 各等级该费用出现概率的经验近似，仅用于给出量级参考
    odds = {
        1: {1: 1.0},
        2: {1: 1.0},
        3: {1: 0.75, 2: 0.25},
        4: {1: 0.55, 2: 0.30, 3: 0.15},
        5: {1: 0.45, 2: 0.33, 3: 0.20, 4: 0.02},
        6: {1: 0.25, 2: 0.40, 3: 0.30, 4: 0.045, 5: 0.005},
        7: {1: 0.19, 2: 0.30, 3: 0.35, 4: 0.15, 5: 0.01},
        8: {1: 0.16, 2: 0.20, 3: 0.32, 4: 0.24, 5: 0.08},
        9: {1: 0.09, 2: 0.15, 3: 0.30, 4: 0.30, 5: 0.16},
        10: {1: 0.05, 2: 0.10, 3: 0.20, 4: 0.35, 5: 0.30},
    }
    p = odds.get(max(1, min(10, level)), odds[8]).get(max(1, min(5, target_cost)), 0.05)
    return max(0, int(round(1.0 / p))) if p > 0 else 0


def tempo_for_stage(stage: str) -> dict | None:
    return TEMPO_TABLE.get(stage)


def stage_number(stage: str) -> int:
    try:
        return int(str(stage).split("-")[0])
    except (ValueError, IndexError):
        return 3
