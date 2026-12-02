// Checks the warden's pure math and lines (Node 24+ runs the .ts imports directly): heat, rolls, fines and tips in
// src/warden-math.ts, the awake window in src/awake-hours.ts, and every line in src/warden-lines.ts. Randomness is a
// seeded mulberry32, so a run is the same every time. Run after touching any of them: `npm run test:poaching`. Exits
// non-zero if anything fails.
import { FISHING_CONFIG, SPECIES_CATALOGUE, castLegality, legalCastsToday, poachedCastsBefore } from "../src/fishing-math.ts";
import { ownedListPrice } from "../src/gear.ts";
import { AWAKE_WINDOW, awakeWindow } from "../src/awake-hours.ts";
import { EASTERN_CLOCK, easternToUtc } from "../src/eastern-time.ts";
import {
  AGAINST_PLAYER_RULES,
  CATEGORY_RULES,
  FISHING_COMMANDS,
  LOOSE_LIPS_EMOJI,
  LOOSE_LIPS_WORDS,
  DEFAULT_OFFENSE,
  OFFENSES,
  WARDEN,
  WARDEN_TRIGGERS,
  chargeFine,
  classifyActivity,
  decayHeat,
  decayPriors,
  fenceDemandFactor,
  fenceEager,
  fenceHeatFactor,
  fencePrice,
  impoundFee,
  heatTier,
  hotUntil,
  fenceHolds,
  isFreeOffense,
  looseLipsPattern,
  mayRoll,
  offenseIsFree,
  onTheRunUntil,
  rollChance,
  rollMultiplier,
  shouldNudge,
  suspensionDays,
  tipAutoCatches,
  tipExpiresAt,
  tipPayable,
  trailLostHeat,
  victimTipOffense,
} from "../src/warden-math.ts";
import {
  ARREST_FOOTER,
  ARREST_FOOTER_NO_RUN,
  ARREST_LINES,
  FEED_BAN_LINE,
  POISON_LINES,
  FISHING_THREAD_LINES,
  INTRO_LINE,
  FEED_LINES,
  FENCE_LINES,
  HOT_LINE,
  NOTICE_LINES,
  NUDGE_LINES,
  OUTCOME_LINES,
  PACK_LINES,
  PAY_POPUP,
  PENALTY_LINE,
  PENALTY_LINE_BROKE,
  STEAL_LINES,
  STEAL_POPUP,
  TIP_ANSWER,
  VOID_LINE,
  fillLine,
} from "../src/warden-lines.ts";

const failures = [];
const check = (ok, label) => {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) failures.push(label);
};
const near = (a, b, tolerance = 1e-9) => Math.abs(a - b) <= tolerance;
const pct = (p) => `${(p * 100).toFixed(1)}%`;

// mulberry32: a small seeded generator, so the statistical checks give the same answer every run.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY = 86400;
const AWAKE = awakeWindow(EASTERN_CLOCK);
// Epoch seconds of an Eastern wall-clock time.
const et = (year, month, day, hour, minute = 0) => easternToUtc(year, month, day, hour).getTime() / 1000 + minute * 60;
const utc = (year, month, day, hour, minute = 0) => Date.UTC(year, month - 1, day, hour, minute) / 1000;
const iso = (sec) => new Date(sec * 1000).toISOString().slice(0, 16).replace("T", " ") + "Z";

console.log("Rolls");
check(WARDEN.K_MSG === 0.024 && WARDEN.BURST_SECONDS === 60 && WARDEN.GRACE_SECONDS === 300, `K_MSG 0.024, burst 60s, grace 300s: ${WARDEN.K_MSG}, ${WARDEN.BURST_SECONDS}s, ${WARDEN.GRACE_SECONDS}s`);
// A typical heat inside each tier above clean (see K_MSG): about 5% / 10% / 23% a message. 4.35 is one busy-lake outing.
const TYPICAL = [["person_of_interest", 2, 0.05], ["wanted", 4.35, 0.1], ["most_wanted", 11, 0.23]];
for (const [tier, heat, target] of TYPICAL) {
  const p = rollChance(heat, WARDEN_TRIGGERS.message.multiplier);
  check(heatTier(heat) === tier && Math.abs(p - target) <= 0.006, `a message at heat ${heat} (${tier}) is about ${pct(target)}: ${pct(p)}`);
}
const tenAtSix = 1 - (1 - rollChance(4.35, 1)) ** 10;
check(tenAtSix >= 0.6 && tenAtSix <= 0.7, `10 messages at heat 4.35 (wanted) is between 60% and 70%: ${pct(tenAtSix)}`);
{
  const random = mulberry32(1);
  let caught = 0;
  const trials = 20000;
  for (let n = 0; n < trials; n++) {
    for (let m = 0; m < 10; m++) {
      if (random() < rollChance(4.35, 1)) {
        caught++;
        break;
      }
    }
  }
  check(Math.abs(caught / trials - tenAtSix) <= 0.015, `...and seeded draws agree: ${pct(caught / trials)} over ${trials} tens`);
}
check(rollChance(0, 4) === 0 && rollChance(5, 0) === 0, "no heat or no multiplier never rolls");
check(rollChance(-3, 1) === 0, "negative heat counts as none");
check(rollChance(6, 2) > rollChance(6, 1) && rollChance(7, 1) > rollChance(6, 1), "more heat or a bigger multiplier is more likely");

console.log("\nTiers");
for (const [heat, tier] of [[0, "clean"], [0.99, "clean"], [1, "person_of_interest"], [2.99, "person_of_interest"], [3, "wanted"], [7.99, "wanted"], [8, "most_wanted"], [100, "most_wanted"], [-1, "clean"]]) {
  check(heatTier(heat) === tier, `heat ${heat} is ${tier}: ${heatTier(heat)}`);
}

