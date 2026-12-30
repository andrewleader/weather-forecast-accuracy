const labels = { nws: "NOAA / NWS", "pirate-weather": "Pirate Weather", "pirate-weather-ai": "Pirate Weather AI", "pirate-weather-rrfs": "Pirate Weather RRFS", "pirate-weather-rrfs-ai": "Pirate Weather RRFS + AI", "open-meteo": "Open-Meteo", "apple-weather": "Apple Weather" };
const windowSelect = document.querySelector("#window");
const metricSelect = document.querySelector("#metric");
let summary;

const metricsFor = (window) => [["temp", window === "day" ? "High temperature" : "Low temperature"], ["precip", "Liquid precipitation"], ["windSpeed", "Average wind speed"], ["windGust", "Maximum wind gust"]];
const fmtTemp = (celsiusDelta, signed) => { const value = Math.round(celsiusDelta * 1.8 * 10) / 10; return `${signed && value > 0 ? "+" : ""}${value.toFixed(1)}\u00b0F`; };
const fmtPrecip = (mm, signed) => { const value = Math.round(mm / 25.4 * 100) / 100; return `${signed && value > 0 ? "+" : ""}${value.toFixed(2)} in`; };
const fmtWind = (ms, signed) => { const value = Math.round(ms / 0.44704 * 10) / 10; return `${signed && value > 0 ? "+" : ""}${value.toFixed(1)} mph`; };
const isWind = (metric) => metric === "windSpeed" || metric === "windGust";

// Each helper returns a quality from 0 (worst, red) to 1 (best, green), or null when there is nothing to judge.
const clamp = (value) => Math.max(0, Math.min(1, value));
const tint = (quality) => (quality === null ? "<td>" : `<td class="scored" style="--tint:hsl(${Math.round(clamp(quality) * 120)} 65% 80%)">`);
const share = (part, whole) => (whole ? part / whole : null);
// Errors score 1 at zero and 0 at twice the "close enough" tolerance.
const errorQuality = (error, tolerance) => 1 - clamp(Math.abs(error) / (2 * tolerance));
const cell = (quality, content) => `${tint(quality)}${content}</td>`;

function table(leadScores, metric) {
  if (!leadScores || !Object.keys(leadScores).length) return "<p>No scored forecasts yet.</p>";
  const fmt = metric === "temp" ? fmtTemp : metric === "precip" ? fmtPrecip : fmtWind;
  const tolerance = (score) => metric === "temp" ? summary.tolerances.tempC : metric === "precip" ? summary.tolerances.precipMm : score.windToleranceMs;
  const wetDry = metric === "precip";
  const body = Object.entries(leadScores).sort(([a], [b]) => Number(a) - Number(b)).map(([lead, score]) =>
    `<tr><th>${lead} day${lead === "1" ? "" : "s"}</th>${cell(errorQuality(score.mae, tolerance(score)), fmt(score.mae, false))}${cell(errorQuality(score.bias, tolerance(score)), fmt(score.bias, true))}${cell(score.withinTolerancePct / 100, `${score.withinTolerancePct}%`)}${wetDry ? `${cell(score.wetDryHitPct / 100, `${score.wetDryHitPct}%`)}${rainHourCells(score)}` : ""}<td>${score.count}</td></tr>`).join("");
  return `<table><thead><tr><th>Forecast lead</th><th>Average error</th><th>Forecast tendency</th><th>Close enough</th>${wetDry ? "<th>Rain/no rain correct</th><th>Rain hours caught</th><th>False alarm hours</th><th>Rain timing score</th><th>Running total error</th>" : ""}<th>Comparisons</th></tr></thead><tbody>${body}</tbody></table>`;
}

