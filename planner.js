// ---- Route planner and tree shade (loaded after the main script; uses its globals) ----
// Plans a run from 我的位置 to a destination over the OpenStreetMap walking graph (data/walk_net.js).
// Each edge's cost = length x (1 + 1.5 x mean penalty of the preferences the runner switched on), so a
// recommended route can be at most about 2.5x "longer" in cost than it is in metres; the shortest route
// (length only) is shown next to it for comparison. Every penalty comes from a dataset already on the map:
//   空氣  AQI estimated at the edge (IDW of the 12 stations, same as the surface), scaled to that hour's station range
//   樹蔭  street + park trees within TREE_NEAR_M of the edge, per 100 m (tree density stands in for shade)
//   人行道 share of the edge with a sidewalk polygon within 20 m; car-free paths count as fully walkable
//   車流  measured detector volume when the edge is on a measured stretch, otherwise ESTIMATED from road class
//   人潮  boardings + alightings at MRT stations within MRT_PLAN_M
//   商圈  open night markets / vendor zones and traditional markets within SHOP_PLAN_M
const NET = window.WALK_NET || { V: [], E: [], names: [''], base: [121.40, 24.95], scale: 1e-6, missing: true }, TR = window.TREES;
const TREE_NEAR_M = 12, TREE_CELL = 0.0003, SHOP_PLAN_M = 80, MRT_PLAN_M = 150, VD_PLAN_M = 25, SAMPLE_PLAN_M = 25;
const CLASS_CAR = [0, 0.1, 0.3, 0.5, 0.7];          // road-class stand-in for car volume where nothing is measured
const CLASS_NAME_ZH = ['無車步道', '巷弄', '次要道路', '幹道', '主要幹道'], CLASS_NAME_EN = ['car-free path', 'lane', 'minor road', 'arterial', 'major arterial'];
const CLASS_NAME = new Proxy(CLASS_NAME_ZH, { get: (t, k) => (LANG === 'en' ? CLASS_NAME_EN : CLASS_NAME_ZH)[k] });
const pref = (k, zh, en) => ({ k, get n() { return L(zh, en); } });
const PREFS = [
  pref('air', '空氣較好', 'Cleaner air'), pref('shade', '樹蔭多', 'More shade'), pref('walk', '有人行道', 'Sidewalks'),
  pref('car', '避開車多', 'Avoid traffic'), pref('crowd', '避開人潮', 'Avoid crowds'), pref('shop', '避開商圈', 'Avoid markets')];
const PLACE_TYPE_EN = { '捷運': 'MRT', '跑步場地': 'running spot', '公園': 'park', '公園綠地': 'park', '行政區中心': 'district centre', '夜市／攤販': 'night market', '市場': 'market', '道路': 'road' };
const PLAN = { start: null, end: null, endName: '', prefs: new Set(['air', 'shade', 'walk', 'car']), res: null, sel: 'rec' };
// keep fitted routes clear of the floating cards (desktop) or the drawer (phone)
function mapPadding() {
  if (matchMedia('(max-width:760px)').matches) return { top: (document.getElementById('phoneRoute').offsetHeight || 120) + 24, bottom: 110, left: 30, right: 30 };
  const open = id => !document.getElementById('app').classList.contains(id === 'leftPanel' ? 'leftClosed' : 'rightClosed');
  const tiles = document.getElementById("nowWrap").offsetWidth;     // the 2x2 tiles sit on the map next to the left card
  return { top: 80, bottom: 190, left: (open("leftPanel") ? document.getElementById("leftPanel").offsetWidth + 14 : 0) + tiles + 40,
    right: (open('rightPanel') ? document.getElementById('rightPanel').offsetWidth + 14 : 0) + 60 };
}

const mPerDeg = lat => [111320 * Math.cos(lat * Math.PI / 180), 110540];
const KX = mPerDeg(25.05)[0], KY = 110540;
const dM = (a, b) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY);

// ---- trees: flat integer arrays -> coordinates + a grid index ----
const TREE = (() => {
  const s = TR.scale, [bx, by] = TR.base, n = (TR.street.length + TR.park.length) / 2;
  const x = new Float64Array(n), y = new Float64Array(n); let i = 0;
  for (const arr of [TR.street, TR.park]) for (let j = 0; j < arr.length; j += 2, i++) { x[i] = bx + arr[j] * s; y[i] = by + arr[j + 1] * s; }
  const grid = new Map();
  for (let k = 0; k < n; k++) { const key = Math.floor(x[k] / TREE_CELL) + ',' + Math.floor(y[k] / TREE_CELL); (grid.get(key) || grid.set(key, []).get(key)).push(k); }
  return { x, y, n, nStreet: TR.street.length / 2, grid };
})();
function treesGeo() {
  const f = new Array(TREE.n);
  for (let k = 0; k < TREE.n; k++) f[k] = { type: 'Feature', geometry: { type: 'Point', coordinates: [TREE.x[k], TREE.y[k]] }, properties: { p: k >= TREE.nStreet ? 1 : 0 } };
  return { type: 'FeatureCollection', features: f };
}
function treesNear(pt, r, out) {
  const gx = Math.floor(pt[0] / TREE_CELL), gy = Math.floor(pt[1] / TREE_CELL), R = Math.ceil(r / 30);
  for (let dx = -R; dx <= R; dx++) for (let dy = -R; dy <= R; dy++)
    for (const k of TREE.grid.get((gx + dx) + ',' + (gy + dy)) || [])
      if (Math.hypot((TREE.x[k] - pt[0]) * KX, (TREE.y[k] - pt[1]) * KY) <= r) out.add(k);
  return out;
}

