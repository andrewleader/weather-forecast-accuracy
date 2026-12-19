import type { ActualHour, Metric, ScoreBucket } from "./types.js";
import { HOUR_MS } from "./dates.js";

// ±3 °F, ±0.05 in, and the 0.01 in wet/dry threshold, expressed in SI.
export const tolerances = { tempC: 3 / 1.8, precipMm: 0.05 * 25.4, wetThresholdMm: 0.01 * 25.4 };

const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;
const isWet = (mm: number) => mm >= tolerances.wetThresholdMm;

export interface HourlyWetDry { hits: number; total: number }
export interface ScorePair { forecast: number; actual: number; hourly?: HourlyWetDry }

// Counts the observed hours (hour ending at `hourEnding`) where the forecast hour [end - 1h, end) agreed with
// the observation on wet versus dry. Hours missing either value are not counted.
export function hourlyWetDry(series: { start: string; precipMm: Array<number | null> } | undefined, hours: ActualHour[]): HourlyWetDry {
  const result = { hits: 0, total: 0 };
  if (!series) return result;
  const first = Date.parse(series.start);
  for (const hour of hours) {
    if (hour.precipMm === null) continue;
    const forecast = series.precipMm[Math.round((Date.parse(hour.hourEnding) - HOUR_MS - first) / HOUR_MS)];
    if (forecast === null || forecast === undefined) continue;
    result.total++;
    if (isWet(forecast) === isWet(hour.precipMm)) result.hits++;
  }
  return result;
}

export function score(metric: Metric, pairs: ScorePair[]): ScoreBucket {
  const errors = pairs.map(({ forecast, actual }) => forecast - actual);
  const tolerance = metric === "temp" ? tolerances.tempC : tolerances.precipMm;
  const bucket: ScoreBucket = {
    count: pairs.length,
    mae: round(errors.reduce((sum, error) => sum + Math.abs(error), 0) / pairs.length),
    bias: round(errors.reduce((sum, error) => sum + error, 0) / pairs.length),
    withinTolerancePct: round(errors.filter((error) => Math.abs(error) <= tolerance + 1e-9).length / pairs.length * 100, 1)
  };
  if (metric === "precip") {
    bucket.wetDryHitPct = round(pairs.filter(({ forecast, actual }) => isWet(forecast) === isWet(actual)).length / pairs.length * 100, 1);
    bucket.hourlyWetDryHits = pairs.reduce((sum, pair) => sum + (pair.hourly?.hits ?? 0), 0);
    bucket.hourlyWetDryTotal = pairs.reduce((sum, pair) => sum + (pair.hourly?.total ?? 0), 0);
  }
  return bucket;
}
