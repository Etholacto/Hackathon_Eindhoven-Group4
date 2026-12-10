"""Quick-look map of one area of an OpenStreetMap .osm.pbf extract.

Cuts a bounding box out of the file and writes:
  - <out>/area.gpkg : layers roads, vegetation, services, power_lines, water, places
                      (water and places stand in for Geofabrik's shapefiles where there are none)
  - <out>/map.html  : interactive map (open in any browser)

Usage:
  python osm_quicklook.py <file.osm.pbf> <out_dir> [min_lon min_lat max_lon max_lat]
                          [--highlight "Town name"] [--note "text for its info panel"]
Default box: Heeze, Geldrop and the north edge of the Strabrechtse Heide.
--highlight outlines that municipality (OSM administrative boundary) and puts a
clickable label box on it; --note adds a line to the panel that opens on click.
"""
import argparse
import html
import pathlib
import time

import folium
import geopandas as gpd
import osmium
import shapely.wkb
from shapely.geometry import box

_args = argparse.ArgumentParser(description=__doc__.split("\n")[0])
_args.add_argument("pbf")
_args.add_argument("out")
_args.add_argument("bbox", nargs="*", type=float, metavar="min_lon min_lat max_lon max_lat")
_args.add_argument("--highlight", default="")
_args.add_argument("--note", default="")
_args.add_argument("--buildings", default="",
                   help="GeoPackage from catastro_buildings.py, drawn coloured by storeys")
ARGS = _args.parse_args()
PBF = ARGS.pbf
OUT = pathlib.Path(ARGS.out)
W, S, E, N = ARGS.bbox if len(ARGS.bbox) == 4 else (5.53, 51.34, 5.64, 51.43)
HIGHLIGHT_COLOUR = "#6a4ce2"  # categorical slot 7 (violet): not used by any other layer
# Storeys above ground: one-hue sequential ramp (blue steps 250/400/550/700), grey for none.
STOREY_CLASSES = [("0", "#c2c2c2"), ("1", "#84b9f3"), ("2", "#338ced"), ("3", "#1b64be"),
                  ("4+", "#0e3d7e")]
USE_LABELS = {"1_residential": "Residential", "2_agriculture": "Agriculture",
              "3_industrial": "Industrial", "4_1_office": "Office", "4_2_retail": "Retail",
              "4_3_publicServices": "Public services"}

DRIVEABLE_MAJOR = {"motorway", "motorway_link", "trunk", "trunk_link", "primary",
                   "primary_link", "secondary", "secondary_link"}
DRIVEABLE_MINOR = {"tertiary", "tertiary_link", "unclassified", "residential",
                   "living_street", "service", "road"}

# Flammability is our own simplified assumption (0..1), not an official figure.
FLAMMABILITY = {"heath": 0.9, "coniferous forest": 0.8, "shrubs": 0.7,
                "forest (type unknown)": 0.6, "mixed forest": 0.6,
                "deciduous forest": 0.4}

# Service categories: fixed order of the validated categorical palette, plus a letter
# so identity never rests on colour alone.
SERVICES = {  # key: (label, letter, fill, letter colour)
    "fire_station": ("Fire station", "F", "#257de0", "#ffffff"),
    "police": ("Police", "P", "#f47230", "#ffffff"),
    "hospital": ("Hospital", "H", "#00b894", "#ffffff"),
    "ambulance_station": ("Ambulance station", "A", "#f2a600", "#0b0b0b"),
    "substation": ("Power substation", "S", "#ee7fac", "#ffffff"),
}
POWER_LINE = "#ee7fac"
VEGETATION = "#008a17"
ROAD_MAJOR, ROAD_MINOR = "#666666", "#9c9c9c"


def inside(loc):
    return loc.valid() and W <= loc.lon <= E and S <= loc.lat <= N


def vegetation_class(tags):
    if tags.get("natural") == "heath":
        return "heath"
    if tags.get("natural") == "scrub":
        return "shrubs"
    if tags.get("landuse") == "forest" or tags.get("natural") == "wood":
        return {"needleleaved": "coniferous forest", "broadleaved": "deciduous forest",
                "mixed": "mixed forest"}.get(tags.get("leaf_type"), "forest (type unknown)")
    return None


