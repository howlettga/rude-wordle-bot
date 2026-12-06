# Gardening v1: execution

The design is `docs/garden-plan.md`; read it first, especially "Decided (12-03)". This brief splits v1 into five packages
with fixed file ownership and exact contracts. Where this brief and the plan's proposed numbers differ, **this brief
wins** (the catalog below is final for v1).

Order: **package A** first. Then **package B**. Then **C, D and E in parallel.** Then the main session integrates.

The worktree is `/Users/howlettga/dev/personal/rude-bot-garden`, branch `garden`, stacked on `public-titles` (titles have a
`public?: true` flag). Work only inside that folder.

## Rules for every package

- Only edit the files your package owns. If you need a change elsewhere, say so in your report instead.
- Never run prettier or any formatter, and never rebuild or reset a file from git.
- No commits, no pushes, no deploys.
- Match the codebase's comment style: plain sentences that say why, no emoji in logs.
- Stored ids (plant ids, ledger sources, award ids, collection ids, perk keys) are never renamed.
- Pure modules (`garden-plants.ts`, `garden-math.ts`, `spoilage.ts`, `collections.ts`, `awards.ts`) keep no runtime
  imports, so Node test scripts can load them.
- Finish with `npx tsc --noEmit -p .` clean (or list the remaining errors that belong to another package), plus your checks.

## Shared contracts

### Catalog: `src/garden-plants.ts` (package A)

```ts
export type PlantKind = "vegetable" | "fruit" | "flower" | "herb" | "tree";
export type Season = "spring" | "summer" | "fall" | "winter";
// A holiday window on the calendar (Eastern date), the same every year and in both hemispheres.
export interface HolidayWindow { month: number; fromDay: number; toDay: number } // month 1-12, days inclusive

export interface PlantType {
  id: string;                    // stored, never renamed
  name: string;
  kind: PlantKind;
  stages: string[];              // emoji per stage; the last is mature
  seedPrice: number;             // list price, beans
  growDays: number;              // moist, in-season days to ripe (or to mature, for a decorative plant)
  seasons: Season[] | "all";
  holiday?: HolidayWindow;       // a holiday plant: plantable and "in season" only inside the window
  thirstDays: number;            // days one watering lasts
  harvest: {
    produce: string;             // emoji
    count: [number, number];     // inclusive
    regrowDays: number | null;
    maxHarvests: number | null;  // with regrowDays: harvests before the plant is spent and the tile clears
  } | null;                      // null: always decorative
  value: number;                 // beans per fresh produce (0 for decorative)
  keepDays: [fresh: number, rotten: number]; // produce spoilage ([0, 0] for decorative)
  petFood: number;               // food per produce; 0 = pets won't eat it
}
export const PLANTS: PlantType[];
export const PLANT_BY_ID: Map<string, PlantType>;
export function isPlantId(value: unknown): value is string;
export function isDecorative(plant: PlantType): boolean; // harvest === null
```

The v1 catalog, in this order. Stages are listed as emoji strings. "×a–b" is the harvest count. Regrowing plants show
"regrow d / max".

