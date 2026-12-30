# Weather Forecast Accuracy

A static, daily tracker that compares weather forecasts from **NOAA/NWS**, **Pirate Weather** (default, AI, RRFS, and RRFS + AI), **Open-Meteo**, and **Apple Weather** (WeatherKit) against observations from NOAA weather stations. It is modeled on `smoke-forecast-accuracy`.

Live site at https://andrewleader.github.io/weather-forecast-accuracy/

Pirate Weather variants are collected and scored independently using the same `PIRATE_WEATHER_API_KEY`:

| Source | `include` query parameter |
| --- | --- |
| Pirate Weather | Omitted (default) |
| Pirate Weather AI | `aimodels` |
| Pirate Weather RRFS | `rrfs` |
| Pirate Weather RRFS + AI | `rrfs,aimodels` |

This makes four Pirate Weather requests per station per collection run. Each variant has its own forecast history and scores in all dashboard views; comparisons start as newly collected periods finish, without relabeling historical default forecasts.

For every station in [STATIONS.json](STATIONS.json) it scores forecasts for two local-time periods:

| Period | Local time | Measures |
| --- | --- | --- |
| Day | 9am–5pm | Highest temperature, total liquid precipitation, average sustained wind, maximum gust |
| Overnight | 8pm–8am (attributed to the date it starts) | Lowest temperature, total liquid precipitation, average sustained wind, maximum gust |

Liquid precipitation is the liquid-equivalent of all precipitation (rain plus snow water equivalent). Forecasts and observations are stored in °C, mm, and m/s; the dashboard displays °F, inches, and mph.

## How It Works

1. **Collect forecasts** – each run fetches an hourly forecast per station from every source, stores it in `data/forecast-history`, and reduces it to the window values for lead times of 1, 2, 3, 5 and 7 days (plus 0 days for the overnight period, which starts at 8pm the same evening). A window is only recorded when the forecast covers all of its hours.
2. **Collect actuals** – for every finished window that has forecasts but no (complete) observation, one `api.weather.gov/stations/{id}/observations` request per station retrieves the observations and derives the window's high/low temperature, precipitation, mean sustained wind, and peak gust. api.weather.gov only keeps about a week of observations, so incomplete windows are retried on later runs within that period.
3. **Score** – compares each forecast with its observation: average error (MAE), signed bias, the share within tolerance (±3 °F, ±0.05 in; wind: ±25% of observed or ±2 mph, whichever is larger), and rain/no rain agreement for the whole period (0.01 in threshold). For precipitation it also scores the hourly timing of rain (see below).
4. GitHub Actions commits the updated data and publishes the dashboard to GitHub Pages.

### Hourly rain scores

Matching hour by hour double-penalizes a forecast that is merely early or late (a miss plus a false alarm), and counting dry-dry hours as correct rewards "no rain" on dry days. So precipitation timing is scored on rain hours only (an hour with at least 0.01 in), with a **±1 hour** tolerance (`timingToleranceHours` in [scoring.ts](scripts/lib/scoring.ts)):

- **Rain hours caught** – observed rain hours with a forecast rain hour within the tolerance.
- **False alarm hours** – forecast rain hours with no observed rain hour within the tolerance.
- **Rain timing score** – caught ÷ (observed rain hours + false alarm hours), a critical success index. Undefined (shown as —) when a row has no observed or forecast rain hours.
- **Running total error** – the average gap between forecast and observed accumulated rainfall through the period, so a small timing shift costs little but missing the rain entirely costs a lot.

### Observation rules

- A window's temperature needs at least **75% of its hours** to have an observation, otherwise it is left empty.
- Only ASOS/AWOS airport stations (for example KSEA) are treated as reporting precipitation. They omit the precipitation group when it is dry, so hours with observations but no precipitation value count as 0, and 3- and 6-hour totals fill hours that have no hourly value. Other networks (CWOP, MesoWest, RAWS) are scored on temperature and available wind measurements. Precipitation also needs 75% hourly coverage.
- Forecast windows use hourly points: temperature extremes from the hourly values starting at the window start through its end, precipitation from the hours beginning inside the window.
- Wind uses hours beginning inside the window, excluding a report exactly at its end. Sustained wind is averaged within each observed hour, then equally across hours; gust is the maximum reported value. Each wind measure independently needs **75% hourly coverage** in observations and complete hourly forecast coverage.
- Missing wind or gust reports stay unavailable, never zero. In particular, METAR gusts are reported intermittently, so many windows will not have enough gust coverage to score. Other measures still score independently.
- Wind is collected from all sources, including the Pirate Weather variants. NWS and Apple wind units are normalized to m/s, Pirate Weather uses SI, and Open-Meteo requests m/s. Open-Meteo's preceding-hour gust maxima are aligned to the previous hour, like precipitation.
- Wind history starts with the first collection after this feature is deployed; older archives remain readable and are not scored as calm. Recent observations missing wind are retried within the normal retention period.

