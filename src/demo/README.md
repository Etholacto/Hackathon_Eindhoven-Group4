# City-Scale Fire Simulator: demo

A browser demo that starts a wildfire in the Sierra Oeste west of Madrid (Navas del Rey and eight
neighbouring villages) and shows, over 12 hours to 5 days, what happens to **homes**, **routes** and
**people**, with and without a city-level plan, in today's climate and in 2050.

It is a simplified model on open data with provisional assumptions. The fire is **uncontrolled**:
nobody fights the fire front, and people can only leave. It shows how a city could prepare; it
does not predict a real fire.

- **Open**: `src/demo/index.html` in a browser. Leaflet ships in `vendor/leaflet`, so the page runs
  offline; only the background imagery needs internet.
- **Places**: the Place menu at the top of the settings menu switches study area
  (`index.html?place=eaton`). The list is `data/demo/places.js`; each place's data file is built by
  `build_demo_data.py --place <id>`.
- **Rebuild the data**: from the repo root, `.\venv\Scripts\python.exe -W ignore src\demo\build_demo_data.py --place madrid`
  (or `--place eaton`). Every input has a per-place preset; see `--help`.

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
| `src/osm_extract.py` | Cuts a box out of a large `.osm.pbf` (SoCal, 674 MB) into a small complete one, once (12 min for SoCal). |
| `src/osm_buildings.py` | Buildings from OSM in the same table as Catastro's, for places without a cadastre extract. Reads buildings mapped as destroyed back in. |
| `src/catastro_buildings.py` | Downloads Catastro INSPIRE buildings for every municipality in the area. Writes `buildings.gpkg` with storeys, dwellings, use and year built. |
| `src/demo/build_demo_data.py` | Merges everything onto one 100 m grid and one road graph. Writes `data/demo/demo_data.js`, and beside it `demo_data_footprints.js` with the building outlines the map draws (`--footprints-only` writes just that). Runs once, offline. |
| `src/demo/sim.js` | The model. Plain JavaScript, no libraries; runs in the browser in about 40 ms for both plans. |
| `src/demo/app.js`, `index.html`, `style.css` | The dashboard. |
| `src/demo/vendor/leaflet/` | Leaflet 1.9.4 (BSD-2), bundled so the page runs offline; the files match Leaflet's published SRI hashes. |
| `src/demo/plan_runs.js` | The example runs behind the tables below: `node src/demo/plan_runs.js madrid` (or `eaton`; add `--model=empirical` for the empirical spread model). |

The dashboard is laid out like an incident-command screen: a dark command bar and panels around a
full-width map. It has five parts:

- **Command bar** (top): the burger button for the settings menu, the flame icon (switches dark and
  light mode; the choice is remembered), and a status strip for the plan the map shows: elapsed
  time, homes lost, homes damaged, road closed, residents not evacuated, exit roads open.
- **Settings menu** (slides out behind the burger button; closes with its button, the close button
  or Escape): Place, then four steps: weather (climate, day and hour, and the Hottest hour, Worst
  fire weather and Real fire shortcuts), ignition (a point with a 1–20 m radius, so the one 100 m
  cell that holds it), the plan measures, and model settings (Default or Advanced).
- **Map**: a toolbar to start a fire (Point or Fire line, Load example, Clear); Plan off or Plan on;
  four views (fire simulation, fire arrival time, flammability, building vulnerability) on satellite
  imagery or a light map; a legend and a wind card for the timeline's hour. Buildings are black
  footprints; pointing at one shows its state (lost, damaged, saved), residents and their escape.
  Each plan measure explains itself when pointed at. No graphs show while the fire runs.
- **Timeline** (bottom): play, the time since ignition, the simulated duration (12 hours to 5 days,
  in 12-hour steps), playback speed and the Results switch.
- **Debrief**: when playback ends (time runs out or the fire stops growing in both plans) it
  replaces the map: a headline, graphs of homes lost, homes damaged, road closed and people
  evacuated in time, and the outcome table, for Plan off, Plan on or Both. Replay plays the run
  again with the graphs growing; the Results button switches between map and debrief at any time
  once a fire is set, and the graphs then show the run up to the timeline's moment. At Eaton, with
  Real fire, the debrief also compares the run with the real fire.

Colour has one meaning each: red for danger, amber for threat, green for safe; controls are
neutral. All text pairs meet WCAG AA contrast in both modes, controls show a focus ring, and motion
stops under `prefers-reduced-motion`.

## Method

Every run simulates the same fire twice: once with all plan measures off, once with the measures
ticked. Each run takes four steps.

### 1. Fire spread

The study area is a grid of 280 × 223 cells of 100 m (28 × 22 km, 62,440 ha). Each cell holds a
fuel class and an elevation. The fire stops at the edge of this area, so every burned-area figure
counts only what burns inside it.

The fire spreads from cell to cell (8 neighbours), always along the fastest path: a shortest-path
(Dijkstra) search gives each cell the minute the fire reaches it. The time to cross from one cell to
the next is the distance divided by the spread rate. Wind speed, wind direction, temperature and
humidity change every hour (see Climate); a step that takes longer than the rest of the hour
continues at the next hour's rate. A cell counts as burning for 30 minutes after the fire arrives.

**In vegetation: Rothermel (1972)** (default since 10 Dec 2026). The rate is the paper's eq. 52,
for a fuel bed of several particle sizes (its eqs. 53–84, weighted by surface area):