| id | name | kind | stages | seed | grow | seasons | thirst | harvest | value | keep | petFood |
|---|---|---|---|---|---|---|---|---|---|---|---|
| lettuce | Lettuce | vegetable | 🌱🥬 | 2 | 2 | all | 7 | 🥬 ×1 | 4 | 2/5 | 6 |
| carrot | Carrot | vegetable | 🌱🌿🥕 | 3 | 3 | all | 7 | 🥕 ×1–2 | 4 | 5/14 | 10 |
| potato | Potato | vegetable | 🌱🌿🥔 | 4 | 5 | all | 7 | 🥔 ×2–3 | 3 | 7/21 | 12 |
| onion | Onion | vegetable | 🌱🌿🧅 | 4 | 6 | all | 7 | 🧅 ×1–2 | 5 | 7/21 | 0 |
| garlic | Garlic | vegetable | 🌱🌿🧄 | 5 | 8 | all | 7 | 🧄 ×2–4 | 4 | 7/21 | 0 |
| herbs | Herbs | herb | 🌱🌿 | 8 | 4 | all | 7 | 🌿 ×1, regrow 3 / 10 | 3 | 2/5 | 4 |
| tulip | Tulip | flower | 🌱🌿🌷 | 4 | 5 | all | 7 | 🌷 ×1 | 8 | 3/7 | 0 |
| rose | Rose | flower | 🌱🌿🌹 | 12 | 10 | all | 7 | 🌹 ×1, regrow 5 / 8 | 8 | 3/7 | 0 |
| daisy | Daisy | flower | 🌱🌿🌼 | 2 | 4 | all | 14 | none | 0 | 0/0 | 0 |
| cactus | Cactus | tree | 🌱🌵 | 10 | 14 | all | 28 | none | 0 | 0/0 | 0 |
| tree | Tree | tree | 🌱🌿🌳 | 20 | 21 | all | 21 | none | 0 | 0/0 | 0 |
| broccoli | Broccoli | vegetable | 🌱🌿🥦 | 5 | 6 | winter | 7 | 🥦 ×1 | 9 | 4/10 | 10 |
| evergreen | Evergreen | tree | 🌱🌿🌲 | 15 | 14 | winter | 21 | none | 0 | 0/0 | 0 |
| strawberry | Strawberry | fruit | 🌱🌿🍓 | 15 | 8 | spring | 7 | 🍓 ×2–3, regrow 4 / 8 | 3 | 2/5 | 6 |
| peas | Peas | vegetable | 🌱🌿🫛 | 10 | 6 | spring | 7 | 🫛 ×2, regrow 3 / 6 | 3 | 3/7 | 6 |
| cherry_blossom | Cherry blossom | tree | 🌱🌿🌸 | 20 | 21 | spring | 21 | none | 0 | 0/0 | 0 |
| tomato | Tomato | fruit | 🌱🌿🍅 | 15 | 8 | summer | 7 | 🍅 ×2, regrow 4 / 8 | 4 | 3/8 | 8 |
| corn | Corn | vegetable | 🌱🌿🌽 | 6 | 9 | summer | 7 | 🌽 ×1–2 | 8 | 4/10 | 12 |
| pepper | Pepper | vegetable | 🌱🌿🌶️ | 12 | 8 | summer | 7 | 🌶️ ×1–2, regrow 4 / 8 | 5 | 5/12 | 0 |
| watermelon | Watermelon | fruit | 🌱🌿🍉 | 25 | 14 | summer | 7 | 🍉 ×1 | 50 | 7/21 | 25 |
| sunflower | Sunflower | flower | 🌱🌿🌻 | 6 | 10 | summer | 7 | 🌻 ×1 | 15 | 4/10 | 0 |
| pumpkin | Pumpkin | vegetable | 🌱🌿🎃 | 20 | 14 | fall | 7 | 🎃 ×1 | 45 | 14/45 | 25 |
| apple | Apple tree | fruit | 🌱🌿🌳🍎 | 40 | 21 | fall | 7 | 🍎 ×3–5, regrow 7 / 10 | 4 | 7/21 | 10 |
| holiday_tree | Holiday tree | tree | 🌱🎄 | 15 | 7 | (holiday Dec 1–31) | 14 | none | 0 | 0/0 | 0 |
| shamrock | Shamrock | flower | 🌱☘️ | 5 | 3 | (holiday Mar 1–17) | 14 | none | 0 | 0/0 | 0 |

- A holiday plant has `seasons: []` and a `holiday` window. Out of its window it's dormant: it keeps its stage, never
  thirsts and never dies.
