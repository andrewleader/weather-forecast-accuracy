import assert from "node:assert/strict";
import { test } from "node:test";
import { windowBounds } from "./dates.js";
import { hourlyPrecipitation, summarizeWindow, type Observation } from "./observations.js";
import { fetchers, nwsHourly, sources } from "./providers.js";
import { rainHours } from "./scoring.js";
import { summarizeForecast } from "./windows.js";

const obs = (time: string, tempC: number | null, extra: Partial<Observation> = {}): Observation =>
  ({ time: Date.parse(time), tempC, precip1hMm: null, precip3hMm: null, precip6hMm: null, ...extra });

test("Pirate Weather variants request their own model selection with the same hourly parsing", async (t) => {
  const previousKey = process.env.PIRATE_WEATHER_API_KEY;
  process.env.PIRATE_WEATHER_API_KEY = "test-key";
  t.after(() => {
    if (previousKey === undefined) delete process.env.PIRATE_WEATHER_API_KEY;
    else process.env.PIRATE_WEATHER_API_KEY = previousKey;
  });
  const variants = [
    ["pirate-weather", null],
    ["pirate-weather-ai", "aimodels"],
    ["pirate-weather-rrfs", "rrfs"],
    ["pirate-weather-rrfs-ai", "rrfs,aimodels"]
  ] as const;
  let requestIndex = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/forecast/test-key/47,-122");
    assert.equal(url.searchParams.get("include"), variants[requestIndex][1]);
    assert.equal(url.searchParams.get("units"), "si");
    assert.equal(url.searchParams.get("extend"), "hourly");
    assert.equal(url.searchParams.get("exclude"), "currently,minutely,daily,alerts");
    requestIndex++;
    return Response.json({ hourly: { data: [
      { time: 1_800_000_000, temperature: requestIndex, precipIntensity: 0.5, windSpeed: 3, windGust: 7 },
      { time: 1_800_003_600 }
    ] } });
  });
  for (const [source] of variants) {
    assert.ok(sources.includes(source));
    const hours = await fetchers[source]({ id: "TEST", label: "Test", lat: 47, lng: -122, timeZone: "UTC", reportsPrecipitation: false });
    assert.deepEqual(hours, [
      { time: new Date(Math.floor(1_800_000_000 / 3600) * 3_600_000).toISOString(), tempC: requestIndex, precipMm: 0.5, windSpeedMs: 3, windGustMs: 7 },
      { time: new Date(Math.floor(1_800_003_600 / 3600) * 3_600_000).toISOString(), tempC: null, precipMm: null, windSpeedMs: null, windGustMs: null }
    ]);
  }
  assert.equal(requestIndex, 4);
});

test("windows follow local wall-clock time across DST", () => {
  const winter = windowBounds("2026-12-16", "day", "America/Los_Angeles");
  assert.equal(winter.start.toISOString(), "2026-12-16T17:00:00.000Z");
  const summer = windowBounds("2026-07-16", "day", "America/Los_Angeles");
  assert.equal(summer.start.toISOString(), "2026-07-16T16:00:00.000Z");
  const springForward = windowBounds("2026-03-07", "overnight", "America/Los_Angeles");
  assert.equal(springForward.hours, 11);
  const fallBack = windowBounds("2026-10-31", "overnight", "America/Los_Angeles");
  assert.equal(fallBack.hours, 13);
});

test("hourly precipitation uses the largest running total and fills gaps from 3-hour totals", () => {
  const hourly = hourlyPrecipitation([
    obs("2026-12-14T12:21:00Z", 9, { precip1hMm: 0 }),
    obs("2026-12-14T12:53:00Z", 9, { precip1hMm: 0.8 }),
    obs("2026-12-14T13:28:00Z", 9, { precip1hMm: 0.3 }),
    obs("2026-12-14T13:53:00Z", 9, { precip1hMm: 0.5 }),
    obs("2026-12-14T14:53:00Z", 9, { precip3hMm: 1.5 }),
    obs("2026-12-14T16:53:00Z", 9)
  ]);
  assert.equal(hourly.get(Date.parse("2026-12-14T13:00:00Z") / 3_600_000), 0.8);
  assert.equal(hourly.get(Date.parse("2026-12-14T14:00:00Z") / 3_600_000), 0.5);
  assert.ok(Math.abs(hourly.get(Date.parse("2026-12-14T15:00:00Z") / 3_600_000)! - 0.2) < 1e-9);
  assert.equal(hourly.get(Date.parse("2026-12-14T17:00:00Z") / 3_600_000), 0);
});

