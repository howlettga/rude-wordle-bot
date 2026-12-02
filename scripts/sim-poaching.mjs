// Sim for licenses and poaching (see docs/poaching-plan.md and docs/poaching-execution.md). The agreed numbers come from
// the real modules (fishing-math.ts, warden-math.ts, awake-hours.ts, store-math.ts), so the sim and the bot can't drift
// apart; PROPOSAL below keeps only what isn't agreed. The chat around the angler being simulated comes from a real export
// (see the plan's "Data to export"), anonymized into scripts/data/fishing-export/ (gitignored):
//   node scripts/sim-poaching.mjs [export dir] [--rest=outing|stamina] [--SOME_KEY=value ...]
// --KEY=value patches PROPOSAL, WARDEN or FISHING_CONFIG, whichever has the key, or WARDEN_TRIGGERS itself. A dotted key
// reaches inside (--FENCE.HEAT_MAX=1.6, --TIERS.2.atLeast=3,
// --WARDEN_TRIGGERS.fence.multiplier=3) and a comma list is an array (--SUSPEND_DAYS=2,4,8). RUNS, ONLY and WALLETS in
// the environment narrow a run for quick tuning (see RUNS below).
//
// One focal angler plays a strategy for a year in a chat that casts like the real one. The others only matter for the
// lake: how many outings the chat starts before the focal angler's first cast of the day, by the time of day. The focal
// angler sells every legal fish the moment it's caught, as the export shows people doing, and fences poached ones: after
// the outing, or once the trail's lost. A visit is one fish and the warden rolls once a visit, so every fish fenced
// while hot is a roll.
// Time is real: each year runs on 2026's calendar, so the hot window and the message rate all count in the real
// awake window, DST included.
import { readFileSync, existsSync } from "node:fs";
import { FISHING_CONFIG, castFactors, castLegality, junkChance, lakeTier, outingRest, rollCatch, speciesForWeight, speciesOfTheDay, speciesTier, tideFor } from "../src/fishing-math.ts";
import { STORE_CONFIG, fishPriceIndex, fishPricePerLb, fishSalePrice } from "../src/store-math.ts";
import { OFFENSES, WARDEN, WARDEN_TRIGGERS, chargeFine, decayHeat, decayPriors, fencePrice, heatTier, hotUntil, impoundFee as impoundFeeFor, isFreeOffense, mayRoll, offenseIsFree, rollChance, rollMultiplier, trailLostHeat } from "../src/warden-math.ts";
import { COOLER_RATES, GEAR_LINES, castGear } from "../src/gear.ts";
import { SPOILAGE, freshPrice, freshnessOf, spoilAgeDays } from "../src/spoilage.ts";
import { awakeWindow } from "../src/awake-hours.ts";
import { EASTERN_CLOCK } from "../src/eastern-time.ts";

// ---- What isn't agreed, to tune ----
const PROPOSAL = {
  // How rest works (pick one with --rest=outing|stamina). outing is agreed (FISHING_CONFIG's rest debt; see outingRest).
  //   stamina (an experiment, not agreed): the spot holds stamina, +1 a day up to STAMINA_CAP, and every legal cast
  //            spends STAMINA_COST (never below STAMINA_FLOOR). A cast's rest is the stamina it's cast at. A cast with
  //            under 1 stamina is "exhausted": EXHAUSTED_FACTOR in place of the wait factor, and junk at least
  //            EXHAUSTED_JUNK. With POACH_FRESH, poached casts are in protected water nobody fishes: cast fully rested,
  //            spending no stamina. The chat can then only land about 7 / STAMINA_COST good legal casts a week each,
  //            however they bunch them.
  REST_MODEL: "outing",
  STAMINA_CAP: 8,
  STAMINA_COST: 2,
  STAMINA_FLOOR: 0,
  EXHAUSTED_FACTOR: 0.3,
  EXHAUSTED_JUNK: 0.95,
  POACH_FRESH: true,
  // How often a talker posts in the chat, per awake hour. The export has no messages, so this is a guess. Only messages
  // while watched matter, and each is an ordinary "message" trigger.
  MSG_PER_AWAKE_HOUR: 1.5,
  // Nobody is told when the hot window ends: a poacher waiting to fence learns the trail's lost from the page's notice,
  // and gets round to the fence this many awake hours later. A bust in between seizes the lot.
  COLD_FENCE_DELAY_AWAKE_HOURS: 4,
  // Tips (flat, see WARDEN.TIP): the chance that somebody in the chat tips on the focal angler during a hot window, at a
  // random point of it. The tip makes the one "tip" roll, and a correct tip doubles the chat's rolls for the rest of the
  // window (rollMultiplier). The sim always Pays, so nobody is ever on the run (a tip on one would catch them outright).
  TIP_CHANCE: 0.25,
  // Spoilage (see docs/spoilage-plan.md): Stash fish age while they wait for the fence, under the poacher's cooler, and the
  // fence pays freshPrice of the store price. false for the old numbers (--SPOILAGE_ON=false). COOLER_TIER (0 to 3) is the
  // poacher's cooler, owned from before the first catch; its spoil rate is COOLER_RATES[tier] from gear.ts.
  SPOILAGE_ON: true,
  COOLER_TIER: 0,
  // Patrols (proposed): while hot, the warden rolls once every PATROL_EVERY_AWAKE_HOURS awake hours whatever you do, at
  // PATROL_MULTIPLIER, so silence isn't immunity. PATROL_ON=false for the old numbers.
  PATROL_ON: true,
  PATROL_EVERY_AWAKE_HOURS: 1,
  PATROL_MULTIPLIER: 0.15,
  // Caught red-handed (proposed): a steal rolls once on the spot, at this multiplier on the heat it just added. 0 for none.
  RED_HANDED_MULTIPLIER: 1,
  // Stealing (strategies with steal: true): the chance the victim names their thief on the tip line during the hot window,
  // at a random point of it. A victim's tip is an automatic arrest while the thief still holds the fish.
  VICTIM_TIP_CHANCE: 0.25,
  // Repeat-offender penalties (proposed). SUSPENSION_BLOCKS_STEAL: no stealing while suspended (today a suspended thief can
  // still steal). LICENSE_PULL_AT_PRIORS: a bust with at least this many (rounded, decayed) priors drops the license a tier;
  // the angler rebuys it at the full price once they can (a spender saves for it instead of spending). -1 for never.
  SUSPENSION_BLOCKS_STEAL: true,
  LICENSE_PULL_AT_PRIORS: -1,
  // Can't pay, do the time (proposed): the part of a fine the wallet can't cover adds a suspension day per UNPAID_BEANS_PER_DAY
  // beans (rounded up), at most UNPAID_DAYS_CAP. 0 for off.
  UNPAID_BEANS_PER_DAY: 0,
  UNPAID_DAYS_CAP: 7,
  // Impounded until paid (proposed): what the wallet can't cover is owed, and the license works as Basic (1 legal cast)
  // until it's paid off from later earnings. A spender saves toward it instead of spending.
  IMPOUND_UNPAID: false,
  // The impound lot (agreed 12-01): a bust impounds all gear (it works as tier 0) until one release fee is paid, impoundFee
  // from warden-math.ts (tune with --IMPOUND.RATE_PER_PRIOR / --IMPOUND.MAX_RATE). A bust while impounded keeps the larger
  // fee. The angler pays it as soon as the wallet covers it (a spender saves for it). The fine's shares are WARDEN's
  // FINE_POACHED_SHARE and FINE_STOLEN_SHARE.
  IMPOUND_GEAR: true,
};