console.log("\nHeat and priors decay");
const HALF = WARDEN.HEAT_HALF_LIFE_DAYS * DAY;
check(WARDEN.HEAT_HALF_LIFE_DAYS === 3 && near(decayHeat(8, HALF), 4), `heat halves in ${WARDEN.HEAT_HALF_LIFE_DAYS} days: 8 -> ${decayHeat(8, HALF)}`);
check(near(decayHeat(8, 2 * HALF), 2), `and quarters in ${2 * WARDEN.HEAT_HALF_LIFE_DAYS}: ${decayHeat(8, 2 * HALF)}`);
check(near(decayHeat(8, HALF / 2), 8 / Math.SQRT2), `continuously, not by the day: half a half-life is ${decayHeat(8, HALF / 2).toFixed(3)}`);
check(decayHeat(8, 0) === 8 && decayHeat(8, -DAY) === 8, "no time (or time running backwards) leaves heat alone");
check(near(decayPriors(2, 14 * DAY), 1), `priors halve in ${WARDEN.PRIORS_HALF_LIFE_DAYS} days: 2 -> ${decayPriors(2, 14 * DAY)}`);
check(near(trailLostHeat(6), 4.2), `losing the trail takes heat to ${WARDEN.TRAIL_LOST_FACTOR}: 6 -> ${trailLostHeat(6)}`);

console.log("\nmayRoll");
const offense = 1_764_000_000;
const graceUntil = offense + WARDEN.GRACE_SECONDS;
for (const trigger of ["message", "reaction", "loose_lips", "at_the_lake"]) {
  const at299 = mayRoll({ trigger, now: offense + 299, graceUntil, lastRollAt: null });
  const at300 = mayRoll({ trigger, now: offense + 300, graceUntil, lastRollAt: null });
  check(!at299 && at300, `${trigger}: no roll 299 s after a poach, a roll at 300 s`);
}
const now = offense + 3600;
check(!mayRoll({ trigger: "message", now, graceUntil, lastRollAt: now - 59 }), "burst: no roll 59 s after the last");
check(mayRoll({ trigger: "message", now, graceUntil, lastRollAt: now - 60 }), "burst: a roll at 60 s");
check(mayRoll({ trigger: "message", now, graceUntil: null, lastRollAt: null }), "nothing in the way: a roll");
for (const trigger of ["fence", "tip"]) {
  check(mayRoll({ trigger, now: offense + 1, graceUntil, lastRollAt: offense }), `${trigger} always rolls, grace and burst or not`);
}

console.log("\nTrigger stacking");
for (const [tips, expected] of [[0, 1], [1, 2], [2, 4], [3, 4]]) {
  const m = rollMultiplier("message", { correctTips: tips, onTheRun: false });
  check(m === expected, `${tips} correct tips: x${m}`);
}
check(rollMultiplier("message", { correctTips: 0, onTheRun: true }) === 4, "on the run alone: x4");
check(rollMultiplier("message", { correctTips: 1, onTheRun: true }) === 8, "a tip and on the run: x8");
check(rollMultiplier("message", { correctTips: 3, onTheRun: true }) === 8, `tips and on the run are capped at x${WARDEN.MODIFIER_CAP}`);
check(
  rollMultiplier("fence", { correctTips: 3, onTheRun: true }) === WARDEN_TRIGGERS.fence.multiplier * WARDEN.MODIFIER_CAP,
  `the cap is on the modifiers, not the trigger: the fence is x${WARDEN_TRIGGERS.fence.multiplier} x ${WARDEN.MODIFIER_CAP}`
);
check(WARDEN_TRIGGERS.patrol.multiplier === 0.15 && !WARDEN_TRIGGERS.patrol.chat && WARDEN_TRIGGERS.patrol.post === "fresh", "patrol: x0.15, not chat, a fresh post");
check(WARDEN_TRIGGERS.red_handed.multiplier === 1 && !WARDEN_TRIGGERS.red_handed.chat && WARDEN_TRIGGERS.red_handed.post === "reply", "red_handed: x1, not chat, replies to the dock message");
check(WARDEN.PATROL_EVERY_AWAKE_HOURS === 1, "a patrol rolls every awake hour");
check(!("PATROL_MEAN_AWAKE_HOURS" in WARDEN), "the old mean-gap patrol config is gone");
for (const [key, trigger] of Object.entries(WARDEN_TRIGGERS)) {
  check(rollMultiplier(key, { correctTips: 0, onTheRun: false }) === trigger.multiplier, `${key} alone: x${trigger.multiplier}`);
}

console.log("\nThe awake window");
check(AWAKE_WINDOW.START_HOUR_ET === 10 && AWAKE_WINDOW.END_HOUR_ET === 22, "10am to 10pm ET");
// Mon Nov 16 2026 is EST (UTC-5); Thu Oct 15 2026 is EDT (UTC-4).
check(et(2026, 11, 16, 10) === utc(2026, 11, 16, 15) && et(2026, 10, 15, 10) === utc(2026, 10, 15, 14), "the test's Eastern times are EST and EDT");
for (const [label, sec, awake] of [
  ["9:59 EST", et(2026, 11, 16, 9, 59), false],
  ["10:00 EST", et(2026, 11, 16, 10), true],
  ["21:59 EST", et(2026, 11, 16, 21, 59), true],
  ["22:00 EST", et(2026, 11, 16, 22), false],
  ["9:59 EDT", et(2026, 10, 15, 9, 59), false],
  ["10:00 EDT", et(2026, 10, 15, 10), true],
  ["21:59 EDT", et(2026, 10, 15, 21, 59), true],
  ["22:00 EDT", et(2026, 10, 15, 22), false],
  ["3am", et(2026, 11, 16, 3), false],
]) {
  check(AWAKE.isAwake(sec) === awake, `isAwake at ${label}: ${AWAKE.isAwake(sec)}`);
}

