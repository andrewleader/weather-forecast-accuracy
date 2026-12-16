import type { WindowKind } from "./types.js";

export const HOUR_MS = 3_600_000;

export function localDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

export function addDays(date: string, days: number): string {
  const result = new Date(`${date}T12:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

export function offsetMinutes(instant: Date, timeZone: string): number {
  const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
    .formatToParts(instant).find((part) => part.type === "timeZoneName")?.value ?? "GMT";
  const match = /GMT([+-])(\d{1,2}):?(\d{2})?/.exec(name);
  if (!match) return 0;
  return (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] ?? 0));
}

// The UTC instant at which the local wall clock in `timeZone` reads `hour`:00 on `date`, DST-aware.
export function zonedInstant(date: string, hour: number, timeZone: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  const wall = Date.UTC(year, month - 1, day, hour);
  let utc = wall;
  for (let i = 0; i < 3; i++) utc = wall - offsetMinutes(new Date(utc), timeZone) * 60_000;
  return new Date(utc);
}

// Day: 9am-5pm on the date. Overnight: 8pm on the date to 8am the next morning.
export function windowBounds(date: string, kind: WindowKind, timeZone: string): { start: Date; end: Date; hours: number } {
  const start = kind === "day" ? zonedInstant(date, 9, timeZone) : zonedInstant(date, 20, timeZone);
  const end = kind === "day" ? zonedInstant(date, 17, timeZone) : zonedInstant(addDays(date, 1), 8, timeZone);
  return { start, end, hours: Math.round((end.getTime() - start.getTime()) / HOUR_MS) };
}
