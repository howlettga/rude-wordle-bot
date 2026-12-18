// The /fish roll (see fishing.ts and the Fishing DO). Pure functions, no storage, so the odds can be
// checked statistically in isolation (scripts/sim-fishing.mjs).
//
// An angler's casts on one fishing day are an outing: one cast on the basic license, more with a better one (or
// poached; see castLegality). Every cast has a quality q, a plain multiplier on the typical fish, built from:
//   wait  - the outing's rest (WAIT_FACTOR, outingRest): days since the angler's last outing, less a little for a
//           big one. Casting every day is a mild penalty, and anything from 4 days on is full strength. Waiting
//           longer gains nothing more.
//   tide  - the chat's hidden tide today (see tideFor).
//   lake  - an outing's first cast only: how many outings the whole chat has already started today (lakeFactor).
//           The first few are a bonus, and it turns into a penalty around the 5th, so the lake is a shared resource.
//   depth - an outing's later casts only, instead of the lake: a legal one fishes the same spot again, a little worse
//           and mostly junk (LEGAL_DEPTH, LEGAL_JUNK); a poached one goes deeper than the last (DEPTH).
// q = max(Q_FLOOR, wait * tide * lake * depth). The weight is log-normal with median MEDIAN_LB * q and spread
// SIGMA, so q = 0.5 means a half-size typical fish; the species is picked from that final weight. Lower q
// also means more junk (junkChance).
//
// Reference odds per cast, as tuned here (normal tide; "3rd in the lake" is an outing's first cast):
//   daily, 1st in the lake:              q 0.81, 12% junk, median 11 lb,   1 in 10 beats 30 lb
//   4+ days, 3rd in the lake:            q 1.15,  5% junk, median 16 lb,   1 in 10 beats 42 lb
//   4+ days, 8th in the lake:            q 0.65, 17% junk, median  9.1 lb, 1 in 10 beats 24 lb
//   4+ days, 1st, king tide:             q 2.70,  5% junk, median 38 lb,   1 in 100 beats 216 lb
//   4+ days, 2nd cast of outing, legal:  q 0.90, 75% junk, median 13 lb,   1 in 10 beats 33 lb
//   4+ days, 4th cast of outing, poached: q 1.30, 5% junk, median 18 lb,   1 in 10 beats 48 lb
//   4+ days, 6th cast of outing, poached: q 1.60, 5% junk, median 22 lb,   1 in 100 beats 128 lb
// Over a year, the best trophy odds come from casting every 3-5 days; casting daily lands the most fish
// (handy for feeding the pet), just smaller ones. Every fish pays a dock fee however small, so beans follow the number
// of fish: the junk on later legal casts keeps a license to a modest raise (a Fishing license fished daily is about 1.3x
// a daily caster's beans, the Master angler's about 1.55x), and only poaching lands extra fish in earnest.
export const FISHING_CONFIG = {
  // The fishing day (each angler's casts, the lake count, the tide, the store's price) turns over at sunrise where the
  // chat fishes (see fishingDay). Only where the sun doesn't rise that day (polar winter or summer) does it fall
  // back to this Eastern hour.
  DAY_STARTS_HOUR_ET: 5,

  MEDIAN_LB: 14,
  SIGMA: 0.75,
  MIN_LB: 0.3,

  // By the outing's rest (see outingRest): 1, 2, 3, 4+ days. Anything under 1 day counts as 1.
  WAIT_FACTOR: [0.6, 0.75, 0.9, 1.0],
  // A first-ever cast counts as this many days waited: full strength.
  FIRST_CAST_WAIT_DAYS: 7,

  // An outing is an angler's casts on one fishing day. Cast 1 feels the lake; casts 2 and on skip it. A poached cast
  // goes deeper: DEPTH for casts 2, 3, 4, 5, 6 (see depthFactor), the last value repeating, so the deepest water is past
  // the best license.
  DEPTH: [1.0, 1.15, 1.3, 1.45, 1.6],
  // A legal later cast fishes the same spot again, a little worse each time instead of deeper: LEGAL_DEPTH for legal
  // casts 2, 3, 4 (the last repeating), and at least LEGAL_JUNK junk before worms. Every fish pays the dock fee however
  // small (see store-math.ts), so it's the junk that keeps a license from multiplying income: a Fishing license adds
  // about a quarter of a daily caster's beans, and the casts after that less again.
  LEGAL_DEPTH: [0.9, 0.8, 0.7],
  LEGAL_JUNK: [0.75, 0.85, 0.9],
  // Nobody casts more than this in a fishing day, license or not (see castLegality).
  MAX_CASTS_PER_DAY: 4,
  // A big outing tires the spot: every cast past the first REST_DEBT_FREE_CASTS takes this many days off the next
  // outing's rest (see outingRest).
  REST_DEBT_PER_CAST: 0.5,
  REST_DEBT_FREE_CASTS: 2,

  // lake = max(LAKE_FLOOR, LAKE_START - LAKE_STEP * castsAlreadyToday): 1.35, 1.25, 1.15, 1.05, 0.95, ...
  // 0.65 on the 8th cast, LAKE_FLOOR from the 11th.
  LAKE_START: 1.35,
  LAKE_STEP: 0.1,
  LAKE_FLOOR: 0.4,

  // However bad wait, tide, and lake stack up, a cast is never worse than this.
  Q_FLOOR: 0.3,

  // junk = JUNK_BASE + JUNK_SLOPE * (1 - q), between JUNK_BASE and JUNK_MAX: 5% at q >= 1, 30% at worst.
  JUNK_BASE: 0.05,
  JUNK_SLOPE: 0.35,
  JUNK_MAX: 0.3,

  // A catch under this many pounds (or junk) can get a hint about what dragged it down (see hintFor)...
  POOR_CATCH_LB: 6,
  // ...naming the worst factor below this, unless the lake was even worse (its line already says so).
  HINT_BELOW_FACTOR: 0.75,
} as const;

