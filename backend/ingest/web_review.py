"""外部强度榜接入：抓取「版本更新后的公开测评文章」并结构化为 Comp。

合规约束（对应需求里的边界）：
- 只访问少量白名单文章页，先读 robots.txt，被 Disallow 则跳过；
- 请求带明确 UA，固定超时，结果本地缓存 7 天，不做批量爬取；
- 只取「阵容名 + 梯队评级 + 可识别的核心弈子/装备」，不复刻文章正文；
- 解析失败或站点不可达时返回空结果，由上层降级（提示数据未接入），不伪造数据。

榜单口径：这里的「强度」来自中文社区的版本测评梯队（T0/T1/第一梯队…），
不是逐局统计，因此 avg_placement / 样本数等字段留空，UI 显示「—」并标注来源。
"""

from __future__ import annotations

import hashlib
import re
import time
from pathlib import Path
from urllib.parse import urlparse

import httpx

from .. import db
from ..seed import comps_demo

UA = "jcc-comp-coach/0.1 (local personal use)"
CACHE_DIR = db.DATA_DIR / "cache" / "review"
CACHE_TTL = 7 * 24 * 3600
MAX_BYTES = 3_000_000

# 已确认可访问、按版本给出梯队榜的公开测评页
SOURCES: dict[str, list[dict]] = {
    "S18": [
        {"url": "https://jinchanchan.fun/articles/25501715-5f21-4d09-9413-900d3480419d",
         "host": "金铲铲之战助手", "date": "2026-08-22"},
    ],
    "S17": [
        {"url": "https://jinchanchan.fun/articles/3cede632-94b4-4ec3-83a0-87b087354278",
         "host": "金铲铲之战助手", "date": "2026-05-04"},
        {"url": "https://news.17173.com/content/05152026/160048439.shtml",
         "host": "17173（金铲铲CC）", "date": "2026-05-15", "version": "17.3"},
    ],
}

TIER_MAP_CN = {"一": "S", "二": "A", "三": "B", "四": "C", "五": "C"}
TIER_MAP_EN = {"0": "S", "0.5": "S", "1": "A", "1.5": "A", "2": "B", "2.5": "B", "3": "C"}
TIER_ORDER = {"S": 0, "A": 1, "B": 2, "C": 3}

# 测评文章常见简称 -> 真实装备名
ITEM_ALIAS = {
    "羊刀": "鬼索的狂暴之刃", "无尽": "无尽之刃", "杀人剑": "死亡之刃", "巨杀": "巨人杀手",
    "轻语": "最后的轻语", "青龙刀": "朔极之矛", "法爆": "珠光护手", "大帽": "灭世者的死亡之帽",
    "帽子": "灭世者的死亡之帽", "冰甲": "石像鬼石板甲", "板甲": "石像鬼石板甲", "狂徒": "狂徒铠甲",
    "振奋": "振奋盔甲", "龙牙": "巨龙之爪", "反甲": "棘刺背心", "日炎": "日炎斗篷",
    "离子": "离子火花", "蓝buff": "蓝霸符", "红buff": "红霸符",
    "科技枪": "海克斯科技枪刃", "饮血": "饮血剑", "纳什": "纳什之牙", "虚空杖": "虚空之杖",
    "鬼书": "莫雷洛秘典", "头盔": "适应性头盔", "正义": "正义之手", "破防": "强袭者的链枷",
    "血手": "斯特拉克的挑战护手", "泰坦": "泰坦的坚决", "水银": "水银", "冕卫": "冕卫",
    "海妖": "海妖之怒", "大天使": "大天使之杖", "锐利之刃": "死亡之刃", "夜刃": "夜之锋刃",
    "心之钢": "坚定之心",
}

