/* 金铲铲阵容教练 · 前端：拖拽棋盘 + 确定性推荐 */

const API = "";
const ROWS = 4;
const HEX_COLS = 7;
const HEX_COUNT = ROWS * HEX_COLS;
const BENCH_SIZE = 9;

const state = {
  seasons: [],
  units: [],
  items: [],
  comps: [],
  unitsByName: new Map(),
  traitsById: new Map(),
  traitsByName: new Map(),
  season: "S19",
  mode: "classic",
  modeStatus: "ready",
  sort: "tier",
  order: "asc",
  expanded: null,
  slots: new Array(HEX_COUNT).fill(null),
  bench: new Array(BENCH_SIZE).fill(null),
  level: 7, gold: 20, stage: "3-2", hp: 60,
  selected: null,
  pool: { cost: null, q: "", trait: "" },
  priorityItems: [],      // 推荐阵容的优先装备（棋盘下方三格）
  owned: [],                 // 手里拥有的散件/成装
  augments: [],              // 已选海克斯（最多 3 个）
  augmentList: [],
  itemQuery: "",
  augmentQuery: "",
  augCat: "all",
  augTier: "all",
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pct = (v) => (v == null ? "—" : (v * 100).toFixed(1) + "%");
const num = (v, d = 2) => (v == null ? "—" : Number(v).toFixed(d));
const popCap = () => Math.min(10, Math.max(1, Number(state.level) || 1));
const onBoard = () => state.slots.filter(Boolean).length;

async function api(path, opts) {
  const res = await fetch(API + path, opts);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || res.statusText);
  }
  return res.json();
}

const iconUrl = (name) => `/api/icon?season=${encodeURIComponent(state.season)}&name=${encodeURIComponent(name)}`;

function portrait(name) {
  const ch = esc((name || "?").slice(0, 1));
  return `<img class="portrait" src="${iconUrl(name)}" loading="lazy"
    onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'ph',textContent:'${ch}'}))">`;
}

const costClass = (cost) => (cost >= 7 ? "c7" : "c" + Math.min(5, Math.max(1, cost || 1)));

function toast(msg) {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("show"), 2200);
}

/* ---------------- 初始化 ---------------- */

async function init() {
  try {
    state.seasons = await api("/api/seasons");
  } catch (e) {
    $("rank-notice").innerHTML = `<div class="notice">无法连接后端服务：${esc(e.message)}</div>`;
    return;
  }
  const wanted = state.seasons.find((s) => s.id === "S19") ? "S19" : (state.seasons[0]?.id || "S19");
  state.season = wanted;
  renderModeSelect();
  await loadSeason(state.season, "classic");
  bindEvents();
  restore();
  loadComps();
  renderAll();

}

function renderModeSelect() {
  $("mode-select").innerHTML = state.seasons.map((s) => {
    const opts = (s.modes || []).map((m) => {
      const label = m.status === "ready" ? m.name : `${m.name}（开发中）`;
      return `<option value="${s.id}:${m.code}">${esc(label)}</option>`;
    }).join("");
    return `<optgroup label="${esc(s.name)}">${opts}</optgroup>`;
  }).join("");
  $("mode-select").value = `${state.season}:${state.mode}`;
}

async function loadSeason(season, mode) {
  state.season = season;
  state.mode = mode;
  const s = state.seasons.find((x) => x.id === season);
  const m = (s?.modes || []).find((x) => x.code === mode);
  state.modeStatus = m?.status || "developing";

  $("data-badges").innerHTML = [
    `<span class="badge ${s?.data_status === "live" ? "live" : "demo"}">静态数据：${s?.data_status === "live" ? "官方客户端" : "未接入"}</span>`,
    `<span class="badge ${String(s?.rank_source || "").includes("web-review") ? "live" : "demo"}">榜单：${rankSourceLabel(s?.rank_source)}</span>`,
    `<span class="badge">阵容 ${s?.comp_count ?? 0} 套</span>`,
  ].join("");

  if (!s || s.data_status !== "live") {
    $("rank-notice").innerHTML = `<div class="notice">「${esc(s?.name || season)}」数据暂未接入，可以切回其它赛季。</div>`;
    $("rank-table-wrap").innerHTML = "";
    $("rank-meta").textContent = "";
    return;
  }

  const [units, items, traits] = await Promise.all([
    api(`/api/units?season=${encodeURIComponent(season)}`),
    api(`/api/items?season=${encodeURIComponent(season)}`),
    api(`/api/traits?season=${encodeURIComponent(season)}`),
  ]);
  state.augmentList = [];   // 海克斯 350+ 条、体积最大，单独拉，不拖慢棋盘首屏
  state.owned = [];
  state.augments = [];
  state.units = units;
  state.items = items;
  state.unitsByName = new Map(units.map((u) => [u.name, u]));
  state.traitsByName = new Map((traits || []).map((t) => [t.name, t]));
  state.traitsById = new Map((traits || []).map((t) => [t.name, t.thresholds || []]));
  state.slots = new Array(HEX_COUNT).fill(null);
  state.bench = new Array(BENCH_SIZE).fill(null);
  state.selected = null;
  $("rec-body").className = "muted";
  $("rec-body").textContent = "摆好阵容后点「生成推荐」。";

  if (state.modeStatus !== "ready") {
    $("rank-notice").innerHTML = `<div class="notice">「${esc(m?.name || mode)}」还在开发中：${esc(m?.note || "该模式榜单暂未接入")}。<br>先切回「经典模式（排位）」体验完整链路。</div>`;
    $("rank-table-wrap").innerHTML = "";
    $("rank-meta").textContent = "";
  } else {
    $("rank-notice").innerHTML = "";
  }
  renderAll();

  api(`/api/augments?season=${encodeURIComponent(season)}`)
    .then((list) => {
      if (state.season !== season) return;
      state.augmentList = list || [];
      state.augments = state.augments
        .filter((n) => state.augmentList.some((x) => x.name === n)).slice(0, 3);
      renderLoadout();
    })
    .catch(() => {});
}

async function loadComps() {
  try {
    const data = await api(`/api/comps?season=${encodeURIComponent(state.season)}&mode=${state.mode}&sort=${state.sort}&order=${state.order}&limit=60`);
    state.comps = data.comps || [];
  } catch (e) {
    state.comps = [];
  }
  renderRank();
}

function rankSourceLabel(src) {
  if (!src) return "未接入";
  if (src.startsWith("web-review:")) return `版本测评 · ${src.split(":").slice(1).join(":")}`;
  if (src === "web-review") return "版本测评梯队";
  if (src === "demo-seed") return "示例数据";
  if (src === "cached") return "版本测评（本地缓存）";
  return src;
}

/* ---------------- 渲染 ---------------- */

function renderAll() {
  renderBoard();
  renderBench();
  renderPool();
  renderTraits();
  renderStarPop();
  renderLoadout();
  renderPriorityItems(state.priorityItems || []);
  syncPhaseTabs();
  syncInputs();
}

function renderBoard() {
  let html = "";
  for (let r = 0; r < ROWS; r++) {
    html += `<div class="hex-row${r % 2 ? " odd" : ""}">`;
    for (let c = 0; c < HEX_COLS; c++) {
      const idx = r * HEX_COLS + c;
      const u = state.slots[idx];
      const sel = state.selected && state.selected.area === "slots" && state.selected.index === idx;
      html += `<div class="hex${u ? " filled" : ""}${sel ? " selected" : ""}" data-drop="slot" data-index="${idx}" data-drag-kind="slot" title="${u ? esc(u.name) : "空位"}">
        <div class="inner">${u ? portrait(u.name) : ""}</div>
        ${u ? `<div class="stars">${"★".repeat(u.star || 1)}</div>` : ""}
        ${u && (u.items || []).length ? `<div class="items">${u.items.map((n) => itemBadge(n)).join("")}</div>` : ""}
      </div>`;
    }
    html += `</div>`;
  }
  $("hex-board").innerHTML = html;
  $("pop-count").textContent = `${onBoard()} / ${popCap()}`;
}

function renderBench() {
  $("bench").innerHTML = state.bench.map((u, idx) => {
    const sel = state.selected && state.selected.area === "bench" && state.selected.index === idx;
    return `<div class="bench-cell${u ? " filled" : ""}${sel ? " selected" : ""}" data-drop="bench" data-index="${idx}" data-drag-kind="bench" title="${u ? esc(u.name) : "备战席"}">
      ${u ? portrait(u.name) : `<div class="muted" style="font-size:11px;line-height:52px;text-align:center">+</div>`}
      ${u ? `<div class="stars">${"★".repeat(u.star || 1)}</div>` : ""}
      ${u && (u.items || []).length ? `<div class="items">${u.items.map((n) => itemBadge(n)).join("")}</div>` : ""}
    </div>`;
  }).join("");
}

