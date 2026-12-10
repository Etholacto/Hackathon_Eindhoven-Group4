/* Fire, evacuation and response model for the demo. Runs in the browser.
 *
 * Fire: minimum-travel-time spread on the fuel grid (8 neighbours). Spread rate in vegetation:
 *   Rothermel (1972) eq. 52 from the fuel model, the hour's fuel moisture, wind and the slope; in
 *   built-up and open land (and everywhere in the "empirical" model): R0(fuel) x wind factor x
 *   slope factor x dryness. Times the plan factor. The weather changes every hour, following the
 *   weather file from the chosen start hour.
 * Roads: a road segment closes when the fire reaches any of its cells.
 * Evacuation: for every junction, the latest departure that still reaches an exit road before
 *   each segment on the way burns (a max-min Dijkstra run backwards from the exits).
 * Response: earliest arrival of fire engines from the stations over roads still open.
 * Flames: Byram intensity and flame length from the spread rate and Rothermel's (1972) fuel loads;
 *   their radiant heat decides defensible space and protected roads (plan measures).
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
  // Empirical-rule values calibrated on the Eaton Fire, 7-9 Jan 2025 (src/calibration/, README
  // "Calibration"); before that: spreadMult 1, windCoef 0.17, windFloor 0, windVeer 0. Rothermel's
  // model fits Eaton as well with its own rates (rothMult 1; grid_rothermel.json).
  const DEFAULTS = {
    spreadModel: "rothermel",  // "rothermel": Rothermel (1972) eq. 52 in mapped vegetation, the empirical
                               // rule in built-up and open land; "empirical": the rule in every cell
    rothMult: 1,       // Rothermel model: multiplies its spread rates (1 = the paper's)
    liveMoist: 0.9,    // Rothermel model: live fuel moisture, fraction of dry weight (PROVISIONAL)
    rothOpen: false,   // Rothermel model: open and unmapped land as tall grass too (false: empirical,
                       // because unmapped land is often gardens, fields and lots, not grassland)
    spreadMult: 2.5,   // empirical model: multiplies every spread rate (stands in for gusts and embers)
    windCoef: 0.2,     // wind factor = exp(windCoef * U * cos(angle to wind))
    slopeCoef: 3.533,  // uphill factor = exp(slopeCoef * tan(slope))
    slopeCap: 6,       // uphill factor at most this
    windFloor: 1.0,    // wind factor at least this: 1 = wind speeds the fire downwind, never slows it
    windVeer: -45,     // degrees added to the weather file's wind direction (fitted at Eaton:
                       // local terrain winds and embers that one airport station does not show)
    stairMin: 1.0,     // vertical egress time per storey, minutes
    lostVuln: 0.55,    // vulnerability at or above which a reached building is lost
    emberVuln: 0.7,    // vulnerability at or above which a near miss still damages
    beltFactor: 0.35,  // spread multiplier inside the fuel-reduction belt
    ppd: null,         // persons per dwelling; null = the value the data was built with
  };

  const PLAN = {  // PROVISIONAL city-level plan (TEN-7 open)
    belt:    { label: "Fuel-reduction belt, 200 m around villages", vulnFactor: 0.85,
               help: "Forest and scrub in a 200 m ring around each village are thinned, so the fire slows down before it reaches the houses." },
    warning: { label: "Early warning and pre-planned evacuation zones",
               // byRoute: zones are planned along the escape routes, so the order also comes
               // before the fire cuts the route, not only before it reaches the home
               off: { order: 60, lead: 90, prep: 15, byRoute: false },
               on: { order: 20, lead: 150, prep: 10, byRoute: true },
               help: "The order to leave comes sooner, and each zone is told to go before the fire cuts its escape road." },
    units:   { label: "Extra firefighting units pre-positioned on high-risk days",
               off: { dispatch: 25, capacity: 60 }, on: { dispatch: 10, capacity: 120 },
               help: "Fire engines leave sooner and can protect twice as many buildings." },
    space:   { label: "Cleared zone around every building (no shrubs or trees within the radius)",
               radius: 10, min: 1, max: 20,  // clearance radius in m; plan off = none
               help: "Owners remove shrubs, trees and dry grass within the chosen distance of each building (\"defensible space\"). " +
                     "The flames of a passing vegetation fire then stay that far from the wall, so the building gets less heat: " +
                     "above 12.5 kW/m² the heat can still set it alight, below that only embers reach it." },
    routes:  { label: "Protected escape roads: verges cleared on both sides of main roads", verge: 25,
               help: "Vegetation is cleared 25 m on both sides of main roads, so a road stays usable while the fire burns beside it, unless the heat is too much for a driver." },
    shelters: { label: "Refuges: public buildings in town centres open to residents",
               help: "Schools and town halls away from vegetation take in residents who cannot reach an exit road in time." },
  };

  // Flame front and radiant heat, used by defensible space and protected roads (PROVISIONAL).
  // Fuel burned in the flaming front, kg/m², per fuel class: the dead fine + dead medium + live
  // fine loads of the closest fuel model in Rothermel (1972), Table 1 (lb/ft² × 4.882).
  const FRONT_LOAD = {
    urban: 0.17,      // grass (short): gardens and verges
    open: 0.67,       // grass (tall)
    shrubs: 3.14,     // chaparral
    heath: 0.79,      // brush (not chaparral)
    conifer: 1.57,    // timber (litter and understory)
    mixed: 0.79,      // timber (grass and understory)
    deciduous: 0.75,  // hardwood (litter)
    forest: 0.79,     // timber (grass and understory)
  };
  const HEAT = {
    yield: 18600,     // kJ/kg: Rothermel's low heat content, 8,000 Btu/lb
    emissive: 76,     // kW/m², flame emissive power: 0.95 × σ × (1090 K)^4, the AS 3959 flame
    ignite: 12.5,     // kW/m²: above this, radiant heat can ignite timber and break glass (AS 3959 BAL-12.5)
    flameZone: 40,    // kW/m²: above this the flames touch the building (AS 3959 flame zone)
    road: 10,         // kW/m²: most a person driving past can take (PROVISIONAL)
  };
  /* Flame length (m) of a front burning `load` kg/m² at `rate` m/min: Byram's fireline
     intensity I = h × w × R (kW/m) and flame length 0.0775 × I^0.46 (Byram 1959). */
  function flameLength(load, rate) {
    const I = HEAT.yield * load * rate / 60;
    return I > 0 ? 0.0775 * Math.pow(I, 0.46) : 0;
  }
  /* Radiant heat (kW/m²) on a wall `d` m from a wide flame front of height L: view factor of a
     wide vertical panel seen from its mid-height, L / sqrt(4d² + L²); flame contact at d = 0. */
  function radiantHeat(L, d) {
    return L > 0 ? HEAT.emissive * L / Math.sqrt(4 * d * d + L * L) : 0;
  }
  const CLIMATE_2050 = { dTemp: 2.0, dRh: -3, windFactor: 1.05 };  // PROVISIONAL (TEN-6 open)

  /* ---- Rothermel (1972) surface fire spread, USDA Forest Service Research Paper INT-115 ----
     Rate of spread, eq. 52:  R = I_R ξ (1 + φw + φs) / (ρb ε Qig)
     for a fuel bed of several size classes, weighted by their surface area (eqs. 53-84).
     Imperial units as in the paper: lb, ft, Btu, min; R is converted to m/min at the end.
     Fuel models from Table 1: loads (lb/ft²) of dead fine fuel (surface-to-volume ratio σ, 1/ft,
     per model), dead 10-h (σ 109), dead 100-h (σ 30) and live fuel (σ 1500), and bed depth (ft).
     For every model: total mineral content 0.0555, effective mineral content 0.010, heat content
     8000 Btu/lb, particle density 32 lb/ft³, dead fuel moisture of extinction 0.30. */
  const ROTH = { ST: 0.0555, Se: 0.010, h: 8000, rhoP: 32, MxDead: 0.30, sav: [0, 109, 30, 1500] };
  const ROTH_MODELS = {
    grassShort:  { label: "Grass (short)",                  sav: 3500, w: [0.034, 0, 0, 0],             depth: 1.0 },
    grassTall:   { label: "Grass (tall)",                   sav: 1500, w: [0.138, 0, 0, 0],             depth: 2.5 },
    brush:       { label: "Brush (not chaparral)",          sav: 2000, w: [0.046, 0.023, 0, 0.092],     depth: 2.0 },
    chaparral:   { label: "Chaparral",                      sav: 2000, w: [0.230, 0.184, 0.092, 0.230], depth: 6.0 },
    timberGrass: { label: "Timber (grass and understory)",  sav: 3000, w: [0.092, 0.046, 0.023, 0.023], depth: 1.5 },
    timberLitter:{ label: "Timber (litter)",                sav: 2000, w: [0.069, 0.046, 0.115, 0],     depth: 0.2 },
    timberUnder: { label: "Timber (litter and understory)", sav: 2000, w: [0.138, 0.092, 0.230, 0.092], depth: 1.0 },
    hardwood:    { label: "Hardwood (litter)",              sav: 2500, w: [0.134, 0.019, 0.007, 0],     depth: 0.2 },
  };
  // Our fuel classes -> the closest Table 1 model (the same models give FRONT_LOAD). Built-up
  // cells keep the empirical rate: fire there passes from house to house, which Rothermel's
  // surface-fuel model does not describe.
  const ROTH_CLASS = { open: "grassTall", shrubs: "chaparral", heath: "brush", conifer: "timberUnder",
                       mixed: "timberGrass", deciduous: "hardwood", forest: "timberGrass" };
  // Wind adjustment factor, midflame wind / wind 20 ft above the vegetation. Open fuel beds
  // (Albini & Baughman 1979): 1.83 / ln((20 + 0.36 H) / (0.13 H)), H the bed depth in ft.
  // Under a tree canopy: 0.2 (PROVISIONAL, a typical value for an open stand).
  const UNDER_CANOPY = { conifer: 1, mixed: 1, deciduous: 1, forest: 1 };
  const WAF_CANOPY = 0.2;

  /* Everything about a Table 1 fuel bed that does not depend on moisture or wind. */
  function rothBed(m, key) {
    const cls = [];  // size classes holding fuel; cat 0 dead, 1 live
    m.w.forEach((w, j) => { if (w > 0) cls.push({ cat: j === 3 ? 1 : 0, j, w, sav: j === 0 ? m.sav : ROTH.sav[j] }); });
    const A = cls.map(c => c.sav * c.w / ROTH.rhoP);      // surface area per unit bed area
    const Ai = [0, 0];
    cls.forEach((c, k) => { Ai[c.cat] += A[k]; });
    const AT = Ai[0] + Ai[1];
    cls.forEach((c, k) => { c.f = A[k] / Ai[c.cat]; c.eps = Math.exp(-138 / c.sav); });  // f_ij, ε_ij
    const fi = Ai.map(a => a / AT);                       // f_i
    const savI = [0, 0], wn = [0, 0];
    cls.forEach(c => { savI[c.cat] += c.f * c.sav; wn[c.cat] += c.f * c.w * (1 - ROTH.ST); });
    const sigma = fi[0] * savI[0] + fi[1] * savI[1];      // characteristic σ
    const w0 = m.w.reduce((a, b) => a + b, 0);
    const rhoB = w0 / m.depth, beta = rhoB / ROTH.rhoP;   // bulk density, packing ratio
    const betaOp = 3.348 * Math.pow(sigma, -0.8189);      // optimum packing ratio
    const s15 = Math.pow(sigma, 1.5);
    const gMax = s15 / (495 + 0.0594 * s15);              // Γ'max, 1/min
    const Aexp = 1 / (4.774 * Math.pow(sigma, 0.1) - 7.27);
    const rb = beta / betaOp;
    const gamma = gMax * Math.pow(rb, Aexp) * Math.exp(Aexp * (1 - rb));  // Γ', reaction velocity
    const xi = Math.exp((0.792 + 0.681 * Math.sqrt(sigma)) * (beta + 0.1)) / (192 + 0.2595 * sigma);
    const etaS = Math.min(1, 0.174 * Math.pow(ROTH.Se, -0.19));          // mineral damping
    const C = 7.47 * Math.exp(-0.133 * Math.pow(sigma, 0.55));
    const Bw = 0.02526 * Math.pow(sigma, 0.54);
    const E = 0.715 * Math.exp(-3.59e-4 * sigma);
    const deadFine = m.w[0], live = m.w[3];
    return {
      key, label: m.label, depth: m.depth, cls, fi, wn, sigma, beta, betaOp, rhoB, gamma, xi, etaS,
      windC: C * Math.pow(rb, -E), windB: Bw,              // φw = windC × U^windB, U in ft/min
      slopeK: 5.275 * Math.pow(beta, -0.3),                // φs = slopeK × tan²φ
      alpha: live > 0 ? live / (deadFine + live) : 0,       // live share of the fine fuel, eq. 88
      waf: UNDER_CANOPY[key] ? WAF_CANOPY : 1.83 / Math.log((20 + 0.36 * m.depth) / (0.13 * m.depth)),
    };
  }

  /* Moisture damping coefficient ηM for moisture ratio r = M / Mx. */
  const etaM = r => r >= 1 ? 0 : 1 - 2.59 * r + 5.11 * r * r - 3.52 * r * r * r;

  /* Dead fine fuel moisture (fraction) from air temperature (°C) and relative humidity (%):
     the equilibrium moisture content of the US National Fire Danger Rating System (Simard 1968).
     1-h fuels reach it within about an hour, so the hourly weather sets it directly. */
  function fineMoisture(tempC, rh) {
    const T = tempC * 9 / 5 + 32;
    const m = rh < 10 ? 0.03229 + 0.281073 * rh - 0.000578 * rh * T
      : rh < 50 ? 2.22749 + 0.160107 * rh - 0.014784 * T
      : 21.0606 + 0.005565 * rh * rh - 0.00035 * rh * T - 0.483199 * rh;
    return Math.max(0.02, m / 100);
  }

  /* Rothermel's spread for one fuel bed and one hour. md: dead fine fuel moisture (fraction);
     the 10-h and 100-h fuels are 1 and 2 points wetter. ml: live fuel moisture. Returns the
     reaction intensity I_R (Btu/ft²/min), the no-wind no-slope rate R0 and the wind-limit
     midflame speed (ft/min). R in the direction of a midflame wind U and an uphill slope tan φ is
     R0 × (1 + windC × min(U, uMax)^windB + slopeK × tan²φ). */
  function rothSpread(bed, md, ml) {
    const M = [md, md + 0.01, md + 0.02, ml];
    // live moisture of extinction, eq. 88, at least the dead one
    const mxLive = bed.alpha > 0
      ? Math.max(ROTH.MxDead, 2.9 * ((1 - bed.alpha) / bed.alpha) * (1 - md / ROTH.MxDead) - 0.226) : ROTH.MxDead;
    const Mf = [0, 0];
    let sink = 0;
    for (const c of bed.cls) {
      Mf[c.cat] += c.f * M[c.j];
      sink += bed.fi[c.cat] * c.f * c.eps * (250 + 1116 * M[c.j]);   // Σ f_i Σ f_ij ε_ij Qig_ij
    }
    sink *= bed.rhoB;
    const IR = bed.gamma * ROTH.h * bed.etaS *
      (bed.wn[0] * etaM(Mf[0] / ROTH.MxDead) + bed.wn[1] * etaM(Mf[1] / mxLive));
    return { IR, R0: IR * bed.xi / sink, uMax: 0.9 * IR, mxLive };
  }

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

  /* Hourly weather for a run: hour k of the run is hour start + k of the EPW year (wrapping
     round the year), each shifted for 2050. `fixed` instead holds one weather for every hour. */
  function weatherSeries(D, climate, start, hours, fixed) {
    const n = Math.ceil(hours) + 1, year = D.weather.hours.temp.length, out = [];
    for (let k = 0; k < n; k++) out.push(weatherFor(climate, fixed || hourWeather(D, (start + k) % year)));
    return out;
  }

  /* base = {temp, rh, wind, windFrom}; 2050 shifts it. */
  function weatherFor(climate, base) {
    let { temp, rh, wind, windFrom } = base;
    if (climate === "2050") {
      temp += CLIMATE_2050.dTemp;
      rh = Math.max(3, rh + CLIMATE_2050.dRh);
      wind *= CLIMATE_2050.windFactor;
    }
    return { temp, rh, wind, windFrom, dry: dryness(temp, rh), mf: fineMoisture(temp, rh) };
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
    // junctions on main roads: the protected escape roads when that measure is on
    const majorNode = new Uint8Array(nn);
    D.edges.forEach(e => { if (e.major) { majorNode[e.u] = 1; majorNode[e.v] = 1; } });
    // Refuges: public-service buildings in a compact built-up area with no vegetation within
    // 200 m (2 cells), chosen from the map alone, before any fire.
    const B = D.buildings, refugeBld = [];
    const noVegAround = (r, c) => {
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
        const rr = r + dr, cc = c + dc;
        if (rr >= 0 && rr < ny && cc >= 0 && cc < nx && fuel[rr * nx + cc] > 1) return false;
      }
      return true;
    };
    for (let i = 0; i < B.lat.length; i++) {
      const c = B.cell[i], r = (c / nx) | 0, col = c - r * nx;
      if (B.use[i] === 6 && fuel[c] === 1 && urbanAround(r, col) >= 5 && noVegAround(r, col)) refugeBld.push(i);
    }
    const refugeNodes = [...new Set(refugeBld.map(i => B.node[i]))];
    const load = D.fuels.map(f => FRONT_LOAD[f.key] || 0);
    const beds = D.fuels.map(f => ROTH_CLASS[f.key] ? rothBed(ROTH_MODELS[ROTH_CLASS[f.key]], f.key) : null);
    return { D, nx, ny, n, cellM: g.cell_m, fuel, elev, r0, flam, load, beds, belt, beltSide, adj, nn, stations,
             majorNode, refugeBld, refugeNodes, nb: B.lat.length };
  }

  const FT = 0.3048;      // m per ft
  const MS_FTMIN = 196.85; // ft/min per m/s

  /* Does a fuel class spread by Rothermel's model in this run, and what multiplies its rate. */
  const usesRoth = (P, p, f) => p.spreadModel === "rothermel" && !!P.beds[f] &&
    (p.rothOpen || P.beds[f].key !== "open");
  const rateMult = (P, p, f) => usesRoth(P, p, f) ? p.rothMult : p.spreadMult;

  /* Spread rates for every hour of the run, fuel class and step direction (8 neighbours), before
     the slope: base[(h × nf + f) × 8 + k] in m/min. The slope then multiplies an empirical rate
     by exp(slopeCoef tan φ), or adds Rothermel's R0 × φs: slope[h × nf + f] = R0 × slopeK (-1
     marks an empirical class). still[h × nf + f] is the rate with no wind and no slope. */
  function spreadTables(P, W, p, dirs) {
    const nf = P.r0.length, nW = W.length;
    const base = new Float64Array(nW * nf * 8), slope = new Float64Array(nW * nf), still = new Float64Array(nW * nf);
    const cosK = new Float64Array(8);
    for (let h = 0; h < nW; h++) {
      const w = W[h];
      const b = ((w.windFrom + (p.windVeer || 0) + 180) % 360) * Math.PI / 180, wx = Math.sin(b), wy = Math.cos(b);
      for (const [dr, dc, , k] of dirs) { const len = Math.hypot(dr, dc); cosK[k] = (dc / len) * wx + (-dr / len) * wy; }
      for (let f = 0; f < nf; f++) {
        const hf = h * nf + f;
        if (usesRoth(P, p, f)) {
          const bed = P.beds[f], r = rothSpread(bed, w.mf, p.liveMoist);
          const R0 = r.R0 * FT * p.rothMult;                       // m/min
          const U = w.wind / 1.15 * bed.waf * MS_FTMIN;            // 10 m wind -> 20 ft -> midflame, ft/min
          still[hf] = R0; slope[hf] = R0 * bed.slopeK;
          for (let k = 0; k < 8; k++) {
            const u = Math.min(r.uMax, U * Math.max(0, cosK[k]));  // the wind's push along the step
            base[hf * 8 + k] = R0 * (1 + (u > 0 ? bed.windC * Math.pow(u, bed.windB) : 0));
          }
        } else {
          const R = P.r0[f] * p.spreadMult * w.dry;
          still[hf] = R; slope[hf] = -1;
          for (let k = 0; k < 8; k++)
            base[hf * 8 + k] = R * Math.max(p.windFloor || 0, Math.exp(p.windCoef * w.wind * cosK[k]));
        }
      }
    }
    return { base, slope, still, nf };
  }

  /* Arrival time of the fire in every cell (min), the cell it came from, and the speed of that
     last step (m/min), from which the flame front's intensity follows. */
  function spreadFire(P, S, p) {
    const { nx, ny, n, cellM, fuel, elev, belt } = P;
    const burn = new Float32Array(n).fill(INF);
    const from = new Int32Array(n).fill(-1), spd = new Float32Array(n);
    const beltMult = S.plan.belt ? p.beltFactor : 1;
    const W = S.weather, nW = W.length;
    const dirs = [];
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue;
      dirs.push([dr, dc, cellM * Math.hypot(dr, dc), dirs.length]);
    }
    const { base, slope, still, nf } = spreadTables(P, W, p, dirs);
    const burnable = P.r0.map((r, f) => r > 0 || usesRoth(P, p, f));
    const heap = new MinHeap();
    for (const c of S.ignition) {
      burn[c] = 0; spd[c] = still[fuel[c]] * (belt[c] ? beltMult : 1); heap.push(0, c);
    }
    while (heap.size) {
      const c = heap.pop(), t = heap.lastKey;
      if (t > burn[c]) continue;
      if (t > S.H) break;
      const r = (c / nx) | 0, col = c - r * nx;
      for (const [dr, dc, d, k] of dirs) {
        const rr = r + dr, cc = col + dc;
        if (rr < 0 || rr >= ny || cc < 0 || cc >= nx) continue;
        const j = rr * nx + cc, f = fuel[j];
        if (!burnable[f]) continue;
        const bm = belt[j] ? beltMult : 1;
        const tan = (elev[j] - elev[c]) / d;
        const sfE = tan > 0 ? Math.min(p.slopeCap ?? 6, Math.exp(p.slopeCoef * tan)) : Math.max(0.4, Math.exp(1.5 * tan));
        const tan2 = tan > 0 ? tan * tan : 0;  // Rothermel: uphill only
        // Cross the step hour by hour: the rate is constant within an hour, so an earlier start
        // never arrives later and the shortest-path search stays exact.
        let tt = t, left = d;
        for (;;) {
          const hi = Math.min(nW - 1, Math.floor(tt / 60)), hf = hi * nf + f, sl = slope[hf];
          const v = bm * (sl < 0 ? base[hf * 8 + k] * sfE : base[hf * 8 + k] + sl * tan2);
          if (!(v > 0)) { tt = INF; break; }
          const tEnd = hi === nW - 1 ? Infinity : (hi + 1) * 60;
          if (v * (tEnd - tt) >= left) { tt += left / v; break; }
          left -= v * (tEnd - tt); tt = tEnd;
          if (tt > S.H) { tt = INF; break; }
        }
        if (tt >= INF) continue;
        // fround: keys must equal the Float32 values stored, or the "stale entry" test skips cells
        const nt = Math.fround(tt);
        if (nt < burn[j]) { burn[j] = nt; from[j] = c; spd[j] = d / Math.max(1e-3, tt - t); heap.push(nt, j); }
      }
    }
    return { burn, from, spd };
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

  /* nodeClose: when each junction closes; sinks: the exits, and the refuges when they are open. */
  function latestDeparture(P, edgeBurn, nodeClose, sinks) {
    const { D, adj, nn } = P, E = D.edges;
    const L = new Float32Array(nn).fill(-INF);
    const next = new Int32Array(nn).fill(-1);
    const heap = new MinHeap();
    for (const ex of sinks) {
      L[ex] = Math.min(INF, nodeClose[ex]);
      heap.push(-L[ex], ex);
    }
    while (heap.size) {
      const v = heap.pop(), Lv = -heap.lastKey;
      if (Lv < L[v]) continue;
      for (const e of adj[v]) {
        const ed = E[e], u = ed.u === v ? ed.v : ed.u;
        const cand = Math.fround(Math.min(Lv, edgeBurn[e], nodeClose[u]) - ed.t / 60);
        if (cand > L[u]) { L[u] = cand; next[u] = v; heap.push(-cand, u); }
      }
    }
    // time to drive from each junction to its exit or refuge along `next`
    const route = new Float32Array(nn).fill(-1);
    const isExit = new Uint8Array(nn);
    for (const ex of sinks) { isExit[ex] = 1; route[ex] = 0; }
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

  function responders(P, edgeBurn, nodeClose, dispatch) {
    const { D, adj, nn, stations } = P, E = D.edges;
    const A = new Float32Array(nn).fill(INF);
    const heap = new MinHeap();
    for (const s of stations) {
      if (nodeClose[s] > dispatch && dispatch < A[s]) { A[s] = dispatch; heap.push(dispatch, s); }
    }
    while (heap.size) {
      const u = heap.pop(), t = heap.lastKey;
      if (t > A[u]) continue;
      for (const e of adj[u]) {
        const ed = E[e], v = ed.u === u ? ed.v : ed.u;
        const nt = Math.fround(t + ed.t / 60);
        if (nt >= edgeBurn[e] || nt >= nodeClose[v]) continue;
        if (nt < A[v]) { A[v] = nt; heap.push(nt, v); }
      }
    }
    return A;
  }

  function cumulative(arr) { for (let k = 1; k < arr.length; k++) arr[k] += arr[k - 1]; return arr; }

  /* One scenario run. S = {weather: weatherSeries(...), ignition: cell indices,
     plan: {belt, warning, units, space, spaceM, routes, shelters}, params,
     hours: simulated duration, 12 to 120} */
  function run(P, S) {
    const { D, nx, ny, nb, fuel, load } = P, B = D.buildings, E = D.edges, ncell = D.nodes.cell;
    const H = Math.min(MAX_H, Math.max(STEP, (S.hours || 12) * 60)), K = H / STEP + 1;
    S = { ...S, H };
    const bin = t => (t <= H ? Math.max(0, Math.ceil(t / STEP)) : -1);
    const p = { ...DEFAULTS, ...(S.params || {}) };
    const ppdScale = p.ppd ? p.ppd / D.persons_per_dwelling : 1;
    const { burn, from, spd } = spreadFire(P, S, p);
    // Flame length where a cell burns. The spread multiplier stands in for gusts and embers
    // that move the front without making it burn hotter, so it is taken out of the rate here.
    const flameAt = c => flameLength(load[fuel[c]], spd[c] / rateMult(P, p, fuel[c]));
    const near = minFilter(burn, nx, ny, 1);
    const threat = minFilter(near, nx, ny, THREAT_CELLS - 1);
    // Roads close when the fire reaches them. A protected road (main road, verges cleared on both
    // sides) stays open through vegetation whose flames, beyond the verge, radiate less than a
    // driver can take; through built-up cells it closes as any road.
    const prot = !!S.plan.routes;
    const passable = c => fuel[c] > 1 && radiantHeat(flameAt(c), PLAN.routes.verge) < HEAT.road;
    const edgeBurn = new Float32Array(E.length);
    E.forEach((e, i) => {
      let m = INF;
      for (const c of e.cells) if (burn[c] < m && !(prot && e.major && passable(c))) m = burn[c];
      edgeBurn[i] = m;
    });
    const nodeClose = new Float32Array(P.nn);
    for (let v = 0; v < P.nn; v++) {
      const c = ncell[v];
      nodeClose[v] = prot && P.majorNode[v] && burn[c] < INF && passable(c) ? INF : burn[c];
    }
    const sinks = S.plan.shelters ? [...D.exits, ...P.refugeNodes] : D.exits;
    const evac = latestDeparture(P, edgeBurn, nodeClose, sinks);
    const w = { ...(S.plan.warning ? PLAN.warning.on : PLAN.warning.off) };
    const u = S.plan.units ? PLAN.units.on : PLAN.units.off;
    const dispatch = u.dispatch;
    const A = responders(P, edgeBurn, nodeClose, dispatch);
    const spaceM = S.plan.space ? Math.min(PLAN.space.max, Math.max(PLAN.space.min, S.plan.spaceM ?? PLAN.space.radius)) : 0;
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
    const flameL = new Float32Array(nb).fill(NaN);   // flame length of the vegetation fire facing the building, m
    const heat = new Float32Array(nb).fill(NaN);     // its radiant heat on the wall across the cleared space, kW/m²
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
        let o = v >= p.lostVuln ? 2 : 1;  // 2 lost, 1 damaged, 0 untouched
        // The vegetation fire facing the building: its own cell if vegetated, else the vegetated
        // cell the fire came from. Fire passing from house to house is not changed by clearing.
        const src = fuel[c] > 1 ? c : (from[c] >= 0 && fuel[from[c]] > 1 ? from[c] : -1);
        if (src >= 0) {
          flameL[i] = flameAt(src);
          if (spaceM > 0) {
            // With the vegetation cleared, the flames stand spaceM from the wall
            const q = heat[i] = radiantHeat(flameL[i], spaceM);
            if (q < HEAT.ignite) o = v >= p.emberVuln ? 1 : 0;        // embers only: like a near miss
            else if (q < HEAT.flameZone) o = v >= p.emberVuln ? 2 : 1; // radiant heat, no flame contact
          }
        }
        state[i] = canDefend[i] === 1 && o > 0 ? (o === 2 ? 1 : 3) : o;  // crews save one step
        if (state[i]) stateT[i] = tb;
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
        // The order comes the warning lead time before the fire comes within 500 m of the home.
        // With pre-planned zones it also comes before the fire cuts the escape route (evac.L =
        // the latest safe departure from the home's junction), whichever is first, so a fire
        // slowed near the village by the belt cannot delay the order past the route closing.
        const trigger = w.byRoute ? Math.min(threat[c], evac.L[node]) : threat[c];
        const order = Math.max(w.order, trigger - w.lead);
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

    const exitOpenAt = t => D.exits.filter(ex => nodeClose[ex] > t).length;
    return {
      burn, edgeBurn, A, evac, state, stateT, threatT, depart, outcome, arriveT, exposed, series: s,
      nodeClose, flameL, heat, spaceM, refuges: S.plan.shelters ? P.refugeNodes : [],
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

  return { H, MAX_H, STEP, K, INF, BURNING_MIN, PLAN, CLIMATE_2050, DEFAULTS, prepare, run, weatherFor, weatherSeries,
           hourWeather, carPosition, flameLength, radiantHeat, FRONT_LOAD, HEAT,
           ROTH_MODELS, ROTH_CLASS, rothBed, rothSpread, fineMoisture,
           constants: { THREAT_CELLS, DEFEND_MARGIN } };
})();
