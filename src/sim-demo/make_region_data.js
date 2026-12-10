/* Build one scenario data file for region.html: any area, from OpenStreetMap, laid on a 50 m grid.
 *
 * Usage (from the repo root; geotiff is the only dependency):
 *   npm install --prefix <tools dir> geotiff@2
 *   NODE_PATH=<tools dir>/node_modules node src/sim-demo/make_region_data.js --scenario mati-2018 \
 *       --bbox 23.90 38.00 24.08 38.12 --title "Mati fire, Attica 2018" --effis 1276 --ignition 38.0697 23.9369
 *   NODE_PATH=... node src/sim-demo/make_region_data.js --scenario navas-del-rey --place "Navas del Rey" --radius 14
 * The page loads it with region.html?scenario=<name>.
 * Options
 *   --scenario NAME            file name: src/sim-demo/scenarios/<NAME>.js (required)
 *   --title TEXT               name shown on the page (default: the scenario name)
 *   --bbox W S E N             area in degrees
 *   --place NAME --radius KM   or: square of 2 x radius around the OSM place node called NAME
 *   --effis HA                 burnt area of the real fire, drawn as the reference line (optional)
 *   --ignition LAT LON         default ignition point for the page's "example point" button (optional)
 *   --levels N                 storeys assumed when an OSM building has no building:levels (default 1; apartments 3)
 *   --cell M                   ground cell size in metres (default 50)
 *   --catastro demo_data.js    optional: take homes (dwellings, year built) from the team's Catastro extract
 *                              (src/demo, branch ayilmaz/madrid-fire-demo) inside its coverage; OSM buildings elsewhere
 *   --pbf FILE                 read OpenStreetMap from a local .osm.pbf extract (e.g. Geofabrik) instead of the Overpass API;
 *                              needs the npm package osm-pbf-parser next to geotiff
 *   --cache DIR                where downloads are kept between runs (default: OS temp folder)
 *   --out FILE                 override the output path
 *
 * Sources, all fetched for the area only:
 *   - OpenStreetMap via the Overpass API: roads, land use and natural cover (with forest leaf type), water,
 *     buildings, places and municipal boundaries (admin_level 8).
 *   - ESA WorldCover 10 m 2021 (public bucket): fills the land cover OSM leaves unmapped.
 *   - Copernicus DEM GLO-30 (public bucket): elevation.
 * The grid is aligned to Web Mercator like the team's main model, with cells of --cell ground metres at the area's centre.
 */
const fs = require("fs"), path = require("path"), os = require("os");
const { fromUrl } = require("geotiff");
const { readPbf } = require("./osm_pbf");