- Onion, garlic, pepper and flowers have `petFood: 0` (pets won't eat them; onions and garlic are bad for pets).
- 🍆 and 🍑 are never added.

### Config and math: `src/garden-math.ts` (package A)

```ts
export const GARDEN_CONFIG = {
  WILT_AFTER_DRY_DAYS: 3,      // after thirstDays without water
  DEATH_AFTER_DRY_DAYS: 7,     // after thirstDays without water
  WILT_SETBACK: 0.25,          // share of growth lost when a wilted plant is watered
  PLOTS: [                     // tier index -> side length and price; tier 0 is free
    { size: 3, price: 0 },
    { size: 4, price: 150 },
    { size: 5, price: 600 },
    { size: 6, price: 2000 },
  ],
  SEED_MAX_HELD: 20,           // per plant
  SHARE_EVERY_DAYS: 1,         // fishing days between shares per person
} as const;

export type TileState = "growing" | "thirsty" | "wilted" | "dead" | "ripe" | "dormant";

// A planted tile as stored. All times epoch seconds; growth and dry are days.
export interface TileRow {
  plant: string;
  plantedAt: number;
  growth: number;      // moist, in-season days banked
  dry: number;         // in-season days since the last watering
  harvests: number;
  dead: boolean;       // sticky once true
  updatedAt: number;
}

// Season at an instant for a latitude (meteorological; flipped when lat < 0). Months by the Eastern calendar.
export function seasonAt(nowSec: number, lat: number): Season;
// Whether a plant grows at this instant: "all", its seasons, or inside its holiday window.
export function inSeason(plant: PlantType, nowSec: number, lat: number): boolean;
// Brings a tile from row.updatedAt to nowSec: splits the span at season (and holiday window) boundaries; while in season,
// dry advances, and growth advances only while dry < thirstDays; dead once dry >= thirstDays + DEATH_AFTER_DRY_DAYS;
// growth caps at growDays. Out of season nothing advances. Returns a new row (updatedAt = nowSec). Pure.
export function advanceTile(row: TileRow, plant: PlantType, nowSec: number, lat: number): TileRow;
// The derived view of an up-to-date row.
export function tileView(row: TileRow, plant: PlantType, nowSec: number, lat: number): {
  state: TileState;        // dead > dormant > wilted > thirsty > ripe > growing (first match wins)
  emoji: string;           // 🍂 when dead, 🥀 when wilted, else the stage emoji
  stage: number;           // 0..stages-1; the last only when ripe/mature
  moisture: number;        // 1 just watered, falling to 0 at thirstDays; 0 after
  progress: number;        // growth / growDays, 0..1
};
// Watering an up-to-date row: dry = 0; a wilted (not dead) plant loses WILT_SETBACK of its growth. Dead stays dead.
export function waterTile(row: TileRow, plant: PlantType, nowSec: number, lat: number): TileRow;
// Harvest an up-to-date ripe row: the count rolled from random() in [0,1), and the row after (null when the tile clears:
// a one-harvest plant, or the last of maxHarvests). A regrowing plant drops back to growDays - regrowDays.
export function harvestTile(row: TileRow, plant: PlantType, random: () => number): { count: number; row: TileRow | null };
export function canPlant(plant: PlantType, nowSec: number, lat: number): boolean; // in season (or in its window)
export function plotSize(tier: number): number;
export function nextPlot(tier: number): { tier: number; size: number; price: number } | null;
```

### Spoilage: `src/spoilage.ts` (package A)

`freshnessOf(ageDays, keep?: { freshDays: number; rottenDays: number })`. Without `keep` it uses `SPOILAGE` exactly as
today, so fish don't change. With it, the same bands and linear ripe slope use the produce's days. `freshPrice` and
`freshFood` are unchanged.

### Garden DO: `src/durable-objects/garden.ts` (package B)

One per chat: `idFromName("garden_" + chatId)`. SQLite with the `_schema_migrations` pattern (copy Store's).

Tables (migration 1):
- `settings (id INTEGER PRIMARY KEY CHECK (id = 1), lat REAL, lon REAL)`, one row.
- `people (user_id INTEGER PRIMARY KEY, first_name TEXT NOT NULL)`.
- `plots (user_id INTEGER PRIMARY KEY, tier INTEGER NOT NULL DEFAULT 0)`.
- `tiles (user_id, idx, plant, planted_at, growth REAL, dry REAL, harvests INTEGER, dead INTEGER, dead_reported INTEGER DEFAULT 0, updated_at, PRIMARY KEY (user_id, idx))`.
- `seeds (user_id, plant, count, PRIMARY KEY (user_id, plant))`.
- `produce (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id, plant, picked_at, status TEXT NOT NULL DEFAULT 'held')`. status: 'held', 'sold', 'eaten' or 'donated'.
- `harvest_log (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id, first_name, plant, count, at)`: for the monthly award and the title.
- `shares (user_id INTEGER PRIMARY KEY, day INTEGER NOT NULL)`: the fishing day of the last share.

The location is the default (`storedOrDefaultLocation(stored, env)`, as Store does) unless set. `lat` drives the
seasons; the fishing day for shares uses `fishingDayNow(location).dayNumber`.

Public methods (all bring the caller's tiles up to date first via `advanceTile`, and write back):

```ts
export interface GardenTileView { idx: number; plant: string; name: string; emoji: string; state: TileState; stage: number; moisture: number; progress: number }
export interface GardenView {
  tier: number; size: number;
  tiles: GardenTileView[];                          // planted tiles only; empty soil is any idx in [0, size*size) not listed
  seeds: { plant: string; count: number }[];        // count > 0 only
  produce: { id: number; plant: string; pickedAt: number }[]; // status 'held', oldest first
  season: Season;
  canShare: boolean;
  newlyDead: number;                                // tiles that died since last reported (then marked reported)
}
setLocation(location: GeoLocation | null): Promise<void>;
view(userId: number, firstName: string): Promise<GardenView>;
addSeeds(input: { userId: number; firstName: string; plant: string; count: number }): Promise<{ ok: true } | { ok: false; reason: "TOO_MANY" | "OUT_OF_SEASON" | "UNKNOWN" }>;
upgradePlot(input: { userId: number; toTier: number }): Promise<{ ok: true; tier: number } | { ok: false; reason: "NOT_NEXT" }>; // only tier+1
plant(input: { userId: number; firstName: string; idx: number; plant: string }): Promise<{ ok: true } | { ok: false; reason: "OCCUPIED" | "NO_SEED" | "OUT_OF_SEASON" | "OFF_PLOT" | "UNKNOWN" }>;
water(input: { userId: number; idxs: number[] }): Promise<{ watered: number }>;  // only living planted tiles count
harvest(input: { userId: number; firstName: string; idx: number }): Promise<{ ok: true; plant: string; count: number; produceIds: number[] } | { ok: false; reason: "NOT_RIPE" | "EMPTY" }>;
clear(input: { userId: number; idx: number }): Promise<{ ok: true; plant: string } | { ok: false; reason: "EMPTY" }>;
takeProduce(input: { userId: number; produceId: number; use: "sold" | "eaten" | "donated" }): Promise<{ ok: true; produce: { id: number; plant: string; pickedAt: number } } | { ok: false; reason: "NOT_YOURS" | "GONE" }>;
returnProduce(produceId: number): Promise<void>;   // back to 'held' from sold/eaten/donated
markShared(userId: number): Promise<{ ok: true } | { ok: false; reason: "TOO_SOON" }>;
topGardener(fromSec: number, toSec: number): Promise<{ userId: number; firstName: string; harvests: number } | null>; // SUM(count) in harvest_log; ties: earliest to reach it
plantsLost?: never; // (no such method; Brown Thumb comes from view().newlyDead)
```

- **Holding seeds:** `addSeeds` refuses past `SEED_MAX_HELD` per plant, and refuses an out-of-season plant (you can't buy
  seeds you can't plant).
- **Harvesting:** inserts one `produce` row per piece and one `harvest_log` row. The count is rolled with `Math.random`.
- **Decorative plants** never ripen (`harvest` returns NOT_RIPE). They just reach their last stage.

### Store DO additions (package C)

In `src/durable-objects/store.ts`:

- `gardenPrices(chatId): Promise<{ seeds: Record<string, number>; plots: number[]; onSale: boolean }>`:
  - Each seed's list price less 1 with the museum perk `seed_discount` (never below 1), then the sale.
  - Each plot tier's price with the sale.
- `produceQuotes(userId, items: { plant: string; pickedAt: number }[]): Promise<{ freshness: FishFreshness; price: number; food: number }[]>`:
  - Freshness uses the spoil age with the cooler log (the same `spoilAgeDays` as fish) and `freshnessOf(age, { freshDays, rottenDays })` from the plant's `keepDays`.
  - The price is `freshPrice(value, freshness)`.
  - The food is `freshFood(petFood, freshness)`.
- `sellProduce(input: { userId; firstName; produceId; plant; pickedAt }): Promise<{ amount: number; balance: number }>`:
  - A ledger `sale` row with source `produce` and `item_id = produceId`, in a `transactionSync`.
  - The existing unique sale index makes a retry pay nothing more (return the earlier amount).
  - It calls `settleRoyalties()` first, like the other money paths.
- Seed and plot charges use the existing `charge` and `refund` with sources `seed` and `plot`.

### Storage service (package B adds the Garden methods, package C the Store ones)

- `gardenStub(chatId)`.
- One pass-through per Garden method, named `garden<Method>` (`gardenView`, `gardenAddSeeds`, `gardenUpgradePlot`, `gardenPlant`, `gardenWater`, `gardenHarvest`, `gardenClear`, `gardenTakeProduce`, `gardenReturnProduce`, `gardenMarkShared`, `getTopGardener(chatId, month)`), the last taking an Eastern month the way `getPublicEnemy` does.
- `setLocation` writes the Garden too, next to Fishing and Store.
- Package C adds `getGardenPrices`, `getProduceQuotes`, `sellProduce`.

### Feature switch (package B)

`src/features.ts`: a `garden` entry ("Garden", default **true**), after `pet`. Add `gardenOn(flags)` = garden && store,
next to `crimeOn`.

### The API (package C): `src/webapp/api.ts`

- `Session.garden: boolean` = `gardenOn(flags)`.
- The state gains `garden: session.garden ? {} : null`, so the page shows the place.
- Every garden endpoint returns 409 `GARDEN_OFF` ("The garden is closed in this chat.") when it's off.

`GET /app/api/garden` →

```ts
{
  tier: number; size: number; nextPlot: { size: number; price: number } | null; // price after the sale
  season: Season; onSale: boolean; canShare: boolean;
  tiles: GardenTileView[];
  seeds: { plant: string; name: string; emoji: string; count: number }[];
  shop: { plant: string; name: string; emoji: string; kind: PlantKind; price: number; inSeason: boolean; decorative: boolean;
          growDays: number; thirstDays: number; seasons: Season[] | "all"; holiday: string | null; // "Dec 1–31"
          harvest: string | null;  // "🥕 ×1–2" / "🌿 ×1 every 3 days"
          held: number }[];        // every plant in catalog order, in season or not
  pantry: { id: number; plant: string; name: string; emoji: string; band: "fresh" | "ripe" | "rotten"; price: number; food: number }[];
  balance: number;
}
```

The POSTs each answer `{ text: string, garden: <the GET body>, trophies: { emoji, name }[] }` on success, so the page
re-renders from one response:

| Route | Body | Does | Errors |
|---|---|---|---|
| `/app/api/garden/buy` | `{ plant, count }` (1–5) or `{ plot: true }` | Charge, then `gardenAddSeeds` / `gardenUpgradePlot`, refund on refusal or throw | CANT_AFFORD, TOO_MANY, OUT_OF_SEASON, NOT_NEXT, BAD_REQUEST |
| `/app/api/garden/plant` | `{ idx, plant }` | `gardenPlant` | OCCUPIED, NO_SEED, OUT_OF_SEASON, OFF_PLOT |
| `/app/api/garden/water` | `{ idxs: number[] }` (1–36) | `gardenWater` | – |
| `/app/api/garden/harvest` | `{ idx }` | `gardenHarvest`; museum event `harvest` | NOT_RIPE, EMPTY |
| `/app/api/garden/clear` | `{ idx }` | `gardenClear` | EMPTY |
| `/app/api/garden/sell` | `{ produceId }` | take ('sold'), `sellProduce`, give back on a throw | NOT_YOURS, GONE |
| `/app/api/garden/share` | `{}` | `gardenMarkShared`, then post the plot (see below) | TOO_SOON |

Also:

- **`POST /app/api/feed`** accepts `{ produceId, petId }` as well as `{ fishId, petId }`:
  - Take ('eaten') and quote the produce.
  - Refuse `petFood === 0` as 409 `WONT_EAT` (`"{pet} sniffs it and walks away."`) and give it back.
  - Otherwise `interactWithPet` with `feedAmount: petFood` and `fish: { freshness, laced: false }` (rotten makes it sick, as for fish). Factor a shared helper out of `feedPetFish` in `src/pet.ts` rather than duplicating it: package C may edit `src/pet.ts` for that.
  - Everything else (cooldown, ban, the card line, the museum `feed` event) is the same as a fish feed.
- **`POST /app/api/donate`** accepts `{ produceId }`:
  - Take ('donated'), then `Museum.donate` with `kind: "produce"`, `item` the plant id, `weight: null`.
  - Give it back on a refusal (HAVE_ONE) or a throw.
- **The share post** is plain text through `postToChat`: `🌻 {first}'s garden` and then `size` rows of tile emoji (🟫 for empty soil, the tile's `emoji` otherwise).
- **Brown Thumb:** after any garden read, when `newlyDead > 0`, report the museum event `plant_lost` once.
- **Museum events** (package E defines them): `{ kind: "harvest"; plant: string; count: number }`, `{ kind: "plant_lost" }`, `{ kind: "planted"; plant: string; holiday: boolean }` (after a successful plant).

### Museum and awards (package E)

- **`src/fishing-math.ts`:**
  - `CatalogueEntry.kind` gains `"produce"` and `tier` gains `"produce"`.
  - `CATALOGUE` gets one entry per harvestable plant, after the junk, with `id` the plant id, `emoji` the produce emoji, `minLb 0`, `maxLb 0`.
  - Package E may edit fishing-math.ts for exactly this, importing nothing at runtime: copy the needed id/emoji list from `garden-plants.ts` with a type-only import, or move the catalogue build to accept extra entries. Pick the smallest change and say which.
  - The field guide, record wall and every-species trophies must not include produce.
- **`src/collections.ts`:**
  - `PerkKey` gains `"seed_discount"`, and `MUSEUM_PERKS.SEED_DISCOUNT: 1`.
  - A collection `{ id: "harvest_basket", emoji: "🧺", name: "Harvest Basket", members: (e) => e.kind === "produce", reward: "Seeds cost 🫘1 less", perk: "seed_discount" }`.
- **`src/durable-objects/museum.ts` `donate`:** `kind: "fish" | "junk" | "produce"`. Produce fills an empty case only, like junk (HAVE_ONE otherwise).
- **`src/awards.ts`:**
  - `AwardGroup` gains `"garden"`.
  - Events from the API contract above. Stats: `harvests` (total), `harvests:{month}`, `plants_lost`, `holiday_planted`.
  - Trophies (group garden):
    - 🌱 Green Thumb, "Harvest your first crop" (harvests ≥ 1)
    - 🧺 Bumper Crop, "Harvest 100 crops" (harvests ≥ 100)
    - 🍂 Brown Thumb, "Lose a plant to neglect" (plants_lost ≥ 1)
    - 🎄 Deck the Halls, "Plant a holiday plant" (holiday_planted ≥ 1)
  - The title `{ id: "title:top_gardener", emoji: "🧑‍🌾", name: "Top Gardener", blurb: "Harvest the most this month. Yours only while you lead", public: true }`, computed in `Museum.titles` like 🐾 Pet's Favorite, from `harvests:{month}`.
  - The monthly award `{ prefix: "gardener:", emoji: "🧑‍🌾", title: "Gardener of the Month", blurb: "The most harvests in a month", group: "champion", announced: true, source: "most_harvests" }`.
- **`src/museum-events.ts`:** the `most_harvests` source calls `storage.getTopGardener(chatId, month)`. The detail and phrase are `"{n} harvests"`. Check that `announceMonthly` (or its equivalent) words a Gardener of the Month post sensibly, and add the line if each award has its own.

## Package A: catalog and math (pure)

**Owns:** `src/garden-plants.ts` (new), `src/garden-math.ts` (new), `src/spoilage.ts`, `scripts/test-garden.mjs` (new),
and `package.json` (add `"test:garden": "node scripts/test-garden.mjs"` only).

`test-garden.mjs` follows `scripts/test-spoilage.mjs`'s style. It checks:

- **Catalog sanity:** unique ids, at least 2 stages, positive prices, a decorative plant has a null harvest and value 0, a harvestable one has a positive value and `keepDays[0] < keepDays[1]`, and every decorative plant has `thirstDays >= 14`.
- **The neglect timeline** for a typical plant (thirst 7): watered on day 0, thirsty on day 7, wilted on day 10, dead on day 14. Watering at day 12 revives it with a 25% setback. Watering weekly never pauses growth.
- **Seasons:** a summer plant is dormant in a northern December and growing in a southern December. Dormancy never advances `dry`. A holiday tree is in season on Dec 15 and dormant on Jan 2, never dies in January, and is plantable only in December.
- **Harvest:** a one-harvest plant clears; a regrowing plant drops to `growDays - regrowDays`, and clears after `maxHarvests`. Counts stay within range.
- **Economy:** simulate each harvestable plant with weekly watering and harvest-on-ripe, replanting one-harvest plants. Print beans per tile per day net of seed (fresh value), and check every plant lands within 0.4–2.0. Check that a 3×3 of carrots harvested every 3 days is 🫘5–10 a day.
- **`freshnessOf` with and without `keep`;** without it, it matches today's fish values.

**Checks:** `npm run test:garden`, `npm run test:spoilage` and `npm run test:pets` pass.

## Package B: the Garden DO and wiring

**Owns:**
- `src/durable-objects/garden.ts` (new)
- `src/storage-service.ts` (the Garden methods and `setLocation`)
- `src/build-storage.ts`
- `src/main.ts` (export the class, add `GARDEN: DurableObjectNamespace<Garden>` to `Env`)
- `wrangler.jsonc`: the `GARDEN` binding at the top level **and** under `env.dev`, plus the migration `{ "tag": "v13", "new_sqlite_classes": ["Garden"] }`. Check whether `env.dev` repeats migrations and mirror the existing pattern.
- `src/features.ts`
- `scripts/harness/setup.mjs` (construct a Garden like the Museum, add `GARDEN: ns(garden)`, expose `garden` and its db handle `g`)

Build the Garden DO contract exactly. Use `garden-math.ts` for all growth logic, with none duplicated in the DO.

**Checks:**
- `npx tsc --noEmit -p .` clean.
- `npm run test:flows` still passes (no garden flow yet).
- `npx wrangler deploy --dry-run --env dev --outdir <your scratch dir>` builds and lists the `GARDEN` binding.

## Package C: the Store, the API and the pet

**Owns:** `src/durable-objects/store.ts` (the additions above), `src/storage-service.ts` (the Store methods only; package
B's Garden methods are already there), `src/webapp/api.ts`, `src/pet.ts` (the shared feed helper only), and the new
`scripts/harness/flows/garden.mjs`.

- Follow the take-then-pay-then-give-back pattern and the error style of the existing endpoints.
- Report museum events with the existing `reportToMuseum`, and return its trophies.
- **The flow `garden.mjs`** covers:
  - **Buying seeds:** the price, the sale and CANT_AFFORD.
  - **Out of season:** summer seeds refused in the harness's October date (northern fall). Holiday tree seeds are refused in October; move the clock to December and they're allowed.
  - **Growing:** plant, water, advance the clock (`w.setNow`), ripe, harvest, produce in the pantry.
  - **Neglect:** a plant left 14 days dies and `newlyDead` is reported once.
  - **Selling produce,** fresh and then ripe at a lower price, and the ledger row.
  - **Feeding:** a carrot to a pet, and a WONT_EAT onion.
  - **Donating** produce to the museum, then HAVE_ONE on a second.
  - **Upgrading the plot** to 4×4.
  - **Sharing:** the post text, then TOO_SOON the same day.
  - **`GARDEN_OFF`** with the switch off.

**Checks:** `npx tsc --noEmit -p .`, `npm run test:flows` (all, including yours), `npm run test:webapp`.

## Package D: the page

**Owns:** `public/app/app.js`, `public/app/index.html`, `public/app/app.css`.

- **A 🌱 Garden place** in `PLACES`, after the Museum: `visible: (s) => !!s.garden`. It loads `GET /app/api/garden` on first open the way the Museum loads its data (a loading line, an error with retry). Use the tabbed-place pattern (`renderTabbedPlace`, `<place>-tabs`, `<place>-tab-<id>` divs) with three tabs: 🌱 Plot, 🛒 Seeds, 🧺 Pantry.
- **🌱 Plot:**
  - A `size × size` grid of square tiles, sized to fit a 375px phone.
  - Each tile shows its emoji (🟫 soil when empty) over a soil background coloured by `moisture`: dark brown at 1, lighter as it falls, pale cracked tan when thirsty, grey when wilted. There's a thin water bar along the bottom, and a corner badge: 💧 thirsty, ✨ ripe, 💤 dormant.
  - A mode row: 🌱 Plant, 💧 Water, 🧺 Harvest, 🧹 Clear.
    - **Plant:** pick a seed from a tray of held seeds, then tap an empty tile.
    - **Water:** tap tiles to select several, then the bottom button "Water N". Thirsty tiles pulse, and there's an "N need water" count.
    - **Harvest:** tap a ripe tile, then the button.
    - **Clear:** tap a tile, then the button, which asks to confirm when the plant is alive.
  - Below the grid: the season ("❄️ Winter"), the plot size, and the next plot's price as a button ("Expand to 4×4 · 🫘150"), plus a 📣 Share button (disabled with a note when `canShare` is false).
  - Watering animates: a 💧 drop, the soil darkening over about 0.5s, and the existing haptic. Plain CSS.
- **🛒 Seeds:**
  - The shop list in catalog order, in-season first, then out of season greyed with ❄️ (or "Dec 1–31" for holiday plants).
  - Each row: emoji, name, price (struck through with the sale price on a sale day, like other rows), "Grows in N days", the harvest summary or "Decorative · hardy", and "You have N".
  - Selecting a row, the bottom button buys one (or a small 1/5 count control if it fits the page's existing patterns).
- **🧺 Pantry:**
  - Produce oldest first, with its band (fresh / ripe / rotten, the same badges the bucket uses for fish) and price.
  - Selecting one, the actions are Sell for 🫘N, Feed to {pet} (one chip per living pet, like the bucket's feed chips; hidden when `food` is 0) and Donate (when the museum is on).
- Every action re-renders from the response's `garden`, shows its `text` as the toast, and shows trophies like the other actions.
- **Mock mode** (`?mock=1&place=garden`): fixture data with a few planted tiles in different states, seeds, a pantry, and faked POST answers that follow the real rules closely enough to click through. Document the new mock switches in the header comment.
- **Keep the page's existing patterns:** `$`, `el`, `tile`, the selection model and Telegram's MainButton, haptics, and the header comment listing endpoints.

**Checks:** `node --check public/app/app.js`. Open `public/app/index.html?mock=1&place=garden` mentally against the code
paths: no runtime calls to functions that don't exist.

## Package E: museum and awards

**Owns:** `src/fishing-math.ts` (the catalogue change only), `src/collections.ts`, `src/awards.ts`,
`src/museum-catalogue.ts`, `src/durable-objects/museum.ts`, `src/museum-events.ts`, `scripts/test-museum.mjs`.

- Build the museum and awards contract.
- `scripts/test-museum.mjs`: checks for the new collection, perk, trophies, title (`public: true`) and monthly award, and that produce stays out of the field guide and record wall lists.
- `README.md` and `RELEASE_NOTES.md` belong to the main session (it writes them at integration).

**Checks:** `npx tsc --noEmit -p .` (errors only in package C or D files are fine; list them), `npm run test:museum`,
`npm run sim:fishing`.
