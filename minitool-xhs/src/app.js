(function () {
  'use strict';

  var season = window.SEASON;
  var Engine = window.Engine;
  var COLS = 7;
  var ROWS = 4;
  var COUNT = COLS * ROWS;
  var STORE_KEY = 'jcc-minitool-v1';
  var MAX_ITEMS = 3;
  var STAR_DEFAULT = 1;   // 上阵默认 1 星，星级在棋子面板里手动调

  var unitsByName = {};
  var itemsByName = {};
  var augmentsByName = {};
  season.units.forEach(function (u) { unitsByName[u.name] = u; });
  season.items.forEach(function (i) { itemsByName[i.name] = i; });
  season.augments.forEach(function (a) { augmentsByName[a.name] = a; });
  var PARTS = season.items.filter(function (i) { return i.type === 'component'; }).map(function (i) { return i.name; });

  var state = {
    level: 7,
    gold: 20,
    stage: '4-1',
    board: new Array(COUNT).fill(null),
    parts: {},
    owned: [],
    augments: [null, null, null],
    tab: 'units',
    sel: null,
    itemSel: null,
    costFilter: 0,
    poolQuery: '',
    itemQuery: '',
    augCat: 'all',
    augTier: 'all',
    augSlot: 0
  };

  var $ = function (id) { return document.getElementById(id); };
  var el = {
    board: $('hex-board'),
    pop: $('pop-count'),
    peek: $('trait-peek'),
    unitBar: $('unit-bar'),
    drawer: $('drawer'),
    drawerTitle: $('drawer-title'),
    drawerHint: $('drawer-hint'),
    drawerBody: $('drawer-body'),
    sheet: $('sheet'),
    sheetBody: $('sheet-body'),
    sheetHint: $('sheet-hint'),
    modal: $('modal'),
    modalTitle: $('modal-title'),
    modalFilters: $('modal-filters'),
    modalBody: $('modal-body'),
    ghost: $('ghost'),
    toast: $('toast'),
    trash: $('trash'),
    undoBar: $('undo-bar'),
    undoText: $('undo-text'),
    undoBtn: $('undo-btn'),
    clearBtn: $('clear-btn'),
    level: $('f-level'),
    gold: $('f-gold'),
    stage: $('f-stage')
  };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  /** 埋点统一出口：SDK 缺失或异常都不影响主流程 */
  function track(name, props) {
    try { if (window.Track) window.Track.track(name, props); } catch (e) {}
  }

  function unitIcon(name) { var u = unitsByName[name]; return u ? u.icon : ''; }
  function itemIcon(name) { var i = itemsByName[name]; return i ? i.icon : ''; }

  var toastTimer = null;
  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.hidden = true; }, 1600);
  }

  /* ---------------- 存储 ---------------- */

  function save() {
    try {
      var slim = {
        level: state.level, gold: state.gold, stage: state.stage,
        board: state.board, parts: state.parts, owned: state.owned, augments: state.augments
      };
      localStorage.setItem(STORE_KEY, JSON.stringify(slim));
    } catch (e) { /* 本地存储不可用时静默降级 */ }
  }
  function load() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return;
      var d = JSON.parse(raw);
      if (typeof d.level === 'number') state.level = d.level;
      if (typeof d.gold === 'number') state.gold = d.gold;
      if (typeof d.stage === 'string') state.stage = d.stage;
      if (Array.isArray(d.board) && d.board.length === COUNT) {
        state.board = d.board.map(function (u) {
          if (!u || !unitsByName[u.name]) return null;
          return { name: u.name, star: u.star || STAR_DEFAULT, items: (u.items || []).filter(function (n) { return !!itemsByName[n]; }).slice(0, MAX_ITEMS) };
        });
      }
      if (d.parts && typeof d.parts === 'object') state.parts = d.parts;
      if (Array.isArray(d.owned)) state.owned = d.owned.filter(function (n) { return !!itemsByName[n]; });
      if (Array.isArray(d.augments)) {
        state.augments = [0, 1, 2].map(function (i) {
          var n = d.augments[i];
          return n && augmentsByName[n] ? n : null;
        });
      }
    } catch (e) { /* 数据损坏时忽略，从空白盘开始 */ }
  }

  /* ---------------- 棋盘数据 ---------------- */

  function placedUnits() {
    var out = [];
    state.board.forEach(function (u) {
      if (u) out.push({ name: u.name, star: u.star || STAR_DEFAULT, items: (u.items || []).slice() });
    });
    return out;
  }
  function boardPayload() {
    return {
      units: placedUnits(),
      level: state.level,
      gold: state.gold,
      stage: state.stage,
      augments: state.augments.filter(function (x) { return !!x; })
    };
  }
  function firstEmpty() {
    for (var i = 0; i < COUNT; i += 1) if (!state.board[i]) return i;
    return -1;
  }
  function partPool() {
    var out = [];
    Object.keys(state.parts).forEach(function (n) {
      for (var k = 0; k < state.parts[n]; k += 1) out.push(n);
    });
    return out;
  }
  function partCount() {
    var t = 0;
    Object.keys(state.parts).forEach(function (n) { t += state.parts[n]; });
    return t;
  }

  /* ---------------- 棋盘渲染 ---------------- */

  function renderBoard() {
    // 用绝对定位按像素排：格子宽 = 容器宽 / 7.5，格高 = 格宽 × 104/90，
    // 行距 = 0.75 × 格高，奇数排右移半格 —— 与微信小程序的棋盘同构。
    var W = el.board.clientWidth || 340;
    var stepX = W / 7.5;
    var gap = Math.max(1, Math.round(stepX * 0.035));
    var w = stepX - gap;
    var h = w * (104 / 90);
    var stepY = h * 0.75;
    var offX = (stepX - w) / 2;

    var html = '';
    for (var r = 0; r < ROWS; r += 1) {
      for (var c = 0; c < COLS; c += 1) {
        var i = r * COLS + c;
        var u = state.board[i];
        var left = offX + c * stepX + (r % 2 ? stepX / 2 : 0);
        var top = r * stepY;
        var cls = 'hex ' + (u ? 'filled' : 'empty') + (state.sel === i ? ' sel' : '');
        html += '<div class="' + cls + '" data-i="' + i + '" style="left:' + left.toFixed(2) + 'px;top:' + top.toFixed(2) + 'px;width:' + w.toFixed(2) + 'px;height:' + h.toFixed(2) + 'px">';
        html += '<span class="hex-bg"></span><span class="hex-fill"></span>';
        if (u) {
          var info = unitsByName[u.name] || {};
          if (u.items && u.items.length) {
            html += '<span class="hex-items">';
            u.items.slice(0, MAX_ITEMS).forEach(function (n) {
              html += '<i><img src="' + esc(itemIcon(n)) + '" alt=""></i>';
            });
            html += '</span>';
          }
          html += '<span class="hex-face c' + (info.cost || 1) + '" style="width:' + Math.round(w * 0.72) + 'px;height:' + Math.round(h * 0.56) + 'px">' +
            '<em>' + esc(String(u.name).slice(0, 1)) + '</em>' +
            '<img src="' + esc(info.icon || '') + '" alt=""></span>';
          html += '<span class="hex-dots">';
          for (var st = 0; st < Math.min(3, Math.max(1, u.star || STAR_DEFAULT)); st += 1) {
            html += '<i class="hex-dot"></i>';
          }
          html += '</span>';
        }
        html += '</div>';
      }
    }
    el.board.innerHTML = html;
    el.board.style.height = (3 * stepY + h).toFixed(0) + 'px';
  }

  function renderPop() {
    var n = placedUnits().length;
    var cap = Engine.popCap(state.level || 7);
    el.pop.textContent = '场上 ' + n + ' / ' + cap;
    el.pop.style.color = n > cap ? 'var(--err)' : 'var(--gold)';
    el.pop.style.borderColor = n > cap ? '#6b2b2b' : '#4a3a1f';
    var traits = Engine.traitStats(boardPayload()).filter(function (t) { return t.tierIndex !== null; });
    el.peek.textContent = traits.length
      ? traits.slice(0, 3).map(function (t) { return t.name + ' ' + t.count; }).join(' · ')
      : '把弈子放上棋盘，羁绊自动计算';
  }

  /* ---------------- 棋子操作条 ---------------- */

  function renderUnitBar() {
    if (state.sel === null || !state.board[state.sel]) {
      el.unitBar.hidden = true;
      state.sel = null;
      return;
    }
    var u = state.board[state.sel];
    var info = unitsByName[u.name] || {};
    el.unitBar.hidden = false;
    $('ub-icon').src = info.icon || '';
    $('ub-name').textContent = u.name + ' · ' + (info.cost || 1) + ' 费';
    $('ub-traits').textContent = (info.traits || []).join(' / ');

    var sb = '';
    [1, 2, 3].forEach(function (s) {
      sb += '<button type="button" class="' + ((u.star || STAR_DEFAULT) === s ? 'on' : '') + '" data-star="' + s + '">' + new Array(s + 1).join('★') + '</button>';
    });
    $('ub-stars').innerHTML = sb;

    var sl = '';
    for (var i = 0; i < MAX_ITEMS; i += 1) {
      var n = (u.items || [])[i];
      if (n) {
        sl += '<span class="slot filled" data-unequip="' + i + '"><img src="' + esc(itemIcon(n)) + '" alt="' + esc(n) + '"></span>';
      } else {
        sl += '<span class="slot">空</span>';
      }
    }
    $('ub-items').innerHTML = sl;

    // 推荐出装：榜单里这套棋子的出装，点一下就直接装到它身上
    var rec = [];
    try { rec = Engine.recommendedItems(u.name) || []; } catch (e) { rec = []; }
    var recRow = $('ub-rec-row');
    if (rec.length) {
      recRow.hidden = false;
      $('ub-rec').innerHTML = rec.slice(0, 6).map(function (it) {
        var on = (u.items || []).indexOf(it.name) >= 0;
        return '<button type="button" class="rec-chip' + (on ? ' on' : '') + '" data-rec="' + esc(it.name) + '">' +
          '<img src="' + esc(it.icon || itemIcon(it.name)) + '" alt=""><b>' + esc(it.name) + (on ? ' ✓' : '') + '</b></button>';
      }).join('');
    } else {
      recRow.hidden = true;
    }
  }

  /* ---------------- 抽屉：英雄池 ---------------- */

  function renderUnitsPane() {
    el.drawerTitle.textContent = '英雄池';
    el.drawerHint.textContent = '点一下上阵，或拖到棋盘';
    var costs = [0, 1, 2, 3, 4, 5, 7];
    var html = '<div class="filters">';
    costs.forEach(function (c) {
      html += '<button type="button" class="chip ' + (state.costFilter === c ? 'on' : '') + '" data-cost="' + c + '">' + (c ? c + ' 费' : '全部') + '</button>';
    });
    html += '</div>';
    html += '<input id="pool-q" class="search" type="search" placeholder="搜索弈子 / 羁绊" value="' + esc(state.poolQuery) + '">';

    var q = state.poolQuery.trim();
    var list = season.units.filter(function (u) {
      if (state.costFilter && u.cost !== state.costFilter) return false;
      if (!q) return true;
      if (u.name.indexOf(q) >= 0) return true;
      return (u.traits || []).some(function (t) { return t.indexOf(q) >= 0; });
    }).sort(function (a, b) {
      if (a.cost !== b.cost) return a.cost - b.cost;
      return a.name < b.name ? -1 : 1;
    });

    html += '<div class="pool">';
    list.forEach(function (u) {
      html += '<div class="pool-item c' + u.cost + '" data-unit="' + esc(u.name) + '">' +
        '<img src="' + esc(u.icon) + '" alt="' + esc(u.name) + '"><b>' + esc(u.name) + '</b></div>';
    });
    html += '</div>';
    if (!list.length) html += '<div class="empty-tip">没有匹配的弈子</div>';
    el.drawerBody.innerHTML = html;
  }

  /* ---------------- 抽屉：装备 ---------------- */

  function renderItemsPane() {
    el.drawerTitle.textContent = '装备';
    el.drawerHint.textContent = '散件两件合成，成装点一下选中再点棋子';
    var html = '';

    // ① 推荐出装：只在选中了棋子时出现，点一下直接装
    var selUnit = state.sel === null ? null : state.board[state.sel];
    html += '<div class="sec-title">推荐出装<span>（榜单里这套的出装，点一下直接装）</span></div>';
    if (selUnit) {
      var rec = [];
      try { rec = Engine.recommendedItems(selUnit.name) || []; } catch (e) { rec = []; }
      if (rec.length) {
        html += '<div class="grid-chips">';
        rec.forEach(function (it) {
          var on = (selUnit.items || []).indexOf(it.name) >= 0;
          html += '<button type="button" class="ico-chip' + (on ? ' on' : '') + '" data-rec="' + esc(it.name) + '">' +
            '<img src="' + esc(it.icon || itemIcon(it.name)) + '" alt="">' + esc(it.name) + (on ? ' <em>✓</em>' : '') + '</button>';
        });
        html += '</div>';
      } else {
        html += '<span class="hint">榜单里还没有「' + esc(selUnit.name) + '」的出装，用下面的全部成装</span>';
      }
    } else {
      html += '<span class="hint">先在棋盘上点一个棋子，这里会显示它的推荐出装</span>';
    }

    // ② 全部成装（54 件），搜索 + 直接选中装上
    html += '<div class="sec-title">全部成装<span>（' + season.items.filter(function (i) { return i.type === 'completed'; }).length + '）</span></div>';
    html += '<input id="item-q" class="search" type="search" placeholder="搜成装名，如 无尽 / 狂徒" value="' + esc(state.itemQuery) + '">';
    var q = state.itemQuery.trim();
    var completed = season.items.filter(function (i) {
      return i.type === 'completed' && (!q || i.name.indexOf(q) >= 0);
    });
    html += '<div class="item-grid">';
    completed.forEach(function (it) {
      var on = state.itemSel === it.name;
      html += '<div class="item-tile' + (on ? ' on' : '') + '" data-completed="' + esc(it.name) + '">' +
        '<span class="item-tile-ic"><em>' + esc(it.name.slice(0, 1)) + '</em><img src="' + esc(it.icon || '') + '" alt=""></span>' +
        '<b>' + esc(it.name) + '</b>' +
        '<span class="recipe">' + esc((it.composition || []).join('+')) + '</span>' +
        '</div>';
    });
    html += '</div>';
    if (!completed.length) html += '<div class="empty-tip">没有匹配的成装</div>';

    // ③ 散件能合成
    var craft = Engine.craftableList(partPool());
    html += '<div class="sec-title">散件能合成<span>（点一下合成到手里）</span></div><div class="grid-chips">';
    if (!craft.length) html += '<span class="hint">先加两件散件</span>';
    craft.slice(0, 24).forEach(function (n) {
      html += '<button type="button" class="ico-chip" data-craft="' + esc(n) + '"><img src="' + esc(itemIcon(n)) + '" alt="">' + esc(n) + '</button>';
    });
    html += '</div>';

    // ④ 手里散件
    html += '<div class="sec-title">手里的散件<span>（' + partCount() + '）</span></div><div class="grid-chips">';
    PARTS.forEach(function (n) {
      var c = state.parts[n] || 0;
      html += '<button type="button" class="ico-chip' + (c ? ' on' : '') + '" data-part="' + esc(n) + '">' +
        '<img src="' + esc(itemIcon(n)) + '" alt="">' + esc(n) + (c ? ' <em>×' + c + '</em>' : '') + '</button>';
    });
    html += '</div>';
    if (partCount()) html += '<div style="margin-top:6px"><button type="button" class="ghost sm" id="parts-clear">清空散件</button></div>';

    // ⑤ 手里的成装
    html += '<div class="sec-title">手里的成装<span>（' + state.owned.length + '）</span></div>';
    if (state.owned.length) {
      html += '<div class="grid-chips">';
      state.owned.forEach(function (n, idx) {
        html += '<button type="button" class="ico-chip' + (state.itemSel === n ? ' on' : '') + '" data-owned="' + idx + '">' +
          '<img src="' + esc(itemIcon(n)) + '" alt="">' + esc(n) + '</button>';
      });
      html += '</div>';
    } else {
      html += '<span class="hint">还没有成装，合一件或者直接从下面全部成装里挑</span>';
    }

    if (state.itemSel) {
      html += '<div class="sec-title">已选：' + esc(state.itemSel) + '<span>（点棋盘上的棋子装上）</span></div>';
    }
    el.drawerBody.innerHTML = html;
  }

  /* ---------------- 抽屉：海克斯 ---------------- */

  function renderAugPane() {
    el.drawerTitle.textContent = '海克斯';
    el.drawerHint.textContent = '点槽位挑一个';
    var html = '<div class="aug-slots">';
    state.augments.forEach(function (n, i) {
      var a = n ? augmentsByName[n] : null;
      html += '<button type="button" class="aug-slot' + (a ? ' filled' : '') + '" data-augslot="' + i + '">' +
        (a
          ? '<b>' + esc(a.name) + '</b><i>' + esc(tierLabel(a.tier)) + ' · ' + esc(catLabel(a.category)) + '</i>'
          : '<b>空槽位</b><i>点我选</i>') +
        '</button>';
    });
    html += '</div>';
    html += '<div class="sec-title">已选海克斯会影响推荐里的契合度评分</div>';
    el.drawerBody.innerHTML = html;
  }

  function tierLabel(t) {
    if (t === 'silver') return '银色';
    if (t === 'gold') return '金色';
    if (t === 'prismatic') return '棱彩';
    return t || '';
  }
  function catLabel(c) {
    if (c === 'combat') return '战力';
    if (c === 'econ') return '经济';
    if (c === 'item') return '装备';
    if (c === 'trait') return '羁绊';
    return '其他';
  }

  /* ---------------- 抽屉：羁绊 ---------------- */

  function renderTraitsPane() {
    el.drawerTitle.textContent = '羁绊';
    el.drawerHint.textContent = '点开看各档位效果';
    var list = Engine.traitStats(boardPayload());
    if (!list.length) {
      el.drawerBody.innerHTML = '<div class="empty-tip">棋盘上还没有弈子</div>';
      return;
    }
    var html = '<div class="trait-list">';
    list.forEach(function (t) {
      html += '<button type="button" class="trait-row' + (t.tierIndex !== null ? ' on' : '') + '" data-trait="' + esc(t.name) + '">' +
        '<span class="tdot"></span>' +
        '<span class="tname">' + esc(t.name) + '</span>' +
        '<span class="tcount">' + t.count + '</span>' +
        '<span class="tnext">' + (t.next ? '下一档 ' + t.next : '已满档') + '</span>' +
        '</button>';
    });
    html += '</div>';
    el.drawerBody.innerHTML = html;
  }

  function renderDrawer() {
    el.drawer.hidden = false;
    if (state.tab === 'units') renderUnitsPane();
    else if (state.tab === 'items') renderItemsPane();
    else if (state.tab === 'augments') renderAugPane();
    else if (state.tab === 'traits') renderTraitsPane();
  }

  /* ---------------- 每日榜单 ---------------- */

  function rankInfo() {
    try {
      var info = Engine.tierlist ? Engine.tierlist() : null;
      if (info && info.comps) return info;
    } catch (e) {}
    return { comps: [], date: '', updatedAt: '', diff: {} };
  }

  function renderRankLine() {
    var info = rankInfo();
    var d = $('rank-date');
    if (d) {
      var date = (info.date || '').slice(5).replace('-', '/');
      d.textContent = date ? ('榜单 ' + date + ' 更新') : '榜单';
    }
    var top = $('rank-top');
    if (top) top.textContent = info.comps.slice(0, 3).map(function (c) { return c.name; }).join(' · ');
    var diff = info.diff || {};
    var bits = [];
    if (diff.new) bits.push('新 ' + diff.new);
    if (diff.up) bits.push('↑' + diff.up);
    if (diff.down) bits.push('↓' + diff.down);
    var df = $('rank-diff');
    if (df) df.textContent = bits.join(' ');
  }

  function statText(c) {
    var bits = [];
    if (c.top4_rate !== null && c.top4_rate !== undefined) bits.push('前四 ' + Math.round(c.top4_rate * 100) + '%');
    if (c.avg_placement !== null && c.avg_placement !== undefined) bits.push('均名 ' + Number(c.avg_placement).toFixed(2));
    if (c.sample_size) bits.push((c.sample_size >= 10000 ? Math.round(c.sample_size / 10000) + '万' : c.sample_size) + ' 场');
    return bits.join(' · ');
  }

  function rankRow(c, idx) {
    var t = Engine.tierOf ? Engine.tierOf(c) : { label: c.tierLabel || '', cls: '' };
    var tr = Engine.trendOf ? Engine.trendOf(c) : { arrow: '', cls: '' };
    var stats = statText(c);
    return '<div class="rank-row">' +
      '<span class="rk-no">' + (c.rank || idx + 1) + '</span>' +
      '<div class="rk-main">' +
        '<div class="rk-title"><b>' + esc(c.name) + '</b>' +
        '<span class="tier ' + t.cls + '">' + esc(t.label) + '</span>' +
        (tr.arrow ? '<span class="trend ' + tr.cls + '">' + tr.arrow + '</span>' : '') +
        '</div>' +
        '<div class="rk-meta">' + esc(stats || '该体系暂无逐局统计') + '</div>' +
      '</div>' +
      '<button type="button" class="apply sm" data-apply="' + esc(c.id) + '">摆上</button>' +
    '</div>';
  }

  function rankBlock(limit) {
    var info = rankInfo();
    var rows = info.comps.slice(0, limit).map(rankRow).join('');
    if (!rows) return '';
    var stamp = (info.updatedAt || info.date || '').slice(0, 16);
    return '<div class="rank-block">' +
      '<div class="rank-block-head"><b>今日最强</b><span>' + esc(stamp) + ' 更新</span></div>' +
      rows + '</div>';
  }

  function openRankSheet() {
    var info = rankInfo();
    var diff = info.diff || {};
    var reasons = (diff.reasons || []).slice(0, 2);
    el.sheet.hidden = false;
    el.sheetHint.textContent = '每日榜单 · 按梯队与统计排序';
    el.sheetBody.innerHTML = rankBlock(8) +
      (reasons.length ? '<div class="hint" style="margin-top:8px">' + esc(reasons.join('；')) + '</div>' : '') +
      '<div class="hint" style="margin-top:6px">榜单每天刷新，推荐排序会跟着最新版本走</div>';
    el.sheetBody._matches = [];
    state.lastRank = info;
    track('rank_open', { count: (info.comps || []).length, date: info.date || '' });
  }

  /* ---------------- 推荐 ---------------- */

  function openRec() {
    var payload = boardPayload();
    track('recommend_click', { units: payload.units.length, level: payload.level,
                               augments: payload.augments.length });
    if (!payload.units.length) {
      openRankSheet();
      return;
    }
    var res;
    try {
      res = Engine.recommend(payload, 3);
    } catch (e) {
      toast('推荐计算出错，请检查棋盘');
      return;
    }
    el.sheet.hidden = false;
    el.sheetHint.textContent = '当前 ' + payload.units.length + ' 人 · ' + (res.current_traits || []).filter(function (t) { return t.tier_index !== null; }).length + ' 个激活羁绊';
    var html = rankBlock(3);
    if (!res.matches.length) {
      html += '<div class="empty-tip">当前局面和榜单阵容差距过大，先把主 C 定下来</div>';
    }
    res.matches.forEach(function (m, idx) {
      var pct = Math.round((m.score || 0) * 100);
      var v = m.verification || { checks: [] };
      var bd = m.breakdown || {};
      var bars = ['core_units', 'trait_fit', 'item_reuse', 'strength', 'level_fit'].map(function (k) {
        var v2 = Math.max(0, Math.min(1, bd[k] || 0));
        return '<span><u style="width:' + Math.round(v2 * 100) + '%"></u></span>';
      }).join('');
      var missing = (m.missing_units || []);
      html += '<div class="match' + (idx === 0 ? ' top' : '') + '">' +
        '<div class="match-head"><b>' + esc(m.name) + '</b>' +
        '<span class="tier ' + esc(m.tier_cls || '') + '">' + esc(m.tier_label || m.tier || '') + '</span>' +
        (Engine.trendOf && Engine.trendOf(m).arrow ? '<span class="trend ' + Engine.trendOf(m).cls + '">' + Engine.trendOf(m).arrow + '</span>' : '') +
        '<span class="score">' + pct + '%</span></div>' +
        '<div class="match-meta">' + (missing.length ? '缺核心：<b>' + esc(missing.join('、')) + '</b>' : '核心已齐') +
        ' · ' + (v.status === 'pass' ? '核验通过' : (v.status === 'warn' ? '核验有提醒' : '未通过')) +
        (statText(m) ? ' · ' + esc(statText(m)) : '') +
        (m.pivot_cost ? ' · 转型花费约 ' + m.pivot_cost : '') + '</div>' +
        '<div class="bars">' + bars + '</div>' +
        '<div class="match-reasons">' + (m.reasons || []).slice(0, 2).map(function (x) { return '<span>· ' + esc(x) + '</span>'; }).join('') + '</div>' +
        '<button type="button" class="apply" data-apply="' + esc(m.comp_id) + '">一键摆上棋盘</button>' +
        '</div>';
    });

    var adv = res.advice || {};
    var lines = [];
    if (adv.d_or_level) lines.push('<b>运营：</b>' + esc(adv.d_or_level) + '（' + esc(adv.d_or_level_reason || '') + '）');
    if (adv.tempo && adv.tempo.length) lines.push('<b>节奏：</b>' + esc(adv.tempo[0]));
    if (adv.item_priority && adv.item_priority.length) lines.push('<b>装备：</b>' + esc(adv.item_priority[0]));
    if (lines.length) html += '<div class="advice">' + lines.join('') + '</div>';
    if (res.notes && res.notes.length) html += '<div class="hint" style="margin-top:8px">' + esc(res.notes.join('；')) + '</div>';

    html += '<button type="button" class="share-btn" data-share="1">生成本局战绩卡</button>';
    el.sheetBody.innerHTML = html;
    el.sheetBody._matches = res.matches;
    state.lastRes = res;
  }

  function applyMatch(compId) {
    var matches = el.sheetBody._matches || [];
    var m = null;
    matches.forEach(function (x) { if (x.comp_id === compId) m = x; });
    // matches 里可能不带 board，回退到榜单原始阵容
    var comp = null;
    season.comps.forEach(function (c) { if (c.id === compId) comp = c; });
    if (!m && !comp) return;
    var srcBoard = (m && m.board && m.board.length) ? m.board : ((comp && comp.board) || []);
    var seats = Engine.layoutBoard(srcBoard.map(function (b) {
      return { name: b.name, star: b.star || STAR_DEFAULT, items: (b.items || []).slice() };
    }));
    state.board = new Array(COUNT).fill(null);
    seats.forEach(function (s) {
      if (s.idx >= 0 && s.idx < COUNT) state.board[s.idx] = { name: s.unit.name, star: s.unit.star || STAR_DEFAULT, items: (s.unit.items || []).slice() };
    });
    state.sel = null;
    el.sheet.hidden = true;
    renderBoard(); renderPop(); renderUnitBar(); renderDrawer(); save();
    var name = (m && m.name) || (comp && comp.name) || '这套阵容';
    track('apply_comp', { comp: name, tier: (m && m.tier) || (comp && comp.tier) || '', size: seats.length });
    toast('已摆上「' + name + '」');
  }

  /* ---------------- 战绩分享卡（Canvas 2D，纯本地绘制） ---------------- */

  var SHARE_W = 1080;      // 3:4 竖版，正好是小红书笔记首图的常用比例
  var SHARE_H = 1440;

  function hexPath(ctx, cx, cy, r) {
    ctx.beginPath();
    for (var i = 0; i < 6; i += 1) {
      var a = Math.PI / 180 * (60 * i - 30);   // 尖顶朝上的六边形
      var x = cx + r * Math.cos(a);
      var y = cy + r * Math.sin(a);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  function loadImage(src) {
    return new Promise(function (resolve) {
      if (!src) { resolve(null); return; }
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { resolve(null); };   // 单张图挂了不能拖垮整张卡
      img.src = src;
    });
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawShareCard(res) {
    var canvas = document.createElement('canvas');
    canvas.width = SHARE_W;
    canvas.height = SHARE_H;
    var ctx = canvas.getContext('2d');

    // 背景：深紫 → 墨黑，右上角一团金色光
    var bg = ctx.createLinearGradient(0, 0, SHARE_W, SHARE_H);
    bg.addColorStop(0, '#1b1033');
    bg.addColorStop(1, '#0d0a17');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, SHARE_W, SHARE_H);
    var glow = ctx.createRadialGradient(SHARE_W * 0.82, 120, 20, SHARE_W * 0.82, 120, 620);
    glow.addColorStop(0, 'rgba(240,192,64,0.34)');
    glow.addColorStop(1, 'rgba(240,192,64,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, SHARE_W, SHARE_H);

    // 顶部标题
    ctx.fillStyle = '#f0c040';
    ctx.font = 'bold 34px -apple-system, "PingFang SC", sans-serif';
    ctx.fillText('金铲铲阵容教练', 72, 104);
    ctx.fillStyle = '#e8e2f5';
    ctx.font = 'bold 64px -apple-system, "PingFang SC", sans-serif';
    ctx.fillText('本局阵容复盘', 72, 186);
    ctx.fillStyle = 'rgba(232,226,245,0.55)';
    ctx.font = '28px -apple-system, "PingFang SC", sans-serif';
    var seasonId = (season.meta && season.meta.season) || 'S19';
    ctx.fillText(seasonId + ' · ' + (state.level || 7) + ' 级 · 场上 ' + placedUnits().length + ' 人', 72, 232);

    // 棋盘：7 列 4 行错位六边形
    var r = 54;
    var dx = r * 1.5;
    var dy = r * Math.sqrt(3);
    var boardW = dx * (COLS - 1) + r * 2;
    var left = (SHARE_W - boardW) / 2;
    var top = 300;
    for (var row = 0; row < ROWS; row += 1) {
      for (var col = 0; col < COLS; col += 1) {
        var idx = row * COLS + col;
        var cx = left + r + col * dx + (row % 2 ? dx / 2 : 0);
        var cy = top + r + row * (dy * 0.86);
        hexPath(ctx, cx, cy, r - 3);
        ctx.fillStyle = 'rgba(255,255,255,0.045)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(240,192,64,0.16)';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }

    // 棋子图标（等所有图加载完再画，避免半成品）
    var slots = [];
    for (var i = 0; i < COUNT; i += 1) {
      var u = state.board[i];
      if (!u) continue;
      var rr = Math.floor(i / COLS);
      var cc = i % COLS;
      slots.push({
        img: unitIcon(u.name),
        cx: left + r + cc * dx + (rr % 2 ? dx / 2 : 0),
        cy: top + r + rr * (dy * 0.86),
        star: u.star || STAR_DEFAULT,
      });
    }

    return Promise.all(slots.map(function (sl) { return loadImage(sl.img); })).then(function (imgs) {
      imgs.forEach(function (img, k) {
        var sl = slots[k];
        ctx.save();
        hexPath(ctx, sl.cx, sl.cy, r - 6);
        ctx.clip();
        if (img) {
          var size = (r - 6) * 2;
          ctx.drawImage(img, sl.cx - size / 2, sl.cy - size / 2, size, size);
        } else {
          ctx.fillStyle = 'rgba(240,192,64,0.25)';
          ctx.fillRect(sl.cx - r, sl.cy - r, r * 2, r * 2);
        }
        ctx.restore();
        hexPath(ctx, sl.cx, sl.cy, r - 6);
        ctx.strokeStyle = 'rgba(240,192,64,0.55)';
        ctx.lineWidth = 3;
        ctx.stroke();
        // 星级：格子上沿的小圆点，和棋盘上的表示一致
        var n = Math.max(1, Math.min(3, sl.star || 1));
        for (var q = 0; q < n; q += 1) {
          ctx.beginPath();
          ctx.arc(sl.cx - (n - 1) * 6 + q * 12, sl.cy - r + 10, 4, 0, Math.PI * 2);
          ctx.fillStyle = '#f0c040';
          ctx.fill();
        }
      });

      // 激活羁绊
      var traits = Engine.traitStats(boardPayload()).filter(function (t) { return t.tierIndex !== null; });
      var ty = top + ROWS * (dy * 0.86) + 96;
      ctx.fillStyle = 'rgba(232,226,245,0.5)';
      ctx.font = 'bold 28px -apple-system, "PingFang SC", sans-serif';
      ctx.fillText('激活羁绊', 72, ty);
      var tx = 72;
      var tline = ty + 26;
      traits.slice(0, 6).forEach(function (t) {
        var label = t.name + ' ' + t.count;
        ctx.font = 'bold 26px -apple-system, "PingFang SC", sans-serif';
        var w = ctx.measureText(label).width + 40;
        if (tx + w > SHARE_W - 72) { tx = 72; tline += 62; }
        roundRect(ctx, tx, tline, w, 48, 24);
        ctx.fillStyle = 'rgba(240,192,64,0.16)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(240,192,64,0.45)';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = '#f2e6c8';
        ctx.fillText(label, tx + 20, tline + 33);
        tx += w + 16;
      });

      // 运营建议：把「推荐阵容 + 一句怎么打」放在一起，分享卡才有信息量
      var adv = res.advice || {};
      var adviceLines = [];
      if (adv.d_or_level) adviceLines.push(adv.d_or_level + '：' + (adv.d_or_level_reason || ''));
      if (adv.tempo && adv.tempo.length) adviceLines.push(adv.tempo[0]);
      if (adv.item_priority && adv.item_priority.length) adviceLines.push('装备优先：' + adv.item_priority[0]);
      if (adviceLines.length) {
        var ay = tline + 118;
        ctx.fillStyle = 'rgba(232,226,245,0.5)';
        ctx.font = 'bold 28px -apple-system, "PingFang SC", sans-serif';
        ctx.fillText('运营建议', 72, ay);
        ctx.font = '30px -apple-system, "PingFang SC", sans-serif';
        var ly = ay + 52;
        adviceLines.slice(0, 4).forEach(function (line) {
          // Canvas 没有自动换行：按宽度手动折行
          var buf = '';
          for (var ci = 0; ci < line.length; ci += 1) {
            var next = buf + line.charAt(ci);
            if (ctx.measureText(next).width > SHARE_W - 144) {
              ctx.fillStyle = '#d9d2ea';
              ctx.fillText(buf, 72, ly);
              ly += 44;
              buf = line.charAt(ci);
            } else { buf = next; }
          }
          if (buf) { ctx.fillStyle = '#d9d2ea'; ctx.fillText(buf, 72, ly); ly += 44; }
        });
      }

      // 推荐结论
      var best = (res.matches || [])[0];
      var cy2 = SHARE_H - 280;
      ctx.fillStyle = 'rgba(232,226,245,0.5)';
      ctx.font = 'bold 28px -apple-system, "PingFang SC", sans-serif';
      ctx.fillText('推荐阵容', 72, cy2);
      if (best) {
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 52px -apple-system, "PingFang SC", sans-serif';
        ctx.fillText(best.name, 72, cy2 + 62);
        ctx.fillStyle = '#f0c040';
        ctx.font = 'bold 40px -apple-system, "PingFang SC", sans-serif';
        ctx.fillText('匹配度 ' + Math.round((best.score || 0) * 100) + '%', 72, cy2 + 116);
      } else {
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 40px -apple-system, "PingFang SC", sans-serif';
        ctx.fillText('先把主 C 定下来，再点推荐', 72, cy2 + 62);
      }

      // 页脚
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(72, SHARE_H - 118);
      ctx.lineTo(SHARE_W - 72, SHARE_H - 118);
      ctx.stroke();
      ctx.fillStyle = 'rgba(232,226,245,0.45)';
      ctx.font = '24px -apple-system, "PingFang SC", sans-serif';
      ctx.fillText('本地确定性引擎 · 全程离线计算', 72, SHARE_H - 70);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#f0c040';
      ctx.fillText('小红书小工具 · 金铲铲阵容教练', SHARE_W - 72, SHARE_H - 70);
      ctx.textAlign = 'left';

      return canvas;
    });
  }

  function showShare(canvas) {
    var layer = document.getElementById('share-layer');
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'share-layer';
      layer.className = 'share-layer';
      layer.innerHTML = '<div class="share-mask" data-share-close></div>' +
        '<div class="share-panel"><img id="share-img" alt="本局战绩卡">' +
        '<div class="share-tip">截图保存，可直接发小红书笔记</div>' +
        '<button type="button" class="share-close" data-share-close>关闭</button></div>';
      document.body.appendChild(layer);
    }
    var url;
    try { url = canvas.toDataURL('image/png'); } catch (e) { toast('图片生成失败，请重试'); return; }
    document.getElementById('share-img').src = url;
    layer.hidden = false;
  }

  function openShare() {
    var res = state.lastRes || Engine.recommend(boardPayload(), 3);
    track('share_card', { units: placedUnits().length,
                          top: (res.matches && res.matches[0]) ? res.matches[0].name : '' });
    drawShareCard(res).then(showShare).catch(function () { toast('战绩卡生成失败'); });
  }

  /* ---------------- 弹层：海克斯 / 羁绊详情 ---------------- */

  function openAugPicker(slot) {
    state.augSlot = slot;
    el.modal.hidden = false;
    el.modalTitle.textContent = '选海克斯';
    renderAugFilters();
    renderAugList();
  }

  function renderAugFilters() {
    var cats = [['all', '全部'], ['combat', '战力'], ['econ', '经济'], ['item', '装备'], ['trait', '羁绊'], ['other', '其他']];
    var tiers = [['all', '全部品质'], ['silver', '银色'], ['gold', '金色'], ['prismatic', '棱彩']];
    var html = '<div class="filters">';
    cats.forEach(function (c) {
      html += '<button type="button" class="chip' + (state.augCat === c[0] ? ' on' : '') + '" data-augcat="' + c[0] + '">' + c[1] + '</button>';
    });
    html += '</div><div class="filters">';
    tiers.forEach(function (t) {
      html += '<button type="button" class="chip' + (state.augTier === t[0] ? ' on' : '') + '" data-augtier="' + t[0] + '">' + t[1] + '</button>';
    });
    html += '</div>';
    el.modalFilters.innerHTML = html;
  }

  function renderAugList() {
    var q = (el.modalBody.dataset.q || '').trim();
    var list = season.augments.filter(function (a) {
      if (state.augCat !== 'all' && a.category !== state.augCat) return false;
      if (state.augTier !== 'all' && a.tier !== state.augTier) return false;
      if (q && a.name.indexOf(q) < 0) return false;
      return true;
    });
    // 和微信版一致：按与当前阵容的契合度排序，契合的打个标
    var fit = {};
    try {
      list.forEach(function (a) { fit[a.name] = Engine.augmentFit ? Engine.augmentFit(a.name, boardPayload()) : 0; });
      list.sort(function (x, y) { return (fit[y.name] || 0) - (fit[x.name] || 0) || (x.name < y.name ? -1 : 1); });
    } catch (e) { fit = {}; }

    var html = '<input id="aug-q" class="search" type="search" placeholder="搜海克斯名" value="' + esc(q) + '"><div class="grid-chips">';
    list.slice(0, 60).forEach(function (a) {
      var f = fit[a.name] || 0;
      html += '<button type="button" class="ico-chip' + (state.augments[state.augSlot] === a.name ? ' on' : '') + '" data-augpick="' + esc(a.name) + '">' +
        (f >= 3 ? '<em class="fit">契合</em>' : '') +
        esc(a.name) + ' <em>' + tierLabel(a.tier) + '</em></button>';
    });
    html += '</div>';
    if (!list.length) html += '<div class="empty-tip">没有匹配的海克斯</div>';
    if (state.augments[state.augSlot]) {
      html += '<div style="margin-top:10px"><button type="button" class="ghost sm" id="aug-clear">清空这个槽位</button></div>';
    }
    el.modalBody.innerHTML = html;
  }

  function openTraitDetail(name) {
    var stats = Engine.traitStats(boardPayload());
    var t = null;
    stats.forEach(function (x) { if (x.name === name) t = x; });
    if (!t) return;
    el.modal.hidden = false;
    el.modalTitle.textContent = name + ' · 当前 ' + t.count + ' 人';
    el.modalFilters.innerHTML = '';
    var levels = t.levels || {};
    var keys = Object.keys(levels).map(Number).sort(function (a, b) { return a - b; });
    var html = '<div class="td-levels">';
    keys.forEach(function (k) {
      var hit = t.count >= k;
      html += '<div class="td-level' + (hit ? ' hit' : '') + '"><b>(' + k + ')</b>' + esc(levels[k]) + '</div>';
    });
    html += '</div>';
    if (!keys.length) html += '<div class="empty-tip">这个羁绊没有分档数据</div>';

    // 池里还能补谁：点了直接上阵，和微信版一致
    var onBoard = {};
    placedUnits().forEach(function (u) { onBoard[u.name] = 1; });
    var cands = season.units.filter(function (u) {
      return (u.traits || []).indexOf(name) >= 0 && !onBoard[u.name];
    });
    if (cands.length) {
      html += '<div class="sec-title">池里还能补（点一下上场）</div><div class="grid-chips">';
      cands.forEach(function (u) {
        html += '<button type="button" class="ico-chip c' + u.cost + '" data-cand="' + esc(u.name) + '">' +
          '<img src="' + esc(u.icon) + '" alt="">' + esc(u.name) + ' <em>' + (u.cost || 1) + '费</em></button>';
      });
      html += '</div>';
    }
    el.modalBody.innerHTML = html;
  }

  /* ---------------- 交互 ---------------- */

  function closeOverlays() {
    el.sheet.hidden = true;
    el.modal.hidden = true;
  }

  function setTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.tabbar .tab').forEach(function (b) {
      b.classList.toggle('on', b.dataset.tab === tab);
    });
    if (tab === 'units' || tab === 'items' || tab === 'augments' || tab === 'traits') {
      renderDrawer();
    }
  }

  function placeAt(idx, unit, fromIdx) {
    if (idx < 0 || idx >= COUNT) return;
    var target = state.board[idx] || null;
    if (fromIdx === null || fromIdx === undefined) {
      if (target) {
        var slot = firstEmpty();
        if (slot < 0) { toast('棋盘满了'); return; }
        state.board[slot] = target;
      }
    } else {
      state.board[fromIdx] = target;
    }
    state.board[idx] = unit;
    renderBoard(); renderPop(); renderUnitBar(); save();
  }

  function addFromPool(name) {
    var slot = firstEmpty();
    if (slot < 0) { toast('棋盘满了，先下阵一个'); return; }
    state.board[slot] = { name: name, star: STAR_DEFAULT, items: [] };
    var cap = Engine.popCap(state.level || 7);
    renderBoard(); renderPop(); renderUnitBar(); save();
    if (placedUnits().length > cap) toast('超过 ' + state.level + ' 级人口上限，先下阵');
  }

  function equip(index, itemName) {
    var u = state.board[index];
    if (!u) return;
    u.items = u.items || [];
    if (u.items.length >= MAX_ITEMS) { toast('这个棋子已经三件装备'); return; }
    u.items.push(itemName);
    var pos = state.owned.indexOf(itemName);
    if (pos >= 0) state.owned.splice(pos, 1);
    state.itemSel = null;
    renderUnitBar(); renderBoard(); renderDrawer(); save();
    track('equip_item', { unit: u.name, item: itemName });
    toast('装上 ' + itemName);
  }

  /* 撤销：清空 / 拖到垃圾桶删除都给 4 秒反悔窗口 */
  var undoSnap = null;
  var undoTimer = null;
  function snapshot() {
    undoSnap = {
      board: state.board.map(function (u) { return u ? { name: u.name, star: u.star, items: (u.items || []).slice() } : null; }),
      owned: state.owned.slice()
    };
  }
  function showUndo(text) {
    if (!el.undoBar) return;
    el.undoText.textContent = text + ' · 4 秒内可撤销';
    el.undoBar.hidden = false;
    el.clearBtn.hidden = true;
    if (undoTimer) clearTimeout(undoTimer);
    undoTimer = setTimeout(function () {
      undoSnap = null;
      undoTimer = null;
      el.undoBar.hidden = true;
      el.clearBtn.hidden = false;
    }, 4000);
  }
  function doUndo() {
    if (!undoSnap) return;
    state.board = undoSnap.board;
    state.owned = undoSnap.owned;
    undoSnap = null;
    if (undoTimer) clearTimeout(undoTimer);
    undoTimer = null;
    el.undoBar.hidden = true;
    el.clearBtn.hidden = false;
    state.sel = null;
    renderBoard(); renderPop(); renderUnitBar(); renderDrawer(); save();
    toast('已撤销');
  }

  function trashRect() {
    return el.trash ? el.trash.getBoundingClientRect() : null;
  }
  function overTrash(x, y) {
    var r = trashRect();
    if (!r || !r.width) return false;
    // 按圆判断而不是方框，减少误删相邻格子
    var cx = r.left + r.width / 2;
    var cy = r.top + r.height / 2;
    var rad = r.width / 2 + 4;
    var dx = x - cx;
    var dy = y - cy;
    return dx * dx + dy * dy <= rad * rad;
  }

  /* 指针拖拽：英雄池 → 棋盘，棋盘内换位，棋盘 → 垃圾桶删除 */
  var drag = null;
  document.addEventListener('pointerdown', function (e) {
    var poolItem = e.target.closest ? e.target.closest('.pool-item') : null;
    var hex = e.target.closest ? e.target.closest('.hex') : null;
    if (poolItem) {
      drag = { name: poolItem.dataset.unit, from: null, x: e.clientX, y: e.clientY, moved: false, id: e.pointerId };
      drag.icon = unitIcon(drag.name);
      return;
    }
    if (hex && state.board[Number(hex.dataset.i)]) {
      var idx = Number(hex.dataset.i);
      var u = state.board[idx];
      drag = { name: u.name, from: idx, x: e.clientX, y: e.clientY, moved: false, id: e.pointerId, icon: unitIcon(u.name) };
    }
  }, { passive: true });

  document.addEventListener('pointermove', function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    var dx = e.clientX - drag.x;
    var dy = e.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 7) return;
    drag.moved = true;
    if (el.ghost.hidden) {
      el.ghost.innerHTML = '<img src="' + esc(drag.icon) + '" alt="">';
      el.ghost.hidden = false;
    }
    el.ghost.style.left = e.clientX + 'px';
    el.ghost.style.top = e.clientY + 'px';
    document.querySelectorAll('.hex.drop').forEach(function (h) { h.classList.remove('drop'); });

    // 只有从棋盘上拖起来的棋子能丢垃圾桶
    var canTrash = drag.from !== null && drag.from !== undefined;
    var hot = canTrash && overTrash(e.clientX, e.clientY);
    if (el.trash) {
      el.trash.classList.toggle('show', !!canTrash);
      el.trash.classList.toggle('hot', !!hot);
      if (drag.moved) drag.overTrash = hot;
    }
    if (hot) return;
    var hit = document.elementFromPoint(e.clientX, e.clientY);
    var h = hit && hit.closest ? hit.closest('.hex') : null;
    if (h) h.classList.add('drop');
  }, { passive: true });

  document.addEventListener('pointerup', function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    var d = drag;
    drag = null;
    el.ghost.hidden = true;
    document.querySelectorAll('.hex.drop').forEach(function (h) { h.classList.remove('drop'); });
    if (el.trash) { el.trash.classList.remove('show'); el.trash.classList.remove('hot'); }
    if (d.moved) {
      if (d.from !== null && d.from !== undefined && overTrash(e.clientX, e.clientY)) {
        var gone = state.board[d.from];
        snapshot();
        state.board[d.from] = null;
        state.sel = null;
        renderBoard(); renderPop(); renderUnitBar(); renderDrawer(); save();
        showUndo('已删除 ' + (gone ? gone.name : '棋子'));
        track('remove_unit', { unit: gone ? gone.name : '' });
        return;
      }
      var hit = document.elementFromPoint(e.clientX, e.clientY);
      var h = hit && hit.closest ? hit.closest('.hex') : null;
      if (h) {
        var idx = Number(h.dataset.i);
        var src = d.from !== null && d.from !== undefined ? state.board[d.from] : null;
        placeAt(idx, { name: d.name, star: (src && src.star) || STAR_DEFAULT, items: (src && src.items) || [] }, d.from);
        state.sel = idx;
        renderBoard(); renderUnitBar();
      }
      return;
    }
    // 未拖动的点击
    if (d.from === null) {
      addFromPool(d.name);
      return;
    }
    if (state.itemSel) { equip(d.from, state.itemSel); return; }
    state.sel = state.sel === d.from ? null : d.from;
    renderBoard(); renderUnitBar();
  }, { passive: true });

  /* 点击委托 */
  document.addEventListener('click', function (e) {
    var t = e.target;
    var tab = t.closest('.tab');
    if (tab && tab.dataset.tab) { setTab(tab.dataset.tab); return; }
    if (t.closest('#rec-btn')) { openRec(); return; }
    if (t.closest('[data-rank-open]')) { openRankSheet(); return; }
    if (t.closest('[data-sheet-close]')) { el.sheet.hidden = true; return; }
    if (t.closest('[data-modal-close]')) { el.modal.hidden = true; return; }
    if (t.id === 'clear-btn') {
      snapshot();
      state.board = new Array(COUNT).fill(null);
      state.sel = null; state.itemSel = null;
      renderBoard(); renderPop(); renderUnitBar(); renderDrawer(); save();
      showUndo('棋盘已清空');
      return;
    }
    if (t.id === 'undo-btn') { doUndo(); return; }

    // 英雄池筛选
    var cost = t.closest('[data-cost]');
    if (cost) { state.costFilter = Number(cost.dataset.cost); renderUnitsPane(); return; }
    if (t.classList.contains('chip') && t.dataset.cost === undefined && t.closest('.filters')) {
      // 其它筛选（海克斯分类 / 品质）
      if (t.dataset.augcat) { state.augCat = t.dataset.augcat; renderAugFilters(); renderAugList(); return; }
      if (t.dataset.augtier) { state.augTier = t.dataset.augtier; renderAugFilters(); renderAugList(); return; }
    }
    var augslot = t.closest('[data-augslot]');
    if (augslot) { openAugPicker(Number(augslot.dataset.augslot)); return; }
    var augpick = t.closest('[data-augpick]');
    if (augpick) {
      state.augments[state.augSlot] = augpick.dataset.augpick;
      track('augment_pick', { name: augpick.dataset.augpick, slot: state.augSlot });
      el.modal.hidden = true;
      renderDrawer(); save();
      toast('已选 ' + augpick.dataset.augpick);
      return;
    }
    var augclear = t.closest('#aug-clear');
    if (augclear) {
      state.augments[state.augSlot] = null;
      el.modal.hidden = true;
      renderDrawer(); save();
      return;
    }
    var traitRow = t.closest('[data-trait]');
    if (traitRow) { openTraitDetail(traitRow.dataset.trait); return; }

    var part = t.closest('[data-part]');
    if (part) {
      var pn = part.dataset.part;
      state.parts[pn] = (state.parts[pn] || 0) + 1;
      renderItemsPane(); save();
      return;
    }
    if (t.id === 'parts-clear') { state.parts = {}; renderItemsPane(); save(); return; }

    var craft = t.closest('[data-craft]');
    if (craft) {
      var cn = craft.dataset.craft;
      var it = itemsByName[cn];
      if (it && it.composition) {
        it.composition.forEach(function (c) {
          if (state.parts[c]) state.parts[c] -= 1;
          if (state.parts[c] <= 0) delete state.parts[c];
        });
      }
      state.owned.push(cn);
      renderItemsPane(); save();
      toast('合成了 ' + cn);
      return;
    }
    var owned = t.closest('[data-owned]');
    if (owned) {
      var name = state.owned[Number(owned.dataset.owned)];
      state.itemSel = state.itemSel === name ? null : name;
      renderItemsPane();
      if (state.itemSel) toast('已选 ' + name + '，点棋子装上');
      return;
    }

    // 全部成装：点一下选中，再点棋子装上（不必先合成）
    var comp2 = t.closest('[data-completed]');
    if (comp2) {
      var cn2 = comp2.dataset.completed;
      state.itemSel = state.itemSel === cn2 ? null : cn2;
      renderItemsPane();
      if (state.itemSel) toast('已选 ' + cn2 + '，点棋盘上的棋子装上');
      return;
    }

    // 推荐出装：直接装到当前选中的棋子上
    var recChip = t.closest('[data-rec]');
    if (recChip && state.sel !== null) {
      equip(state.sel, recChip.dataset.rec);
      return;
    }

    // 羁绊详情里的候选：点一下上阵
    var cand = t.closest('[data-cand]');
    if (cand) {
      addFromPool(cand.dataset.cand);
      el.modal.hidden = true;
      return;
    }

    var star = t.closest('[data-star]');
    if (star && state.sel !== null) {
      state.board[state.sel].star = Number(star.dataset.star);
      renderUnitBar(); renderBoard(); save();
      return;
    }
    var unequip = t.closest('[data-unequip]');
    if (unequip && state.sel !== null) {
      var u = state.board[state.sel];
      var i2 = Number(unequip.dataset.unequip);
      var taken = u.items.splice(i2, 1)[0];
      if (taken) state.owned.push(taken);
      renderUnitBar(); renderBoard(); renderDrawer(); save();
      return;
    }
    if (t.id === 'ub-remove' && state.sel !== null) {
      var removed = state.board[state.sel];
      snapshot();
      state.board[state.sel] = null;
      state.sel = null;
      renderBoard(); renderPop(); renderUnitBar(); renderDrawer(); save();
      showUndo('已下阵 ' + (removed ? removed.name : ''));
      track('remove_unit', { unit: removed ? removed.name : '' });
      return;
    }
    if (t.id === 'ub-equip' && state.sel !== null) {
      setTab('items');
      toast('选一件手里的成装，再点棋子装上');
      return;
    }
    var apply = t.closest('[data-apply]');
    if (apply) { applyMatch(apply.dataset.apply); return; }
    if (t.closest('[data-share]')) { openShare(); return; }
    if (t.closest('[data-share-close]')) {
      var layer = document.getElementById('share-layer');
      if (layer) layer.hidden = true;
      return;
    }
  });

  /* 图标加载失败：藏掉图，露出背后的首字兜底（不写内联事件，避免安全检测报错） */
  document.addEventListener('error', function (e) {
    var img = e.target;
    if (!img || img.tagName !== 'IMG') return;
    var face = img.closest && img.closest('.hex-face');
    if (face) face.classList.add('imgerr');
    var tile = img.closest && img.closest('.item-tile');
    if (tile) tile.classList.add('imgerr');
  }, true);

  /* 输入 */
  el.level.addEventListener('input', function () {    var v = parseInt(el.level.value, 10);
    state.level = isNaN(v) ? 7 : Math.max(1, Math.min(10, v));
    renderPop(); save();
  });
  el.gold.addEventListener('input', function () {
    var v = parseInt(el.gold.value, 10);
    state.gold = isNaN(v) ? 0 : Math.max(0, Math.min(200, v));
    save();
  });
  el.stage.addEventListener('input', function () {
    state.stage = el.stage.value.trim() || '4-1';
    save();
  });

  el.drawerBody.addEventListener('input', function (e) {
    var t = e.target;
    if (t.id === 'pool-q') {
      state.poolQuery = t.value;
      var pos = t.selectionStart;
      renderUnitsPane();
      var next = $('pool-q');
      if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch (err) {} }
    } else if (t.id === 'item-q') {
      state.itemQuery = t.value;
      renderItemsPane();
      var n2 = $('item-q');
      if (n2) { n2.focus(); try { n2.setSelectionRange(n2.value.length, n2.value.length); } catch (err) {} }
    }
  });

  el.modalBody.addEventListener('input', function (e) {
    if (e.target.id === 'aug-q') {
      el.modalBody.dataset.q = e.target.value;
      renderAugList();
      var n3 = $('aug-q');
      if (n3) { n3.focus(); try { n3.setSelectionRange(n3.value.length, n3.value.length); } catch (err) {} }
    }
  });

  /* 启动 */
  function boot() {
    load();
    el.level.value = String(state.level);
    el.gold.value = String(state.gold);
    el.stage.value = state.stage;
    var label = $('season-label');
    if (label) label.textContent = (season.meta && season.meta.season) ? season.meta.season : 'S19';
    renderRankLine();
    renderBoard();
    renderPop();
    renderUnitBar();
    setTab('units');
    if (!placedUnits().length) {
      // 首次进入给一个示范盘，直接能点推荐
      var demo = ['金克丝', '希瓦娜', '安妮', '布隆', '悠米'];
      demo.forEach(function (n) {
        if (!unitsByName[n]) return;
        var slot = firstEmpty();
        if (slot >= 0) state.board[slot] = { name: n, star: STAR_DEFAULT, items: [] };
      });
      renderBoard(); renderPop(); save();
    }
  }

  boot();
  track('app_open', { w: window.innerWidth, units: placedUnits().length });
}());