const deadlines = [
  ["9pm + 8: 5pm the next day", et(2026, 11, 16, 21), 8, et(2026, 11, 17, 17)],
  ["2am + 8: 6pm the same day", et(2026, 11, 16, 2), 8, et(2026, 11, 16, 18)],
  ["11am + 8: 7pm the same day", et(2026, 11, 16, 11), 8, et(2026, 11, 16, 19)],
  ["11am + 12: 11am the next day", et(2026, 11, 16, 11), 12, et(2026, 11, 17, 11)],
  ["10pm + 8: 6pm the next day", et(2026, 11, 16, 22), 8, et(2026, 11, 17, 18)],
  ["9:30pm + 0.5: 10pm on the dot", et(2026, 11, 16, 21, 30), 0.5, et(2026, 11, 16, 22)],
  ["anything + 0: itself", et(2026, 11, 16, 3), 0, et(2026, 11, 16, 3)],
  ["Fri 9pm + 30: Mon 3pm, through the weekend", et(2026, 11, 13, 21), 30, et(2026, 11, 16, 15)],
  ["Nov 30 9pm + 8: Dec 1 5pm, across the month", et(2026, 11, 30, 21), 8, et(2026, 12, 1, 17)],
  ["Dec 31 9pm + 8: Jan 1 5pm, across the year", et(2026, 12, 31, 21), 8, et(2027, 1, 1, 17)],
  // DST ends Sun Nov 1 2026 at 2am: Sat 9pm EDT is 01:00Z, Sun 5pm EST is 22:00Z. 21 real hours, 8 of them awake.
  ["Sat Oct 31 9pm EDT + 8: Sun Nov 1 5pm EST", utc(2026, 11, 1, 1), 8, utc(2026, 11, 1, 22)],
  ["Sat Oct 31 2am EDT + 24: Sun Nov 1 10pm EST", utc(2026, 10, 31, 6), 24, utc(2026, 11, 2, 3)],
  // DST starts Sun Mar 8 2026 at 2am: Sat 9pm EST is 02:00Z, Sun 5pm EDT is 21:00Z.
  ["Sat Mar 7 9pm EST + 8: Sun Mar 8 5pm EDT", utc(2026, 3, 8, 2), 8, utc(2026, 3, 8, 21)],
];
for (const [label, start, hours, expected] of deadlines) {
  const got = AWAKE.deadline(start, hours);
  check(got === expected, `deadline ${label}${got === expected ? "" : `: got ${iso(got)}, wanted ${iso(expected)}`}`);
}

const betweens = [
  ["9am to 11am", et(2026, 11, 16, 9), et(2026, 11, 16, 11), 1],
  ["10:30 to 10:45", et(2026, 11, 16, 10, 30), et(2026, 11, 16, 10, 45), 0.25],
  ["9pm to 11am the next day", et(2026, 11, 16, 21), et(2026, 11, 17, 11), 2],
  ["11pm to 9am", et(2026, 11, 16, 23), et(2026, 11, 17, 9), 0],
  ["a week, midnight to midnight", et(2026, 11, 16, 0), et(2026, 11, 23, 0), 84],
  ["Fri 9pm to Mon 3pm", et(2026, 11, 13, 21), et(2026, 11, 16, 15), 30],
  ["the 25-hour day DST ends", et(2026, 11, 1, 0), et(2026, 11, 2, 0), 12],
  ["the 23-hour day DST starts", et(2026, 3, 8, 0), et(2026, 3, 9, 0), 12],
  ["Sat 9pm EDT to Sun 5pm EST", utc(2026, 11, 1, 1), utc(2026, 11, 1, 22), 8],
  ["backwards", et(2026, 11, 16, 15), et(2026, 11, 16, 11), 0],
  ["nothing", et(2026, 11, 16, 15), et(2026, 11, 16, 15), 0],
];
for (const [label, start, end, expected] of betweens) {
  const got = AWAKE.hoursBetween(start, end);
  check(near(got, expected), `hoursBetween ${label}: ${got}`);
}
{
  // deadline and hoursBetween agree from anywhere in the day, DST weekends included.
  const random = mulberry32(2);
  let agree = 0;
  const trials = 300;
  for (let n = 0; n < trials; n++) {
    const start = utc(2026, 1, 1, 0) + Math.floor(random() * 365 * DAY);
    const hours = random() * 40;
    if (near(AWAKE.hoursBetween(start, AWAKE.deadline(start, hours)), hours, 1e-6)) agree++;
  }
  check(agree === trials, `hoursBetween(start, deadline(start, h)) is h from ${trials} random starts (${agree})`);
}

console.log("\nWarden times");
for (const start of [et(2026, 11, 16, 11), et(2026, 11, 16, 21), et(2026, 11, 16, 3), utc(2026, 11, 1, 1)]) {
  const hot = hotUntil(start, AWAKE);
  const tip = tipExpiresAt(start, AWAKE);
  const run = onTheRunUntil(start, AWAKE);
  check(
    near(AWAKE.hoursBetween(start, hot), 8) && hot === AWAKE.deadline(start, 8) && near(AWAKE.hoursBetween(start, tip), 8) && tip === hot,
    `hotUntil and tipExpiresAt are 8 awake hours from ${iso(start)}: ${iso(hot)}`
  );
  check(near(AWAKE.hoursBetween(start, run), WARDEN.ON_THE_RUN_AWAKE_HOURS), `on the run is ${WARDEN.ON_THE_RUN_AWAKE_HOURS} awake hours: ${iso(run)}`);
}

console.log("\nThe fence");
check(near(fenceHeatFactor(0), 1.1), `heat factor at heat 0: ${fenceHeatFactor(0)}`);
check(near(fenceHeatFactor(8), 1.5), `at heat 8 (most wanted): ${fenceHeatFactor(8)}`);
check(near(fenceHeatFactor(20), 1.5), `capped past that, at heat 20: ${fenceHeatFactor(20)}`);
check(near(fenceHeatFactor(4), 1.3), `halfway at heat 4: ${fenceHeatFactor(4)}`);
check(fenceDemandFactor(0) === 1 && near(fenceDemandFactor(1), 0.9) && near(fenceDemandFactor(2), 0.8), "demand drops a tenth a fish");
check(near(fenceDemandFactor(3), 0.7) && fenceDemandFactor(10) === WARDEN.FENCE.DEMAND_FLOOR, `down to the floor: ${fenceDemandFactor(10)}`);
check(fencePrice(0, 0, 10) === 1 && fencePrice(1, 0, 10) === 1, "the fence always pays at least 🫘1");
check(fencePrice(100, 0, 0) === 110 && fencePrice(100, 20, 0) === 150 && fencePrice(100, 0, 10) === 77, "🫘100 at the store: 110 cold, 150 hot, 77 cold and slow");
{
  let low = Infinity;
  let high = -Infinity;
  for (let heat = 0; heat <= 30; heat += 0.25) {
    for (let fenced = 0; fenced <= 12; fenced++) {
      const factor = fenceHeatFactor(heat) * fenceDemandFactor(fenced);
      low = Math.min(low, factor);
      high = Math.max(high, factor);
    }
  }
  check(low >= 0.77 - 1e-9 && high <= 1.5 + 1e-9, `the fence pays 0.77 to 1.5 of the store's price: ${low.toFixed(3)} to ${high.toFixed(3)}`);
}
check(!fenceEager(0) && !fenceEager(3.9) && fenceEager(4) && fenceEager(20), `eager from a heat factor of ${WARDEN.FENCE.EAGER_AT}`);
{
  const prices = [0, 1, 2, 3].map((n) => fencePrice(100, 0, n));
  check(prices.join() === "110,99,88,77", `each fish fenced steps the chat's demand: ${prices.join(", ")}`);
  check(fencePrice(100, 0, 0) === 110 && fencePrice(1, 0, 20) >= 1, "a visit is one fish: priced at the demand so far, never under 🫘1");
}

