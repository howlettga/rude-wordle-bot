# Spoilage, coolers, pet status, medicine, and rat poison: execution plan

The design is `docs/spoilage-plan.md`, and it is final. This brief turns it into contracts and work packages. It ships in the same prod release as crime (`docs/poaching-execution.md`, the `crime` branch it sits on), so it assumes everything crime built.

In short: fish go off. Fresh for 2 days, then ripe (worth less) until day 6, then rotten (🫘1, and no food). A 🧊 cooler line slows the clock, for the bucket, the Stash and the dock alike. A pet keeps its two meters and gains a status: 🤢 Sick (a rotten fish: meters drain faster for 12 hours) or, for a poisoned pet, a worse one that lasts until someone buys 💊 medicine. Both look like "🤢 Sick" on the card, and nothing is posted when it starts. ☠️ Rat poison is a Black Market good: lace a Stash fish, feed it to a pet from the page, and the pet gets sick an hour or three later. Poisoning is a new crime, "against the chat", with a feed ban on top of the usual fine. A public action taken in the store page now shows on the `/store` card, and one taken on the pet card shows on the pet card.

This is the brief for each implementation worker. Read **Context**, **Game rules**, **Rules for every worker**, and **Contracts** in full, then do only your own work package. Every package in slice N can assume slices 1 to N−1 are merged and match this brief.

## Context

Everything below is as of the `spoilage` branch (on top of `crime`). Check the numbers against the files before you build on them.

