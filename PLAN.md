# Weather Forecast Accuracy â€“ Plan

Mirror the architecture of `smoke-forecast-accuracy` (static GitHub Pages dashboard, JSON files committed to git, daily GitHub Actions run, TypeScript scripts on Node 22 + `tsx`), but compare **weather forecast accuracy** against NOAA station observations.

## Goals

For each station in [STATIONS.json](./STATIONS.json) and each forecast source, measure accuracy of:

| Window | Local time | Metrics |
| --- | --- | --- |
| Day | 9amâ€“5pm | Total liquid precipitation, **high** temperature |
| Overnight | 8pmâ€“8am (starts on the target date, ends next morning) | Total liquid precipitation, **low** temperature |

Windows use each station's own IANA `timeZone` (DST-aware).

## Sources

**Observations (ground truth):** NOAA `https://api.weather.gov/stations/{stationId}/observations?start=â€¦&end=â€¦`

**Forecasts:**

| Source | Endpoint | Variables used | Key |
| --- | --- | --- | --- |
| NOAA / NWS | `/points/{lat},{lon}` â†’ `forecastGridData` (raw gridpoint data) | `temperature`, `quantitativePrecipitation` (ISO-8601 intervals) | none (needs `User-Agent`) |
| Pirate Weather | `api.pirateweather.net/forecast/{key}/{lat},{lon}?units=si&exclude=â€¦` | hourly `temperature`, `precipIntensity` / `precipAccumulation`, `precipType` | `PIRATE_WEATHER_API_KEY` |
| Open-Meteo | `api.open-meteo.com/v1/forecast` | hourly `temperature_2m`, `rain` + `showers` (liquid) or `precipitation` | none (free, non-commercial) |

All forecasts are normalized to hourly series in UTC, then reduced to window values (max/min temp, summed precip) per station per target date.

## Stations

[STATIONS.json](./STATIONS.json) is a raw NWS station dump (6 stations: KSEA, E0123 Bainbridge Is., TALPE Alpental, D4827 North Bend, STRW1 Stehekin, EKA01 Eureka WFO). The loader reads `properties.stationIdentifier`, `properties.name`, `properties.timeZone`, and `geometry.coordinates` (**[lon, lat]** order). No separate config file needed unless we want per-station overrides.

Known risks with observations:
- Only ASOS/AWOS stations (e.g. KSEA) reliably report `precipitationLastHour`; CWOP (`E0123`, `D4827`), mesonet (`TALPE`), RAWS (`STRW1`) and `EKA01` often have sparse/null precip. Precip scoring is skipped (not zero-filled) when a station doesnâ€™t report it.
- NWS keeps only ~7 days of observations, so collection must run daily and actuals backfill must look back a few days.
- Observations are irregular (hourly + specials); handle several per hour and gaps.
- `precipitationLastHour` is a trailing accumulation reported mostly at the top of the hour (METAR ~:53); sum one value per hour (nearest hour) to avoid double counting, and require minimum coverage (see Open Questions).

## Repository Layout

```text
.github/workflows/daily.yml
config/                          (optional) scoring/config constants
STATIONS.json                    station roster (source of truth)
scripts/
  collectForecasts.ts            fetch all sources, store history + window forecasts
  collectActuals.ts              fetch observations for completed windows missing actuals
  score.ts                       compute accuracy summary
  preparePreview.ts              stage site/ + data/ for local preview
  lib/{types,dates,storage,stations,providers/{nws,pirateWeather,openMeteo},windows,units}.ts
data/
  forecast-history/YYYY-MM-DD/<source>.json   raw-ish hourly forecasts per run (with obtainedAt)
  forecasts/YYYY-MM-DD.json                   per-window forecast values by lead time
  actuals/YYYY-MM-DD.json                     per target date: window actuals + hourly observations
  scores/summary.json                         dashboard input
  details/forecast-days.json                  per-day drilldown
site/                            index.html, details.html, main.js, details.js, styles.css
package.json, tsconfig.json, .env.example, .gitignore, README.md
```

## Pipeline (`npm run run:daily`)

1. **collect:forecasts** â€“ For every station Ã— source, fetch hourly forecast; save to `forecast-history`; derive for each upcoming target date (lead 0/1/â€¦/N) the day-window (9â€“17) `highTemp`, `precipTotal` and overnight-window (20â€“08) `lowTemp`, `precipTotal`; write `forecasts/<issuedDate>.json`.
2. **collect:actuals** â€“ For each station, find completed windows (day window ended / overnight window ended in station local time) that have forecasts but no actual; fetch observations for that range (one request per station per window range, batched) and compute high/low temp and precip total + coverage. Retries automatically on later runs while still inside the NWS retention period.
3. **score** â€“ For each source Ã— station Ã— window Ã— metric Ã— lead day compute count, MAE, signed bias, and within-tolerance %. Precip additionally gets a wet/dry hit rate. Overall rollups per source. Writes `scores/summary.json` and `details/forecast-days.json`.
4. GitHub Actions commits `data/`, then deploys `site/` + `data/` to GitHub Pages.