test("special reports after a routine report count toward the next hour", () => {
  const hourly = hourlyPrecipitation([
    obs("2026-12-15T05:53:00Z", 11, { precip1hMm: 0.5 }),
    obs("2026-12-15T06:23:00Z", 8, { precip1hMm: 1.5 }),
    obs("2026-12-15T06:53:00Z", 7, { precip1hMm: 1.5 })
  ]);
  assert.equal(hourly.get(Date.parse("2026-12-15T06:00:00Z") / 3_600_000), 0.5);
  assert.equal(hourly.get(Date.parse("2026-12-15T07:00:00Z") / 3_600_000), 1.5);
});

test("rain hour scores forgive a one-hour timing error but not a missing or invented rain hour", () => {
  const hour = (end: number, precipMm: number | null) => ({ hourEnding: `2026-12-17T${String(end).padStart(2, "0")}:00:00.000Z`, precipMm, tempMinC: null, tempMaxC: null, observations: 1 });
  // Observed: rain in the hour ending 20:00 only.
  const observed = [hour(18, 0), hour(19, 0), hour(20, 1), hour(21, 0), hour(22, 0), hour(23, 0)];
  const series = (precipMm: number[]) => ({ start: "2026-12-17T17:00:00.000Z", precipMm });
  const early = rainHours(series([0, 1, 0, 0, 0, 0]), observed);
  assert.deepEqual({ ...early, cumulativeErrorMm: undefined }, { observedWet: 1, detected: 1, forecastWet: 1, falseAlarms: 0, cumulativeErrorMm: undefined });
  const twoOff = rainHours(series([1, 0, 0, 0, 0, 0]), observed);
  assert.equal(twoOff.detected, 0);
  assert.equal(twoOff.falseAlarms, 1);
  const dry = rainHours(series([0, 0, 0, 0, 0, 0]), observed);
  assert.deepEqual({ observedWet: dry.observedWet, detected: dry.detected, forecastWet: dry.forecastWet }, { observedWet: 1, detected: 0, forecastWet: 0 });
  // A one-hour shift leaves a smaller running-total gap than forecasting no rain.
  assert.ok(early.cumulativeErrorMm! < dry.cumulativeErrorMm!);
  assert.deepEqual(rainHours(undefined, observed), { observedWet: 0, detected: 0, forecastWet: 0, falseAlarms: 0, cumulativeErrorMm: null });
});
test("window summaries need 75% hourly coverage and skip precipitation for non-reporting stations", () => {
  const start = new Date("2026-12-16T17:00:00Z");
  const end = new Date("2026-12-17T01:00:00Z");
  const full = Array.from({ length: 8 }, (_, index) => obs(new Date(start.getTime() + index * 3_600_000 + 53 * 60_000).toISOString(), index));
  const high = summarizeWindow(full, { id: "KSEA", reportsPrecipitation: true }, "2026-12-16", "day", start, end, end);
  assert.equal(high.tempC, 7);
  assert.equal(high.precipMm, 0);
  const sparse = summarizeWindow(full.slice(0, 5), { id: "X", reportsPrecipitation: false }, "2026-12-16", "day", start, end, end);
  assert.equal(sparse.tempC, null);
  assert.equal(summarizeWindow(full, { id: "X", reportsPrecipitation: false }, "2026-12-16", "day", start, end, end).precipMm, null);
});

test("NWS grid intervals expand to hourly values and forecasts need full window coverage", () => {
  const hours = nwsHourly(
    { values: [{ validTime: "2026-12-16T17:00:00+00:00/PT4H", value: 4 }, { validTime: "2026-12-16T21:00:00+00:00/PT4H", value: 6 }] },
    { values: [{ validTime: "2026-12-16T17:00:00+00:00/PT6H", value: 3 }] }
  );
  const start = new Date("2026-12-16T17:00:00Z");
  // The 21:00 point belongs to the next interval (6 °C) and the window end is inclusive for temperature.
  assert.deepEqual(summarizeForecast(hours, "day", start, new Date("2026-12-16T21:00:00Z")), { tempC: 6, precipMm: 2, windSpeedMs: null, windGustMs: null });
  assert.deepEqual(summarizeForecast(hours, "day", start, new Date("2026-12-17T01:00:00Z")), { tempC: null, precipMm: null, windSpeedMs: null, windGustMs: null });
});
