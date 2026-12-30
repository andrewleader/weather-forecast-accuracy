const HOUR = 3_600_000;
const SOURCES = [["nws", "NOAA / NWS"], ["pirate-weather", "Pirate Weather"], ["pirate-weather-ai", "Pirate Weather AI"], ["pirate-weather-rrfs", "Pirate Weather RRFS"], ["pirate-weather-rrfs-ai", "Pirate Weather RRFS + AI"], ["open-meteo", "Open-Meteo"], ["apple-weather", "Apple Weather"]];
const WINDOWS = { day: "Daytime 9am-5pm", overnight: "Overnight 8pm-8am" };

// Differences are shown in the display units; `scale` is the difference at which the color is fully saturated.
const METRICS = {
  temp: {
    convert: (celsius) => celsius * 1.8 + 32,
    format: (value) => `${value.toFixed(1)}\u00b0F`,
    digits: 1, scale: 6, over: "#d6452f", under: "#2f6fd6",
    legend: ["Forecast colder than observed", "Forecast warmer than observed"],
    unit: "\u00b0F"
  },
  precip: {
    convert: (mm) => mm / 25.4,
    format: (value) => `${value.toFixed(2)} in`,
    digits: 2, scale: 0.05, over: "#1c8f87", under: "#d98a1f",
    legend: ["Forecast drier than observed", "Forecast wetter than observed"],
    unit: " in"
  },
  windSpeed: {
    convert: (ms) => ms / 0.44704,
    format: (value) => `${value.toFixed(1)} mph`,
    digits: 1, scale: 5, over: "#d6452f", under: "#2f6fd6",
    legend: ["Forecast wind weaker than observed", "Forecast wind stronger than observed"],
    unit: " mph"
  },
  windGust: {
    convert: (ms) => ms / 0.44704,
    format: (value) => `${value.toFixed(1)} mph`,
    digits: 1, scale: 5, over: "#d6452f", under: "#2f6fd6",
    legend: ["Forecast gust weaker than observed", "Forecast gust stronger than observed"],
    unit: " mph"
  }
};

const el = (id) => document.getElementById(id);
const selects = { issued: el("issued-date"), target: el("target-date"), station: el("station"), period: el("period"), metric: el("metric") };
const cache = new Map();
let summary;

const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const setOptions = (select, options) => {
  const previous = select.value;
  select.innerHTML = options.map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join("");
  if (options.some(([value]) => value === previous)) select.value = previous;
};

function load(url) {
  if (!cache.has(url)) cache.set(url, fetch(url).then((response) => (response.ok ? response.json() : null)).catch(() => null));
  return cache.get(url);
}

const timeZoneOf = (stationId) => summary.stations?.find((station) => station.id === stationId)?.timeZone ?? "UTC";
function hourLabel(ms, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "numeric", hour12: true }).formatToParts(new Date(ms));
  const part = (type) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("weekday")} ${part("hour")} ${part("dayPeriod")}`;
}

function forecastAt(series, ms, key) {
  if (!series) return null;
  const index = Math.round((ms - Date.parse(series.start)) / HOUR);
  return series[key]?.[index] ?? null;
}

function signed(value, digits) {
  const rounded = Number(value.toFixed(digits));
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(digits)}`;
}

function heatStyle(metric, difference) {
  const spec = METRICS[metric];
  if (Number(difference.toFixed(spec.digits)) === 0) return "";
  const percent = Math.round(Math.min(Math.abs(difference) / spec.scale, 1) * 70);
  return ` style="--heat:${difference > 0 ? spec.over : spec.under};--pct:${percent}%"`;
}

// `forecast` and `observed` are display-unit numbers or null.
function cell(metric, forecast, observed) {
  const spec = METRICS[metric];
  if (forecast === null) return '<td class="na">&mdash;</td>';
  if (observed === null) return `<td>${spec.format(forecast)}</td>`;
  const difference = forecast - observed;
  return `<td class="heat"${heatStyle(metric, difference)}><span class="val">${spec.format(forecast)}</span><span class="delta">${signed(difference, spec.digits)}${spec.unit}</span></td>`;
}