# 阵容名里的英雄简称 -> 真实弈子名（用于从「重装提莫」这类写法中认出核心）
HERO_ALIAS = {
    "皎月": "黛安娜", "剑圣": "易", "男枪": "格雷福斯", "妖姬": "乐芙兰", "小法": "维迦",
    "沙皇": "阿兹尔", "EZ": "伊泽瑞尔", "卡牌": "崔斯特", "女枪": "厄运小姐",
    "龙王": "奥瑞利安·索尔", "大头": "黑默丁格", "老鼠": "图奇", "螳螂": "卡兹克",
    "鸡哥": "锋喙鸟",
}

NOISE_MARKERS = ("成型难度", "推荐指数", "运营思路", "可玩条件", "装备分配", "强化符文",
                 "主C", "副C", "主坦", "核心羁绊", "阵容组成", "前期", "中期", "后期",
                 "过渡", "开局", "上分密码")
NOISE_PREFIX = ("运营", "赌狗", "高强度", "新晋热门", "冷门", "版本答案", "推荐")

TIER_RE = re.compile(r"(?:^|\s)(?:第([一二三四五])梯队|T(0\.5|1\.5|2\.5|0|1|2|3)(?![0-9.]))")


# ---------- 抓取 ----------

def _cache_path(url: str) -> Path:
    return CACHE_DIR / f"{hashlib.sha1(url.encode()).hexdigest()[:12]}.html"


def _robots_allowed(url: str) -> bool:
    parsed = urlparse(url)
    try:
        resp = httpx.get(f"{parsed.scheme}://{parsed.netloc}/robots.txt", timeout=15,
                         headers={"User-Agent": UA}, follow_redirects=True)
        if resp.status_code != 200:
            return True
        rules, active = [], False
        for line in resp.text.splitlines():
            line = line.strip()
            if line.lower().startswith("user-agent:"):
                active = line.split(":", 1)[1].strip() == "*"
            elif active and line.lower().startswith("disallow:"):
                path = line.split(":", 1)[1].strip()
                if path:
                    rules.append(path)
        return not any(parsed.path.startswith(r) for r in rules)
    except Exception:
        return True


def fetch_text(url: str, force: bool = False) -> str | None:
    p = _cache_path(url)
    if not force and p.exists() and time.time() - p.stat().st_mtime < CACHE_TTL:
        return p.read_text(encoding="utf-8", errors="ignore")
    if not _robots_allowed(url):
        return None
    try:
        resp = httpx.get(url, timeout=30, follow_redirects=True, headers={"User-Agent": UA})
        resp.raise_for_status()
        html = resp.text[:MAX_BYTES]
    except Exception:
        return None
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(html, encoding="utf-8", errors="ignore")
    return html


# ---------- 解析 ----------