```
R = I_R ξ (1 + φw + φs) / (ρb ε Q_ig)                  ft/min, converted to m/min

I_R  = Γ' Σ_i w_n,i h η_M,i η_s                        reaction intensity, Btu/ft²/min
Γ'   = Γ'max (β/β_op)^A exp(A (1 − β/β_op))            Γ'max = σ^1.5 / (495 + 0.0594 σ^1.5)
β_op = 3.348 σ^−0.8189                                 A = 1 / (4.774 σ^0.1 − 7.27)
η_M  = 1 − 2.59 r + 5.11 r² − 3.52 r³,  r = M_f / M_x  moisture damping
η_s  = 0.174 S_e^−0.19                                 mineral damping
ξ    = exp((0.792 + 0.681 σ^0.5)(β + 0.1)) / (192 + 0.2595 σ)
ρb ε Q_ig = ρb Σ_i f_i Σ_j f_ij exp(−138/σ_ij) (250 + 1116 M_ij)   heat to ignite the fuel ahead
φw   = C U^B (β/β_op)^−E,  C = 7.47 exp(−0.133 σ^0.55), B = 0.02526 σ^0.54, E = 0.715 exp(−3.59e−4 σ)
φs   = 5.275 β^−0.3 tan²φ
wind limit: U ≤ 0.9 I_R (eq. 87); live M_x from eq. 88, at least 0.30
```

| Fuel class | Rothermel (1972) Table 1 model | Loads, lb/ft²: dead fine / 10-h / 100-h / live | σ dead fine (1/ft) | Depth (ft) |
|---|---|---|---|---|
| Shrubland (matorral) | Chaparral | 0.230 / 0.184 / 0.092 / 0.230 | 2000 | 6.0 |
| Heath | Brush (not chaparral) | 0.046 / 0.023 / – / 0.092 | 2000 | 2.0 |
| Coniferous forest | Timber (litter and understory) | 0.138 / 0.092 / 0.230 / 0.092 | 2000 | 1.0 |
| Mixed forest, forest of unknown type | Timber (grass and understory) | 0.092 / 0.046 / 0.023 / 0.023 | 3000 | 1.5 |
| Deciduous forest | Hardwood (litter) | 0.134 / 0.019 / 0.007 / – | 2500 | 0.2 |

For every model: 10-h fuels σ 109, 100-h σ 30, live σ 1500; mineral content 0.0555 (effective
0.010); heat content 8,000 Btu/lb; particle density 32 lb/ft³; dead moisture of extinction 0.30.

- **Dead fuel moisture** follows the hour's temperature and humidity: the equilibrium moisture of
  the US National Fire Danger Rating System (Simard 1968), which 1-hour fuels reach within about an
  hour. 10-h and 100-h fuels are 1 and 2 points wetter. The hottest Madrid hour (40 °C, 16 %) gives
  3 %; a night at 40–50 % humidity 8–10 %.
- **Live fuel moisture**: 90 % (provisional, *Advanced*).
- **Wind**: the weather file's wind 10 m up, ÷ 1.15 to 20 ft above the vegetation, × a wind
  adjustment factor to mid-flame height: 1.83 / ln((20 + 0.36 H) / (0.13 H)) for open fuel beds of
  depth H ft (Albini & Baughman 1979; 0.55 for chaparral), 0.2 under a tree canopy (provisional).
  The wind direction is turned −45° (see the empirical rule).
- **Direction**: along a step at angle θ to the wind, φw uses the wind's component U cos θ (none
  against the wind), and φs the step's uphill slope (none downhill). The paper gives the rate in the
  direction of the wind and slope only; this projection is our choice.
- **No tuning factor**: the rates are the paper's (`rothMult` 1). At Eaton that fits as well as the
  calibrated empirical rule (see Calibration); a sweep from × 0.25 to × 2 finds × 1 best.
- **Check**: short grass at 3 % moisture gives 2.2 m/min without wind and 24.8 m/min in a 5 m/s
  wind, matched by a separate hand calculation.

**In built-up and open or unmapped land: the empirical rule.** Rothermel's model describes surface
fuels, not fire passing from house to house, and unmapped land is often gardens, fields and lots:
treated as tall grass it overshoots both fires (Eaton 14,396 ha by 9 Jan against 5,501; Madrid
44,741 ha after 4 days against 19,939). These cells keep:

```
rate = R0(fuel) × wind factor × slope factor × dryness × spread multiplier (2.5) × belt factor

wind factor  = max(1, exp(0.2 × U × cos θ))  U wind speed (m/s), θ angle between step and the wind,
                                             whose direction is the weather file's turned by −45°
slope factor = min(6, exp(3.533 × tan φ))   uphill
             = max(0.4, exp(1.5 × tan φ))   downhill
dryness      = clamp(1 + (30 − RH)/40 + (T − 30)/20, 0.4, 2.5)   T in °C, RH in %
```

The multiplier, the wind terms and the base rates of built-up and open/unmapped land are
calibrated on the Eaton Fire (see Calibration place); the rest is set by judgement. The wind and
slope factors follow the shape of the Rothermel / Anderson relations.

**Empirical model** (*Advanced*): the empirical rule in every cell, with the base rates of the fuel
table. It was the model until 10 Dec 2026, and it reproduces the earlier results exactly.

### 2. Roads and evacuation

