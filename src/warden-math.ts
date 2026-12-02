// The game warden (see docs/poaching-plan.md): heat, the hot window, rolls, penalties, the fence's prices and the tip line. Pure functions, no storage and no runtime imports, so the Fishing DO, scripts/test-poaching.mjs and
// scripts/sim-poaching.mjs all run the same math. Randomness and the awake window are passed in.
//
// One engine for every offense. Nothing below branches on poaching: an offense is a row in OFFENSES (the heat it adds,
// its penalty, what makes a tip about it correct, and whether it is against nature or against a player: see CATEGORY_RULES), and a trigger is a row in WARDEN_TRIGGERS (its multiplier, whether it's
// chat, how its arrest is posted). A later crime is a new row, not new machinery.
//
// How a bust happens:
//   heat   - each offense adds some (OFFENSES[id].heat), and it decays with a half-life of HEAT_HALF_LIFE_DAYS.
//   hot    - an offense makes you hot for HOT_AWAKE_HOURS of the awake window (10am-10pm ET). A second one restarts it.
//   a roll - while hot (or on the run), each trigger rolls 1 - exp(-K_MSG x heat x multiplier). At heat 2 / 4.35 / 11
//            an ordinary message is about 5% / 10% / 23%, and ten messages at heat 4.35 is about 65%. Silence is not safe: a patrol rolls once an awake hour while watched (PATROL_EVERY_AWAKE_HOURS, x0.15). The
//            fence rolls once a visit, and a visit is one fish; a steal rolls once on the spot (red_handed).
//   tips   - a tip on someone hot is settled later (a flat TIP.REWARD if right, a flat TIP.FALSE_REPORT_FINE if wrong); a tip
//            on someone on the run, or a victim's tip on their thief, is an automatic catch (see tipAutoCatches).
// A bust's fine is what the person fenced since their last bust (stolen fish at FINE_STOLEN_SHARE) plus FINE_PENALTY x (priors + 1), taken from the wallet only,
// down to 0 and never lower: no debt (see chargeFine). Priors count at most PRIORS_CAP. A suspension leaves 1 legal cast a day
// and no poaching (castLegality in fishing-math.ts).
// Nobody is ever shown heat, tiers or odds.
import type { AwakeWindow } from "./awake-hours.js";
import type { LakeTier } from "./fishing-math.js";
import type { ItemId } from "./gear.js";

export type HeatTier = "clean" | "person_of_interest" | "wanted" | "most_wanted";

export interface WardenConfig {
  K_MSG: number;
  HEAT_PER_CAST: number;
  HEAT_DEPTH_STEP: number;
  WITNESSES: Record<LakeTier, number>;
  HEAT_HALF_LIFE_DAYS: number;
  TIERS: { tier: HeatTier; atLeast: number }[];
  HOT_AWAKE_HOURS: number;
  GRACE_SECONDS: number;
  BURST_SECONDS: number;
  TRAIL_LOST_FACTOR: number;
  BUST_HEAT: number;
  ARREST_WINDOW_SECONDS: number;
  RUN_ODDS: number;
  ON_THE_RUN_AWAKE_HOURS: number;
  PATROL_EVERY_AWAKE_HOURS: number;
  THEFT_HEAT: number;
  POISON_HEAT: number;
  POISON_FEED_BAN_DAYS: number;
  MODIFIER_CAP: number;
  PRIORS_HALF_LIFE_DAYS: number;
  PRIORS_CAP: number;
  SUSPEND_DAYS: number[];
  FINE_PENALTY: number;
  FINE_POACHED_SHARE: number;
  FINE_STOLEN_SHARE: number;
  IMPOUND: { FROM_PRIORS: number; RATE_PER_PRIOR: number; MAX_RATE: number };
  FENCE: { HEAT_MIN: number; HEAT_MAX: number; DEMAND_STEP: number; DEMAND_FLOOR: number; EAGER_AT: number };
  TIP: { PER_DAY: number; EXPIRY_AWAKE_HOURS: number; REWARD: number; FALSE_REPORT_FINE: number; REPAY_DAYS: number };
  STEAL: { PER_DAY: number };
  NUDGE: { CHANCE: number; MIN_DAYS: number };
  LOOSE_LIPS_QUOTE_MAX: number;
}

