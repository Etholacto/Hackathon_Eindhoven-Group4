/* Example runs behind the README tables: the place's example ignition, plan off against plan
 * on, each plan measure alone, and the defensible-space radius from 1 to 20 m.
 *
 * Usage (from the repo root): node src/demo/plan_runs.js [madrid|eaton] [ignition radius, m] [--model=rothermel]
 * The radius defaults to the app's: the example's, capped to the slider's 1-20 m. The spread model
 * defaults to the app's (Sim.DEFAULTS.spreadModel).
 */
"use strict";
const fs = require("fs"), path = require("path");
const ROOT = process.cwd();
global.window = {};
global.atob = s => Buffer.from(s, "base64").toString("binary");
eval(fs.readFileSync(path.join(ROOT, "data/demo/places.js"), "utf8"));
const flags = process.argv.slice(2).filter(a => a.startsWith("--"));
const args = process.argv.slice(2).filter(a => !a.startsWith("--"));
const model = (flags.find(a => a.startsWith("--model=")) || "").slice(8) || null;
const place = args[0] || "madrid";
const entry = window.DEMO_PLACES.find(p => p.id === place);
if (!entry) throw new Error(`unknown place ${place}`);
eval(fs.readFileSync(path.join(ROOT, "data/demo", entry.file), "utf8"));
const D = window.DEMO_DATA;
eval(fs.readFileSync(path.join(ROOT, "src/demo/sim.js"), "utf8").replace("const Sim =", "global.Sim ="));
const P = Sim.prepare(D);

// Example ignition, as the app sets it: the cells within the ignition radius (1-20 m), so the
// cell that holds the point.
const EX = D.example || { lat: 40.342, lon: -4.277, radius: 300 };
const RADIUS = args[1] ? +args[1] : Math.min(20, Math.max(1, EX.radius));
const [GW, GS, GE, GN] = D.grid.bounds, nx = D.grid.nx, ny = D.grid.ny;
const mx = lo => lo * Math.PI / 180 * 6378137, my = la => Math.log(Math.tan(Math.PI / 4 + la * Math.PI / 360)) * 6378137;
const cw = (mx(GE) - mx(GW)) / nx;
const r0 = Math.floor((my(GN) - my(EX.lat)) / cw), c0 = Math.floor((mx(EX.lon) - mx(GW)) / cw);
const rc = RADIUS / D.grid.cell_m, k = Math.ceil(rc), ignition = [];
for (let dr = -k; dr <= k; dr++) for (let dc = -k; dc <= k; dc++)
  if (Math.hypot(dr, dc) <= Math.max(rc, 0.5)) ignition.push((r0 + dr) * nx + c0 + dc);

const EV = D.weather.event;
const start = EV ? EV.start : D.weather.hottest;
const OFF = { belt: false, warning: false, units: false, space: false, routes: false, shelters: false };
const ON = { ...OFF, belt: true, warning: true, units: true };  // the app's default plan
const fmt = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });

function outcome(plan, hours) {
  const W = Sim.weatherSeries(D, "today", start, hours, null);
  const R = Sim.run(P, { weather: W, ignition, plan, hours, params: model ? { spreadModel: model } : {} });
  const s = R.series, last = a => a[a.length - 1];
  return { ha: last(s.burnedHa), homes: last(s.homes), lost: last(s.lost), trapped: last(s.trapped),
           evacuated: last(s.evacuated), roadKm: last(s.roadKm), exits: R.exitOpenAt(R.H) };
}

console.log(`${D.name}: ignition ${ignition.length} cell(s) at ${EX.lat}, ${EX.lon} (radius ${RADIUS} m), ` +
  `start hour ${start}; spread model ${model || Sim.DEFAULTS.spreadModel}; refuges ${P.refugeBld.length} buildings at ${P.refugeNodes.length} junctions`);

console.log("\nPlan off / plan on (belt, warning, units)");
console.log("hours | ha | homes lost or damaged | residents not evacuated in time");
for (const h of EV ? [24, 48, 96] : [12, 24, 48, 72, 120]) {
  const a = outcome(OFF, h), b = outcome(ON, h);
  console.log(`${h} | ${fmt.format(a.ha)} / ${fmt.format(b.ha)} | ${fmt.format(a.homes)} / ${fmt.format(b.homes)} | ` +
    `${fmt.format(a.trapped)} / ${fmt.format(b.trapped)}`);
}

const HRS = EV ? 96 : 72;
console.log(`\nEach measure alone, ${HRS} h`);
console.log("measure | ha | homes lost or damaged | lost | not evacuated | road km closed | exits open");
const SPACE = { space: true, spaceM: Sim.PLAN.space.radius };
const variants = [
  ["none", OFF], ["belt", { ...OFF, belt: true }], ["warning", { ...OFF, warning: true }],
  ["units", { ...OFF, units: true }], [`space ${Sim.PLAN.space.radius} m`, { ...OFF, ...SPACE }],
  ["routes", { ...OFF, routes: true }], ["shelters", { ...OFF, shelters: true }],
  ["belt+warning+units", ON], ["all six", { ...ON, ...SPACE, routes: true, shelters: true }],
];
for (const [name, plan] of variants) {
  const o = outcome(plan, HRS);
  console.log(`${name} | ${fmt.format(o.ha)} | ${fmt.format(o.homes)} | ${fmt.format(o.lost)} | ${fmt.format(o.trapped)} | ` +
    `${fmt.format(o.roadKm)} | ${o.exits}`);
}

console.log(`\nDefensible space alone, ${HRS} h: radius | homes lost or damaged | lost`);
for (const m of [1, 2, 5, 10, 15, 20]) {
  const o = outcome({ ...OFF, space: true, spaceM: m }, HRS);
  console.log(`${m} m | ${fmt.format(o.homes)} | ${fmt.format(o.lost)}`);
}
