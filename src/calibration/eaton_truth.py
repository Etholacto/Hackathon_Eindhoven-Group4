"""How the Eaton Fire really spread, on the demo's 100 m grid: the reference for calibration.

From NASA FIRMS active-fire detections (VIIRS 375 m, MODIS 1 km), each detection marks the grid
cells its pixel footprint covers (scan x track) inside the final perimeter as "burning by then".
For every overpass this gives the cumulative area seen burning, how far from the origin and in
which direction; for every cell, the first time it was seen burning.

Detections are an UPPER BOUND on arrival time (the fire got there before the satellite passed:
2-4 passes a day, smoke and clouds hide some fire), and the footprint overstates the area of a
single detection; read the cumulative area as a shape-and-timing record, not an exact area.
The reported acreage milestones (CAL FIRE / news, cited in the output) complement it.

Writes data/calibration/truth/progression.json. Usage (from the repo root):
  python src/calibration/eaton_truth.py
"""
import base64
import json
import math
import pathlib

import geopandas as gpd
import numpy as np
import pandas as pd
from rasterio.features import rasterize
from rasterio.transform import from_origin

DATA = pathlib.Path("data/demo/eaton.js")
TRUTH = pathlib.Path("data/calibration/truth")
IGNITION = pd.Timestamp("2025-01-07 18:18")      # PST, NIFC WFIGS discovery time
MODEL_T0 = pd.Timestamp("2025-01-07 18:00")      # the model starts at the top of the hour
ORIGIN = (34.19163, -118.10544)
# Reported size at known times (local time, acres), for the area curve.
MILESTONES = [
    ("2025-01-08 07:13", 2227, "news timeline citing CAL FIRE (0 % containment)"),
    ("2025-01-08 10:36", 10600, "news timeline citing CAL FIRE"),
    ("2025-01-09 18:00", 13600, "'By Jan. 9th 13,600 acres burned' (spread map supplied by the user)"),
    ("2025-01-10 20:00", 14117, "CAL FIRE: size reached the evening of 10 Jan, then unchanged"),
]
R_EARTH = 6378137.0


def merc(lat, lon):
    return (np.radians(lon) * R_EARTH,
            np.log(np.tan(np.pi / 4 + np.radians(lat) / 2)) * R_EARTH)


def main():
    text = DATA.read_text(encoding="utf-8")
    D = json.loads(text[text.index("{"):text.rindex("}") + 1])
    nx, ny = D["grid"]["nx"], D["grid"]["ny"]
    W, S, E, N = D["grid"]["bounds"]
    x0, y1 = merc(N, W)[0], merc(N, W)[1]
    x1, y0 = merc(S, E)[0], merc(S, E)[1]
    cell = (x1 - x0) / nx
    tr = from_origin(x0, y1, cell, cell)
    k = math.cos(math.radians((S + N) / 2))                 # ground m per Mercator m
    mask = np.frombuffer(base64.b64decode(D["truth"]["mask"]), dtype=np.uint8).reshape(ny, nx)
    cell_ha = D["grid"]["cell_m"] ** 2 / 1e4

    det = []
    for sensor in ("viirs-snpp", "modis"):
        f = pd.read_csv(TRUTH / f"firms_{sensor}_eaton_2025-01-07_11.csv")
        f["t"] = (pd.to_datetime(f.acq_date + " " + f.acq_time.astype(str).str.zfill(4))
                  - pd.Timedelta(hours=8))                  # UTC -> PST
        f["sensor"] = sensor
        det.append(f[["latitude", "longitude", "scan", "track", "t", "sensor", "type"]])
    det = pd.concat(det)
    det = det[(det.t >= IGNITION) & (det.type == 0)]         # type 0: presumed vegetation fire
    det = det.sort_values("t")

    first = np.full((ny, nx), np.inf)                        # minutes after MODEL_T0
    passes = []
    ox, oy = merc(*ORIGIN)
    for (t, sensor), g in det.groupby(["t", "sensor"], sort=True):
        x, y = merc(g.latitude.values, g.longitude.values)
        hx, hy = g.scan.values * 500 / k, g.track.values * 500 / k  # half footprint, Mercator m
        shapes = [({"type": "Polygon", "coordinates": [[(a - p, b - q), (a + p, b - q), (a + p, b + q),
                                                       (a - p, b + q), (a - p, b - q)]]}, 1)
                  for a, b, p, q in zip(x, y, hx, hy)]
        hit = np.zeros((ny, nx), dtype=np.uint8)
        rasterize(shapes, out=hit, transform=tr, all_touched=False)
        hit &= mask
        tm = (t - MODEL_T0).total_seconds() / 60
        first = np.where((hit == 1) & (tm < first), tm, first)
        dist = np.hypot(x - ox, y - oy) * k / 1000
        ang = (np.degrees(np.arctan2(x - ox, y - oy)) % 360)
        cum = int(np.isfinite(first).sum())
        passes.append({"time": t.strftime("%d %b %H:%M"), "t_min": round(tm), "sensor": sensor,
                       "detections": int(len(g)), "cells_seen_so_far": cum,
                       "ha_seen_so_far": round(cum * cell_ha), "max_km_from_origin": round(float(dist.max()), 1),
                       "median_bearing_deg": round(float(np.median(ang)))})

    seen = np.isfinite(first)
    out = {
        "note": "FIRMS first-detection time per grid cell inside the final perimeter (upper bound on arrival).",
        "model_t0": str(MODEL_T0), "ignition": str(IGNITION),
        "milestones": [{"time": t, "t_min": round((pd.Timestamp(t) - MODEL_T0).total_seconds() / 60),
                        "acres": a, "ha": round(a * 0.404686), "source": s} for t, a, s in MILESTONES],
        "passes": passes,
        "first_seen": {"cells": np.flatnonzero(seen).tolist(),
                       "t_min": np.round(first[seen]).astype(int).tolist()},
        "perimeter_cells": int(mask.sum()), "cells_never_seen": int(mask.sum() - seen.sum()),
    }
    path = TRUTH / "progression.json"
    path.write_text(json.dumps(out), encoding="utf-8")
    print(pd.DataFrame(passes).to_string(index=False))
    print(f"perimeter {mask.sum()} cells; seen burning {seen.sum()}; never seen {out['cells_never_seen']}")
    print("wrote", path)


if __name__ == "__main__":
    main()