// Not `as const`: the sim patches these at runtime with --KEY=value. "(guess)" in docs/poaching-execution.md marks the
// ones that are starting points for tuning.
export const WARDEN: WardenConfig = {
  // The roll's scale: 1 - exp(-K_MSG x heat x multiplier). Calibrated to the tiers: an ordinary message at heat 2 / 4.35 / 11
  // (person of interest, a one-outing wanted, most wanted) is about 5% / 10% / 23%, and ten at heat 4.35 about 65%.
  K_MSG: 0.024,

  // Poaching's heat: HEAT_PER_CAST x (1 + HEAT_DEPTH_STEP x poached casts earlier today) x WITNESSES[lake tier]. The
  // busier the lake that day, the more people saw you. Four poaches in one outing come to 0.75 x 5.8 = 4.35 at a busy lake:
  // wanted (calm to fished out: 3.5 to 7.0), never most wanted.
  HEAT_PER_CAST: 0.75,
  HEAT_DEPTH_STEP: 0.3,
  WITNESSES: { fresh: 0.6, calm: 0.8, busy: 1.0, crowded: 1.3, fished_out: 1.6 },
  HEAT_HALF_LIFE_DAYS: 3,

  // Bands of heat, lowest first. Never shown; they set the fence's top price.
  TIERS: [
    { tier: "clean", atLeast: 0 },
    { tier: "person_of_interest", atLeast: 1 },
    { tier: "wanted", atLeast: 3 },
    { tier: "most_wanted", atLeast: 8 },
  ],

  // The hot window, in awake hours after the latest offense. Chat triggers don't roll in the grace after an offense,
  // and after a chat roll, that person's chat triggers don't roll again for BURST_SECONDS (a quick run of messages is one
  // thought, about one roll a chatty minute). Getting through the window with no arrest multiplies heat by TRAIL_LOST_FACTOR, on top of decay: one outing
  // ends its window below wanted (4.35 at a busy lake is about 2.8 by then), but a habit doesn't (four poaches every 4 days
  // settles at about 3.8 at the window's end, every day at most wanted).
  HOT_AWAKE_HOURS: 8,
  GRACE_SECONDS: 300,
  BURST_SECONDS: 60,
  TRAIL_LOST_FACTOR: 0.7,

  // An arrest: Pay or Run within ARREST_WINDOW_SECONDS, else it's Pay. Paying (or failing to run) leaves BUST_HEAT. A
  // good run keeps your heat and puts you on the run for ON_THE_RUN_AWAKE_HOURS.
  BUST_HEAT: 0.5,
  ARREST_WINDOW_SECONDS: 3600,
  RUN_ODDS: 0.25,
  ON_THE_RUN_AWAKE_HOURS: 2,

  // Silence is not immunity: while someone is watched (hot or on the run), the warden rolls the patrol trigger for them once
  // every PATROL_EVERY_AWAKE_HOURS of the awake window. Calibrated in the simulator with the trigger's 0.15 multiplier: one outing
  // at heat about 4.35 comes to roughly a 12% chance over the 8-hour window, so a quiet lie-low is a risk, not a guarantee.
  PATROL_EVERY_AWAKE_HOURS: 1,

  // Stealing (see OFFENSES.theft) is a flat heat, enough on its own to make a thief wanted (the tier floor is 3): the same
  // warden, a different crime. A decayed 4 is still about 2.8 when the hot window ends, a person of interest.
  THEFT_HEAT: 4,

  // Poisoning a pet (see OFFENSES.poisoning) is a flat heat, enough to make the poisoner wanted on its own (the tier floor is 3, most
  // wanted 8). A bust bans them from feeding pets for POISON_FEED_BAN_DAYS real days (read from the offense's penalty).
  POISON_HEAT: 6, // (guess)
  POISON_FEED_BAN_DAYS: 7,

  // Every modifier on a roll together (tips, on the run) is capped at this.
  MODIFIER_CAP: 8,

  // Priors: one per bust, decaying slower than heat, so a repeat offender stays known for a while. p = round(priors), at most
  // PRIORS_CAP, picks the suspension (the last value repeats), the impound and the fine: the beans fenced since the last bust plus
  // FINE_PENALTY x (p + 1), from the wallet only (see chargeFine). With a 14-day half-life one bust is forgotten after 14 clean
  // days (p is back to 0: a first bust again), and two drop back a step after about 6 days and are gone after 28.
  PRIORS_HALF_LIFE_DAYS: 14,
  PRIORS_CAP: 3,
  // A first bust (p = 0) suspends only the rest of today: a fine and a bad afternoon, the real punishment is for repeat offenders.
  SUSPEND_DAYS: [0, 2, 4, 7],
  FINE_PENALTY: 10,
  // A bust takes back this share of what poached fish fetched at the fence since the last bust, and FINE_STOLEN_SHARE of what
  // stolen fish fetched. Crime should pay: in the sim (12-01), half back with the impound below leaves a careful poacher about
  // 35-70% ahead of legal play, while daily or chatty crime still loses.
  FINE_POACHED_SHARE: 0.5,
  FINE_STOLEN_SHARE: 0.5,

  // The impound lot: a bust impounds all of the person's gear (it works as the first tier until one release fee is paid), except a
  // first bust: nothing is towed until p reaches FROM_PRIORS. The fee is min(MAX_RATE, RATE_PER_PRIOR x (p + 1)) of the gear's list
  // prices (their current tier on every line, summed), p being the same rounded, capped priors the fine and the suspension use.
  // So a second bust costs 10%, a third 15%, and a fourth and later MAX_RATE.
  IMPOUND: { FROM_PRIORS: 1, RATE_PER_PRIOR: 0.05, MAX_RATE: 0.2 },

  // The fence pays the General Store's price x heat factor x demand factor. Heat factor: HEAT_MIN cold, sliding up to
  // HEAT_MAX at most wanted (hot money moves fast). Demand: DEMAND_STEP off for each poached fish fenced in the chat
  // this fishing day, down to DEMAND_FLOOR. EAGER_AT is the heat factor where the page says the fence is eager.
  FENCE: { HEAT_MIN: 1.1, HEAT_MAX: 1.5, DEMAND_STEP: 0.1, DEMAND_FLOOR: 0.7, EAGER_AT: 1.3 },

  // The tip line: one free tip a fishing day, settled EXPIRY_AWAKE_HOURS later (so a wrong one can't tell you on the spot that
  // they were clean). Flat: a correct tip pays REWARD, a wrong one costs FALSE_REPORT_FINE from the wallet only. The same
  // tipster is paid for the same target at most once every REPAY_DAYS days.
  TIP: { PER_DAY: 1, EXPIRY_AWAKE_HOURS: 8, REWARD: 50, FALSE_REPORT_FINE: 10, REPAY_DAYS: 3 },

  // Stealing a fish off the dock: each person gets PER_DAY a fishing day. A fish stays on the dock until its angler packs
  // up or its fishing day ends (the caller decides that).
  STEAL: { PER_DAY: 1 },

  // "The fish are still biting": now and then on a day's first cast, only to people who've never offended.
  NUDGE: { CHANCE: 0.2, MIN_DAYS: 7 },

  LOOSE_LIPS_QUOTE_MAX: 60, // characters of the giveaway the arrest quotes back
};

