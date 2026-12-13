"""把小红书小程序版（miniprogram-xhs）收成「小组件」单页版（miniprogram-xhs-widget）。

小红书小组件的硬约束（官方文档 DC026740 / DC602239）：
1. 单个小组件只允许 1 个页面 —— 页面栈、navigateTo 全部作废
2. 包体积 ≤ 2M
3. 不支持支付、交易、导航栏等复杂能力

所以这里把 4 个页面合成 1 页：棋盘做主体，强度榜/详情/推荐不再跳页，
推荐改成页内半屏浮层（复用 utils/engine.js 的确定性推荐）。
"""

from __future__ import annotations

import json
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "miniprogram-xhs"
DST = ROOT / "miniprogram-xhs-widget"

OLD_GO = """    goRecommend() {
        if (!store.onBoardCount(this.state)) {
            toast('先往棋盘上放几个弈子');
            return;
        }
        store.saveState(this.state);
        xhs.navigateTo({ url: '/pages/recommend/recommend' });
    },
"""

NEW_GO = """    goRecommend() {
        if (!store.onBoardCount(this.state)) {
            toast('先往棋盘上放几个弈子');
            return;
        }
        store.saveState(this.state);
        this.buildRecommend();
    },

    /* --------- 推荐（页内浮层，小组件只允许一个页面，不能跳页） --------- */

    buildRecommend() {
        const state = store.loadState();
        const board = store.toBoardState(state);
        const result = engine.recommend(board);
        const BD_LABELS = {
            core_units: '核心已就位',
            trait_fit: '羁绊契合',
            item_reuse: '装备可复用',
            strength: '榜单强度',
            augment_fit: '海克斯契合',
            level_fit: '等级匹配',
            pivot: '转型成本',
        };
        const BD_ORDER = ['core_units', 'trait_fit', 'item_reuse', 'strength', 'augment_fit', 'level_fit', 'pivot'];
        const matches = (result.matches || []).slice(0, 3).map(function (m) {
            const comp = engine.compsById[m.comp_id] || {};
            const tier = engine.tierOf(comp);
            return {
                compId: m.comp_id,
                name: m.name,
                tier: tier.label,
                tierClass: tier.cls,
                scorePct: Math.round(m.score * 100),
                breakdown: BD_ORDER.filter(function (k) {
                    return m.breakdown[k] !== undefined;
                }).map(function (k) {
                    return {
                        key: k,
                        label: BD_LABELS[k],
                        pct: Math.round(Math.max(0, Math.min(1, m.breakdown[k])) * 100),
                        negative: k === 'pivot',
                    };
                }),
                reasons: (m.reasons || []).slice(0, 3),
                missing: (m.missing_units || []).join('、') || '无',
                pivot: m.pivot_cost,
                coreText: (comp.core_units || []).map(function (u) { return u.name; }).join('、'),
            };
        });
        this.setData({
            recOpen: true,
            recLoading: false,
            recEmpty: !matches.length,
            recSummary: state.level + ' 级 · ' + state.gold + ' 金 · ' + state.stage + ' · 场上 ' + store.onBoardCount(state) + ' 人',
            recMatches: matches,
        });
    },

    closeRecommend() {
        this.setData({ recOpen: false });
    },

    applyMatch(event) {
        const id = event.currentTarget.dataset.id;
        const res = store.applyComp(this.state, id);
        this.commit();
        this.setData({ recOpen: false });
        toast((res && res.msg) || '已套用这套阵容');
    },

    noop() {},
"""

DATA_ADD = """        recOpen: false,
        recLoading: true,
        recSummary: '',
        recMatches: [],
        recEmpty: false,
"""

