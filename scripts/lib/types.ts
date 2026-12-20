export type Source = "nws" | "pirate-weather" | "open-meteo" | "apple-weather";
export type WindowKind = "day" | "overnight";
export type Metric = "temp" | "precip";

export interface Station {
  id: string;
  label: string;
  lat: number;
  lng: number;
  timeZone: string;
  reportsPrecipitation: boolean;
}

// `time` is the UTC start of the hour. `precipMm` is liquid-equivalent precipitation over [time, time + 1h).
export interface HourlyForecast {
  time: string;
  tempC: number | null;
  precipMm: number | null;
}

// Hourly series stored as parallel arrays starting at `start`, one entry per consecutive hour, to keep git history small.
export interface ForecastHistory {
  source: Source;
  obtainedAt: string;
  issuedDate: string;
  stations: Array<{ stationId: string; start: string; tempC: Array<number | null>; precipMm: Array<number | null> }>;
}

export interface ForecastRecord {
  stationId: string;
  source: Source;
  issuedDate: string;
  targetDate: string;
  leadDays: number;
  window: WindowKind;
  // High temperature for the day window, low temperature for the overnight window.
  tempC: number | null;
  precipMm: number | null;
}

export interface ActualHour {
  hourEnding: string;
  tempMinC: number | null;
  tempMaxC: number | null;
  precipMm: number | null;
  observations: number;
}

export interface ActualRecord {
  stationId: string;
  targetDate: string;
  window: WindowKind;
  startsAt: string;
  endsAt: string;
  obtainedAt: string;
  tempC: number | null;
  precipMm: number | null;
  tempCoveragePct: number;
  precipCoveragePct: number | null;
  observationCount: number;
  hours: ActualHour[];
}

export interface ScoreBucket {
  count: number;
  mae: number;
  bias: number;
  withinTolerancePct: number;
  wetDryHitPct?: number;
  // Rain hours (wet = at least the wet threshold), summed over all comparisons. Observed rain hours caught by a
  // forecast within the timing tolerance, and forecast rain hours with no observed rain within it (false alarms).
  rainHoursObserved?: number;
  rainHoursDetected?: number;
  rainHoursForecast?: number;
  rainHoursFalseAlarm?: number;
  // Average gap between forecast and observed running rainfall totals (mm), averaged over comparisons.
  cumulativeErrorMm?: number;
}

export type LeadScores = Record<string, ScoreBucket>;
export type WindowScores = Partial<Record<WindowKind, Partial<Record<Metric, LeadScores>>>>;

export interface SourceScores {
  overall: WindowScores;
  locations: Record<string, { label: string; scores: WindowScores }>;
}

export interface ScoreSummary {
  generatedAt: string;
  tolerances: { tempC: number; precipMm: number; wetThresholdMm: number; timingToleranceHours: number };
  sources: Partial<Record<Source, SourceScores>>;
}

export interface ForecastDaySummary {
  generatedAt: string;
  stations: Array<{ id: string; label: string; timeZone: string }>;
  days: Array<{
    issuedDate: string;
    targetDate: string;
    rows: Array<{
      stationId: string;
      label: string;
      window: WindowKind;
      leadDays: number;
      actual: { tempC: number | null; precipMm: number | null };
      forecasts: Partial<Record<Source, { tempC: number | null; precipMm: number | null }>>;
    }>;
  }>;
}
