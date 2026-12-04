# Our Community Garden: execution

The design is "Our Community Garden" at the top of `docs/garden-plan.md`, through "Phases"; read it first. This brief builds it on the personal-plot v1 already on this branch (`docs/garden-execution.md`, commit `fa441a8`). Reused as they are: the catalog, the growth math, seasons, the seed shop, the pantry, produce spoilage and pricing, pet feeding, and the museum hooks. Personal plots stay, opened only while the community garden is at 8×8 and the `garden_plots` switch is on.

**Order:** package 1, then package 2, then packages 3, 4, 5 and 6 in parallel, then integration in the main session.

**Worktree:** `/Users/howlettga/dev/personal/rude-bot-garden`, branch `garden`. Work only inside that folder.

## Rules for every package

- Only edit the files your package owns. If you need a change elsewhere, say so in your report instead.
- Never run prettier or any formatter, and never rebuild or reset a file from git.
- No commits, no pushes, no deploys.
- Match the codebase's comment style: plain sentences that say why, no emoji in logs.
- Stored ids (plant ids, award ids, feature keys, ledger sources) are never renamed.
- Pure modules (`garden-plants.ts`, `garden-math.ts`, `garden-lines.ts`, `collections.ts`, `awards.ts`) keep no runtime imports.
- **No soil or health number ever reaches a player.** The API sends soil as a band and the land as a mood.
- Personal plots keep working: every existing personal path behaves as before whenever personal plots are open.
- Finish with `npx tsc --noEmit -p .` clean (or list the remaining errors that belong to another package), plus your checks.

## The voice

Every garden line is kind, warm and community-minded: the opposite of the bot's usual rudeness. It thanks people, celebrates together, and never blames anyone. Examples:
- "Thank you for watering, Ann! 💧"
- "Our garden grew to 7×7 this week! Thank you, everyone. 🌳"
- "Our garden is thirsty. A little water would mean a lot. 🥀"
- "The watering can is resting. The next watering is back in 12 minutes. 💧"

All of it lives in `src/garden-lines.ts`. No other file writes garden copy except the page's static labels.

## Shared contracts

### `src/garden-math.ts` additions (package 1)

**`TileRow` gains:**
- `ripeAt: number | null`: set by `advanceTile` at the exact moment growth reaches `growDays` (harvestable plants only). `plantTile` sets it to null, and so does a regrow.
- `soil: number`: 0..100. `plantTile` doesn't set it; the caller keeps the tile's soil across plantings.

Personal plots pass soil 50 and ignore the rest, so their behaviour doesn't change. `advanceTile` takes an optional `growthScale` (default 1) multiplying growth.

```ts
COMMUNITY: {
  START_SIZE: 6, MIN_SIZE: 4, MAX_SIZE: 8,
  GRACE_HOURS: 24,                // after ripening, only the planter can harvest (not for garden-owned plants)
  SEED_AFTER_DAYS: 3,             // ripe and unpicked this many days after the grace window: the crop goes to seed
  ESTABLISH_EXTRA_DAYS: 4, ESTABLISH_MIN_DAYS: 7,  // established at max(MIN, growDays + EXTRA) days in the ground
  CAN_SIZE: 3, CAN_REFILL_MINUTES: 30,             // the chat's shared can: each watering returns this long after use
  PLANTS_PER_PERSON: 3,           // your own, non-garden-owned, living plants at once
  JUDGE_WEEKDAY: 0,               // Sunday; judged on the first touch after that day's sunrise
  SOIL: {
    START: 50, NEUTRAL: 50, DRIFT: 0.02,                       // daily, toward NEUTRAL
    LIVING: 1, PERENNIAL_OR_COVER: 2, MULCH: 0.5, BARE: -1,    // daily per tile
    DIVERSITY_SPECIES: 6, DIVERSITY_BONUS: 0.5,                // daily per planted tile when that many species grow
    CHOP_DROP: 8, GO_TO_SEED: 5, COMPOST: 6,
    TILL: -8, HARVEST_ONCE: -6, HARVEST_REGROW: -2,
    GROWTH_AT_100: 1.25, GROWTH_AT_0: 0.8,                     // growth scale, linear through 1 at 50
    YIELD_BONUS_AT: 80, YIELD_PENALTY_BELOW: 20,               // +1 / -1 (min 1) harvest count
  },
  BIG_CROP_VALUE: 40, TROUBLE_SHARE: 1 / 3, POSTS_PER_DAY: 2,
},
```