const parseValue = (value) => {
  if (value === "true" || value === "false") return value === "true";
  if (value.includes(",")) return value.split(",").map(parseValue);
  return value === "" || Number.isNaN(Number(value)) ? value : Number(value);
};
const overrides = [];
for (const arg of process.argv.slice(2).filter((a) => a.startsWith("--"))) {
  const [key, value = ""] = arg.slice(2).split("=");
  const [head, ...path] = key.split(".");
  const name = head === "rest" ? "REST_MODEL" : head.toUpperCase();
  const config = [PROPOSAL, WARDEN, FISHING_CONFIG, { WARDEN_TRIGGERS }].find((c) => name in c);
  if (!config) throw new Error(`Unknown option ${arg}`);
  let target = config;
  let field = name;
  for (const part of path) {
    target = target[field];
    field = part;
    if (target === null || typeof target !== "object" || !(field in target)) throw new Error(`Unknown option ${arg}`);
  }
  target[field] = parseValue(value);
  overrides.push(`${[name, ...path].join(".")}=${value}`);
}

// The proposed triggers, as rows like the real ones (non-chat: no grace, no burst), after the overrides so they can be tuned.
WARDEN_TRIGGERS.patrol = { multiplier: PROPOSAL.PATROL_MULTIPLIER, chat: false, post: "fresh" };
WARDEN_TRIGGERS.red_handed = { multiplier: PROPOSAL.RED_HANDED_MULTIPLIER, chat: false, post: "reply" };

// ---- The chat, from the export ----
const dir = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "scripts/data/fishing-export";
if (!existsSync(`${dir}/catches.csv`)) {
  console.error(`No export in ${dir}. See docs/poaching-plan.md ("Data to export").`);
  process.exit(1);
}
const load = (file) => {
  const [head, ...rows] = readFileSync(`${dir}/${file}.csv`, "utf8").trim().split("\n");
  const cols = head.split(",");
  return rows.map((row) => Object.fromEntries(row.split(",").map((value, i) => [cols[i], value])));
};
const catches = load("catches").filter((c) => c.lake_casts !== ""); // only these have cast context
const lakeDays = load("lake_days");
const wallets = load("wallets");
const pct = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(p * (sorted.length - 1))];
};
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

// Assign each catch to its fishing day: the lake count only goes up within a day, whatever the day boundary was then.
let dayIndex = -1;
let lastCount = Infinity;
for (const c of catches) {
  if (+c.lake_casts <= lastCount) dayIndex++;
  lastCount = +c.lake_casts;
  c.day = dayIndex;
}
const windowDays = lakeDays.length;
const realCastsPerDay = mean(lakeDays.map((d) => +d.casts));
const nonFishShare = 1 - catches.length / lakeDays.reduce((sum, d) => sum + +d.casts, 0);
const fishDays = {};
for (const c of catches) (fishDays[c.user_id] ??= new Set()).add(c.day);
// Each angler's chance of casting on a given day, counting the casts that came up junk or a bottle.
const castChance = Object.values(fishDays).map((days) => Math.min(1, days.size / (1 - nonFishShare) / windowDays));
const spendReserve = pct(wallets.map((w) => +w.balance), 0.5);
// When in the day people cast (ET hour), from the export: the focal angler goes out at one of these, and so does
// everyone else, which sets how busy the lake is by then.
const castHours = load("catches").map((c) => (new Date(c.caught_at.replace(" ", "T") + "Z").getUTCHours() + 19) % 24);