const itemInfo = (name) => state.items.find((i) => i.name === name) || {};
const ITEM_TYPE_CLASS = { component: "comp", completed: "full", emblem: "emblem", special: "sp" };

function itemBadge(name) {
  const it = itemInfo(name);
  const cls = ITEM_TYPE_CLASS[it.type] || "comp";
  const short = String(name).slice(-1);
  const body = it.icon ? `<img src="${esc(it.icon)}" alt="">` : esc(short);
  return `<b class="it ${cls}" title="${esc(name)}">${body}</b>`;
}

function renderPool() {
  const groups = {};
  const q = state.pool.q.trim().toLowerCase();
  for (const u of state.units) {
    const cost = Math.min(5, u.cost || 1);
    if (state.pool.cost && state.pool.cost !== cost) continue;
    if (state.pool.trait && !(u.traits || []).includes(state.pool.trait)) continue;
    if (q && !(u.name.toLowerCase().includes(q) || (u.traits || []).some((t) => t.toLowerCase().includes(q)))) continue;
    (groups[cost] = groups[cost] || []).push(u);
  }

  const tf = $("trait-filter");
  if (tf) {
    const names = [...state.traitsById.keys()].sort((a, b) => String(a).localeCompare(String(b), "zh"));
    tf.innerHTML = `<option value="">全部羁绊</option>` + names.map((t) =>
      `<option value="${esc(t)}" ${state.pool.trait === t ? "selected" : ""}>${esc(t)}</option>`).join("");
    tf.value = state.pool.trait || "";
  }

  $("cost-filter").innerHTML = [null, 1, 2, 3, 4, 5].map((c) =>
    `<button data-cost="${c ?? ""}" class="${state.pool.cost === c ? "on" : ""}">${c ? c + " 费" : "全部"}</button>`
  ).join("");

  const rows = [];
  for (const cost of [1, 2, 3, 4, 5]) {
    const list = groups[cost] || [];
    if (!list.length) continue;
    rows.push(`<div class="pool-row"><div class="pool-cost-label">${cost}费</div>${list.map((u) => `
      <div class="pool-item ${costClass(u.cost)}" data-drag-kind="pool" data-name="${esc(u.name)}" title="${esc(u.name)} · ${esc((u.traits || []).join(" / "))}">
        ${portrait(u.name)}<div class="pn">${esc(u.name)}</div>
      </div>`).join("")}</div>`);
  }
  $("pool").innerHTML = rows.join("") || '<div class="muted" style="font-size:12px">没有匹配的弈子</div>';
  const shown = Object.values(groups).reduce((n, l) => n + l.length, 0);
  $("pool-count").textContent = state.pool.trait || state.pool.cost || q
    ? `${shown} / ${state.units.length} 个弈子`
    : `${state.units.length} 个弈子`;
}

function traitStats() {
  const counts = new Map();
  for (const u of state.slots) {
    if (!u) continue;
    for (const t of (state.unitsByName.get(u.name)?.traits || [])) counts.set(t, (counts.get(t) || 0) + 1);
  }
  const list = [];
  for (const [name, count] of counts) {
    const thresholds = state.traitsById.get(name) || [];
    let tierIndex = null;
    thresholds.forEach((v, i) => { if (count >= v) tierIndex = i; });
    list.push({ name, count, thresholds, tierIndex });
  }
  list.sort((a, b) => {
    const an = a.tierIndex != null, bn = b.tierIndex != null;
    if (an !== bn) return an ? -1 : 1;
    if (b.count !== a.count) return b.count - a.count;
    return a.name.localeCompare(b.name);
  });
  return list;
}

function renderTraits() {
  const list = traitStats();
  $("trait-hint").textContent = list.filter((t) => t.tierIndex != null).length + " 个已激活";
  $("trait-list").innerHTML = list.length ? list.map((t) => {
    const meta = state.traitsByName.get(t.name) || {};
    const on = t.tierIndex != null;
    const now = on ? t.thresholds[t.tierIndex] : 0;
    const ic = meta.icon ? `<img src="${esc(meta.icon)}" alt="">` : `<span class="trait-ph">${esc(t.name.slice(0, 1))}</span>`;
    return `<button class="trait-chip ${on ? "on" : "off"}" data-trait="${esc(t.name)}" title="${esc(t.name)} · ${t.count} 人${on ? " · " + now + " 档" : ""}">
      <span class="trait-badge">${ic}<i>${on ? now : t.count}</i></span>
      <b>${esc(t.name)}</b>
    </button>`;
  }).join("") : '<div class="muted" style="font-size:12px">场上还没有棋子</div>';
}

function itemOptions(selected) {
  const groups = { component: "散件", completed: "成装", emblem: "纹章", special: "特殊" };
  let html = `<option value="">无</option>`;
  for (const [type, label] of Object.entries(groups)) {
    const opts = state.items.filter((i) => i.type === type);
    if (!opts.length) continue;
    html += `<optgroup label="${label}">` + opts.map((i) =>
      `<option value="${esc(i.name)}" ${i.name === selected ? "selected" : ""}>${esc(i.name)}</option>`).join("") + `</optgroup>`;
  }
  return html;
}

function getUnit(sel) {
  if (!sel) return null;
  return sel.area === "slots" ? state.slots[sel.index] : state.bench[sel.index];
}

// 点棋子后在其上方浮出星级与装备（和游戏内编辑阵容的手感一致）
function renderStarPop() {
  const pop = $("star-pop");
  if (!pop) return;
  const sel = state.selected;
  const u = getUnit(sel);
  if (!u || !sel) { pop.hidden = true; return; }
  const items = u.items || [];
  pop.innerHTML = `
    <div class="sp-stars">${[1, 2, 3].map((k) =>
      `<button class="star-dot${(u.star || 1) >= k ? " on" : ""}" data-star="${k}" title="${k} 星">★</button>`).join("")}</div>
    <div class="sp-items">${[0, 1, 2].map((k) => {
      const n = items[k];
      if (!n) return `<span class="sp-item empty"></span>`;
      const it = itemInfo(n);
      const ic = it.icon ? `<img src="${esc(it.icon)}" alt="">` : "";
      return `<button class="sp-item ${ITEM_TYPE_CLASS[it.type] || "comp"}" data-unequip="${k}" title="${esc(n)}（点一下卸下）">${ic}</button>`;
    }).join("")}</div>`;
  const area = sel.area === "slots" ? "slot" : "bench";
  const cell = document.querySelector(`[data-drop="${area}"][data-index="${sel.index}"]`);
  const box = document.querySelector(".board-panel") || document.querySelector(".stage-col");
  if (!cell || !box) { pop.hidden = true; return; }
  pop.hidden = false;
  const a = cell.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight;
  let x = a.left - b.left + a.width / 2 - w / 2;
  let y = a.top - b.top - h - 6;
  if (y < 2) y = a.bottom - b.top + 6;
  x = Math.max(2, Math.min(x, b.width - w - 2));
  pop.style.left = `${Math.round(x)}px`;
  pop.style.top = `${Math.round(y)}px`;
}


const ownedCount = (name) => state.owned.filter((x) => x === name).length;
const TIER_ZH = { silver: "银", gold: "金", prismatic: "棱彩" };

// 手里的散件能合成哪些成装（贪心匹配，避免一件散件被算两次）
function craftableList() {
  const pool = {};
  state.owned.forEach((n) => {
    if ((itemInfo(n).type || "") === "component") pool[n] = (pool[n] || 0) + 1;
  });
  const out = [];
  for (const it of state.items) {
    if (it.type !== "completed") continue;
    const [a, b] = it.composition || [];
    if (!a || !b) continue;
    if (!pool[a] || !pool[b]) continue;
    if (a === b && pool[a] < 2) continue;
    out.push(it.name);
    pool[a] -= 1;
    pool[b] -= 1;
  }
  return out;
}

// 优先装备里还没着落的几件，差哪个散件
function priorityGaps() {
  const have = {};
  state.owned.forEach((n) => { have[n] = (have[n] || 0) + 1; });
  const onBoardItems = state.slots.filter(Boolean).flatMap((u) => u.items || [])
    .concat(state.bench.filter(Boolean).flatMap((u) => u.items || []));
  return (state.priorityItems || []).filter((n) => n && !onBoardItems.includes(n)).map((n) => {
    const it = itemInfo(n);
    const comp = it.composition || [];
    const need = {};
    comp.forEach((c) => { need[c] = (need[c] || 0) + 1; });
    const lack = Object.keys(need).filter((c) => (have[c] || 0) < need[c])
      .map((c) => `${c}${need[c] > 1 ? " ×" + (need[c] - (have[c] || 0)) : ""}`);
    return { name: n, lack, ready: comp.length === 2 && lack.length === 0 };
  });
}