// lake is 1 on casts 2 and on (only an outing's first cast feels the lake); depth is 1 on cast 1. junkFloor is the least
// junk chance the cast has before worms (see junkChance): LEGAL_JUNK on an outing's later legal casts, 0 otherwise.
export interface CastFactors {
  wait: number;
  tide: number;
  lake: number;
  depth: number;
  quality: number;
  junkFloor: number;
}

// What an angler's gear does to a cast (see gear.ts for where the numbers come from). rolls is how many times the
// fish's weight is rolled, keeping the biggest (the rod; see rollCatch). lakeRelief is the share of today's earlier
// casts the lake doesn't count against you (the boat: you fish away from the crowd, but never better than an
// empty lake). junk multiplies the junk chance (worms). NO_GEAR changes nothing.
export interface CastGear {
  rolls: number;
  lakeRelief: number;
  junk: number;
  rareWeight: number; // multiplies every rare species' pick weight (Big Game's perk); 1 changes nothing
}
export const NO_GEAR: CastGear = { rolls: 1, lakeRelief: 0, junk: 1, rareWeight: 1 };

export function waitFactor(daysWaited: number): number {
  const table = FISHING_CONFIG.WAIT_FACTOR;
  const index = Math.min(table.length, Math.max(1, Math.floor(daysWaited))) - 1;
  return table[index]!;
}

// castsToday: casts anyone in the chat made today before this one.
export function lakeFactor(castsToday: number): number {
  const { LAKE_START, LAKE_STEP, LAKE_FLOOR } = FISHING_CONFIG;
  return Math.max(LAKE_FLOOR, LAKE_START - LAKE_STEP * Math.max(0, castsToday));
}

// daysWaited: the outing's rest (see outingRest), whole days or not. castNumber: this cast's number in today's outing,
// 1-based (default 1). poached: the cast is past the license (see castLegality; default false). Cast 1 is wait x tide x
// lake, the boat softening the lake. Casts 2 and on are wait x tide x depth: the lake is 1, so castsToday and the boat
// don't matter, and depth is deeper for a poached cast and a little worse for a legal one (see depthFactor).
export function castFactors(input: {
  daysWaited: number;
  tide: Tide;
  castsToday: number;
  gear?: CastGear;
  castNumber?: number;
  poached?: boolean;
}): CastFactors {
  const gear = input.gear ?? NO_GEAR;
  const castNumber = input.castNumber ?? 1;
  const poached = input.poached ?? false;
  const wait = waitFactor(input.daysWaited);
  const tide = tideMultiplier(input.tide);
  const lake = castNumber >= 2 ? 1 : lakeFactor(input.castsToday * (1 - gear.lakeRelief));
  const depth = depthFactor(castNumber, poached);
  const junkFloor = castNumber >= 2 && !poached ? laterCastValue(FISHING_CONFIG.LEGAL_JUNK, castNumber) : 0;
  return { wait, tide, lake, depth, quality: Math.max(FISHING_CONFIG.Q_FLOOR, wait * tide * lake * depth), junkFloor };
}

// 1 for an outing's first cast. After that, DEPTH for a poached cast and LEGAL_DEPTH for a legal one, by cast number
// (2, 3, ...), each table's last value repeating.
export function depthFactor(castNumber: number, poached: boolean): number {
  if (castNumber < 2) {
    return 1;
  }
  return laterCastValue(poached ? FISHING_CONFIG.DEPTH : FISHING_CONFIG.LEGAL_DEPTH, castNumber);
}

// A per-cast table that starts at an outing's cast 2, its last value repeating.
function laterCastValue(table: readonly number[], castNumber: number): number {
  return table[Math.min(table.length, Math.floor(castNumber) - 1) - 1]!;
}

// The rest a new outing is cast at: whole fishing days since the last outing, less REST_DEBT_PER_CAST for each of its
// casts past REST_DEBT_FREE_CASTS. May be fractional, or even negative after a big outing yesterday; waitFactor counts
// anything under 1 day as 1.
export function outingRest(daysSinceLastOuting: number, lastOutingCasts: number): number {
  const { REST_DEBT_PER_CAST, REST_DEBT_FREE_CASTS } = FISHING_CONFIG;
  return daysSinceLastOuting - REST_DEBT_PER_CAST * Math.max(0, lastOutingCasts - REST_DEBT_FREE_CASTS);
}

