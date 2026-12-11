"""示例阵容榜生成器。

重要事实边界：
- 英雄 / 羁绊 / 装备 / 阈值 全部来自真实赛季数据（CommunityDragon）。
- 阵容搭配由确定性算法依据真实羁绊阈值拼出，因此是「结构真实」的阵容。
- 平均排名 / 前四率 / 登顶率 / 样本数 是**占位指标**（source=demo-seed），
  不来自任何真实对局统计，仅用于跑通 UI 与推荐链路。接入真实数据源后由适配器覆盖。
"""

from __future__ import annotations

import hashlib
from typing import Any

DEMO_SOURCE = "demo-seed"
DEMO_NOTE = "示例榜：搭配由真实羁绊阈值生成，强度指标为占位值，未接入真实对局统计"

# 按角色给出的推荐装备优先级（名称需能在真实装备表里命中，否则自动跳过）
ITEM_PRIORITY = {
    "ADCarry": ["无尽之刃", "最后的轻语", "鬼索的狂暴之刃", "巨人杀手", "死亡之刃", "正义之手", "海克斯科技枪刃"],
    "APCarry": ["灭世者的死亡之帽", "大天使之杖", "珠光护手", "蓝霸符", "朔极之矛", "莫雷洛秘典", "虚空之杖", "纳什之牙"],
    "Tank": ["狂徒铠甲", "石像鬼石板甲", "巨龙之爪", "棘刺背心", "日炎斗篷", "振奋盔甲", "坚定之心"],
    "Support": ["圣盾使的誓约", "水银", "朔极之矛", "适应性头盔", "钢铁烈阳之匣"],
}

ROLE_KEYS = ("ADCarry", "APCarry", "ADReaper", "APReaper", "ADCaster", "APCaster", "ADFighter", "APFighter")


def _rand(seed: str) -> float:
    return int(hashlib.md5(seed.encode()).hexdigest()[:8], 16) / 0xFFFFFFFF


def _pick(items: list[str], priority: list[str], k: int) -> list[str]:
    out: list[str] = []
    for name in priority:
        if name in items and name not in out:
            out.append(name)
        if len(out) >= k:
            break
    return out


def _role_group(unit: dict) -> str:
    role = unit.get("role") or ""
    if role in ("ADCarry", "ADReaper", "ADCaster", "ADFighter", "ADSpecialist", "HFighter"):
        return "ADCarry"
    if role in ("APCarry", "APReaper", "APCaster", "APFighter"):
        return "APCarry"
    if role in ("APTank", "ADTank", "Tank"):
        return "Tank"
    return "Support"


def _upsert_trait_entry(entry: dict, trait_name: str, counts: dict, thresholds: dict) -> None:
    entry["name"] = trait_name
    entry["count"] = counts.get(trait_name, 0)
    th = thresholds.get(trait_name, [])
    idx = None
    for i, t in enumerate(th):
        if entry["count"] >= t:
            idx = i
    entry["tier_index"] = idx


def complete_roster(seed: list[dict], units: list[dict], size: int = 8) -> list[dict]:
    """用「已有羁绊协同优先、费用从低到高」的确定性规则把班底补满人口。

    同一个函数同时服务于示例榜生成与外部测评榜单补全，保证两处口径一致。
    """
    roster = list(seed)
    while len(roster) < size:
        counts: dict[str, int] = {}
        for u in roster:
            for t in u["traits"]:
                counts[t] = counts.get(t, 0) + 1
        best, best_score = None, -1e9
        for cand in units:
            if cand in roster:
                continue
            shared = sum(counts.get(t, 0) for t in cand["traits"])
            score = shared * 10 - cand["cost"] * 1.5 - _rand(cand["name"]) * 0.5
            if score > best_score:
                best, best_score = cand, score
        if best is None:
            break
        roster.append(best)
    return roster


