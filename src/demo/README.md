# City-Scale Fire Simulator: demo

A browser demo that starts a wildfire in the Sierra Oeste west of Madrid (Navas del Rey and eight
neighbouring villages) and shows, over 12 hours to 5 days, what happens to **homes**, **routes** and
**people**, with and without a city-level plan, in today's climate and in 2050.

It is a simplified model on open data with provisional assumptions. It shows how a city could
prepare; it does not predict a real fire.

- **Open**: `src/demo/index.html` in a browser. It needs internet for the map tiles and Leaflet.
- **Rebuild the data**: from the repo root, `.\venv\Scripts\python.exe -W ignore src\demo\build_demo_data.py`.
  Every input has a default; see `--help`.

## Structure

```
 OSM extract (.osm.pbf, .shp) ──┐
 Catastro buildings (GML) ──────┤                         ┌─ sim.js : fire, roads, evacuation,
 Copernicus DEM (GeoTIFF) ──────┼─ build_demo_data.py ──► │           fire crews, outcomes
 EnergyPlus weather (.epw) ─────┘   data/demo/            └─ app.js : map, controls, panels,
                                    demo_data.js                       timeline, summary
```

| File | What it does |
|---|---|
| `src/osm_quicklook.py` | Cuts roads, vegetation, services and power lines for the study area out of the Geofabrik extract. Writes `area.gpkg` and a quick-look map. |
| `src/catastro_buildings.py` | Downloads Catastro INSPIRE buildings for every municipality in the area. Writes `buildings.gpkg` with storeys, dwellings, use and year built. |
| `src/demo/build_demo_data.py` | Merges everything onto one 100 m grid and one road graph. Writes `data/demo/demo_data.js`. Runs once, offline. |
| `src/demo/sim.js` | The model. Plain JavaScript, no libraries; runs in the browser in about 40 ms for both plans. |
| `src/demo/app.js`, `index.html`, `style.css` | The dashboard. |

The dashboard has four parts:

- **Left**: four steps: weather (climate, day and hour), ignition (point or drawn line), plan measures, and model settings (Default or Advanced).
- **Map**: four views (fire simulation, fire arrival time, flammability, building vulnerability), plan off or plan on.
- **Right**: Homes, Routes and People, plan off against plan on, at the timeline's time.
- **Bottom**: a timeline, the simulated duration (12 hours to 5 days, in 12-hour steps), playback speed and an outcome summary.

## Method

Every run simulates the same fire twice: once with all plan measures off, once with the measures
ticked. Each run takes four steps.

### 1. Fire spread

The study area is a grid of 280 × 223 cells of 100 m. Each cell holds a fuel class and an elevation.

The fire spreads from cell to cell (8 neighbours), always along the fastest path: a shortest-path
(Dijkstra) search gives each cell the minute the fire reaches it. The time to cross from one cell to
the next is the distance divided by the spread rate:

```
rate = R0(fuel) × wind factor × slope factor × dryness × spread multiplier × belt factor

wind factor  = exp(0.17 × U × cos θ)        U wind speed (m/s), θ angle between step and wind
slope factor = min(6, exp(3.533 × tan φ))   uphill
             = max(0.4, exp(1.5 × tan φ))   downhill
dryness      = clamp(1 + (30 − RH)/40 + (T − 30)/20, 0.4, 2.5)   T in °C, RH in %
```

The wind and slope factors follow the shape of the Rothermel / Anderson fire-spread relations;
the coefficients are not calibrated. A cell counts as burning for 30 minutes after the fire
arrives.

### 2. Roads and evacuation

- **Road network**: driveable OSM roads, split at junctions: 4,519 junctions, 5,762 segments, 602 km.
- **Travel time**: segment length divided by a speed set by road type, e.g. 30 km/h residential, 70 km/h primary.
- **Road closure**: a segment closes when the fire reaches any cell it passes through (start, middle or end).
- **Exits**: 9 major roads that leave the study area.
- **Latest safe departure**: computed for every junction, working backwards from the exits. It is the latest time residents there can leave and still reach an exit before any road on the way closes.
- **Residents** of a building:
  - are ordered to leave at `max(order time, time the fire comes within 500 m − warning lead time)`;
  - leave after `preparation time + storeys × stair time`;
  - are **evacuated in time** if they leave before the latest safe departure at their junction and before the fire reaches their building. Otherwise they are **not evacuated in time**, and **exposed** if the fire also comes within 100 m of them.

### 3. Fire crews

- Crews leave the 3 fire stations after a dispatch delay and drive over roads that are still open.
- A building can be defended if a crew reaches it at least 15 minutes before the fire.
- Each station can defend a limited number of buildings, given out in the order the fire reaches them.

### 4. Building outcome

