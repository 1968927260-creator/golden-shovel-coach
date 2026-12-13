const engine = require('../../utils/engine.js');
const fmt = require('../../utils/format.js');

function unitTile(u, failed) {
    const info = engine.unitsByName[u.name] || {};
    return {
        name: u.name,
        initial: fmt.initial(u.name),
        // 只在图标加载失败时露首字，正常情况摆位图上没有文字
        initialShow: !!(failed && failed[u.name]),
        icon: info.icon || '',
        costClass: fmt.costClass(info.cost),
        cost: info.cost || 1,
        star: u.star || 2,
        dots: (function (n) {
            const out = [];
            for (let i = 0; i < Math.max(1, Math.min(3, n)); i += 1) out.push(i);
            return out;
        })(u.star || 2),
        items: (u.items || []).map(function (n) {
            const it = engine.itemsByName[n] || {};
            return { name: n, icon: it.icon || '', initial: fmt.initial(n) };
        }),
    };
}

function buildCells(units, failed) {
    const cells = [];
    for (let i = 0; i < engine.HEX_COUNT; i += 1) cells.push({ empty: true, idx: i, items: [], dots: [] });
    engine.layoutBoard(engine.orderForBoard(units)).forEach(function (seat) {
        const t = unitTile(seat.unit, failed);
        cells[seat.idx] = Object.assign({ empty: false, idx: seat.idx }, t);
    });
    return cells;
}