// ---- the walking graph ----
let G = null;
function buildGraph() {
  const s = NET.scale, [bx, by] = NET.base, n = NET.V.length / 2;
  const vx = new Float64Array(n), vy = new Float64Array(n);
  for (let i = 0; i < n; i++) { vx[i] = bx + NET.V[2 * i] * s; vy[i] = by + NET.V[2 * i + 1] * s; }
  // the download is a bounding box: keep only edges touching Taipei City, judged on a ~200 m cell mask
  // (cell centre inside a district polygon), so the plan never relies on areas with no sidewalk / tree / air data
  const mask = new Map(), inCity = v => { const key = Math.floor(vx[v] / 0.002) + ',' + Math.floor(vy[v] / 0.002);
    if (!mask.has(key)) mask.set(key, inTaipei([(Math.floor(vx[v] / 0.002) + 0.5) * 0.002, (Math.floor(vy[v] / 0.002) + 0.5) * 0.002]) || inTaipei([vx[v], vy[v]]));
    return mask.get(key); };
  const edges = [], E = NET.E, adj = Array.from({ length: n }, () => []); let dropped = 0;
  for (let i = 0; i < E.length;) {
    const a = E[i], b = E[i + 1], c = E[i + 2], nm = E[i + 3], k = E[i + 4], coords = [[vx[a], vy[a]]];
    for (let j = 0; j < k; j++) coords.push([bx + E[i + 5 + 2 * j] * s, by + E[i + 6 + 2 * j] * s]);
    coords.push([vx[b], vy[b]]); i += 5 + 2 * k;
    if (!inCity(a) && !inCity(b)) { dropped++; continue; }
    let len = 0; for (let j = 1; j < coords.length; j++) len += dM(coords[j - 1], coords[j]);
    const id = edges.length; edges.push({ a, b, c, nm, coords, len, st: null });
    adj[a].push(id); adj[b].push(id);
  }
  // connected components: snap only to the largest one, so a tiny unconnected path never traps the search
  const comp = new Int32Array(n).fill(-1), sizes = [];
  for (let v = 0; v < n; v++) {
    if (comp[v] >= 0) continue;
    const id = sizes.length, stack = [v]; comp[v] = id; let size = 0;
    while (stack.length) { const u = stack.pop(); size++; for (const e of adj[u]) { const w = edges[e].a === u ? edges[e].b : edges[e].a; if (comp[w] < 0) { comp[w] = id; stack.push(w); } } }
    sizes.push(size);
  }
  const main = sizes.indexOf(Math.max(...sizes)), vgrid = new Map(), CELL = 0.002;
  for (let v = 0; v < n; v++) if (comp[v] === main) { const key = Math.floor(vx[v] / CELL) + ',' + Math.floor(vy[v] / CELL); (vgrid.get(key) || vgrid.set(key, []).get(key)).push(v); }
  G = { vx, vy, n, edges, adj, vgrid, CELL, mainSize: sizes[main], dropped };
}
function snap(pt) {
  const gx = Math.floor(pt[0] / G.CELL), gy = Math.floor(pt[1] / G.CELL); let best = -1, bd = Infinity;
  for (let R = 1; R <= 4 && best < 0; R++)
    for (let dx = -R; dx <= R; dx++) for (let dy = -R; dy <= R; dy++)
      for (const v of G.vgrid.get((gx + dx) + ',' + (gy + dy)) || []) { const d = dM(pt, [G.vx[v], G.vy[v]]); if (d < bd) { bd = d; best = v; } }
  return best < 0 ? null : { v: best, d: bd };
}

// ---- per-edge attributes: static ones once, hour-dependent ones per plan ----
let vdIndex = null;
function vdNear(pt) {
  if (!vdIndex) {
    vdIndex = new Map();
    for (const [id, lines] of Object.entries(window.VD_ROADS.lines)) for (const l of lines) for (const p of l) {
      const key = Math.floor(p[0] / 0.0005) + ',' + Math.floor(p[1] / 0.0005); (vdIndex.get(key) || vdIndex.set(key, []).get(key)).push([p, id]);
    }
  }
  const gx = Math.floor(pt[0] / 0.0005), gy = Math.floor(pt[1] / 0.0005); let best = null, bd = VD_PLAN_M;
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const [p, id] of vdIndex.get((gx + dx) + ',' + (gy + dy)) || []) { const d = dM(pt, p); if (d <= bd) { bd = d; best = id; } }
  return best;
}
const VD_BY_ID = Object.fromEntries(V.vds.map(s => [s.id, s]));

