// Checks the pet status math (Node 24+ runs the .ts imports directly): the meters, the status timeline, the starve
// window, feeding and medicine in src/pet-status.ts, with the rules in src/pet-config.ts. Run after touching either:
// `node scripts/test-pets.mjs`. Exits non-zero if anything fails.
import { PET_CONFIG, PET_RULES, PET_STATUSES } from "../src/pet-config.ts";
import {
  NO_TIMELINE,
  advanceMeters,
  applyFeedEffect,
  cureStatus,
  judgeFeed,
  petFate,
  statusAt,
  statusSegments,
} from "../src/pet-status.ts";

const failures = [];
const check = (ok, label) => {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) failures.push(label);
};
const H = 3600;
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const fmt = (x) => (typeof x === "number" ? Math.round(x * 1000) / 1000 : x);
const R = PET_RULES;
const adv = (m, now, tl = NO_TIMELINE) => advanceMeters(m, now, tl, R);
const fate = (m, tl = NO_TIMELINE) => petFate(m, tl, R);
const full = (at = 0) => ({ food: 100, mood: 100, at, foodEmptySince: null, moodEmptySince: null });

// A seeded random (mulberry32), so every run checks the same cases.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- The pre-status implementation (src/pet-math.ts before pet status), verbatim apart from reading the config from
// an argument. With no timeline the new math must match it bit for bit.
function oldAdvanceMeters(m, now, PET_CONFIG) {
  const t0 = m.at;
  if (now <= t0) {
    return m;
  }
  const fr = 100 / (PET_CONFIG.HOURS_TO_STARVE * 3600);
  const mr = 100 / (PET_CONFIG.HOURS_TO_MISERABLE * 3600);
  const hungryMr = mr * PET_CONFIG.HUNGRY_MOOD_DECAY_MULTIPLIER;

  const food = Math.max(0, m.food - fr * (now - t0));
  const foodZeroAt = m.food > 0 ? t0 + m.food / fr : (m.foodEmptySince ?? t0);

  const hungryAt = m.food > PET_CONFIG.HUNGRY_BELOW ? t0 + (m.food - PET_CONFIG.HUNGRY_BELOW) / fr : t0;
  const fedSeconds = Math.max(0, Math.min(now, hungryAt) - t0);
  const hungrySeconds = Math.max(0, now - Math.max(t0, hungryAt));
  const mood = Math.max(0, m.mood - mr * fedSeconds - hungryMr * hungrySeconds);

  let moodZeroAt;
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
function oldPetFate(m, PET_CONFIG) {
  const starveAt = m.foodEmptySince !== null ? m.foodEmptySince + PET_CONFIG.STARVE_AFTER_EMPTY_HOURS * 3600 : Infinity;
  const runAwayAt = m.moodEmptySince !== null ? m.moodEmptySince + PET_CONFIG.RUN_AWAY_AFTER_MISERABLE_HOURS * 3600 : Infinity;
  const at = Math.min(starveAt, runAwayAt);
  if (at > m.at) {
    return null;
  }
  return { cause: starveAt <= runAwayAt ? "starved" : "ran_away", at };
}
const sameMeters = (a, b) => ["food", "mood", "at", "foodEmptySince", "moodEmptySince"].every((k) => Object.is(a[k], b[k]));
const sameFate = (a, b) => (a === null || b === null ? a === b : a.cause === b.cause && Object.is(a.at, b.at));

console.log("Rules");
check(PET_CONFIG.SICK_HOURS === 12 && PET_CONFIG.POISONED_STARVE_HOURS === 4, "sick lasts 12 h; poisoned starves 4 h after empty");
check(PET_CONFIG.POISON_ONSET_HOURS[0] === 1 && PET_CONFIG.POISON_ONSET_HOURS[1] === 4, "poison takes hold 1 to 4 h after the feed");
check(PET_CONFIG.POISON_IMMUNE_HOURS === 24, "pets under 24 h can't be poisoned");
const S = PET_STATUSES;
check(S.healthy.foodDrain === 1 && S.healthy.moodDrain === 1 && S.healthy.meal === 1 && S.healthy.cardLabel === null, "healthy: 1 / 1 / 1, no label");
check(S.sick.foodDrain === 2 && S.sick.moodDrain === 1.5 && S.sick.meal === 1, "sick: 2 / 1.5 / 1");
check(S.poisoned.foodDrain === 4 && S.poisoned.moodDrain === 2 && S.poisoned.meal === 0.5, "poisoned: 4 / 2 / 0.5");
check(S.sick.cardLabel === "🤢 Sick" && S.poisoned.cardLabel === "🤢 Sick", "the card can't tell sick from poisoned");
check(
  S.healthy.starveAfterEmptyHours === 24 && S.sick.starveAfterEmptyHours === 24 && S.poisoned.starveAfterEmptyHours === 4,
  "starve windows 24 / 24 / 4 h"
);
check(PET_RULES.config === PET_CONFIG && PET_RULES.statuses === PET_STATUSES, "PET_RULES binds the two");

console.log("\nNo timeline is the pre-status math, bit for bit");
{
  const random = seeded(20261130);
  let meterDiffs = 0;
  let fateDiffs = 0;
  let cases = 0;
  const firstDiff = [];
  for (let i = 0; i < 20000; i++) {
    const at = Math.floor(random() * 2e9);
    const pick = random();
    // Mix whole, fractional, boundary (0, HUNGRY_BELOW, 100) and empty meters, as settled rows really hold.
    const meter = () => (pick < 0.15 ? 0 : pick < 0.2 ? 25 : pick < 0.25 ? 100 : random() * 100);
    const food = meter();
    const mood = random() < 0.15 ? 0 : random() * 100;
    const m = {
      food,
      mood,
      at,
      foodEmptySince: food <= 0 ? at - Math.floor(random() * 30 * H) : null,
      moodEmptySince: mood <= 0 ? at - random() * 60 * H : null,
    };
    const dt = random() < 0.05 ? -random() * H : random() < 0.05 ? 0 : random() * 200 * H;
    const now = random() < 0.5 ? Math.floor(at + dt) : at + dt;
    const a = oldAdvanceMeters(m, now, PET_CONFIG);
    const b = adv(m, now);
    cases++;
    if (!sameMeters(a, b)) {
      meterDiffs++;
      if (firstDiff.length < 3) firstDiff.push(JSON.stringify({ m, now, a, b }));
    }
    if (!sameFate(oldPetFate(a, PET_CONFIG), fate(b))) {
      fateDiffs++;
      if (firstDiff.length < 3) firstDiff.push(JSON.stringify({ m, now, a: oldPetFate(a, PET_CONFIG), b: fate(b) }));
    }
  }
  check(meterDiffs === 0, `advanceMeters matches on ${cases} random settles (${meterDiffs} differ)`);
  check(fateDiffs === 0, `petFate matches on the same ${cases} (${fateDiffs} differ)`);
  for (const line of firstDiff) console.log(`       ${line}`);
  const m = full(1000);
  check(adv(m, 1000) === m && adv(m, 500) === m, "a settle at or before `at` returns the same meters");
}

console.log("\nHealthy is today's behaviour");
{
  const empty = adv(full(), 72 * H);
  check(empty.food === 0 && near(empty.foodEmptySince, 72 * H), `full food empties at exactly 72 h (${fmt(empty.foodEmptySince / H)} h)`);
  check(adv(full(), 72 * H - 1).food > 0, "and not a second before");
  // Fed every 24 h, food never dips under 25, so mood falls at the plain rate.
  let m = full();
  for (let h = 24; h < 96; h += 24) m = { ...adv(m, h * H), food: 100 };
  m = adv(m, 96 * H);
  check(near(m.mood, 0) && near(m.moodEmptySince, 96 * H, 1e-3), `a well-fed pet's mood empties at 96 h (${fmt(m.moodEmptySince / H)} h)`);
  const hungry = adv({ food: 20, mood: 100, at: 0, foodEmptySince: null, moodEmptySince: null }, H);
  check(near(100 - hungry.mood, (2 * 100) / 96), `under 25 food mood falls 2× (${fmt(100 - hungry.mood)} in an hour)`);
  const crossing = adv({ food: 25 + 100 / 72, mood: 100, at: 0, foodEmptySince: null, moodEmptySince: null }, 2 * H);
  check(near(100 - crossing.mood, 100 / 96 + 200 / 96), "crossing 25 food mid-settle: one hour at 1×, one at 2×");
  check(fate(adv(full(), 96 * H - 1)) === null, "an unfed pet is alive at 96 h less a second");
  const starved = fate(adv(full(), 100 * H));
  check(starved?.cause === "starved" && near(starved.at, 96 * H), `an unfed pet starves at 96 h (${fmt(starved?.at / H)} h)`);
  const miserable = { food: 100, mood: 0, at: 0, foodEmptySince: null, moodEmptySince: 0 };
  check(fate(adv(miserable, 48 * H - 1)) === null, "a miserable pet is still here at 48 h less a second");
  const ran = fate(adv(miserable, 50 * H));
  check(ran?.cause === "ran_away" && ran.at === 48 * H, "and runs away 48 h after its mood emptied");
}

console.log("\nSick and poisoned");
{
  const sick = adv(full(), H, { sickUntil: 10 * H, poisonAt: null });
  check(near(100 - sick.food, (2 * 100) / 72) && near(100 - sick.mood, (1.5 * 100) / 96), "sick drains food 2× and mood 1.5×");
  const poisoned = adv(full(), H, { sickUntil: null, poisonAt: 0 });
  check(near(100 - poisoned.food, (4 * 100) / 72) && near(100 - poisoned.mood, (2 * 100) / 96), "poisoned drains food 4× and mood 2×");
  const tl = { sickUntil: null, poisonAt: 0 };
  const dying = adv(full(), 30 * H, tl);
  check(near(dying.foodEmptySince, 18 * H), `a poisoned pet's food empties at 18 h (${fmt(dying.foodEmptySince / H)} h)`);
  const dead = fate(dying, tl);
  check(dead?.cause === "poisoned" && near(dead.at, 22 * H), `a poisoned unfed pet dies at 22 h, "poisoned" (${dead?.cause} at ${fmt(dead?.at / H)} h)`);
  check(fate(adv(full(), 22 * H - 1, tl), tl) === null, "and is alive a second before");
  // Empty for 23 h, then a rotten fish: it dies an hour later, sick at the time.
  const hungry = { food: 0, mood: 50, at: 0, foodEmptySince: -23 * H, moodEmptySince: null };
  const sickTl = { sickUntil: 12 * H, poisonAt: null };
  const sickDeath = fate(adv(hungry, 2 * H, sickTl), sickTl);
  check(sickDeath?.cause === "sick" && sickDeath.at === H, `a sick unfed pet's cause is "sick" (${sickDeath?.cause} at ${fmt(sickDeath?.at / H)} h)`);
  const wellTl = { sickUntil: H / 2, poisonAt: null };
  const wellDeath = fate(adv(hungry, 2 * H, wellTl), wellTl);
  check(wellDeath?.cause === "starved" && near(wellDeath.at, H), "the same pet better again by then: \"starved\"");
  const runTl = { sickUntil: null, poisonAt: -H };
  const runAway = fate(adv({ food: 100, mood: 0, at: 0, foodEmptySince: null, moodEmptySince: -47 * H }, 2 * H, runTl), runTl);
  check(runAway?.cause === "poisoned" && runAway.at === H, "running away while poisoned is \"poisoned\", on the usual 48 h");
}

console.log("\nStatus segments");
{
  const segs = (tl, from, to) => statusSegments(tl, from, to).map((s) => `${s.from}-${s.to}:${s.status}`).join(" ");
  check(segs({ sickUntil: 5, poisonAt: 8 }, 0, 10) === "0-5:sick 5-8:healthy 8-10:poisoned", `sick, healthy, poisoned in order (${segs({ sickUntil: 5, poisonAt: 8 }, 0, 10)})`);
  check(segs({ sickUntil: 8, poisonAt: 5 }, 0, 10) === "0-5:sick 5-10:poisoned", "sick ending under a poison doesn't split it");
  check(segs({ sickUntil: 5, poisonAt: 8 }, 6, 7) === "6-7:healthy", "change points outside the range don't count");
  check(segs({ sickUntil: 10, poisonAt: 0 }, 0, 10) === "0-10:poisoned", "points on the bounds don't split");
  check(segs({ sickUntil: 3, poisonAt: 10 }, 0, 10) === "0-3:sick 3-10:healthy", "a poison taking hold at `to` isn't in the range");
  check(segs(NO_TIMELINE, 0, 10) === "0-10:healthy", "no timeline: one healthy piece");
  check(statusSegments({ sickUntil: 5, poisonAt: 8 }, 10, 10).length === 0 && statusSegments(NO_TIMELINE, 10, 5).length === 0, "empty if to <= from");
  check(statusAt({ sickUntil: 5, poisonAt: 3 }, 3) === "poisoned" && statusAt({ sickUntil: 5, poisonAt: 3 }, 2) === "sick", "worst wins; poisoned from poisonAt on");
  check(statusAt({ sickUntil: 5, poisonAt: null }, 5) === "healthy", "sick until sickUntil, not at it");

  const half = adv(full(), 24 * H, { sickUntil: 12 * H, poisonAt: null });
  check(near(half.food, 50), `12 h sick then 12 h healthy leaves food at 50% (${fmt(half.food)})`);
  const takesHold = adv(full(), 3 * H, { sickUntil: null, poisonAt: 2 * H });
  check(near(takesHold.food, 100 - (6 * 100) / 72), "a poison taking hold at +2 h: 2 h at 1×, then 4×");
  const tl = { sickUntil: 5 * H, poisonAt: 8 * H };
  const start = { food: 40, mood: 30, at: 0, foodEmptySince: null, moodEmptySince: null };
  const once = adv(start, 10 * H, tl);
  const twice = adv(adv(start, 3 * H, tl), 10 * H, tl);
  const assoc = ["food", "mood"].every((k) => near(once[k], twice[k], 1e-9));
  check(assoc, `0 -> 10 h equals 0 -> 3 h -> 10 h across sick, healthy, poisoned (${fmt(once.food)} / ${fmt(once.mood)})`);
  // Long enough to empty both meters mid-way: the empty-since moments chain through the pieces.
  const longOnce = adv(start, 40 * H, tl);
  const longSplit = [7, 9, 20, 33, 40].reduce((m, h) => adv(m, h * H, tl), start);
  check(
    longOnce.food === 0 && longSplit.food === 0 && near(longOnce.foodEmptySince, longSplit.foodEmptySince, 1e-6) &&
      near(longOnce.moodEmptySince, longSplit.moodEmptySince, 1e-6),
    `meters that empty mid-way keep the moment they emptied, however it's split (${fmt(longOnce.foodEmptySince / H)} h)`
  );
  const random = seeded(7);
  let worst = 0;
  for (let i = 0; i < 2000; i++) {
    const t = { sickUntil: random() < 0.7 ? Math.floor(random() * 60 * H) : null, poisonAt: random() < 0.5 ? Math.floor(random() * 60 * H) : null };
    const m0 = { food: random() * 100, mood: random() * 100, at: 0, foodEmptySince: null, moodEmptySince: null };
    const cuts = Array.from({ length: 4 }, () => Math.floor(random() * 80 * H)).sort((a, b) => a - b);
    const end = 80 * H;
    const a = adv(m0, end, t);
    const b = [...cuts, end].reduce((m, c) => adv(m, c, t), m0);
    worst = Math.max(worst, Math.abs(a.food - b.food), Math.abs(a.mood - b.mood));
    for (const k of ["foodEmptySince", "moodEmptySince"]) {
      if ((a[k] === null) !== (b[k] === null) || (a[k] !== null && !near(a[k], b[k], 1e-3))) worst = Infinity;
    }
  }
  check(worst < 1e-9, `random timelines: one settle equals many (worst gap ${worst.toExponential(1)})`);
}

console.log("\nThe starve window is a fraction");
{
  const empty = { food: 0, mood: 100, at: 0, foodEmptySince: 0, moodEmptySince: null };
  const tl = { sickUntil: null, poisonAt: 12 * H };
  const dead = fate(adv(empty, 20 * H, tl), tl);
  check(dead?.cause === "poisoned" && dead.at === 14 * H, `empty 12 h healthy, then poisoned: dead 2 h later (${fmt(dead?.at / H)} h)`);
  check(fate(adv(empty, 14 * H - 1, tl), tl) === null, "and alive a second before");
  const sickTl = { sickUntil: 6 * H, poisonAt: 12 * H };
  const sickDead = fate(adv(empty, 20 * H, sickTl), sickTl);
  check(sickDead?.at === 14 * H, "sick shares healthy's 24 h window, so the same pet sick for the first 6 h dies at 14 h too");
  const late = fate(adv(empty, 30 * H, { sickUntil: null, poisonAt: 25 * H }), { sickUntil: null, poisonAt: 25 * H });
  check(late?.cause === "starved" && late.at === 24 * H, "a poison taking hold after it starved doesn't change anything");
  const custom = { config: PET_CONFIG, statuses: { ...PET_STATUSES, sick: { ...PET_STATUSES.sick, starveAfterEmptyHours: 12 } } };
  const ctl = { sickUntil: 30 * H, poisonAt: null };
  const cm = advanceMeters({ ...empty, foodEmptySince: 0 }, 40 * H, ctl, custom);
  const cfate = petFate(cm, { sickUntil: 30 * H, poisonAt: null }, custom);
  check(cfate?.cause === "sick" && cfate.at === 12 * H, "the window reads each status's own starveAfterEmptyHours");
}

console.log("\nFeeding");
{
  const fresh = { band: "fresh", value: 1 };
  const ripe = { band: "ripe", value: 0.625 };
  const rotten = { band: "rotten", value: 0 };
  const old = 48 * H;
  const judge = (fish, status = "healthy", petAgeSeconds = old, baseFood = 30) => judgeFeed({ baseFood, fish, petAgeSeconds, status }, R);
  const show = (j) => (j.effect === "too_young" ? j.effect : `${j.effect} ${fmt(j.food)}`);
  check(show(judge({ freshness: fresh, laced: false })) === "normal 30", "a fresh fish: normal, full food");
  check(show(judge({ freshness: ripe, laced: false })) === "normal 18.75", "a ripe fish: food × its value");
  check(show(judge({ freshness: rotten, laced: false })) === "sick 0", "a rotten fish: sick, no food");
  check(show(judge({ freshness: fresh, laced: false }, "sick")) === "normal 30", "a sick pet eats a full meal");
  check(show(judge({ freshness: fresh, laced: true }, "poisoned")) === "poison 15", "laced, already poisoned: poison, food × 0.5");
  check(show(judge({ freshness: fresh, laced: true }, "healthy", 23 * H)) === "too_young", "laced, a pet under 24 h: too_young");
  check(show(judge({ freshness: fresh, laced: true }, "healthy", 24 * H)) === "poison 30", "laced, exactly 24 h old: poison");
  check(show(judge({ freshness: rotten, laced: true })) === "poison 0", "laced and rotten: poison, no food");
  check(show(judge({ freshness: rotten, laced: false }, "healthy", 0)) === "sick 0", "a rotten fish makes even a young pet sick");
  check(show(judge(null, "healthy", 0, 35)) === "normal 35", "a plain feed: normal, the base food");
  check(show(judge(null, "poisoned", 0, 35)) === "normal 17.5", "a plain feed to a poisoned pet: half");
}

console.log("\nFeed effects");
{
  const now = 100 * H;
  const fx = (tl, effect, random) => applyFeedEffect(tl, effect, now, R, random);
  check(fx(NO_TIMELINE, "normal") === NO_TIMELINE, "normal: no change");
  const sick = fx(NO_TIMELINE, "sick");
  check(sick.sickUntil === now + 12 * H && sick.poisonAt === null, "rotten: sick for 12 h from the feed");
  check(NO_TIMELINE.sickUntil === null && NO_TIMELINE.poisonAt === null, "NO_TIMELINE is never changed");
  const poisoned = { sickUntil: null, poisonAt: now - H };
  check(fx(poisoned, "sick") === poisoned, "rotten never downgrades a poisoned pet");
  const pending = { sickUntil: null, poisonAt: now + H };
  const sickPending = fx(pending, "sick");
  check(sickPending.sickUntil === now + 12 * H && sickPending.poisonAt === now + H, "rotten over a poison still taking hold: sick, poison kept");
  check(statusAt(sickPending, now + H) === "poisoned", "and the poison takes over when it takes hold");
  const overSick = fx({ sickUntil: now + 6 * H, poisonAt: null }, "poison", () => 0);
  check(overSick.poisonAt === now + H && overSick.sickUntil === now + 6 * H, "poison over a sick pet: sick until it takes hold");
  check(statusAt(overSick, now + H) === "poisoned", "then poisoned (worst wins)");
  check(fx({ sickUntil: now + 5 * H, poisonAt: null }, "sick").sickUntil === now + 12 * H, "another rotten fish extends sick");
  check(fx({ sickUntil: now + 20 * H, poisonAt: null }, "sick").sickUntil === now + 20 * H, "but never shortens it");
  check(fx({ sickUntil: now - 5 * H, poisonAt: null }, "sick").sickUntil === now + 12 * H, "an old, elapsed sickUntil starts fresh");
  check(fx(pending, "poison", () => 0.9).poisonAt === now + H, "poison keeps an earlier poisonAt (taking hold)");
  check(fx(poisoned, "poison", () => 0.9).poisonAt === now - H, "and one that has taken hold");
  check(fx(NO_TIMELINE, "poison", () => 0).poisonAt === now + H, "onset for random 0: 1 h");
  const top = fx(NO_TIMELINE, "poison", () => 1 - Number.EPSILON).poisonAt;
  check(top >= now + H && top <= now + 4 * H, `onset for random just under 1: ${fmt((top - now) / H)} h, inside [1, 4]`);
  check(fx(NO_TIMELINE, "poison", () => 0.5).poisonAt === now + 2.5 * H, "onset for random 0.5: 2.5 h");
  const random = seeded(42);
  const delays = Array.from({ length: 1000 }, () => fx(NO_TIMELINE, "poison", random).poisonAt - now);
  const onsets = delays.map((s) => s / H);
  check(delays.every((s) => Number.isInteger(s) && s >= H && s <= 4 * H), "1000 seeded onsets: whole seconds, all in [1 h, 4 h]");
  check(Math.min(...onsets) < 1.1 && Math.max(...onsets) > 3.9, "and they span the window");
  const dflt = fx(NO_TIMELINE, "poison").poisonAt;
  check(dflt >= now + H && dflt <= now + 4 * H, "the default random works too");
}

console.log("\nMedicine");
{
  const now = 100 * H;
  const healthy = cureStatus(NO_TIMELINE, now);
  check(healthy.cured === "healthy" && healthy.timeline === NO_TIMELINE, "a healthy pet: refused, nothing changes");
  const elapsed = { sickUntil: now - H, poisonAt: null };
  check(cureStatus(elapsed, now).cured === "healthy", "a sickness that already ended: refused");
  const pendingOnly = { sickUntil: null, poisonAt: now + H };
  const p = cureStatus(pendingOnly, now);
  check(p.cured === "healthy" && p.timeline.poisonAt === now + H, "a poison still taking hold looks healthy: refused, poison kept");
  const s = cureStatus({ sickUntil: now + 5 * H, poisonAt: now + H }, now);
  check(s.cured === "sick" && s.timeline.sickUntil === null && s.timeline.poisonAt === now + H, "sick: cured, the pending poison kept");
  check(statusAt(s.timeline, now) === "healthy" && statusAt(s.timeline, now + H) === "poisoned", "so it turns poisoned later anyway");
  const q = cureStatus({ sickUntil: now + 5 * H, poisonAt: now - H }, now);
  check(q.cured === "poisoned" && q.timeline.sickUntil === null && q.timeline.poisonAt === null, "poisoned: both cleared");
  check(statusAt(q.timeline, now + 100 * H) === "healthy", "and it stays healthy");
}

console.log(failures.length ? `\n${failures.length} FAILED` : "\nall pet checks passed");
process.exit(failures.length ? 1 : 0);
