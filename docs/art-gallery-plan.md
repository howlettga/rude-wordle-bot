# Art gallery: options and execution plan

Now and then, a cast that comes up junk turns out to be a painting: a soggy masterpiece someone dumped in the lake.
Players keep them, get them appraised, sell them for a lot, or donate them to the museum's new 🖼️ Art Gallery. Some
are forgeries.

This is the brief for each implementation worker. Read **Choices**, **Context**, **Game rules**, **Rules for every
worker**, and **Contracts** in full, then do only your own work package. Every number is a starting value for the sim.

## Choices

What the gallery could hold:

| Option | What it is | For | Against |
|---|---|---|---|
| **A. Real famous paintings** (recommended) | Ten well-known public-domain works, named and given an emoji. Lake-themed ones are funnier fished out of a lake (Water Lilies, The Great Wave, Washington Crossing the Delaware) | Everyone knows them, and "you reeled in the Mona Lisa" lands without explanation | It's a fixed list; adding more later needs more famous works |
| B. Parody versions | "Mona Lisa, but she's wet", "The Soggy Night" | Fits the bot's tone | Weaker as a collection: nobody wants a set of jokes |
| C. Invented artists | Paintings by made-up painters | Unlimited, no real names | No recognition, so finding one feels like more junk |

**Recommendation: A, with B's tone in the catch lines.** The painting is real, and the reply is the joke: "It's
*The Scream*. It looks how you feel."

Mechanics worth adding on top:

| Mechanic | Recommended | Why |
|---|---|---|
| **Forgeries**: 30% of paintings are fakes, and nobody knows which until one is appraised | Yes | It makes every find a gamble and every appraisal a reveal. It also lets the gallery fill a little slower without feeling stingy |
| **Appraisal**: the museum appraises for free when you donate. The store appraises for 🫘10 if you'd rather sell | Yes | Selling versus donating becomes a real choice for a real painting |
| **Hall of Fakes**: forgeries can be hung on a wall listing who got fooled | Yes | Turns a dud into a joke on the finder, which is the bot's whole personality |
| Condition grades (waterlogged, damaged, pristine) changing the price | Not now | One more number for little extra fun. Easy to add later as a column |
| Worms affect art | Free side effect | Worms halve junk, so they halve paintings too. That's a real tradeoff, and it needs no code |

## Context

- Read `docs/museum-plan.md` first. Paintings plug into the museum the way junk does: a catalogue entry per painting,
  a collection over them, and trophies over new counters.
- **The junk roll** is `rollTrash` in `src/fishing-math.ts`, using the TRASH list. `SPECIES_CATALOGUE` and
  `JUNK_CATALOGUE` build `CATALOGUE`, and collections (`src/collections.ts`) are rules over it.
- **The Fishing DO's `junk` table** (migration 5) holds each angler's junk drawer: `id, user_id, item, emoji,
  caught_at, status` (`held | donated | sold`).
- **Museum donations** go through `POST /app/api/donate {junkId}` → `Museum.donate` (kind `junk`, which only fills an
  empty case).
- **The store's junk sale** is `Store.sellJunk`, which pays 🫘1 once the Junk Drawer collection is done.
- **The page** is a set of places (`PLACES` in `public/app/app.js`). The Museum place renders collections as tile grids
  and the junk drawer as rows.
- Our chat lands roughly 150 pieces of junk a year at about 3 casts a day (the sim prints the exact figure).

## Game rules

