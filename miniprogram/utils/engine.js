/**
 * 确定性引擎：从 backend/engine/*.py 一比一移植。
 * 所有"有唯一正确答案"的计算都在这里，不依赖任何模型。
 * rules（羁绊/档位/人口/装备合成/唯一性） → score（可解释打分） → verify（硬核验） → advice（规则建议）
 */

const season = require('../data/season.js');

const POP_CAP = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10 };
const MAX_ITEMS_PER_UNIT = 3;
const MAX_STAR = 3;
const HEX_ROWS = 4;
const HEX_COLS = 7;
const HEX_COUNT = HEX_ROWS * HEX_COLS;
const BENCH_SIZE = 9;

const TEMPO_TABLE = {
  '2-1': { level: 4, note: '开局，保留经济或小额 D 找 2 费' },
  '2-5': { level: 5, note: '常规拉 5，稳住血量' },
  '3-2': { level: 6, note: '关键节点：拉 6 或搜牌定阵容' },
  '3-5': { level: 6, note: '补关键 2 星，开始考虑转型' },
  '4-1': { level: 8, note: '关键节点：4-1 拉 8 搜核心' },
  '4-5': { level: 8, note: '补 2 星，考虑 9 人口' },
  '5-1': { level: 9, note: '拉 9 补三星或补强' },
};

const WEIGHTS = {
  core_units: 0.28,
  trait_fit: 0.22,
  item_reuse: 0.16,
  strength: 0.20,
  augment_fit: 0.08,
  level_fit: 0.06,
  pivot: -0.12,
};

const AUGMENT_TAGS = {
  economy: ['金币', '利息', '刷新', '经济', '经验', '升级', '等级'],
  item: ['装备', '散件', '成装', '复制器', '纹章', '锻造'],
  combat: ['伤害', '攻击', '护甲', '魔抗', '生命', '治疗', '护盾', '暴击', '攻速', '免控'],
  trait: ['羁绊', '队伍规模', '纹章'],
};

const LEVEL_COST = { 4: 12, 5: 16, 6: 20, 7: 28, 8: 36, 9: 48, 10: 60 };

/* ---------------- 数据索引（一次性构建） ---------------- */

const unitsByName = {};
season.units.forEach(function (u) { unitsByName[u.name] = u; });
const traitsByName = {};
season.traits.forEach(function (t) { traitsByName[t.name] = t; });
const itemsByName = {};
season.items.forEach(function (i) { itemsByName[i.name] = i; });
const augmentsByName = {};
season.augments.forEach(function (a) { augmentsByName[a.name] = a; });
const compsById = {};
season.comps.forEach(function (c) { compsById[c.id] = c; });

const ctx = {
  units: unitsByName,
  traits: {},
  items: itemsByName,
  augments: augmentsByName,
};
season.traits.forEach(function (t) { ctx.traits[t.name] = t.thresholds || []; });

/* ---------------- 规则层 ---------------- */

function popCap(level) {
  const lv = Math.max(1, Math.min(10, Number(level) || 1));
  return POP_CAP[lv] || 10;
}

function traitCounts(unitNames) {
  const counts = {};
  const seen = {};
  (unitNames || []).forEach(function (name) {
    if (!name || seen[name]) return;
    const u = unitsByName[name];
    if (!u) return;
    seen[name] = 1;
    (u.traits || []).forEach(function (t) {
      counts[t] = (counts[t] || 0) + 1;
    });
  });
  return counts;
}

function traitTierIndex(count, thresholds) {
  let idx = null;
  (thresholds || []).forEach(function (th, i) {
    if (count >= th) idx = i;
  });
  return idx;
}

function nextThreshold(count, thresholds) {
  const list = thresholds || [];
  for (let i = 0; i < list.length; i += 1) {
    if (count < list[i]) return list[i];
  }
  return null;
}

function components(itemNames) {
  const out = {};
  (itemNames || []).forEach(function (name) {
    const it = itemsByName[name];
    if (it && it.type === 'component') out[name] = (out[name] || 0) + 1;
  });
  return out;
}

function canBuild(target, pool) {
  const it = itemsByName[target];
  if (!it) return { ok: false, missing: [] };
  const recipe = it.composition || [];
  if (recipe.length !== 2) return { ok: false, missing: [] };
  const need = {};
  recipe.forEach(function (c) { need[c] = (need[c] || 0) + 1; });
  const missing = [];
  Object.keys(need).forEach(function (c) {
    const have = pool[c] || 0;
    if (have < need[c]) {
      for (let i = 0; i < need[c] - have; i += 1) missing.push(c);
    }
  });
  return { ok: missing.length === 0, missing: missing };
}