function renderCraft() {
  const box = $("craft-box");
  if (!box) return;
  const list = craftableList();
  box.innerHTML = list.length
    ? list.map((n) => {
        const it = itemInfo(n);
        const ic = it.icon ? `<img class="ic" src="${esc(it.icon)}" alt="">` : "";
        return `<button class="chip craftable" data-craft="${esc(n)}" title="用 ${esc((it.composition || []).join(" + "))} 合成">${ic}${esc(n)}</button>`;
      }).join("")
    : '<span class="muted">手里的散件还凑不出一件成装</span>';
  const gaps = priorityGaps();
  $("craft-hint").innerHTML = gaps.length
    ? gaps.map((g) => `<div>${g.ready
        ? `<b>${esc(g.name)}</b> 散件已齐，点上面的名字直接合成`
        : `<b>${esc(g.name)}</b> 还差 ${esc(g.lack.join("、"))}`}</div>`).join("")
    : "";
  $("craft-hint").hidden = !gaps.length;
}

function renderLoadout() {
  const comps = state.items.filter((i) => i.type === "component");
  $("component-pool").innerHTML = comps.map((i) => {
    const n = ownedCount(i.name);
    const ic = i.icon ? `<img class="ic" src="${esc(i.icon)}" alt="">` : "";
    return `<button class="chip ${n ? "active" : ""}" data-own-comp="${esc(i.name)}" data-drag-item="${esc(i.name)}">${ic}${esc(i.name)}${n ? " ×" + n : ""}</button>`;
  }).join("") || '<span class="muted">该赛季没有散件数据</span>';

  const completed = state.items.filter((i) => i.type === "completed");
  const q = state.itemQuery.trim().toLowerCase();
  const shown = q ? completed.filter((i) => i.name.toLowerCase().includes(q)) : completed;
  $("item-results").innerHTML = shown.slice(0, 60).map((i) => {
    const on = state.owned.includes(i.name);
    const recipe = (i.composition || []).join(" + ");
    const ic = i.icon ? `<img class="ic" src="${esc(i.icon)}" alt="">` : "";
    return `<button class="chip ${on ? "active" : ""}" data-own-item="${esc(i.name)}" data-drag-item="${esc(i.name)}" data-tip="${esc(recipe || "")}">${ic}${esc(i.name)}</button>`;
  }).join("") || '<span class="muted">没有匹配的成装</span>';

  $("augment-slots").innerHTML = [0, 1, 2].map((i) => {
    const n = state.augments[i];
    if (!n) return `<button class="hex-slot empty" data-aug-focus title="点这里选海克斯"><span>+</span><i>空</i></button>`;
    const a = state.augmentList.find((x) => x.name === n) || {};
    const tier = a.tier || "silver";
    return `<div class="hex-slot filled ${tier}" title="点击移除">
      <span class="tier-dot">${TIER_ZH[tier] || "?"}</span>
      <i class="aug-name">${esc(n)}</i>
      <b data-aug-remove="${i}" title="移除">×</b></div>`;
  }).join("");

  updateOwnedCount();
  renderCraft();
  renderAugPicker();
}

const AUG_CATS = [
  ["all", "全部"], ["econ", "经济"], ["combat", "战力"],
  ["item", "装备"], ["trait", "羁绊"], ["other", "其它"],
];
const AUG_TIERS = [["all", "全部阶位"], ["silver", "银"], ["gold", "金"], ["prismatic", "棱彩"]];

// 和当前场上阵容的契合度：描述里点到了场上的羁绊 / 弈子，就算是这套能用的
function augFitScore(a) {
  const text = `${a.name} ${a.desc || ""}`;
  const onUnits = state.slots.filter(Boolean).map((u) => u.name);
  const traits = traitStats();
  const active = traits.filter((t) => t.tierIndex != null).map((t) => t.name);
  let score = 0;
  active.forEach((n) => { if (text.includes(n)) score += 3; });
  traits.forEach((t) => { if (!active.includes(t.name) && text.includes(t.name)) score += 1; });
  onUnits.forEach((n) => { if (text.includes(n)) score += 2; });
  return score;
}

function augCandidates() {
  const cat = state.augCat || "all";
  const tier = state.augTier || "all";
  return state.augmentList
    .filter((a) => !state.augments.includes(a.name))
    .filter((a) => cat === "all" || (a.category || "other") === cat)
    .filter((a) => tier === "all" || (a.tier || "silver") === tier)
    .sort((a, b) => (augFitScore(b) - augFitScore(a))
      || (CAT_ORDER.indexOf(a.category || "other") - CAT_ORDER.indexOf(b.category || "other"))
      || (TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier))
      || a.name.localeCompare(b.name, "zh"));
}
const CAT_ORDER = ["econ", "combat", "item", "trait", "other"];
const TIER_ORDER = ["silver", "gold", "prismatic", "unknown"];

function renderAugPicker() {
  const box = $("aug-picker");
  if (!box || box.hidden) return;
  const cat = state.augCat || "all";
  const all = state.augmentList.filter((a) => !state.augments.includes(a.name));
  $("aug-cats").innerHTML = AUG_CATS.map(([k, zh]) => {
    const n = k === "all" ? all.length : all.filter((a) => (a.category || "other") === k).length;
    return `<button class="aug-cat${cat === k ? " on" : ""}" data-aug-cat="${k}">${zh}<i>${n}</i></button>`;
  }).join("");
  const tier = state.augTier || "all";
  const inCat = all.filter((a) => cat === "all" || (a.category || "other") === cat);
  $("aug-tiers").innerHTML = AUG_TIERS.map(([k, zh]) => {
    const n = k === "all" ? inCat.length : inCat.filter((a) => (a.tier || "silver") === k).length;
    return `<button class="aug-tier${tier === k ? " on" : ""} ${k}" data-aug-tier="${k}">${zh}<i>${n}</i></button>`;
  }).join("");
  const list = augCandidates();
  const fitScores = list.map((a) => augFitScore(a));   // list 已按契合度降序
  let fitMarks = 0;                                     // 只给最契合的前 8 个打角标
  $("aug-picker-hint").textContent = `已选 ${state.augments.length} / 3 · 这一筛还有 ${list.length} 个`;
  $("aug-grid").innerHTML = list.map((a, i) => {
    const ic = a.icon ? `<img src="${esc(a.icon)}" alt="">` : `<span class="aug-noicon">${esc(a.name.slice(0, 2))}</span>`;
    let fitTag = "";
    if (fitScores[i] > 0 && fitMarks < 8) {
      fitTag = fitMarks === 0 ? '<em class="aug-fit strong">最契合</em>' : '<em class="aug-fit">契合</em>';
      fitMarks += 1;
    }
    return `<button class="aug-tile ${a.tier || "silver"}" data-aug-pick="${esc(a.name)}" title="${esc(a.desc || a.name)}">
      ${fitTag}
      <span class="aug-ic">${ic}</span>
      <b>${esc(a.name)}</b>
      <i>${TIER_ZH[a.tier] || "?"}</i>
    </button>`;
  }).join("") || '<p class="muted" style="grid-column:1/-1">这一类没有了</p>';
  if (cat !== state.augCatShown) { $("aug-grid").scrollTop = 0; state.augCatShown = cat; }
}

// 官方数据里的 %i:scaleArmor% 这类图标占位符，直接翻成中文再显示
const TRAIT_ICON_WORD = {
  scaleArmor: "护甲", scaleMR: "魔抗", scaleAD: "攻击力", scaleAP: "法强",
  scaleAS: "攻速", scaleCrit: "暴击", scaleMana: "法力", scaleHP: "生命值",
  scaleRange: "射程", scaleArmorPen: "护甲穿透", scaleOmnivamp: "全能吸血",
};
function cleanTraitText(text) {
  if (!text) return "";
  return String(text)
    .replace(/%i:([A-Za-z]+)%/g, (m, k) => TRAIT_ICON_WORD[k] || "")
    .replace(/%%.{0,2}%/g, "%")
    .replace(/护甲魔抗/g, "护甲和魔抗")
    .replace(/攻击力法强/g, "攻击力和法强")
    .replace(/\s+/g, " ")
    .trim();
}

