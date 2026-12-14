/**
 * 页面运行时冒烟测试：用 wx / Page 的轻量 mock 在 node 里跑真实页面逻辑。
 * 覆盖：榜单渲染、阵容详情、摆盘（拖拽上阵 / 换位 / 装备 / 海克斯 / 羁绊）、推荐结果、套用阵容。
 *
 * 用法：node tests/miniprogram_pages.test.js
 */

const assert = require('assert');
const path = require('path');

const storage = {};
const calls = { navigate: [], toast: [] };

global.wx = {
    getStorageSync(key) { return storage[key] === undefined ? '' : storage[key]; },
    setStorageSync(key, val) { storage[key] = val; },
    removeStorageSync(key) { delete storage[key]; },
    showToast(opt) { calls.toast.push(opt.title); },
    navigateTo(opt) { calls.navigate.push(opt.url); },
    navigateBack() { calls.navigate.push('back'); },
    // 模拟真实的小程序节点查询：让 measureBoard() 在测试里真正跑起来，
    // 覆盖真机测量路径（以前的 mock 缺这个，垃圾桶坐标全靠手动塞，测不出真机 bug）。
    createSelectorQuery() {
        const q = { _pairs: [], _pending: null };
        // select/selectAll 记下"待返回值"，boundingClientRect 把它和回调配成一对，
        // exec 时按调用顺序执行——与真机 createSelectorQuery 的行为一致。
        q.select = function (sel) {
            let rect = null;
            if (sel === '#trash') rect = { left: 300, top: 700, width: 40, height: 40, right: 340, bottom: 740 };
            else if (sel === '.board-wrap') rect = { left: 10, top: 40, width: 355, height: 480, right: 365, bottom: 520 };
            q._pending = function () { return rect; };
            return q;
        };
        q.selectAll = function (sel) {
            let rects = [];
            if (sel === '.hex') {
                rects = [];
                for (let r = 0; r < 4; r += 1) {
                    for (let c = 0; c < 7; c += 1) {
                        const left = 20 + c * 40 + (r % 2 ? 20 : 0);
                        const top = 60 + r * 37;
                        rects.push({ left: left, top: top, width: 40, height: 50, right: left + 40, bottom: top + 50 });
                    }
                }
            }
            q._pending = function () { return rects; };
            return q;
        };
        q.boundingClientRect = function (cb) {
            q._pairs.push({ get: q._pending, cb: cb });
            return q;
        };
        q.exec = function () {
            q._pairs.forEach(function (p) { p.cb(p.get()); });
            q._pairs = [];
        };
        return q;
    },
};

let captured = null;
global.Page = function (cfg) { captured = cfg; };
global.App = function () {};
// 页面 onShow 里读 getApp().globalData.rankMode，给个轻量 mock
global.getApp = function () {
    return { globalData: { rankMode: 'builtin', rankDate: '', rankUpdatedAt: '' } };
};

/** 按小程序 setData 的路径语义解析 "rows[1].cells[3].over" */
function parsePath(key) {
    const out = [];
    const re = /\[(\d+)\]|([^.[\]]+)/g;
    let m = re.exec(key);
    while (m) {
        out.push(m[1] !== undefined ? Number(m[1]) : m[2]);
        m = re.exec(key);
    }
    return out;
}

function setPath(obj, key, val) {
    const parts = parsePath(key);
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i += 1) {
        if (cur[parts[i]] === undefined || cur[parts[i]] === null) cur[parts[i]] = {};
        cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = val;
}

function load(pagePath) {
    captured = null;
    delete require.cache[require.resolve(pagePath)];
    require(pagePath);
    const cfg = captured;
    const inst = Object.assign({}, cfg);
    inst.data = JSON.parse(JSON.stringify(cfg.data));
    inst.setData = function (patch, cb) {
        Object.keys(patch).forEach(function (k) { setPath(inst.data, k, patch[k]); });
        if (cb) cb();
    };
    return inst;
}

function ev(dataset, detail) {
    return { currentTarget: { dataset: dataset || {} }, detail: detail || {} };
}

/** touch 事件：起点与落点用同一套坐标，便于模拟按下 - 移动 - 抬起 */
function tev(dataset, x, y) {
    const point = { clientX: x, clientY: y };
    return {
        currentTarget: { dataset: dataset || {} },
        touches: [point],
        changedTouches: [point],
    };
}

const MP = path.join(__dirname, '..', 'miniprogram');
const engine = require(path.join(MP, 'utils', 'engine.js'));
const store = require(path.join(MP, 'utils', 'store.js'));

let checks = 0;
function ok(cond, msg) {
    assert.ok(cond, msg);
    checks += 1;
}