## Dashboard

Same static approach as the smoke repo: overall leaderboard per source and metric (day high, day precip, overnight low, overnight precip) by lead day, per-station tables, and a details page showing forecast vs. actual for each day. Lead-day / window / metric selectable.

## GitHub Actions

`daily.yml` (like smoke repo): `schedule` + `workflow_dispatch`, `contents/pages/id-token` permissions, concurrency group, Node 22 + `npm ci`, `npm run run:daily`, commit `data/`, upload + deploy pages. Secrets: `PIRATE_WEATHER_API_KEY`; variable/secret for NWS `User-Agent` contact (`NWS_USER_AGENT`).

Schedule: once daily, year-round, at **6:07 PM Pacific** (same pattern as the smoke repo: `cron: "7 18 * * *"` with `timezone: America/Los_Angeles`). At that time the 9am–5pm window for today is complete and the 8pm–8am window ending this morning is complete, so each run (a) records fresh forecasts and (b) scores the newest finished windows. Because observations stay available ~7 days, any missed run is recovered by the actuals backfill.

Lead-day semantics (issue date in station local time → target date): with a 6pm issue time, **day windows use leads 1,2,3,5,7**; the overnight window (starts 8pm the same evening) additionally has **lead 0**. Leads are tracked as `1,2,3,5,7` per the answers below.
## Status

Implemented: scaffold, providers, collectors, scoring, dashboard, workflow, README, and unit tests (`npm test`). Pirate Weather has not been exercised against the live API (no key available during development); add the `PIRATE_WEATHER_API_KEY` and `NWS_USER_AGENT` repository secrets before the first scheduled run.

## Implementation Steps

1. Scaffold: `package.json`, `tsconfig.json`, `.gitignore`, `.env.example`, `.gitattributes`.
2. Types, date/window helpers (local-time windows with DST), station loader, unit helpers.
3. NWS observations client + window aggregation; unit tests/fixtures against recorded responses.
4. Three forecast provider adapters â†’ common hourly shape.
5. `collectForecasts`, `collectActuals`, `score`.
6. Static dashboard + `preparePreview`.
7. Workflow, README (setup, secrets, add-a-station instructions).
8. Dry run locally against live APIs; verify numbers vs. a manually checked day for KSEA.

## Decisions (from answers)

- Display units **°F and inches** (stored as °C / mm; converted at display time).
- Liquid precip = **liquid-equivalent of all precipitation** (rain + snow water equivalent).
- Lead days: **1, 2, 3, 5, 7** (+ lead 0 for overnight windows).
- Schedule: **daily, year-round, 6:07 PM Pacific**.
- Minimum observation coverage: **75%** of hours in the window (separately for temp and precip).
- Stations that do not report precip are **kept**; only precip scoring is skipped for them.
- NWS `User-Agent` contact is supplied via `NWS_USER_AGENT` (env / GitHub secret, never committed). Format: `weather-forecast-accuracy (<contact email>)`.
- Defaults accepted: temp tolerance ±3 °F; precip tolerance ±0.05 in; wet/dry threshold 0.01 in; overnight window attributed to the date it starts; Open-Meteo free non-commercial endpoint; forecast history starts at the first run (no backfill).

## Implementation Notes / Remaining Risks

- **Pirate Weather hourly range:** default hourly covers only 48 h; use `extend=hourly` (168 h) so leads up to 7 days have hourly data. Otherwise leads 3/5/7 can't be matched to 9–5 windows.
- **NWS gridpoint range:** ~7 days; a window is only recorded when it is fully covered by forecast data, so lead 7 may be missing for some runs.
- **Open-Meteo liquid-equivalent:** use `precipitation` (rain + showers + snowfall water equivalent), which matches the chosen definition.
- **Pirate Weather precip:** `precipIntensity` (mm/h) integrated per hour; `precipAccumulation` is snow depth (cm), so it is not used as liquid equivalent.
- **NWS precip:** `quantitativePrecipitation` is liquid-equivalent already (mm over ISO-8601 intervals); allocate proportionally to hours.
- **Stations:** `TALPE`/`STRW1`/`E0123`/`D4827`/`EKA01` may have sparse or missing precip; coverage rules decide per window.
- **Rate limits:** NWS is generous but requires the User-Agent; Pirate Weather free tier is 10k calls/month (6 stations × 1 call/day is fine).