function openTraitDetail(name) {
  const t = traitStats().find((x) => x.name === name);
  const meta = state.traitsByName.get(name) || {};
  if (!t) return;
  const thresholds = t.thresholds || [];
  const levels = meta.levels || {};
  const cur = t.tierIndex;
  $("trait-detail-body").innerHTML = `
    <div class="td-hero">
      <span class="td-icon">${meta.icon ? `<img src="${esc(meta.icon)}" alt="">` : `<span class="trait-ph">${esc(name.slice(0, 1))}</span>`}</span>
      <div>
        <h3>${esc(name)}</h3>
        <p>场上 ${t.count} 人${cur != null ? ` · 已激活 (${thresholds[cur]})` : " · 还没激活"}</p>
      </div>
    </div>
    <ul class="td-levels">${thresholds.map((v, i) => {
      const txt = cleanTraitText(levels[String(v)]) || "（官方未给出这一档的说明）";
      const done = i <= (cur ?? -1);
      const nextOne = cur == null ? i === 0 : i === cur + 1;
      const need = v - t.count;
      return `<li class="${done ? "done" : nextOne ? "next" : "off"}">
        <span class="td-num">${v}</span>
        <span class="td-txt">${esc(txt)}</span>
        ${done ? '<i class="td-mark">已激活</i>' : nextOne && need > 0 ? `<i class="td-need">还差 ${need} 人</i>` : ""}
      </li>`;
    }).join("")}</ul>
    ${meta.intro ? `<p class="td-intro">${esc(cleanTraitText(meta.intro))}</p>` : ""}
    ${(() => {
      const onNames = new Set(state.slots.filter(Boolean).map((x) => x.name));
      const cands = state.units.filter((u) => (u.traits || []).includes(name) && !onNames.has(u.name))
        .sort((a, b) => a.cost - b.cost).slice(0, 9);
      if (!cands.length) return "";
      return `<div class="td-cands"><p>池里还能补：</p><div>${cands.map((u) =>
        `<span class="td-cand ${costClass(u.cost)}" title="${esc(u.name)} · ${u.cost} 费">${portrait(u.name)}<b>${esc(u.name)}</b></span>`).join("")}</div></div>`;
    })()}`;
  $("trait-detail").hidden = false;
}

function closeTraitDetail() {
  const box = $("trait-detail");
  if (box) box.hidden = true;
}

function openAugPicker() {
  if (state.augments.length >= 3) { toast("已经选满 3 个海克斯"); return; }
  $("aug-picker").hidden = false;
  renderAugPicker();
}

function closeAugPicker() {
  const box = $("aug-picker");
  if (box) box.hidden = true;
}

function updateOwnedCount() {
  const loose = state.owned.filter((n) => (state.items.find((i) => i.name === n) || {}).type === "component").length;
  $("owned-count").textContent = state.owned.length ? `${state.owned.length} 件（散件 ${loose}）` : "还没填";
}

function syncPhaseTabs() {
  const major = parseInt(String(state.stage).split("-")[0], 10) || 3;
  const want = major <= 3 ? "2-7" : major === 4 ? "4-1" : "5-2";
  document.querySelectorAll(".phase-tab[data-stage]").forEach((b) => {
    b.classList.toggle("on", b.dataset.stage === want);
  });
}

function syncInputs() {
  $("f-level").value = state.level;
  $("f-gold").value = state.gold;
  $("f-stage").value = state.stage;
  $("f-hp").value = state.hp;
}

/* ---------------- 拖拽 ---------------- */

let drag = null;
let dragLast = null;    // 最近一次指针坐标，用于动画帧里统一落点计算
let dragRaf = 0;
let skipClick = null;   // {x, y, t}：只有落在原地的点击才忽略

function readSource(el) {
  const it = el.closest("[data-drag-item]");
  if (it) return { kind: "item", name: it.dataset.dragItem };
  const cell = el.closest("[data-drag-kind]");
  if (!cell) return null;
  const kind = cell.dataset.dragKind;
  if (kind === "pool") return { kind: "pool", name: cell.dataset.name };
  if (kind === "slot") return { kind: "slot", index: Number(cell.dataset.index) };
  if (kind === "bench") return { kind: "bench", index: Number(cell.dataset.index) };
  return null;
}

function locate(el) {
  const holder = el && el.closest("[data-drop]");
  if (!holder) return null;
  return { kind: holder.dataset.drop, index: Number(holder.dataset.index) };
}

function sourceUnit(src) {
  if (!src) return null;
  if (src.kind === "slot") return state.slots[src.index];
  if (src.kind === "bench") return state.bench[src.index];
  if (src.kind === "pool") return { name: src.name, star: 1, items: [] };
  if (src.kind === "item") return { name: src.name, star: 1, items: [], isItem: true };
  return null;
}

function benchFree() {
  return state.bench.findIndex((x) => !x);
}

function pushToBench(unit) {
  const f = benchFree();
  if (f >= 0) { state.bench[f] = unit; return true; }
  return false;
}

function moveUnit(src, target) {
  if (target.kind === "slot") {
    const cap = popCap();
    const current = state.slots[target.index];
    if (src.kind === "slot") {
      if (src.index === target.index) return;
      state.slots[target.index] = state.slots[src.index];
      state.slots[src.index] = current || null;
    } else if (src.kind === "bench") {
      if (!current && onBoard() >= cap) { toast(`已经 ${cap} 人口了，升级或先下场一个`); return; }
      state.slots[target.index] = state.bench[src.index];
      state.bench[src.index] = current || null;
    } else {
      if (!current && onBoard() >= cap) { toast(`已经 ${cap} 人口了，升级或先下场一个`); return; }
      if (current) pushToBench(current);
      state.slots[target.index] = { name: src.name, star: 1, items: [] };
    }
  } else if (target.kind === "bench") {
    const existing = state.bench[target.index];
    if (src.kind === "pool") {
      if (existing) return;
      state.bench[target.index] = { name: src.name, star: 1, items: [] };
    } else if (src.kind === "slot") {
      state.bench[target.index] = state.slots[src.index];
      state.slots[src.index] = existing || null;
    } else {
      if (src.index === target.index) return;
      state.bench[target.index] = state.bench[src.index];
      state.bench[src.index] = existing || null;
    }
  }
  state.selected = null;
  renderAll();
  save();
}

// 两个散件能合成什么（配方在库里唯一，不需要用户选）
function recipeFor(a, b) {
  return state.items.find((i) => {
    const c = i.composition || [];
    return c.length === 2 && ((c[0] === a && c[1] === b) || (c[0] === b && c[1] === a));
  });
}

function equipTo(target, name) {
  const unit = target.kind === "slot" ? state.slots[target.index] : state.bench[target.index];
  if (!unit) { toast("先把棋子放到这个位置，再拖装备"); return; }
  unit.items = unit.items || [];

  // 散件 + 身上的散件：直接合成成装，不占第三个槽
  if (itemInfo(name).type === "component") {
    const existing = unit.items.find((n) => itemInfo(n).type === "component");
    const made = existing ? recipeFor(existing, name) : null;
    if (made) {
      if (unit.items.includes(made.name)) { toast(`${unit.name} 身上已经有 ${made.name}`); return; }
      unit.items[unit.items.indexOf(existing)] = made.name;
      const at = state.owned.indexOf(name);
      if (at >= 0) state.owned.splice(at, 1);
      state.selected = { area: target.kind === "slot" ? "slots" : "bench", index: target.index };
      renderAll(); save();
      toast(`${existing} + ${name} → ${made.name}`);
      return;
    }
  }

  if (unit.items.length >= 3) { toast(`${unit.name} 三件装备已经满了`); return; }
  if (unit.items.includes(name)) { toast(`${unit.name} 已经装了这件`); return; }
  unit.items.push(name);
  const at = state.owned.indexOf(name);        // 手里的转成身上的
  if (at >= 0) state.owned.splice(at, 1);
  state.selected = { area: target.kind === "slot" ? "slots" : "bench", index: target.index };
  renderAll(); save();
}

function addFromPool(name) {
  if (!state.unitsByName.has(name)) return;
  if (onBoard() < popCap()) {
    const idx = state.slots.findIndex((x) => !x);
    if (idx >= 0) {
      state.slots[idx] = { name, star: 1, items: [] };
      state.selected = { area: "slots", index: idx };
      renderAll(); save();
      return;
    }
  }
  const f = benchFree();
  if (f >= 0) {
    state.bench[f] = { name, star: 1, items: [] };
    state.selected = { area: "bench", index: f };
    renderAll(); save();
    return;
  }
  toast("棋盘和备战席都满了");
}