console.log("\nTips");
check(WARDEN.TIP.REWARD === 50 && WARDEN.TIP.FALSE_REPORT_FINE === 10 && WARDEN.TIP.REPAY_DAYS === 3, "a correct tip pays 🫘50, a false one costs 🫘10, repaid every 3 days");
check(!("BOUNTY_SHARE" in WARDEN.TIP), "no bounty out of the fine");
check(tipAutoCatches("on_the_run") && !tipAutoCatches("hot") && !tipAutoCatches(null), "a tip on someone on the run is an automatic catch; hot or nobody is not");
{
  const t = et(2026, 11, 16, 12);
  check(tipPayable(t, null), "paid when never paid for this target");
  check(!tipPayable(t, t - 3 * DAY + 1) && tipPayable(t, t - 3 * DAY), "not within 3 days of the last payment for the same target, paid at 3 days");
}

console.log("\nThe nudge");
const nudge = (input, random = () => 0) => shouldNudge({ firstCastToday: true, offensesCommitted: 0, lastNudgeDay: null, dayNumber: 100, ...input }, random);
check(nudge({}), "a clean first cast can be nudged");
check(!nudge({ firstCastToday: false }), "never on a later cast");
check(!nudge({ offensesCommitted: 1 }), "never after an offense");
check(!nudge({ lastNudgeDay: 94 }) && nudge({ lastNudgeDay: 93 }), `at most once in ${WARDEN.NUDGE.MIN_DAYS} fishing days`);
check(nudge({}, () => 0.19) && !nudge({}, () => 0.2), `with chance ${WARDEN.NUDGE.CHANCE}`);
{
  const random = mulberry32(5);
  let yes = 0;
  for (let n = 0; n < 20000; n++) if (nudge({}, random)) yes++;
  check(Math.abs(yes / 20000 - WARDEN.NUDGE.CHANCE) <= 0.01, `seeded: ${pct(yes / 20000)} of first casts`);
}

