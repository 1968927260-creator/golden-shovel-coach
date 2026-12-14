/**
 * 用小程序真实数据 + 引擎逻辑，预计算四个页面的视图数据，
 * 注入到 app-template.html 生成单文件预览 app-preview.html。
 * 运行：node preview/build_preview.js
 */
const fs = require('fs');
const path = require('path');
const engine = require('../miniprogram/utils/engine.js');
const fmt = require('../miniprogram/utils/format.js');
const season = engine.season;

function initial(n) { return fmt.initial(n); }
function costClassOf(name) { return fmt.costClass((engine.unitsByName[name] || {}).cost); }
function unitIcon(name) { return (engine.unitsByName[name] || {}).icon || ''; }
function itemView(n) {
    const it = engine.itemsByName[n] || {};
    return { name: n, icon: it.icon || '', initial: fmt.initial(n) };
}
function dots(star) {
    const out = [];
    for (let i = 0; i < Math.max(1, Math.min(3, star || 2)); i += 1) out.push(i);
    return out;
}
function buildCells(units) {
    const cells = [];
    for (let i = 0; i < engine.HEX_COUNT; i += 1) cells.push({ empty: true, idx: i, items: [], dots: [] });
    engine.layoutBoard(engine.orderForBoard(units)).forEach(function (seat) {
        const u = seat.unit;
        cells[seat.idx] = {
            empty: false, idx: seat.idx, name: u.name,
            initial: initial(u.name), icon: unitIcon(u.name), costClass: costClassOf(u.name),
            star: u.star || 2, dots: dots(u.star || 2),
            items: (u.items || []).map(itemView),
        };
    });
    return cells;
}
function rowsFromCells(cells) {
    const rows = [];
    for (let r = 0; r < engine.HEX_ROWS; r += 1) {
        rows.push({
            key: r, cls: r === 0 ? 'first' : (r % 2 === 1 ? 'odd' : ''),
            cells: cells.slice(r * engine.HEX_COLS, (r + 1) * engine.HEX_COLS),
        });
    }
    return rows;
}

/* ---------------- 首页：强度榜 ---------------- */
const GRADE_ORDER = { 'S+': 0, S: 1, 'S-': 2, 'A+': 3, A: 4, 'A-': 5, 'B+': 6, B: 7, 'B-': 8, 'C+': 9, C: 10, 'C-': 11, D: 12 };
function gradeRank(c) {
    const g = c.grade || c.tier || 'C';
    return GRADE_ORDER[g] === undefined ? 9 : GRADE_ORDER[g];
}
const comps = season.comps.slice().sort(function (a, b) {
    const ra = engine.tierOf(a).rank, rb = engine.tierOf(b).rank;
    if (ra !== rb) return ra - rb;
    const ga = gradeRank(a), gb = gradeRank(b);
    if (ga !== gb) return ga - gb;
    const aa = a.avg_placement, ab = b.avg_placement;
    if (aa === null || aa === undefined) return 1;
    if (ab === null || ab === undefined) return -1;
    if (aa !== ab) return aa - ab;
    return a.name < b.name ? -1 : 1;
});
const indexData = {
    meta: {
        label: season.meta.label, version: season.meta.clientVersion,
        count: season.meta.counts, generatedAt: season.meta.generatedAt,
        rankSource: season.meta.rankSource,
    },
    statLine: comps.length + ' 套 · 排序 评级 ↑',
    list: comps.map(function (c) {
        const tier = engine.tierOf(c);
        return {
            name: c.name, tier: tier.label, tierClass: tier.cls,
            core: (c.core_units || []).map(function (u) { return u.name; }).join('、'),
            avg: fmt.num(c.avg_placement), top4: fmt.pct(c.top4_rate), win: fmt.pct(c.win_rate),
            sample: fmt.sample(c.sample_size), source: fmt.sourceLabel(c.source),
        };
    }),
};