// ---- 商圈 streets: a night market is a street, not a point. The street names are read from each vendor zone's
// name and its 範圍 text, then matched to OSM edges of the same name within MARKET_STREET_M of the zone's point.
//   name:  any road in the name (饒河街觀光夜市 -> 饒河街), and "X夜市" -> X路 / X街 (寧夏夜市 -> 寧夏路)
//   範圍:  only alley-level roads (…巷 / …弄; 公館夜市 -> 羅斯福路四段90巷、108巷) or a range that is a single road
//          (饒河街); "A至B間" style text names the cross streets, so plain roads there are not taken.
const MARKET_STREET_M = 400, SHOP_W = 3;
const CN = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const normRoad = s => s.replace(/台/g, '臺').replace(/(\d)段/g, (m, d) => CN[+d] + '段').replace(/\s/g, '');
const ROAD_RE = /^[一-鿿]{1,5}?(?:路|街|大道)(?:[一二三四五六七八九十]段)?(?:\d+巷)?(?:\d+弄)?$/;
function marketStreets(v) {
  const out = new Set();
  const pieces = t => normRoad(t).replace(/臺北市|[一-鿿]{2}區/g, '').split(/[至與及、，,()（）〈〉\s]|之間|的|一帶|附近/)
    .map(p => p.replace(/(內|口|間|止|前|側|旁|兩側|號.*|\d+號)$/, '')).filter(Boolean);
  const nameRoads = pieces(v.name.replace(/[(（].*?[)）]/g, '')).filter(p => ROAD_RE.test(p));
  nameRoads.forEach(r => out.add(r));
  const nm = v.name.replace(/[(（].*?[)）]/g, '').match(/^([一-鿿]{2,3}?)(?:觀光)?夜市$/);
  if (nm && !/[路街]$/.test(nm[1])) { out.add(nm[1] + "路"); out.add(nm[1] + "街"); }
  // "基河路(文林路至士林市場間之路段)": a road followed by its own extent in brackets is a market street
  for (const m of normRoad(v.range).matchAll(/(?:^|[，,、；;：:\s])([一-鿿]{1,5}?(?:路|街)(?:[一二三四五六七八九十]段)?)[（(]/g)) out.add(m[1]);
  const rp = pieces(v.range); let base = '';
  for (const p of rp) {
    const full = /^\d+巷/.test(p) && base ? base + p : p;     // "羅斯福路四段90巷及108巷": 108巷 inherits the road
    const m = full.match(/^(.*?(?:路|街|大道)(?:[一二三四五六七八九十]段)?)/); if (m) base = m[1];
    if (ROAD_RE.test(full) && (/巷|弄/.test(full) || rp.length === 1)) out.add(full);
  }
  return out;
}
const MARKET_NAMES = new Map();      // street name -> vendor zones that occupy it
for (const v of P.vendors) for (const r of marketStreets(v)) (MARKET_NAMES.get(r) || MARKET_NAMES.set(r, []).get(r)).push(v);
function samplesOf(e) {
  const out = [];
  for (let j = 1; j < e.coords.length; j++) {
    const a = e.coords[j - 1], b = e.coords[j], k = Math.max(1, Math.round(dM(a, b) / SAMPLE_PLAN_M));
    for (let i = 0; i < k; i++) out.push([a[0] + (b[0] - a[0]) * (i + 0.5) / k, a[1] + (b[1] - a[1]) * (i + 0.5) / k]);
  }
  return out;
}
function edgeStatic(e) {
  if (e.st) return e.st;
  if (!walkIndex) buildWalkIndex();
  const smp = samplesOf(e), trees = new Set();
  let walk = 0;
  for (const p of smp) { if (e.c === 0 || nearestWalkKind(p)) walk++; treesNear(p, TREE_NEAR_M, trees); }
  const mid = smp[Math.floor(smp.length / 2)];
  const near = (arr, r) => arr.filter(o => smp.some(p => Math.hypot((o.lon - p[0]) * KX, (o.lat - p[1]) * KY) <= r));
  const bb = [mid[0], mid[1]], cheap = o => Math.abs(o.lon - bb[0]) * KX < e.len / 2 + SHOP_PLAN_M + 50 && Math.abs(o.lat - bb[1]) * KY < e.len / 2 + SHOP_PLAN_M + 50;
  e.st = { mid, walk: walk / smp.length, trees: [...trees],
    vendors: near(P.vendors.filter(cheap), SHOP_PLAN_M), markets: near(P.markets.filter(cheap), SHOP_PLAN_M),
    mrt: M.stations.filter(s => dM(mid, [s.lon, s.lat]) <= MRT_PLAN_M + e.len / 2),
    vd: e.c >= 2 ? vdNear(mid) : null,
    marketOn: e.nm ? (MARKET_NAMES.get(normRoad(NET.names[e.nm])) || []).filter(v => dM(mid, [v.lon, v.lat]) <= MARKET_STREET_M) : [] };
  return e.st;
}
function edgeDyn(e, ctx) {
  const st = edgeStatic(e);
  if (e.dyn && e.dyn.key === ctx.key) return e.dyn;
  const aqi = idwAt(st.mid, ctx.dt, 'AQI', ctx.h);
  const vv = st.vd ? vdAt(VD_BY_ID[st.vd], ctx.dt, ctx.h) : null;
  const crowd = st.mrt.reduce((n, s) => n + (mrtAt(s, ctx.dt, ctx.h)?.total || 0), 0);
  const shopsOpen = st.vendors.filter(v => vendorOpen(v, ctx.dt, ctx.h)).length + st.markets.length;
  const marketOpen = st.marketOn.filter(v => vendorOpen(v, ctx.dt, ctx.h));      // on the market street while it is open
  const per100 = st.trees.length / Math.max(e.len, 10) * 100;
  e.dyn = { key: ctx.key, aqi, vol: vv ? vv.vol : null, crowd, shopsOpen, marketOpen, per100,
    pen: {
      air: aqi === null ? 0.5 : Math.max(0, Math.min(1, (aqi - ctx.aqiLo) / Math.max(1, ctx.aqiHi - ctx.aqiLo))),
      shade: 1 - Math.min(1, per100 / 8),
      walk: 1 - st.walk,
      car: vv ? Math.min(1, vv.vol / 1510) : CLASS_CAR[e.c],
      crowd: Math.min(1, crowd / 8000),
      shop: marketOpen.length ? 1 : Math.min(1, shopsOpen / 3) } };
  return e.dyn;
}

// ---- A* (heuristic = straight-line metres, admissible because every multiplier is >= 1) ----
function astar(s, t, costOf) {
  const g = new Float64Array(G.n).fill(Infinity), via = new Int32Array(G.n).fill(-1), done = new Uint8Array(G.n);
  const heap = [], h = v => dM([G.vx[v], G.vy[v]], [G.vx[t], G.vy[t]]);
  const push = (v, f) => { heap.push([f, v]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  g[s] = 0; push(s, h(s)); let visited = 0;
  while (heap.length) {
    const [, u] = pop(); if (done[u]) continue; done[u] = 1; visited++;
    if (u === t) break;
    for (const id of G.adj[u]) {
      const e = G.edges[id], w = e.a === u ? e.b : e.a; if (done[w]) continue;
      const ng = g[u] + costOf(e); if (ng < g[w]) { g[w] = ng; via[w] = id; push(w, ng + h(w)); }
    }
  }
  if (!isFinite(g[t])) return null;
  const path = []; for (let v = t; v !== s;) { const id = via[v], e = G.edges[id]; path.push({ id, fwd: e.b === v }); v = e.b === v ? e.a : e.b; }
  return { path: path.reverse(), visited };
}
function pathCoords(p) {
  const out = [];
  for (const { id, fwd } of p.path) { const c = fwd ? G.edges[id].coords : [...G.edges[id].coords].reverse(); out.push(...(out.length ? c.slice(1) : c)); }
  return out;
}
function pathStats(p, ctx) {
  let len = 0, aq = 0, aqW = 0, walk = 0, big = 0, busyCar = 0, measured = 0, marketLen = 0; const trees = new Set(), vend = new Set(), mk = new Set(), mrt = new Set();
  for (const { id } of p.path) {
    const e = G.edges[id], st = edgeStatic(e), d = edgeDyn(e, ctx);
    len += e.len; walk += st.walk * e.len; if (e.c >= 3) big += e.len;
    if (d.aqi !== null) { aq += d.aqi * e.len; aqW += e.len; }
    if (d.vol !== null) { measured += e.len; if (d.vol >= 880) busyCar += e.len; }
    if (d.marketOpen.length) { marketLen += e.len; d.marketOpen.forEach(v => vend.add(v)); }
    st.trees.forEach(k => trees.add(k)); st.vendors.forEach(v => vend.add(v)); st.markets.forEach(v => mk.add(v)); st.mrt.forEach(s => mrt.add(s));
  }
  const openV = [...vend].filter(v => vendorOpen(v, ctx.dt, ctx.h));
  const busyMrt = [...mrt].map(s => ({ s, f: mrtAt(s, ctx.dt, ctx.h) })).filter(o => o.f && o.f.total >= 3000);
  return { len, aqi: aqW ? aq / aqW : null, walk: walk / len, trees: trees.size, per100: trees.size / len * 100,
    big: big / len, busyCar: busyCar / len, measured: measured / len, shops: openV.length + mk.size, openV, markets: [...mk], busyMrt, marketLen };
}

// ---- warm-up: analysing an edge (sidewalks, trees, shops…) takes ~0.25 ms, so once 我的位置 is set the edges
// around it are analysed in small background chunks, nearest first; a plan then only computes what is left.
const WARM_M = 4000;
let warmTimer = null;
function warmAround(pt) {
  if (NET.missing || !pt) return;
  clearTimeout(warmTimer);
  warmTimer = setTimeout(() => {
    if (!G) buildGraph();
    const order = [];
    for (let i = 0; i < G.edges.length; i++) { const e = G.edges[i]; if (e.st) continue; const d = dM(e.coords[0], pt); if (d < WARM_M) order.push([d, i]); }
    order.sort((a, b) => a[0] - b[0]);
    let k = 0;
    const step = () => { const t = performance.now(); while (k < order.length && performance.now() - t < 25) edgeStatic(G.edges[order[k++][1]]);
      if (k < order.length) warmTimer = setTimeout(step, 20); };
    step();
  }, 50);
}

// ---- planning ----
function planCtx() {
  const vals = D.stations.map(s => valueAt(s, state.dt, 'AQI', state.hour)[0]).filter(v => v !== null);
  return { dt: state.dt, h: state.hour, se: state.season, key: state.dt + state.hour + state.season, aqiLo: Math.min(...vals), aqiHi: Math.max(...vals) };
}
// edge cost for the recommended route. 避開商圈 is weighted on its own (not averaged with the others): an open market street costs SHOP_W x its length
function prefCost(ctx, keys) {
  const soft = keys.filter(k => k !== 'shop'), shopOn = keys.includes('shop');
  return e => { const p = edgeDyn(e, ctx).pen;
    return e.len * (1 + (soft.length ? 1.5 * soft.reduce((n, k) => n + p[k], 0) / soft.length : 0) + (shopOn ? SHOP_W * p.shop : 0)); };
}
// re-routing during a run: from where the runner is to the same finish, with the same conditions; null if no walkable way
function planPath(from, to) {
  if (NET.missing) return null;
  if (!G) buildGraph();
  const a = snap(from), b = snap(to); if (!a || !b) return null;
  if (a.v === b.v) return [from, to];
  const keys = [...PLAN.prefs], p = astar(a.v, b.v, keys.length ? prefCost(planCtx(), keys) : e => e.len);
  if (!p) return null;
  const c = pathCoords(p); c.unshift(from); c.push(to); return c;
}
function runPlan() {
  const out = document.getElementById('planOut');
  if (NET.missing) { out.innerHTML = `<div class="warn">${L('缺少路網資料（data/walk_net.js），無法自動規劃。', 'The walking network (data/walk_net.js) is missing, so routes cannot be planned.')}</div>`; return; }
  if (!state.myLoc || !PLAN.end) { out.innerHTML = `<div class="warn">${!state.myLoc ? L('請先設定起點（我的位置）', 'Set a start (my location) first') : L('請先設定終點', 'Set a finish first')}</div>`; return; }
  out.innerHTML = `<div class="note">${L('計算中…（第一次需要建立路網，約 1–3 秒）', 'Calculating… (the first time builds the network, about 1–3 s)')}</div>`;
  setTimeout(() => {
    const t0 = performance.now();
    if (!G) buildGraph();
    const a = snap(state.myLoc), b = snap(PLAN.end);
    if (!a || !b) { out.innerHTML = `<div class="warn">${L('起點或終點附近 800 m 內找不到可步行的道路，請換一個點。', 'No walkable road within 800 m of the start or finish; pick another point.')}</div>`; return; }
    if (a.v === b.v) { out.innerHTML = `<div class="warn">${L('起點和終點太近了，請把終點設遠一點。', 'The start and finish are too close; move the finish further away.')}</div>`; return; }
    const ctx = planCtx(), keys = [...PLAN.prefs];
    const shortest = astar(a.v, b.v, e => e.len);
    let rec = keys.length ? astar(a.v, b.v, prefCost(ctx, keys)) : shortest;
    if (!shortest || !rec) { out.innerHTML = `<div class="warn">${L('找不到相連的路徑。', 'No connected path found.')}</div>`; return; }
    PLAN.res = { ctx, keys, snapM: [a.d, b.d], short: { p: shortest, coords: pathCoords(shortest), stats: pathStats(shortest, ctx) },
      rec: { p: rec, coords: pathCoords(rec), stats: pathStats(rec, ctx) }, ms: Math.round(performance.now() - t0) };
    PLAN.res.rec.coords.unshift(state.myLoc); PLAN.res.rec.coords.push(PLAN.end);
    PLAN.res.short.coords.unshift(state.myLoc); PLAN.res.short.coords.push(PLAN.end);
    PLAN.sel = 'rec';
    refreshPlan(); renderPlan();
    const bounds = PLAN.res.rec.coords.concat(PLAN.res.short.coords).reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(state.myLoc, state.myLoc));
    map.fitBounds(bounds, { padding: mapPadding(), duration: 600 });
  }, 30);
}
// ---- results: two route cards (3 headline numbers + one line on what the recommendation gains); full table on demand ----
const fmtKm = m => (m / 1000).toFixed(2);
function gainsOf(a, b) {             // the recommended route (a) against the shortest (b), in plain words
  const out = [], pct = x => Math.round(x * 100), dl = a.len - b.len;
  out.push(dl > 20 ? L(`多 ${fmtKm(dl)} km`, `${fmtKm(dl)} km longer`) : L('距離幾乎一樣', 'about the same distance'));
  if (b.busyCar - a.busyCar >= 0.05) out.push(L(`避開 ${pct(b.busyCar - a.busyCar)}% 車多路段`, `${pct(b.busyCar - a.busyCar)}% less heavy traffic`));
  if (b.big - a.big >= 0.05) out.push(L(`少走 ${pct(b.big - a.big)}% 幹道`, `${pct(b.big - a.big)}% less on arterials`));
  if (b.marketLen - a.marketLen >= 50) out.push(L(`避開 ${Math.round(b.marketLen - a.marketLen)} m 夜市街道`, `avoids ${Math.round(b.marketLen - a.marketLen)} m of night-market street`));
  if (a.per100 - b.per100 >= 1) out.push(L(`樹多 ${(a.per100 - b.per100).toFixed(1)} 棵／100 m`, `${(a.per100 - b.per100).toFixed(1)} more trees per 100 m`));
  if (a.walk - b.walk >= 0.05) out.push(L(`人行道多 ${pct(a.walk - b.walk)}%`, `${pct(a.walk - b.walk)}% more sidewalk`));
  if (a.aqi !== null && b.aqi !== null && b.aqi - a.aqi >= 0.5) out.push(L(`AQI 低 ${(b.aqi - a.aqi).toFixed(1)}`, `AQI ${(b.aqi - a.aqi).toFixed(1)} lower`));
  return out;
}
function routeCard(k, s, title, badge, sum) {
  const sel = PLAN.sel === k;
  return `<div class="rcard${sel ? ' sel' : ''}" data-k="${k}" role="button" tabindex="0" aria-pressed="${sel}" title="${L('點一下在地圖上顯示這條路線', 'Click to show this route on the map')}">
    <div class="hd"><span class="swatch ${k}" data-k="${k}" style="background:${routeColours(k)?.mean || '#9aa0a6'}" title="${L('顏色＝這條路線在目前時段的空氣（綠、黃、紅）', 'Colour = air on this route at the selected hour (green / yellow / red)')}"></span>${title}${badge ? `<span class="badge">${badge}</span>` : ''}</div>
    <div class="stats"><div><b>${fmtKm(s.len)}<small>km</small></b><span>${L('距離', 'Distance')}</span></div>
      <div><b>${s.aqi === null ? '—' : s.aqi.toFixed(0)}</b><span>${L('平均 AQI', 'Mean AQI')}</span></div>
      <div><b>${s.per100.toFixed(1)}</b><span>${L('樹／100 m', 'Trees/100 m')}</span></div></div>
    ${sum ? `<div class="sum">${sum}</div>` : ''}
    <button class="use" data-use="${k}">${L('用這條跑', 'Run this one')}</button></div>`;
}
function renderPlan() {
  const out = document.getElementById('planOut'), R = PLAN.res;
  if (!R) { out.innerHTML = ''; return; }
  const a = R.rec.stats, b = R.short.stats, pct = x => Math.round(x * 100) + '%', same = R.rec.p.path.map(x => x.id).join() === R.short.p.path.map(x => x.id).join();
  // [label, rec, short, rec value, short value, lower is better?]
  const tr = L(' 棵', ''), st = L(' 站', ''), pl = L(' 處', '');
  const rows = [
    [L('距離', 'Distance'), fmtKm(a.len) + ' km', fmtKm(b.len) + ' km', a.len, b.len, true],
    [L('平均 AQI（推估）', 'Mean AQI (estimate)'), a.aqi === null ? '—' : a.aqi.toFixed(1), b.aqi === null ? '—' : b.aqi.toFixed(1), a.aqi, b.aqi, true],
    [L('旁有人行道或無車步道', 'Sidewalk or car-free path alongside'), pct(a.walk), pct(b.walk), a.walk, b.walk, false],
    [L('樹蔭（每 100 m 樹木）', 'Shade (trees per 100 m)'), a.per100.toFixed(1) + tr, b.per100.toFixed(1) + tr, a.per100, b.per100, false],
    [L('走幹道的比例', 'Share on arterials'), pct(a.big), pct(b.big), a.big, b.big, true],
    [L('車多路段（實測 ≥ 880 輛／時）', 'Heavy traffic (measured ≥ 880 veh/h)'), pct(a.busyCar), pct(b.busyCar), a.busyCar, b.busyCar, true],
    [L('經過熱鬧捷運站（≥ 3,000 人次／時）', 'Busy MRT stations passed (≥ 3,000 people/h)'), a.busyMrt.length + st, b.busyMrt.length + st, a.busyMrt.length, b.busyMrt.length, true],
    [L('經過商圈市集（營業中）', 'Open markets passed'), a.shops + pl, b.shops + pl, a.shops, b.shops, true],
    [L('走在營業中的夜市街道', 'On open night-market streets'), Math.round(a.marketLen) + ' m', Math.round(b.marketLen) + ' m', a.marketLen, b.marketLen, true]];
  const mark = (x, y, low) => x === null || y === null || Math.abs(x - y) < 1e-9 ? '' : ((x < y) === low ? ' class="better"' : '');
  const stale = R.ctx.dt !== state.dt || R.ctx.h !== state.hour || R.ctx.se !== state.season;
  const sep = L('、', ', '), openD = [...out.querySelectorAll('details.more')].map(d => d.open);
  const classes = CLASS_NAME.map((n, i) => `${n} ${CLASS_CAR[i]}`).join(sep);
  out.innerHTML = `<div class="note" style="margin-top:12px">${L('依', 'For')} <b>${DT(R.ctx.dt)} ${hh(R.ctx.h)}</b>${L(' 計算', '')}・${R.keys.length ? R.keys.map(k => PREFS.find(p => p.k === k).n).join(sep) : L('未選偏好（等於最短）', 'no preferences (same as shortest)')}</div>
    ${stale ? `<div class="warn" style="font-size:12.5px">${L(`時間軸已換到 ${DT(state.dt)} ${hh(state.hour)}，按「規劃路線」重新計算。`, `The time bar is now at ${DT(state.dt)} ${hh(state.hour)}; press “Plan route” to recalculate.`)}</div>` : ''}
    ${routeCard('rec', a, L('推薦路線', 'Recommended'), R.keys.length ? L('依你的偏好', 'your preferences') : '', same ? L('和最短路線相同。', 'Same as the shortest route.') : gainsOf(a, b).join(L('，', ', ')) + L('。', '.'))}
    ${same ? '' : routeCard('short', b, L('最短路線', 'Shortest'), '', L('只看距離，不考慮其他條件。', 'Distance only; nothing else considered.'))}
    <details class="more"${openD[0] ? ' open' : ''}><summary>${L('看全部指標', 'All measures')}</summary>
      <table class="cmp"><thead><tr><th></th><th><span class="swatch rec" style="background:${routeColours('rec')?.mean || '#9aa0a6'}"></span> ${L('推薦', 'Rec.')}</th><th><span class="swatch short" style="background:${routeColours('short')?.mean || '#9aa0a6'}"></span> ${L('最短', 'Shortest')}</th></tr></thead>
      <tbody>${rows.map(r => `<tr><td>${r[0]}</td><td${mark(r[3], r[4], r[5])}>${r[1]}</td><td${mark(r[4], r[3], r[5])}>${r[2]}</td></tr>`).join('')}</tbody></table></details>
    <details class="more"${openD[1] ? ' open' : ''}><summary>${L('怎麼算的', 'How it works')}</summary><div class="note" style="margin-top:6px">${LANG === 'en' ? `
      Network: OpenStreetMap walkable ways (${G.edges.length.toLocaleString()} edges). The start and finish each snap to the nearest junction (${Math.round(R.snapM[0])} m / ${Math.round(R.snapM[1])} m).
      The recommended route gives every edge a cost = length × (1 + 1.5 × the mean penalty of the items you ticked), so it avoids high-penalty edges without a long detour.
      “Avoid markets” is scored on its own, not averaged: open night-market streets (streets named in each vendor zone’s name and area text, matched to same-name edges within ${MARKET_STREET_M} m of the market) cost an extra ${SHOP_W} × their length; other edges are penalised by the number of open markets within ${SHOP_PLAN_M} m.
      AQI is estimated from the 12 stations by distance, not measured along the route; shade is the count of street and park trees within ${TREE_NEAR_M} m, not measured shade.
      Where there is no vehicle detector, traffic is estimated from the road class (${classes}). Computed in ${R.ms} ms.` : `
      路網：OpenStreetMap 可步行道路（${G.edges.length.toLocaleString()} 段）。起點、終點各接到最近的路口（${Math.round(R.snapM[0])} m／${Math.round(R.snapM[1])} m）。
      推薦路線讓每一段的「成本」＝長度 ×（1 ＋ 1.5 × 你勾選項目的平均扣分），所以會在不繞太遠的前提下避開扣分高的路段。
      「避開商圈」另外計分、不和其他項目平均：營業中的夜市街道（從攤販集中場的名稱與範圍說明找出的街道，距夜市 ${MARKET_STREET_M} m 內的同名路段）成本再加 ${SHOP_W} 倍長度；其他路段依 ${SHOP_PLAN_M} m 內營業中的商圈市集數量扣分。
      AQI 由 12 個測站依距離推估，不是沿線實測；樹蔭用行道樹＋公園樹木 ${TREE_NEAR_M} m 內的棵數代表，不是實測遮蔭；
      沒有車輛偵測器的路段，車流改用道路等級估計（${classes}）。計算 ${R.ms} ms。`}</div></details>`;
  out.querySelectorAll('.rcard').forEach(c => {
    const pick = () => { if (PLAN.sel !== c.dataset.k) { PLAN.sel = c.dataset.k; refreshPlan(); renderPlan(); } };
    c.onclick = e => { if (!e.target.closest('.use')) pick(); };
    c.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
  });
  out.querySelectorAll('.use').forEach(btn => btn.onclick = () => adoptPlan(btn.dataset.use));
}
function adoptPlan(which, go) {
  const R = PLAN.res, c = R[which].coords;
  state.route = c.map(p => [+p[0].toFixed(6), +p[1].toFixed(6)]);
  const from = state.myLocName || '起點', to = PLAN.endName || '終點';
  state.routeMeta = { planned: true, name: `${which === 'rec' ? '推薦' : '最短'}路線：${from} → ${to}`,
    nameEn: `${which === 'rec' ? 'Recommended' : 'Shortest'} route: ${PLACE_EN[from] || (from === '起點' ? 'start' : from)} → ${PLACE_EN[to] || (to === '終點' ? 'finish' : to)}`, raw: c.length, kept: c.length, parts: 1 };
  state.station = null; state.focus = 'route';
  routeChanged();
  document.getElementById('mySec').open = true;
  document.getElementById('planNote').textContent = L(`已把${which === 'rec' ? '推薦' : '最短'}路線設為我的路線，時間軸改依這條路線找時段。`,
    `The ${which === 'rec' ? 'recommended' : 'shortest'} route is now My route; the time bar now finds hours for this route.`);
  if (window.RunMode) go ? RunMode.go(state.route) : RunMode.ready(state.route);   // "Run this one" opens the 3D run view; the phone's 出發 starts at once
}

// ---- map layers for the planner and trees ----
const emptyFC = { type: 'FeatureCollection', features: [] };
function kmMarks(coords) {           // a dot every full kilometre along the line
  const f = []; let run = 0, next = 1000;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i], d = dM(a, b);
    while (d > 0 && run + d >= next) { const t = (next - run) / d;
      f.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] }, properties: { label: `${next / 1000} km` } }); next += 1000; }
    run += d;
  }
  return { type: 'FeatureCollection', features: f };
}
// ---- Route colours = the time bar colours (official: green / yellow / red; relative: pink-to-grey neon) ----
// The line is cut into ~80 m pieces; each piece gets the estimated value (12-station IDW) at the selected hour,
// coloured with colourScale() — official AQI levels, or this route's own 24-hour range in relative mode.
const ROUTE_PIECE_M = 80;
function routePieces(coords) {
  const out = []; let cur = [coords[0]], run = 0;
  for (let i = 1; i < coords.length; i++) {
    cur.push(coords[i]); run += dM(coords[i - 1], coords[i]);
    if (run >= ROUTE_PIECE_M || i === coords.length - 1) { out.push(cur); cur = [coords[i]]; run = 0; }
  }
  return out.map(p => ({ coords: p, mid: p[Math.floor(p.length / 2)] }));
}
function routeColours(k) {
  const R = PLAN.res; if (!R) return null;
  const r = R[k], key = `${state.dt}|${state.pol}|${state.season}`;
  if (!r.pieces) r.pieces = routePieces(r.coords);
  if (r.colKey !== key) {                       // 24 hourly values per piece, plus the route mean, for this day type / pollutant / season
    r.pieces.forEach(p => { p.v = [...Array(24).keys()].map(h => idwAt(p.mid, state.dt, state.pol, h)); });
    r.mean = [...Array(24).keys()].map(h => { const v = r.pieces.map(p => p.v[h]).filter(x => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; });
    r.colKey = key;
  }
  // official: green / yellow / red; relative: neon pink (cleanest hours of this route's day) fading to grey, glow strength to match
  const cs = colourScale(r.mean), h = state.hour;
  return { tier: cs.tier, pieces: r.pieces.map(p => cs.col(p.v[h]) || '#9aa0a6'), glows: r.pieces.map(p => cs.glow(p.v[h])),
    mean: cs.col(r.mean[h]) || '#9aa0a6' };
}
function refreshPlan() {
  if (!map.getSource('plan')) return;
  const R = PLAN.res, f = [];
  if (R) {
    const other = PLAN.sel === 'rec' ? 'short' : 'rec';
    f.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: R[other].coords }, properties: { k: other, sel: false } });
    const col = routeColours(PLAN.sel);         // the selected line is drawn last, piece by piece
    R[PLAN.sel].pieces.forEach((p, i) => f.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: p.coords }, properties: { k: PLAN.sel, sel: true, c: col.pieces[i], g: +col.glows[i].toFixed(2) } }));
  }
  map.getSource('plan').setData({ type: 'FeatureCollection', features: f });
  map.getSource('plan-km').setData(R ? kmMarks(R[PLAN.sel].coords) : emptyFC);
  document.querySelectorAll('#planOut .swatch[data-k]').forEach(s => { const c = routeColours(s.dataset.k); if (c) s.style.background = c.mean; });
}
let endMarker = null;
function setEnd(pt, name) {
  PLAN.end = pt; PLAN.endName = name || ''; PLAN.res = null; refreshPlan(); renderPlan();
  if (endMarker) endMarker.remove(); endMarker = null;
  if (pt) {
    const el = document.createElement('div'); el.className = 'endMark';
    const lbl = document.createElement('span'); lbl.className = 'mkLbl'; el.appendChild(lbl);
    endMarker = new maplibregl.Marker({ element: el, draggable: true, anchor: 'bottom' }).setLngLat(pt).addTo(map);
    endMarker.on('dragend', () => { const l = endMarker.getLngLat(); setEnd([l.lng, l.lat], '地圖上的點'); });
  }
  renderEndInfo();
  if (typeof renderPhoneToday === "function") renderPhoneToday();   // phone: distance, conditions and the automatic plan
}
function renderEndInfo() {
  document.getElementById('endInfo').textContent = PLAN.end ? L(`已選：${PLAN.endName}（紅色圖釘可拖曳）`, `Selected: ${PN(PLAN.endName)} (drag the pin to move it)`) : '';
  if (endMarker) { const el = endMarker.getElement(); el.title = L('終點（可拖曳）', 'Finish (draggable)'); el.querySelector('.mkLbl').textContent = L('終點', 'Finish'); }
}
function setPick(mode) {
  state.pick = state.pick === mode ? null : mode;
  if (state.pick) document.querySelectorAll('.maplibregl-popup').forEach(p => p.remove());
  map.getCanvas().style.cursor = state.pick ? 'crosshair' : '';
  document.getElementById('pickStart').setAttribute('aria-pressed', state.pick === 'start');
  document.getElementById('pickEnd').setAttribute('aria-pressed', state.pick === 'end');
  document.getElementById('pickHint').hidden = !state.pick;
  document.getElementById('pickHint').textContent = state.pick === 'start' ? L('在地圖上點一下，設為我的位置（再按一次按鈕取消）', 'Click the map to set my location (press the button again to cancel)')
    : L('在地圖上點一下，設為終點（再按一次按鈕取消）', 'Click the map to set the finish (press the button again to cancel)');
  if (state.pick && matchMedia('(max-width:760px)').matches) document.getElementById('app').classList.add('sheetPeek');
}

