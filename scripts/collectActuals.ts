import { windowBounds, HOUR_MS } from "./lib/dates.js";
import { fetchObservations, summarizeWindow } from "./lib/observations.js";
import { dataPath, readJson, readJsonDirectory, writeJson } from "./lib/storage.js";
import { loadStations } from "./lib/stations.js";
import type { ActualRecord, ForecastRecord, Station, WindowKind } from "./lib/types.js";

// api.weather.gov only keeps about a week of observations; leave room for the 6-hour precipitation look-back.
const RETENTION_MS = 7 * 24 * HOUR_MS - 6 * HOUR_MS;
// Give late-arriving observations a little time after a window closes.
const SETTLE_MS = 30 * 60_000;
const windows: WindowKind[] = ["day", "overnight"];

const now = new Date();
const stations = loadStations();
const forecasts = (await readJsonDirectory<ForecastRecord[]>(dataPath("forecasts"))).flat();
const targetDates = [...new Set(forecasts.map((forecast) => forecast.targetDate))].sort();
const stored = new Map<string, ActualRecord[]>();
const load = async (date: string) => {
  if (!stored.has(date)) stored.set(date, await readJson<ActualRecord[]>(dataPath("actuals", `${date}.json`), []));
  return stored.get(date)!;
};

let collected = 0;
for (const station of stations) {
  const pending: Array<{ targetDate: string; window: WindowKind; start: Date; end: Date }> = [];
  for (const targetDate of targetDates) {
    for (const window of windows) {
      const { start, end } = windowBounds(targetDate, window, station.timeZone);
      if (end.getTime() + SETTLE_MS > now.getTime() || start.getTime() - 6 * HOUR_MS < now.getTime() - RETENTION_MS) continue;
      const existing = (await load(targetDate)).find((actual) => actual.stationId === station.id && actual.window === window);
      if (existing && isComplete(existing, station)) continue;
      pending.push({ targetDate, window, start, end });
    }
  }
  if (!pending.length) continue;
  try {
    const from = new Date(Math.min(...pending.map((entry) => entry.start.getTime())) - 6 * HOUR_MS);
    const to = new Date(Math.max(...pending.map((entry) => entry.end.getTime())));
    const observations = await fetchObservations(station.id, from, to);
    for (const { targetDate, window, start, end } of pending) {
      const record = summarizeWindow(observations, station, targetDate, window, start, end, now);
      const records = await load(targetDate);
      const index = records.findIndex((actual) => actual.stationId === station.id && actual.window === window);
      if (index >= 0) records[index] = record; else records.push(record);
      collected++;
    }
  } catch (error) {
    console.error(`${station.id}: ${error instanceof Error ? error.message : error}`);
  }
}

for (const [date, records] of stored) {
  if (!records.length) continue;
  records.sort((a, b) => a.stationId.localeCompare(b.stationId) || a.window.localeCompare(b.window));
  await writeJson(dataPath("actuals", `${date}.json`), records);
}
console.log(`Updated ${collected} observation windows.`);

function isComplete(actual: ActualRecord, station: Station): boolean {
  return actual.tempC !== null && (!station.reportsPrecipitation || actual.precipMm !== null)
    && actual.windSpeedMs != null && actual.windGustMs != null;
}
