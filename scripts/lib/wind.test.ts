import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { HOUR_MS } from "./dates.js";
import { fetchObservations, summarizeWindow, type Observation } from "./observations.js";
import { fetchers, nwsHourly } from "./providers.js";
import { score } from "./scoring.js";
import type { ForecastDaySummary, HourlyForecast, ScoreSummary, Station } from "./types.js";
import { windMs } from "./wind.js";
import { summarizeForecast } from "./windows.js";

const start = new Date("2026-12-16T17:00:00Z");
const end = new Date(start.getTime() + 8 * HOUR_MS);
const station: Station = { id: "TEST", label: "Test", lat: 47, lng: -122, timeZone: "UTC", reportsPrecipitation: false };
const observation = (index: number, windSpeedMs: number | null, windGustMs: number | null): Observation => ({
  time: start.getTime() + index * HOUR_MS + 10 * 60_000,
  tempC: null, precip1hMm: null, precip3hMm: null, precip6hMm: null, windSpeedMs, windGustMs
});
const summarize = (observations: Observation[]) => summarizeWindow(observations, station, "2026-12-16", "day", start, end, end);

test("wind observations weight hours equally, keep peak gust, and exclude the window end", () => {
  const observations = Array.from({ length: 8 }, (_, index) => observation(index, index === 0 ? 2 : 10, index + 10));
  observations.push({ ...observation(0, 6, 25), time: start.getTime() + 20 * 60_000 });
  observations.push({ ...observation(8, 100, 100), time: end.getTime() });
  const actual = summarize(observations);
  assert.equal(actual.hours[0].windSpeedMs, 4);
  assert.equal(actual.windSpeedMs, 9.25);
  assert.equal(actual.windGustMs, 25);
  assert.equal(actual.windSpeedCoveragePct, 100);
  assert.equal(actual.windGustCoveragePct, 100);
  assert.equal(actual.tempC, null);
});

test("wind coverage is independent for sustained speed and gusts; missing gusts are not calm", () => {
  const observations = Array.from({ length: 6 }, (_, index) => observation(index, 0, index < 5 ? 8 : null));
  const partial = summarize(observations);
  assert.equal(partial.windSpeedMs, 0);
  assert.equal(partial.windSpeedCoveragePct, 75);
  assert.equal(partial.windGustMs, null);
  assert.equal(partial.windGustCoveragePct, 62.5);
  assert.equal(summarize(observations.slice(0, 5)).windSpeedMs, null);
  observations[5].windGustMs = 12;
  assert.equal(summarize(observations).windGustMs, 12);
  const noGusts = summarize(Array.from({ length: 8 }, (_, index) => observation(index, 0, null)));
  assert.equal(noGusts.windGustMs, null);
  assert.equal(noGusts.hours[0].windGustMs, null);
});

test("forecast wind needs every hour, independently of temperature, precipitation and gusts", () => {
  const hours: HourlyForecast[] = Array.from({ length: 8 }, (_, index) => ({
    time: new Date(start.getTime() + index * HOUR_MS).toISOString(),
    tempC: null, precipMm: null, windSpeedMs: index, windGustMs: index + 10
  }));
  const values = summarizeForecast(hours, "day", start, end);
  assert.equal(values.windSpeedMs, 3.5);
  assert.equal(values.windGustMs, 17);
  assert.equal(values.tempC, null);
  const overnight = summarizeForecast(hours, "overnight", start, end);
  assert.equal(overnight.windSpeedMs, 3.5);
  assert.equal(overnight.windGustMs, 17);
  hours[0].windGustMs = null;
  assert.equal(summarizeForecast(hours, "day", start, end).windGustMs, null);
  assert.equal(summarizeForecast(hours, "day", start, end).windSpeedMs, 3.5);
  delete hours[1].windSpeedMs;
  assert.equal(summarizeForecast(hours, "day", start, end).windSpeedMs, null);
});