console.log("\nOffenses");
check(isFreeOffense(0) && !isFreeOffense(1) && !isFreeOffense(7), "only the first offense ever is free (isFreeOffense: the count)");
check(isFreeOffense({}) && isFreeOffense({ poaching: 0, theft: 0 }), "the first offense of any kind is free (counts per kind)");
check(!isFreeOffense({ poaching: 1 }) && !isFreeOffense({ theft: 1 }) && !isFreeOffense({ poaching: 0, theft: 2 }), "...and a theft makes a poach not free, and the other way round");
const poaching = OFFENSES.poaching;
check(poaching.id === "poaching" && poaching.tipCorrect === "watched" && poaching.penalty.seize === "poached_fish", "poaching seizes the poached fish; a tip is right while watched");
check(
  near(poaching.heat({ priorToday: 0, lake: "busy" }), 0.75) && near(poaching.heat({ priorToday: 2, lake: "busy" }), 1.2),
  `heat grows with each poach that day: ${poaching.heat({ priorToday: 0, lake: "busy" })}, then ${poaching.heat({ priorToday: 2, lake: "busy" }).toFixed(2)} on the third`
);
check(
  near(poaching.heat({ priorToday: 0, lake: "fresh" }), 0.45) && near(poaching.heat({ priorToday: 1, lake: "fished_out" }), 1.56),
  "and with witnesses: 0.45 fresh, 1.56 for a second poach fished out"
);
// One outing against a habit: four poaches at 11am ET, the window ending 8 awake hours later (7pm).
const outingHeat = (lake) => [0, 1, 2, 3].reduce((h, n) => h + poaching.heat({ priorToday: n, lake }), 0);
const windowEnd = (heat) => trailLostHeat(decayHeat(heat, 8 * 3600));
for (const lake of ["calm", "busy", "crowded", "fished_out"]) {
  check(heatTier(outingHeat(lake)) === "wanted", `one 4-poach outing at a ${lake} lake is wanted, not most wanted (${outingHeat(lake).toFixed(2)})`);
}
check(heatTier(outingHeat("fresh")) === "person_of_interest", `...and at a fresh lake only a person of interest (${outingHeat("fresh").toFixed(2)})`);
check(
  ["calm", "busy"].every((lake) => heatTier(windowEnd(outingHeat(lake))) !== "wanted" && heatTier(windowEnd(outingHeat(lake))) !== "most_wanted"),
  `one outing (calm or busy lake) ends its window below wanted: busy ${windowEnd(outingHeat("busy")).toFixed(2)}`
);
{
  // The same outing every `every` days at a busy lake, 12 times: the heat left at the last window's end.
  const habit = (every) => {
    let heat = 0;
    let end = 0;
    for (let n = 0; n < 12; n++) {
      heat = (n === 0 ? 0 : decayHeat(end, every * DAY - 8 * 3600)) + outingHeat("busy");
      end = windowEnd(heat);
    }
    return { heat, end };
  };
  const every4 = habit(4);
  const daily = habit(1);
  check(heatTier(every4.end) === "wanted", `poaching every 4 days stays wanted after the window (${every4.end.toFixed(2)})`);
  check(heatTier(daily.heat) === "most_wanted" && heatTier(daily.end) !== "clean", `poaching every day is most wanted (${daily.heat.toFixed(2)}), and still ${heatTier(daily.end)} after the window`);
}
const theft = OFFENSES.theft;
check(theft.id === "theft" && theft.tipCorrect === "watched" && theft.penalty.seize === poaching.penalty.seize, "theft: a tip is right while watched, and it seizes like poaching");
check(WARDEN.THEFT_HEAT === 4 && theft.heat({ priorToday: 0, lake: "busy" }) === 4 && theft.heat({ priorToday: 3, lake: "fresh" }) === WARDEN.THEFT_HEAT, "a theft adds a flat 4 heat, whatever the lake or the day");
const poisoning = OFFENSES.poisoning;
check(poisoning.id === "poisoning" && poisoning.against === "chat" && poisoning.tipCorrect === "watched", "poisoning is against the chat, and a tip is right while watched");
check(
  ["freeFirst", "victimTipCatches", "fenceHoldWhileHot", "restitution"].every((key) => poisoning[key] === CATEGORY_RULES.chat[key] && CATEGORY_RULES.chat[key] === false),
  "poisoning takes CATEGORY_RULES.chat: never free, no victim tip, no fence hold, no restitution",
);
check(WARDEN.POISON_HEAT === 6 && poisoning.heat({ priorToday: 0, lake: "busy" }) === 6 && poisoning.heat({ priorToday: 3, lake: "fresh" }) === 6, "a poisoning adds a flat 6 heat, whatever the lake or the day");
check(heatTier(6) === "wanted" && heatTier(poisoning.heat({ priorToday: 0, lake: "calm" })) === "wanted", "one poisoning is wanted, below most wanted");
check(!offenseIsFree("poisoning", 0) && !offenseIsFree("poisoning", {}) && !offenseIsFree("poisoning", 3), "a poisoning is never free");
check(poisoning.penalty.feedBanDays(0) === 7 && poisoning.penalty.feedBanDays(3) === 7 && WARDEN.POISON_FEED_BAN_DAYS === 7, "a poisoning bust bans feeding for 7 days");
check(OFFENSES.poaching.penalty.feedBanDays(2) === 0 && OFFENSES.theft.penalty.feedBanDays(2) === 0, "poaching and theft ban no feeding");
check(
  JSON.stringify(poisoning.penalty.seizeItems) === '["rat_poison"]' && OFFENSES.poaching.penalty.seizeItems.length === 0 && OFFENSES.theft.penalty.seizeItems.length === 0,
  "a poisoning bust seizes rat poison; the others seize no items",
);
check(
  [0, 1, 2, 3].every((p) => poisoning.penalty.fine(p).flat === poaching.penalty.fine(p).flat && poisoning.penalty.suspendDays(p) === poaching.penalty.suspendDays(p)),
  "the fine and the suspension equal the shared ones",
);
{
  const saved = WARDEN.POISON_HEAT;
  WARDEN.POISON_HEAT = 9;
  check(poisoning.heat({ priorToday: 0, lake: "busy" }) === 9, "the WARDEN patch keeps working: POISON_HEAT is read at call time");
  WARDEN.POISON_HEAT = saved;
  const savedBan = WARDEN.POISON_FEED_BAN_DAYS;
  WARDEN.POISON_FEED_BAN_DAYS = 3;
  check(poisoning.penalty.feedBanDays(0) === 3, "...and so is POISON_FEED_BAN_DAYS");
  WARDEN.POISON_FEED_BAN_DAYS = savedBan;
}
{
  const keys = Object.keys(ARREST_LINES.poaching);
  const lines = ARREST_LINES.poisoning;
  check(keys.every((key) => lines[key]?.length > 0) && Object.keys(lines).length === keys.length, "ARREST_LINES.poisoning covers every key");
  check(!Object.values(lines).flat().some((line) => /poison/i.test(line)), "...and never says poison");
  const privateLines = [FEED_BAN_LINE, ...Object.values(POISON_LINES), FENCE_LINES.lacedFish, FENCE_LINES.laced];
  check(privateLines.every((line) => line.length > 0), "the poisoning private lines are non-empty");
  const filled = [fillLine(FEED_BAN_LINE, { day: "Dec 8" }), fillLine(POISON_LINES.tooYoung, { pet: "Bluey the Cockatiel" }), fillLine(POISON_LINES.limit, {}) + " Until Dec 8."];
  check(filled.every((line) => line.length <= 200 && !line.includes("{")), "the poisoning lines fill within 200 characters");
}
check(heatTier(theft.heat({ priorToday: 0, lake: "busy" })) === "wanted" && heatTier(trailLostHeat(theft.heat({ priorToday: 0, lake: "busy" }))) === "person_of_interest", "one theft is wanted, and a person of interest once the trail is lost");
check(near(rollChance(WARDEN.THEFT_HEAT, 1), 1 - Math.exp(-0.096)) && rollChance(WARDEN.THEFT_HEAT, 1) > 0.09 && rollChance(WARDEN.THEFT_HEAT, 1) < 0.1, `an ordinary message at a thief's heat is about ${pct(rollChance(WARDEN.THEFT_HEAT, 1))}`);

console.log("\nCrimes against nature and against a player");
check(poaching.against === "nature" && theft.against === "player", "poaching is against nature, theft against a player");
for (const def of Object.values(OFFENSES)) {
  const rules = CATEGORY_RULES[def.against];
  check(
    def.freeFirst === rules.freeFirst && def.victimTipCatches === rules.victimTipCatches && def.fenceHoldWhileHot === rules.fenceHoldWhileHot && def.restitution === rules.restitution,
    `${def.id} gets every rule from its category (${def.against})`
  );
}
check(CATEGORY_RULES.nature.freeFirst && !CATEGORY_RULES.player.freeFirst, "freeFirst is for crimes against nature only");
check(
  !CATEGORY_RULES.nature.victimTipCatches && !CATEGORY_RULES.nature.fenceHoldWhileHot && !CATEGORY_RULES.nature.restitution,
  "a crime against nature has no victim tip, no fence hold and no restitution"
);
check(
  CATEGORY_RULES.player.victimTipCatches && CATEGORY_RULES.player.fenceHoldWhileHot && CATEGORY_RULES.player.restitution && AGAINST_PLAYER_RULES === CATEGORY_RULES.player,
  "a crime against a player has all three"
);
check(offenseIsFree("poaching", 0) && !offenseIsFree("poaching", 1) && offenseIsFree("poaching", {}), "a first poach is free, a second is not");
check(!offenseIsFree("theft", 0) && !offenseIsFree("theft", {}) && !offenseIsFree("theft", 3), "a theft is never free, not even the first offense ever");
check(!offenseIsFree("poaching", { theft: 1 }), "...and a poach after a theft is not free either (the first offense of any kind was it)");
check(fenceHolds(true, true) && !fenceHolds(true, false) && !fenceHolds(false, true) && !fenceHolds(false, false), "the fence holds a stolen fish only while its holder is watched");
check(victimTipOffense("theft") === "theft" && victimTipOffense("poaching") === "theft" && victimTipOffense(null) === "theft", "a victim's tip arrests for the crime against a player, whatever their latest offense");
check(WARDEN.STEAL.PER_DAY === 1 && !("DOCK_MINUTES" in WARDEN.STEAL), "one steal a day, and no dock timer");
check(JSON.stringify(Object.keys(OFFENSES)) === JSON.stringify(["poaching", "theft", "poisoning"]), "three offenses in the registry");
const fines = [0, 1, 2, 3].map((p) => poaching.penalty.fine(p));
check(fines.map((f) => f.flat).join() === "10,20,30,40" && WARDEN.FINE_PENALTY === 10, `the penalty is 🫘10 x (priors + 1): ${fines.map((f) => f.flat).join(", ")}`);
check(poaching.penalty.fine(0.4).flat === 10 && poaching.penalty.fine(0.6).flat === 20, "priors round: 0.4 is a first bust, 0.6 a second");
check(
  WARDEN.PRIORS_CAP === 3 && [4, 7, 50].every((p) => poaching.penalty.fine(p).flat === 40) && theft.penalty.fine(2).flat === 30,
  `priors count at most ${WARDEN.PRIORS_CAP} toward the fine: 🫘40 from then on; theft fines the same`
);
const suspensions = [0, 1, 2, 3, 4, 10].map((p) => poaching.penalty.suspendDays(p));
check(suspensions.join(",") === "0,2,4,7,7,7" && theft.penalty.suspendDays(2) === 4, `suspension by priors (a first bust is only the rest of today), capped at ${WARDEN.PRIORS_CAP}: ${suspensions.join(", ")}`);
check(suspensionDays(-1) === 0 && suspensionDays(1.4) === 2, "suspension rounds priors and never goes below the first");

