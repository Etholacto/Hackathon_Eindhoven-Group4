"""Day-by-day maps of the Eaton Fire: real (NASA FIRMS first detection) next to model runs.

Each panel colours grid cells by the day the fire reached them (real: first seen burning by the
satellite; model: arrival time), with the real perimeter outlined, like the published
"Spread of the Eaton Fire, January 7th-10th" map. Also prints the burned area by direction from
the origin (8 sectors) for each, which shows where the model goes wrong.

Reads data/calibration/truth/progression.json and data/calibration/results/arrival_<run>.f32
(written by eaton_calibrate.js). Writes data/calibration/results/daymaps.png.
Usage (repo root): python src/calibration/eaton_daymaps.py [run ...]   (default: baseline best)
"""
import base64
import json
import math
import pathlib
import sys

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.colors import ListedColormap

RES = pathlib.Path("data/calibration/results")
# day bands, minutes after the model start (7 Jan 18:00 PST)
BANDS = [(0, 6 * 60, "7 Jan evening"), (6 * 60, 30 * 60, "8 Jan"), (30 * 60, 54 * 60, "9 Jan"),
         (54 * 60, 96 * 60, "10-11 Jan")]
# one-hue sequential ramp, early = dark (as the arrival view of the dashboard)
COLOURS = ["#7d2e0b", "#d4561c", "#f8a070", "#fbcfb0"]
SECTORS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]


def main():
    runs = sys.argv[1:] or ["baseline", "best"]
    text = pathlib.Path("data/demo/eaton.js").read_text(encoding="utf-8")
    D = json.loads(text[text.index("{"):text.rindex("}") + 1])
    nx, ny = D["grid"]["nx"], D["grid"]["ny"]
    mask = np.frombuffer(base64.b64decode(D["truth"]["mask"]), dtype=np.uint8).reshape(ny, nx)
    tr = json.loads(pathlib.Path("data/calibration/truth/progression.json").read_text())
    real = np.full(nx * ny, np.inf)
    real[tr["first_seen"]["cells"]] = tr["first_seen"]["t_min"]
    grids = {"Real (satellite first detection)": real.reshape(ny, nx)}
    for r in runs:
        grids[f"Model: {r}"] = np.fromfile(RES / f"arrival_{r}.f32", dtype=np.float32).reshape(ny, nx)

    # origin cell and sector of every cell
    W, S, E, N = D["grid"]["bounds"]
    merc_y = lambda la: math.log(math.tan(math.pi / 4 + math.radians(la) / 2))
    oc = (D["example"]["lon"] - W) / (E - W) * nx
    orow = (merc_y(N) - merc_y(D["example"]["lat"])) / (merc_y(N) - merc_y(S)) * ny
    rr, cc = np.mgrid[0:ny, 0:nx]
    bearing = np.degrees(np.arctan2(cc + 0.5 - oc, -(rr + 0.5 - orow))) % 360
    sector = ((bearing + 22.5) // 45).astype(int) % 8

    fig, axes = plt.subplots(1, len(grids), figsize=(6 * len(grids), 5.2), constrained_layout=True)
    cmap = ListedColormap(COLOURS)
    for ax, (title, g) in zip(np.atleast_1d(axes), grids.items()):
        band = np.full(g.shape, np.nan)
        for i, (a, b, _) in enumerate(BANDS):
            band[(g >= a) & (g < b)] = i
        ax.imshow(np.ma.masked_invalid(band), cmap=cmap, vmin=-0.5, vmax=len(BANDS) - 0.5,
                  interpolation="nearest")
        ax.contour(mask, levels=[0.5], colors="#191919", linewidths=1.0)
        ax.plot(oc - 0.5, orow - 0.5, marker="*", color="#191919", markersize=10)
        ax.set_title(title, fontsize=11)
        ax.set_xticks([]); ax.set_yticks([])
        print(f"\n{title}: burned ha by day (cumulative) " +
              ", ".join(f"{lab} {int((g < b).sum())}" for _, b, lab in BANDS))
        by72 = g < 72 * 60
        print("  ha by sector at T+72 h: " + "  ".join(f"{s} {int((by72 & (sector == k)).sum())}"
                                                     for k, s in enumerate(SECTORS)))
        print("  of which inside the real perimeter: " + "  ".join(
            f"{s} {int((by72 & (sector == k) & (mask == 1)).sum())}" for k, s in enumerate(SECTORS)))
    handles = [plt.Rectangle((0, 0), 1, 1, color=c) for c in COLOURS]
    fig.legend(handles, [b[2] for b in BANDS], loc="lower center", ncol=4, frameon=False,
               bbox_to_anchor=(0.5, -0.06))
    fig.suptitle("Eaton Fire, day by day: where the fire was by each day (black line: final real perimeter, star: origin)",
                 fontsize=12)
    out = RES / "daymaps.png"
    fig.savefig(out, dpi=110, bbox_inches="tight")
    print("\nwrote", out)


if __name__ == "__main__":
    main()