def is_water(tags):
    return (tags.get("natural") == "water" or tags.get("waterway") == "riverbank"
            or tags.get("landuse") in ("reservoir", "basin"))


PLACE_KINDS = ("city", "town", "village", "suburb", "hamlet")


def service_class(tags):
    if tags.get("amenity") in ("fire_station", "police", "hospital"):
        return tags["amenity"]
    if tags.get("emergency") == "ambulance_station":
        return "ambulance_station"
    if tags.get("power") == "substation":
        return "substation"
    return None


def read_area():
    wkb = osmium.geom.WKBFactory()
    geom = lambda b: shapely.wkb.loads(bytes.fromhex(b))
    rows = {k: [] for k in ("roads", "vegetation", "services", "power_lines", "water", "places",
                            "highlight")}
    keys = ["highway", "landuse", "natural", "amenity", "emergency", "power", "waterway", "place"]
    if ARGS.highlight:
        keys.append("boundary")
    fp = (osmium.FileProcessor(PBF).with_locations().with_areas()
          .with_filter(osmium.filter.KeyFilter(*keys)))
    for o in fp:
        t = o.type_str()
        try:
            if t == "n":
                if not inside(o.location):
                    continue
                tags = dict(o.tags)
                if tags.get("place") in PLACE_KINDS and tags.get("name"):
                    pop = tags.get("population", "").replace(",", "")
                    rows["places"].append({"fclass": tags["place"], "name": tags["name"],
                                           "population": int(pop) if pop.isdigit() else 0,
                                           "geometry": geom(wkb.create_point(o))})
                kind = service_class(tags)
                if kind:
                    rows["services"].append({"kind": kind, "name": tags.get("name", ""),
                                             "geometry": geom(wkb.create_point(o))})
            elif t == "w":
                if len(o.nodes) < 2 or not inside(o.nodes[0].location):
                    continue
                hw, pw = o.tags.get("highway"), o.tags.get("power")
                if hw in DRIVEABLE_MAJOR or hw in DRIVEABLE_MINOR:
                    rows["roads"].append({
                        "highway": hw, "major": hw in DRIVEABLE_MAJOR,
                        "name": o.tags.get("name", ""), "maxspeed": o.tags.get("maxspeed", ""),
                        "oneway": o.tags.get("oneway", ""),
                        "geometry": geom(wkb.create_linestring(o))})
                elif pw in ("line", "minor_line", "cable"):
                    rows["power_lines"].append({
                        "power": pw, "voltage": o.tags.get("voltage", ""),
                        "geometry": geom(wkb.create_linestring(o))})
            elif t == "a":
                if (ARGS.highlight and o.tags.get("boundary") == "administrative"
                        and o.tags.get("name") == ARGS.highlight):
                    # Kept whatever the box: a municipality may reach beyond it.
                    rows["highlight"].append({
                        "name": o.tags.get("name"), "admin_level": o.tags.get("admin_level", ""),
                        "population": o.tags.get("population", ""),
                        "geometry": geom(wkb.create_multipolygon(o))})
                    continue
                ring = next(iter(o.outer_rings()), None)
                if ring is None or not inside(ring[0].location):
                    continue
                tags = dict(o.tags)
                veg, kind, wat = vegetation_class(tags), service_class(tags), is_water(tags)
                if not (veg or kind or wat):
                    continue
                shp = geom(wkb.create_multipolygon(o))
                if wat:
                    rows["water"].append({"name": tags.get("name", ""), "geometry": shp})
                if veg:
                    rows["vegetation"].append({"class": veg, "flammability": FLAMMABILITY[veg],
                                               "name": tags.get("name", ""), "geometry": shp})
                if kind:
                    rows["services"].append({"kind": kind, "name": tags.get("name", ""),
                                             "geometry": shp.representative_point()})
        except (RuntimeError, osmium.InvalidLocationError):
            continue  # broken geometry in OSM: skip it
    empty = {"roads": ["highway", "major", "name", "maxspeed", "oneway"],
             "vegetation": ["class", "flammability", "name"], "services": ["kind", "name"],
             "power_lines": ["power", "voltage"], "water": ["name"],
             "places": ["fclass", "name", "population"],
             "highlight": ["name", "admin_level", "population"]}
    return {k: gpd.GeoDataFrame(v, geometry="geometry", crs="EPSG:4326") if v
            else gpd.GeoDataFrame(columns=empty[k], geometry=[], crs="EPSG:4326")
            for k, v in rows.items()}


