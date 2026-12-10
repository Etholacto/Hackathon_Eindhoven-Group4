/* Calibrate the fire model against the Eaton Fire: run the model over a grid of parameters, from the
 * real ignition with the measured weather, and score each run against how the fire really spread.
 *
 * Reference (src/calibration/eaton_truth.py -> data/calibration/truth/progression.json):
 *   - per grid cell inside the final perimeter, when NASA FIRMS first saw it burning;
 *   - the area seen burning by each satellite pass.
 * The real fire grew from 7 Jan 18:18 to about 9 Jan evening and was then contained; the model has
 * no firefighting, so the score covers the growth phase (first 54 h, to the end of 9 Jan) and the
 * overrun after it is reported, not fitted.
 * Scores per run (DAYS = ends of 7 Jan, 8 Jan and 9 Jan):
 *   sorDay    mean overlap (Sorensen) of model burned cells with the real burned-so-far cells, by day
 *   dayMatch  share of real burned cells that the model burns on the same day (the published map)
 *   areaErr   mean |log(model area / real area)| at the ends of the days
 *   outside54 model area outside the final real perimeter at T+54 h (ha)
 *   bld       share of DINS-destroyed buildings reached by T+54 h, and of intact ones reached
 * Writes data/calibration/results/runs_<name>.csv, best.json, and arrival grids (Float32, minutes) of the
 * baseline and the best run, for eaton_daymaps.py.
 *
 * Usage (repo root): node src/calibration/eaton_calibrate.js [quick | <grid.json>]
 *   grid.json: {"name": ..., "grid": {param: [values]}}; results go to runs_<name>.csv and
 *   best_<name>.json. A param is urbanR0, openR0 (base rates, m/min) or any key of Sim.DEFAULTS,
 *   such as spreadModel: ["rothermel"].
 */
"use strict";
const fs = require("fs"), path = require("path");
const ROOT = process.cwd();
global.window = {};
global.atob = s => Buffer.from(s, "base64").toString("binary");
eval(fs.readFileSync(path.join(ROOT, "data/demo/eaton.js"), "utf8"));
const D = window.DEMO_DATA;
eval(fs.readFileSync(path.join(ROOT, "src/demo/sim.js"), "utf8").replace("const Sim =", "global.Sim ="));
const TR = JSON.parse(fs.readFileSync(path.join(ROOT, "data/calibration/truth/progression.json"), "utf8"));
const OUT = path.join(ROOT, "data/calibration/results");
fs.mkdirSync(OUT, { recursive: true });

const P = Sim.prepare(D);
const R0_DEFAULT = [...P.r0];
const n = D.grid.nx * D.grid.ny, cellHa = D.grid.cell_m ** 2 / 1e4;
const mask = Uint8Array.from(atob(D.truth.mask), c => c.charCodeAt(0));
const EV = D.weather.event, HOURS = 96;
const W = Sim.weatherSeries(D, "today", EV.start, HOURS, null);
const obs = D.buildings.obs, bCell = D.buildings.cell;
const DAYS = [6 * 60, 30 * 60, 54 * 60];  // ends of 7, 8 and 9 Jan, minutes after 7 Jan 18:00

// real first-seen time per cell
const real = new Float32Array(n).fill(Infinity);
TR.first_seen.cells.forEach((c, i) => { real[c] = TR.first_seen.t_min[i]; });
const realCells = TR.first_seen.cells;
const dayOf = t => DAYS.findIndex(d => t < d);  // -1 = after 9 Jan
const realArea = DAYS.map(d => realCells.reduce((s, c) => s + (real[c] < d), 0));

// ignition: cells within 100 m of the reported origin
const [GW, GS, GE, GN] = D.grid.bounds, nx = D.grid.nx;
const mx = lo => lo * Math.PI / 180 * 6378137, my = la => Math.log(Math.tan(Math.PI / 4 + la * Math.PI / 360)) * 6378137;
const cw = (mx(GE) - mx(GW)) / nx, ch = (my(GN) - my(GS)) / D.grid.ny;
const oc = (mx(D.example.lon) - mx(GW)) / cw, or = (my(GN) - my(D.example.lat)) / ch;
const ignition = [];
for (let r = Math.floor(or) - 2; r <= Math.floor(or) + 2; r++)
  for (let c = Math.floor(oc) - 2; c <= Math.floor(oc) + 2; c++)
    if (Math.hypot((c + 0.5 - oc) * cw, (r + 0.5 - or) * ch) * D.grid.cell_m / cw <= 100) ignition.push(r * nx + c);

function score(burn) {
  const sor = DAYS.map(d => {
    let a = 0, both = 0;
    for (let c = 0; c < n; c++) if (burn[c] < d) { a++; if (real[c] < d) both++; }
    return { a, sor: 2 * both / (a + realArea[DAYS.indexOf(d)]) };
  });
  let match = 0;
  for (const c of realCells) if (dayOf(burn[c]) === dayOf(real[c])) match++;
  let out = 0;
  for (let c = 0; c < n; c++) if (burn[c] < DAYS[2] && !mask[c]) out++;
  let des = 0, desHit = 0, intact = 0, intactHit = 0;
  for (let i = 0; i < obs.length; i++) {
    const hit = burn[bCell[i]] < DAYS[2];
    if (obs[i] === 3) { des++; desHit += hit; } else if (obs[i] === 1 || obs[i] === 0) { intact++; intactHit += hit; }
  }
  const areaAt = t => { let a = 0; for (let c = 0; c < n; c++) a += burn[c] <= t; return a * cellHa; };
  return {
    sorDay: sor.reduce((s, x) => s + x.sor, 0) / 3, sor7: sor[0].sor, sor8: sor[1].sor, sor9: sor[2].sor,
    dayMatch: match / realCells.length,
    areaErr: sor.reduce((s, x, i) => s + Math.abs(Math.log((x.a + 1) / realArea[i])), 0) / 3,
    outside54: out * cellHa, desHit: desHit / des, intactHit: intactHit / intact,
    ha: Object.fromEntries([6, 30, 54, 96].map(h => [`ha${h}`, areaAt(h * 60)])),
  };
}