console.log("\nCharging a fine");
const charge = (flat, fencedBeans, balance) => chargeFine({ base: { flat }, fenced: fencedBeans, balance });
check(JSON.stringify(charge(10, 0, 6)) === JSON.stringify({ amount: 10, paid: 6, forgiven: 4 }), "🫘10 against a 🫘6 wallet: pays 6, 4 forgiven");
check(JSON.stringify(charge(20, 100, 500)) === JSON.stringify({ amount: 70, paid: 70, forgiven: 0 }), "the fine is half the beans poached fish fetched plus the penalty, from a wallet that covers it");
check(charge(10, 0, 0).amount === 10 && charge(10, 0, 0).paid === 0, "an empty wallet pays nothing, and never goes below 0");
check(JSON.stringify(charge(10, 1000, 5000)) === JSON.stringify({ amount: 510, paid: 510, forgiven: 0 }), "no cap: a big fence run is a big fine");
check(JSON.stringify(charge(10, 0, -5)) === JSON.stringify({ amount: 10, paid: 0, forgiven: 10 }), "a negative balance counts as none");
check(charge(10, -5, 100).amount === 10, "negative fenced counts as none");
check(JSON.stringify(Object.keys(charge(10, 0, 0)).sort()) === JSON.stringify(["amount", "forgiven", "paid"]) && !("DEBT_CAP" in WARDEN) && !("FINE_CAP" in WARDEN), "wallet only: no debt, no caps");

console.log("\nPoached and stolen fish each count at half");
check(WARDEN.FINE_POACHED_SHARE === 0.5 && WARDEN.FINE_STOLEN_SHARE === 0.5, "poached and stolen fish count at FINE_POACHED_SHARE = FINE_STOLEN_SHARE = 0.5");
const chargeStolen = (flat, fenced, fencedStolen, balance) => chargeFine({ base: { flat }, fenced, fencedStolen, balance });
check(JSON.stringify(chargeStolen(10, 30, 40, 500)) === JSON.stringify({ amount: 45, paid: 45, forgiven: 0 }), "🫘30 poached + 🫘40 stolen + 🫘10 flat: 15 + 20 + 10 = 45");
check(chargeStolen(0, 0, 25, 500).amount === 13 && chargeStolen(0, 0, 24, 500).amount === 12 && chargeStolen(0, 25, 25, 500).amount === 25, "the shares are rounded once over both (25 stolen is 13, 25 + 25 is 25)");
check(chargeStolen(10, 0, 40, 5).paid === 5 && chargeStolen(10, 0, 40, 5).forgiven === 25, "still wallet only: what it can't cover is forgiven");
check(chargeStolen(10, 0, -40, 500).amount === 10, "negative stolen counts as none");
check(chargeFine({ base: { flat: 10 }, fenced: 50, balance: 100 }).amount === 35, "the three-argument call still works (fencedStolen defaults to 0)");

console.log("\nThe impound fee");
const listed = ownedListPrice({ rod: 2, boat: 1, license: 1, cooler: 1 });
check(listed === 710, `a Fishing license + Carbon rod + Rowboat + Cooler is 250 + 350 + 60 + 50 = ${listed}`);
const fees = [0, 1, 2, 3, 4, 10].map((p) => impoundFee(p, listed));
check(fees.join() === "0,71,107,142,142,142" && WARDEN.IMPOUND.FROM_PRIORS === 1 && WARDEN.IMPOUND.RATE_PER_PRIOR === 0.05 && WARDEN.IMPOUND.MAX_RATE === 0.2, `the fee by priors 0 to 4 and beyond: ${fees.join(", ")} (a first bust tows nothing; capped at 20%)`);
check(impoundFee(0.4, 650) === 0 && impoundFee(0.6, 650) === 65, "priors round like the fine's: 0.4 is a first bust (nothing towed), 0.6 a second (10% of 650 is 65)");
check(impoundFee(0, 0) === 0 && impoundFee(3, 0) === 0 && ownedListPrice({ rod: 0, boat: 0, license: 0, cooler: 0 }) === 0, "no gear above tier 0: fee 0 (so nothing is impounded)");
check(impoundFee(-1, 100) === 0, "negative priors count as none: a first bust, nothing towed");