const isMobileLayout = () => window.matchMedia("(max-width: 760px)").matches;
let paneNow = "units";

// 手机上只露一个面板：英雄 / 装备 / 推荐，靠底部标签切换
let drawerOpen = false;

// 手机端：抽屉把手文案 + 展开状态
function drawerSync() {
  const g = document.querySelector(".drawer-grip");
  if (!isMobileLayout()) {
    document.body.classList.remove("drawer-open");
    if (g) g.classList.add("hidden");
    return;
  }
  if (g) {
    g.classList.remove("hidden");
    const names = { units: "英雄", items: "装备", rec: "推荐" };
    g.textContent = drawerOpen ? "收起 ▾" : "展开 " + (names[paneNow] || "英雄") + " 面板 ▴";
  }
  document.body.classList.toggle("drawer-open", drawerOpen);
}

function setPane(pane) {
  if (pane) paneNow = pane;
  const side = document.querySelector(".side-col");
  const rail = document.querySelector(".rail");
  if (!side || !rail) return;
  document.querySelectorAll(".mobile-tab[data-pane]").forEach((b) => {
    b.classList.toggle("on", b.dataset.pane === paneNow);
  });
  if (!isMobileLayout()) {
    rail.classList.remove("hidden");
    side.classList.remove("hidden");
    const u = $("rail-units"), i = $("rail-items");
    if (u.classList.contains("hidden") && i.classList.contains("hidden")) {
      u.classList.remove("hidden");
      i.classList.add("hidden");
    }
    drawerSync();
    return;
  }
  rail.classList.toggle("hidden", paneNow === "rec");
  side.classList.toggle("hidden", paneNow !== "rec");
  if (paneNow !== "rec") {
    $("rail-units").classList.toggle("hidden", paneNow !== "units");
    $("rail-items").classList.toggle("hidden", paneNow !== "items");
  }
  drawerSync();
}


function onPointerDown(e) {
  if (e.button !== 0) return;
  const src = readSource(e.target);
  if (!src) return;
  const unit = sourceUnit(src);
  if (!unit) return;
  drag = { src, unit, moved: false, x: e.clientX, y: e.clientY, id: e.pointerId };
}

// 落点吸附：先看指针正下方，命中不到就取最近的格子（半径 48px），避免「差一点点就掉地上」
function nearestDrop(x, y) {
  const directEl = document.elementFromPoint(x, y);
  const direct = locate(directEl);
  if (direct) return { target: direct, el: directEl.closest("[data-drop]") };
  let best = null, bestEl = null, bestD = 48;
  document.querySelectorAll("[data-drop]").forEach((el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || r.bottom < 0 || r.top > window.innerHeight) return;
    const d = Math.hypot(r.left + r.width / 2 - x, r.top + r.height / 2 - y);
    if (d < bestD) { bestD = d; best = locate(el); bestEl = el; }
  });
  return { target: best, el: bestEl };
}

function highlightAt(x, y) {
  document.querySelectorAll(".drop-target").forEach((el) => el.classList.remove("drop-target"));
  const hit = nearestDrop(x, y);
  if (hit.el) hit.el.classList.add("drop-target");
  return hit.target;
}

function paintDrag() {
  dragRaf = 0;
  if (!drag || !dragLast) return;
  const g = $("drag-ghost");
  const lift = window.matchMedia("(max-width: 760px)").matches ? 40 : 0;   // 手机上抬起一点，别被手指挡住
  g.style.left = dragLast.x + "px";
  g.style.top = dragLast.y - lift + "px";
  drag.hit = highlightAt(dragLast.x, dragLast.y);
}

function onPointerMove(e) {
  if (!drag) return;
  if (drag.id != null && e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) > 4) {
    drag.moved = true;
    document.body.classList.add("dragging");
    // 手机上开拖就收起抽屉，让整个棋盘露出来当落点
    if (isMobileLayout() && drawerOpen) {
      drawerOpen = false;
      document.body.classList.add("no-anim");
      drawerSync();
    }
    const g = $("drag-ghost");
    if (drag.src.kind === "item") {
      const it = itemInfo(drag.src.name);
      g.className = "drag-ghost item " + (ITEM_TYPE_CLASS[it.type] || "comp");
      g.innerHTML = (it.icon ? `<img src="${esc(it.icon)}" alt="">` : "") + `<span>${esc(drag.src.name)}</span>`;
    } else {
      g.className = "drag-ghost";
      g.innerHTML = `<img src="${iconUrl(drag.unit.name)}" alt="">`;
    }
    g.hidden = false;
  }
  if (!drag.moved) return;
  dragLast = { x: e.clientX, y: e.clientY };
  if (!dragRaf) dragRaf = requestAnimationFrame(paintDrag);
  if (e.cancelable && e.pointerType !== "touch") e.preventDefault();
}

function endDrag() {
  drag = null;
  dragLast = null;
  if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; }
  document.body.classList.remove("dragging");
  setTimeout(() => document.body.classList.remove("no-anim"), 60);
  $("drag-ghost").hidden = true;
  document.querySelectorAll(".drop-target").forEach((el) => el.classList.remove("drop-target"));
}

function onPointerUp(e) {
  if (!drag) return;
  if (drag.id != null && e.pointerId !== drag.id) return;
  const d = drag;
  const moved = d.moved;
  const target = moved ? (d.hit || nearestDrop(e.clientX, e.clientY).target) : null;
  endDrag();
  if (!moved) return;                          // 点击交给 click 处理
  skipClick = { x: e.clientX, y: e.clientY, t: Date.now() };   // 只有「原地那次点击」才忽略
  if (d.src.kind === "item") {
    if (target) equipTo(target, d.src.name);
    else toast("拖到棋子身上才会装上");
    return;
  }
  if (!target) return;                         // 拖到空处：不动
  moveUnit(d.src, target);
}

function onPointerCancel() {
  if (!drag) return;
  endDrag();
}

/* ---------------- 事件 ---------------- */