test("wind close enough uses the larger of 25% of observed and 2 mph, including boundaries and calm", () => {
  for (const metric of ["windSpeed", "windGust"] as const) {
    for (const [forecast, actual, expected] of [
      [18, 15, 100], [5, 2, 0], [4, 2, 100], [20, 16, 100], [12, 16, 100],
      [20.01, 16, 0], [11.99, 16, 0], [2, 0, 100], [2.01, 0, 0], [0, 0, 100]
    ]) {
      const bucket = score(metric, [{ forecast: forecast * 0.44704, actual: actual * 0.44704 }]);
      assert.equal(bucket.withinTolerancePct, expected, `${metric}: ${forecast} vs ${actual} mph`);
      assert.equal(bucket.wetDryHitPct, undefined);
      assert.equal(bucket.rainHoursObserved, undefined);
    }
    const bucket = score(metric, [{ forecast: 4, actual: 2 }, { forecast: 6, actual: 8 }]);
    assert.equal(bucket.mae, 2);
    assert.equal(bucket.bias, 0);
    assert.equal(bucket.withinTolerancePct, 50);
  }
});

test("NWS wind units are normalized and interval speeds and gusts are held, not divided", () => {
  const series = (value: number, uom: string) => ({ uom, values: [{ validTime: `${start.toISOString()}/PT8H`, value }] });
  const hours = nwsHourly({ values: [] }, { values: [] }, series(36, "wmoUnit:km_h-1"), series(20, "wmoUnit:m_s-1"));
  assert.equal(hours.length, 8);
  assert.equal(hours[7].windSpeedMs, 10);
  assert.equal(hours[7].windGustMs, 20);
  assert.equal(windMs(10, "wmoUnit:mi_h-1"), 4.4704);
  assert.ok(Math.abs(windMs(10, "wmoUnit:kn")! - 5.144444444444445) < 1e-9);
  assert.equal(windMs(null, ""), null);
  assert.throws(() => windMs(10, "unknown"), /Unsupported wind unit/);
});

test("Open-Meteo requests m/s and shifts preceding-hour gusts without shifting sustained wind", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));
    assert.equal(url.searchParams.get("wind_speed_unit"), "ms");
    assert.match(url.searchParams.get("hourly")!, /wind_speed_10m,wind_gusts_10m/);
    return Response.json({ hourly: {
      time: [start.getTime() / 1000, start.getTime() / 1000 + 3600],
      temperature_2m: [3, 4], precipitation: [0, 1], wind_speed_10m: [2, 3], wind_gusts_10m: [8, 9]
    } });
  });
  const hours = await fetchers["open-meteo"](station);
  const atStart = hours.find((hour) => hour.time === start.toISOString())!;
  assert.equal(atStart.windSpeedMs, 2);
  assert.equal(atStart.windGustMs, 9);
  assert.equal(atStart.precipMm, 1);
  assert.equal(hours[0].windGustMs, 8);
  assert.equal(hours[0].windSpeedMs, null);
  assert.equal(hours[2].windGustMs, null);
});

test("Pirate Weather SI wind and Apple km/h wind produce consistent m/s with missing gusts preserved", async (t) => {
  const env = {
    PIRATE_WEATHER_API_KEY: "test", APPLE_TEAM_ID: "test", APPLE_SERVICE_ID: "test", APPLE_KEY_ID: "test",
    APPLE_PRIVATE_KEY: generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString()
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    if (String(input).includes("pirateweather.net")) {
      assert.equal(new URL(String(input)).searchParams.get("units"), "si");
      return Response.json({ hourly: { data: [{ time: start.getTime() / 1000, windSpeed: 10, windGust: 15 }, { time: end.getTime() / 1000, windSpeed: 0 }] } });
    }
    return Response.json({ forecastHourly: { hours: [{ forecastStart: start.toISOString(), windSpeed: 36, windGust: 54 }, { forecastStart: end.toISOString(), windSpeed: 0 }] } });
  });
  for (const source of ["pirate-weather", "apple-weather"] as const) {
    const hours = await fetchers[source](station);
    assert.equal(hours[0].windSpeedMs, 10);
    assert.equal(hours[0].windGustMs, 15);
    assert.equal(hours[1].windSpeedMs, 0);
    assert.equal(hours[1].windGustMs, null);
  }
});

