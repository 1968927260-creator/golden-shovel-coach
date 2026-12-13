"""API 数据模型（Pydantic v2）。"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


# ---------- 静态数据 ----------

class Season(BaseModel):
    id: str
    name: str
    set_number: int | None = None
    version: str | None = None
    source: str | None = None
    data_status: str = "live"
    updated_at: str | None = None


class Unit(BaseModel):
    id: str
    name: str
    cost: int
    traits: list[str] = []
    role: str | None = None


class Trait(BaseModel):
    id: str
    name: str
    thresholds: list[int] = []
    desc: str | None = None


class Item(BaseModel):
    id: str
    name: str
    type: str = "completed"
    composition: list[str] = []
    season_id: str | None = None
    unique: bool = False
    desc: str | None = None


class Augment(BaseModel):
    id: str
    name: str
    season_id: str | None = None
    tier: str = "unknown"
    desc: str | None = None


class CompUnit(BaseModel):
    name: str
    star: int = 2
    items: list[str] = []


class CompTrait(BaseModel):
    name: str
    count: int
    tier_index: int | None = None          # 0-based 档位，None 表示未激活


class Comp(BaseModel):
    id: str
    season_id: str
    name: str
    core_units: list[CompUnit] = []
    board: list[CompUnit] = []
    traits: list[CompTrait] = []
    items: dict[str, list[str]] = {}
    variants: list[dict[str, Any]] = []
    avg_placement: float | None = None
    top4_rate: float | None = None
    win_rate: float | None = None
    sample_size: int | None = None
    tier: str | None = None
    source: str | None = None
    note: str | None = None


# ---------- 局面录入 ----------

class BoardUnit(BaseModel):
    name: str
    star: int = Field(default=1, ge=1, le=3)
    items: list[str] = []
    position: tuple[int, int] | None = None
    confidence: float | None = None        # 截图识别置信度，手动录入为 None


class BoardState(BaseModel):
    season: str
    mode: str = "classic"        # 同一赛季下的玩法通道，默认经典排位
    units: list[BoardUnit] = []
    bench: list[BoardUnit] = []
    owned_items: list[str] = []  # 手里还没装上的散件/成装（备战席与装备栏）
    augments: list[str] = []     # 已选强化符文（海克斯）
    level: int = Field(default=7, ge=1, le=10)
    gold: int = Field(default=0, ge=0)
    stage: str = "3-2"
    hp: int = Field(default=50, ge=-100, le=100)


# ---------- 推荐结果 ----------

class Verification(BaseModel):
    status: Literal["pass", "warn", "fail"]
    checks: list[dict[str, Any]] = []      # {name, status, detail}
    filtered: bool = False


class CompMatch(BaseModel):
    comp_id: str
    name: str
    score: float
    tier: str | None = None
    breakdown: dict[str, float] = {}
    reasons: list[str] = []
    missing_units: list[str] = []
    extra_units: list[str] = []
    pivot_cost: int = 0                     # 转型成本（金币估算）
    verification: Verification = Verification(status="warn")


class Advice(BaseModel):
    d_or_level: str = ""                    # "优先D牌" / "优先升级" / "观望"
    d_or_level_reason: str = ""
    item_priority: list[str] = []
    tempo: list[str] = []
    pivots: list[dict[str, Any]] = []


class Recommendation(BaseModel):
    season: str
    mode: str = "classic"
    engine: str = "deterministic-v1"
    board: BoardState
    current_traits: list[CompTrait] = []
    matches: list[CompMatch] = []
    advice: Advice = Advice()
    notes: list[str] = []


class IdentifyResult(BaseModel):
    state: Literal["ok", "partial", "unavailable"]
    board: BoardState
    engine: str = ""
    confidence: float = 0.0
    details: list[dict[str, Any]] = []
    guidance: list[str] = []


# ---------- 埋点 ----------

class TrackEvent(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    props: dict[str, Any] = {}
    ts: int | None = None                  # 前端毫秒时间戳，仅用于还原时序


class TrackBatch(BaseModel):
    session_id: str | None = None
    source: Literal["web", "minitool", "miniprogram"] = "web"
    events: list[TrackEvent] = Field(default_factory=list, max_length=200)
