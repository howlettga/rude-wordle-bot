# Museum rewards: execution

The plan is `docs/museum-rewards-plan.md`; read it first. This splits it into three packages with fixed file ownership
and exact contracts. Package 1 goes first. Packages 2 and 3 run in parallel after it.

The branch is `junk-drawer`. It already has the Junk Drawer change (uncommitted): `JUNK_DONATION_BEANS`,
`JUNK_PRICE: 5`, and `Store.payBounty` (generalized from `payTipReward`). Build on it; don't undo any of it.

## Rules for every package

- Only edit the files your package owns. If you need a change elsewhere, say so in your report instead.
- Never run prettier or any formatter, and never rebuild a file from git. The owner edits files during the session.
- No commits, no pushes, no deploys.
- Match the codebase's comment style: plain sentences that say why, no emoji in logs.
- Ids that get stored (perk keys, ledger sources, collection ids) are never renamed.
- Finish with `npx tsc --noEmit -p .` clean, plus the checks your package lists.

## Shared contracts (package 1 creates them, packages 2 and 3 use them)

### `src/collections.ts`

```ts
export type PerkKey = "pond_life" | "mid_water" | "legend_card" | "junk_buyer" | "rare_boost" | "holder_bonus";

export const MUSEUM_PERKS = {
  WORM_DISCOUNT: 2,
  CHART_DISCOUNT: 0.25,
  JUNK_PRICE: 5,
  RARE_WEIGHT: 1.5,          // rare_boost: every rare species' pick weight is multiplied by this (about 1 rare in 10 -> 1 in 7)
  HOLDER_SALE_BONUS: 1.1,    // holder_bonus: a Rare Finds case holder's store sales and quotes are multiplied by this
  LEGEND_ROYALTY: 25,        // legend_card: beans a fishing day to the Hall of Legends case holder
} as const;

// The collections whose cases' holders get something (see CaseHolder). Stored ids.
export const HOLDER_COLLECTIONS = ["rare_finds", "legends"] as const;
export type HolderCollection = (typeof HOLDER_COLLECTIONS)[number];

// Who holds one case in a HOLDER_COLLECTIONS collection: the Museum's current donor of that case.
export interface CaseHolder {
  item: string;               // the catalogue id, e.g. "koi", "megalodon"
  collection: HolderCollection;
  userId: number;
  firstName: string;
}
```

`COLLECTIONS` changes:

- `big_game`: `perk: "rare_boost"`, reward `"Rare fish turn up more often"`.
- `rare_finds`: `perk: "holder_bonus"`, reward `"Case holders sell fish for 10% more"`.
- `legends`: keeps `perk: "legend_card"`, reward `"The holder collects 🫘25 a day, and the store gets their name"`.

Update the file's header comment: the rewards no longer avoid the catch odds (Big Game's boost touches them, and the sim
checks it), and two collections reward their current case holders.

### `src/fishing-math.ts` and `src/gear.ts`

- `CastGear` gains `rareWeight: number`. `NO_GEAR` gets `rareWeight: 1`.
- `speciesForWeight(weight, random = Math.random, rareWeight = 1)`: multiplies the `weight` of every entry whose `tier` is
  `"rare"` by `rareWeight` before the weighted pick. Commons and the megalodon are untouched. Default 1 keeps every
  existing caller's odds the same.
- `castGear(gear, useWorm, rareWeight = 1)` returns `{ rolls, lakeRelief, junk, rareWeight }`.
- The Fishing DO's cast (`src/durable-objects/fishing.ts`, around `speciesForWeight(weight)`) passes
  `input.gear?.rareWeight ?? 1`. That one line is package 1's only edit to fishing.ts.

### Museum DO (`src/durable-objects/museum.ts`)

- `donate` reads the existing case's `donor_id` and `donor_name` too.
- `DonateResult`'s ok branch gains:
  - `holders: CaseHolder[]`: every case in a `HOLDER_COLLECTIONS` collection after this donation.
  - `takeover: { collection: HolderCollection; from: string } | null`. It's set only when a fish replaced a case held by
    a **different** user, the case is in a `HOLDER_COLLECTIONS` collection, and for `rare_finds` only when that
    collection was already complete before this donation. `from` is the old holder's first name.
- New public `storeSnapshot(): Promise<{ perks: PerkKey[]; holders: CaseHolder[] }>` (it calls `ensureVersion` like the
  other public methods). It shares one private `holders()` helper with `donate`.

### Store DO (`src/durable-objects/store.ts`)

- **Migration 16:**
  - `case_holders (item TEXT PRIMARY KEY, collection TEXT NOT NULL, user_id INTEGER NOT NULL, first_name TEXT NOT NULL)`
  - `legend_log (from_day INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, first_name TEXT NOT NULL)`: who gets the royalty
    from that fishing day on.
  - `ALTER TABLE store_settings ADD COLUMN royalty_paid_through INTEGER`