- **Road network**: driveable OSM roads, split at junctions: 4,519 junctions, 5,762 segments, 602 km.
- **Travel time**: segment length divided by a speed set by road type, e.g. 30 km/h residential, 70 km/h primary.
- **Road closure**: a segment closes when the fire reaches any cell it passes through (start, middle or end).
- **Exits**: 9 major roads that leave the study area.
- **Latest safe departure**: computed for every junction, working backwards from the exits. It is the latest time residents there can leave and still reach an exit before any road on the way closes.
- **Residents** of a building:
  - are ordered to leave at `max(order time, trigger − warning lead time)`. The trigger is the time the fire comes within 500 m of the home; with pre-planned evacuation zones (plan on) it is that or the time the fire cuts the home's escape route, whichever is first;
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

### 5. Flames and radiant heat

Defensible space and protected roads need to know how hot the fire is next to a building or a
road. The spread model gives the speed of the front in every cell; three standard relations turn
it into heat:

```
fireline intensity  I = h × w × R              (Byram 1959), kW/m
flame length        L = 0.0775 × I^0.46        (Byram 1959), m
radiant heat        q = E × L / √(4d² + L²)    kW/m², on a wall d m from the flames
```

- **h** = 18,600 kJ/kg, the fuel heat content in Rothermel (1972), 8,000 Btu/lb.
- **w** = fuel burned in the flaming front, kg/m², per fuel class: the dead fine, dead medium and
  live fine loads of the closest fuel model in Rothermel (1972), Table 1:

  | Fuel class | Rothermel fuel model | w (kg/m²) |
  |---|---|---|
  | Built-up (gardens, verges) | Grass (short) | 0.17 |
  | Open or unmapped land | Grass (tall) | 0.67 |
  | Shrubland (matorral) | Chaparral | 3.14 |
  | Heath | Brush (not chaparral) | 0.79 |
  | Coniferous forest | Timber (litter and understory) | 1.57 |
  | Mixed forest, forest of unknown type | Timber (grass and understory) | 0.79 |
  | Deciduous forest | Hardwood (litter) | 0.75 |

- **R** = the spread rate of the step that brought the fire into the cell, without its multiplier
  (× 1 in Rothermel's model, × 2.5 in the empirical rule, where it stands in for gusts and embers,
  which move the front without making it burn hotter).
- **E** = 76 kW/m², the flame's emissive power 0.95 × σ × (1090 K)⁴, the flame used by the
  Australian bushfire building standard AS 3959.
- The radiant term is the view factor of a wide vertical flame of height L seen from its
  mid-height; at d = 0 it is flame contact (q = E). Flame length is used as height, which
  overstates the heat a little for wind-tilted flames.
- **Thresholds** (AS 3959 Bushfire Attack Levels): above **12.5 kW/m²** radiant heat can ignite
  timber and break glass; above **40 kW/m²** the flames touch the building (flame zone). A road is
  passable below **10 kW/m²** (provisional).

Example: a shrubland head fire at 20 m/min gives I ≈ 19,000 kW/m, flames of about 7 m, and
26 kW/m² at 10 m; a grass fire at 2 m/min gives flames of about 1.2 m and under 12.5 kW/m² from
4 m.

### Plan measures (provisional, Linear TEN-7)

| Measure | Plan off | Plan on |
|---|---|---|
| Fuel-reduction belt, 200 m around villages | none | spread × 0.35 in the belt; vulnerability × 0.85 for buildings in the villages it surrounds |
| Early warning and pre-planned evacuation zones | order 60 min after ignition or 90 min before the fire comes near the home; 15 min to get ready | order 20 min after ignition or 150 min before the fire comes near the home **or cuts its escape route**; 10 min to get ready |
| Extra firefighting units on high-risk days | dispatched after 25 min; 60 buildings per station | dispatched after 10 min; 120 buildings per station |
| Defensible space, cleared radius 1–20 m (default 10 m) | vegetation up to the walls | a building facing a vegetation fire takes the radiant heat from flames that far away: below 12.5 kW/m² only embers reach it (damaged if vulnerability ≥ 0.70, else untouched); 12.5–40 kW/m² it is lost only if vulnerability ≥ 0.70, else damaged; above 40 kW/m² as plan off |
| Protected escape roads | a road closes when the fire reaches it | on main roads (motorway, trunk, primary) verges are cleared 25 m on both sides: the road stays open through burning vegetation whose flames radiate less than 10 kW/m² across the verge; through built-up cells it closes as before |
| Refuges | residents can only leave by an exit road | public-service buildings in a compact built-up area with no vegetation within 200 m are refuges; residents who reach one before the fire does are safe, as at an exit road |

The belt lies only around compact built-up areas (built-up cells with at least 5 built-up cells
in their 3 × 3 block), not around every farm building.

The three new measures are off by default in the dashboard, so its default plan on is the same
three measures as before. Their rules:

- **Defensible space** acts only where a building faces a vegetation fire: the building's own cell
  is vegetation, or the fire came into its cell from a vegetation cell. Where the fire came from
  house to house, clearing the vegetation does not change the outcome; the burning neighbours are
  the threat there.
- **Protected escape roads**: the verges do not slow the fire in the model; they only keep the
  road passable.
- **Refuges** are picked from the map alone, before any fire: 38 buildings at 33 junctions in the
  Sierra Oeste, 270 at 167 junctions at Eaton. No capacity limit.
- **Not modelled** from the TEN-7 list: hydrant coverage (firefighting at the front is left out)
  and earlier detection on its own (part of early warning, whose first order comes at 20 instead
  of 60 min).

### Climate