function bindEvents() {
  ["level", "gold", "stage", "hp"].forEach((k) => {
    const id = { level: "f-level", gold: "f-gold", stage: "f-stage", hp: "f-hp" }[k];
    $(id).addEventListener("input", (e) => {
      state[k] = k === "stage" ? e.target.value : Number(e.target.value);
      $("pop-count").textContent = `${onBoard()} / ${popCap()}`;
      renderBoard();
      save();
    });
  });

  $("mode-select").addEventListener("change", async (e) => {
    const [season, mode] = e.target.value.split(":");
    await loadSeason(season, mode);
    await loadComps();
    save();
  });

  $("clear-btn").onclick = () => {
    state.slots = new Array(HEX_COUNT).fill(null);
    state.bench = new Array(BENCH_SIZE).fill(null);
    state.selected = null;
    renderAll(); save();
  };

  $("refresh-btn").onclick = doRefresh;
  $("recommend-btn").onclick = runRecommend;

  $("rail-items").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-craft]");
    if (!btn) return;
    const name = btn.dataset.craft;
    const comp = itemInfo(name).composition || [];
    if (comp.length !== 2) return;
    if (comp.some((c) => !state.owned.includes(c))) { toast("散件不够了"); return; }
    comp.forEach((c) => state.owned.splice(state.owned.indexOf(c), 1));
    state.owned.push(name);
    toast(`${comp.join(" + ")} → ${name}`);
    renderLoadout(); save();
  });

  $("loadout-panel").addEventListener("click", (e) => {
    const comp = e.target.closest("[data-own-comp]");
    if (comp) {
      const name = comp.dataset.ownComp;
      const n = ownedCount(name);
      state.owned = state.owned.filter((x) => x !== name);
      const add = n >= 3 ? 0 : n + 1;      // 点满 3 次清零，方便改数量
      for (let i = 0; i < add; i++) state.owned.push(name);
      comp.textContent = name + (add ? " ×" + add : "");   // 只改这一个按钮，避免整体重绘打断连点
      comp.classList.toggle("active", add > 0);
      updateOwnedCount(); save();
      return;
    }
    const it = e.target.closest("[data-own-item]");
    if (it) {
      const name = it.dataset.ownItem;
      state.owned = state.owned.includes(name)
        ? state.owned.filter((x) => x !== name) : state.owned.concat([name]);
      it.classList.toggle("active", state.owned.includes(name));
      updateOwnedCount(); save();
      return;
    }
    if (e.target.closest("[data-aug-focus]")) { openAugPicker(); return; }
    const traitBtn = e.target.closest("[data-trait]");
    if (traitBtn) { openTraitDetail(traitBtn.dataset.trait); return; }
    const rmAug = e.target.closest("[data-aug-remove]");
    if (rmAug) {
      state.augments.splice(Number(rmAug.dataset.augRemove), 1);
      renderLoadout(); save();
    }
  });

  $("item-search").addEventListener("input", (e) => { state.itemQuery = e.target.value; renderLoadout(); });

  $("trait-detail").addEventListener("click", (e) => {
    if (e.target.closest("[data-trait-close]")) closeTraitDetail();
  });

  $("aug-picker").addEventListener("click", (e) => {
    if (e.target.closest("[data-aug-close]")) { closeAugPicker(); return; }
    const cat = e.target.closest("[data-aug-cat]");
    if (cat) { state.augCat = cat.dataset.augCat; renderAugPicker(); $("aug-grid").scrollTop = 0; return; }
    const tier = e.target.closest("[data-aug-tier]");
    if (tier) { state.augTier = tier.dataset.augTier; renderAugPicker(); $("aug-grid").scrollTop = 0; return; }
    const pick = e.target.closest("[data-aug-pick]");
    if (pick) {
      const name = pick.dataset.augPick;
      if (state.augments.length >= 3) { toast("海克斯最多选 3 个"); return; }
      if (!state.augments.includes(name)) state.augments.push(name);
      renderLoadout(); save(); closeAugPicker();
    }
  });

  $("cost-filter").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-cost]");
    if (!b) return;
    state.pool.cost = b.dataset.cost ? Number(b.dataset.cost) : null;
    renderPool();
  });

  $("trait-filter")?.addEventListener("change", (e) => {
    state.pool.trait = e.target.value;
    renderPool();
  });

  document.querySelectorAll(".rail-tab[data-rail]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".rail-tab[data-rail]").forEach((b) => b.classList.toggle("on", b === btn));
      $("rail-units").classList.toggle("hidden", btn.dataset.rail !== "units");
      $("rail-items").classList.toggle("hidden", btn.dataset.rail !== "items");
      paneNow = btn.dataset.rail;
      document.querySelectorAll(".mobile-tab[data-pane]").forEach((b) => {
        b.classList.toggle("on", b.dataset.pane === paneNow);
      });
    });
  });

  document.querySelectorAll(".phase-tab[data-stage]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".phase-tab[data-stage]").forEach((b) => b.classList.toggle("on", b === btn));
      state.stage = btn.dataset.stage;
      $("f-stage").value = state.stage;
      renderBoard(); save();
    });
  });

  $("pool-search").addEventListener("input", (e) => {
    state.pool.q = e.target.value;
    renderPool();
  });

  document.addEventListener("pointerdown", onPointerDown);
  document.addEventListener("pointermove", onPointerMove);
  document.addEventListener("pointerup", onPointerUp);
  document.addEventListener("pointercancel", onPointerCancel);
  // 拖拽过程中不让页面跟着滚（点击不受影响，只在已经进入拖拽后拦）
  document.addEventListener("touchmove", (e) => {
    if (drag && drag.moved && e.cancelable) e.preventDefault();
  }, { passive: false });

  document.querySelectorAll(".mobile-tab[data-pane]").forEach((b) => {
    b.addEventListener("click", () => {
      if (!isMobileLayout()) return;
      if (b.dataset.pane === paneNow) drawerOpen = !drawerOpen;
      else { paneNow = b.dataset.pane; drawerOpen = true; }
      setPane(null);
    });
  });

  document.querySelector(".drawer-grip")?.addEventListener("click", () => {
    drawerOpen = !drawerOpen;
    drawerSync();
  });

  window.addEventListener("resize", () => {
    document.querySelector(".side-col").classList.remove("hidden");
    setPane(null);
  });
  setPane(null);

  document.addEventListener("click", (e) => {
    if (drag && drag.moved) return;
    if (skipClick) {
      const same = Math.hypot(e.clientX - skipClick.x, e.clientY - skipClick.y) < 12
        && Date.now() - skipClick.t < 500;
      skipClick = null;
      if (same) return;                       // 拖完原地松手的那次 click 才算误触
    }
    if (e.target.closest("#star-pop")) return;
    const cell = e.target.closest("[data-drag-kind]");
    if (!cell) {
      if (state.selected) {                 // 点空白处收起星级浮层
        state.selected = null;
        renderBoard(); renderBench(); renderStarPop();
      }
      return;
    }
    const src = readSource(cell);
    if (!src) return;
    if (src.kind === "pool") { addFromPool(src.name); return; }
    state.selected = { area: src.kind === "slot" ? "slots" : "bench", index: src.index };
    renderBoard(); renderBench(); renderStarPop();
  });

  $("star-pop").addEventListener("click", (e) => {
    e.stopPropagation();
    const star = e.target.closest("button[data-star]");
    if (star) {
      const u = getUnit(state.selected);
      if (u) {
        u.star = Number(star.dataset.star);
        renderStarPop(); renderBoard(); renderBench(); save();
      }
      return;
    }
    const un = e.target.closest("[data-unequip]");
    if (un) {
      const u = getUnit(state.selected);
      if (u && u.items) {
        const [gone] = u.items.splice(Number(un.dataset.unequip), 1);
        if (gone) state.owned.push(gone);      // 卸下来就回到手里
        renderStarPop(); renderBoard(); renderBench(); renderLoadout(); save();
      }
      return;
    }
  });


  $("file-input").addEventListener("change", (e) => {
    if (e.target.files?.[0]) recognizeFile(e.target.files[0]);
  });
  const stage = document.querySelector(".board-stage");
  stage.addEventListener("dragover", (e) => e.preventDefault());
  stage.addEventListener("drop", (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (f) recognizeFile(f);
  });
  window.addEventListener("paste", (e) => {
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith("image/"));
    if (item) { const f = item.getAsFile(); if (f) recognizeFile(f); }
  });

  $("rank-table-wrap").addEventListener("click", (e) => {
    const apply = e.target.closest("button[data-apply]");
    if (apply) {
      const c = state.comps.find((x) => x.id === apply.dataset.apply);
      if (c) applyComp(c);
      return;
    }
    const tr = e.target.closest("tbody tr[data-id]");
    if (tr) {
      state.expanded = state.expanded === tr.dataset.id ? null : tr.dataset.id;
      renderRank();
      return;
    }
    const th = e.target.closest("th.sortable");
    if (th) {
      const key = th.dataset.sort;
      if (state.sort === key) state.order = state.order === "asc" ? "desc" : "asc";
      else { state.sort = key; state.order = "asc"; }
      loadComps();
    }
  });
}

/* ---------------- 截图识别 ---------------- */

async function recognizeFile(file) {
  $("rec-status").textContent = "识别中…";
  const fd = new FormData();
  fd.append("file", file);
  fd.append("season", state.season);
  try {
    const r = await api("/api/recognize", { method: "POST", body: fd });
    const got = (r.board?.units || []).map((u) => ({ name: u.name, star: u.star || 1, items: u.items || [] }));
    if (r.state === "unavailable") {
      $("rec-status").innerHTML = `<span style="color:var(--warn)">识别后端不可用：${esc(r.engine)}</span>`;
      return;
    }
    if (!got.length) {
      $("rec-status").innerHTML = `<span style="color:var(--warn)">没有识别到弈子，换一张完整对局截图试试</span>`;
      return;
    }
    state.slots = new Array(HEX_COUNT).fill(null);
    state.bench = new Array(BENCH_SIZE).fill(null);
    got.slice(0, HEX_COUNT).forEach((u, i) => { state.slots[i] = u; });
    renderAll(); save();
    $("rec-status").innerHTML = `<span style="color:var(--ok)">识别到 ${got.length} 个弈子 · 平均置信度 ${(r.confidence * 100).toFixed(0)}% · 引擎 ${esc(r.engine)}</span>
      <div class="muted" style="margin-top:3px">星级和装备需要你手动确认</div>`;
  } catch (e) {
    $("rec-status").innerHTML = `<span style="color:var(--err)">识别失败：${esc(e.message)}</span>`;
  }
}

/* ---------------- 推荐 ---------------- */