function auditItems(units) {
  const issues = [];
  const uniqueSeen = {};
  (units || []).forEach(function (u) {
    const names = (u.items || []).slice();
    if (names.length > MAX_ITEMS_PER_UNIT) {
      issues.push({ level: 'error', code: 'item_overflow',
        detail: u.name + ' 携带 ' + names.length + ' 件装备，超过 ' + MAX_ITEMS_PER_UNIT + ' 件上限' });
    }
    const dup = {};
    names.forEach(function (n) {
      let n2 = 0;
      names.forEach(function (m) { if (m === n) n2 += 1; });
      if (n2 > 1) dup[n] = 1;
    });
    Object.keys(dup).forEach(function (n) {
      issues.push({ level: 'error', code: 'item_duplicate', detail: u.name + ' 重复携带「' + n + '」' });
    });
    names.forEach(function (n) {
      const it = itemsByName[n];
      if (it && it.unique) {
        if (uniqueSeen[n] && uniqueSeen[n] !== u.name) {
          issues.push({ level: 'error', code: 'item_unique_conflict',
            detail: '唯一装备「' + n + '」同时装在 ' + uniqueSeen[n] + ' 与 ' + u.name });
        }
        if (!uniqueSeen[n]) uniqueSeen[n] = u.name;
      }
    });
  });
  (units || []).forEach(function (u) {
    if (!u.name) issues.push({ level: 'error', code: 'empty_unit', detail: '存在未填名称的弈子' });
  });
  return issues;
}

function unitPrice(cost, star) {
  const copies = { 1: 1, 2: 3, 3: 9 }[star] || 1;
  return cost * copies;
}

function rollCost(level, targetCost) {
  const odds = {
    1: { 1: 1.0 }, 2: { 1: 1.0 }, 3: { 1: 0.75, 2: 0.25 },
    4: { 1: 0.55, 2: 0.30, 3: 0.15 },
    5: { 1: 0.45, 2: 0.33, 3: 0.20, 4: 0.02 },
    6: { 1: 0.25, 2: 0.40, 3: 0.30, 4: 0.045, 5: 0.005 },
    7: { 1: 0.19, 2: 0.30, 3: 0.35, 4: 0.15, 5: 0.01 },
    8: { 1: 0.16, 2: 0.20, 3: 0.32, 4: 0.24, 5: 0.08 },
    9: { 1: 0.09, 2: 0.15, 3: 0.30, 4: 0.30, 5: 0.16 },
    10: { 1: 0.05, 2: 0.10, 3: 0.20, 4: 0.35, 5: 0.30 },
  };
  const lv = odds[Math.max(1, Math.min(10, level))] || odds[8];
  const p = lv[Math.max(1, Math.min(5, targetCost))] || 0.05;
  return p > 0 ? Math.round(1.0 / p) : 0;
}

function tempoForStage(stage) {
  return TEMPO_TABLE[stage] || null;
}

/* ---------------- 打分 ---------------- */

function names(board) {
  return (board.units || []).map(function (u) { return u.name; }).filter(Boolean);
}

function allOwnNames(board) {
  return names(board).concat((board.bench || []).map(function (u) { return u.name; }).filter(Boolean));
}

function heldItems(board) {
  const out = [];
  (board.units || []).concat(board.bench || []).forEach(function (u) {
    (u.items || []).forEach(function (i) { out.push(i); });
  });
  (board.owned_items || []).forEach(function (i) { out.push(i); });
  return out;
}

function augmentTags(desc) {
  const tags = [];
  Object.keys(AUGMENT_TAGS).forEach(function (k) {
    const kws = AUGMENT_TAGS[k];
    for (let i = 0; i < kws.length; i += 1) {
      if ((desc || '').indexOf(kws[i]) >= 0) { tags.push(k); break; }
    }
  });
  return tags;
}

function augmentScore(board, comp) {
  const augs = board.augments || [];
  if (!augs.length) return { score: 0.5, hits: [] };
  const compTraitNames = (comp.traits || []).map(function (t) { return t.name; })
    .filter(function (t) { return t.length >= 2; });
  const hits = [];
  augs.forEach(function (name) {
    const a = augmentsByName[name];
    const desc = (a && a.desc) || '';
    let hit = false;
    compTraitNames.forEach(function (t) { if (desc.indexOf(t) >= 0) hit = true; });
    if (hit) hits.push(name);
  });
  return { score: Math.round(Math.min(1.0, 0.5 + 0.5 * (hits.length / augs.length)) * 1000) / 1000, hits: hits };
}

// 梯队粗档 -> 强度基分（与 backend/engine/score.py 的 GRADE_SCORE 必须一致）
const GRADE_SCORE = { S: 1.0, A: 0.82, B: 0.62, C: 0.45, D: 0.35 };

function strengthNorm(comp) {
  const grade = String((comp && (comp.tier || comp.grade)) || '').trim().toUpperCase().charAt(0);
  let base = Object.prototype.hasOwnProperty.call(GRADE_SCORE, grade) ? GRADE_SCORE[grade] : 0.6;
  const parts = [];
  const avg = comp ? comp.avg_placement : null;
  if (avg !== null && avg !== undefined) parts.push(Math.max(0, Math.min(1, 1 - (avg - 3.8) / 1.2)));
  const top4 = comp ? comp.top4_rate : null;
  if (top4 !== null && top4 !== undefined) parts.push(Math.max(0, Math.min(1, (top4 - 0.45) / 0.15)));
  const win = comp ? comp.win_rate : null;
  if (win !== null && win !== undefined) parts.push(Math.max(0, Math.min(1, (win - 0.06) / 0.16)));
  if (parts.length) {
    const metric = parts.reduce(function (a, b) { return a + b; }, 0) / parts.length;
    base = 0.55 * base + 0.45 * metric;
  }
  return Math.max(0, Math.min(1, base));
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}