// ---- Time ----
// The awake window on a clock that remembers what it's worked out: Intl is slow, and a year of rolls asks a lot. Eastern
// offsets are whole hours, so the Eastern hour is the same all through a UTC hour.
const partsCache = new Map();
const utcCache = new Map();
const CLOCK = {
  parts(date) {
    const key = Math.floor(date.getTime() / 3_600_000);
    let parts = partsCache.get(key);
    if (!parts) partsCache.set(key, (parts = EASTERN_CLOCK.parts(date)));
    return parts;
  },
  toUtc(year, month, day, hour) {
    const key = `${year}-${month}-${day}-${hour}`;
    let date = utcCache.get(key);
    if (!date) utcCache.set(key, (date = EASTERN_CLOCK.toUtc(year, month, day, hour)));
    return date;
  },
};
const AWAKE = awakeWindow(CLOCK);
const DAYS = 365;
const sec = (year, month, day, hour) => CLOCK.toUtc(year, month, day, hour).getTime() / 1000;
// Fishing day d of the year starts at DAY_STARTS_HOUR_ET on Jan 1 + d (the sunrise fallback: close enough here).
const dayStarts = Array.from({ length: DAYS + 2 }, (_, d) => sec(2026, 1, 1 + d, FISHING_CONFIG.DAY_STARTS_HOUR_ET));
const dayOf = (t) => {
  let d = Math.max(0, Math.min(DAYS, Math.floor((t - dayStarts[0]) / 86400)));
  while (d > 0 && dayStarts[d] > t) d--;
  while (dayStarts[d + 1] <= t) d++;
  return d;
};
// Hours before the day starts belong to the day before, so they're tomorrow's date.
const order = (hour) => (hour - FISHING_CONFIG.DAY_STARTS_HOUR_ET + 24) % 24;
const castTime = (day, hour) => sec(2026, 1, 1 + day + (hour < FISHING_CONFIG.DAY_STARTS_HOUR_ET ? 1 : 0), hour);

// ---- The sim ----
const normal = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
const MODS = (tipped) => ({ correctTips: tipped ? 1 : 0, onTheRun: false }); // the sim always Pays, so never on the run
const CAST_GAP_SECONDS = 60; // between the casts of an outing
// The chat's spoilage start (epoch seconds), before the first catch, so every fish ages from its catch.
const SPOILING_SINCE = 0;
const coolerHistory = () => (PROPOSAL.COOLER_TIER > 0 ? [{ tier: PROPOSAL.COOLER_TIER, since: 0 }] : []);
const TRIGGERS = ["message", "at_the_lake", "fence", "tip", "patrol", "red_handed", "victim_tip"];