Page({
    data: {
        ready: false,
        comp: null,
        rows: [],
        coreUnits: [],
        traits: [],
        itemGroups: [],
        variants: [],
        stats: [],
        traitSheet: null,
    },

    onLoad(query) {
        this.iconFail = {};
        const comp = engine.compsById[decodeURIComponent(query.id || '')];
        if (!comp) {
            xhs.showToast({ title: '这套阵容不存在', icon: 'none' });
            return;
        }
        const units = (comp.board || []).filter(function (u) { return engine.unitsByName[u.name]; });
        const cells = buildCells(units, this.iconFail);
        const rows = [];
        for (let r = 0; r < engine.HEX_ROWS; r += 1) {
            rows.push({
                key: r,
                cls: r === 0 ? 'first' : (r % 2 === 1 ? 'odd' : ''),
                cells: cells.slice(r * engine.HEX_COLS, (r + 1) * engine.HEX_COLS),
            });
        }

        const coreUnits = (comp.core_units || []).map(function (u) {
            const info = engine.unitsByName[u.name] || {};
            return {
                name: u.name,
                initial: fmt.initial(u.name),
                icon: info.icon || '',
                costClass: fmt.costClass(info.cost),
                star: fmt.starText(u.star || 2),
                items: (u.items || []).map(function (n) {
                    const it = engine.itemsByName[n] || {};
                    return { name: n, icon: it.icon || '', initial: fmt.initial(n) };
                }),
            };
        });

        const traits = (comp.traits || []).map(function (t) {
            const meta = engine.traitsByName[t.name] || {};
            const thresholds = meta.thresholds || [];
            const active = t.tier_index !== null && t.tier_index !== undefined;
            const nextTh = engine.nextThreshold(t.count, thresholds);
            return {
                name: t.name,
                count: t.count,
                active: active,
                icon: meta.icon || '',
                initial: fmt.initial(t.name),
                tone: active ? 'live' : '',
                hint: active ? '已激活' : (nextTh ? '差 ' + (nextTh - t.count) + ' 人' : '未激活'),
            };
        }).sort(function (a, b) {
            if (a.active !== b.active) return a.active ? -1 : 1;
            return b.count - a.count;
        });

        const itemGroups = Object.keys(comp.items || {}).map(function (name) {
            return {
                unit: name,
                items: (comp.items[name] || []).map(function (n) {
                    const it = engine.itemsByName[n] || {};
                    return { name: n, icon: it.icon || '', initial: fmt.initial(n) };
                }),
            };
        });

        const tier = engine.tierOf(comp);
        this.setData({
            ready: true,
            comp: {
                id: comp.id,
                name: comp.name,
                tier: tier.label,
                grade: comp.grade || comp.tier || '',
                tierClass: tier.cls,
                note: comp.note || '',
                source: fmt.sourceLabel(comp.source),
                sourceUrl: comp.source_url || '',
                unitCount: units.length,
            },
            rows: rows,
            coreUnits: coreUnits,
            traits: traits,
            itemGroups: itemGroups,
            variants: comp.variants || [],
            stats: [
                { label: '平均排名', value: fmt.num(comp.avg_placement) },
                { label: '前四率', value: fmt.pct(comp.top4_rate) },
                { label: '登顶率', value: fmt.pct(comp.win_rate) },
                { label: '样本', value: fmt.sample(comp.sample_size) },
            ],
        });
    },

    /** 图标挂了才在格子里露首字 */
    iconError(event) {
        const name = event.currentTarget.dataset.name;
        if (!name || (this.iconFail && this.iconFail[name])) return;
        this.iconFail = this.iconFail || {};
        this.iconFail[name] = true;
        const patch = {};
        (this.data.rows || []).forEach(function (row, ri) {
            (row.cells || []).forEach(function (cell, ci) {
                if (!cell.empty && cell.name === name) {
                    patch['rows[' + ri + '].cells[' + ci + '].initialShow'] = true;
                }
            });
        });
        if (Object.keys(patch).length) this.setData(patch);
    },

    openTrait(event) {
        const name = event.currentTarget.dataset.name;
        const meta = engine.traitsByName[name] || {};
        let count = 0;
        (this.data.traits || []).forEach(function (t) { if (t.name === name) count = t.count; });
        const thresholds = meta.thresholds || [];
        const levels = meta.levels || {};
        const cur = engine.traitTierIndex(count, thresholds);

        const tiers = thresholds.map(function (v, i) {
            const done = cur !== null && i <= cur;
            const nextOne = cur === null ? i === 0 : i === cur + 1;
            return {
                num: v,
                text: levels[String(v)] || '（官方未给出这一档的说明）',
                done: done,
                need: nextOne && v - count > 0 ? '还差 ' + (v - count) + ' 人' : '',
            };
        });

        const onBoard = {};
        (this.data.rows || []).forEach(function (row) {
            (row.cells || []).forEach(function (c) { if (!c.empty) onBoard[c.name] = 1; });
        });
        const candidates = engine.season.units.filter(function (u) {
            return (u.traits || []).indexOf(name) >= 0 && !onBoard[u.name];
        }).sort(function (a, b) { return a.cost - b.cost; }).slice(0, 9).map(function (u) {
            return { name: u.name, icon: u.icon, initial: fmt.initial(u.name), costClass: fmt.costClass(u.cost) };
        });

        this.setData({
            traitSheet: {
                name: name,
                count: count,
                activeText: cur !== null ? '场上 ' + count + ' 人 · 已激活 (' + thresholds[cur] + ')' : '场上 ' + count + ' 人 · 还没激活',
                tiers: tiers,
                intro: meta.desc || '',
                candidates: candidates,
            },
        });
    },

    closeTrait() {
        this.setData({ traitSheet: null });
    },

    applyToBoard() {
        const id = this.data.comp.id;
        try {
            xhs.setStorageSync('jcc-apply-comp', id);
        } catch (e) {
            xhs.showToast({ title: '存储失败', icon: 'none' });
            return;
        }
        xhs.navigateTo({ url: '/pages/board/board' });
    },

    onShareAppMessage() {
        const comp = this.data.comp || {};
        return {
            title: (comp.name || '金铲铲阵容') + ' · S19 阵容详情',
            path: '/pages/comp/comp?id=' + encodeURIComponent(comp.id || ''),
        };
    },

    onShareTimeline() {
        const comp = this.data.comp || {};
        return { title: (comp.name || '金铲铲阵容') + ' · S19 阵容详情' };
    },
});
