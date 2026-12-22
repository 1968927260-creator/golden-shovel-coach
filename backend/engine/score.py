"""确定性匹配打分：把 BoardState 与标准化 Comp 列表比对，输出可解释的分项分数。"""

from __future__ import annotations

import math

from . import rules

WEIGHTS = {
    "core_units": 0.28,      # 核心弈子已就位比例
    "trait_fit": 0.22,       # 羁绊契合度（已凑到 / 目标需要）
    "item_reuse": 0.16,      # 装备可复用性（含手里没装上的散件/成装）
    "strength": 0.20,        # 阵容强度（每日榜单的梯队 + 均名/前四/夺冠，随榜单一起变）
    "augment_fit": 0.08,     # 已选海克斯与该体系的契合度
    "level_fit": 0.06,       # 等级/费用匹配
    "pivot": -0.12,          # 转型成本（负向）
}

# 海克斯描述里的通用倾向关键词（只用于措辞与节奏，不用于精确打分）
AUGMENT_TAGS = {
    "economy": ("金币", "利息", "刷新", "经济", "经验", "升级", "等级"),
    "item": ("装备", "散件", "成装", "复制器", "纹章", "锻造"),
    "combat": ("伤害", "攻击", "护甲", "魔抗", "生命", "治疗", "护盾", "暴击", "攻速", "免控"),
    "trait": ("羁绊", "队伍规模", "纹章"),
}


def _names(board: dict) -> list[str]:
    return [u.get("name") for u in board.get("units", []) if u.get("name")]


def _all_own_names(board: dict) -> list[str]:
    return _names(board) + [u.get("name") for u in board.get("bench", []) if u.get("name")]


def _held_items(board: dict) -> list[str]:
    """所有可用装备：已经装在弈子身上的 + 手里拥有但还没装的。"""
    out: list[str] = []
    for u in board.get("units", []) + board.get("bench", []):
        out.extend(u.get("items") or [])
    out.extend(board.get("owned_items") or [])
    return out


def augment_tags(desc: str) -> list[str]:
    tags = [k for k, kws in AUGMENT_TAGS.items() if any(w in desc for w in kws)]
    return tags


def _augment_score(board: dict, comp: dict, ctx: dict) -> tuple[float, list[str]]:
    """海克斯契合：描述里点名了该体系的羁绊 → 加分；完全无关 → 中性 0.5，不惩罚。"""
    augs = board.get("augments") or []
    if not augs:
        return 0.5, []
    lookup = ctx.get("augments") or {}
    comp_traits = [t["name"] for t in comp.get("traits", [])]
    comp_trait_names = [t for t in comp_traits if len(t) >= 2]
    hits: list[str] = []
    for name in augs:
        desc = (lookup.get(name) or {}).get("desc") or ""
        if desc and any(t in desc for t in comp_trait_names):
            hits.append(name)
    score = 0.5 + 0.5 * (len(hits) / len(augs))
    return round(min(1.0, score), 3), hits


# 梯队粗档 -> 强度基分（每日榜单刷新后，梯队变化会直接反映到推荐排序）
GRADE_SCORE = {"S": 1.0, "A": 0.82, "B": 0.62, "C": 0.45, "D": 0.35}


def _strength_norm(comp: dict) -> float:
    """强度 = 梯队基分(55%) + 真实统计(45%)。

    梯队来自每日刷新的榜单；统计口径是体系均名 / 前四率 / 夺冠率（有则算，无则只用梯队）。
    和 miniprogram/utils/engine.js 的 strengthNorm 必须逐位一致（对拍测试会检查）。
    """
    grade = str(comp.get("tier") or comp.get("grade") or "").strip().upper()[:1]
    base = GRADE_SCORE.get(grade, 0.6)
    parts: list[float] = []
    avg = comp.get("avg_placement")
    if avg is not None:
        parts.append(max(0.0, min(1.0, 1.0 - (avg - 3.8) / 1.2)))
    top4 = comp.get("top4_rate")
    if top4 is not None:
        parts.append(max(0.0, min(1.0, (top4 - 0.45) / 0.15)))
    win = comp.get("win_rate")
    if win is not None:
        parts.append(max(0.0, min(1.0, (win - 0.06) / 0.16)))
    if parts:
        base = 0.55 * base + 0.45 * (sum(parts) / len(parts))
    return max(0.0, min(1.0, base))


