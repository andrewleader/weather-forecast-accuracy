import type { ActualHour, Metric, ScoreBucket } from "./types.js";
import { HOUR_MS } from "./dates.js";

// In SI: ±3 °F, ±0.05 in, 0.01 in wet/dry threshold; wind allows ±25% or ±2 mph, whichever is larger.
export const tolerances = { tempC: 3 / 1.8, precipMm: 0.05 * 25.4, wetThresholdMm: 0.01 * 25.4, windRelative: 0.25, windMinMs: 2 * 0.44704 };
export const timingToleranceHours = 1;

const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;
const isWet = (mm: number) => mm >= tolerances.wetThresholdMm;

export interface RainHours {
  observedWet: number;
  // Observed wet hours with a forecast wet hour within the timing tolerance.
  detected: number;
  forecastWet: number;
  // Forecast wet hours with no observed wet hour within the timing tolerance.
  falseAlarms: number;
  // Average gap between forecast and observed running rainfall totals across the compared hours, in mm.
  cumulativeErrorMm: number | null;
}
export interface ScorePair { forecast: number; actual: number; hourly?: RainHours }

// Compares hourly rain for one period. The observed hour ending at `hourEnding` matches the forecast hour
// [end - 1h, end). Hours missing either value are left out entirely.
export function rainHours(series: { start: string; precipMm: Array<number | null> } | undefined, hours: ActualHour[], toleranceHours = timingToleranceHours): RainHours {
  const result: RainHours = { observedWet: 0, detected: 0, forecastWet: 0, falseAlarms: 0, cumulativeErrorMm: null };
  if (!series) return result;
  const first = Date.parse(series.start);
  const compared: Array<{ end: number; forecast: number; observed: number }> = [];
  for (const hour of hours) {
    if (hour.precipMm === null) continue;
    const end = Date.parse(hour.hourEnding);
    const forecast = series.precipMm[Math.round((end - HOUR_MS - first) / HOUR_MS)];
    if (forecast === null || forecast === undefined) continue;
    compared.push({ end, forecast, observed: hour.precipMm });
  }
  const near = (end: number, predicate: (entry: (typeof compared)[number]) => boolean) =>
    compared.some((entry) => Math.abs(entry.end - end) <= toleranceHours * HOUR_MS && predicate(entry));
  let forecastTotal = 0;
  let observedTotal = 0;
  let gap = 0;
  for (const entry of compared) {
    if (isWet(entry.observed)) { result.observedWet++; if (near(entry.end, (other) => isWet(other.forecast))) result.detected++; }
    if (isWet(entry.forecast)) { result.forecastWet++; if (!near(entry.end, (other) => isWet(other.observed))) result.falseAlarms++; }
    forecastTotal += entry.forecast;
    observedTotal += entry.observed;
    gap += Math.abs(forecastTotal - observedTotal);
  }
  if (compared.length) result.cumulativeErrorMm = gap / compared.length;
  return result;
}

export function score(metric: Metric, pairs: ScorePair[]): ScoreBucket {
  const errors = pairs.map(({ forecast, actual }) => forecast - actual);
  const toleranceFor = (actual: number) => metric === "temp" ? tolerances.tempC : metric === "precip" ? tolerances.precipMm : Math.max(tolerances.windMinMs, Math.abs(actual) * tolerances.windRelative);
  const bucket: ScoreBucket = {
    count: pairs.length,
    mae: round(errors.reduce((sum, error) => sum + Math.abs(error), 0) / pairs.length),
    bias: round(errors.reduce((sum, error) => sum + error, 0) / pairs.length),
    withinTolerancePct: round(errors.filter((error, index) => Math.abs(error) <= toleranceFor(pairs[index].actual) + 1e-9).length / pairs.length * 100, 1)
  };
  if (metric === "windSpeed" || metric === "windGust") {
    bucket.windToleranceMs = round(pairs.reduce((sum, pair) => sum + toleranceFor(pair.actual), 0) / pairs.length, 3);
  }
  if (metric === "precip") {
    bucket.wetDryHitPct = round(pairs.filter(({ forecast, actual }) => isWet(forecast) === isWet(actual)).length / pairs.length * 100, 1);
    const sum = (pick: (hourly: RainHours) => number) => pairs.reduce((total, pair) => total + (pair.hourly ? pick(pair.hourly) : 0), 0);
    bucket.rainHoursObserved = sum((hourly) => hourly.observedWet);
    bucket.rainHoursDetected = sum((hourly) => hourly.detected);
    bucket.rainHoursForecast = sum((hourly) => hourly.forecastWet);
    bucket.rainHoursFalseAlarm = sum((hourly) => hourly.falseAlarms);
    const gaps = pairs.flatMap((pair) => (pair.hourly?.cumulativeErrorMm != null ? [pair.hourly.cumulativeErrorMm] : []));
    if (gaps.length) bucket.cumulativeErrorMm = round(gaps.reduce((total, gap) => total + gap, 0) / gaps.length, 3);
  }
  return bucket;
}
