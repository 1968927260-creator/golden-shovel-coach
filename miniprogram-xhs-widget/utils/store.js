/** 棋盘状态：读写本地存储 + 所有增删改都走确定性规则校验。 */

const engine = require('./engine.js');

const KEY = 'jcc-board-v1';
const STAGES = ['2-1', '2-5', '3-2', '3-5', '4-1', '4-5', '5-1'];

function emptyBoard() {
    const slots = [];
    for (let i = 0; i < engine.HEX_COUNT; i += 1) slots.push(null);
    const bench = [];
    for (let i = 0; i < engine.BENCH_SIZE; i += 1) bench.push(null);
    return { slots: slots, bench: bench };
}

function defaultState() {
    const base = emptyBoard();
    return {
        level: 7,
        gold: 20,
        stage: '3-2',
        hp: 60,
        slots: base.slots,
        bench: base.bench,
        owned: [],
        augments: [],
    };
}

function normalize(raw) {
    const out = defaultState();
    const slots = Array.isArray(raw.slots) ? raw.slots : [];
    const bench = Array.isArray(raw.bench) ? raw.bench : [];
    for (let i = 0; i < engine.HEX_COUNT; i += 1) out.slots[i] = slots[i] || null;
    out.level = Number(raw.level) || 7;
    out.gold = Number(raw.gold) || 0;
    out.stage = raw.stage || '3-2';
    out.hp = Number(raw.hp) || 0;
    out.owned = Array.isArray(raw.owned) ? raw.owned.slice() : [];
    out.augments = Array.isArray(raw.augments) ? raw.augments.slice(0, 3) : [];

    // 旧版本有备战席：棋盘还放得下就迁到棋盘上，放不下的丢弃（UI 已无备战席）
    const cap = engine.popCap(out.level);
    bench.forEach(function (u) {
        if (!u || !engine.unitsByName[u.name]) return;
        if (onBoardCount(out) >= cap) return;
        const free = firstEmptySlot(out);
        if (free < 0) return;
        out.slots[free] = { name: u.name, star: u.star || 1, items: (u.items || []).slice(0, engine.MAX_ITEMS_PER_UNIT) };
    });
    return out;
}

function loadState() {
    try {
        const raw = xhs.getStorageSync(KEY);
        if (raw && typeof raw === 'object') return normalize(raw);
    } catch (e) {
        // 读不到就用默认盘
    }
    return defaultState();
}

function saveState(state) {
    try {
        xhs.setStorageSync(KEY, state);
    } catch (e) {
        // 存储失败不影响当前会话
    }
}

function toBoardState(state) {
    const units = state.slots.filter(Boolean).map(function (u) {
        return { name: u.name, star: u.star || 2, items: (u.items || []).slice() };
    });
    const bench = state.bench.filter(Boolean).map(function (u) {
        return { name: u.name, star: u.star || 2, items: (u.items || []).slice() };
    });
    return {
        level: state.level,
        gold: state.gold,
        stage: state.stage,
        hp: state.hp,
        units: units,
        bench: bench,
        owned_items: (state.owned || []).slice(),
        augments: (state.augments || []).slice(),
    };
}

function onBoardCount(state) {
    return state.slots.filter(Boolean).length;
}

function firstEmptySlot(state) {
    // 自动补位从最后一排（后排）往前找，符合输出位先落底的直觉
    for (let r = engine.HEX_ROWS - 1; r >= 0; r -= 1) {
        for (let c = 0; c < engine.HEX_COLS; c += 1) {
            const idx = r * engine.HEX_COLS + c;
            if (!state.slots[idx]) return idx;
        }
    }
    return -1;
}

/**
 * 上阵：不限制人口，只看棋盘还有没有格子（28 个位摆满为止）。
 */
function addUnit(state, name, targetIdx) {
    const info = engine.unitsByName[name];
    if (!info) return { ok: false, msg: '没有这个弈子' };
    const idx = targetIdx === undefined || targetIdx === null ? -1 : targetIdx;

    if (idx >= 0) {
        if (state.slots[idx]) return { ok: false, msg: '这一格已经有 ' + state.slots[idx].name };
        state.slots[idx] = { name: name, star: 1, items: [] };
        return { ok: true, msg: name + ' 已上场', slot: idx };
    }

    const free = firstEmptySlot(state);
    if (free < 0) return { ok: false, msg: '棋盘 28 格都满了' };
    state.slots[free] = { name: name, star: 1, items: [] };
    return { ok: true, msg: name + ' 已上场', slot: free };
}

function removeUnit(state, slotIdx) {
    state.slots[slotIdx] = null;
}

/** 交换两格的弈子（含星级与装备），用来实现拖动换位。 */
function swapSlots(state, from, to) {
    if (from === to || !state.slots[from]) return false;
    const a = state.slots[from];
    state.slots[from] = state.slots[to];
    state.slots[to] = a;
    return true;
}

function setStar(state, slotIdx, star) {
    const unit = state.slots[slotIdx];
    if (!unit) return;
    unit.star = Math.min(engine.MAX_STAR, Math.max(1, star));
}

function uniqueOwner(state, itemName, exceptSlot) {
    for (let i = 0; i < state.slots.length; i += 1) {
        if (i === exceptSlot) continue;
        const u = state.slots[i];
        if (u && (u.items || []).indexOf(itemName) >= 0) return u.name;
    }
    return '';
}