// Whether a cast is allowed, and on whose terms. licenseCasts: the license's casts a day. suspended: the license is
// suspended after a bust, which leaves 1 legal cast a day and no poaching (the warden is watching the dock). Past
// MAX_CASTS_PER_DAY it's refused for everyone (the caller replies with the normal "already fished" text); past the legal casts it's poached, or refused with poaching off or while
// suspended.
export type CastLegality = "legal" | "poached" | "refused";

// The casts a day an angler may make legally: their license's, or just 1 while it's suspended.
export function legalCastsToday(licenseCasts: number, suspended: boolean): number {
  return suspended ? 1 : licenseCasts;
}

// How many of an angler's casts earlier in today's outing were poached, for the cast numbered castNumber (1-based): every
// cast past the license is one, so the first poached cast has none before it.
export function poachedCastsBefore(castNumber: number, licenseCasts: number): number {
  return Math.max(0, castNumber - licenseCasts - 1);
}

export function castLegality(castNumber: number, licenseCasts: number, crimeOn: boolean, suspended: boolean): CastLegality {
  if (castNumber > FISHING_CONFIG.MAX_CASTS_PER_DAY) {
    return "refused";
  }
  if (castNumber <= legalCastsToday(licenseCasts, suspended)) {
    return "legal";
  }
  return crimeOn && !suspended ? "poached" : "refused";
}

// cast: the cast's quality, or its factors, whose junkFloor (an outing's later legal casts) can lift the chance past
// JUNK_MAX. junkMultiplier: worms (see CastGear.junk) scale the final chance down.
export function junkChance(cast: number | Pick<CastFactors, "quality" | "junkFloor">, junkMultiplier = 1): number {
  const { JUNK_BASE, JUNK_SLOPE, JUNK_MAX } = FISHING_CONFIG;
  const { quality, junkFloor } = typeof cast === "number" ? { quality: cast, junkFloor: 0 } : cast;
  return junkMultiplier * Math.max(junkFloor, Math.min(JUNK_MAX, Math.max(JUNK_BASE, JUNK_BASE + JUNK_SLOPE * (1 - quality))));
}

// The catch's weight with a rod's extra rolls (CastGear.rolls): rolls the weight that many times and keeps the
// biggest. A fractional count is a chance of one more roll: 1.5 is a second roll half the time. Keeping the best
// of N lifts every catch a lot (the best of 2 is about 1.5x a single roll's typical fish, the best of 3 about
// 1.85x) while lifting trophies only somewhat (a 1-in-100 fish about 1.15x and 1.3x), since the top of the curve
// is already rare.
export function rollCatch(quality: number, rolls = 1, random: () => number = Math.random): number {
  const whole = Math.max(1, Math.floor(rolls));
  const count = whole + (random() < rolls - whole ? 1 : 0);
  let best = 0;
  for (let i = 0; i < count; i++) {
    best = Math.max(best, rollWeight(quality, random));
  }
  return best;
}

// Log-normal around MEDIAN_LB * quality. Rounded to 0.1 lb, never below MIN_LB.
export function rollWeight(quality: number, random: () => number = Math.random): number {
  const { MEDIAN_LB, SIGMA, MIN_LB } = FISHING_CONFIG;
  const u = Math.min(1 - 1e-12, Math.max(1e-12, random()));
  const weight = MEDIAN_LB * quality * Math.exp(SIGMA * inverseNormalCdf(u));
  return Math.max(MIN_LB, Math.round(weight * 10) / 10);
}

// How busy the lake is today, for the catch reply's flavor line. Keyed off lakeFactor rather than the raw
// count, so retuning LAKE_START / LAKE_STEP keeps the words in step with the odds.
export type LakeTier = "fresh" | "calm" | "busy" | "crowded" | "fished_out";
const LAKE_TIERS: { tier: LakeTier; atLeast: number }[] = [
  { tier: "fresh", atLeast: 1.3 }, // nobody's cast yet (at the defaults)
  { tier: "calm", atLeast: 1.1 }, // 1-2 casts before this one
  { tier: "busy", atLeast: 0.8 }, // 3-5
  { tier: "crowded", atLeast: 0.55 }, // 6-8
  { tier: "fished_out", atLeast: -Infinity }, // 9+
];

export function lakeTier(castsToday: number): LakeTier {
  const factor = lakeFactor(castsToday);
  return LAKE_TIERS.find((t) => factor >= t.atLeast)!.tier;
}

// What to blame a poor catch on: the angler's own spot (they cast too recently) or a low tide —
// whichever dragged harder. Nothing when neither was much of a drag, or when the lake was the worst
// factor, since the lake line already covers that.
export type CatchHint = "spot" | "low_tide";