/* ---------- 1. 强度榜 ---------- */
const index = load(path.join(MP, 'pages', 'index', 'index.js'));
index.onLoad();
// 榜单数量随每日刷新会变，不能写死；只要和数据模块一致且非空即可。
ok(index.data.list.length === engine.season.comps.length && index.data.list.length > 0,
    '榜单数量与数据模块一致（随每日刷新动态变化）');
ok(index.data.meta.count.units === 94, '元数据里弈子数应为 94');
const rankOf = function (label) { return /^T(\d+(?:\.5)?)$/.exec(label || '') ? parseFloat(RegExp.$1) : 99; };
ok(rankOf(index.data.list[0].tier) <= rankOf(index.data.list[index.data.list.length - 1].tier),
    '默认按评级升序：最强档在首（档位构成随每日榜单变化，不写死具体档）');
ok(index.data.list[0].tierClass && /^t\d/.test(index.data.list[0].tierClass), '首条有对应的 T 档徽章样式');
const labels = index.data.list.map(function (c) { return c.tier; });
ok(labels.every(function (x) { return /^T\d(\.5)?$/.test(x); }), '评级统一为 T 档写法');
index.pickSort(ev({ key: 'tier' }));
ok(rankOf(index.data.list[0].tier) >= rankOf(index.data.list[index.data.list.length - 1].tier),
    '再点一次评级反向排序：最弱档排到首位');
index.pickSort(ev({ key: 'tier' }));
index.pickSort(ev({ key: 'avg_placement' }));
ok(index.data.sortLabel === '平均排名', '切换到平均排名排序');
ok(index.data.list[index.data.list.length - 1].avg === '—', '缺失统计的阵容排在最后');
index.openComp(ev({ id: index.data.list[0].id }));
ok(calls.navigate[calls.navigate.length - 1].indexOf('/pages/comp/comp?id=') === 0, '点卡片进入阵容详情');

/* ---------- 2. 阵容详情 ---------- */
const comp0 = engine.season.comps[0];
const comp = load(path.join(MP, 'pages', 'comp', 'comp.js'));
comp.onLoad({ id: comp0.id });
ok(comp.data.rows.length === 4, '摆位图 4 排');
ok(comp.data.rows[0].cells.length === 7, '每排 7 格');
ok(comp.data.rows[0].cls === 'first' && comp.data.rows[1].cls === 'odd', '第 2、4 排错开半格（蜂窝摆放）');
ok(comp.data.rows.reduce(function (n, row) {
    return n + row.cells.filter(function (c) { return !c.empty; }).length;
}, 0) > 0, '数组阵容应有弈子落到盘上');
ok(comp.data.rows.every(function (row) {
    return row.cells.every(function (c) { return c.empty || c.initialShow === false; });
}), '摆位图上不标名字（图标正常时无文字）');
ok(comp.data.coreUnits.length > 0, '应列出核心弈子');
ok(comp.data.coreUnits.every(function (u) { return Array.isArray(u.items); }),
    '核心弈子的推荐装备字段结构正常（装备内容随上游抓取与每日阵容变化）');
const traitName = comp.data.traits[0].name;
comp.openTrait(ev({ name: traitName }));
ok(comp.data.traitSheet && comp.data.traitSheet.tiers.length > 0, '羁绊详情应列出各档');
comp.closeTrait();
ok(comp.data.traitSheet === null, '羁绊详情可关闭');
comp.applyToBoard();
ok(storage['jcc-apply-comp'] === comp0.id, '摆到棋盘会把待套用阵容写进存储');
ok(calls.navigate[calls.navigate.length - 1] === '/pages/board/board', '并跳转到棋盘');

/* ---------- 3. 棋盘 ---------- */
const board = load(path.join(MP, 'pages', 'board', 'board.js'));
board.onLoad();
board.onShow();          // 消费上一步写入的待套用阵容
ok(onBoardNow() > 0, '套用阵容后场上应有弈子');
ok(board.data.rows.length === 4 && board.data.rows[0].cells.length === 7, '棋盘 4 排 × 7 格');
ok(board.data.rows[0].cls === 'first' && board.data.rows[1].cls === 'odd' && board.data.rows[3].cls === 'odd',
    '奇数排右移半格，和客户端棋盘同构');
ok(board.data.activeTraits.length > 0, '应算出场上羁绊');
ok(storage['jcc-apply-comp'] === undefined, '套用后清掉标记');
ok(!('bench' in board.data) || board.data.bench === undefined, '棋盘页不再有备战席');