/* ---------------- 阵容详情（第一套） ---------------- */
const comp = comps[0];
const compUnits = (comp.board || []).filter(function (u) { return engine.unitsByName[u.name]; });
const compTier = engine.tierOf(comp);
const compData = {
    comp: {
        name: comp.name, tier: compTier.label, tierClass: compTier.cls,
        note: comp.note || '', source: fmt.sourceLabel(comp.source),
        sourceUrl: comp.source_url || '', unitCount: compUnits.length,
    },
    stats: [
        { label: '平均排名', value: fmt.num(comp.avg_placement) },
        { label: '前四率', value: fmt.pct(comp.top4_rate) },
        { label: '登顶率', value: fmt.pct(comp.win_rate) },
        { label: '样本', value: fmt.sample(comp.sample_size) },
    ],
    rows: rowsFromCells(buildCells(compUnits)),
    coreUnits: (comp.core_units || []).map(function (u) {
        const info = engine.unitsByName[u.name] || {};
        return {
            name: u.name, initial: initial(u.name), icon: info.icon || '', costClass: fmt.costClass(info.cost),
            star: fmt.starText(u.star || 2),
            items: (u.items || []).map(itemView),
        };
    }),
    traits: (comp.traits || []).map(function (t) {
        const meta = engine.traitsByName[t.name] || {};
        const active = t.tier_index !== null && t.tier_index !== undefined;
        const nextTh = engine.nextThreshold(t.count, meta.thresholds || []);
        return {
            name: t.name, count: t.count, active: active, icon: meta.icon || '',
            initial: initial(t.name),
            hint: active ? '已激活' : (nextTh ? '差 ' + (nextTh - t.count) + ' 人' : '未激活'),
        };
    }).sort(function (a, b) {
        if (a.active !== b.active) return a.active ? -1 : 1;
        return b.count - a.count;
    }),
    itemGroups: Object.keys(comp.items || {}).map(function (name) {
        return { unit: name, items: (comp.items[name] || []).map(itemView) };
    }),
    variants: comp.variants || [],
};

/* ---------------- 你的阵容（示例盘面） ---------------- */
const boardUnits = compUnits.map(function (u) {
    return { name: u.name, star: u.star || 2, items: (u.items || []).slice() };
});
const bboard = {
    level: 7, gold: 20, stage: '3-2', hp: 60,
    units: boardUnits, bench: [], owned_items: [], augments: [],
};
const activeTraits = engine.currentTraits(bboard).filter(function (t) { return t.count >= 2; }).map(function (t) {
    return {
        name: t.name, count: t.count, active: t.tier_index !== null && t.tier_index !== undefined,
        initial: initial(t.name), icon: (engine.traitsByName[t.name] || {}).icon || '',
    };
});
const heroList = season.units.slice(0, 36).map(function (u) {
    return { name: u.name, initial: initial(u.name), icon: u.icon || '', costClass: fmt.costClass(u.cost) };
});
const components = season.items.filter(function (i) { return i.type === 'component'; }).map(function (i) {
    return { name: i.name, initial: initial(i.name), icon: i.icon || '' };
});
const completed = season.items.filter(function (i) { return i.type === 'completed'; }).slice(0, 36).map(function (i) {
    return { name: i.name, initial: initial(i.name), icon: i.icon || '', recipe: (i.composition || []).join(' + ') };
});
const augList = season.augments.slice(0, 24).map(function (a) {
    return { name: a.name, initial: initial(a.name), icon: a.icon || '', tier: a.tier || 'gold', tierZh: fmt.tierZh(a.tier) };
});
const onBoardNames = {};
activeTraits.forEach(function (t) { onBoardNames[t.name] = t.count; });
const traitsAll = season.traits.map(function (t) {
    return {
        name: t.name, initial: initial(t.name), icon: t.icon || '',
        count: onBoardNames[t.name] || 0, active: !!onBoardNames[t.name],
    };
}).sort(function (a, b) {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return b.count - a.count;
});
const boardData = {
    rows: rowsFromCells(buildCells(boardUnits)),
    activeTraits: activeTraits,
    heroList: heroList,
    components: components,
    completed: completed,
    augList: augList,
    traitsAll: traitsAll,
    costFilters: [1, 2, 3, 4, 5, 7].map(function (c) { return { key: c, label: c + '费' }; }),
    tabs: [
        { key: 'hero', label: '英雄' }, { key: 'item', label: '装备' },
        { key: 'aug', label: '海克斯' }, { key: 'trait', label: '羁绊' },
    ],
    panelTitles: { hero: '弈子池', item: '装备', aug: '海克斯', trait: '羁绊' },
    panelHints: {
        hero: '', item: '长按装备拖到棋子身上，散件会自动合成',
        aug: '按分类 / 阶位筛，越靠前越契合当前阵容', trait: '点徽章看各档效果与池里还能补谁',
    },
    dragTip: '长按棋子拖动换位 · 拖弈子/装备到棋子身上',
    onBoard: boardUnits.length,
};

