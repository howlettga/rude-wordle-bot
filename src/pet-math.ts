import { PET_RULES } from "./pet-config.js";
import * as status from "./pet-status.js";
import { NO_TIMELINE, type FeedEffect, type FeedFish, type PetMeters, type PetTimeline } from "./pet-status.js";
import type { PetStatusId } from "./pet-config.js";

// The pet math with this deploy's rules (PET_RULES) bound. No math lives here: it is all in pet-status.ts, which is
// pure so Node can test it. The timeline is optional so callers that predate the status still compile (and behave
// exactly as before: no timeline is a pet that is always healthy).
export type { FeedEffect, FeedFish, FeedJudgement, PetFate, PetFateCause, PetMeters, PetTimeline } from "./pet-status.js";
export { NO_TIMELINE };

export function advanceMeters(m: PetMeters, now: number, tl: PetTimeline = NO_TIMELINE): PetMeters {
  return status.advanceMeters(m, now, tl, PET_RULES);
}

export function petFate(m: PetMeters, tl: PetTimeline = NO_TIMELINE): status.PetFate {
  return status.petFate(m, tl, PET_RULES);
}

export function statusAt(tl: PetTimeline, t: number): PetStatusId {
  return status.statusAt(tl, t);
}

export function judgeFeed(input: { baseFood: number; fish: FeedFish | null; petAgeSeconds: number; status: PetStatusId }): status.FeedJudgement {
  return status.judgeFeed(input, PET_RULES);
}

export function applyFeedEffect(tl: PetTimeline, effect: FeedEffect, now: number, random?: () => number): PetTimeline {
  return status.applyFeedEffect(tl, effect, now, PET_RULES, random);
}

export function cureStatus(tl: PetTimeline, now: number): { timeline: PetTimeline; cured: PetStatusId } {
  return status.cureStatus(tl, now);
}
