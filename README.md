# City-Scale Fire Simulator

**1 fire, 2 futures.** A browser tool that runs the same wildfire twice, once without and once with
a city-level plan, and compares what happens to **homes**, **routes** and **people**, today and in 2050.

Group 4, 4TU/14UAS x EC³ Winter School on Digital Built Environment, Eindhoven, December 2026.

> A training model on open data with provisional assumptions. It shows how a city could prepare;
> it does not predict a real fire.

## Try it

1. Open [`src/demo/index.html`](src/demo/index.html) in a browser. No install needed; only the map background uses the internet.
2. Press **Load example**, or click the map to start a fire.
3. Press **Play**. The debrief opens when the run ends.

## Capabilities

- **Two places**: Navas del Rey and the Sierra Oeste, Madrid, and the Eaton Fire, Los Angeles, where the model is checked against a real fire.
- **Scenario**: climate today or 2050, any day and hour of the year, and a point or line ignition.
- **City-level plan**: six measures to switch on or off: fuel-reduction belt, early warning and evacuation zones, extra fire crews, defensible space, protected escape roads and refuges.
- **Live map** of the spread, plan off or plan on, with a status bar for homes, roads and people.
- **Debrief**: homes lost and damaged, roads closed and people evacuated in time, plan off against plan on, with an outcome table and a replay.

## Methods

- **Fire spread**: on a 100 m grid of fuel and terrain, driven by hourly wind, slope, temperature and humidity. Vegetation follows Rothermel's fire-spread model; built-up and open land an empirical rule.
- **Evacuation**: residents leave over the OpenStreetMap road network while the fire closes roads; they are evacuated in time if they get out before their route is cut.
- **Fire crews** defend the buildings they can reach in time; the fire front itself is not fought.
- **Building outcome**: lost or damaged, from building age and the vegetation around it.
- **Calibration** on the Eaton Fire (January 2025) against satellite fire detections and building damage records: 78 % overlap with the real burned area by day three.
- **Data**: OpenStreetMap, Spanish Catastro, Copernicus elevation, EnergyPlus weather, NASA FIRMS and CAL FIRE.

Full method, data and assumptions: [`src/demo/README.md`](src/demo/README.md).

## License

MIT, see [LICENSE](LICENSE). The data keep their own licences.
