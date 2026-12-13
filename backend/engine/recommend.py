"""推荐引擎入口：打分 -> 确定性核验 -> 排序过滤 -> 生成后续建议。

约定：所有数值计算（羁绊数、档位、人口、装备合成）都由 rules 完成，
这里的输出只是「匹配结果 + 理由」，不包含任何模型自由生成的判断。
"""

from __future__ import annotations

from . import advice, rules, score, verify

TOP_N = 3


def current_traits(board: dict, ctx: dict) -> list[dict]:
    counts = rules.trait_counts([u.get("name") for u in board.get("units", [])], ctx["units"])
    out = []
    for name, cnt in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])):
        th = ctx["traits"].get(name, [])
        out.append({
            "name": name,
            "count": cnt,
            "tier_index": rules.trait_tier_index(cnt, th),
        })
    return out


def recommend(board: dict, comps: list[dict], ctx: dict, top_n: int = TOP_N) -> dict:
    results: list[dict] = []
    rejected: list[dict] = []

    for comp in comps:
        s = score.score_comp(board, comp, ctx)
        v = verify.verify(board, comp, ctx, s)
        item = {
            "comp_id": comp["id"],
            "name": comp["name"],
            "score": s["score"],
            "tier": comp.get("tier"),
            "breakdown": s["breakdown"],
            "reasons": s["reasons"],
            "missing_units": s["missing_units"],
            "pivot_cost": s["pivot_cost"],
            "augment_hits": s.get("augment_hits", []),
            "verification": v,
        }
        if v["status"] == "fail":
            rejected.append({"comp_id": comp["id"], "name": comp["name"],
                             "reason": next((c["detail"] for c in v["checks"] if c["status"] == "error"), "未通过核验")})
            continue
        # 未通过的（warn）按 0.75 降权，通过的保持
        item["score"] = round(item["score"] * (1.0 if v["status"] == "pass" else 0.75), 4)
        results.append(item)

    results.sort(key=lambda r: (-r["score"], r["comp_id"]))   # 并列时按 id 排序，保证结果确定
    chosen = results[:top_n]
    for m in chosen:                       # 重算 pivot_cost 单位（已在 score 里算过金币）
        pass

    comp_by_id = {c["id"]: c for c in comps}

    def _enrich(m: dict) -> dict:
        c = comp_by_id[m["comp_id"]]
        return dict(m, core_units=c.get("core_units", []), items=c.get("items", {}),
                    traits=c.get("traits", []), board=c.get("board", []))

    enriched = [_enrich(m) for m in chosen]
    advice_out = advice.build_advice(board, enriched, ctx)

    notes = []
    if rejected:
        notes.append(f"{len(rejected)} 套阵容因未通过确定性核验被过滤")
    if not chosen:
        notes.append("当前局面与榜单阵容差距过大，建议先确定可用的主 C 再决策")

    rejected.sort(key=lambda r: r["comp_id"])      # 只展示前 5 条，按 id 定序避免并列时的顺序漂移
    return {
        "current_traits": current_traits(board, ctx),
        "matches": enriched,
        "advice": advice_out,
        "notes": notes,
        "rejected": rejected[:5],
    }