// ---- place search: names already in the project (no online geocoder) ----
const PLACES = (() => {
  const out = [], seen = new Set(), add = (n, t, c) => { const k = t + n; if (!n || seen.has(k)) return; seen.add(k); out.push({ n, t, c }); };
  for (const s of M.stations) add(s.name + '站', '捷運', [s.lon, s.lat]);
  for (const f of window.PARKS.features) {
    if (!f.properties.name) continue;
    const ring = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates[0][0];
    add(f.properties.name, f.properties.type || '公園綠地', [ring.reduce((n, p) => n + p[0], 0) / ring.length, ring.reduce((n, p) => n + p[1], 0) / ring.length]);
  }
  for (const v of P.vendors) add(v.name, '夜市／攤販', [v.lon, v.lat]);
  for (const m of P.markets) add(m.name, '市場', [m.lon, m.lat]);
  for (const f of D.venues.features) { const g = f.geometry, ring = g.type === 'Polygon' ? g.coordinates[0] : g.type === 'MultiPolygon' ? g.coordinates[0][0] : null;
    if (ring) add(f.properties.name, '跑步場地', [ring.reduce((n, p) => n + p[0], 0) / ring.length, ring.reduce((n, p) => n + p[1], 0) / ring.length]); }
  for (const d of DISTRICTS) add(d.name, '行政區中心', d.c);
  // road names: the middle of the road's longest OSM edge
  const best = new Map(), s = NET.scale, [bx, by] = NET.base, E = NET.E;
  for (let i = 0; i < E.length;) { const nm = E[i + 3], k = E[i + 4]; if (nm && (!best.has(nm) || best.get(nm).k < k)) best.set(nm, { i, k }); i += 5 + 2 * k; }
  for (const [nm, { i, k }] of best) { const j = Math.floor(k / 2), V = NET.V;
    const c = k ? [bx + E[i + 5 + 2 * j] * s, by + E[i + 6 + 2 * j] * s] : [bx + (V[2 * E[i]] + V[2 * E[i + 1]]) / 2 * s, by + (V[2 * E[i] + 1] + V[2 * E[i + 1] + 1]) / 2 * s];
    add(NET.names[nm], '道路', c); }
  return out;
})();
function searchPlaces(q) {
  q = q.trim().replace(/台/g, '臺'); if (!q) return [];
  const norm = s => s.replace(/台/g, '臺');
  const hits = PLACES.filter(p => norm(p.n).includes(q));
  const rank = { '捷運': 0, '跑步場地': 1, '公園': 2, '行政區中心': 3, '夜市／攤販': 4, '市場': 5, '道路': 6 };
  return hits.sort((a, b) => (norm(a.n).startsWith(q) ? 0 : 1) - (norm(b.n).startsWith(q) ? 0 : 1) || (rank[a.t] ?? 3) - (rank[b.t] ?? 3) || a.n.length - b.n.length).slice(0, 8);
}