export function hintFor(factors: CastFactors): CatchHint | null {
  const causes: { hint: CatchHint; factor: number }[] = [
    { hint: "spot", factor: factors.wait },
    { hint: "low_tide", factor: factors.tide },
  ];
  const worst = causes.filter((c) => c.factor < FISHING_CONFIG.HINT_BELOW_FACTOR).sort((a, b) => a.factor - b.factor)[0];
  if (!worst || factors.lake < worst.factor) {
    return null;
  }
  return worst.hint;
}

const TRASH: [item: string, emoji: string][] = [
  ["an old boot", "🥾"],
  ["a soggy sock", "🧦"],
  ["a bald tire", "🛞"],
  ["someone's dentures", "🦷"],
  ["a single AirPod", "🎧"],
  ["a shopping cart", "🛒"],
  ["a Bluetooth speaker, still playing Nickelback", "🔊"],
  ["a parking ticket with your name on it", "🎫"],
  ["a Live Laugh Love sign", "🪧"],
  ["a dead vape", "💨"],
  ["an unopened can of Natty Light", "🍺"],
  ["a Blockbuster membership card", "📼"],
  ["a rubber duck", "🦆"],
  ["a clump of seaweed", "🌿"],
  ["a traffic cone", "🚧"],
];

// Junk instead of a fish: no weight, never on the leaderboard or in anyone's bucket, and it still uses
// up the day's cast. cast: the quality, or the cast's factors (pass those: they carry a later legal cast's junkFloor).
export function rollTrash(
  cast: number | Pick<CastFactors, "quality" | "junkFloor">,
  junkMultiplier = 1,
  random: () => number = Math.random
): { item: string; emoji: string } | null {
  if (random() >= junkChance(cast, junkMultiplier)) {
    return null;
  }
  const [item, emoji] = TRASH[Math.floor(random() * TRASH.length)]!;
  return { item, emoji };
}

// Tides: each chat's water has a hidden tide that multiplies everyone's cast quality that day (see
// castFactors — so a king tide the day after your last cast is still only a decent cast). It comes in
// streaks, like real weather, without following any real-world cycle anyone could plan around:
//   1. Every chat/day gets a "swell": a standard normal value derived from a hash of the secret, the chat,
//      and the day. Unpredictable without the secret (TIDE_SECRET), and the same every time it's computed.
//   2. A day's tide is the average of the last TIDE_WINDOW_DAYS swells (scaled back to N(0, 1)), so
//      neighboring days share most of their inputs and drift together.
//   3. That average maps onto fixed tiers at N(0, 1) quantiles, so over time the split is exactly
//      25% low / 50% normal / 20% high / 5% king.
// With a 4-day window, high-or-better stretches last ~2.8 days on average and come around every ~8 days;
// a high day is followed by another 64% of the time. The multipliers average about 1
// (.25 * .6 + .5 * 1 + .2 * 1.4 + .05 * 2 = 1.03), so tides add swing without shifting long-run odds.
// Nothing is stored and nothing is scheduled — a day's tide is just TIDE_WINDOW_DAYS hashes.
export type Tide = "low" | "normal" | "high" | "king";

const TIDE_WINDOW_DAYS = 4;
const TIDE_TIERS: { tide: Tide; below: number; multiplier: number }[] = [
  { tide: "low", below: -0.6745, multiplier: 0.6 }, // N(0, 1) 25th percentile
  { tide: "normal", below: 0.6745, multiplier: 1 }, // 75th
  { tide: "high", below: 1.6449, multiplier: 1.4 }, // 95th
  { tide: "king", below: Infinity, multiplier: 2.0 },
];

// dayNumber: whole days since the Unix epoch, for the fishing day (so the tide turns at sunrise, along with
// the daily cast limit).
export function tideFor(secret: string, chatId: number, dayNumber: number): Tide {
  let sum = 0;
  for (let day = dayNumber - TIDE_WINDOW_DAYS + 1; day <= dayNumber; day++) {
    sum += seededNormal(`${secret}:${chatId}:${day}`);
  }
  const level = sum / Math.sqrt(TIDE_WINDOW_DAYS);
  return TIDE_TIERS.find((tier) => level < tier.below)!.tide;
}

export function tideMultiplier(tide: Tide): number {
  return TIDE_TIERS.find((tier) => tier.tide === tide)!.multiplier;
}

// The 🗺️ Tide chart (bought in the store page; see ITEMS.chart in src/gear.ts): today plus the next DAYS - 1
// fishing days. Tides are deterministic, so the first EXACT_DAYS are simply the real thing, king tides included.
// Past that the chart only forecasts: day 4 is right PREDICTED_ACCURACY[0] of the time, day 5 [1], and so on, and
// otherwise shows a neighbouring tide, one step up or down (low can only miss upward, king only downward). Whether
// it's right, and which way it misses, are hashes of the secret, the chat, the day forecast, and the day it's
// viewed: the same all day, redrawn each morning, so a given day's forecast sharpens as it gets closer.
export const TIDE_CHART = {
  DAYS: 7,
  EXACT_DAYS: 3,
  PREDICTED_ACCURACY: [0.8, 0.7, 0.6, 0.5], // days 4, 5, 6, 7
} as const;

