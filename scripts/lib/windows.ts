import { HOUR_MS } from "./dates.js";
import type { HourlyForecast } from "./types.js";

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

// Reduces an hourly forecast to a window's extreme temperature and total precipitation.
// Temperature uses the hourly points from start through end inclusive; precipitation uses the hours that begin
// within [start, end). A value is null unless the forecast covers every hour of the window.
export function summarizeForecast(hours: HourlyForecast[], kind: "day" | "overnight", start: Date, end: Date): { tempC: number | null; precipMm: number | null } {
  const byTime = new Map(hours.map((hour) => [Date.parse(hour.time), hour]));
  const temps: number[] = [];
  const precip: number[] = [];
  let tempComplete = true;
  let precipComplete = true;
  for (let ms = start.getTime(); ms <= end.getTime(); ms += HOUR_MS) {
    const hour = byTime.get(ms);
    if (hour?.tempC == null) tempComplete = false; else temps.push(hour.tempC);
    if (ms < end.getTime()) {
      if (hour?.precipMm == null) precipComplete = false; else precip.push(hour.precipMm);
    }
  }
  return {
    tempC: tempComplete ? round(kind === "day" ? Math.max(...temps) : Math.min(...temps), 1) : null,
    precipMm: precipComplete ? round(precip.reduce((sum, value) => sum + value, 0), 2) : null
  };
}