function scoreComp(board, comp) {
  const own = {};
  allOwnNames(board).forEach(function (n) { own[n] = 1; });
  const coreNames = (comp.core_units || []).map(function (c) { return c.name; });
  const coreHit = coreNames.filter(function (n) { return own[n]; });
  const coreRatio = coreNames.length ? coreHit.length / coreNames.length : 0;

  const counts = traitCounts(names(board));
  const targetTraits = (comp.traits || []).filter(function (t) {
    return t.tier_index !== null && t.tier_index !== undefined;
  });
  const fitScores = targetTraits.map(function (t) {
    const cur = counts[t.name] || 0;
    const need = Math.max(1, t.count);
    return Math.min(1, cur / need);
  });
  const traitScore = fitScores.length
    ? fitScores.reduce(function (a, b) { return a + b; }, 0) / fitScores.length
    : 0;

  const held = heldItems(board);
  const pool = components(held);
  const wantItems = [];
  Object.keys(comp.items || {}).forEach(function (k) {
    (comp.items[k] || []).forEach(function (n) { wantItems.push(n); });
  });
  let itemScore = 0.5;
  if (wantItems.length) {
    let hit = 0;
    wantItems.forEach(function (name) {
      if (held.indexOf(name) >= 0) hit += 1;
      else if (canBuild(name, pool).ok) hit += 0.6;
    });
    itemScore = hit / wantItems.length;
  }

  const aug = augmentScore(board, comp);

  let maxCost = 1;
  coreNames.forEach(function (n) {
    const u = unitsByName[n];
    const c = u ? u.cost : 1;
    if (c > maxCost) maxCost = c;
  });
  const level = board.level || 7;
  const levelScore = level >= maxCost + 2 ? 1.0 : (level >= maxCost + 1 ? 0.7 : 0.35);

  let pivotCost = 0;
  const missing = coreNames.filter(function (n) { return !own[n]; });
  missing.forEach(function (n) {
    const u = unitsByName[n];
    if (u) pivotCost += unitPrice(u.cost, 2);
  });

  const breakdown = {
    core_units: round3(coreRatio),
    trait_fit: round3(traitScore),
    item_reuse: round3(itemScore),
    strength: round3(strengthNorm(comp)),
    augment_fit: aug.score,
    level_fit: round3(levelScore),
    pivot: round3(1 - Math.min(1, pivotCost / 40.0)),
  };
  let total = 0;
  Object.keys(WEIGHTS).forEach(function (k) {
    total += breakdown[k] * WEIGHTS[k];
  });
  total = Math.round(Math.max(0, Math.min(1, total)) * 10000) / 10000;

  const reasons = [];
  if (coreHit.length) {
    reasons.push('已有核心 ' + coreHit.length + '/' + coreNames.length + '（' + coreHit.join('、') + '）');
  } else {
    reasons.push('核心单位尚未到手，属于纯转型方向');
  }
  if (targetTraits.length) {
    let top = targetTraits[0];
    targetTraits.forEach(function (t) { if (t.count > top.count) top = t; });
    reasons.push(top.name + ' 当前 ' + (counts[top.name] || 0) + '/' + top.count);
  }
  if (itemScore >= 0.6) reasons.push('推荐装备可复用度 ' + Math.floor(itemScore * 100) + '%');
  if (aug.hits.length) reasons.push('海克斯 ' + aug.hits.join('、') + ' 点到了体系羁绊');
  if (maxCost >= 4 && level < maxCost + 2) reasons.push('核心为 ' + maxCost + ' 费，当前 ' + level + ' 级搜卡概率偏低');

  return {
    score: total,
    breakdown: breakdown,
    reasons: reasons,
    missing_units: missing,
    pivot_cost: pivotCost,
    core_hit: coreHit,
    augment_hits: aug.hits,
  };
}

/* ---------------- 核验 ---------------- */