def letter_icon(letter, fill, ink):
    return folium.DivIcon(icon_size=(20, 20), icon_anchor=(10, 10), html=(
        f'<div style="width:20px;height:20px;border-radius:50%;background:{fill};'
        f'box-shadow:0 0 0 2px #ffffff;color:{ink};font:700 11px/20px system-ui,sans-serif;'
        f'text-align:center">{letter}</div>'))


def add_highlight(m, gdf):
    """Outline the highlighted municipality and put a clickable label box on it."""
    # Several boundaries can share a name; keep the most local one (highest admin_level).
    gdf = gdf.assign(level=gdf["admin_level"].apply(lambda v: int(v) if str(v).isdigit() else 0))
    row = gdf.sort_values("level").iloc[-1]
    area_km2 = gpd.GeoSeries([row.geometry], crs="EPSG:4326").to_crs(3035).area.iloc[0] / 1e6
    centre = row.geometry.representative_point()
    lines = [f"<b style='font-size:14px'>{html.escape(row['name'])}</b>",
             f"Municipality outline (OSM admin level {row['admin_level'] or '?'})",
             f"Area: {area_km2:,.1f} km²"]
    if row["population"]:
        lines.append(f"Population (OSM): {html.escape(str(row['population']))}")
    lines.append(f"Centre: {abs(centre.y):.4f} {'N' if centre.y >= 0 else 'S'}, "
                 f"{abs(centre.x):.4f} {'E' if centre.x >= 0 else 'W'}")
    if ARGS.note:
        lines.append(f"<span style='color:#191919'>{html.escape(ARGS.note)}</span>")
    panel = ("<div style='font:12px system-ui,sans-serif;color:#666666;line-height:1.5'>"
             + "<br>".join(lines) + "</div>")

    group = folium.FeatureGroup(f"{row['name']} (highlight)")
    folium.GeoJson(
        gpd.GeoDataFrame([{"name": row["name"]}], geometry=[row.geometry], crs="EPSG:4326"),
        style_function=lambda f: {"color": HIGHLIGHT_COLOUR, "weight": 3, "fillColor": HIGHLIGHT_COLOUR,
                                  "fillOpacity": 0.06},
        tooltip=f"{row['name']}: click for details",
        popup=folium.Popup(panel, max_width=320),
    ).add_to(group)
    width = 18 + 8 * len(row["name"])
    folium.Marker(
        [centre.y, centre.x],
        icon=folium.DivIcon(icon_size=(width, 26), icon_anchor=(width // 2, 13), html=(
            f"<div style='background:#ffffff;border:2px solid {HIGHLIGHT_COLOUR};border-radius:4px;"
            f"padding:3px 8px;font:600 12px system-ui,sans-serif;color:#191919;white-space:nowrap;"
            f"box-shadow:0 1px 4px rgba(0,0,0,.3);cursor:pointer'>{html.escape(row['name'])}</div>")),
        tooltip="Click for details",
        popup=folium.Popup(panel, max_width=320),
    ).add_to(group)
    group.add_to(m)