export interface TideForecastDay {
  dayNumber: number;
  tide: Tide;
  exact: boolean;
}

// todayDayNumber is the fishing day (see fishingDay). Without a secret, every day is "normal" and exact, the same
// as what /fish sees.
export function tideForecast(secret: string | undefined, chatId: number, todayDayNumber: number): TideForecastDay[] {
  const order = TIDE_TIERS.map((tier) => tier.tide);
  const days: TideForecastDay[] = [];
  for (let offset = 0; offset < TIDE_CHART.DAYS; offset++) {
    const dayNumber = todayDayNumber + offset;
    if (!secret) {
      days.push({ dayNumber, tide: "normal", exact: true });
      continue;
    }
    const tide = tideFor(secret, chatId, dayNumber);
    const accuracy = TIDE_CHART.PREDICTED_ACCURACY[offset - TIDE_CHART.EXACT_DAYS];
    if (accuracy === undefined) {
      days.push({ dayNumber, tide, exact: true });
      continue;
    }
    // seededNormal is below inverseNormalCdf(p) with probability exactly p.
    const key = `${secret}:chart:${chatId}:${dayNumber}:${todayDayNumber}`;
    if (seededNormal(key) < inverseNormalCdf(accuracy)) {
      days.push({ dayNumber, tide, exact: false });
      continue;
    }
    const index = order.indexOf(tide);
    const step = index === 0 ? 1 : index === order.length - 1 ? -1 : seededNormal(`${key}:way`) < 0 ? -1 : 1;
    days.push({ dayNumber, tide: order[index + step]!, exact: false });
  }
  return days;
}

// How rested an angler's spot is for their next outing right now, by its rest as of now (outingRest with the days since
// their last cast: 0 or less = cast today, or a big outing lately, so the spot is fished out; null = never cast, which
// counts as fully rested like FIRST_CAST_WAIT_DAYS). Whole days since the last cast are valid rest days too. Same steps
// as WAIT_FACTOR: 1, 2, 3, then 4+ days.
export type SpotRest = "fished_out" | "overfished" | "recovering" | "almost" | "rested";
const SPOT_RESTS: SpotRest[] = ["fished_out", "overfished", "recovering", "almost", "rested"];

export function spotRest(restDays: number | null): SpotRest {
  if (restDays === null) {
    return "rested";
  }
  return SPOT_RESTS[Math.min(SPOT_RESTS.length - 1, Math.max(0, Math.floor(restDays)))]!;
}

// Index into the forecast of the best day to start an outing: the highest waitFactor(rest by then) x tideMultiplier,
// using the tide the chart shows, so the ★ never gives away more than the chart itself. restDays is the next outing's
// rest as of now (see spotRest; whole days since the last cast work too). Assumes no casts in between. Today is out if
// the angler has already cast today (castToday; by default, when the rest is under a day, which is exact for whole days).
// Ties go to the earliest day; null if no day qualifies.
export function bestCastDay(
  forecast: TideForecastDay[],
  restDays: number | null,
  castToday: boolean = restDays !== null && restDays < 1
): number | null {
  let best: number | null = null;
  let bestScore = -Infinity;
  forecast.forEach((day, index) => {
    const rested = restDays === null ? FISHING_CONFIG.FIRST_CAST_WAIT_DAYS : restDays + index;
    if (index === 0 && castToday) {
      return;
    }
    const score = waitFactor(rested) * tideMultiplier(day.tide);
    // The margin keeps float noise (0.7 x 2 against 1 x 1.4) from breaking a tie the wrong way.
    if (score > bestScore + 1e-9) {
      best = index;
      bestScore = score;
    }
  });
  return best;
}