async function runRecommend() {
  const units = state.slots.filter(Boolean).map((u) => ({ name: u.name, star: u.star || 1, items: u.items || [] }));
  if (!units.length) { toast("先把棋子拖到棋盘上"); return; }
  const body = {
    season: state.season, mode: state.mode,
    units,
    bench: state.bench.filter(Boolean).map((u) => ({ name: u.name, star: u.star || 1, items: u.items || [] })),
    augments: state.augments.slice(),
    owned_items: state.owned.slice(),
    level: Number(state.level), gold: Number(state.gold), stage: String(state.stage), hp: Number(state.hp),
  };
  $("rec-body").className = "";
  $("rec-body").innerHTML = '<div class="muted">计算中…</div>';
  try {
    const r = await api("/api/recommend", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    renderRecommendation(r);
  } catch (e) {
    $("rec-body").innerHTML = `<div class="notice">推荐失败：${esc(e.message)}</div>`;
  }
}

function breakdownBar(label, value, negative) {
  const w = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return `<div class="bd-item">${label} ${w}%<div class="bar"><i style="width:${w}%;${negative ? "background:linear-gradient(90deg,#8a4a4a,#c96a6a)" : ""}"></i></div></div>`;
}

const BD_LABELS = {
  core_units: "核心已就位", trait_fit: "羁绊契合", item_reuse: "装备可复用",
  strength: "榜单强度", augment_fit: "海克斯契合",
  level_fit: "等级匹配", pivot: "转型成本（越低越好）",
};

function renderPriorityItems(list) {
  const box = $("priority-items");
  if (!box) return;
  box.innerHTML = [0, 1, 2].map((i) => {
    const n = list[i];
    if (!n) return `<div class="pr-slot empty"><span>+</span></div>`;
    const info = itemInfo(n);
    return `<div class="pr-slot" title="${esc(n)}">${info.icon ? `<img src="${esc(info.icon)}" alt="">` : esc(String(n).slice(-1))}</div>`;
  }).join("");
}

function renderRecommendation(r) {
  if (!r.matches || !r.matches.length) {
    $("rec-body").innerHTML = `<div class="notice">${esc((r.notes || ["没有匹配到可用阵容"])[0])}</div>`;
    return;
  }
  // 棋盘下方「优先装备」：取第一套推荐阵容里出现最多的装备
  const top = r.matches[0] || {};
  const comp = state.comps.find((c) => c.id === top.comp_id) || state.comps.find((c) => c.name === top.name);
  const prio = [];
  for (const u of (comp?.board || [])) for (const it of (u.items || [])) if (!prio.includes(it)) prio.push(it);
  state.priorityItems = prio.slice(0, 3);
  renderPriorityItems(state.priorityItems);

  const traits = (r.current_traits || []).filter((t) => t.count >= 2)
    .map((t) => `<span class="chip ${t.tier_index != null ? "active" : ""}">${esc(t.name)} ${t.count}${t.tier_index != null ? " · 已激活" : ""}</span>`).join("");

  const cards = r.matches.map((m, i) => {
    const bd = Object.entries(m.breakdown || {}).map(([k, v]) => breakdownBar(BD_LABELS[k] || k, v, k === "pivot")).join("");
    const checks = (m.verification?.checks || []).map((c) =>
      `<span class="check ${c.status}" title="${esc(c.detail)}">${esc(c.name)}${c.status === "pass" ? " ✓" : c.status === "warn" ? " !" : " ✕"}</span>`).join("");
    return `<div class="match-card">
      <div class="match-head">
        <span class="tier ${esc(m.tier || "C")}">${esc(m.tier || "?")}</span>
        <span class="name">#${i + 1} ${esc(m.name)}</span>
        <span class="score">${(m.score * 100).toFixed(0)}%</span>
      </div>
      <div class="breakdown">${bd}</div>
      <ul class="reasons">${(m.reasons || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
      <div class="muted" style="font-size:11px;margin-top:5px">缺核心：${m.missing_units?.length ? esc(m.missing_units.join("、")) : "无"} · 转型成本约 ${m.pivot_cost} 金</div>
      <div class="checks">${checks}</div>
      <div style="margin-top:8px"><button class="apply-btn" data-rec-apply="${esc(m.comp_id || m.name)}">摆到棋盘</button></div>
    </div>`;
  }).join("");

  const a = r.advice || {};
  const adviceHtml = `
    <div class="advice-block"><div class="label">下一步决策</div><div class="value">${esc(a.d_or_level || "—")}</div><div class="muted">${esc(a.d_or_level_reason || "")}</div></div>
    <div class="advice-block"><div class="label">装备合成优先级</div><div>${(a.item_priority || []).map(esc).join("<br>") || "—"}</div></div>
    <div class="advice-block"><div class="label">海克斯联动</div><div>${(a.augments || []).map(esc).join("<br>") || "还没有填海克斯"}</div></div>
    <div class="advice-block"><div class="label">节奏点</div><div>${(a.tempo || []).map(esc).join("<br>") || "—"}</div></div>
    ${(a.pivots || []).length ? `<div class="advice-block"><div class="label">转型方向</div><div>${a.pivots.map((p) => `${esc(p.name)} — ${esc(p.why)}，约 ${p.cost} 金`).join("<br>")}</div></div>` : ""}
    ${(r.notes || []).length ? `<div class="muted" style="font-size:11px">${r.notes.map(esc).join("<br>")}</div>` : ""}`;

  $("rec-body").innerHTML = `
    <div class="muted" style="font-size:11px;margin-bottom:5px">当前羁绊</div>
    <div class="chips">${traits || '<span class="muted">场上还没有成型的羁绊</span>'}</div>
    <div style="height:10px"></div>${cards}
    <h3 style="font-size:13px;margin:12px 0 8px">后续玩法建议</h3>${adviceHtml}`;

  $("rec-body").querySelectorAll("[data-rec-apply]").forEach((btn) => {
    btn.onclick = () => {
      const cid = btn.dataset.recApply;
      const comp = state.comps.find((c) => c.id === cid) || state.comps.find((c) => c.name === cid);
      if (comp) applyComp(comp);
      else toast("这套阵容不在当前榜单里，先刷新数据");
    };
  });
}

/* ---------------- 套用阵容 ---------------- */

const ROLE_FRONT = new Set(["Tank"]);

function unitRole(u) {
  const info = state.unitsByName.get(u.name);
  return (info && info.role) || "";
}

function unitScore(u) {
  const info = state.unitsByName.get(u.name) || {};
  return (u.items ? u.items.length : 0) * 10 + (u.star || 2) * 2 + (6 - (info.cost || 1));
}

// 摆盘顺序：坦克在前、输出按强度从高到低，具体落位交给 layoutBoard
function orderForBoard(units) {
  const tanks = units.filter((u) => ROLE_FRONT.has(unitRole(u)));
  const carry = units.filter((u) => !ROLE_FRONT.has(unitRole(u)))
    .sort((a, b) => unitScore(b) - unitScore(a));
  return tanks.concat(carry);
}

// 摆到棋盘的落位规则（4 行 × 7 列，第 1 行是最前排）：
// 1) 行数按「前排 + 后排」算：坦克占最前面 1 行，输出每行最多 3 个，从最后一排往前铺，不凭空留空行；
// 2) 坦克（Tank）全进最前排，近战顶在前面；
// 3) 输出（AD / AP Carry）坐后排：主 C（装备最多、星级最高、费用最高）压在它那行的正中，其余按强度往两侧排；
// 4) 每行的人连续居中，行内不留空洞。
function layoutBoard(units) {
  const n = units.length;
  if (!n) return [];
  const tanks = units.filter((u) => ROLE_FRONT.has(unitRole(u)));
  const carries = units.filter((u) => !ROLE_FRONT.has(unitRole(u)))
    .sort((a, b) => unitScore(b) - unitScore(a));
  const tankRows = tanks.length ? 1 : 0;
  const carryRows = Math.max(1, Math.ceil(carries.length / 3));
  const rowCount = Math.min(ROWS, tankRows + carryRows);
  const byRow = Array.from({ length: rowCount }, () => []);
  tanks.forEach((u) => byRow[0].push(u));

  const fill = [];
  for (let r = rowCount - 1; r >= tankRows; r--) fill.push(r);
  if (!fill.length) fill.push(0);
  const per = Math.max(1, Math.ceil(carries.length / fill.length));
  let pick = 0;
  carries.forEach((u) => {
    while (pick < fill.length - 1 && byRow[fill[pick]].length >= per) pick++;
    byRow[fill[pick]].push(u);
  });

  const best = carries[0];
  if (best) {
    const arr = byRow.find((row) => row.includes(best));
    if (arr && arr.length >= 3) {
      arr.splice(arr.indexOf(best), 1);
      arr.splice(Math.floor(arr.length / 2), 0, best);
    }
  }

  const seats = [];
  byRow.forEach((arr, r) => {
    const cnt = Math.min(arr.length, HEX_COLS);
    const start = Math.floor((HEX_COLS - cnt) / 2);
    arr.slice(0, cnt).forEach((u, j) => seats.push({ idx: r * HEX_COLS + start + j, unit: u }));
  });
  return seats;
}

// 人口不够时按「先坦克、再按强度保留输出」的次序决定谁上场，其余进备战席
function pickOnBoard(units, cap) {
  const tanks = units.filter((u) => ROLE_FRONT.has(unitRole(u)));
  const carries = units.filter((u) => !ROLE_FRONT.has(unitRole(u)))
    .sort((a, b) => unitScore(b) - unitScore(a));
  // 前排最多占一半人口（五个坦克全顶上去、把主 C 赶去备战席是错的），输出不够时再用坦克补满
  let tankCap = Math.max(1, Math.min(tanks.length, Math.floor(cap / 2)));
  const keepCarries = carries.slice(0, Math.max(0, cap - tankCap));
  tankCap = Math.min(tanks.length, Math.max(tankCap, cap - keepCarries.length));
  const keepTanks = tanks.slice(0, Math.min(tankCap, cap));
  const keep = keepTanks.concat(keepCarries);
  return { keep, spill: units.filter((u) => !keep.includes(u)) };
}

function applyComp(comp) {
  state.slots = new Array(HEX_COUNT).fill(null);
  state.bench = new Array(BENCH_SIZE).fill(null);
  const units = (comp.board || []).filter((u) => state.unitsByName.has(u.name));
  if (!units.length) { toast("这套阵容没有可用的弈子数据"); return; }
  const { keep, spill } = pickOnBoard(units, popCap());   // 不动用户填的等级
  layoutBoard(orderForBoard(keep)).forEach(({ idx, unit: u }) => {
    if (state.slots[idx]) return;
    state.slots[idx] = { name: u.name, star: u.star || 2, items: (u.items || []).slice(0, 3) };
  });
  let benched = 0;
  spill.forEach((u) => {
    const f = benchFree();
    if (f < 0) return;
    state.bench[f] = { name: u.name, star: u.star || 2, items: (u.items || []).slice(0, 3) };
    benched += 1;
  });
  state.selected = null;
  renderAll(); save();
  if (spill.length) {
    toast(`这套要 ${units.length} 人口，你现在 ${state.level} 级只有 ${popCap()} 人口：${benched} 个先放备战席`);
  }
}

/* ---------------- 强度榜 ---------------- */

const COLS = [
  { key: "tier", label: "评级" },
  { key: "name", label: "阵容" },
  { key: "avg_placement", label: "平均排名" },
  { key: "top4_rate", label: "前四率" },
  { key: "win_rate", label: "登顶率" },
  { key: "sample_size", label: "样本" },
];

function metricCell(key, c) {
  if (key === "avg_placement") return `<td class="mono">${num(c.avg_placement)}</td>`;
  if (key === "top4_rate") return `<td class="mono">${pct(c.top4_rate)}</td>`;
  if (key === "win_rate") return `<td class="mono">${pct(c.win_rate)}</td>`;
  return `<td class="mono">${c.sample_size == null ? "—" : c.sample_size >= 1000 ? (c.sample_size / 1000).toFixed(1) + "K" : c.sample_size}</td>`;
}

function renderRank() {
  if (!state.comps.length) {
    $("rank-table-wrap").innerHTML = '<div class="muted" style="font-size:12px">这个赛季/模式暂无榜单数据</div>';
    $("rank-meta").textContent = "";
    return;
  }
  $("rank-meta").textContent = `${state.comps.length} 套 · 排序 ${COLS.find((c) => c.key === state.sort)?.label || state.sort} ${state.order === "asc" ? "↑" : "↓"}`;
  const cols = COLS.filter((c) => c.key === "tier" || c.key === "name" || state.comps.some((x) => x[c.key] != null));
  const head = cols.map((c) => `<th class="sortable" data-sort="${c.key}">${c.label}${state.sort === c.key ? (state.order === "asc" ? " ↑" : " ↓") : ""}</th>`).join("")
    + `<th>核心弈子</th><th>来源</th><th></th>`;
  const rows = state.comps.map((c) => {
    const core = (c.core_units || []).map((u) => esc(u.name)).join("、");
    return `<tr data-id="${esc(c.id)}">
      <td><span class="tier ${esc(c.tier || "C")}">${esc(c.tier || "?")}</span></td>
      <td><strong>${esc(c.name)}</strong></td>
      ${cols.filter((x) => x.key !== "tier" && x.key !== "name").map((x) => metricCell(x.key, c)).join("")}
      <td class="muted">${core}</td>
      <td class="muted" style="font-size:11px">${esc(rankSourceLabel(c.source))}</td>
      <td><button class="apply-btn" data-apply="${esc(c.id)}">摆到棋盘</button></td>
    </tr>` + (state.expanded === c.id ? detailRow(c) : "");
  }).join("");
  $("rank-table-wrap").innerHTML = `<table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}

function detailRow(c) {
  const units = (c.board || []).map((u) => `<span class="mini-unit">${portrait(u.name)}<span>${esc(u.name)}</span><span style="color:var(--gold)">${"★".repeat(u.star || 2)}</span></span>`).join("");
  const traits = (c.traits || []).map((t) =>
    `<div class="trait-row"><span class="${t.tier_index != null ? "trait-hl" : "muted"}">${esc(t.name)}</span>
      <span class="mono">${t.count}</span>${t.tier_index != null ? '<span class="badge live">已激活</span>' : ""}</div>`).join("");
  const items = Object.entries(c.items || {}).map(([u, list]) =>
    `<div class="trait-row"><span>${esc(u)}</span><span class="muted">${list.map(esc).join(" / ") || "—"}</span></div>`).join("");
  const variants = (c.variants || []).map((v) => `<div class="trait-row muted">${esc(v.label || "")} ${esc(v.change || "")}</div>`).join("");
  const link = c.source_url ? `<a href="${esc(c.source_url)}" target="_blank" rel="noreferrer">查看测评原文</a>` : "";
  return `<tr class="detail-row"><td colspan="9">
    <div class="detail-grid">
      <div><h4>人口构成</h4><div class="board-units">${units || "—"}</div></div>
      <div><h4>羁绊</h4>${traits || "—"}</div>
      <div><h4>推荐装备</h4>${items || "—"}</div>
      <div><h4>备注</h4>${variants || '<span class="muted">—</span>'}
        <div class="muted" style="font-size:11px;margin-top:5px">${esc(c.note || "")}</div>
        <div style="margin-top:5px">${link}</div></div>
    </div>
  </td></tr>`;
}

/* ---------------- 持久化 / 运维 ---------------- */

function save() {
  try {
    localStorage.setItem("jcc-board-v2", JSON.stringify({
      season: state.season, mode: state.mode,
      slots: state.slots, bench: state.bench,
      level: state.level, gold: state.gold, stage: state.stage, hp: state.hp,
      owned: state.owned, augments: state.augments,
    }));
  } catch (e) {}
}

function restore() {
  try {
    const raw = localStorage.getItem("jcc-board-v2");
    if (!raw) return;
    const b = JSON.parse(raw);
    if (b.season !== state.season) return;
    if (b.level != null) state.level = b.level;
    if (b.gold != null) state.gold = b.gold;
    if (b.stage) state.stage = b.stage;
    if (b.hp != null) state.hp = b.hp;
    if (Array.isArray(b.owned)) state.owned = b.owned.filter((n) => state.items.some((i) => i.name === n));
    if (Array.isArray(b.augments)) state.augments = b.augments.slice(0, 3);   // 列表到达后再校验
    if (Array.isArray(b.slots)) {
      state.slots = b.slots.slice(0, HEX_COUNT).map((u) => (u && state.unitsByName.has(u.name) ? u : null));
      while (state.slots.length < HEX_COUNT) state.slots.push(null);
    }
    if (Array.isArray(b.bench)) {
      state.bench = b.bench.slice(0, BENCH_SIZE).map((u) => (u && state.unitsByName.has(u.name) ? u : null));
      while (state.bench.length < BENCH_SIZE) state.bench.push(null);
    }
  } catch (e) {}
}

async function doRefresh() {
  const btn = $("refresh-btn");
  btn.disabled = true;
  btn.textContent = "刷新中…";
  try {
    await api("/api/admin/refresh", { method: "POST" });
    state.seasons = await api("/api/seasons");
    renderModeSelect();
    await loadSeason(state.season, state.mode);
    await loadComps();
  } catch (e) {
    alert("刷新失败：" + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "刷新数据";
  }
}

init();