const DAY_SECONDS = 86400;
const FENCE_MIN_PRICE = 1;

// ---- Triggers: data, one row each. The key picks the multiplier, the arrest line set, and the museum event's trigger. ----
// Keys are stored (arrests.line_key, museum stats): never rename them.
export type WardenTriggerKey = "message" | "reaction" | "loose_lips" | "at_the_lake" | "fence" | "tip" | "patrol" | "red_handed";
export interface WardenTrigger {
  multiplier: number;
  chat: boolean; // a chat message or reaction: grace, burst, and the mustache apply, and it counts as a message while hot
  post: "reply" | "fresh"; // the arrest replies to what gave you away, or is a fresh post in the main thread
}
export const WARDEN_TRIGGERS: Record<WardenTriggerKey, WardenTrigger> = {
  message: { multiplier: 1, chat: true, post: "reply" }, // you were seen around
  reaction: { multiplier: 0.5, chat: true, post: "reply" }, // replies to the message reacted to
  loose_lips: { multiplier: 3, chat: true, post: "reply" }, // talking about fish
  at_the_lake: { multiplier: 2, chat: true, post: "reply" }, // a fishing command: seen at the dock
  fence: { multiplier: 2, chat: false, post: "fresh" }, // a visit to the fence while watched: one fish, one roll
  tip: { multiplier: 2, chat: false, post: "fresh" }, // the one roll a correct tip makes at once
  patrol: { multiplier: 0.15, chat: false, post: "fresh" }, // the warden checks on someone watched, once an awake hour, however quiet they are
  red_handed: { multiplier: 1, chat: false, post: "reply" }, // a steal's roll on the spot: replies to the dock message the fish was taken from
};
export const WARDEN_MODIFIERS = {
  tipped: { multiplier: 2, cap: 4 }, // per correct active tip on you
  on_the_run: { multiplier: 4 },
} as const;
// The arrest's line set: the trigger, or on_the_run when caught while on the run.
// A tip that auto-catches someone on the run has its own set.
// A victim's tip on their own thief has one too (an automatic arrest, see OffenseRules.victimTipCatches).
export type ArrestLineKey = WardenTriggerKey | "on_the_run" | "tip_on_the_run" | "victim_tip";