// A line from `lines` for the step-th use under `key` (e.g. chat + date + which set). Each key gets its own
// fixed shuffle, and consecutive steps walk through it, so nothing repeats until the whole set has been
// used, and a different key (tomorrow) gets a different order. Deterministic: no state to store.
export function rotatingLine(lines: readonly string[], key: string, step: number): string {
  let seed = cyrb53(key) % 2 ** 32;
  const next = () => {
    // mulberry32
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const order = lines.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const index = ((step % lines.length) + lines.length) % lines.length;
  return lines[order[index]!]!;
}

// cyrb53 (bryc, public domain): a fast, well-mixed 53-bit string hash. Not cryptographic, but with a
// long random secret in the input there's no practical way to predict tides from the ones already seen.
function cyrb53(str: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

// Species are picked by weight, so the name tells you how good the catch was (a marlin is always huge).
// Within a band, weight is each species' relative odds: the commons split most catches, and each band has
// one rare species (about 1 in 10). A species can show up in more than one band: the goldfish's own band
// (under 1 lb) is so seldom caught that it also turns up among 1-5 lb fish, and the legendary megalodon
// (a young one, below 300 lb) can surface from 40 lb up, so a chat sees one every year or two. The sim
// (scripts/sim-fishing.mjs) checks that it stays the rarest of the rare and legendary fish. The catch reply never says which
// is which; the only giveaway is what the store pays (see STORE_CONFIG.TIER_MULTIPLIER). Names are stored
// with every catch and keyed on for prices, so never rename one; add new ones freely.
export type FishTier = "common" | "rare" | "legendary";
type SpeciesEntry = { name: string; emoji: string; tier: FishTier; weight: number };
const common = (name: string, emoji: string): SpeciesEntry => ({ name, emoji, tier: "common", weight: 30 });
const rare = (name: string, emoji: string, weight = 10): SpeciesEntry => ({ name, emoji, tier: "rare", weight });
const megalodon = (weight: number): SpeciesEntry => ({ name: "megalodon", emoji: "🦈", tier: "legendary", weight });

const SPECIES_BANDS: { maxLb: number; species: SpeciesEntry[] }[] = [
  { maxLb: 1, species: [common("minnow", "🐟"), common("sunfish", "🐠"), common("perch", "🐟"), rare("goldfish", "🐠")] },
  {
    maxLb: 5,
    species: [
      common("trout", "🐟"),
      common("bass", "🐟"),
      common("walleye", "🐟"),
      common("flounder", "🐟"),
      rare("blobfish", "🫠"),
      rare("goldfish", "🐠", 3),
    ],
  },
  { maxLb: 15, species: [common("salmon", "🐟"), common("catfish", "🐟"), common("carp", "🐟"), rare("koi", "🎏")] },
  { maxLb: 40, species: [common("pike", "🐟"), common("striped bass", "🐟"), common("mahi-mahi", "🐠"), rare("electric eel", "⚡")] },
  {
    maxLb: 100,
    species: [common("muskie", "🐟"), common("halibut", "🐟"), common("tarpon", "🐡"), rare("alligator gar", "🐊"), megalodon(0.6)],
  },
  {
    maxLb: 300,
    species: [common("tuna", "🐟"), common("swordfish", "🗡️"), common("sturgeon", "🐟"), rare("coelacanth", "🦴", 15), megalodon(3)],
  },
  {
    maxLb: Infinity,
    species: [
      { name: "marlin", emoji: "🐟", tier: "common", weight: 48.5 },
      { name: "great white shark", emoji: "🦈", tier: "common", weight: 48.5 },
      megalodon(20),
    ],
  },
];

// Flounder Day: every December 4 (the fishing day's date, so from sunrise), a tribute to a flounder researcher in the
// chat (see FLOUNDER_HONOREE and FLOUNDER_NOTES). All day the store wants flounder (see Store.demandOn) and flounder bite BITE times as often
// in their band (see speciesForWeight). Nothing in the chat says why.
export const FLOUNDER_DAY = { MONTH_DAY: "12-04", SPECIES: "flounder", EMOJI: "🐟", BITE: 3 } as const;

export function isFlounderDay(dayNumber: number): boolean {
  return new Date(dayNumber * 86_400_000).toISOString().slice(5, 10) === FLOUNDER_DAY.MONTH_DAY;
}

// rareWeight scales the rare entries only, so commons and the megalodon keep their own weights; 1 keeps the odds as they were.
// flounderDay multiplies the flounder's weight by FLOUNDER_DAY.BITE (the other weights stay as they are).
export function speciesForWeight(
  weight: number,
  random: () => number = Math.random,
  rareWeight = 1,
  flounderDay = false
): { species: string; emoji: string } {
  const band = SPECIES_BANDS.find((b) => weight < b.maxLb)!;
  const options = band.species.map((s) =>
    s.tier === "rare" && rareWeight !== 1
      ? { ...s, weight: s.weight * rareWeight }
      : flounderDay && s.name === FLOUNDER_DAY.SPECIES
        ? { ...s, weight: s.weight * FLOUNDER_DAY.BITE }
        : s
  );
  const picked = weightedPick(options, random);
  return { species: picked.name, emoji: picked.emoji };
}

// The species the store can want as its "species of the day" (see STORE_CONFIG.DEMAND_MULTIPLIER): the commons from
// the everyday bands (1 to 100 lb), so a day's demand is something people actually land. Tiny and huge fish never.
export const DEMAND_SPECIES: { species: string; emoji: string }[] = SPECIES_BANDS.filter((band) => band.maxLb > 1 && band.maxLb <= 100)
  .flatMap((band) => band.species.filter((s) => s.tier === "common"))
  .map((s) => ({ species: s.name, emoji: s.emoji }));

// Today's species of the day, from a seeded uniform value for the chat and day (see Store.demandOn).
export function speciesOfTheDay(uniform: number): { species: string; emoji: string } {
  return DEMAND_SPECIES[Math.min(DEMAND_SPECIES.length - 1, Math.floor(uniform * DEMAND_SPECIES.length))]!;
}

// Everything that can be reeled in, once each, for the museum (see collections.ts): every species with the weight range
// it turns up in (the goldfish's spans two bands, the megalodon's three), then every piece of junk, then every harvestable
// garden crop. Built from SPECIES_BANDS and TRASH, so a new species or junk item shows up in the museum's field guide and
// joins its collections on its own. id is what the museum stores: the species name, or the junk item as the catch reply
// says it, or the plant id for produce. Produce is not fished, so it is in CATALOGUE only: the field guide, the record wall
// and the every-species trophies all read SPECIES_CATALOGUE.
export interface CatalogueEntry {
  id: string;
  emoji: string;
  kind: "fish" | "junk" | "produce";
  tier: FishTier | "junk" | "produce";
  minLb: number; // 0 for junk and produce
  maxLb: number; // Infinity for the top band
}

export const SPECIES_CATALOGUE: CatalogueEntry[] = (() => {
  const entries = new Map<string, CatalogueEntry>();
  SPECIES_BANDS.forEach((band, i) => {
    const minLb = i === 0 ? 0 : SPECIES_BANDS[i - 1]!.maxLb;
    for (const s of band.species) {
      const seen = entries.get(s.name);
      if (seen) {
        seen.minLb = Math.min(seen.minLb, minLb);
        seen.maxLb = Math.max(seen.maxLb, band.maxLb);
      } else {
        entries.set(s.name, { id: s.name, emoji: s.emoji, kind: "fish", tier: s.tier, minLb, maxLb: band.maxLb });
      }
    }
  });
  return [...entries.values()];
})();

export const JUNK_CATALOGUE: CatalogueEntry[] = TRASH.map(([item, emoji]) => ({ id: item, emoji, kind: "junk", tier: "junk", minLb: 0, maxLb: 0 }));

// One case per harvestable plant: [plant id, produce emoji], in garden-plants.ts order. Copied rather than imported so this
// file keeps no runtime imports; scripts/test-museum.mjs checks it against PLANTS. Plant ids are stored, so never rename one.
const PRODUCE: [plant: string, emoji: string][] = [
  ["lettuce", "🥬"], ["carrot", "🥕"], ["potato", "🥔"], ["onion", "🧅"], ["garlic", "🧄"], ["herbs", "🌿"], ["tulip", "🌷"],
  ["rose", "🌹"], ["broccoli", "🥦"], ["strawberry", "🍓"], ["peas", "🫛"], ["tomato", "🍅"], ["corn", "🌽"], ["pepper", "🌶️"],
  ["watermelon", "🍉"], ["sunflower", "🌻"], ["pumpkin", "🎃"], ["apple", "🍎"],
];

export const PRODUCE_CATALOGUE: CatalogueEntry[] = PRODUCE.map(([plant, emoji]) => ({ id: plant, emoji, kind: "produce", tier: "produce", minLb: 0, maxLb: 0 }));

export const CATALOGUE: CatalogueEntry[] = [...SPECIES_CATALOGUE, ...JUNK_CATALOGUE, ...PRODUCE_CATALOGUE];

// A species' weight range as the field guide shows it before anyone's caught one: "under 1 lb", "5-15 lb", "300+ lb".
export function weightRangeLabel(entry: CatalogueEntry): string {
  if (entry.minLb === 0) {
    return `under ${entry.maxLb} lb`;
  }
  return entry.maxLb === Infinity ? `${entry.minLb}+ lb` : `${entry.minLb}-${entry.maxLb} lb`;
}

// Unknown names (none today) count as common.
export function speciesTier(species: string): FishTier {
  for (const band of SPECIES_BANDS) {
    const entry = band.species.find((s) => s.name === species);
    if (entry) {
      return entry.tier;
    }
  }
  return "common";
}

function weightedPick<T extends { weight: number }>(options: T[], random: () => number): T {
  const total = options.reduce((sum, option) => sum + option.weight, 0);
  let roll = random() * total;
  for (const option of options) {
    roll -= option.weight;
    if (roll < 0) {
      return option;
    }
  }
  return options[options.length - 1]!;
}

// Where a chat fishes, for its sunrise. Latitude north-positive, longitude east-positive (so the US is negative).
export interface GeoLocation {
  lat: number;
  lon: number;
}

// Raleigh-Durham International Airport (RDU): 35°52'39"N, 78°47'15"W. The default when a chat hasn't set its own
// location (/setlocation) and the FISHING_LOCATION var isn't set.
export const DEFAULT_LOCATION: GeoLocation = { lat: 35.8775, lon: -78.7875 };

// A chat's location when it hasn't set one: the FISHING_LOCATION var ("lat,lon") if it parses, else RDU.
export function defaultLocation(env: { FISHING_LOCATION?: string | undefined }): GeoLocation {
  return parseLocation(env.FISHING_LOCATION) ?? DEFAULT_LOCATION;
}

// A chat's stored location (both columns set), or the default if it hasn't set one. The Fishing and Store DOs each
// keep a copy (see /setlocation) and both resolve it here.
export function storedOrDefaultLocation(
  stored: { lat: number | null; lon: number | null } | undefined,
  env: { FISHING_LOCATION?: string | undefined }
): GeoLocation {
  return stored && stored.lat !== null && stored.lon !== null ? { lat: stored.lat, lon: stored.lon } : defaultLocation(env);
}

// "35.8775,-78.7875" (spaces allowed) to a location, or null if it isn't one.
export function parseLocation(text: string | undefined | null): GeoLocation | null {
  const match = text?.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (!match) {
    return null;
  }
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

// Sunrise on a calendar date at a location, as epoch seconds (UTC), or null if the sun doesn't rise or set that
// day. The NOAA-style sunrise equation (solar mean anomaly, equation of center, ecliptic longitude, declination,
// hour angle for the sun's upper edge at -0.833° to allow for refraction), good to about a minute away from the
// poles. Pure arithmetic, so it's free to call on every cast and works for any day, past or future.
export function sunriseUtc(year: number, month: number, day: number, location: GeoLocation): number | null {
  const rad = Math.PI / 180;
  const jdNoon = Date.UTC(year, month - 1, day, 12) / 86_400_000 + 2440587.5;
  const n = Math.round(jdNoon - 2451545.0 + 0.0008);
  const meanSolarNoon = n - location.lon / 360;
  const anomaly = (357.5291 + 0.98560028 * meanSolarNoon) % 360;
  const center = 1.9148 * Math.sin(anomaly * rad) + 0.02 * Math.sin(2 * anomaly * rad) + 0.0003 * Math.sin(3 * anomaly * rad);
  const eclipticLongitude = (anomaly + center + 180 + 102.9372) % 360;
  const transit = 2451545.0 + meanSolarNoon + 0.0053 * Math.sin(anomaly * rad) - 0.0069 * Math.sin(2 * eclipticLongitude * rad);
  const declination = Math.asin(Math.sin(eclipticLongitude * rad) * Math.sin(23.4397 * rad));
  const cosHourAngle =
    (Math.sin(-0.833 * rad) - Math.sin(location.lat * rad) * Math.sin(declination)) /
    (Math.cos(location.lat * rad) * Math.cos(declination));
  if (cosHourAngle < -1 || cosHourAngle > 1) {
    return null;
  }
  const rise = transit - Math.acos(cosHourAngle) / rad / 360;
  return Math.round((rise - 2440587.5) * 86_400);
}

// The fishing day as "YYYY-MM-DD" (compares correctly as a plain string) and as whole days since the epoch: the
// Eastern calendar date (pass easternParts(now)), except before that date's sunrise at the chat's location it's
// still the day before. So the day turns over at first light: about 6:00am in June and 7:20am in January at RDU,
// later in the west of a time zone and earlier in the east. Where there's no sunrise that day, it turns over at
// DAY_STARTS_HOUR_ET instead. The store's prices and the tide turn over with it.
export function fishingDay(
  eastern: { year: number; month: number; day: number; hour: number },
  nowSec: number,
  location: GeoLocation
): { date: string; dayNumber: number } {
  const sunrise = sunriseUtc(eastern.year, eastern.month, eastern.day, location);
  const beforeDayStarts = sunrise === null ? eastern.hour < FISHING_CONFIG.DAY_STARTS_HOUR_ET : nowSec < sunrise;
  const dayNumber = Date.UTC(eastern.year, eastern.month - 1, eastern.day) / 86_400_000 - (beforeDayStarts ? 1 : 0);
  return { date: new Date(dayNumber * 86_400_000).toISOString().slice(0, 10), dayNumber };
}

// When the next fishing day starts, as epoch seconds after nowSec: the sunrise on today's Eastern date if it's still
// ahead (before sunrise it's still yesterday's fishing day; see fishingDay), otherwise tomorrow's. Where the sun doesn't
// rise that day, that day's DAY_STARTS_HOUR_ET, which dayStartFallback(year, month, day) turns into epoch seconds (this
// module has no runtime imports, so the caller brings the Eastern-time conversion). For the store page's "new day at"
// line, so players can see when their next cast, the new prices, and the new tide arrive.
export function nextFishingDayStart(
  eastern: { year: number; month: number; day: number },
  nowSec: number,
  location: GeoLocation,
  dayStartFallback: (year: number, month: number, day: number) => number
): number {
  for (let offset = 0; offset <= 2; offset++) {
    const date = new Date(Date.UTC(eastern.year, eastern.month - 1, eastern.day + offset));
    const [year, month, day] = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
    const start = sunriseUtc(year, month, day, location) ?? dayStartFallback(year, month, day);
    if (start > nowSec) {
      return start;
    }
  }
  return nowSec + 86_400; // unreachable in practice: some day within the next two always starts later than now
}

// A uniform value in (0, 1) from a secret and a key, for yes/no rolls that must come out the same every time
// they're computed (like whether today is a store sale day).
export function seededUniform(key: string): number {
  return (cyrb53(key) + 0.5) / 2 ** 53;
}

// Normal deviates from a secret, for the tide and the store's prices: hash -> uniform -> N(0, 1).
export function seededNormal(key: string): number {
  return inverseNormalCdf((cyrb53(key) + 0.5) / 2 ** 53);
}

// Acklam's rational approximation of the standard normal inverse CDF (relative error < 1.2e-9), for
// p in (0, 1).
function inverseNormalCdf(p: number): number {
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const low = 0.02425;

  if (p < low) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }
  if (p > 1 - low) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) / (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
}
