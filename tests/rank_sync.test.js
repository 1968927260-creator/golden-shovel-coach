/**
 * 每日榜单热更新链路测试：
 * 校验坏数据不覆盖、合法榜单能覆盖引擎、覆盖后榜单页与推荐都读新数据。
 * 用法：node tests/rank_sync.test.js
 */
const assert = require('assert');
const path = require('path');
const MP = path.join(__dirname, '..', 'miniprogram');

let checks = 0;
function ok(cond, msg) { assert.ok(cond, msg); checks += 1; }

// 轻量 wx / Page / App / getApp mock（rankSync 用到 storage 与 request）
const store = {};
global.wx = {
    getStorageSync(k) { return store[k] === undefined ? '' : store[k]; },
    setStorageSync(k, v) { store[k] = v; },
    request() { /* 本测试不联网，直接测 apply/applyRankData */ },
};
global.Page = function () {};
global.App = function () {};
global.getApp = function () { return { globalData: { rankMode: 'builtin' } }; };

const rankSync = require(path.join(MP, 'utils', 'rankSync.js'));
const engine = require(path.join(MP, 'utils', 'engine.js'));

/* ---------- 1. 结构校验：坏数据一律拒绝 ---------- */
ok(rankSync.isValid(null) === false, 'null 不是合法榜单');
ok(rankSync.isValid({}) === false, '空对象不是合法榜单');
ok(rankSync.isValid({ comps: [] }) === false, '空阵容列表被拒绝');
ok(rankSync.isValid({ meta: { date: '2026-12-14' }, comps: [{ id: 'x' }] }) === false,
    '缺 name/core_units 的阵容被拒绝');
ok(rankSync.isValid({ meta: {}, comps: [{ id: 'a', name: 'A', core_units: [] }] }) === false,
    '无榜单日期的 payload 被拒绝（防止误把别的 JSON 当榜单）');

/* ---------- 2. 构造一份"今日榜单"并应用 ---------- */
const before = engine.season.comps.map(function (c) { return c.name; });
const sample = {
    meta: { date: '2026-12-14', fetchedAt: '2026-12-14 14:17', diff: { up: 2, down: 1 } },
    comps: [
        {
            id: 'fake-today-1', name: '今日最强测试阵容', rank: 1, grade: 'S', tier: 'S',
            trend: 'new', avgPlacement: 2.5, top4Rate: 0.8, winRate: 0.3, sampleSize: 12345,
            core: ['阿狸'], board: ['阿狸'], sourceUrl: '',
        },
    ],
};
ok(rankSync.isValid(sample) === true, '构造的今日榜单通过校验');
const n = engine.applyRankData(sample);
ok(n === 1, '应用后引擎只剩 1 套阵容（旧阵容被下架）');
ok(engine.season.comps[0].name === '今日最强测试阵容', '引擎 comps 已更新为新榜');
ok(engine.compsById['fake-today-1'] && engine.compsById['fake-today-1'].name === '今日最强测试阵容',
    'compsById 索引已重建');
ok(engine.season.meta.rankDate === '2026-12-14', '榜单元信息（日期）已同步');
ok(engine.season.meta.rankDiff.up === 2, '榜单元信息（变化摘要）已同步');

/* ---------- 3. tierlist / trendOf 读新数据 ---------- */
const tl = engine.tierlist();
ok(tl.date === '2026-12-14', 'tierlist() 返回今日日期');
ok(tl.comps.length === 1 && tl.comps[0].rank === 1, 'tierlist() 返回新榜排名');
ok(engine.trendOf(engine.season.comps[0]).arrow === '★', 'trendOf() 识别新上榜');

/* ---------- 4. 推荐引擎用新榜单阵容 ---------- */
const emptyBoard = { units: [], traits: [], augments: [], items: [] };
const rec = engine.recommend(emptyBoard, 3);
ok(rec.matches.length >= 1, '推荐结果非空');
ok(rec.matches.some(function (m) { return m.comp_id === 'fake-today-1'; }),
    '推荐引擎读到了热更新后的阵容（推荐随榜单同步）');

/* ---------- 5. 坏数据不覆盖 ---------- */
const nameBefore = engine.season.comps[0].name;
ok(rankSync.apply({ comps: [] }) === false, '坏数据 apply 返回 false');
ok(engine.season.comps[0].name === nameBefore, '坏数据没有覆盖已有榜单');

console.log('PASS ' + checks + ' 项断言（每日榜单热更新链路）');
