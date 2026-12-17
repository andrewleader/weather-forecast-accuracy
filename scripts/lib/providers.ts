import { appleDeveloperToken } from "./apple.js";
import { HOUR_MS } from "./dates.js";
import { getJson, nwsHeaders } from "./http.js";
import type { HourlyForecast, Source, Station } from "./types.js";

export const sources: Source[] = ["nws", "pirate-weather", "open-meteo", "apple-weather"];
export const sourceLabels: Record<Source, string> = { nws: "NOAA / NWS", "pirate-weather": "Pirate Weather", "open-meteo": "Open-Meteo", "apple-weather": "Apple Weather" };

const hourStart = (ms: number) => new Date(Math.floor(ms / HOUR_MS) * HOUR_MS).toISOString();

function toSeries(hours: Map<number, { tempC: number | null; precipMm: number | null }>): HourlyForecast[] {
  return [...hours.entries()].sort(([a], [b]) => a - b).map(([ms, value]) => ({ time: new Date(ms).toISOString(), ...value }));
}

export function parseDurationHours(duration: string): number {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(duration);
  if (!match) throw new Error(`Unsupported ISO-8601 duration: ${duration}`);
  return Number(match[1] ?? 0) * 24 + Number(match[2] ?? 0) + Number(match[3] ?? 0) / 60;
}

interface GridSeries { values: Array<{ validTime: string; value: number | null }> }

// NWS raw grid data has variable-length intervals (PT1H ... PT6H+). Temperature is held across an interval;
// precipitation (liquid-equivalent QPF) is spread evenly over it.
export function nwsHourly(temperature: GridSeries, precipitation: GridSeries): HourlyForecast[] {
  const hours = new Map<number, { tempC: number | null; precipMm: number | null }>();
  const slot = (ms: number) => { let value = hours.get(ms); if (!value) hours.set(ms, value = { tempC: null, precipMm: null }); return value; };
  const expand = (series: GridSeries, apply: (ms: number, value: number, hoursInInterval: number) => void) => {
    for (const { validTime, value } of series.values) {
      if (value === null) continue;
      const [start, duration] = validTime.split("/");
      const length = Math.max(1, Math.round(parseDurationHours(duration)));
      const first = Date.parse(start);
      for (let index = 0; index < length; index++) apply(first + index * HOUR_MS, value, length);
    }
  };
  expand(temperature, (ms, value) => { slot(ms).tempC = value; });
  expand(precipitation, (ms, value, length) => { slot(ms).precipMm = value / length; });
  return toSeries(hours);
}

async function nws(station: Station): Promise<HourlyForecast[]> {
  const point = await getJson<{ properties: { forecastGridData: string } }>(`https://api.weather.gov/points/${station.lat.toFixed(4)},${station.lng.toFixed(4)}`, nwsHeaders());
  const grid = await getJson<{ properties: { temperature: GridSeries; quantitativePrecipitation: GridSeries } }>(point.properties.forecastGridData, nwsHeaders());
  return nwsHourly(grid.properties.temperature, grid.properties.quantitativePrecipitation);
}

async function pirateWeather(station: Station): Promise<HourlyForecast[]> {
  const key = process.env.PIRATE_WEATHER_API_KEY;
  if (!key) throw new Error("PIRATE_WEATHER_API_KEY is not set");
  // extend=hourly returns 168 hours instead of 48 so that longer lead times can be compared hourly.
  const url = `https://api.pirateweather.net/forecast/${key}/${station.lat},${station.lng}?units=si&extend=hourly&exclude=currently,minutely,daily,alerts`;
  const body = await getJson<{ hourly: { data: Array<{ time: number; temperature?: number; precipIntensity?: number }> } }>(url);
  const hours = new Map<number, { tempC: number | null; precipMm: number | null }>();
  for (const hour of body.hourly.data) {
    // precipIntensity is a liquid-equivalent rate in mm/h, so it equals the hourly accumulation.
    hours.set(Date.parse(hourStart(hour.time * 1000)), { tempC: hour.temperature ?? null, precipMm: hour.precipIntensity ?? null });
  }
  return toSeries(hours);
}

async function openMeteo(station: Station): Promise<HourlyForecast[]> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${station.lat}&longitude=${station.lng}&hourly=temperature_2m,precipitation&forecast_days=9&timezone=GMT&timeformat=unixtime`;
  const body = await getJson<{ hourly: { time: number[]; temperature_2m: Array<number | null>; precipitation: Array<number | null> } }>(url);
  const hours = new Map<number, { tempC: number | null; precipMm: number | null }>();
  body.hourly.time.forEach((time, index) => {
    const ms = time * 1000;
    const temp = hours.get(ms) ?? { tempC: null, precipMm: null };
    hours.set(ms, { ...temp, tempC: body.hourly.temperature_2m[index] });
    // Open-Meteo precipitation is the sum over the *preceding* hour, so it belongs to the previous hour's start.
    const previous = hours.get(ms - HOUR_MS) ?? { tempC: null, precipMm: null };
    hours.set(ms - HOUR_MS, { ...previous, precipMm: body.hourly.precipitation[index] });
  });
  return toSeries(hours);
}

async function appleWeather(station: Station): Promise<HourlyForecast[]> {
  // WeatherKit returns only 24 hours unless hourlyEnd is given; its hourly forecast extends 10 days.
  const start = new Date(Math.floor(Date.now() / HOUR_MS) * HOUR_MS);
  const end = new Date(start.getTime() + 240 * HOUR_MS);
  const stamp = (date: Date) => date.toISOString().replace(".000Z", "Z");
  const url = `https://weatherkit.apple.com/api/v1/weather/en/${station.lat}/${station.lng}?dataSets=forecastHourly&timezone=UTC&hourlyStart=${stamp(start)}&hourlyEnd=${stamp(end)}`;
  const body = await getJson<{ forecastHourly?: { hours: Array<{ forecastStart: string; temperature?: number; precipitationAmount?: number }> } }>(
    url, { Authorization: `Bearer ${appleDeveloperToken()}` });
  const hours = new Map<number, { tempC: number | null; precipMm: number | null }>();
  for (const hour of body.forecastHourly?.hours ?? []) {
    // precipitationAmount is the liquid-equivalent accumulation (mm) over the hour starting at forecastStart.
    hours.set(Date.parse(hour.forecastStart), { tempC: hour.temperature ?? null, precipMm: hour.precipitationAmount ?? null });
  }
  return toSeries(hours);
}

export const fetchers: Record<Source, (station: Station) => Promise<HourlyForecast[]>> = {
  nws,
  "pirate-weather": pirateWeather,
  "open-meteo": openMeteo,
  "apple-weather": appleWeather
};