**New pure functions:**

```ts
export type SoilBand = "rich" | "good" | "neutral" | "tired" | "depleted";  // >=75, >=58, >=42, >=25, else
export function soilBand(soil: number): SoilBand;
export type LandMood = "thriving" | "healthy" | "needs_love" | "struggling"; // average soil >=62, >=50, >=38, else
export function landMood(averageSoil: number): LandMood;
export function soilGrowthScale(soil: number): number;
export function soilYield(count: number, soil: number): number;
// A tile's soil after `days` (fractional) with what was on it: "living" | "perennial_or_cover" | "mulch" | "bare", plus the
// diversity bonus, then drift, clamped to 0..100. Pure, closed-form or stepped by whole days and a remainder.
export function soilAfter(soil: number, days: number, cover: "living" | "perennial_or_cover" | "mulch" | "bare", diverse: boolean): number;
export function soilEvent(soil: number, event: "chop_drop" | "go_to_seed" | "compost" | "till" | "harvest_once" | "harvest_regrow"): number;
export function isPerennialOrCover(plant: PlantType): boolean;  // regrowing (regrowDays !== null) or decorative
export function establishedAt(plantedAt: number, plant: PlantType): number;  // epoch seconds
export function graceEndsAt(row: TileRow): number | null;
// Garden-owned plants (garden: true) have no grace window.
export function mayHarvest(row: TileRow, planterId: number | null, garden: boolean, userId: number, nowSec: number): boolean;
export function goesToSeedAt(row: TileRow, garden: boolean): number | null;  // ripeAt + (grace if not garden) + SEED_AFTER_DAYS
// Pull: your own any time; anyone's when wilted or dead.
export function mayPull(state: TileState, planterId: number | null, userId: number): boolean;
// Plant over: empty, dead, or established and not inside its grace window.
export function mayPlantOver(row: TileRow | null, state: TileState | null, plant: PlantType | null, nowSec: number): boolean;
// The land after each Sunday judgement between two instants (each judgement: average > NEUTRAL grow, < shrink, = stay,
// within MIN..MAX). Returns the new size and the list of judgements made, in order.
export function judgeLand(size: number, averageSoil: number, judgements: number): { size: number; results: ("grew" | "shrank" | "stayed")[] };
// How many Sunday-at-sunrise judgement moments fall in (fromSec, toSec], given a function that returns that day's sunrise
// (inject it: the DO passes the chat's fishingDay sunrise, so this stays pure).
export function judgementsBetween(fromSec: number, toSec: number, sunriseOf: (dayStartSec: number) => number): number[];
export function thirstiest<T extends { row: TileRow; plant: PlantType }>(tiles: T[], n: number): T[];
// The shared can: up to CAN_SIZE uses, each coming back CAN_REFILL_MINUTES after it was used.
export function canState(usedAt: number[], nowSec: number): { available: number; nextAt: number | null };
```

**Notes on `advanceTile`:** the community DO advances soil and growth together, piece by piece. Splitting at day boundaries is fine, but it must not loop per hour over weeks of time. Soil effects on growth use the soil at the start of each piece.

### `src/garden-lines.ts` (package 1, new and pure)

Every garden string, in the voice above, following `warden-lines.ts` / `fishing-lines.ts` (reuse an existing `fillLine` if one exists, or a tiny pure one). At minimum:

- `CARD_TITLE = "🌻 Our Community Garden"`.
- `landLine(mood)`.
- `statusLine({ thirsty, ripe, wilting, can })`, like "💧 4 thirsty · ✨ 2 ripe · 🥀 1 wilting · 🪣 2 in the can". Zero counts are left out, and it says "🌼 All is well" when nothing needs doing.
- `soilWords(band)` for the page's tile detail: "rich soil", "good soil", "ordinary soil", "tired soil", "worn-out soil".
- Activity lines for the card's last line: watered, harvested, planted, chop-and-drop, pulled, composted, went to seed.
- Pop-ups:
  - watered (with a count)
  - `canResting(minutes)`
  - `nothingThirsty`
  - harvested (count, emoji)
  - `nothingToHarvest`
  - `firstDibs(planter, until)`
  - planted
  - `choppedAndDropped(plant)`
  - pulled
  - `composted`
  - `tooManyPlants(max)`
  - `occupied` / `notEstablished(until)`
  - `noSeed`
  - `outOfSeason`
  - `notAllowedToPull(planter)`
  - `notRotten` (compost needs rotten produce)
