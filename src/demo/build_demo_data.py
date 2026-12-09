"""Build the data file for the fire-simulator demo (src/demo/index.html).

Merges, for one study area:
  - fuel grid      : OSM vegetation + water + Catastro buildings, on a 100 m grid
  - elevation grid : Copernicus DEM GLO-30, averaged to the same grid (for slope)
  - buildings      : Catastro footprints -> centroid, storeys, residents, vulnerability
  - road graph     : OSM driveable roads split at junctions, with travel times
  - services       : fire stations, police, ambulance posts (OSM)
  - weather        : every hour of an EnergyPlus TMYx (.epw) year, with its hottest hour as default

The grid is in Web Mercator (EPSG:3857) so it overlays the web map without distortion;
its cell is sized to be ~100 m on the ground at the area's latitude.

Writes a JavaScript file (window.DEMO_DATA = {...}) so the demo also opens from disk.

Usage (from the repo root):
  python src/demo/build_demo_data.py
Every input has a default matching data/madrid_navas_del_rey; see --help.
"""
import argparse
import base64
import json
import math
import pathlib
import sys
import zipfile

import geopandas as gpd
import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.transform import from_origin
from rasterio.warp import reproject
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree
from shapely.geometry import box

# Fuel classes. Spread rate R0 (m/min, no wind, flat, reference dryness) and flammability
# (0..1, for display and the vulnerability index) are PROVISIONAL: ordered after the NIPV
# Brandstofmodellengids (grass and heath fastest, deciduous forest slowest), with
# Mediterranean shrubland raised above the Dutch dune shrub it does not resemble.
FUELS = [  # code, key, label, R0 m/min, flammability
    (0, "nofuel", "Water / no fuel", 0.0, 0.0),
    (1, "urban", "Built-up", 0.3, 0.2),
    (2, "open", "Open land, grass, pasture", 2.5, 0.7),
    (3, "shrubs", "Shrubland (matorral)", 2.0, 0.9),
    (4, "heath", "Heath", 2.0, 0.9),
    (5, "conifer", "Coniferous forest", 1.0, 0.8),
    (6, "mixed", "Mixed forest", 0.75, 0.6),
    (7, "deciduous", "Deciduous forest", 0.4, 0.4),
    (8, "forest", "Forest, type unknown", 0.75, 0.6),
]
VEG_TO_FUEL = {"shrubs": 3, "heath": 4, "coniferous forest": 5, "mixed forest": 6,
               "deciduous forest": 7, "forest (type unknown)": 8}
ROAD_SPEED_KMH = {"motorway": 100, "motorway_link": 60, "trunk": 80, "trunk_link": 50,
                  "primary": 70, "primary_link": 40, "secondary": 60, "secondary_link": 40,
                  "tertiary": 50, "tertiary_link": 30, "unclassified": 40, "residential": 30,
                  "living_street": 15, "service": 20, "road": 30}
MAJOR = {"motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link",
         "secondary", "secondary_link"}
USE_CODES = {"1_residential": 1, "2_agriculture": 2, "3_industrial": 3, "4_1_office": 4,
             "4_2_retail": 5, "4_3_publicServices": 6}
PERSONS_PER_DWELLING = 2.5  # PROVISIONAL: Spanish average household size, check before the pitch


def b64(arr):
    return base64.b64encode(np.ascontiguousarray(arr).tobytes()).decode()


def read_epw(path):
    """Hourly rows of an .epw: a bare file, a zip holding one, or a folder holding one."""
    p = pathlib.Path(path)
    if p.is_dir():
        p = next(p.glob("*.epw"))
    if p.suffix == ".zip":
        with zipfile.ZipFile(p) as z:
            name = next(n for n in z.namelist() if n.endswith(".epw"))
            text = z.read(name).decode("latin-1")
    else:
        text = p.read_text(encoding="latin-1")
    lines = text.splitlines()
    head = lines[0].split(",")
    rows = []
    for line in lines[8:]:
        f = line.split(",")
        rows.append({"month": int(f[1]), "day": int(f[2]), "hour": int(f[3]),
                     "temp": float(f[6]), "rh": float(f[8]),
                     "wind_dir": float(f[20]), "wind_speed": float(f[21])})
    return head[1], float(head[6]), float(head[7]), rows


