export type Source = "nws" | "pirate-weather" | "pirate-weather-ai" | "pirate-weather-rrfs" | "pirate-weather-rrfs-ai" | "open-meteo" | "apple-weather";
export type WindowKind = "day" | "overnight";
export type Metric = "temp" | "precip" | "windSpeed" | "windGust";

// Optional wind fields keep pre-wind archives readable; missing values are never treated as calm.
export interface WindowValues {
  // High temperature for a day window, low for overnight; wind is mean sustained speed and peak gust.
  tempC: number | null;
  precipMm: number | null;
  windSpeedMs?: number | null;
  windGustMs?: number | null;
}

export interface Station {
  id: string;
  label: string;
  lat: number;
  lng: number;
  timeZone: string;
  reportsPrecipitation: boolean;
}

// `time` is the UTC start of the hour. `precipMm` is liquid-equivalent precipitation over [time, time + 1h).
export interface HourlyForecast extends WindowValues {
  time: string;
}

// Hourly series stored as parallel arrays starting at `start`, one entry per consecutive hour, to keep git history small.
export interface ForecastHistory {
  source: Source;
  obtainedAt: string;
  issuedDate: string;
  stations: Array<{ stationId: string; start: string; tempC: Array<number | null>; precipMm: Array<number | null>; windSpeedMs?: Array<number | null>; windGustMs?: Array<number | null> }>;
}

export interface ForecastRecord extends WindowValues {
  stationId: string;
  source: Source;
  issuedDate: string;
  targetDate: string;
  leadDays: number;
  window: WindowKind;
}

export interface ActualHour {
  hourEnding: string;
  tempMinC: number | null;
  tempMaxC: number | null;
  precipMm: number | null;
  windSpeedMs?: number | null;
  windGustMs?: number | null;
  observations: number;
}

export interface ActualRecord extends WindowValues {
  stationId: string;
  targetDate: string;
  window: WindowKind;
  startsAt: string;
  endsAt: string;
  obtainedAt: string;
  tempCoveragePct: number;
  precipCoveragePct: number | null;
  windSpeedCoveragePct?: number;
  windGustCoveragePct?: number;
  observationCount: number;
  hours: ActualHour[];
}

export interface ScoreBucket {
  count: number;
  mae: number;
  bias: number;
  withinTolerancePct: number;
  // Mean per-comparison wind tolerance (m/s), for shading aggregate error cells.
  windToleranceMs?: number;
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
  tolerances: { tempC: number; precipMm: number; wetThresholdMm: number; timingToleranceHours: number; windRelative: number; windMinMs: number };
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
      actual: WindowValues;
      forecasts: Partial<Record<Source, WindowValues>>;
    }>;
  }>;
}
