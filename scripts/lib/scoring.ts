import type { Metric, ScoreBucket } from "./types.js";

// ±3 °F, ±0.05 in, and the 0.01 in wet/dry threshold, expressed in SI.
export const tolerances = { tempC: 3 / 1.8, precipMm: 0.05 * 25.4, wetThresholdMm: 0.01 * 25.4 };

const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

export function score(metric: Metric, pairs: Array<{ forecast: number; actual: number }>): ScoreBucket {
  const errors = pairs.map(({ forecast, actual }) => forecast - actual);
  const tolerance = metric === "temp" ? tolerances.tempC : tolerances.precipMm;
  const bucket: ScoreBucket = {
    count: pairs.length,
    mae: round(errors.reduce((sum, error) => sum + Math.abs(error), 0) / pairs.length),
    bias: round(errors.reduce((sum, error) => sum + error, 0) / pairs.length),
    withinTolerancePct: round(errors.filter((error) => Math.abs(error) <= tolerance + 1e-9).length / pairs.length * 100, 1)
  };
  if (metric === "precip") {
    const wet = (value: number) => value >= tolerances.wetThresholdMm;
    bucket.wetDryHitPct = round(pairs.filter(({ forecast, actual }) => wet(forecast) === wet(actual)).length / pairs.length * 100, 1);
  }
  return bucket;
}
