/* Dashboard for the fire simulator: map, scenario controls, timeline and outcome panels. */
"use strict";

(() => {
  const D = window.DEMO_DATA;
  const P = Sim.prepare(D);
  const B = D.buildings, NB = P.nb;
  const nx = D.grid.nx, ny = D.grid.ny;
  const [GW, GS, GE, GN] = D.grid.bounds;
  const WH = D.weather.hours;

  const COL = {
    off: "#257de0", on: "#00b894",
    burned: [71, 71, 71], veg: [0, 138, 23],
    road: "#a8a8a8", roadMajor: "#666666", blocked: "#dc3c3d",
    bSafe: "#9c9c9c", bThreat: "#fbb315", bDamaged: "#f18a59", bLost: "#dc3c3d", bDefended: "#0aac23",
    car: "#6a4ce2",
  };
  // fire by time since the fire reached a spot: bright front, burning, embers, burned out
  const FIRE_STOPS = [  // [minutes since arrival, r, g, b, alpha]
    [-5, 255, 214, 102, 0], [0, 255, 236, 160, 150], [2, 255, 240, 170, 250], [8, 255, 190, 60, 245],
    [18, 244, 114, 48, 240], [30, 196, 43, 28, 235], [60, 96, 30, 22, 225], [120, 62, 58, 56, 170],
    [180, 71, 71, 71, 140],
  ];
  // one-hue sequential ramps, light -> dark
  const RAMP_FLAM = ["#dcefd8", "#a6d79c", "#5fb35a", "#2f8f3a", "#1d6e2c", "#0f4d1e"];
  const RAMP_VULN = ["#84b9f3", "#338ced", "#1b64be", "#0e3d7e"];
  const RAMP_ARRIVAL = ["#7d2e0b", "#a8400f", "#d4561c", "#f47230", "#f8a070", "#fbcfb0"]; // early = dark
  const FLAM_LEVELS = [0.2, 0.4, 0.6, 0.7, 0.8, 0.9];

  const fmt = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
  const fmt1 = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });
  const fmt2 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const hhmm = m => { const h = Math.floor(m / 60), mm = Math.round(m % 60); return `T+${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`; };
  const compass = d => ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"][Math.round(d / 22.5) % 16];
  const dayLabel = d => new Date(Date.UTC(2025, 0, 1 + d)).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const durLabel = h => h < 24 ? `${h} h` : `${fmt1.format(h / 24)} day${h > 24 ? "s" : ""}`;
  const Hmin = () => st.hours * 60;
  const hourLabel = h => `${String(h).padStart(2, "0")}:00–${String(h + 1).padStart(2, "0")}:00`;
  const hex2rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));

  const st = {
    climate: "today", hourIdx: D.weather.hottest,
    mode: "point", radius: 300, ignition: null,
    plan: { belt: true, warning: true, units: true }, view: "on", mapView: "sim",
    settings: "default", adv: null,
    t: 0, playing: false, speed: 30, hours: 12,
    layers: { roads: true, buildings: true, cars: true, services: true },
    R: { off: null, on: null }, ready: false,
  };

  // ---------------------------------------------------------------- weather and parameters
  const ADV = [  // advanced settings: key, label, min, max, step, format
    ["Weather", [
      ["wind", "Wind speed", 0, 25, 0.1, v => `${fmt1.format(v)} m/s`],
      ["windFrom", "Wind from", 0, 359, 1, v => `${compass(v)} (${v}°)`],
      ["temp", "Temperature", 10, 48, 0.1, v => `${fmt1.format(v)} °C`],
      ["rh", "Humidity", 3, 100, 1, v => `${v} %`],
    ]],
    ["Fire spread", [
      ["spreadMult", "Spread rate", 0.25, 3, 0.05, v => `× ${fmt2.format(v)}`],
      ["windCoef", "Wind effect", 0, 0.35, 0.01, v => fmt2.format(v)],
      ["slopeCoef", "Slope effect", 0, 6, 0.1, v => fmt1.format(v)],
      ["beltFactor", "Belt slows spread to", 0.1, 1, 0.05, v => `× ${fmt2.format(v)}`],
    ]],
    ["People and buildings", [
      ["ppd", "Persons per dwelling", 1, 4, 0.1, v => fmt1.format(v)],
      ["stairMin", "Stairs, per storey", 0, 5, 0.25, v => `${fmt2.format(v)} min`],
      ["lostVuln", "Lost if vulnerability ≥", 0.3, 0.9, 0.05, v => fmt2.format(v)],
    ]],
  ];
  const defaultAdv = () => ({ ...Sim.hourWeather(D, st.hourIdx), ...Sim.DEFAULTS, ppd: D.persons_per_dwelling });
  const baseWeather = () => st.settings === "advanced"
    ? { temp: st.adv.temp, rh: st.adv.rh, wind: st.adv.wind, windFrom: st.adv.windFrom }
    : Sim.hourWeather(D, st.hourIdx);
  function params() {
    if (st.settings !== "advanced") return {};
    const { temp, rh, wind, windFrom, ...p } = st.adv;
    return p;
  }
  const curParams = () => ({ ...Sim.DEFAULTS, ppd: D.persons_per_dwelling, ...params() });
  const ppdScale = () => curParams().ppd / D.persons_per_dwelling;

  // ---------------------------------------------------------------- map
  const map = L.map("map", { zoomControl: true, minZoom: 10, maxZoom: 18 });
  map.fitBounds([[D.bbox[1], D.bbox[0]], [D.bbox[3], D.bbox[2]]]);
  L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
    maxNativeZoom: 16, maxZoom: 18,
    attribution: "Background: Esri, HERE, Garmin, &copy; OpenStreetMap contributors",
  }).addTo(map);
  document.getElementById("areaName").textContent = D.name;

  const pSW = L.CRS.EPSG3857.project(L.latLng(GS, GW)), pNE = L.CRS.EPSG3857.project(L.latLng(GN, GE));
  const cellMerc = (pNE.x - pSW.x) / nx;
  function cellRC(latlng) {
    const p = L.CRS.EPSG3857.project(latlng);
    return [Math.floor((pNE.y - p.y) / cellMerc), Math.floor((p.x - pSW.x) / cellMerc)];
  }
  function cellsInRadius(latlng, radiusM) {
    const [r0, c0] = cellRC(latlng);
    const rc = Math.max(0, radiusM / D.grid.cell_m);
    const k = Math.ceil(rc), out = [];
    for (let dr = -k; dr <= k; dr++) for (let dc = -k; dc <= k; dc++) {
      const r = r0 + dr, c = c0 + dc;
      if (r < 0 || r >= ny || c < 0 || c >= nx) continue;
      if (Math.hypot(dr, dc) <= Math.max(rc, 0.5)) out.push(r * nx + c);
    }
    return out;
  }
  function cellsAlongLine(latlngs) {
    const set = new Set();
    for (let i = 0; i + 1 < latlngs.length; i++) {
      const a = latlngs[i], b = latlngs[i + 1];
      const steps = Math.max(1, Math.ceil(map.distance(a, b) / (D.grid.cell_m / 2)));
      for (let s = 0; s <= steps; s++) {
        const ll = L.latLng(a.lat + (b.lat - a.lat) * s / steps, a.lng + (b.lng - a.lng) * s / steps);
        cellsInRadius(ll, 60).forEach(c => set.add(c));
      }
    }
    return [...set];
  }

  // ---------------------------------------------------------------- static rasters
  function cellCanvas(colorOf) {
    const cv = document.createElement("canvas");
    cv.width = nx; cv.height = ny;
    const ctx = cv.getContext("2d"), img = ctx.createImageData(nx, ny);
    for (let i = 0; i < nx * ny; i++) { const c = colorOf(i); if (c) img.data.set(c, i * 4); }
    ctx.putImageData(img, 0, 0);
    return cv;
  }
  const backdropCanvas = cellCanvas(i => {
    const f = P.fuel[i];
    return f > 1 ? [COL.veg[0], COL.veg[1], COL.veg[2], 10 + 70 * P.flam[f] * P.flam[f]] : null;
  });
  const flamLevel = fl => FLAM_LEVELS.reduce((best, v, k) => Math.abs(v - fl) < Math.abs(FLAM_LEVELS[best] - fl) ? k : best, 0);
  const flamCanvas = cellCanvas(i => {
    const f = P.fuel[i];
    if (f === 0) return null;
    return [...hex2rgb(RAMP_FLAM[flamLevel(P.flam[f])]), 205];
  });

  // ---------------------------------------------------------------- smooth fire field
  // The 100 m arrival times are interpolated onto a grid UP times finer, so the fire front is a
  // smooth curve instead of square cells, and coloured by how long ago the fire arrived there.
  const UP = 4, UW = nx * UP, UH = ny * UP;
  const fireCanvas = document.createElement("canvas");
  fireCanvas.width = UW; fireCanvas.height = UH;
  const fireCtx = fireCanvas.getContext("2d"), fireImg = fireCtx.createImageData(UW, UH);
  const firePix = new Uint32Array(fireImg.data.buffer);
  const pack = (r, g, b, a) => ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
  const AGE_MIN = FIRE_STOPS[0][0], AGE_MAX = FIRE_STOPS[FIRE_STOPS.length - 1][0];
  const fireLUT = new Uint32Array(AGE_MAX - AGE_MIN + 1);
  for (let a = AGE_MIN; a <= AGE_MAX; a++) {
    let k = 0;
    while (k < FIRE_STOPS.length - 2 && FIRE_STOPS[k + 1][0] < a) k++;
    const s0 = FIRE_STOPS[k], s1 = FIRE_STOPS[k + 1], f = Math.max(0, Math.min(1, (a - s0[0]) / (s1[0] - s0[0])));
    const v = j => Math.round(s0[j] + (s1[j] - s0[j]) * f);
    fireLUT[a - AGE_MIN] = pack(v(1), v(2), v(3), v(4));
  }
  const arrivalLUT = RAMP_ARRIVAL.map(h => pack(...hex2rgb(h), 215));

  function upsample(burn, H) {
    const cap = H + 90, g = new Float32Array(nx * ny), out = new Float32Array(UW * UH);
    for (let i = 0; i < g.length; i++) g[i] = burn[i] > H ? cap : burn[i];
    for (let y = 0; y < UH; y++) {
      const fy = (y + 0.5) / UP - 0.5;
      let y0 = Math.floor(fy), ty = fy - y0;
      if (y0 < 0) { y0 = 0; ty = 0; } else if (y0 >= ny - 1) { y0 = ny - 1; ty = 0; }
      const y1 = Math.min(y0 + 1, ny - 1);
      for (let x = 0; x < UW; x++) {
        const fx = (x + 0.5) / UP - 0.5;
        let x0 = Math.floor(fx), tx = fx - x0;
        if (x0 < 0) { x0 = 0; tx = 0; } else if (x0 >= nx - 1) { x0 = nx - 1; tx = 0; }
        const x1 = Math.min(x0 + 1, nx - 1);
        const a = g[y0 * nx + x0], b = g[y0 * nx + x1], c = g[y1 * nx + x0], d = g[y1 * nx + x1];
        out[y * UW + x] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
      }
    }
    return out;
  }
  let fireDrawnFor = null;
  function updateFire(R, t, kind) {
    const key = `${st.view}|${kind}|${Math.round(t * 2)}|${R.burn.length}|${R.stamp}`;
    if (key === fireDrawnFor) return;
    fireDrawnFor = key;
    R.up = R.up || upsample(R.burn, R.H);
    const U = R.up;
    firePix.fill(0);
    if (kind === "sim") {
      for (let i = 0; i < U.length; i++) {
        const age = t - U[i];
        if (age < AGE_MIN) continue;
        firePix[i] = fireLUT[Math.min(AGE_MAX, Math.floor(age)) - AGE_MIN];
      }
    } else {
      const band = R.H / RAMP_ARRIVAL.length;
      for (let i = 0; i < U.length; i++) {
        const u = U[i];
        if (u > t || u > R.H) continue;
        firePix[i] = arrivalLUT[Math.min(RAMP_ARRIVAL.length - 1, Math.floor(u / band))];
      }
    }
    fireCtx.putImageData(fireImg, 0, 0);
  }

  // ---------------------------------------------------------------- canvas layer
  let projZoom = null, bxy = null, exy = null;
  function ensureProjected(z) {
    if (z === projZoom) return;
    projZoom = z;
    bxy = new Float64Array(NB * 2);
    for (let i = 0; i < NB; i++) {
      const p = map.project([B.lat[i], B.lon[i]], z);
      bxy[2 * i] = p.x; bxy[2 * i + 1] = p.y;
    }
    exy = D.edges.map(e => {
      const a = new Float64Array(e.path.length * 2);
      e.path.forEach((ll, j) => { const p = map.project(ll, z); a[2 * j] = p.x; a[2 * j + 1] = p.y; });
      return a;
    });
  }
  const DynLayer = L.Layer.extend({
    onAdd(m) {
      this._c = L.DomUtil.create("canvas", "dyn-layer");
      m.getPanes().overlayPane.appendChild(this._c);
      m.on("moveend resize", this._reset, this);
      m.on("zoomstart", () => { this._c.style.visibility = "hidden"; });
      m.on("zoomend", () => { this._c.style.visibility = "visible"; this._reset(); });
      this._reset();
    },
    _reset() {
      const size = map.getSize(), dpr = window.devicePixelRatio || 1;
      this._c.width = size.x * dpr; this._c.height = size.y * dpr;
      this._c.style.width = size.x + "px"; this._c.style.height = size.y + "px";
      L.DomUtil.setPosition(this._c, map.containerPointToLayerPoint([0, 0]));
      this.redraw();
    },
    redraw() {
      if (!this._c) return;
      const ctx = this._c.getContext("2d"), dpr = window.devicePixelRatio || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, this._c.width, this._c.height);
      draw(ctx);
    },
  });
  const dyn = new DynLayer().addTo(map);
  function offsets() {
    const o = map.containerPointToLayerPoint([0, 0]), po = map.getPixelOrigin();
    return [po.x + o.x, po.y + o.y];
  }

  const vulnClass = v => { const p = curParams(); return v < 0.4 ? 0 : v < p.lostVuln ? 1 : v < p.emberVuln ? 2 : 3; };
  function buildingColor(R, i, t) {
    if (st.mapView === "vuln") return RAMP_VULN[vulnClass(B.vuln[i])];
    if (st.mapView !== "sim" || !R) return COL.bSafe;
    if (R.stateT[i] <= t) return [COL.bSafe, COL.bDamaged, COL.bLost, COL.bDefended][R.state[i]];
    if (R.threatT[i] <= t) return COL.bThreat;
    return COL.bSafe;
  }

  function draw(ctx) {
    const z = map.getZoom();
    ensureProjected(z);
    const [ox, oy] = offsets();
    const R = st.R[st.view], t = st.t, mv = st.mapView;
    const nw = map.project([GN, GW], z), se = map.project([GS, GE], z);
    const gx = nw.x - ox, gy = nw.y - oy, gw = se.x - nw.x, gh = se.y - nw.y;
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
    if (mv === "sim") ctx.drawImage(backdropCanvas, gx, gy, gw, gh);
    if (mv === "flam") { ctx.globalAlpha = 0.85; ctx.drawImage(flamCanvas, gx, gy, gw, gh); ctx.globalAlpha = 1; }
    if (R && (mv === "sim" || mv === "arrival")) {
      updateFire(R, t, mv);
      ctx.drawImage(fireCanvas, gx, gy, gw, gh);
    }
    if (st.layers.roads) {
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      const showClosed = R && mv === "sim";
      for (const pass of [0, 1]) {  // open roads first, closed roads on top
        D.edges.forEach((e, i) => {
          const closed = showClosed && R.edgeBurn[i] <= t;
          if ((pass === 1) !== !!closed) return;
          const a = exy[i];
          ctx.beginPath();
          ctx.moveTo(a[0] - ox, a[1] - oy);
          for (let j = 2; j < a.length; j += 2) ctx.lineTo(a[j] - ox, a[j + 1] - oy);
          ctx.strokeStyle = closed ? COL.blocked : e.major ? COL.roadMajor : COL.road;
          ctx.lineWidth = (e.major ? 2.2 : z >= 14 ? 1.2 : 0.7) + (closed ? 1.2 : 0);
          ctx.stroke();
        });
      }
    }
    if (st.layers.buildings) {
      const big = mv === "vuln" ? 0.6 : 0;
      const rad = (z >= 16 ? 3.5 : z >= 15 ? 2.6 : z >= 14 ? 2 : z >= 13 ? 1.5 : 1.1) + big;
      const groups = new Map();
      for (let i = 0; i < NB; i++) {
        const c = buildingColor(R, i, t);
        if (!groups.has(c)) groups.set(c, []);
        groups.get(c).push(i);
      }
      const rank = c => mv === "vuln" ? RAMP_VULN.indexOf(c) : c === COL.bSafe ? -1 : 0;  // safe or low first
      for (const c of [...groups.keys()].sort((a, b) => rank(a) - rank(b))) {
        ctx.fillStyle = c;
        ctx.beginPath();
        for (const i of groups.get(c)) {
          const x = bxy[2 * i] - ox, y = bxy[2 * i + 1] - oy;
          ctx.moveTo(x + rad, y); ctx.arc(x, y, rad, 0, 2 * Math.PI);
        }
        ctx.fill();
        if (rad >= 2) { ctx.strokeStyle = "rgba(0,0,0,.35)"; ctx.lineWidth = 0.6; ctx.stroke(); }
      }
    }
    if (st.layers.cars && R && mv === "sim") {
      const seen = new Set();
      ctx.fillStyle = COL.car; ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let i = 0; i < NB; i++) {
        if (R.outcome[i] !== 1 || t < R.depart[i] || t >= R.arriveT[i]) continue;
        const node = B.node[i];
        if (seen.has(node)) continue;
        seen.add(node);
        const pos = Sim.carPosition(P, R, i, t);
        if (!pos) continue;
        const p = map.project(pos, z);
        const x = p.x - ox, y = p.y - oy;
        ctx.moveTo(x + 3, y); ctx.arc(x, y, 3, 0, 2 * Math.PI);
      }
      ctx.stroke(); ctx.fill();
    }
  }

  // ---------------------------------------------------------------- services, exits, places
  const svcLayer = L.layerGroup().addTo(map);
  const letter = { fire_station: "F", police: "P", ambulance_station: "A", hospital: "H" };
  const svcLabel = { fire_station: "Fire station", police: "Police", ambulance_station: "Ambulance post", hospital: "Health centre" };
  D.services.forEach(s => {
    L.marker([s.lat, s.lon], {
      icon: L.divIcon({ className: "", html: `<div class="svc">${letter[s.kind] || "?"}</div>`, iconSize: [22, 22], iconAnchor: [11, 11] }),
      title: `${svcLabel[s.kind] || s.kind}: ${s.name}`,
    }).bindTooltip(`${svcLabel[s.kind] || s.kind}: ${s.name}`).addTo(svcLayer);
  });
  const exitMarkers = D.exits.map(n => L.marker([D.nodes.lat[n], D.nodes.lon[n]], {
    icon: L.divIcon({ className: "", html: `<div class="exit">EXIT</div>`, iconSize: [30, 14], iconAnchor: [15, 7] }),
    keyboard: false,
  }).bindTooltip("Exit road out of the study area").addTo(svcLayer));
  const placeMarkers = [...D.places].sort((a, b) => b.population - a.population).map(p => L.marker([p.lat, p.lon], {
    icon: L.divIcon({ className: "", html: `<div class="place">${p.name}</div>`, iconSize: [0, 0], iconAnchor: [-14, 7] }),
    interactive: false, keyboard: false, zIndexOffset: 1000,  // names stay readable over service markers
  }).addTo(svcLayer));
  // hide a village label that would overlap a bigger village's label
  function declutter() {
    const kept = [];
    for (const m of placeMarkers) {
      const el = m.getElement()?.firstChild;
      if (!el) continue;
      el.style.visibility = "";
      const r = el.getBoundingClientRect();
      if (kept.some(k => r.left < k.right + 4 && r.right + 4 > k.left && r.top < k.bottom && r.bottom > k.top)) el.style.visibility = "hidden";
      else kept.push(r);
    }
  }
  map.on("zoomend", declutter);
  function updateExits() {
    const R = st.R[st.view];
    exitMarkers.forEach((m, j) => {
      const el = m.getElement()?.firstChild;
      if (!el) return;
      el.classList.toggle("closed", !!(R && st.mapView === "sim" && R.burn[D.nodes.cell[D.exits[j]]] <= st.t));
    });
  }

  // ---------------------------------------------------------------- ignition
  const ignitionLayer = L.layerGroup().addTo(map);
  function setIgnition(cells, shape) {
    st.ignition = cells;
    ignitionLayer.clearLayers();
    if (shape) shape.addTo(ignitionLayer);
    document.getElementById("hint").style.display = cells ? "none" : "";
    st.t = 0; setPlaying(false);
    runAll();
  }
  function pointIgnition(latlng) {
    setIgnition(cellsInRadius(latlng, st.radius),
      L.circle(latlng, { radius: st.radius, color: "#191919", weight: 1.5, dashArray: "4 3", fill: false, interactive: false }));
  }
  let drawing = null;
  map.on("click", e => { if (st.mode === "point" && !drawing) pointIgnition(e.latlng); });
  map.on("mousedown", e => {
    if (st.mode !== "line") return;
    map.dragging.disable();
    drawing = { pts: [e.latlng], line: L.polyline([e.latlng], { color: "#191919", weight: 2, dashArray: "4 3" }).addTo(map) };
  });
  map.on("mousemove", e => {
    if (drawing) { drawing.pts.push(e.latlng); drawing.line.setLatLngs(drawing.pts); }
    else hoverAt(e);
  });
  map.on("mouseup", () => {
    if (!drawing) return;
    map.dragging.enable();
    const d = drawing; drawing = null;
    map.removeLayer(d.line);
    if (d.pts.length < 2) return;
    setIgnition(cellsAlongLine(d.pts), L.polyline(d.pts, { color: "#191919", weight: 2, dashArray: "4 3", interactive: false }));
  });

  // ---------------------------------------------------------------- simulation
  let stamp = 0;
  function runAll() {
    if (!st.ignition) {
      setReady(false); st.R = { off: null, on: null }; buildCharts(); refresh(); return; }
    const wx = Sim.weatherFor(st.climate, baseWeather());
    const t0 = performance.now(), p = params();
    st.R.off = Sim.run(P, { wx, ignition: st.ignition, plan: { belt: false, warning: false, units: false }, params: p, hours: st.hours });
    st.R.on = Sim.run(P, { wx, ignition: st.ignition, plan: { ...st.plan }, params: p, hours: st.hours });
    st.R.off.stamp = st.R.on.stamp = ++stamp;
    console.log(`simulated both plans in ${Math.round(performance.now() - t0)} ms`);
    fireDrawnFor = null;
    setReady(true);
    buildCharts();
    refresh();
  }
  let rerunTimer = null;
  const rerunSoon = () => { clearTimeout(rerunTimer); rerunTimer = setTimeout(runAll, 150); };

  // ---------------------------------------------------------------- panels and charts
  const PANELS = {
    lost: { el: "p-lost", series: "lost", unit: "homes", label: "Homes lost" },
    damaged: { el: "p-damaged", series: "damaged", unit: "homes", label: "Homes damaged" },
    routes: { el: "p-routes", series: "roadKm", unit: "km", label: "Road closed by fire", decimals: 1 },
    people: { el: "p-people", series: "trapped", unit: "residents", label: "Residents not evacuated in time" },
  };
  const charts = {};
  function buildCharts() {
    for (const [key, cfg] of Object.entries(PANELS)) {
      const host = document.querySelector(`#${cfg.el} .chart`);
      host.innerHTML = "";
      charts[key] = null;
      if (!st.R.off) { host.innerHTML = `<div class="empty">Start a fire to see results</div>`; continue; }
      charts[key] = lineChart(host, st.R.off.series[cfg.series], st.R.on.series[cfg.series], cfg);
    }
  }
  function lineChart(host, off, on, cfg) {
    const W = host.clientWidth || 290, Hh = host.clientHeight || 96;
    const m = { l: 34, r: 8, t: 6, b: 18 };
    const iw = W - m.l - m.r, ih = Hh - m.t - m.b;
    const nice = niceMax(Math.max(1, ...off, ...on));
    const X = k => m.l + (k / (off.length - 1)) * iw, Y = v => m.t + ih - (v / nice) * ih;
    // Array.from: .map on a typed array would coerce the strings back to numbers (NaN)
    const path = arr => Array.from(arr, (v, k) => `${k ? "L" : "M"}${X(k).toFixed(1)},${Y(v).toFixed(1)}`).join("");
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    const clipId = `clip-${cfg.el}`;
    svg.setAttribute("viewBox", `0 0 ${W} ${Hh}`);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", `${cfg.label} over ${durLabel(st.hours)}, plan off versus plan on`);
    svg.innerHTML =
      [0, nice / 2, nice].map(v => `<line class="${v ? "gl" : "gl0"}" x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}"/>` +
        `<text class="tick" x="${m.l - 6}" y="${Y(v) + 3}" text-anchor="end">${compact(v)}</text>`).join("") +
      [0, 1, 2, 3, 4].map(q => { const h = st.hours * q / 4;
        return `<text class="tick" x="${X(h * 60 / Sim.STEP)}" y="${Hh - 4}" text-anchor="middle">${fmt1.format(h)}h</text>`; }).join("") +
      `<clipPath id="${clipId}"><rect class="reveal" x="0" y="0" width="${W}" height="${Hh}"/></clipPath>` +
      `<g clip-path="url(#${clipId})"><path class="l-off" d="${path(off)}" fill="none" stroke="${COL.off}" stroke-width="2"/>` +
      `<path class="l-on" d="${path(on)}" fill="none" stroke="${COL.on}" stroke-width="2"/></g>` +
      `<line class="cursor" y1="${m.t}" y2="${m.t + ih}" stroke-width="1" stroke-dasharray="2 2"/>` +
      `<circle class="d-off dot l-off" r="3.5" fill="${COL.off}" stroke-width="2"/>` +
      `<circle class="d-on dot l-on" r="3.5" fill="${COL.on}" stroke-width="2"/>` +
      `<rect x="${m.l}" y="0" width="${iw}" height="${Hh}" fill="transparent"/>`;
    host.appendChild(svg);
    const tip = document.createElement("div");
    tip.className = "tip"; host.appendChild(tip);
    const cur = svg.querySelector(".cursor"), dOff = svg.querySelector(".d-off"), dOn = svg.querySelector(".d-on");
    const reveal = svg.querySelector(".reveal");
    const place = k => {
      cur.setAttribute("x1", X(k)); cur.setAttribute("x2", X(k));
      dOff.setAttribute("cx", X(k)); dOff.setAttribute("cy", Y(off[k]));
      dOn.setAttribute("cx", X(k)); dOn.setAttribute("cy", Y(on[k]));
    };
    const f = cfg.decimals ? fmt1 : fmt;
    svg.addEventListener("mousemove", ev => {
      const r = svg.getBoundingClientRect();
      const k = Math.max(0, Math.min(off.length - 1, Math.round(((ev.clientX - r.left) * W / r.width - m.l) / iw * (off.length - 1))));
      place(k);
      tip.style.display = "block";
      const v = st.view === "on" ? on : off;
      tip.innerHTML = `<b>${hhmm(k * Sim.STEP)}</b><br><span style="color:${COL[st.view]}">■</span> Plan ${st.view} ${f.format(v[k])}`;
      tip.style.left = Math.min(W - 110, X(k) + 8) + "px";
    });
    svg.addEventListener("mouseleave", () => { tip.style.display = "none"; place(kNow()); });
    // the lines are drawn up to the timeline's moment, so they grow while it plays
    const grow = k => reveal.setAttribute("width", k >= off.length - 1 ? W : X(k) + 1);
    return { place, grow };
  }
  function niceMax(v) { const p = Math.pow(10, Math.floor(Math.log10(v))); for (const s of [1, 2, 2.5, 5, 10]) if (s * p >= v) return s * p; return 10 * p; }
  function compact(v) { return v >= 1000 ? fmt1.format(v / 1000) + "k" : fmt1.format(v); }
  const kNow = () => Math.min(st.hours * 60 / Sim.STEP, Math.floor(st.t / Sim.STEP));

  function refreshPanels() {
    const o = st.R.off, n = st.R.on, k = kNow();
    document.getElementById("panelTime").textContent = o ? `at ${hhmm(st.t)}` : "";
    refreshStatus(k);
    for (const [key, cfg] of Object.entries(PANELS)) {
      const kp = document.querySelector(`#${cfg.el} .kpis`);
      if (!o) { kp.innerHTML = ""; continue; }
      const f = cfg.decimals ? fmt1 : fmt;
      const vo = o.series[cfg.series][k], vn = n.series[cfg.series][k];
      const d = vn - vo, pct = vo > 0 ? Math.round(100 * d / vo) : 0, sign = d < 0 ? "−" : "+";
      const shown = Math.abs(d) < (cfg.decimals ? 0.05 : 0.5);
      // the plan the switch shows is the headline figure; the other plan stays small for comparison
      const sel = st.view, oth = sel === "on" ? "off" : "on", val = { off: vo, on: vn };
      kp.innerHTML =
        `<div class="kpi"><span class="lab"><i class="sw" style="background:${COL[sel]}"></i>Plan ${sel}</span><span class="val">${f.format(val[sel])}</span><span class="unit">${cfg.unit}</span></div>` +
        `<div class="kpi other"><span class="lab"><i class="sw" style="background:${COL[oth]}"></i>Plan ${oth}</span><span class="val">${f.format(val[oth])}</span></div>` +
        `<div class="delta ${shown ? "" : d < 0 ? "good" : "bad"}"><span class="lab">Plan effect</span>${shown ? "no change" : `${sign}${f.format(Math.abs(d))}` +
          (vo > 0 ? ` (${sign}${Math.abs(pct)} %)` : "")}</div>`;
      charts[key]?.place(k);
      charts[key]?.grow(k);
    }
    debrief.dataset.view = st.view;
    if (o && !debrief.hidden) fillSummary(k);
  }

  // incident status strip in the command bar: the plan the map shows, at the timeline's moment
  function refreshStatus(k) {
    const R = st.R[st.view];
    const set = (id, html, sev) => {
      document.getElementById(id.replace("st", "s")).innerHTML = html;
      document.getElementById(id).dataset.sev = sev || "";
    };
    document.getElementById("sView").innerHTML =
      `<i class="sw" style="background:${st.view === "on" ? COL.on : COL.off}"></i>Plan ${st.view}`;
    if (!R) { ["stLost", "stDamaged", "stRoad", "stPeople", "stExits"].forEach(id => set(id, "–")); return; }
    const lost = R.series.lost[k], damaged = R.series.damaged[k], road = R.series.roadKm[k], people = R.series.trapped[k];
    const open = R.exitOpenAt(st.t), all = D.exits.length;
    set("stLost", `${fmt.format(lost)}<small>homes</small>`, lost > 0.5 ? "danger" : "safe");
    set("stDamaged", `${fmt.format(damaged)}<small>homes</small>`, damaged > 0.5 ? "threat" : "safe");
    set("stRoad", `${fmt1.format(road)}<small>km</small>`, road >= 0.05 ? "threat" : "safe");
    set("stPeople", `${fmt.format(people)}<small>residents</small>`, people > 0.5 ? "danger" : "safe");
    set("stExits", `${open}<small>of ${all}</small>`, open === all ? "safe" : open > all / 2 ? "threat" : "danger");
  }

  // ---------------------------------------------------------------- hover on buildings
  const hoverEl = document.getElementById("hover");
  const USE = ["Unknown use", "Residential", "Agriculture", "Industrial", "Office", "Retail", "Public services"];
  function hoverAt(e) {
    if (!st.layers.buildings || map.getZoom() < 13) { hoverEl.style.display = "none"; return; }
    const z = map.getZoom(); ensureProjected(z);
    const p = map.project(e.latlng, z);
    let best = -1, bd = 64;
    for (let i = 0; i < NB; i++) {
      const dx = bxy[2 * i] - p.x, dy = bxy[2 * i + 1] - p.y, d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = i; }
    }
    if (best < 0) { hoverEl.style.display = "none"; return; }
    const i = best, R = st.R[st.view], pr = curParams();
    const res = B.residents[i] * ppdScale(), vul = B.vuln[i];
    const vClass = ["low", "medium", "high: lost if the fire reaches it", "very high: damaged even by a near miss"][vulnClass(vul)];
    let html = `<b>${USE[B.use[i]]}</b>, ${B.floors[i]} storey${B.floors[i] > 1 ? "s" : ""} (≈${B.floors[i] * 3} m)<br>` +
      `<span class="muted">${res > 0 ? `≈${fmt.format(res)} residents · ` : ""}built ${B.year[i] || "?"} · ${B.muni[i]}</span><br>` +
      `<span class="muted">Vulnerability ${fmt2.format(vul)} (${vClass})</span>`;
    if (R && st.mapView === "sim") {
      const stName = R.stateT[i] <= st.t ? ["", "Damaged", "Lost", "Saved by fire crews"][R.state[i]]
        : R.threatT[i] <= st.t ? "Threatened: fire within 500 m" : "Not affected yet";
      html += `<br><b>${stName}</b>`;
      if (res > 0 && R.outcome[i]) {
        html += `<br><span class="muted">Leaves at ${hhmm(R.depart[i])} (incl. ${fmt1.format(B.floors[i] * pr.stairMin)} min on the stairs). ` +
          (R.outcome[i] === 1 ? `Reaches an exit road at ${hhmm(R.arriveT[i])}.` : `<b class="late">Too late: the fire or a closed road cuts them off.</b>`) + `</span>`;
      }
    }
    hoverEl.innerHTML = html;
    const cp = e.containerPoint;
    hoverEl.style.left = Math.min(cp.x + 14, map.getSize().x - 290) + "px";
    hoverEl.style.top = (cp.y + 14) + "px";
    hoverEl.style.display = "block";
  }
  map.on("mouseout", () => { hoverEl.style.display = "none"; });

  // ---------------------------------------------------------------- map views and legend
  const VIEWS = { sim: "Fire simulation", arrival: "Fire arrival time", flam: "Flammability", vuln: "Building vulnerability" };
  const vr = document.getElementById("viewRadios");
  for (const [key, label] of Object.entries(VIEWS)) {
    const lab = document.createElement("label");
    lab.innerHTML = `<input type="radio" name="mapview" value="${key}" ${key === st.mapView ? "checked" : ""}><span>${label}</span>`;
    lab.querySelector("input").addEventListener("change", () => { st.mapView = key; fireDrawnFor = null; updateLegend(); refresh(); });
    vr.appendChild(lab);
  }
  const lc = document.getElementById("layerChecks");
  const LAYERS = { roads: "Roads", buildings: "Buildings", cars: "Evacuating residents", services: "Services, exits, villages" };
  for (const [key, label] of Object.entries(LAYERS)) {
    const lab = document.createElement("label");
    lab.innerHTML = `<input type="checkbox" checked><span>${label}</span>`;
    lab.querySelector("input").addEventListener("change", ev => {
      st.layers[key] = ev.target.checked;
      if (key === "services") { if (ev.target.checked) { svcLayer.addTo(map); declutter(); } else map.removeLayer(svcLayer); }
      dyn.redraw();
    });
    lc.appendChild(lab);
  }
  const li = (sw, label) => `<div class="li">${sw}<span>${label}</span></div>`;
  const dot = c => `<span class="dot" style="background:${c}"></span>`;
  const sq = c => `<span class="sq" style="background:${c}"></span>`;
  function updateLegend() {
    const p = curParams();
    const svc = `<h4>Services</h4>${li(`<span class="svc" style="width:16px;height:16px;line-height:16px;font-size:9px;flex:none">F</span>`, "Fire station · P police · A ambulance")}`;
    let html = "";
    if (st.mapView === "sim") {
      const grad = FIRE_STOPS.slice(1).map(s => `rgba(${s[1]},${s[2]},${s[3]},${(s[4] / 255).toFixed(2)}) ${Math.round(100 * Math.log1p(s[0]) / Math.log1p(AGE_MAX))}%`).join(",");
      html = `<h4>Fire</h4><div class="ramp" style="background:linear-gradient(90deg,${grad})"></div>` +
        `<div class="ends"><span>Front</span><span>Burning</span><span>Burned out</span></div>` +
        `<div class="cols">${li(`<span class="bar" style="background:${COL.blocked}"></span>`, "Road closed")}${li(dot(COL.car), "Evacuating")}</div>` +
        `<h4>Buildings</h4><div class="cols">` +
        [[COL.bSafe, "Not affected"], [COL.bThreat, "Threatened"], [COL.bDamaged, "Damaged"], [COL.bLost, "Lost"], [COL.bDefended, "Saved by crews"]]
          .map(([c, l]) => li(dot(c), l)).join("") + `</div>` + svc;
    } else if (st.mapView === "arrival") {
      const band = st.hours / RAMP_ARRIVAL.length;
      html = `<h4>Fire reached the area within</h4>` +
        RAMP_ARRIVAL.map((c, k) => li(sq(c), `${fmt1.format(band * k)}–${fmt1.format(band * (k + 1))} h`)).join("") +
        `<p class="note">Grows with the timeline. Darker = reached sooner.</p>`;
    } else if (st.mapView === "flam") {
      const byLevel = FLAM_LEVELS.map(() => []);
      D.fuels.forEach(f => { if (f.code > 0) byLevel[flamLevel(f.flam)].push(f.label.split(",")[0]); });
      html = `<h4>Flammability of the land cover</h4>` +
        FLAM_LEVELS.map((v, k) => byLevel[k].length ? li(sq(RAMP_FLAM[k]), `${fmt1.format(v)} · ${byLevel[k].join(", ")}`) : "").reverse().join("") +
        `<p class="note">From OpenStreetMap vegetation; unmapped land counts as open land. Water does not burn.</p>`;
    } else {
      html = `<h4>Building vulnerability index</h4>` +
        [[3, `≥ ${fmt2.format(p.emberVuln)} · damaged even by a near miss`], [2, `${fmt2.format(p.lostVuln)}–${fmt2.format(p.emberVuln)} · lost if the fire reaches it`],
         [1, `0.40–${fmt2.format(p.lostVuln)} · medium, damaged if reached`], [0, `< 0.40 · low, damaged if reached`]]
          .map(([k, l]) => li(dot(RAMP_VULN[k]), l)).join("") +
        `<p class="note">Construction era × flammability of the vegetation around the building.</p>`;
    }
    document.getElementById("legend").innerHTML = html;
  }

  // ---------------------------------------------------------------- controls
  function pressGroup(attr, value) {
    document.querySelectorAll(`[data-${attr}]`).forEach(b => b.setAttribute("aria-pressed", String(b.dataset[attr] === value)));
  }
  document.querySelectorAll("[data-climate]").forEach(b => b.addEventListener("click", () => {
    st.climate = b.dataset.climate; pressGroup("climate", st.climate); updateWeather(); runAll();
  }));
  document.querySelectorAll("[data-mode]").forEach(b => b.addEventListener("click", () => {
    st.mode = b.dataset.mode; pressGroup("mode", st.mode);
    document.getElementById("radiusRow").style.display = st.mode === "point" ? "" : "none";
    document.getElementById("hint").innerHTML = st.mode === "point"
      ? "Click the map to start a fire, or press <b>Load example</b>."
      : "Press and drag on the map to draw a fire line.";
  }));
  document.querySelectorAll("[data-view]").forEach(b => b.addEventListener("click", () => {
    st.view = b.dataset.view; pressGroup("view", st.view); fireDrawnFor = null; refresh();
  }));

  const dayEl = document.getElementById("day"), hourEl = document.getElementById("hour"), radEl = document.getElementById("radius");
  function setHour(idx) {
    st.hourIdx = idx;
    dayEl.value = Math.floor(idx / 24); hourEl.value = idx % 24;
    if (st.settings === "advanced") Object.assign(st.adv, Sim.hourWeather(D, idx));  // weather sliders follow the hour
    syncAdvanced();
    updateWeather();
  }
  function updateWeather() {
    const idx = st.hourIdx, base = baseWeather(), wx = Sim.weatherFor(st.climate, base);
    document.getElementById("dayOut").textContent = dayLabel(Math.floor(idx / 24));
    document.getElementById("hourOut").textContent = hourLabel(idx % 24);
    document.getElementById("radiusOut").textContent = `${st.radius} m`;
    document.getElementById("pickHottest").setAttribute("aria-pressed", String(idx === D.weather.hottest));
    document.getElementById("pickWorst").setAttribute("aria-pressed", String(idx === D.weather.worst));
    const adv = st.settings === "advanced" ? " <small>(Advanced)</small>" : "";
    document.getElementById("weatherReadout").innerHTML =
      `<b>${fmt1.format(wx.temp)} °C</b> · humidity <b>${fmt.format(wx.rh)} %</b><br>` +
      `wind <b>${fmt1.format(wx.wind)} m/s</b> from <b>${compass(wx.windFrom)}</b> · dryness <b>${fmt2.format(wx.dry)}</b>${adv}` +
      (st.climate === "2050" ? `<br><small>2050: +${Sim.CLIMATE_2050.dTemp} °C, ${Sim.CLIMATE_2050.dRh} % humidity, +${Math.round((Sim.CLIMATE_2050.windFactor - 1) * 100)} % wind</small>` : "");
  }
  dayEl.addEventListener("input", () => { setHour(+dayEl.value * 24 + +hourEl.value); rerunSoon(); });
  hourEl.addEventListener("input", () => { setHour(+dayEl.value * 24 + +hourEl.value); rerunSoon(); });
  document.getElementById("pickHottest").addEventListener("click", () => { setHour(D.weather.hottest); runAll(); });
  document.getElementById("pickWorst").addEventListener("click", () => { setHour(D.weather.worst); runAll(); });
  radEl.value = st.radius;
  radEl.addEventListener("input", () => { st.radius = +radEl.value; updateWeather(); });

  const pm = document.getElementById("planMeasures");
  for (const key of ["belt", "warning", "units"]) {
    const lab = document.createElement("label");
    lab.innerHTML = `<input type="checkbox" ${st.plan[key] ? "checked" : ""}><span>${Sim.PLAN[key].label}</span>`;
    lab.querySelector("input").addEventListener("change", ev => { st.plan[key] = ev.target.checked; runAll(); });
    pm.appendChild(lab);
  }

  // advanced settings
  const advHost = document.getElementById("advSliders"), advInputs = {};
  for (const [group, rows] of ADV) {
    advHost.insertAdjacentHTML("beforeend", `<div class="advgroup">${group}</div>`);
    for (const [key, label, min, max, step, show] of rows) {
      const lab = document.createElement("label");
      lab.className = "slider";
      lab.innerHTML = `${label} <output></output><input type="range" min="${min}" max="${max}" step="${step}">`;
      const inp = lab.querySelector("input"), out = lab.querySelector("output");
      advInputs[key] = { inp, out, show };
      inp.addEventListener("input", () => { st.adv[key] = +inp.value; syncAdvanced(); updateWeather(); updateLegend(); rerunSoon(); });
      advHost.appendChild(lab);
    }
  }
  function syncAdvanced() {
    if (!st.adv) return;
    const def = defaultAdv();
    for (const [key, { inp, out, show }] of Object.entries(advInputs)) {
      inp.value = st.adv[key];
      out.textContent = show(st.adv[key]);
      out.classList.toggle("changed", Math.abs(st.adv[key] - def[key]) > 1e-9);
      out.title = out.classList.contains("changed") ? `Default: ${show(def[key])}` : "";
    }
  }
  const settingsHint = document.getElementById("settingsHint");
  function setSettings(mode) {
    st.settings = mode; pressGroup("settings", mode);
    if (mode === "advanced" && !st.adv) st.adv = defaultAdv();
    document.getElementById("advanced").hidden = mode !== "advanced";
    settingsHint.textContent = mode === "advanced"
      ? "Weather starts from the selected hour. ● marks a value changed from its default."
      : "Standard model values; weather from the selected hour of the weather file.";
    syncAdvanced(); updateWeather(); updateLegend(); runAll();
  }
  document.querySelectorAll("[data-settings]").forEach(b => b.addEventListener("click", () => setSettings(b.dataset.settings)));
  document.getElementById("advReset").addEventListener("click", () => { st.adv = defaultAdv(); syncAdvanced(); updateWeather(); updateLegend(); runAll(); });

  document.getElementById("example").addEventListener("click", () => {
    st.mode = "point"; pressGroup("mode", "point");
    st.radius = 300; radEl.value = 300; updateWeather();
    // mixed forest 5.3 km SSW of Navas del Rey, 1.6 km from the nearest building
    pointIgnition(L.latLng(40.342, -4.277));
  });
  document.getElementById("clear").addEventListener("click", () => setIgnition(null, null));

  // about dialog
  const pl = Sim.PLAN, d0 = Sim.DEFAULTS;
  const nRes = B.residents.reduce((a, b) => a + b, 0);
  const method = [
    `Every run simulates the same fire twice: plan off (no measures) and plan on (the measures ticked).`,
    `<b>Fire</b>: on a grid of ${nx} × ${ny} cells of ${D.grid.cell_m} m, the fire takes the fastest path from cell to cell; speed depends on fuel, wind, slope and dryness.`,
    `<b>Roads</b>: a road closes when the fire reaches it. For every junction, the model finds the latest time residents can leave and still reach one of the ${D.exits.length} exit roads.`,
    `<b>People</b>: residents leave after the evacuation order, time to get ready and the stairs; they are evacuated in time if they leave before their road closes and before the fire reaches their building.`,
    `<b>Fire crews</b> drive from the ${P.stations.length} fire stations over open roads and defend buildings they reach at least 15 min before the fire, up to a capacity per station.`,
    `<b>Buildings</b> the fire reaches are lost or damaged depending on their vulnerability index (construction era × flammability around them).`,
  ];
  const dataUsed = [
    `<b>Buildings</b>: Catastro INSPIRE Buildings, ${fmt.format(NB)} buildings in ${new Set(B.muni).size} municipalities: storeys, dwellings, use, year built. Residents estimated as dwellings × ${D.persons_per_dwelling} (≈${fmt.format(nRes)}).`,
    `<b>Roads, vegetation, water, fire stations, village names</b>: OpenStreetMap (Geofabrik extract, Dec 2026). ${fmt.format(D.edges.length)} road segments, ${fmt.format(Math.round(D.edges.reduce((a, e) => a + e.len, 0) / 1000))} km.`,
    `<b>Elevation</b> for slope: Copernicus DEM GLO-30, averaged to ${D.grid.cell_m} m.`,
    `<b>Weather</b>: ${D.weather.station.replace(/\./g, " ")} TMYx 2011–2025 EnergyPlus file, every hour of the year.`,
    `<b>Fuel ranking</b>: after the NIPV Brandstofmodellengids (values set by us).`,
  ];
  const leftOut = [
    `Ember spotting and crown fire; weather changing during the run (no day and night); crews attacking the fire front.`,
    `Traffic congestion, pedestrians, people without a car, and individual behaviour (no agent-based model yet).`,
    `Electricity grid, water supply, police, ambulances and hospitals (on the map only).`,
    `Fire spreading from building to building, building fires and smoke.`,
    `Calibration against a real fire, and uncertainty ranges: the numbers compare plans, they are not forecasts.`,
  ];
  const assumptions = [
    `Fuel classes from OpenStreetMap vegetation; unmapped land is treated as dry grass or pasture. Spread rates and flammability are ordered after the NIPV Brandstofmodellengids, with Mediterranean shrubland raised (provisional).`,
    `Spread rate = base rate × wind factor exp(${d0.windCoef}·U·cos θ) × slope factor exp(${d0.slopeCoef}·tan φ) × dryness from temperature and humidity. No spotting (embers) and no suppression of the fire front.`,
    `Weather: any hour of the ${D.weather.station.replace(/\./g, " ")} TMYx year (a typical year built from 2011–2025). Default: the hottest hour, ${dayLabel(Math.floor(D.weather.hottest / 24))} ${hourLabel(D.weather.hottest % 24)}. Weather stays fixed for the whole run, also for multi-day runs.`,
    `2050: +${Sim.CLIMATE_2050.dTemp} °C, ${Sim.CLIMATE_2050.dRh} % humidity and +${Math.round((Sim.CLIMATE_2050.windFactor - 1) * 100)} % wind on the chosen hour (provisional, TEN-6).`,
    `Residents = dwellings × ${D.persons_per_dwelling} (Catastro). Height ≈ 3 m per storey; ${d0.stairMin} min on the stairs per storey.`,
    `A building is threatened when fire is within ~500 m, lost when the fire reaches it and its vulnerability is ≥ ${d0.lostVuln}, otherwise damaged; ≥ ${d0.emberVuln} is damaged by a near miss too. Vulnerability combines construction era and surrounding vegetation.`,
    `Plan off: evacuation order ${pl.warning.off.order} min after ignition (or ${pl.warning.off.lead} min before the fire is near), ${pl.warning.off.prep} min to get ready; fire crews dispatched after ${pl.units.off.dispatch} min and can defend ${pl.units.off.capacity} buildings per station.`,
    `Plan on (provisional, TEN-7): belt slows spread × ${d0.beltFactor}; order after ${pl.warning.on.order} min (or ${pl.warning.on.lead} min ahead), ${pl.warning.on.prep} min to get ready; crews after ${pl.units.on.dispatch} min, ${pl.units.on.capacity} buildings per station.`,
    `Residents drive the quickest way to an exit road that stays open, at speeds set by road type.`,
    `The fire map is drawn from 100 m cells, smoothed for display.`,
  ];
  const fill = (id, items) => { document.getElementById(id).innerHTML = items.map(a => `<li>${a}</li>`).join(""); };
  fill("method", method);
  fill("sources", [...dataUsed, `<small>Attribution: ${D.sources.join(" · ")}. Background map: Esri.</small>`]);
  fill("assumptions", assumptions);
  fill("leftout", leftOut);
  const about = document.getElementById("about");
  document.getElementById("aboutBtn").addEventListener("click", () => about.showModal());

  // ---------------------------------------------------------------- timeline
  const timeEl = document.getElementById("time"), playEl = document.getElementById("play");
  let last = 0;
  function setPlaying(on) {
    st.playing = on;
    playEl.innerHTML = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${on ? "M7 5h4v14H7zM13 5h4v14h-4z" : "M8 5v14l11-7z"}"/></svg>`;
    document.getElementById("liveDot").classList.toggle("on", on);
    playEl.setAttribute("aria-label", on ? "Pause" : "Play");
    if (on) { if (st.t >= endT()) st.t = 0; last = performance.now(); requestAnimationFrame(tick); }
  }
  function tick(now) {
    if (!st.playing) return;
    const dt = Math.max(0, now - last) / 1000; last = now;  // a frame's timestamp can precede the play press
    st.t = Math.min(endT(), st.t + dt * st.speed);
    refresh();
    if (st.t >= endT()) { setPlaying(false); openSummary(); return; }
    requestAnimationFrame(tick);
  }
  playEl.addEventListener("click", () => { if (st.ignition) setPlaying(!st.playing); });
  timeEl.addEventListener("input", () => { st.t = +timeEl.value; refresh(); });
  const speedEl = document.getElementById("speed"), durEl = document.getElementById("duration");
  speedEl.addEventListener("change", ev => { st.speed = +ev.target.value; });
  for (let h = 12; h <= Sim.MAX_H / 60; h += 12) durEl.add(new Option(durLabel(h), h, h === st.hours, h === st.hours));
  function setDuration(h) {
    st.hours = h; durEl.value = h;
    timeEl.max = Hmin();
    st.t = Math.min(st.t, Hmin());
    // playback takes about half a minute whatever the duration
    const want = Hmin() / 25, opts = [...speedEl.options].map(o => +o.value);
    st.speed = opts.reduce((a, b) => Math.abs(b - want) < Math.abs(a - want) ? b : a);
    speedEl.value = st.speed;
    document.getElementById("summaryTitle").textContent = `Outcome after ${durLabel(h)}`;
    updateLegend();
    runAll();
  }
  durEl.addEventListener("change", () => setDuration(+durEl.value));
  document.addEventListener("keydown", ev => {
    if (ev.code === "Space" && ev.target === document.body) { ev.preventDefault(); if (st.ignition) setPlaying(!st.playing); }
  });

  function refresh() {
    timeEl.value = st.t;
    const clock = hhmm(st.t) + (st.hours > 24 ? ` · day ${Math.max(1, Math.ceil(st.t / 1440))}` : "");
    document.getElementById("clock").textContent = clock;
    document.getElementById("sElapsed").textContent = clock;
    dyn.redraw();
    updateExits();
    refreshPanels();
  }

  // ---------------------------------------------------------------- summary
  // The end of a run: time runs out, or the fire has stopped growing in both plans.
  function endT() {
    const o = st.R.off, n = st.R.on;
    if (!o) return Hmin();
    let last = 0;
    for (const R of [o, n]) {
      const a = R.series.burnedHa;
      for (let k = a.length - 1; k > 0; k--) if (a[k] > a[k - 1]) { last = Math.max(last, k); break; }
    }
    return Math.min(Hmin(), (last + 1) * Sim.STEP);
  }
  // Results are available whenever a run exists, also mid-run.
  const debrief = document.getElementById("debrief"), resultsBtn = document.getElementById("summaryBtn");
  function setReady(on) {
    st.ready = on;
    resultsBtn.disabled = !on;
    if (!on) hideDebrief();
  }
  // the Results button is a switch between the map and the debrief
  function showDebrief() {
    const was = debrief.hidden;
    setMenu(false);
    debrief.hidden = false;
    resultsBtn.setAttribute("aria-pressed", "true");
    if (was) {
      buildCharts();  // charts measure their box, so draw them once it is visible
      document.getElementById("summaryTitle").focus();
    }
    refreshPanels();
  }
  function hideDebrief() {
    if (debrief.hidden) return;
    debrief.hidden = true;
    resultsBtn.setAttribute("aria-pressed", "false");
  }
  // replay the run on the debrief: the graphs grow with the timeline
  document.getElementById("replayBtn").addEventListener("click", () => { st.t = 0; refresh(); setPlaying(true); });
  function openSummary() {
    if (!st.R.off) return;
    showDebrief();
  }
  // headline and table at the timeline's moment; at the end, the whole run
  function fillSummary(k) {
    const o = st.R.off, n = st.R.on;
    const end = st.t >= Hmin(), when = end ? `after ${durLabel(st.hours)}` : `by ${hhmm(st.t)}`;
    document.getElementById("summaryTitle").textContent = end ? `Outcome after ${durLabel(st.hours)}` : `Outcome at ${hhmm(st.t)}`;
    const rows = [
      ["Area burned (ha)", o.series.burnedHa[k], n.series.burnedHa[k]],
      ["Buildings lost", o.series.lost[k], n.series.lost[k]],
      ["Buildings damaged", o.series.damaged[k], n.series.damaged[k]],
      ["Buildings saved by fire crews", o.series.defended[k], n.series.defended[k]],
      ["Road closed by fire (km)", o.series.roadKm[k], n.series.roadKm[k], 1],
      ["Exit roads still open", o.exitOpenAt(end ? o.H : st.t), n.exitOpenAt(end ? n.H : st.t)],
      [end ? "Residents ordered to leave" : "Residents ordered to leave (whole run)", o.ordered, n.ordered],
      ["Residents evacuated in time", o.series.evacuated[k], n.series.evacuated[k]],
      ["Residents not evacuated in time", o.series.trapped[k], n.series.trapped[k]],
      ["…of whom exposed to fire", o.series.exposed[k], n.series.exposed[k]],
    ];
    const selCol = st.view === "off" ? 2 : 3;
    document.getElementById("summaryTable").innerHTML =
      `<colgroup><col>${[2, 3, 4].map(c => `<col${c === selCol ? ' class="sel"' : ""}>`).join("")}</colgroup>` +
      `<thead><tr><th>${end ? `After ${durLabel(st.hours)}` : `At ${hhmm(st.t)}`}</th><th><span style="color:${COL.off}">■</span> Plan off</th><th><span style="color:${COL.on}">■</span> Plan on</th><th>Difference</th></tr></thead><tbody>` +
      rows.map(([l, a, b, dec]) => { const f = dec ? fmt1 : fmt, d = b - a;
        return `<tr><td>${l}</td><td>${f.format(a)}</td><td>${f.format(b)}</td><td>${Math.abs(d) < 0.05 ? "–" : (d < 0 ? "−" : "+") + f.format(Math.abs(d))}</td></tr>`; }).join("") + `</tbody>`;
    const homesSaved = (o.series.lost[k] + o.series.damaged[k]) - (n.series.lost[k] + n.series.damaged[k]);
    const peopleSaved = o.series.trapped[k] - n.series.trapped[k];
    const wx = Sim.weatherFor(st.climate, baseWeather());
    const more = (v, noun) => v >= 0 ? `<b>${fmt.format(v)} fewer ${noun}</b>` : `<b>${fmt.format(-v)} more ${noun}</b>`;
    document.getElementById("summaryHeadline").innerHTML =
      `${st.climate === "2050" ? "In the climate of 2050" : "In today's climate"}, on ${dayLabel(Math.floor(st.hourIdx / 24))} at ${String(st.hourIdx % 24).padStart(2, "0")}:00 ` +
      `(${fmt1.format(wx.temp)} °C, wind ${fmt1.format(wx.wind)} m/s from the ${compass(wx.windFrom)}), the city-level plan means ` +
      `${more(homesSaved, "homes lost or damaged")} and ${more(peopleSaved, "residents left behind")} ${when}.`;
    document.getElementById("summaryNote").textContent =
      `Order to leave after ${o.warning.order} vs ${n.warning.order} min; fire crews dispatched after ${o.dispatch} vs ${n.dispatch} min. ` +
      (st.settings === "advanced" ? "Advanced settings are in use. " : "") +
      `Simplified model on open data with provisional assumptions: it shows how a city could prepare; it does not predict a real fire.`;
  }
  resultsBtn.addEventListener("click", () => {
    if (!st.ready) return;
    if (debrief.hidden) openSummary(); else hideDebrief();
  });

  // ---------------------------------------------------------------- dark / light mode (the flame is lit in light mode)
  const themeBtn = document.getElementById("themeBtn");
  function setTheme(light) {
    document.documentElement.dataset.theme = light ? "light" : "dark";
    themeBtn.setAttribute("aria-pressed", String(light));
    themeBtn.title = light ? "Light mode on: switch to dark mode" : "Dark mode on: switch to light mode";
    try { localStorage.setItem("fire-theme", light ? "light" : "dark"); } catch (e) { /* storage blocked: the choice lasts this visit */ }
  }
  setTheme(document.documentElement.dataset.theme === "light");
  themeBtn.addEventListener("click", () => setTheme(document.documentElement.dataset.theme !== "light"));

  // ---------------------------------------------------------------- settings menu
  const menu = document.getElementById("menu"), menuBtn = document.getElementById("menuBtn");
  function setMenu(open) {
    if (open === !menu.inert) return;
    menu.inert = !open;
    menu.classList.toggle("open", open);
    menuBtn.setAttribute("aria-expanded", String(open));
    if (open) document.getElementById("menuClose").focus();
  }
  menuBtn.addEventListener("click", () => setMenu(menu.inert));
  document.getElementById("menuClose").addEventListener("click", () => { setMenu(false); menuBtn.focus(); });
  document.addEventListener("keydown", ev => {
    if (ev.key !== "Escape" || document.querySelector("dialog[open]")) return;
    if (!menu.inert) { setMenu(false); menuBtn.focus(); }
    else if (!debrief.hidden) { hideDebrief(); resultsBtn.focus(); }
  });

  // ---------------------------------------------------------------- start (a link can open a moment: #t=360&view=off&map=arrival)
  setHour(st.hourIdx);
  setSettings("default");
  updateLegend();
  document.querySelector('[data-mode="point"]').click();
  document.getElementById("example").click();
  declutter();
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.has("view")) document.querySelector(`[data-view="${hash.get("view")}"]`)?.click();
  if (hash.has("map")) document.querySelector(`input[name="mapview"][value="${hash.get("map")}"]`)?.click();
  if (hash.has("advanced")) setSettings("advanced");
  if (hash.has("at")) { const [la, lo, z] = hash.get("at").split(",").map(Number); map.setView([la, lo], z || 14); }
  if (hash.has("dur")) setDuration(Math.max(12, Math.min(Sim.MAX_H / 60, 12 * Math.round(+hash.get("dur") / 12) || 12)));
  if (hash.has("t")) { st.t = Math.max(0, Math.min(Hmin(), +hash.get("t") || 0)); refresh(); }
  if (hash.has("summary")) openSummary();
  if (hash.has("about")) about.showModal();
  if (hash.has("menu")) setMenu(true);
  window.addEventListener("resize", () => { if (!debrief.hidden) { buildCharts(); refreshPanels(); } });
})();