const convertOrNull = (metric, value) => (value === null || value === undefined ? null : METRICS[metric].convert(value));

async function render() {
  const { issued, target, station, period, metric } = Object.fromEntries(Object.entries(selects).map(([key, select]) => [key, select.value]));
  const status = el("hourly-status");
  const day = summary.days.find((entry) => entry.issuedDate === issued && entry.targetDate === target);
  const row = day?.rows.find((entry) => entry.stationId === station && entry.window === period);
  if (!row) return;
  status.textContent = "Loading hourly data...";
  const [actuals, ...histories] = await Promise.all([load(`data/actuals/${target}.json`), ...SOURCES.map(([source]) => load(`data/forecast-history/${issued}/${source}.json`))]);
  const actual = actuals?.find((entry) => entry.stationId === station && entry.window === period);
  const series = histories.map((history) => history?.stations?.find((entry) => entry.stationId === station) ?? null);
  const timeZone = timeZoneOf(station);
  const key = { temp: "tempC", precip: "precipMm", windSpeed: "windSpeedMs", windGust: "windGustMs" }[metric];

  const hours = (actual?.hours ?? []).map((hour) => {
    const end = Date.parse(hour.hourEnding);
    let observedRaw = null;
    // Observed temperature is the midpoint of the hour's lowest and highest reading (usually a single reading).
    if (metric === "temp" && hour.tempMinC !== null && hour.tempMaxC !== null) observedRaw = (hour.tempMinC + hour.tempMaxC) / 2;
    if (metric === "precip") observedRaw = hour.precipMm;
    if (metric === "windSpeed" || metric === "windGust") observedRaw = hour[key] ?? null;
    // Temperature uses the end instant; precipitation and wind use the hour beginning one hour earlier.
    const at = metric === "temp" ? end : end - HOUR;
    return { end, observed: convertOrNull(metric, observedRaw), forecasts: series.map((entry) => convertOrNull(metric, forecastAt(entry, at, key))) };
  });

  el("hourly-head").innerHTML = `<tr><th>Hour ending</th><th>Observed</th>${SOURCES.map(([, label]) => `<th>${esc(label)}</th>`).join("")}</tr>`;
  el("hourly-rows").innerHTML = hours.map((hour) => `<tr><th>${esc(hourLabel(hour.end, timeZone))}</th>${hour.observed === null ? '<td class="na">&mdash;</td>' : `<td class="observed">${METRICS[metric].format(hour.observed)}</td>`}${hour.forecasts.map((value) => cell(metric, value, hour.observed)).join("")}</tr>`).join("");

  const errors = SOURCES.map((_, index) => hours.filter((hour) => hour.observed !== null && hour.forecasts[index] !== null).map((hour) => hour.forecasts[index] - hour.observed));
  const spec = METRICS[metric];
  const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const statRow = (label, format) => `<tr><th>${label}</th><td></td>${errors.map((values) => `<td>${values.length ? format(values) : "&mdash;"}</td>`).join("")}</tr>`;
  const summaryLabel = metric === "precip" ? "Period total" : metric === "windSpeed" ? "Period average wind" : metric === "windGust" ? "Period maximum gust" : period === "day" ? "Period high" : "Period low";
  const summaryObserved = convertOrNull(metric, row.actual[key]);
  const summaryCells = SOURCES.map(([source]) => cell(metric, convertOrNull(metric, row.forecasts[source]?.[key] ?? null), summaryObserved)).join("");
  el("hourly-foot").innerHTML =
    `<tr class="summary-row"><th>${summaryLabel}</th>${summaryObserved === null ? '<td class="na">&mdash;</td>' : `<td class="observed">${spec.format(summaryObserved)}</td>`}${summaryCells}</tr>` +
    statRow("Average hourly error", (values) => `${average(values.map(Math.abs)).toFixed(spec.digits)}${spec.unit}`) +
    statRow("Hourly tendency", (values) => `${signed(average(values), spec.digits)}${spec.unit}`);

  el("legend").hidden = false;
  el("legend-low").textContent = `${spec.legend[0]} (${spec.scale}${spec.unit} or more)`;
  el("legend-high").textContent = `${spec.legend[1]} (${spec.scale}${spec.unit} or more)`;
  el("legend-bar").style.background = `linear-gradient(90deg, color-mix(in srgb, ${spec.under} 70%, #fff), #fff, color-mix(in srgb, ${spec.over} 70%, #fff))`;

  const noObserved = !hours.some((hour) => hour.observed !== null);
  const missing = SOURCES.filter((_, index) => !histories[index]).map(([, label]) => label);
  status.textContent = `${row.label}, ${WINDOWS[period].toLowerCase()} on ${target}, forecast obtained ${issued} (${row.leadDays} day${row.leadDays === 1 ? "" : "s"} ahead).` +
    (noObserved ? ` This station reported no hourly ${{ temp: "temperature", precip: "precipitation", windSpeed: "wind speed", windGust: "gusts" }[metric]} for this period, so only forecasts are shown.` : "") +
    (missing.length ? ` No stored forecast from ${missing.join(", ")}.` : "");
  el("hourly-notes").textContent = metric === "temp"
    ? "Each hour compares the forecast temperature at the end of the hour with the observed temperature during that hour. Differences are forecast minus observed."
    : metric === "precip"
      ? "Each hour compares forecast and observed liquid-equivalent precipitation over that hour. Differences are forecast minus observed. Stations without a rain gauge have no observed values."
      : metric === "windSpeed"
        ? "Each hour compares forecast sustained wind at the start of the hour with the mean reported wind speed during that hour. The period average weights each available hour equally and requires 75% observed coverage. Differences are forecast minus observed."
        : "Each hour compares the forecast gust with the maximum gust reported during that hour. Missing gust reports stay unavailable, not zero. Period maximum requires gust reports in at least 75% of hours. Differences are forecast minus observed.";
}

