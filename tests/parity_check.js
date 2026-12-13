/**
 * 小程序引擎对拍：与 scripts/parity_check.py 的输出逐字段比较。
 * 用法：node tests/parity_check.js /tmp/parity_py.json
 */

const fs = require('fs');
const engine = require('../miniprogram/utils/engine.js');

const pyPath = process.argv[2] || '/tmp/parity_py.json';
const py = JSON.parse(fs.readFileSync(pyPath, 'utf8'));

const problems = [];
let checked = 0;

function diff(path, a, b, tol) {
  const eps = tol === undefined ? 1e-6 : tol;
  if (a === b) return;
  if (typeof a === 'number' && typeof b === 'number') {
    if (Math.abs(a - b) < eps) return;   // 末位浮点差异不影响展示（百分比取整）
    problems.push(path + ': ' + a + ' vs ' + b);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      problems.push(path + ': length ' + a.length + ' vs ' + b.length);
      return;
    }
    a.forEach(function (x, i) { diff(path + '[' + i + ']', x, b[i], eps); });
    return;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = Object.keys(a).concat(Object.keys(b).filter(function (k) { return !(k in a); }));
    keys.forEach(function (k) { diff(path + '.' + k, a[k], b[k], eps); });
    return;
  }
  problems.push(path + ': ' + JSON.stringify(a) + ' vs ' + JSON.stringify(b));
}

py.cases.forEach(function (c) {
  const board = c.board;
  const pyComps = c.per_comp;
  Object.keys(pyComps).forEach(function (id) {
    const comp = engine.compsById[id];
    if (!comp) {
      problems.push('缺阵容 ' + id);
      return;
    }
    const s = engine.scoreComp(board, comp);
    const v = engine.verifyComp(board, comp, s);
    const expect = pyComps[id];
    diff(c.label + ' ' + id + '.score', s.score, expect.score);
    diff(c.label + ' ' + id + '.breakdown', s.breakdown, expect.breakdown);
    diff(c.label + ' ' + id + '.reasons', s.reasons, expect.reasons);
    diff(c.label + ' ' + id + '.missing', s.missing_units, expect.missing);
    diff(c.label + ' ' + id + '.pivot', s.pivot_cost, expect.pivot);
    diff(c.label + ' ' + id + '.augment_hits', s.augment_hits, expect.augment_hits);
    diff(c.label + ' ' + id + '.verify_status', v.status, expect.verify_status);
    diff(c.label + ' ' + id + '.checks', v.checks, expect.checks);
    checked += 1;
  });

  const r = engine.recommend(board);
  diff(c.label + '.current_traits', r.current_traits, c.current_traits);
  const byId = function (x, y) { return x.comp_id < y.comp_id ? -1 : 1; };
  diff(c.label + '.matches', r.matches.map(function (m) {
    return { comp_id: m.comp_id, score: m.score, tier: m.tier };
  }), c.matches.slice(), 1e-3);   // 降权 ×0.75 后末位可能与 Python 的 round 差 1e-4
  diff(c.label + '.advice', r.advice, c.advice);
  diff(c.label + '.notes', r.notes, c.notes);
  diff(c.label + '.rejected', r.rejected.slice().sort(byId), c.rejected.slice().sort(byId));
});

if (problems.length) {
  console.log('FAIL ' + problems.length + ' 处不一致（已比较 ' + checked + ' 套阵容）');
  problems.slice(0, 40).forEach(function (p) { console.log('  ' + p); });
  process.exit(1);
}
console.log('PASS 5 个局面 × ' + (checked / py.cases.length) + ' 套阵容，分数/分项/理由/核验/建议全部一致');
