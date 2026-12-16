# Weather Forecast Accuracy

A static, daily tracker that compares weather forecasts from **NOAA/NWS**, **Pirate Weather**, and **Open-Meteo** against observations from NOAA weather stations. It is modeled on `smoke-forecast-accuracy`.

Live site at https://andrewleader.github.io/weather-forecast-accuracy/

For every station in [STATIONS.json](STATIONS.json) it scores forecasts for two local-time periods:

| Period | Local time | Measures |
| --- | --- | --- |
| Day | 9am–5pm | Highest temperature, total liquid precipitation |
| Overnight | 8pm–8am (attributed to the date it starts) | Lowest temperature, total liquid precipitation |

Liquid precipitation is the liquid-equivalent of all precipitation (rain plus snow water equivalent). Forecasts and observations are stored in °C and mm; the dashboard displays °F and inches.

## How It Works

1. **Collect forecasts** – each run fetches an hourly forecast per station from every source, stores it in `data/forecast-history`, and reduces it to the window values for lead times of 1, 2, 3, 5 and 7 days (plus 0 days for the overnight period, which starts at 8pm the same evening). A window is only recorded when the forecast covers all of its hours.
2. **Collect actuals** – for every finished window that has forecasts but no (complete) observation, one `api.weather.gov/stations/{id}/observations` request per station retrieves the observations and derives the window's high/low temperature and precipitation. api.weather.gov only keeps about a week of observations, so incomplete windows are retried on later runs within that period.
3. **Score** – compares each forecast with its observation: average error (MAE), signed bias, the share within tolerance (±3 °F, ±0.05 in), and rain/no-rain agreement (0.01 in threshold).
4. GitHub Actions commits the updated data and publishes the dashboard to GitHub Pages.

### Observation rules

- A window's temperature needs at least **75% of its hours** to have an observation, otherwise it is left empty.
- Only ASOS/AWOS airport stations (for example KSEA) are treated as reporting precipitation. They omit the precipitation group when it is dry, so hours with observations but no precipitation value count as 0, and 3- and 6-hour totals fill hours that have no hourly value. Other networks (CWOP, MesoWest, RAWS) are scored on temperature only. Precipitation also needs 75% hourly coverage.
- Forecast windows use hourly points: temperature extremes from the hourly values starting at the window start through its end, precipitation from the hours beginning inside the window.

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
```

`NWS_USER_AGENT` identifies you to api.weather.gov, which requires a contact in the `User-Agent`. Open-Meteo needs no key (free, non-commercial use). Without `PIRATE_WEATHER_API_KEY`, only the Pirate Weather source is skipped.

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

## Scheduled Deployment

[daily.yml](.github/workflows/daily.yml) runs every day at **6:07 PM Pacific** (the cron `timezone` handles DST). At that time the day period has ended and the overnight period that ended this morning is complete.

Add these repository secrets:

- `PIRATE_WEATHER_API_KEY`
- `NWS_USER_AGENT` (for example `weather-forecast-accuracy (you@example.com)`)

Set the repository's GitHub Pages source to **GitHub Actions**. The workflow commits updated `data/` files to the default branch and publishes `site/` and `data/`.

## Adding a Station

Add the station's NWS feature object (from `https://api.weather.gov/stations/{id}`) to [STATIONS.json](STATIONS.json). The tracker uses `properties.stationIdentifier`, `name`, `timeZone`, `provider`, and `geometry.coordinates` (longitude, latitude). Check that the station returns recent observations at `https://api.weather.gov/stations/{id}/observations`.
