"""Buildings of one area from OpenStreetMap, in the same table as catastro_buildings.py.

For places without a cadastre extract (California), this reads the building footprints of an
.osm.pbf and writes a GeoPackage layer "buildings" with the columns the demo build reads:
  use           Catastro-style use code (1_residential, 3_industrial, 4_1_office, ...), or ""
  dwellings     building:units if tagged; else 1 for a house; else floor area / 90 m²
  floors_above  building:levels if tagged; else height / 3 m; else 1
  year_built    start_date if it is a year; else empty
  municipality  addr:city if tagged; else empty

Buildings mapped as destroyed (lifecycle tag destroyed:building=*, e.g. after a fire) are read
back as buildings, flagged osm_destroyed, so an extract made after a fire still holds the
buildings that stood before it.

The rules for untagged values are ESTIMATES (marked so in the build output): an untyped
building ("yes") counts as one home when it stands in a residential area and is 40-400 m²,
and as an outbuilding when it is smaller.

Usage (from the repo root):
  python src/osm_buildings.py <area.osm.pbf> <out.gpkg> min_lon min_lat max_lon max_lat
"""
import argparse
import pathlib
import re

import geopandas as gpd
import numpy as np
import osmium
import shapely.wkb
from shapely.geometry import box

RESIDENTIAL = {"house", "detached", "residential", "apartments", "semidetached_house", "terrace",
               "bungalow", "dormitory", "cabin", "static_caravan", "townhouse"}
SINGLE_HOME = {"house", "detached", "semidetached_house", "bungalow", "cabin", "static_caravan",
               "townhouse"}
USE = {**{t: "1_residential" for t in RESIDENTIAL},
       "retail": "4_2_retail", "commercial": "4_2_retail", "supermarket": "4_2_retail",
       "office": "4_1_office", "industrial": "3_industrial", "warehouse": "3_industrial",
       "farm": "2_agriculture", "barn": "2_agriculture", "greenhouse": "2_agriculture",
       **{t: "4_3_publicServices" for t in ("school", "university", "college", "hospital",
                                            "church", "public", "civic", "government",
                                            "fire_station", "kindergarten", "religious")}}
OUTBUILDING = {"garage", "garages", "shed", "carport", "roof", "hut", "service", "storage_tank"}
M2_PER_DWELLING = 90.0


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("pbf")
    ap.add_argument("out")
    ap.add_argument("bbox", nargs=4, type=float, metavar="min_lon min_lat max_lon max_lat")
    a = ap.parse_args()
    W, S, E, N = a.bbox
    wkb = osmium.geom.WKBFactory()
    rows, resid_areas = [], []
    fp = (osmium.FileProcessor(a.pbf).with_areas()
          .with_filter(osmium.filter.KeyFilter("building", "destroyed:building", "landuse")))
    for o in fp:
        if not o.is_area():
            continue
        try:
            shp = shapely.wkb.loads(bytes.fromhex(wkb.create_multipolygon(o)))
        except (RuntimeError, osmium.InvalidLocationError):
            continue
        tags = dict(o.tags)
        destroyed = "building" not in tags and "destroyed:building" in tags
        b = tags.get("destroyed:building") if destroyed else tags.get("building")
        if tags.get("landuse") == "residential" and not b:
            resid_areas.append(shp)
            continue
        if not b or b == "no":
            continue
        if destroyed:  # its other tags may carry the same prefix
            tags = {k.removeprefix("destroyed:"): v for k, v in tags.items()}
        lv = re.match(r"\d+", tags.get("building:levels", ""))
        ht = re.match(r"\d+(\.\d+)?", tags.get("height", ""))
        un = re.match(r"\d+", tags.get("building:units", ""))
        yr = re.match(r"(1[6-9]|20)\d\d", tags.get("start_date", ""))
        rows.append({"btype": b, "levels": int(lv.group()) if lv else None,
                     "height": float(ht.group()) if ht else None,
                     "units": int(un.group()) if un else None,
                     "year_built": int(yr.group()) if yr else None,
                     "municipality": tags.get("addr:city", ""), "destroyed": destroyed,
                     "geometry": shp})
    g = gpd.GeoDataFrame(rows, geometry="geometry", crs=4326)
    g = g[g.intersects(box(W, S, E, N))].reset_index(drop=True)
    utm = g.estimate_utm_crs()
    area = g.to_crs(utm).area.values
    floors = np.where(g.levels.notna(), g.levels,
                      np.where(g.height.notna(), np.maximum(1, np.round(g.height / 3)), 1))
    floors = np.clip(np.nan_to_num(floors, nan=1), 1, None).astype(int)

    # untyped buildings: homes when in a residential area and house-sized
    in_resid = np.zeros(len(g), dtype=bool)
    if resid_areas:
        ra = gpd.GeoDataFrame(geometry=resid_areas, crs=4326)
        hit = gpd.sjoin(gpd.GeoDataFrame(geometry=g.representative_point(), crs=4326), ra,
                        predicate="within", how="inner")
        in_resid[hit.index.unique()] = True
    untyped = g.btype.eq("yes").values
    use = g.btype.map(USE).fillna("").values
    use = np.where(untyped & in_resid & (area >= 40) & (area <= 400), "1_residential", use)
    use = np.where(g.btype.isin(OUTBUILDING).values | (untyped & (area < 40)), "", use)
    resid = use == "1_residential"
    est = np.maximum(1, np.round(area * floors / M2_PER_DWELLING))
    dwell = np.where(g.units.notna(), g.units,
                     np.where(g.btype.isin(SINGLE_HOME).values | (untyped & resid), 1, est))
    dwell = np.where(resid, np.nan_to_num(dwell, nan=1), 0)

    out = gpd.GeoDataFrame({"use": use, "dwellings": dwell, "floors_above": floors,
                            "year_built": g.year_built, "municipality": g.municipality,
                            "osm_type": g.btype, "osm_destroyed": g.destroyed,
                            "geometry": g.geometry}, crs=4326)
    pathlib.Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    out.to_file(a.out, layer="buildings", driver="GPKG")
    print(f"buildings: {len(out):,}; residential {resid.sum():,} with {dwell.sum():,.0f} dwellings "
          f"(units tagged on {g.units.notna().sum():,}); levels tagged {g.levels.notna().sum():,}, "
          f"height {g.height.notna().sum():,}; year built {g.year_built.notna().sum():,}; "
          f"addr:city {(g.municipality != '').sum():,}")
    print("ESTIMATED: untyped buildings in residential areas, 40-400 m², counted as one home each:",
          int((untyped & resid).sum()))
    print("mapped as destroyed (destroyed:building), read back:", int(g.destroyed.sum()))
    print("by OSM type:", g.btype.value_counts().head(12).to_dict())
    print("wrote", a.out)


if __name__ == "__main__":
    main()
