# Licenses, poaching, the warden, and the black market: execution plan

The design is `docs/poaching-plan.md`. Its **v1 scope (agreed 11-29)** section is the final word. This brief turns that scope into contracts and work packages. Rat poison (the plan's slice 7) is out: it waits for spoilage's `sick` outcome.

In short: a 📜 license sets how many casts a day are legal. A legal cast after the first in an outing fishes the same spot again, a little worse and mostly junk, so a license is a modest raise. A cast past your license is poached, and goes deeper for bigger fish. It looks like any other cast in the chat, it builds heat, and while you're hot, being seen in the chat can get you arrested. Poached fish go in a hidden 🌙 Stash and sell only at the 🕶️ Black Market's fence. Anyone on the leaderboard can call an anonymous tip in. A bust takes the poached fish, fines you, and suspends your license, and a fine your wallet can't cover comes out of your next sales.

This is the brief for each implementation worker. Read **Context**, **Game rules**, **Rules for every worker**, and **Contracts** in full, then do only your own work package. Every package in slice N can assume slices 1 to N−1 are merged and match this brief.

## Context

- **Repo:** a grammY Telegram bot on one Cloudflare Worker, with per-chat SQLite Durable Objects. Background: `docs/store-mini-app-plan.md` (the page and API), `docs/museum-plan.md` (trophies), and `docs/poaching-plan.md` (this feature's design).
- **Casting:** `Fishing.cast` in `src/durable-objects/fishing.ts` allows one cast per fishing day (`anglers.last_cast_date`), counts the chat's casts in `lake_days`, and rolls the catch with `castFactors` / `rollTrash` / `rollCatch` / `speciesForWeight` from `src/fishing-math.ts`. `FishingCastResult` is `ALREADY_FISHED`, `trash`, `bottle` or `fish`, each carrying a `CastReport` (`highTide`, `lake`, `hint`, `date`, `castsToday`, `tide`, `daysWaited`). Fishing DO migrations go up to **version 5**.
- **The `/fish` reply:** `FishingComposer.handleFish` in `src/fishing.ts`. It gets gear from the Store DO (`getGear`, then `castGear` from `src/gear.ts`), casts, uses a worm, reports a `cast` `MuseumEvent`, and replies with the catch, rank or record line, exactly one flavor line (`LAKE_LINES`, `HINT_LINES`, `HIGH_TIDE_LINES`, `JUNK_LINES` from `src/fishing-lines.ts`, picked with `rotatingLine`), the pet's begging line, trophy lines, and a `💰 Sell for 🫘N` button (`fishingSellButton` in `src/store.ts`, callback `store:sell:fish:<catchId>`).
- **The bucket:** every catch is a row in `catches` with `owner_id` and `status` (`held` / `eaten` / `sold` / `donated`). `takeFish(userId, size, usedFor, use)`, `takeFishById(userId, id, usedFor, use)`, `returnFish(id)` and `bucket(userId)` in the Fishing DO. `leaderboardRows()` (private) is each angler's best catch on the current leaderboard (window and `/resetfishing`). `speciesRecords()` is the museum's record wall, `awardSummary()` and `firstCatches()` feed the museum backfill, and `biggestCatchBetween()` picks the monthly champion. `anglerStatus(userId)` gives the page's tide chart `daysSinceLastCast`, `castsToday`, `dayNumber`, `nextDayAt`.
- **Money:** the Store DO (`src/durable-objects/store.ts`) has `wallets`, a `ledger` (`reason` is `sale` / `buy` / `refund`, unique on `(source, item_id) WHERE reason = 'sale'`), and `gear` (rod, boat, worms, `chart_until`). `pricer(chatId)` prices fish with `fishSalePrice` (`src/store-math.ts`). `quoteFish` / `quoteFishes` / `sellFish` / `sellJunk` are the sale paths. `purchase()` buys gear for `tapGear` / `buyGear`. `charge()` / `debit()` / `refund()` handle non-gear purchases. `card()` shows only `sale/fish`, `buy` of `rod`/`boat`, and unrefunded `bottle`/`fund`. Store DO migrations go up to **version 6**.
- **Gear:** `GEAR_LINES` (`rod`, `boat`), `WORMS`, `TIDE_CHART_ITEM`, `AnglerGear`, `STARTER_GEAR`, `castGear` in `src/gear.ts` (pure).
- **Sale callers:** the `/fish` reply's Sell (`StoreComposer.sellCaught`), the card's random sell (`StoreComposer.sellFromCard`), the page (`POST /app/api/sell` in `src/webapp/api.ts`), junk (`POST /app/api/junk`). Museum donations (`POST /app/api/donate`) and pet feeding (`PetComposer.handleButton` in `src/pet.ts`, `takeFish(..., "pet:<id>")`, then `interact` with `foodForFish`) also take fish.
- **The page:** `public/app/app.js` (plain JS, no build). `PLACES` lists the places (`store`, `museum`), each with `code`, `available(state)` and `render`. `normalize()` copies the state defensively. `renderDawn()` draws the "🌅 Sunrise" line from `state.day`. Mock mode is `/app/?mock=1` with `mockState()` / `mockApi()`. `public/app/index.html` has one `<div class="place" id="place-<id>">` per place. Links open on a place through `AppPlace` / `PLACE_CODES` in `src/webapp/store-link.ts` (`museum` is `m`).
- **The museum:** `src/awards.ts` (pure: `MuseumEvent`, `statUpdates`, `AwardDef`, `awardsFor`, `TITLES`, `AWARDS_VERSION = 1`), `src/museum-catalogue.ts` (`AWARDS`, `describeAward`), the Museum DO (`src/durable-objects/museum.ts`: `record`, `state`, `trophies`, `setFlair`, `flairFor`, private `trophyCase`, `titles`, `evaluate`), and `src/museum-events.ts` (`recordMuseumEvent` returns `{ earned, lines, posts }`). Museum DO migrations are at **version 1**.
- **The awake window:** `isWithinAwakeWindow` and `awakeHoursBetween` (private, 10am to 10pm ET) in `src/stock-market.ts`, built on `easternParts` / `easternToUtc` from `src/eastern-time.ts` (which has no imports).
- **Every message:** `StockMarketComposer.trackActivity` (`on("message")`, always `next()`) and `trackReaction` (`on("message_reaction")`, doesn't call `next()`). `src/bot.ts` registers `conversations()`, then `FeatureControlComposer`, then the gated composers (`gate(key, composer, staleButtons)`), then `registerMentionForwarding` (a bot-level `on("message:text")` that always calls `next()`).
- **Switches:** `FEATURES` in `src/features.ts`. Gated in `bot.ts` with `gate()`.
- **The DOs never call each other's internals.** `src/museum-events.ts` is the model for Worker glue that connects them.
- **Node scripts** load `.ts` files directly (Node 24 strips types): `scripts/sim-fishing.mjs`, `scripts/test-museum.mjs`, `scripts/test-webapp.mjs`, and the prototype `scripts/sim-poaching.mjs` (needs the gitignored export in `scripts/data/fishing-export/`). A module they load can't have runtime imports, because `./x.js` doesn't resolve to `x.ts` under Node. `import type` is fine.

## Game rules

Every number is a named constant in the module that owns it. "(guess)" means a starting guess for tuning, not an agreed number.

### Licenses and outings (`src/fishing-math.ts`, `src/gear.ts`)

| Rule | Constant | Value |
|---|---|---|
| Wait factor, by rest days 1, 2, 3, 4+ | `FISHING_CONFIG.WAIT_FACTOR` | `[0.6, 0.75, 0.9, 1.0]` (was 0.5 / 0.7 / 0.88 / 1.0) |
| Depth ramp for **poached** casts 2 to 6 of an outing | `FISHING_CONFIG.DEPTH` | `[1.0, 1.15, 1.3, 1.45, 1.6]`, the last value repeats (tuned 11-29; was 1.0 / 1.2 / 1.45 / 1.75 / 2.1) |
| Legal casts 2, 3, 4+ of an outing: a little worse than the first, not deeper | `FISHING_CONFIG.LEGAL_DEPTH` | `[0.9, 0.8, 0.7]`, the last value repeats |
| Legal casts 2, 3, 4+: the least junk chance, before worms | `FISHING_CONFIG.LEGAL_JUNK` | `[0.75, 0.85, 0.9]`, the last value repeats. Every fish pays the dock fee however small, so the junk is what keeps a license from multiplying income: daily, a Fishing license is about 1.3× a daily caster's beans and the Master angler's about 1.55× |
| Most casts anyone can make in a fishing day | `FISHING_CONFIG.MAX_CASTS_PER_DAY` | `6` (guess). The 7th `/fish` refuses for everyone, legal or not |
| Rest debt per cast past the 2nd | `FISHING_CONFIG.REST_DEBT_PER_CAST` / `REST_DEBT_FREE_CASTS` | `0.5` days / `2` |
| A cast's quality | | Cast 1: `rest × tide × lake` (the boat softens the lake). Cast k ≥ 2: `rest × tide × depth`, no lake, where depth is `DEPTH` by cast number for a poached cast and `LEGAL_DEPTH` for a legal one. Floor `Q_FLOOR`. A legal cast k ≥ 2 has at least `LEGAL_JUNK` junk |
| Rest of an outing | | `days since last outing − 0.5 × max(0, casts in that outing − 2)`. A first-ever cast is `FIRST_CAST_WAIT_DAYS` |
| The shared lake | | Only an outing's first cast counts in `lake_days` or feels the lake |
| License tiers | `GEAR_LINES.license` | 📜 Basic license, free, 1 cast · Fishing license 🫘250, 2 casts · Angler's license 🫘1,000, 3 casts · Master angler's license 🫘3,000, 4 casts (prices are guesses on the rod and boat curve). Bought one tier at a time, kept forever, sale days apply |
| Suspended | | 1 legal cast a day, whatever the tier, and **no poaching**: past it `/fish` refuses with "You already fished today", as with poaching off (changed 11-29: with fines capped, the suspension is what deters a habit) |
| With `poaching` off | | Licenses still work. Past your legal casts `/fish` refuses with today's "You already fished today" |

### Heat and the warden (`src/warden-math.ts`)

| Rule | Constant | Value |
|---|---|---|
| Heat from one poached cast | `OFFENSES.poaching.heat` | `HEAT_PER_CAST × (1 + HEAT_DEPTH_STEP × poached casts earlier today) × WITNESSES[lake tier]`, with `0.75` and `0.3`. Four poaches in one outing: 4.35 at a busy lake (calm 3.5 to fished out 7.0), wanted, never most wanted |
| Witness multiplier by lake tier | `WARDEN.WITNESSES` | fresh 0.6, calm 0.8, busy 1.0, crowded 1.3, fished out 1.6 |
| Heat decay | `WARDEN.HEAT_HALF_LIFE_DAYS` | `3`, continuous |
| Wanted tiers (never shown) | `WARDEN.TIERS` | clean < 1 ≤ person of interest < 3 ≤ wanted < 8 ≤ most wanted |
| First offense ever | | Free: no heat, no hot window. It unlocks the black market |
| Hot window | `WARDEN.HOT_AWAKE_HOURS` | `8` awake hours after a poached cast. A second poached cast restarts it |
| Awake window | `AWAKE_WINDOW` in `src/awake-hours.ts` | 10am to 10pm ET, every day |
| Grace after a poached cast | `WARDEN.GRACE_SECONDS` | `300`: chat triggers don't roll |
| Burst | `WARDEN.BURST_SECONDS` | `45`: after a chat roll, that person's chat triggers don't roll again |
| A roll | `rollChance` | `1 − exp(−K_MSG × heat × multiplier)` |
| `K_MSG` | `WARDEN.K_MSG` | `0.024`. At heat 2 / 4.35 / 11 (person of interest, one-outing wanted, most wanted) that's about 5% / 10% / 23% a message, and 10 messages at heat 4.35 is about 65% |
| Trigger multipliers | `WARDEN_TRIGGERS` | message 1, reaction 0.5, loose lips 3, at the lake 2, fence 2, tip 2, patrol 6 |
| The fence trigger | `sellFish` at the fence | Rolls **once per visit**, and a visit is one fish: every fish fenced while hot is its own roll |
| Modifiers | `WARDEN_MODIFIERS` | each correct active tip ×2, tips capped at ×4; on the run ×4. All modifiers together capped at `MODIFIER_CAP` 8 (guess) |
| Patrol | `WARDEN.PATROL_MEAN_AWAKE_HOURS` | **Never during your own hot window.** An offense cancels any scheduled patrol. When a window ends (after the trail-lost drop), if you're still wanted or higher, one patrol is scheduled **from the window's end**: an exponential gap of awake hours, mean 12 at wanted and 3 at most wanted, at least `PATROL_MIN_GAP_AWAKE_HOURS` 1. It rolls the patrol trigger, and a miss schedules the next by the heat then. One 4-poach outing ends its window below wanted (busy lake: about 2.8), so a patrol is the price of a habit: four poaches every 4 days ends its windows at about 3.9 |
| Losing the trail | `WARDEN.TRAIL_LOST_FACTOR` | The hot window ends with no arrest: heat × `0.7` on top of decay |
| Arrest | `WARDEN.ARREST_WINDOW_SECONDS` | `3600` to tap Pay or Run. Then it's Pay |
| Run | `WARDEN.RUN_ODDS` | `0.25` (guess). Success: no penalty, heat unchanged, on the run for `ON_THE_RUN_AWAKE_HOURS` 2. Failure: Pay. No Run button while on the run |
| Pay | `OFFENSES.poaching.penalty` | Seize every poached fish still held; fine; suspend; heat to `BUST_HEAT` 0.5 (guess); end the hot window; cancel the patrol |
| Fine | `penalty.fine(priors)` | `{ kind: "fenced", multiple: 1 + 0.5p, floor: 10 + 10p }` with p = round(priors), at most `PRIORS_CAP`: that many times the beans fenced since your last bust, at least the floor |
| Priors cap | `WARDEN.PRIORS_CAP` | `3`: priors count at most 3 toward the fine and the suspension |
| Suspension | `WARDEN.SUSPEND_DAYS` | `[5, 10, 20, 30]` by p, the rest of today plus that many fishing days. No poaching meanwhile |
| Priors | `WARDEN.PRIORS_HALF_LIFE_DAYS` | `45` |
| Unpaid fine | `WARDEN.FINE_CAP`, `WARDEN.DEBT_CAP`, `chargeFine` | No single fine is more than `FINE_CAP` 🫘200. Whatever the wallet can't cover becomes a debt, taken from your next sales, but total debt never goes past `DEBT_CAP` 🫘200 (about a week of a daily caster's beans). Anything past it is forgiven. Balances never go below 0 |

### The black market and the tip line (`src/warden-math.ts`, `src/gear.ts`)

| Rule | Constant | Value |
|---|---|---|
| Fence price | `fencePrice` | General Store price × heat factor × demand factor, rounded, at least 🫘1 |
| Heat factor | `WARDEN.FENCE.HEAT_MIN` / `HEAT_MAX` | `1.1 + 0.4 × min(1, heat / 8)` (8: most wanted's floor) |
| Demand factor | `WARDEN.FENCE.DEMAND_STEP` / `DEMAND_FLOOR` | `max(0.7, 1 − 0.1 × poached fish fenced in the chat this fishing day)` (floor is a guess). Resets at sunrise. Each fish sold steps it down, so the next visit is priced at the demand after the ones before it (`fencePrice`) |
| "The fence is eager" line | `WARDEN.FENCE.EAGER_AT` | heat factor ≥ `1.3` (guess) |
| Fake mustache | `MUSTACHE_ITEM` | 🥸 🫘15, your next `5` chat triggers while watched don't roll. Buying never rolls. Never on sale. Stacks |
| Tips | `WARDEN.TIP` | 1 a fishing day, free. Only people on the current leaderboard, about each other, not yourself |
| A correct tip | `OFFENSES.poaching.tipCorrect` | The target is watched (hot or on the run) right now. One roll at once (tip trigger), then ×2 on their rolls until the tip expires |
| Tip expiry | `WARDEN.TIP.EXPIRY_AWAKE_HOURS` | `8` awake hours |
| Bounty | `WARDEN.TIP.BOUNTY_SHARE` | `0.25` of the assessed fine, split among the correct active tipsters, rounded down, at least 🫘1 each |
| False report | `WARDEN.TIP.FALSE_REPORT_FINE` | 🫘10, charged at expiry, through `collectFine` |
| Cast-again nudge | `WARDEN.NUDGE` | `CHANCE` 0.2 on a day's first cast, at most once in `MIN_DAYS` 7, only to people with no offense |

### What's shown

| Who | What |
|---|---|
| The chat | A poached cast's reply is exactly like a legal one: catch, rank and record lines, Sell button. The `/fishing` leaderboard includes poached fish. Arrests and their outcomes are public. The first-arrest honor is posted. Nothing else lawless is ever in a public reply or post |
| The museum (everyone) | *(11-30: records are records, so poached fish count everywhere; the Black Book became the 🚨 Crime blotter, anonymous totals; see the plan's 11-30 note.)* The the 🗄️ Evidence room (seized fish, with names) are public |
| You, privately | Your license tier and "1 of 1 used today", the hot line, notices (intro, trail lost, bounty, false report), your debt, the Black Market place if unlocked, lawless trophies if unlocked |
| Nobody | Heat, tiers, odds, who tipped, whether a tip was right |

## Rules for every worker

- Touch **only the files your package owns**. If you need a change elsewhere, stop and report it.
- Don't commit, push, deploy, set secrets or webhooks, or touch `.dev.vars`, `README.md`, `RELEASE_NOTES.md`, or `TODO.txt`.
- The owner edits files mid-session. **Never rebuild a file from `git HEAD`, never `git checkout` or `git restore` a file, and never revert a change you didn't make.** Edit in place. If a file differs from what this brief describes, keep what's there and report it.
- Don't run prettier. Match the surrounding style and comment voice, about 130-character lines.
- TypeScript is strict (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`). Relative imports end in `.js`.
- Modules Node loads directly keep **no runtime imports** (`import type` is fine): `src/fishing-math.ts`, `src/gear.ts`, `src/store-math.ts`, `src/fishing-lines.ts`, `src/pet-config.ts`, `src/bottles.ts`, `src/awards.ts`, `src/collections.ts`, `src/eastern-time.ts`, `src/webapp/store-link.ts`, `src/webapp/init-data.ts`, and the new `src/warden-math.ts`, `src/warden-lines.ts`, `src/awake-hours.ts`.
- No `await` between a Durable Object's read and the write that depends on it. A DO method that decides something (a roll, an arrest, a seizure) does it all synchronously, then returns.
- Randomness is injected: pure functions take `random: () => number` (default `Math.random`, like `rollCatch`). DO methods pass `Math.random`. Tests pass a seeded one.
- Every DO migration is a new `if (version < N)` block with the exact version number below. Never edit an old block.
- Ids that get stored (trigger keys, offense ids, award ids, stat keys, ledger reasons, timer kinds) are never renamed.
- Every caller passes the `FishFilter` and the `SaleVenue` explicitly. No defaults.
- Before reporting, run all of these and fix anything you caused:
  - `npx tsc --noEmit -p .`
  - `npm run test:webapp`
  - `npm run test:museum`
  - `npm run -s sim:fishing`
  - `npm run test:poaching` (from the moment slice 1 adds it)
  - `node --check public/app/app.js`
- Finish with a short report: files changed, check results, and any deviation from a contract with the reason.

## Contracts

### `src/awake-hours.ts` (new, pure, slice 1)

The stock market's awake window, moved here so the warden can count in it too. Times are **epoch seconds**. It has no runtime imports, so it takes the Eastern clock as an argument.

```ts
export const AWAKE_WINDOW = { START_HOUR_ET: 10, END_HOUR_ET: 22 } as const;

// What the window needs from Eastern time: EASTERN_CLOCK in eastern-time.ts.
export interface EasternClock {
  parts(date: Date): { year: number; month: number; day: number; hour: number };
  toUtc(year: number, month: number, day: number, hour: number): Date;
}

export interface AwakeWindow {
  isAwake(sec: number): boolean;                          // inside 10am-10pm ET
  hoursBetween(startSec: number, endSec: number): number; // awake hours in [start, end), 0 if end <= start
  deadline(startSec: number, awakeHours: number): number; // the first moment awakeHours of awake time have passed after startSec
}

export function awakeWindow(clock: EasternClock): AwakeWindow;
```

- `hoursBetween` is today's `awakeMillisBetween` logic, unchanged, in seconds.
- `deadline` walks forward one Eastern day at a time. A start outside the window counts from the next window's start. `deadline(9pm, 8)` is 5pm the next day. `deadline(2am, 8)` is 6pm the same day. It is exact across DST changes.
- `src/eastern-time.ts` adds `export const EASTERN_CLOCK = { parts: easternParts, toUtc: easternToUtc };` (no import needed: it's checked structurally where it's used).
- `src/stock-market.ts` deletes `AWAKE_WINDOW_START_HOUR_ET`, `AWAKE_WINDOW_END_HOUR_ET`, `isWithinAwakeWindow`, `awakeMillisBetween`, `awakeHoursBetween`, and uses `const AWAKE = awakeWindow(EASTERN_CLOCK);` with `AWAKE.isAwake(nowSec())` and `AWAKE.hoursBetween(threadLast.lastEpochSec, threadLast.nowEpochSec)`. The behavior stays exactly the same.

### `src/warden-math.ts` (new, pure, slice 1)

One engine for every offense. Nothing in it branches on poaching. It imports only types (`LakeTier` from `fishing-math.ts`, `AwakeWindow` from `awake-hours.ts`).

```ts
export const WARDEN: WardenConfig = {
  K_MSG: 0.024,
  HEAT_PER_CAST: 0.75,
  HEAT_DEPTH_STEP: 0.3,
  WITNESSES: { fresh: 0.6, calm: 0.8, busy: 1.0, crowded: 1.3, fished_out: 1.6 }, // Record<LakeTier, number>
  HEAT_HALF_LIFE_DAYS: 3,
  TIERS: [
    { tier: "clean", atLeast: 0 },
    { tier: "person_of_interest", atLeast: 1 },
    { tier: "wanted", atLeast: 3 },
    { tier: "most_wanted", atLeast: 8 },
  ],
  HOT_AWAKE_HOURS: 8,
  GRACE_SECONDS: 300,
  BURST_SECONDS: 45,
  TRAIL_LOST_FACTOR: 0.7,
  BUST_HEAT: 0.5,
  ARREST_WINDOW_SECONDS: 3600,
  RUN_ODDS: 0.25,
  ON_THE_RUN_AWAKE_HOURS: 2,
  PATROL_MEAN_AWAKE_HOURS: { wanted: 12, most_wanted: 3 },
  PATROL_MIN_GAP_AWAKE_HOURS: 1,
  MODIFIER_CAP: 8,
  PRIORS_HALF_LIFE_DAYS: 45,
  PRIORS_CAP: 3,                 // priors count at most this toward the fine and the suspension
  SUSPEND_DAYS: [5, 10, 20, 30],
  FINE_MULTIPLE: 1, FINE_MULTIPLE_PER_PRIOR: 0.5, FINE_FLOOR: 10, FINE_FLOOR_PER_PRIOR: 10,
  FINE_CAP: 200,                 // no single fine is more than this (see chargeFine)
  DEBT_CAP: 200,                 // total debt never goes past this (see chargeFine)
  FENCE: { HEAT_MIN: 1.1, HEAT_MAX: 1.5, DEMAND_STEP: 0.1, DEMAND_FLOOR: 0.7, EAGER_AT: 1.3 },
  TIP: { PER_DAY: 1, EXPIRY_AWAKE_HOURS: 8, FALSE_REPORT_FINE: 10, BOUNTY_SHARE: 0.25 },
  NUDGE: { CHANCE: 0.2, MIN_DAYS: 7 },
  LOOSE_LIPS_QUOTE_MAX: 60, // characters of the giveaway the arrest quotes back
};
// Not `as const`: the sim patches these at runtime with --KEY=value. Type it with an explicit interface if needed.

export type HeatTier = "clean" | "person_of_interest" | "wanted" | "most_wanted";

// ---- Triggers: data, one row each. The key picks the multiplier, the arrest line set, and the museum event's trigger. ----
export type WardenTriggerKey = "message" | "reaction" | "loose_lips" | "at_the_lake" | "fence" | "tip" | "patrol";
export interface WardenTrigger {
  multiplier: number;
  chat: boolean;            // a chat message or reaction: grace, burst, and the mustache apply, and it counts as a message while hot
  post: "reply" | "fresh";  // the arrest replies to what gave you away, or is a fresh post in the main thread
}
export const WARDEN_TRIGGERS: Record<WardenTriggerKey, WardenTrigger> = {
  message: { multiplier: 1, chat: true, post: "reply" },
  reaction: { multiplier: 0.5, chat: true, post: "reply" }, // replies to the message reacted to
  loose_lips: { multiplier: 3, chat: true, post: "reply" },
  at_the_lake: { multiplier: 2, chat: true, post: "reply" },
  fence: { multiplier: 2, chat: false, post: "fresh" },
  tip: { multiplier: 2, chat: false, post: "fresh" },
  patrol: { multiplier: 6, chat: false, post: "fresh" },
};
export const WARDEN_MODIFIERS = {
  tipped: { multiplier: 2, cap: 4 },  // per correct active tip on you
  on_the_run: { multiplier: 4 },
} as const;
// The arrest's line set: the trigger, or on_the_run when caught while on the run.
export type ArrestLineKey = WardenTriggerKey | "on_the_run";

// ---- Offenses: the registry. v1 has one. A later crime is a new row here, not new machinery. ----
export type OffenseId = "poaching";
export type FineBase = { kind: "fixed"; amount: number } | { kind: "fenced"; multiple: number; floor: number };
export interface OffenseContext { priorToday: number; lake: LakeTier } // priorToday: this person's offenses of this kind earlier this fishing day
export interface OffenseDef {
  id: OffenseId;
  heat: (ctx: OffenseContext) => number;
  penalty: {
    seize: "poached_fish" | "none";
    fine: (priors: number) => FineBase;     // priors: decayed priors before this bust
    suspendDays: (priors: number) => number;
  };
  tipCorrect: "watched";                    // what makes a tip about it correct: the target is hot or on the run right now
}
export const OFFENSES: Record<OffenseId, OffenseDef>;

// ---- Heat ----
export function heatTier(heat: number): HeatTier;
export function decayHeat(heat: number, elapsedSec: number): number;            // half-life HEAT_HALF_LIFE_DAYS
export function decayPriors(priors: number, elapsedSec: number): number;        // half-life PRIORS_HALF_LIFE_DAYS
export function isFreeOffense(offensesCommitted: number): boolean;              // true for the first offense ever (0 before it)
export function trailLostHeat(heat: number): number;                            // heat × TRAIL_LOST_FACTOR

// ---- Rolls ----
export function rollMultiplier(trigger: WardenTriggerKey, mods: { correctTips: number; onTheRun: boolean }): number;
//   = WARDEN_TRIGGERS[trigger].multiplier × min(MODIFIER_CAP, min(tipped.cap, tipped.multiplier ** correctTips) × (onTheRun ? 4 : 1))
//   with tipped factor 1 when correctTips is 0
export function rollChance(heat: number, multiplier: number): number;            // 1 − exp(−K_MSG × heat × multiplier)
export function mayRoll(input: { trigger: WardenTriggerKey; now: number; graceUntil: number | null; lastRollAt: number | null }): boolean;
//   non-chat triggers always may; chat triggers not before graceUntil, and not within BURST_SECONDS of lastRollAt

// ---- Times (the awake window is injected) ----
export function hotUntil(now: number, awake: AwakeWindow): number;               // awake.deadline(now, HOT_AWAKE_HOURS)
export function onTheRunUntil(now: number, awake: AwakeWindow): number;
export function tipExpiresAt(now: number, awake: AwakeWindow): number;
export function patrolAt(now: number, heat: number, awake: AwakeWindow, random?: () => number): number | null;
//   null below wanted; else awake.deadline(now, max(MIN_GAP, −mean × ln(1 − random())))
//   now is a hot window's end (heat: after trailLostHeat) or a patrol that missed, never inside a window. An offense
//   cancels the scheduled patrol; the window's end schedules the next.

// ---- Penalties ----
export function suspensionDays(priors: number): number;                          // SUSPEND_DAYS[min(len − 1, p)], p = min(PRIORS_CAP, round(priors))
// The one way every fine is charged (collectFine and the sim). fenced: beans fenced since the last bust (only "fenced"
// bases use it); balance, debt: before the fine. amount = fixed, or max(floor, round(multiple × fenced)). paid = min(balance,
// amount). owed = min(amount − paid, max(0, DEBT_CAP − debt)). forgiven = the rest. A debt already over the cap stays.
export interface FineCharge { amount: number; paid: number; owed: number; forgiven: number; debt: number } // debt: after
export function chargeFine(input: { base: FineBase; fenced: number; balance: number; debt: number }): FineCharge;

// ---- The fence ----
export function fenceHeatFactor(heat: number): number;
export function fenceDemandFactor(fencedToday: number): number;
export function fencePrice(storePrice: number, heat: number, fencedToday: number): number;
export function fenceEager(heat: number): boolean;
// A visit to the fence is one fish: one sale call, one fencePrice, one roll of the fence trigger.

// ---- Tips ----
export function bountyShare(fine: number, tipsters: number): number;            // 0 when fine is 0 or nobody tipped

// ---- The nudge ----
export function shouldNudge(
  input: { firstCastToday: boolean; offensesCommitted: number; lastNudgeDay: number | null; dayNumber: number },
  random?: () => number
): boolean;

// ---- The chat hook (the keyword list lives here, next to the triggers) ----
export const FISHING_COMMANDS: readonly string[]; // "fish", "fishing", "store", "museum", "trophies", "bottles"
export const LOOSE_LIPS_WORDS: readonly string[]; // fish, fishing, fished, caught, catch, lb, lbs, lake, warden, poach, poached, poaching, license, bait, hook
export const LOOSE_LIPS_EMOJI: readonly string[]; // 🎣 🐟 🐠 🐡 🦈 🎏
export function looseLipsPattern(speciesNames: readonly string[]): RegExp; // whole words, case-insensitive, plus the emoji
export interface ActivityInput { text: string | null; command: string | null; isReaction: boolean } // command: lowercased, no "/" or "@bot"
export function classifyActivity(input: ActivityInput, looseLips: RegExp): "message" | "reaction" | "loose_lips" | "at_the_lake";
//   reaction → "reaction"; command in FISHING_COMMANDS → "at_the_lake"; text matches looseLips → "loose_lips"; else "message"
```

### `src/warden-lines.ts` (new, pure, slice 1)

In the shape of `fishing-lines.ts`: plain sets, picked by the caller with `rotatingLine`. Placeholders are `{name}`, `{quote}`, `{amount}`, `{fish}`, `{days}`, `{pet}`. Every pop-up line fits in 200 characters after filling. Types come from `warden-math.ts` with `import type`.

```ts
export function fillLine(template: string, vars: Record<string, string>): string;

export const ARREST_LINES: Record<OffenseId, Record<ArrestLineKey, readonly string[]>>;
//   e.g. message: "🚔 Speaking of fish, {name}. The game warden would like a word."
//        reaction: "Nice 😂, {name}. The warden saw that."      loose_lips quotes the giveaway: "\"{quote}\" Is that so, {name}?"
//        patrol: "🚔 The game warden knocked on {name}'s door."    tip: "🚔 Acting on an anonymous tip, the game warden picked up {name}."
//        fence: "🚔 The game warden was waiting outside the fence's back door. Hello, {name}."
//        on_the_run: "🚔 Ran from the warden, then posted that. Bold, {name}."
export const ARREST_FOOTER: string;              // "Pay up, or run for it. Nobody answers in an hour and it's Pay."
export const ARREST_FOOTER_NO_RUN: string;       // "No running this time. Nobody answers in an hour and it's Pay."
export const OUTCOME_LINES: Record<"pay" | "default" | "run_ok" | "run_fail", readonly string[]>; // {name}
export const PENALTY_LINE: string;               // "The warden seized {fish}, fined {name} {amount}, and suspended {name}'s license for {days}."
export const PAY_POPUP: { paid: string; owed: string }; // "You paid the {amount} fine." / "You paid {paid} of the {amount} fine. The rest comes out of your next sales."
export const SELL_POPUP: { intro: readonly string[]; refused: readonly string[]; hot: string };
//   intro: "🕶️ The shopkeeper squints at your fish. \"Didn't catch this one legal, did you? I can't take it. But I know a guy.\""
//   refused: "The shopkeeper won't take this one. Try your guy."     hot: "Word is the game warden is looking for you."
export type WardenNoticeKind = "intro" | "trail_lost" | "bounty" | "false_report";
export const NOTICE_LINES: Record<WardenNoticeKind, readonly string[]>;
//   intro: "🕶️ The shopkeeper leans in: \"That last one was past your license. Warden didn't see. This time. I know a guy.\""
//   trail_lost: "🌅 The warden lost your trail."   bounty: "📞 Your tip paid off: {amount}."
//   false_report: "📞 The warden found nothing. Filing a false report: {amount}."
export const NUDGE_LINES: readonly string[];     // "🎣 The fish are still biting.", "🌊 The lake's still open.", ...
export const HOT_LINE: string;                   // "🚨 The game warden is looking for you."
export const TIP_ANSWER: string;                 // "The warden will look into it."
export const DEBT_LINE: string;                  // "The warden took {amount} toward your fine."
export const DEBT_CLEARED_LINE: string;          // "That's your fine paid off."
export const FENCE_LINES: { eager: string; slow: string; caught: string };
//   eager: "The fence is eager to move these."   slow: "The fence is paying less today. Somebody's been selling."
//   caught (page notice after a fence sale ended in an arrest): "🚔 The warden was waiting at the fence."
export const FEED_LINES: readonly string[];      // "🍽️ {pet} ate the evidence."
```

### License and outing math (`src/fishing-math.ts` in slice 1, `src/gear.ts` in slice 2)

```ts
// FISHING_CONFIG gains (and WAIT_FACTOR changes, see Game rules):
//   DEPTH: [1.0, 1.15, 1.3, 1.45, 1.6], LEGAL_DEPTH: [0.9, 0.8, 0.7], LEGAL_JUNK: [0.75, 0.85, 0.9],
//   MAX_CASTS_PER_DAY: 6, REST_DEBT_PER_CAST: 0.5, REST_DEBT_FREE_CASTS: 2
// CastGear and NO_GEAR are unchanged. The license isn't cast gear: the cast gets it as its own input (see Fishing.cast).

// lake 1 on casts 2+, depth 1 on cast 1. junkFloor: LEGAL_JUNK on a legal cast 2+, 0 otherwise.
export interface CastFactors { wait: number; tide: number; lake: number; depth: number; quality: number; junkFloor: number }

// castNumber: this cast's number in today's outing, 1-based (default 1). poached: past the license (default false). On cast
// 1 it's today's formula, poached or not. On cast 2+ the lake is 1 (castsToday and the boat are ignored) and depth is
// depthFactor(castNumber, poached). daysWaited is now the outing's rest (outingRest).
export function castFactors(input: { daysWaited: number; tide: Tide; castsToday: number; gear?: CastGear; castNumber?: number; poached?: boolean }): CastFactors;
// 1 for cast 1; after that DEPTH (poached) or LEGAL_DEPTH (legal) at [min(len, castNumber − 1) − 1].
export function depthFactor(castNumber: number, poached: boolean): number;
// Both take the quality or the factors. Pass the factors on every real cast, so a later legal cast's junkFloor applies:
// chance = junkMultiplier × max(junkFloor, the quality curve). The DO's rollTrash(factors.quality, ...) becomes rollTrash(factors, ...).
export function junkChance(cast: number | Pick<CastFactors, "quality" | "junkFloor">, junkMultiplier?: number): number;
export function rollTrash(cast: number | Pick<CastFactors, "quality" | "junkFloor">, junkMultiplier?: number, random?: () => number): { item: string; emoji: string } | null;
export function outingRest(daysSinceLastOuting: number, lastOutingCasts: number): number;
//   daysSinceLastOuting − REST_DEBT_PER_CAST × max(0, lastOutingCasts − REST_DEBT_FREE_CASTS). May be fractional or negative.

export type CastLegality = "legal" | "poached" | "refused";
// licenseCasts: the license's casts. suspended: 1 legal cast and no poaching. Refused past MAX_CASTS_PER_DAY, or past the
// legal casts with poaching off or while suspended.
export function castLegality(castNumber: number, licenseCasts: number, crimeOn: boolean, suspended: boolean): CastLegality;

// spotRest and bestCastDay take rest days from outingRest (as of now, for the next outing) instead of whole days since the last cast.
export function spotRest(restDays: number | null): SpotRest;
export function bestCastDay(forecast: TideForecastDay[], restDays: number | null): number | null;
```

`src/gear.ts` (slice 2):

```ts
export type GearLine = "rod" | "boat" | "license";
export interface GearTier { name: string; price: number; effect: number; pitch?: string } // license effect: legal casts a day; pitch per tier
// GEAR_LINES.license = { emoji: "📜", pitch: "more casts a day", tiers: [
//   { name: "Basic license", price: 0, effect: 1, pitch: "1 cast a day" },
//   { name: "Fishing license", price: 250, effect: 2, pitch: "2 casts a day" },
//   { name: "Angler's license", price: 1000, effect: 3, pitch: "3 casts a day" },
//   { name: "Master angler's license", price: 3000, effect: 4, pitch: "4 casts a day" } ] }
export interface AnglerGear { rod: number; boat: number; license: number; worms: number }
export const STARTER_GEAR: AnglerGear = { rod: 0, boat: 0, license: 0, worms: 0 };
export function licenseCasts(gear: AnglerGear): number; // GEAR_LINES.license.tiers[gear.license]?.effect ?? 1
export const MUSTACHE_ITEM = { emoji: "🥸", name: "Fake mustache", price: 15, messages: 5 } as const;
```

`castGear` is unchanged.

### `src/features.ts` (slice 3)

```ts
// FEATURES gains, after "museum":
//   { key: "crime", label: "Crime", defaultEnabled: true }
// One place decides whether poaching is live. Every caller uses it.
export function crimeOn(flags: FeatureFlags): boolean; // crime && fishing && store
```

### Fishing DO (`src/durable-objects/fishing.ts`)

**Migrations:**

| Version | Slice | Change |
|---|---|---|
| 6 | 2 | `anglers.last_outing_casts INTEGER NOT NULL DEFAULT 1` (casts in the outing on `last_cast_date`), `anglers.outing_rest REAL` (that outing's rest, set on its first cast) |
| 7 | 3 | `catches.poached INTEGER NOT NULL DEFAULT 0`, index `idx_catches_owner_poached ON catches(owner_id, status, poached, weight)` |
| 8 | 3 | `settings.chat_id INTEGER`, and the tables below |
| 9 | 5 | `tips` |

```sql
-- version 8
CREATE TABLE warden (
  user_id INTEGER PRIMARY KEY,
  first_name TEXT NOT NULL,
  offenses_committed INTEGER NOT NULL DEFAULT 0,  -- every offense ever, the free first included; > 0 unlocks the black market
  heat REAL NOT NULL DEFAULT 0,
  heat_at INTEGER NOT NULL DEFAULT 0,             -- epoch seconds heat was last brought up to date
  hot_since INTEGER,                              -- the latest offense (restarts with each one)
  hot_until INTEGER,
  grace_until INTEGER,
  hot_messages INTEGER NOT NULL DEFAULT 0,        -- chat triggers since the window first opened
  fenced_hot INTEGER NOT NULL DEFAULT 0,          -- fenced a fish during this window
  last_roll_at INTEGER,
  on_the_run_until INTEGER,
  pending_arrest_id INTEGER,                      -- no rolls while an arrest is open
  priors REAL NOT NULL DEFAULT 0,
  priors_at INTEGER NOT NULL DEFAULT 0,
  suspended_until_day INTEGER,                    -- fishing day number, exclusive
  last_bust_day INTEGER,
  last_offense_day INTEGER,
  mustache_left INTEGER NOT NULL DEFAULT 0,
  nudged_day INTEGER,
  intro_popup_shown INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE warden_timers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,              -- 'hot_end' | 'patrol' | 'run_end' | 'arrest_default' | 'tip_expiry'
  user_id INTEGER NOT NULL,
  ref_id INTEGER NOT NULL DEFAULT 0, -- arrest id or tip id; 0 otherwise
  due_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_warden_timers_one ON warden_timers(kind, user_id, ref_id);
CREATE INDEX idx_warden_timers_due ON warden_timers(due_at);
CREATE TABLE arrests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  first_name TEXT NOT NULL,
  offense TEXT NOT NULL,
  line_key TEXT NOT NULL,          -- ArrestLineKey
  created_at INTEGER NOT NULL,
  hot_since INTEGER,
  can_run INTEGER NOT NULL,
  message_id INTEGER,
  thread_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'paid' | 'ran' | 'run_failed' | 'defaulted'
  seized INTEGER NOT NULL DEFAULT 0,
  suspend_days INTEGER NOT NULL DEFAULT 0,
  settled_at INTEGER
);
CREATE TABLE notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,              -- WardenNoticeKind
  amount INTEGER,
  at INTEGER NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0
);
-- version 9
CREATE TABLE tips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tipster_id INTEGER NOT NULL,
  tipster_name TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  day_number INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  correct INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' -- 'active' | 'hit' | 'expired' | 'fined'
);
CREATE INDEX idx_tips_target ON tips(target_id, status);
```

**Types and methods:**

```ts
export type FishFilter = "legal" | "poached";
export type FishUse = "eaten" | "sold" | "donated" | "seized";

export type FishingCastResult =
  | { ok: false; type: "ALREADY_FISHED" | "LAKE_CLOSED" } // ALREADY_FISHED: past your legal casts with poaching off. LAKE_CLOSED: past MAX_CASTS_PER_DAY
  | ...the existing trash / bottle / fish members, each with CastReport;
// CastReport gains (slice 2) castNumber, and (slice 3) poached, nudge, and (slice 6) cleanDays:
//   castNumber: number         this cast's number in the angler's outing today
//   poached: boolean           server-side only: the Worker uses it to skip the legal museum event. Never shown
//   nudge: boolean             show a NUDGE_LINES line on this reply
//   cleanDays: number | null   fishing days since the later of the last bust and the last offense; null if never busted
// daysWaited stays "whole fishing days since the angler's previous cast": 0 on casts 2+.

async cast(input: {
  chatId: number; userId: number; username?: string; firstName: string;
  gear?: CastGear;        // as today
  license: number;        // licenseCasts(gear), or 1 while the store is off
  crime:    boolean;      // crimeOn(flags) (slice 3; false in slice 2)
}): Promise<FishingCastResult>;
```

How `cast` works (slice 2 makes it legal-only with `poaching` ignored, slice 3 adds the rest):

1. `castNumber` is `last_outing_casts + 1` if `last_cast_date >= today`, else 1.
2. `suspended` is `suspended_until_day > today's dayNumber` (slice 3; false in slice 2).
3. `castLegality(castNumber, input.license, poaching, suspended)`. `refused` returns `LAKE_CLOSED` past the cap, else `ALREADY_FISHED` (so a suspended angler's second `/fish` gets the "already fished" reply, poaching on or not).
4a. The roll: `castFactors({ ..., castNumber, poached: legality === "poached" })`, then `rollTrash(factors, gear?.junk)` (the factors, not `factors.quality`, so a later legal cast's `LEGAL_JUNK` applies) and `rollCatch(factors.quality, gear?.rolls)`.
4. Cast 1: rest is `outingRest(daysBetween(last_cast_date, today), last_outing_casts)` (or `FIRST_CAST_WAIT_DAYS`), stored in `outing_rest`; `last_outing_casts = 1`; the lake counts it. Casts 2+: rest is `outing_rest`; `last_outing_casts += 1`; `lake_days` is untouched.
5. A poached cast calls the private `commitOffense(userId, firstName, "poaching", { priorToday: castNumber − input.license − 1, lake: lakeTier(castsToday) }, now)`, then rolls as usual. A fish from it is stored with `poached = 1`. Junk and bottles are what they always are.
6. `commitOffense`: if `isFreeOffense(offenses_committed)`, just count it and add an `intro` notice. Otherwise add heat (decayed first), set `hot_since`, `hot_until = hotUntil(now)`, `grace_until`, upsert the `hot_end` timer, **delete this person's `patrol` timer** (patrols never come during your own hot window; the window's end schedules the next), and count it. Both paths set `last_offense_day`.
7. Nudge: on cast 1, with `poaching` true, `shouldNudge(...)`; when true, store `nudged_day`.
8. Every call stores `settings.chat_id = input.chatId`.

```ts
// The filter is required on every take and list (slice 3). Every caller passes one:
//   "legal": the General Store bucket and page, the card's random sell, the /fish reply's Sell, pet feeding, museum donations
//   "poached": the Stash, the fence, feeding from the Stash
async takeFish(userId: number, size: FishPick, usedFor: string, use: FishUse, filter: FishFilter): Promise<HeldFish | null>;
async takeFishById(userId: number, id: number, usedFor: string, use: FishUse, filter: FishFilter): Promise<TakeFishByIdResult>;
export type TakeFishByIdResult =
  | { ok: true; fish: HeldFish }
  | { ok: false; reason: "NOT_YOURS" | "GONE" | "POACHED" | "LEGAL" }; // POACHED: asked for legal, it's poached. LEGAL: the reverse
async bucket(userId: number, filter: FishFilter): Promise<BucketFish[]>;
async returnFish(id: number): Promise<void>; // back to held from eaten, sold, or donated (today it misses donated: fix that). Never from seized
```

`speciesRecords`, `awardSummary` (the `fishing:1` counters and Record Breaker replay), `firstCatches` and `biggestCatchBetween` count only `poached = 0`. `getLeaderboard`, `leaderboardRows` and the cast's rank, personal best and chat record lines count every catch.

```ts
// slice 2
export interface AnglerStatus {
  daysSinceLastCast: number | null;
  restDays: number | null;  // outingRest as of now, for the next outing: whole days since last_cast_date − the debt from last_outing_casts
  castsMine: number;        // this angler's casts today (legal and poached)
  castsToday: number;
  dayNumber: number;
  nextDayAt: number;
}

// slice 3: the warden
export interface ArrestNotice {
  arrestId: number;
  userId: number;
  firstName: string;
  offense: OffenseId;
  lineKey: ArrestLineKey;
  canRun: boolean;
  replyTo: { messageId: number; threadId: number | null } | null; // null: a fresh post in the main thread
}
export type WardenHearing = { kind: "ignored" } | { kind: "rolled" } | { kind: "arrest"; notice: ArrestNotice };

// Returns "ignored" at once unless this person is watched (hot or on the run) and has no open arrest. For a chat trigger it
// counts hot_messages, then checks mayRoll, then spends a mustache message instead of rolling if there's one left. Otherwise
// it rolls rollChance(heat now, rollMultiplier(trigger, { correctTips, onTheRun })) and on a hit opens an arrest: pending,
// can_run unless on the run, an arrest_default timer at now + ARREST_WINDOW_SECONDS. A fence trigger also sets fenced_hot.
// The fence trigger is once per visit, and a visit is one fish: the caller calls this once per fish fenced.
async wardenHears(input: {
  chatId: number; userId: number; firstName: string; trigger: WardenTriggerKey;
  replyTo: { messageId: number; threadId: number | null } | null;
}, random?: () => number): Promise<WardenHearing>;

async recordArrestMessage(arrestId: number, messageId: number, threadId: number | null): Promise<void>;

export interface ArrestResolution {
  arrestId: number;
  userId: number;
  firstName: string;
  offense: OffenseId;
  outcome: "paid" | "defaulted" | "ran" | "run_failed";
  messageId: number | null;
  threadId: number | null;
  // Set for every outcome but "ran":
  seized: { species: string; emoji: string; weight: number }[];
  suspendDays: number;
  fine: FineBase;
  tips: { tipId: number; userId: number; firstName: string }[]; // correct active tips on this person, now marked 'hit' (slice 5)
}
export type ResolveArrestResult = { ok: true; resolution: ArrestResolution } | { ok: false; reason: "NOT_YOURS" | "SETTLED" };

// choice "default" is only for the alarm. Pay, default, and a failed run: seize every held poached fish (status 'seized',
// used_for 'warden:<arrestId>'), decay priors then add 1, suspend for penalty.suspendDays(priors before), heat to BUST_HEAT,
// end the hot window and on-the-run, delete the person's hot_end / patrol / run_end / arrest_default timers, set
// last_bust_day. A good run: status 'ran', on_the_run_until = onTheRunUntil(now), a run_end timer, heat unchanged.
// Every outcome clears pending_arrest_id.
async resolveArrest(input: { arrestId: number; userId: number; choice: "pay" | "run" | "default" }, random?: () => number): Promise<ResolveArrestResult>;

export interface WardenView {
  unlocked: boolean;            // offenses_committed > 0: the Black Market is yours
  watched: boolean;             // hot or on the run right now
  heat: number;                 // decayed to now. Server-side only: never sent to the page
  suspendedUntilDay: number | null;
  mustacheLeft: number;
  nudgedToday: boolean;
  tippedToday: boolean;         // slice 5
}
async wardenView(userId: number): Promise<WardenView>;
async poachedSellTap(userId: number): Promise<{ intro: boolean; watched: boolean }>; // intro true once ever (marks intro_popup_shown)
async addMustache(userId: number, messages: number): Promise<number>;                  // returns mustache_left
async takeNotices(userId: number): Promise<{ kind: WardenNoticeKind; amount: number | null }[]>; // unseen, oldest first; marks them seen
async addNotice(userId: number, kind: WardenNoticeKind, amount: number | null): Promise<void>;

// The one alarm (slice 3). See "The alarm" below.
async alarm(): Promise<void>;

// slice 5
export type TipResult = { ok: true; arrest: ArrestNotice | null } | { ok: false; reason: "NOT_ON_LEADERBOARD" | "SELF" | "TIPPED_TODAY" };
async tip(input: { chatId: number; tipsterId: number; tipsterName: string; targetId: number }, random?: () => number): Promise<TipResult>;

// slice 6
async mostWanted(): Promise<{ userId: number; firstName: string } | null>; // highest decayed heat, at least person_of_interest
export interface BlackBookEntry { species: string; emoji: string; weight: number; caughtAt: number }       // no names
export interface EvidenceEntry { species: string; emoji: string; weight: number; fromName: string; seizedAt: number }
async blackBook(): Promise<BlackBookEntry[]>;              // heaviest poached fish per species, newest record first
async evidenceRoom(limit: number): Promise<EvidenceEntry[]>; // seized fish, newest first
```

**The alarm.** One DO alarm for everything the warden schedules. `warden_timers` holds every due time, and the alarm is always set to the earliest (`scheduleAlarm()`: `MIN(due_at)`, then `setAlarm` or `deleteAlarm`; call it after every write to the table, last).

1. Read `settings.chat_id`. If it's null, delete the due timers and stop.
2. `await buildStorage(this.env).getChatFeatures(chatId)` **first**, before any read it depends on.
3. Then, synchronously, take every timer with `due_at <= now`, delete it, and handle it:
   - `hot_end`: if `hot_until <= now` and no open arrest, the trail is lost: `heat = trailLostHeat(heat now)`, a `trail_lost` notice, an effect `{ kind: "trail_lost", userId, firstName, messages: hot_messages, fencedHot }`, then reset `hot_messages` and `fenced_hot`. Then schedule the first patrol **from now**, `patrolAt(now, heat after the drop)` (none below wanted).
   - `patrol`: with poaching off, reschedule and skip. Otherwise, if no open arrest, roll the `patrol` trigger. A hit opens an arrest (fresh post) as an `arrest` effect. A miss schedules the next by `patrolAt(now, heat now)`. (A patrol is never due inside a hot window, since an offense deletes it.)
   - `run_end`: clear `on_the_run_until`.
   - `arrest_default`: `resolveArrest`'s body with choice `default`, as a `settle` effect.
   - `tip_expiry` (slice 5): a wrong tip becomes `'fined'` with a `false_report` effect. A correct one becomes `'expired'`.
4. `scheduleAlarm()`.
5. `await runWardenEffects(this.env, chatId, effects)` (from `src/warden.ts`). Its failures are logged, never thrown, so the alarm doesn't retry work that's already written.

```ts
export type WardenEffect =
  | { kind: "arrest"; notice: ArrestNotice }
  | { kind: "settle"; resolution: ArrestResolution }
  | { kind: "trail_lost"; userId: number; firstName: string; messages: number; fencedHot: boolean }
  | { kind: "false_report"; tipId: number; userId: number; firstName: string };
```

**Tips** (slice 5, inside `tip`, synchronous): both people must be in `leaderboardRows()`, the target isn't the tipster, and the tipster has no tip this fishing day. `correct` is the target being watched now. Insert the tip with `expires_at = tipExpiresAt(now)` and its `tip_expiry` timer. If correct and the target has no open arrest, roll the `tip` trigger once (the new tip doesn't multiply its own roll). Correct active tips count as `correctTips` in every later roll until they expire.

### Store DO (`src/durable-objects/store.ts`)

**Migrations:**

| Version | Slice | Change |
|---|---|---|
| 7 | 2 | `gear.license INTEGER NOT NULL DEFAULT 0` |
| 8 | 3 | `debts (user_id INTEGER PRIMARY KEY, owed INTEGER NOT NULL, updated_at INTEGER NOT NULL)`; `CREATE UNIQUE INDEX idx_ledger_one_fine ON ledger(source, item_id) WHERE reason = 'fine'` |
| 9 | 4 | `CREATE UNIQUE INDEX idx_ledger_one_fence ON ledger(source, item_id) WHERE reason = 'fence'`; `fence_days (day_number INTEGER PRIMARY KEY, fenced INTEGER NOT NULL)` |
| 10 | 5 | `CREATE UNIQUE INDEX idx_ledger_one_bounty ON ledger(source, item_id) WHERE reason = 'bounty'` |

**New ledger reasons:** `fine` (source `bust` or `false_report`, item_id the arrest or tip id, delta −paid, label `Fine 🫘<amount>`), `debt` (source `fish` or `junk`, item_id the catch or junk id, delta −taken), `fence` (source `fish`, item_id the catch id, delta +gross), `bounty` (source `tip`, item_id the tip id). The mustache is a plain `buy` with source `mustache`. A license is a `buy` with source `license`. `card()` and `awardSummary()` keep their explicit source lists, so none of these ever show on the card or count toward legal store trophies. Never add `license`, `mustache` or `fence` to those lists.

```ts
// slice 2: gear
// gearOf / purchase / offer handle the "license" line exactly like rod and boat (one tier at a time, sale price applies). The
// gear upsert writes license too. StoreItem (GearLine | "worms") gains "license" through GearLine.

// slice 3: fines and debts
export type FineReason = "bust" | "false_report";
export interface StoreFineResult {
  amount: number;   // the fine assessed
  paid: number;     // taken from the wallet now
  owed: number;     // added to the debt
  debt: number;     // total still owed after this, never past DEBT_CAP
  forgiven: number; // past the debt cap: never charged
  balance: number;
}
// One way every fine is charged. "fenced" sums this person's 'fence' ledger deltas since their last 'fine'/'bust' row, then
// chargeFine({ base, fenced, balance, debt }) from warden-math.ts decides it all: times multiple, at least floor, the wallet
// pays what it covers, and the debt grows only up to DEBT_CAP (the rest is forgiven, and StoreFineResult.forgiven says how
// much). A retry with the same reason and refId returns the original result and charges nothing more.
async collectFine(input: { userId: number; firstName: string; reason: FineReason; refId: number; base: FineBase }): Promise<StoreFineResult>;
async debt(userId: number): Promise<number>;

// Every sale path takes debt first, in the same synchronous step as the payout: sellFish (both venues) and sellJunk.
export interface StoreSaleResult {
  amount: number;      // everything the sale earned, bonus included (before debt)
  balance: number;     // after debt
  bonus: number;
  debtPaid: number;    // taken from this sale toward the debt
  debtCleared: boolean; // this sale paid the debt off
}
export type JunkSaleResult = { ok: true; amount: number; balance: number; debtPaid: number; debtCleared: boolean } | { ok: false; reason: "NOT_BUYING" };

// slice 4: the venue on the one sell path
export type SaleVenue = { kind: "store" } | { kind: "fence"; heat: number };
async quoteFish(chatId: number, fish: { species: string; weight: number }, venue: SaleVenue): Promise<number>;
async quoteFishes(chatId: number, fish: { species: string; weight: number }[], venue: SaleVenue): Promise<number[]>;
async sellFish(input: { chatId: number; userId: number; firstName: string; fish: HeldFish; bonus?: number; venue: SaleVenue }): Promise<StoreSaleResult>;
//   store: today's pricer, ledger 'sale'. fence: a one-fish visit (fencePrice at today's demand). The retry check looks for the
//   row of the matching reason.
async fenceDemand(): Promise<number>; // fenceDemandFactor(fenced today)

// slice 5
async payBounty(input: { userId: number; firstName: string; amount: number; tipId: number }): Promise<number>; // new balance; idempotent
```

### `src/storage-service.ts`

New and changed wrappers. Each is one line onto the DO method above.

| Wrapper | Slice |
|---|---|
| `castFishing(chatId, { userId, username?, firstName, gear?, license, poaching })` | 2 (`poaching` is live from slice 3; slice 2 passes `false`) |
| `takeFish(chatId, userId, size, usedFor, use, filter)` (no defaults), `takeFishById(chatId, userId, fishId, usedFor, use, filter)`, `getFishBucket(chatId, userId, filter)` | 3 |
| `wardenHears(chatId, input)`, `recordArrestMessage(chatId, arrestId, messageId, threadId)`, `resolveArrest(chatId, input)`, `getWardenView(chatId, userId)`, `poachedSellTap(chatId, userId)`, `addMustache(chatId, userId, messages)`, `takeWardenNotices(chatId, userId)`, `addWardenNotice(chatId, userId, kind, amount)` | 3 |
| `collectFine(chatId, input)`, `getDebt(chatId, userId)` | 3 |
| `quoteFish(chatId, fish, venue)`, `quoteFishes(chatId, fish, venue)`, `sellFish(chatId, { ..., venue })`, `getFenceDemand(chatId)` | 4 |
| `tipWarden(chatId, input)`, `payBounty(chatId, input)` | 5 |
| `getMostWanted(chatId)`, `getBlackBook(chatId)`, `getEvidenceRoom(chatId, limit)`, `getMuseumState(chatId, userId, view)`, `getTrophies(chatId, userId)`, `setMuseumFlair(chatId, userId, awardId, live)`, `getMuseumFlair(chatId, userIds, live)` | 6 |

### `src/warden.ts` (new, Worker glue, slice 3)

Like `museum-events.ts`: the one place that connects the Fishing DO, the Store DO, the museum, and Telegram for the warden. Lines are picked with `rotatingLine(lines, \`${chatId}:${key}\`, arrestId)` and filled with `fillLine`.

```ts
export const LOOSE_LIPS: RegExp; // looseLipsPattern(SPECIES_CATALOGUE.map((e) => e.id)), built once

// The chat hook. Registered in bot.ts right after FeatureControlComposer, before every gate, so a Wordle paste caught by a
// conversation's waitFor still reaches it. For a message (not edited) or a message_reaction with at least one newly added
// emoji, from a person (not a bot), in a group or supergroup, while crimeOn(flags):
//   trigger = classifyActivity({ text: text ?? caption ?? null, command, isReaction }, LOOSE_LIPS)
//   replyTo = this message (a reaction: the message reacted to)
// It awaits storage.wardenHears before next(), so the roll uses the heat from before this message (a poach in this same
// /fish counts from the next message on). It posts any arrest after next() returns. It never throws, and always calls next().
// Nothing about the message is stored. The loose-lips quote is the first LOOSE_LIPS_QUOTE_MAX characters of the text, in memory.
export function wardenHook(storage: StorageService, features: (ctx: MyContext) => Promise<FeatureFlags>): MiddlewareFn<MyContext>;

// Posts an arrest: ARREST_LINES[offense][lineKey] + the footer, plain text, with "💸 Pay up" (warden:<id>:pay) and, when
// canRun, "🏃 Run for it" (warden:<id>:run). A reply to notice.replyTo, or a fresh post in the main thread (no thread id).
// If the reply fails (the message is gone), it posts fresh instead. Then recordArrestMessage.
export async function postArrest(api: Api, storage: StorageService, chatId: number, notice: ArrestNotice, quote: string | null): Promise<void>;

// Finishes a resolved arrest: for every outcome but "ran", collectFine({ reason: "bust", refId: arrestId, base: fine });
// a bounty share to each tipster (payBounty + a "bounty" notice; slice 5); then edits the arrest message (buttons off, an
// OUTCOME_LINES line, and PENALTY_LINE unless ran); then the museum events (slice 6). Returns what the tapper's pop-up needs.
export interface SettledArrest { outcome: ArrestResolution["outcome"]; fine: StoreFineResult | null }
export async function settleArrest(api: Api, storage: StorageService, chatId: number, resolution: ArrestResolution): Promise<SettledArrest>;

// The alarm's outbound half: arrest → postArrest (quote null); settle → settleArrest; trail_lost → museum event (slice 6);
// false_report → collectFine({ reason: "false_report", refId: tipId, base: { kind: "fixed", amount: FALSE_REPORT_FINE } }),
// a "false_report" notice, and the museum event (slice 6). Each effect's failure is logged and the rest still run.
export async function runWardenEffects(env: Env, chatId: number, effects: WardenEffect[]): Promise<void>;

// The arrest buttons, whatever the offense: callback /^warden:(\d+):(pay|run)$/. NOT_YOURS: "That's not your arrest."
// SETTLED: "That's already settled." Otherwise settleArrest, then a private pop-up: PAY_POPUP, or the run outcome.
// Gated in bot.ts: this.gate("poaching", new WardenComposer(this.storage), /^warden:/)
export class WardenComposer extends Composer<MyContext> {
  constructor(storage: StorageService);
}
```

### The `/fish` reply and the card (slice 2 and 3)

- **`src/fishing.ts`** passes `crime: crimeOn(flags)`.
- `ALREADY_FISHED` keeps today's reply. `LAKE_CLOSED` replies with a `LAKE_CLOSED_LINES` line (new set in `src/fishing-lines.ts`, slice 2, e.g. "The lake's had enough of you for today. Come back tomorrow.").
- The rotation step is `result.castsToday + result.castNumber − 1`, so a second cast the same day gets a different line.
- A poached cast's reply is built by exactly the same code as a legal one. The only difference is that it reports no `cast` museum event (and in slice 6 a `poach` event instead, whose trophy lines never go in the reply).
- With `result.nudge`, add one `NUDGE_LINES` line after the flavor line.
- **`src/store.ts`:**
  - `sellCaught` takes with `"legal"`. On `POACHED` it calls `poachedSellTap` and answers privately: an `SELL_POPUP.intro` line the first time, else a `SELL_POPUP.refused` line, plus `SELL_POPUP.hot` when watched. The reply and its button stay as they are.
  - `sellFromCard` and `showWallet` use `"legal"`.
  - Every sale pop-up adds `DEBT_LINE` when `debtPaid > 0`, and `DEBT_CLEARED_LINE` when `debtCleared`, if they fit.

### The pets (slice 3 and 4)

- **Slice 3:** `PetComposer.handleButton` takes with `"legal"`.
- **Slice 4:** the feed from a fish moves into one exported helper. The card and the Stash both use it.

```ts
// interact with feedAmount foodForFish(fish.weight), and returnFish unless the result is OK or OVERFED (rethrows after
// returning it on an error). The caller has already taken the fish with its own filter.
export async function feedPetFish(
  storage: StorageService,
  chatId: number,
  input: { petId: number; userId: number; firstName: string; fish: HeldFish }
): Promise<PetInteractResult>;
```

### HTTP API (`src/webapp/api.ts`)

Everything secret is computed here, for this viewer only:
- Heat, tiers and odds never leave the server.
- `blackMarket` is null unless the viewer has unlocked it.
- Every black-market endpoint answers anyone else with the same `404 NOT_FOUND` "There's nothing here." as an unknown route.
- No `poached` field exists anywhere in the JSON. The bucket only ever holds legal fish, and the Stash only the viewer's poached ones.
- Tip answers and tip errors never depend on the target.

**`GET /app/api/state` additions:**

```jsonc
{
  // slice 2, whenever fishing is on (licenses are legal gear). casts: today's legal casts (1 while suspended).
  // used: min(castsMine, casts). suspendedUntil: weekday the suspension ends (slice 3), else null.
  "license": { "casts": 2, "used": 1, "suspendedUntil": "Fri" },
  // slice 2: castToday now means "has used every legal cast today" (castsMine >= license.casts).
  "day": { "nextAt": 1764400000, "castToday": true },
  // gear gains the license line like rod and boat. Its next.pitch is the next tier's own pitch ("2 casts a day").
  "gear": [{ "line": "license", "emoji": "📜", "current": "Basic license", "next": { "name": "Fishing license", "price": 250, "pitch": "2 casts a day" } }],

  // slice 3, poaching on. Each is null or empty otherwise.
  "warden": { "line": "🚨 The game warden is looking for you." }, // only while this viewer is watched; else null
  "notices": ["🌅 The warden lost your trail."],                  // takeNotices, rendered with NOTICE_LINES; [] if none
  "nudge": "🎣 The fish are still biting.",                       // the nudge line, on the day this viewer got one; else null
  "debt": 12,                                                      // beans owed to the warden; 0 if none (shown with fishing on)

  // slice 4, only when this viewer has unlocked it; else null
  "blackMarket": {
    "stash": [{ "id": 412, "species": "tuna", "emoji": "🐟", "weight": 141.6, "quote": 410, "daysHeld": 0.2 }],
    "lines": ["The fence is eager to move these."],               // FENCE_LINES.eager when fenceEager(heat); .slow when demand < 1
    "mustache": { "price": 15, "messages": 5, "left": 3 },
    "pets": [{ "id": 3, "name": "Bluey", "emoji": "🐶" }]          // living pets, for Feed it; [] with the pet feature off
  },

  // slice 5, poaching on; else null
  "tipLine": {
    "open": true,                                   // on the leaderboard and no tip yet this fishing day
    "reason": null,                                 // when closed: "NOT_ON_LEADERBOARD" | "TIPPED_TODAY"
    "candidates": [{ "id": 123, "name": "Dan" }]    // getFishingLeaderboard entries, minus the viewer
  },

  // slice 6, inside the existing museum block
  "museum": {
    "trophies": [{ "...": "as today", "group": "lawless" }], // every entry gains group. Lawless entries only for an unlocked viewer
    "blackBook": [{ "species": "tuna", "emoji": "🐟", "weight": 248.0, "at": 1764300000 }], // poaching on; else []
    "evidence": [{ "species": "pike", "emoji": "🐟", "weight": 32.1, "from": "Dan", "at": 1764300000 }] // poaching on; else []
  }
}
```

**Changed responses:**
- `POST /app/api/sell` and `POST /app/api/junk` responses gain `debtPaid` and `debtCleared` (slice 3).
- `POST /app/api/buy` accepts `{ "item": "license" }` (slice 2; same response as a rod) and `{ "item": "mustache" }` (slice 4). A mustache is charged with `chargeWallet` (source `mustache`, `onSale` false), then `addMustache`, and refunded if that fails. It answers `{ name, price, balance, mustache: left, trophies: [] }`, and 404 unless unlocked.

**New endpoints:**

| Endpoint | Body | Does | Answers |
|---|---|---|---|
| `POST /app/api/fence` (slice 4) | `{ fishId }` (one fish: one visit) | 404 unless unlocked. `takeFishById(..., "fence", "sold", "poached")` (`LEGAL` → `GONE`; any failure answers 409), `getWardenView` for heat, `sellFish` with the fence venue, `returnFish` if that throws. Then **one** `wardenHears` with trigger `fence` and `replyTo: null`, and `postArrest` after the response on an arrest | `{ amount, balance, debtPaid, debtCleared, fish: { species, emoji, weight }, note, trophies }`. `note` is `FENCE_LINES.caught` on an arrest, else null |
| `POST /app/api/feed` (slice 4) | `{ fishId, petId }` | 404 unless unlocked. `PET_OFF` with the pet off. `takeFishById(..., "pet:<petId>", "eaten", "poached")`, then `feedPetFish`. Records the `feed` museum event (and `evidence_fed` in slice 6). Posts nothing in the chat | `{ text, trophies }`, text from `FEED_LINES`. `COOLDOWN` 409 with the pet's cooldown text, `STALE` / `GONE` 409 |
| `POST /app/api/tip` (slice 5) | `{ userId }` | 404 with poaching off. `tipWarden`. A tip arrest posts after the response | Always `{ message: TIP_ANSWER }` on success. 409 `NOT_ON_LEADERBOARD`, `SELF`, `TIPPED_TODAY`, 400 `BAD_REQUEST` |

**Every take in this file passes its filter:** sell, donate and the bucket in state pass `"legal"`. Fence, feed and the Stash pass `"poached"`. Every quote and sale passes its venue.

### The museum (slice 6)

**`src/awards.ts`** (pure). `AWARDS_VERSION` becomes 2.

```ts
export type AwardGroup = "fishing" | "store" | "bottles" | "pet" | "junk" | "museum" | "lawless";
export type FirstEvent = { event: "arrest" };
export interface AwardDef {
  // ...as today, plus:
  private?: true;   // only its owner ever sees it (lawless only; never an honor)
  honor?: { announce: (name: string, detail: string | null) => string; first: FirstCatch | FirstEvent };
}

// MuseumEvent gains (each also carries Who):
//   cast events gain castNumber: number and cleanDays: number | null (slice 2 adds castNumber, slice 6 cleanDays)
  | { kind: "poach"; species: string | null; weight: number | null }        // a poached cast; species null for junk or a bottle
  | { kind: "fence"; amount: number; hot: boolean }
  | { kind: "arrest"; offense: OffenseId; trigger: ArrestLineKey; minutesSinceHot: number | null }
  | { kind: "bust_choice"; choice: "pay" | "default" | "run_ok" | "run_fail" }
  | { kind: "trail_lost"; messages: number; fencedHot: boolean }
  | { kind: "fine_cleared" }
  | { kind: "tip_hit" }
  | { kind: "false_report" }
  | { kind: "evidence_fed" }
// "buy" events' item gains "license" (slice 2). No counter moves for it.

export const ARREST_DETAIL: Record<ArrestLineKey, string>; // "for chatting", "for talking about fish", "at the dock", ...
```

- **`statUpdates` (slice 2):** the streak, `longest_wait`, `first_casts` and `bottom_feeder` only move on `castNumber === 1`.
- **`statUpdates` (slice 6),** every lawless counter forward-only:

| Event | Counters |
|---|---|
| `poach` | `poached` add; `heaviest_poached` max weight |
| `fence` | `fenced` add |
| `arrest` | `arrests` add; `arrest_loose_lips` set if trigger is `loose_lips`; `quick_arrest` set if `minutesSinceHot <= 10`; `fugitive` set if trigger is `on_the_run` |
| `bust_choice` | `busts` add for pay, default and run_fail; `getaways` add for run_ok |
| `trail_lost` | `trails_lost` add; `quiet_trails` add if messages is 0; `best_hot_chatter` max messages; `hot_goods` set if fencedHot |
| `fine_cleared` | `fine_cleared` set |
| `tip_hit` | `tips_hit` add |
| `false_report` | `false_reports` add |
| `evidence_fed` | `evidence_fed` add |
| `cast` | `clean_days` max cleanDays, when not null |

- **The lawless trophies** (group `lawless`):

| Id | Emoji | Name | Rule | Flags |
|---|---|---|---|---|
| `moonlighter` | 🌙 | Moonlighter | `poached >= 1` | |
| `lying_low` | 🤫 | Lying Low | `quiet_trails >= 1` | |
| `ghost` | 🫥 | Ghost | `trails_lost >= 10` | |
| `plain_sight` | 🕶️ | Hiding in Plain Sight | `best_hot_chatter >= 20` | |
| `contraband` | 🐟 | Contraband | `heaviest_poached >= 100` | |
| `hot_goods` | 🧥 | Hot Goods | `hot_goods > 0` | |
| `destroy_evidence` | 🍽️ | Destroy the Evidence | `evidence_fed >= 1` | |
| `loose_lips` | 🗣️ | Loose Lips | `arrest_loose_lips > 0` | secret |
| `couldnt_help_it` | 💬 | Couldn't Help It | `quick_arrest > 0` | secret |
| `clean_getaway` | 🏃 | Clean Getaway | `getaways >= 1` | |
| `fugitive` | 🚨 | Fugitive | `fugitive > 0` | secret |
| `paid_in_full` | 🧾 | Paid in Full | `fine_cleared > 0` | |
| `usual_suspect` | 🚔 | Usual Suspect | `busts >= 3` | |
| `rap_sheet` | 📇 | Rap Sheet | `busts >= 10` | |
| `reformed` | 😇 | Reformed | `clean_days >= 30` | |
| `snitch` | 🐀 | Snitch | `tips_hit >= 1` | private |
| `prank_caller` | 📟 | Prank Caller | `false_reports >= 3` | private |
| `long_arm` | 🥇 | The Long Arm of the Law | `arrests >= 1` | honor, first `{ event: "arrest" }`, announce "🏛️ The chat's first arrest: {name}, {detail}. The museum has commissioned a mugshot." |

  Blurbs are the plan's. Bribe, Brag and poison awards are out.

- **`TITLES`** gains `{ id: "title:most_wanted", emoji: "🦹", name: "Most Wanted", blurb: "Have the highest heat in the chat. Yours only while it lasts" }`. It's live, never stored.

**Museum DO** (`src/durable-objects/museum.ts`). One place handles lawless and private: `trophyCase`.

```ts
export interface LiveTitle { id: string; userId: number; name: string } // titles another DO knows (🦹 Most Wanted from the Fishing DO)
export interface MuseumView { lawless: boolean; live: LiveTitle[] }   // lawless: show the lawless group (the page, an unlocked viewer)

async state(userId: number, view: MuseumView): Promise<MuseumState>;
async trophies(userId: number): Promise<{ firstName: string | null; trophies: TrophyEntry[] }>; // /trophies is public: never lawless, no live titles
async setFlair(userId: number, awardId: string | null, live: LiveTitle[]): Promise<boolean>;   // lawless trophies can be pinned (11-30)
async flairFor(userIds: number[], live: LiveTitle[]): Promise<Record<number, string>>;
// TrophyEntry gains group: AwardGroup | "title" | "champion" | "badge".
// trophyCase(userId, titles, view): lawless entries only when view.lawless; private entries only then too (they're always
// the viewer's own case on the page). titles() appends view.live. 👑 Most Decorated doesn't count private awards.
// record(): the detail for an "arrest" event is ARREST_DETAIL[trigger], for the first-arrest honor's announcement.
```

**`src/museum-events.ts`:**

```ts
export interface MuseumNews {
  earned: EarnedAward[];
  lines: string[];        // for private pop-ups and the page: every new trophy
  publicLines: string[];  // for public replies: no lawless trophy, ever
  posts: string[];
}
export async function liveTitles(storage: StorageService, chatId: number, flags: FeatureFlags): Promise<LiveTitle[]>; // [] unless crimeOn
// backfillParts only asks firstCatches for catch firsts; event firsts are live-only.
```

`FishingComposer` uses `publicLines` on the `/fish` reply. `src/museum.ts` `/trophies` counts only non-lawless awards in its "(x of N)".

### The page (`public/app/*`)

- **`PLACES`:** the per-place rule is `visible(state)` (rename `available` everywhere). It gains `{ id: "black_market", emoji: "🕶️", name: "Black Market", title: "Black Market", code: "b", visible: (s) => !!s.blackMarket, render: () => renderBlackMarket() }` and a `<div class="place" id="place-black_market">` in `index.html` (slice 4).
- **`src/webapp/store-link.ts`:** `AppPlace` gains `"black_market"`, `PLACE_CODES.black_market = "b"` (slice 4). The bot never posts a black-market link in v1.
- **Rules:** `textContent` only, 🫘 as the currency sign, theme variables, fits 375px, `normalize()` copies every new block defensively (null when missing or malformed).
- **Mock mode:** every new block has fixture data and a switch (listed per package).

## Work packages

**File ownership.** Packages that run at the same time never share a file. A later package in the same slice may take over a file an earlier one owned; the table says so. Each package's DoD includes "all the checks pass".

### Slice 1: pure modules and tests

| Package | Owns | Runs |
|---|---|---|
| **1A Awake hours** | `src/awake-hours.ts` (new), `src/eastern-time.ts`, `src/stock-market.ts` | with 1W and 1L |
| **1W Warden math and lines** | `src/warden-math.ts` (new), `src/warden-lines.ts` (new) | with 1A and 1L |
| **1L Outing math** | `src/fishing-math.ts`, `scripts/sim-fishing.mjs` | with 1A and 1W |
| **1T Tests and the sim** | `scripts/test-poaching.mjs` (new), `package.json`, `scripts/sim-poaching.mjs` | after 1A, 1W, 1L |

- **1A.**
  - Contracts: `src/awake-hours.ts`, `EASTERN_CLOCK`, the stock market switch-over.
  - DoD: the stock market behaves exactly as before; no awake-window code is left in `stock-market.ts`.
- **1W.**
  - Contracts: `src/warden-math.ts` and `src/warden-lines.ts` in full. Every `ArrestLineKey` has at least 4 lines for `poaching`, and every other set at least 2 (`HOT_LINE`, `TIP_ANSWER` and the single strings excepted).
  - DoD: both files compile with only `import type` imports.
- **1L.**
  - Contracts: the `fishing-math.ts` part of "License and outing math". `gear.ts` waits for slice 2.
  - `bestCastDay` and `spotRest` keep working for today's callers: passing whole days is still valid rest days.
  - Update the header comment's reference odds in `fishing-math.ts` to the new `WAIT_FACTOR`.
  - Sim checks to add to `sim-fishing.mjs`:
    - `castLegality` across legal casts 1 to 4, casts 1 to 7, poaching on and off.
    - `depthFactor` for casts 1 to 8.
    - `outingRest` with the debt.
    - Casts 2+ ignore `castsToday` and the boat.
    - Quality for casts 2 to 6 at 4+ days rest.
    - Print beans a day for "1 cast every day", "N legal casts every day" (N = 2, 3, 4) and "4 legal casts every 3 days".
  - Retune the existing targets that the softer `WAIT_FACTOR` moves, and say which ones changed in your report. The plan accepts that a license about doubles a daily fisher's income.
  - DoD: `npm run -s sim:fishing` passes.
- **1T.**
  - `package.json` gains `"test:poaching": "node scripts/test-poaching.mjs"`.
  - `test-poaching.mjs` follows `test-museum.mjs`'s check style, with a seeded `random` (mulberry32). It checks:
    - Roll calibration: about 3% / 7% / 15% at heat 2 / 5 / 11 (one heat inside each tier), and 10 messages at heat 5 between 45% and 58%.
    - Tier bands.
    - The heat half-life.
    - `mayRoll`: grace at 299 s and 300 s, burst at 44 s and 45 s, non-chat triggers always.
    - Trigger stacking: 0, 1, 2 and 3 tips (×1, ×2, ×4, ×4), on the run alone ×4, and tips plus run capped at ×8.
    - `awakeWindow(EASTERN_CLOCK)`: `isAwake` at 9:59 / 10:00 / 21:59 / 22:00 ET, `deadline` from 9pm, 2am and 11am, across a weekend, and across the DST change (Sun Nov 1, 2026), plus `hoursBetween` against hand-worked cases.
    - `tipExpiresAt` and `hotUntil` are 8 awake hours.
    - `patrolAt`: null below wanted, mean within 10% of the target over 20,000 seeded draws, never under the minimum gap.
    - Fence factors at heat 0 / 8 / 20, the demand floor, `fencePrice` at least 1, and the range staying within 0.77 to 1.5. `fencePrice` stepping with the demand, fish by fish.
    - `chargeFine`: the 🫘40-against-🫘6 case, the floor, the debt cap and what's forgiven, a debt already over the cap.
    - The priors cap on the fine and the suspension.
    - One 4-poach outing is wanted (not most wanted) at every lake but fresh, and ends its window below wanted; four poaches every 4 days stays wanted after the window; every day is most wanted.
    - `bountyShare` splits.
    - `shouldNudge` gating.
    - `isFreeOffense`.
    - `classifyActivity`: `/fish@bot`, "caught a 40 lb pike", "selfish", a reaction, a sticker (null text).
    - `looseLipsPattern` matches species names and emoji.
    - `OFFENSES.poaching` penalty grows with priors.
    - Every line set is non-empty, every arrest line has `{name}`, the loose-lips lines have `{quote}`, and every filled pop-up line is within 200 characters.
  - `sim-poaching.mjs` imports `fishing-math.ts`, `warden-math.ts`, `awake-hours.ts` and `eastern-time.ts`:
    - Agreed numbers come from the modules. `--KEY=value` patches `WARDEN` or `FISHING_CONFIG`, whichever has the key.
    - `PROPOSAL` keeps only what isn't agreed: the stamina model as an experiment, `MSG_PER_AWAKE_HOUR` (a chat-message rate, default 1.5, since the export has no messages), and `COLD_FENCE_DELAY_AWAKE_HOURS` (4: a poacher waiting to fence learns the trail's lost from the page notice and goes some awake hours later, exposed to a patrol meanwhile).
    - Drop the tip-off checks. Model the hot window, chat rolls at that rate (with grace and burst), patrols, Pay, fines with debt, and fence prices with selling at once.
    - Add the plan's strategies: poach then talk, poach then go silent, poach at 10pm, fence at once against waiting for the trail, and poach every day silently.
    - It still exits 1 without the export.
  - DoD: `npm run test:poaching` passes. `node scripts/sim-poaching.mjs` runs on the export and prints the table. Paste the table in your report.

### Slice 2: licenses and outings (all legal)

| Package | Owns | Runs |
|---|---|---|
| **2B Backend** | `src/gear.ts`, `src/durable-objects/fishing.ts`, `src/durable-objects/store.ts`, `src/fishing.ts`, `src/fishing-lines.ts`, `src/store.ts`, `src/storage-service.ts`, `src/webapp/api.ts`, `src/awards.ts`, `scripts/test-museum.mjs`, `scripts/sim-fishing.mjs` | with 2P |
| **2P Page** | `public/app/*` | with 2B |

- **2B.**
  - `src/gear.ts` as in "License and outing math". `src/store.ts`'s legacy gear pop-ups and `gearLine` keep compiling and keep showing only rod and boat. `sim-fishing.mjs` keeps passing with the new line, and prints the license prices against beans a day.
  - Fishing DO migration 6 and `cast` steps 1 to 4 (poaching is always off here: `castLegality(..., false)`), with `CastReport.castNumber`. `anglerStatus` gains `restDays` and `castsMine`.
  - Store DO migration 7 and the license line in `gearOf`, `offer`, `purchase` and the gear upsert.
  - `castFishing` passes `license: gear ? licenseCasts(gear) : 1` and `poaching: false`. `LAKE_CLOSED_LINES` and the reply rules from "The `/fish` reply".
  - In the API:
    - The gear list adds `"license"`, with the per-tier pitch.
    - `state.license`, and `day.castToday` from `castsMine`.
    - The tide chart's spot and ★ use `restDays`. `restedOn` becomes the weekday `RESTED_AFTER_DAYS − restDays` days ahead, rounded up.
    - `buy` accepts `"license"` and reports `{ kind: "buy", item: "license", ... }`.
  - `awards.ts`: `castNumber` on cast events, the `castNumber === 1` rule in `statUpdates`, `"license"` in the buy item union.
  - `test-museum.mjs`: a second cast the same day doesn't reset or advance the streak, and the existing fixtures pass `castNumber: 1`.
  - DoD:
    - A license-1 player's day plays exactly as today, apart from the softer wait factor.
    - A license-2 player gets a second, deeper cast that leaves `lake_days` alone, and a third `/fish` gets today's "already fished" reply.
    - Nothing about licenses shows on the card or in any public reply.
- **2P.**
  - The license gear row's sub reads "1 of 2 used today · Upgrade to Angler's license: 3 casts a day" (top tier: "1 of 4 used today · Top of the line"), from `state.license` and the gear row.
  - The dawn line's "next cast" follows `day.castToday` as before.
  - Mock: the license line in fixture gear; `&license=0..3` sets the tier; `license.used` goes up with a mock "cast" (no mock cast endpoint, so `&used=N`).
  - DoD: it reads well at 375px and `node --check` passes.

### Slice 3: the warden

| Package | Owns | Runs |
|---|---|---|
| **3F Filter** | `src/durable-objects/fishing.ts`, `src/storage-service.ts`, `src/store.ts`, `src/pet.ts`, `src/webapp/api.ts` | with 3S and 3P |
| **3S Money** | `src/durable-objects/store.ts` | with 3F and 3P |
| **3P Page** | `public/app/*` | with 3F and 3S |
| **3W Warden engine** | takes over `src/durable-objects/fishing.ts` and `src/storage-service.ts`; adds `src/warden.ts` (new), `src/features.ts`, `src/bot.ts` | after 3F and 3S |
| **3C Callers** | takes over `src/store.ts` and `src/webapp/api.ts`; adds `src/fishing.ts` | after 3W |

- **3F.**
  - Fishing DO migration 7. `FishFilter` and the required filter on `takeFish`, `takeFishById` and `bucket`, with the `POACHED` / `LEGAL` reasons. `returnFish` also restores `donated` (a fix: the museum's give-back depends on it). The legal-only museum queries.
  - The wrappers. Every existing caller passes `"legal"`: `store.ts` (three places), `pet.ts` (one), `api.ts` (sell, donate, state).
  - `sellCaught` treats `POACHED` like `GONE` for now (3C makes it the pop-up).
  - Nothing is poached yet, so behavior is unchanged.
  - DoD: tsc clean; grep shows no call without a filter.
- **3S.**
  - Store DO migration 8: `collectFine`, `debt`, and debts taken inside `sellFish` and `sellJunk` in the same synchronous step as the payout, with the new result fields.
  - DoD: a hand-run (write it in your report) of a 🫘40 fine against a 🫘6 wallet leaves 🫘0 and owes 34. A 🫘30 sale then pays 🫘0 into the wallet, `debtPaid` 30, owed 4. The next 🫘10 sale pays 6 with `debtCleared`. A retried `collectFine` charges nothing. A 🫘500 fine against an empty wallet with 🫘150 owed adds 50 (debt 🫘200) and forgives 450.
- **3P.**
  - `state.warden.line` replaces the dawn line while present.
  - `state.notices` show as quiet lines at the top of the General Store, once (the server already marks them seen).
  - `state.nudge` is a quiet line under the license row.
  - `state.debt > 0` shows "🧾 You owe the warden 🫘12. It comes out of your sales." under the balance.
  - Sale notices add "The warden took 🫘12 toward your fine." from `debtPaid`, and "That's your fine paid off." from `debtCleared`.
  - Mock: `&hot=1`, `&notice=trail_lost|intro|bounty|false_report`, `&debt=12`, `&nudge=1`.
- **3W.**
  - Fishing DO migration 8 and `cast` steps 5 to 8.
  - `commitOffense`, `wardenHears`, `recordArrestMessage`, `resolveArrest`, `wardenView`, `poachedSellTap`, `addMustache`, `takeNotices`, `addNotice`, the alarm with every timer kind but `tip_expiry`, and `scheduleAlarm`.
  - All of `src/warden.ts` (museum events and bounties are no-ops until slices 5 and 6).
  - `features.ts`: the `crime` key and `crimeOn`.
  - `bot.ts`: `wardenHook` right after `FeatureControlComposer`, and the `WardenComposer` gate next to the store's.
  - The wrappers for all of it.
  - DoD:
    - With poaching off, nothing changes and `wardenHears` is never called.
    - A unit-style walk-through in your report: first poach free, second poach hot, a message rolls, an arrest posts with both buttons, Pay seizes, fines (through `collectFine`), suspends, and edits the message.
    - The alarm defaults an untapped arrest to Pay after an hour, and a quiet window ends in a `trail_lost` notice.
- **3C.**
  - `fishing.ts`: `crime: crimeOn(flags)` on the cast, no `cast` museum event on a poached cast, and the nudge line.
  - `store.ts`: the `POACHED` pop-up and the debt lines in pop-ups.
  - `api.ts`: `license.suspendedUntil`, `warden`, `notices` (rendered with `NOTICE_LINES`), `nudge`, `debt`, and `debtPaid` / `debtCleared` on sell and junk responses.
  - DoD: a poached cast's reply is byte-for-byte the same shape as a legal one's (same lines, same button).

### Slice 4: the black market

| Package | Owns | Runs |
|---|---|---|
| **4V Venue** | `src/durable-objects/store.ts`, `src/storage-service.ts`, `src/fishing.ts`, `src/store.ts`, `src/webapp/api.ts` | with 4P |
| **4P Page and link** | `public/app/*`, `src/webapp/store-link.ts`, `scripts/test-webapp.mjs` | with 4V |
| **4M Market** | takes over `src/webapp/api.ts` and `src/storage-service.ts`; adds `src/pet.ts`, `src/durable-objects/fishing.ts` if needed | after 4V |

- **4V.**
  - Store DO migration 9, `SaleVenue` on `quoteFish`, `quoteFishes` and `sellFish`, `sellFish` at the fence (one fish a visit, priced with `fencePrice`), the fence ledger and demand, and `fenceDemand`.
  - The wrappers. Every existing caller passes `{ kind: "store" }`: `fishing.ts` (`sellButton`), `store.ts` (`sell`), `api.ts` (state quotes, sell).
  - DoD: General Store prices and sales are unchanged, and a fence sale never shows on the card.
- **4P.**
  - `PLACES` with `visible`, the Black Market place in `index.html` and `app.js`:
    - The header, then the `blackMarket.lines` as quiet notes.
    - The 🌙 Stash: rows like the bucket, with quotes.
    - Selecting a Stash fish shows chips "💰 Fence it" (the default) and one "🍽️ Feed <name>" per pet. The bottom button does the chip's action: `POST /app/api/fence` with `{ fishId }`, or `POST /app/api/feed` with the pet. The warden rolls once per visit, and a visit is one fish, so every fish sold while hot is its own roll. There is no "Fence all" row. The museum's case donation offers Stash fish, so the Stash has no Donate chip; it keeps the "🏛️ Wanted" mark.
    - Goods: a 🥸 Fake mustache row, "Your next 5 messages go unnoticed" (with "3 left" when some are), bought with `POST /app/api/buy { item: "mustache" }`.
    - An empty Stash says "Nothing to move."
  - `store-link.ts`: the `b` code. `test-webapp.mjs`: a black-market round trip, and an unknown code is still `MALFORMED`.
  - Mock: `&bm=1` unlocks with three Stash fish, two pets, faked fence (`note` on every third sale), feed and mustache responses.
- **4M.**
  - `pet.ts`: `feedPetFish`, used by `handleButton`.
  - `api.ts`:
    - `state.blackMarket`, from `getWardenView`, `getFishBucket(..., "poached")`, `quoteFishes(..., { kind: "fence", heat })`, `getFenceDemand` and `getPet`.
    - `POST /app/api/fence` and `POST /app/api/feed`.
    - The mustache branch of `buy`.
    - The 404 rule on all of it.
  - If `wardenView` needs anything more for this, add it in the Fishing DO and say so.
  - DoD:
    - A locked viewer's state has `blackMarket: null`, and all three endpoints answer 404.
    - An unlocked viewer fences a fish at a higher price while hot, and the warden rolls ×2 for it. Fencing three fish in one call rolls once.
    - Feeding from the Stash leaves the bucket alone.

### Slice 5: the tip line

| Package | Owns | Runs |
|---|---|---|
| **5T Tips backend** | `src/durable-objects/fishing.ts`, `src/durable-objects/store.ts`, `src/warden.ts`, `src/storage-service.ts`, `src/webapp/api.ts` | with 5P |
| **5P Page** | `public/app/*` | with 5T |

- **5T.**
  - Fishing DO migration 9: `tip`, the `tip_expiry` timer, `correctTips` in every roll, `tips` in `ArrestResolution`, and `tippedToday` in `wardenView`.
  - Store DO migration 10 and `payBounty`.
  - `warden.ts`: bounty shares in `settleArrest`, and the `false_report` effect.
  - `api.ts`: `state.tipLine` and `POST /app/api/tip`.
  - DoD:
    - A correct tip rolls at once and doubles later rolls.
    - A bust while a tip is active pays the tipster 25% of the fine with a private notice.
    - A wrong tip fines 🫘10 at expiry (8 awake hours later), never at once.
    - The answer is the same text for right and wrong tips.
- **5P.**
  - A 📞 Call the warden section in the General Store, under Message in a bottle.
  - Candidate chips by name. The bottom button reads "Call in a tip on Dan". The notice is the server's `message`.
  - Closed states: "You already called today." / "Catch a fish to use the tip line."
  - Mock: `&tip=1` (open with four candidates), `&tip=used`, `&tip=off`.

### Slice 6: lawless awards, the private flag, the Black Book, and the evidence room

| Package | Owns | Runs |
|---|---|---|
| **6A Awards data** | `src/awards.ts`, `src/museum-catalogue.ts`, `scripts/test-museum.mjs` | with 6P |
| **6P Page** | `public/app/*` | with 6A |
| **6M Museum DO** | `src/durable-objects/museum.ts`, `src/museum-events.ts`, `src/museum.ts`, `src/storage-service.ts`, `src/webapp/api.ts`, `src/fishing.ts`, `src/durable-objects/fishing.ts` (only `mostWanted`) | after 6A |
| **6R Reporting** | takes over `src/storage-service.ts`, `src/webapp/api.ts`, `src/fishing.ts` and `src/durable-objects/fishing.ts`; adds `src/warden.ts`, `src/store.ts` | after 6M |

- **6A.**
  - Everything under "The museum" for `awards.ts`: the group, `private`, the events, the counters, the trophies table, `ARREST_DETAIL`, the 🦹 title, and `AWARDS_VERSION = 2`.
  - `museum-catalogue.ts` only if `describeAward` needs it.
  - `test-museum.mjs` additions:
    - Every lawless trophy is earnable from its events.
    - No private award is an honor or secret.
    - `long_arm`'s first is an event.
    - `BACKFILL_SETS` is unchanged.
    - Lawless counters are forward-only.
    - A poach event moves no legal counter.
- **6M.**
  - `MuseumView`, `LiveTitle`, the new `state` / `trophies` / `setFlair` / `flairFor` signatures, `trophyCase`'s one rule, `TrophyEntry.group`, the arrest detail in `record()`, and Most Decorated without private awards.
  - `museum-events.ts`: `publicLines`, `liveTitles`, and the catch-firsts filter in `backfillParts`.
  - `museum.ts`: `/trophies` without lawless.
  - `storage-service.ts`: the four museum wrappers with their final signatures (`getMuseumState`, `getTrophies`, `setMuseumFlair`, `getMuseumFlair`).
  - Their callers, and nothing else in those files:
    - `api.ts`: `museumSources` passes `{ lawless: wardenView.unlocked, live }`, and `pinFlair` and the leaderboard flair pass `live`, where `live = await liveTitles(storage, chatId, flags)`.
    - `fishing.ts`: `flair()` passes `live`.
  - The Fishing DO's `mostWanted()` and the `getMostWanted` wrapper, which `liveTitles` calls.
  - DoD: `/trophies` never lists a lawless trophy. *(11-30: lawless trophies can be pinned.)*
- **6R.**
  - Fishing DO: `blackBook`, `evidenceRoom`, and `cleanDays` on the cast result.
  - Report every new event:
    - `poach` from `fishing.ts`.
    - `fence` and `evidence_fed` from the API.
    - `arrest`, `bust_choice`, `trail_lost`, `tip_hit`, `false_report` and `fine_cleared` from `warden.ts`.
    - `fine_cleared` also from `store.ts` and the API sale paths, when `debtCleared`.
  - Honor posts go out with `postMuseumNews`.
  - `/fish` uses `publicLines`.
  - `museumJson` adds `group`, `blackBook` and `evidence`, with the `getBlackBook` and `getEvidenceRoom` wrappers.
  - DoD:
    - The first arrest posts the honor.
    - Poached fish never reach the record wall, legal trophies or the champion, and do reach the Black Book.
    - A lawless trophy earned in the chat appears only on its owner's page.
- **6P.**
  - The Museum shows lawless trophies as their own group after the rest, under "🦹 Lawless", only when present.
  - 📕 Black Book after the record wall: "🐟 tuna · 248.0 lb · Nov 28", no names.
  - 🗄️ Evidence room after that: "🐟 32.1 lb pike · Seized from Dan, Nov 28".
  - Both are hidden when empty.
  - Mock: `&bm=1` adds lawless trophies, a Black Book and evidence.

## Orchestration (not for workers)

1. **Order:** slice 1 (1A, 1W, 1L together, then 1T), then slices 2 to 6 in order, each as its table says. Don't start a slice until the one before it has passed review.
2. **Between packages and slices:**
   - Run every check yourself (tsc, `test:webapp`, `test:museum`, `sim:fishing`, `test:poaching`, `node --check`).
   - Read the diff against this brief's contracts: names, signatures, migration numbers, filters and venues on every caller, no `await` between a DO read and its write, no runtime imports in the pure modules, nothing secret in the state JSON, no lawless or poached detail on a public surface.
   - Check that no worker reverted something the owner changed: `git diff` should show only that package's files.
   - Fix small deviations directly, or send the package back with the exact contract line.
3. **Sim:** after slice 1, read the `sim-poaching` table with the owner. Retune guesses in `WARDEN` / `FISHING_CONFIG` before slice 3 builds on them.
4. **Docs**, after slice 6: README (the `crime` switch row, licenses in the store row, the black market, the tip line, the lawless trophies, `npm run test:poaching` in the checks) and release notes. Commit only when the user asks: on the `poaching` branch, never on `main`; check the branch first.
5. **Dev deploy and UI test** (`npm run deploy:dev`, which stamps the page assets), (crime is on by default):
   - [ ] Buy a Fishing license in the page. The card shows nothing. A second `/fish` is deeper and the lake line count doesn't move. A third is refused (poaching off), then poached once crime is on. A 7th is `LAKE_CLOSED`.
   - [ ] First poach: no hot line. The page shows the intro notice and the Black Market pill. Sell on that `/fish` reply gives the intro pop-up once, then the refused line.
   - [ ] Second poach: the hot line replaces the sunrise line. A message within 5 minutes never rolls. Messages after that sometimes do (temporarily raise `K_MSG` on dev to see it). A reaction arrest replies to the reacted message. A "40 lb pike" message quotes back.
   - [ ] Arrest: someone else's tap says it isn't theirs. Pay seizes, fines, and suspends ("1 of 1 used today"). The message edits. A 🫘6 wallet leaves a debt that the next sale takes, with the line in its pop-up.
   - [ ] Run: success puts you on the run (no Run button next time). Failure is Pay. An untapped arrest pays itself after an hour.
   - [ ] Silence through the window: "🌅 The warden lost your trail." once.
   - [ ] Fence while hot pays more and can end in a fresh-post arrest. Demand drops for the next fence sale. Feed it to a pet leaves the bucket alone. The mustache silences 5 messages.
   - [ ] Tip line: a right tip and a wrong tip answer the same. The wrong one fines 🫘10 at expiry. A bust pays the tipster a bounty notice.
   - [ ] Museum: lawless trophies only on the poacher's page. `/trophies` clean. The first arrest honor posted. Black Book without names. Evidence room with names. 🦹 Most Wanted pinnable and showing on `/fishing`.
   - [ ] With poaching off: no rolls, no Black Market, no tip line. Licenses still work.
   - [ ] The page at 375px, light and dark.
6. **Prod**, only when the user asks: deploy, then flip `poaching` on per chat.

## Questions for the owner

Each one is decided as written above. Say if you want it changed.

1. **A hard cap of 6 casts a day** for everyone. `/fish` refuses the 7th the same way whatever the license, so the refusal gives nothing away.
2. **`crime` defaults on.** The owner can flip it off per chat with `/features crime off`.
3. **Fine:** 1× the beans fenced since the last bust, plus 0.5× per prior (priors capped at 3), with a floor of 🫘10 (+10 per prior), so a bust always costs something. What the wallet can't cover is owed up to 🫘200 in all, and the rest is forgiven. The bounty is 25% of the *assessed* fine, paid at once and minted, not taken from what the poacher manages to pay.
4. **Suspension** is the rest of today plus 5 / 10 / 20 / 30 fishing days by priors (capped at 3), with 1 legal cast a day and **no poaching** (tuned 11-29: with the fine capped, it's what deters a habit).
5. **A patrol is a roll at ×6,** not a sure arrest. Patrols only run at wanted and above, never during your own hot window, and the first is scheduled from the window's end.
6. **A second poach restarts the hot window** (the plan's open question), and resets the "minutes since" clock for Couldn't Help It.
7. **Losing the trail takes heat to 0.7×** (was 0.5×, tuned 11-29 so a habit's heat builds up and patrols find it, while one outing's doesn't).
8. **Lawless trophies can't be pinned** *(superseded 11-30: they can, as a brag; they stay private otherwise)*. 🦹 Most Wanted can, as the plan's dare. The "pinned Most Wanted makes the fence pay 10% more" idea is left out.
9. **The monthly champion is legal-only,** like the record wall *(superseded 11-30: records are records)*. The `/fishing` leaderboard includes poached fish.
10. **The Black Book (no names) and the Evidence room (names) are public** to everyone with the museum, poaching on.
11. **The mustache also covers reactions,** and buying more stacks.
12. **Feeding from the Stash posts nothing in the chat,** not even an overfed shout.
13. **A poached cast reports no legal museum event,** even when it comes up junk, so junk from a poached cast doesn't count toward junk trophies.
14. **Ledger reasons:** fence sales are `fence`. The mustache and licenses are plain `buy` rows (sources `mustache`, `license`) so the existing charge and refund path works. The card and legal trophies exclude them by source.
15. **The awake window takes the clock as an argument** (`awakeWindow(EASTERN_CLOCK)`), because Node can't load a module with runtime imports. The stock market switches to it with no behavior change.
16. **The page nudge** repeats the `/fish` nudge line on the day you got one, rather than rolling its own.
17. **A tip on someone on the run counts as correct.** Tipsters must be on the leaderboard and can't tip themselves.
18. **`PLACES`' `available` is renamed `visible`,** to match the plan.
19. **Found while reading:** `Fishing.returnFish` only restores `eaten` / `sold`, so a museum donation that's turned down never goes back in the bucket. 3F fixes it.
20. **Notices** (intro, trail lost, bounty, false report) are one-time lines at the top of the General Store, marked seen when the page loads them.
