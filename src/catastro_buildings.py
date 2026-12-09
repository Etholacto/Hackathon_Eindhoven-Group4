"""Building footprints with storeys for a Spanish area, from the Catastro (INSPIRE Buildings).

Finds the municipalities that overlap a bounding box (from an OSM admin-areas layer), downloads
each one's Catastro building set, and writes one layer `buildings` with, per building:
  floors_above, floors_below  - storeys (maximum over the building's parts)
  height_m                    - floors_above x --floor-height (default 3 m): an estimate
  use, dwellings, units, floor_area_m2, year_built, municipality, ref

Usage:
  python catastro_buildings.py <osm_adminareas.shp> <out.gpkg> min_lon min_lat max_lon max_lat
         [--provinces 28,05,45] [--floor-height 3.0] [--cache data/catastro]

Data: Dirección General del Catastro, free to use with attribution.
Catastro does not cover Navarra and the Basque Country.
"""
import argparse
import pathlib
import re
import sys
import unicodedata
import urllib.parse
import urllib.request
import zipfile

import geopandas as gpd
import pandas as pd
from shapely.geometry import box

FEED = "https://www.catastro.hacienda.gob.es/INSPIRE/buildings/{p}/ES.SDGC.bu.atom_{p}.xml"
ARTICLES = {"EL", "LA", "LOS", "LAS", "L", "DE", "DEL", "Y", "I"}


def name_key(name):
    """Comparable key for municipality names: no accents, no case, no articles or word order."""
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().upper()
    return frozenset(w for w in re.split(r"[^A-Z]+", s) if w and w not in ARTICLES)


def catastro_index(provinces):
    """{name_key: (code, name, zip_url)} for every municipality in the given provinces."""
    index = {}
    for p in provinces:
        with urllib.request.urlopen(FEED.format(p=p), timeout=60) as r:
            xml = r.read().decode("utf-8", "replace")
        for code, name, url in re.findall(
                r"<title>\s*(\d{5})-([^<]+?) buildings</title>.*?"
                r'<link rel="enclosure" href="([^"]+)"', xml, flags=re.S):
            index[name_key(name)] = (code, name.strip(), url)
    return index


def fetch(url, dest):
    if not dest.exists():
        parts = urllib.parse.urlsplit(url)
        safe = urllib.parse.urlunsplit(parts._replace(path=urllib.parse.quote(parts.path)))
        with urllib.request.urlopen(safe, timeout=300) as r:
            dest.write_bytes(r.read())
    return dest


def read_municipality(zip_path, municipality):
    with zipfile.ZipFile(zip_path) as z:
        names = z.namelist()
    gml = lambda suffix: next(f"zip://{zip_path.as_posix()}!{n}" for n in names if n.endswith(suffix))
    b = gpd.read_file(gml(".building.gml"))
    p = gpd.read_file(gml(".buildingpart.gml"), ignore_geometry=True)
    p["ref"] = p["localId"].str.split("_part").str[0]
    floors = p.groupby("ref").agg(floors_above=("numberOfFloorsAboveGround", "max"),
                                  floors_below=("numberOfFloorsBelowGround", "max"))
    b = b.rename(columns={"localId": "ref"}).merge(floors, on="ref", how="left")
    out = gpd.GeoDataFrame({
        "ref": b["ref"],
        "municipality": municipality,
        "use": b["currentUse"],
        "floors_above": b["floors_above"],
        "floors_below": b["floors_below"],
        "dwellings": b["numberOfDwellings"],
        "units": b["numberOfBuildingUnits"],
        "floor_area_m2": b["value"],
        "year_built": pd.to_datetime(b["beginning"], errors="coerce").dt.year,
        "condition": b["conditionOfConstruction"],
    }, geometry=b.geometry, crs=b.crs)
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("adminareas")
    ap.add_argument("out")
    ap.add_argument("bbox", nargs=4, type=float, metavar="min_lon min_lat max_lon max_lat")
    ap.add_argument("--provinces", default="28,05,45")
    ap.add_argument("--floor-height", type=float, default=3.0)
    ap.add_argument("--cache", default="data/catastro")
    a = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    area = box(*a.bbox)
    admin = gpd.read_file(a.adminareas, bbox=tuple(a.bbox))
    towns = sorted(admin.loc[admin["fclass"] == "admin_level8", "name"].dropna().unique())
    index = catastro_index(a.provinces.split(","))
    cache = pathlib.Path(a.cache)
    cache.mkdir(parents=True, exist_ok=True)

    frames, missing = [], []
    for town in towns:
        hit = index.get(name_key(town))
        if not hit:
            missing.append(town)
            continue
        code, cname, url = hit
        gdf = read_municipality(fetch(url, cache / f"{code}.zip"), town).to_crs(4326)
        gdf = gdf[gdf.intersects(area)]
        print(f"  {code} {town:30s} {len(gdf):6d} buildings in box")
        frames.append(gdf)

    out = pd.concat(frames, ignore_index=True)
    out["height_m"] = out["floors_above"] * a.floor_height
    out = gpd.GeoDataFrame(out, geometry="geometry", crs="EPSG:4326")
    pathlib.Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    out.to_file(a.out, layer="buildings", driver="GPKG")

    print(f"wrote {len(out)} buildings to {a.out}")
    print("storeys above ground:", out["floors_above"].value_counts(dropna=False).sort_index().to_dict())
    print("use:", out["use"].value_counts(dropna=False).to_dict())
    if missing:
        print("not found in Catastro (check the name or add its province):", missing)


if __name__ == "__main__":
    main()