// strategy: { every, casts, license, careful, silent, fence, hour }. every: days between outings. casts: casts per
// outing. license: legal casts a day. careful: no poaching while suspended or while heat is above clean (lay low).
// silent: no chat messages at all (the /fish commands still count). fence: "outing" (the default) visits the fence
// with the poached fish one at a time after the outing's last cast, "cold" holds them until the trail's lost and goes then. hour: the outing's ET hour; otherwise one from the export.
// wallet: "saver" keeps every bean; "spender" spends down to the chat's median balance after each outing.
function year(strategy, wallet) {
  const secret = String(Math.random());
  const priceWindow = Array.from({ length: STORE_CONFIG.PRICE_WINDOW_DAYS }, normal);
  let perLb = 0;
  let demand = null;
  let lastOuting = -FISHING_CONFIG.FIRST_CAST_WAIT_DAYS;
  let lastOutingCasts = 1;
  let stamina = PROPOSAL.STAMINA_CAP;
  let balance = 0;
  // The warden's row for this angler (see the Fishing DO's warden table).
  let offenses = 0;
  let heat = 0;
  let heatAt = 0;
  let hotEnd = null;
  let graceUntil = null;
  let lastRollAt = null;
  let tipDue = null; // a tip that will land during the hot window
  let tipped = false; // a correct tip is on them until the window ends
  let coldFenceAt = null; // a waiting poacher's trip to the fence, once they've seen the trail's lost
  let nextMessage = null;
  let nextPatrol = null; // the warden's next patrol roll while hot
  let victimTipAt = null; // the victim naming their thief, during the window
  let priors = 0;
  let licenseNow = strategy.license; // pulled a tier by a repeat offense, rebought at full price
  let owed = 0; // an unpaid fine, with the gear impounded until it's paid
  let impoundFee = 0; // the impound lot's release fee, while the gear is impounded
  // The angler's gear (tier indices); the license tier is the strategy's casts. All tier 0 while impounded.
  const owned = { rod: strategy.gear?.rod ?? 0, boat: strategy.gear?.boat ?? 0, cooler: 0, worms: 0 };
  const gearValue = () => GEAR_LINES.rod.tiers[owned.rod].price + GEAR_LINES.boat.tiers[owned.boat].price + GEAR_LINES.license.tiers[licenseNow - 1].price;
  const gearNow = () => castGear(impoundFee > 0 ? { rod: 0, boat: 0, license: 0, cooler: 0, worms: 0 } : { ...owned, license: licenseNow - 1 }, false);
  let priorsAt = 0;
  let suspendedUntil = -1; // fishing day, exclusive
  let fencedSinceBust = 0;
  let fencedStolenSinceBust = 0;
  let fencedToday = 0;
  let fencedDay = -1;
  let held = []; // poached fish not fenced yet
  const out = { beans: 0, fenced: 0, fish: 0, best: 0, busts: 0, assessed: 0, fined: 0, forgiven: 0, suspendedDays: 0, poached: 0, stolen: 0, seized: 0, trails: 0, pulled: 0, rebought: 0, impound: 0, by: {} };
  for (const trigger of TRIGGERS) out.by[trigger] = 0;

  const heatNow = (t) => {
    heat = decayHeat(heat, t - heatAt);
    heatAt = t;
    return heat;
  };
  const watched = (t) => hotEnd !== null && t < hotEnd;
  const messageAfter = (t) => (strategy.silent || PROPOSAL.MSG_PER_AWAKE_HOUR <= 0 ? null : AWAKE.deadline(t, -Math.log(1 - Math.random()) / PROPOSAL.MSG_PER_AWAKE_HOUR));
  const sell = (beans) => {
    balance += beans;
    out.beans += beans;
  };

  // Pay: seize what's held, fine (the wallet only, down to 0: what it can't cover is forgiven), suspend, and start over at
  // BUST_HEAT.
  const bust = (t, trigger) => {
    priors = decayPriors(priors, t - priorsAt);
    priorsAt = t;
    const charge = chargeFine({ base: OFFENSES.poaching.penalty.fine(priors), fenced: fencedSinceBust, fencedStolen: fencedStolenSinceBust, balance });
    balance -= charge.paid;
    out.fined += charge.paid;
    out.assessed += charge.amount;
    out.forgiven += charge.forgiven;
    if (PROPOSAL.IMPOUND_UNPAID) owed += charge.forgiven;
    if (PROPOSAL.IMPOUND_GEAR) {
      impoundFee = Math.max(impoundFee, impoundFeeFor(priors, gearValue()));
    }
    if (PROPOSAL.LICENSE_PULL_AT_PRIORS >= 0 && Math.round(Math.min(priors, WARDEN.PRIORS_CAP)) >= PROPOSAL.LICENSE_PULL_AT_PRIORS && licenseNow > 1) {
      licenseNow--;
      out.pulled++;
    }
    const today = dayOf(t);
    const doTheTime = PROPOSAL.UNPAID_BEANS_PER_DAY > 0 ? Math.min(PROPOSAL.UNPAID_DAYS_CAP, Math.ceil(charge.forgiven / PROPOSAL.UNPAID_BEANS_PER_DAY)) : 0;
    const until = Math.max(suspendedUntil, today + 1 + OFFENSES.poaching.penalty.suspendDays(priors) + doTheTime);
    out.suspendedDays += Math.max(0, until - Math.max(suspendedUntil, today + 1));
    suspendedUntil = until;
    priors += 1;
    heat = WARDEN.BUST_HEAT;
    heatAt = t;
    hotEnd = null;
    nextMessage = null;
    nextPatrol = null;
    victimTipAt = null;
    coldFenceAt = null;
    tipDue = null;
    tipped = false;
    out.seized += held.length;
    held = [];
    fencedSinceBust = 0;
    fencedStolenSinceBust = 0;
    out.busts++;
    out.by[trigger]++;
  };

  // The chat hook and the fence: a trigger rolls only while watched, and a chat one only outside grace and burst.
  // True on an arrest.
  const hear = (trigger, t) => {
    if (!watched(t)) return false;
    if (WARDEN_TRIGGERS[trigger].chat) {
      if (!mayRoll({ trigger, now: t, graceUntil, lastRollAt })) return false;
      lastRollAt = t;
    }
    if (Math.random() >= rollChance(heatNow(t), rollMultiplier(trigger, MODS(tipped)))) return false;
    bust(t, trigger);
    return true;
  };

  // A trip to the fence with the held fish, one visit each in the order caught: priced at today's store price, one roll a
  // visit while watched. An arrest ends the trip (the bust seizes what's left). True on an arrest.
  // A stolen fish stays in the Stash while its thief is watched (fenceHolds).
  const fence = (t) => {
    const kept = held.filter((fish) => fish.stolen && watched(t));
    held = held.filter((fish) => !(fish.stolen && watched(t)));
    try {
      return fenceEach(t);
    } finally {
      held.push(...kept);
    }
  };
  const fenceEach = (t) => {
    while (held.length > 0) {
      const day = dayOf(t);
      if (day !== fencedDay) {
        fencedDay = day;
        fencedToday = 0;
      }
      const fish = held.shift();
      let storePrice = fishSalePrice(fish.weight, speciesTier(fish.species), perLb, fish.species === demand);
      let rotten = false;
      if (PROPOSAL.SPOILAGE_ON) {
        const freshness = freshnessOf(spoilAgeDays(fish.caughtAt, t, SPOILING_SINCE, coolerHistory(), COOLER_RATES));
        rotten = freshness.band === "rotten";
        storePrice = freshPrice(storePrice, freshness);
      }
      // A rotten fish pays exactly ROTTEN_PRICE at the fence too (no heat bonus).
      const price = rotten ? SPOILAGE.ROTTEN_PRICE : fencePrice(storePrice, heatNow(t), fencedToday);
      fencedToday++;
      if (fish.stolen) fencedStolenSinceBust += price;
      else fencedSinceBust += price;
      out.fenced += price;
      sell(price);
      if (hear("fence", t)) return true;
    }
    return false;
  };

  const commitOffense = (t, priorToday, lake, offense = "poaching") => {
    if (offense === "poaching") out.poached++;
    else out.stolen++;
    if (offenseIsFree(offense, offenses++)) return;
    heat = heatNow(t) + OFFENSES[offense].heat({ priorToday, lake });
    heatAt = t;
    if (!watched(t)) {
      nextMessage = messageAfter(t);
      // A new window may draw a tip, somewhere in its awake hours.
      tipDue = Math.random() < PROPOSAL.TIP_CHANCE ? AWAKE.deadline(t, Math.random() * WARDEN.HOT_AWAKE_HOURS) : null;
      nextPatrol = PROPOSAL.PATROL_ON ? AWAKE.deadline(t, PROPOSAL.PATROL_EVERY_AWAKE_HOURS) : null;
    }
    hotEnd = hotUntil(t, AWAKE);
    graceUntil = t + WARDEN.GRACE_SECONDS;
    if (offense === "theft") {
      victimTipAt = Math.random() < PROPOSAL.VICTIM_TIP_CHANCE ? AWAKE.deadline(t, Math.random() * WARDEN.HOT_AWAKE_HOURS) : victimTipAt;
    }
  };

  // Everything the warden does between the angler's casts, in order, up to time `until`.
  const advance = (until) => {
    for (;;) {
      const due = Math.min(nextMessage ?? Infinity, hotEnd ?? Infinity, tipDue ?? Infinity, coldFenceAt ?? Infinity, nextPatrol ?? Infinity, victimTipAt ?? Infinity);
      if (due > until) return;
      if (due === hotEnd) {
        // The trail's lost: heat drops on top of decay. A poacher waiting to fence goes once they've seen the notice, and so
        // does a thief (the fence held the stolen fish while they were watched).
        heat = trailLostHeat(heatNow(due));
        hotEnd = null;
        nextMessage = null;
        nextPatrol = null;
        victimTipAt = null;
        tipDue = null;
        tipped = false;
        out.trails++;
        if ((strategy.fence === "cold" || held.some((fish) => fish.stolen)) && held.length > 0) coldFenceAt = AWAKE.deadline(due, PROPOSAL.COLD_FENCE_DELAY_AWAKE_HOURS);
      } else if (due === nextPatrol) {
        nextPatrol = null;
        if (!hear("patrol", due) && watched(due)) nextPatrol = AWAKE.deadline(due, PROPOSAL.PATROL_EVERY_AWAKE_HOURS);
      } else if (due === victimTipAt) {
        // The victim names their thief: an automatic arrest while the thief is watched and still holds the fish.
        victimTipAt = null;
        if (watched(due) && held.some((fish) => fish.stolen)) bust(due, "victim_tip");
      } else if (due === coldFenceAt) {
        // Hot again since (another poach): keep waiting for the next window to end.
        coldFenceAt = null;
        if (!watched(due)) fence(due);
      } else if (due === tipDue) {
        // A correct tip: the one tip roll, then the chat's rolls are doubled for the rest of the window.
        tipDue = null;
        if (!hear("tip", due)) tipped = true;
      } else {
        nextMessage = messageAfter(due);
        hear("message", due);
      }
    }
  };

  for (let day = 0; day < DAYS; day++) {
    advance(dayStarts[day]);
    priceWindow.shift();
    priceWindow.push(normal());
    perLb = fishPricePerLb(fishPriceIndex(priceWindow));
    demand = speciesOfTheDay(Math.random()).species;
    const tide = tideFor(secret, 1, day);
    if (day > 0) stamina = Math.min(PROPOSAL.STAMINA_CAP, stamina + 1);
    if (day - lastOuting < strategy.every) continue;

    const hour = strategy.hour ?? castHours[Math.floor(Math.random() * castHours.length)];
    const start = castTime(day, hour) + (strategy.hour === undefined ? Math.floor(Math.random() * 3600) : 0);
    // The others who fish today, each at an hour from the export: the ones before the focal angler are the lake.
    let castsBefore = 0;
    for (const p of castChance) {
      if (Math.random() >= p) continue;
      const theirs = order(castHours[Math.floor(Math.random() * castHours.length)]);
      if (theirs < order(hour) || (theirs === order(hour) && Math.random() < 0.5)) castsBefore++;
    }
    const rest = outingRest(day - lastOuting, lastOutingCasts);
    const suspended = () => day < suspendedUntil;
    advance(start);
    // An impounded license comes back once the fine is paid off, from whatever the wallet holds.
    if (owed > 0) {
      const paid = Math.min(balance, owed);
      balance -= paid;
      owed -= paid;
      out.fined += paid;
      out.forgiven -= paid;
    }
    // The impound lot's fee, as soon as the wallet covers it.
    if (impoundFee > 0 && balance >= impoundFee) {
      balance -= impoundFee;
      out.beans -= impoundFee;
      out.impound += impoundFee;
      impoundFee = 0;
    }
    const licenseToday = () => (owed > 0 || impoundFee > 0 ? 1 : licenseNow);
    // A pulled license is rebought at its full price as soon as the wallet covers it.
    if (licenseNow < strategy.license && balance >= GEAR_LINES.license.tiers[licenseNow].price) {
      const price = GEAR_LINES.license.tiers[licenseNow].price;
      balance -= price;
      out.beans -= price;
      out.rebought += price;
      licenseNow++;
    }
    const layLow = strategy.careful && (suspended() || heatTier(heatNow(start)) !== "clean");
    const planned = layLow ? Math.min(suspended() ? 1 : licenseToday(), strategy.casts) : strategy.casts;
    let poachedToday = 0;
    let casts = 0;
    for (let k = 1; k <= planned; k++) {
      const t = start + CAST_GAP_SECONDS * (k - 1);
      advance(t);
      if (hear("at_the_lake", t)) break; // the /fish command itself, before the cast: an arrest ends the outing
      const legality = castLegality(k, licenseToday(), true, suspended());
      if (legality === "refused") break;
      casts = k;
      const poached = legality === "poached";

      let castRest = rest;
      let exhausted = false;
      if (PROPOSAL.REST_MODEL === "stamina") {
        const fresh = PROPOSAL.POACH_FRESH && poached;
        castRest = fresh ? FISHING_CONFIG.FIRST_CAST_WAIT_DAYS : stamina;
        exhausted = castRest < 1;
        if (!fresh) stamina = Math.max(PROPOSAL.STAMINA_FLOOR, stamina - PROPOSAL.STAMINA_COST);
      }
      const factors = castFactors({ daysWaited: castRest, tide, castsToday: castsBefore, gear: gearNow(), castNumber: k, poached });
      const quality = exhausted ? Math.max(FISHING_CONFIG.Q_FLOOR, (factors.quality / factors.wait) * PROPOSAL.EXHAUSTED_FACTOR) : factors.quality;
      const junk = exhausted ? Math.max(PROPOSAL.EXHAUSTED_JUNK, junkChance(quality)) : junkChance(factors);

      if (poached) {
        // The outing's own first cast is already in the lake count.
        commitOffense(t, poachedToday, lakeTier(castsBefore + 1));
        poachedToday++;
      }
      if (Math.random() < junk) continue;
      const weight = rollCatch(quality, gearNow().rolls);
      const { species } = speciesForWeight(weight);
      out.fish++;
      out.best = Math.max(out.best, weight);
      if (!poached) {
        sell(fishSalePrice(weight, speciesTier(species), perLb, species === demand));
        continue;
      }
      held.push({ weight, species, caughtAt: t });
    }
    // A thief steals one fish a day off someone else's dock after their own outing: a catch like the lake's (the outing's
    // first cast's quality, never junk), then the red-handed roll on the spot. careful skips it while heat is above clean.
    const stealAt = start + CAST_GAP_SECONDS * (casts + 1);
    if (strategy.steal && !(PROPOSAL.SUSPENSION_BLOCKS_STEAL && suspended()) && !(strategy.careful && heatTier(heatNow(stealAt)) !== "clean")) {
      advance(stealAt);
      const factors = castFactors({ daysWaited: FISHING_CONFIG.FIRST_CAST_WAIT_DAYS, tide, castsToday: castsBefore, castNumber: 1, poached: false });
      const weight = rollCatch(factors.quality);
      const { species } = speciesForWeight(weight);
      held.push({ weight, species, caughtAt: stealAt, stolen: true });
      commitOffense(stealAt, 0, lakeTier(castsBefore + 1), "theft");
      if (PROPOSAL.RED_HANDED_MULTIPLIER > 0) hear("red_handed", stealAt);
    }
    // A cold fence waits for the trail to go cold; with no window open (the free first poach) there's nothing to wait for.
    if ((strategy.fence ?? "outing") === "outing" || !watched(start + CAST_GAP_SECONDS * casts)) fence(start + CAST_GAP_SECONDS * casts);
    if (wallet === "spender" && licenseNow >= strategy.license && owed === 0 && impoundFee === 0) balance = Math.min(balance, spendReserve);
    lastOuting = day;
    lastOutingCasts = Math.max(1, casts);
  }
  advance(dayStarts[DAYS]);
  fence(dayStarts[DAYS]);
  return out;
}