function verifyComp(board, comp, scoreInfo) {
  const checks = [];
  function add(name, status, detail) {
    checks.push({ name: name, status: status, detail: detail });
  }

  const level = board.level || 7;
  const units = board.units || [];
  const cap = popCap(level);

  // 摆盘不再限制人口：超出等级上限只提示，不否决这套阵容
  if (units.length > cap) {
    add('上阵人数', 'warn', '场上 ' + units.length + ' 人，比 ' + level + ' 级常见的 ' + cap + ' 人多 ' + (units.length - cap) + ' 人');
  } else {
    add('上阵人数', 'pass', '场上 ' + units.length + ' 人 / ' + level + ' 级上限 ' + cap + ' 人');
  }

  const core = comp.core_units || [];
  let maxCost = 1;
  core.forEach(function (c) {
    const u = unitsByName[c.name];
    const v = u ? u.cost : 1;
    if (v > maxCost) maxCost = v;
  });
  const onBoard = {};
  units.forEach(function (u) { onBoard[u.name] = 1; });
  const missing = core.filter(function (c) { return !onBoard[c.name]; });
  if (maxCost >= 5 && level < 8) {
    add('核心搜卡', 'warn', '核心为 ' + maxCost + ' 费，' + level + ' 级搜到概率很低，建议先升 8');
  } else if (missing.length && maxCost >= 4 && level < 7) {
    add('核心搜卡', 'warn', '缺 ' + missing.length + ' 个 ' + maxCost + ' 费核心，' + level + ' 级概率偏低');
  } else {
    add('核心搜卡', 'pass', missing.length ? '缺 ' + missing.length + ' 个核心，仍在可搜范围' : '核心费用与当前等级匹配');
  }

  const needTraits = (comp.traits || []).filter(function (t) {
    return t.tier_index !== null && t.tier_index !== undefined;
  });
  if (needTraits.length) {
    const counts = traitCounts(units.map(function (u) { return u.name; }));
    let pass = true;
    needTraits.forEach(function (t) {
      if (t.count < 2) return;
      const got = counts[t.name] || 0;
      if (got < t.count && got === 0 && t.count >= 4) pass = false;
    });
    if (pass) add('羁绊可凑', 'pass', '目标羁绊所需单位均可获取');
    else add('羁绊可凑', 'warn', '关键大羁绊当前完全没有铺垫，转型需要重买多人');
  }

  const want = [];
  Object.keys(comp.items || {}).forEach(function (k) {
    (comp.items[k] || []).forEach(function (n) { want.push(n); });
  });
  if (want.length) {
    const held = [];
    units.forEach(function (u) { (u.items || []).forEach(function (i) { held.push(i); }); });
    const pool = components(held);
    const missingItems = want.filter(function (w) {
      return held.indexOf(w) < 0 && !canBuild(w, pool).ok;
    });
    if (!missingItems.length) add('装备可做', 'pass', '推荐装备都能直接使用或合成');
    else if (missingItems.length <= 1) add('装备可做', 'warn', '还差 1 件：' + missingItems[0]);
    else add('装备可做', 'warn', '缺 ' + missingItems.length + ' 件装备（' + missingItems.slice(0, 3).join('、') + '）');
  } else {
    add('装备可做', 'warn', '该阵容暂无装备推荐数据，需按主 C 类型自行判断');
  }

  const pivotCost = scoreInfo.pivot_cost || 0;
  const gold = board.gold || 0;
  if (pivotCost > gold + 30) {
    add('转型成本', 'warn', '需要约 ' + pivotCost + ' 金币，当前 ' + gold + ' 金，属于大转型');
  } else {
    add('转型成本', 'pass', pivotCost ? ('约 ' + pivotCost + ' 金币成本，当前 ' + gold + ' 金可承受') : '无需额外买人');
  }

  const issues = auditItems(units);
  const errors = issues.filter(function (i) { return i.level === 'error'; });
  if (errors.length) add('装备约束', 'error', errors[0].detail);
  else add('装备约束', 'pass', '装备数量与唯一性均合法');

  let status = 'pass';
  checks.forEach(function (c) {
    if (c.status === 'error') status = 'fail';
    else if (c.status === 'warn' && status !== 'fail') status = 'warn';
  });
  return { status: status, checks: checks, filtered: status === 'fail' };
}

/* ---------------- 建议 ---------------- */

function levelUpCost(level) {
  let total = 0;
  for (let lv = Math.max(4, level); lv < 9; lv += 1) {
    total += LEVEL_COST[lv] || 20;
  }
  return total;
}

