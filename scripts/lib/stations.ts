import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Station } from "./types.js";

interface StationFeature {
  geometry: { coordinates: [number, number] };
  properties: { stationIdentifier: string; name: string; timeZone: string; provider: string };
}

// Only ASOS/AWOS airport stations report precipitation reliably, and they omit it entirely when it is dry.
// Other networks (CWOP, MesoWest, RAWS) rarely report it, so a missing value cannot be read as zero there.
const precipitationProviders = /^(ASOS|AWOS|METAR)/i;

export function loadStations(): Station[] {
  const features = JSON.parse(readFileSync(join(process.cwd(), "STATIONS.json"), "utf8")) as StationFeature[];
  return features.map(({ geometry, properties }) => ({
    id: properties.stationIdentifier,
    label: properties.name,
    lat: geometry.coordinates[1],
    lng: geometry.coordinates[0],
    timeZone: properties.timeZone,
    reportsPrecipitation: precipitationProviders.test(properties.provider)
  }));
}