function updateStations() {
  const day = summary.days.find((entry) => entry.issuedDate === selects.issued.value && entry.targetDate === selects.target.value);
  const stations = new Map((day?.rows ?? []).map((row) => [row.stationId, row.label]));
  setOptions(selects.station, [...stations].sort((a, b) => a[1].localeCompare(b[1])));
  updatePeriods();
}

function updatePeriods() {
  const day = summary.days.find((entry) => entry.issuedDate === selects.issued.value && entry.targetDate === selects.target.value);
  const periods = [...new Set((day?.rows ?? []).filter((row) => row.stationId === selects.station.value).map((row) => row.window))];
  setOptions(selects.period, periods.map((period) => [period, WINDOWS[period]]));
  render();
}

function updateTargets() {
  const targets = summary.days.filter((day) => day.issuedDate === selects.issued.value).map((day) => [day.targetDate, day.targetDate]);
  setOptions(selects.target, targets);
  updateStations();
}

async function init() {
  const response = await fetch("data/details/forecast-days.json", { cache: "no-store" });
  summary = await response.json();
  if (!summary.days.length) { el("hourly-status").textContent = "No forecast periods have matched observations yet."; return; }
  setOptions(selects.issued, [...new Set(summary.days.map((day) => day.issuedDate))].map((date) => [date, date]));
  selects.issued.addEventListener("change", updateTargets);
  selects.target.addEventListener("change", updateStations);
  selects.station.addEventListener("change", updatePeriods);
  selects.period.addEventListener("change", render);
  selects.metric.addEventListener("change", render);
  updateTargets();
}
init().catch(() => { el("hourly-status").textContent = "No forecast periods yet, or hourly details could not be loaded."; });