function buildAdvice(board, matches) {
  const level = board.level || 7;
  const gold = board.gold || 0;
  const hp = board.hp === undefined || board.hp === null ? 50 : board.hp;
  const stage = board.stage || '3-2';

  const best = matches.length ? matches[0] : null;
  const coreNames = (best ? best.core_units || [] : []).map(function (c) { return c.name; });
  const boardUnits = {};
  (board.units || []).forEach(function (u) { boardUnits[u.name] = u; });
  let coreStarred = 0;
  let coreHave = 0;
  coreNames.forEach(function (n) {
    const u = boardUnits[n];
    if (u) {
      coreHave += 1;
      if ((u.star || 0) >= 2) coreStarred += 1;
    }
  });

  const tempo = tempoForStage(stage);
  const targetLevel = tempo ? tempo.level : 8;

  let dOrLevel = '';
  let reason = '';
  if (coreHave && coreStarred === 0 && gold >= 30) {
    dOrLevel = '优先 D 牌';
    reason = '核心 ' + coreHave + ' 人已经到手但没有 2 星，先补质量锁血（' + gold + ' 金够搜）';
  } else if (level < targetLevel && gold >= levelUpCost(level) - 10) {
    dOrLevel = '优先升级人口';
    reason = stage + ' 节奏点通常 ' + targetLevel + ' 级，当前 ' + level + ' 级，金币足够拉人口';
  } else if (hp <= 30) {
    dOrLevel = '优先 D 牌';
    reason = '血量 ' + hp + ' 偏低，需要先提升即时战斗力，不建议继续存钱';
  } else if (gold >= 50) {
    dOrLevel = '优先升级人口';
    reason = '经济已到 ' + gold + ' 金，先吃利息到节点再一次性升级/搜牌';
  } else {
    dOrLevel = '观望（保经济）';
    reason = '当前阵容可继续连胜过渡，先攒经济等待关键节点';
  }

  const itemPriority = [];
  if (best) {
    const want = [];
    Object.keys(best.items || {}).forEach(function (k) {
      (best.items[k] || []).forEach(function (n) { want.push(n); });
    });
    const held = [];
    (board.units || []).forEach(function (u) { (u.items || []).forEach(function (i) { held.push(i); }); });
    const owned = board.owned_items || [];
    const pool = components(held.concat(owned));
    want.forEach(function (name) {
      if (held.indexOf(name) >= 0) return;
      const res = canBuild(name, pool);
      if (res.ok) itemPriority.push(name + '（散件已够，可立刻合成）');
      else if (res.missing.length === 1) itemPriority.push(name + '（还差 1 个散件：' + res.missing[0] + '）');
    });
    if (!itemPriority.length) itemPriority.push('核心装备已齐，散件留作第三件或转型备用');
    const loose = owned.filter(function (i) { return (itemsByName[i] || {}).type === 'component'; });
    if (loose.length) itemPriority.push('手里还有 ' + loose.length + ' 个散件没装：' + loose.slice(0, 4).join('、') + '，优先往主 C 身上做');
  } else {
    itemPriority.push('先确定主 C，再决定装备走向');
  }

  const tempoNotes = [];
  if (tempo) tempoNotes.push(stage + '：常规目标是 ' + tempo.level + ' 级，' + tempo.note);
  if (level < 8) tempoNotes.push('4-1 前后拉 8 是常见搜核心窗口（当前 ' + level + ' 级，还差 ' + Math.max(0, 8 - level) + ' 级）');
  else if (level === 8) tempoNotes.push('已在 8 级，优先把体系核心全部 2 星，再考虑 9 级');
  else tempoNotes.push('9 级以上重点补 5 费质量与三星四费，不要再乱 D');
  if (gold < 20) tempoNotes.push('金币只有 ' + gold + '，下一步避免大搜，靠利息与连胜过渡');

  const pivots = [];
  if (best && best.score < 0.45) {
    matches.slice(1, 3).forEach(function (m) {
      pivots.push({
        comp_id: m.comp_id, name: m.name,
        why: '匹配度 ' + Math.floor(m.score * 100) + '%，需补 ' + (m.missing_units || []).length + ' 个核心',
        cost: m.pivot_cost || 0,
      });
    });
  }

  const augNotes = [];
  const augList = board.augments || [];
  if (augList.length) {
    const tags = [];
    augList.forEach(function (n) {
      const a = augmentsByName[n];
      augmentTags((a && a.desc) || '').forEach(function (t) { tags.push(t); });
    });
    const leans = [];
    function countTag(t) { return tags.filter(function (x) { return x === t; }).length; }
    if (countTag('economy')) leans.push('经济型：先把利息吃满，按节点一次性拉 8 / 搜牌');
    if (countTag('item')) leans.push('装备型：散件优先合成到主 C，别急着拆装重做');
    if (countTag('combat')) leans.push('战力型：这套现在打得住，保质量优先于转型');
    if (leans.length) augNotes.push(leans.join('；'));
    const traitPool = {};
    season.traits.forEach(function (t) { traitPool[t.name] = 1; });
    const compTraits = {};
    ((best && best.traits) || []).forEach(function (t) { compTraits[t.name] = 1; });
    augList.forEach(function (n) {
      const a = augmentsByName[n];
      const d = (a && a.desc) || '';
      const found = d.match(/【(.+?)】/g) || [];
      const seenT = {};
      found.forEach(function (raw) {
        const t = raw.replace(/【|】/g, '');
        if (seenT[t]) return;
        seenT[t] = 1;
        if (Object.keys(compTraits).length && traitPool[t] && !compTraits[t]) {
          augNotes.push('「' + n + '」强化的是【' + t + '】，和 ' + best.name + ' 不搭，别为它硬转型');
        }
      });
    });
  }

  return {
    d_or_level: dOrLevel,
    d_or_level_reason: reason,
    item_priority: itemPriority.slice(0, 4),
    tempo: tempoNotes.slice(0, 3),
    augments: augNotes.slice(0, 3),
    pivots: pivots,
  };
}

/* ---------------- 推荐入口 ---------------- */

function currentTraits(board) {
  const counts = traitCounts(names(board));
  const out = Object.keys(counts).map(function (name) {
    const th = ctx.traits[name] || [];
    return { name: name, count: counts[name], tier_index: traitTierIndex(counts[name], th) };
  });
  out.sort(function (a, b) {
    if (b.count !== a.count) return b.count - a.count;
    return a.name < b.name ? -1 : 1;
  });
  return out;
}

