// Prototype sim for licenses and poaching (see docs/poaching-plan.md). Not wired into the bot: the proposed mechanics
// live in PROPOSAL below, and everything else is the real math from src/. The chat around the angler being simulated
// comes from a real export (see the plan's "Data to export"), anonymized into scripts/data/fishing-export/ (gitignored):
//   node scripts/sim-poaching.mjs [export dir] [--rest=outing|stamina] [--SOME_KEY=value ...]   (any PROPOSAL key)
//
// One focal angler plays a strategy for a year in a chat that casts like the real one. The others only matter for the
// lake: how many casts the chat makes before the focal angler's first cast of the day. The focal angler sells every
// fish the moment it's caught, as the export shows people doing.
import { readFileSync, existsSync } from "node:fs";
import { FISHING_CONFIG, junkChance, lakeFactor, lakeTier, rollCatch, speciesForWeight, speciesOfTheDay, speciesTier, tideFor, tideMultiplier } from "../src/fishing-math.ts";
import { STORE_CONFIG, fishPriceIndex, fishPricePerLb, fishSalePrice } from "../src/store-math.ts";

// ---- The proposal, to tune ----
const PROPOSAL = {
  // How rest works (pick one with --rest=outing|stamina):
  //   outing:  rest = days since the last outing, minus REST_DEBT_PER_CAST for each cast past the 2nd in it.
  //   stamina: the spot holds stamina, +1 a day up to STAMINA_CAP, and every cast spends STAMINA_COST (never below
  //            STAMINA_FLOOR). A cast's rest is the stamina it's cast at. With a cost over 1, one cast a day comes out
  //            exactly like today's wait factor (0.5), and the chat can only land about 7 / STAMINA_COST good casts a
  //            week each, however they bunch them: a license only lets you spend saved-up stamina in one outing.
  REST_MODEL: "stamina",
  // By rest: 1, 2, 3, 4+ days (today's WAIT_FACTOR is 0.5 / 0.7 / 0.88 / 1.0).
  WAIT_FACTOR: [0.5, 0.7, 0.88, 1.0],
  // A cast with under 1 day of rest is "exhausted": this factor, and junk at least this often.
  EXHAUSTED_FACTOR: 0.3,
  EXHAUSTED_JUNK: 0.95,
  REST_DEBT_PER_CAST: 0.5,
  STAMINA_CAP: 8,
  STAMINA_COST: 2,
  STAMINA_FLOOR: 0,
  // Poached casts are in protected water nobody fishes: they're cast fully rested and don't spend the spot's stamina.
  POACH_FRESH: true,
  // depth[k] for the k-th cast of an outing, k >= 2 (index 0 is the 2nd cast). The last value repeats.
  DEPTH: [1.0, 1.2, 1.45, 1.75, 2.1],
  // Heat from one poached cast: HEAT_PER_CAST x (1 + HEAT_DEPTH_STEP x poached casts before it today) x the lake's
  // witness multiplier at the time.
  HEAT_PER_CAST: 1,
  HEAT_DEPTH_STEP: 1,
  WITNESSES: { fresh: 0.6, calm: 0.8, busy: 1.0, crowded: 1.3, fished_out: 1.6 },
  HEAT_HALF_LIFE_DAYS: 2,
  // A warden check busts with chance 1 - exp(-BUST_K x heat at the moment it fires).
  BUST_K: 0.0015,
  // Tip-off: one check per poached cast, log-normal delay (median hours, sigma).
  TIPOFF_MEDIAN_H: 4,
  TIPOFF_SIGMA: 1.0,
  // Patrol: while heat >= PATROL_MIN_HEAT, exponential gaps with mean PATROL_MEAN_H x PATROL_MIN_HEAT / heat, never
  // under PATROL_FLOOR_H.
  PATROL_MIN_HEAT: 1,
  PATROL_MEAN_H: 72,
  PATROL_FLOOR_H: 12,
  // Bust (Pay): fine = FINE_MULT x beans from poached fish since the last bust. Suspension: SUSPEND_DAYS[priors].
  // Balances never go negative: whatever the wallet can't cover is "owed", and with GARNISH it comes out of future sales
  // first (the warden takes the money as you sell); without, it's forgiven.
  FINE_MULT: 1,
  GARNISH: true,
  SUSPEND_DAYS: [3, 6, 12, 21],
  PRIORS_HALF_LIFE_DAYS: 45,
};

