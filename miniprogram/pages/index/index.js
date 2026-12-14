const engine = require('../../utils/engine.js');
const fmt = require('../../utils/format.js');

const SORTS = [
    { key: 'tier', label: '评级' },
    { key: 'avg_placement', label: '平均排名' },
    { key: 'top4_rate', label: '前四率' },
    { key: 'win_rate', label: '登顶率' },
    { key: 'sample_size', label: '样本' },
];

// 默认方向：评级 S→C、平均排名 低→高；率类与样本 高→低
const DEFAULT_ASC = { tier: true, avg_placement: true, top4_rate: false, win_rate: false, sample_size: false };

// 源站细分档位的先后：A+ 要排在 A 前面，同一 T 档里也照这个顺序
const GRADE_ORDER = {
    'S+': 0, S: 1, 'S-': 2,
    'A+': 3, A: 4, 'A-': 5,
    'B+': 6, B: 7, 'B-': 8,
    'C+': 9, C: 10, 'C-': 11, D: 12,
};

function gradeRank(comp) {
    const g = comp.grade || comp.tier || 'C';
    return GRADE_ORDER[g] === undefined ? 9 : GRADE_ORDER[g];
}

Page({
    data: {
        meta: {},
        sorts: SORTS,
        sortKey: 'tier',
        sortAsc: true,
        sortLabel: '评级',
        arrow: '↑',
        list: [],
        statLine: '',
    },

    onLoad() {
        this.renderMeta();
        this.render();
    },

    // 榜单热更新是异步的（app.onLaunch 里联网拉取），每次切回本页都用引擎最新数据重绘。
    onShow() {
        this.renderMeta();
        this.render();
    },

    renderMeta() {
        const meta = engine.season.meta;
        const app = getApp();
        const mode = app && app.globalData ? app.globalData.rankMode : 'builtin';
        const modeText = mode === 'live' ? '已更新至今日' : (mode === 'cache' ? '本地缓存' : '内置榜单');
        this.setData({
            meta: {
                label: meta.label,
                version: meta.clientVersion,
                count: meta.counts,
                generatedAt: meta.generatedAt,
                rankSource: meta.rankSource,
                rankDate: meta.rankDate || '',
                rankUpdatedAt: meta.rankUpdatedAt || '',
                rankModeText: modeText,
            },
        });
    },

    pickSort(event) {
        const key = event.currentTarget.dataset.key;
        const asc = key === this.data.sortKey ? !this.data.sortAsc : DEFAULT_ASC[key];
        this.setData({ sortKey: key, sortAsc: asc });
        this.render();
    },

    render() {
        const key = this.data.sortKey;
        const asc = this.data.sortAsc;
        const comps = engine.season.comps.slice();

        comps.sort(function (a, b) {
            if (key === 'tier') {
                const ra = engine.tierOf(a).rank;
                const rb = engine.tierOf(b).rank;
                if (ra !== rb) return asc ? ra - rb : rb - ra;
                const ga = gradeRank(a);
                const gb = gradeRank(b);
                if (ga !== gb) return asc ? ga - gb : gb - ga;
                // 同一档内按平均排名，缺统计的沉底
                const aa = a.avg_placement;
                const ab = b.avg_placement;
                if (aa === null || aa === undefined) return 1;
                if (ab === null || ab === undefined) return -1;
                if (aa !== ab) return asc ? aa - ab : ab - aa;
                return a.name < b.name ? -1 : 1;
            }
            const va = a[key];
            const vb = b[key];
            if (va === null || va === undefined) return 1;
            if (vb === null || vb === undefined) return -1;
            if (va !== vb) return asc ? va - vb : vb - va;
            return a.name < b.name ? -1 : 1;
        });

        const list = comps.map(function (c) {
            const core = (c.core_units || []).map(function (u) { return u.name; });
            const tier = engine.tierOf(c);
            const trend = engine.trendOf(c);
            return {
                id: c.id,
                name: c.name,
                tier: tier.label,
                grade: c.grade || c.tier || '',
                tierClass: tier.cls,
                core: core.join('、'),
                avg: fmt.num(c.avg_placement),
                top4: fmt.pct(c.top4_rate),
                win: fmt.pct(c.win_rate),
                sample: fmt.sample(c.sample_size),
                source: fmt.sourceLabel(c.source),
                rank: c.rank || '',
                trendArrow: trend.arrow,
                trendClass: trend.cls,
                trendText: trend.text,
            };
        });

        const label = SORTS.filter(function (s) { return s.key === key; })[0].label;
        this.setData({
            list: list,
            sortLabel: label,
            arrow: asc ? '↑' : '↓',
            statLine: comps.length + ' 套 · 排序 ' + label + (asc ? ' ↑' : ' ↓'),
        });
    },

    openComp(event) {
        wx.navigateTo({ url: '/pages/comp/comp?id=' + encodeURIComponent(event.currentTarget.dataset.id) });
    },

    goBoard() {
        wx.navigateTo({ url: '/pages/board/board' });
    },

    onShareAppMessage() {
        return {
            title: '金铲铲 S19 强度榜 · 阵容个性化推荐',
            path: '/pages/index/index',
        };
    },

    onShareTimeline() {
        return { title: '金铲铲 S19 强度榜 · 阵容个性化推荐' };
    },
});
