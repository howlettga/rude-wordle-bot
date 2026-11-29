import { easternParts, easternToUtc } from "./eastern-time.js";
import { FISHING_CONFIG, fishingDay, nextFishingDayStart, type GeoLocation } from "./fishing-math.js";

// Today's fishing day, right now, at a location: the one call the Fishing DO (casts, the lake, the tide) and the
// Store DO (the fish price) both make, so they always agree on when the day turns over (sunrise; see fishingDay).
// Kept out of fishing-math.ts because that module has no runtime imports (the sim loads it directly).
export function fishingDayNow(location: GeoLocation, now: Date = new Date()): { date: string; dayNumber: number } {
  return fishingDay(easternParts(now), Math.floor(now.getTime() / 1000), location);
}

// When the next fishing day starts (epoch seconds): the next sunrise at the location, or DAY_STARTS_HOUR_ET where there
// isn't one that day. Always after now, and exactly when fishingDayNow's day number goes up.
export function nextFishingDayStartNow(location: GeoLocation, now: Date = new Date()): number {
  const fallback = (year: number, month: number, day: number) =>
    Math.floor(easternToUtc(year, month, day, FISHING_CONFIG.DAY_STARTS_HOUR_ET).getTime() / 1000);
  return nextFishingDayStart(easternParts(now), Math.floor(now.getTime() / 1000), location, fallback);
}
