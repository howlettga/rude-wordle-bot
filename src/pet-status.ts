import type { PetRules, PetStatusId } from "./pet-config.js";
import type { FishFreshness } from "./spoilage.js";

// The status-aware pet math, pure: no runtime imports, and every function takes the rules as its last argument, so
// Node can test it (scripts/test-pets.mjs). pet-math.ts binds PET_RULES for the Worker. All times are epoch seconds.
//
// The meters are lazy: nothing ticks in the background. Each stored snapshot is "food and mood as of `at`", and
// advanceMeters works out what they are now from the elapsed time. food falls at a steady rate. mood falls at a steady
// rate too, faster once food drops below HUNGRY_BELOW, so mood's curve has two straight pieces, split at the moment food
// crosses that line. foodEmptySince / moodEmptySince record when a meter hit 0 (null while above it), which is what
// starving and running away are measured from.
export interface PetMeters {
  food: number;
  mood: number;
  at: number;
  foodEmptySince: number | null;
  moodEmptySince: number | null;
}

// The status as two stored times, never a status string: sickUntil (sick from the feed until then) and poisonAt
// (poisoned from then until medicine, possibly in the future: "taking hold"). The sick START is the settle that wrote
// sickUntil, so it isn't stored: meters are always settled at a feed, so they never look back past it.
export interface PetTimeline {
  sickUntil: number | null;
  poisonAt: number | null;
}
export const NO_TIMELINE: PetTimeline = { sickUntil: null, poisonAt: null };

// Worst wins: a poison that has taken hold beats being sick.
export function statusAt(tl: PetTimeline, t: number): PetStatusId {
  if (tl.poisonAt !== null && t >= tl.poisonAt) {
    return "poisoned";
  }
  if (tl.sickUntil !== null && t < tl.sickUntil) {
    return "sick";
  }
  return "healthy";
}

// Splits [from, to) at the change points that fall inside it (poisonAt, sickUntil), in order. A point where the
// status doesn't actually change (sickUntil after the poison took hold) doesn't split it. Empty if to <= from.
export function statusSegments(tl: PetTimeline, from: number, to: number): { from: number; to: number; status: PetStatusId }[] {
  if (to <= from) {
    return [];
  }
  const cuts = [tl.poisonAt, tl.sickUntil]
    .filter((t): t is number => t !== null && t > from && t < to)
    .sort((a, b) => a - b);
  const segments: { from: number; to: number; status: PetStatusId }[] = [];
  let start = from;
  let status = statusAt(tl, from);
  for (const cut of [...cuts, to]) {
    const next = cut < to ? statusAt(tl, cut) : status;
    if (cut === to || next !== status) {
      segments.push({ from: start, to: cut, status });
      start = cut;
      status = next;
    }
  }
  return segments;
}

// Advances the meters from m.at to `now` at fixed drain multipliers (one status). The pre-status advanceMeters, with
// the two rates scaled: at 1 and 1 it is that function exactly, operation for operation.
function advancePiece(m: PetMeters, now: number, foodDrain: number, moodDrain: number, rules: PetRules): PetMeters {
  const t0 = m.at;
  if (now <= t0) {
    return m;
  }
  const { config } = rules;
  const fr = (100 / (config.HOURS_TO_STARVE * 3600)) * foodDrain; // per second
  const mr = (100 / (config.HOURS_TO_MISERABLE * 3600)) * moodDrain;
  const hungryMr = mr * config.HUNGRY_MOOD_DECAY_MULTIPLIER;

  const food = Math.max(0, m.food - fr * (now - t0));
  const foodZeroAt = m.food > 0 ? t0 + m.food / fr : (m.foodEmptySince ?? t0);

  // When food crosses HUNGRY_BELOW (t0 itself if it already has).
  const hungryAt = m.food > config.HUNGRY_BELOW ? t0 + (m.food - config.HUNGRY_BELOW) / fr : t0;
  const fedSeconds = Math.max(0, Math.min(now, hungryAt) - t0);
  const hungrySeconds = Math.max(0, now - Math.max(t0, hungryAt));
  const mood = Math.max(0, m.mood - mr * fedSeconds - hungryMr * hungrySeconds);

  let moodZeroAt: number;
  if (m.mood <= 0) {
    moodZeroAt = m.moodEmptySince ?? t0;
  } else {
    const dropBeforeHungry = mr * Math.max(0, hungryAt - t0);
    moodZeroAt =
      dropBeforeHungry >= m.mood ? t0 + m.mood / mr : Math.max(t0, hungryAt) + (m.mood - dropBeforeHungry) / hungryMr;
  }

  return {
    food,
    mood,
    at: now,
    foodEmptySince: food <= 0 ? foodZeroAt : null,
    moodEmptySince: mood <= 0 ? moodZeroAt : null,
  };
}

// Lazy settling. Splits [m.at, now] with statusSegments and advances each piece at its status's drain multipliers,
// chaining food, mood, foodEmptySince and moodEmptySince (so mood's two-piece curve at HUNGRY_BELOW still works inside
// each piece, and a meter that emptied in an earlier piece keeps the moment it emptied). With NO_TIMELINE it is one
// healthy piece: the pre-status advanceMeters exactly.
export function advanceMeters(m: PetMeters, now: number, tl: PetTimeline, rules: PetRules): PetMeters {
  let meters = m;
  for (const segment of statusSegments(tl, m.at, now)) {
    const status = rules.statuses[segment.status];
    meters = advancePiece(meters, segment.to, status.foodDrain, status.moodDrain, rules);
  }
  return meters;
}