// ---- Offenses: the registry. Poaching and theft so far. A later crime is a new row here, not new machinery. ----
// Ids are stored (arrests.offense): never rename them.
// Every crime is against nature (poaching: nobody in the chat is hurt) or against a player (theft: somebody has a victim).
// The category sets the rules in CATEGORY_RULES, so a new crime picks a category and gets all of them.
export type OffenseId = "poaching" | "theft" | "poisoning";
export type OffenseCategory = "nature" | "player" | "chat";
export interface OffenseRules {
  freeFirst: boolean; // the first offense ever is free (no heat, no window), so nobody is busted for not knowing the rules
  victimTipCatches: boolean; // the victim's tip on their thief is an automatic arrest, while the thief is still watched
  fenceHoldWhileHot: boolean; // a fish taken by this crime can't be fenced while its holder is watched (hot or on the run)
  restitution: boolean; // a bust sends the fish taken by this crime back to the people it was taken from, instead of seizing it
}
export const CATEGORY_RULES: Record<OffenseCategory, OffenseRules> = {
  nature: { freeFirst: true, victimTipCatches: false, fenceHoldWhileHot: false, restitution: false },
  player: { freeFirst: false, victimTipCatches: true, fenceHoldWhileHot: true, restitution: true },
  // Against the chat as a whole (poisoning a pet): never free, nobody to tip as a victim, nothing taken to hold or give back.
  chat: { freeFirst: false, victimTipCatches: false, fenceHoldWhileHot: false, restitution: false },
};
// What a fish flagged catches.stolen = 1 was taken by: a crime against a player. The fence hold and restitution read this.
export const AGAINST_PLAYER_RULES: OffenseRules = CATEGORY_RULES.player;
// The offense a watched person is arrested for when none is recorded.
export const DEFAULT_OFFENSE: OffenseId = "poaching";
// A fine is the beans fenced since the last bust (known to the caller) plus a flat penalty.
export interface FineBase {
  flat: number;
}
export interface OffenseContext {
  priorToday: number; // this person's offenses of this kind earlier this fishing day
  lake: LakeTier;
}
export interface OffenseDef extends OffenseRules {
  id: OffenseId;
  against: OffenseCategory;
  heat: (ctx: OffenseContext) => number;
  penalty: {
    seize: "poached_fish" | "none";
    seizeItems: readonly ItemId[]; // unused held goods a bust takes (rat poison, for poisoning)
    feedBanDays: (priors: number) => number; // days a bust bans feeding pets; 0 for every other offense
    fine: (priors: number) => FineBase; // priors: decayed priors before this bust
    suspendDays: (priors: number) => number;
  };
  tipCorrect: "watched"; // what makes a tip about it correct: the target is hot or on the run right now
}