def to_lines(html: str) -> list[str]:
    html = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", html, flags=re.S | re.I)
    html = re.sub(r"<br[^>]*>", "\n", html, flags=re.I)
    html = re.sub(r"</(p|div|li|h[1-6]|tr|section)>", "\n", html, flags=re.I)
    html = re.sub(r"<[^>]+>", " ", html)
    html = (html.replace("&nbsp;", " ").replace("&amp;", "&")
            .replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", '"'))
    lines = [re.sub(r"\s+", " ", ln).strip() for ln in html.split("\n")]
    return [ln for ln in lines if ln]


def _tier_of(line: str) -> str | None:
    m = TIER_RE.search(line)
    if not m:
        return None
    if m.group(1):
        return TIER_MAP_CN.get(m.group(1))
    return TIER_MAP_EN.get(m.group(2))


def _clean_name(text: str) -> str:
    text = re.sub(r"[🌙📊🎰🛡️⭐️🔥]+", " ", text)
    text = re.sub(TIER_RE, " ", text)
    text = re.sub(r"^[#\-\s·•>*]+", "", text).strip()
    text = re.sub(r"[（(].*?[)）]", "", text).strip()
    text = re.sub("^[：:、，,· ]+", "", text).strip()   # 去掉梯队行留下的分隔符
    text = re.sub(r"【.*?】", "", text).strip()
    for prefix in NOISE_PREFIX:
        text = re.sub(rf"^{prefix}\s*", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:24]


def _is_name_line(line: str) -> bool:
    if not (2 <= len(line) <= 24):
        return False
    if any(m in line for m in NOISE_MARKERS):
        return False
    if re.search(r"[：:|｜]", line):
        return False
    if re.search(r"[0-9]{1,2}-[0-9]", line):
        return False
    return bool(re.search(r"[\u4e00-\u9fa5]", line))


def _match_units(text: str, unit_names: list[str], limit: int = 8) -> list[str]:
    found: dict[str, int] = {}
    for name in sorted(unit_names, key=len, reverse=True):
        if len(name) < 2:
            continue
        n = text.count(name)
        if n:
            found[name] = n
    return [n for n, _ in sorted(found.items(), key=lambda kv: (-kv[1], kv[0]))][:limit]


def _match_items(text: str, item_names: list[str]) -> list[str]:
    hits: list[str] = []
    for alias, real in ITEM_ALIAS.items():
        if alias in text and real in item_names and real not in hits:
            hits.append(real)
    return hits


def _heroes_in_name(name: str, unit_names: list[str]) -> list[str]:
    """从阵容名里认出英雄：先直接命中原名，再命中简称别名。"""
    hits: list[str] = []
    remainder = name
    for real in sorted(unit_names, key=len, reverse=True):
        if len(real) >= 2 and real in remainder:
            hits.append(real)
            remainder = remainder.replace(real, " ")
    for alias, real in HERO_ALIAS.items():
        if alias in remainder and real in unit_names and real not in hits:
            hits.append(real)
            remainder = remainder.replace(alias, " ")
    return hits[:4]


def parse_review(html: str, unit_names: list[str], item_names: list[str]) -> list[dict]:
    """解析测评文章 -> [{name, tier, units, items}]。

    梯队标记给出 tier 与阵容名；再在全文里找该阵容名的「详情窗口」（名后 800 字），
    从中识别英雄与装备，这样「清单型」文章也能通过正文详情段拿到班底。
    """
    lines = to_lines(html)
    text = "\n".join(lines)

    raw: list[tuple[str, str]] = []
    current_tier: str | None = None
    pending: list[str] = []

    def push(names: list[str], tier: str | None) -> None:
        if not tier:
            return
        for n in names:
            raw.append((n, tier))

    for line in lines:
        tier = _tier_of(line)
        if tier:
            push(pending, current_tier)
            pending, current_tier = [], tier
            if "、" in line or "，" in line:
                tail = re.split(r"[：:]", line, maxsplit=1)
                if len(tail) == 2:
                    for seg in re.split(r"[、,，/]", tail[1]):
                        cand = _clean_name(seg)
                        if _is_name_line(cand):
                            pending.append(cand)
            else:
                cand = _clean_name(line)
                if _is_name_line(cand):
                    pending.append(cand)
            continue
        if current_tier and not pending and _is_name_line(line):
            pending.append(_clean_name(line))
    push(pending, current_tier)

    seen: dict[str, dict] = {}
    for name, tier in raw:
        name = _clean_name(name)
        if not name or not _is_name_line(name):
            continue

        units = _heroes_in_name(name, unit_names)
        if len(units) < 3:
            for m in re.finditer(re.escape(name), text):
                window = text[m.start(): m.start() + 700]
                win_units = _match_units(window, unit_names, limit=8)
                if len(win_units) >= 3:
                    units = list(dict.fromkeys(units + win_units))[:8]
                    break

        items: list[str] = []
        for m in re.finditer(re.escape(name), text):
            window = text[m.start(): m.start() + 800]
            got = _match_items(window, item_names)
            if len(got) > len(items):
                items = got
            if len(items) >= 3:
                break

        if len(units) < 3:
            continue
        entry = {"name": name, "tier": tier, "units": units[:8], "items": items[:3]}
        old = seen.get(name)
        if old is None or TIER_ORDER.get(tier, 9) < TIER_ORDER.get(old["tier"], 9):
            seen[name] = entry

    return list(seen.values())


# ---------- 结构化 ----------

def build_comp(season: str, mode: str, entry: dict, source: dict, ctx: dict) -> dict | None:
    """把一条测评条目补成完整 Comp：人口、羁绊都由真实静态数据确定性计算。"""
    units_lookup = ctx["units"]
    traits_lookup = ctx["traits"]

    seed_units = [units_lookup[n] for n in entry["units"] if n in units_lookup]
    if len(seed_units) < 3:
        return None
    roster = comps_demo.complete_roster(seed_units, list(units_lookup.values()), size=8)
    roster = sorted(roster, key=lambda u: (-u["cost"], u["name"]))
    wild = sum(1 for u in roster if any("野怪" in t for t in u["traits"]))
    if wild >= 3:      # 召唤物/野怪阵容不属于常规运营阵容，丢弃
        return None

    counts: dict[str, int] = {}
    for u in roster:
        for t in u["traits"]:
            counts[t] = counts.get(t, 0) + 1
    trait_list = []
    for tname, cnt in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])):
        th = traits_lookup.get(tname, [])
        idx = None
        for i, v in enumerate(th):
            if cnt >= v:
                idx = i
        if cnt >= 2 or idx is not None:
            trait_list.append({"name": tname, "count": cnt, "tier_index": idx})

    # 核心以测评原文识别出的弈子为准（名字里认出的英雄排在最前），不再按费用重排
    core_names = [n for n in entry["units"] if n in units_lookup][:3]
    items_map = {core_names[0]: entry["items"]} if entry["items"] else {}

    name = entry["name"]
    cid = f"{season}-{mode}-wr-{hashlib.sha1(name.encode()).hexdigest()[:6]}"
    return {
        "id": cid, "season_id": season, "name": name,
        "core_units": [{"name": n, "star": 2, "items": items_map.get(n, [])} for n in core_names],
        "board": [{"name": u["name"], "star": 2, "items": items_map.get(u["name"], [])} for u in roster],
        "traits": trait_list, "items": items_map, "variants": [],
        "avg_placement": None, "top4_rate": None, "win_rate": None, "sample_size": None,
        "tier": entry["tier"], "source": f"web-review:{source['host']}",
        "note": f"{source['host']} {source.get('version') or ''} 版本测评梯队，口径见原文",
        "mode": mode, "source_url": source["url"],
    }