for (const arg of process.argv.slice(2).filter((a) => a.startsWith("--"))) {
  const [key, value] = arg.slice(2).split("=");
  const name = key === "rest" ? "REST_MODEL" : key.toUpperCase();
  if (!(name in PROPOSAL)) throw new Error(`Unknown option ${arg}`);
  PROPOSAL[name] = value === "true" ? true : value === "false" ? false : Number.isNaN(Number(value)) ? value : Number(value);
}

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

// ---- The sim ----
const normal = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
const waitFactor = (rest) => (rest < 1 ? PROPOSAL.EXHAUSTED_FACTOR : PROPOSAL.WAIT_FACTOR[Math.min(PROPOSAL.WAIT_FACTOR.length, Math.floor(rest)) - 1]);
const depth = (k) => PROPOSAL.DEPTH[Math.min(PROPOSAL.DEPTH.length, k - 1) - 1];
const decay = (heat, hours, halfLifeDays) => heat * 0.5 ** (hours / 24 / halfLifeDays);
// When in the day people cast (ET hour), from the export: the focal angler goes out at one of these.
const castHours = load("catches").map((c) => (new Date(c.caught_at.replace(" ", "T") + "Z").getUTCHours() + 19) % 24);

// strategy: { every, casts, license, careful }. every: days between outings. casts: casts per outing. license: legal
// casts a day. careful: skip poaching while suspended or while heat is above PATROL_MIN_HEAT (lay low).
// wallet: "saver" keeps every bean; "spender" spends down to the chat's median balance after each outing.
function year(strategy, wallet) {
  const secret = String(Math.random());
  const priceWindow = Array.from({ length: STORE_CONFIG.PRICE_WINDOW_DAYS }, normal);
  let lastOuting = -FISHING_CONFIG.FIRST_CAST_WAIT_DAYS;
  let lastOutingCasts = 1;
  let stamina = PROPOSAL.STAMINA_CAP;
  let owed = 0;
  let heat = 0;
  let heatAt = 0; // hour heat was last brought up to date
  let priors = 0;
  let priorsAt = 0;
  let suspendedUntil = -1; // day
  let checks = []; // due hours
  let nextPatrol = Infinity;
  let balance = 0;
  let poachedSinceBust = 0;
  const out = { beans: 0, fish: 0, best: 0, busts: 0, fined: 0, unpaid: 0, suspendedDays: 0, poached: 0 };
  const collect = (amount) => {
    const taken = Math.min(amount, owed);
    owed -= taken;
    out.fined += taken;
    return amount - taken;
  };

  const heatNow = (hour) => {
    heat = decay(heat, hour - heatAt, PROPOSAL.HEAT_HALF_LIFE_DAYS);
    heatAt = hour;
    return heat;
  };
  const schedulePatrol = (hour) => {
    if (heat < PROPOSAL.PATROL_MIN_HEAT) return (nextPatrol = Infinity);
    const meanGap = Math.max(PROPOSAL.PATROL_FLOOR_H, (PROPOSAL.PATROL_MEAN_H * PROPOSAL.PATROL_MIN_HEAT) / heat);
    nextPatrol = hour - meanGap * Math.log(1 - Math.random());
  };
  const runChecksUntil = (hour) => {
    for (;;) {
      const due = Math.min(nextPatrol, ...checks);
      if (due > hour) return;
      const isPatrol = due === nextPatrol;
      if (isPatrol) nextPatrol = Infinity;
      else checks.splice(checks.indexOf(due), 1);
      const day = Math.floor(due / 24);
      if (Math.random() < 1 - Math.exp(-PROPOSAL.BUST_K * heatNow(due))) {
        // Bust, and the angler Pays.
        priors = decay(priors, due - priorsAt, PROPOSAL.PRIORS_HALF_LIFE_DAYS);
        priorsAt = due;
        const fine = Math.round(PROPOSAL.FINE_MULT * poachedSinceBust);
        const paid = Math.min(balance, fine);
        balance -= paid;
        out.fined += paid;
        if (PROPOSAL.GARNISH) owed += fine - paid;
        else out.unpaid += fine - paid;
        const days = PROPOSAL.SUSPEND_DAYS[Math.min(PROPOSAL.SUSPEND_DAYS.length - 1, Math.round(priors))];
        const until = Math.max(suspendedUntil, day + 1 + days);
        out.suspendedDays += until - Math.max(suspendedUntil, day + 1);
        suspendedUntil = until;
        priors += 1;
        out.busts++;
        poachedSinceBust = 0;
        heat = 0;
        checks = [];
        nextPatrol = Infinity;
      } else if (isPatrol) {
        schedulePatrol(due);
      }
    }
  };

  for (let day = 0; day < 365; day++) {
    priceWindow.shift();
    priceWindow.push(normal());
    const perLb = fishPricePerLb(fishPriceIndex(priceWindow));
    const demand = speciesOfTheDay(Math.random()).species;
    const tide = tideMultiplier(tideFor(secret, 1, day));
    const hour = day * 24 + castHours[Math.floor(Math.random() * castHours.length)];
    if (day > 0) stamina = Math.min(PROPOSAL.STAMINA_CAP, stamina + 1);
    runChecksUntil(hour);

    if (day - lastOuting >= strategy.every) {
      const others = castChance.reduce((n, p) => n + (Math.random() < p ? 1 : 0), 0);
      const castsBefore = Math.floor(Math.random() * (others + 1));
      const rest = day - lastOuting - PROPOSAL.REST_DEBT_PER_CAST * Math.max(0, lastOutingCasts - 2);
      const suspended = day < suspendedUntil;
      const legal = suspended ? 1 : strategy.license;
      const layLow = strategy.careful && (suspended || heatNow(hour) >= PROPOSAL.PATROL_MIN_HEAT);
      const casts = layLow ? Math.min(legal, strategy.casts) : strategy.casts;
      const witnesses = PROPOSAL.WITNESSES[lakeTier(castsBefore)];
      let poachedToday = 0;
      for (let k = 1; k <= casts; k++) {
        const fresh = PROPOSAL.POACH_FRESH && k > legal;
        const castRest = fresh ? FISHING_CONFIG.FIRST_CAST_WAIT_DAYS : PROPOSAL.REST_MODEL === "stamina" ? stamina : rest;
        if (PROPOSAL.REST_MODEL === "stamina" && !fresh) stamina = Math.max(PROPOSAL.STAMINA_FLOOR, stamina - PROPOSAL.STAMINA_COST);
        const base = waitFactor(castRest) * tide;
        const quality = Math.max(FISHING_CONFIG.Q_FLOOR, k === 1 ? base * lakeFactor(castsBefore) : base * depth(k));
        const junk = castRest < 1 ? Math.max(PROPOSAL.EXHAUSTED_JUNK, junkChance(quality)) : junkChance(quality);
        const poached = k > legal;
        if (poached) {
          heatNow(hour);
          heat += PROPOSAL.HEAT_PER_CAST * (1 + PROPOSAL.HEAT_DEPTH_STEP * poachedToday) * witnesses;
          poachedToday++;
          out.poached++;
          const delay = PROPOSAL.TIPOFF_MEDIAN_H * Math.exp(PROPOSAL.TIPOFF_SIGMA * normal());
          checks.push(hour + delay);
        }
        if (Math.random() < junk) continue;
        const weight = rollCatch(quality);
        const { species } = speciesForWeight(weight);
        const beans = fishSalePrice(weight, speciesTier(species), perLb, species === demand);
        balance += collect(beans);
        out.beans += beans;
        out.fish++;
        out.best = Math.max(out.best, weight);
        if (poached) poachedSinceBust += beans;
      }
      if (poachedToday > 0 && nextPatrol === Infinity) schedulePatrol(hour);
      if (wallet === "spender") balance = Math.min(balance, spendReserve);
      lastOuting = day;
      lastOutingCasts = casts;
    }
  }
  runChecksUntil(365 * 24);
  out.unpaid += owed;
  return out;
}