const ratio = (part, whole) => (whole ? `${part}/${whole} (${Math.round(part / whole * 100)}%)` : "&mdash;");
function rainHourCells(score) {
  const observed = score.rainHoursObserved ?? 0;
  const forecast = score.rainHoursForecast ?? 0;
  const detected = score.rainHoursDetected ?? 0;
  const falseAlarms = score.rainHoursFalseAlarm ?? 0;
  const timingQuality = share(detected, observed + falseAlarms);
  const timing = timingQuality === null ? "&mdash;" : `${Math.round(timingQuality * 100)}%`;
  const falseAlarmShare = share(falseAlarms, forecast);
  const cumulative = score.cumulativeErrorMm === undefined ? null : score.cumulativeErrorMm;
  return cell(share(detected, observed), ratio(detected, observed))
    + cell(falseAlarmShare === null ? null : 1 - falseAlarmShare, ratio(falseAlarms, forecast))
    + cell(timingQuality, timing)
    + cell(cumulative === null ? null : errorQuality(cumulative, summary.tolerances.precipMm), cumulative === null ? "&mdash;" : fmtPrecip(cumulative, false));
}

function render() {
  const window = windowSelect.value;
  const metric = metricSelect.value;
  const tolerance = metric === "temp" ? fmtTemp(summary.tolerances.tempC, false) : fmtPrecip(summary.tolerances.precipMm, false);
  document.querySelector("#tolerance-guide dd").textContent = isWind(metric)
    ? `The share of forecasts within \u00b1${(summary.tolerances.windRelative ?? 0.25) * 100}% of observed wind or \u00b1${fmtWind(summary.tolerances.windMinMs ?? 2 * 0.44704, false)}, whichever is larger. Error shading uses the mean tolerance across comparisons. Average wind weights each observed hour equally; maximum gust requires gust reports in at least 75% of hours. Missing gust reports are not calm.`
    : `The share of forecasts within ${tolerance} of the observed value.` + (metric === "precip" ? ` Rain/no rain correct counts agreement on whether at least ${fmtPrecip(summary.tolerances.wetThresholdMm, false)} fell over the whole period.` : "");
  const rainGuide = document.querySelector("#rain-guide");
  rainGuide.hidden = metric !== "precip";
  const hours = summary.tolerances.timingToleranceHours ?? 1;
  rainGuide.querySelector("dd").textContent = `A rain hour is an hour with at least ${fmtPrecip(summary.tolerances.wetThresholdMm, false)}. A forecast rain hour within ${hours} hour${hours === 1 ? "" : "s"} of observed rain counts as right, so a slightly early or late forecast isn't double-penalized. Rain hours caught: observed rain hours that were forecast. False alarm hours: forecast rain hours with no observed rain nearby. Rain timing score: caught \u00f7 (observed rain hours + false alarm hours), higher is better, and dry hours don't inflate it. Running total error: how far apart the forecast and observed rainfall totals were on average through the period.`;
  const target = document.querySelector("#results");
  target.innerHTML = "";
  for (const [source, scores] of Object.entries(summary.sources)) {
    const card = document.querySelector("#source-template").content.cloneNode(true);
    card.querySelector("h2").textContent = labels[source] || source;
    card.querySelector(".table-host").innerHTML = table(scores.overall?.[window]?.[metric], metric);
    const locations = card.querySelector(".location-scores > div");
    for (const location of Object.values(scores.locations || {})) {
      const leadScores = location.scores?.[window]?.[metric];
      if (!leadScores) continue;
      const section = document.createElement("section");
      section.className = "location-score";
      section.innerHTML = `<h4></h4>${table(leadScores, metric)}`;
      section.querySelector("h4").textContent = location.label;
      locations.append(section);
    }
    target.append(card);
  }
  if (!target.children.length) target.innerHTML = "<p>No scored forecasts yet. Scores appear once forecast periods have ended and observations are collected.</p>";
}

function updateMetrics() {
  const current = metricSelect.value;
  metricSelect.innerHTML = metricsFor(windowSelect.value).map(([value, label]) => `<option value="${value}">${label}</option>`).join("");
  if (current) metricSelect.value = current;
  render();
}

async function load() {
  const response = await fetch("data/scores/summary.json", { cache: "no-store" });
  summary = await response.json();
  document.querySelector("#updated").textContent = summary.generatedAt ? `Last updated ${new Date(summary.generatedAt).toLocaleString()}` : "No scored forecasts yet.";
  windowSelect.addEventListener("change", updateMetrics);
  metricSelect.addEventListener("change", render);
  updateMetrics();
}
load().catch(() => { document.querySelector("#updated").textContent = "No scored forecasts yet, or results could not be loaded."; });