REC_LAYER = """
    <!-- 推荐浮层：单页内半屏，不跳页 -->
    <view class="rec-layer" xhs:if="{{recOpen}}">
        <view class="rec-mask" bindtap="closeRecommend"></view>
        <view class="rec-sheet">
            <view class="rec-head">
                <view class="grow">
                    <view class="card-title">这套怎么补</view>
                    <view class="tiny muted">{{recSummary}}</view>
                </view>
                <view class="rec-close" bindtap="closeRecommend">关闭</view>
            </view>
            <scroll-view scroll-y class="rec-scroll">
                <view xhs:if="{{recEmpty}}" class="card muted">当前局面和榜单阵容差得太远，先定一个能用的主 C。</view>
                <view class="match-card" xhs:for="{{recMatches}}" xhs:key="compId">
                    <view class="match-head">
                        <view class="tier {{item.tierClass}}">{{item.tier}}</view>
                        <view class="grow">
                            <view class="match-name ellipsis">#{{index + 1}} {{item.name}}</view>
                            <view class="tiny ellipsis">核心：{{item.coreText}}</view>
                        </view>
                        <view class="match-score mono">{{item.scorePct}}%</view>
                    </view>
                    <view class="bd-list">
                        <view class="bd-item" xhs:for="{{item.breakdown}}" xhs:key="key" xhs:for-item="bd">
                            <text class="bd-label">{{bd.label}}</text>
                            <view class="bd-track">
                                <view class="bd-fill {{bd.negative ? 'neg' : ''}}" style="width: {{bd.pct}}%"></view>
                            </view>
                            <text class="bd-val mono">{{bd.pct}}%</text>
                        </view>
                    </view>
                    <view class="reasons">
                        <view class="reason" xhs:for="{{item.reasons}}" xhs:key="*this" xhs:for-item="r">· {{r}}</view>
                    </view>
                    <view class="tiny match-meta">缺核心：{{item.missing}} · 转型成本约 {{item.pivot}} 金</view>
                    <view class="btn primary block apply" data-id="{{item.compId}}" bindtap="applyMatch">摆到棋盘</view>
                </view>
                <view class="tiny muted rec-foot">全部由确定性规则在本地算，不上传任何数据。</view>
            </scroll-view>
        </view>
    </view>
"""

REC_CSS = """
/* ---------- 推荐浮层（小组件单页版新增） ---------- */
.rec-layer {
    position: fixed;
    left: 0;
    right: 0;
    top: 0;
    bottom: 0;
    z-index: 60;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
}

.rec-mask {
    flex: 1;
    background: rgba(0, 0, 0, 0.55);
}

.rec-sheet {
    height: 76vh;
    background: #0f131a;
    border-radius: 28rpx 28rpx 0 0;
    border-top: 1rpx solid #2a3342;
    display: flex;
    flex-direction: column;
    padding: 22rpx 22rpx calc(22rpx + env(safe-area-inset-bottom));
}

.rec-head {
    display: flex;
    align-items: center;
    gap: 16rpx;
    padding-bottom: 16rpx;
}

.rec-close {
    font-size: 24rpx;
    color: #f0c05a;
    padding: 8rpx 16rpx;
    border: 1rpx solid #3a2f18;
    border-radius: 999rpx;
}

.rec-scroll {
    flex: 1;
    min-height: 0;
}

.rec-foot {
    text-align: center;
    padding: 18rpx 0 8rpx;
}
"""


def build() -> int:
    if not SRC.exists():
        print(f"找不到 {SRC}")
        return 1
    if DST.exists():
        shutil.rmtree(DST)
    DST.mkdir(parents=True)

    for name in ("data", "utils"):
        shutil.copytree(SRC / name, DST / name)
    for name in ("app.js", "app.css"):
        shutil.copy2(SRC / name, DST / name)
    (DST / "project.config.json").write_text(
        (SRC / "project.config.json").read_text(encoding="utf-8").replace('"jcc-xhs"', '"jcc-xhs-widget"'),
        encoding="utf-8",
    )

    app_json = json.loads((SRC / "app.json").read_text(encoding="utf-8"))
    app_json["pages"] = ["pages/index/index"]
    (DST / "app.json").write_text(json.dumps(app_json, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    page_dir = DST / "pages" / "index"
    page_dir.mkdir(parents=True)

    js = (SRC / "pages/board/board.js").read_text(encoding="utf-8")
    if OLD_GO not in js:
        print("board.js 里的 goRecommend 结构和预期不一致，先看一眼再改")
        return 1
    js = js.replace(OLD_GO, NEW_GO)
    js = js.replace("    data: {\n", "    data: {\n" + DATA_ADD, 1)
    (page_dir / "index.js").write_text(js, encoding="utf-8")

    xhsml = (SRC / "pages/board/board.xhsml").read_text(encoding="utf-8")
    idx = xhsml.rstrip().rfind("</view>")
    xhsml = xhsml[:idx] + REC_LAYER + xhsml[idx:]
    (page_dir / "index.xhsml").write_text(xhsml, encoding="utf-8")

    css = (SRC / "pages/board/board.css").read_text(encoding="utf-8")
    css += (SRC / "pages/recommend/recommend.css").read_text(encoding="utf-8")
    css += REC_CSS
    (page_dir / "index.css").write_text(css, encoding="utf-8")

    page_cfg = json.loads((SRC / "pages/board/board.json").read_text(encoding="utf-8"))
    page_cfg["navigationBarTitleText"] = "阵容个性化推荐"
    (page_dir / "index.json").write_text(json.dumps(page_cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    size = sum(p.stat().st_size for p in DST.rglob("*") if p.is_file())
    print(f"生成 {DST.relative_to(ROOT)}：单页 · {size / 1024:.1f} KB")
    return 0


if __name__ == "__main__":
    raise SystemExit(build())