const STRATEGIES = [
  ["1 cast every day (today)", { every: 1, casts: 1, license: 1 }],
  ["1 cast every 3 days", { every: 3, casts: 1, license: 1 }],
  ["license 2, every day", { every: 1, casts: 2, license: 2 }],
  ["license 2, every 3 days", { every: 3, casts: 2, license: 2 }],
  ["license 4, every day", { every: 1, casts: 4, license: 4 }],
  ["license 4, every 3 days", { every: 3, casts: 4, license: 4 }],
  ["lic 2, poach to 4, every 2 days, careful", { every: 2, casts: 4, license: 2, careful: true }],
  ["lic 2, poach to 6, every 4 days, careful", { every: 4, casts: 6, license: 2, careful: true }],
  ["lic 2, poach to 6, every 4 days, reckless", { every: 4, casts: 6, license: 2 }],
  ["lic 2, poach to 6, every day, reckless", { every: 1, casts: 6, license: 2 }],
  ["lic 4, poach to 6, every 3 days, careful", { every: 3, casts: 6, license: 4, careful: true }],
];
const RUNS = 1000;

console.log(`Chat from ${dir}: ${castChance.length} anglers over ${windowDays} days, ${realCastsPerDay.toFixed(1)} casts a day (sim: ${castChance.reduce((a, b) => a + b, 0).toFixed(1)}), ${(nonFishShare * 100).toFixed(0)}% junk or bottles, median wallet ${spendReserve}`);
const restLine = PROPOSAL.REST_MODEL === "stamina" ? `stamina (cap ${PROPOSAL.STAMINA_CAP}, cost ${PROPOSAL.STAMINA_COST}/cast)` : `outing (rest debt ${PROPOSAL.REST_DEBT_PER_CAST} day/cast past the 2nd)`;
console.log(`Rest: ${restLine}; wait ${PROPOSAL.WAIT_FACTOR.join(" / ")}, exhausted ${PROPOSAL.EXHAUSTED_FACTOR} with ${PROPOSAL.EXHAUSTED_JUNK * 100}% junk; depth ${PROPOSAL.DEPTH.join(" / ")}; fines ${PROPOSAL.GARNISH ? "garnished from later sales" : "capped at the wallet"}${PROPOSAL.POACH_FRESH ? "; poached water is always fresh" : ""}\n`);
console.log("Strategy (a year, selling everything)       beans/day  10%-90%     fish/day  best lb  busts  fined  unpaid  susp.days");
for (const [label, strategy] of STRATEGIES) {
  for (const wallet of strategy.license < strategy.casts ? ["saver", "spender"] : ["saver"]) {
    const runs = Array.from({ length: RUNS }, () => year(strategy, wallet));
    const net = runs.map((r) => (r.beans - r.fined) / 365);
    const name = strategy.license < strategy.casts ? `${label} (${wallet})` : label;
    console.log(
      `  ${name.padEnd(52)} ${mean(net).toFixed(1).padStart(5)}  ${pct(net, 0.1).toFixed(1).padStart(5)}-${pct(net, 0.9).toFixed(1).padEnd(5)}  ${(mean(runs.map((r) => r.fish)) / 365).toFixed(2).padStart(6)}  ${pct(runs.map((r) => r.best), 0.5).toFixed(0).padStart(6)}  ${mean(runs.map((r) => r.busts)).toFixed(1).padStart(5)}  ${mean(runs.map((r) => r.fined)).toFixed(0).padStart(5)}  ${mean(runs.map((r) => r.unpaid)).toFixed(0).padStart(6)}  ${mean(runs.map((r) => r.suspendedDays)).toFixed(0).padStart(6)}`
    );
  }
}