// "starved" | "ran_away" as before, plus the status the pet died in.
export type PetFateCause = "starved" | "ran_away" | "sick" | "poisoned";
export type PetFate = { cause: PetFateCause; at: number } | null;

// Whether the pet's already gone as of these ADVANCED meters (m.at = now), and when it happened.
// Run away: moodEmptySince + RUN_AWAY_AFTER_MISERABLE_HOURS, a fixed window (the status doesn't change it).
// Starve: the window depends on the status at each moment, so it's a fraction: walk the status pieces from
// foodEmptySince to m.at, each adding its length / its status's window; dead at the moment the sum reaches 1 (so 12 h
// empty while healthy, then poison taking hold, leaves half of the 4 h: 2 h). Whichever deadline came first is what
// happened, and the cause is the status at that moment if it isn't healthy, else the deadline's own.
// The sick start isn't stored, so empty time before a rotten feed counts as sick while sickUntil is ahead. That's
// harmless only while sick and healthy share starveAfterEmptyHours: keep them equal, or store the sick start.
export function petFate(m: PetMeters, tl: PetTimeline, rules: PetRules): PetFate {
  let starveAt = Infinity;
  if (m.foodEmptySince !== null) {
    let spent = 0; // the fraction of the window used up so far
    for (const segment of statusSegments(tl, m.foodEmptySince, m.at)) {
      const window = rules.statuses[segment.status].starveAfterEmptyHours * 3600;
      const deadline = segment.from + (1 - spent) * window;
      if (deadline <= segment.to) {
        starveAt = deadline;
        break;
      }
      spent += (segment.to - segment.from) / window;
    }
  }
  const runAwayAt =
    m.moodEmptySince !== null ? m.moodEmptySince + rules.config.RUN_AWAY_AFTER_MISERABLE_HOURS * 3600 : Infinity;
  const at = Math.min(starveAt, runAwayAt);
  if (at > m.at) {
    return null;
  }
  const status = statusAt(tl, at);
  if (status !== "healthy") {
    return { cause: status, at };
  }
  return { cause: starveAt <= runAwayAt ? "starved" : "ran_away", at };
}

// ---- Feeding ----

export type FeedEffect = "normal" | "sick" | "poison";
export interface FeedFish {
  freshness: FishFreshness;
  laced: boolean;
}
export type FeedJudgement = { effect: FeedEffect; food: number } | { effect: "too_young" };

// What a feed does. food = baseFood × freshness.value × the current status's meal multiplier (a rotten fish: 0). A laced
// fish for a pet younger than POISON_IMMUNE_HOURS is refused (too_young). Else laced -> "poison" (poison wins over
// rotten), else rotten -> "sick". A plain feed (fish null: the fishing-off feed) is "normal" at baseFood × meal.
export function judgeFeed(
  input: { baseFood: number; fish: FeedFish | null; petAgeSeconds: number; status: PetStatusId },
  rules: PetRules
): FeedJudgement {
  const meal = rules.statuses[input.status].meal;
  const { fish } = input;
  if (!fish) {
    return { effect: "normal", food: input.baseFood * meal };
  }
  if (fish.laced && input.petAgeSeconds < rules.config.POISON_IMMUNE_HOURS * 3600) {
    return { effect: "too_young" };
  }
  const rotten = fish.freshness.band === "rotten";
  const food = rotten ? 0 : input.baseFood * fish.freshness.value * meal;
  return { effect: fish.laced ? "poison" : rotten ? "sick" : "normal", food };
}

// What a feed's effect does to the timeline. sick: nothing if the pet is poisoned now (worst wins), else sick until
// SICK_HOURS from now, or later if it already was (a rotten fish extends, never shortens). poison: an earlier poisonAt
// stays (taking hold or taken), else it takes hold a random time POISON_ONSET_HOURS from now. normal: no change.
export function applyFeedEffect(
  tl: PetTimeline,
  effect: FeedEffect,
  now: number,
  rules: PetRules,
  random: () => number = Math.random
): PetTimeline {
  if (effect === "sick") {
    if (statusAt(tl, now) === "poisoned") {
      return tl;
    }
    return { ...tl, sickUntil: Math.max(tl.sickUntil ?? 0, now + rules.config.SICK_HOURS * 3600) };
  }
  if (effect === "poison") {
    if (tl.poisonAt !== null) {
      return tl;
    }
    const [low, high] = rules.config.POISON_ONSET_HOURS;
    return { ...tl, poisonAt: now + Math.round((low + random() * (high - low)) * 3600) };
  }
  return tl;
}

// Medicine. cured is the status the pet was in at `now`; "healthy" means nothing happened (refuse, charge nothing): a
// poison still taking hold looks healthy. poisoned -> both cleared. sick -> sickUntil cleared, and a pending poisonAt
// (still in the future, or the pet would be poisoned) is KEPT: medicine for the bad fish doesn't stop what's coming.
export function cureStatus(tl: PetTimeline, now: number): { timeline: PetTimeline; cured: PetStatusId } {
  const cured = statusAt(tl, now);
  if (cured === "poisoned") {
    return { timeline: { sickUntil: null, poisonAt: null }, cured };
  }
  if (cured === "sick") {
    return { timeline: { ...tl, sickUntil: null }, cured };
  }
  return { timeline: tl, cured };
}
