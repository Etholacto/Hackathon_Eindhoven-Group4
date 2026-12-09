/* Fire, evacuation and response model for the demo. Runs in the browser.
 *
 * Fire: minimum-travel-time spread on the fuel grid (8 neighbours). Spread rate per cell =
 *   R0(fuel) x wind factor x slope factor x dryness x plan factor.
 * Roads: a road segment closes when the fire reaches any of its cells.
 * Evacuation: for every junction, the latest departure that still reaches an exit road before
 *   each segment on the way burns (a max-min Dijkstra run backwards from the exits).
 * Response: earliest arrival of fire engines from the stations over roads still open.
 * Every number marked PROVISIONAL is a placeholder for a team decision or a calibration.
 */
"use strict";

const Sim = (() => {
  const H = 720;   // default simulated duration, minutes (12 h); a run can ask for up to MAX_H
  const MAX_H = 7200;  // 5 days
  const STEP = 5;  // time-series step, minutes
  const K = H / STEP + 1;
  const INF = 1e9;

  // PROVISIONAL model constants. DEFAULTS can be changed per run (Advanced settings).
  const BURNING_MIN = 30;          // a cell counts as "burning" for 30 min after ignition
  const THREAT_CELLS = 5;          // fire within ~500 m makes a building "threatened"
  const DEFEND_MARGIN = 15;        // engines must arrive 15 min before the fire to defend
  const DEFAULTS = {
    spreadMult: 1.0,   // multiplies every spread rate
    windCoef: 0.17,    // wind factor = exp(windCoef * U * cos(angle to wind))
    slopeCoef: 3.533,  // uphill factor = exp(slopeCoef * tan(slope))
    stairMin: 1.0,     // vertical egress time per storey, minutes
    lostVuln: 0.55,    // vulnerability at or above which a reached building is lost
    emberVuln: 0.7,    // vulnerability at or above which a near miss still damages
    beltFactor: 0.35,  // spread multiplier inside the fuel-reduction belt
    ppd: null,         // persons per dwelling; null = the value the data was built with
  };

  const PLAN = {  // PROVISIONAL city-level plan (TEN-7 open)
    belt:    { label: "Fuel-reduction belt, 200 m around villages", vulnFactor: 0.85 },
    warning: { label: "Early warning and pre-planned evacuation zones",
               off: { order: 60, lead: 90, prep: 15 }, on: { order: 20, lead: 150, prep: 10 } },
    units:   { label: "Extra firefighting units pre-positioned on high-risk days",
               off: { dispatch: 25, capacity: 60 }, on: { dispatch: 10, capacity: 120 } },
  };
  const CLIMATE_2050 = { dTemp: 2.0, dRh: -3, windFactor: 1.05 };  // PROVISIONAL (TEN-6 open)

  function decode(b64, Type) {
    const bin = atob(b64);
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    return new Type(buf.buffer);
  }

  class MinHeap {
    constructor() { this.k = []; this.v = []; this.lastKey = 0; }
    get size() { return this.k.length; }
    push(key, val) {
      const k = this.k, v = this.v;
      let i = k.length; k.push(key); v.push(val);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (k[p] <= key) break;
        k[i] = k[p]; v[i] = v[p]; i = p;
      }
      k[i] = key; v[i] = val;
    }
    pop() {
      const k = this.k, v = this.v;
      const topK = k[0], topV = v[0];
      const lk = k.pop(), lv = v.pop();
      const n = k.length;
      if (n) {
        let i = 0;
        for (;;) {
          const l = 2 * i + 1;
          if (l >= n) break;
          const r = l + 1;
          const m = r < n && k[r] < k[l] ? r : l;
          if (k[m] >= lk) break;
          k[i] = k[m]; v[i] = v[m]; i = m;
        }
        k[i] = lk; v[i] = lv;
      }
      this.lastKey = topK;
      return topV;
    }
  }

  function dryness(temp, rh) {
    return Math.min(2.5, Math.max(0.4, 1 + (30 - rh) / 40 + (temp - 30) / 20));
  }

  /* Weather of one hour of the EPW year: index i = day * 24 + hour. */
  function hourWeather(D, i) {
    const h = D.weather.hours;
    return { temp: h.temp[i], rh: h.rh[i], wind: h.ws[i], windFrom: h.wd[i] };
  }

  /* base = {temp, rh, wind, windFrom}; 2050 shifts it. */
  function weatherFor(climate, base) {
    let { temp, rh, wind, windFrom } = base;
    if (climate === "2050") {
      temp += CLIMATE_2050.dTemp;
      rh = Math.max(3, rh + CLIMATE_2050.dRh);
      wind *= CLIMATE_2050.windFactor;
    }
    return { temp, rh, wind, windFrom, dry: dryness(temp, rh) };
  }

  function prepare(D) {
    const g = D.grid, nx = g.nx, ny = g.ny, n = nx * ny;
    const fuel = decode(D.fuel, Uint8Array);
    const elev = decode(D.elev, Int16Array);
    const r0 = D.fuels.map(f => f.r0), flam = D.fuels.map(f => f.flam);
    // Belt only around compact built-up areas (an urban cell with >= 5 urban cells in its 3x3
    // block), not around every isolated farm building. `belt` marks the cleared vegetation cells
    // (spread slows there); `beltSide` marks every cell within the belt's reach, the built-up
    // cells included, where buildings get the lower vulnerability.
    const belt = new Uint8Array(n), beltSide = new Uint8Array(n);
    const urbanAround = (r, c) => {
      let k = 0;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        const rr = r + dr, cc = c + dc;
        if (rr >= 0 && rr < ny && cc >= 0 && cc < nx && fuel[rr * nx + cc] === 1) k++;
      }
      return k;
    };
    for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
      if (fuel[r * nx + c] !== 1 || urbanAround(r, c) < 5) continue;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
        const rr = r + dr, cc = c + dc;
        if (rr < 0 || rr >= ny || cc < 0 || cc >= nx) continue;
        const j = rr * nx + cc;
        beltSide[j] = 1;
        if (fuel[j] > 1) belt[j] = 1;
      }
    }
    const nn = D.nodes.lat.length;
    const adj = Array.from({ length: nn }, () => []);
    D.edges.forEach((e, i) => { adj[e.u].push(i); adj[e.v].push(i); });
    const stations = D.services.filter(s => s.kind === "fire_station").map(s => s.node);
    return { D, nx, ny, n, cellM: g.cell_m, fuel, elev, r0, flam, belt, beltSide, adj, nn, stations,
             nb: D.buildings.lat.length };
  }

  function spreadFire(P, S, p) {
    const { nx, ny, n, cellM, fuel, elev, r0, belt } = P;
    const burn = new Float32Array(n).fill(INF);
    const rate = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      rate[i] = r0[fuel[i]] * S.wx.dry * p.spreadMult * (S.plan.belt && belt[i] ? p.beltFactor : 1);
    }
    const b = ((S.wx.windFrom + 180) % 360) * Math.PI / 180;
    const wx = Math.sin(b), wy = Math.cos(b);
    const dirs = [];
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue;
      const h = Math.hypot(dr, dc);
      const cosA = (dc / h) * wx + (-dr / h) * wy;
      dirs.push([dr, dc, cellM * h, Math.exp(p.windCoef * S.wx.wind * cosA)]);
    }
    const heap = new MinHeap();
    for (const c of S.ignition) { burn[c] = 0; heap.push(0, c); }
    while (heap.size) {
      const c = heap.pop(), t = heap.lastKey;
      if (t > burn[c]) continue;
      if (t > S.H) break;
      const r = (c / nx) | 0, col = c - r * nx;
      for (const [dr, dc, d, wf] of dirs) {
        const rr = r + dr, cc = col + dc;
        if (rr < 0 || rr >= ny || cc < 0 || cc >= nx) continue;
        const j = rr * nx + cc;
        const R = rate[j];
        if (R <= 0) continue;
        const tan = (elev[j] - elev[c]) / d;
        const sf = tan > 0 ? Math.min(6, Math.exp(p.slopeCoef * tan)) : Math.max(0.4, Math.exp(1.5 * tan));
        // fround: keys must equal the Float32 values stored, or the "stale entry" test skips cells
        const nt = Math.fround(t + d / (R * wf * sf));
        if (nt < burn[j]) { burn[j] = nt; heap.push(nt, j); }
      }
    }
    return burn;
  }

  function minFilter(src, nx, ny, iters) {
    let a = src, b = new Float32Array(src.length);
    for (let it = 0; it < iters; it++) {
      for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
        let m = a[r * nx + c];
        for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
          const rr = r + dr, cc = c + dc;
          if (rr < 0 || rr >= ny || cc < 0 || cc >= nx) continue;
          const v = a[rr * nx + cc];
          if (v < m) m = v;
        }
        b[r * nx + c] = m;
      }
      const t = a === src ? new Float32Array(src.length) : a;
      a = b; b = t;
    }
    return a;
  }

  function latestDeparture(P, edgeBurn, burn) {
    const { D, adj, nn } = P, E = D.edges, ncell = D.nodes.cell;
    const L = new Float32Array(nn).fill(-INF);
    const next = new Int32Array(nn).fill(-1);
    const heap = new MinHeap();
    for (const ex of D.exits) {
      L[ex] = Math.min(INF, burn[ncell[ex]]);
      heap.push(-L[ex], ex);
    }
    while (heap.size) {
      const v = heap.pop(), Lv = -heap.lastKey;
      if (Lv < L[v]) continue;
      for (const e of adj[v]) {
        const ed = E[e], u = ed.u === v ? ed.v : ed.u;
        const cand = Math.fround(Math.min(Lv, edgeBurn[e], burn[ncell[u]]) - ed.t / 60);
        if (cand > L[u]) { L[u] = cand; next[u] = v; heap.push(-cand, u); }
      }
    }
    // time to drive from each junction to its exit along `next`
    const route = new Float32Array(nn).fill(-1);
    const isExit = new Uint8Array(nn);
    for (const ex of D.exits) { isExit[ex] = 1; route[ex] = 0; }
    const stack = [];
    for (let s = 0; s < nn; s++) {
      if (route[s] >= 0 || next[s] < 0) continue;
      let u = s;
      while (u >= 0 && route[u] < 0 && !isExit[u] && stack.length < nn) { stack.push(u); u = next[u]; }
      let base = u >= 0 && route[u] >= 0 ? route[u] : INF;
      while (stack.length) {
        const w = stack.pop();
        const nx2 = next[w];
        const ed = adj[w].map(i => E[i]).find(x => (x.u === w && x.v === nx2) || (x.v === w && x.u === nx2));
        base = base + (ed ? ed.t / 60 : 0);
        route[w] = base;
      }
    }
    return { L, next, route };
  }

  function responders(P, edgeBurn, burn, dispatch) {
    const { D, adj, nn, stations } = P, E = D.edges, ncell = D.nodes.cell;
    const A = new Float32Array(nn).fill(INF);
    const heap = new MinHeap();
    for (const s of stations) {
      if (burn[ncell[s]] > dispatch && dispatch < A[s]) { A[s] = dispatch; heap.push(dispatch, s); }
    }
    while (heap.size) {
      const u = heap.pop(), t = heap.lastKey;
      if (t > A[u]) continue;
      for (const e of adj[u]) {
        const ed = E[e], v = ed.u === u ? ed.v : ed.u;
        const nt = Math.fround(t + ed.t / 60);
        if (nt >= edgeBurn[e] || nt >= burn[ncell[v]]) continue;
        if (nt < A[v]) { A[v] = nt; heap.push(nt, v); }
      }
    }
    return A;
  }

  function cumulative(arr) { for (let k = 1; k < arr.length; k++) arr[k] += arr[k - 1]; return arr; }

  /* One scenario run. S = {wx, ignition: cell indices, plan: {belt, warning, units}, params,
     hours: simulated duration, 12 to 120} */
  function run(P, S) {
    const { D, nx, ny, nb } = P, B = D.buildings, E = D.edges;
    const H = Math.min(MAX_H, Math.max(STEP, (S.hours || 12) * 60)), K = H / STEP + 1;
    S = { ...S, H };
    const bin = t => (t <= H ? Math.max(0, Math.ceil(t / STEP)) : -1);
    const p = { ...DEFAULTS, ...(S.params || {}) };
    const ppdScale = p.ppd ? p.ppd / D.persons_per_dwelling : 1;
    const burn = spreadFire(P, S, p);
    const near = minFilter(burn, nx, ny, 1);
    const threat = minFilter(near, nx, ny, THREAT_CELLS - 1);
    const edgeBurn = new Float32Array(E.length);
    E.forEach((e, i) => { let m = INF; for (const c of e.cells) if (burn[c] < m) m = burn[c]; edgeBurn[i] = m; });
    const evac = latestDeparture(P, edgeBurn, burn);
    const w = { ...(S.plan.warning ? PLAN.warning.on : PLAN.warning.off) };
    const u = S.plan.units ? PLAN.units.on : PLAN.units.off;
    const dispatch = u.dispatch;
    const A = responders(P, edgeBurn, burn, dispatch);
    // Engines defend buildings in the order the fire reaches them, until capacity runs out.
    let capacity = u.capacity * P.stations.length;
    const canDefend = new Uint8Array(nb);
    const order = [];
    for (let i = 0; i < nb; i++) if (burn[B.cell[i]] <= H) order.push(i);
    order.sort((a, b) => burn[B.cell[a]] - burn[B.cell[b]]);
    for (const i of order) {
      if (capacity <= 0) break;
      if (A[B.node[i]] + DEFEND_MARGIN <= burn[B.cell[i]]) { canDefend[i] = 1; capacity--; }
    }

    // per building
    const state = new Uint8Array(nb);            // 0 untouched, 1 damaged, 2 lost, 3 defended
    const stateT = new Float32Array(nb).fill(INF);
    const threatT = new Float32Array(nb).fill(INF);
    const depart = new Float32Array(nb).fill(INF);
    const outcome = new Uint8Array(nb);          // 0 not ordered, 1 evacuated, 2 trapped
    const arriveT = new Float32Array(nb).fill(INF);
    const exposed = new Uint8Array(nb);
    const s = {
      lost: new Float64Array(K), damaged: new Float64Array(K), defended: new Float64Array(K),
      evacuated: new Float64Array(K), trapped: new Float64Array(K), exposed: new Float64Array(K),
      roadKm: new Float64Array(K), burnedHa: new Float64Array(K), threatened: new Float64Array(K),
    };
    let threatenedBld = 0, reachedInTime = 0, reachedBld = 0, ordered = 0;
    for (let i = 0; i < nb; i++) {
      const c = B.cell[i], node = B.node[i];
      const v = B.vuln[i] * (S.plan.belt && P.beltSide[c] ? PLAN.belt.vulnFactor : 1);
      const tb = burn[c], tn = near[c];
      threatT[i] = threat[c];
      if (threat[c] <= H) { threatenedBld++; s.threatened[bin(threat[c])]++; }
      if (tb <= H) {
        reachedBld++;
        if (A[node] + DEFEND_MARGIN <= tb) reachedInTime++;
        const defended = canDefend[i] === 1;
        state[i] = defended ? (v >= p.lostVuln ? 1 : 3) : (v >= p.lostVuln ? 2 : 1);
        stateT[i] = tb;
      } else if (tn <= H && v >= p.emberVuln) {
        state[i] = 1; stateT[i] = tn + 10;
      }
      if (state[i]) {
        const k = bin(stateT[i]);
        if (k >= 0) s[["", "damaged", "lost", "defended"][state[i]]][k]++;
      }
      const res = B.residents[i] * ppdScale;
      if (res > 0 && threat[c] <= H) {
        ordered += res;
        const order = Math.max(w.order, threat[c] - w.lead);
        depart[i] = order + w.prep + B.floors[i] * p.stairMin;
        if (depart[i] < evac.L[node] && depart[i] < tb && evac.route[node] < INF) {
          outcome[i] = 1;
          arriveT[i] = depart[i] + evac.route[node];
          const k = bin(arriveT[i]); if (k >= 0) s.evacuated[k] += res;
        } else {
          outcome[i] = 2;
          const k = bin(depart[i]); if (k >= 0) s.trapped[k] += res;
          if (tn <= H) { exposed[i] = 1; const k2 = bin(Math.max(tn, depart[i])); if (k2 >= 0) s.exposed[k2] += res; }
        }
      }
    }
    E.forEach((e, i) => { const k = bin(edgeBurn[i]); if (k >= 0) s.roadKm[k] += e.len / 1000; });
    const cellHa = (P.cellM * P.cellM) / 10000;
    for (let i = 0; i < burn.length; i++) { const k = bin(burn[i]); if (k >= 0) s.burnedHa[k] += cellHa; }
    for (const key in s) cumulative(s[key]);
    const homes = new Float64Array(K);
    for (let k = 0; k < K; k++) homes[k] = s.lost[k] + s.damaged[k];
    s.homes = homes;

    const exitOpenAt = t => D.exits.filter(ex => burn[D.nodes.cell[ex]] > t).length;
    return {
      burn, edgeBurn, A, evac, state, stateT, threatT, depart, outcome, arriveT, exposed, series: s,
      exitOpenAt, ordered, H, K,
      respondersInTime: reachedBld ? reachedInTime / reachedBld : 1,
      threatenedBld, reachedBld, dispatch, capacity: u.capacity * P.stations.length, warning: w, params: p,
    };
  }

  /* Position along the evacuation route of a building's residents at time t, or null. */
  function carPosition(P, R, i, t) {
    if (R.outcome[i] !== 1 || t < R.depart[i] || t >= R.arriveT[i]) return null;
    const D = P.D, E = D.edges, nodes = D.nodes;
    let u = D.buildings.node[i], left = t - R.depart[i];
    for (let guard = 0; guard < 2000; guard++) {
      const v = R.evac.next[u];
      if (v < 0) break;
      const ed = P.adj[u].map(x => E[x]).find(x => (x.u === u && x.v === v) || (x.v === u && x.u === v));
      const dt = ed ? ed.t / 60 : 0;
      if (left <= dt) {
        const f = dt > 0 ? left / dt : 0;
        return [nodes.lat[u] + (nodes.lat[v] - nodes.lat[u]) * f, nodes.lon[u] + (nodes.lon[v] - nodes.lon[u]) * f];
      }
      left -= dt; u = v;
    }
    return [nodes.lat[u], nodes.lon[u]];
  }

  return { H, MAX_H, STEP, K, INF, BURNING_MIN, PLAN, CLIMATE_2050, DEFAULTS, prepare, run, weatherFor,
           hourWeather, carPosition, constants: { THREAT_CELLS, DEFEND_MARGIN } };
})();