def build_comps(season: str, units: list[dict], traits: list[dict], items: list[dict],
                limit: int = 16) -> list[dict]:
    thresholds = {t["name"]: t["thresholds"] for t in traits}
    item_names = [i["name"] for i in items if i["type"] in ("completed", "emblem")]

    # 剔除野怪 / 召唤物单位：它们有「野怪」类羁绊，不能当阵容核心
    units = [u for u in units
             if all("野怪" not in t for t in u["traits"])
             and u["name"] not in {"训练假人", "魔像", "峡谷迅捷蟹", "虚空生物", "石甲虫", "暗影狼"}]

    # 每个羁绊 -> 拥趸单位（费用从高到低）
    pool: dict[str, list[dict]] = {}
    for u in units:
        for t in u["traits"]:
            pool.setdefault(t, []).append(u)
    for t in pool:
        pool[t].sort(key=lambda u: (-u["cost"], u["name"]))

    candidates: list[tuple[int, str, list[dict]]] = []
    for trait_name, members in pool.items():
        if "野怪" in trait_name:
            continue
        th = thresholds.get(trait_name, [])
        if not th or len(members) < 2:
            continue
        reachable = [t for t in th if t <= len(members)]
        if not reachable:
            continue
        target = max(reachable)
        if target < 3:
            continue  # 只做 3 人口以上的主线
        roster = members[:target]

        # 用「已有羁绊协同」补满 8 人口
        roster = complete_roster(roster, units, size=8)

        candidates.append((target, trait_name, roster))

    candidates.sort(key=lambda c: (-c[0], c[1]))
    # 同一套班底只保留一次
    seen_roster: set[str] = set()
    comps: list[dict] = []
    for target, main_trait, roster in candidates:
        if len(comps) >= limit:
            break
        key = ",".join(sorted(u["name"] for u in roster))
        if key in seen_roster:
            continue
        seen_roster.add(key)

        roster = sorted(roster, key=lambda u: (-u["cost"], u["name"]))
        counts: dict[str, int] = {}
        for u in roster:
            for t in u["traits"]:
                counts[t] = counts.get(t, 0) + 1
        trait_list: list[dict] = []
        for tname, cnt in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])):
            entry: dict[str, Any] = {}
            _upsert_trait_entry(entry, tname, counts, thresholds)
            if entry["count"] >= 2 or entry["tier_index"] is not None:
                trait_list.append(entry)

        # carry：优先真正的输出位，其次费用最高
        carries = [u for u in roster if u["role"] in ("ADCarry", "APCarry")]
        carry = (carries or roster)[0]
        secondary_pool = [u for u in roster if u != carry and _role_group(u) in ("ADCarry", "APCarry")]
        secondary = secondary_pool[0] if secondary_pool else None
        tank = next((u for u in roster if _role_group(u) == "Tank"), None)

        carry_items = _pick(item_names, ITEM_PRIORITY[_role_group(carry)], 3)
        items_map = {carry["name"]: carry_items}
        if secondary:
            items_map[secondary["name"]] = _pick(item_names, ITEM_PRIORITY[_role_group(secondary)], 2)
        if tank:
            items_map[tank["name"]] = _pick(item_names, ITEM_PRIORITY["Tank"], 2)

        core = [{"name": carry["name"], "star": 2, "items": carry_items}]
        if secondary:
            core.append({"name": secondary["name"], "star": 2,
                         "items": items_map.get(secondary["name"], [])})
        if tank:
            core.append({"name": tank["name"], "star": 2, "items": items_map.get(tank["name"], [])})

        name = f"{carry['name']}·{main_trait}"
        if any(c["name"] == name for c in comps):
            name = f"{carry['name']}·{main_trait}{target}"

        r = _rand(f"{season}|{name}|avg")
        avg = round(2.0 + r * 2.1, 2)
        top4 = round(min(0.80, max(0.42, 0.80 - (avg - 2.0) * 0.16)), 3)
        win = round(min(0.22, max(0.04, 0.22 - (avg - 2.0) * 0.045)), 3)
        samples = 700 + int(_rand(f"{season}|{name}|n") * 7200)
        tier = "S" if avg <= 2.6 else "A" if avg <= 3.2 else "B" if avg <= 3.8 else "C"

        # 变体：换掉一个低费单位
        cheapest = min(roster, key=lambda u: (u["cost"], u["name"]))
        swaps = [u["name"] for u in units
                 if u not in roster and u["cost"] <= cheapest["cost"]
                 and set(u["traits"]) & set(cheapest["traits"])][:2]

        comps.append({
            "id": f"{season}-{hashlib.md5(name.encode()).hexdigest()[:6]}",
            "season_id": season,
            "name": name,
            "core_units": core,
            "board": [{"name": u["name"], "star": 2, "items": items_map.get(u["name"], [])} for u in roster],
            "traits": trait_list,
            "items": items_map,
            "variants": [{"label": f"{cheapest['name']} → {s}", "change": s} for s in swaps],
            "avg_placement": avg,
            "top4_rate": top4,
            "win_rate": win,
            "sample_size": samples,
            "tier": tier,
            "source": DEMO_SOURCE,
            "note": DEMO_NOTE,
        })
    return comps


def main_trait_of(comp: dict) -> str:
    traits = sorted(comp["traits"], key=lambda t: (-t["count"], t["name"]))
    return traits[0]["name"] if traits else ""