def add_buildings(m, path):
    """Building footprints coloured by storeys above ground, with height and use on hover."""
    b = gpd.read_file(path, layer="buildings")
    b = b[b.intersects(box(W, S, E, N))]
    b["geometry"] = b.geometry.simplify(0.000005).set_precision(0.000001)  # ~0.5 m, ~0.1 m grid
    fl = b["floors_above"].fillna(0).astype(int)
    b["storeys"] = fl.clip(upper=4).astype(str).replace("4", "4+")
    b["use_label"] = b["use"].map(USE_LABELS).fillna("Unknown")
    for col in ("dwellings", "year_built", "height_m"):
        b[col] = b[col].fillna(-1).astype(int).astype(str).replace("-1", "?")
    b["floors_above"] = fl
    colour = dict(STOREY_CLASSES)
    group = folium.FeatureGroup("Buildings by storeys (Catastro)")
    folium.GeoJson(
        b[["floors_above", "storeys", "height_m", "use_label", "dwellings", "year_built",
           "municipality", "geometry"]],
        style_function=lambda f: {"fillColor": colour[f["properties"]["storeys"]], "fillOpacity": 0.9,
                                  "color": "#ffffff", "weight": 0.5},
        tooltip=folium.GeoJsonTooltip(
            ["floors_above", "height_m", "use_label", "dwellings", "year_built", "municipality"],
            aliases=["Storeys above ground", "Estimated height (m)", "Use", "Dwellings",
                     "Built", "Municipality"]),
    ).add_to(group)
    group.add_to(m)
    return b["storeys"].value_counts().to_dict()