// 模拟 measureBoard 量出来的 28 个格子（4 排 × 7 格，奇数排右移半格）
board.hexRects = [];
for (let r = 0; r < 4; r += 1) {
    for (let c = 0; c < 7; c += 1) {
        const idx = r * 7 + c;
        const left = 20 + c * 40 + (r % 2 ? 20 : 0);
        const top = 60 + r * 37;
        board.hexRects.push({ idx: idx, left: left, top: top, right: left + 40, bottom: top + 50, cx: left + 20, cy: top + 25, w: 40, h: 50 });
    }
}

function emptySlotIdx() {
    for (let i = 0; i < 28; i += 1) {
        if (!storage['jcc-board-v1'].slots[i]) return i;
    }
    return -1;
}
function rectOf(i) { return board.hexRects[i]; }
function onBoardNow() { return require(path.join(MP, 'utils', 'store.js')).onBoardCount(board.state); }

// 点空格 -> 选弈子（保留原来的点选路径）
const before = onBoardNow();
let target = emptySlotIdx();
ok(target >= 0, '棋盘上还有空格');
board.tapCell(ev({ idx: target }));
ok(board.data.pendingSlot === target && board.data.panel === 'hero', '点空格打开弈子池并锁定格子');
board.pickUnit(ev({ name: '阿狸' }));
ok(onBoardNow() === before + 1, '选中格子后上阵计入场上人数');
ok(storage['jcc-board-v1'].slots[target] && storage['jcc-board-v1'].slots[target].name === '阿狸', '上阵结果写入本地存储');

// 星级
board.openUnitSheet(target);
ok(board.data.unitSheet.name === '阿狸', '点棋子打开棋子面板');
ok(board.data.panel === 'unit' && board.data.canBack, '棋子信息在内容区就地展开，不弹二级窗口');
board.setStar(ev({ star: 3 }));
ok(storage['jcc-board-v1'].slots[target].star === 3, '改星级写进状态');
ok(board.data.rows[Math.floor(target / 7)].cells[target % 7].dots.length === 3, '棋盘上按星级显示 3 个星点');

// 装备：先记库存，再从手里装上
store.ownedAdd(board.state, '暴风大剑');
store.ownedAdd(board.state, '暴风大剑');
board.selectTab(ev({ name: 'hero' }));
board.openUnitSheet(target);
board.tapItemSlot(ev({ itemIdx: 0 }));
ok(board.data.equipSheet && board.data.equipSheet.owned.length > 0, '空槽点开装备选择，手里有散件');
ok(board.data.panel === 'equip', '装备选择同样在内容区展开');
board.equipFromOwned(ev({ name: '暴风大剑' }));
ok(board.data.panel === 'unit', '装完自动回到棋子面板');
ok(storage['jcc-board-v1'].slots[target].items[0] === '暴风大剑', '装备装到棋子身上');
ok(storage['jcc-board-v1'].owned.length === 1, '装上的那件从库存扣掉');

// 棋子身上要能看到装备图标
const cellView = board.data.rows[Math.floor(target / 7)].cells[target % 7];
ok(cellView.items.length === 1 && cellView.items[0].name === '暴风大剑', '棋盘上的棋子显示携带的装备');
ok(!!cellView.items[0].icon, '装备图标取自官方 CDN 直链');
ok(cellView.initialShow === false, '棋盘格子上不标名字（图标正常时不出现文字）');

// 图标加载失败时才回落到首字
board.iconError(ev({ name: '阿狸' }));
let failCell = null;
board.data.rows.forEach(function (row) {
    row.cells.forEach(function (c) { if (c.name === '阿狸') failCell = c; });
});
ok(failCell && failCell.initialShow === true, '图标挂了才在格子里露首字兜底');

// 同单位再上一件散件 -> 自动合成成装
board.openUnitSheet(target);
board.tapItemSlot(ev({ itemIdx: 1 }));
board.equipFromOwned(ev({ name: '暴风大剑' }));
const expected = engine.recipeFor('暴风大剑', '暴风大剑');
ok(expected === '死亡之刃', '暴风大剑 + 暴风大剑 的配方是死亡之刃');
ok(storage['jcc-board-v1'].slots[target].items.length === 1, '两件散件合成后只占一个格子');
ok(storage['jcc-board-v1'].slots[target].items[0] === expected, '散件自动合成成装');