- **Weather**: the Madrid-Cuatro Vientos typical year (8,760 hours). The run starts at the chosen hour and the weather then follows the file **hour by hour**, so nights slow the fire and the wind can turn.
  - The default start is the file's hottest hour: 13 July, 14:00–15:00, 40 °C, 16 % humidity, wind 8.2 m/s from the WSW.
  - A button jumps to the worst fire-weather hour: 14 July, 17:00–18:00, 39 °C, 11 %, 9.8 m/s.
- **Held fixed**: Advanced settings can hold the weather at slider values for the whole run instead.
- **2050**: shifts every hour by +2 °C, −3 % humidity and +5 % wind (provisional, Linear TEN-6).
- **A typical year, not the real one**: TMYx builds one typical year from 2011–2025, so it is not the weather of July 2026.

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

The background is Esri World Imagery (sub-metre satellite imagery, native to zoom 19), muted a
little so the fire stays in front, or Esri's light-grey map; the choice is remembered. Outside the
study area the map is dimmed. Buildings are drawn as their footprints (Catastro or OSM outlines,
simplified to 0.5 m), in black; a building smaller than a pixel is one pixel. They are drawn once
per view, not every frame, and roads in four strokes, so a run plays at about 14 ms a frame even
with Eaton's 128,516 buildings.

## Example results

Example ignition: a point (radius 20 m, so one 100 m cell) in mixed forest, 5 km SSW of Navas del
Rey. Today's climate, default settings (Rothermel), starting at the hottest hour (13 July 14:00),
hourly weather, plan on = belt, early warning and extra units. Each cell is plan off / plan on
(`node src/demo/plan_runs.js madrid`):

| Duration | Area burned (ha) | Homes lost or damaged | Residents not evacuated in time |
|---|---|---|---|
| 12 hours | 1,359 / 1,306 | 49 / 20 | 0 / 0 |
| 1 day | 2,978 / 2,855 | 252 / 70 | 0 / 0 |
| 2 days | 6,854 / 6,614 | 1,635 / 1,168 | 0 / 0 |
| 3 days | 10,653 / 10,255 | 2,449 / 1,965 | 5 / 0 |
| 5 days | 19,903 / 18,901 | 6,938 / 5,454 | 1,988 / 0 |

With the empirical model (`--model=empirical`, the default until 10 Dec 2026) the same fire is
two to three times larger: 3,161 / 2,986 ha after 12 hours, 34,323 / 33,320 after 3 days and
51,720 / 51,117 after 5 days; homes lost or damaged after 3 days 6,988 / 6,184. Before that, the
example started from a 300 m circle (`plan_runs.js madrid 300 --model=empirical`: 3,760 / 3,566 ha
after 12 hours).

### The measures interact

Everyone left behind is cut off by a closed road before they leave, never caught at home. Each
measure alone, 3 days from the hottest hour:

| Measure | Homes lost or damaged | of which lost | Residents not evacuated in time | Road closed (km) | Exits open (of 9) |
|---|---|---|---|---|---|
| None | 2,449 | 1,196 | 5 | 117 | 9 |
| Fuel belt | 2,077 | 419 | 5 | 102 | 9 |
| Early warning | 2,449 | 1,196 | 0 | 117 | 9 |
| Extra units | 2,383 | 1,082 | 5 | 117 | 9 |
| Defensible space, 10 m | 2,007 | 767 | 5 | 117 | 9 |
| Protected escape roads | 2,449 | 1,196 | 0 | 93 | 9 |
| Refuges | 2,449 | 1,196 | 5 | 117 | 9 |
| Belt + warning + units (default plan on) | 1,965 | 351 | 0 | 102 | 9 |
| All six | 1,688 | 188 | 0 | 79 | 9 |

The belt saves the most homes (lost 1,196 → 419). Early warning or protected roads alone each get
the last 5 residents out; refuges do not reach them. Extra units keep 114 buildings from being
lost, but get no one out. Defensible space saves homes at the village edge. All six together cut the buildings
lost by 84 %.

With the empirical model's faster fire (34,323 ha after 3 days, 339 km of road closed) the belt
alone made it **worse** for people (1,310 → 2,210 not evacuated): it slowed the fire near the
villages, which delayed the "fire near the home" signal, while the fire still cut the roads outside
the belt. Pre-planned zones, which follow the escape route, remove that effect in both models.

Defensible space alone, 3 days, by cleared radius (homes lost or damaged / lost):

| 0 m (plan off) | 1 m | 2 m | 5 m | 10 m | 15 m | 20 m |
|---|---|---|---|---|---|---|
| 2,449 / 1,196 | 2,429 / 1,043 | 2,205 / 893 | 2,066 / 804 | 2,007 / 767 | 2,005 / 767 | 2,005 / 767 |

Most of the gain comes in the first 5 m. Beyond that, the buildings still lost are those where
the fire came from house to house, or that face shrubland flames of 7 m or more, which still
radiate over 12.5 kW/m² at 20 m. At Eaton the measure changes little (lost 20,445 → 19,587 at
10 m after 4 days): there the fire reached most homes from house to house.

### Hourly against fixed weather

Holding the hottest hour for the whole run gives 2,879 ha after 12 hours and 7,129 ha after
1 day. With hourly weather the same fire burns 1,359 ha and 2,978 ha: in the weather file the wind
drops to 0.5–2 m/s and the humidity rises to 40–50 % at night, which wets the dead fuel to
8–10 %. Over the first day the hourly weather drives the fire at less than half the held-peak
speed (empirical model: 9,896 and 28,851 ha held, 3,161 and 6,224 hourly).