def build_map(layers):
    m = folium.Map(location=[(S + N) / 2, (W + E) / 2], zoom_start=13, tiles=None,
                   prefer_canvas=True)
    # Esri Light Gray Canvas: worldwide, no key, works from a page opened from disk.
    # (OpenStreetMap's own tiles refuse such pages; PDOK's basemap covers only the Netherlands.)
    folium.TileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
        attr="Background: Esri, HERE, Garmin, &copy; OpenStreetMap contributors",
        name="Background (Esri light gray)", max_zoom=19, max_native_zoom=16, control=False,
    ).add_to(m)

    veg = folium.FeatureGroup("Vegetation (darker = more flammable)")
    if len(layers["vegetation"]):
        folium.GeoJson(
            layers["vegetation"],
            style_function=lambda f: {"fillColor": VEGETATION, "color": VEGETATION, "weight": 0.5,
                                      "fillOpacity": 0.1 + 0.55 * f["properties"]["flammability"]},
            tooltip=folium.GeoJsonTooltip(["class", "flammability", "name"],
                                          aliases=["Class", "Flammability", "Name"]),
        ).add_to(veg)
    veg.add_to(m)

    # Drawn below roads and buildings so their tooltips win; its label box is a marker and
    # stays on top.
    if len(layers["highlight"]):
        add_highlight(m, layers["highlight"])

    roads = folium.FeatureGroup("Roads (driveable)")
    if len(layers["roads"]):
        folium.GeoJson(
            layers["roads"],
            style_function=lambda f: {"color": ROAD_MAJOR if f["properties"]["major"] else ROAD_MINOR,
                                      "weight": 3 if f["properties"]["major"] else 1.5},
            tooltip=folium.GeoJsonTooltip(["name", "highway", "maxspeed"],
                                          aliases=["Name", "Type", "Max speed"]),
        ).add_to(roads)
    roads.add_to(m)

    power = folium.FeatureGroup("Power lines")
    if len(layers["power_lines"]):
        folium.GeoJson(
            layers["power_lines"],
            style_function=lambda f: {"color": POWER_LINE, "weight": 2, "dashArray": "6 4"},
            tooltip=folium.GeoJsonTooltip(["power", "voltage"], aliases=["Type", "Voltage (V)"]),
        ).add_to(power)
    power.add_to(m)

    storey_counts = add_buildings(m, ARGS.buildings) if ARGS.buildings else {}

    for kind, (label, letter, fill, ink) in SERVICES.items():
        group = folium.FeatureGroup(label)
        for _, r in layers["services"][layers["services"]["kind"] == kind].iterrows():
            folium.Marker([r.geometry.y, r.geometry.x], icon=letter_icon(letter, fill, ink),
                          tooltip=f"{label}: {r['name'] or '(no name)'}").add_to(group)
        group.add_to(m)

    # Not interactive: with canvas rendering a box catches the mouse over its whole inside
    # and would hide every tooltip underneath it.
    folium.Rectangle([[S, W], [N, E]], color="#191919", weight=1, fill=False,
                     dash_array="4 4", interactive=False).add_to(m)
    m.fit_bounds([[S, W], [N, E]])
    folium.LayerControl(collapsed=False).add_to(m)

    counts = layers["services"]["kind"].value_counts()
    items = "".join(
        f'<div style="display:flex;align-items:center;gap:6px;margin:3px 0">'
        f'<span style="width:16px;height:16px;border-radius:50%;background:{fill};color:{ink};'
        f'font:700 10px/16px system-ui;text-align:center">{letter}</span>'
        f'{label} ({counts.get(kind, 0)})</div>'
        for kind, (label, letter, fill, ink) in SERVICES.items())
    legend = (
        '<div style="position:fixed;bottom:20px;left:20px;z-index:9999;background:#ffffff;'
        'padding:10px 12px;border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,.25);'
        'font:12px system-ui,sans-serif;color:#191919">'
        '<div style="font-weight:600;margin-bottom:4px">OSM quick look</div>'
        f'{items}'
        f'<div style="display:flex;align-items:center;gap:6px;margin:3px 0">'
        f'<span style="width:16px;border-top:2px dashed {POWER_LINE}"></span>Power line</div>'
        f'<div style="display:flex;align-items:center;gap:6px;margin:3px 0">'
        f'<span style="width:16px;border-top:3px solid {ROAD_MAJOR}"></span>Major road</div>'
        f'<div style="display:flex;align-items:center;gap:6px;margin:3px 0">'
        f'<span style="width:16px;border-top:1.5px solid {ROAD_MINOR}"></span>Minor road</div>'
        f'<div style="display:flex;align-items:center;gap:6px;margin:3px 0">'
        f'<span style="width:16px;height:10px;background:linear-gradient(90deg,'
        f'rgba(0,138,23,.32),rgba(0,138,23,.6))"></span>Vegetation, darker = more flammable</div>'
        f'<div style="display:flex;align-items:center;gap:6px;margin:3px 0">'
        f'<span style="width:16px;height:10px;border:1px dashed #191919"></span>'
        f'Study area (data cut to this box)</div>'
        + (f'<div style="display:flex;align-items:center;gap:6px;margin:3px 0">'
           f'<span style="width:16px;height:10px;border:2px solid {HIGHLIGHT_COLOUR}"></span>'
           f'{html.escape(ARGS.highlight)} (click for details)</div>'
           if len(layers["highlight"]) else "") +
        ('<div style="font-weight:600;margin:6px 0 2px">Buildings: storeys above ground</div>'
         '<div style="display:flex;gap:2px;align-items:center">'
         + "".join(f'<span style="text-align:center"><span style="display:block;width:34px;'
                   f'height:10px;background:{c}"></span>{lab}'
                   f'<span style="display:block;color:#666666;font-size:10px">'
                   f'{storey_counts.get(lab, 0):,}</span></span>'
                   for lab, c in STOREY_CLASSES)
         + '</div><div style="color:#666666">Height estimated as 3 m per storey</div>'
         if storey_counts else "") +
        '<div style="color:#666666;margin-top:4px">Flammability scores are our assumption.<br>'
        'Data: &copy; OpenStreetMap contributors (ODbL)'
        + ('; buildings: D.G. del Catastro' if storey_counts else '') + '</div></div>')
    m.get_root().html.add_child(folium.Element(legend))
    return m


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    layers = read_area()
    print(f"read in {time.time() - t0:.0f} s; box W{W} S{S} E{E} N{N}")
    for name, gdf in layers.items():
        print(f"  {name:12s} {len(gdf):6d}")
    gpkg = OUT / "area.gpkg"
    for name, gdf in layers.items():
        if len(gdf):
            gdf.to_file(gpkg, layer=name, driver="GPKG")
    print("by vegetation class:", layers["vegetation"]["class"].value_counts().to_dict())
    print("by service kind:", layers["services"]["kind"].value_counts().to_dict())
    if ARGS.highlight and not len(layers["highlight"]):
        print(f"warning: no administrative boundary named {ARGS.highlight!r} in the file")
    build_map(layers).save(OUT / "map.html")
    print("wrote", gpkg, "and", OUT / "map.html")