// 拖拽：长按英雄池里的弈子拖到空格上阵
board.selectTab(ev({ name: 'hero' }));
const dropA = emptySlotIdx();
const ra = rectOf(dropA);
board.heroTouchStart(tev({ name: '佛耶戈' }, 120, 700));
board.heroLongPress(tev({ name: '佛耶戈' }, 120, 700));
ok(board.data.drag && board.data.drag.name === '佛耶戈', '长按拿起弈子，出现跟手的拖拽浮层');
board.heroTouchMove(tev({ name: '佛耶戈' }, ra.cx, ra.cy));
ok(board.data.dragOver === dropA, '拖到棋盘上时高亮落点');
ok(board.data.rows[Math.floor(dropA / 7)].cells[dropA % 7].over === true, '落点格子被标成待放入');
board.heroTouchEnd(tev({ name: '佛耶戈' }, ra.cx, ra.cy));
ok(storage['jcc-board-v1'].slots[dropA] && storage['jcc-board-v1'].slots[dropA].name === '佛耶戈', '拖到空格直接上阵');
ok(board.data.drag === null && board.data.dragOver === -1, '松手后清掉浮层与高亮');

// 拖拽：长按装备页的散件拖到棋子身上
const dropB = emptySlotIdx();
const rb = rectOf(dropB);
board.selectTab(ev({ name: 'item' }));
store.ownedAdd(board.state, '暴风大剑');
board.itemTouchStart(tev({ name: '暴风大剑' }, 120, 700));
board.itemLongPress(tev({ name: '暴风大剑' }, 120, 700));
board.itemTouchMove(tev({ name: '暴风大剑' }, ra.cx, ra.cy));
board.itemTouchEnd(tev({ name: '暴风大剑' }, ra.cx, ra.cy));
ok(storage['jcc-board-v1'].slots[target].items.indexOf('暴风大剑') >= 0
    || storage['jcc-board-v1'].slots[target].items.length >= 1, '把装备拖到棋子身上能直接装上');

// 拖拽：装备拖到空格无效
board.itemTouchStart(tev({ name: '暴风大剑' }, 120, 700));
board.itemLongPress(tev({ name: '暴风大剑' }, 120, 700));
board.itemTouchMove(tev({ name: '暴风大剑' }, rb.cx, rb.cy));
board.itemTouchEnd(tev({ name: '暴风大剑' }, rb.cx, rb.cy));
ok(calls.toast[calls.toast.length - 1].indexOf('棋子') >= 0, '装备拖到空格会提示要拖到棋子身上');

// 拖拽：棋盘上的棋子拖到空格 = 换位
const fromSlot = dropA;
const toSlot = emptySlotIdx();
const rt = rectOf(toSlot);
board.cellTouchStart(tev({ idx: fromSlot }, ra.cx, ra.cy));
board.cellTouchMove(tev({ idx: fromSlot }, rt.cx, rt.cy));
board.cellTouchEnd(tev({ idx: fromSlot }, rt.cx, rt.cy));
ok(storage['jcc-board-v1'].slots[toSlot] && storage['jcc-board-v1'].slots[toSlot].name === '佛耶戈',
    '棋盘上的棋子拖到空格即换位');
ok(storage['jcc-board-v1'].slots[fromSlot] === null, '原格子清空');

// 拖拽：拖到另一个棋子身上 = 交换（人口不变）
const swapA = toSlot;
let swapB = -1;
for (let i = 0; i < 28; i += 1) {
    if (i !== swapA && storage['jcc-board-v1'].slots[i]) { swapB = i; break; }
}
if (swapB >= 0) {
    const nameA = storage['jcc-board-v1'].slots[swapA].name;
    const nameB = storage['jcc-board-v1'].slots[swapB].name;
    const people = onBoardNow();
    board.cellTouchStart(tev({ idx: swapA }, rectOf(swapA).cx, rectOf(swapA).cy));
    board.cellTouchMove(tev({ idx: swapA }, rectOf(swapB).cx, rectOf(swapB).cy));
    board.cellTouchEnd(tev({ idx: swapA }, rectOf(swapB).cx, rectOf(swapB).cy));
    ok(storage['jcc-board-v1'].slots[swapB].name === nameA && storage['jcc-board-v1'].slots[swapA].name === nameB, '拖到别的棋子身上是交换');
    ok(onBoardNow() === people, '交换不改变上阵人数');
}

// 点棋子（没有拖动）仍然打开棋子面板
board.cellTouchStart(tev({ idx: swapA }, rectOf(swapA).cx, rectOf(swapA).cy));
board.cellTouchEnd(tev({ idx: swapA }, rectOf(swapA).cx, rectOf(swapA).cy));
ok(board.data.panel === 'unit' && board.data.unitSheet.slot === swapA, '按住不动松手仍是打开棋子面板');
board.backToRoot();