// A poaching strategy's legal counterpart is the same license and rhythm without the poaching (the "vs legal" column).
const GEARED = { rod: 2, boat: 1 }; // a Carbon rod and a Rowboat: with a Fishing license, 🫘660 of gear
const RICH = { rod: 3, boat: 2 }; // a Legendary rod and a Bass boat: with an Angler's license, 🫘3,100
const STRATEGIES = [
  ["1 cast every day (today)", { every: 1, casts: 1, license: 1 }],
  ["geared, license 2, every 4 days", { every: 4, casts: 2, license: 2, gear: GEARED }],
  ["geared, license 2, every 3 days", { every: 3, casts: 2, license: 2, gear: GEARED }],
  ["geared, license 2, every day", { every: 1, casts: 2, license: 2, gear: GEARED }],
  ["rich, license 3, every 3 days", { every: 3, casts: 3, license: 3, gear: RICH }],
  ["rich, license 3, every day", { every: 1, casts: 3, license: 3, gear: RICH }],
  ["1 cast every 3 days", { every: 3, casts: 1, license: 1 }],
  ["license 2, every day", { every: 1, casts: 2, license: 2 }],
  ["license 3, every day", { every: 1, casts: 3, license: 3 }],
  ["license 4, every day", { every: 1, casts: 4, license: 4 }],
  ["license 2, every 4 days", { every: 4, casts: 2, license: 2 }],
  ["license 4, every 3 days", { every: 3, casts: 4, license: 4 }],
  ["lic 2 to 4, every 4 days, then talk", { every: 4, casts: 4, license: 2 }],
  ["lic 2 to 4, every 4 days, silent", { every: 4, casts: 4, license: 2, silent: true }],
  ["lic 2 to 4, every 4 days, silent, wait to fence", { every: 4, casts: 4, license: 2, silent: true, fence: "cold" }],
  ["lic 2 to 4, every 4 days, careful, silent", { every: 4, casts: 4, license: 2, careful: true, silent: true }],
  ["lic 2 to 4, every 4 days at 10pm, then talk", { every: 4, casts: 4, license: 2, hour: 22 }],
  ["lic 2 to 4, every 4 days at 10pm, silent", { every: 4, casts: 4, license: 2, hour: 22, silent: true }],
  ["lic 1 to 4, every 3 days, careful, silent", { every: 3, casts: 4, license: 1, careful: true, silent: true }],
  ["lic 1 to 4, every 3 days, careful, silent, wait", { every: 3, casts: 4, license: 1, careful: true, silent: true, fence: "cold" }],
  ["lic 1 to 4, every day, talk", { every: 1, casts: 4, license: 1 }],
  ["lic 1 to 4, every day, silent", { every: 1, casts: 4, license: 1, silent: true }],
  ["lic 1 to 4, every day, silent, wait to fence", { every: 1, casts: 4, license: 1, silent: true, fence: "cold" }],
  ["lic 2 to 4, every day, talk", { every: 1, casts: 4, license: 2 }],
  ["lic 2 to 4, every day, silent", { every: 1, casts: 4, license: 2, silent: true }],
  ["lic 2 to 4, every day, silent, wait to fence", { every: 1, casts: 4, license: 2, silent: true, fence: "cold" }],
  ["lic 2 to 3, every day, silent", { every: 1, casts: 3, license: 2, silent: true }],
  ["lic 3 to 4, every day, silent", { every: 1, casts: 4, license: 3, silent: true }],
  ["1 cast + steal every day, then talk", { every: 1, casts: 1, license: 1, steal: true }],
  ["1 cast + steal every day, silent", { every: 1, casts: 1, license: 1, steal: true, silent: true }],
  ["1 cast + steal every day, careful, silent", { every: 1, casts: 1, license: 1, steal: true, careful: true, silent: true }],
  ["1 cast + steal every 3 days, silent", { every: 3, casts: 1, license: 1, steal: true, silent: true }],
  ["lic 2 to 4 + steal, every 4 days, silent, wait", { every: 4, casts: 4, license: 2, steal: true, silent: true, fence: "cold" }],
  ["lic 3 + steal every day, silent", { every: 1, casts: 3, license: 3, steal: true, silent: true }],
  ["geared lic 2 to 4, every 4 days, silent, wait", { every: 4, casts: 4, license: 2, silent: true, fence: "cold", gear: GEARED }],
  ["geared lic 2 to 4, every 4 days, silent", { every: 4, casts: 4, license: 2, silent: true, gear: GEARED }],
  ["geared lic 2 to 4, every 4 days, then talk", { every: 4, casts: 4, license: 2, gear: GEARED }],
  ["geared lic 2 to 4, every day, silent", { every: 1, casts: 4, license: 2, silent: true, gear: GEARED }],
  ["geared lic 2 + steal every 3 days, silent", { every: 3, casts: 2, license: 2, steal: true, silent: true, gear: GEARED }],
  ["geared lic 2 + steal every day, silent", { every: 1, casts: 2, license: 2, steal: true, silent: true, gear: GEARED }],
  ["rich lic 3 to 4, every 3 days, silent, wait", { every: 3, casts: 4, license: 3, silent: true, fence: "cold", gear: RICH }],
  ["rich lic 3 to 4, every day, silent", { every: 1, casts: 4, license: 3, silent: true, gear: RICH }],
  ["lic 3 + steal every 3 days, silent", { every: 3, casts: 3, license: 3, steal: true, silent: true }],
];
// For quick tuning: RUNS=100 for fewer years a row, ONLY=<regex> for just the poaching rows it matches (the legal rows
// always run), WALLETS=spender for one wallet.
const RUNS = Number(process.env.RUNS ?? 400);
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const WALLETS = (process.env.WALLETS ?? "saver,spender").split(",");