- **Vulnerability index** per building, between 0 and 1:
  - `era × (0.5 + 0.6 × exposure)`.
  - Era: 1.0 if built before 1980, 0.8 for 1980–2006, 0.6 from 2007, 0.9 if unknown.
  - Exposure: the mean flammability of the 3 × 3 cells (300 × 300 m) around the building.
- **Outcome**: a building the fire reaches is **lost** if its vulnerability is at least 0.55, otherwise **damaged**.
  - A building with vulnerability ≥ 0.70 is **damaged** even when the fire only passes within 100 m.
  - A defended building is **saved**, or only damaged if it is highly vulnerable.
- **Threatened**: the fire is within about 500 m.

### Plan measures (provisional, Linear TEN-7)

| Measure | Plan off | Plan on |
|---|---|---|
| Fuel-reduction belt, 200 m around villages | none | spread × 0.35 in the belt; vulnerability × 0.85 for buildings in the villages it surrounds |
| Early warning and pre-planned evacuation zones | order 60 min after ignition or 90 min before the fire is near; 15 min to get ready | order 20 min after ignition or 150 min before; 10 min to get ready |
| Extra firefighting units on high-risk days | dispatched after 25 min; 60 buildings per station | dispatched after 10 min; 120 buildings per station |

The belt lies only around compact built-up areas (built-up cells with at least 5 built-up cells
in their 3 × 3 block), not around every farm building.

### Climate

- **Weather**: any hour of the Madrid-Cuatro Vientos typical year (8,760 hours). The default is its hottest hour: 13 July, 14:00–15:00, 40 °C, 16 % humidity, wind 8.2 m/s from the WSW. A button jumps to the worst fire-weather hour: 14 July, 17:00–18:00, 39 °C, 11 %, 9.8 m/s.
- **2050**: shifts the chosen hour by +2 °C, −3 % humidity and +5 % wind (provisional, Linear TEN-6).
- **Fixed for the run**: the weather stays the same for the whole run, also over several days: no day and night.

### Outputs

Every output is reported for plan off and plan on, at any minute, and at the end of the chosen duration:

- **Homes**: buildings lost, damaged and saved by fire crews.
- **Routes**: kilometres of road closed by fire, and exit roads still open.
- **People**: residents ordered to leave, evacuated in time, not evacuated in time, and exposed.
- **Fire**: area burned.

### Display

The fire is drawn from the 100 m arrival times, interpolated onto a grid four times finer and
coloured by time since arrival: a bright front, then burning, embers and burned-out grey. This
smooths the picture only; the model stays at 100 m.

## Example results

Example ignition: radius 300 m in mixed forest, 5 km SSW of Navas del Rey. Today's climate,
default settings, after 12 hours:

| Weather hour | Plan | Area burned | Homes lost or damaged | Road closed | Residents not evacuated in time |
|---|---|---|---|---|---|
| Hottest (13 Jul) | off | 3,077 ha | 303 | 46.2 km | 0 |
| | on | 2,642 ha | 55 | 24.3 km | 0 |
| Worst fire weather (14 Jul) | off | 5,952 ha | 1,948 | 91.9 km | 10 |
| | on | 4,891 ha | 1,056 | 70.5 km | 8 |

Longer runs on the hottest hour, plan off: 19,772 ha and 5,181 homes after 1 day; 46,268 ha and
10,555 homes after 5 days, when only 2 of the 9 exit roads are still open.

In 2050 every one of these is worse: on the worst hour, 9,533 ha and 3,500 homes with the plan
off. For scale, the real Navas del Rey fire of 2026 burned about 19,939 ha (EFFIS) over several days.

## Data used

| Data | Source | What we took | Used for |
|---|---|---|---|
| OpenStreetMap, Madrid region, 8 Dec 2026 | Geofabrik extract (`.osm.pbf` and shapefiles), © OpenStreetMap contributors, ODbL | Driveable roads with type and speed class; vegetation (`natural=heath/scrub/wood`, `landuse=forest`, `leaf_type`); water; fire stations, police, ambulance posts, health centre; town and village names | Fuel grid, road graph, fire stations, map labels |
| Catastro INSPIRE Buildings | Dirección General del Catastro, per-municipality download (17 municipalities fetched, 16 in the area) | 16,977 buildings: footprint centroid, storeys above ground (max over building parts), dwellings, current use, year built | Building outcome, residents (dwellings × 2.5 = 49,025 estimated), stair time, vulnerability |
| Copernicus DEM GLO-30 | © DLR / Airbus, under COPERNICUS by the EU and ESA; tile N40 W005 | Elevation, averaged to 100 m (446–1,228 m) | Slope factor |
| EnergyPlus weather file | Madrid-Cuatro Vientos TMYx 2011–2025, climate.onebuilding.org | Hourly temperature, humidity, wind speed and direction for a whole typical year | Dryness and wind for the chosen hour |
| NIPV Brandstofmodellengids (2023) | Netherlands Institute for Public Safety | The order of fuel types by spread rate and flammability | Ranking of the fuel classes (values set by us) |
| Background map | Esri World Light Gray Canvas | Map tiles | Display only |