// ---- wiring ----
function initPlanner() {
  map.addSource('trees', { type: 'geojson', data: treesGeo() });
  // low-zoom outlines so sidewalks are visible city-wide; polygons take over at WALK_MINZOOM
  map.addLayer({ id: 'sidewalk-lo', type: 'line', source: 'sidewalk', maxzoom: WALK_MINZOOM, layout: { visibility: 'none' },
    paint: { 'line-color': '#475569', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 14, 1.6], 'line-opacity': 0.6 } }, 'sidewalk');
  map.addLayer({ id: 'marked-lo', type: 'line', source: 'marked', maxzoom: WALK_MINZOOM, layout: { visibility: 'none' },
    paint: { 'line-color': '#94a3b8', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 14, 1.6], 'line-opacity': 0.7 } }, 'sidewalk');
  map.addLayer({ id: 'trees-heat', type: 'heatmap', source: 'trees', maxzoom: 16, layout: { visibility: 'none' },
    paint: { 'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 11, 4, 15, 14], 'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 11, 0.25, 15, 0.8],
      'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(76,145,88,0)', 0.2, 'rgba(120,180,110,0.35)', 0.6, 'rgba(64,140,80,0.55)', 1, 'rgba(30,100,55,0.7)'],
      'heatmap-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0.6, 16, 0] } }, 'sidewalk-lo');
  map.addLayer({ id: 'trees-dot', type: 'circle', source: 'trees', minzoom: 15, layout: { visibility: 'none' },
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 15, 2, 18, 5], 'circle-color': ['case', ['==', ['get', 'p'], 1], '#6aa56f', '#3f7f4c'], 'circle-opacity': 0.7 } }, 'sidewalk-lo');
  // the selected route: neon magenta line on a thin white casing with a magenta glow; the other one: grey dashes
  map.addSource('plan', { type: 'geojson', data: emptyFC });
  map.addSource('plan-km', { type: 'geojson', data: emptyFC });
  const round = { 'line-cap': 'round', 'line-join': 'round' };
  map.addLayer({ id: 'plan-alt', type: 'line', source: 'plan', filter: ['!', ['get', 'sel']], layout: round,
    paint: { 'line-color': '#55585f', 'line-width': 4, 'line-dasharray': [1, 1.5], 'line-opacity': 0.95 } });
  map.addLayer({ id: 'plan-glow', type: 'line', source: 'plan', filter: ['get', 'sel'], layout: round,
    paint: { 'line-color': ['get', 'c'], 'line-width': 22, 'line-blur': 9, 'line-opacity': ['coalesce', ['get', 'g'], 0.55] } });
  map.addLayer({ id: 'plan-casing', type: 'line', source: 'plan', filter: ['get', 'sel'], layout: round,
    paint: { 'line-color': '#ffffff', 'line-width': 9 } });
  map.addLayer({ id: 'plan-line', type: 'line', source: 'plan', filter: ['get', 'sel'], layout: round,
    paint: { 'line-color': ['get', 'c'], 'line-width': 5 } });
  map.addLayer({ id: 'plan-km', type: 'circle', source: 'plan-km',
    paint: { 'circle-radius': 5, 'circle-color': '#ffffff', 'circle-stroke-color': '#121316', 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'plan-km-label', type: 'symbol', source: 'plan-km',
    layout: { 'text-field': ['get', 'label'], 'text-size': 11, 'text-font': ['Noto Sans Bold'], 'text-offset': [0, -1.3], 'text-allow-overlap': false },
    paint: { 'text-color': '#121316', 'text-halo-color': '#ffffff', 'text-halo-width': 2 } });
  map.on('click', e => {
    if (!state.pick) return;
    const pt = [+e.lngLat.lng.toFixed(6), +e.lngLat.lat.toFixed(6)], mode = state.pick;
    setPick(null);
    if (!inTaipei(pt)) { document.getElementById('pickHint').hidden = false; document.getElementById('pickHint').textContent = L('這個點不在臺北市範圍內，請點市內的位置。', 'That point is outside Taipei City; click inside the city.'); return; }
    if (mode === 'start') setMyLoc(pt, '地圖上的位置', ['在地圖上點選', 'picked on the map'], true); else setEnd(pt, '地圖上的點');
  });
  refreshMap();
}
if (map.getSource('stations')) initPlanner(); else map.once('load', initPlanner);

