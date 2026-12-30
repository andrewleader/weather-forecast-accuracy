import { appleDeveloperToken } from "./apple.js";
import { HOUR_MS } from "./dates.js";
import { getJson, nwsHeaders } from "./http.js";
import type { HourlyForecast, Source, Station } from "./types.js";
import { windMs } from "./wind.js";

export const sources: Source[] = ["nws", "pirate-weather", "pirate-weather-ai", "pirate-weather-rrfs", "pirate-weather-rrfs-ai", "open-meteo", "apple-weather"];
export const sourceLabels: Record<Source, string> = { nws: "NOAA / NWS", "pirate-weather": "Pirate Weather", "pirate-weather-ai": "Pirate Weather AI", "pirate-weather-rrfs": "Pirate Weather RRFS", "pirate-weather-rrfs-ai": "Pirate Weather RRFS + AI", "open-meteo": "Open-Meteo", "apple-weather": "Apple Weather" };

const hourStart = (ms: number) => new Date(Math.floor(ms / HOUR_MS) * HOUR_MS).toISOString();

type HourValues = Omit<HourlyForecast, "time">;
const emptyHour = (): HourValues => ({ tempC: null, precipMm: null, windSpeedMs: null, windGustMs: null });

function toSeries(hours: Map<number, HourValues>): HourlyForecast[] {
  return [...hours.entries()].sort(([a], [b]) => a - b).map(([ms, value]) => ({ time: new Date(ms).toISOString(), ...value }));
}

export function parseDurationHours(duration: string): number {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(duration);
  if (!match) throw new Error(`Unsupported ISO-8601 duration: ${duration}`);
  return Number(match[1] ?? 0) * 24 + Number(match[2] ?? 0) + Number(match[3] ?? 0) / 60;
}

interface GridSeries { uom?: string; values: Array<{ validTime: string; value: number | null }> }

// NWS raw grid data has variable-length intervals (PT1H ... PT6H+). Temperature is held across an interval;
// precipitation (liquid-equivalent QPF) is spread evenly over it.
export function nwsHourly(temperature: GridSeries, precipitation: GridSeries, windSpeed?: GridSeries, windGust?: GridSeries): HourlyForecast[] {
  const hours = new Map<number, HourValues>();
  const slot = (ms: number) => { let value = hours.get(ms); if (!value) hours.set(ms, value = emptyHour()); return value; };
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
  if (windSpeed) expand(windSpeed, (ms, value) => { slot(ms).windSpeedMs = windMs(value, windSpeed.uom ?? ""); });
  if (windGust) expand(windGust, (ms, value) => { slot(ms).windGustMs = windMs(value, windGust.uom ?? ""); });
  return toSeries(hours);
}

async function nws(station: Station): Promise<HourlyForecast[]> {
  const point = await getJson<{ properties: { forecastGridData: string } }>(`https://api.weather.gov/points/${station.lat.toFixed(4)},${station.lng.toFixed(4)}`, nwsHeaders());
  const grid = await getJson<{ properties: { temperature: GridSeries; quantitativePrecipitation: GridSeries; windSpeed?: GridSeries; windGust?: GridSeries } }>(point.properties.forecastGridData, nwsHeaders());
  return nwsHourly(grid.properties.temperature, grid.properties.quantitativePrecipitation, grid.properties.windSpeed, grid.properties.windGust);
}

async function pirateWeather(station: Station, include?: "aimodels" | "rrfs" | "rrfs,aimodels"): Promise<HourlyForecast[]> {
  const key = process.env.PIRATE_WEATHER_API_KEY;
  if (!key) throw new Error("PIRATE_WEATHER_API_KEY is not set");
  // extend=hourly returns 168 hours instead of 48 so that longer lead times can be compared hourly.
  const url = `https://api.pirateweather.net/forecast/${key}/${station.lat},${station.lng}?units=si&extend=hourly&exclude=currently,minutely,daily,alerts${include ? `&include=${include}` : ""}`;
  const body = await getJson<{ hourly: { data: Array<{ time: number; temperature?: number; precipIntensity?: number; windSpeed?: number; windGust?: number }> } }>(url);
  const hours = new Map<number, HourValues>();
  for (const hour of body.hourly.data) {
    // precipIntensity is a liquid-equivalent rate in mm/h, so it equals the hourly accumulation.
    hours.set(Date.parse(hourStart(hour.time * 1000)), { tempC: hour.temperature ?? null, precipMm: hour.precipIntensity ?? null, windSpeedMs: hour.windSpeed ?? null, windGustMs: hour.windGust ?? null });
  }
  return toSeries(hours);
}