## Local Setup

Requires Node.js 22 or later.

```powershell
npm ci
Copy-Item .env.example .env
```

Set these values in `.env` (ignored by git):

```dotenv
PIRATE_WEATHER_API_KEY=
NWS_USER_AGENT=weather-forecast-accuracy (you@example.com)
APPLE_TEAM_ID=
APPLE_SERVICE_ID=
APPLE_KEY_ID=
APPLE_PRIVATE_KEY=
```

`NWS_USER_AGENT` identifies you to api.weather.gov, which requires a contact in the `User-Agent`. Open-Meteo needs no key (free, non-commercial use). A source whose credentials are missing is skipped; the others still run.

### Apple WeatherKit credentials

WeatherKit's REST API needs an Apple Developer Program membership (500,000 calls/month included). In [Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources):

1. **Team ID** – shown under Membership details (10 characters) → `APPLE_TEAM_ID`.
2. **Identifier** – register an identifier with the WeatherKit capability enabled (an App ID, plus a Services ID such as `com.example.weatherkit-client`) → `APPLE_SERVICE_ID` is the identifier used as the token subject.
3. **Key** – under Keys, create a key with **WeatherKit** enabled and download the `.p8` once → `APPLE_KEY_ID` (10 characters) and `APPLE_PRIVATE_KEY` (the full `.p8` text including the BEGIN/END lines).

The scripts sign a short-lived ES256 token from these values; nothing else is needed. In `.env` the private key may be written on one line with `\n` between lines.

## Commands

```powershell
npm run collect:forecasts   # fetch and store current forecasts
npm run collect:actuals     # fetch observations for finished windows missing actuals
npm run score               # recompute scores from all stored data
npm run run:daily           # the full daily sequence
npm run preview             # stage site + data and serve http://localhost:4173
npm run check               # type-check
npm test                    # unit tests
```

## Data

```text
STATIONS.json                                    Station roster (NWS station objects)
data/forecast-history/YYYY-MM-DD/<source>.json   Full hourly forecast per station as parallel arrays
data/forecasts/YYYY-MM-DD.json                   Window forecasts, keyed by the date they were issued
data/actuals/YYYY-MM-DD.json                     Window observations, keyed by target date
data/scores/summary.json                         Dashboard input
data/details/forecast-days.json                  Per-day drill-down (most recent 60 issue dates)
site/                                            Static GitHub Pages dashboard
```

## Dashboard

- **Accuracy summary** (`index.html`) – scores by source, lead time, period and measure.
- **Forecast day detail** (`details.html`) – each source's window high/low/total, average wind, and maximum gust against the observation.
- **Hourly forecast vs observed** (`hourly.html`) – pick a forecast date, target date, station, period and measure (temperature, precipitation, wind speed, or gust) to see every hour: the observed value, each source's forecast, and the difference, shaded by how far off it was. Rows at the bottom give the period high/low/total/average/maximum gust, the average hourly error, and the hourly tendency. Temperature is compared at the end of each hour; precipitation and wind over the hour (sustained wind forecasts use the start-of-hour value). Observed hourly temperature is the midpoint of the hour's lowest and highest readings.

The hourly page reads `data/forecast-history` and `data/actuals` directly, so it needs no extra generated data.

## Scheduled Deployment

[daily.yml](.github/workflows/daily.yml) runs every day at **6:07 PM Pacific** (the cron `timezone` handles DST). At that time the day period has ended and the overnight period that ended this morning is complete.

Add these repository secrets:

- `PIRATE_WEATHER_API_KEY`
- `APPLE_PRIVATE_KEY`
- `NWS_USER_AGENT` (for example `weather-forecast-accuracy (you@example.com)`)

And these repository variables (Settings → Secrets and variables → Actions → Variables):

- `APPLE_TEAM_ID`
- `APPLE_SERVICE_ID`
- `APPLE_KEY_ID`

Set the repository's GitHub Pages source to **GitHub Actions**. The workflow commits updated `data/` files to the default branch and publishes `site/` and `data/`.

## Adding a Station

Add the station's NWS feature object (from `https://api.weather.gov/stations/{id}`) to [STATIONS.json](STATIONS.json). The tracker uses `properties.stationIdentifier`, `name`, `timeZone`, `provider`, and `geometry.coordinates` (longitude, latitude). Check that the station returns recent observations at `https://api.weather.gov/stations/{id}/observations`.