Fuel classes on the grid (cells of 1 ha):

| Class | Base rate R0 | Flammability | Cells |
|---|---|---|---|
| Open land, grass, pasture (also every unmapped cell) | 2.5 m/min | 0.7 | 33,104 |
| Coniferous forest | 1.0 | 0.8 | 9,591 |
| Mixed forest | 0.75 | 0.6 | 8,384 |
| Deciduous forest | 0.4 | 0.4 | 3,600 |
| Built-up (a cell with a building centroid) | 0.3 | 0.2 | 3,351 |
| Forest, type unknown | 0.75 | 0.6 | 2,306 |
| Shrubland (matorral) | 2.0 | 0.9 | 1,322 |
| Water | does not burn | 0 | 782 |

The model has a Heath class (2.0 m/min, 0.9), but no heath is mapped in this area.

### Taken but not used in the model

- **OSM power lines and substations**: extracted; not in the model, so there is no electricity grid outage.
- **Police, ambulance posts and the health centre**: on the map, but play no role in the model. Only fire stations do.
- **Catastro**: floor area, number of units, condition and storeys below ground.
- **OSM `maxspeed` and `oneway`**: speeds come from road type, and every road is driven both ways.
- **Getafe weather file**: Cuatro Vientos is closer to the study area.
- **Noord-Brabant OSM extract**: from before the switch to Spain.
- **3DCityDB / QGIS workshop guide**: the demo needs storeys, not 3D geometry.
- **EFFIS burnt-area perimeter**: used only to compare the scale of the real fire; it is not in the repo.

## Assumptions

Values marked *Advanced* can be changed in the dashboard's Advanced settings.

| Assumption | Value | Status |
|---|---|---|
| Spread rates and flammability per fuel class | see table above | provisional; ordered after NIPV, not calibrated |
| Unmapped land | open grass / pasture | provisional |
| Spread rate multiplier | 1.0 | *Advanced* |
| Wind effect / slope effect coefficients | 0.17 / 3.533 | *Advanced*; not calibrated |
| Dryness from temperature and humidity | formula above | provisional |
| Weather constant over the whole run | — | simplification; weakest for multi-day runs |
| Simulated duration | 12 h, up to 5 days in 12-hour steps | dashboard setting |
| 2050 change | +2 °C, −3 % RH, +5 % wind | provisional, TEN-6 |
| Persons per dwelling | 2.5 | *Advanced*; check against INE |
| Storey height | 3 m | display only |
| Stair time | 1 min per storey | *Advanced* |
| Threatened distance | ~500 m | provisional |
| Loss threshold / near-miss threshold | vulnerability 0.55 / 0.70 | loss threshold *Advanced* |
| Vulnerability formula and era steps | above | provisional |
| Road speeds | by road type | provisional |
| Fire crews must arrive before the fire | 15 min | provisional |
| Plan measure values | table above | provisional, TEN-7; belt factor *Advanced* |

## Left out

| Not modelled | Effect on results |
|---|---|
| Ember spotting, crown fire, fire jumping roads and rivers by embers | Fire spreads slower and more regularly than a real Mediterranean wildfire |
| Weather changing during the run (wind shifts, day and night) | No sudden run when the wind turns; fire spreads as fast at night as by day, which overstates multi-day runs |
| Fire crews attacking the fire front | Crews protect buildings only; the fire size does not change with crews |
| Traffic congestion, pedestrians, people without a car | Evacuation is optimistic |
| Individual behaviour (agent-based model): late leavers, people going back, tourists, seasonal occupancy | Every resident follows the order |
| Electricity grid, water supply, communication | No outage effects |
| Police, ambulances, hospitals | Not used beyond the map |
| Fire spreading from building to building, building fires, smoke | Outcome is per building, from vulnerability only |
| Calibration against a real fire, and any uncertainty range | Numbers compare plans; they are not forecasts |
| A study area larger than 28 × 22 km | The fire stops at the edge of the area; on the hottest hour it covers about a third of it in 24 hours and three quarters in 5 days |
| Evacuation orders triggered by the escape route | Orders come when the fire is within 500 m of the building. In runs of 2 days or more, the fuel belt delays that signal while the fire still cuts roads outside the belt, so plan on leaves *more* residents behind than plan off (5 days: 3,028 vs 2,518) |

## Open decisions

- **Case-study city (Linear TEN-5)**: Athens is proposed; this demo uses Madrid / Navas del Rey.
- **Dutch data**: the mission in `docs/index.md` asks for Dutch open data; this demo uses Spanish data. Settle both with the team.
- **2050 scenario (TEN-6)** and **plan measures (TEN-7)**: the values here are placeholders.