// What a bust takes, shared by every offense: the fine (see chargeFine), the whole Stash and the impound lot (see impoundFee).
const SHARED_PENALTY: OffenseDef["penalty"] = {
  seize: "poached_fish",
  seizeItems: [],
  feedBanDays: () => 0,
  fine: (priors) => ({ flat: WARDEN.FINE_PENALTY * (roundPriors(priors) + 1) }),
  suspendDays: (priors) => suspensionDays(priors),
};

export const OFFENSES: Record<OffenseId, OffenseDef> = {
  poaching: {
    id: "poaching",
    against: "nature",
    ...CATEGORY_RULES.nature,
    // Deeper into a poaching spree, and in front of a busier lake, is hotter.
    heat: ({ priorToday, lake }) => WARDEN.HEAT_PER_CAST * (1 + WARDEN.HEAT_DEPTH_STEP * Math.max(0, priorToday)) * WARDEN.WITNESSES[lake],
    penalty: SHARED_PENALTY,
    tipCorrect: "watched",
  },
  // Stealing a fish off the dock: a flat heat, the same penalty, and a tip is right while the thief is hot, like poaching.
  // Against a player: never free, the fence holds the fish while the thief is hot, the victim's tip arrests, a bust gives it back.
  theft: {
    id: "theft",
    against: "player",
    ...CATEGORY_RULES.player,
    heat: () => WARDEN.THEFT_HEAT,
    penalty: SHARED_PENALTY,
    tipCorrect: "watched",
  },
  // Feeding a pet laced fish: a flat heat, against the chat (never free, no victim tip, nothing to restitute). A bust also takes unused
  // rat poison and bans the poisoner from feeding pets for a week.
  poisoning: {
    id: "poisoning",
    against: "chat",
    ...CATEGORY_RULES.chat,
    heat: () => WARDEN.POISON_HEAT,
    penalty: { ...SHARED_PENALTY, seizeItems: ["rat_poison"], feedBanDays: () => WARDEN.POISON_FEED_BAN_DAYS },
    tipCorrect: "watched",
  },
};

// ---- Heat ----

export function heatTier(heat: number): HeatTier {
  let tier: HeatTier = "clean";
  for (const band of WARDEN.TIERS) {
    if (heat >= band.atLeast) {
      tier = band.tier;
    }
  }
  return tier;
}

// What a tier is called where one is named at all (the museum's crime blotter shows only the chat's hottest, never a person).
export const HEAT_TIER_NAMES: Record<HeatTier, string> = {
  clean: "Clean",
  person_of_interest: "Person of interest",
  wanted: "Wanted",
  most_wanted: "Most wanted",
};

// The heat a tier starts at (see TIERS).
function tierFloor(tier: HeatTier): number {
  return WARDEN.TIERS.find((band) => band.tier === tier)?.atLeast ?? 0;
}

function halve(value: number, elapsedSec: number, halfLifeDays: number): number {
  return value * 0.5 ** (Math.max(0, elapsedSec) / (halfLifeDays * DAY_SECONDS));
}

export function decayHeat(heat: number, elapsedSec: number): number {
  return halve(heat, elapsedSec, WARDEN.HEAT_HALF_LIFE_DAYS);
}

export function decayPriors(priors: number, elapsedSec: number): number {
  return halve(priors, elapsedSec, WARDEN.PRIORS_HALF_LIFE_DAYS);
}

// The first offense ever, of any kind, is free: no heat, no hot window. It unlocks the black market, so nobody is busted
// for not knowing the rules. offensesCommitted counts every offense before this one: a total, or a count per offense id.
export function isFreeOffense(offensesCommitted: number | Partial<Record<OffenseId, number>>): boolean {
  const total =
    typeof offensesCommitted === "number" ? offensesCommitted : Object.values(offensesCommitted).reduce<number>((sum, n) => sum + (n ?? 0), 0);
  return total <= 0;
}

