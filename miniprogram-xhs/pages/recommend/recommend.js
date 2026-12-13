const engine = require('../../utils/engine.js');
const store = require('../../utils/store.js');
const fmt = require('../../utils/format.js');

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

const CHECK_CLASS = { pass: 'pass', warn: 'warn', error: 'err' };

Page({
    data: {
        loading: true,
        summary: '',
        currentTraits: [],
        matches: [],
        advice: null,
        notes: [],
        rejected: [],
        empty: false,
    },

    onLoad() {
        const state = store.loadState();
        const board = store.toBoardState(state);
        const result = engine.recommend(board);

        const matches = result.matches.map(function (m) {
            const breakdown = BD_ORDER.filter(function (k) {
                return m.breakdown[k] !== undefined;
            }).map(function (k) {
                return {
                    key: k,
                    label: BD_LABELS[k],
                    pct: Math.round(Math.max(0, Math.min(1, m.breakdown[k])) * 100),
                    negative: k === 'pivot',
                };
            });
            const checks = (m.verification.checks || []).map(function (c) {
                return {
                    name: c.name,
                    detail: c.detail,
                    cls: CHECK_CLASS[c.status] || 'warn',
                    mark: fmt.checkMark(c.status),
                };
            });
            const comp = engine.compsById[m.comp_id] || {};
            const tier = engine.tierOf(comp);
            return {
                compId: m.comp_id,
                name: m.name,
                tier: tier.label,
                tierClass: tier.cls,
                scorePct: Math.round(m.score * 100),
                breakdown: breakdown,
                reasons: m.reasons || [],
                missing: (m.missing_units || []).join('、') || '无',
                pivot: m.pivot_cost,
                checks: checks,
                coreText: (comp.core_units || []).map(function (u) { return u.name; }).join('、'),
                traitText: (comp.traits || []).map(function (t) { return t.name + ' ' + t.count; }).join(' · '),
            };
        });

        const currentTraits = (result.current_traits || []).filter(function (t) {
            return t.count >= 2;
        }).map(function (t) {
            return {
                name: t.name,
                count: t.count,
                active: t.tier_index !== null && t.tier_index !== undefined,
            };
        });

        const a = result.advice || {};
        this.setData({
            loading: false,
            summary: state.level + ' 级 · ' + state.gold + ' 金 · ' + state.stage + ' · ' + state.hp + ' 血 · 场上 ' + store.onBoardCount(state) + ' 人',
            currentTraits: currentTraits,
            matches: matches,
            empty: !matches.length,
            advice: {
                dOrLevel: a.d_or_level || '—',
                reason: a.d_or_level_reason || '',
                itemPriority: a.item_priority || [],
                tempo: a.tempo || [],
                augments: a.augments || [],
                pivots: a.pivots || [],
            },
            notes: result.notes || [],
            rejected: result.rejected || [],
        });
    },

    applyMatch(event) {
        const id = event.currentTarget.dataset.id;
        try {
            xhs.setStorageSync('jcc-apply-comp', id);
        } catch (e) {
            xhs.showToast({ title: '存储失败', icon: 'none' });
            return;
        }
        xhs.navigateBack();
    },

    backToBoard() {
        xhs.navigateBack();
    },

    onShareAppMessage() {
        return {
            title: '这套阵容匹配度 ' + ((this.data.matches[0] && this.data.matches[0].scorePct) || 0) + '% · 金铲铲 S19',
            path: '/pages/index/index',
        };
    },
});