- **Pets, pure:** `src/pet-config.ts` (`PET_CONFIG`, `PET_FUND`, `foodForFish`, `PET_FOODS`, plays and tricks; no imports) and `src/pet-math.ts` (`PetMeters`, `advanceMeters(m, now)`, `petFate(m)`, `PetFate = { cause: "starved" | "ran_away"; at } | null`). **`pet-math.ts` has a runtime import** (`./pet-config.js`), so Node can't load it. Meters are lazy: a snapshot "as of `at`", advanced on every settle. Food empties in `HOURS_TO_STARVE` 72 h, mood in `HOURS_TO_MISERABLE` 96 h (×`HUNGRY_MOOD_DECAY_MULTIPLIER` 2 below `HUNGRY_BELOW` 25 food). `STARVE_AFTER_EMPTY_HOURS` 24 and `RUN_AWAY_AFTER_MISERABLE_HOURS` 48 are measured from `foodEmptySince` / `moodEmptySince`.
- **Pet DO** (`src/durable-objects/pet.ts`, migrations to **version 6**): table `pets` (`food`, `mood`, `updated_at`, `food_empty_since`, `mood_empty_since`, `frozen_at`, `last_fed_by`, `last_fed_at`, `last_petted_by`, `last_petted_at`, `last_action`, `last_action_by`, `last_action_food`, `last_action_trick`, `died_at`, `cause`) and `caretakers` (`feeds`, `pets`, `plays`, `last_*_at`, the per-person cooldowns). `interact({ petId, action, userId, firstName, feedAmount })` settles that one pet (`settleOne`), checks the cooldown, feeds (`OVERFED_AT` makes it throw up), writes and returns `PetInteractResult` (`OK | OVERFED | COOLDOWN | GONE | KILLED | STALE`). `settle` / `settleOne` / `projectMeters` (shifts a frozen pet's timestamps) / `petFate` are where a pet dies on its own, with `cause` `PetDeathCause = "starved" | "ran_away" | "put_down" | "overfed" | "car_crash"`. `PetStatus` is the existing **card data** interface (name, species, food, mood, `lastAction`...). **Do not confuse it with the new status**: the new type is `PetStatusId`, and the new field on `PetStatus` is `status: PetStatusId`. `PetEulogy` is returned once per death.
- **The pet card** (`src/pet.ts`): `formatCard`, `formatSummary`, `cardKeyboard(pet, fishFeeding, allPets)`, `actionPopup`, `lastActionLine`, `formatEulogy`, `CAUSE_LABELS`, `PetComposer.handleButton` (feed takes a fish with `takeFish(..., "legal")`, then `feedPetFish`), `postPetEulogies(api, chatId, eulogies)`, and the exported `feedPetFish(storage, chatId, { petId, userId, firstName, fish })`, which `interact`s with `foodForFish(fish.weight)` and gives the fish back unless the result is `OK` or `OVERFED`. The page's `POST /app/api/feed` uses the same helper.
- **Fishing DO** (`src/durable-objects/fishing.ts`, migrations to **version 14**): `catches` (`caught_at` is SQLite text `datetime('now')`, UTC; `owner_id`, `status`, `poached`, `stolen`, `packed`, `dock_until`). The Stash is `poached = 1 OR stolen = 1`, the bucket the rest (`fishKind(filter)`, `FishFilter = "legal" | "poached"`). `takeFish(userId, size, usedFor, use, filter)` and `takeFishById(..., filter, fence?)` return `HeldFish { id, species, emoji, weight }`; `bucket(userId, filter)` returns `BucketFish { ..., daysHeld, held }`. `returnFish`, `bust()` (seizes `(poached = 1 OR stolen = 1)` for `penalty.seize === "poached_fish"`, restores stolen fish to their angler, sets suspension), `commitOffense(userId, firstName, offense, context, now, dayNumber)`, `recordCrime` (the `crime_months` table), `crimeBlotter(month)` (`CrimeTotals { poached, stolen, arrests, getaways, tips }`), `wardenView(userId)` (`WardenView`), `steal`, `packUp`, `alarm`. `AGAINST_PLAYER_RULES` and `offenseIsFree` drive the category rules.
- **Store DO** (`src/durable-objects/store.ts`, migrations to **version 10**): `gear` (`rod`, `boat`, `license`, `worms`, `chart_until`), `ledger` (`reason` `sale | buy | refund | fine | fence | bounty`, unique per `(source, item_id)` for sale, fine, fence, bounty), `wallets`. `card()` builds `StoreCard.lastActivity` from **ledger rows** (`sale/fish`, `buy` of `rod` / `boat`, and un-refunded `bottle` / `fund`). The one sell path is `sellFish` → `sell` → `sellNow(input)` (both venues, `SaleVenue = { kind: "store" } | { kind: "fence"; heat }`), priced by `pricer(chatId)` and `fencePrice`; `quoteFish(chatId, fish, venue)` / `quoteFishes` use the private `quoter`. `purchase()` buys a gear tier one at a time (`offer`, `GEAR_LINES`), `charge()` / `debit()` / `refund()` are the non-gear purchases, `fines`, `fence_days`.
- **Gear, pure** (`src/gear.ts`, no imports): `GEAR_LINES` (`rod`, `boat`, `license`), `GearLine`, `GearTier { name, price, effect, pitch? }`, `WORMS`, `TIDE_CHART_ITEM`, `MUSTACHE_ITEM = { emoji, name, price: 15, messages: 5 }`, `AnglerGear { rod, boat, license, worms }`, `STARTER_GEAR`, `licenseCasts`, `castGear`. `StoreItem = GearLine | "worms"` in the Store DO.
- **Crime, pure** (`src/warden-math.ts`, only type imports): `WARDEN` (a typed `WardenConfig`, patched by the sim), `OFFENSES: Record<OffenseId, OffenseDef>` for `"poaching" | "theft"`, `OffenseCategory = "nature" | "player"`, `CATEGORY_RULES` (`freeFirst`, `victimTipCatches`, `fenceHoldWhileHot`, `restitution`), `SHARED_PENALTY`, `FineBase = { flat }`, `chargeFine`. `src/warden-lines.ts`: `ARREST_LINES: Record<OffenseId, Record<ArrestLineKey, readonly string[]>>` (poaching and theft share `ANONYMOUS_ARREST_LINES`), `NOTICE_LINES`, `FENCE_LINES`, `FEED_LINES`, `PAY_POPUP`. `src/warden.ts` (Worker glue): `settleArrest`, `collectBust`, `postArrest`, `WardenComposer`.
- **The page API** (`src/webapp/api.ts`): `getState` (bucket with `quote`, `daysHeld`, `wanted`; `gear`; `pets`; `blackMarket` for an unlocked viewer with `stash`, `lines`, `mustache`), `getMuseum`, `sell`, `buy` (`rod | boat | license | worms | mustache`, `buyMustache`), `donate`, `fence`, `feedFish` (`takeOwnFish`, `feedPetFish`), `callInTip`, `refreshLatestCard(session)`, `marketView(session)` (the 404 rule), `crimeBlotter`, `reportToMuseum`. Page: `public/app/app.js` (`PLACES`, `row()`, `renderBucket`, `renderStash`, `renderGoods`, `renderGear`, `syncFishChips` / `buildFishChips`, `feedAction`, `blackMarketAction`, `normalize*`, mock mode `/app/?mock=1` with `mockState()` / `mockApi()`).
- **Museum:** `src/awards.ts` (pure; `AWARDS_VERSION = 2`; `MuseumEvent` incl. `{ kind: "feed" }`; `statUpdates` with `from("pet:1")` for backfilled counters and `forward(...)` for forward-only ones; `lawless(...)` helper; groups `pet`, `lawless`), `src/museum-catalogue.ts`, `src/museum-events.ts` (`recordMuseumEvent`, `trophyLines`, `postMuseumNews`), Museum DO (migrations at 1; `BACKFILL_SETS` unchanged).
- **Wiring:** `StorageService` (`src/storage-service.ts`, one-line wrappers onto the DOs), `src/features.ts` (`crimeOn(flags)`), `src/bot.ts` (`this.gate("pet", new PetComposer(...), /^pet:/)`), `src/eastern-time.ts` (no imports; `EASTERN_CLOCK`, `easternToUtc`, `formatEasternDate`), `src/awake-hours.ts` (`EasternClock` type).
- **Node scripts** load `.ts` files directly (Node 24 strips types): `scripts/sim-fishing.mjs`, `scripts/test-museum.mjs`, `scripts/test-poaching.mjs`, `scripts/test-webapp.mjs`, `scripts/sim-poaching.mjs` (needs the gitignored export in `scripts/data/fishing-export/`). A module they load can't have runtime imports, because `./x.js` doesn't resolve to `x.ts` under Node. `import type` is fine.

## Architecture and data model

Read this before the contracts. Every contract below follows these rules, and a worker who hits a case they don't cover should stop and report it rather than invent a new pattern.

**Who owns what.** Each fact has exactly one home. Nobody keeps a copy of another store's data.

| Data | Owner | Notes |
|---|---|---|
| Fish: catch, holder, `caught_at`, poached / stolen / laced, dock | Fishing DO | `caught_at` is the input to spoilage; the Fishing DO never computes freshness |
| Money, gear (incl. the cooler and its purchase log), `spoilage_since`, held goods (`items`), the store activity log | Store DO | Freshness is computed here because it needs the holder's cooler history, and applied in the one price function |
| Pet meters, status timeline, caretaking facts, poisonings | Pet DO | The status is two stored times, never a string |
| Heat, crimes, arrests, warden effects (mustache charges, feed ban) | Fishing DO (warden) | An *effect* the warden applies on its own hot path (every chat message) lives with the warden, so a roll never calls another DO |
| Rules and numbers | pure modules | `spoilage.ts`, `pet-status.ts`, `pet-config.ts`, `gear.ts`, `warden-math.ts`: no storage, no runtime imports |

**Held goods vs effects.** A *held good* is something you own and spend later: it lives in the Store DO's `items` table (rat poison now; this is the future personal inventory). An *effect* is a charge consumed by another system's hot path: it lives with that system (the mustache's message count is in the warden row). Medicine is neither: it is used the moment it is bought. `ItemDef.delivery` says which (see Contracts), so moving medicine into the inventory later is a registry change plus one endpoint, not a redesign.

**Facts vs display.** A store records *facts* wherever an action happens; only the *display line* depends on the place. For pets: meters, `last_fed_by` / `last_fed_at` and `caretakers` are facts; `last_action*` is the pet card's display line. For the store: the ledger is the money fact; `store_activity` is the `/store` card's display line. Never skip a fact to hide an action; hide it by choosing which display line it goes on.

**Derived, not stored.** Freshness, a pet's current status, and a fish's spoil age are computed on read from stored inputs (times, the cooler log, the timeline). Nothing stores "this fish is ripe". This keeps tuning a constant retroactive and leaves no state to drift.

- **Spoil age is the current holder's:** a fish's age is always the integral over its whole held life, since the later of its catch and `spoilage_since`, of the **current holder's** cooler rate at each moment.
- **Holder changes recompute the history:** a stolen fish is aged under the thief's cooler history, and a fish returned to its angler under the angler's again.
- **Accepted simplification:** steals are rare, and storing per-holder segments would need cross-DO writes on every cooler purchase.

**Cross-DO actions are sagas.** An action that touches two DOs does its writes in order. The Worker undoes the earlier one if a later one refuses or throws. Every undo is explicit in the contracts below:

| Action | Steps | Undo on failure |
|---|---|---|
| Feed a fish | take the fish (Fishing), the freshness read (Store), `interact` (Pet), then the poisoning crime (Fishing) and the store activity (Store) | give the fish back |
| Medicine | charge (Store), then `medicate` (Pet) | refund the charge |
| Lace a fish | spend a dose (Store), then `lace` (Fishing) | give the dose back |
| Buy goods | debit and the inventory write in one Store DO step | none needed |

**Accepted inconsistency:** if the poisoning crime write fails after the pet was poisoned, the poisoner escapes the heat. Log it and move on: it's rare, and it fails in the player's favour.

**Ids are forever.** Stored ids (item ids, activity kinds, status ids, death causes, offense ids, award ids, ledger sources) are append-only. Never rename or reuse one.

**Tests at two levels:**
- **Pure rules:** `scripts/test-*.mjs`, run with Node, no Workers runtime.
- **Flows across DOs:** the in-memory harness in `scripts/harness/` (package 1H moves it into the repo), which runs the real DO classes on `node:sqlite` with Telegram stubbed.

Every package whose DoD says "hand-run" adds or extends a scenario there, so the next worker can rerun it.

## Game rules

Every number is a named constant in the module that owns it. "(guess)" means a starting guess for tuning, not an agreed number.

### Spoilage (`src/spoilage.ts`, new; the cooler line in `src/gear.ts`)

| Rule | Constant | Value |
|---|---|---|
| Start (decided: spoilage starts when it's deployed; no configured date) | Store DO `store_settings.spoilage_since` | Epoch seconds, written once by Store migration 11 when the new code first runs in a chat. A fish's age counts from the later of its catch and `spoilage_since`, so fish held at deploy start fresh. Dev only: `env.SPOILAGE_SINCE_OVERRIDE` replaces it |
| Fresh | `SPOILAGE.FRESH_DAYS` | `2`: under 2 days of spoil age is fresh, full value |
| Rotten | `SPOILAGE.ROTTEN_DAYS` | `6`: 6 days and up is rotten |
| Ripe floor | `SPOILAGE.RIPE_FLOOR` | `0.25`: ripe (2 to 6 days) falls linearly from 100% to 25% |
| Rotten sale price | `SPOILAGE.ROTTEN_PRICE` | `1` (🫘1, at either venue) |
| Rotten food | | 0 food, and the pet gets sick |
| Cooler tiers | `GEAR_LINES.cooler.tiers` | 🪣 Bucket 🫘0, effect `1` · 🧊 Cooler 🫘50, `0.5` · ❄️ Ice chest 🫘200, `0.25` · 🥶 Deep freezer 🫘600, `0` (prices are guesses to retune against the 🫘250 license). Effect is the spoil rate. Bought one tier at a time, kept forever, sale days apply |
| Spoil age | `spoilAgeDays` | Time held, each stretch weighted by the cooler rate in force at that moment; the rate starts at the purchase time (a new cooler never refreshes a fish already aging). Stash and dock fish age the same, under the **holder's** cooler (a stolen fish uses the thief's) |
| Museum | | A rotten fish is refused ("The curator holds their nose."). Ripe is fine |
| A bust | | Seizes the Stash whatever its freshness. Stolen fish go back to their angler as they are |

### Pet status (`src/pet-config.ts`)

| Status | Registry | Food drains | Mood drains | Meals fill | Starves after, at 0 food | Ends |
|---|---|---|---|---|---|---|
| 😊 Healthy | `PET_STATUSES.healthy` | `1` | `1` | `1` | `PET_CONFIG.STARVE_AFTER_EMPTY_HOURS` (24 h) | n/a |
| 🤢 Sick | `PET_STATUSES.sick` | `2` | `1.5` | `1` | 24 h | `PET_CONFIG.SICK_HOURS` 12 h after the feed, or medicine |
| ☠️ Poisoned | `PET_STATUSES.poisoned` | `4` | `2` | `0.5` | `PET_CONFIG.POISONED_STARVE_HOURS` 4 h | only medicine, or death |

| Rule | Constant | Value |
|---|---|---|
| Poison takes hold | `PET_CONFIG.POISON_ONSET_HOURS` | `[1, 4]`: a random time 1 to 4 h after the feed (until then the pet is whatever it was) |
| Pets this young can't be poisoned | `PET_CONFIG.POISON_IMMUNE_HOURS` | `24` since adoption: the feed is refused and the fish goes back |
| Worst wins | | Poisoned beats sick. A rotten fish never downgrades a poisoned pet; poison taking hold over a sick pet takes over |
| Death causes | `PetDeathCause` | gains `"sick"` and `"poisoned"`: dying while in that status. Starving and running away stay, and go through the same deadlines, whose starve window reads the status (see `petFate`) |
| Card | `PET_STATUSES[...].cardLabel` | `"🤢 Sick"` for both sick and poisoned. Nothing is posted when a pet gets sick or poisoned. No countdown |
| Eulogies | | Poisoned: "☠️ Bluey died. The vet found rat poison." Sick: "Bluey died sick. Something it ate didn't agree with it." Neither names anybody |

From full food with nobody feeding it, a healthy pet lasts about 96 h (72 + 24), a poisoned one about 22 h (18 + 4).

### Items (`src/gear.ts`, the one registry `ITEMS`)

| Item | Place | Price | Per buy | Limit | On sale days |
|---|---|---|---|---|---|
| 💊 Medicine (`medicine`) | General Store | 🫘50 | used on a pet in the same step (`delivery: "use_now"`) | none | yes |
| 🥸 Fake mustache (`mustache`) | Black Market | 🫘15 | 5 messages (`delivery: "effect"`, the warden row) | none, stacks | never |
| ☠️ Rat poison (`rat_poison`) | Black Market | 🫘20 | 1 dose (`delivery: "inventory"`, the Store DO's `items`) | `everyDays: 7`: at most one buy per person in any 7 days | never |

Medicine on a pet that looks healthy is refused (nothing charged). It cures the status the pet is in right now.

### Poisoning (`src/warden-math.ts`)

| Rule | Constant | Value |
|---|---|---|
| Heat | `WARDEN.POISON_HEAT` | `6` (guess): one poisoning makes you wanted (floor 3, most wanted 8) |
| Feed ban after a bust | `WARDEN.POISON_FEED_BAN_DAYS` | `7` real days from the bust, read from `OFFENSES.poisoning.penalty.feedBanDays` |
| Category | `OffenseCategory` `"chat"` | never free, no victim tip, no restitution, no fence hold (`CATEGORY_RULES.chat`) |
| Seized on a bust | `penalty.seizeItems` | the Stash (including laced fish) and unused rat poison |
| Tips | `tipCorrect: "watched"` | a tip on the poisoner is correct while they're hot, as for any crime |
| Arrest and penalty lines | | The same anonymous lines as poaching and theft: the chat is never told it was poison |
| Laced fish | | Only Stash fish off the dock can be laced. A laced fish can only be fed, never fenced, sold, donated, or stolen |

### Where an action shows up (decided 11-30)

| Action | Card it shows on |
|---|---|
| Sale (store venue), rod or boat upgrade, bottle thrown, fund donation | `/store` card (as today) |
| Feeding a pet from the page (a bucket or Stash fish, shown the same), a museum donation from the page, giving medicine from the page | `/store` card |
| Feed, Pet, Play, Give medicine on the pet card | the pet card's last-action line (as today) |
| Fencing, buying poison or a mustache, lacing, a cooler, a license, worms, the tide chart | no card |

**Facts vs display.** The Pet DO keeps two kinds of feed data. **Facts** are true wherever the feed happened: the meters, `pets.last_fed_by` / `last_fed_at` (used by the starved eulogy, "Last fed by X, 3h before the end") and `caretakers` (feeds, cooldowns, the museum's counts). **Display** is the pet card's action line, the `pets.last_action*` columns. A feed from the page updates every fact, and leaves the display columns alone; its display goes on the `/store` card through `recordStoreActivity`. A pet that dies `poisoned` gets a eulogy with no "last fed by" line (`formatEulogy` skips it for that cause), so the eulogy never points at a poisoner. The poisoner's Stash feed appears on the store card as an ordinary feed: an intended clue for the tip line.

## Rules for every worker

- Touch **only the files your package owns**. If you need a change elsewhere, stop and report it.
- Don't commit, push, deploy, set secrets or webhooks, or touch `.dev.vars`, `README.md`, `RELEASE_NOTES.md`, or `TODO.txt`.
- The owner edits files mid-session. **Never rebuild a file from `git HEAD`, never `git checkout` or `git restore` a file, and never revert a change you didn't make.** Edit in place. If a file differs from what this brief describes, keep what's there and report it.
- Don't run prettier. Match the surrounding style and comment voice, about 130-character lines.
- TypeScript is strict (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`). Relative imports end in `.js`.
- Modules Node loads directly keep **no runtime imports** (`import type` is fine): `src/fishing-math.ts`, `src/gear.ts`, `src/store-math.ts`, `src/fishing-lines.ts`, `src/pet-config.ts`, `src/bottles.ts`, `src/awards.ts`, `src/collections.ts`, `src/eastern-time.ts`, `src/awake-hours.ts`, `src/warden-math.ts`, `src/warden-lines.ts`, `src/webapp/store-link.ts`, `src/webapp/init-data.ts`, and the new `src/spoilage.ts` and `src/pet-status.ts`. `src/pet-math.ts` is **not** one of them: it imports `PET_RULES` and binds it (see Contracts).
- No `await` between a Durable Object's read and the write that depends on it. A DO method that decides something does it all synchronously, then returns.
- Randomness is injected: pure functions take `random: () => number` (default `Math.random`). DO methods pass `Math.random`. Tests pass a seeded one.
- Every DO migration is a new `if (version < N)` block with the exact version number below. Never edit an old block.
- Ids that get stored (offense ids, award ids, stat keys, ledger sources, item ids, activity kinds, status ids, death causes, cooler tiers) are never renamed.
- Everything secret stays server-side and only for its viewer: laced marks, poison doses, the real status (the page only ever sees `sick: boolean`), feed bans. No public reply, post, or JSON for another viewer mentions poison.
- `textContent` only in the page, 🫘 as the currency sign, theme variables, fits 375px, `normalize()` copies every new block defensively.
- Before reporting, run all of these and fix anything you caused:
  - `npx tsc --noEmit -p .`
  - `npm run test:webapp`
  - `npm run test:museum`
  - `npm run test:poaching`
  - `npm run -s sim:fishing`
  - `node --check public/app/app.js`
  - `npm run test:spoilage` and `npm run test:pets` (from the moment 1S / 1P add them; `package.json` gets the two script entries in package 1T, so before 1T run them as `node scripts/test-spoilage.mjs` / `node scripts/test-pets.mjs`)
  - `npm run test:flows` (from the moment 1H adds it): the in-memory DO flows. A DoD that says "hand-run" means a scenario in `scripts/harness/flows/`, committed with the package, never a throwaway script.
- A package's DoD may name a **permitted tsc break** (a call site a later package in the same slice updates). Nothing else may be broken.
- Packages are sized for one Sonnet worker. Do your package and stop.
- Finish with a short report: files changed, check results, and any deviation from a contract with the reason.

## Contracts

### `src/spoilage.ts` (new, pure, slice 1)

No runtime imports (the chat's spoilage start comes in as an argument, `spoilingSince`, read by the Store DO).

```ts
export interface SpoilageConfig { FRESH_DAYS: number; ROTTEN_DAYS: number; RIPE_FLOOR: number; ROTTEN_PRICE: number }
export const SPOILAGE: SpoilageConfig = { FRESH_DAYS: 2, ROTTEN_DAYS: 6, RIPE_FLOOR: 0.25, ROTTEN_PRICE: 1 };
// Not `as const`: the sim patches these.

export type FreshnessBand = "fresh" | "ripe" | "rotten";
// value: 1 fresh; ripe falls linearly from 1 at FRESH_DAYS to RIPE_FLOOR at ROTTEN_DAYS; rotten 0 (it feeds nothing)
export interface FishFreshness { band: FreshnessBand; value: number }

// A cooler purchase: from `since` (epoch seconds) the owner's tier is `tier`. Ascending by `since`. Before the first row the tier is 0.
export interface CoolerStep { tier: number; since: number }

// Days of spoil age: the integral of rates[tier in force] over [max(caughtAt, spoilingSince), now], in days. 0 if now <= that start.
// spoilingSince: the chat's start, epoch seconds, passed in by the caller (the Store DO's stored `spoilage_since`, or the dev override).
// rates: GEAR_LINES.cooler.tiers' effects (COOLER_RATES in gear.ts); an unknown tier counts as rate 1. Tier 3 has rate 0: never ages.
// history: the owner's cooler log. rates comes last because spoilage.ts can't import gear.ts at runtime.
export function spoilAgeDays(caughtAt: number, now: number, spoilingSince: number, history: readonly CoolerStep[], rates: readonly number[]): number;

export function freshnessOf(ageDays: number): FishFreshness;
export function freshPrice(price: number, freshness: FishFreshness): number; // rotten: ROTTEN_PRICE; else max(1, round(price × value))
export function freshFood(food: number, freshness: FishFreshness): number;   // food × value (0 rotten)
```

### `src/gear.ts` (slice 1)

```ts
export type GearLine = "rod" | "boat" | "license" | "cooler";
// GEAR_LINES.cooler = { emoji: "🧊", pitch: "fish keep longer", tiers: [
//   { name: "Bucket",       price: 0,   effect: 1,    pitch: "fish spoil at the usual speed" },
//   { name: "Cooler",       price: 50,  effect: 0.5,  pitch: "fish spoil half as fast" },
//   { name: "Ice chest",    price: 200, effect: 0.25, pitch: "fish spoil a quarter as fast" },
//   { name: "Deep freezer", price: 600, effect: 0,    pitch: "fish never spoil" } ] }
// GearTier's effect comment gains "cooler: the spoil rate (see spoilAgeDays)".
export interface AnglerGear { rod: number; boat: number; license: number; cooler: number; worms: number }
export const STARTER_GEAR: AnglerGear = { rod: 0, boat: 0, license: 0, cooler: 0, worms: 0 };
export const COOLER_RATES: readonly number[]; // GEAR_LINES.cooler.tiers.map((t) => t.effect)

// ---- The one item registry: what each place sells (the General Store and the Black Market render goods from this list) ----
export type ItemId = "medicine" | "mustache" | "rat_poison";
export type ItemPlace = "store" | "black_market";
export interface ItemDef {
  id: ItemId;
  emoji: string;
  name: string;
  blurb: string;            // one line for the goods row
  price: number;
  place: ItemPlace;         // which page sells it: "black_market" is for an unlocked viewer only
  onSale: boolean;          // the store's sale days take SALE_DISCOUNT off
  // Where a purchase goes (see "Held goods vs effects"):
  //   "inventory": a held good, counted in the Store DO's items table, spent later (rat poison; POST /app/api/buy { item })
  //   "effect":    a charge another system consumes; the Worker hands it over after the debit (the mustache -> addMustache; POST /app/api/buy { item })
  //   "use_now":   bought and used in one step, never held (medicine -> giveMedicine; POST /app/api/medicine)
  delivery: "inventory" | "effect" | "use_now";
  perBuy: number;           // what one purchase gives: 5 messages, 1 dose, 1 use
  everyDays: number | null; // at most one buy per person per this many days (inventory items only; enforced in the Store DO's buyItem)
}
export const ITEMS: Record<ItemId, ItemDef>;
//   medicine:   { emoji: "💊", name: "Medicine",       blurb: "Cures a sick pet",                     price: 50, place: "store",        onSale: true,  delivery: "use_now",   perBuy: 1, everyDays: null }
//   mustache:   { emoji: "🥸", name: "Fake mustache",  blurb: "Your next 5 messages go unnoticed",     price: 15, place: "black_market", onSale: false, delivery: "effect",    perBuy: 5, everyDays: null }
//   rat_poison: { emoji: "☠️", name: "Rat poison",    blurb: "Lace a fish from your Stash",           price: 20, place: "black_market", onSale: false, delivery: "inventory", perBuy: 1, everyDays: 7 }
export function itemsAt(place: ItemPlace): ItemDef[]; // registry order
// Transitional: MUSTACHE_ITEM stays as `{ emoji, name, price, messages: ITEMS.mustache.perBuy }` until slice 3's 3W moves its callers onto ITEMS, then 3W deletes it.
```

`GEAR_LINES.rod|boat|license`, `WORMS`, `TIDE_CHART_ITEM`, `castGear`, `licenseCasts` are unchanged. `StoreItem` in the Store DO (`GearLine | "worms"`) gains `"cooler"` through `GearLine`.

### Pet status: `src/pet-config.ts`, `src/pet-status.ts` (new), `src/pet-math.ts` (slice 1)

**`src/pet-config.ts`** (still no imports) gains:

```ts
// PET_CONFIG gains: SICK_HOURS: 12, POISONED_STARVE_HOURS: 4, POISON_ONSET_HOURS: [1, 4] as const, POISON_IMMUNE_HOURS: 24

export type PetStatusId = "healthy" | "sick" | "poisoned";
export interface PetStatusDef {
  emoji: string;
  cardLabel: string | null;     // "🤢 Sick" for sick AND poisoned; null for healthy
  foodDrain: number;            // × the food rate
  moodDrain: number;            // × the mood rate
  meal: number;                 // × what a feed adds
  starveAfterEmptyHours: number;
}
export const PET_STATUSES: Record<PetStatusId, PetStatusDef>;
//   healthy:  { emoji: "😊", cardLabel: null,        foodDrain: 1, moodDrain: 1,   meal: 1,   starveAfterEmptyHours: PET_CONFIG.STARVE_AFTER_EMPTY_HOURS }
//   sick:     { emoji: "🤢", cardLabel: "🤢 Sick",   foodDrain: 2, moodDrain: 1.5, meal: 1,   starveAfterEmptyHours: PET_CONFIG.STARVE_AFTER_EMPTY_HOURS }
//   poisoned: { emoji: "☠️", cardLabel: "🤢 Sick",   foodDrain: 4, moodDrain: 2,   meal: 0.5, starveAfterEmptyHours: PET_CONFIG.POISONED_STARVE_HOURS }
export type PetRules = { config: typeof PET_CONFIG; statuses: typeof PET_STATUSES };
export const PET_RULES: PetRules = { config: PET_CONFIG, statuses: PET_STATUSES };
```

**`src/pet-status.ts`** (new, pure, no runtime imports; every function takes `rules: PetRules` as its last argument so Node can test it; types come with `import type`). It is the one implementation of the status-aware math:

```ts
import type { PetRules, PetStatusId } from "./pet-config.js";
import type { FishFreshness } from "./spoilage.js";

export interface PetMeters { food: number; mood: number; at: number; foodEmptySince: number | null; moodEmptySince: number | null } // moved here from pet-math.ts, unchanged
// The status as two stored times, never a status string: sickUntil (epoch s; sick from the feed until then) and poisonAt
// (epoch s; poisoned from then until medicine, possibly in the future: "taking hold"). The sick START is the settle
// that wrote sickUntil, so it isn't stored.
export interface PetTimeline { sickUntil: number | null; poisonAt: number | null }
export const NO_TIMELINE: PetTimeline = { sickUntil: null, poisonAt: null };

export function statusAt(tl: PetTimeline, t: number): PetStatusId; // poisoned if poisonAt != null && t >= poisonAt; else sick if sickUntil != null && t < sickUntil; else healthy
// Splits [from, to) at the change points that fall inside it (poisonAt, sickUntil), in order. Empty if to <= from.
export function statusSegments(tl: PetTimeline, from: number, to: number): { from: number; to: number; status: PetStatusId }[];

// Lazy settling. Splits [m.at, now] with statusSegments and advances each piece at its status's drain multipliers, chaining
// food, mood, foodEmptySince and moodEmptySince (so mood's two-piece curve at HUNGRY_BELOW still works inside each piece).
// With NO_TIMELINE it equals today's advanceMeters exactly.
export function advanceMeters(m: PetMeters, now: number, tl: PetTimeline, rules: PetRules): PetMeters;

// "starved" | "ran_away" as today, plus the status the pet died in. m: the ADVANCED meters (m.at = now).
export type PetFateCause = "starved" | "ran_away" | "sick" | "poisoned";
export type PetFate = { cause: PetFateCause; at: number } | null;
// Run away: moodEmptySince + RUN_AWAY_AFTER_MISERABLE_HOURS, a fixed window (the status doesn't change it).
// Starve: the window depends on the status at each moment, so it's a fraction: walk statusSegments from foodEmptySince to
// m.at, adding segLen / (starveAfterEmptyHours × 3600) per piece; dead at the moment the sum reaches 1 (so 12 h empty while
// healthy, then poison taking hold, leaves 0.5 × 4 h = 2 h). Whichever deadline is first wins. cause: if statusAt(tl, at) is
// "poisoned" -> "poisoned", "sick" -> "sick", otherwise the deadline's own cause.
export function petFate(m: PetMeters, tl: PetTimeline, rules: PetRules): PetFate;

// ---- Feeding ----
export type FeedEffect = "normal" | "sick" | "poison";
export interface FeedFish { freshness: FishFreshness; laced: boolean }
export type FeedJudgement = { effect: FeedEffect; food: number } | { effect: "too_young" };
// food = baseFood × freshness.value × the status's meal multiplier (a rotten fish: 0). laced and the pet is younger than
// POISON_IMMUNE_HOURS (petAgeSeconds) -> too_young. Else laced -> "poison" (poison wins over rotten). Else rotten -> "sick".
// A plain feed (fish null, the fishing-off feed) is "normal" with food = baseFood × the meal multiplier.
export function judgeFeed(input: { baseFood: number; fish: FeedFish | null; petAgeSeconds: number; status: PetStatusId }, rules: PetRules): FeedJudgement;
// What a feed's effect does to the timeline. sick: no change if poisoned now; else sickUntil = max(sickUntil ?? 0, now + SICK_HOURS × 3600).
// poison: poisonAt stays if already set, else now + a random hour in POISON_ONSET_HOURS (random() between the two). normal: no change.
export function applyFeedEffect(tl: PetTimeline, effect: FeedEffect, now: number, rules: PetRules, random?: () => number): PetTimeline;
// Medicine. cured is the status the pet was in at `now`; "healthy" means nothing happened (refuse, charge nothing).
// poisoned -> both cleared. sick -> sickUntil cleared, a pending poisonAt (still in the future) is KEPT.
export function cureStatus(tl: PetTimeline, now: number): { timeline: PetTimeline; cured: PetStatusId };
```

**`src/pet-math.ts`** (runtime import of `PET_RULES` is fine here) becomes thin and keeps every existing exported name, now binding the rules and with the timeline optional so today's callers still compile: `export type { PetMeters, PetTimeline, PetFate, FeedEffect, FeedFish } from "./pet-status.js"`, `advanceMeters(m, now, tl = NO_TIMELINE)`, `petFate(m, tl = NO_TIMELINE)`, `statusAt`, `judgeFeed(input)`, `applyFeedEffect(tl, effect, now, random?)`, `cureStatus(tl, now)`, each calling `pet-status.ts` with `PET_RULES`. No math lives in `pet-math.ts`.

### Fishing DO (`src/durable-objects/fishing.ts`)

**Migration 15 (slice 4):**

```sql
ALTER TABLE catches ADD COLUMN laced INTEGER NOT NULL DEFAULT 0;      -- a Stash fish with rat poison on it (see lace)
ALTER TABLE warden ADD COLUMN feed_banned_until INTEGER;              -- epoch s: no feeding pets until then (a poisoning bust's penalty)
ALTER TABLE crime_months ADD COLUMN poisons INTEGER NOT NULL DEFAULT 0; -- forward-only: for the blotter's "pets poisoned"
```

**Slice 2** (no migration): fish carry when they were caught.

```ts
export interface HeldFish extends FishingCatch { id: number; caughtAt: number }                 // epoch seconds: CAST(strftime('%s', caught_at) AS INTEGER)
export interface BucketFish extends FishingCatch { id: number; caughtAt: number; daysHeld: number; held: boolean }
// takeFish, takeFishById and bucket select caught_at as caughtAt. Nothing else about them changes.
```

**Slice 4:**

```ts
// HeldFish and BucketFish gain laced: boolean.
// One predicate for "the Stash" (STASH_SQL = "(poached = 1 OR stolen = 1 OR laced = 1)") used by fishKind("poached"), takeFishById's stash test,
// bust()'s seize, and the legal kind's negation. Never hand-write the three-way OR twice.
export type TakeFishByIdResult = { ok: true; fish: HeldFish } | { ok: false; reason: "NOT_YOURS" | "GONE" | "POACHED" | "LEGAL" | "HELD" | "LACED" };
// takeFish / takeFishById: a laced fish is only ever taken with use === "eaten" (feeding). Any other use gets reason LACED
// (takeFish skips laced fish unless use is "eaten"). So fencing, selling, donating (and seizing by take) can't touch one.
async lace(userId: number, fishId: number): Promise<{ ok: true } | { ok: false; reason: "NOT_YOURS" | "GONE" | "LEGAL" | "LACED" | "DOCK" }>;
//   One synchronous step: yours, held, in the Stash (not legal), not laced, and off the dock (not onDock(row, now): a fish on the dock can be stolen,
//   so "Pack up first"). Sets laced = 1.
async poison(input: { userId: number; firstName: string }): Promise<void>;
//   The poisoning offense: commitOffense(userId, firstName, "poisoning", { priorToday: 0, lake: lakeTier(castsOn(today)) }, now, dayNumber), then
//   scheduleAlarm(). Never free (CATEGORY_RULES.chat). recordCrime counts poisons += 1.
// restoreStolenFish also sets laced = 0 (a fish going home isn't poisoned).
// bust(): after the suspension, if penalty.feedBanDays(priors) > 0: feed_banned_until = MAX(COALESCE(feed_banned_until, 0), now + days × 86400).
export interface WardenView { /* ...as today... */ feedBannedUntil: number | null } // epoch s while a ban runs, else null
// CrimeTotals gains poisoned: number (month: SUM(poisons) for that month's crime_months rows; allTime: SUM over all). CrimeBlotter.publicEnemy is unchanged.
```

### Store DO (`src/durable-objects/store.ts`)

**Migrations:**

| Version | Slice | Change |
|---|---|---|
| 11 | 2 (2M) | `gear.cooler INTEGER NOT NULL DEFAULT 0`; `cooler_log (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, tier INTEGER NOT NULL, since INTEGER NOT NULL)`, `CREATE INDEX idx_cooler_log_user ON cooler_log(user_id, since)`; and in the same block `ALTER TABLE store_settings ADD COLUMN spoilage_since INTEGER`, then `UPDATE store_settings SET spoilage_since = <now, epoch seconds>` (the row exists from the earlier block, so a new chat gets it too). It is written once and never changed |
| 12 | 2 (2L) | `store_activity (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, user_id INTEGER NOT NULL, first_name TEXT NOT NULL, label TEXT, amount INTEGER, ref TEXT, at INTEGER NOT NULL)`, then seed it with one row from today's `card()` ledger query (see below) so the card doesn't go blank |
| 13 | 4 (4S) | `items (user_id INTEGER NOT NULL, item TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, last_bought_at INTEGER, PRIMARY KEY (user_id, item))` |

**Slice 2 (2M): coolers and freshness in the one sell path.**

```ts
export type PricedFish = { species: string; weight: number; caughtAt: number };
// Freshness is applied ONCE, in a private priceOf(chatId, userId, venue, fish), used by the quoter AND sellNow:
//   store = pricer(chatId)(fish)                          // as today
//   f = freshnessOf(spoilAgeDays(caughtAt, now, spoilingSince(), coolerLog(userId), COOLER_RATES))
//   spoilingSince() = Number(env.SPOILAGE_SINCE_OVERRIDE) when that dev-only var is set and numeric, else store_settings.spoilage_since
//   store venue: freshPrice(store, f)
//   fence venue: freshPrice(store, f) -> fencePrice(that, heat, fencedToday); a rotten fish pays SPOILAGE.ROTTEN_PRICE flat (the heat and demand factors never lift it)
// Env (src/main.ts) gains an optional, dev-only `SPOILAGE_SINCE_OVERRIDE?: string` (epoch seconds). Set it only under `env.dev.vars` in
// wrangler.jsonc, never in the top-level (prod) vars. When present and numeric, the Store DO's private spoilingSince() returns it instead of
// the stored `spoilage_since` (it never writes it), so aging can be tested on dev without waiting days. Absent, the stored value is used.
// Nothing else (api.ts, store.ts, the card, the page) multiplies by freshness. The bonus (saleBonus) applies on top of the result, as today.
async quoteFish(chatId: number, userId: number, fish: PricedFish, venue: SaleVenue): Promise<number>;     // userId added
async quoteFishes(chatId: number, userId: number, fish: PricedFish[], venue: SaleVenue): Promise<number[]>;
async sellFish(input: { chatId; userId; firstName; fish: HeldFish; bonus?; venue }): Promise<StoreSaleResult>; // fish.caughtAt is read by sellNow; the owner is input.userId
async freshness(userId: number, caughtAts: number[]): Promise<FishFreshness[]>;   // the same computation, for the page's marks, feeding and donating
async coolerLog(userId: number): Promise<CoolerStep[]>;                          // read-only, for the sim and tests
// purchase(): the gear upsert writes cooler too; when item === "cooler" it also INSERTs cooler_log (userId, newTier, now) in the same step.
// gearOf() selects cooler. offer() / tapGear / buyGear handle "cooler" like rod and boat (one tier at a time, sale price applies).
// The ledger row is a plain 'buy', source 'cooler', so card() (explicit source list) never shows it.
```

**Slice 2 (2L): the store activity log.** One log that every public store-page action writes to, and that `card()` reads. **Decision: existing sale and upgrade activity moves onto the log too** (written inside `sellNow` for the store venue and inside `purchase` for a rod or boat, in the same synchronous step as the money). `card()` then has **no ledger query and no per-kind branch** other than mapping a row to a `StoreActivity`. Bottles and fund donations (today derived from un-refunded ledger rows) are written by the Worker after the action succeeded, which removes the refund exclusion from `card()`. Fence sales (`venue.kind === "fence"`), licenses, coolers, worms, the chart and the Black Market goods never write.

```ts
export type StoreActivity =
  | { kind: "sale"; firstName: string; label: string; amount: number }       // label "14.2 lb carp"
  | { kind: "upgrade"; firstName: string; label: string; line: GearLine }    // label "Carbon rod"; line is the log row's ref
  | { kind: "bottle" }                                                       // anonymous: first_name is stored as ""
  | { kind: "fund"; firstName: string; amount: number }
  | { kind: "feed"; firstName: string; pet: string }                         // label = the pet's name
  | { kind: "donate"; firstName: string; label: string }                     // label "32.1 lb pike"
  | { kind: "medicine"; firstName: string; pet: string };                    // label = the pet's name
export type StoreActivityInput = { kind: StoreActivity["kind"]; userId: number; firstName: string; label?: string | null; amount?: number | null; ref?: string | null };
async recordStoreActivity(input: StoreActivityInput): Promise<void>;         // INSERT with at = nowSec(); the one writer. sellNow/purchase call a private insertActivity(input) with the same body
// card(chatId): lastActivity = the latest store_activity row (ORDER BY id DESC LIMIT 1) mapped by kind. No other change to StoreCard.
// Migration 12 seeds the log with the one row today's card() would show (the old ledger query, run once) and nothing else.
// The card keeps only the latest row, so the table can grow unbounded: keep it, one small row per public action (it is also the audit trail).
```

**Slice 4 (4S): rat poison stock.**

```ts
export type StockItemId = Extract<ItemId, "rat_poison">;                    // the items kept in the items table (the mustache's count lives in the Fishing DO's warden row)
export type BuyItemResult =
  | { ok: true; name: string; price: number; balance: number; count: number }                 // count: doses held now
  | { ok: false; reason: "CANT_AFFORD"; price: number; balance: number }
  | { ok: false; reason: "LIMIT"; availableAt: number };                                      // epoch s: last_bought_at + everyDays × 86400
// One synchronous step: ITEMS[item].everyDays vs items.last_bought_at, salePrice never applied (onSale false), debit (ledger 'buy', source = item), count += perBuy, last_bought_at = now.
async buyItem(input: { chatId: number; userId: number; firstName: string; item: StockItemId }): Promise<BuyItemResult>;
async itemCount(userId: number, item: StockItemId): Promise<number>;
async useItem(userId: number, item: StockItemId): Promise<boolean>;         // takes one dose; false if none
async giveItemBack(userId: number, item: StockItemId): Promise<void>;       // undoes useItem (a lace that failed)
async seizeItems(userId: number, item: StockItemId): Promise<number>;       // count = 0, returns how many were taken
```

### Pet DO (`src/durable-objects/pet.ts`)

**Migration 7 (slice 3):**

```sql
ALTER TABLE pets ADD COLUMN sick_until INTEGER;   -- epoch s, NULL = not sick (see PetTimeline)
ALTER TABLE pets ADD COLUMN poison_at INTEGER;    -- epoch s the poison takes (took) hold, NULL = not poisoned
CREATE TABLE poisonings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pet_id INTEGER NOT NULL REFERENCES pets(id),
  user_id INTEGER NOT NULL,
  first_name TEXT NOT NULL,
  at INTEGER NOT NULL,
  outcome TEXT                                     -- NULL while open; 'cured' | 'died' | 'void' when it ends
);
CREATE INDEX idx_poisonings_pet ON poisonings(pet_id, outcome);
```

```ts
export type PetDeathCause = "starved" | "ran_away" | "put_down" | "overfed" | "car_crash" | "sick" | "poisoned";
export type PetAction = "fed" | "petted" | "overfed" | "botched" | "medicated" | PlayOutcome;
export interface PetStatus { /* ...as today... */ status: PetStatusId }   // statusAt(timeline, now): the REAL status. Worker code may read it, but it never leaves the server: the pet card shows PET_STATUSES[status].cardLabel and the page gets sick: status !== "healthy"
export interface PetEulogy { /* ...as today... */ poisonedBy: { userId: number; firstName: string }[] } // open poisonings when it died "poisoned", else []; never shown in the eulogy text

export type FeedSource = "card" | "page";   // where the feed was taken (see "Where an action shows up")
// interact gains fish, source; results gain effect and TOO_YOUNG.
async interact(input: {
  petId: number; action: PetInput; userId: number; firstName: string; feedAmount: number;
  fish?: FeedFish | null;          // the fish's freshness and whether it's laced; omitted/null for a plain feed and for pet and play
  source: FeedSource;              // required: "card" for the pet card's buttons, "page" for the store page
}): Promise<PetInteractResult>;
export type PetInteractResult =
  | { result: "OK" | "OVERFED"; pet: PetStatus; livingPets: number; effect: FeedEffect }   // effect: "normal" for pet, play, and any OVERFED feed (it threw the fish up: no status, no poisoning)
  | { result: "TOO_YOUNG"; pet: PetStatus }   // a laced fish for a pet under POISON_IMMUNE_HOURS: nothing happens, no cooldown, the caller gives the fish back
  | /* COOLDOWN | GONE | KILLED | STALE as today */;
```

How `interact` feeds (all synchronous, after `settleOne` and before the cooldown check unless noted):

1. `timeline` from the row (`sick_until`, `poison_at`, shifted if it was frozen), `status = statusAt(timeline, now)`.
2. `judgeFeed({ baseFood: feedAmount, fish, petAgeSeconds: now − adopted_at, status })`. `too_young` returns `TOO_YOUNG` **before** the cooldown check.
3. Cooldown as today. OVERFED as today (food ≥ `OVERFED_AT`): no food, the mood penalty, effect `"normal"`. Otherwise `food += judgement.food` and the effect is applied: `applyFeedEffect`, written to `sick_until` / `poison_at`. A `"poison"` effect also INSERTs a `poisonings` row (`pet_id`, `user_id`, `first_name`, `at = now`).
4. `source === "page"`: the UPDATE writes the facts (`food`, `last_fed_by`, `last_fed_at`, and the `caretakers` row with feeds and `last_fed_at`) exactly as a card feed does, and leaves the display columns (`last_action`, `last_action_by`, `last_action_food`, `last_action_trick`) as they were. `source === "card"` is as today.
5. `settleOne` persists the (frozen-shifted) timeline, clears an elapsed `sick_until` to NULL, and stores `cause` from `petFate(meters, timeline)`. `peek` and `livingCount` pass the timeline too. When a pet dies: its open `poisonings` get `outcome = 'died'` if the cause is `"poisoned"`, else `'void'`; `eulogy().poisonedBy` is the `'died'` rows. `revive()` also clears `sick_until` / `poison_at`.

```ts
export type PetMedicateResult =
  | { result: "CURED"; pet: PetStatus; was: "sick" | "poisoned"; poisoners: { userId: number; firstName: string }[] } // poisoners: the open poisonings, now 'cured' (poisoned only; [] for sick)
  | { result: "HEALTHY"; pet: PetStatus }          // looks healthy (a pending poison counts as healthy): refuse, charge nothing
  | { result: "GONE"; eulogy: PetEulogy }
  | { result: "STALE" };
// Settles the pet, cureStatus, writes sick_until / poison_at. source "card": last_action = 'medicated', last_action_by = firstName;
// "page": the pet card's last-action line is untouched. No cooldown.
async medicate(input: { petId: number; userId: number; firstName: string; source: FeedSource }): Promise<PetMedicateResult>;
```

### `src/storage-service.ts`

New and changed wrappers. Each is one line onto the DO method above.

| Wrapper | Slice |
|---|---|
| `quoteFish(chatId, userId, fish, venue)`, `quoteFishes(chatId, userId, fish[], venue)` (userId added), `getFishFreshness(chatId, userId, caughtAts): Promise<FishFreshness[]>`, `getCoolerLog(chatId, userId)` | 2 (2M) |
| `recordStoreActivity(chatId, input: StoreActivityInput)` | 2 (2L) |
| `medicatePet(chatId, input)` | 3 (3D) |
| `laceFish(chatId, userId, fishId)`, `poisonPet(chatId, { userId, firstName })`, `buyStoreItem(chatId, input)`, `getItemCount(chatId, userId, item)`, `useStoreItem(chatId, userId, item)`, `giveBackStoreItem(chatId, userId, item)`, `seizeStoreItems(chatId, userId, item)` | 4 (4W) |

### `src/pet.ts` (Worker glue)

Slice 3 (3W), then slice 4 (4W) fills the marked lines.

```ts
// One feed from a fish, for the card's Feed buttons and the page's bucket and Stash feeds. The caller has taken the fish
// (marked eaten). Looks up the fish's freshness (getFishFreshness for the owner), asks the pet with foodForFish(weight)
// and { freshness, laced }, and gives the fish back unless the pet ate it (OK or OVERFED).
export type FeedResult = PetInteractResult | { result: "BANNED"; until: number };   // BANNED: slice 4
export async function feedPetFish(
  storage: StorageService, chatId: number,
  input: { petId: number; userId: number; firstName: string; fish: HeldFish; source: FeedSource }
): Promise<FeedResult>;
//   slice 3: laced is false (HeldFish has no laced until slice 4).
//   slice 4 (4W): laced is fish.laced. Before asking the pet it reads getWardenView(...).feedBannedUntil (only while crimeOn): a ban gives the
//   fish back and returns BANNED. After an OK/OVERFED whose effect is "poison" it calls storage.poisonPet(...) (the crime, ONE place) and logs a failure.
//   source "page" and an OK/OVERFED result: storage.recordStoreActivity({ kind: "feed", userId, firstName, label: pet.name }) (the public store line).
//   The Stash feed records it too, indistinguishable: that is the intended clue.

// Medicine: the one path for the pet card's button and the page. Charges ITEMS.medicine (chargeWallet, source "medicine", label "Medicine",
// onSale true), asks the pet (medicatePet), and refunds the exact charged amount unless it was CURED. On CURED it posts, to the
// pet's thread, "💊 {name} gave {pet} medicine." (plain text, not saying what it cured), and for source "page" records the store
// activity { kind: "medicine", label: pet.name }.
export type MedicineOutcome =
  | { kind: "CURED"; pet: PetStatus; price: number; balance: number; was: "sick" | "poisoned"; poisoners: { userId: number; firstName: string }[] }
  | { kind: "HEALTHY"; pet: PetStatus }
  | { kind: "CANT_AFFORD"; price: number; balance: number }
  | { kind: "GONE"; eulogy: PetEulogy }
  | { kind: "STALE" };
export async function giveMedicine(
  api: Api, storage: StorageService, chatId: number,
  input: { petId: number; userId: number; firstName: string; source: FeedSource }
): Promise<MedicineOutcome>;
```

Card changes (3W): `formatCard` adds `pet.status` label line (`PET_STATUSES[pet.status].cardLabel`, when not null) after the mood bar; `formatSummary`'s meter line gets ` · 🤢 Sick`; `cardKeyboard(pet, fishFeeding, allPets, medicine)` adds a row `💊 Give medicine` (callback `pet:med:<petId>`) when `medicine && pet.status !== "healthy"` (`medicine` = the chat's store switch is on); `handleMedicine` (`/^pet:med:(\d+)$/`, inside the existing `pet:` gate) calls `giveMedicine` with source `"card"`, edits the card, and answers with a pop-up (`💊 {pet} is feeling better.`, `{pet} doesn't need it.`, `Medicine costs 🫘50. You have 🫘N.`). `actionPopup(pet, effect = "normal")`: a feed with effect `"sick"` says `🤢 You fed {pet} a rotten fish.`; `"poison"` reads exactly like a normal feed. `lastActionLine` and `actionPopup` handle `"medicated"` (`💊 {who} gave {name} medicine.`). `CAUSE_LABELS` gains `sick: "died sick"`, `poisoned: "poisoned"`. `formatEulogy` gets the two new headlines from the table above and skips the last-fed/last-petted blame lines for them.

### `src/warden-math.ts` and `src/warden-lines.ts` (slice 1)

```ts
export type OffenseId = "poaching" | "theft" | "poisoning";
export type OffenseCategory = "nature" | "player" | "chat";
// CATEGORY_RULES.chat = { freeFirst: false, victimTipCatches: false, fenceHoldWhileHot: false, restitution: false }
// WardenConfig / WARDEN gain POISON_HEAT: 6 and POISON_FEED_BAN_DAYS: 7.
export interface OffenseDef extends OffenseRules {
  /* ...as today... */
  penalty: {
    seize: "poached_fish" | "none";
    seizeItems: readonly ItemId[];            // import type { ItemId } from "./gear.js": unused items a bust takes (rat poison for poisoning)
    feedBanDays: (priors: number) => number;  // days a bust bans feeding pets; 0 for every other offense (read by the Fishing DO's bust and the Pet side)
    fine: (priors: number) => FineBase;
    suspendDays: (priors: number) => number;
  };
}
// SHARED_PENALTY gains seizeItems: [] and feedBanDays: () => 0.
// OFFENSES.poisoning = { id: "poisoning", against: "chat", ...CATEGORY_RULES.chat, heat: () => WARDEN.POISON_HEAT,
//   penalty: { ...SHARED_PENALTY, seizeItems: ["rat_poison"], feedBanDays: () => WARDEN.POISON_FEED_BAN_DAYS }, tipCorrect: "watched" }
```

`warden-lines.ts`: `ARREST_LINES.poisoning = ANONYMOUS_ARREST_LINES` (so an arrest for poisoning reads like any other). `PENALTY_LINE` and `PENALTY_LINE_BROKE` are unchanged (no mention of the ban). New private lines:

```ts
export const FEED_BAN_LINE = "The warden says no feeding pets until {day}."                 // the pop-up / page error for a banned feeder; {day} "Dec 8"
export const POISON_LINES: { laced: string; none: string; already: string; dock: string; tooYoung: string; limit: string } = {
  laced: "☠️ Laced. It can only be fed now.",
  none: "You're out of rat poison.",
  already: "That one's already laced.",
  dock: "Pack up first. A fish on the dock can be stolen.",
  tooYoung: "{pet} is too young for that one.",
  limit: "Not yet. One dose a week, and the shopkeeper counts.",                            // until {day} is appended by the caller
};
// FENCE_LINES gains lacedFish: "Nobody will take that one" (the Stash row's note), laced: "Nobody will take that." (the 409).
// The feed text for a Stash fish stays FEED_LINES ("🍽️ {pet} ate the evidence."), laced or not.
```

### HTTP API (`src/webapp/api.ts`)

Everything secret is computed here, for this viewer only. `laced`, doses and the real status never appear for anyone else. There is no `poisoned` field anywhere: pets only get `sick: boolean` (true for sick **and** poisoned). Every black-market endpoint (`fence`, `lace`, rat poison and mustache buys) answers an unlocked-only 404 through `marketView` like today.

**`GET /app/api/state` additions:**

```jsonc
{
  // slice 2: there is no `spoilage` block; spoilage is always on with fishing on, and the state carries nothing but the marks on rows.
  // Every bucket row (and every Stash row) gains fresh: "fresh" | "ripe" | "rotten"
  "bucket": [{ "id": 7, "species": "pike", "emoji": "🐟", "weight": 32.1, "quote": 61, "daysHeld": 3.2, "wanted": false, "fresh": "ripe" }],
  // slice 2: gear gains the cooler line like the others; its next.pitch is the next tier's own pitch
  "gear": [{ "line": "cooler", "emoji": "🧊", "current": "Bucket", "next": { "name": "Cooler", "price": 50, "pitch": "fish spoil half as fast" } }],

  // slice 3: the goods list, from ITEMS (itemsAt), replaces blackMarket.mustache. place "store" items need the pet and store features on
  // (medicine); place "black_market" items are only listed for an unlocked viewer. held: mustache messages left, rat poison doses held, else null.
  // nextAt: the date the next rat poison can be bought, formatted with the existing `formatEasternDate` ("Dec 8"), else null. price/fullPrice as priced() does (fullPrice only when on sale).
  "items": [{ "id": "medicine", "emoji": "💊", "name": "Medicine", "blurb": "Cures a sick pet", "place": "store", "price": 50, "delivery": "use_now", "held": null, "nextAt": null }],
  // slice 3: pets gain sick (the pet card's "🤢 Sick": sick or poisoned, never which)
  "pets": [{ "id": 3, "name": "Bluey", "emoji": "🐶", "sick": true }],

  // slice 4: Stash rows gain fresh and laced (only ever in the viewer's own blackMarket block); a laced row has no fence quote (quote 0) and held false
  "blackMarket": { "stash": [{ "id": 412, "species": "tuna", "emoji": "🐟", "weight": 141.6, "quote": 410, "daysHeld": 0.2, "held": false, "wanted": false, "fresh": "fresh", "laced": true }], "lines": [] },
  // slice 4: the museum block's blotter gains poisoned (inside museum.blotter.month and .allTime)
}
```

`wanted` (the museum's candidate marks) never marks a laced fish (it can't be donated). `daysHeld` stays.

**Changed responses:** `POST /app/api/sell`, `fence`: amounts already include freshness (it is applied in the Store DO). `POST /app/api/buy` accepts `{ item: "cooler" }` (slice 2; same response as a rod) and `{ item: "rat_poison" }` (slice 4: `{ name, price, balance, doses, trophies: [] }`, 404 unless unlocked, 409 `LIMIT` with `POISON_LINES.limit` plus the date (`formatEasternDate`), 409 `CANT_AFFORD`); the mustache branch becomes the same registry-driven code path (`ITEMS`, no `MUSTACHE_ITEM`). `POST /app/api/donate` answers 409 `ROTTEN` ("The curator holds their nose.") for a rotten fish and gives it back (slice 2), and 409 `GONE` for a laced one (slice 4). `POST /app/api/feed` gains `source: "page"`, the `fresh` effect pop-up (a rotten fish: `🤢 {pet} ate it. It was rotten.`), and 409 `TOO_YOUNG` (`POISON_LINES.tooYoung`) and 409 `FEED_BANNED` (`FEED_BAN_LINE`) (slice 4).

**New endpoints:**

| Endpoint | Body | Does | Answers |
|---|---|---|---|
| `POST /app/api/medicine` (slice 3) | `{ petId }` | `PET_OFF` 409 with the pet off. `giveMedicine(api, storage, chatId, { ..., source: "page" })`. Refreshes the `/store` card after the response | `{ text: "💊 {pet} is feeling better.", balance, trophies }`. 409 `HEALTHY` ("{pet} doesn't need it."), `CANT_AFFORD`, `STALE`; a `GONE` pet posts its eulogy after the response |
| `POST /app/api/lace` (slice 4) | `{ fishId }` | 404 unless unlocked. `useStoreItem(rat_poison)` (409 `NO_POISON`), then `laceFish`; `giveBackStoreItem` if that is refused or throws | `{ text: POISON_LINES.laced, doses }`. 409 `NOT_YOURS`, `GONE`, `LACED`, `DOCK`. Posts nothing, records no store activity, reports nothing to the museum |

**The store card refresh** (`refreshLatestCard`, after the response): `feed` (page), `donate` and `medicine` now call it, as sales and upgrades do. Fence, lace, rat poison, mustache, cooler, license, worms and the chart don't. Slice 2's 2C records `donate`, slice 3's 3W records `medicine` (in `giveMedicine`) and the page `feed` (in `feedPetFish`), through `storage.recordStoreActivity` (the page-side bottle and fund writes too, from the same helper).

### The page (`public/app/*`)

- **Bucket rows** (slice 2): a mark after the weight in the sub line: `🟢 fresh`, `🟡 ripe`, `🤢 rotten`, from `fresh`. The old "had these a while" hint (`bucket-old`, `OLD_FISH_DAYS`) goes. Selling a rotten fish asks nothing extra; its quote already says 🫘1. No numbers or rates anywhere.
- **Cooler** (slice 2): the gear row renders from `state.gear` like the others (`🧊`, current tier name, next tier's pitch).
- **Goods** (slice 3): `renderGoods` renders every `state.items` row for the current place (`item.place`), General Store goods in a section under the gear, Black Market goods where the mustache was. An `"inventory"` or `"effect"` row sets `selected = { kind: "item", id }` and the bottom button buys it (`POST /app/api/buy { item: id }`). **Medicine** (`delivery: "use_now"`): selecting it shows one chip per pet with `sick: true` ("💊 Bluey") and the bottom button gives it (`POST /app/api/medicine { petId }`). With no sick pet the row is dim with the sub "Nobody's sick." The mustache row text is `item.blurb`, with ` · N left · add 5 more` from `held`.
- **Stash** (slice 4): rows show the fresh mark as the bucket's do. A laced row shows `☠️ Laced` in its sub, no price, no Fence chip, no `🏛️ Wanted`. A selected Stash fish's chips are `💰 Fence it` (default, absent when `held` or `laced`), `☠️ Lace it` (only when `items` shows `held > 0` for `rat_poison` and the fish isn't laced), and `🍽️ Feed <pet>` per pet. `Lace it` calls `POST /app/api/lace`.
- **Blotter** (slice 4): a `☠️ Pets poisoned` row in this month's and all-time columns, from `poisoned`.
- **Mock mode** (every package lists its switches): fish `at` ages in the fixture give fresh / ripe / rotten rows, `&cooler=0..3`, `&sick=1` makes a pet sick, `&poison=N` sets rat poison doses, `&laced=1` laces the first Stash fish. Mock buy / medicine / lace / feed endpoints return the shapes above.

## Work packages

**File ownership.** Packages that run at the same time never share a file. A later package in the same slice may take over a file an earlier one owned; the table says so. Each package's DoD includes "all the checks pass" (apart from a permitted tsc break it names).

### Slice 1: pure modules and tests

| Package | Owns | Runs |
|---|---|---|
| **1S Spoilage and items** | `src/spoilage.ts` (new), `src/gear.ts`, `scripts/test-spoilage.mjs` (new) | with 1P and 1W |
| **1P Pet status math** | `src/pet-config.ts`, `src/pet-status.ts` (new), `src/pet-math.ts`, `scripts/test-pets.mjs` (new) | with 1S and 1W |
| **1W Poisoning offense and lines** | `src/warden-math.ts`, `src/warden-lines.ts`, `scripts/test-poaching.mjs` | with 1S and 1P |
| **1H Flow harness** | `scripts/harness/` (new), `package.json` (only the `test:flows` script) | first, alone, before 1S / 1P / 1W |
| **1T Scripts and sims** | `package.json`, `scripts/sim-fishing.mjs`, `scripts/sim-poaching.mjs` | after 1S, 1P, 1W |

- **1H.** Move the in-memory DO harness from the session scratchpad into the repo, so every later "hand-run" is a scenario anyone can rerun. Today it lives at `/private/tmp/claude-501/-Users-howlettga-dev-personal-rude-bot/bb2487ec-cba9-454c-822f-d2a84c127328/scratchpad/wardenrun/`: `register.mjs`, `hooks.mjs`, `cf-stub.mjs`, the shared setup `base-w6.mjs`, and the latest scenario `run-w6.mjs`. It runs with `node --no-warnings --experimental-transform-types --import ./register.mjs <script>`.
  - **New layout:**
    - `scripts/harness/register.mjs`, `hooks.mjs` and `cf-stub.mjs`: the `cloudflare:workers` stub, and `node:sqlite` as DO storage with `transactionSync`.
    - `scripts/harness/setup.mjs`: the shared setup from `base-w6.mjs`, with in-memory DOs per chat, a fake clock, a fake Telegram API that records sends and edits, and a signed store-page session helper.
    - `scripts/harness/flows/crime.mjs`: the `run-w6` checks, kept as a regression suite for crime.
    - `scripts/harness/run.mjs`: runs every file in `flows/`, prints `ok` / `FAIL` lines like the other test scripts, and exits 1 on any failure.
  - `package.json` gains `"test:flows": "node --no-warnings --experimental-transform-types --import ./scripts/harness/register.mjs scripts/harness/run.mjs"`.
  - Clean as you move: no absolute scratchpad paths, no session-specific ids, a short README comment at the top of `setup.mjs` saying how to write a flow, and the faked-clock caveat (`node:sqlite`'s `datetime('now')` uses the real clock, so the setup stamps `caught_at` itself).
  - DoD: `npm run test:flows` passes the crime suite on the current code. Every later package that has a "hand-run" DoD adds a `flows/<slice>.mjs` scenario and keeps `npm run test:flows` green.

- **1S.**
  - Contracts: `src/spoilage.ts` in full, and the `gear.ts` part (the cooler line, `AnglerGear.cooler`, `COOLER_RATES`, `ITEMS`, `itemsAt`, the transitional `MUSTACHE_ITEM`).
  - `test-spoilage.mjs` (the `check` style of `test-museum.mjs`): bands at 1.99 / 2 / 4 / 5.99 / 6 days; ripe value 1 at 2 days and 0.625 at 4; `freshPrice` (rotten 🫘1, ripe rounds, never below 1); `freshFood`; `spoilAgeDays` before `spoilingSince` is 0, a fish caught before `spoilingSince` counts from it, a tier-1 cooler halves the clock from its purchase and doesn't refresh what has aged, tier 3 never ages, an unknown tier counts as 1, two cooler steps; cooler prices 0 / 50 / 200 / 600 and rates 1 / 0.5 / 0.25 / 0; `ITEMS` is partitioned by `itemsAt`, every item has a place, the black-market items are never on sale, rat poison is `everyDays: 7`.
  - DoD: `node scripts/test-spoilage.mjs` passes. `tsc` is clean (`AnglerGear` gains `cooler`: update any literal in `src` only if tsc demands it and report which; the Store DO's reads come in 2M, so this is a **permitted tsc break** in `src/durable-objects/store.ts` only).
- **1P.**
  - Contracts: the `pet-config.ts` additions, `pet-status.ts` in full, and `pet-math.ts` as a thin binding. `src/durable-objects/pet.ts` keeps compiling untouched (the old signatures work through the optional timeline). `PetMeters` and `PetFate` re-exports keep their names.
  - `test-pets.mjs` checks, with a seeded `random` where needed:
    - Healthy is today's behaviour: full food empties at exactly 72 h, mood at 96 h, mood decays 2× once food is under 25, starve at 96 h of an unfed pet, run away 48 h after mood empties.
    - Sick drains 2× / 1.5×; poisoned 4× / 2×; a poisoned unfed pet dies at about 22 h with cause `"poisoned"`; a sick unfed pet's cause is `"sick"` while sick at that moment.
    - Segments: 12 h sick then 12 h healthy leaves food at 50%; a poison taking hold at +2 h drains 1× for 2 h then 4×; advancing 0 → 10 h equals 0 → 3 h then 3 → 10 h (associative); `statusSegments` order and bounds.
    - The starve fraction: empty 12 h healthy, then poisoned, dies 2 h later.
    - `judgeFeed`: fresh, ripe (value), rotten (sick, food 0), laced (poison, food × 0.5 when already poisoned), laced under 24 h (`too_young`), laced and rotten (poison, food 0), a plain feed.
    - `applyFeedEffect`: worst wins both ways, sick extends but never shortens, poison keeps an earlier `poisonAt`, onset is in [1 h, 4 h] for random 0 and just under 1.
    - `cureStatus`: healthy refused, sick clears and keeps a pending poison, poisoned clears both.
  - DoD: `node scripts/test-pets.mjs` passes, `tsc` clean.
- **1W.**
  - Contracts: the `warden-math.ts` and `warden-lines.ts` parts. `ARREST_LINES.poisoning` must have every `ArrestLineKey`. `SHARED_PENALTY` and the theft and poaching rows keep their behaviour.
  - `test-poaching.mjs` additions: `OFFENSES.poisoning` is `against: "chat"`, takes `CATEGORY_RULES.chat`, heat `6` (a person who poisons once is "wanted": `heatTier(6) === "wanted"`, below most wanted), `offenseIsFree("poisoning", 0)` is false, `feedBanDays` is 7 for poisoning and 0 for the other two, `seizeItems` is `["rat_poison"]` for poisoning and `[]` for the others, the fine and suspension equal the shared ones, the `WARDEN` patch keeps working (`POISON_HEAT` is read at call time), `ARREST_LINES.poisoning` covers every key and contains no word "poison", the new lines are non-empty and fill within 200 characters.
  - DoD: `npm run test:poaching` passes, `tsc` clean (`OffenseDef` gaining fields is a **permitted tsc break** only if a literal elsewhere builds one: report it).
- **1T.**
  - `package.json` gains `"test:spoilage": "node scripts/test-spoilage.mjs"` and `"test:pets": "node scripts/test-pets.mjs"`.
  - `sim-fishing.mjs`: print the cooler prices against beans a day (like the license), and check the tiers are strictly increasing in price and that a Cooler costs under about two days of a daily caster's beans (retune the guess in your report if not).
  - `sim-poaching.mjs`: add a `SPOILAGE_ON` switch to `PROPOSAL` (default `true`, `--SPOILAGE_ON=false` for the old numbers), a `COOLER_TIER` (0 to 3, default 0) that sets the poacher's cooler, and spoilage to the "wait to fence" strategies: Stash fish age through the wait (`spoilAgeDays` with the tier's rate; the sim passes its own `spoilingSince`, before the first catch) and fence at `freshPrice` before `fencePrice`. Print, for "fence at once" against "wait for the trail to cool", beans a day with spoilage off, on at tier 0, and on at tiers 1 and 2. It still exits 1 without the export.
  - DoD: `npm run -s sim:fishing` passes; `node scripts/sim-poaching.mjs` runs on the export and prints the table. Paste it in your report: the plan's question is whether spoilage tames "wait to fence".

### Slice 2: spoilage and coolers

| Package | Owns | Runs |
|---|---|---|
| **2M Store DO: coolers and freshness** | `src/durable-objects/store.ts`, `src/main.ts` (only `Env`: the optional `SPOILAGE_SINCE_OVERRIDE`), `wrangler.jsonc` (only a commented-out `SPOILAGE_SINCE_OVERRIDE` example under `env.dev.vars`) | with 2F and 2P |
| **2F Fish times and wrappers** | `src/durable-objects/fishing.ts` (only `caughtAt` on `HeldFish` / `BucketFish`), then `src/storage-service.ts` and **only the quote call sites** in `src/webapp/api.ts` and `src/fishing.ts` | with 2M for the Fishing DO part; the wrappers and call sites after 2M lands |
| **2P Page** | `public/app/*` | with 2M |
| **2L Store activity log** | takes over `src/durable-objects/store.ts` and `src/storage-service.ts`; adds `src/store.ts` | after 2M |
| **2C Callers** | takes over `src/webapp/api.ts`, `src/store.ts`, `src/fishing.ts`; adds `src/awards.ts` | after 2L |

- **2M.**
  - Store DO migration 11 (including `spoilage_since`), the private `spoilingSince()` with the dev override, `gearOf` / `offer` / `purchase` / the gear upsert with `cooler`, the cooler log write on a cooler buy, `priceOf` and its use in `quoter` and `sellNow`, `quoteFish(es)` with `userId`, `freshness`, `coolerLog`.
  - **Permitted tsc break:** the Store DO's `quoteFish(es)` gain `userId`, so `storage-service.ts` and its callers break until 2F updates them.
  - DoD: a hand-run in your report: with `spoilage_since` backdated in your harness (or `SPOILAGE_SINCE_OVERRIDE` set; never commit a value), a 🫘40 fish aged 3 days sells for about 🫘30 at tier 0, about 🫘35 at a Cooler bought a day after the catch, 🫘1 once rotten at both venues, and the fence pays more than the store for a ripe fish (heat factor) but exactly 🫘1 for a rotten one. A fish caught before `spoilage_since` ages only from it, so on a fresh migration it sells at full price. A migrated chat's `spoilage_since` is set once and doesn't change on the next request. A fence sale writes no activity (2L adds the log; nothing to check here). `npm run test:poaching` and the others pass.
- **2F.**
  - Fishing DO: `caughtAt` on `HeldFish` and `BucketFish` (this part can run alongside 2M).
  - After 2M lands:
    - The wrappers `quoteFish`, `quoteFishes` (new `userId`), `getFishFreshness`, `getCoolerLog`.
    - Update the callers of `quoteFish(es)` to pass the viewer's id and the `caughtAt` they now have: `src/webapp/api.ts` (the state quotes and `blackMarketJson`) and `src/fishing.ts` (around line 241, the `/fish` reply's Sell label, which passes `caughtAt: nowSec()`). Nothing else in those two files.
  - DoD: tsc clean (2M's permitted break is fixed). A `flows/spoilage.mjs` check that a bucket fish carries `caughtAt`, and the state quote for an aged fish is lower than a fresh one's.
- **2P.**
  - Bucket marks, the cooler row (it already renders from `state.gear`), no more `bucket-old`. Mock: fish ages in the fixture so the bucket shows all three marks, `&cooler=0..3` (the gear row follows).
  - DoD: reads well at 375px, `node --check` passes.
- **2L.**
  - Store DO migration 12 and the seed row, `StoreActivity` / `StoreActivityInput`, `recordStoreActivity`, the private `insertActivity` called inside `sellNow` (store venue only) and `purchase` (rod and boat only), `card()` reading the log. The old `card()` ledger query and the refund exclusion are deleted.
  - `src/store.ts`: `renderStoreCard`'s activity line renders the three new kinds (`🍽️ {name} fed {pet}.`, `🏛️ {name} donated a {label}.`, `💊 {name} gave {pet} medicine.`) next to the existing ones, in the same style.
  - `storage-service.ts`: `recordStoreActivity`.
  - DoD: a sale, a rod or boat upgrade and a bottle and a fund donation (the last two via the new RPC, which 2C calls from the API) each change `card().lastActivity`; a fence sale, a license, a cooler and a worm don't; a fresh chat's first card still reads right; a migrated chat's card shows its previous activity (the seed). Say how you checked.
- **2C.**
  - `api.ts`: `fresh` on bucket rows (via `getFishFreshness`; no `state.spoilage` block) and on the Stash rows if `blackMarket` is present, the cooler in the gear list, `buy` accepts `"cooler"` (and reports `item: "cooler"` to the museum), `donate` refuses a rotten fish (take, check freshness, give back, 409 `ROTTEN`), and `recordStoreActivity` after a successful bottle, fund donation and museum donation (with `refreshLatestCard` after every one).
  - `awards.ts`: `"cooler"` in the buy event's item union (no counter moves).
  - `store.ts`: the old-fish hint (`OLD_FISH_DAYS`) in `showWallet` becomes "N of those are past their best" using `getFishFreshness` (ripe or rotten). The shopkeeper's `FRESHNESS_LINES` stay.
  - `fishing.ts`: nothing more than 2M did, unless you find another quote call.
  - DoD:
    - A bucket JSON row has `fresh`; the state has no `spoilage` block.
    - A page donation of a rotten fish is refused and the fish is back in the bucket.
    - A page donation of a fresh fish updates the `/store` card's line to the donation. A page bottle and fund donation still do.
    - A rod upgrade, a sale (store) still do; a fence sale doesn't.
    - `npm run test:museum` passes.

### Slice 3: pet status and medicine

| Package | Owns | Runs |
|---|---|---|
| **3D Pet DO** | `src/durable-objects/pet.ts`, `src/storage-service.ts` | with 3P |
| **3P Page** | `public/app/*` | with 3D |
| **3W Pet glue** | takes over `src/storage-service.ts` if it needs more; adds `src/pet.ts` | after 3D |
| **3A Page API** | `src/webapp/api.ts`, `src/gear.ts` (only to delete `MUSTACHE_ITEM`) | after 3W |

- **3D.**
  - Pet DO migration 7, `PetDeathCause` (+ `sick`, `poisoned`), `PetAction` (+ `medicated`), `PetStatus.status`, `PetEulogy.poisonedBy`, the whole of `interact` as in "How `interact` feeds", `medicate`, `settleOne` / `projectMeters` / `peek` / `livingCount` with the timeline, deaths' `poisonings` outcomes, `revive` clearing the timeline. The wrapper `medicatePet`.
  - DoD (hand-run in your report): a rotten-fish feed makes the pet `status: "sick"` for 12 h (check by advancing `now` in a scratch call, never commit one) with food unchanged; a page feed leaves `lastAction` alone but updates `last_fed_by` / `last_fed_at`, and the same person is on cooldown; a laced feed on a 5-hour-old pet returns `TOO_YOUNG`; on an older pet it inserts a `poisonings` row and the pet turns `poisoned` after 1 to 4 h; `medicate` on that pet returns `CURED` with the poisoner and clears both; `medicate` on a healthy pet returns `HEALTHY`; an unfed poisoned pet dies about 22 h later with cause `poisoned`, an `outcome = 'died'` row, and `eulogy.poisonedBy`. **Permitted tsc break:** `src/pet.ts` and `src/webapp/api.ts` at the new `PetInteractResult` variants and the required `source` field (3W fixes them).
- **3P.**
  - `normalizePets` keeps `sick`; `normalizeItems` and `renderGoods` rewritten for `state.items` (the mustache row moves with it); the Medicine row and its pet chips; the `POST /app/api/medicine` action and its confirmation text; `blackMarket.mustache` is no longer read.
  - Mock: `&sick=1` makes a mock pet sick (a chip appears), medicine succeeds once and clears it, `items` fixture with medicine and the mustache.
  - DoD: reads well at 375px, `node --check` passes.
- **3W.**
  - `pet.ts`: `feedPetFish` (freshness, `source`; the laced and ban parts are slice 4), `giveMedicine`, the card changes (status line, medicine button, `handleMedicine`, popups, eulogies, `CAUSE_LABELS`), `handleButton` passes `source: "card"` and the new result variants, a feed on the card records **no** store activity (it's on the pet card).
  - DoD:
    - The pet card shows `🤢 Sick` for a sick pet and offers `💊 Give medicine` only then (store on); tapping it charges 🫘50, cures, edits the card, posts "💊 {name} gave {pet} medicine." with nobody told what was wrong. A healthy pet's tap charges nothing.
    - From the page: the same, and the pet card's last-action line is **not** changed, the `/store` card's line shows "💊 {name} gave {pet} medicine."
    - A page feed (bucket fish) shows "🍽️ {name} fed {pet}." on the `/store` card and doesn't change the pet card's action line (it does update `last_fed_by`, a fact). A pet-card feed changes the pet card and not the `/store` card.
    - The page JSON never says `poisoned`.
- **3A.**
  - `api.ts`:
    - `feedFish` passes `source: "page"`, and handles `TOO_YOUNG` (409 with `STALE`-like text for now; slice 4 words it) and the rotten pop-up.
    - `state.items`, from `ITEMS` and `itemsAt` with the viewer's place filter. Medicine only with the pet and store on. Priced with `priced()` for sale days.
    - `pets[].sick`.
    - `POST /app/api/medicine`, calling 3W's `giveMedicine`.
    - The mustache buy moves onto `ITEMS.mustache` (price, `perBuy` messages, never on sale; `delivery: "effect"` hands the messages to `addMustache` after the debit). `blackMarket.mustache` is removed from the state.
  - `gear.ts`: delete `MUSTACHE_ITEM` once nothing uses it.
  - DoD: the page parts of 3W's list (the page medicine, the page feed on the `/store` card, `pets[].sick`, no `poisoned` anywhere, `state.items` drives the goods), and `MUSTACHE_ITEM` is gone with tsc clean. A `flows/pets.mjs` scenario covers a page feed, a rotten feed and a page medicine.

### Slice 4: rat poison and the poisoning crime

| Package | Owns | Runs |
|---|---|---|
| **4F Fishing DO** | `src/durable-objects/fishing.ts` | with 4S and 4P |
| **4S Store DO** | `src/durable-objects/store.ts` | with 4F and 4P |
| **4P Page** | `public/app/*` | with 4F and 4S |
| **4W Glue** | takes over `src/storage-service.ts`; adds `src/pet.ts`, `src/warden.ts` | after 4F and 4S |
| **4A Page API** | `src/webapp/api.ts` | after 4W |

- **4F.**
  - Fishing DO migration 15, `STASH_SQL` used everywhere, `HeldFish.laced` / `BucketFish.laced`, the `LACED` take rule, `lace`, `poison`, `restoreStolenFish` clearing the flag, the bust's feed ban and its seize of laced fish, `WardenView.feedBannedUntil`, `recordCrime` counting poisons, `crimeBlotter`'s `poisoned`.
  - DoD (hand-run in your report): laced fish can't be fenced, sold, donated or stolen; a laced fish is not in the legal bucket; it is fed with `use === "eaten"`; a bust seizes it and sets `feedBannedUntil` 7 days out for a poisoning bust only (a poaching bust sets none); a stolen laced fish going home is unlaced; a first poisoning is not free (heat 6, a hot window, wanted).
- **4S.**
  - Store DO migration 13 and `buyItem`, `itemCount`, `useItem`, `giveItemBack`, `seizeItems`.
  - DoD: a hand-run: a second buy within 7 days returns `LIMIT` with `availableAt`; a buy at the 8th day works; `useItem` with no dose is false; a failed lace's `giveItemBack` restores the dose; `seizeItems` zeroes it. The ledger row's source is `rat_poison`, never on the card (the card now reads only the activity log, so nothing shows).
- **4P.**
  - Stash fresh marks and laced rows, the `Lace it` chip and action, the rat poison row in the Black Market goods (from `state.items`), `☠️` blotter row. `normalizeBlackMarket` reads `fresh` and `laced` and no longer reads `mustache`.
  - Mock: `&bm=1&poison=2&laced=1`; mock lace turns a Stash fish laced and spends a dose; mock feed of a laced fish works and says the evidence line; mock blotter has `poisoned`.
  - DoD: reads well at 375px, `node --check` passes.
- **4W.**
  - `storage-service.ts` wrappers. `pet.ts`: the slice 4 lines of `feedPetFish` (laced, ban, the crime, the activity record). `warden.ts`: `settleArrest` seizes `OFFENSES[resolution.offense].penalty.seizeItems` through `seizeStoreItems` (never `if (offense === "poisoning")`), and logs failures.
  - DoD: a laced feed commits the poisoning crime once (the poisoner is hot, wanted); a banned feeder's card feed is refused with `FEED_BAN_LINE` and the fish stays put; a poisoning bust seizes the Stash and the doses through `seizeItems`. **Permitted tsc break:** `src/webapp/api.ts` at the changed feed results, until 4A.
- **4A.**
  - `api.ts`: the Stash JSON (`fresh`, `laced`, no quote for a laced fish), `wanted` excluding laced, `POST /app/api/lace`, the rat poison buy (404 rule, `LIMIT` text with the date from `formatEasternDate`, `CANT_AFFORD`), `feedFish` words `TOO_YOUNG` and `FEED_BANNED`, `fence` and `donate` map `LACED` to the 409s in `FENCE_LINES` / `GONE`, the blotter passes `poisoned`. 
  - DoD, plus a `flows/poison.mjs` scenario (buy, lace, feed, the poisoner is hot, the pet turns sick after onset, medicine cures, a bust seizes and bans):
    - A locked viewer's state has `blackMarket: null`, no black-market `items`, and `lace` / rat-poison `buy` answer 404 exactly like an unknown route.
    - A full run: buy poison, lace a Stash fish, feed it from the page: the pet is **not** shown sick until it takes hold (1 to 4 h), the poisoner is hot (wanted) at once, the `/store` card says "🍽️ {name} fed {pet}.", and nothing is posted in the chat.
    - A banned person's feed (card or page) is refused with `FEED_BAN_LINE` and the fish stays in their bucket.
    - A poisoning arrest reads like any other; the penalty line doesn't mention poison; the bust seizes the Stash and the doses.
    - A feed of a laced fish to a pet under 24 h is refused and the fish is back.
    - The page JSON for another viewer or the legal bucket never carries `laced`.

### Slice 5: awards, reporting, docs

| Package | Owns | Runs |
|---|---|---|
| **5A Awards data** | `src/awards.ts`, `src/museum-catalogue.ts` (only if needed), `scripts/test-museum.mjs` | with 5P |
| **5P Page** | `public/app/*` | with 5A |
| **5R Reporting** | `src/pet.ts`, `src/webapp/api.ts` (takes over) | after 5A |

- **5A.**
  - `AWARDS_VERSION` becomes **3** (a silent re-check; `BACKFILL_SETS` stay as they are, every new counter is forward-only).
  - Events: `{ kind: "feed"; rotten?: boolean }`, `{ kind: "cure"; was: "sick" | "poisoned" }`, `{ kind: "poison_ended"; outcome: "died" | "survived" }` (for a poisoner).
  - `statUpdates` (all `forward`): `feed` with `rotten` → `rotten_fed` add; `cure` → `cured_sick` or `cured_poisoned` add; `poison_ended` → `poison_deaths` or `poison_survived` add. The existing `feeds` counter still moves on every feed.
  - Trophies:

| Id | Group | Emoji · name | Rule | Flags |
|---|---|---|---|---|
| `nurse` | pet | 💊 Nurse, "Cure a sick pet" | `cured_sick >= 1` | |
| `paramedic` | pet | 🚑 Paramedic, "Cure a poisoned pet" | `cured_poisoned >= 1` | (none: not secret. Poison is no secret, since the crime blotter counts pets poisoned and the Black Market sells it) |
| `food_critic` | pet | 🤢 Food Critic, "Feed a pet a rotten fish" | `rotten_fed >= 1` | `secret` |
| `cold_blooded` | lawless | ☠️ Cold Blooded, "A pet you poisoned died" | `poison_deaths >= 1` | (not private) |
| `pulled_through` | lawless | 🩺 Pulled Through, "A pet you poisoned survived" | `poison_survived >= 1` | (not private) |

  - `test-museum.mjs`: every new trophy is earnable from its events, the secret ones are `secret`, the lawless two are `lawless` and not honors, `AWARDS_VERSION >= 3`, `BACKFILL_SETS` unchanged, none of the new counters is a backfilled one, a `feed` without `rotten` moves no rotten counter, `cure` and `poison_ended` move only their counters.
  - DoD: `npm run test:museum` passes; `tsc` clean.
- **5P.**
  - Mock trophies for the five (earned fixtures under the right groups), so the Trophies tab shows them (`&bm=1` shows the lawless two). Nothing else.
  - DoD: `node --check` passes, reads well at 375px.
- **5R.**
  - `postPetEulogies(api, storage, chatId, eulogies)` (storage added; every caller updated: `pet.ts` and `api.ts`'s `postEulogies`): after posting each, for every `eulogy.poisonedBy` records `poison_ended { outcome: "died" }` for that person (`recordMuseumEvent`; lawless, so no public line).
  - `giveMedicine` on `CURED`: `cure { was }` for the giver, and `poison_ended { outcome: "survived" }` for each of `poisoners`.
  - Both feed sites (`handleButton`, `feedFish`) pass `rotten: result.effect === "sick"` on their `feed` event.
  - Trophy lines: the medicine and feed pop-ups show them through `withTrophyLines` (lines, never `publicLines` for a lawless one: `/fish` isn't involved here).
  - DoD: curing a poisoned pet earns 🚑 Paramedic for the giver (the pop-up and the page's toast), and 🩺 Pulled Through for the poisoner (only on their own page); a pet that dies poisoned earns the poisoner ☠️ Cold Blooded and posts only the eulogy; Food Critic on a rotten feed; none of it shows in any public post. `npm run test:museum` passes.

## Orchestration (not for workers)

1. **Order:** slice 1 (1H first, then 1S, 1P, 1W together, then 1T); slice 2 (2M, 2P and the Fishing DO part of 2F together, then the rest of 2F, then 2L, then 2C); slice 3 (3D with 3P, then 3W, then 3A); slice 4 (4F, 4S, 4P together, then 4W, then 4A); slice 5 (5A with 5P, then 5R). Don't start a slice until the one before it has passed review.
2. **Between packages and slices:**
   - Run every check yourself (`npx tsc --noEmit -p .`, `npm run test:webapp`, `npm run test:museum`, `npm run test:poaching`, `npm run test:spoilage`, `npm run test:pets`, `npm run test:flows`, `npm run -s sim:fishing`, `node --check public/app/app.js`).
   - Read the diff against this brief's contracts: names, signatures, migration numbers (Fishing 15, Store 11 / 12 / 13, Pet 7, `AWARDS_VERSION` 3), freshness applied only in the Store DO's `priceOf`, no `await` between a DO read and its write, no runtime imports in the pure modules (`spoilage.ts`, `pet-status.ts`, `pet-config.ts`, `gear.ts`, `warden-math.ts`, `warden-lines.ts`), no `if (offense === "poisoning")` anywhere, one `STASH_SQL`, the laced take rule, nothing secret in the state JSON (no `poisoned`, no `laced` outside the viewer's own Stash block), no poison word on a public surface (arrest lines, penalty line, posts, `/trophies` except the secret Paramedic trophy once earned), a page feed never touching the pet card's last-action line, and `recordStoreActivity` called from exactly the places in the activity table.
   - Check that no worker reverted something the owner changed: `git diff` should show only that package's files.
   - Fix small deviations directly, or send the package back with the exact contract line.
3. **Sim:** after slice 1, read the `sim-poaching` table with the owner. Retune the guesses (cooler prices, `POISON_HEAT`, the length of the unfed-poisoned race, about 22 h) before slice 2 builds on them.4. **Docs**, after slice 5 (orchestrator, not a worker): README (the pet section: statuses, medicine, the card's 🤢 Sick; the store section: coolers, spoilage (it starts at deploy), medicine, the activity line; the Black Market: rat poison, lacing, the `crime` switch row mentions poisoning; the museum section: the five trophies; the checks list gains `npm run test:spoilage` and `npm run test:pets`) and `RELEASE_NOTES.md` (crime and spoilage together), and tick off the cooler line in `TODO.txt`. Commit only when the user asks: on the `spoilage` branch (check the branch first), never on `main`.
5. **Dev deploy and UI test** (`npm run deploy:dev`, which stamps the page assets). To see aging without waiting days, set the dev-only `SPOILAGE_SINCE_OVERRIDE` (epoch seconds, a few days back) under `env.dev.vars` in `wrangler.jsonc` for the dev deploy, and **remove it before any prod deploy** (it must never be in the prod vars; it is in the prod checklist):
   - [ ] Without the override, on a freshly migrated chat: every fish shows 🟢 and sells at full price, and held fish don't rot on the spot.
   - [ ] With the override: a fresh, a ripe and a rotten fish in the bucket show 🟢 / 🟡 / 🤢; quotes fall with age and a rotten one quotes 🫘1; selling it pays 🫘1. The Stash shows the same marks and the fence pays 🫘1 for a rotten one.
   - [ ] Buy a 🧊 Cooler (🫘50): fish that were already aging don't get fresher, but age slower from then on. Nothing about it on the `/store` card.
   - [ ] Museum: donating a rotten fish is refused ("The curator holds their nose."); a ripe one is accepted. `/store` card says "🏛️ … donated …".
   - [ ] Pet card: feed a pet a rotten fish from the card: pop-up says it was rotten, card shows "🤢 Sick", nothing posted, the pet card's last-action line names the feeder. Feed from the page instead: the `/store` card says "🍽️ … fed …", the pet card's last-action line is unchanged, the same person is on cooldown. The sickness ends by itself after 12 h.
   - [ ] 💊 on the card and from the page: the button only shows for a sick pet, charges 🫘50, posts "💊 … gave … medicine." with no reason, edits the card (card button) or the `/store` card (page). A healthy pet's tap charges nothing.
   - [ ] Rat poison (a poacher's Stash): a locked viewer gets 404 on every Black Market endpoint; buy a dose; a second buy within a week is refused; lace a Stash fish (not one on the dock); the row shows ☠️ Laced and can't be fenced or donated; feed it to a pet older than 24 h from the page: nothing in the chat, the `/store` card says an ordinary feed, the poisoner is wanted at once, the pet's card turns "🤢 Sick" 1 to 4 h later and drains fast. A pet under 24 h refuses it and the fish comes back.
   - [ ] Medicine cures the poisoned pet and the giver sees 🚑 Paramedic. An unfed poisoned pet dies about 22 h later with "☠️ … died. The vet found rat poison." and the poisoner sees ☠️ Cold Blooded on their own page.
   - [ ] A tip on the poisoner while hot is correct. A bust: the arrest reads like any other, the Stash and the doses are seized, a banned feeder's card and page feeds are refused for 7 days (and medicine still works), the blotter shows "☠️ pets poisoned".
   - [ ] With `crime` off: no Black Market, no lacing, no ban. With `pet` off: no medicine row. With `store` off: no medicine button.
   - [ ] The page at 375px, light and dark.
6. **Prod**, only when the user asks. The combined crime and spoilage release:
   - [ ] Deploy `crime` and spoilage together. The `crime` switch is on by default. Migrations run on first request: Fishing to 15, Store to 13, Pet to 7. `AWARDS_VERSION` 3 re-checks every chat's museum once, silently.
   - [ ] `SPOILAGE_SINCE_OVERRIDE` is not in the top-level (prod) vars; it lives, if anywhere, only under `env.dev.vars`.
   - [ ] Re-register the prod webhook with the README's `allowed_updates` list, which includes `message_reaction`, and make the bot a group admin.
   - [ ] Re-run `setMyCommands`: `/museum` is gone. Add `/setfishingthread` to the owner's notes, not the public menu.
   - [ ] Announce spoilage and coolers in the release notes, the same day: fish start spoiling now, and coolers and medicine are in the store.
   - [ ] Delete `WARDEN_DEBUG` from the dev vars, or leave it dev-only (it's never in prod vars).

## Questions for the owner

Each one is decided as written above. Say if you want it changed.

1. **Spoilage starts at deploy, per chat** (the owner's decision): `store_settings.spoilage_since` is written once by Store migration 11, and a fish ages from the later of its catch and that time. No date to set.
2. **The new status type is `PetStatusId`** and the new field is `PetStatus.status`, because `PetStatus` already names the pet-card data interface. The registry is still called `PET_STATUSES`, as in the plan.
3. **`pet-math.ts` stays a thin binding** and the math moves to a new pure `src/pet-status.ts` (rules injected), because `pet-math.ts` imports `pet-config.js` and Node can't load it for `npm run test:pets`.
4. **The starve window follows the status through time** (a fraction of the window per piece), so 12 h empty while healthy then poisoned leaves 2 h, not an instant death or a full reset. Running away keeps its fixed 48 h.
5. **Sickness is two stored times** (`sick_until`, `poison_at`), not a status string. The poison takes hold at `poison_at`, lazily, like the meters.
6. **A pet that looks healthy can't be cured**, even with poison pending. Medicine cures the status it is in right now; a sick pet with poison pending stays on course to be poisoned.
7. **An overfed pet throws a laced fish up:** no poison, and the poisoning offense is only committed when poison actually sets (`effect: "poison"`). A pet under 24 h refuses the fish (no offense, fish goes back). A pet already poisoned still counts as a poisoning.
8. **Only Stash fish can be laced,** and not while on the dock. So a poisoner needs a poached or stolen fish and has to pack up first.
9. **"One dose a week" is a rolling 7 days** from your last buy, not a calendar week.
10. **Poisoning arrests use the same anonymous lines as poaching and theft,** and the penalty line says nothing about the feed ban, so the chat can't tell. The banned person hears it when they try to feed.
11. **The feed ban is 7 real days** (not fishing days), blocks feeding pets (card and page), and doesn't block petting, playing or medicine.
12. **Medicine is bought and used in one step** (no inventory) and is on sale on sale days. The charge is refunded if the pet turns out not to need it. Owner: fine for now; a personal inventory (holding medicine, poison and the like) may come later, so keep the item registry ready for a "held" item without building it.
13. **🚑 Paramedic is a normal (not secret) trophy** (owner decision): poison isn't a hidden mechanic, since the crime blotter shows pets poisoned, so there's nothing to hide. Earning it still tells the giver that the sickness they cured was poison.
14. **Freshness is the current holder's, recomputed:** a fish's spoil age is always computed over its whole held life under the **current holder's** cooler history (see "Derived, not stored"). A stolen fish ages under the thief's, and a fish returned to its angler under the angler's again. It's an accepted simplification: steals are rare, and per-holder segments would need cross-DO writes.
15. **Store activity: existing sales and upgrades move onto the new `store_activity` log** (written in the same step as the money), rather than staying merged with ledger reads, so `card()` has one source and no per-kind branches. Bottles and fund donations are written by the Worker after success (which removes the refund exclusion). The Store DO's migration 12 seeds the log with the one row today's card would show. Fence sales, licenses, coolers, worms, the chart, poison and mustache buys, and lacing never write.
16. **A page feed updates the pet's facts** (`last_fed_by` / `last_fed_at`, `caretakers`) **but not the pet card's action line** (owner decision: facts are recorded wherever the action happened; only the display line depends on the place). The starved eulogy stays accurate. A `poisoned` eulogy shows no feeder line.
17. **A pet-card feed isn't on the `/store` card**, and a page medicine isn't on the pet card's line, per the rule "on the card of the place it was taken". The public "💊 … gave … medicine." post in the chat happens either way.
18. **The store card's line only holds the latest action:** a poisoner's feed is the clue only until someone else's sale or feed replaces it.
19. **Cooler tier names have no emoji** in the data (the line is 🧊); the plan's per-tier emoji (🪣 🧊 ❄️ 🥶) can be added later as an optional `GearTier.emoji`.