async function openMeteo(station: Station): Promise<HourlyForecast[]> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${station.lat}&longitude=${station.lng}&hourly=temperature_2m,precipitation,wind_speed_10m,wind_gusts_10m&wind_speed_unit=ms&forecast_days=9&timezone=GMT&timeformat=unixtime`;
  const body = await getJson<{ hourly: { time: number[]; temperature_2m: Array<number | null>; precipitation: Array<number | null>; wind_speed_10m: Array<number | null>; wind_gusts_10m: Array<number | null> } }>(url);
  const hours = new Map<number, HourValues>();
  body.hourly.time.forEach((time, index) => {
    const ms = time * 1000;
    const temp = hours.get(ms) ?? emptyHour();
    hours.set(ms, { ...temp, tempC: body.hourly.temperature_2m[index], windSpeedMs: body.hourly.wind_speed_10m[index] ?? null });
    // Open-Meteo precipitation is the sum over the *preceding* hour, so it belongs to the previous hour's start.
    const previous = hours.get(ms - HOUR_MS) ?? emptyHour();
    // Gusts, like precipitation, describe the preceding hour.
    hours.set(ms - HOUR_MS, { ...previous, precipMm: body.hourly.precipitation[index], windGustMs: body.hourly.wind_gusts_10m[index] ?? null });
  });
  return toSeries(hours);
}

async function appleWeather(station: Station): Promise<HourlyForecast[]> {
  // WeatherKit returns only 24 hours unless hourlyEnd is given; its hourly forecast extends 10 days.
  const start = new Date(Math.floor(Date.now() / HOUR_MS) * HOUR_MS);
  const end = new Date(start.getTime() + 240 * HOUR_MS);
  const stamp = (date: Date) => date.toISOString().replace(".000Z", "Z");
  const url = `https://weatherkit.apple.com/api/v1/weather/en/${station.lat}/${station.lng}?dataSets=forecastHourly&timezone=UTC&hourlyStart=${stamp(start)}&hourlyEnd=${stamp(end)}`;
  const body = await getJson<{ forecastHourly?: { hours: Array<{ forecastStart: string; temperature?: number; precipitationAmount?: number; windSpeed?: number; windGust?: number }> } }>(
    url, { Authorization: `Bearer ${appleDeveloperToken()}` });
  const hours = new Map<number, HourValues>();
  for (const hour of body.forecastHourly?.hours ?? []) {
    // precipitationAmount is the liquid-equivalent accumulation (mm) over the hour starting at forecastStart.
    hours.set(Date.parse(hour.forecastStart), { tempC: hour.temperature ?? null, precipMm: hour.precipitationAmount ?? null, windSpeedMs: windMs(hour.windSpeed, "wmoUnit:km_h-1"), windGustMs: windMs(hour.windGust, "wmoUnit:km_h-1") });
  }
  return toSeries(hours);
}

export const fetchers: Record<Source, (station: Station) => Promise<HourlyForecast[]>> = {
  nws,
  "pirate-weather": pirateWeather,
  "pirate-weather-ai": (station) => pirateWeather(station, "aimodels"),
  "pirate-weather-rrfs": (station) => pirateWeather(station, "rrfs"),
  "pirate-weather-rrfs-ai": (station) => pirateWeather(station, "rrfs,aimodels"),
  "open-meteo": openMeteo,
  "apple-weather": appleWeather
};