| Rule | Value |
|---|---|
| When | A cast that rolls junk becomes a painting with probability `ART.CHANCE` = 0.2 instead. Bottles are unaffected |
| Which | A weighted pick from `PAINTINGS`: weight 4 for the common four, 2 for the rare four, 1 for the two masterpieces |
| Real or fake | Authentic with probability `ART.AUTHENTIC` = 0.7, decided and stored at the catch, hidden until appraised |
| The catch reply | "You reeled in... a painting? 🖼️ It looks like *The Scream*." plus a rotating line from `ART_LINES`. Never says whether it's real |
| Where it goes | The junk drawer, as `kind = 'art'`, never the bucket. It isn't junk for the junk trophies or the Junk Drawer |
| Appraisal | Free when donating. At the store, 🫘10 (`ART.APPRAISAL_FEE`) reveals it without selling it |
| Donating an authentic one | Fills its gallery case if empty (paintings have no weight, so the first one stays) |
| Donating an unappraised forgery | The museum appraises it, says so ("The museum's expert squints. It's a forgery."), and gives it back marked as a forgery. Nothing is lost but face |
| Hall of Fakes | A known forgery can be donated to the Hall of Fakes: no case, just a wall of "Fooled by *Mona Lisa*: Kyle" lines (newest first, kept forever) |
| Selling | The store buys only appraised paintings. Authentic: 🫘150 / 🫘400 / 🫘1,000 by tier (common / rare / masterpiece). Forgery: 🫘1 |
| The collection | 🖼️ **Art Gallery**: the 10 paintings. Reward: "Gallery night": the store's species of the day pays 4× instead of 3× (a sale perk, not a catch-odds change) |
| Chat-firsts | 🎨 First Masterpiece (the chat's first authentic Starry Night or Mona Lisa) |
| Trophies | 🖼️ Art Collector (find a painting), 🧐 Art Critic (appraise a forgery), 🤡 Fooled (hang a fake in the Hall of Fakes), 💰 Sotheby's (sell a painting for 🫘400+), 🎨 Patron of the Gallery (donate an authentic painting) |

### The ten paintings

| Tier | Painting | Emoji | Catch line idea |
|---|---|---|---|
| Common | Water Lilies (Monet) | 🪷 | "Monet would've wanted it this way." |
| Common | Whistler's Mother | 🪑 | "She does not look pleased about the lake." |
| Common | American Gothic | 🧑‍🌾 | "The pitchfork's still dry, somehow." |
| Common | Washington Crossing the Delaware | 🚣 | "Wrong body of water, George." |
| Rare | The Great Wave off Kanagawa | 🌊 | "It's come home." |
| Rare | Girl with a Pearl Earring | 🦪 | "The earring is missing. Check the fish." |
| Rare | The Birth of Venus | 🐚 | "Still on the half shell." |
| Rare | The Scream | 😱 | "It looks how you feel." |
| Masterpiece | The Starry Night | 🌌 | "The stars are running. Don't touch it." |
| Masterpiece | Mona Lisa | 🖼️ | "She's smiling because you'll never get her dry." |

All ten are long out of copyright, and the bot only uses their titles and an emoji. A secret 11th for later: **The
Last Supper** 🍷 ("A mural. From a lake. Don't ask."), far rarer, outside the gallery as its own chat-first.

## Rules for every worker

- Touch **only the files your package owns**. If you need a change elsewhere, stop and report it.
- Don't commit, push, deploy, or touch `.dev.vars`, `README.md`, or `RELEASE_NOTES.md`.
- Don't run prettier. Match the surrounding style: 2-space indent, double quotes, explanatory prose comments in each
  file's voice, about 130-character lines.
- TypeScript is strict with `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`. Relative imports end in
  `.js`. `src/fishing-math.ts`, `src/awards.ts`, and `src/collections.ts` keep **no runtime imports** (the Node scripts
  load them directly).
- Painting ids are stored with every catch, so never rename one.
- No `await` between a Durable Object's read and the write that depends on it.
- Before reporting, run `npx tsc --noEmit -p .`, `npm run test:webapp`, `npm run test:museum`, `npm run -s sim:fishing`,
  and `node --check public/app/app.js`, and fix anything you caused.
- Finish with a short report: files changed, check results, and any deviation from a contract with the reason.

## Contracts

### Art data in `src/fishing-math.ts` (package A)

```ts
export const ART = { CHANCE: 0.2, AUTHENTIC: 0.7, APPRAISAL_FEE: 10 } as const;
export type ArtTier = "common" | "rare" | "masterpiece";
export const PAINTINGS: { id: string; emoji: string; tier: ArtTier; weight: number }[]; // the ten above, id = title
export const ART_PRICES: Record<ArtTier, number> = { common: 150, rare: 400, masterpiece: 1000 };

// After rollTrash says junk: a painting instead, or null. random is injectable for the sim.
export function rollArt(random?: () => number): { id: string; emoji: string; authentic: boolean } | null;
```

- `CatalogueEntry.kind` gains `"art"`, and `tier` gains `ArtTier`.
- `ART_CATALOGUE` joins `CATALOGUE`, after junk.
- `collections.ts` (package A too): the Junk Drawer's rule stays `kind === "junk"`. Add `{ id: "art_gallery", emoji:
  "🖼️", name: "Art Gallery", members: kind === "art", reward: "Gallery night: the species of the day pays 4×", perk:
  "gallery_night" }`. `MUSEUM_PERKS.DEMAND_MULTIPLIER_GALLERY = 4`.

### Fishing DO (package B)

- Migration 6: `ALTER TABLE junk ADD COLUMN kind TEXT NOT NULL DEFAULT 'junk'`, `ADD COLUMN authentic INTEGER`
  (NULL for junk), and `ADD COLUMN appraised INTEGER NOT NULL DEFAULT 0`. Status gains `'fake_hung'`.
- In `cast`: when `rollTrash` returns junk, call `rollArt()`. On a painting, insert the junk row with `kind 'art'` and
  `authentic`, and return a new result kind:
  `{ ok: true; kind: "art"; painting: string; emoji: string } & CastReport`. The reply must not learn `authentic`.
- `HeldJunk` gains `kind`, `appraised`, and `authentic` (`authentic` is null unless `appraised`).
- `appraise(userId, junkId): { ok: true; authentic: boolean } | { ok: false; reason: "NOT_YOURS" | "GONE" | "NOT_ART" }`
  sets `appraised = 1`.
- `takeJunk` returns `kind`, `authentic`, and `appraised` too, so the API can decide.
- The museum's backfill needs nothing: no paintings exist before this ships.

### Fishing reply (package B)

- `src/fishing.ts` handles `kind: "art"`: "You reeled in... a painting? {emoji} It looks like *{title}*." plus
  `rotatingLine(ART_LINES[title] ?? ART_LINES_GENERIC, …)` in place of the flavor line.
- Lines live in `src/fishing-lines.ts`.
- The museum event is `{ kind: "cast", outcome: "art", painting, daysWaited }`.

### Museum and trophies (package C)

- `awards.ts`: the event union gains `outcome: "art"` (counter `art_found` add, `art:<id>` set, all forward-only),
  `{ kind: "appraise"; authentic: boolean }` (`forgeries_found` add when fake), `{ kind: "fake_hung" }`
  (`fakes_hung` add), and `{ kind: "sale"… }` gains an optional `art: true` (`best_art_sale` max). Trophies and the honor
  as in **Game rules**. Bump `AWARDS_VERSION`.
- Junk counters must not count art (the junk branch only runs for `outcome: "junk"`).
- `Museum.donate` accepts `kind: "art"` (fills an empty case only, like junk).
- New `Museum.hangFake(input: { userId; firstName; painting })` inserts into a new table
  `fakes(id, user_id, first_name, painting, at)` (Museum migration 2) and bumps `fakes_hung`.
- `MuseumState` gains `fakes: { firstName, painting, at }[]` (newest 20).
- Store DO: `perkPricesNow` / the demand multiplier honors `gallery_night`. `sellArt(input: { userId; firstName;
  junkId; painting; authentic })` pays `ART_PRICES[tier]` or 🫘1 (ledger `source 'art'`). Art sales never show on the
  card. Charging the appraisal fee uses the existing `charge` (`source 'appraisal'`).

### HTTP API (package C implements, package D consumes)

- `museum.junk[]` rows gain `kind: "junk" | "art"`, `appraised: boolean`, `authentic: boolean | null` (null until
  appraised), and for art `sellPrice` is the price once appraised (null before).
- `museum.collections` gains the Art Gallery automatically, via `COLLECTION_ITEMS`.
- `museum.fakes`: the Hall of Fakes lines.
- `POST /app/api/donate { junkId }` on an unappraised forgery: 409 `FORGERY` with the expert line. The row comes back
  `appraised`, and the trophy for spotting a forgery goes to whoever donated.
- `POST /app/api/appraise { junkId }` charges 🫘10, then appraises. Returns `{ authentic, balance, trophies }`. Errors:
  `CANT_AFFORD`, `NOT_ART`, `GONE`.
- `POST /app/api/hang { junkId }` moves a known forgery to the Hall of Fakes. Returns `{ trophies }`. Error: 409
  `NOT_FAKE`.
- `POST /app/api/junk { junkId }` on an appraised painting sells it at its price. On an unappraised painting: 409
  `APPRAISE_FIRST`.

### The page (package D)

- **Junk drawer rows for art:** the painting's emoji and title, and a sub-line: "Unappraised" / "Authentic · worth
  🫘400" / "Forgery".
- **Bottom button, by state:** unappraised: "Donate to the museum" (or "Appraise for 🫘10" when the case is full);
  authentic: "Donate" if its case is empty, else "Sell for 🫘400"; forgery: "Hang in the Hall of Fakes".
- **The Art Gallery collection** draws like the others: ten tiles, masterpieces with a gold ring
  (`.tile.masterpiece`).
- **A 🤡 Hall of Fakes section** under the collections: rows of "Fooled by *Mona Lisa*", the name, and the date.
  Hidden while it's empty.
- **Mock mode:** one unappraised painting, one authentic, one forgery, and a Hall of Fakes with two lines.
- **Rules:** `textContent` only, theme variables, and the shop's terse tone.

## Work packages

- **A: Art data.** Owns `src/fishing-math.ts`, `src/collections.ts`, `scripts/sim-fishing.mjs`, and
  `scripts/test-museum.mjs`.
  - Sim checks: painting share of junk within ±2 points of 20%; authentic share within ±2 points of 70%. Our chat
    finds its first painting within 3 weeks in 80% of runs. A full authentic gallery takes 1–3 years, with a median
    around 2.
  - Museum test: every case is still in exactly one collection, and the Art Gallery has 10.
- **B: The catch.** Owns `src/durable-objects/fishing.ts`, `src/fishing.ts`, and `src/fishing-lines.ts`.
- **C: Museum, store, and API.** Owns `src/awards.ts`, `src/durable-objects/museum.ts`, `src/durable-objects/store.ts`,
  `src/storage-service.ts`, `src/museum-events.ts`, and `src/webapp/api.ts`.
- **D: The page.** Owns `public/app/*`. Works only from the HTTP API contract.

A goes first, since B and C import its data. Then B, C, and D run in parallel.

## Orchestration (not for workers)

1. Run A, then B, C, and D. Review the reports and the diff, and run the full checks and the dry-run build.
2. Write the README (Museum paragraph, store prices) and a release-notes line. Deploy to dev.
3. Test on the test bot. Temporarily set `ART.CHANCE` to 1 (with worms off) to land paintings fast, then:
   - Appraise one.
   - Donate a forgery: it should be refused and come back marked.
   - Hang a fake.
   - Sell an authentic painting.
   - Fill a case.
   - Put `ART.CHANCE` back before any prod deploy.
4. Prod when the user asks.