/** 把装备装到棋盘上的某个弈子；同单位再上散件时按 54 组配方自动合成。 */
function equipItem(state, slotIdx, itemName) {
    const unit = state.slots[slotIdx];
    if (!unit) return { ok: false, msg: '先选中一个弈子' };
    const info = engine.itemsByName[itemName];
    if (!info) return { ok: false, msg: '没有这件装备' };

    unit.items = unit.items || [];
    if (info.unique) {
        const owner = uniqueOwner(state, itemName, slotIdx);
        if (owner) return { ok: false, msg: '唯一装备「' + itemName + '」已经在 ' + owner + ' 身上' };
    }
    // 散件优先尝试合成：同单位两件散件（含同名两件，如 暴风大剑×2）直接变一件成装
    if (info.type === 'component') {
        for (let i = 0; i < unit.items.length; i += 1) {
            const other = engine.itemsByName[unit.items[i]];
            if (other && other.type === 'component') {
                const made = engine.recipeFor(unit.items[i], itemName);
                if (made) {
                    const old = unit.items[i];
                    unit.items.splice(i, 1);
                    unit.items.push(made);
                    return { ok: true, msg: old + ' + ' + itemName + ' → ' + made, crafted: made };
                }
            }
        }
    }

    if (unit.items.indexOf(itemName) >= 0) {
        return { ok: false, msg: unit.name + ' 身上已经有「' + itemName + '」' };
    }

    if (unit.items.length >= engine.MAX_ITEMS_PER_UNIT) {
        return { ok: false, msg: unit.name + ' 已经带满 3 件装备' };
    }
    unit.items.push(itemName);
    return { ok: true, msg: unit.name + ' 装上「' + itemName + '」' };
}

function unequip(state, slotIdx, itemIdx) {
    const unit = state.slots[slotIdx];
    if (!unit || !unit.items) return null;
    const name = unit.items[itemIdx];
    unit.items.splice(itemIdx, 1);
    if (name) state.owned.push(name);
    return name;
}

function ownedAdd(state, name) {
    state.owned.push(name);
}

/** 点「能做的成装」：扣两件散件，成装进手里。 */
function craft(state, target) {
    const info = engine.itemsByName[target];
    if (!info || !info.composition || info.composition.length !== 2) {
        return { ok: false, msg: '这件装备没有配方' };
    }
    const a = info.composition[0];
    const b = info.composition[1];
    const need = {};
    need[a] = (need[a] || 0) + 1;
    need[b] = (need[b] || 0) + 1;
    for (const key in need) {
        const have = state.owned.filter(function (x) { return x === key; }).length;
        if (have < need[key]) return { ok: false, msg: '散件不够：' + key };
    }
    Object.keys(need).forEach(function (key) {
        for (let i = 0; i < need[key]; i += 1) {
            const at = state.owned.indexOf(key);
            if (at >= 0) state.owned.splice(at, 1);
        }
    });
    state.owned.push(target);
    return { ok: true, msg: a + ' + ' + b + ' → ' + target };
}

function setAugment(state, name) {
    if (state.augments.indexOf(name) >= 0) return { ok: false, msg: '已经选过这个海克斯' };
    if (state.augments.length >= 3) return { ok: false, msg: '已经选满 3 个海克斯' };
    state.augments.push(name);
    return { ok: true, msg: '已选「' + name + '」' };
}

function removeAugment(state, i) {
    state.augments.splice(i, 1);
}

/** 一键清空棋盘：弈子全部下场，已装的装备回到手里（海克斯与库存保持不变）。 */
function clearBoard(state) {
    const units = state.slots.filter(Boolean);
    let items = 0;
    units.forEach(function (u) {
        (u.items || []).forEach(function (n) {
            state.owned.push(n);
            items += 1;
        });
    });
    const base = emptyBoard();
    state.slots = base.slots;
    state.bench = base.bench;
    return { ok: true, count: units.length, items: items };
}

/** 套用榜单阵容：不动等级，人口不够时按「先坦克再强度」保留，多出来的不摆（没有备战席）。 */
function applyComp(state, compId) {
    const comp = engine.compsById[compId];
    if (!comp) return { ok: false, msg: '这套阵容不在当前榜单里' };
    const board = (comp.board || []).filter(function (u) { return engine.unitsByName[u.name]; });
    if (!board.length) return { ok: false, msg: '这套阵容没有可用的弈子数据' };

    const base = emptyBoard();
    state.slots = base.slots;
    state.bench = base.bench;

    // 不再按人口截断：棋盘有 28 格，榜单阵容（最多 10 人）全摆得下
    const picked = engine.pickOnBoard(board, engine.HEX_COUNT);
    engine.layoutBoard(engine.orderForBoard(picked.keep)).forEach(function (seat) {
        if (state.slots[seat.idx]) return;
        state.slots[seat.idx] = {
            name: seat.unit.name,
            star: seat.unit.star || 2,
            items: (seat.unit.items || []).slice(0, engine.MAX_ITEMS_PER_UNIT),
        };
    });
    return { ok: true, msg: '已摆上「' + comp.name + '」（' + picked.keep.length + ' 人）' };
}

module.exports = {
    KEY: KEY,
    STAGES: STAGES,
    emptyBoard: emptyBoard,
    defaultState: defaultState,
    loadState: loadState,
    saveState: saveState,
    toBoardState: toBoardState,
    onBoardCount: onBoardCount,
    firstEmptySlot: firstEmptySlot,
    addUnit: addUnit,
    removeUnit: removeUnit,
    swapSlots: swapSlots,
    setStar: setStar,
    equipItem: equipItem,
    unequip: unequip,
    ownedAdd: ownedAdd,
    craft: craft,
    setAugment: setAugment,
    removeAugment: removeAugment,
    clearBoard: clearBoard,
    applyComp: applyComp,
};