// Whether this offense is free this time: only a crime against nature (freeFirst), and only as the first offense of any kind.
export function offenseIsFree(offense: OffenseId, offensesCommitted: number | Partial<Record<OffenseId, number>>): boolean {
  return OFFENSES[offense].freeFirst && isFreeOffense(offensesCommitted);
}

// The offense a victim's tip arrests for: the target's latest offense if it has a victim to tip, else the first one that does.
// null when no offense does.
export function victimTipOffense(latest: OffenseId | null): OffenseId | null {
  if (latest !== null && OFFENSES[latest].victimTipCatches) {
    return latest;
  }
  return (Object.values(OFFENSES).find((def) => def.victimTipCatches)?.id) ?? null;
}

// Whether a fish taken by a crime against a player is held back from the fence: its holder is watched (hot or on the run).
export function fenceHolds(stolen: boolean, watched: boolean): boolean {
  return stolen && watched && AGAINST_PLAYER_RULES.fenceHoldWhileHot;
}

// The hot window ended with no arrest: the warden lost your trail. On top of the normal decay.
export function trailLostHeat(heat: number): number {
  return heat * WARDEN.TRAIL_LOST_FACTOR;
}

// ---- Rolls ----

// A trigger's multiplier with every modifier on it: each correct active tip doubles it (tips together capped), on the run
// quadruples it, and all the modifiers together are capped at MODIFIER_CAP.
export function rollMultiplier(trigger: WardenTriggerKey, mods: { correctTips: number; onTheRun: boolean }): number {
  const { tipped, on_the_run } = WARDEN_MODIFIERS;
  const tips = Math.max(0, mods.correctTips);
  const tipFactor = tips > 0 ? Math.min(tipped.cap, tipped.multiplier ** tips) : 1;
  const runFactor = mods.onTheRun ? on_the_run.multiplier : 1;
  return WARDEN_TRIGGERS[trigger].multiplier * Math.min(WARDEN.MODIFIER_CAP, tipFactor * runFactor);
}

export function rollChance(heat: number, multiplier: number): number {
  return 1 - Math.exp(-WARDEN.K_MSG * Math.max(0, heat) * Math.max(0, multiplier));
}

// Whether this trigger gets a roll at all. Non-chat triggers always do. Chat triggers don't before graceUntil (just after
// an offense), and not within BURST_SECONDS of the last roll.
export function mayRoll(input: { trigger: WardenTriggerKey; now: number; graceUntil: number | null; lastRollAt: number | null }): boolean {
  if (!WARDEN_TRIGGERS[input.trigger].chat) {
    return true;
  }
  if (input.graceUntil !== null && input.now < input.graceUntil) {
    return false;
  }
  return input.lastRollAt === null || input.now - input.lastRollAt >= WARDEN.BURST_SECONDS;
}

// ---- Times (the awake window is injected) ----

export function hotUntil(now: number, awake: AwakeWindow): number {
  return awake.deadline(now, WARDEN.HOT_AWAKE_HOURS);
}

export function onTheRunUntil(now: number, awake: AwakeWindow): number {
  return awake.deadline(now, WARDEN.ON_THE_RUN_AWAKE_HOURS);
}

export function patrolAt(now: number, awake: AwakeWindow): number {
  return awake.deadline(now, WARDEN.PATROL_EVERY_AWAKE_HOURS);
}

export function tipExpiresAt(now: number, awake: AwakeWindow): number {
  return awake.deadline(now, WARDEN.TIP.EXPIRY_AWAKE_HOURS);
}

// ---- Penalties ----

// The priors a penalty counts: round(priors), 0 to PRIORS_CAP.
export function roundPriors(priors: number): number {
  return Math.min(WARDEN.PRIORS_CAP, Math.max(0, Math.round(priors)));
}