const renderPrefs = () => document.getElementById('prefSeg').innerHTML = PREFS.map(p => `<button data-k="${p.k}" aria-pressed="${PLAN.prefs.has(p.k)}">${p.n}</button>`).join('');
renderPrefs();
document.getElementById('prefSeg').onclick = e => { const k = e.target.dataset.k; if (!k) return; PLAN.prefs.has(k) ? PLAN.prefs.delete(k) : PLAN.prefs.add(k); e.target.setAttribute('aria-pressed', PLAN.prefs.has(k)); };
document.getElementById('pickStart').onclick = () => setPick('start');
document.getElementById('pickEnd').onclick = () => setPick('end');
document.getElementById('planBtn').onclick = runPlan;
document.getElementById('planClear').onclick = () => { setEnd(null); document.getElementById('placeQ').value = ''; document.getElementById('planNote').textContent = ''; };
function wirePlaceQ() {          // a function, so the field can be swapped for a fresh copy (iOS shake-to-undo) and wired again
  const q = document.getElementById('placeQ'), list = document.getElementById('placeList');
  const show = () => { const hits = searchPlaces(q.value);
    list.innerHTML = hits.map((p, i) => `<button data-i="${i}">${p.n}<span class="note">　${LANG === 'en' ? (PLACE_TYPE_EN[p.t] || p.t) : p.t}</span></button>`).join('')
      || (q.value.trim() ? `<div class="note">${L('找不到，試試捷運站、公園或路名，或直接在地圖上點終點。', 'Nothing found. Try an MRT station, park or road name (in Chinese), or click the finish on the map.')}</div>` : '');
    list._hits = hits; };
  q.oninput = show;
  q.onkeydown = e => { if (e.key === 'Enter' && list._hits && list._hits[0]) list.querySelector('button').click(); };
  list.onclick = e => { const b = e.target.closest('button'); if (!b) return; const p = list._hits[+b.dataset.i];
    q.value = p.n; list.innerHTML = ''; if (!inTaipei(p.c)) { document.getElementById('endInfo').textContent = L(`「${p.n}」不在臺北市範圍內。`, `“${p.n}” is outside Taipei City.`); return; }
    setEnd(p.c, p.n); map.easeTo({ center: p.c, zoom: Math.max(map.getZoom(), 14), duration: 500 }); };
}
wirePlaceQ();

