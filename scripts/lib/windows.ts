import { HOUR_MS } from "./dates.js";
import type { HourlyForecast, WindowValues } from "./types.js";

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

// Reduces an hourly forecast to a window's extreme temperature and total precipitation.
// Temperature uses the hourly points from start through end inclusive; precipitation uses the hours that begin
// within [start, end), as do mean sustained wind and peak gust. A value is null unless every hour is covered.
export function summarizeForecast(hours: HourlyForecast[], kind: "day" | "overnight", start: Date, end: Date): WindowValues {
  const byTime = new Map(hours.map((hour) => [Date.parse(hour.time), hour]));
  const temps: number[] = [];
  const precip: number[] = [];
  const speeds: number[] = [];
  const gusts: number[] = [];
  let windSpeedComplete = true;
  let windGustComplete = true;
  let tempComplete = true;
  let precipComplete = true;
  for (let ms = start.getTime(); ms <= end.getTime(); ms += HOUR_MS) {
    const hour = byTime.get(ms);
    if (hour?.tempC == null) tempComplete = false; else temps.push(hour.tempC);
    if (ms < end.getTime()) {
      if (hour?.precipMm == null) precipComplete = false; else precip.push(hour.precipMm);
      if (hour?.windSpeedMs == null) windSpeedComplete = false; else speeds.push(hour.windSpeedMs);
      if (hour?.windGustMs == null) windGustComplete = false; else gusts.push(hour.windGustMs);
    }
  }
  return {
    tempC: tempComplete ? round(kind === "day" ? Math.max(...temps) : Math.min(...temps), 1) : null,
    precipMm: precipComplete ? round(precip.reduce((sum, value) => sum + value, 0), 2) : null,
    windSpeedMs: windSpeedComplete ? round(speeds.reduce((sum, value) => sum + value, 0) / speeds.length, 3) : null,
    windGustMs: windGustComplete ? round(Math.max(...gusts), 3) : null
  };
}