// Fishing days of suspension after today, by round(priors), at most PRIORS_CAP. The last value repeats.
export function suspensionDays(priors: number): number {
  const days = WARDEN.SUSPEND_DAYS;
  return days[Math.min(days.length - 1, roundPriors(priors))] ?? 0;
}

// What a fine costs, worked out the one way every fine is charged (the Store DO's collectFine, and the sim). fenced: the
// beans this person fenced since their last bust. balance: their wallet before the fine. The fine is fenced + the base's
// flat penalty. The wallet pays what it can, down to 0 and never lower; the rest is forgiven. There is no debt.
export interface FineCharge {
  amount: number; // the fine assessed
  paid: number; // from the wallet now
  forgiven: number; // amount - paid: what the wallet couldn't cover
}
// fenced: what poached fish fetched since the last bust, counted at FINE_POACHED_SHARE. fencedStolen: what stolen fish fetched,
// counted at FINE_STOLEN_SHARE. One rounding over both shares.
export function chargeFine(input: { base: FineBase; fenced: number; fencedStolen?: number; balance: number }): FineCharge {
  const amount =
    Math.round(WARDEN.FINE_POACHED_SHARE * Math.max(0, input.fenced) + WARDEN.FINE_STOLEN_SHARE * Math.max(0, input.fencedStolen ?? 0)) +
    Math.max(0, input.base.flat);
  const paid = Math.min(Math.max(0, input.balance), amount);
  return { amount, paid, forgiven: amount - paid };
}

// The impound lot's release fee, set at the bust: round(min(MAX_RATE, RATE_PER_PRIOR x (p + 1)) x listed). listed: the list prices
// of the tiers the person owns, summed over every gear line (see ownedListPrice in gear.ts; passed in so this file stays free
// of runtime imports). p: the priors before this bust (rounded and capped here like the fine's). 0 on a first bust (p below
// FROM_PRIORS) and when nothing is above tier 0, which is also when nothing is impounded.
export function impoundFee(priors: number, listed: number): number {
  const p = roundPriors(priors);
  if (p < WARDEN.IMPOUND.FROM_PRIORS) {
    return 0;
  }
  const rate = Math.min(WARDEN.IMPOUND.MAX_RATE, WARDEN.IMPOUND.RATE_PER_PRIOR * (p + 1));
  return Math.round(rate * Math.max(0, listed));
}

// ---- The fence ----

// Hot money: the hotter you are, the more the fence pays to move the fish fast, up to HEAT_MAX at most wanted.
export function fenceHeatFactor(heat: number): number {
  const { HEAT_MIN, HEAT_MAX } = WARDEN.FENCE;
  return HEAT_MIN + (HEAT_MAX - HEAT_MIN) * Math.min(1, Math.max(0, heat) / tierFloor("most_wanted"));
}

// Each poached fish fenced in the chat this fishing day knocks a step off, down to the floor. Back to 1 at sunrise.
export function fenceDemandFactor(fencedToday: number): number {
  const { DEMAND_STEP, DEMAND_FLOOR } = WARDEN.FENCE;
  return Math.max(DEMAND_FLOOR, 1 - DEMAND_STEP * Math.max(0, fencedToday));
}

export function fencePrice(storePrice: number, heat: number, fencedToday: number): number {
  return Math.max(FENCE_MIN_PRICE, Math.round(storePrice * fenceHeatFactor(heat) * fenceDemandFactor(fencedToday)));
}

// The page's only hint that heat is pushing the price up: "The fence is eager to move these."
export function fenceEager(heat: number): boolean {
  return fenceHeatFactor(heat) >= WARDEN.FENCE.EAGER_AT;
}

// ---- Tips ----

// What a tip was about: the target is hot (a hot window is open) or on the run.
export type WatchKind = "hot" | "on_the_run";

// A tip on someone on the run is an automatic catch, with no roll. A tip on someone merely hot makes the one tip roll.
export function tipAutoCatches(watchKind: WatchKind | null): boolean {
  return watchKind === "on_the_run";
}