// ---- environment around the time-bar subject, for the 2x2 tiles on the map (AQI is filled in by renderNow) ----
function nearestVd(pt, maxM) { let best = null, bd = maxM; for (const s of V.vds) { const d = dM(pt, [s.lon, s.lat]); if (d < bd) { bd = d; best = s; } } return best; }
function envAt(sub) {
  if (sub.kind === 'station' || sub.kind === 'loc') {
    const st = byName[sub.key], pt = sub.kind === 'loc' ? state.myLoc : [st.lon, st.lat];
    if (!walkIndex) buildWalkIndex();
    const trees = treesNear(pt, 100, new Set()).size, w = nearestWalkKind(pt), vd = nearestVd(pt, 300), vv = vd ? vdAt(vd) : null;
    return { trees: String(trees), treesUnit: L('棵', ''), treesSub: L('100 m 內的樹', 'within 100 m'),
      walk: w ? L('有', 'Yes') : L('無', 'No'), walkSub: w === 's' ? L('步道型・20 m 內', 'built · within 20 m') : w === 'm' ? L('標線型・20 m 內', 'painted · within 20 m') : L('20 m 內沒有', 'none within 20 m'),
      car: vv ? vv.vol.toLocaleString() : '—', carUnit: vv ? L('輛/時', '/h') : '', carSub: vd ? (vv ? vd.road : L('此時段無資料', 'no data this hour')) : L('300 m 內無偵測器', 'no detector within 300 m') };
  }
  if (sub.kind === 'route' && RA) {
    if (RA.treesPer100 === undefined) {
      const set = new Set(), r = state.route;
      for (let i = 1; i < r.length; i++) { const a = r[i - 1], b = r[i]; if (!a || !b) continue;
        const k = Math.max(1, Math.round(dM(a, b) / SAMPLE_PLAN_M));
        for (let j = 0; j < k; j++) treesNear([a[0] + (b[0] - a[0]) * (j + 0.5) / k, a[1] + (b[1] - a[1]) * (j + 0.5) / k], TREE_NEAR_M, set); }
      RA.treesPer100 = set.size / (RA.total * 1000) * 100;
    }
    const w = RA.walk, vols = nearRoute().vd.map(s => vdAt(s)).filter(Boolean).map(x => x.vol);
    return { trees: RA.treesPer100.toFixed(1), treesUnit: L('棵/100m', '/100 m'), treesSub: L(`沿線 ${TREE_NEAR_M} m 內`, `within ${TREE_NEAR_M} m of the route`),
      walk: w ? Math.round((w.s + w.m) * 100) + '%' : '—', walkSub: L('路線旁 20 m 內', 'within 20 m of the route'),
      car: vols.length ? Math.max(...vols).toLocaleString() : '—', carUnit: vols.length ? L('輛/時', '/h') : '',
      carSub: vols.length ? L(`路線 ${VD_NEAR_M} m 內 ${vols.length} 處偵測器的最大值`, `max of ${vols.length} detectors within ${VD_NEAR_M} m`) : L(`路線 ${VD_NEAR_M} m 內無偵測器資料`, `no detector data within ${VD_NEAR_M} m`) };
  }
  return null;
}

renderPanel();     // the tiles drawn before this file loaded had no trees / sidewalk / car numbers yet
LANG_HOOKS.push(() => {
  renderPrefs(); renderEndInfo(); renderPlan();
  if (state.pick) { const m = state.pick; state.pick = null; setPick(m); }      // rewrite the pick hint
  document.getElementById('planNote').textContent = '';
  if (map.getSource('plan-km')) refreshPlan();
});
