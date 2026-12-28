import { HOUR_MS } from "./dates.js";
import { getJson, nwsHeaders } from "./http.js";
import type { ActualHour, ActualRecord, Station, WindowKind } from "./types.js";
import { windMs } from "./wind.js";

export interface Observation {
  time: number;
  tempC: number | null;
  precip1hMm: number | null;
  precip3hMm: number | null;
  precip6hMm: number | null;
  windSpeedMs?: number | null;
  windGustMs?: number | null;
}

interface ObservationPage {
  features: Array<{ properties: {
    timestamp: string;
    temperature?: { value: number | null };
    precipitationLastHour?: { value: number | null };
    precipitationLast3Hours?: { value: number | null };
    precipitationLast6Hours?: { value: number | null };
    windSpeed?: { value: number | null; unitCode: string };
    windGust?: { value: number | null; unitCode: string };
  } }>;
  pagination?: { next?: string };
}

const iso = (date: Date) => date.toISOString().replace(".000Z", "Z");

export async function fetchObservations(stationId: string, start: Date, end: Date): Promise<Observation[]> {
  const observations: Observation[] = [];
  let url: string | undefined = `https://api.weather.gov/stations/${stationId}/observations?start=${iso(start)}&end=${iso(end)}&limit=500`;
  for (let page = 0; url && page < 20; page++) {
    const body: ObservationPage = await getJson<ObservationPage>(url, nwsHeaders());
    for (const { properties } of body.features) {
      observations.push({
        time: Date.parse(properties.timestamp),
        tempC: properties.temperature?.value ?? null,
        precip1hMm: properties.precipitationLastHour?.value ?? null,
        precip3hMm: properties.precipitationLast3Hours?.value ?? null,
        precip6hMm: properties.precipitationLast6Hours?.value ?? null,
        windSpeedMs: windMs(properties.windSpeed?.value, properties.windSpeed?.unitCode ?? ""),
        windGustMs: windMs(properties.windGust?.value, properties.windGust?.unitCode ?? "")
      });
    }
    url = body.pagination?.next;
  }
  return observations;
}

// Reports belong to the hour ending at the next routine METAR (routine reports fall between :50 and :59),
// so an observation at :00-:49 is a running total for the hour that ends later that clock hour.
// The key is the epoch hour in which that report-hour nominally ends (a :53 report ends the previous hour's span).
export const reportHour = (time: number) => Math.ceil((time - 59 * 60_000) / HOUR_MS) + 1;

// Hourly liquid precipitation keyed by `reportHour`.
// Routine METARs carry a full-hour `P` group; specials carry the running total since the last
// routine report, so the largest value within an hour is that hour's total. Hours with observations but no
// `P` group were dry, unless a 3- or 6-hour total says otherwise, in which case the unaccounted remainder
// is spread over the hours that had no hourly value.
export function hourlyPrecipitation(observations: Observation[]): Map<number, number> {
  const hourOf = (time: number) => reportHour(time);
  const totals = new Map<number, number>();
  const seen = new Set<number>();
  for (const observation of observations) {
    const hour = hourOf(observation.time);
    seen.add(hour);
    if (observation.precip1hMm !== null) totals.set(hour, Math.max(totals.get(hour) ?? 0, observation.precip1hMm));
  }
  const spans: Array<{ endHour: number; hours: number; total: number }> = [];
  for (const observation of observations) {
    if (observation.precip3hMm !== null) spans.push({ endHour: hourOf(observation.time), hours: 3, total: observation.precip3hMm });
  }
  for (const observation of observations) {
    if (observation.precip6hMm !== null) spans.push({ endHour: hourOf(observation.time), hours: 6, total: observation.precip6hMm });
  }
  for (const { endHour, hours, total } of spans) {
    const covered = Array.from({ length: hours }, (_, index) => endHour - index);
    const unknown = covered.filter((hour) => !totals.has(hour));
    if (!unknown.length) continue;
    const known = covered.reduce((sum, hour) => sum + (totals.get(hour) ?? 0), 0);
    const share = Math.max(0, total - known) / unknown.length;
    for (const hour of unknown) totals.set(hour, share);
  }
  for (const hour of seen) if (!totals.has(hour)) totals.set(hour, 0);
  return totals;
}

export const MIN_COVERAGE = 0.75;
const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