console.log(`Chat from ${dir}: ${castChance.length} anglers over ${windowDays} days, ${realCastsPerDay.toFixed(1)} casts a day (sim: ${castChance.reduce((a, b) => a + b, 0).toFixed(1)}), ${(nonFishShare * 100).toFixed(0)}% junk or bottles, median wallet ${spendReserve}`);
const restLine =
  PROPOSAL.REST_MODEL === "stamina"
    ? `stamina (cap ${PROPOSAL.STAMINA_CAP}, cost ${PROPOSAL.STAMINA_COST}/cast, exhausted ${PROPOSAL.EXHAUSTED_FACTOR} with ${PROPOSAL.EXHAUSTED_JUNK * 100}% junk${PROPOSAL.POACH_FRESH ? ", poached water fresh" : ""})`
    : `outing (rest debt ${FISHING_CONFIG.REST_DEBT_PER_CAST} day/cast past the first ${FISHING_CONFIG.REST_DEBT_FREE_CASTS})`;
console.log(
  `Rest: ${restLine}; wait ${FISHING_CONFIG.WAIT_FACTOR.join(" / ")}; poached depth ${FISHING_CONFIG.DEPTH.join(" / ")}; ` +
    `legal depth ${FISHING_CONFIG.LEGAL_DEPTH.join(" / ")} with ${FISHING_CONFIG.LEGAL_JUNK.map((j) => `${j * 100}%`).join(" / ")} junk`
);
console.log(
  `Warden: K_MSG ${WARDEN.K_MSG}, heat ${WARDEN.HEAT_PER_CAST} x (1 + ${WARDEN.HEAT_DEPTH_STEP} x earlier poaches), tiers ${WARDEN.TIERS.slice(1).map((t) => t.atLeast).join("/")}, ` +
    `hot ${WARDEN.HOT_AWAKE_HOURS} awake h, grace ${WARDEN.GRACE_SECONDS}s, burst ${WARDEN.BURST_SECONDS}s, ${PROPOSAL.MSG_PER_AWAKE_HOUR} msgs/awake h for talkers, ` +
    `${PROPOSAL.PATROL_ON ? `patrols every ${PROPOSAL.PATROL_EVERY_AWAKE_HOURS} awake h at x${PROPOSAL.PATROL_MULTIPLIER}` : "no patrols"}, red-handed x${PROPOSAL.RED_HANDED_MULTIPLIER}, victim tips ${PROPOSAL.VICTIM_TIP_CHANCE * 100}%, heat half-life ${WARDEN.HEAT_HALF_LIFE_DAYS}d, tips ${PROPOSAL.TIP_CHANCE * 100}% a window (flat), ` +
    `trail lost x${WARDEN.TRAIL_LOST_FACTOR}, suspend ${WARDEN.SUSPEND_DAYS.join("/")} (priors cap ${WARDEN.PRIORS_CAP}), fine = fenced + 🫘${WARDEN.FINE_PENALTY} x (priors + 1) from the wallet only, no debt; always Pay; ${RUNS} years a row`
);
if (overrides.length) console.log(`Overrides: ${overrides.join(" ")}`);
console.log(
  "\nStrategy (a year, selling everything)                       beans/day  10%-90%      vs legal  fish/day  best lb  busts  fined  forgiven  susp.days  seized  caught by msg/lake/fence/tip/patrol/red/victim"
);
// The legal strategy with the same license and rhythm, by its beans a day (legal rows come first in STRATEGIES).
const legalBeans = new Map();
for (const [label, strategy] of STRATEGIES) {
  const poacher = strategy.license < strategy.casts || !!strategy.steal;
  if (poacher && ONLY && !ONLY.test(label)) continue;
  for (const wallet of poacher ? WALLETS : ["saver"]) {
    const runs = Array.from({ length: RUNS }, () => year(strategy, wallet));
    const net = runs.map((r) => (r.beans - r.fined) / DAYS);
    const name = poacher ? `${label} (${wallet})` : label;
    const busts = runs.reduce((n, r) => n + r.busts, 0);
    const by = busts === 0 ? "-" : TRIGGERS.map((k) => `${Math.round((100 * runs.reduce((n, r) => n + r.by[k], 0)) / busts)}`).join("/") + "%";
    const key = `${strategy.license}/${strategy.every}/${strategy.gear?.rod ?? 0}/${strategy.gear?.boat ?? 0}`;
    if (!poacher) legalBeans.set(key, mean(net));
    const vs = poacher && legalBeans.has(key) ? `${((mean(net) / legalBeans.get(key) - 1) * 100).toFixed(0)}%` : "";
    console.log(
      `  ${name.padEnd(58)} ${mean(net).toFixed(1).padStart(5)}  ${pct(net, 0.1).toFixed(1).padStart(5)}-${pct(net, 0.9).toFixed(1).padEnd(5)}  ${vs.padStart(8)}  ${(mean(runs.map((r) => r.fish)) / DAYS).toFixed(2).padStart(8)}  ${pct(runs.map((r) => r.best), 0.5).toFixed(0).padStart(7)}  ${mean(runs.map((r) => r.busts)).toFixed(1).padStart(5)}  ${mean(runs.map((r) => r.fined)).toFixed(0).padStart(5)}  ${mean(runs.map((r) => r.forgiven)).toFixed(0).padStart(8)}  ${mean(runs.map((r) => r.suspendedDays)).toFixed(0).padStart(9)}  ${mean(runs.map((r) => r.seized)).toFixed(1).padStart(6)}  ${by}  pulled ${mean(runs.map((r) => r.pulled)).toFixed(1)}  impound ${mean(runs.map((r) => r.impound)).toFixed(0)}`
    );
  }
}

