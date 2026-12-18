// How fish go off. Pure, no runtime imports, so scripts/test-spoilage.mjs can load it.
//
// A fish is fresh (full value) for FRESH_DAYS of spoil age, ripe (worth less, falling linearly to RIPE_FLOOR) until
// ROTTEN_DAYS, then rotten: ROTTEN_PRICE at either venue, and no food (it makes a pet sick). Spoil age is time held, each
// stretch weighted by the holder's cooler rate (see COOLER_RATES in gear.ts). Nothing stores "ripe": it is computed on read.
export interface SpoilageConfig {
  FRESH_DAYS: number;
  ROTTEN_DAYS: number;
  RIPE_FLOOR: number;
  ROTTEN_PRICE: number;
}

// Not `as const`: the sim patches these.
export const SPOILAGE: SpoilageConfig = { FRESH_DAYS: 2, ROTTEN_DAYS: 6, RIPE_FLOOR: 0.25, ROTTEN_PRICE: 1 };

export type FreshnessBand = "fresh" | "ripe" | "rotten";

// value: 1 fresh; ripe falls linearly from 1 at FRESH_DAYS to RIPE_FLOOR at ROTTEN_DAYS; rotten 0 (it feeds nothing)
export interface FishFreshness {
  band: FreshnessBand;
  value: number;
}

// A cooler purchase: from `since` (epoch seconds) the owner's tier is `tier`. Ascending by `since`. Before the first row the tier is 0.
export interface CoolerStep {
  tier: number;
  since: number;
}

const DAY = 86400;

// Whole days since a fish was caught, on the wall clock (the cooler isn't counted): for naming a fish by how long it was held.
export function heldDays(caughtAt: number, now: number): number {
  return Math.max(0, Math.floor((now - caughtAt) / DAY));
}

// Days of spoil age: the integral of the cooler rate in force over [max(caughtAt, spoilingSince), now], in days. 0 if now is
// not after that start. spoilingSince is the chat's start (epoch seconds), passed in by the caller. rates are the cooler tiers'
// effects; an unknown tier counts as rate 1, and tier 3 (rate 0) never ages. history is the owner's cooler log.
export function spoilAgeDays(
  caughtAt: number,
  now: number,
  spoilingSince: number,
  history: readonly CoolerStep[],
  rates: readonly number[],
): number {
  const start = Math.max(caughtAt, spoilingSince);
  if (now <= start) return 0;
  const rateOf = (tier: number) => rates[tier] ?? 1;
  let seconds = 0;
  let cursor = start;
  let tier = 0;
  for (const step of history) {
    if (step.since <= cursor) {
      tier = step.tier;
      continue;
    }
    if (step.since >= now) break;
    seconds += (step.since - cursor) * rateOf(tier);
    cursor = step.since;
    tier = step.tier;
  }
  seconds += (now - cursor) * rateOf(tier);
  return seconds / DAY;
}

// The bands for a spoil age. Without `keep` it uses SPOILAGE (fish); with it, the same bands and linear ripe slope run on that
// item's own days (produce, see keepDays in garden-plants.ts).
export function freshnessOf(ageDays: number, keep?: { freshDays: number; rottenDays: number }): FishFreshness {
  const freshDays = keep ? keep.freshDays : SPOILAGE.FRESH_DAYS;
  const rottenDays = keep ? keep.rottenDays : SPOILAGE.ROTTEN_DAYS;
  if (ageDays < freshDays) return { band: "fresh", value: 1 };
  if (ageDays >= rottenDays) return { band: "rotten", value: 0 };
  const span = rottenDays - freshDays;
  const value = 1 - ((1 - SPOILAGE.RIPE_FLOOR) * (ageDays - freshDays)) / span;
  return { band: "ripe", value };
}

// Rotten: ROTTEN_PRICE; otherwise the price scaled by the value, never below 1.
export function freshPrice(price: number, freshness: FishFreshness): number {
  if (freshness.band === "rotten") return SPOILAGE.ROTTEN_PRICE;
  return Math.max(1, Math.round(price * freshness.value));
}

export function freshFood(food: number, freshness: FishFreshness): number {
  return food * freshness.value;
}
