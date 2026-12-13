const engine = require('../../utils/engine.js');
const store = require('../../utils/store.js');
const fmt = require('../../utils/format.js');

const COST_FILTERS = [
    { key: 1, label: '1费' },
    { key: 2, label: '2费' },
    { key: 3, label: '3费' },
    { key: 4, label: '4费' },
    { key: 5, label: '5费' },
    { key: 7, label: '7费' },
];

const AUG_CATS = [
    { key: 'all', label: '全部' },
    { key: 'econ', label: '经济' },
    { key: 'combat', label: '战力' },
    { key: 'item', label: '装备' },
    { key: 'trait', label: '羁绊' },
    { key: 'other', label: '其它' },
];

const AUG_TIERS = [
    { key: 'all', label: '全部阶位' },
    { key: 'silver', label: '银' },
    { key: 'gold', label: '金' },
    { key: 'prismatic', label: '棱彩' },
];

const TIER_ORDER = ['silver', 'gold', 'prismatic', 'unknown'];
const CAT_ORDER = ['econ', 'combat', 'item', 'trait', 'other'];
const TABS = [
    { key: 'hero', label: '英雄' },
    { key: 'item', label: '装备' },
    { key: 'aug', label: '海克斯' },
    { key: 'trait', label: '羁绊' },
];

const ROOT_TITLE = { hero: '弈子池', item: '装备', aug: '海克斯', trait: '羁绊' };
const ROOT_HINT = {
    hero: '长按弈子拖到棋盘落子 · 点一下自动补到后排',
    item: '长按装备拖到棋子身上，散件会自动合成',
    aug: '按分类 / 阶位筛，越靠前越契合当前阵容',
    trait: '点徽章看各档效果与池里还能补谁',
};

const DRAG_TIP = '按住棋子拖动换位 · 长按弈子 / 装备拖到棋盘';

function toast(msg) {
    if (!msg) return;
    xhs.showToast({ title: msg, icon: 'none', duration: 1800 });
}

function starDots(star) {
    const n = Math.max(1, Math.min(3, star || 1));
    const out = [];
    for (let i = 0; i < n; i += 1) out.push(i);
    return out;
}

function itemChips(list) {
    return (list || []).map(function (n, i) {
        const it = engine.itemsByName[n] || {};
        return { idx: i, name: n, icon: it.icon || '', initial: fmt.initial(n) };
    });
}

function unitView(u, failed) {
    if (!u) return null;
    const info = engine.unitsByName[u.name] || {};
    return {
        name: u.name,
        initial: fmt.initial(u.name),
        // 只在官方 CDN 图标加载失败时露出首字兜底，正常情况棋盘上不出现文字
        initialShow: !!(failed && failed[u.name]),
        icon: info.icon || '',
        costClass: fmt.costClass(info.cost),
        cost: info.cost || 1,
        star: u.star || 1,
        dots: starDots(u.star || 1),
        items: itemChips(u.items),
    };
}

function unitPayload(name) {
    const info = engine.unitsByName[name] || {};
    return {
        name: name,
        initial: fmt.initial(name),
        icon: info.icon || '',
        costClass: fmt.costClass(info.cost),
    };
}

function itemPayload(name) {
    const info = engine.itemsByName[name] || {};
    return {
        name: name,
        initial: fmt.initial(name),
        icon: info.icon || '',
        costClass: '',
    };
}