### Against the real fire

The real Navas del Rey fire burned **19,939 ha** from 23 to 26 July 2026, 4 days (EFFIS perimeter
id 592438, via [bosques.eu](https://bosques.eu/incendio/navas-del-rey-2026/); the perimeter
includes unburned islands). Starting the model on 23 July at 14:00 from the example point, plan off:

| Model | Area after 4 days | Against the real fire |
|---|---|---|
| Rothermel (default) | **13,331 ha** | 33 % too little |
| Rothermel, open land as tall grass too | 44,741 ha | 124 % too much |
| Empirical, calibrated at Eaton | 31,328 ha | 57 % too much |

Too little is the expected side for a model without ember spotting, while the real fire was
fought and contained, which shrinks it. The empirical values were fitted to a Santa Ana fire whose
gusts and embers its multiplier and wind floor stand in for; a typical-year Madrid weather file has
no such gusts to correct for. The −45° wind turn changes little here (13,100 ha and 29,523 ha
without it). Other reasons the numbers differ:

- the real ignition point is not published; ours is a guess;
- the weather is a typical year, not July 2026;
- the real fire also burned in Villa del Prado, Robledo de Chavela and Fresnedillas de la Oliva, partly outside our study area;
- the real burned land was mostly forest and sclerophyllous scrub (CORINE: broadleaf 24 %, mixed 20 %, sclerophyllous 19 %, conifer 13 %, agricultural 10 %, shrub-forest transition 8 %), while half of our area counts as dry grass for lack of land-cover data;
- the real fire was fought and contained; ours is not.

## Calibration place: Eaton Fire, Los Angeles County

The model's parameters are set by judgement, not fitted. The Eaton Fire (7 January 2025, Altadena) is
the calibration case: a real fire with an official perimeter, a building-by-building damage
inspection and measured weather. Pick it in the place dropdown. **Real fire** sets the start to the
ignition hour (7 Jan 18:00 PST) and the duration to 4 days, and the outcome summary then compares
the run with the real fire.

The real fire: ignition 7 Jan 2025 18:18 PST at 34.1916, −118.1054 (Eaton Canyon), in a Santa Ana
windstorm. It grew to about 14,000 acres by the evening of 10 January and then stopped growing.
Final perimeter **5,671 ha** (14,021 acres); **9,419 structures destroyed**, 1,076 damaged.
Study area −118.22 to −117.96 E, 34.13 to 34.28 N (24 × 17 km): the whole perimeter with room
around it, Altadena, Pasadena north of the I-210, La Cañada Flintridge, Sierra Madre and the
San Gabriel foothills.

| Input | Madrid | Eaton | In `data/calibration/` |
|---|---|---|---|
| Roads, vegetation, water, services, place names | Geofabrik Madrid | Geofabrik SoCal, cut to the box | `osm/eaton.osm.pbf` (the 674 MB extract is git-ignored) |
| Buildings: storeys, dwellings, use, year built | Catastro | OSM, LA County building import: units on 82 %, year built on 88 %, height on 56 % | `eaton/buildings.gpkg` |
| Elevation | Copernicus N40 W005 | Copernicus N34 W119 and N34 W118 | `data/dem/` |
| Weather, typical year | Madrid Cuatro Vientos TMYx | Hollywood Burbank AP TMYx 2011–2025 | `weather/USA_CA_Hollywood.Burbank…` |
| Weather, the real days | none | NOAA ISD hourly at Burbank (KBUR), 1–15 Jan 2025, spliced into the year | `weather/weather.csv` |
| Real perimeter | EFFIS (comparison only) | NIFC WFIGS | `truth/wfigs_eaton_perimeter.geojson` |
| Real building damage | none | CAL FIRE DINS: 18,428 inspected structures | `truth/dins_eaton.gpkg` |
| Spread over time | none | NASA FIRMS hotspots, VIIRS and MODIS, 7–12 Jan 2025, time-stamped | `truth/firms_*.csv` |

**Weather choice.** No EPW holds January 2025: every TMYx is a typical year whose months come from
other years (Burbank's January is from 2022). The calibration therefore runs on the **measured
hours** of the fire's days, spliced into the Burbank TMYx year; outside those days it stays the
typical year. Burbank is the right station: complete hourly records, and it caught the Santa Ana
(12.9 m/s from NNE at the ignition hour, humidity 10–18 %). The closer stations are worse. Mount
Wilson (5 km, 1,740 m) sits on the ridge and recorded light wind; El Monte (14 km) reports only
every few hours. Burbank is 24 km west in the valley, so it **underestimates the foothill gusts**
that drove the fire into Altadena. A RAWS station in the foothills (via Synoptic/MesoWest, needs an
API key) would be closer to the fire's own wind.

**Post-fire OSM.** The SoCal extract (Dec 2026) postdates the fire: 7,382 burned buildings are
mapped as `destroyed:building`. `osm_buildings.py` reads them back, so the building stock is the
one that stood on 7 January; 8,437 of the 9,419 destroyed structures match a building.

### Calibration

**Reference.** NASA FIRMS satellite detections (`src/calibration/eaton_truth.py`) give, for every
100 m cell inside the final perimeter, when the fire was first seen burning. Reading them by day,
as on the published "Spread of the Eaton Fire, January 7th-10th" map:

| | 7 Jan evening | 8 Jan | 9 Jan | 10-11 Jan |
|---|---|---|---|---|
| Real, cumulative (satellite) | 980 ha | 4,878 ha | 5,501 ha | 5,501 ha (final perimeter 5,671) |
| Direction from the origin | east, south-east, along the mountain front | west into Altadena, north and east into the mountains | north-east lobe | contained |

Reported sizes agree: 2,227 acres at 07:13 on 8 Jan, 10,600 at 10:36, 13,600 on 9 Jan, 14,117 on
the evening of 10 Jan. The satellite times are upper bounds (2-4 passes a day; MODIS pixels are
about 1.5 km, so the first evening's shape is coarse).

**Method.** `src/calibration/eaton_calibrate.js` runs the model (plan off, measured Burbank weather,
real ignition) over 4,505 parameter sets and scores each on the growth phase, to the end of 9 Jan:
overlap with the real burned cells at the end of each day, the share of real cells burned on the
same day, the area curve, and buildings (DINS destroyed reached, intact spared).
`src/calibration/eaton_daymaps.py` draws the day-by-day maps (`data/calibration/results/daymaps.png`).

| | Baseline (Madrid values) | Calibrated |
|---|---|---|
| Spread rate multiplier `spreadMult` | 1 | 2.5 |
| Wind effect `windCoef` | 0.17 | 0.20 |
| Built-up base rate | 0.3 m/min | 0.15 m/min |
| Open and unmapped land base rate | 2.5 m/min | 0.2 m/min |
| Wind direction shift `windVeer` | 0° | −45° (Burbank's NNE becomes NNW) |
| Wind floor `windFloor` (least factor against the wind) | 0 (exp law, 0.11 at 13 m/s) | 1.0 (wind never slows the fire) |
| Area at the end of 7 / 8 / 9 Jan | 200 / 2,778 / 7,066 ha | **1,133 / 4,176 / 6,200 ha** (real 980 / 4,878 / 5,501) |
| Overlap with the real fire, end of 7 / 8 / 9 Jan | 0 / 56 / 69 % | 34 / 72 / 77 % |
| Real cells burned on the right day | 28 % | 46 % |
| Destroyed / intact buildings reached by the end of 9 Jan | 15 / 8 % | 55 / 7 % |
| Area after 4 days | 16,213 ha | 8,441 ha (real 5,671) |

**Why the baseline was off**, from what the calibration had to change:

- **Too slow in the first night** (200 ha instead of about 1,000): Burbank gives hourly means
  (13 m/s), not the foothill gusts, and the model has no embers. `spreadMult` 2.5 stands in for both.
- **Wrong direction**: with Burbank's NNE wind the head runs SSW into Pasadena, where the real fire
  never went (27 ha south of the origin). The real fire ran along the mountain front and up into
  the mountains. The fit needs the wind turned 45° and the "against the wind" penalty removed.
  Read both as stand-ins for local terrain winds and ember spread that one airport station cannot
  describe, not as measured winds.
- **Fuel**: 20,437 cells have no OSM land cover and default to dry grass: 4,114 of them are gaps
  between buildings in the city (fast grass paths into Pasadena), 15,621 are steep unmapped
  mountain land (chaparral in reality). The fit drives their base rate down to 0.2 m/min.
- **It never stops**: the real fire was contained after 9 Jan; the model has no firefighting and
  its dryness never drops below 0.4, so it keeps growing (8,441 ha after 4 days). Only the growth
  phase is fitted.
- **Not unique**: many parameter sets score within 5 % of the best; the robust findings are high
  `windFloor`, low built-up and unmapped base rates, `spreadMult` 2-2.5.

The calibrated values are the **defaults for every place** (decided 9 Dec 2026). Since 10 Dec they
drive built-up and open land only; mapped vegetation spreads by Rothermel's model (below). With the
empirical model in every cell they make the Madrid fire about 4 times faster in the first day and
overshoot the real Navas del Rey fire by 57 % (see Against the real fire). Each can be set back in
Advanced settings.

**Rothermel at Eaton** (`node src/calibration/eaton_calibrate.js src/calibration/grid_rothermel.json`,
90 runs). Rothermel's rate in mapped vegetation, the calibrated empirical rule in built-up and open
land:

| | Empirical, calibrated | Rothermel, × 1 (default) | Real |
|---|---|---|---|
| Score J (lower is better) | 1.001 | 1.022 | |
| Area at the end of 7 / 8 / 9 Jan | 1,133 / 4,176 / 6,200 ha | 1,476 / 4,788 / 6,608 ha | 980 / 4,878 / 5,501 ha |
| Overlap with the real fire, end of 7 / 8 / 9 Jan | 34 / 72 / 77 % | 40 / 73 / 78 % | |
| Real cells burned on the right day | 46 % | 45 % | |
| Destroyed / intact buildings reached by the end of 9 Jan | 55 / 7 % | 67 / 7 % | |
| Area after 4 days | 8,441 ha | 8,907 ha | 5,671 ha |

- The rate multiplier fits best at × 1, the paper's own rates (× 0.5: J 1.007; × 2: 1.112).
- Live fuel moisture matters little: 60 % gives J 1.007 (at × 0.5), 120 % gives 0.980; 90 % is kept,
  as a middle value for both places, rather than fitted to one fire.
- Rothermel in open land too (tall grass) is far worse: J 1.293 at best, 14,396 ha by 9 Jan.
- The −45° wind turn is still needed (0°: J 1.239).

**The calibration ignites a 100 m circle, the dashboard a point.** The harness starts the fire in
the 5 cells within 100 m of the reported origin, for the uncertainty in where it started. Since
10 Dec 2026 the dashboard's ignition radius is 1–20 m, so its "Real ignition point" starts in one
cell: 466 / 3,852 / 6,043 ha at the end of 7 / 8 / 9 Jan and 8,277 ha after 4 days (empirical:
513 / 3,597 / 5,810 and 8,001 ha). The point start is slower on the first evening (real 980 ha).
The values were not refitted for a point start.

## Data used

| Data | Source | What we took | Used for |
|---|---|---|---|
| OpenStreetMap, Madrid region, 8 Dec 2026 | Geofabrik extract (`.osm.pbf` and shapefiles), © OpenStreetMap contributors, ODbL | Driveable roads with type and speed class; vegetation (`natural=heath/scrub/wood`, `landuse=forest`, `leaf_type`); water; fire stations, police, ambulance posts, health centre; town and village names | Fuel grid, road graph, fire stations, map labels |
| Catastro INSPIRE Buildings | Dirección General del Catastro, per-municipality download (17 municipalities fetched, 16 in the area) | 16,977 buildings: footprint and its centroid, storeys above ground (max over building parts), dwellings, current use, year built | Building outcome, residents (dwellings × 2.5 = 49,025 estimated), stair time, vulnerability |
| Copernicus DEM GLO-30 | © DLR / Airbus, under COPERNICUS by the EU and ESA; tile N40 W005 | Elevation, averaged to 100 m (446–1,228 m) | Slope factor |
| EnergyPlus weather file | Madrid-Cuatro Vientos TMYx 2011–2025, climate.onebuilding.org | Hourly temperature, humidity, wind speed and direction for a whole typical year | Fuel moisture, dryness and wind, hour by hour |
| NIPV Brandstofmodellengids (2023) | Netherlands Institute for Public Safety | The order of fuel types by spread rate and flammability | Ranking of the fuel classes (values set by us) |
| Rothermel (1972), *A mathematical model for predicting fire spread in wildland fuels*, USDA Forest Service Res. Pap. INT-115 | Published paper | Eq. 52 and its parts (eqs. 53–88); the fuel models of Table 1 | Spread rate in vegetation; fuel burned in the flaming front, for flame length and radiant heat |
| Simard (1968) equilibrium moisture content, as used by the US National Fire Danger Rating System | Published relation | Dead fine fuel moisture from temperature and humidity | Rothermel's moisture terms, hour by hour |
| Albini & Baughman (1979) wind adjustment factor | Published relation | Mid-flame wind from the wind above the vegetation | Rothermel's wind term |
| Byram (1959) fireline intensity and flame length; AS 3959 (Standards Australia) flame and Bushfire Attack Levels | Standard relations | I = h·w·R, L = 0.0775·I^0.46; flame 1090 K, emissivity 0.95; 12.5 and 40 kW/m² thresholds | Defensible space, protected roads |
| EFFIS burnt-area perimeter, via [bosques.eu](https://bosques.eu/incendio/navas-del-rey-2026/) | Copernicus EFFIS | Area, dates, municipalities and land-cover shares of the real fire | Comparison only (not in the repo) |
| Background map | Esri World Imagery (Maxar, Earthstar Geographics) and Esri World Light Gray Canvas | Map tiles | Display only |

Fuel classes on the grid (cells of 1 ha):

| Class | Spread (default) | Base rate R0, empirical rule | Flammability | Cells |
|---|---|---|---|---|
| Open or unmapped land (calibrated; was 2.5) | empirical | 0.2 m/min | 0.7 | 33,104 |
| Coniferous forest | Rothermel, timber (litter and understory) | 1.0 | 0.8 | 9,591 |
| Mixed forest | Rothermel, timber (grass and understory) | 0.75 | 0.6 | 8,384 |
| Deciduous forest | Rothermel, hardwood (litter) | 0.4 | 0.4 | 3,600 |
| Built-up (a cell with a building centroid; calibrated, was 0.3) | empirical | 0.15 | 0.2 | 3,351 |
| Forest, type unknown | Rothermel, timber (grass and understory) | 0.75 | 0.6 | 2,306 |
| Shrubland (matorral) | Rothermel, chaparral | 2.0 | 0.9 | 1,322 |
| Water | does not burn | – | 0 | 782 |

The model has a Heath class (Rothermel brush; 2.0 m/min, 0.9), but no heath is mapped in this area.

### Taken but not used in the model

- **OSM power lines and substations**: extracted; not in the model, so there is no electricity grid outage.
- **Police, ambulance posts and the health centre**: on the map, but play no role in the model. Only fire stations do.
- **Catastro**: floor area, number of units, condition and storeys below ground.
- **OSM `maxspeed` and `oneway`**: speeds come from road type, and every road is driven both ways.
- **Getafe weather file**: Cuatro Vientos is closer to the study area.
- **Noord-Brabant OSM extract**: from before the switch to Spain.
- **3DCityDB / QGIS workshop guide**: the demo needs storeys, not 3D geometry.

## Assumptions

Values marked *Advanced* can be changed in the dashboard's Advanced settings.

| Assumption | Value | Status |
|---|---|---|
| Spread model | Rothermel (1972) in mapped vegetation, the empirical rule in built-up and open land | *Advanced* (Rothermel or empirical); since 10 Dec 2026 |
| Fuel class → Rothermel fuel model | table in Fire spread | our choice of the closest Table 1 model |
| Rothermel rate multiplier | 1 (the paper's rates) | *Advanced*; × 1 fits Eaton best |
| Live fuel moisture | 90 % | *Advanced*; provisional |
| Dead fuel moisture | NFDRS equilibrium moisture of the hour; 10-h +1, 100-h +2 points | standard relation, no lag |
| Wind adjustment factor | 0.2 under trees; 1.83 / ln((20 + 0.36 H)/(0.13 H)) in open fuel beds | under trees provisional |
| Spread rates and flammability per fuel class (empirical rule) | see table above | ordered after NIPV; built-up and open/unmapped calibrated on the Eaton Fire |
| Unmapped land | one "open or unmapped" class, 0.2 m/min | calibrated on the Eaton Fire; ESA WorldCover planned |
| Empirical rule multiplier | 2.5 | *Advanced*; calibrated on the Eaton Fire (was 1.0) |
| Wind effect / slope effect coefficients | 0.2 / 3.533 | *Advanced*; wind calibrated on the Eaton Fire (was 0.17) |
| Least wind factor / wind turn | 1.0 / −45° | *Advanced*; calibrated on the Eaton Fire (were 0 / 0°); the turn is specific to the Burbank station |
| Dryness from temperature and humidity (empirical rule) | formula above | provisional |
| Weather | hourly from the TMYx typical year, from the chosen start hour | a typical year, not the real July 2026; Advanced can hold it fixed |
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
| Fire crews and aircraft attacking the fire front | The fire is uncontrolled: it grows until the run ends or it reaches the edge of the area. Multi-day runs overstate the burned area. Crews only defend buildings |
| Land cover where OpenStreetMap has none | 53 % of the cells (33,104 of 62,440) have no OSM vegetation and count as dry grass, the fastest fuel. OSM tags only about 4 % of those as farmland, quarry, orchard and the like; the rest is untagged |
| Traffic congestion, pedestrians, people without a car | Evacuation is optimistic |
| Individual behaviour (agent-based model): late leavers, people going back, tourists, seasonal occupancy | Every resident follows the order |
| Electricity grid, water supply, communication | No outage effects |
| Police, ambulances, hospitals | Not used beyond the map |
| Fire spreading from building to building, building fires, smoke | Outcome is per building, from vulnerability only |
| Calibration against a real fire, and any uncertainty range | Numbers compare plans; they are not forecasts |
| A study area larger than 28 × 22 km | The fire stops at the edge of the area; on the hottest hour it covers about a third of it in 24 hours and three quarters in 5 days |
| Uncertainty in when the fire cuts a road | With pre-planned zones the order comes exactly 150 min before the route closes: the model assumes a perfect forecast of the fire. That is why plan on leaves nobody behind; a real forecast would miss some routes |
| Refuge capacity, and smoke and heat inside a refuge | Refuges take everyone who reaches them in time |
| Where in its 100 m cell a building stands | Defensible space treats every building facing a vegetation fire as if the flames stand at the cleared radius |

## Decisions

- **Calibrated fire-spread values are the default for every place**, Madrid included: `spreadMult` 2.5, `windCoef` 0.2, least wind factor 1.0, wind turn −45°, built-up 0.15 and open/unmapped 0.2 m/min, fitted on the Eaton Fire. (9 Dec 2026)
- **No firefighting against the fire front.** Modelling it would need data we do not have (aircraft, crews, containment lines, response times), so the fire stays uncontrolled. (9 Dec 2026)
- **ESA WorldCover for land cover** is the preferred next step to replace "no OSM data = dry grass", not yet built. (9 Dec 2026)
- **Ignition radius 1–20 m**: a point fire starts in the one 100 m cell that holds it. (10 Dec 2026)
- **Three more plan measures from TEN-7**: defensible space (cleared radius 1–20 m), protected escape roads and refuges, off by default in the dashboard. (10 Dec 2026)
- **Rothermel (1972) eq. 52 is the spread rate in mapped vegetation**, at the paper's rates; built-up and open land keep the calibrated empirical rule; the empirical model stays selectable in Advanced settings. (10 Dec 2026)
- **Satellite background and black building footprints**: buildings are drawn as their outlines in black, their state shown on pointing, so the map is not crowded when zoomed out. (10 Dec 2026)
- **First-responder layout (TEN-27)**: full-width map, scenario settings in a slide-out menu, an incident status strip instead of live graphs, and an end-of-run debrief; only the look changed, the model and data did not. (10 Dec 2026)
- **Leaflet bundled (TEN-28)**: the page runs offline except for the background imagery. (10 Dec 2026)

## Open questions

- **Study area size.** Every figure counts only the 28 × 22 km box. Covering the whole Comunidad de Madrid (about 130 × 145 km) would be about 30 times the cells: the fire model stays fast (seconds), but the buildings, roads and the browser rendering would not. A box around the real fire perimeter is the likely middle ground.
- **Land cover.** How to tell farmland, pasture, scrub, forest and bare ground apart where OSM is empty: ESA WorldCover (10 m, satellite, free) classifies every pixel; how its classes map to fuel classes is still to decide.
- **Ignition point.** The real one is not published.
- **Case-study city (Linear TEN-5)**: Athens is proposed; this demo uses Madrid / Navas del Rey.
- **Dutch data**: the mission in `docs/index.md` asks for Dutch open data; this demo uses Spanish data.
- **2050 scenario (TEN-6)** and **plan measures (TEN-7)**: the values here are placeholders.
