/* Read the OpenStreetMap features make_region_data.js needs from a local .osm.pbf extract
 * (for example a Geofabrik download), instead of asking the Overpass API.
 *
 * Returns { land: {elements}, buildings: {elements} } in the same shape as Overpass "out geom":
 *   node     {type, id, lat, lon, tags}
 *   way      {type, id, tags, geometry: [{lat, lon}, ...]}
 *   relation {type, id, tags, members: [{type: "way", ref, role, geometry}]}
 * An element is kept when at least one of its nodes lies in the bounding box, as Overpass does, and keeps its
 * full geometry, so a forest or municipality that crosses the map edge still fills correctly.
 * Three passes over the file (relations, then ways, then node coordinates), because a .osm.pbf stores nodes first.
 * Needs the npm package osm-pbf-parser (install it next to geotiff).
 */
const fs = require("fs");
const parseOSM = require("osm-pbf-parser");

const DRIVE = new Set(["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street", "service", "road",
  "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link"]);
const PLACE = new Set(["city", "town", "village", "hamlet"]);
const isCover = t => !!(t.landuse || t.natural || t.water || t.waterway === "riverbank");
const wantedRel = t => isCover(t) || (t.boundary === "administrative" && t.admin_level === "8");
const wantedWay = t => !!t.building || DRIVE.has(t.highway) || isCover(t);

// osm-pbf-parser is an old-style stream (not async-iterable): consume it with events
const pass = (file, handle) => new Promise((resolve, reject) => {
  fs.createReadStream(file).on("error", reject).pipe(parseOSM()).on("data", items => { for (const it of items) handle(it); }).on("end", resolve).on("error", reject);
});

async function readPbf(file, [W, S, E, N], log = console.log) {
  const t0 = Date.now(), inBox = (la, lo) => la >= S && la <= N && lo >= W && lo <= E;
  // 1. relations we want, and their member ways; relations whose members touch the box are decided in pass 3
  const rels = [], memberWays = new Set();
  await pass(file, it => {
    if (it.type !== "relation" || !wantedRel(it.tags || {})) return;
    const ways = it.members.filter(m => m.type === "way").map(m => m.id);
    if (!ways.length) return;
    rels.push({ id: it.id, tags: it.tags, members: it.members.filter(m => m.type === "way") });
    for (const w of ways) memberWays.add(w);
  });
  // 2. nodes inside the box; ways that touch it or belong to a wanted relation, with their node lists
  const inside = new Set(), wayRefs = new Map(), wayTags = new Map(), touching = new Set(), places = [];
  await pass(file, it => {
    if (it.type === "node") {
      if (!inBox(it.lat, it.lon)) return;
      inside.add(it.id);
      if (it.tags && PLACE.has(it.tags.place)) places.push({ type: "node", id: it.id, lat: it.lat, lon: it.lon, tags: it.tags });
    } else if (it.type === "way") {
      const t = it.tags || {}, touch = it.refs.some(r => inside.has(r)), member = memberWays.has(it.id);
      if (!(touch && wantedWay(t)) && !member && !touch) return;
      wayRefs.set(it.id, it.refs); wayTags.set(it.id, t); if (touch) touching.add(it.id);
    }
  });
  const need = new Set(); for (const refs of wayRefs.values()) for (const r of refs) need.add(r);
  // 3. coordinates of every node those ways use
  const coord = new Map();
  await pass(file, it => { if (it.type === "node" && need.has(it.id)) coord.set(it.id, [it.lat, it.lon]); });
  const geomOf = id => { const g = []; for (const r of wayRefs.get(id) || []) { const c = coord.get(r); if (c) g.push({ lat: c[0], lon: c[1] }); } return g; };
  const land = [...places], buildings = [];
  for (const id of touching) {
    const t = wayTags.get(id);
    if (!wantedWay(t)) continue;
    const el = { type: "way", id, tags: t, geometry: geomOf(id) };
    (t.building ? buildings : land).push(el);
  }
  for (const r of rels) {
    if (!r.members.some(m => touching.has(m.id))) continue;
    land.push({ type: "relation", id: r.id, tags: r.tags, members: r.members.filter(m => wayRefs.has(m.id)).map(m => ({ type: "way", ref: m.id, role: m.role, geometry: geomOf(m.id) })) });
  }
  log(`  read ${file} in ${Math.round((Date.now() - t0) / 1000)} s: ${land.length.toLocaleString("en")} map features, ${buildings.length.toLocaleString("en")} buildings`);
  return { land: { elements: land }, buildings: { elements: buildings } };
}

module.exports = { readPbf };