function recommend(board, topN) {
  const limit = topN || 3;
  const results = [];
  const rejected = [];

  season.comps.forEach(function (comp) {
    const s = scoreComp(board, comp);
    const v = verifyComp(board, comp, s);
    const item = {
      comp_id: comp.id,
      name: comp.name,
      score: s.score,
      tier: comp.tier,
      breakdown: s.breakdown,
      reasons: s.reasons,
      missing_units: s.missing_units,
      pivot_cost: s.pivot_cost,
      augment_hits: s.augment_hits || [],
      verification: v,
    };
    if (v.status === 'fail') {
      let detail = '未通过核验';
      v.checks.forEach(function (c) { if (c.status === 'error') detail = c.detail; });
      rejected.push({ comp_id: comp.id, name: comp.name, reason: detail });
      return;
    }
    item.score = Math.round(item.score * (v.status === 'pass' ? 1 : 0.75) * 10000) / 10000;
    results.push(item);
  });

  results.sort(function (a, b) {
    if (b.score !== a.score) return b.score - a.score;
    return a.comp_id < b.comp_id ? -1 : 1;   // 并列时按 id 排序，保证结果确定
  });
  const chosen = results.slice(0, limit);

  const enriched = chosen.map(function (m) {
    const c = compsById[m.comp_id] || {};
    const t = tierOf(c);
    return Object.assign({}, m, {
      core_units: c.core_units || [],
      items: c.items || {},
      traits: c.traits || [],
      board: c.board || [],
      tier_label: t.label,
      tier_cls: t.cls,
      grade: c.grade || '',
      rank: c.rank || null,
      trend: c.trend || 'keep',
      avg_placement: c.avg_placement,
      top4_rate: c.top4_rate,
      win_rate: c.win_rate,
      sample_size: c.sample_size,
    });
  });
  const adviceOut = buildAdvice(board, enriched);

  const notes = [];
  if (rejected.length) notes.push(rejected.length + ' 套阵容因未通过确定性核验被过滤');
  if (!chosen.length) notes.push('当前局面与榜单阵容差距过大，建议先确定可用的主 C 再决策');

  rejected.sort(function (a, b) { return a.comp_id < b.comp_id ? -1 : 1; });  // 只展示前 5 条，按 id 定序
  return {
    current_traits: currentTraits(board),
    matches: enriched,
    advice: adviceOut,
    notes: notes,
    rejected: rejected.slice(0, 5),
  };
}

/* ---------------- 摆位（与前端 layoutBoard 同规则） ---------------- */

const ROLE_FRONT = { Tank: 1 };

function unitRole(u) {
  const info = unitsByName[u.name];
  return (info && info.role) || '';
}

function unitScore(u) {
  const info = unitsByName[u.name] || {};
  return (u.items ? u.items.length : 0) * 10 + (u.star || 2) * 2 + (6 - (info.cost || 1));
}

function orderForBoard(units) {
  const tanks = units.filter(function (u) { return ROLE_FRONT[unitRole(u)]; });
  const carries = units.filter(function (u) { return !ROLE_FRONT[unitRole(u)]; })
    .sort(function (a, b) { return unitScore(b) - unitScore(a); });
  return tanks.concat(carries);
}

function layoutBoard(units) {
  const n = units.length;
  if (!n) return [];
  const tanks = units.filter(function (u) { return ROLE_FRONT[unitRole(u)]; });
  const carries = units.filter(function (u) { return !ROLE_FRONT[unitRole(u)]; })
    .sort(function (a, b) { return unitScore(b) - unitScore(a); });
  const tankRows = tanks.length ? 1 : 0;
  const carryRows = Math.max(1, Math.ceil(carries.length / 3));
  const rowCount = Math.min(HEX_ROWS, tankRows + carryRows);
  const byRow = [];
  for (let i = 0; i < rowCount; i += 1) byRow.push([]);
  tanks.forEach(function (u) { byRow[0].push(u); });

  const fill = [];
  for (let r = rowCount - 1; r >= tankRows; r -= 1) fill.push(r);
  if (!fill.length) fill.push(0);
  const per = Math.max(1, Math.ceil(carries.length / fill.length));
  let pick = 0;
  carries.forEach(function (u) {
    while (pick < fill.length - 1 && byRow[fill[pick]].length >= per) pick += 1;
    byRow[fill[pick]].push(u);
  });

  const best = carries[0];
  if (best) {
    for (let r = 0; r < byRow.length; r += 1) {
      const arr = byRow[r];
      if (arr.indexOf(best) >= 0 && arr.length >= 3) {
        arr.splice(arr.indexOf(best), 1);
        arr.splice(Math.floor(arr.length / 2), 0, best);
        break;
      }
    }
  }

  const seats = [];
  byRow.forEach(function (arr, r) {
    const cnt = Math.min(arr.length, HEX_COLS);
    const start = Math.floor((HEX_COLS - cnt) / 2);
    arr.slice(0, cnt).forEach(function (u, j) {
      seats.push({ idx: r * HEX_COLS + start + j, unit: u });
    });
  });
  return seats;
}

function pickOnBoard(units, cap) {
  const tanks = units.filter(function (u) { return ROLE_FRONT[unitRole(u)]; });
  const carries = units.filter(function (u) { return !ROLE_FRONT[unitRole(u)]; })
    .sort(function (a, b) { return unitScore(b) - unitScore(a); });
  let tankCap = Math.max(1, Math.min(tanks.length, Math.floor(cap / 2)));
  const keepCarries = carries.slice(0, Math.max(0, cap - tankCap));
  tankCap = Math.min(tanks.length, Math.max(tankCap, cap - keepCarries.length));
  const keepTanks = tanks.slice(0, Math.min(tankCap, cap));
  const keep = keepTanks.concat(keepCarries);
  const spill = units.filter(function (u) { return keep.indexOf(u) < 0; });
  return { keep: keep, spill: spill };
}

/* ---------------- 面板辅助 ---------------- */

function traitStats(board) {
  const counts = traitCounts(names(board));
  return Object.keys(counts).map(function (name) {
    const meta = traitsByName[name] || {};
    const thresholds = meta.thresholds || [];
    return {
      name: name,
      count: counts[name],
      thresholds: thresholds,
      tierIndex: traitTierIndex(counts[name], thresholds),
      icon: meta.icon || '',
      levels: meta.levels || {},
      intro: meta.desc || '',
      next: nextThreshold(counts[name], thresholds),
    };
  }).sort(function (a, b) {
    const aActive = a.tierIndex === null ? 1 : 0;
    const bActive = b.tierIndex === null ? 1 : 0;
    if (aActive !== bActive) return aActive - bActive;
    if (b.count !== a.count) return b.count - a.count;
    return a.name < b.name ? -1 : 1;
  });
}