test("NOAA observations normalize wind quantities and preserve missing reports", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ features: [
    { properties: { timestamp: start.toISOString(), windSpeed: { value: 18, unitCode: "wmoUnit:km_h-1" }, windGust: { value: 10, unitCode: "wmoUnit:m_s-1" } } },
    { properties: { timestamp: end.toISOString() } }
  ] }));
  const observations = await fetchObservations("TEST", start, end);
  assert.equal(observations[0].windSpeedMs, 5);
  assert.equal(observations[0].windGustMs, 10);
  assert.equal(observations[1].windSpeedMs, null);
  assert.equal(observations[1].windGustMs, null);
});

test("scoring writes wind summaries and details without scoring missing or legacy wind as calm", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "weather-wind-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "STATIONS.json"), JSON.stringify([{
    geometry: { coordinates: [-122, 47] },
    properties: { stationIdentifier: "TEST", name: "Test", timeZone: "UTC", provider: "ASOS" }
  }]));
  await mkdir(join(directory, "data", "forecasts"), { recursive: true });
  await mkdir(join(directory, "data", "actuals"), { recursive: true });
  const legacy = { stationId: "TEST", targetDate: "2026-12-16", window: "day", tempC: 5, precipMm: 0 };
  await writeFile(join(directory, "data", "forecasts", "2026-12-15.json"), JSON.stringify([
    { ...legacy, issuedDate: "2026-12-15", source: "nws", leadDays: 1, windSpeedMs: 8, windGustMs: 12 },
    { ...legacy, issuedDate: "2026-12-15", source: "pirate-weather", leadDays: 1 },
    { ...legacy, issuedDate: "2026-12-15", source: "apple-weather", leadDays: 1, windSpeedMs: null, windGustMs: null }
  ]));
  await writeFile(join(directory, "data", "actuals", "2026-12-16.json"), JSON.stringify([
    { ...legacy, hours: [], windSpeedMs: 10, windGustMs: 16 }
  ]));
  const runScore = () => execFileSync(process.execPath, [
    "--import", import.meta.resolve("tsx"), fileURLToPath(new URL("../score.ts", import.meta.url))
  ], { cwd: directory, timeout: 15_000 });
  runScore();
  const summary: ScoreSummary = JSON.parse(await readFile(join(directory, "data", "scores", "summary.json"), "utf8"));
  const day = summary.sources.nws!.overall.day!;
  assert.equal(day.windSpeed!["1"].count, 1);
  assert.equal(day.windSpeed!["1"].mae, 2);
  assert.equal(day.windSpeed!["1"].withinTolerancePct, 100);
  assert.equal(day.windGust!["1"].withinTolerancePct, 100);
  assert.equal(summary.sources.nws!.locations.TEST.scores.day!.windGust!["1"].count, 1);
  for (const source of ["pirate-weather", "apple-weather"] as const) {
    assert.equal(summary.sources[source]!.overall.day!.windSpeed, undefined);
    assert.equal(summary.sources[source]!.overall.day!.windGust, undefined);
    assert.equal(summary.sources[source]!.overall.day!.temp!["1"].count, 1);
  }
  const details: ForecastDaySummary = JSON.parse(await readFile(join(directory, "data", "details", "forecast-days.json"), "utf8"));
  const row = details.days[0].rows[0];
  assert.equal(row.actual.windSpeedMs, 10);
  assert.equal(row.forecasts.nws!.windGustMs, 12);
  assert.equal(row.forecasts["pirate-weather"]!.windSpeedMs, null);
  // A legacy observation must not create wind scores even when the forecast has wind.
  await writeFile(join(directory, "data", "actuals", "2026-12-16.json"), JSON.stringify([{ ...legacy, hours: [] }]));
  runScore();
  const legacySummary: ScoreSummary = JSON.parse(await readFile(join(directory, "data", "scores", "summary.json"), "utf8"));
  assert.equal(legacySummary.sources.nws!.overall.day!.windSpeed, undefined);
  assert.equal(legacySummary.sources.nws!.overall.day!.temp!["1"].count, 1);
});
