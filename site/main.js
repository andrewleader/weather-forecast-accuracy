const labels = { nws: "NOAA / NWS", "pirate-weather": "Pirate Weather", "open-meteo": "Open-Meteo", "apple-weather": "Apple Weather" };
const windowSelect = document.querySelector("#window");
const metricSelect = document.querySelector("#metric");
let summary;

const metricsFor = (window) => [["temp", window === "day" ? "High temperature" : "Low temperature"], ["precip", "Liquid precipitation"]];
const fmtTemp = (celsiusDelta, signed) => { const value = Math.round(celsiusDelta * 1.8 * 10) / 10; return `${signed && value > 0 ? "+" : ""}${value.toFixed(1)}\u00b0F`; };
const fmtPrecip = (mm, signed) => { const value = Math.round(mm / 25.4 * 100) / 100; return `${signed && value > 0 ? "+" : ""}${value.toFixed(2)} in`; };

function table(leadScores, metric) {
  if (!leadScores || !Object.keys(leadScores).length) return "<p>No scored forecasts yet.</p>";
  const fmt = metric === "temp" ? fmtTemp : fmtPrecip;
  const wetDry = metric === "precip";
  const body = Object.entries(leadScores).sort(([a], [b]) => Number(a) - Number(b)).map(([lead, score]) =>
    `<tr><th>${lead} day${lead === "1" ? "" : "s"}</th><td>${fmt(score.mae, false)}</td><td>${fmt(score.bias, true)}</td><td>${score.withinTolerancePct}%</td>${wetDry ? `<td>${score.wetDryHitPct}%</td><td>${hourlyWetDry(score)}</td>` : ""}<td>${score.count}</td></tr>`).join("");
  return `<table><thead><tr><th>Forecast lead</th><th>Average error</th><th>Forecast tendency</th><th>Close enough</th>${wetDry ? "<th>Rain/no rain correct</th><th>Hours rain/no rain correct</th>" : ""}<th>Comparisons</th></tr></thead><tbody>${body}</tbody></table>`;
}

function hourlyWetDry(score) {
  if (!score.hourlyWetDryTotal) return "&mdash;";
  return `${score.hourlyWetDryHits}/${score.hourlyWetDryTotal} (${Math.round(score.hourlyWetDryHits / score.hourlyWetDryTotal * 100)}%)`;
}

function render() {
  const window = windowSelect.value;
  const metric = metricSelect.value;
  const tolerance = metric === "temp" ? fmtTemp(summary.tolerances.tempC, false) : fmtPrecip(summary.tolerances.precipMm, false);
  document.querySelector("#tolerance-guide dd").textContent = `The share of forecasts within ${tolerance} of the observed value.` + (metric === "precip" ? ` Rain/no rain correct counts agreement on whether at least ${fmtPrecip(summary.tolerances.wetThresholdMm, false)} fell over the whole period. Hours rain/no rain correct does the same for each hour (hours agreeing / hours compared).` : "");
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
