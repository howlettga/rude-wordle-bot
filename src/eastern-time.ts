// Everything time-of-day in the bot (cron jobs, the 5pm trading day, the awake window) is defined in
// Eastern wall-clock time, which shifts an hour against UTC across DST. Cron Triggers and SQLite are both
// UTC-only, so these helpers do the conversion in JS via Intl rather than hardcoding a UTC offset.

const EASTERN = "America/New_York";

const formatter = new Intl.DateTimeFormat("en-US", {
  timeZone: EASTERN,
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
  weekday: "short",
  hourCycle: "h23",
});

export interface EasternParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number; // 0-23
  minute: number;
  second: number;
  weekday: string; // "Mon", "Tue", ...
}

export function easternParts(date: Date): EasternParts {
  const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: parts.weekday!,
  };
}

// How far Eastern wall-clock time is ahead of UTC at this instant (negative: -4h in EDT, -5h in EST).
function easternOffsetMs(date: Date): number {
  const p = easternParts(date);
  const wallClockAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wallClockAsUtc - Math.floor(date.getTime() / 1000) * 1000;
}

// The UTC instant of an Eastern wall-clock time. Out-of-range days roll over the way Date.UTC does, so
// day + 1 past the end of a month is fine. Guesses with the offset at the wall-clock time read as UTC,
// then corrects once with the offset at the guess itself — enough for any hour that exists exactly once
// in Eastern time, which every hour this bot schedules around (midnight, 8am, 10am, 5pm, 10pm) does.
export function easternToUtc(year: number, month: number, day: number, hour: number): Date {
  const wallClockAsUtc = Date.UTC(year, month - 1, day, hour);
  const guess = wallClockAsUtc - easternOffsetMs(new Date(wallClockAsUtc));
  return new Date(wallClockAsUtc - easternOffsetMs(new Date(guess)));
}

// The Eastern clock the awake window counts in (awakeWindow in awake-hours.ts takes it as an argument, so that module stays
// free of runtime imports). Checked structurally against EasternClock where it's used.
export const EASTERN_CLOCK = { parts: easternParts, toUtc: easternToUtc };

// SQLite's own datetime() format ("YYYY-MM-DD HH:MM:SS", UTC), so results compare correctly as plain
// strings against created_at/expires_at columns.
export function toSqliteDatetime(date: Date): string {
  return date.toISOString().slice(0, 19).replace("T", " ");
}

// The Eastern calendar month of an epoch-seconds time, as "2026-11".
export function easternMonth(epochSec: number): string {
  const { year, month } = easternParts(new Date(epochSec * 1000));
  return `${year}-${String(month).padStart(2, "0")}`;
}

// The UTC span of an Eastern calendar month ("2026-11"): from (inclusive) to the start of the next month (exclusive).
export function easternMonthRange(month: string): { from: Date; to: Date } {
  const [year, m] = month.split("-").map(Number) as [number, number];
  return { from: easternToUtc(year, m, 1, 0), to: m === 12 ? easternToUtc(year + 1, 1, 1, 0) : easternToUtc(year, m + 1, 1, 0) };
}

// Human-readable Eastern times for messages, from epoch seconds. One set of formatters so every reply reads the same.
const EASTERN_DATE = new Intl.DateTimeFormat("en-US", { timeZone: EASTERN, month: "short", day: "numeric" });
const EASTERN_TIME_OF_DAY = new Intl.DateTimeFormat("en-US", { timeZone: EASTERN, hour: "numeric", minute: "2-digit" });
const EASTERN_DATE_TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: EASTERN,
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

// "Nov 26"
export function formatEasternDate(epochSec: number): string {
  return EASTERN_DATE.format(new Date(epochSec * 1000));
}

// "7:03 AM"
export function formatEasternClock(epochSec: number): string {
  return EASTERN_TIME_OF_DAY.format(new Date(epochSec * 1000));
}

// "Nov 26, 3:42 PM"
export function formatEasternDateTime(epochSec: number): string {
  return EASTERN_DATE_TIME.format(new Date(epochSec * 1000));
}