// ---------- arguments ----------
const argv = process.argv.slice(2), opt = {};
for (let i = 0; i < argv.length; i++) {
  const k = argv[i];
  if (k === "--bbox") { opt.bbox = argv.slice(i + 1, i + 5).map(Number); i += 4; }
  else if (k === "--ignition") { opt.ignition = argv.slice(i + 1, i + 3).map(Number); i += 2; }
  else if (k.startsWith("--")) { opt[k.slice(2)] = argv[++i]; }
}
if (!opt.scenario || !/^[\w-]+$/.test(opt.scenario)) throw new Error("give --scenario NAME (letters, digits, - and _)");
const CELL = +(opt.cell || 50), PPD = +(opt.ppd || 2.5), LEVELS = +(opt.levels || 1);
const cacheDir = opt.cache || path.join(os.tmpdir(), "region-data-cache");
const out = opt.out || path.join(__dirname, "scenarios", `${opt.scenario}.js`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.mkdirSync(cacheDir, { recursive: true });

// region.html fuel codes
const F = { cleared: 0, scrub: 1, grass: 2, pine: 3, farm: 4, town: 5, mosaic: 6, water: 7, broadleaf: 8, mixed: 9 };
const FNAME = ["bare/paved", "scrub", "grass", "pine", "farmland", "built-up", "mosaic", "water", "broadleaf", "mixed"];

// ---------- downloads ----------
const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://overpass.private.coffee/api/interpreter"];
// English name where OSM has one (Greek areas), without "Municipal Unit of" style prefixes
const nameOf = t => (t["name:en"] || t.name || "").replace(/^(Municipal Unit of|Municipality of|Δημοτική Ενότητα|Δήμος)\s+/i, "");
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function overpass(query, key) {
  const file = path.join(cacheDir, `osm-${key}.json`);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  for (let attempt = 0; attempt < 9; attempt++) {
    const url = OVERPASS[attempt % OVERPASS.length];
    let res; try { res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "region-data-builder/1.0" },
      body: "data=" + encodeURIComponent(query) }); } catch (e) { res = { ok: false, status: e.message }; }
    if (res.ok) { const txt = await res.text(); if (txt.trimStart().startsWith("{")) { fs.writeFileSync(file, txt); return JSON.parse(txt); } res = { status: "non-JSON answer" }; }
    console.log(`  Overpass ${new URL(url).host}: ${res.status}, retrying …`); await sleep(20000 * (attempt + 1));
  }
  throw new Error("Overpass request failed");
}
const R = 6378137, mx = lon => lon * Math.PI / 180 * R, my = lat => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * R;
const ilat = y => (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180 / Math.PI, ilon = x => x / R * 180 / Math.PI;

(async () => {
  // ---------- area ----------
  let W, S, E, N, name = opt.title;
  if (opt.bbox) [W, S, E, N] = opt.bbox;
  else if (opt.place) {
    const q = `[out:json][timeout:60];node["place"]["name"="${opt.place.replace(/"/g, '\\"')}"];out;`;
    const r = await overpass(q, "place-" + opt.place.replace(/[^\w]+/g, "_"));
    if (!r.elements.length) throw new Error(`no OSM place called ${opt.place}`);
    const p = r.elements.sort((a, b) => ["city", "town", "village"].indexOf(b.tags.place) - ["city", "town", "village"].indexOf(a.tags.place))[0];
    const rk = +(opt.radius || 14), dlat = rk / 111.32, dlon = rk / (111.32 * Math.cos(p.lat * Math.PI / 180));
    [W, S, E, N] = [p.lon - dlon, p.lat - dlat, p.lon + dlon, p.lat + dlat];
    name = name || `${opt.place} and surroundings`;
  } else throw new Error("give --place NAME or --bbox W S E N");
  name = name || opt.scenario;
  const k = Math.cos(((S + N) / 2) * Math.PI / 180), cm = CELL / k;   // Mercator metres per cell
  const X0 = mx(W), Y0 = my(N), NX = Math.ceil((mx(E) - X0) / cm), NY = Math.ceil((Y0 - my(S)) / cm), NC = NX * NY;
  const bounds = [W, ilat(Y0 - NY * cm), ilon(X0 + NX * cm), N];
  [W, S, E, N] = bounds;
  const bb = `${S},${W},${N},${E}`, key = [W, S, E, N].map(v => v.toFixed(4)).join("_");
  console.log(`area ${name}: ${W.toFixed(4)} ${S.toFixed(4)} ${E.toFixed(4)} ${N.toFixed(4)}; grid ${NX} x ${NY} cells of ${CELL} m`);
  const gx = lon => (mx(lon) - X0) / cm, gy = lat => (Y0 - my(lat)) / cm;
  const cellOf = (lat, lon) => { const c = Math.floor(gx(lon)), r = Math.floor(gy(lat)); return c < 0 || r < 0 || c >= NX || r >= NY ? -1 : r * NX + c; };

  // ---------- OpenStreetMap ----------
  console.log("downloading OSM (Overpass) …");
  const DRIVE = "motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|road|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link";
  const MAJOR = new Set(["motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link", "secondary", "secondary_link"]);
  const head = "[out:json][timeout:300];";
  const parts = [
    ["roads", `way["highway"~"^(${DRIVE})$"](${bb});`],
    ["cover", `(way["landuse"](${bb});relation["landuse"](${bb});way["natural"](${bb});relation["natural"](${bb});way["waterway"="riverbank"](${bb});way["water"](${bb});relation["water"](${bb}););`],
    ["admin", `(node["place"~"^(city|town|village|hamlet)$"](${bb});relation["boundary"="administrative"]["admin_level"="8"](${bb}););`]];
  let osmLand = { elements: [] }, fromPbf = null;
  if (opt.pbf) { console.log(`  reading the local extract ${opt.pbf} instead of Overpass …`); fromPbf = await readPbf(opt.pbf, [W, S, E, N]); osmLand = fromPbf.land; }
  else for (const [nm, q] of parts) osmLand.elements.push(...(await overpass(`${head}${q}out geom;`, `${nm}-${key}`)).elements);
  let CAT = null;
  if (opt.catastro) { global.window = global; eval(fs.readFileSync(opt.catastro, "utf8")); CAT = window.DEMO_DATA; }
  const inCat = (s0, w0, s1, w1) => CAT && w0 >= CAT.grid.bounds[0] && w1 <= CAT.grid.bounds[2] && s0 >= CAT.grid.bounds[1] && s1 <= CAT.grid.bounds[3];
  // buildings in tiles, so each request stays small enough for a busy server; tiles inside the Catastro area are skipped
  const osmBld = { elements: [] }, TL = fromPbf ? 0 : +(opt.tiles || 3), seen = new Set();
  if (fromPbf) for (const el of fromPbf.buildings.elements) { const g = el.geometry[0]; if (g && !inCat(g.lat, g.lon, g.lat, g.lon)) osmBld.elements.push(el); }
  for (let a = 0; a < TL; a++) for (let b = 0; b < TL; b++) {
    const s0 = S + (N - S) * a / TL, s1 = S + (N - S) * (a + 1) / TL, w0 = W + (E - W) * b / TL, w1 = W + (E - W) * (b + 1) / TL;
    if (inCat(s0, w0, s1, w1)) continue;
    let r;
    try { r = await overpass(`[out:json][timeout:180];way["building"](${s0},${w0},${s1},${w1});out geom;`, `buildings-${key}-${TL}-${a}-${b}`); }
    catch (e) { if (!opt.catastro) throw e; console.log(`  buildings tile ${a},${b} not downloaded; homes there come from Catastro only`); continue; }
    for (const el of r.elements) if (!seen.has(el.id)) { seen.add(el.id); osmBld.elements.push(el); }
  }
  const els = osmLand.elements;
  console.log(`  ${els.length} map features, ${osmBld.elements.length} buildings`);

  // polygon helpers: even-odd scanline fill over all edges of a way or a multipolygon's member ways
  const edgesOf = el => {
    const rings = el.type === "way" ? [el.geometry] : (el.members || []).filter(m => m.type === "way" && m.geometry).map(m => m.geometry);
    const e = [];
    for (const g of rings) for (let i = 0; i < g.length - 1; i++) e.push([gx(g[i].lon), gy(g[i].lat), gx(g[i + 1].lon), gy(g[i + 1].lat)]);
    // close single open ways (a closed area way repeats its first node; this is a guard)
    if (el.type === "way" && el.geometry && el.geometry.length > 2) { const a = el.geometry[0], b = el.geometry[el.geometry.length - 1]; if (a.lat !== b.lat || a.lon !== b.lon) e.push([gx(b.lon), gy(b.lat), gx(a.lon), gy(a.lat)]); }
    return e;
  };
  const fill = (edges, fn) => {
    if (!edges.length) return;
    let y0 = Infinity, y1 = -Infinity; for (const e of edges) { y0 = Math.min(y0, e[1], e[3]); y1 = Math.max(y1, e[1], e[3]); }
    for (let r = Math.max(0, Math.floor(y0)); r <= Math.min(NY - 1, Math.ceil(y1)); r++) {
      const yc = r + 0.5, xs = [];
      for (const [ax, ay, bx, by] of edges) if ((ay <= yc && by > yc) || (by <= yc && ay > yc)) xs.push(ax + (yc - ay) / (by - ay) * (bx - ax));
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) for (let c = Math.max(0, Math.ceil(xs[i] - 0.5)); c <= Math.min(NX - 1, Math.floor(xs[i + 1] - 0.5)); c++) fn(r * NX + c);
    }
  };
  const isArea = el => el.type === "relation" || (el.geometry && el.geometry.length > 3 && el.geometry[0].lat === el.geometry[el.geometry.length - 1].lat && el.geometry[0].lon === el.geometry[el.geometry.length - 1].lon);

  // ---------- WorldCover (fills what OSM leaves unmapped) ----------
  console.log("reading ESA WorldCover …");
  const lc = new Uint8Array(NC), treeShare = new Float32Array(NC);
  {
    const tiles = new Set();
    for (let la = Math.floor(S / 3) * 3; la < N; la += 3) for (let lo = Math.floor(W / 3) * 3; lo < E; lo += 3) tiles.add(`${la < 0 ? "S" : "N"}${String(Math.abs(la)).padStart(2, "0")}${lo < 0 ? "W" : "E"}${String(Math.abs(lo)).padStart(3, "0")}`);
    const cnt = Array.from({ length: NC }, () => null);
    for (const t of tiles) {
      const img = await (await fromUrl(`https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_${t}_Map.tif`)).getImage();
      const [ox, oy] = img.getOrigin(), [rx, ry] = img.getResolution(), w = img.getWidth(), h = img.getHeight();
      const c0 = Math.max(0, Math.floor((W - ox) / rx)), c1 = Math.min(w, Math.ceil((E - ox) / rx)), r0 = Math.max(0, Math.floor((N - oy) / ry)), r1 = Math.min(h, Math.ceil((S - oy) / ry));
      if (c1 <= c0 || r1 <= r0) continue;
      const [px] = await img.readRasters({ window: [c0, r0, c1, r1] }), ww = c1 - c0;
      for (let r = r0; r < r1; r++) { const lat = oy + (r + 0.5) * ry; for (let c = c0; c < c1; c++) { const i = cellOf(lat, ox + (c + 0.5) * rx); if (i < 0) continue;
          const v = px[(r - r0) * ww + (c - c0)]; (cnt[i] || (cnt[i] = {}))[v] = (cnt[i][v] || 0) + 1; } }
    }
    for (let i = 0; i < NC; i++) { const c = cnt[i]; if (!c) continue; let best = 0, bn = -1, n = 0; for (const v in c) { n += c[v]; if (c[v] > bn) { bn = c[v]; best = +v; } } lc[i] = best; treeShare[i] = (c[10] || 0) / n; }
  }

  // ---------- elevation: Copernicus GLO-30, mean of the pixels in each cell ----------
  console.log("reading Copernicus DEM …");
  const esum = new Float64Array(NC), en = new Uint16Array(NC);
  for (let la = Math.floor(S); la < N; la++) for (let lo = Math.floor(W); lo < E; lo++) {
    const t = `Copernicus_DSM_COG_10_${la < 0 ? "S" : "N"}${String(Math.abs(la)).padStart(2, "0")}_00_${lo < 0 ? "W" : "E"}${String(Math.abs(lo)).padStart(3, "0")}_00_DEM`;
    let img; try { img = await (await fromUrl(`https://copernicus-dem-30m.s3.amazonaws.com/${t}/${t}.tif`)).getImage(); } catch { console.log(`  no DEM tile ${t} (sea?)`); continue; }
    const [ox, oy] = img.getOrigin(), [rx, ry] = img.getResolution(), w = img.getWidth(), h = img.getHeight();
    const c0 = Math.max(0, Math.floor((W - ox) / rx)), c1 = Math.min(w, Math.ceil((E - ox) / rx)), r0 = Math.max(0, Math.floor((N - oy) / ry)), r1 = Math.min(h, Math.ceil((S - oy) / ry));
    if (c1 <= c0 || r1 <= r0) continue;
    const [px] = await img.readRasters({ window: [c0, r0, c1, r1] }), ww = c1 - c0;
    for (let r = r0; r < r1; r++) { const lat = oy + (r + 0.5) * ry; for (let c = c0; c < c1; c++) { const i = cellOf(lat, ox + (c + 0.5) * rx); if (i >= 0) { esum[i] += px[(r - r0) * ww + (c - c0)]; en[i]++; } } }
  }
  const elev = new Int16Array(NC); for (let i = 0; i < NC; i++) elev[i] = en[i] ? Math.round(esum[i] / en[i]) : 0;

  // ---------- land cover: WorldCover base, OSM on top, water last ----------
  const fuel = new Uint8Array(NC), leaf = new Uint8Array(NC);   // leaf: 1 needle, 2 broad, 3 mixed, 4 forest of unknown type
  const fromWC = i => { const l = lc[i], t = treeShare[i];
    return l === 80 ? F.water : l === 10 ? (t < 0.6 ? F.mosaic : F.broadleaf) : l === 20 ? F.scrub : l === 30 ? (t >= 0.25 ? F.mosaic : F.grass)
      : l === 40 ? F.farm : l === 50 || l === 60 ? F.cleared : l === 0 ? F.grass : F.grass; };
  for (let i = 0; i < NC; i++) fuel[i] = fromWC(i);
  const osmFuel = tg => {
    const lu = tg.landuse, na = tg.natural;
    if (lu === "forest" || na === "wood") return "forest";
    if (na === "scrub" || na === "heath") return F.scrub;
    if (na === "grassland" || lu === "meadow" || lu === "grass" || lu === "village_green") return F.grass;
    if (lu === "farmland" || lu === "orchard" || lu === "vineyard" || lu === "allotments" || lu === "farmyard") return F.farm;
    if (na === "bare_rock" || na === "scree" || na === "sand" || lu === "quarry" || lu === "industrial" || lu === "commercial" || lu === "retail" || lu === "construction") return F.cleared;
    return null;
  };
  let osmCells = 0;
  const mapped = new Uint8Array(NC);
  for (const el of els) {
    if (!el.tags || !isArea(el) || el.tags.boundary) continue;
    const f = osmFuel(el.tags); if (f === null) continue;
    const lt = el.tags.leaf_type, lf = lt === "needleleaved" ? 1 : lt === "broadleaved" ? 2 : lt === "mixed" ? 3 : 4;
    fill(edgesOf(el), i => {
      if (f === "forest") { if (!leaf[i] || leaf[i] === 4) leaf[i] = lf; fuel[i] = treeShare[i] < 0.3 && lc[i] !== 10 ? F.mosaic : lf === 1 ? F.pine : lf === 2 ? F.broadleaf : F.mixed; }
      else fuel[i] = f;
      if (!mapped[i]) { mapped[i] = 1; osmCells++; }
    });
  }
  for (const el of els) {
    const tg = el.tags || {};
    if (!isArea(el) || !(tg.natural === "water" || tg.waterway === "riverbank" || tg.water || tg.landuse === "reservoir" || tg.landuse === "basin")) continue;
    fill(edgesOf(el), i => { fuel[i] = F.water; });
  }

  // ---------- homes ----------
  const dw = new Float32Array(NC), era = new Float32Array(NC), nb = new Uint16Array(NC);
  let catBox = null, nCat = 0, nOsm = 0;
  const addHome = (i, d, yr) => { if (i < 0) return; const e = !yr ? 0.9 : yr < 1980 ? 1 : yr < 2007 ? 0.8 : 0.6; nb[i]++; dw[i] += d; era[i] += e; };
  if (CAT) {
    const D = CAT, B = D.buildings; catBox = D.grid.bounds;
    for (let j = 0; j < B.lat.length; j++) { addHome(cellOf(B.lat[j], B.lon[j]), B.residents[j] / D.persons_per_dwelling, B.year[j]); nCat++; }
  }
  const RESID = new Set(["house", "detached", "semidetached_house", "bungalow", "terrace", "apartments", "residential", "farm", "cabin", "dormitory"]);
  const NONRES = new Set(["barn", "shed", "garage", "garages", "industrial", "warehouse", "church", "chapel", "school", "commercial", "retail", "office", "hangar", "roof",
    "greenhouse", "stable", "cowshed", "farm_auxiliary", "service", "transformer_tower", "ruins", "hospital", "public", "civic", "sports_hall", "kindergarten", "university", "hotel", "storage_tank", "silo"]);
  // landuse=residential, to judge buildings tagged only building=yes
  const resid = new Uint8Array(NC);
  for (const el of els) if (el.tags && el.tags.landuse === "residential" && isArea(el)) fill(edgesOf(el), i => { resid[i] = 1; });
  for (const b of osmBld.elements) {
    const g = b.geometry; if (!g || g.length < 3) continue;
    let la = 0, lo = 0; for (const p of g) { la += p.lat; lo += p.lon; } la /= g.length; lo /= g.length;
    if (catBox && lo >= catBox[0] && lo <= catBox[2] && la >= catBox[1] && la <= catBox[3]) continue;  // Catastro covers it
    const i = cellOf(la, lo); if (i < 0) continue;
    const t = b.tags.building, flats = t === "apartments" || t === "residential" || t === "dormitory";
    const lv = Math.max(1, +(b.tags["building:levels"] || 0) || (flats ? 3 : LEVELS));
    let a = 0; for (let j = 0; j < g.length - 1; j++) a += (gx(g[j].lon) * gy(g[j + 1].lat) - gx(g[j + 1].lon) * gy(g[j].lat));
    const area = Math.abs(a) / 2 * CELL * CELL;   // m2
    if (NONRES.has(t) || area < 35) continue;
    let d = 0;
    // dwellings = floor area / 90 m2 for flats, one per house; building=yes counts as homes by floor area / 120 m2
    // when it stands in a residential area or is house-sized (35-400 m2)
    if (flats) d = Math.max(2, Math.round(area * lv / 90));
    else if (t === "terrace") d = Math.max(1, Math.round(area / 60));
    else if (RESID.has(t)) d = 1;
    else if (resid[i] || area <= 400) d = Math.max(1, Math.round(area * lv / 120));
    if (!d) continue;
    const yr = parseInt(b.tags.start_date || b.tags["building:year"] || "0", 10) || 0;
    addHome(i, d, yr); nOsm++;
  }
  const vul = new Uint8Array(NC), uk = new Uint8Array(NC);
  for (let i = 0; i < NC; i++) {
    if (dw[i] < 0.5) continue;
    fuel[i] = F.town;
    const e = nb[i] ? era[i] / nb[i] : 0.9, d = Math.max(1, dw[i]);
    vul[i] = Math.round(100 * Math.min(1, e * (0.3 + 0.4 * Math.exp(-(d - 1) / 6))));
    uk[i] = dw[i] < 6 ? 2 : 1;
  }

  // ---------- roads: 1 minor, 2 major, rasterised 4-connected ----------
  const road = new Uint8Array(NC);
  const line4 = (x0, y0, x1, y1, fn) => { const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1; let err = dx - dy, x = x0, y = y0; fn(x, y);
    while (x !== x1 || y !== y1) { const e2 = 2 * err; if (y === y1 || (x !== x1 && e2 > -dy)) { err -= dy; x += sx; } else { err += dx; y += sy; } fn(x, y); } };
  let roadKm = 0;
  for (const el of els) {
    if (el.type !== "way" || !el.tags || !el.tags.highway || !el.geometry) continue;
    const v = MAJOR.has(el.tags.highway) ? 2 : 1, g = el.geometry;
    for (let j = 0; j < g.length - 1; j++) {
      const x0 = Math.floor(gx(g[j].lon)), y0 = Math.floor(gy(g[j].lat)), x1 = Math.floor(gx(g[j + 1].lon)), y1 = Math.floor(gy(g[j + 1].lat));
      roadKm += Math.hypot(gx(g[j + 1].lon) - gx(g[j].lon), gy(g[j + 1].lat) - gy(g[j].lat)) * CELL / 1000;
      if (Math.max(Math.abs(x0), Math.abs(x1)) > NX * 4 || Math.max(Math.abs(y0), Math.abs(y1)) > NY * 4) continue;
      line4(x0, y0, x1, y1, (x, y) => { if (x >= 0 && y >= 0 && x < NX && y < NY) { const i = y * NX + x; if (road[i] < v) road[i] = v; } });
    }
  }

  // ---------- municipalities (OSM admin_level 8) and their centres ----------
  const muniOf = new Int16Array(NC).fill(-1), munis = [];
  for (const el of els) {
    if (el.type !== "relation" || !el.tags || el.tags.boundary !== "administrative" || el.tags.admin_level !== "8") continue;
    const m = munis.length; munis.push(nameOf(el.tags) || `Municipality ${m + 1}`);
    fill(edgesOf(el), i => { muniOf[i] = m; });
  }
  const mres = munis.map(() => 0); for (let i = 0; i < NC; i++) if (dw[i] >= 0.5 && muniOf[i] >= 0) mres[muniOf[i]] += dw[i] * PPD;
  const places = els.filter(e => e.type === "node" && e.tags && e.tags.place);
  const towns = [];
  munis.forEach((m, k) => {
    if (mres[k] < 100) return;
    const pl = places.filter(p => cellOf(p.lat, p.lon) >= 0 && muniOf[cellOf(p.lat, p.lon)] === k)
      .sort((a, b) => (nameOf(a.tags) === m ? -1 : 0) - (nameOf(b.tags) === m ? -1 : 0) || (+(b.tags.population || 0)) - (+(a.tags.population || 0)));
    let ci = pl.length ? cellOf(pl[0].lat, pl[0].lon) : -1, village = !!pl.length;
    if (ci < 0) { let bv = -1; for (let i = 0; i < NC; i++) if (muniOf[i] === k && dw[i] > 0) { const x = i % NX, y = (i - x) / NX; let s = 0;
        for (let yy = y - 3; yy <= y + 3; yy++) for (let xx = x - 3; xx <= x + 3; xx++) if (xx >= 0 && yy >= 0 && xx < NX && yy < NY && muniOf[yy * NX + xx] === k) s += dw[yy * NX + xx];
        if (s > bv) { bv = s; ci = i; } } }
    towns.push({ name: m, k, x: ci % NX, y: Math.floor(ci / NX), village, residents: Math.round(mres[k]) });
  });
  if (!towns.length) {  // no boundaries mapped: one zone per OSM place
    for (const p of places) { const ci = cellOf(p.lat, p.lon); if (ci >= 0) towns.push({ name: nameOf(p.tags) || p.tags.place, k: -1, x: ci % NX, y: Math.floor(ci / NX), village: true, residents: 0 }); }
  }
  towns.sort((a, b) => a.y - b.y || a.x - b.x);
  const zone = new Int8Array(NC).fill(-1), tres = towns.map(() => 0);
  for (let i = 0; i < NC; i++) {
    if (fuel[i] !== F.town) continue;
    let t = towns.findIndex(tw => tw.k >= 0 && tw.k === muniOf[i]);
    if (t < 0) { const x = i % NX, y = (i - x) / NX; let bd = 1e9; towns.forEach((tw, j) => { const d = Math.hypot(tw.x - x, tw.y - y); if (d < bd) { bd = d; t = j; } }); }
    zone[i] = t; tres[t] += dw[i] * PPD;
  }

  // ---------- report and write ----------
  const cntF = new Array(10).fill(0); for (const f of fuel) cntF[f]++;
  const wild = [1, 2, 3, 4, 6, 8, 9].reduce((a, f) => a + cntF[f], 0);
  const shares = [1, 2, 3, 4, 6, 8, 9].map(f => ({ name: FNAME[f], pct: Math.round(cntF[f] / wild * 100) })).sort((a, b) => b.pct - a.pct);
  const res = dw.reduce((a, v) => a + v, 0) * PPD;
  console.log(`land cover from OSM on ${Math.round(osmCells / NC * 100)}% of cells, WorldCover elsewhere; wildland: ` + shares.map(s => `${s.name} ${s.pct}%`).join(", "));
  console.log(`homes: ${nCat} Catastro + ${nOsm} OSM buildings, ${Math.round(res)} residents; roads ${Math.round(roadKm)} km; zones: ` + towns.map((t, j) => `${t.name} ${Math.round(tres[j])}`).join(", "));
  const b64 = a => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString("base64");
  const dwq = new Uint16Array(NC); for (let i = 0; i < NC; i++) dwq[i] = Math.min(65535, Math.round(dw[i] * 10));
  const data = { name, nx: NX, ny: NY, cell: CELL, bounds, ppd: PPD, built: new Date().toISOString().slice(0, 10),
    osmShare: Math.round(osmCells / NC * 100), landShares: shares, roadKm: Math.round(roadKm), residents: Math.round(res),
    scenario: opt.scenario, effis: opt.effis ? +opt.effis : null,
    ignition: opt.ignition ? { lat: opt.ignition[0], lon: opt.ignition[1] } : null,
    fuel: b64(fuel), elev: b64(elev), road: b64(road), dw10: b64(dwq), vul: b64(vul), uk: b64(uk), zone: b64(zone),
    towns: towns.map(({ name, x, y, village }, j) => ({ name, x, y, village, residents: Math.round(tres[j]) })),
    sources: [`Roads, land use, water, buildings, places, municipal boundaries: © OpenStreetMap contributors (ODbL), ${opt.pbf ? "from the Geofabrik extract " + path.basename(opt.pbf) : "via the Overpass API"}`,
      "Land cover where OSM has none: ESA WorldCover 10 m 2021 v200 (© ESA WorldCover project, CC BY 4.0)",
      "Elevation: Copernicus DEM GLO-30 (© DLR / Airbus, provided under COPERNICUS by the EU and ESA)"]
      .concat(opt.catastro ? ["Homes inside the team's study area: D.G. del Catastro (INSPIRE Buildings)"] : []) };
  fs.writeFileSync(out, `// Generated by make_region_data.js (${process.argv.slice(2).join(" ")}). Do not edit by hand.\nwindow.REGION=${JSON.stringify(data)};\n`);
  console.log(`wrote ${out} (${Math.round(fs.statSync(out).size / 1024)} KB)`);
})().catch(e => { console.error(e); process.exit(1); });