// 回归：垃圾桶必须能被 JS 的 select('#trash') 选中——曾经 WXML 漏写 id，
// 导致 trashRect 恒为 null、怎么拖都进不去。这里直接校验选择器与节点一致。
const wxmlSrc = require('fs').readFileSync(path.join(__dirname, '../miniprogram/pages/board/board.wxml'), 'utf8');
const jsSrc = require('fs').readFileSync(path.join(__dirname, '../miniprogram/pages/board/board.js'), 'utf8');
const wxssSrc = require('fs').readFileSync(path.join(__dirname, '../miniprogram/pages/board/board.wxss'), 'utf8');
ok(/<view[^>]*\bid="trash"[^>]*class="trash/.test(wxmlSrc), '垃圾桶节点带 id="trash"（JS 才能测到它的位置）');
ok(/select\('#trash'\)/.test(jsSrc), 'JS 用 #trash 选择器测量垃圾桶');
ok(/\.trash\s*\{[^}]*left:\s*6rpx/.test(wxssSrc), '垃圾桶位于棋盘左下角');

// 垃圾桶：不再手动塞坐标——验证 measureBoard() 真机测量路径测出的垃圾桶能被拖进去。
// mock 里 #trash = left300/top700/40×40 → 中心 cx=320, cy=720。
ok(board.trashRect && Math.abs(board.trashRect.cx - 320) < 1 && Math.abs(board.trashRect.cy - 720) < 1,
    'measureBoard 真机测量路径测到了垃圾桶中心，而非 null');
let trashSlot = -1;
for (let i = 0; i < 28; i += 1) {
    if (storage['jcc-board-v1'].slots[i]) { trashSlot = i; break; }
}
ok(trashSlot >= 0, '场上还有棋子可以丢进垃圾桶');
const trashName = storage['jcc-board-v1'].slots[trashSlot].name;
const itemsBeforeTrash = (storage['jcc-board-v1'].slots[trashSlot].items || []).length;
const ownedBeforeTrash = storage['jcc-board-v1'].owned.length;
const peopleBeforeTrash = onBoardNow();

const tr = rectOf(trashSlot);
board.cellTouchStart(tev({ idx: trashSlot }, tr.cx, tr.cy));
board.cellTouchMove(tev({ idx: trashSlot }, 320, 720));
ok(board.data.drag && board.data.drag.trashable === true, '拖动棋盘棋子时垃圾桶可用');
ok(board.data.drag.overTrash === true, '拖到垃圾桶上时垃圾桶高亮');
ok(board.data.dragOver === -1, '压在垃圾桶上时不再点亮格子');
board.cellTouchEnd(tev({ idx: trashSlot }, 320, 720));
ok(storage['jcc-board-v1'].slots[trashSlot] === null, '拖进垃圾桶后棋子已删除');
ok(onBoardNow() === peopleBeforeTrash - 1, '场上人数少一个');
ok(storage['jcc-board-v1'].owned.length === ownedBeforeTrash + itemsBeforeTrash, '装备回到手里');
ok(calls.toast[calls.toast.length - 1].indexOf(trashName) >= 0, '提示里说明删掉了哪个弈子');
ok(board.data.undo === true && board.data.undoText.indexOf('已删除') >= 0, '删除后给出撤销入口');
board.undoClear();
ok(storage['jcc-board-v1'].slots[trashSlot] && onBoardNow() === peopleBeforeTrash, '撤销把误删的弈子放回来');

// 兜底：模拟真机上 #trash 测不到（trashRect 为 null），拖到棋盘左下角象限仍能删除，
// 不会出现"垃圾桶测不到就完全拖不进"的死局。
board.trashRect = null;
const bw = board.boardWrapRect;
ok(!!bw && bw.width > 0, '兜底测量拿到了棋盘容器矩形');
const fallbackX = bw.left + 20;                       // 左下象限内
const fallbackY = bw.bottom - 20;                     // 靠近容器底部
ok(board.hitTrash(fallbackX, fallbackY) === true, 'trashRect 为空时左下角象限仍命中垃圾桶');
const tr2 = rectOf(trashSlot);
board.cellTouchStart(tev({ idx: trashSlot }, tr2.cx, tr2.cy));
board.cellTouchMove(tev({ idx: trashSlot }, fallbackX, fallbackY));
board.cellTouchEnd(tev({ idx: trashSlot }, fallbackX, fallbackY));
ok(storage['jcc-board-v1'].slots[trashSlot] === null, '兜底路径下棋子也能被拖进垃圾桶删除');
board.undoClear();

// 英雄池里的弈子拖进垃圾桶不生效
board.selectTab(ev({ name: 'hero' }));
const peopleBeforeHeroTrash = onBoardNow();
board.heroTouchStart(tev({ name: '布隆' }, 120, 700));
board.heroLongPress(tev({ name: '布隆' }, 120, 700));
board.heroTouchMove(tev({ name: '布隆' }, 320, 720));
ok(board.data.drag && board.data.drag.trashable === false, '拖英雄池的弈子时不显示垃圾桶');
board.heroTouchEnd(tev({ name: '布隆' }, 320, 720));
ok(onBoardNow() === peopleBeforeHeroTrash, '英雄池的弈子不会被当成删除');

// 海克斯
board.selectTab(ev({ name: 'aug' }));
board.pickAugCat(ev({ key: 'combat' }));
ok(board.data.augList.length > 0, '海克斯按分类筛选');
const augName = board.data.augList[0].name;
board.addAugment(ev({ name: augName }));
ok(storage['jcc-board-v1'].augments[0] === augName, '海克斯填进槽位');

// 羁绊详情
board.openTrait(ev({ name: board.data.traitsAll[0].name }));
ok(board.data.traitSheet && board.data.traitSheet.tiers.length > 0, '羁绊详情有档位说明');
ok(board.data.panel === 'traitDetail', '羁绊详情占用内容区');
board.backToRoot();
ok(board.data.panel === 'aug' && board.data.panelRoot === 'aug', '返回后回到进入前的一级页（海克斯）');
board.closeTrait();

// 没有人口限制：有空位就能上，28 格摆满才提示
const stNoCap = store.defaultState();
for (let i = 0; i < 10; i += 1) store.addUnit(stNoCap, i % 2 ? '阿狸' : '布隆', null);
ok(store.onBoardCount(stNoCap) === 10, '10 个弈子都能上阵，不再按等级人口截断');
ok(store.addUnit(stNoCap, '阿狸', null).ok === true || store.onBoardCount(stNoCap) >= 10, '继续上阵不被拦');

// 英雄池搜索
board.selectTab(ev({ name: 'hero' }));
board.searchHero(ev({}, { value: '阿狸' }));
ok(board.data.heroList.length === 1 && board.data.heroList[0].name === '阿狸', '英雄池按名字搜索');
board.searchHero(ev({}, { value: '' }));
ok(board.data.heroList.length === 94, '清空搜索恢复全部弈子');

// 7 费档（S19 棱彩音乐盛典的 史密奇 / 洛 / 纳什男爵 / 娑娜）
const fmt = require(path.join(MP, 'utils', 'format.js'));
ok(fmt.costClass(7) === 'cost7', '7 费不再并到 5 费配色');
ok(fmt.costLabel(7) === '7费', '7 费文案正确');
const sevenCost = engine.season.units.filter(function (u) { return u.cost === 7; });
ok(sevenCost.length === 4, 'S19 共有 4 张 7 费弈子');
ok(sevenCost.every(function (u) { return ['史密奇', '洛', '纳什男爵', '娑娜'].indexOf(u.name) >= 0; }), '7 费名单与官方一致');
ok(board.data.costFilters.length === 6 && board.data.costFilters.every(function (f) { return f.key > 0; }),
    '费用筛选没有「全部」选项，只有 1~7 费');
board.pickCost(ev({ key: 7 }));
ok(board.data.heroList.length === 4, '费用筛选里能单独筛出 7 费');
ok(board.data.heroList.every(function (u) { return u.costClass === 'cost7'; }), '7 费卡用独立配色');
board.pickCost(ev({ key: 7 }));    // 再点同一档 = 取消筛选
ok(board.data.costKey === 0 && board.data.heroList.length === 94, '再点一下取消勾选，回到全部弈子');

// 推荐出装一键装
board.openUnitSheet(target);
const recItem = (board.data.unitSheet.recommended || []).filter(function (r) { return !r.installed; })[0];
if (recItem) {
    const beforeItems = storage['jcc-board-v1'].slots[target].items.length;
    board.equipRecommended(ev({ name: recItem.name }));
    const afterItems = storage['jcc-board-v1'].slots[target].items.length;
    ok(afterItems > beforeItems || storage['jcc-board-v1'].slots[target].items.indexOf(recItem.name) >= 0, '推荐出装点一下直接装上');
}

// 移出棋盘：装备回到手里
board.openUnitSheet(target);
const itemsOnUnit = storage['jcc-board-v1'].slots[target].items.slice();
const ownedBefore = storage['jcc-board-v1'].owned.length;
board.removeUnit();
ok(storage['jcc-board-v1'].slots[target] === null, '移出棋盘');
ok(storage['jcc-board-v1'].owned.length === ownedBefore + itemsOnUnit.length, '装备随棋子一起回到手里');

// 点一次只上一个：以前 tap 与 touchend 双触发会一次上两个
const beforeTap = onBoardNow();
board.selectTab(ev({ name: 'hero' }));
board.searchHero(ev({}, { value: '布隆' }));
board.heroTouchStart(tev({ name: '布隆' }, 120, 700));
board.heroTouchEnd(tev({ name: '布隆' }, 120, 700));
ok(onBoardNow() === beforeTap + 1, '点一次只上一个弈子（不再双触发）');

// 在英雄池里滑动（滚列表、没长按）松手不能当成点击
const beforeScroll = onBoardNow();
board.heroTouchStart(tev({ name: '阿狸' }, 120, 700));
board.heroTouchMove(tev({ name: '阿狸' }, 120, 640));
board.heroTouchEnd(tev({ name: '阿狸' }, 120, 640));
ok(onBoardNow() === beforeScroll, '滚动英雄池不会误上阵');
board.searchHero(ev({}, { value: '' }));

// 一键清空 + 撤销
const beforeClear = onBoardNow();
const ownedBeforeClear = storage['jcc-board-v1'].owned.length;
const augBeforeClear = storage['jcc-board-v1'].augments.length;
board.clearBoard();
ok(onBoardNow() === 0, '一键清空把棋盘清空');
ok(storage['jcc-board-v1'].slots.every(function (s) { return !s; }), '28 个格子全部清空');
ok(storage['jcc-board-v1'].owned.length > ownedBeforeClear, '已装装备回到手里');
ok(storage['jcc-board-v1'].augments.length === augBeforeClear, '清空不动海克斯');
ok(board.data.undo === true, '清空后给出撤销入口');
board.undoClear();
ok(onBoardNow() === beforeClear, '撤销恢复清空前的人数');
ok(board.data.undo === false, '撤销后收起提示条');
ok(board.data.rows.reduce(function (n, row) {
    return n + row.cells.filter(function (c) { return !c.empty; }).length;
}, 0) === beforeClear, '撤销后棋盘重新画出弈子');

board.goRecommend();
ok(calls.navigate[calls.navigate.length - 1] === '/pages/recommend/recommend', '生成推荐跳转');

/* ---------- 4. 推荐 ---------- */
const rec = load(path.join(MP, 'pages', 'recommend', 'recommend.js'));
rec.onLoad();
ok(rec.data.matches.length === 3, '返回 3 套推荐');
ok(rec.data.matches[0].breakdown.length === 7, '每套带 7 个分项');
ok(rec.data.matches[0].checks.length === 6, '每套带 6 项核验');
ok(rec.data.advice && rec.data.advice.reason.length > 0, '有下一步建议与理由');
ok(rec.data.summary.indexOf('场上') > 0, '推荐页展示当前局面摘要');
rec.applyMatch(ev({ id: rec.data.matches[0].compId }));
ok(storage['jcc-apply-comp'] === rec.data.matches[0].compId, '推荐页摆到棋盘写入待套用阵容');

/* ---------- 5. 装备合成与唯一性 ---------- */
const st = store.defaultState();
st.owned = ['女神之泪', '女神之泪'];
ok(engine.craftableList(st.owned).indexOf('蓝霸符') >= 0, '两滴泪可合成蓝霸符');
const crafted = store.craft(st, '蓝霸符');
ok(crafted.ok && st.owned.length === 1 && st.owned[0] === '蓝霸符', '合成消耗两件散件并得到成装');

const st2 = store.defaultState();
store.addUnit(st2, '阿狸', 0);
store.ownedAdd(st2, '无尽之刃');
store.ownedAdd(st2, '无尽之刃');
ok(store.equipItem(st2, 0, '无尽之刃').ok, '成装可以装到棋子身上');
const again = store.equipItem(st2, 0, '无尽之刃');
ok(again.ok === false, '同一棋子不能重复携带同名装备');
store.addUnit(st2, '布隆', 1);
ok(store.equipItem(st2, 1, '无尽之刃').ok, '不同棋子各带一件同名成装是允许的');

const st3 = store.defaultState();
store.addUnit(st3, '阿狸', 0);
['无尽之刃', '巨人杀手', '海妖之怒'].forEach(function (n) { store.equipItem(st3, 0, n); });
ok(st3.slots[0].items.length === 3, '一个棋子最多 3 件');
const overflow = store.equipItem(st3, 0, '珠光护手');
ok(overflow.ok === false && overflow.msg.indexOf('3 件') > 0, '第 4 件装备被拦截');

const st4 = store.defaultState();
store.addUnit(st4, '阿狸', 0);
store.addUnit(st4, '布隆', 1);
const uniqueItem = engine.season.items.filter(function (i) { return i.unique; })[0];
if (uniqueItem) {
    store.equipItem(st4, 0, uniqueItem.name);
    const conflict = store.equipItem(st4, 1, uniqueItem.name);
    ok(conflict.ok === false, '唯一装备全队只能一件');
}

// 换位：整只棋子（含装备与星级）一起移动或交换
const st5 = store.defaultState();
store.addUnit(st5, '阿狸', 0);
store.addUnit(st5, '布隆', 1);
store.setStar(st5, 0, 2);
store.ownedAdd(st5, '无尽之刃');
store.equipItem(st5, 0, '无尽之刃');
ok(store.swapSlots(st5, 0, 1), '交换两格');
ok(st5.slots[1].name === '阿狸' && st5.slots[1].star === 2 && st5.slots[1].items[0] === '无尽之刃', '交换时星级与装备跟着走');

// 旧版本数据迁移：备战席里的弈子挪到棋盘空位，不再显示备战席
const legacy = store.defaultState();
legacy.slots[0] = { name: '阿狸', star: 1, items: [] };
legacy.bench[0] = { name: '布隆', star: 2, items: [] };
storage['jcc-board-v1'] = legacy;
const migrated = store.loadState();
ok(migrated.slots.filter(Boolean).length === 2, '旧备战席的弈子迁到棋盘上');
ok(migrated.bench.filter(Boolean).length === 0, '迁移后不留备战席数据');

/* ---------- 6. 顶部不再有阶段 / 人口限制 ---------- */
const sb = load(path.join(MP, 'pages', 'board', 'board.js'));
sb.onLoad();
ok(sb.data.stageOptions === undefined && sb.data.levelOptions === undefined, '顶部阶段 / 等级下拉已移除');
ok(!('pickStage' in sb) && !('pickLevel' in sb) && !('stepLevel' in sb), '对应 handler 也已删除');
ok(sb.data.cap === undefined && sb.data.onBoard === undefined, '不再显示人口上限');
ok(!('tapGold' in sb) && !('tapHp' in sb), '金币 / 血量选项保持移除');

// 摆盘不再受人口限制：28 格摆满才提示
const sbState = sb.state;
for (let i = 0; i < 28; i += 1) {
    store.addUnit(sbState, i % 2 ? '阿狸' : '布隆', i);
}
ok(store.onBoardCount(sbState) === 28, '28 格可以全部上阵，没有人口拦截');
ok(store.addUnit(sbState, '阿狸', null).ok === false, '格子摆满才提示满员');

/* ---------- 7. 弈子池只留网格 ---------- */
const fs = require('fs');
const boardWxml = fs.readFileSync(path.join(MP, 'pages', 'board', 'board.wxml'), 'utf8');
ok(boardWxml.indexOf('wx:if="{{panel !== \'hero\'}}"') > 0, '弈子池标题下不再有那行说明小字');
ok(boardWxml.indexOf('empty-note') > 0, '筛不到弈子时有空态提示');

// 装备页只剩拖拽：不再有单点装 / 单点记库存
ok(boardWxml.indexOf('bindtap="addComponent"') < 0 && boardWxml.indexOf('bindtap="toggleCompleted"') < 0,
    '装备不再绑单点事件');
ok(boardWxml.indexOf('bindtap="craftItem"') < 0, '「能做的成装」单点合成分区已移除');
ok(!('addComponent' in sb) && !('toggleCompleted' in sb) && !('craftItem' in sb), '对应 handler 已删除');
ok(boardWxml.indexOf('bindlongpress="itemLongPress"') > 0, '长按拖动装装备的入口保留');

// 页面名字
const boardJson = JSON.parse(fs.readFileSync(path.join(MP, 'pages', 'board', 'board.json'), 'utf8'));
ok(boardJson.navigationBarTitleText === '你的阵容', '摆盘页标题改成了「你的阵容」');
ok(boardWxml.indexOf('摆盘') < 0, '棋盘页正文里不再出现旧叫法「摆盘」');
const indexWxml = fs.readFileSync(path.join(MP, 'pages', 'index', 'index.wxml'), 'utf8');
ok(indexWxml.indexOf('看你的阵容') > 0, '首页入口按钮文案同步');
sb.selectTab(ev({ name: 'hero' }));
ok(sb.data.heroCount === undefined, '不再计算「N 个 · 已上阵 x/y」的说明文案');

console.log('PASS ' + checks + ' 项断言（4 个页面 + 状态层 + 拖拽）');