- Posts:
  - `weekly(result, size)` for grew, shrank and stayed
  - `plotsOpened` and `plotsClosed`
  - `trouble`
  - `bigCrop(picker, planter, emoji, name)`
  - `wentToSeed(emoji, name)` (activity line only, never a post)
- 2 or 3 rotating variants for watered and harvested, chosen with an injected random.

### Garden DO (package 2): `src/durable-objects/garden.ts`

**Migration 2:**
- `community (id INTEGER PRIMARY KEY CHECK (id = 1), size INTEGER NOT NULL, judged_at INTEGER NOT NULL, last_line TEXT, plots_open INTEGER NOT NULL DEFAULT 0)`.
- `community_tiles (row INTEGER, col INTEGER, plant TEXT, planter_id INTEGER, planter_name TEXT, garden INTEGER NOT NULL DEFAULT 0, planted_at INTEGER, growth REAL, dry REAL, harvests INTEGER, dead INTEGER, ripe_at INTEGER, updated_at INTEGER, PRIMARY KEY (row, col))`. An empty tile has `plant` NULL. Soil lives in `soil_tiles`, so it survives plantings.
- `soil_tiles (row INTEGER, col INTEGER, soil REAL NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (row, col))`: one row per tile ever on the plot, fallow ones included.
- `can_uses (id INTEGER PRIMARY KEY AUTOINCREMENT, used_at INTEGER NOT NULL, user_id INTEGER)`. Keep the last `CAN_SIZE` rows.
- `soil_log (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id, first_name, kind TEXT, amount REAL, at INTEGER)`: soil built or spent by a person's own action, for 🌳 Steward, Gardener of the Month and the weekly thanks. kind: chop_drop, compost, go_to_seed (credited to the planter), planted_perennial (credit `PERENNIAL_OR_COVER` once at planting as a nominal amount), till, harvest_once or harvest_regrow.
- `ALTER TABLE harvest_log ADD COLUMN from_id INTEGER` (the planter when someone else's plant was picked; NULL for your own, garden-owned plants or personal plots), and `ADD COLUMN garden TEXT NOT NULL DEFAULT 'personal'`.
- `post_days (day INTEGER, kind TEXT, PRIMARY KEY (day, kind))`.
- The garden card: `CREATE_CARDS_TABLE_SQL` with `recordCard` / `latestCard`.

The community row is created on first use: `START_SIZE`, and `judged_at` now (so the first judgement is the next Sunday).

**Settling (every community method does this first):**
1. Bring every visible tile (row and col < size) up to now:
   - soil by its cover with the diversity check;
   - growth scaled by soil;
   - thirst, wilt and death;
   - `ripeAt`;
   - establishment, which marks `garden = 1` once established.
2. **Going to seed:** a crop past `goesToSeedAt` adds `GO_TO_SEED` to its tile (`soil_log` for the planter, if any) and self-sows a garden-owned seedling of the same plant on a random empty visible neighbouring tile, if one exists (`plantTile`, `garden = 1`, `planter_id` NULL, name "the garden"). A one-harvest plant becomes spent: dead, left as mulch, counted as `dead` for state. A regrowing plant drops back as if harvested (no produce, no `HARVEST_REGROW`).
3. Run every Sunday judgement since `judged_at` (`judgementsBetween` with the chat's sunrise via `fishingDay` for the stored location):
   - average the visible tiles' soil;
   - `judgeLand`;
   - update `size`;
   - set `plots_open` to `size === MAX_SIZE`.

   Fallow tiles are neither advanced nor averaged. Tiles revealed by a grow are advanced from `now` (paused while fallow).
4. Write back, and return what happened for the caller's posts.

```ts
export interface CommunityTileView {
  row: number; col: number;
  plant: string | null; name: string | null; emoji: string;   // emoji: plant stage, 🥀, 🍂, or the soil square when empty
  state: TileState | "empty"; stage: number; moisture: number; progress: number;
  soil: SoilBand;
  planterId: number | null; planterName: string | null; garden: boolean;
  graceEndsAt: number | null; establishedAt: number | null;
  canHarvest: boolean; canPull: boolean; canPlantOver: boolean;   // for the viewer
}
export interface CommunityView {
  size: number; mood: LandMood;
  tiles: CommunityTileView[];                    // every visible tile, empty ones included, row-major
  counts: { thirsty: number; ripe: number; wilting: number; dead: number };
  can: { available: number; nextAt: number | null };
  myPlants: number; plotsOpen: boolean; lastLine: string | null;
  events: { judged: ("grew" | "shrank" | "stayed")[]; plotsOpened: boolean; plotsClosed: boolean; trouble: boolean; wentToSeed: { plant: string; planterName: string | null }[] };
}
community(userId: number, firstName: string): Promise<CommunityView>;
communityPlant(i: { userId; firstName; row; col; plant }): Promise<{ ok: true; choppedAndDropped: boolean } | { ok: false; reason: "OFF_PLOT" | "OCCUPIED" | "NOT_ESTABLISHED" | "IN_GRACE" | "NO_SEED" | "OUT_OF_SEASON" | "TOO_MANY_PLANTS" | "UNKNOWN"; until?: number }>;
  // empty: plant. dead: clear as mulch, plant. established & outside grace: chop-and-drop (CHOP_DROP, soil_log), plant.
  // A perennial or cover plant logs planted_perennial.
communityWater(i: { userId; firstName; tiles?: { row: number; col: number }[] }): Promise<{ ok: true; watered: number; others: number; can: { available: number; nextAt: number | null } } | { ok: false; reason: "CAN_RESTING"; nextAt: number } | { ok: false; reason: "NOTHING_THIRSTY" }>;
  // tiles omitted: thirstiest(available). Only thirsty or wilted living visible tiles; each one uses a watering.
communityHarvest(i: { userId; firstName; row?: number; col?: number }): Promise<
  | { ok: true; plant: string; count: number; produceIds: number[]; planterId: number | null; planterName: string | null; garden: boolean }
  | { ok: false; reason: "NOT_RIPE" | "EMPTY" | "NOTHING_RIPE" }
  | { ok: false; reason: "FIRST_DIBS"; planterName: string; until: number }>;
  // count via soilYield. One-harvest: HARVEST_ONCE on the tile, which clears. Regrow: HARVEST_REGROW.
  // With no tile: your own ripe plant first, then garden-owned ones, then anyone's past grace (oldest ripe first).
communityPull(i: { userId; firstName; row; col }): Promise<{ ok: true; plant: string; tilled: boolean } | { ok: false; reason: "EMPTY" | "NOT_ALLOWED"; planterName?: string }>;
  // pulling a living plant is TILL (soil_log); a dead one is just cleared
communityCompost(i: { userId; firstName; row; col; produceId: number; rotten: boolean }): Promise<{ ok: true } | { ok: false; reason: "OFF_PLOT" | "NOT_YOURS" | "GONE" | "NOT_ROTTEN" }>;
  // rotten: the caller's check with the Store's quote (the Garden DO can't price). Marks the produce status 'composted' (a new
  // status value) and adds COMPOST to the tile (soil_log)
setCommunityLine(line: string): Promise<void>;
claimPost(kind: "trouble" | "big_crop"): Promise<boolean>;  // POSTS_PER_DAY a fishing day, one per kind a day; weekly and plots posts aren't capped
topSoilBuilder(fromSec: number, toSec: number): Promise<{ userId: number; firstName: string; amount: number } | null>; // positive soil_log only
topSoilBuilders(fromSec: number, toSec: number, n: number): Promise<{ firstName: string; amount: number }[]>;
personalOpen(): Promise<boolean>;      // plots_open
recordGardenCard(card: CardRef): Promise<void>;
latestGardenCard(): Promise<CardRef | null>;
```

- **Personal plots:** the personal methods don't change. `view` and the personal actions answer as before; the API decides whether they're open.
- **`topGardener` counts both gardens.**

### Storage service and switches (package 2)

- **Pass-throughs** for every new method above:
  - `community`
  - `communityPlant`, `communityWater`, `communityHarvest`, `communityPull`, `communityCompost`
  - `setCommunityLine`
  - `claimGardenPost`
  - `getTopSoilBuilder(chatId, month)`, `getTopSoilBuilders(chatId, fromSec, toSec, n)`
  - `getPersonalOpen`
  - `recordGardenCard`, `latestGardenCard`
- **`src/features.ts`:** `{ key: "garden_plots", label: "Personal plots", defaultEnabled: true }` after `garden`. `gardenPlotsOn(flags)` = `garden_plots` && `gardenOn(flags)`. A comment says personal plots also need the community garden at its biggest size (`Garden.personalOpen`).

### The garden card and chat (package 3)

New `src/garden.ts` with `GardenComposer`, registered in `src/bot.ts` with `this.gate("garden", new GardenComposer(storage, storeLinks), /^garden:/)`.

- **`/garden`** posts the card in the thread it came from and records it.
- **Callbacks:** `garden:water` (`communityWater`, no tiles) and `garden:harvest` (`communityHarvest`, no tile). Each pops up a line, sets `lastLine`, refreshes the card, posts news, and reports museum events.
- **`renderGardenCard(view, links): { text, keyboard }`**, HTML with names escaped:
  - **Text:**
    1. The title.
    2. `size` rows of each tile's `emoji`. Empty tiles show 🟫 for rich, good or neutral soil, 🟧 for tired and 🟨 for depleted.
    3. The status line.
    4. The land line.
    5. `lastLine`.
  - **Buttons:** 💧 Water, 🧺 Harvest, 🌱 Open the garden (the store link with origin `garden`).
- **Exports for the API:**
  - `refreshGardenCard(api, storage, chatId, links)`: edits the latest card, ignoring "message is not modified" and logging other failures.
  - `gardenNewsFor(view, extra?: { bigCrop?: {...} }): string[]`: the posts to try, from `view.events` and a big-crop harvest. The weekly and plots posts are always tried. Trouble and big crop go through `claimGardenPost`.
  - `postGardenNews(api, storage, chatId, posts)`: plain text to the card's thread (or the store card's thread if there's no garden card).
  - `reportGardenMuseum(...)` if the chat and API paths need a shared museum reporter; otherwise use the existing helpers.
- **`src/webapp/store-link.ts`:** `StoreOrigin` gains `"garden"` (origin code `"g"`), and `buildStoreLinks` gains a garden link.
- **README:** the visible-commands table and both `setMyCommands` lists gain `garden - our community garden`.

### The API (package 4): `src/webapp/api.ts`

- **The state:** `state.garden` stays `{}` / `null`. Add `openOn: "garden" | null`, which is `"garden"` when `session.origin === "garden"`.

**`GET /app/api/garden`:**

```ts
{
  community: {
    size: number; mood: LandMood; moodLine: string; statusLine: string;
    tiles: CommunityTileView[]; counts: {...};
    can: { available: number; size: number; nextAt: number | null };
    myPlants: number; maxPlants: number; lastLine: string | null;
  };
  personal: <the existing personal plot parts: tier, size, nextPlot, canShare, tiles> | null;  // non-null only when personalOpen && gardenPlotsOn
  plotsOpen: boolean;   // so the page can explain "Personal plots open when Our Community Garden reaches 8×8"
  season; onSale; seeds; shop; pantry; balance;          // unchanged shapes
}
```

**New POSTs.** Each answers `{ text, garden, trophies }`:

| Route | Body | Errors |
|---|---|---|
| `/app/api/garden/community/plant` | `{ row, col, plant }` | OFF_PLOT, OCCUPIED, NOT_ESTABLISHED, IN_GRACE, NO_SEED, OUT_OF_SEASON, TOO_MANY_PLANTS |
| `/app/api/garden/community/water` | `{ tiles?: {row,col}[] }` (at most CAN_SIZE) | CAN_RESTING, NOTHING_THIRSTY |
| `/app/api/garden/community/harvest` | `{ row, col }` | NOT_RIPE, EMPTY, FIRST_DIBS |
| `/app/api/garden/community/pull` | `{ row, col }` | EMPTY, NOT_ALLOWED |
| `/app/api/garden/community/compost` | `{ row, col, produceId }` | NOT_YOURS, GONE, NOT_ROTTEN, OFF_PLOT |

- **Compost** takes the Store's quote for the produce first, then passes `rotten`.
- **Personal endpoints** (plant, water, harvest, clear, share, and the plot buy) answer 409 `PLOTS_CLOSED` unless personal plots are open. Seeds, selling, feeding and donating produce work with just `garden`.
- **After every community action, and after any read whose settle produced events:**
  - set `lastLine`;
  - `refreshGardenCard`;
  - post `gardenNewsFor(...)`;
  - report museum events (package 6), and return the trophies.
- **🍂 Brown Thumb (`plant_lost`)** is reported only from personal plots.
- **Flows:** update `scripts/harness/flows/garden.mjs` so its personal checks run with personal plots open (set the community size to 8 in the Garden DB at the top). Add `scripts/harness/flows/community-garden.mjs`, covering:
  - Planting, up to the 3-plant cap, then TOO_MANY_PLANTS. An established plant stops counting.
  - The shared can: Ann waters 2, Bob waters 1, Bob's next press is CAN_RESTING, and 30 minutes later one watering is back. Also the thirstiest choice and NOTHING_THIRSTY.
  - FIRST_DIBS inside the grace window, then the planter harvesting. A neighbour harvesting after the window, with `from_id` set.
  - Going to seed: the soil goes up and a garden-owned seedling appears next door. Anyone can harvest a garden-owned plant at once.
  - Chop-and-drop: refused before the plant is established (NOT_ESTABLISHED) and inside its grace window (IN_GRACE), then allowed. The soil goes up.
  - Tilling: pulling your own living plant lowers the soil. Pulling a neighbour's healthy plant is NOT_ALLOWED; a wilted one can be pulled.
  - Compost: a rotten carrot raises a tile's soil, and a fresh one is NOT_ROTTEN.
  - Stripping: lettuce harvested and replanted on one tile across days ends below its start.
  - The Sunday judgement, with the clock moved: a cared-for garden grows; a stripped garden shrinks, with fallow tiles hidden and kept, and back on a grow. Reaching 8×8 opens personal plots (`personal` non-null, the plots post), and a shrink closes them (`PLOTS_CLOSED`).
  - The trouble post cap.
  - The card edited after a page action, with soil squares for empty tiles.
  - `openOn` from a garden-origin link.
  - No soil or health number anywhere in any response: scan the JSON for `soil"` with a number value.

### The page (package 5): `public/app/*`

- **Garden place tabs:** 🌻 **Our Garden** (default), 🛒 **Seeds**, 🧺 **Pantry**, and 🏡 **My plot** (the existing personal editor, unchanged, only when `garden.personal` is non-null). Without it, a short note in Our Garden says "Personal plots open when Our Community Garden reaches 8×8."
- **🌻 Our Garden:**
  - **Soil colour is soil richness,** from its band: rich is near-black loam, good is dark brown, neutral is mid brown, tired is pale tan, depleted is grey-sandy.
  - **Moisture** moves to the water bar, a cracked overlay when thirsty, and the 💧 badge. The badges stay (✨ ripe, 💤 dormant), plus a small 🌍 mark on garden-owned plants.
  - **The tile detail line:** "Ann's tomato · ripe · Ann has first dibs until 3:00pm · rich soil", "the garden's lettuce · thirsty · good soil", or "empty · tired soil".
  - **Modes:**
    - 🌱 Plant: empty, dead, or `canPlantOver`. Planting over a living plant asks to confirm ("Chop and drop Ann's carrot? It'll feed the soil.").
    - 💧 Water: pick up to `can.available` tiles, or "Water the thirstiest". When the can is empty it shows when the next watering is back.
    - 🧺 Harvest: `canHarvest` only. Others show their first-dibs line.
    - 🧹 Pull: `canPull` only. It confirms on a living plant ("Pulling a living plant disturbs the soil.").
    - 🍂 Compost: pick a rotten pantry item, then a tile.
  - **Header:** the mood line, the status line, "Your plants: 2 of 3" and the can (🪣 ×N, with the next one's time).
- **The Pantry:** a rotten item gets a "Compost" action that switches to Our Garden in compost mode.
- **Open on the Garden** when `state.openOn === "garden"`.
- **Every response** re-renders from `garden` and toasts `text`.
- **Mock mode:** a community fixture with tiles from several planters in every state and soil band, garden-owned plants, a grace window and an empty can, plus faked community POSTs that follow the rules. Switches: `&land=4|6|8`, `&plots=1` for My plot, `&can=0..3`.

### Museum and awards (package 6)

- **Events in `src/awards.ts`:**
  - `harvest` gains `fromOther: boolean` and `garden: "community" | "personal"`.
  - New `{ kind: "garden_water"; tiles: number; others: number }`.
  - New `{ kind: "soil_built"; amount: number }` (only positive amounts from your own actions).
  - `planted` gains `garden`.
  - `plant_lost` stays personal-only.
- **Stats:** `harvests`, `harvests:{month}`, `harvests_others:{month}`, `watered_others`, `soil_built`.
- **New trophies** (group garden):
  - 🤝 Good Neighbor, "Water 50 thirsty plants your neighbours planted" (`watered_others` ≥ 50)
  - 🌳 Steward, "Build up Our Community Garden's soil" (`soil_built` ≥ 100)
  - 🍂 Brown Thumb's blurb becomes "Lose a plant on your own plot".
- **The title:** `{ id: "title:garden_raccoon", emoji: "🦝", name: "Garden Raccoon", blurb: "Pick the most from your neighbours' plants this month. Yours only while you lead", public: true }`, computed like Top Gardener from `harvests_others:{month}`.
- **Gardener of the Month:**
  - The source becomes `most_soil` (`storage.getTopSoilBuilder`).
  - Blurb: "Built the most soil in Our Community Garden in a month".
  - Detail and phrase: "the most soil built", or a soft phrase with no number (no soil numbers in public).
  - Grants are stored by prefix, so changing the source is safe.
- **Bump `AWARDS_VERSION`.**
- **`scripts/test-museum.mjs`:** checks for the new stats, trophies, title and monthly source.

## Package 1: math and lines (pure)

**Owns:** `src/garden-math.ts`, `src/garden-lines.ts` (new), `scripts/test-garden.mjs`.

**Tests:**
- Soil: drift, cover, events, clamps, bands and the growth/yield scaling.
- Establishment per plant: print the table. Lettuce should be 7 days, garlic 12, pumpkin 18.
- Grace, go-to-seed timing, and garden-owned plants having no grace.
- Truth tables for `mayHarvest`, `mayPull` and `mayPlantOver`.
- `judgementsBetween` across a few weeks with an injected sunrise, and `judgeLand` with clamps.
- `canState` refills.
- `thirstiest` ordering.
- **A soil sim, printing the weekly average for each:**
  - **Mixed care:** 4 people plant a mix, water when the can allows, harvest some ripe crops and let others go to seed, and chop-and-drop occasionally. Should end each week above 50.
  - **Strip mining:** fast annuals replanted and harvested the moment they ripen. Should end below 50.
  - **Left alone after a week:** should slowly decline.
- The personal tests stay green.

**Checks:** `npm run test:garden`, `npm run test:spoilage`, `npx tsc --noEmit -p .`.

## Package 2: the Garden DO, storage and switches

**Owns:** `src/durable-objects/garden.ts`, `src/storage-service.ts` (the community methods only), `src/features.ts`.

**Checks:** `npx tsc --noEmit -p .`, `npm run test:garden`, `npm run test:flows`. The personal `garden` flow may fail only where it needs plots open; package 4 updates it. List those.

## Package 3: the card and chat

**Owns:** `src/garden.ts` (new), `src/bot.ts`, `src/webapp/store-link.ts`, `scripts/test-webapp.mjs` (store-link origin checks), `README.md` (the commands table and lists only).

**Checks:** `npx tsc --noEmit -p .` (list package 4 errors), `npm run test:webapp`.

## Package 4: the API and flows

**Owns:** `src/webapp/api.ts`, `scripts/harness/flows/garden.mjs`, `scripts/harness/flows/community-garden.mjs` (new), and `scripts/harness/setup.mjs` (helpers only).

**Checks:** `npx tsc --noEmit -p .`, `npm run test:webapp`, `npm run test:flows` (all).

## Package 5: the page

**Owns:** `public/app/app.js`, `public/app/index.html`, `public/app/app.css`.

**Checks:** `node --check public/app/app.js`, `npm run test:webapp`. Trace every community POST and the My plot tab through mock mode's code paths.

## Package 6: museum and awards

**Owns:** `src/awards.ts`, `src/durable-objects/museum.ts`, `src/museum-events.ts`, `src/museum-catalogue.ts`, `scripts/test-museum.mjs`.

**Checks:** `npx tsc --noEmit -p .` (list other packages' errors), `npm run test:museum`, `npm run test:garden`.

## Integration (main session)

- Run every suite and `sim:fishing`, plus a dry-run deploy for prod (no dev vars) and dev.
- README Garden paragraph and the RELEASE_NOTES entry: the community garden, with personal plots described as opening at 8×8.
- Commit on `garden`, then deploy to dev.