def _round3(v: float) -> float:
    """四舍五入到 3 位（和 JS 的 round3 一致；Python round 是银行家舍入，末位会和前端对不上）。"""
    return math.floor(v * 1000 + 0.5) / 1000


def score_comp(board: dict, comp: dict, ctx: dict) -> dict:
    own = set(_all_own_names(board))
    core_names = [c["name"] for c in comp.get("core_units", [])]
    core_hit = [n for n in core_names if n in own]
    core_ratio = len(core_hit) / len(core_names) if core_names else 0.0

    counts = rules.trait_counts(_names(board), ctx["units"])
    target_traits = [t for t in comp.get("traits", []) if t.get("tier_index") is not None]
    fit_scores: list[float] = []
    for t in target_traits:
        cur = counts.get(t["name"], 0)
        need = max(1, t["count"])
        fit_scores.append(min(1.0, cur / need))
    trait_score = sum(fit_scores) / len(fit_scores) if fit_scores else 0.0

    # 装备可复用性：成装直接可用，散件可合成记 0.6
    held = _held_items(board)
    comp_pool = rules.components(held, ctx["items"])
    want_items: list[str] = []
    for items in (comp.get("items") or {}).values():
        want_items.extend(items)
    if want_items:
        hit = 0.0
        for name in want_items:
            if name in held:
                hit += 1.0
            elif rules.can_build(name, comp_pool, ctx["items"])[0]:
                hit += 0.6
        item_score = hit / len(want_items)
    else:
        item_score = 0.5

    # 海克斯契合：看已选强化符文有没有点名这套体系的羁绊
    augment_score, augment_hits = _augment_score(board, comp, ctx)

    # 等级匹配：核心里最高费用的单位，在当前等级是否有概率搜到
    max_cost = max([ctx["units"].get(n, {}).get("cost", 1) for n in core_names] or [1])
    level = board.get("level", 7)
    level_score = 1.0 if level >= max_cost + 2 else 0.7 if level >= max_cost + 1 else 0.35

    # 转型成本：需要新买的单位金币（按 2 星估算）
    missing = [n for n in core_names if n not in own]
    pivot_cost = 0
    for n in missing:
        u = ctx["units"].get(n)
        if u:
            pivot_cost += rules.unit_price(u["cost"], 2)

    breakdown = {
        "core_units": _round3(core_ratio),
        "trait_fit": _round3(trait_score),
        "item_reuse": _round3(item_score),
        "strength": _round3(_strength_norm(comp)),
        "augment_fit": augment_score,
        "level_fit": _round3(level_score),
        "pivot": _round3(1.0 - min(1.0, pivot_cost / 40.0)),
    }
    total = 0.0
    for k, w in WEIGHTS.items():
        total += breakdown[k] * w
    total = math.floor(max(0.0, min(1.0, total)) * 10000 + 0.5) / 10000

    # 可读理由
    reasons: list[str] = []
    if core_hit:
        reasons.append(f"已有核心 {len(core_hit)}/{len(core_names)}（{'、'.join(core_hit)}）")
    else:
        reasons.append("核心单位尚未到手，属于纯转型方向")
    if target_traits:
        top = max(target_traits, key=lambda t: t["count"])
        reasons.append(f"{top['name']} 当前 {counts.get(top['name'], 0)}/{top['count']}")
    if item_score >= 0.6:
        reasons.append(f"推荐装备可复用度 {int(item_score * 100)}%")
    if augment_hits:
        reasons.append(f"海克斯 {('、'.join(augment_hits))} 点到了体系羁绊")
    if max_cost >= 4 and level < max_cost + 2:
        reasons.append(f"核心为 {max_cost} 费，当前 {level} 级搜卡概率偏低")

    return {
        "score": total,
        "breakdown": breakdown,
        "reasons": reasons,
        "missing_units": missing,
        "pivot_cost": pivot_cost,
        "core_hit": core_hit,
        "augment_hits": augment_hits,
    }