// Does spoilage tame "wait to fence"? The same poacher fencing at once and waiting for the trail to cool, with spoilage off
// and on at coolers 0, 1 and 2 (these columns set SPOILAGE_ON and COOLER_TIER themselves; the other switches still apply).
// Beans a day, net of fines, as a saver.
const SPOIL_STRATEGIES = [
  ["lic 2 to 4, every 4 days, silent", { every: 4, casts: 4, license: 2, silent: true }],
  ["lic 1 to 4, every 3 days, careful, silent", { every: 3, casts: 4, license: 1, careful: true, silent: true }],
  ["lic 2 to 4, every day, silent", { every: 1, casts: 4, license: 2, silent: true }],
];
const SPOIL_COLUMNS = [
  ["off", false, 0],
  ["on, tier 0", true, 0],
  ["on, tier 1", true, 1],
  ["on, tier 2", true, 2],
];
const savedSwitches = { on: PROPOSAL.SPOILAGE_ON, tier: PROPOSAL.COOLER_TIER };
console.log(`\nSpoilage: beans a day, fence at once vs wait for the trail to cool (fresh ${SPOILAGE.FRESH_DAYS}d, rotten ${SPOILAGE.ROTTEN_DAYS}d, ripe floor ${SPOILAGE.RIPE_FLOOR}, cooler rates ${COOLER_RATES.join("/")}; saver, ${RUNS} years a cell)`);
console.log(`  ${"Strategy".padEnd(46)} ${"fence".padEnd(7)}${SPOIL_COLUMNS.map(([name]) => name.padStart(12)).join("")}`);
for (const [label, base] of SPOIL_STRATEGIES) {
  const cells = {};
  for (const [fence, key] of [["at once", "outing"], ["wait", "cold"]]) {
    cells[key] = SPOIL_COLUMNS.map(([, on, tier]) => {
      PROPOSAL.SPOILAGE_ON = on;
      PROPOSAL.COOLER_TIER = tier;
      const runs = Array.from({ length: RUNS }, () => year({ ...base, fence: key }, "saver"));
      return mean(runs.map((r) => (r.beans - r.fined) / DAYS));
    });
    console.log(`  ${label.padEnd(46)} ${fence.padEnd(7)}${cells[key].map((v) => v.toFixed(1).padStart(12)).join("")}`);
  }
  console.log(`  ${"".padEnd(46)} ${"vs once"}${cells.cold.map((v, i) => `${((v / cells.outing[i] - 1) * 100).toFixed(0)}%`.padStart(12)).join("")}`);
}
PROPOSAL.SPOILAGE_ON = savedSwitches.on;
PROPOSAL.COOLER_TIER = savedSwitches.tier;