// Whether a tipster is paid for a correct tip on this target: not if they were paid for the same target less than REPAY_DAYS
// days ago. lastPaidAt: when they were last paid for this target (seconds), null if never.
export function tipPayable(now: number, lastPaidAt: number | null): boolean {
  return lastPaidAt === null || now - lastPaidAt >= WARDEN.TIP.REPAY_DAYS * DAY_SECONDS;
}

// ---- The nudge ----

// "🎣 The fish are still biting." on a day's first cast, now and then, at most once every MIN_DAYS fishing days, and
// never to anyone who has offended (they already know). dayNumber and lastNudgeDay are fishing day numbers.
export function shouldNudge(
  input: { firstCastToday: boolean; offensesCommitted: number; lastNudgeDay: number | null; dayNumber: number },
  random: () => number = Math.random
): boolean {
  if (!input.firstCastToday || input.offensesCommitted > 0) {
    return false;
  }
  if (input.lastNudgeDay !== null && input.dayNumber - input.lastNudgeDay < WARDEN.NUDGE.MIN_DAYS) {
    return false;
  }
  return random() < WARDEN.NUDGE.CHANCE;
}

// ---- The chat hook (the keyword list lives here, next to the triggers) ----

// Commands that put you at the lake (the at_the_lake trigger), lowercased, without the "/".
export const FISHING_COMMANDS: readonly string[] = ["fish", "fishing", "store", "trophies", "bottles"];
// Words that give you away (the loose_lips trigger), matched as whole words, any case. Species names are added by the
// caller (see looseLipsPattern), so a new species counts on its own.
export const LOOSE_LIPS_WORDS: readonly string[] = [
  "fish",
  "fishing",
  "fished",
  "caught",
  "catch",
  "lb",
  "lbs",
  "lake",
  "warden",
  "poach",
  "poached",
  "poaching",
  "license",
  "bait",
  "hook",
  "beans", // not "bean": the chat has a been/bean counter
];
// Emoji that give you away, anywhere in the text.
export const LOOSE_LIPS_EMOJI: readonly string[] = ["🎣", "🐟", "🐠", "🐡", "🦈", "🎏", "🫘"];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// One pattern for every giveaway: LOOSE_LIPS_WORDS and the species names as whole words (not "selfish"; "40lb" still
// counts), case-insensitive, plus LOOSE_LIPS_EMOJI anywhere. A space in a species name ("striped bass") matches any run
// of whitespace. Not global, so test() keeps no state between messages. Build it once.
export function looseLipsPattern(speciesNames: readonly string[]): RegExp {
  const words = [...new Set([...LOOSE_LIPS_WORDS, ...speciesNames].map((w) => w.trim().toLowerCase()).filter((w) => w))]
    .sort((a, b) => b.length - a.length)
    .map((w) => escapeRegExp(w).replace(/\s+/g, "\\s+"));
  const emoji = LOOSE_LIPS_EMOJI.map(escapeRegExp);
  return new RegExp(`(?<![\\p{L}\\p{M}])(?:${words.join("|")})(?![\\p{L}\\p{M}])|${emoji.join("|")}`, "iu");
}

export interface ActivityInput {
  text: string | null;
  command: string | null; // lowercased, no "/" or "@bot"
  isReaction: boolean;
}

export type ActivityTrigger = Extract<WardenTriggerKey, "message" | "reaction" | "loose_lips" | "at_the_lake">;

// Which trigger a chat message or reaction is. A reaction is always a reaction. A fishing command beats loose lips (it's
// the more specific giveaway), and everything else, stickers and photos included, is an ordinary message.
export function classifyActivity(input: ActivityInput, looseLips: RegExp): ActivityTrigger {
  if (input.isReaction) {
    return "reaction";
  }
  // The hook passes the command clean; trim a stray "/" or "@bot" anyway.
  const command = input.command?.replace(/^\//, "").split("@")[0]?.toLowerCase() ?? null;
  if (command !== null && FISHING_COMMANDS.includes(command)) {
    return "at_the_lake";
  }
  if (input.text !== null && looseLips.test(input.text)) {
    return "loose_lips";
  }
  return "message";
}