export function summarizeWindow(
  observations: Observation[],
  station: Pick<Station, "id" | "reportsPrecipitation">,
  targetDate: string,
  window: WindowKind,
  start: Date,
  end: Date,
  obtainedAt: Date
): ActualRecord {
  const startMs = start.getTime();
  const endMs = end.getTime();
  const slots = Math.round((endMs - startMs) / HOUR_MS);
  const hourly = hourlyPrecipitation(observations);
  const firstHour = Math.round(startMs / HOUR_MS);
  const hours: ActualHour[] = Array.from({ length: slots }, (_, index) => ({
    hourEnding: new Date(startMs + (index + 1) * HOUR_MS).toISOString(),
    tempMinC: null,
    tempMaxC: null,
    windSpeedMs: null,
    windGustMs: null,
    precipMm: station.reportsPrecipitation && hourly.has(firstHour + index + 1) ? round(hourly.get(firstHour + index + 1)!, 2) : null,
    observations: 0
  }));
  const speedSamples = hours.map(() => [] as number[]);
  let observationCount = 0;
  for (const observation of observations) {
    if (observation.time < startMs || observation.time > endMs) continue;
    observationCount++;
    const slot = hours[Math.min(Math.floor((observation.time - startMs) / HOUR_MS), slots - 1)];
    slot.observations++;
    // Wind describes the hour itself, excluding a report exactly at the next window's start.
    if (observation.time < endMs) {
      if (observation.windSpeedMs != null) speedSamples[Math.floor((observation.time - startMs) / HOUR_MS)].push(observation.windSpeedMs);
      if (observation.windGustMs != null) slot.windGustMs = Math.max(slot.windGustMs ?? -Infinity, observation.windGustMs);
    }
    if (observation.tempC === null) continue;
    slot.tempMinC = Math.min(slot.tempMinC ?? Infinity, observation.tempC);
    slot.tempMaxC = Math.max(slot.tempMaxC ?? -Infinity, observation.tempC);
  }
  hours.forEach((hour, index) => {
    const samples = speedSamples[index];
    if (samples.length) hour.windSpeedMs = samples.reduce((sum, value) => sum + value, 0) / samples.length;
  });
  const windSpeeds = hours.flatMap((hour) => hour.windSpeedMs == null ? [] : [hour.windSpeedMs]);
  const windGusts = hours.flatMap((hour) => hour.windGustMs == null ? [] : [hour.windGustMs]);
  const windSpeedCoverage = windSpeeds.length / slots;
  const windGustCoverage = windGusts.length / slots;
  const windSpeedMs = windSpeedCoverage >= MIN_COVERAGE ? round(windSpeeds.reduce((sum, value) => sum + value, 0) / windSpeeds.length, 3) : null;
  const windGustMs = windGustCoverage >= MIN_COVERAGE ? round(Math.max(...windGusts), 3) : null;
  const tempHours = hours.filter((hour) => hour.tempMaxC !== null);
  const tempCoverage = tempHours.length / slots;
  const extremes = tempHours.map((hour) => (window === "day" ? hour.tempMaxC : hour.tempMinC) as number);
  const tempC = tempCoverage >= MIN_COVERAGE ? round(window === "day" ? Math.max(...extremes) : Math.min(...extremes), 1) : null;

  let precipMm: number | null = null;
  let precipCoverage: number | null = null;
  if (station.reportsPrecipitation) {
    const precipHours = hours.filter((hour) => hour.precipMm !== null);
    precipCoverage = precipHours.length / slots;
    if (precipCoverage >= MIN_COVERAGE) precipMm = round(precipHours.reduce((sum, hour) => sum + hour.precipMm!, 0), 2);
  }
  return {
    stationId: station.id,
    targetDate,
    window,
    startsAt: start.toISOString(),
    endsAt: end.toISOString(),
    obtainedAt: obtainedAt.toISOString(),
    tempC,
    precipMm,
    windSpeedMs,
    windGustMs,
    windSpeedCoveragePct: round(windSpeedCoverage * 100, 1),
    windGustCoveragePct: round(windGustCoverage * 100, 1),
    tempCoveragePct: round(tempCoverage * 100, 1),
    precipCoveragePct: precipCoverage === null ? null : round(precipCoverage * 100, 1),
    observationCount,
    hours
  };
}