- `BountyInput.source` becomes `"tip" | "junk_donation" | "royalty"`.
- **New public `syncMuseum(input: { perks: PerkKey[]; holders: CaseHolder[] }): Promise<void>`**, in one `transactionSync`:
  - Inserts the perks the way `setPerks` does (keep `setPerks` as a thin wrapper or remove it; package 2 stops calling it).
  - Replaces every `case_holders` row with `input.holders`.
  - If a `legends` holder is present and its `user_id` differs from the latest `legend_log` row (or there's none), it
    upserts `legend_log (from_day = dayNumber() + 1, ...)` with `ON CONFLICT(from_day) DO UPDATE`, so the last takeover of a
    day wins. A takeover today counts from tomorrow.
- **Private `settleRoyalties()`**, in a `transactionSync`:
  - Does nothing without a `legend_log` row.
  - Otherwise, for each day `d` from `max(royalty_paid_through + 1, MIN(from_day))` to `dayNumber()`, it pays the
    holder of the latest `legend_log` row with `from_day <= d` via `payBountyNow({ source: "royalty", itemId: d, amount:
    MUSEUM_PERKS.LEGEND_ROYALTY, label: "Hall of Legends royalty" })`. A `null` `royalty_paid_through` starts at
    `MIN(from_day)`.
  - Then it sets `royalty_paid_through = dayNumber()`.
  - The bounty's unique index makes a repeat pay nothing.
- **Call `settleRoyalties()` first** in `wallet`, `card`, `gear`, `quoteFish`, `quoteFishes`, `sellFish`, `charge`,
  `buyItem` and `buyGear`. Every way to see or spend beans goes through one of these, so a holder never sees a stale
  balance.
- **The holder bonus, in `priceOf`:** for `venue.kind === "store"`, when `hasPerk("holder_bonus")` and the user has a
  `case_holders` row with `collection = 'rare_finds'`, return `Math.round(price * MUSEUM_PERKS.HOLDER_SALE_BONUS)`. The fence
  is unchanged.
- **New public `castPerks(): Promise<{ rareWeight: number }>`:** `MUSEUM_PERKS.RARE_WEIGHT` with `rare_boost`, else 1.
- **`StoreCard`:** `legend: boolean` becomes `legendHolder: string | null`, the `first_name` of the `case_holders` row
  with `collection = 'legends'`, or null. It shows immediately on a takeover; the royalty waits for tomorrow.

### `src/storage-service.ts`

- `syncStoreMuseum(chatId, input: { perks: PerkKey[]; holders: CaseHolder[] }): Promise<void>` calls `Store.syncMuseum`.
- `getMuseumStoreSnapshot(chatId): Promise<{ perks: PerkKey[]; holders: CaseHolder[] }>` calls `Museum.storeSnapshot`.
- `getCastPerks(chatId): Promise<{ rareWeight: number }>` calls `Store.castPerks`.
- Remove `setStorePerks` once package 2 has no callers. Package 1 leaves it in place, and package 2 deletes it.

## Package 1: the domain and the Durable Objects

**Owns:** `src/collections.ts`, `src/fishing-math.ts`, `src/gear.ts`, `src/durable-objects/museum.ts`,
`src/durable-objects/store.ts`, `src/storage-service.ts`, and the one line in `src/durable-objects/fishing.ts`.

Build every contract above.

`tsc` will fail in `src/store.ts` (it reads `card.legend`) and wherever `setStorePerks` or the old perk text is used.
Leave those to package 2, and list every remaining `tsc` error in your report so package 2 can clear them.

**Checks:** `npm run test:museum` and `npm run sim:fishing` must still pass. Neither uses the new parameters, so their
numbers can't move.

## Package 2: callers, the page, and the flow test

**Owns:** `src/webapp/api.ts`, `src/museum-events.ts`, `src/fishing.ts`, `src/store.ts`, `public/app/app.js`, and the
new `scripts/harness/flows/museum-rewards.mjs`.

### Donate API (`donate` in `api.ts`)

- After every successful donation, call `storage.syncStoreMuseum(chatId, { perks: result.perks, holders: result.holders })`
  (caught and logged, like `setStorePerks` is today). That replaces the `setStorePerks` call. Then delete `setStorePerks`
  from storage-service.ts. You may edit that one method there.
- When `result.takeover` is set, post (via `postToChat`, plain text, after the plaque if both happen):
  - rare_finds: `✨ ${me}'s ${weight} lb ${species} just took ${from}'s spot in Rare Finds. ${me}'s fish sell for 10% more now.`
  - legends: `🦈 ${me}'s ${weight} lb megalodon just took ${from}'s spot in the Hall of Legends. The store is ${me}'s now, and so are the royalties.`
  - `me` is `user.first_name`, and `weight` is `taken.weight.toFixed(1)`.
- Keep `refreshLatestStoreCard(session)`. It already runs after every donation, so a takeover renames the card.
- Update the comment above `donate` (it still says the Hall of Legends puts a 🦈 on the card).

### Catching up existing chats (`syncMuseum` in `museum-events.ts`)

After `settle`, push the snapshot: `storage.syncStoreMuseum(chatId, await storage.getMuseumStoreSnapshot(chatId))`,
inside the existing try. The museum page and `/trophies` call `syncMuseum`, so existing chats catch up the first time
anyone opens the museum.

### Museum JSON (`GET /app/api/museum`)

Add top-level `legendRoyalty: MUSEUM_PERKS.LEGEND_ROYALTY` and `holderBonusPercent:
Math.round((MUSEUM_PERKS.HOLDER_SALE_BONUS - 1) * 100)`.

### The cast (`src/fishing.ts` `handleFish`)

When `gear` is non-null, fetch `storage.getCastPerks(chatId)` alongside it, and pass `castGear(gear, useWorm,
perks.rareWeight)`. If that call fails, use 1 and log; the cast must never fail because of it.

### The card (`src/store.ts`)

The title becomes ``🏪 <b>${escapeHtml(card.legendHolder)}'s General Store</b> 🦈`` when `legendHolder` is set, else
`🏪 <b>General Store</b>`. Use the file's existing HTML escape helper.

### The page (`public/app/app.js`)

- `normalizeMuseum` keeps `legendRoyalty` and `holderBonusPercent` (a number, or null).
- In the filled case's detail line (around "donated by"):
  - For a `legends` case, append ` ${donor} collects 🫘25 a day.`, using `beans(legendRoyalty)`.
  - For a `rare_finds` case, when that collection is `completed`, append ` They sell fish for 10% more.`, using
    `holderBonusPercent`.
  - Find the case's collection the way the page already does.
- In mock mode, add the same two fields to the mock museum response, and update `MOCK_COLLECTIONS`' reward text for
  big_game, rare_finds and legends to match collections.ts.
- `node --check public/app/app.js` must pass.

### Flow test (`scripts/harness/flows/museum-rewards.mjs`)

Model it on `scripts/harness/flows/junk-drawer.mjs` and `store-callers.mjs`. Seed fish by inserting `catches` rows
straight into the Fishing DO's db (check that table's columns and the status it needs to be donatable), then donate
through `w.call`. It must check:

1. **Big Game:** donating all 8 big commons completes it, `store_perks` gets `rare_boost`, and
   `storage.getCastPerks(CHAT)` returns 1.5 (1 before).
2. **Rare Finds:**
   - Before it's complete, a bigger koi from Bob replacing Ann's posts nothing.
   - Once all 6 are in, a holder's store quote for a fish is about 10% higher than a non-holder's for the same fish. Use
     the page state's bucket `quote`, or `storage` quote methods.
   - A bigger koi from a new person posts the ✨ takeover line and moves the bonus: the old koi holder loses it unless they
     hold another rare case.
3. **Hall of Legends:**
   - Ann's megalodon renames the card to "Ann's General Store 🦈" and pays nothing today.
   - After `w.dayKick()`, a wallet read pays exactly 🫘25.
   - Three more `dayKick`s with no store touch, then one read, pays exactly 🫘75.
   - Bob's bigger megalodon posts the 🦈 takeover line and renames the card at once. That day's royalty is still Ann's,
     and the next day's is Bob's.
   - A second read on the same day pays nothing.
4. **A retried `syncStoreMuseum`** with the same snapshot changes nothing: the `legend_log` row count stays the same.

`npm run test:flows` must pass in full.

## Package 3: the sim, the unit test, and the docs

**Owns:** `scripts/sim-fishing.mjs`, `scripts/test-museum.mjs`, `README.md`, `RELEASE_NOTES.md`.

- **`sim-fishing.mjs`:** add a "Big Game done" section. Roll species with `speciesForWeight(w, Math.random,
  MUSEUM_PERKS.RARE_WEIGHT)` over the same weights, and print the rare share and the change in average fish value
  against the normal run. Add a check that the rare share is about 1 in 7 (between 12% and 16%). Leave the existing
  checks alone.
- **`test-museum.mjs`:** update anything that pins the old reward text or perk keys. Add checks that
  `big_game.perk === "rare_boost"`, `rare_finds.perk === "holder_bonus"`, and that `HOLDER_COLLECTIONS` is exactly
  rare_finds and legends.
- **README:** the Museum paragraph in "Store Mini App" lists each collection's reward. Rewrite those sentences for the new
  rewards and the holder rule ("a bigger fish takes the case, and its reward"), in the README's existing style. Add the
  new flow to the "Everyday commands" table only if every other flow is listed there (it isn't today, so likely no).
- **RELEASE_NOTES.md:** under the existing "## Unreleased - Junk Drawer" heading (rename it to
  "## Unreleased - Museum rewards"), add bullets in the same voice as the file:
  - Big Game makes rare fish turn up more often.
  - Rare Finds case holders sell fish for 10% more.
  - The megalodon's holder collects 🫘25 a day and gets the store named after them.
  - A bigger fish takes a case and its reward, and the chat hears about it.

**Checks:** `npm run sim:fishing` and `npm run test:museum` pass. Run these only after package 1 is done; package 3
starts after it.
