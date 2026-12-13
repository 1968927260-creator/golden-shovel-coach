"""确定性核验：推荐结果输出前的硬校验。

规则（全部可计算，不依赖语言模型）：
1. 场上下场人数（超过等级常规上限只提示，不否决阵容）；
2. 目标阵容的核心单位在当前等级是否有搜到的可能；
3. 目标阵容的羁绊在当前班底下是否真的凑得齐；
4. 推荐装备是否有货可做（成装直接有 / 散件可合成）；
5. 转型金币成本是否超出当前经济能力；
6. 装备硬约束（每单位 3 件、同名不重复、唯一装备唯一）。

核验不通过的阵容会被过滤（error）或降权（warn）。
"""

from __future__ import annotations

from . import rules


def verify(board: dict, comp: dict, ctx: dict, score_info: dict) -> dict:
    checks: list[dict] = []

    def add(name: str, status: str, detail: str) -> None:
        checks.append({"name": name, "status": status, "detail": detail})

    level = board.get("level", 7)
    units = board.get("units", [])
    cap = rules.pop_cap(level)

    # 1. 上阵人数（摆盘不再限制人口，超出只提示）
    if len(units) > cap:
        add("上阵人数", "warn", f"场上 {len(units)} 人，比 {level} 级常见的 {cap} 人多 {len(units) - cap} 人")
    else:
        add("上阵人数", "pass", f"场上 {len(units)} 人 / {level} 级上限 {cap} 人")

    # 2. 核心可得性
    core = comp.get("core_units", [])
    max_cost = max([ctx["units"].get(c["name"], {}).get("cost", 1) for c in core] or [1])
    missing = [c["name"] for c in core if c["name"] not in {u.get("name") for u in units}]
    if max_cost >= 5 and level < 8:
        add("核心搜卡", "warn", f"核心为 {max_cost} 费，{level} 级搜到概率很低，建议先升 8")
    elif missing and max_cost >= 4 and level < 7:
        add("核心搜卡", "warn", f"缺 {len(missing)} 个 {max_cost} 费核心，{level} 级概率偏低")
    else:
        add("核心搜卡", "pass", "核心费用与当前等级匹配" if not missing else f"缺 {len(missing)} 个核心，仍在可搜范围")

    # 3. 羁绊可凑
    need_traits = [t for t in comp.get("traits", []) if t.get("tier_index") is not None]
    trait_pass = True
    if need_traits:
        ctx_counts = rules.trait_counts([u.get("name") for u in units], ctx["units"])
        for t in need_traits:
            if t["count"] < 2:
                continue
            got = ctx_counts.get(t["name"], 0)
            if got < t["count"] and got == 0 and t["count"] >= 4:
                trait_pass = False
        if trait_pass:
            add("羁绊可凑", "pass", "目标羁绊所需单位均可获取")
        else:
            add("羁绊可凑", "warn", "关键大羁绊当前完全没有铺垫，转型需要重买多人")

    # 4. 装备可做
    want = []
    for items in (comp.get("items") or {}).values():
        want.extend(items)
    if want:
        held = [i for u in units for i in (u.get("items") or [])]
        pool = rules.components(held, ctx["items"])
        missing_items = [w for w in want if w not in held and not rules.can_build(w, pool, ctx["items"])[0]]
        if not missing_items:
            add("装备可做", "pass", "推荐装备都能直接使用或合成")
        elif len(missing_items) <= 1:
            add("装备可做", "warn", f"还差 1 件：{missing_items[0]}")
        else:
            add("装备可做", "warn", f"缺 {len(missing_items)} 件装备（{('、'.join(missing_items[:3]))}）")
    else:
        add("装备可做", "warn", "该阵容暂无装备推荐数据，需按主 C 类型自行判断")

    # 5. 转型成本
    pivot_cost = score_info.get("pivot_cost", 0)
    gold = board.get("gold", 0)
    if pivot_cost > gold + 30:
        add("转型成本", "warn", f"需要约 {pivot_cost} 金币，当前 {gold} 金，属于大转型")
    else:
        add("转型成本", "pass", f"约 {pivot_cost} 金币成本，当前 {gold} 金可承受" if pivot_cost else "无需额外买人")

    # 6. 装备硬约束
    issues = rules.audit_items(units, ctx["items"])
    errors = [i for i in issues if i["level"] == "error"]
    if errors:
        add("装备约束", "error", errors[0]["detail"])
    else:
        add("装备约束", "pass", "装备数量与唯一性均合法")

    statuses = {c["status"] for c in checks}
    status = "fail" if "error" in statuses else "warn" if "warn" in statuses else "pass"
    return {"status": status, "checks": checks, "filtered": status == "fail"}
