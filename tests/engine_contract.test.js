/**
 * 小程序引擎契约测试（node 直跑）：node tests/engine_contract.test.js
 * 与 tests/test_recommend_contract.py 对齐同一组断言，保证 Python / JS 两端行为一致。
 */

const path = require('path');
const assert = require('assert');

const MP = path.join(__dirname, '..', 'miniprogram');
const season = require(path.join(MP, 'data', 'season.js'));
const engine = require(path.join(MP, 'utils', 'engine.js'));

let checks = 0;
function ok(name, fn) {
  fn();
  checks += 1;
  process.stdout.write('  ✓ ' + name + '\n');
}

const board = {
  season: 'S19',
  units: [
    { name: '伊莉丝', star: 2, items: [] },
    { name: '伊莉丝', star: 2, items: [] },
    { name: '佐伊', star: 2, items: [] },
  ],
  bench: [],
  owned_items: [],
  augments: [],
  level: 7,
  gold: 20,
  stage: '4-1',
  hp: 50,
};

const res = engine.recommend(board, 3);

ok('返回 1~3 套阵容', () => {
  assert(res.matches.length >= 1 && res.matches.length <= 3);
});

ok('每套阵容都带 board / core_units / items（不会再出现空棋盘）', () => {
  res.matches.forEach((m) => {
    assert(Array.isArray(m.board) && m.board.length > 0, m.name + ' board 为空');
    assert(Array.isArray(m.core_units) && m.core_units.length > 0, m.name + ' core_units 为空');
    assert(m.items && typeof m.items === 'object', m.name + ' items 缺失');
    assert(m.verification && m.verification.status);
  });
});

ok('同名弈子不叠加羁绊', () => {
  const counts = {};
  res.current_traits.forEach((t) => { counts[t.name] = t.count; });
  const traits = (season.units.find((u) => u.name === '伊莉丝') || {}).traits || [];
  traits.forEach((name) => {
    if (counts[name] !== undefined) assert.strictEqual(counts[name], 1, name + ' 被叠加计算了');
  });
  // 引擎不回显 board：用「两只伊莉丝的羁绊各只算 1」反证没有叠加（上面已断言）
});

ok('确定性：两次调用完全一致', () => {
  const a = engine.recommend(board, 3);
  assert.deepStrictEqual(a.matches.map((m) => m.comp_id), res.matches.map((m) => m.comp_id));
  assert.deepStrictEqual(a.matches.map((m) => Math.round(m.score * 1e6)),
                         res.matches.map((m) => Math.round(m.score * 1e6)));
});

process.stdout.write('PASS ' + checks + ' 项断言（引擎契约：enriched / 不叠加羁绊 / 确定性）\n');
