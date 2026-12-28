import { rainHours, score, timingToleranceHours, tolerances, type ScorePair } from "./lib/scoring.js";
import { dataPath, readJson, readJsonDirectory, writeJson } from "./lib/storage.js";
import { loadStations } from "./lib/stations.js";
import type { ActualRecord, ForecastDaySummary, ForecastHistory, ForecastRecord, Metric, ScoreSummary, Source, SourceScores, WindowScores, WindowValues } from "./lib/types.js";

const MAX_DETAIL_ISSUE_DATES = 60;
const stations = new Map(loadStations().map((station) => [station.id, station]));
const forecasts = (await readJsonDirectory<ForecastRecord[]>(dataPath("forecasts"))).flat();
const actuals = new Map((await readJsonDirectory<ActualRecord[]>(dataPath("actuals"))).flat()
  .map((actual) => [`${actual.stationId}:${actual.targetDate}:${actual.window}`, actual]));
const metrics: Metric[] = ["temp", "precip", "windSpeed", "windGust"];
const value = (record: WindowValues, metric: Metric) => record[metric === "temp" ? "tempC" : metric === "precip" ? "precipMm" : metric === "windSpeed" ? "windSpeedMs" : "windGustMs"] ?? null;
const values = (record: WindowValues): WindowValues => ({ tempC: record.tempC, precipMm: record.precipMm, windSpeedMs: record.windSpeedMs ?? null, windGustMs: record.windGustMs ?? null });
const histories = new Map<string, ForecastHistory | null>();
async function historyFor(issuedDate: string, source: Source): Promise<ForecastHistory | null> {
  const key = `${issuedDate}/${source}`;
  if (!histories.has(key)) histories.set(key, await readJson<ForecastHistory | null>(dataPath("forecast-history", issuedDate, `${source}.json`), null));
  return histories.get(key)!;
}

const groups = new Map<string, ScorePair[]>();
const sources: ScoreSummary["sources"] = {};
for (const forecast of forecasts) {
  const actual = actuals.get(`${forecast.stationId}:${forecast.targetDate}:${forecast.window}`);
  if (!actual) continue;
  for (const metric of metrics) {
    const forecastValue = value(forecast, metric);
    const actualValue = value(actual, metric);
    if (forecastValue === null || actualValue === null) continue;
    const pair: ScorePair = { forecast: forecastValue, actual: actualValue };
    if (metric === "precip") {
      const series = (await historyFor(forecast.issuedDate, forecast.source))?.stations.find((entry) => entry.stationId === forecast.stationId);
      pair.hourly = rainHours(series, actual.hours);
    }
    for (const scope of ["overall", forecast.stationId]) {
      const key = [forecast.source, scope, forecast.window, metric, forecast.leadDays].join("|");
      groups.set(key, [...(groups.get(key) ?? []), pair]);
    }
  }
}
for (const [key, pairs] of groups) {
  const [source, scope, window, metric, lead] = key.split("|") as [Source, string, "day" | "overnight", Metric, string];
  const sourceScores: SourceScores = (sources[source] ??= { overall: {}, locations: {} });
  let target: WindowScores = sourceScores.overall;
  if (scope !== "overall") {
    target = (sourceScores.locations[scope] ??= { label: stations.get(scope)?.label ?? scope, scores: {} }).scores;
  }
  ((target[window] ??= {})[metric] ??= {})[lead] = score(metric, pairs);
}
await writeJson(dataPath("scores", "summary.json"), { generatedAt: new Date().toISOString(), tolerances: { ...tolerances, timingToleranceHours }, sources } satisfies ScoreSummary);

const dayMap = new Map<string, ForecastDaySummary["days"][number]>();
for (const forecast of forecasts) {
  const actual = actuals.get(`${forecast.stationId}:${forecast.targetDate}:${forecast.window}`);
  if (!actual) continue;
  const day = dayMap.get(`${forecast.issuedDate}|${forecast.targetDate}`) ?? { issuedDate: forecast.issuedDate, targetDate: forecast.targetDate, rows: [] };
  let row = day.rows.find((entry) => entry.stationId === forecast.stationId && entry.window === forecast.window);
  if (!row) {
    row = { stationId: forecast.stationId, label: stations.get(forecast.stationId)?.label ?? forecast.stationId, window: forecast.window, leadDays: forecast.leadDays, actual: values(actual), forecasts: {} };
    day.rows.push(row);
  }
  row.forecasts[forecast.source] = values(forecast);
  dayMap.set(`${forecast.issuedDate}|${forecast.targetDate}`, day);
}
const issueDates = [...new Set([...dayMap.values()].map((day) => day.issuedDate))].sort().reverse().slice(0, MAX_DETAIL_ISSUE_DATES);
const days = [...dayMap.values()]
  .filter((day) => issueDates.includes(day.issuedDate))
  .sort((a, b) => b.issuedDate.localeCompare(a.issuedDate) || a.targetDate.localeCompare(b.targetDate));
for (const day of days) day.rows.sort((a, b) => a.label.localeCompare(b.label) || a.window.localeCompare(b.window));
const stationList = [...stations.values()].map(({ id, label, timeZone }) => ({ id, label, timeZone }));
await writeJson(dataPath("details", "forecast-days.json"), { generatedAt: new Date().toISOString(), stations: stationList, days } satisfies ForecastDaySummary, undefined);
console.log(`Scored ${forecasts.length} forecast records; ${days.length} forecast days with observations.`);