console.log("\nThe chat hook");
const LOOSE_LIPS = looseLipsPattern(SPECIES_CATALOGUE.map((e) => e.id));
const classify = (text, command = null, isReaction = false) => classifyActivity({ text, command, isReaction }, LOOSE_LIPS);
check(classify("/fish@rude_bot", "fish") === "at_the_lake", "/fish@bot (as the hook passes it) is at the lake");
check(classify("/fish@rude_bot", "/fish@rude_bot") === "at_the_lake", "...and still is with the / and @bot left on");
check(FISHING_COMMANDS.every((c) => classify(`/${c}`, c) === "at_the_lake"), `every fishing command: ${FISHING_COMMANDS.join(", ")}`);
check(classify("/stocks", "stocks") === "message", "another command is a message");
check(classify("caught a 40 lb pike") === "loose_lips", "\"caught a 40 lb pike\" is loose lips");
check(classify("a 40lb one") === "loose_lips" && classify("FISH") === "loose_lips", "\"40lb\" and \"FISH\" too");
check(classify("selfish") === "message" && classify("shellfishing trip") === "message", "\"selfish\" is just a message");
check(classify("caught a 40 lb pike", null, true) === "reaction", "a reaction is a reaction, whatever it's on");
check(classify(null) === "message", "a sticker (no text) is a message");
check(classify("good morning") === "message", "small talk is a message");
check(classify("so many beans") === "loose_lips" && classify("🫘") === "loose_lips" && classify("Beans!") === "loose_lips", "\"beans\" and 🫘 are loose lips");
check(classify("been/bean counter: bean") === "message" && classify("another bean") === "message", "\"bean\" is not (the been/bean counter)");
check(LOOSE_LIPS.test("pike") && LOOSE_LIPS.test("pike"), "the pattern keeps no state between tests");

console.log("\nLoose lips");
const missed = SPECIES_CATALOGUE.filter((e) => !LOOSE_LIPS.test(`landed a ${e.id} today`) || !LOOSE_LIPS.test(e.id.toUpperCase()));
check(missed.length === 0, `every species gives you away (${SPECIES_CATALOGUE.length})${missed.length ? `: not ${missed.map((e) => e.id).join(", ")}` : ""}`);
check(LOOSE_LIPS.test("a striped   bass") && LOOSE_LIPS.test("great white shark"), "multi-word species, any spacing");
check(LOOSE_LIPS_WORDS.every((w) => LOOSE_LIPS.test(`so ${w} then`)), `every keyword (${LOOSE_LIPS_WORDS.length})`);
check(LOOSE_LIPS_EMOJI.every((e) => LOOSE_LIPS.test(`look${e}`)), `every emoji, even touching a word: ${LOOSE_LIPS_EMOJI.join(" ")}`);
check(!LOOSE_LIPS.test("lbj") && !LOOSE_LIPS.test("hooked on phonics") && !LOOSE_LIPS.test("unhooked"), "whole words only: not \"lbj\" or \"hooked\"");
check(LOOSE_LIPS.test("bass guitar"), "(\"bass\" is a species, though)");

console.log("\nLines");
const LINE_KEYS = ["message", "reaction", "loose_lips", "at_the_lake", "fence", "tip", "patrol", "red_handed", "tip_on_the_run", "on_the_run", "victim_tip"];
const arrest = ARREST_LINES.theft;
check(LINE_KEYS.every((k) => (arrest[k]?.length ?? 0) >= 1) && LINE_KEYS.filter((k) => k !== "tip_on_the_run").every((k) => arrest[k].length >= 3), `every arrest line set is there: ${LINE_KEYS.map((k) => arrest[k]?.length ?? 0).join(", ")}`);
check(Object.keys(arrest).sort().join() === [...LINE_KEYS].sort().join(), "arrest line sets for exactly the triggers, on_the_run, tip_on_the_run and victim_tip");
check(LINE_KEYS.every((k) => ARREST_LINES.theft[k] === ARREST_LINES.poaching[k]), "theft and poaching share every arrest set");
check(arrest.victim_tip === arrest.tip, "a victim's tip posts like any anonymous tip: the steal line named the victim, so its own lines would name the tipster");
check(
  arrest.tip.every((l) => !/victim|robbed|owner/i.test(l)),
  "no tip line hints that the person robbed made the call"
);
const arrestLines = Object.values(arrest).flat();
check(arrestLines.every((l) => l.includes("{name}")), "every arrest line names {name}");
check(arrest.loose_lips.every((l) => l.includes("{quote}")), "every loose-lips line quotes the giveaway");
check(arrestLines.filter((l) => l.includes("{quote}")).length === arrest.loose_lips.length, "only loose lips quotes");
const sets = {
  "OUTCOME_LINES.pay": OUTCOME_LINES.pay,
  "OUTCOME_LINES.default": OUTCOME_LINES.default,
  "OUTCOME_LINES.run_ok": OUTCOME_LINES.run_ok,
  "OUTCOME_LINES.run_fail": OUTCOME_LINES.run_fail,
  STEAL_LINES,
  PACK_LINES,
  NUDGE_LINES,
};
const thin = Object.entries(sets).filter(([, lines]) => !Array.isArray(lines) || lines.length < 1);
check(thin.length === 0 && OUTCOME_LINES.pay.length === 3 && STEAL_LINES.length === 4 && PACK_LINES.length === 3 && NUDGE_LINES.length === 3, "every public set is an array of the agreed size");
// Private lines have exactly one version each.
const privates = {
  INTRO_LINE,
  HOT_LINE,
  TIP_ANSWER,
  FEED_LINES,
  ...Object.fromEntries(Object.entries(NOTICE_LINES).map(([k, v]) => [`NOTICE_LINES.${k}`, v])),
  ...Object.fromEntries(Object.entries(PAY_POPUP).map(([k, v]) => [`PAY_POPUP.${k}`, v])),
  ...Object.fromEntries(Object.entries(STEAL_POPUP).map(([k, v]) => [`STEAL_POPUP.${k}`, v])),
  ...Object.fromEntries(Object.entries(FENCE_LINES).map(([k, v]) => [`FENCE_LINES.${k}`, v])),
  ...Object.fromEntries(Object.entries(FISHING_THREAD_LINES).map(([k, v]) => [`FISHING_THREAD_LINES.${k}`, v])),
};
check(Object.values(privates).every((l) => typeof l === "string" && l.trim().length > 0), `private lines are one string each (${Object.keys(privates).length})`);
check(NOTICE_LINES.intro === INTRO_LINE && Object.keys(NOTICE_LINES).sort().join() === "false_report,false_report_broke,intro,recovered,tip_paid,trail_lost", "the notices: intro, trail_lost, tip_paid, false_report, false_report_broke, recovered");
check(NOTICE_LINES.recovered === "🎣 The warden got your {fish} back.", "the recovered notice names the {fish}");
check(FENCE_LINES.heldFish === "Too hot to move" && FENCE_LINES.held.length > 0, "the fence's hold: a refusal for a visit and a note for the fish");
const singles = { ARREST_FOOTER, ARREST_FOOTER_NO_RUN, PENALTY_LINE, PENALTY_LINE_BROKE, VOID_LINE };
check(Object.values(singles).every((s) => typeof s === "string" && s.trim().length > 0), `every single public line is there (${Object.keys(singles).length})`);
check(OUTCOME_LINES.pay.concat(OUTCOME_LINES.default, OUTCOME_LINES.run_ok, OUTCOME_LINES.run_fail).every((l) => l.includes("{name}")), "every outcome line names {name}");
check(arrest.patrol.length === 6 && arrest.red_handed.length === 5 && [...arrest.patrol, ...arrest.red_handed].every((l) => l.includes("{name}")), "patrol (6) and red-handed (5) lines all name {name}");
check(STEAL_POPUP.caught === "🚔 The warden saw that." && STEAL_POPUP.suspended.startsWith("You're suspended."), "the steal pop-ups for caught and suspended");
check(STEAL_LINES.every((l) => l.includes("{name}") && l.includes("{fish}")), "every steal line names {name} and the {fish}");
check(PACK_LINES.every((l) => l.includes("{name}")) && PACK_LINES.filter((l) => l.includes("{fish}")).length === 1, "every pack line names {name}");
check(PENALTY_LINE.includes("{fish}") && PENALTY_LINE.includes("🫘{amount}") && PENALTY_LINE.includes("{days}"), "the penalty line: fish, 🫘{amount}, days");
check(PENALTY_LINE_BROKE.includes("🫘{paid}") && PENALTY_LINE_BROKE.includes("{days}"), "the broke penalty line: 🫘{paid}, days");
check(NOTICE_LINES.tip_paid.includes("🫘{amount}") && NOTICE_LINES.false_report.includes("🫘{amount}") && NOTICE_LINES.false_report_broke.includes("🫘{amount}"), "tip notices say how much");
check(PAY_POPUP.paid.includes("🫘{amount}") && PAY_POPUP.broke.includes("🫘{paid}"), "pay pop-ups say how much");
check(typeof FEED_LINES === "string" && FEED_LINES.includes("{pet}"), "the feed line names the {pet}");
check(![...arrestLines, ...Object.values(OUTCOME_LINES).flat(), ...Object.values(privates)].some((l) => /\b(debt|owe[ds]?)\b/i.test(l.replace("You'd owe", ""))), "no debt copy is left");