def fire_weather_hour(rows):
    """The summer afternoon hour with the worst fire weather: hot, dry and windy."""
    cand = [r for r in rows if r["month"] in (6, 7, 8, 9) and 12 <= r["hour"] <= 19]
    return max(cand, key=lambda r: r["temp"] - 0.5 * r["rh"] + 2.0 * r["wind_speed"])


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--area", default="data/madrid_navas_del_rey/area.gpkg")
    ap.add_argument("--buildings", default="data/madrid_navas_del_rey/buildings.gpkg")
    ap.add_argument("--osm-shp", default="../File/madrid-261208-free.shp")
    ap.add_argument("--dem", default="data/dem/copernicus_N40_W005.tif")
    ap.add_argument("--epw", default="data/weather/ESP_MD_Madrid-Cuatro.Vientos.AP.082230_TMYx.2011-2025",
                    help=".epw file, a zip holding one, or a folder holding one")
    ap.add_argument("--bbox", nargs=4, type=float, default=[-4.45, 40.28, -4.12, 40.48])
    ap.add_argument("--cell", type=float, default=100.0, help="ground cell size in metres")
    ap.add_argument("--name", default="Navas del Rey and the Sierra Oeste, Madrid")
    ap.add_argument("--out", default="data/demo/demo_data.js")
    a = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    W, S, E, N = a.bbox
    lat_c = (S + N) / 2
    k = math.cos(math.radians(lat_c))          # ground metres per Mercator metre
    cell = a.cell / k                           # grid cell in Mercator metres
    bb3857 = gpd.GeoSeries([box(W, S, E, N)], crs=4326).to_crs(3857).total_bounds
    xmin, ymin, xmax, ymax = bb3857
    nx, ny = int(math.ceil((xmax - xmin) / cell)), int(math.ceil((ymax - ymin) / cell))
    xmax, ymin = xmin + nx * cell, ymax - ny * cell
    tr = from_origin(xmin, ymax, cell, cell)
    to_ll = lambda gs: gs.to_crs(4326)
    corners = to_ll(gpd.GeoSeries([box(xmin, ymin, xmax, ymax)], crs=3857)).total_bounds
    print(f"grid {nx} x {ny} cells of {a.cell:.0f} m ({cell:.1f} Mercator m)")

    def cell_of(x, y):
        c = np.clip(((x - xmin) / cell).astype(int), 0, nx - 1)
        r = np.clip(((ymax - y) / cell).astype(int), 0, ny - 1)
        return r * nx + c

    # ---- fuel grid -------------------------------------------------------------------
    fuel = np.full((ny, nx), 2, dtype=np.uint8)  # unmapped land: open grass / pasture
    veg = gpd.read_file(a.area, layer="vegetation").to_crs(3857)
    veg["code"] = veg["class"].map(VEG_TO_FUEL)
    # large polygons first so smaller, more specific ones overwrite them
    veg = veg.assign(_a=veg.area).sort_values("_a", ascending=False)
    shapes = [(g, int(c)) for g, c in zip(veg.geometry, veg["code"]) if g is not None]
    if shapes:
        rasterize(shapes, out=fuel, transform=tr)
    bld = gpd.read_file(a.buildings, layer="buildings")
    bld = bld[bld.intersects(box(W, S, E, N))].copy()
    bld3857 = bld.to_crs(3857)
    cent = bld3857.geometry.centroid
    bcell = cell_of(cent.x.values, cent.y.values)
    fuel.flat[np.unique(bcell)] = 1
    water = gpd.read_file(pathlib.Path(a.osm_shp) / "gis_osm_water_a_free_1.shp",
                          bbox=(W, S, E, N)).to_crs(3857)
    if len(water):
        rasterize([(g, 0) for g in water.geometry if g is not None], out=fuel, transform=tr)
    counts = {FUELS[c][2]: int((fuel == c).sum()) for c in range(len(FUELS))}
    print("fuel cells:", counts)

    # ---- elevation grid ----------------------------------------------------------------
    elev = np.zeros((ny, nx), dtype=np.float32)
    with rasterio.open(a.dem) as src:
        reproject(rasterio.band(src, 1), elev, dst_transform=tr, dst_crs="EPSG:3857",
                  resampling=Resampling.average)
    print(f"elevation {elev.min():.0f}-{elev.max():.0f} m")

    # ---- road graph ----------------------------------------------------------------------
    roads = gpd.read_file(a.area, layer="roads")
    roads = roads[roads.geometry.notna()].to_crs(3857)
    use_count = {}
    for g in roads.geometry:
        for pt in g.coords:
            key = (round(pt[0], 2), round(pt[1], 2))
            use_count[key] = use_count.get(key, 0) + 1
    node_id, nodes_xy, edges = {}, [], []

    def nid(pt):
        key = (round(pt[0], 2), round(pt[1], 2))
        if key not in node_id:
            node_id[key] = len(nodes_xy)
            nodes_xy.append(key)
        return node_id[key]

    for g, hw, ow in zip(roads.geometry, roads["highway"], roads["oneway"]):
        speed = ROAD_SPEED_KMH.get(hw, 30) / 3.6  # m/s
        pts = list(g.coords)
        seg = [pts[0]]
        for i, pt in enumerate(pts[1:], start=1):
            seg.append(pt)
            key = (round(pt[0], 2), round(pt[1], 2))
            if i == len(pts) - 1 or use_count.get(key, 0) > 1:
                length = sum(math.dist(seg[j], seg[j + 1]) for j in range(len(seg) - 1)) * k
                mid = seg[len(seg) // 2]
                cells = sorted({int(cell_of(np.array([p[0]]), np.array([p[1]]))[0])
                                for p in (seg[0], mid, seg[-1])})
                edges.append([nid(seg[0]), nid(seg[-1]), round(length, 1),
                              round(length / speed, 1), 1 if hw in MAJOR else 0,
                              1 if ow in ("yes", "1", "true") else 0, cells,
                              [list(map(lambda v: round(v, 1), p)) for p in seg]])
                seg = [pt]
    nodes_xy = np.array(nodes_xy)
    node_ll = to_ll(gpd.GeoSeries(gpd.points_from_xy(nodes_xy[:, 0], nodes_xy[:, 1]), crs=3857))
    node_cell = cell_of(nodes_xy[:, 0], nodes_xy[:, 1])
    deg = np.bincount(np.array([e[0] for e in edges] + [e[1] for e in edges]),
                      minlength=len(nodes_xy))
    margin = 3 * cell
    near_edge = ((nodes_xy[:, 0] - xmin < margin) | (xmax - nodes_xy[:, 0] < margin) |
                 (nodes_xy[:, 1] - ymin < margin) | (ymax - nodes_xy[:, 1] < margin))
    major_nodes = set()
    for e in edges:
        if e[4]:
            major_nodes.update((e[0], e[1]))
    exits = []
    for i in np.where(near_edge & (deg == 1))[0]:  # one exit per road leaving the area
        if int(i) in major_nodes and all(
                math.dist(nodes_xy[i], nodes_xy[j]) * k > 500 for j in exits):
            exits.append(int(i))
    print(f"road graph: {len(nodes_xy)} nodes, {len(edges)} edges, {len(exits)} exits")

    # edge polylines -> lat/lon for drawing
    allpts = np.array([p for e in edges for p in e[7]])
    allll = to_ll(gpd.GeoSeries(gpd.points_from_xy(allpts[:, 0], allpts[:, 1]), crs=3857))
    i = 0
    for e in edges:
        n = len(e[7])
        e[7] = [[round(allll.iloc[j].y, 5), round(allll.iloc[j].x, 5)] for j in range(i, i + n)]
        i += n

    # ---- snap only to the part of the network that reaches an exit ------------------------
    # (isolated service tracks would otherwise leave residents with no way out at all)
    m = len(nodes_xy)
    adj = coo_matrix((np.ones(len(edges)), ([e[0] for e in edges], [e[1] for e in edges])), shape=(m, m))
    _, comp = connected_components(adj, directed=False)
    exit_comps = {comp[x] for x in exits}
    routable = np.array([comp[i] in exit_comps for i in range(m)])
    routable_ids = np.where(routable)[0]
    print(f"routable junctions: {routable.sum()} of {m}")
    tree = cKDTree(nodes_xy[routable_ids])

    # ---- buildings ---------------------------------------------------------------------------
    _, bnode = tree.query(np.c_[cent.x.values, cent.y.values])
    bnode = routable_ids[bnode]
    centll = to_ll(cent)
    year = bld["year_built"].fillna(0).astype(int).values
    era = np.where(year == 0, 0.9, np.where(year < 1980, 1.0, np.where(year < 2007, 0.8, 0.6)))
    flam = np.array([f[4] for f in FUELS])[fuel]
    pad = np.pad(flam, 1, mode="edge")
    neigh = sum(pad[1 + dr:1 + dr + ny, 1 + dc:1 + dc + nx]
                for dr in (-1, 0, 1) for dc in (-1, 0, 1)) / 9.0
    exposure = neigh.flat[bcell]
    vuln = np.clip(era * (0.5 + 0.6 * exposure), 0, 1)
    residential = bld["use"].eq("1_residential").values
    residents = np.where(residential, bld["dwellings"].fillna(0).values * PERSONS_PER_DWELLING, 0)
    floors = bld["floors_above"].fillna(1).clip(lower=1).astype(int).values
    buildings = {
        "lat": np.round(centll.y.values, 5).tolist(), "lon": np.round(centll.x.values, 5).tolist(),
        "floors": floors.tolist(), "residents": np.round(residents, 1).tolist(),
        "vuln": np.round(vuln, 2).tolist(), "year": year.tolist(),
        "use": bld["use"].map(USE_CODES).fillna(0).astype(int).tolist(),
        "cell": bcell.astype(int).tolist(), "node": bnode.astype(int).tolist(),
        "muni": bld["municipality"].tolist(),
    }
    print(f"buildings: {len(bld)}, residents (est.) {residents.sum():,.0f}")

    # ---- services, places ----------------------------------------------------------------------
    svc = gpd.read_file(a.area, layer="services")
    svc = svc[svc.kind != "substation"].copy()
    s3857 = svc.to_crs(3857)
    _, snode = tree.query(np.c_[s3857.geometry.x.values, s3857.geometry.y.values])
    snode = routable_ids[snode]
    services = [{"kind": kd, "name": nm or kd.replace("_", " "), "lat": round(g.y, 5),
                 "lon": round(g.x, 5), "node": int(nd)}
                for kd, nm, g, nd in zip(svc.kind, svc.name, svc.geometry, snode)]
    places = gpd.read_file(pathlib.Path(a.osm_shp) / "gis_osm_places_free_1.shp", bbox=(W, S, E, N))
    places = places[places.fclass.isin(["town", "village"])]
    places = [{"name": nm, "population": int(pop or 0), "lat": round(g.y, 5), "lon": round(g.x, 5)}
              for nm, pop, g in zip(places.name, places.population, places.geometry)]

    # ---- weather -------------------------------------------------------------------------------
    station, slat, slon, rows = read_epw(a.epw)
    h = fire_weather_hour(rows)
    hottest = max(range(len(rows)), key=lambda i: rows[i]["temp"])
    weather = {"station": station, "lat": slat, "lon": slon, "file": pathlib.Path(a.epw).name,
               # every hour of the year, row i = day i // 24, hour i % 24 (EPW hour i % 24 + 1)
               "hours": {"temp": [round(r["temp"], 1) for r in rows],
                         "rh": [round(r["rh"]) for r in rows],
                         "ws": [round(r["wind_speed"], 1) for r in rows],
                         "wd": [round(r["wind_dir"]) for r in rows]},
               "hottest": hottest, "worst": rows.index(h)}
    print("hottest hour:", rows[hottest], "\nworst fire-weather hour:", h)

    data = {
        "name": a.name, "bbox": [W, S, E, N],
        "grid": {"nx": nx, "ny": ny, "cell_m": a.cell, "bounds": [float(v) for v in corners]},
        "fuels": [{"code": c, "key": key, "label": lab, "r0": r0, "flam": fl}
                  for c, key, lab, r0, fl in FUELS],
        "fuel": b64(fuel), "elev": b64(np.round(elev).astype(np.int16)),
        "nodes": {"lat": np.round(node_ll.y.values, 5).tolist(),
                  "lon": np.round(node_ll.x.values, 5).tolist(),
                  "cell": node_cell.astype(int).tolist()},
        "edges": [{"u": e[0], "v": e[1], "len": e[2], "t": e[3], "major": e[4], "oneway": e[5],
                   "cells": e[6], "path": e[7]} for e in edges],
        "exits": exits, "buildings": buildings, "services": services, "places": places,
        "weather": weather, "persons_per_dwelling": PERSONS_PER_DWELLING,
        "sources": ["Buildings: D.G. del Catastro (INSPIRE Buildings)",
                    "Roads, vegetation, water, services: © OpenStreetMap contributors (ODbL)",
                    "Elevation: Copernicus DEM GLO-30 (© DLR / Airbus, provided under COPERNICUS by the EU and ESA)",
                    f"Weather: {station} TMYx 2011-2025, climate.onebuilding.org"],
    }
    out = pathlib.Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("window.DEMO_DATA = " + json.dumps(data, separators=(",", ":")) + ";\n",
                   encoding="utf-8")
    print(f"wrote {out} ({out.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
