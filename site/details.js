const sources = ["nws", "pirate-weather", "pirate-weather-ai", "pirate-weather-rrfs", "pirate-weather-rrfs-ai", "open-meteo", "apple-weather"];
const issuedSelect = document.querySelector("#issued-date");
const targetSelect = document.querySelector("#target-date");
const status = document.querySelector("#detail-status");
const rows = document.querySelector("#detail-rows");
let days = [];

const option = (value) => `<option value="${value}">${value}</option>`;
const degrees = (celsius) => `${(celsius * 1.8 + 32).toFixed(1)}\u00b0F`;
const signed = (value, digits, unit) => `${value > 0 ? "+" : ""}${value.toFixed(digits)}${unit}`;

function describe(window, actual, forecast) {
  if (!forecast) return "Not available";
  const parts = [];
  if (forecast.tempC !== null && actual.tempC !== null) parts.push(`${degrees(forecast.tempC)} (${signed((forecast.tempC - actual.tempC) * 1.8, 1, "\u00b0F")})`);
  else if (forecast.tempC !== null) parts.push(degrees(forecast.tempC));
  if (forecast.precipMm !== null && actual.precipMm !== null) parts.push(`${(forecast.precipMm / 25.4).toFixed(2)} in (${signed((forecast.precipMm - actual.precipMm) / 25.4, 2, " in")})`);
  else if (forecast.precipMm !== null) parts.push(`${(forecast.precipMm / 25.4).toFixed(2)} in`);
  for (const [key, label] of [["windSpeedMs", "Avg wind"], ["windGustMs", "Max gust"]]) {
    if (forecast[key] == null) continue;
    const difference = actual[key] == null ? "" : ` (${signed((forecast[key] - actual[key]) / 0.44704, 1, " mph")})`;
    parts.push(`${label}: ${(forecast[key] / 0.44704).toFixed(1)} mph${difference}`);
  }
  return parts.join("<br>") || "Not available";
}

function observed(row) {
  const temp = row.actual.tempC === null ? "No temperature" : degrees(row.actual.tempC);
  const precip = row.actual.precipMm === null ? "No precipitation data" : `${(row.actual.precipMm / 25.4).toFixed(2)} in`;
  const wind = row.actual.windSpeedMs == null ? "No wind speed data" : `Avg wind: ${(row.actual.windSpeedMs / 0.44704).toFixed(1)} mph`;
  const gust = row.actual.windGustMs == null ? "No gust data" : `Max gust: ${(row.actual.windGustMs / 0.44704).toFixed(1)} mph`;
  return `${temp}<br>${precip}<br>${wind}<br>${gust}`;
}

function render() {
  const selected = days.find((day) => day.issuedDate === issuedSelect.value && day.targetDate === targetSelect.value);
  if (!selected) return;
  rows.innerHTML = selected.rows.map((row) => `<tr><th></th><td>${row.window === "day" ? "Day high, 9am-5pm" : "Overnight low, 8pm-8am"}</td><td>${observed(row)}</td>${sources.map((source) => `<td>${describe(row.window, row.actual, row.forecasts[source])}</td>`).join("")}</tr>`).join("");
  [...rows.children].forEach((tr, index) => { tr.querySelector("th").textContent = selected.rows[index].label; });
  status.textContent = `${selected.rows.length} station periods observed for ${selected.targetDate}, forecast ${selected.rows[0]?.leadDays ?? ""} day(s) ahead.`;
}

function updateTargets() {
  targetSelect.innerHTML = days.filter((day) => day.issuedDate === issuedSelect.value).map((day) => option(day.targetDate)).join("");
  render();
}

async function load() {
  const response = await fetch("data/details/forecast-days.json", { cache: "no-store" });
  days = (await response.json()).days;
  if (!days.length) { status.textContent = "No forecast days have matched observations yet."; return; }
  issuedSelect.innerHTML = [...new Set(days.map((day) => day.issuedDate))].map(option).join("");
  issuedSelect.addEventListener("change", updateTargets);
  targetSelect.addEventListener("change", render);
  updateTargets();
}
load().catch(() => { status.textContent = "No forecast days yet, or details could not be loaded."; });