function craftableList(owned) {
  const pool = components(owned || []);
  const out = [];
  season.items.forEach(function (it) {
    if (it.type !== 'completed') return;
    const recipe = it.composition || [];
    if (recipe.length !== 2) return;
    const a = recipe[0];
    const b = recipe[1];
    if (!pool[a] || !pool[b]) return;
    if (a === b && pool[a] < 2) return;
    out.push(it.name);
    pool[a] -= 1;
    pool[b] -= 1;
  });
  return out;
}

function recipeFor(a, b) {
  if (!a || !b) return null;
  for (let i = 0; i < season.items.length; i += 1) {
    const it = season.items[i];
    if (it.type !== 'completed') continue;
    const r = it.composition || [];
    if (r.length !== 2) continue;
    if ((r[0] === a && r[1] === b) || (r[0] === b && r[1] === a)) return it.name;
  }
  return null;
}

function unitPool(filters) {
  const f = filters || {};
  return season.units.filter(function (u) {
    if (f.cost && u.cost !== f.cost) return false;
    if (f.trait && (u.traits || []).indexOf(f.trait) < 0) return false;
    if (f.q && u.name.indexOf(f.q) < 0) return false;
    return true;
  }).sort(function (a, b) {
    if (a.cost !== b.cost) return a.cost - b.cost;
    return a.name < b.name ? -1 : 1;
  });
}

/** 某个弈子在榜单阵容里的推荐出装（去重保序），用于棋子面板的「推荐出装」一键装。 */
function recommendedItems(unitName) {
  const out = [];
  const seen = {};
  season.comps.forEach(function (c) {
    const list = ((c.items || {})[unitName]) || [];
    list.forEach(function (n) {
      if (seen[n]) return;
      seen[n] = 1;
      const it = itemsByName[n] || {};
      out.push({ name: n, icon: it.icon || '', type: it.type || 'completed' });
    });
  });
  return out;
}

/** 评级展示：数据里带 tierRank/tierLabel（来自测评细分档位），缺失时按粗档 S/A/B/C 兜底。 */
const TIER_CLASS = { 0: 't0', 0.5: 't05', 1: 't1', 1.5: 't15', 2: 't2', 2.5: 't25', 3: 't3', 3.5: 't35', 4: 't4' };
const TIER_FALLBACK = { S: 0, 'S-': 0.5, 'A+': 1, A: 1, 'A-': 1.5, 'B+': 2, B: 2, 'B-': 2.5, 'C+': 3, C: 3, 'C-': 3.5, D: 4 };

function tierOf(comp) {
  let rank = comp && typeof comp.tierRank === 'number' ? comp.tierRank : undefined;
  if (rank === undefined) {
    const grade = comp && comp.grade ? comp.grade : (comp && comp.tier);
    rank = TIER_FALLBACK[grade];
  }
  if (rank === undefined) rank = 3;
  return {
    label: (comp && comp.tierLabel) || (rank === 0 ? 'T0' : 'T' + rank),
    cls: TIER_CLASS[rank] || 't3',
    rank: rank,
  };
}

function augmentFit(name, board) {
  const a = augmentsByName[name] || {};
  const text = name + ' ' + (a.desc || '');
  const stats = traitStats(board);
  const active = stats.filter(function (t) { return t.tierIndex !== null; });
  let score = 0;
  active.forEach(function (t) { if (text.indexOf(t.name) >= 0) score += 3; });
  stats.forEach(function (t) {
    if (t.tierIndex === null && text.indexOf(t.name) >= 0) score += 1;
  });
  (board.units || []).forEach(function (u) { if (u.name && text.indexOf(u.name) >= 0) score += 2; });
  return score;
}

/**
 * 用每日榜单数据覆盖引擎内的阵容与榜单元信息（供 rankSync 热更新调用）。
 * 采用「按 id 就地更新」而不是整体替换：云端的 ranking 字段覆盖到包内阵容上，
 * 包内已有的装备/变体等静态内容得以保留，避免热更新把出装弄丢。
 * 返回实际更新的阵容条数。
 */