Page({
    data: {
        recOpen: false,
        recLoading: true,
        recSummary: '',
        recMatches: [],
        recEmpty: false,
        rows: [],
        dragTip: DRAG_TIP,
        undo: false,
        undoText: '棋盘已清空 · 4 秒内可撤销',
        activeTraits: [],
        traitsAll: [],
        tabs: TABS,
        panel: 'hero',
        panelRoot: 'hero',
        panelTitle: ROOT_TITLE.hero,
        panelHint: ROOT_HINT.hero,
        canBack: false,
        pendingSlot: -1,
        // 拖拽
        drag: null,
        dragOver: -1,
        // 英雄池
        costFilters: COST_FILTERS,
        costKey: 0,
        traitOptions: [],
        traitIndex: 0,
        heroList: [],
        // 装备
        components: [],
        completed: [],
        craftable: [],
        itemQuery: '',
        // 海克斯
        augSlots: [],
        augCats: AUG_CATS,
        augTiers: AUG_TIERS,
        augCat: 'all',
        augTier: 'all',
        augList: [],
        augHint: '',
        // 面板内的子视图
        unitSheet: null,
        equipSheet: null,
        traitSheet: null,
    },

    onLoad() {
        this.state = store.loadState();
        this.hexRects = [];
        this.dragOverIdx = -1;
        this.iconFail = {};
        this.buildTraitOptions();
        this.refresh();
    },

    onReady() {
        this.measureBoard();
    },

    onResize() {
        this.measureBoard();
    },

    onShow() {
        let pending;
        try {
            pending = xhs.getStorageSync('jcc-apply-comp');
        } catch (e) {
            pending = null;
        }
        if (pending) {
            try {
                xhs.removeStorageSync('jcc-apply-comp');
            } catch (e) {
                // 忽略
            }
            const res = store.applyComp(this.state, pending);
            store.saveState(this.state);
            this.refresh();
            toast(res.msg);
        }
        this.measureBoard();
    },

    buildTraitOptions() {
        const names = engine.season.traits.map(function (t) { return t.name; });
        this.setData({ traitOptions: ['全部羁绊'].concat(names) });
    },

    /** 缓存 28 个格子的屏幕矩形，拖拽落点靠它判定（棋盘固定在页面上半屏，坐标稳定）。 */
    measureBoard() {
        if (!xhs.createSelectorQuery) return;
        const self = this;
        const query = xhs.createSelectorQuery().in(this);
        query.select('#trash').boundingClientRect(function (r) {
            self.trashRect = r
                ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }
                : null;
        });
        query.selectAll('.hex').boundingClientRect(function (rects) {
            if (!rects || rects.length !== engine.HEX_COUNT) return;
            self.hexRects = rects.map(function (r, i) {
                return {
                    idx: i,
                    left: r.left,
                    top: r.top,
                    right: r.right,
                    bottom: r.bottom,
                    cx: r.left + r.width / 2,
                    cy: r.top + r.height / 2,
                    w: r.width,
                    h: r.height,
                };
            });
        }).exec();
    },

    /* ---------------- 视图刷新 ---------------- */

    refresh() {
        const state = this.state;
        const rows = [];
        for (let r = 0; r < engine.HEX_ROWS; r += 1) {
            const cells = [];
            for (let c = 0; c < engine.HEX_COLS; c += 1) {
                const idx = r * engine.HEX_COLS + c;
                const v = unitView(state.slots[idx], this.iconFail);
                const over = this.dragOverIdx === idx;
                if (v) {
                    cells.push(Object.assign({ empty: false, idx: idx, over: over }, v));
                } else {
                    cells.push({ empty: true, idx: idx, over: over, items: [], dots: [] });
                }
            }
            rows.push({ key: r, cls: r === 0 ? 'first' : (r % 2 === 1 ? 'odd' : ''), cells: cells });
        }

        const board = store.toBoardState(state);
        const stats = engine.traitStats(board);
        const traitsAll = stats.map(function (t) {
            return {
                name: t.name,
                count: t.count,
                active: t.tierIndex !== null,
                icon: t.icon,
                initial: fmt.initial(t.name),
            };
        });
        const activeTraits = traitsAll.slice(0, 10);

        this.setData({
            rows: rows,
            activeTraits: activeTraits,
            traitsAll: traitsAll,
        });
        this.refreshItems();
        this.refreshAugments();
        if (this.data.panel === 'hero') this.refreshHero();
        if (this.data.panel === 'unit' && this.data.unitSheet) this.openUnitSheet(this.data.unitSheet.slot, true);
    },

    /** 图标挂了才在格子里露首字，正常情况棋盘上没有任何文字 */
    iconError(event) {
        const name = event.currentTarget.dataset.name;
        if (!name || (this.iconFail && this.iconFail[name])) return;
        this.iconFail = this.iconFail || {};
        this.iconFail[name] = true;
        this.refresh();
    },

    refreshHero() {
        const cost = this.data.costKey;
        const trait = this.data.traitIndex > 0 ? this.data.traitOptions[this.data.traitIndex] : '';
        const q = (this.data.heroQuery || '').trim();
        const list = engine.unitPool({ cost: cost, trait: trait, q: q }).map(function (u) {
            return {
                name: u.name,
                icon: u.icon,
                initial: fmt.initial(u.name),
                costClass: fmt.costClass(u.cost),
                cost: u.cost,
            };
        });
        // 弈子池标题下不再带说明小字，只留网格本身
        this.setData({ heroList: list });
    },

    searchHero(event) {
        this.setData({ heroQuery: event.detail.value || '' });
        this.refreshHero();
    },

    refreshItems() {
        // 装备页只做拖拽来源：不记录库存、不提供单点装
        const components = engine.season.items.filter(function (i) { return i.type === 'component'; }).map(function (i) {
            return { name: i.name, icon: i.icon, initial: fmt.initial(i.name) };
        });
        const q = (this.data.itemQuery || '').trim();
        const completed = engine.season.items.filter(function (i) {
            return i.type === 'completed' && (!q || i.name.indexOf(q) >= 0);
        }).map(function (i) {
            return {
                name: i.name,
                icon: i.icon,
                initial: fmt.initial(i.name),
                recipe: (i.composition || []).join(' + '),
            };
        });
        this.setData({ components: components, completed: completed });
    },

    refreshAugments() {
        const state = this.state;
        const slots = [];
        for (let i = 0; i < 3; i += 1) {
            const name = state.augments[i];
            if (!name) {
                slots.push({ empty: true, idx: i });
            } else {
                const a = engine.augmentsByName[name] || {};
                slots.push({
                    empty: false, idx: i, name: name,
                    tier: a.tier || 'silver',
                    tierZh: fmt.tierZh(a.tier || 'silver'),
                    icon: a.icon || '',
                    initial: fmt.initial(name),
                });
            }
        }

        const board = store.toBoardState(state);
        const cat = this.data.augCat;
        const tier = this.data.augTier;
        const pool = engine.season.augments.filter(function (a) {
            return state.augments.indexOf(a.name) < 0;
        });
        const inCat = pool.filter(function (a) { return cat === 'all' || (a.category || 'other') === cat; });
        const list = inCat.filter(function (a) { return tier === 'all' || (a.tier || 'silver') === tier; })
            .map(function (a) {
                return { name: a.name, icon: a.icon, initial: fmt.initial(a.name), desc: a.desc, tier: a.tier, category: a.category, fit: engine.augmentFit(a.name, board) };
            })
            .sort(function (a, b) {
                if (b.fit !== a.fit) return b.fit - a.fit;
                const ca = CAT_ORDER.indexOf(a.category || 'other');
                const cb = CAT_ORDER.indexOf(b.category || 'other');
                if (ca !== cb) return ca - cb;
                const ta = TIER_ORDER.indexOf(a.tier);
                const tb = TIER_ORDER.indexOf(b.tier);
                if (ta !== tb) return ta - tb;
                return a.name < b.name ? -1 : 1;
            });

        let marks = 0;
        const shown = list.map(function (a) {
            let fitTag = '';
            if (a.fit > 0 && marks < 8) {
                fitTag = marks === 0 ? '最契合' : '契合';
                marks += 1;
            }
            return Object.assign({ fitTag: fitTag, tierZh: fmt.tierZh(a.tier) }, a);
        });

        const catCounts = {};
        AUG_CATS.forEach(function (c) {
            catCounts[c.key] = c.key === 'all' ? pool.length : pool.filter(function (a) { return (a.category || 'other') === c.key; }).length;
        });
        const tierCounts = {};
        AUG_TIERS.forEach(function (t) {
            tierCounts[t.key] = t.key === 'all' ? inCat.length : inCat.filter(function (a) { return (a.tier || 'silver') === t.key; }).length;
        });

        this.setData({
            augSlots: slots,
            augList: shown,
            augHint: '已选 ' + state.augments.length + ' / 3 · 这一筛还有 ' + shown.length + ' 个',
            augCats: AUG_CATS.map(function (c) { return Object.assign({ n: catCounts[c.key] }, c); }),
            augTiers: AUG_TIERS.map(function (t) { return Object.assign({ n: tierCounts[t.key] }, t); }),
        });
    },

    /* ---------------- 面板切换（不再弹二级窗口） ---------------- */

    goPanel(panel, extra) {
        const isRoot = !!ROOT_TITLE[panel];
        const patch = Object.assign({ panel: panel, canBack: !isRoot }, extra || {});
        if (isRoot) {
            patch.panelRoot = panel;
            patch.panelTitle = ROOT_TITLE[panel];
            patch.panelHint = ROOT_HINT[panel];
        }
        this.setData(patch);
        if (panel === 'hero') this.refreshHero();
    },

    selectTab(event) {
        const name = event.currentTarget.dataset.name;
        this.setData({ unitSheet: null, equipSheet: null, traitSheet: null, pendingSlot: name === 'hero' ? this.data.pendingSlot : -1 });
        this.goPanel(name);
        if (name === 'hero') this.refresh();
    },

    backToRoot() {
        const root = this.data.panelRoot || 'hero';
        this.setData({ unitSheet: null, equipSheet: null, traitSheet: null });
        this.goPanel(root);
        this.refresh();
    },

    commit() {
        store.saveState(this.state);
        this.refresh();
    },

    /* ---------------- 一键清空（可撤销） ---------------- */

    clearBoard() {
        const count = store.onBoardCount(this.state);
        if (!count) {
            toast('棋盘已经空了');
            return;
        }
        // 先存一份快照，4 秒内可以撤销
        this.dismissDrag();
        this.undoSnapshot = JSON.parse(JSON.stringify(this.state));
        const out = store.clearBoard(this.state);
        store.saveState(this.state);
        this.setData({
            unitSheet: null, equipSheet: null, pendingSlot: -1,
            undo: true, undoText: '棋盘已清空 · 4 秒内可撤销',
        });
        this.backToRoot();
        toast('已清空 ' + out.count + ' 个弈子' + (out.items ? '，' + out.items + ' 件装备回到手里' : ''));
        this.startUndoTimer();
    },

    startUndoTimer() {
        if (this.undoTimer) clearTimeout(this.undoTimer);
        const self = this;
        this.undoTimer = setTimeout(function () {
            self.undoSnapshot = null;
            self.undoTimer = null;
            if (self.data && self.data.undo) self.setData({ undo: false });
        }, 4000);
        if (this.undoTimer && this.undoTimer.unref) this.undoTimer.unref();
    },

    undoClear() {
        if (!this.undoSnapshot) return;
        if (this.undoTimer) clearTimeout(this.undoTimer);
        this.undoTimer = null;
        this.state = JSON.parse(JSON.stringify(this.undoSnapshot));
        this.undoSnapshot = null;
        this.setData({ undo: false });
        this.commit();
        toast('已恢复清空前的手牌');
    },

    onUnload() {
        if (this.undoTimer) clearTimeout(this.undoTimer);
        this.undoTimer = null;
        this.undoSnapshot = null;
    },

    /* ---------------- 拖拽：公共部分 ---------------- */

    beginDrag(kind, payload, x, y) {
        this.dragInfo = { kind: kind, payload: payload };
        this.dragOrigin = { x: x, y: y };
        this.dragMoved = false;
        this.pressMoved = false;
        this.lastDragPos = null;
    },

    tapFeedback() {
        try {
            if (xhs.vibrateShort) xhs.vibrateShort({ type: 'light' });
        } catch (e) {
            // 低版本基础库不支持震动，忽略
        }
    },

    /** 超过 10px 才算拖动，否则按点击处理；落点每帧最多更新一次。 */
    pushDrag(x, y, force) {
        if (!this.dragInfo) return;
        if (!this.hexRects || !this.hexRects.length) this.measureBoard();
        if (!this.dragMoved) {
            const dx = x - this.dragOrigin.x;
            const dy = y - this.dragOrigin.y;
            if (dx * dx + dy * dy < 100) return;
            this.dragMoved = true;
        }
        const info = this.dragInfo;
        const trashable = info.kind === 'board';
        const onTrash = trashable && this.hitTrash(x, y);
        const over = onTrash ? -1 : this.hitHex(x, y);
        const last = this.lastDragPos;
        if (!force && last && over === last.over && last.trash === onTrash
            && Math.abs(x - last.x) < 2 && Math.abs(y - last.y) < 2) return;
        this.lastDragPos = { x: x, y: y, over: over, trash: onTrash };

        const p = info.payload;
        if (!p.name) return;
        this.setData({
            drag: {
                x: x,
                y: y,
                name: p.name,
                icon: p.icon,
                initial: p.initial,
                costClass: p.costClass || '',
                over: over >= 0,
                trashable: trashable,
                overTrash: onTrash,
            },
        });
        this.setDragOver(over);
    },

    /** 只更新变化的两格，避免整盘 28 个格子重绘。 */
    setDragOver(next) {
        const prev = this.dragOverIdx;
        if (prev === next) {
            if (this.data.dragOver !== next) this.setData({ dragOver: next });
            return;
        }
        const patch = { dragOver: next };
        if (prev >= 0) {
            patch['rows[' + Math.floor(prev / engine.HEX_COLS) + '].cells[' + (prev % engine.HEX_COLS) + '].over'] = false;
        }
        if (next >= 0) {
            patch['rows[' + Math.floor(next / engine.HEX_COLS) + '].cells[' + (next % engine.HEX_COLS) + '].over'] = true;
        }
        this.dragOverIdx = next;
        this.setData(patch);
    },

    /** 指针是否落在垃圾桶上（只在拖动棋盘棋子时参与判定）。 */
    hitTrash(x, y) {
        const r = this.trashRect;
        if (!r || x === undefined || y === undefined) return false;
        // 稍微放宽 8px，手指不必精准压在图标上
        return x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8;
    },

    /** 以格子中心找最近落点：先看落在哪个矩形里，再看咬合缝隙。 */
    hitHex(x, y) {
        const rects = this.hexRects || [];
        if (!rects.length || x === undefined || x === null || x < 0 || y < 0) return -1;
        let best = -1;
        let bestD = Infinity;
        for (let i = 0; i < rects.length; i += 1) {
            const r = rects[i];
            if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
                const d = (x - r.cx) * (x - r.cx) + (y - r.cy) * (y - r.cy);
                if (d < bestD) { bestD = d; best = r.idx; }
            }
        }
        if (best >= 0) return best;
        bestD = Infinity;
        for (let i = 0; i < rects.length; i += 1) {
            const r = rects[i];
            const d = (x - r.cx) * (x - r.cx) + (y - r.cy) * (y - r.cy);
            if (d < bestD) { bestD = d; best = r.idx; }
        }
        const limit = Math.max(rects[0].w || 40, rects[0].h || 48) * 0.62;
        return bestD <= limit * limit ? best : -1;
    },

    endDrag(event) {
        const info = this.dragInfo;
        if (!info) {
            this.dragMoved = false;
            this.dragOrigin = null;
            return null;
        }
        const moved = this.dragMoved;
        let x = this.dragOrigin ? this.dragOrigin.x : -1;
        let y = this.dragOrigin ? this.dragOrigin.y : -1;
        if (event && event.changedTouches && event.changedTouches[0]) {
            x = event.changedTouches[0].clientX;
            y = event.changedTouches[0].clientY;
        }
        const trash = moved && info.kind === 'board' && this.hitTrash(x, y);
        const over = moved && !trash ? this.hitHex(x, y) : -1;

        this.dragInfo = null;
        this.dragMoved = false;
        this.dragOrigin = null;
        this.lastDragPos = null;
        if (this.data.drag) this.setData({ drag: null });
        this.setDragOver(-1);

        return { info: info, moved: moved, over: over, trash: trash, x: x, y: y };
    },

    dismissDrag() {
        this.dragInfo = null;
        this.dragMoved = false;
        this.dragOrigin = null;
        this.lastDragPos = null;
        if (this.data.drag) this.setData({ drag: null });
        this.setDragOver(-1);
    },

    /** 落点处理：英雄上阵 / 装备上身 / 棋子换位交换 / 拖进垃圾桶删除。 */
    dropOn(info, over, trash) {
        if (!info) return false;
        const p = info.payload;

        // 垃圾桶：只接受棋盘上的棋子
        if (trash) {
            if (info.kind !== 'board') {
                toast('只有棋盘上的棋子能拖进垃圾桶');
                return false;
            }
            const slot = p.slot;
            const unit = this.state.slots[slot];
            if (!unit) return false;
            const itemCount = (unit.items || []).length;
            // 删错了还能捞回来：快照 + 4 秒撤销
            this.undoSnapshot = JSON.parse(JSON.stringify(this.state));
            this.discardSlot(slot);
            if (this.data.panel === 'unit' || this.data.panel === 'equip') {
                this.setData({ unitSheet: null, equipSheet: null });
                this.goPanel(this.data.panelRoot || 'hero');
            }
            this.commit();
            this.setData({ undo: true, undoText: '已删除 ' + unit.name + ' · 4 秒内可撤销' });
            this.startUndoTimer();
            toast('已删除 ' + unit.name + (itemCount ? '，' + itemCount + ' 件装备回到手里' : ''));
            return true;
        }

        if (over < 0) {
            if (info.kind !== 'board') toast('拖到棋盘格子上再松手');
            return false;
        }
        const state = this.state;
        const target = state.slots[over];

        if (info.kind === 'hero') {
            if (target) {
                toast('这一格已经有 ' + target.name);
                return false;
            }
            const res = store.addUnit(state, p.name, over);
            if (!res.ok) {
                toast(res.msg);
                return false;
            }
            this.setData({ pendingSlot: -1 });
            this.commit();
            toast(p.name + ' 已上场');
            return true;
        }

        if (info.kind === 'item') {
            if (!target) {
                toast('把装备拖到棋子身上才能装');
                return false;
            }
            const res = store.equipItem(state, over, p.name);
            if (!res.ok) {
                toast(res.msg);
                return false;
            }
            const at = state.owned.indexOf(p.name);
            if (at >= 0) state.owned.splice(at, 1);
            if (this.data.panel === 'unit' || this.data.panel === 'equip') this.setData({ unitSheet: null, equipSheet: null });
            this.goPanel(this.data.panelRoot || 'hero');
            this.commit();
            toast(res.msg);
            return true;
        }

        // 棋盘上的棋子：拖动换位
        const from = p.slot;
        if (from === over || from === undefined || from === null) return false;
        if (!state.slots[from]) return false;
        const moved = state.slots[from];
        if (!store.swapSlots(state, from, over)) return false;
        if (this.data.panel === 'unit') {
            this.setData({ unitSheet: null });
            this.goPanel(this.data.panelRoot || 'hero');
        }
        this.commit();
        toast(target ? '已和 ' + target.name + ' 交换位置' : moved.name + ' 已换到这一格');
        return true;
    },

    /* ---------------- 棋盘 ---------------- */

    cellTouchStart(event) {
        const idx = Number(event.currentTarget.dataset.idx);
        const touch = event.touches && event.touches[0];
        const unit = this.state.slots[idx];
        if (!touch) return;
        if (unit) {
            this.beginDrag('board', Object.assign(unitPayload(unit.name), { slot: idx }), touch.clientX, touch.clientY);
        } else {
            this.beginDrag('none', { name: '' }, touch.clientX, touch.clientY);
        }
    },

    cellTouchMove(event) {
        const touch = event.touches && event.touches[0];
        if (!touch || !this.dragInfo) return;
        this.pushDrag(touch.clientX, touch.clientY);
    },

    cellTouchEnd(event) {
        const idx = Number(event.currentTarget.dataset.idx);
        const r = this.endDrag(event);
        if (!r) return;
        if (!r.moved) {
            // 单击：有棋子看棋子，空格把这里当落点
            if (this.state.slots[idx]) this.openUnitSheet(idx);
            else this.tapCell({ currentTarget: { dataset: { idx: idx } } });
            return;
        }
        this.dropOn(r.info, r.over, r.trash);
    },

    tapCell(event) {
        const idx = Number(event.currentTarget.dataset.idx);
        this.setData({ pendingSlot: idx });
        this.goPanel('hero');
        this.refresh();
    },

    /* ---------------- 英雄池拖拽 ---------------- */

    heroTouchStart(event) {
        const name = event.currentTarget.dataset.name;
        const touch = event.touches && event.touches[0];
        if (!touch) return;
        this.beginDrag('hero', unitPayload(name), touch.clientX, touch.clientY);
    },

    heroLongPress(event) {
        const name = event.currentTarget.dataset.name;
        if (!this.dragInfo || !this.dragOrigin) return;
        this.dragInfo.payload = unitPayload(name);
        this.dragMoved = true;
        this.pushDrag(this.dragOrigin.x, this.dragOrigin.y, true);
        this.tapFeedback();
    },

    heroTouchMove(event) {
        const touch = event.touches && event.touches[0];
        if (!touch || !this.dragInfo) return;
        if (!this.dragMoved) {
            // 没长按：手指在列表上滑动（滚列表），记下来，松手时不能当点击上阵
            const dx = touch.clientX - this.dragOrigin.x;
            const dy = touch.clientY - this.dragOrigin.y;
            if (dx * dx + dy * dy > 100) this.pressMoved = true;
            return;
        }
        this.pushDrag(touch.clientX, touch.clientY);
    },

    heroTouchEnd(event) {
        const r = this.endDrag(event);
        if (!r) return;
        if (!r.moved) {
            if (this.pressMoved) return;      // 是在滚列表，不是点击
            this.pickUnit({ currentTarget: { dataset: { name: r.info.payload.name } } });
            return;
        }
        this.dropOn(r.info, r.over, r.trash);
    },

    /* ---------------- 装备拖拽 ---------------- */

    itemTouchStart(event) {
        const name = event.currentTarget.dataset.name;
        const touch = event.touches && event.touches[0];
        if (!touch) return;
        this.beginDrag('item', itemPayload(name), touch.clientX, touch.clientY);
    },

    itemLongPress(event) {
        const name = event.currentTarget.dataset.name;
        if (!this.dragInfo || !this.dragOrigin) return;
        this.dragInfo.payload = itemPayload(name);
        this.dragMoved = true;
        this.pushDrag(this.dragOrigin.x, this.dragOrigin.y, true);
        this.tapFeedback();
    },

    itemTouchMove(event) {
        const touch = event.touches && event.touches[0];
        if (!touch || !this.dragInfo) return;
        if (!this.dragMoved) return;
        this.pushDrag(touch.clientX, touch.clientY);
    },

    itemTouchEnd(event) {
        const r = this.endDrag(event);
        if (!r) return;
        if (!r.moved) {
            // 没拖动就交给原来的点击逻辑（各按钮自己绑了 tap）
            return;
        }
        this.dropOn(r.info, r.over, r.trash);
    },

    /* ---------------- 棋子面板（面板区就地展开） ---------------- */

    openUnitSheet(slotIdx, keepPanel) {
        const unit = this.state.slots[slotIdx];
        if (!unit) return;
        const info = engine.unitsByName[unit.name] || {};
        const items = [];
        for (let i = 0; i < engine.MAX_ITEMS_PER_UNIT; i += 1) {
            const name = (unit.items || [])[i];
            const it = name ? engine.itemsByName[name] || {} : null;
            items.push(name
                ? { empty: false, idx: i, name: name, icon: it.icon || '', initial: fmt.initial(name) }
                : { empty: true, idx: i });
        }
        const equipped = unit.items || [];
        const recommended = engine.recommendedItems(unit.name).map(function (it) {
            return {
                name: it.name,
                icon: it.icon,
                initial: fmt.initial(it.name),
                installed: equipped.indexOf(it.name) >= 0,
            };
        });
        const patch = {
            unitSheet: {
                slot: slotIdx,
                name: unit.name,
                initial: fmt.initial(unit.name),
                icon: info.icon || '',
                costClass: fmt.costClass(info.cost),
                star: unit.star || 1,
                traitText: (info.traits || []).join(' · '),
                stars: [1, 2, 3].map(function (v) { return { v: v, on: (unit.star || 1) === v }; }),
                items: items,
                recommended: recommended,
            },
        };
        if (!keepPanel) {
            patch.panel = 'unit';
            patch.canBack = true;
            patch.panelTitle = unit.name;
            patch.panelHint = (info.traits || []).join(' · ') + ' · ' + fmt.costLabel(info.cost);
        }
        this.setData(patch);
    },

    closeUnitSheet() {
        this.backToRoot();
    },

    setStar(event) {
        const star = Number(event.currentTarget.dataset.star);
        const slot = this.data.unitSheet.slot;
        store.setStar(this.state, slot, star);
        this.commit();
        this.openUnitSheet(slot, true);
    },

    tapItemSlot(event) {
        const itemIdx = Number(event.currentTarget.dataset.itemIdx);
        const slot = this.data.unitSheet.slot;
        const unit = this.state.slots[slot];
        const name = (unit.items || [])[itemIdx];

        if (name) {
            const removed = store.unequip(this.state, slot, itemIdx);
            this.commit();
            this.openUnitSheet(slot, true);
            toast(removed + ' 已卸回手里');
            return;
        }

        const owned = [];
        const counts = {};
        this.state.owned.forEach(function (n) { counts[n] = (counts[n] || 0) + 1; });
        Object.keys(counts).forEach(function (n) {
            const it = engine.itemsByName[n] || {};
            owned.push({ name: n, icon: it.icon || '', initial: fmt.initial(n), count: counts[n], type: it.type });
        });
        const completed = engine.season.items.filter(function (i) { return i.type === 'completed'; }).map(function (i) {
            return { name: i.name, icon: i.icon || '', initial: fmt.initial(i.name), recipe: (i.composition || []).join(' + ') };
        });
        const recommended = engine.recommendedItems(unit.name).map(function (it) {
            return { name: it.name, icon: it.icon, initial: fmt.initial(it.name), recipe: '' };
        });
        this.equipAll = completed;
        this.setData({
            equipSheet: {
                slot: slot,
                itemIdx: itemIdx,
                unitName: unit.name,
                tab: recommended.length ? 'rec' : 'owned',
                query: '',
                recommended: recommended,
                owned: owned,
                completed: completed,
                craftable: engine.craftableList(this.state.owned),
            },
            panel: 'equip',
            canBack: true,
            panelTitle: '给 ' + unit.name + ' 装装备',
            panelHint: '点一下直接装 · 或长按装备拖到棋盘上的棋子身上',
        });
    },

    searchEquip(event) {
        const q = (event.detail.value || '').trim();
        const all = this.equipAll || [];
        const filtered = q ? all.filter(function (i) { return i.name.indexOf(q) >= 0; }) : all.slice();
        this.setData({ 'equipSheet.query': q, 'equipSheet.completed': filtered });
    },

    /** 推荐出装 / 装备面板里直接点：装上并顺手从手里扣掉（如果有的话）。 */
    equipOne(slot, name, silent) {
        const res = store.equipItem(this.state, slot, name);
        if (!res.ok) {
            toast(res.msg);
            return false;
        }
        const at = this.state.owned.indexOf(name);
        if (at >= 0) this.state.owned.splice(at, 1);
        if (!silent) toast(res.msg);
        return true;
    },

    equipRecommended(event) {
        const name = event.currentTarget.dataset.name;
        const slot = this.data.unitSheet ? this.data.unitSheet.slot : (this.data.equipSheet ? this.data.equipSheet.slot : -1);
        if (slot < 0) return;
        if (!this.equipOne(slot, name)) return;
        this.commit();
        this.openUnitSheet(slot, true);
    },

    equipRecommendedFromSheet(event) {
        const name = event.currentTarget.dataset.name;
        const slot = this.data.equipSheet.slot;
        if (!this.equipOne(slot, name)) return;
        this.commit();
        this.openUnitSheet(slot);
    },

    switchEquipTab(event) {
        if (!this.data.equipSheet) return;
        this.setData({ 'equipSheet.tab': event.currentTarget.dataset.tab });
    },

    closeEquipSheet() {
        const slot = this.data.equipSheet ? this.data.equipSheet.slot : -1;
        this.setData({ equipSheet: null });
        if (slot >= 0) this.openUnitSheet(slot);
        else this.backToRoot();
    },

    equipFromOwned(event) {
        const name = event.currentTarget.dataset.name;
        const slot = this.data.equipSheet.slot;
        const res = store.equipItem(this.state, slot, name);
        if (!res.ok) {
            toast(res.msg);
            return;
        }
        const at = this.state.owned.indexOf(name);
        if (at >= 0) this.state.owned.splice(at, 1);
        this.commit();
        this.openUnitSheet(slot);
        toast(res.msg);
    },

    equipFromList(event) {
        const name = event.currentTarget.dataset.name;
        const slot = this.data.equipSheet.slot;
        const res = store.equipItem(this.state, slot, name);
        if (!res.ok) {
            toast(res.msg);
            return;
        }
        this.commit();
        this.openUnitSheet(slot);
        toast(res.msg);
    },

    equipCraftable(event) {
        const target = event.currentTarget.dataset.name;
        const res = store.craft(this.state, target);
        if (!res.ok) {
            toast(res.msg);
            return;
        }
        const slot = this.data.equipSheet.slot;
        const equip = store.equipItem(this.state, slot, target);
        if (equip.ok) {
            const at = this.state.owned.indexOf(target);
            if (at >= 0) this.state.owned.splice(at, 1);
        }
        this.commit();
        this.openUnitSheet(slot);
        toast(equip.ok ? res.msg : res.msg + '（散件已进手里）');
    },

    /** 把某个格子上的棋子丢掉，身上的装备回到手里。 */
    discardSlot(slotIdx) {
        const unit = this.state.slots[slotIdx];
        if (!unit) return null;
        (unit.items || []).forEach(function (n) { this.state.owned.push(n); }, this);
        store.removeUnit(this.state, slotIdx);
        return unit;
    },

    removeUnit() {
        const slot = this.data.unitSheet.slot;
        const unit = this.discardSlot(slot);
        if (!unit) return;
        this.commit();
        this.setData({ unitSheet: null });
        this.backToRoot();
        toast('已移出棋盘，装备回到手里');
    },

    /* ---------------- 英雄池 ---------------- */

    /** 费用只做单选开关：点中的那档亮，再点一下取消 → 回到全部 */
    pickCost(event) {
        const key = Number(event.currentTarget.dataset.key);
        this.setData({ costKey: this.data.costKey === key ? 0 : key });
        this.refreshHero();
    },

    pickTraitFilter(event) {
        const idx = Number(event.detail.value);
        const options = this.data.traitOptions;
        if (idx >= 0 && idx < options.length) {
            this.setData({ traitIndex: idx });
            this.refreshHero();
        }
    },

    pickUnit(event) {
        const name = event.currentTarget.dataset.name;
        const target = this.data.pendingSlot >= 0 ? this.data.pendingSlot : null;
        const res = store.addUnit(this.state, name, target);
        if (!res.ok) {
            toast(res.msg);
            return;
        }
        this.setData({ pendingSlot: -1 });
        this.commit();
        toast(res.msg);
    },

    /* ---------------- 装备页 ---------------- */

    searchItem(event) {
        this.setData({ itemQuery: event.detail.value || '' });
        this.refreshItems();
    },

    /* ---------------- 海克斯 ---------------- */

    pickAugCat(event) {
        this.setData({ augCat: event.currentTarget.dataset.key });
        this.refreshAugments();
    },

    pickAugTier(event) {
        this.setData({ augTier: event.currentTarget.dataset.key });
        this.refreshAugments();
    },

    addAugment(event) {
        const res = store.setAugment(this.state, event.currentTarget.dataset.name);
        toast(res.msg);
        this.commit();
    },

    removeAugment(event) {
        store.removeAugment(this.state, Number(event.currentTarget.dataset.idx));
        this.commit();
    },

    /* ---------------- 羁绊 ---------------- */

    openTrait(event) {
        this.showTrait(event.currentTarget.dataset.name);
    },

    showTrait(name) {
        const board = store.toBoardState(this.state);
        const stats = engine.traitStats(board);
        let info = null;
        stats.forEach(function (t) { if (t.name === name) info = t; });
        if (!info) {
            const meta = engine.traitsByName[name] || {};
            info = { name: name, count: 0, thresholds: meta.thresholds || [], tierIndex: null, levels: meta.levels || {}, icon: meta.icon || '', intro: meta.desc || '' };
        }
        const count = info.count;
        const thresholds = info.thresholds || [];
        const levels = info.levels || {};
        const cur = info.tierIndex;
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
        this.state.slots.forEach(function (u) { if (u) onBoard[u.name] = 1; });
        const candidates = engine.season.units.filter(function (u) {
            return (u.traits || []).indexOf(name) >= 0 && !onBoard[u.name];
        }).sort(function (a, b) { return a.cost - b.cost; }).slice(0, 9).map(function (u) {
            return { name: u.name, icon: u.icon, initial: fmt.initial(u.name), costClass: fmt.costClass(u.cost), cost: u.cost };
        });

        this.setData({
            traitSheet: {
                name: name,
                icon: info.icon || '',
                initial: fmt.initial(name),
                activeText: cur !== null ? '场上 ' + count + ' 人 · 已激活 (' + thresholds[cur] + ')' : '场上 ' + count + ' 人 · 还没激活',
                tiers: tiers,
                intro: info.intro || '',
                candidates: candidates,
            },
            panel: 'traitDetail',
            canBack: true,
            panelTitle: name,
            panelHint: cur !== null ? '已激活 (' + thresholds[cur] + ')' : '还没激活',
        });
    },

    closeTrait() {
        this.setData({ traitSheet: null });
        this.backToRoot();
    },

    addCandidate(event) {
        const name = event.currentTarget.dataset.name;
        const targetName = this.data.traitSheet ? this.data.traitSheet.name : '';
        const res = store.addUnit(this.state, name, null);
        toast(res.msg);
        this.commit();
        if (targetName) this.showTrait(targetName);
    },

    /* ---------------- 推荐 ---------------- */

    goRecommend() {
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

    onShareAppMessage() {
        return {
            title: '你的阵容 · 金铲铲 S19 阵容个性化推荐',
            path: '/pages/index/index',
        };
    },
});
