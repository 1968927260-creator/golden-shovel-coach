"""后续玩法建议：规则模板（确定性），语言模型只用作可选的措辞层。

决策依据：当前阶段 / 等级 / 金币 / 血量 / 核心成型度 / 装备缺口，
输出：优先 D 牌还是升级、装备合成优先级、下一阶段节奏点、转型方向。
"""

from __future__ import annotations

import re

from . import rules
from .score import augment_tags

LEVEL_COST = {4: 12, 5: 16, 6: 20, 7: 28, 8: 36, 9: 48, 10: 60}


def _level_up_cost(level: int) -> int:
    total = 0
    for lv in range(max(4, level), 9):
        total += LEVEL_COST.get(lv, 20)
    return total


def build_advice(board: dict, matches: list[dict], ctx: dict) -> dict:
    level = board.get("level", 7)
    gold = board.get("gold", 0)
    hp = board.get("hp", 50)
    stage = board.get("stage", "3-2")

    best = matches[0] if matches else None
    core_names = [c["name"] for c in (best or {}).get("core_units", [])]
    board_units = {u.get("name"): u for u in board.get("units", [])}
    core_starred = sum(1 for n in core_names if board_units.get(n, {}).get("star", 0) >= 2)
    core_have = sum(1 for n in core_names if n in board_units)

    tempo = rules.tempo_for_stage(stage)
    target_level = tempo["level"] if tempo else 8

    # 1) D 牌 / 升级 决策
    if core_have and core_starred == 0 and gold >= 30:
        d_or_level = "优先 D 牌"
        reason = f"核心 {core_have} 人已经到手但没有 2 星，先补质量锁血（{gold} 金够搜）"
    elif level < target_level and gold >= _level_up_cost(level) - 10:
        d_or_level = "优先升级人口"
        reason = f"{stage} 节奏点通常 {target_level} 级，当前 {level} 级，金币足够拉人口"
    elif hp <= 30:
        d_or_level = "优先 D 牌"
        reason = f"血量 {hp} 偏低，需要先提升即时战斗力，不建议继续存钱"
    elif gold >= 50:
        d_or_level = "优先升级人口"
        reason = f"经济已到 {gold} 金，先吃利息到节点再一次性升级/搜牌"
    else:
        d_or_level = "观望（保经济）"
        reason = "当前阵容可继续连胜过渡，先攒经济等待关键节点"

    # 2) 装备合成优先级
    item_priority: list[str] = []
    if best:
        want = []
        for items in (best.get("items") or {}).values():
            want.extend(items)
        held = [i for u in board.get("units", []) for i in (u.get("items") or [])]
        owned = board.get("owned_items") or []
        pool = rules.components(held + owned, ctx["items"])   # 手里没装的散件也算可用
        for name in want:
            if name in held:
                continue
            ok, missing = rules.can_build(name, pool, ctx["items"])
            if ok:
                item_priority.append(f"{name}（散件已够，可立刻合成）")
            elif len(missing) == 1:
                item_priority.append(f"{name}（还差 1 个散件：{missing[0]}）")
        if not item_priority:
            item_priority.append("核心装备已齐，散件留作第三件或转型备用")
        loose = [i for i in owned if (ctx["items"].get(i) or {}).get("type") == "component"]
        if loose:
            item_priority.append(f"手里还有 {len(loose)} 个散件没装：{'、'.join(loose[:4])}，优先往主 C 身上做")
    else:
        item_priority.append("先确定主 C，再决定装备走向")

    # 3) 节奏点
    tempo_notes: list[str] = []
    if tempo:
        tempo_notes.append(f"{stage}：常规目标是 {tempo['level']} 级，{tempo['note']}")
    if level < 8:
        tempo_notes.append(f"4-1 前后拉 8 是常见搜核心窗口（当前 {level} 级，还差 {max(0, 8 - level)} 级）")
    elif level == 8:
        tempo_notes.append("已在 8 级，优先把体系核心全部 2 星，再考虑 9 级")
    else:
        tempo_notes.append("9 级以上重点补 5 费质量与三星四费，不要再乱 D")
    if gold < 20:
        tempo_notes.append(f"金币只有 {gold}，下一步避免大搜，靠利息与连胜过渡")

    # 4) 转型方向（当前匹配度过低时）
    pivots: list[dict] = []
    if best and best.get("score", 1) < 0.45:
        for m in matches[1:3]:
            pivots.append({
                "comp_id": m["comp_id"], "name": m["name"],
                "why": f"匹配度 {int(m['score'] * 100)}%，需补 {len(m.get('missing_units', []))} 个核心",
                "cost": m.get("pivot_cost", 0),
            })

    # 5) 海克斯联动：已选的强化符文决定这一局该往哪个方向使力
    aug_notes: list[str] = []
    aug_list = board.get("augments") or []
    aug_lookup = ctx.get("augments") or {}
    if aug_list:
        tags: list[str] = []
        for n in aug_list:
            tags.extend(augment_tags((aug_lookup.get(n) or {}).get("desc") or ""))
        leans = []
        if tags.count("economy"):
            leans.append("经济型：先把利息吃满，按节点一次性拉 8 / 搜牌")
        if tags.count("item"):
            leans.append("装备型：散件优先合成到主 C，别急着拆装重做")
        if tags.count("combat"):
            leans.append("战力型：这套现在打得住，保质量优先于转型")
        if leans:
            aug_notes.append("；".join(leans))
        trait_pool = set((ctx.get("traits") or {}).keys())
        comp_traits = {t["name"] for t in (best or {}).get("traits", [])}
        for n in aug_list:
            d = (aug_lookup.get(n) or {}).get("desc") or ""
            for t in set(re.findall(r"【(.+?)】", d)):
                if comp_traits and t in trait_pool and t not in comp_traits:
                    aug_notes.append(f"「{n}」强化的是【{t}】，和 {best['name']} 不搭，别为它硬转型")

    return {
        "d_or_level": d_or_level,
        "d_or_level_reason": reason,
        "item_priority": item_priority[:4],
        "tempo": tempo_notes[:3],
        "augments": aug_notes[:3],
        "pivots": pivots,
    }