check(fillLine("{name} and {name}", { name: "Dan" }) === "Dan and Dan", "fillLine fills every copy");
check(fillLine("{name} owes {amount}", { name: "Dan" }) === "Dan owes {amount}", "fillLine leaves a missing var showing");

// Pop-ups are 200 characters at most. Worst cases: a 64-character first name (Telegram's limit), a 24-character pet,
// five-digit amounts. .length counts UTF-16 units, which is never less than what Telegram counts.
const WORST = { name: "W".repeat(64), quote: "q".repeat(WARDEN.LOOSE_LIPS_QUOTE_MAX), amount: "99999", paid: "99999", pet: "P".repeat(24), fish: "a 141.6 lb striped bass and 12 more", days: "7 fishing days" };
const known = new Set(["name", "quote", "amount", "paid", "fish", "days", "pet"]);
const allTemplates = [...arrestLines, ...Object.values(sets).flat(), ...Object.values(singles), ...Object.values(privates)];
const unknown = allTemplates.flatMap((l) => [...l.matchAll(/\{(\w+)\}/g)].map((m) => m[1])).filter((k) => !known.has(k));
check(unknown.length === 0, `only known placeholders${unknown.length ? `: not ${[...new Set(unknown)].join(", ")}` : ""}`);
const popups = [
  INTRO_LINE,
  ...Object.values(PAY_POPUP),
  ...Object.values(STEAL_POPUP),
  TIP_ANSWER,
  ...Object.values(NOTICE_LINES),
  ...Object.values(FISHING_THREAD_LINES),
  FEED_LINES,
  HOT_LINE,
  ...Object.values(FENCE_LINES),
].map((l) => fillLine(l, WORST));
const long = popups.filter((l) => l.length > 200);
check(long.length === 0, `every filled pop-up line is within 200 characters (longest ${Math.max(...popups.map((l) => l.length))})${long.length ? `: ${long.join(" | ")}` : ""}`);
check(popups.every((l) => !/\{\w+\}/.test(l)), "and fills completely");
// The penalty line goes on the edited arrest post, not a pop-up, so it only needs to read sensibly with real names.
const penalty = fillLine(PENALTY_LINE, { name: "Dan", fish: "a 141.6 lb tuna and 2 more", amount: "140", days: "7 fishing days" });
check(!/\{\w+\}/.test(penalty) && penalty.length <= 200, `the penalty line with a real name: "${penalty}" (${penalty.length})`);

// The cast rules castLegality, the store page and the warden's priorToday all share.
check(legalCastsToday(1, false) === 1 && legalCastsToday(3, false) === 3, "legalCastsToday is the license's casts");
check(legalCastsToday(3, true) === 1 && legalCastsToday(1, true) === 1, "legalCastsToday is 1 while suspended, whatever the license");
let legalityOk = true;
for (const license of [1, 2, 3]) {
  for (const suspended of [false, true]) {
    for (let n = 1; n <= FISHING_CONFIG.MAX_CASTS_PER_DAY + 1; n++) {
      const want = n > FISHING_CONFIG.MAX_CASTS_PER_DAY ? "refused" : n <= legalCastsToday(license, suspended) ? "legal" : suspended ? "refused" : "poached";
      legalityOk &&= castLegality(n, license, true, suspended) === want;
    }
  }
}
check(FISHING_CONFIG.MAX_CASTS_PER_DAY === 4, "4 casts a day at most");
check(legalityOk, "castLegality agrees with legalCastsToday for every license, cast number and suspension");
check(poachedCastsBefore(2, 1) === 0 && poachedCastsBefore(3, 1) === 1 && poachedCastsBefore(5, 2) === 2, "poachedCastsBefore: 0 before the first poached cast, then one more each");
check(poachedCastsBefore(1, 1) === 0 && poachedCastsBefore(1, 3) === 0, "and never negative (a legal cast has no poached casts before it)");
check(DEFAULT_OFFENSE in OFFENSES, `DEFAULT_OFFENSE (${DEFAULT_OFFENSE}) is a real offense`);

if (failures.length > 0) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nAll poaching checks passed.");