function applyRankData(payload) {
  if (!payload || !Array.isArray(payload.comps)) return 0;
  const incoming = payload.comps;
  const byId = {};
  incoming.forEach(function (c) { if (c && c.id) byId[c.id] = c; });

  // 旧榜单里已下架的阵容：从数据里移除，避免推荐到过时的阵容
  const next = [];
  season.comps.forEach(function (c) {
    const fresh = byId[c.id];
    if (!fresh) return;
    // 只覆盖榜单相关字段，静态内容（core_units.items / items / variants）保留包内版本，
    // 但若云端带了更完整的装备也一并吸收。
    const merged = Object.assign({}, c, {
      rank: fresh.rank,
      prevRank: fresh.prevRank,
      rankDelta: fresh.rankDelta,
      avgDelta: fresh.avgDelta,
      trend: fresh.trend,
      grade: fresh.grade || c.grade,
      tier: fresh.tier || c.tier,
      avg_placement: fresh.avgPlacement !== undefined ? fresh.avgPlacement
        : (fresh.avg_placement !== undefined ? fresh.avg_placement : c.avg_placement),
      top4_rate: fresh.top4Rate !== undefined ? fresh.top4Rate
        : (fresh.top4_rate !== undefined ? fresh.top4_rate : c.top4_rate),
      win_rate: fresh.winRate !== undefined ? fresh.winRate
        : (fresh.win_rate !== undefined ? fresh.win_rate : c.win_rate),
      sample_size: fresh.sampleSize !== undefined ? fresh.sampleSize
        : (fresh.sample_size !== undefined ? fresh.sample_size : c.sample_size),
    });
    // 云端 brief 只带核心/棋盘名字，若包内缺装备而云端给了，则补上
    if (!c.core_units || !c.core_units.some(function (u) { return (u.items || []).length; })) {
      if (Array.isArray(fresh.core)) {
        merged.core_units = fresh.core.map(function (n) {
          const old = (c.core_units || []).filter(function (u) { return u.name === n; })[0];
          return Object.assign({ name: n, star: 2, items: [] }, old || {});
        });
      }
    }
    next.push(merged);
  });

  // 云端有而包内没有的新阵容：直接收下（字段尽量补全）
  const existingIds = {};
  season.comps.forEach(function (c) { existingIds[c.id] = true; });
  incoming.forEach(function (fresh) {
    if (!fresh || !fresh.id || existingIds[fresh.id]) return;
    next.push(Object.assign({}, fresh, {
      core_units: (fresh.core || []).map(function (n) { return { name: n, star: 2, items: [] }; }),
      board: (fresh.board || []).map(function (n) { return { name: n, star: 2, items: [] }; }),
      items: {}, traits: [], variants: [],
    }));
  });

  // 保留 tierRank/tierLabel 的确定性派生，保证 tierOf 仍可用
  next.forEach(function (c) {
    if (typeof c.tierRank !== 'number') {
      c.tierRank = TIER_FALLBACK[c.grade || c.tier] !== undefined
        ? TIER_FALLBACK[c.grade || c.tier] : 3;
    }
    if (!c.tierLabel) c.tierLabel = 'T' + c.tierRank;
  });

  season.comps = next;
  // 重建 id 索引（const 对象，属性可变）
  Object.keys(compsById).forEach(function (k) { delete compsById[k]; });
  next.forEach(function (c) { compsById[c.id] = c; });

  const meta = payload.meta || {};
  if (meta.fetchedAt) season.meta.rankUpdatedAt = meta.fetchedAt;
  if (meta.date || meta.rankDate) season.meta.rankDate = meta.date || meta.rankDate;
  if (meta.diff) season.meta.rankDiff = meta.diff;
  return next.length;
}

function tierlist(limit) {
  const list = season.comps.slice();
  list.sort(function (a, b) { return (a.rank || 99) - (b.rank || 99); });
  const meta = season.meta || {};
  return {
    updatedAt: meta.rankUpdatedAt || '',
    date: meta.rankDate || '',
    diff: meta.rankDiff || {},
    comps: limit ? list.slice(0, limit) : list,
  };
}

function trendOf(comp) {
  const t = (comp && comp.trend) || 'keep';
  return {
    up: { arrow: '↑', cls: 'up', text: '上升' },
    down: { arrow: '↓', cls: 'down', text: '下降' },
    new: { arrow: '★', cls: 'new', text: '新上榜' },
  }[t] || { arrow: '', cls: '', text: '持平' };
}

module.exports = {
  season: season,
  applyRankData: applyRankData,
  tierlist: tierlist,
  trendOf: trendOf,
  unitsByName: unitsByName,
  traitsByName: traitsByName,
  itemsByName: itemsByName,
  augmentsByName: augmentsByName,
  compsById: compsById,
  ctx: ctx,
  POP_CAP: POP_CAP,
  MAX_ITEMS_PER_UNIT: MAX_ITEMS_PER_UNIT,
  MAX_STAR: MAX_STAR,
  HEX_ROWS: HEX_ROWS,
  HEX_COLS: HEX_COLS,
  HEX_COUNT: HEX_COUNT,
  BENCH_SIZE: BENCH_SIZE,
  TEMPO_TABLE: TEMPO_TABLE,
  popCap: popCap,
  traitCounts: traitCounts,
  traitTierIndex: traitTierIndex,
  nextThreshold: nextThreshold,
  components: components,
  canBuild: canBuild,
  auditItems: auditItems,
  unitPrice: unitPrice,
  rollCost: rollCost,
  tempoForStage: tempoForStage,
  scoreComp: scoreComp,
  verifyComp: verifyComp,
  buildAdvice: buildAdvice,
  recommend: recommend,
  currentTraits: currentTraits,
  orderForBoard: orderForBoard,
  layoutBoard: layoutBoard,
  pickOnBoard: pickOnBoard,
  unitRole: unitRole,
  unitScore: unitScore,
  traitStats: traitStats,
  craftableList: craftableList,
  recipeFor: recipeFor,
  unitPool: unitPool,
  recommendedItems: recommendedItems,
  tierOf: tierOf,
  augmentFit: augmentFit,
};
