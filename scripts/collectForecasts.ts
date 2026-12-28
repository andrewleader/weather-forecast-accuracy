import { addDays, HOUR_MS, localDate, windowBounds } from "./lib/dates.js";
import { fetchers, sources } from "./lib/providers.js";
import { dataPath, readJson, writeJson } from "./lib/storage.js";
import { loadStations } from "./lib/stations.js";
import type { ForecastHistory, ForecastRecord, HourlyForecast, Source, WindowKind } from "./lib/types.js";
import { summarizeForecast } from "./lib/windows.js";

// Forecasts are issued around 6pm local, so the 9am-5pm window of the issue date has already passed
// and lead 0 is only meaningful for the overnight window that starts at 8pm.
const leadDays = [0, 1, 2, 3, 5, 7];
const windows: WindowKind[] = ["day", "overnight"];

const now = new Date();
const stations = loadStations();
const records = new Map<string, ForecastRecord[]>();
let successes = 0;

for (const source of sources) {
  const histories = new Map<string, ForecastHistory>();
  for (const station of stations) {
    try {
      const hours = await fetchers[source](station);
      const issuedDate = localDate(now, station.timeZone);
      const history = histories.get(issuedDate) ?? { source, obtainedAt: now.toISOString(), issuedDate, stations: [] };
      history.stations.push(toColumns(station.id, hours));
      histories.set(issuedDate, history);
      for (const record of windowRecords(source, station.id, station.timeZone, issuedDate, hours)) {
        records.set(issuedDate, [...(records.get(issuedDate) ?? []), record]);
      }
      successes++;
    } catch (error) {
      console.error(`${source} / ${station.id}: ${error instanceof Error ? error.message : error}`);
    }
  }
  for (const [issuedDate, history] of histories) {
    const path = dataPath("forecast-history", issuedDate, `${source}.json`);
    const existing = await readJson<ForecastHistory | null>(path, null);
    const kept = existing?.stations.filter((entry) => !history.stations.some((fresh) => fresh.stationId === entry.stationId)) ?? [];
    await writeJson(path, { ...history, stations: [...kept, ...history.stations] }, undefined);
  }
}

for (const [issuedDate, fresh] of records) {
  const path = dataPath("forecasts", `${issuedDate}.json`);
  const existing = await readJson<ForecastRecord[]>(path, []);
  const replaced = new Set(fresh.map((record) => `${record.source}:${record.stationId}`));
  const kept = existing.filter((record) => !replaced.has(`${record.source}:${record.stationId}`));
  await writeJson(path, [...kept, ...fresh]);
}

console.log(`Collected ${successes} of ${sources.length * stations.length} station forecasts.`);
if (!successes) process.exitCode = 1;

function round(value: number | null): number | null {
  return value === null ? null : Math.round(value * 1000) / 1000;
}

function toColumns(stationId: string, hours: HourlyForecast[]): ForecastHistory["stations"][number] {
  const byTime = new Map(hours.filter((hour) => Date.parse(hour.time) >= now.getTime() - HOUR_MS).map((hour) => [Date.parse(hour.time), hour]));
  const times = [...byTime.keys()].sort((a, b) => a - b);
  const column = { stationId, start: times.length ? new Date(times[0]).toISOString() : "", tempC: [] as Array<number | null>, precipMm: [] as Array<number | null>, windSpeedMs: [] as Array<number | null>, windGustMs: [] as Array<number | null> };
  for (let ms = times[0]; ms <= times[times.length - 1]; ms += HOUR_MS) {
    column.tempC.push(byTime.get(ms)?.tempC ?? null);
    column.precipMm.push(round(byTime.get(ms)?.precipMm ?? null));
    column.windSpeedMs.push(round(byTime.get(ms)?.windSpeedMs ?? null));
    column.windGustMs.push(round(byTime.get(ms)?.windGustMs ?? null));
  }
  return column;
}

function windowRecords(source: Source, stationId: string, timeZone: string, issuedDate: string, hours: HourlyForecast[]): ForecastRecord[] {
  const result: ForecastRecord[] = [];
  for (const lead of leadDays) {
    const targetDate = addDays(issuedDate, lead);
    for (const window of windows) {
      const { start, end } = windowBounds(targetDate, window, timeZone);
      if (start <= now) continue;
      const values = summarizeForecast(hours, window, start, end);
      if (Object.values(values).every((value) => value == null)) continue;
      result.push({ stationId, source, issuedDate, targetDate, leadDays: lead, window, ...values });
    }
  }
  return result;
}