const BASE = { spreadMult: 1, windCoef: 0.17, slopeCoef: 3.533, urbanR0: 0.3, openR0: 2.5, windVeer: 0, windFloor: 0 };
function run(cfg) {
  const { urbanR0, openR0, ...params } = cfg;  // every other key is a model parameter (Sim.DEFAULTS)
  // the empirical model unless the grid names one, so the grids fitted before Rothermel reproduce
  const p = { ...Sim.DEFAULTS, spreadModel: "empirical", ...params };
  for (let f = 0; f < P.r0.length; f++) P.r0[f] = R0_DEFAULT[f];
  if (urbanR0 != null) P.r0[1] = urbanR0;   // built-up
  if (openR0 != null) P.r0[2] = openR0;     // open land, and all land OSM leaves unmapped
  return Sim.run(P, { weather: W, ignition, plan: { belt: false, warning: false, units: false }, params: p, hours: HOURS }).burn;
}

const arg = process.argv[2] || "", quick = arg === "quick";
const spec = arg.endsWith(".json") ? JSON.parse(fs.readFileSync(arg, "utf8")) : null;
const NAME = quick ? "quick" : spec ? spec.name : "coarse";
const GRID = quick ? Object.fromEntries(Object.entries(BASE).map(([k, v]) => [k, [v]])) : spec ? spec.grid : {
  spreadMult: [0.25, 0.4, 0.6, 1, 1.5],
  windCoef: [0.1, 0.17, 0.25],
  slopeCoef: [1, 2, 3.533],
  urbanR0: [0.3, 1],
  openR0: [0.75, 1.5, 2.5],
  windVeer: [0, 30, 60],
  windFloor: [0, 0.3, 0.6],
};
const keys = Object.keys(GRID);
const combos = keys.reduce((acc, k) => acc.flatMap(c => GRID[k].map(v => ({ ...c, [k]: v }))), [{}]);
const t0 = Date.now(), rows = [];
for (const cfg of combos) rows.push({ ...cfg, ...score(run(cfg)) });
console.log(`${rows.length} runs in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

// objective: right place on the right day, right size; burning outside the real fire costs
const J = r => (1 - r.sorDay) + (1 - r.dayMatch) + 0.5 * r.areaErr;
const cols = [...keys, "J", "sorDay", "sor7", "sor8", "sor9", "dayMatch", "areaErr", "outside54", "desHit", "intactHit", "ha6", "ha30", "ha54", "ha96"];
const val = (r, c) => c === "J" ? J(r) : (c in r ? r[c] : r.ha[c]);
fs.writeFileSync(path.join(OUT, `runs_${NAME}.csv`),
  [cols.join(","), ...rows.map(r => cols.map(c => { const v = val(r, c); return typeof v === "number" ? +v.toFixed(4) : v; }).join(","))].join("\n"));

rows.sort((a, b) => J(a) - J(b));
const pc = v => `${(100 * v).toFixed(0)}%`;
const show = r => `${keys.map(k => `${k}=${r[k]}`).join(" ")}\n      J=${J(r).toFixed(3)} overlap by day ${pc(r.sor7)}/${pc(r.sor8)}/${pc(r.sor9)} dayMatch=${pc(r.dayMatch)} areaErr=${r.areaErr.toFixed(2)} outside54=${Math.round(r.outside54)} ha destroyedHit=${pc(r.desHit)} intactHit=${pc(r.intactHit)} | ha end 7/8/9 Jan, T+96h: ${[6, 30, 54, 96].map(h => Math.round(r.ha[`ha${h}`])).join(" / ")}`;
console.log("real ha burned by end of 7/8/9 Jan (satellite):", realArea.map(a => Math.round(a * cellHa)).join(" / "), "; final perimeter", D.truth.area_ha, "ha");
const base = rows.find(r => keys.every(k => r[k] === BASE[k])) || { ...BASE, ...score(run(BASE)) };
console.log("BASELINE  " + show(base));
console.log("BEST 8:"); rows.slice(0, 8).forEach(r => console.log("  " + show(r)));
// how much each knob matters: best J reachable with that knob fixed at each value
for (const k of keys) console.log(`  ${k}: ` + GRID[k].map(v => `${v} -> ${Math.min(...rows.filter(r => r[k] === v).map(J)).toFixed(3)}`).join(", "));

const best = rows[0];
for (const [name, cfg] of [["baseline", BASE], [spec ? NAME : "best", best]])
  fs.writeFileSync(path.join(OUT, `arrival_${name}.f32`), Buffer.from(run(cfg).buffer));
// best.json holds the default grid's best; a grid file writes best_<name>.json beside it
fs.writeFileSync(path.join(OUT, spec ? `best_${NAME}.json` : "best.json"), JSON.stringify({ ...Object.fromEntries(keys.map(k => [k, best[k]])), scores: show(best) }, null, 1));
