// run.js — 3D view, fly-through preview and run mode (GPS follow, live stats, target pace).
// Phase 1 of the run features; the summary page, badges and 3D replay come next.
// Everything stays on this device: GPS points are kept in memory only.
(() => {
  const PINK = '#ff2e93';
  const PACE_KEY = 'runner-air-pace';
  const OFF_ROUTE_M = 40;           // farther than this from the route = "off route"
  const PITCH = 62, ZOOM = 17, VIEW_KEY = 'runner-air-view';
  let view3D = true;                 // runners can switch the run view to flat 2D (remembered on this device)
  try { view3D = localStorage.getItem(VIEW_KEY) !== '2d'; } catch (e) {}
  const pitchNow = () => view3D ? PITCH : 0;
  const isPhone = () => matchMedia('(max-width:760px)').matches;
  const fc = f => ({ type: 'FeatureCollection', features: f });
  const line = c => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: c }, properties: {} });

  // ---------- geometry along the route ----------
  const toRad = Math.PI / 180;
  const bearing = (a, b) => { const y = Math.sin((b[0] - a[0]) * toRad) * Math.cos(b[1] * toRad),
    x = Math.cos(a[1] * toRad) * Math.sin(b[1] * toRad) - Math.sin(a[1] * toRad) * Math.cos(b[1] * toRad) * Math.cos((b[0] - a[0]) * toRad);
    return (Math.atan2(y, x) / toRad + 360) % 360; };
  const angDiff = (a, b) => ((b - a + 540) % 360) - 180;       // shortest turn from a to b
  function measure(c) { const cum = [0]; for (let i = 1; i < c.length; i++) cum.push(cum[i - 1] + dM(c[i - 1], c[i])); return cum; }
  function pointAt(R, d) {                                  // point d metres along the route
    d = Math.max(0, Math.min(R.total, d));
    let i = 1; while (i < R.cum.length - 1 && R.cum[i] < d) i++;
    const a = R.c[i - 1], b = R.c[i], seg = R.cum[i] - R.cum[i - 1] || 1, t = (d - R.cum[i - 1]) / seg;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }
  function project(R, p) {                                  // nearest point on the route: distance along it and off it
    let best = { off: Infinity, along: 0 };
    for (let i = 1; i < R.c.length; i++) {
      const a = R.c[i - 1], b = R.c[i], ab = [b[0] - a[0], b[1] - a[1]], l2 = ab[0] * ab[0] + ab[1] * ab[1] || 1e-12;
      let t = ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / l2; t = Math.max(0, Math.min(1, t));
      const q = [a[0] + ab[0] * t, a[1] + ab[1] * t], off = dM(p, q);
      if (off < best.off) best = { off, along: R.cum[i - 1] + (R.cum[i] - R.cum[i - 1]) * t };
    }
    return best;
  }
  const sliceTo = (R, d) => { const out = [R.c[0]]; for (let i = 1; i < R.c.length && R.cum[i] < d; i++) out.push(R.c[i]); out.push(pointAt(R, d)); return out; };

  // ---------- formatting ----------
  const two = n => String(Math.floor(n)).padStart(2, '0');
  const clock = s => s >= 3600 ? `${Math.floor(s / 3600)}:${two(s % 3600 / 60)}:${two(s % 60)}` : `${two(s / 60)}:${two(s % 60)}`;
  const pace = secPerKm => !isFinite(secPerKm) || secPerKm <= 0 || secPerKm > 1800 ? '—' : `${Math.floor(secPerKm / 60)}'${two(secPerKm % 60)}"`;
  const km = m => (m / 1000).toFixed(2);
  let targetPace = 360;                                     // seconds per km (6'00")
  try { const v = +localStorage.getItem(PACE_KEY); if (v >= 180 && v <= 900) targetPace = v; } catch (e) {}

  // air where the runner is, for "now" in Taipei (not the hour chosen on the time bar)
  function airHere(p) {
    const n = taipeiNow(), dt = n.wd === 0 || n.wd === 6 ? 'WE' : 'WD', v = idwAt(p, dt, 'AQI', n.h, seasonOfMonth(n.mo));
    if (v === null) return null;
    const i = BREAKS.AQI.filter(x => v >= x).length;
    return { v, name: AQI_NAMES[i], col: AQI_RAMP[i] };
  }

  // ---------- map layers: white 3D buildings, pink neon route ----------
  function ensureLayers() {
    if (map.getSource('nav-route')) return;
    // the basemap's own building heights (OpenMapTiles), drawn as plain white blocks
    map.addLayer({ id: 'bld-3d', type: 'fill-extrusion', source: 'openmaptiles', 'source-layer': 'building', minzoom: 14.5,
      layout: { visibility: 'none' },
      paint: { 'fill-extrusion-color': '#ffffff', 'fill-extrusion-opacity': 0.92,
        'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 8], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0] } });
    map.addSource('nav-route', { type: 'geojson', data: fc([]) });
    map.addSource('nav-done', { type: 'geojson', data: fc([]) });
    const round = { 'line-cap': 'round', 'line-join': 'round', visibility: 'none' };
    map.addLayer({ id: 'nav-glow', type: 'line', source: 'nav-route', layout: round, paint: { 'line-color': PINK, 'line-width': 20, 'line-blur': 10, 'line-opacity': 0.55 } });
    map.addLayer({ id: 'nav-line', type: 'line', source: 'nav-route', layout: round, paint: { 'line-color': PINK, 'line-width': 6 } });
    map.addLayer({ id: 'nav-done', type: 'line', source: 'nav-done', layout: round, paint: { 'line-color': '#ffffff', 'line-width': 2.5, 'line-opacity': 0.95 } });
  }
  const NAV_LAYERS = ['bld-3d', 'nav-glow', 'nav-line', 'nav-done'];
  let hidden = null;                                        // our 2D layers hidden while in 3D, restored on exit
  function set3D(on) {
    ensureLayers();
    if (on && !hidden) {
      hidden = map.getStyle().layers.filter(l => l.source && l.source !== 'openmaptiles' && !NAV_LAYERS.includes(l.id))
        .map(l => [l.id, map.getLayoutProperty(l.id, 'visibility') || 'visible']);
      hidden.forEach(([id]) => map.setLayoutProperty(id, 'visibility', 'none'));
      map.setLight({ anchor: 'map', color: '#ffffff', intensity: 0.32, position: [1.2, 200, 35] });
    } else if (!on && hidden) { hidden.forEach(([id, v]) => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', v)); hidden = null; }
    NAV_LAYERS.forEach(id => map.setLayoutProperty(id, 'visibility', on && (id !== 'bld-3d' || view3D) ? 'visible' : 'none'));
  }
  function toggleView() {                                   // flat 2D (top-down, no buildings) or tilted 3D
    view3D = !view3D;
    try { localStorage.setItem(VIEW_KEY, view3D ? '3d' : '2d'); } catch (e) {}
    map.setLayoutProperty('bld-3d', 'visibility', view3D ? 'visible' : 'none');
    if (mode !== 'summary') map.easeTo({ pitch: pitchNow(), duration: 500 });
    renderView();
  }
  function renderView() {
    const b = $('runView'); if (!b) return;
    b.textContent = view3D ? '3D' : '2D';
    b.setAttribute('aria-label', view3D ? L('目前 3D，點一下換成平面', '3D now; tap for flat 2D') : L('目前平面，點一下換成 3D', 'Flat 2D now; tap for 3D'));
    b.title = b.getAttribute('aria-label');
  }

  // runner: a pink neon dot with a heading arrow, lying on the map
  let runner = null;
  function runnerMarker(p, heading) {
    if (!runner) { const el = document.createElement('div'); el.className = 'runDot'; el.innerHTML = '<i></i>';
      runner = new maplibregl.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat(p).addTo(map); }
    runner.setLngLat(p); if (heading !== undefined) runner.setRotation(heading);
  }

  // ---------- UI ----------
  const ui = document.createElement('div');
  ui.id = 'runUI'; ui.hidden = true;
  ui.innerHTML = `<div class="runTop"><button class="runIcon" id="runClose"></button><div class="runChip" id="runChip"></div><div class="runSens" id="runSens"></div><button class="runIcon runView" id="runView"></button></div>
    <div class="runCard" id="runCard"></div><div class="runBtns" id="runBtns"></div>`;
  document.querySelector('#app .mapWrap').appendChild(ui);
  const $ = id => document.getElementById(id);

  let R = null, mode = null, run = null, wake = null, watchId = null, previewRaf = null, tick = null, camBearing = 0;

  function cardHTML() {
    const a = run && run.last ? airHere(run.last) : R ? airHere(R.c[0]) : null;
    const air = a ? `<span class="runAir"><i style="background:${a.col}"></i>AQI ${Math.round(a.v)} ${a.name}</span>` : '—';
    // target pace: a slider (left faster, right slower); dragging updates only the numbers, see 'input' below
    const paceRow = `<div class="runRow paceRow"><span>${L('目標配速', 'Target pace')}</span><b id="runPaceV">${pace(targetPace)}</b></div>
      <input type="range" class="paceRange" id="runPaceR" min="180" max="720" step="5" value="${Math.min(720, targetPace)}" aria-label="${L('目標配速（往左較快、往右較慢）', 'Target pace (left faster, right slower)')}">
      <div class="paceEnds"><span>${L(`← 快 ${pace(180)}`, `← faster ${pace(180)}`)}</span><span>${L(`慢 ${pace(720)} →`, `slower ${pace(720)} →`)}</span></div>`;
    if (mode === 'ready') return `<div class="runBig"><b>${km(R.total)}</b><span>km</span></div>
      <div class="runSub">${L('預估時間', 'Estimated time')} <span id="runEst">${clock(R.total / 1000 * targetPace)}</span></div>
      ${paceRow}<div class="runRow"><span>${L('現在起點的空氣', 'Air at the start now')}</span>${air}</div>
      <div class="runNote">${isPhone() ? L('開始後請保持螢幕亮著：鎖定螢幕時瀏覽器會暫停定位。', 'Keep the screen on while running: browsers pause location when the screen locks.')
        : L('電腦通常沒有 GPS，可以先預覽路線；實際跑步請用手機開啟。', 'Computers usually have no GPS: preview the route, and use your phone to run.')}</div>`;
    if (mode === 'preview' || mode === 'replay') { const G = fly ? fly.G : R, d = fly ? fly.d : 0;
      return `<div class="runBig"><b>${km(d)}</b><span>/ ${km(G.total)} km</span></div><div class="runSub">${mode === 'replay' ? L('3D 回放這次的跑步', '3D replay of this run') : L('預覽路線', 'Route preview')}</div>
      <div class="runBar"><i style="width:${(d / G.total * 100).toFixed(1)}%"></i></div>`; }
    if (mode === 'summary') return summaryHTML();
    const el = run.elapsed, dist = run.dist, avg = dist > 50 ? el / (dist / 1000) : NaN, cur = run.curPace;
    const diff = dist > 50 ? Math.round(el - dist / 1000 * targetPace) : null;
    const diffTxt = diff === null ? '—' : Math.abs(diff) < 3 ? L('剛好在目標上', 'on target')
      : diff > 0 ? L(`比目標慢 ${clock(diff)}`, `${clock(diff)} behind`) : L(`比目標快 ${clock(-diff)}`, `${clock(-diff)} ahead`);
    const total = (run.base || 0) + R.total, left = Math.max(0, R.total - run.along);
    const sub = run.previewing ? L('預覽路線中（仍在記錄）', 'Previewing the route (still recording)') : mode === 'paused' ? L('已暫停', 'Paused')
      : run.toast && Date.now() < run.toast.until ? `<span class="okTxt">${run.toast.txt}</span>`
      : run.offRoute ? `<span class="warnTxt">${L(`偏離路線約 ${Math.round(run.off)} m${run.rerouting ? '，重新規劃中…' : ''}`, `About ${Math.round(run.off)} m off route${run.rerouting ? ', re-planning…' : ''}`)}</span>`
      : L(`剩下 ${km(left)} km`, `${km(left)} km to go`);
    // while running: a small rounded box (tap for the full card with the target-pace setting)
    if (!run.expanded) {
      const dShort = diff === null ? '—' : Math.abs(diff) < 3 ? L('準時', 'on') : diff > 0 ? L(`慢 ${clock(diff)}`, `+${clock(diff)}`) : L(`快 ${clock(-diff)}`, `−${clock(-diff)}`);
      // three big numbers — distance, pace, AQI here — then one small line of time / average / target
      return `<div class="rmBig"><div><b>${km(dist)}</b><span>${L(`公里 / ${km(total)}`, `km / ${km(total)}`)}</span></div>
          <div><b>${pace(cur)}</b><span>${L('配速 /km', 'Pace /km')}</span></div>
          <div><b>${a ? Math.round(a.v) : '—'}</b><span>${a ? `<i style="background:${a.col}"></i>AQI ${a.name}` : 'AQI'}</span></div></div>
        <div class="rmSub">${sub}</div>
        <div class="rmGrid rm3"><div><span>${L('時間', 'Time')}</span><b>${clock(el)}</b></div>
          <div><span>${L('平均配速', 'Avg pace')}</span><b>${pace(avg)}</b></div><div><span>${L(`目標 ${pace(targetPace)}`, `Target ${pace(targetPace)}`)}</span><b class="${diff > 3 ? 'slow' : diff < -3 ? 'fast' : ''}">${dShort}</b></div></div>`;
    }
    return `<div class="runBig"><b>${km(dist)}</b><span>/ ${km(total)} km</span><em class="rmFold">${L('收合 ⌄', 'Fold ⌄')}</em></div>
      <div class="runSub">${sub}</div>
      ${paceRow}
      <div class="runRow"><span>${L('時間', 'Time')}</span><b>${clock(el)}</b></div>
      <div class="runRow"><span>${L('目前配速', 'Current pace')}</span><b>${pace(cur)}</b></div>
      <div class="runRow"><span>${L('平均配速', 'Average pace')}</span><b>${pace(avg)}</b></div>
      <div class="runRow"><span>${L(`目標 ${pace(targetPace)}`, `Target ${pace(targetPace)}`)}</span><b class="${diff > 3 ? 'slow' : diff < -3 ? 'fast' : ''}">${diffTxt}</b></div>
      <div class="runRow"><span>${L('此處空氣', 'Air here')}</span>${air}</div>`;
  }
  const pvName = () => isPhone() ? L('預覽', 'Preview') : L('預覽路線', 'Preview route');   // phone: short label; desktop: full
  function btnsHTML() {
    if (mode === 'ready') return `<button class="runGhost" id="runPreview">${pvName()}</button><button class="runStart" id="runStart">${L('開始', 'START')}</button>`;
    if (mode === 'preview') return `<button class="runGhost wide" id="runStopPreview">${L('停止預覽', 'Stop preview')}</button>`;
    if (mode === 'replay') return `<button class="runGhost wide" id="runStopPreview">${L('停止回放', 'Stop replay')}</button>`;
    if (mode === 'summary') return `${sum && sum.T ? `<button class="runGhost" id="runReplay">${L('3D 回放', '3D replay')}</button>` : ''}<button class="runFinish" id="runDone">${L('關閉', 'Close')}</button>`;
    const prevBtn = `<button class="runRound" id="runPreview" aria-label="${L('預覽路線', 'Preview route')}"><span>${pvName()}</span></button>`;
    if (run && run.previewing) return `<button class="runGhost wide" id="runStopPreview">${L('停止預覽', 'Stop preview')}</button>`;
    if (mode === 'running') return `${prevBtn}<button class="runGhost" id="runPause">${L('暫停', 'Pause')}</button><button class="runFinish" id="runFinish">${L('完成', 'Finish')}</button>`;
    if (mode === 'paused') return `${prevBtn}<button class="runGhost" id="runResume">${L('繼續', 'Resume')}</button><button class="runFinish" id="runFinish">${L('完成', 'Finish')}</button>`;
    return `<button class="runFinish wide" id="runDone">${L('關閉', 'Close')}</button>`;
  }
  const compactNow = () => !!run && (mode === 'running' || mode === 'paused') && !run.expanded;
  function render() {
    if (!R) return;
    $('runCard').classList.toggle('compact', compactNow());
    $('runCard').innerHTML = cardHTML(); $('runBtns').innerHTML = btnsHTML(); renderView();
    $('runClose').textContent = '✕'; $('runClose').setAttribute('aria-label', L('離開跑步模式', 'Leave run mode'));
    const n = taipeiNow();
    $('runChip').textContent = `${DT(n.wd === 0 || n.wd === 6 ? 'WE' : 'WD')}・${hh(n.h)}・${SE(seasonOfMonth(n.mo)).split(/（| \(/)[0]}`;
  }
  // only the numbers change while running: update text without rebuilding the buttons
  let paceDrag = false;                                     // while the slider is held, the card is not rebuilt
  function renderLive() { if (paceDrag) return; $('runCard').classList.toggle('compact', compactNow()); $('runCard').innerHTML = cardHTML(); }
  function setPace(v) { targetPace = Math.max(180, Math.min(900, Math.round(v))); try { localStorage.setItem(PACE_KEY, targetPace); } catch (er) {} if (mode) renderLive(); }

  ui.addEventListener('pointerdown', e => { if (e.target.id === 'runPaceR') paceDrag = true; });
  const dragEnd = () => { if (paceDrag) { paceDrag = false; renderLive(); } };
  window.addEventListener('pointerup', dragEnd); window.addEventListener('pointercancel', dragEnd);
  ui.addEventListener('input', e => {
    if (e.target.id !== 'runPaceR') return;
    targetPace = +e.target.value; try { localStorage.setItem(PACE_KEY, targetPace); } catch (er) {}
    $('runPaceV').textContent = pace(targetPace);
    if ($('runEst') && R) $('runEst').textContent = clock(R.total / 1000 * targetPace);
  });
  ui.addEventListener('change', e => { if (e.target.id === 'runPaceR') { paceDrag = false; renderLive(); } });

  ui.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) {                                               // tap the running card: fold / unfold it (not when using the slider)
      if (e.target.closest('#runCard') && !e.target.closest('.paceRange, .paceEnds, .paceRow') && run && (mode === 'running' || mode === 'paused')) { run.expanded = !run.expanded; renderLive(); }
      return;
    }
    if (b.dataset.p) { setPace(targetPace + +b.dataset.p); return; }
    ({ runClose: exit, runView: toggleView, runPreview: preview, runStopPreview: () => stopPreview(), runStart: start, runPause: pause, runResume: resume, runFinish: finish, runDone: exit, runReplay: replay })[b.id]?.();
  });

  // ---------- camera ----------
  // phone: while running the card is small, so the runner sits lower on the screen and more of the way ahead shows
  const pad = () => isPhone() ? { top: 60, bottom: Math.round(innerHeight * (compactNow() ? 0.26 : 0.42)), left: 0, right: 0 } : { top: 40, bottom: 120, left: 380, right: 40 };
  function camTo(p, brg, dur) {
    camBearing = brg === undefined ? camBearing : camBearing + angDiff(camBearing, brg) * (dur ? 0.35 : 1);
    map.easeTo({ center: p, bearing: camBearing, pitch: pitchNow(), zoom: ZOOM, padding: pad(), duration: dur || 0, essential: true });
  }

  // ---------- modes ----------
  function ready(coords) {
    const c = coords.filter(Boolean); if (c.length < 2) return;
    R = { c, cum: measure(c) }; R.total = R.cum[R.cum.length - 1];
    if (typeof tour !== 'undefined' && tour) endTour();
    document.querySelectorAll('.maplibregl-popup').forEach(p => p.remove());
    appEl.classList.add('runMode'); ui.hidden = false; mode = 'ready'; run = null;
    set3D(true);
    map.getSource('nav-route').setData(fc([line(c)])); map.getSource('nav-done').setData(fc([]));
    camBearing = bearing(c[0], pointAt(R, 80));
    runnerMarker(c[0], camBearing);
    map.easeTo({ center: c[0], bearing: camBearing, pitch: pitchNow(), zoom: 16.4, padding: pad(), duration: 1400, essential: true });
    render();
  }
  function exit() {
    stopPreview(true); stopTracking();
    if (runner) { runner.remove(); runner = null; }
    set3D(false);
    map.easeTo({ pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 700 });
    appEl.classList.remove('runMode'); ui.hidden = true; mode = null; run = null; sum = null; fly = null;
  }

  // fly along a line, camera behind the runner, looking ahead. Used for the preview (planned route, white "done" line)
  // and the replay (the track actually run, drawn as a growing pink neon trail).
  let fly = null;                                           // { G, d, replay }
  function flyAlong(G, replay, onEnd) {
    fly = { G, d: 0, replay };
    const dur = Math.max(9000, Math.min(26000, G.total / 1000 * 7000)), t0 = performance.now();
    const ease = t => t < 0.08 ? t * t / 0.16 : t > 0.92 ? 1 - (1 - t) * (1 - t) / 0.16 : t - 0.04;   // soft start and stop
    camBearing = bearing(G.c[0], pointAt(G, 60));
    if (replay) { map.getSource('nav-route').setData(fc([])); map.getSource('nav-done').setData(fc([])); }
    const step = now => {
      const t = Math.min(1, (now - t0) / dur), d = ease(t) * G.total, p = pointAt(G, d), brg = bearing(p, pointAt(G, Math.min(G.total, d + 70)));
      camBearing += angDiff(camBearing, brg) * 0.06;            // smooth turns
      map.jumpTo({ center: p, bearing: camBearing, pitch: pitchNow(), zoom: ZOOM, padding: pad() });
      runnerMarker(p, brg);
      map.getSource(replay ? 'nav-route' : 'nav-done').setData(fc([line(sliceTo(G, d))]));
      fly.d = d; if (Math.round(now / 120) !== Math.round((now - 16) / 120)) renderLive();
      if (t < 1) previewRaf = requestAnimationFrame(step); else { previewRaf = null; onEnd(); }
    };
    if (REDUCED_MOTION) { fly.d = G.total; onEnd(); return; }
    previewRaf = requestAnimationFrame(step);
  }
  function preview() {
    if (run && (mode === 'running' || mode === 'paused')) {          // during a run: fly the route, keep recording, then come back to the runner
      run.previewing = true; render(); flyAlong(R, false, () => stopPreview()); return;
    }
    mode = 'preview'; render(); flyAlong(R, false, () => stopPreview());
  }
  function stopPreview(silent) {
    if (previewRaf) cancelAnimationFrame(previewRaf); previewRaf = null;
    if (run && run.previewing) {
      run.previewing = false; fly = null;
      if (silent) return;
      map.getSource('nav-route').setData(fc([line(R.c)]));
      map.getSource('nav-done').setData(fc(run.pts.length > 1 ? [line(run.pts.map(q => [q[0], q[1]]))] : []));
      const p = run.last || R.c[0], brg = compass ?? bearing(pointAt(R, run.along), pointAt(R, run.along + 40));
      runnerMarker(p, brg); camTo(p, brg, 900); render(); return;
    }
    if (silent) return;
    if (mode === 'replay') { mode = 'summary'; showSummaryView(); render(); return; }
    if (mode !== 'preview') return;
    mode = 'ready'; fly = null; map.getSource('nav-done').setData(fc([]));
    runnerMarker(R.c[0], bearing(R.c[0], pointAt(R, 80))); camTo(R.c[0], bearing(R.c[0], pointAt(R, 80)), 900); render();
  }
  function replay() { if (!sum || !sum.T) return; mode = 'replay'; render(); flyAlong(sum.T, true, () => stopPreview()); }

  // ---------- running: GPS follow ----------
  function start() {
    run = { pts: [], dist: 0, elapsed: 0, along: 0, off: 0, offRoute: false, curPace: NaN, last: null, startedAt: Date.now(), activeFrom: performance.now(), paused: 0, tsOff: 0 };
    const n = taipeiNow(); run.ctx = { dt: n.wd === 0 || n.wd === 6 ? 'WE' : 'WD', h: n.h, se: seasonOfMonth(n.mo), wd: n.wd };   // "now" at the start
    mode = 'running'; askCompass(); sens.gps = 'wait'; renderSens(); render(); keepAwake(true);
    if (typeof freshInputs === 'function') freshInputs();      // iOS: no "shake to undo typing" prompt while running
    tick = setInterval(() => { if (mode === 'running') { run.elapsed = Math.round((performance.now() - run.activeFrom) / 1000) + run.paused; renderLive(); } }, 1000);
    if (/[?&]simrun\b/.test(location.search)) { sens.gps = 'ok'; renderSens(); return simulate(); }
    if (!navigator.geolocation) { sens.gps = 'no'; renderSens(); $('runChip').textContent = L('這個瀏覽器不支援定位', 'This browser cannot locate you'); return; }
    watchId = navigator.geolocation.watchPosition(pos => { if (sens.gps !== 'ok') { sens.gps = 'ok'; renderSens(); } onPos([pos.coords.longitude, pos.coords.latitude], pos.coords.accuracy, pos.timestamp); },
      err => { sens.gps = err.code === 1 ? 'no' : 'wait'; renderSens(); $('runChip').textContent = err.code === 1 ? L('沒有允許定位，無法記錄跑步', 'Location not allowed: the run cannot be recorded') : L('暫時抓不到 GPS 訊號', 'No GPS signal yet'); },
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  }
  function onPos(p, acc, rawTs) {
    if (mode !== 'running' || acc > 60) return;               // ignore very rough fixes
    // time on the track excludes pauses: after a resume, the gap since the last point is taken out
    if (run.resumed && run.lastTs !== undefined) { run.tsOff += Math.max(0, rawTs - run.tsOff - run.lastTs - 1000); run.resumed = false; }
    const ts = rawTs - run.tsOff, prev = run.last;
    if (prev) {
      const d = dM(prev, p); if (d < 3) return;                 // standing still: GPS jitter
      if (d > 80 && ts - run.lastTs < 10000) return;            // jump: bad fix
      run.dist += d;
      run.heading = bearing(prev, p);
    }
    run.pts.push([p[0], p[1], ts]); run.last = p; run.lastTs = ts;
    const w = run.pts.filter(q => ts - q[2] <= 30000);          // current pace over the last 30 s
    if (w.length > 1) { let s = 0; for (let i = 1; i < w.length; i++) s += dM(w[i - 1], w[i]); run.curPace = s > 20 ? (ts - w[0][2]) / 1000 / (s / 1000) : NaN; }
    const pr = project(R, p); run.along = Math.max(run.along, pr.along); run.off = pr.off; run.offRoute = pr.off > OFF_ROUTE_M;
    run.offCount = run.offRoute ? (run.offCount || 0) + 1 : 0;
    if (run.offRoute && run.offCount >= REROUTE_FIXES && !run.rerouting && Date.now() - (run.lastReroute || 0) > REROUTE_GAP_MS) reroute(p);
    const routeBrg = bearing(pointAt(R, run.along), pointAt(R, run.along + 40));
    if (!run.previewing) {                                     // during a preview the camera belongs to the fly-through
      const face = compass ?? run.heading ?? routeBrg;          // the way the phone points, when the compass is available
      runnerMarker(p, face);
      map.getSource('nav-done').setData(fc([line(run.pts.map(q => [q[0], q[1]]))]));
      camTo(p, compass ?? (run.offRoute ? run.heading : routeBrg), 900);
    }
    renderLive();
  }
  // off the route for a few fixes in a row: plan a new route from here to the same finish, with the same conditions
  const REROUTE_FIXES = 3, REROUTE_GAP_MS = 20000;
  function reroute(p) {
    run.lastReroute = Date.now();
    if (typeof planPath !== 'function') return;
    const dest = R.c[R.c.length - 1];
    run.rerouting = true; renderLive();
    setTimeout(() => {                                        // let the "re-planning…" line show first
      const c = run && planPath(p, dest);
      if (!run) return;
      run.rerouting = false;
      if (!c || c.length < 2) { run.toast = { txt: L('附近找不到可走的路，請回到原路線', 'No walkable way nearby: head back to the route'), until: Date.now() + 6000 }; renderLive(); return; }
      run.base = run.dist;                                    // the new route starts here: total = distance so far + new route
      R = { c, cum: measure(c) }; R.total = R.cum[R.cum.length - 1];
      run.along = 0; run.off = 0; run.offRoute = false; run.offCount = 0; run.reroutes = (run.reroutes || 0) + 1;
      map.getSource('nav-route').setData(fc([line(c)]));
      run.toast = { txt: L(`已依目前位置重新規劃路線（剩 ${km(R.total)} km）`, `Re-planned from here (${km(R.total)} km to go)`), until: Date.now() + 6000 };
      renderLive();
    }, 30);
  }
  function stopTracking() {
    if (watchId !== null) navigator.geolocation.clearWatch(watchId); watchId = null;
    clearInterval(tick); tick = null; clearInterval(run?.sim); keepAwake(false); stopCompass(); $('runSens').innerHTML = '';
  }

  // ---------- compass (gyroscope + magnetometer via DeviceOrientation): which way the runner faces ----------
  // iOS asks for permission, and only inside a tap, so askCompass() is called from START / 出發. Android gives an absolute heading.
  let compass = null, compassEvt = null, lastTurn = 0;
  const sens = { gps: null, dir: null };                    // 'wait' | 'ok' | 'no' | 'none'
  function renderSens() {
    const t = { ok: '✓', no: '✕', wait: '…', none: '—' }, cls = { ok: 'ok', no: 'no', wait: 'wait', none: 'no' };
    $('runSens').innerHTML = sens.gps ? `<i class="${cls[sens.gps]}">GPS ${t[sens.gps]}</i><i class="${cls[sens.dir] || 'wait'}">${L('方位', 'Heading')} ${t[sens.dir] || '…'}</i>` : '';
    $('runSens').title = sens.dir === 'none' ? L('這台裝置沒有方位感測器，朝向改用 GPS 移動方向', 'No compass on this device: heading follows your GPS movement')
      : sens.dir === 'no' ? L('沒有允許動作與方向權限，朝向改用 GPS 移動方向', 'Motion access not allowed: heading follows your GPS movement') : '';
  }
  function onOrient(e) {
    let h = null;
    if (typeof e.webkitCompassHeading === 'number' && !isNaN(e.webkitCompassHeading)) h = e.webkitCompassHeading;   // iOS: degrees from north
    else if ((e.absolute || e.type === 'deviceorientationabsolute') && e.alpha !== null) h = 360 - e.alpha;          // Android
    if (h === null) return;
    h = (h + ((screen.orientation && screen.orientation.angle) || window.orientation || 0) + 360) % 360;              // landscape
    compass = compass === null ? h : (compass + angDiff(compass, h) * 0.25 + 360) % 360;                              // smooth the jitter
    if (sens.dir !== 'ok') { sens.dir = 'ok'; renderSens(); }
    const now = performance.now();
    if (mode !== 'running' && mode !== 'paused' || run?.previewing || now - lastTurn < 250) return;
    lastTurn = now;
    const p = run?.last || R.c[0];
    runnerMarker(p, compass); camTo(p, compass, 250);
  }
  function listenCompass() {
    compassEvt = 'ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation';
    window.addEventListener(compassEvt, onOrient);
    sens.dir = 'wait'; renderSens();
    setTimeout(() => { if (sens.dir === 'wait' && compass === null) { sens.dir = 'none'; renderSens(); } }, 3000);   // no events: no sensor
  }
  function askCompass() {
    stopCompass();
    if (typeof DeviceOrientationEvent === 'undefined') { sens.dir = 'none'; return; }
    if (typeof DeviceOrientationEvent.requestPermission === 'function')                                             // iOS 13+
      DeviceOrientationEvent.requestPermission().then(s => { if (s === 'granted') listenCompass(); else { sens.dir = 'no'; renderSens(); } })
        .catch(() => { sens.dir = 'no'; renderSens(); });
    else listenCompass();
  }
  function stopCompass() { if (compassEvt) window.removeEventListener(compassEvt, onOrient); compassEvt = null; compass = null; sens.gps = null; sens.dir = null; }
  function pause() { run.paused = run.elapsed; mode = 'paused'; render(); }
  function resume() { run.activeFrom = performance.now(); run.resumed = true; mode = 'running'; render(); }
  function finish() {
    if (mode === 'running') run.elapsed = Math.round((performance.now() - run.activeFrom) / 1000) + run.paused;
    stopPreview(true); stopTracking(); sum = summarize(run); mode = 'summary'; showSummaryView(); render();
  }

  // ---------- after the run: summary, splits, badges (history and badges stay on this device; no GPS track is saved) ----------
  const RUNS_KEY = 'runner-air-runs', BADGES_KEY = 'runner-air-badges', MIN_SAVE_M = 100;
  let sum = null;
  const readJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } };
  const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  const dayKey = ms => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date(ms));   // YYYY-MM-DD in Taipei
  function summarize(r) {
    const s = { dist: r.dist, time: r.elapsed, startedAt: r.startedAt, ctx: r.ctx, splits: [], T: null };
    s.avgPace = r.dist > 50 ? r.elapsed / (r.dist / 1000) : NaN;
    if (r.pts.length > 1) {
      const c = r.pts.map(q => [q[0], q[1]]); s.T = { c, cum: measure(c) }; s.T.total = s.T.cum[s.T.cum.length - 1];
      // per-km splits: the time at each full kilometre, interpolated between GPS points; the last partial km kept
      let prevT = r.pts[0][2], next = 1000;
      for (let i = 1; i < r.pts.length; i++) {
        const d0 = s.T.cum[i - 1], d1 = s.T.cum[i], t0 = r.pts[i - 1][2], t1 = r.pts[i][2];
        while (d1 >= next) { const tk = t0 + (t1 - t0) * (next - d0) / ((d1 - d0) || 1); s.splits.push({ m: 1000, sec: (tk - prevT) / 1000 }); prevT = tk; next += 1000; }
      }
      const restM = s.T.total - (next - 1000), restT = (r.pts[r.pts.length - 1][2] - prevT) / 1000;
      if (restM > 50) s.splits.push({ m: restM, sec: restT });
      // air along the track at the hour the run started (sampled every ~100 m): AQI, NO₂, PM2.5, O₃
      const along = pol => { const v = []; for (let d = 0; d <= s.T.total; d += 100) { const x = idwAt(pointAt(s.T, d), r.ctx.dt, pol, r.ctx.h, r.ctx.se); if (x !== null) v.push(x); } return v; };
      const mean = v => v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
      const aq = along('AQI');
      s.aqi = mean(aq); s.aqiMax = aq.length ? Math.max(...aq) : null;
      s.no2 = mean(along('NO2')); s.pm25 = mean(along('PM25')); s.o3 = mean(along('O3'));
    }
    // AQI on this route for every hour of that day type and season (sampled every ~200 m): how the start hour compares
    const G = s.T && s.T.total > 50 ? s.T : R;
    if (G) {
      const pts = []; for (let d = 0; d <= G.total; d += Math.max(200, G.total / 30)) pts.push(pointAt(G, d));
      s.byHour = [...Array(24).keys()].map(h => { const v = pts.map(p => idwAt(p, r.ctx.dt, 'AQI', h, r.ctx.se)).filter(x => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; });
      s.byHourOn = G === s.T ? 'track' : 'route';
    }
    const full = s.splits.filter(x => x.m === 1000); s.best = full.length ? Math.min(...full.map(x => x.sec)) : null;
    s.saved = r.dist >= MIN_SAVE_M;
    s.badges = s.saved ? awardBadges(s) : [];
    return s;
  }
  // badge rules (all from this run plus the on-device history)
  // g: 'run' = running, 'air' = lungs and air quality (all air values: hour means of the station data at the start hour, estimated along the track)
  const PM25_WHO = 15;                                      // μg/m³, WHO 2021 24-hour guideline
  const BADGES = [
    { id: 'first', g: 'run', icon: '1st', zh: '第一次跑步', en: 'First run', why: ['完成第一次記錄', 'First recorded run'] },
    { id: 'k3', g: 'run', icon: '3K', zh: '3 公里', en: '3K', why: ['單次跑滿 3 公里', '3 km in one run'] },
    { id: 'k5', g: 'run', icon: '5K', zh: '5 公里', en: '5K', why: ['單次跑滿 5 公里', '5 km in one run'] },
    { id: 'k10', g: 'run', icon: '10K', zh: '10 公里', en: '10K', why: ['單次跑滿 10 公里', '10 km in one run'] },
    { id: 'early', g: 'run', icon: '晨', zh: '清晨跑者', en: 'Early bird', why: ['05:00–07:59 出發', 'Started 05:00–07:59'] },
    { id: 'target', g: 'run', icon: '⏱', zh: '達成目標配速', en: 'On target', why: ['平均配速達到目標', 'Average pace met the target'] },
    { id: 'pb', g: 'run', icon: 'PB', zh: '個人最佳配速', en: 'Personal best', why: ['1 公里以上的跑步中最快的平均配速', 'Fastest average pace of runs over 1 km'] },
    { id: 'streak3', g: 'run', icon: '3', zh: '連續三天', en: '3-day streak', why: ['連續三天都有跑', 'Ran three days in a row'] },
    { id: 'runs10', g: 'run', icon: '10×', zh: '十次跑步', en: '10 runs', why: ['累計 10 次跑步', '10 runs in total'] },
    { id: 'total50', g: 'run', icon: '50', zh: '累計 50 公里', en: '50 km total', why: ['累計跑滿 50 公里', '50 km in total'] },
    { id: 'clean', g: 'air', icon: 'AQI', zh: '乾淨空氣', en: 'Clean air', why: ['沿途平均 AQI 50 以下', 'Average AQI 50 or below'] },
    { id: 'allgreen', g: 'air', icon: '綠', zh: '全程綠燈', en: 'Green all the way', why: ['沿途每一段 AQI 都在 50 以下（良好）', 'AQI 50 or below (good) on every part of the route'] },
    { id: 'besttime', g: 'air', icon: '★', zh: '挑對時段', en: 'Good timing', why: ['在當天 AQI 最低的 3 個時段出發', 'Started in one of the day\'s 3 lowest-AQI hours'] },
    { id: 'norush', g: 'air', icon: '避', zh: '避開通勤尖峰', en: 'Rush-hour dodger', why: ['平日不在 07–09、17–19 時出發（NO₂ 較高的時段）', 'Weekday start outside 07–09 and 17–19 (higher NO₂)'] },
    { id: 'lowno2', g: 'air', icon: 'NO₂', zh: '遠離廢氣', en: 'Away from exhaust', why: ['沿途 NO₂ 比同時段全市平均低 20% 以上', 'NO₂ on the route 20% or more below the city average at that hour'] },
    { id: 'pmlow', g: 'air', icon: 'PM', zh: '細懸浮微粒守門員', en: 'PM2.5 keeper', why: [`沿途 PM2.5 平均 ${PM25_WHO} μg/m³ 以下（WHO 24 小時建議值）`, `PM2.5 on the route ${PM25_WHO} μg/m³ or below (WHO 24-hour guideline)`] },
    { id: 'o3low', g: 'air', icon: 'O₃', zh: '避開臭氧高峰', en: 'Ozone dodger', why: ['沿途 O₃ 低於當天 05–22 時的全市平均', 'O₃ on the route below the city\'s 05–22 h average that day'] },
    { id: 'clean3', g: 'air', icon: '3✓', zh: '乾淨空氣三連', en: 'Three clean runs', why: ['連續 3 次跑步的沿途平均 AQI 都在 50 以下', 'Three runs in a row with average AQI 50 or below'] },
    { id: 'lung20', g: 'air', icon: '肺', zh: '肺部守護者', en: 'Lung guardian', why: ['累計 20 公里在平均 AQI 50 以下的空氣中跑', '20 km in total run in air with average AQI 50 or below'] }];
  function awardBadges(s) {
    const runs = readJSON(RUNS_KEY, []), owned = readJSON(BADGES_KEY, {}), got = [];
    const today = dayKey(s.startedAt), day = n => dayKey(s.startedAt - n * 86400000);
    const days = new Set([...runs.map(x => x.day), today]);
    const best3 = [...Array(18).keys()].map(i => i + 5).map(h => ({ h, v: cityMean(s.ctx.dt, 'AQI', h, s.ctx.se) })).filter(o => o.v !== null).sort((a, b) => a.v - b.v).slice(0, 3).map(o => o.h);
    const prevBest = Math.min(...runs.filter(x => x.dist >= 1000 && x.pace > 0).map(x => x.pace));
    const has = v => v !== null && v !== undefined;
    const no2City = cityMean(s.ctx.dt, 'NO2', s.ctx.h, s.ctx.se);
    const o3Day = (() => { const v = [...Array(18).keys()].map(i => cityMean(s.ctx.dt, 'O3', i + 5, s.ctx.se)).filter(has); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; })();
    const isClean = s.aqi !== null && s.aqi !== undefined && s.aqi <= 50;
    const last2 = runs.slice(-2);
    const cleanKm = runs.filter(x => has(x.aqi) && x.aqi <= 50).reduce((n, x) => n + x.dist, 0) + (isClean ? s.dist : 0);
    const ok = {
      first: runs.length === 0, k3: s.dist >= 3000, k5: s.dist >= 5000, k10: s.dist >= 10000, early: s.ctx.h >= 5 && s.ctx.h <= 7,
      target: s.dist >= 1000 && s.avgPace <= targetPace + 5, pb: s.dist >= 1000 && isFinite(prevBest) && s.avgPace < prevBest,
      streak3: days.has(day(1)) && days.has(day(2)), runs10: runs.length + 1 >= 10, total50: runs.reduce((n, x) => n + x.dist, 0) + s.dist >= 50000,
      clean: isClean, allgreen: has(s.aqiMax) && s.aqiMax <= 50, besttime: best3.includes(s.ctx.h),
      norush: s.ctx.dt === 'WD' && ![7, 8, 17, 18, 19].includes(s.ctx.h),
      lowno2: has(s.no2) && has(no2City) && no2City > 0 && s.no2 <= no2City * 0.8,
      pmlow: has(s.pm25) && s.pm25 <= PM25_WHO, o3low: has(s.o3) && has(o3Day) && s.o3 < o3Day,
      clean3: isClean && last2.length === 2 && last2.every(x => has(x.aqi) && x.aqi <= 50),
      lung20: cleanKm >= 20000 };
    for (const b of BADGES) if (ok[b.id]) got.push({ id: b.id, isNew: b.id === 'pb' || !owned[b.id] });
    got.forEach(g => { if (!owned[g.id]) owned[g.id] = today; });
    runs.push({ day: today, at: s.startedAt, dist: Math.round(s.dist), time: s.time, pace: Math.round(s.avgPace) || 0, aqi: s.aqi ? Math.round(s.aqi) : null, h: s.ctx.h,
      no2: has(s.no2) ? +s.no2.toFixed(1) : null, pm25: has(s.pm25) ? +s.pm25.toFixed(1) : null });
    writeJSON(RUNS_KEY, runs.slice(-200)); writeJSON(BADGES_KEY, owned);
    return got;
  }
  // bar chart: AQI on this route for each hour (05–23) of the same day type and season; the hour this run started is pink
  function hourChartHTML(s) {
    if (!s.byHour) return '';
    const H0 = 5, hrs = [...Array(19).keys()].map(i => i + H0), vals = hrs.map(h => s.byHour[h]), ok = vals.filter(v => v !== null);
    if (!ok.length) return '';
    // the y axis starts just below the lowest hour (labelled), so a few AQI points of difference are visible
    const W = 320, Hc = 120, top = 18, base = 96, ax = 24, bw = (W - ax) / hrs.length, lo = Math.min(...ok), hi = Math.max(...ok);
    const min = Math.max(0, Math.floor((lo - Math.max(4, (hi - lo) * 0.6)) / 5) * 5), max = hi + Math.max(2, (hi - lo) * 0.15);
    const y = v => base - (v - min) / (max - min) * (base - top);
    const sh = s.ctx.h, mine = s.byHour[sh];
    const best = hrs.filter(h => s.byHour[h] !== null).reduce((b, h) => s.byHour[h] < s.byHour[b] ? h : b, hrs.find(h => s.byHour[h] !== null));
    const worst = hrs.filter(h => s.byHour[h] !== null).reduce((b, h) => s.byHour[h] > s.byHour[b] ? h : b, best);
    const level = v => AQI_RAMP[BREAKS.AQI.filter(x => v >= x).length];
    const bars = hrs.map((h, i) => { const v = s.byHour[h]; if (v === null) return '';
      const me = h === sh, x = ax + i * bw + 1.5, w = bw - 3;
      return `<rect x="${x.toFixed(1)}" y="${y(v).toFixed(1)}" width="${w.toFixed(1)}" height="${(base - y(v)).toFixed(1)}" rx="2.5" fill="${me ? '#ff2e93' : level(v)}" opacity="${me ? 1 : 0.45}"/>`
        + (me || h === best ? `<text x="${(x + w / 2).toFixed(1)}" y="${(y(v) - 5).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="800" fill="${me ? '#c2187a' : '#1f7a47'}">${Math.round(v)}</text>` : ''); }).join('');
    const ticks = [6, 9, 12, 15, 18, 21].map(h => `<text x="${(ax + (h - H0) * bw + bw / 2).toFixed(1)}" y="${base + 14}" text-anchor="middle" font-size="10" fill="#8a8f98">${String(h).padStart(2, '0')}</text>`).join('');
    const inChart = sh >= H0;
    const diff = mine !== null && mine !== undefined && s.byHour[best] !== null ? mine - s.byHour[best] : null;
    const say = mine === null || mine === undefined ? '' : diff !== null && Math.round(diff) <= 0
      ? L(`你在 ${hh(sh)} 出發，沿途 AQI 約 <b>${Math.round(mine)}</b>，正是這天最好的時段。`, `You started at ${hh(sh)}: AQI about <b>${Math.round(mine)}</b> on the route — the best hour of the day.`)
      : L(`你在 ${hh(sh)} 出發，沿途 AQI 約 <b>${Math.round(mine)}</b>；最好的 ${hh(best)} 約 ${Math.round(s.byHour[best])}（低 ${Math.round(diff)}），最差的 ${hh(worst)} 約 ${Math.round(s.byHour[worst])}。`,
          `You started at ${hh(sh)}: AQI about <b>${Math.round(mine)}</b> on the route; the best hour, ${hh(best)}, is about ${Math.round(s.byHour[best])} (${Math.round(diff)} lower), the worst, ${hh(worst)}, about ${Math.round(s.byHour[worst])}.`);
    return `<div class="sumTitle">${L('不同時段跑，空氣差多少', 'The air at other hours')}<small>${DT(s.ctx.dt)}・${SE(s.ctx.se).split(/（| \(/)[0]}</small></div>
      <svg class="hourChart" viewBox="0 0 ${W} ${Hc}" role="img" aria-label="${L('這條路線每小時的平均 AQI', 'Average AQI on this route by hour')}">
        <line x1="${ax}" x2="${W}" y1="${base}" y2="${base}" stroke="#e3e5e8"/><line x1="${ax}" x2="${W}" y1="${y(hi).toFixed(1)}" y2="${y(hi).toFixed(1)}" stroke="#eef0f2" stroke-dasharray="3 3"/>
        <text x="${ax - 4}" y="${base + 3}" text-anchor="end" font-size="9.5" fill="#8a8f98">${min}</text><text x="${ax - 4}" y="${(y(hi) + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#8a8f98">${Math.round(hi)}</text><text x="0" y="9" font-size="9" font-weight="700" fill="#8a8f98">AQI</text>${bars}${ticks}
        ${inChart ? '' : `<text x="${W - 4}" y="12" text-anchor="end" font-size="10" fill="#c2187a">${L(`出發 ${hh(sh)}（圖外）`, `start ${hh(sh)} (off chart)`)}</text>`}</svg>
      <div class="hourLegend"><span><i style="background:#ff2e93"></i>${L('你出發的時段', 'Your start hour')}</span><span><i style="background:#3fae49;opacity:.45"></i>${L('其他時段（顏色＝AQI 等級）', 'Other hours (colour = AQI level)')}</span></div>
      <p class="hourSay">${say}</p>
      <div class="runNote">${L(`${s.byHourOn === 'track' ? '依實際軌跡' : '依規劃路線'}取樣，各時段為一年同類日、同季節的小時平均，依距離推估，不是沿線實測。`, `Sampled along ${s.byHourOn === 'track' ? 'your track' : 'the planned route'}; each bar is the hourly mean for the same day type and season over one year, estimated by distance, not measured on the route.`)}</div>`;
  }
  function summaryHTML() {
    const s = sum, owned = readJSON(BADGES_KEY, {}), when = new Intl.DateTimeFormat(L('zh-TW', 'en-GB'), { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(s.startedAt));
    const diff = s.dist > 50 ? Math.round(s.time - s.dist / 1000 * targetPace) : null;
    const cell = (k, v) => `<div><span>${k}</span><b>${v}</b></div>`;
    const full = s.splits.filter(x => x.m === 1000), slow = Math.max(...s.splits.map(x => x.sec / (x.m / 1000)), 1);
    const splits = s.splits.length ? s.splits.map((x, i) => { const p = x.sec / (x.m / 1000), best = x.m === 1000 && x.sec === s.best && full.length > 1;
      return `<div class="split${best ? ' best' : ''}"><span>${x.m === 1000 ? `${i + 1} km` : `${(x.m / 1000).toFixed(2)} km`}</span><i style="width:${Math.max(8, p / slow * 100).toFixed(0)}%"></i><b>${pace(p)}</b></div>`; }).join('')
      : `<div class="runNote">${L('距離不到 1 公里，沒有分段。', 'Under 1 km: no splits.')}</div>`;
    const earned = s.badges.map(g => { const b = BADGES.find(x => x.id === g.id);
      return `<div class="badge${g.isNew ? ' new' : ''}" title="${L(...b.why)}"><i>${b.icon}</i><span>${L(b.zh, b.en)}</span>${g.isNew ? '<em>NEW</em>' : ''}</div>`; }).join('');
    return `<div class="sumHead"><div class="runBig"><b>${km(s.dist)}</b><span>km</span></div><div class="runSub">${L('跑步完成', 'Run complete')}・${when}</div></div>
      <div class="sumGrid">${cell(L('時間', 'Time'), clock(s.time))}${cell(L('平均配速', 'Avg pace'), pace(s.avgPace))}${cell(L('最快一公里', 'Fastest km'), s.best ? pace(s.best) : '—')}
        ${cell(L('沿途平均 AQI', 'Avg AQI on route'), s.aqi ? Math.round(s.aqi) : '—')}${cell(L('出發時段', 'Start hour'), hh(s.ctx.h))}
        ${cell(L('與目標配速', 'vs target'), diff === null ? '—' : diff > 0 ? L(`慢 ${clock(diff)}`, `${clock(diff)} slow`) : L(`快 ${clock(-diff)}`, `${clock(-diff)} fast`))}</div>
      <div class="sumTitle">${L('分段配速', 'Splits')}</div><div class="splits">${splits}</div>
      ${hourChartHTML(s)}
      ${s.aqi ? `<div class="sumTitle">${L('肺部與空氣', 'Lungs & air')}</div>
      <div class="sumAir">${[[L('最高 AQI', 'Max AQI'), s.aqiMax !== null ? Math.round(s.aqiMax) : '—', ''], ['PM2.5', s.pm25 != null ? s.pm25.toFixed(1) : '—', 'μg/m³'], ['NO₂', s.no2 != null ? s.no2.toFixed(1) : '—', 'ppb'], ['O₃', s.o3 != null ? s.o3.toFixed(1) : '—', 'ppb']]
        .map(([k, v, u]) => `<div><span>${k}</span><b>${v}<small>${u}</small></b></div>`).join('')}</div>
      <div class="runNote">${L('出發時段的測站小時平均，依距離推估到路線上，不是沿線實測。', 'Hourly station means for the start hour, estimated along the route by distance; not measured on the route.')}</div>` : ''}
      <div class="sumTitle">${L('這次的成就', 'Badges this run')}<small>${L(`已解鎖 ${Object.keys(owned).length}／${BADGES.length}`, `${Object.keys(owned).length} of ${BADGES.length} unlocked`)}</small></div>
      <div class="badges">${earned || `<div class="runNote">${s.saved ? L('這次沒有新成就，繼續加油！', 'No badges this time — keep going!') : L(`距離不到 ${MIN_SAVE_M} m，這次不列入紀錄。`, `Under ${MIN_SAVE_M} m: not saved.`)}</div>`}</div>
      <details class="allBadges"><summary>${L('全部成就', 'All badges')}</summary>
        ${[['run', L('跑步', 'Running')], ['air', L('肺部與空氣品質', 'Lungs & air quality')]].map(([g, t]) => `<div class="sumSub">${t}</div><div class="badges">${BADGES.filter(b => b.g === g).map(b =>
          `<div class="badge${owned[b.id] ? '' : ' locked'}" title="${L(...b.why)}"><i>${b.icon}</i><span>${L(b.zh, b.en)}</span><small>${L(...b.why)}</small></div>`).join('')}</div>`).join('')}
      </details>
      <div class="runNote">${L('紀錄與成就只存在這台裝置的瀏覽器裡；跑步軌跡不保存。', 'History and badges stay in this browser only; the GPS track is not kept.')}</div>`;
  }
  // the whole track, seen from above at an angle
  function showSummaryView() {
    if (!sum || !sum.T) return;
    map.getSource('nav-route').setData(fc([line(sum.T.c)])); map.getSource('nav-done').setData(fc([]));
    const b = new maplibregl.LngLatBounds(); sum.T.c.forEach(p => b.extend(p));
    // the run view leaves a large map padding; clear it first, or the fit has no room and returns nothing
    map.jumpTo({ padding: { top: 0, bottom: 0, left: 0, right: 0 } });
    const pd = isPhone() ? { top: 110, bottom: Math.round(innerHeight * 0.58), left: 30, right: 30 } : { top: 80, bottom: 80, left: 420, right: 60 };
    const cam = map.cameraForBounds(b, { padding: pd, bearing: map.getBearing() });
    if (cam) map.easeTo({ center: cam.center, zoom: Math.max(12, (cam.zoom ?? 15) - 0.4), pitch: 45, bearing: map.getBearing(), padding: pd, duration: 1200 });   // same padding: the route sits in the strip above the card
    const end = sum.T.c[sum.T.c.length - 1]; runnerMarker(end);
  }

  // keep the screen on while running (Screen Wake Lock API, where the browser supports it)
  async function keepAwake(on) {
    try { if (on && 'wakeLock' in navigator) { wake = await navigator.wakeLock.request('screen'); } else if (!on && wake) { await wake.release(); wake = null; } } catch (e) {}
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && mode === 'running' && !wake) keepAwake(true); });

  // test / demo only (?simrun in the address): runs along the route at about 3 m/s, ten times faster than real time
  // ?simrun&simoff: leaves the route sideways after 300 m, to test re-routing
  function simulate() {
    let d = 0, simR = R, off = [0, 0]; const t0 = Date.now(), simOff = /[?&]simoff\b/.test(location.search);
    run.sim = setInterval(() => { if (mode !== 'running') return;
      if (simR !== R) { simR = R; d = 0; off = [0, 0]; }                 // re-planned: follow the new route from its start
      d = Math.min(R.total, d + 30);
      if (simOff && !run.reroutes && d >= 300) off = [Math.min(off[0] + 0.00025, 0.0008), 0];   // drift east, about 25 m a step
      const p0 = pointAt(R, d), p = [p0[0] + off[0], p0[1] + off[1]], jitter = [(Math.random() - .5) * 0.00004, (Math.random() - .5) * 0.00004];
      run.activeFrom -= 9000;                                     // ten seconds of running per real second
      onPos([p[0] + jitter[0], p[1] + jitter[1]], 8, t0 + (Date.now() - t0) * 10); if (d >= R.total) clearInterval(run.sim); }, 1000);
  }

  LANG_HOOKS.push(() => { if (mode) render(); });
  function go(coords) { ready(coords); if (mode === 'ready') start(); }        // phone 出發: straight into the run
  window.RunMode = { ready, go, exit, setPace, get pace() { return targetPace; }, get mode() { return mode; } };
})();