/* ---------------- 生成推荐（真实引擎结果） ---------------- */
const BD_LABELS = {
    core_units: '核心已就位', trait_fit: '羁绊契合', item_reuse: '装备可复用',
    strength: '榜单强度', augment_fit: '海克斯契合', level_fit: '等级匹配', pivot: '转型成本',
};
const BD_ORDER = ['core_units', 'trait_fit', 'item_reuse', 'strength', 'augment_fit', 'level_fit', 'pivot'];
const CHECK_CLASS = { pass: 'pass', warn: 'warn', error: 'err' };
const recResult = engine.recommend(bboard);
const recommendData = {
    summary: '7 级 · 20 金 · 3-2 · 60 血 · 场上 ' + boardUnits.length + ' 人',
    currentTraits: (recResult.current_traits || []).filter(function (t) { return t.count >= 2; }).map(function (t) {
        return { name: t.name, count: t.count, active: t.tier_index !== null && t.tier_index !== undefined };
    }),
    matches: recResult.matches.map(function (m) {
        const c = engine.compsById[m.comp_id] || {};
        const tier = engine.tierOf(c);
        return {
            name: m.name, tier: tier.label, tierClass: tier.cls,
            scorePct: Math.round(m.score * 100),
            breakdown: BD_ORDER.filter(function (k) { return m.breakdown[k] !== undefined; }).map(function (k) {
                return {
                    key: k, label: BD_LABELS[k],
                    pct: Math.round(Math.max(0, Math.min(1, m.breakdown[k])) * 100),
                    negative: k === 'pivot',
                };
            }),
            reasons: m.reasons || [],
            missing: (m.missing_units || []).join('、') || '无',
            pivot: m.pivot_cost,
            checks: (m.verification.checks || []).map(function (ck) {
                return { name: ck.name, cls: CHECK_CLASS[ck.status] || 'warn', mark: fmt.checkMark(ck.status) };
            }),
            coreText: (c.core_units || []).map(function (u) { return u.name; }).join('、'),
        };
    }),
    empty: !recResult.matches.length,
    notes: recResult.notes || [],
    advice: (function () {
        const a = recResult.advice || {};
        return {
            dOrLevel: a.d_or_level || '—', reason: a.d_or_level_reason || '',
            itemPriority: a.item_priority || [], tempo: a.tempo || [],
            augments: a.augments || [], pivots: a.pivots || [],
        };
    })(),
};

const DATA = { index: indexData, comp: compData, board: boardData, recommend: recommendData };

/* ---------------- 注入模板 ---------------- */
const tplPath = path.join(__dirname, 'app-template.html');
const outPath = path.join(__dirname, 'app-preview.html');
const tpl = fs.readFileSync(tplPath, 'utf8');
const json = JSON.stringify(DATA).replace(/</g, '\\u003c'); // 防止图标 URL 里的 < 破坏 script
const out = tpl.replace('/*__PREVIEW_DATA__*/null', json);
fs.writeFileSync(outPath, out, 'utf8');
console.log('已生成', outPath, '(', (Buffer.byteLength(out, 'utf8') / 1024).toFixed(1), 'KB )');
console.log('阵容数', indexData.list.length, '| 详情棋子', compData.rows.reduce((n, r) => n + r.cells.filter(c => !c.empty).length, 0),
    '| 推荐匹配', recommendData.matches.length, '| 盘面羁绊', activeTraits.length);