def refresh_season(season: str, ctx: dict, mode: str = "classic", force: bool = False,
                   limit: int = 24) -> dict:
    """抓取该赛季全部测评源，返回 {comps, sources, errors}。"""
    entries: list[dict] = []
    used: list[dict] = []
    errors: list[str] = []
    for src in SOURCES.get(season, []):
        html = fetch_text(src["url"], force=force)
        if not html:
            errors.append(f"{src['host']} 抓取失败或被 robots.txt 拒绝")
            continue
        parsed = parse_review(html, list(ctx["units"].keys()), list(ctx["items"].keys()))
        if not parsed:
            errors.append(f"{src['host']} 未解析出可用梯队条目")
            continue
        for e in parsed:
            entries.append({**e, "_src": src})
        used.append(src)

    comps: list[dict] = []
    seen: set[str] = set()
    for e in entries:
        src = e.pop("_src")
        c = build_comp(season, mode, e, src, ctx)
        if not c or c["name"] in seen:
            continue
        seen.add(c["name"])
        comps.append(c)
    # 分层配额，避免整张榜被 T0 挤满，保留梯度信息
    comps.sort(key=lambda c: TIER_ORDER.get(c["tier"], 9))
    quota = {"S": 12, "A": 8, "B": 4, "C": 2}
    kept: list[dict] = []
    for c in comps:
        q = quota.get(c["tier"], 2)
        if q <= 0:
            continue
        quota[c["tier"]] = q - 1
        kept.append(c)
        if len(kept) >= limit:
            break
    return {"comps": kept, "sources": used, "errors": errors}
