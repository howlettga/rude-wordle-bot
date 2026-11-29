# Museum & trophies: feature design

A 🏛️ **Museum** tab in the store page, with two halves:

- **Trophies (personal):** earned for things people do: catches, sales, pets, bottles. Many can be backfilled
  from data the bot already stores, so the museum opens with the chat's history already in it.
- **The museum (shared):** people donate fish and junk to fill its cases. Completing a collection gives the whole
  chat a plaque and a small perk. There's also a record wall and a field guide, which need no donations.

It's built to grow. New species, new features (two-person reels, gators, gifting, seasonal fish), new collections,
and new trophies plug in as **data**, without changing the Durable Object (see **Ready for later**). This is the
design. Each phase gets an execution plan in the style of `docs/tide-chart-plan.md` when it's built. Numbers are
starting values.

## Context

- **Fishing DO:** `catches` keeps every fish forever, with `user_id` (who caught it), `owner_id` (who holds it),
  `status` (`held | eaten | sold`), `species`, `weight`, `tide`, `days_waited`, `lake_casts`, and `caught_at`.
  `bottles` records who found each one. Junk isn't stored at all.
- **Store DO:** `ledger` has every bean in or out (`reason`, `source`, `label`, `at`). `gear` holds rod and boat
  tiers.
- **Pet DO:** `pets` (adopter, death cause, `last_action_by`), `caretakers` (feeds and pets per person), and
  `fund_donations`.
- **Species** live in `SPECIES_BANDS` in `src/fishing-math.ts`: 27 today (20 commons, 6 rares, the megalodon).
  Names are stored with catches and never renamed.
- **The store page** (`public/app/`) is one long page today. Its API is `src/webapp/api.ts`.

---

## 1. Storage: a Museum DO

One per chat (`idFromName("museum_" + chatId)`), bound in both `wrangler.jsonc` environment lists. It holds
everything the museum and trophies own. The other DOs stay the source of truth for their own data.

| Table | Holds |
|---|---|
| `cases(item PK, kind, catch_id, weight, caught_by_id, caught_by_name, donor_id, donor_name, donated_at)` | The specimen on display for each species or junk item. `kind` is `fish \| junk` |
| `donations(id, user_id, first_name, item, kind, weight, catch_id, at, displaced)` | Every donation, including ones a later, heavier fish displaced |
| `collections_done(collection PK, completed_at)` | When each collection was first completed. Permanent |
| `chat_perks(perk PK, value, source, granted_at)` | Perks other features read (see §3) |
| `awards(user_id, award_id, earned_at, detail, PK(user_id, award_id))` | Earned trophies. `detail` holds e.g. "287.3 lb megalodon" |
| `honors(award_id PK, user_id, first_name, at, detail)` | Chat-firsts: one holder ever |
| `stats(user_id, key, value, PK(user_id, key))` | Counters the trophy rules read. Key/value, so a new counter needs no migration |
| `stat_backfills(key PK, at)` | Which counters have been backfilled from history (see §2) |
| `flair(user_id PK, award_id, first_name)` | Each person's pinned trophy |
| `settings(id, awards_version, opened_at, announced_at)` | |

Everything inside the DO is synchronous with no `await` between a read and the write that depends on it, same as
every other DO.

---

## 2. Trophies

### The registry: `src/awards.ts`

Pure data with no runtime imports, so the sim and the page's mock can load it:

```ts
export interface AwardDef {
  id: string;            // stored; never rename
  emoji: string;
  name: string;
  blurb: string;         // "Catch a megalodon"
  group: "fishing" | "store" | "pet" | "bottles" | "museum" | "junk";
  secret?: true;         // shows "???" until earned
  honor?: true;          // a chat-first: only one person ever gets it
  rule: (s: Stats) => boolean; // over this person's counters
}
export const AWARDS: AwardDef[] = [...];
export const AWARDS_VERSION = 1; // bump when rules are added or changed
```

### Events → counters → trophies

After an action, the code that did it calls `storage.recordEvent(chatId, event)`. That's fire-and-forget: a
museum problem never breaks a cast or a sale, the same rule the pet's begging line follows.

```ts
type MuseumEvent =
  | { kind: "catch"; userId; firstName; species; weight; tide; daysWaited; lakeCasts; chatRecord: boolean }
  | { kind: "junk"; userId; firstName; item }
  | { kind: "sale"; userId; firstName; amount; random: boolean }
  | { kind: "buy"; userId; firstName; item; onSale: boolean; gear: AnglerGear }
  | { kind: "fund"; userId; firstName; amount }
  | { kind: "feed"; userId; firstName }
  | { kind: "adopt" | "pet_crash"; userId; firstName }
  | { kind: "bottle_thrown" | "bottle_found"; userId; firstName; distance? }
  | { kind: "donate"; userId; firstName; item; filled: boolean };
```

- `STAT_RULES` in `src/awards.ts` maps each event to counter updates. There are three update types: `add` (counts
  and sums), `max` (biggest sale), and `flag` (did it once, e.g. `species:megalodon`). Adding a counter means adding
  a line there, not changing the DO.
- The Museum DO applies the updates, re-checks the rules that read those counters, writes any new `awards` rows,
  and returns the trophies just earned, all in one synchronous step.
- **Honors:** a rule marked `honor` is granted only if `honors` has no row for it yet, in the same synchronous step,
  so two megalodons at once can't both be first.

### Backfill: a museum that opens with history

Each counter can say how to fill itself from history:

```ts
type StatDef = { key: string; backfill?: "fishing" | "store" | "pet" };
```

- The first time a chat's museum is touched (the page, `/museum`, `/trophies`, or any event), the storage service
  asks the Museum DO which backfillable counters aren't in `stat_backfills` yet.
- For those, it gathers summaries from their sources and hands them to `museum.backfill(keys, summaries)`. The
  sources are a new `Fishing.awardSummary()` (grouped SQL over `catches` and `bottles`, plus a replay of catches in
  id order for "ever set the chat record"), `Store.awardSummary()` (the ledger), and `Pet.awardSummary()`
  (caretakers, deaths, and fund donations).
- The Museum DO sets those counters, marks them backfilled, and grants trophies **silently**.
- The first backfill posts one message to the chat: "🏛️ The museum is open. 41 trophies awarded for past glory.
  /museum". Backfills after that, for counters added in later versions, stay silent.
- Until a counter is backfilled, events skip it, so history isn't double-counted. A cast that lands in the
  moment between reading a summary and writing it can be missed, which costs at most one count. That's
  acceptable.
- **New or changed rules:** when `AWARDS_VERSION` is higher than `settings.awards_version`, the DO re-checks every
  person's counters against every rule once, silently, then saves the version. A new trophy over existing counters
  is granted retroactively with no extra work.

### Announcing

- **On `/fish`:** one extra line, kept outside the one-flavor-line rule: "🏅 Trophy: Living Fossil". Two or more
  read "🏅 3 new trophies. /trophies".
- **In the store page:** a toast ("🏅 Bargain Hunter"). Nothing is posted to the chat, keeping it as quiet as the
  rest of the page.
- **Honors** get their own chat message, because they're the moments worth one: "🏛️ The chat's first megalodon:
  Kyle, 287.3 lb. The museum has commissioned a plaque."

---

## 3. The museum

### Cases and donating

- Every species, and every junk item, has one case.
- In the Museum tab, a case shows its specimen (emoji, weight, "caught by Kyle", "donated by Sam"), or an empty
  slot. Tapping an empty or beatable case lists the fish in your bucket that qualify.
- **A donation is accepted only if it fills an empty case, or is heavier than the fish on display.** Otherwise the
  museum turns it down, "The museum already has a bigger one", so nobody gives up a fish for nothing. A heavier
  donation displaces the old specimen (its `donations` row is marked `displaced`) and takes over the credit.
- The flow is the same as selling: the API takes the fish from the Fishing DO
  (`takeFishById(..., "museum", "donated")`, a new `FishUse`), records it in the Museum DO, and calls `returnFish`
  if the museum refuses or the write fails.
- Donations pay no beans. The payoff is the plaque, the trophies, and the chat's perks.
- Bucket rows in the Shop tab get a small "🏛️ Wanted" tag when the fish would fill or beat a case. It's a nudge,
  and it points people at the museum.
- `caught_by` and `donor` are kept separately, ready for gifting (see **Ready for later**).

### Junk

Junk is thrown away today. It needs a small `junk(id, user_id, item, emoji, caught_at, status)` table in the
Fishing DO (status `held | donated`).

- Junk still never goes in the bucket or on the leaderboard. The store page shows it as a separate **Junk drawer**
  row: "3 pieces of junk".
- The museum takes the first of each item, since junk has no weight to beat.

### Collections

Collections are data in `src/museum.ts`. Most are defined by a rule over species metadata, so a new species
joins the right one automatically:

```ts
export interface CollectionDef {
  id: string;                  // stored; never rename
  emoji: string;
  name: string;
  items: (catalogue: CatalogueEntry[]) => string[]; // which cases belong to it
  reward: Reward;
}
type Reward =
  | { kind: "plaque" }                              // every collection gets a plaque anyway
  | { kind: "perk"; perk: PerkKey; value: number }  // written to chat_perks
  | { kind: "flair"; emoji: string };               // its donors can pin this emoji
```

`CatalogueEntry` is `{ name, emoji, kind: "fish" | "junk", tier, band }`, exported from `fishing-math.ts` (built
from `SPECIES_BANDS` and `TRASH`).

| Collection | Cases | Reward |
|---|---|---|
| 🐟 Pond Life | Commons under 5 lb (6) | Worms cost 🫘2 less (🫘3 instead of 🫘5) |
| 🎣 Mid-Water | Commons from 5 to 40 lb (6) | Tide charts 25% off |
| 🐋 Big Game | Commons from 40 lb up (8) | Donors can pin 🐋 |
| ✨ Rare Finds | Every rare-tier species (6) | Donors can pin ✨ |
| 🦈 Hall of Legends | Every legendary (1 today: the megalodon) | The `/store` card gets a 🦈 in its title for good |
| 🗑️ Junk Drawer | Every junk item (15) | The store buys junk for 🫘1 |

- **Completing** one posts a plaque to the chat listing its donors, writes `collections_done`, and applies its
  reward. **Completion is permanent.** If a new species joins later, the collection shows "1 new specimen wanted"
  and its progress again, but the reward stays.
- **Perks** are read by the features they affect, through one `storage.chatPerks(chatId)` call: e.g. the Store DO
  prices worms with `pond_life`. Perks here never touch the fishing odds, so the sim doesn't change. Any perk that
  did would need a sim check.

### The record wall and the field guide

Neither needs donations. Both come from one `Fishing.speciesRecords()` query: the heaviest catch of each species
and who caught it, plus how many the chat has caught.

- **The record wall:** the heaviest catch of every species in the chat, who caught it, and when. Newest record first,
  so it leads with whatever was just broken: the latest 12, and a Show all button for the rest.
- **The field guide:** every entry in the catalogue. A discovered one (anyone in the chat has caught it) shows its
  emoji, name, record, and how many the chat has caught. An undiscovered one shows `???` and its weight band
  ("something 5–15 lb"). Each entry has an empty `notes` line for later. A seasonal catalogue would fill it with
  things like "bites on winter nights".

---

## 4. Trophies people can earn right now

Every trophy in this section can be backfilled from data the bot already stores. `tide`, `days_waited`, and
`lake_casts` exist on catches since Fishing v2, so older catches just don't count toward the trophies that need
them.

### Fishing (`catches`)

| | Trophy | Rule |
|---|---|---|
| 🎣 | Wet Line | Catch your first fish |
| 🪣 | Bucket List | Catch 25 fish |
| 💯 | Centurion | Catch 100 fish |
| 🏭 | Commercial Operation | Catch 365 fish |
| 🏆 | Record Breaker | Set the chat record at any point |
| 🐋 | Heavyweight | Land a fish of 100+ lb |
| 🐳 | Two Hundred Club | Land a fish of 200+ lb |
| 🤏 | Is That a Crumb | Catch a fish under 0.5 lb |
| 🔱 | Long Live the King | Catch a fish on a king tide |
| 🌊 | Low Tide Miracle | Catch a 40+ lb fish on a low tide |
| 🧘 | Patience | Catch a fish after 14+ days away |
| 👻 | Back From the Dead | Catch a fish after 60+ days away |
| 🐓 | Early Bird | Make the chat's first cast of the day 10 times (a fish catch with `lake_casts = 0`) |
| 🥫 | Bottom Feeder | Catch a 40+ lb fish on a fished-out lake (9+ casts before yours) |
| 🫠 | Ugly Duckling | Catch a blobfish |
| 🐠 | Flushed | Catch a goldfish |
| 🎏 | Koi Pond | Catch a koi |
| ⚡ | Shocking | Catch an electric eel |
| 🐊 | Prehistoric | Catch an alligator gar |
| 🦴 | Living Fossil | Catch a coelacanth |
| 🦈 | Megalodon Hunter | Catch a megalodon |
| 🌈 | Full Spread | Catch every rare species |
| 📖 | Field Guide | Catch every species in the game. The bar rises as species are added, but anyone who earned it keeps it |

### Chat-first honors

| | Honor | Rule |
|---|---|---|
| 🥇 | First Megalodon | The chat's first megalodon |
| 🥇 | First Coelacanth | The chat's first coelacanth |
| 🥇 | First Two Hundred | The chat's first 200+ lb fish |

### Store (`ledger`, `gear`)

| | Trophy | Rule |
|---|---|---|
| 💵 | Open for Business | Make your first sale |
| 🫘 | Bean Counter | Earn 🫘1,000 from sales |
| 🏦 | Bean Baron | Earn 🫘10,000 from sales |
| 💎 | Big Score | Make a single sale of 🫘250+ |
| ⚓ | Fully Loaded | Own the Legendary rod and the Yacht |
| 🏷️ | Bargain Hunter | Buy a rod or boat on a sale day (sale days come from the secret, so the backfill can recompute them) |
| 🗺️ | Cartographer | Buy a tide chart |

### Bottles (`bottles`, `ledger`)

| | Trophy | Rule |
|---|---|---|
| 🍾 | Message Sent | Throw a bottle that wasn't refunded |
| 📬 | Message Received | Reel in someone's bottle |
| 🌊 | Long Distance | Reel in a bottle thrown out to sea |

### Pets (Pet DO)

| | Trophy | Rule |
|---|---|---|
| 🍼 | Adopter | Adopt a pet |
| 🍽️ | Pet Chef | Feed pets 50 times |
| 🐾 | Patron | Chip in 🫘500 to the pet fund in total |
| 🎗️ | Founding Donor | Be the top donor toward a pet slot that got unlocked |
| 🚗 | Designated Driver | A pet died in a car crash while it was playing with you. Secret |

### Forward-only (they start counting at launch)

There's no history for these, because junk, random sells, and streaks aren't recorded today:

| | Trophy | Rule |
|---|---|---|
| 🗑️ | Trash Panda | Reel in 10 pieces of junk |
| 🍺 | Cold One | Reel in the unopened Natty Light |
| 📼 | Be Kind, Rewind | Reel in the Blockbuster card |
| 🎫 | Self-Incriminating | Reel in the parking ticket with your name on it. Secret |
| 😬 | Cursed | Reel in junk 3 casts in a row |
| 🎲 | Gambler | Use the card's random Sell 10 times |
| 🔥 | On a Roll | Cast 7 fishing days in a row |

### Museum

| | Trophy | Rule |
|---|---|---|
| 🏛️ | Patron of the Arts | Make your first donation |
| 🖼️ | Curator | Fill or upgrade 10 cases |
| 🔑 | Keys to the Museum | Be the top donor to a completed collection |

---

## 5. Flair

Telegram doesn't let a bot change anyone's display name, so all flair lives in the bot's own text: the
leaderboard, plaques, replies, and the store page.

1. **A pinned trophy.** In the trophy case, tap an earned trophy to pin it, and its emoji sits next to your name on
   `/fishing` and on museum plaques: "🥇 Kyle 🦈 — 212.0 lbs tuna". Collection rewards of `kind: "flair"` add
   emoji you can pin without a trophy behind them.
2. **Held titles:** one holder at a time, worked out when they're shown (nothing is stored). A title is a mystery
   until you hold one: the Museum only shows you the titles you hold, and `/museum` doesn't name holders. The holder
   can pin a title's emoji like a trophy (👑 is only ever the most decorated's); if they lose the title, the flair
   stops showing until they win it back. Trophies, by contrast, are kept forever:
   - 👑 Most Decorated: the most awards (trophies, ribbons, and badges).
   - 🏛️ Head Curator: the most cases credited right now.
   - 🐾 Pet's Favorite: the most feeds this Eastern month (a per-month counter, `feeds:2026-11`).
3. **Monthly champion ribbons.** The first time the museum is touched after a month ends (any event, the page, or a
   command), it decides that month's biggest catch, posts it, and gives its angler a permanent ribbon in their
   trophy case ("🎖️ November 2026 Champion"). No cron and no list of chats is needed. These are `awards` rows with
   ids like `champion:2026-11`, so they need no schema of their own.
4. **`/trophies`** posts your trophy case to the chat as a compact emoji row with a count. Reply to someone's
   message with it to show theirs.
5. **Later:** a cosmetics shop for buyable hat emoji (🎩 🧢 👒) as a bean sink. These would be flair entries with
   a source of `shop` (see below).

The leaderboard gets everyone's flair from one `museum.flairFor(userIds)` call and merges it in. If the museum is
off or fails, the leaderboard goes out exactly as it does today.

---

## 6. Page, commands, and API

### The page

- The store page gets tabs at the top: **Shop · Museum**. Shop is today's page.
- The Museum tab, top to bottom:
  - **My trophies:** earned trophies first, then locked ones with their blurb. Secret ones show `???`. Tap one to
    pin it.
  - **Collections:** a progress bar for each, and its grid of cases. Tap a case to see its specimen, or to donate.
  - **Junk drawer:** your junk, to donate or (once the Junk Drawer collection is done) sell.
  - **Leaderboard:** the same as `/fishing`, with everyone's pinned flair.
  - **Record wall**
  - **Field guide**
- The page opens on the Museum tab when its link says so: the signed link from `src/webapp/store-link.ts` can end in
  `_m` before its signature, and the page reads that back from `start_param`.

### Commands

| Command | What |
|---|---|
| `/museum` | Posts a short public summary ("23 of 42 cases filled · 2 collections complete · Latest: Sam's 31.0 lb pike") with an 🏛️ Open museum button |
| `/trophies` | Your trophy case, or the replied-to person's |

### API

- `GET /app/api/state` gains `museum`, or `null` when the museum is off:

```json
{
  "trophies": [{ "id": "megalodon", "emoji": "🦈", "name": "Megalodon Hunter", "blurb": "Catch a megalodon",
                 "earned": true, "earnedAt": 1764633600, "secret": false }],
  "pinned": "megalodon",
  "pinnable": ["megalodon", "flair:big_game"],
  "collections": [{ "id": "pond_life", "emoji": "🐟", "name": "Pond Life", "filled": 4, "total": 6,
                    "completed": false, "reward": "Worms cost 🫘4" }],
  "cases": [{ "item": "pike", "emoji": "🐟", "collection": "mid_water", "weight": 31.0,
              "caughtBy": "Sam", "donor": "Sam", "wanted": [812, 845] }],
  "records": [{ "species": "pike", "emoji": "🐟", "weight": 38.2, "by": "Kyle" }],
  "guide": [{ "name": "pike", "emoji": "🐟", "discovered": true, "caught": 41, "band": "15–40 lb", "notes": null }],
  "junk": [{ "id": 3, "item": "a rubber duck", "emoji": "🦆", "wanted": true }]
}
```

  `wanted` lists the catch ids in my bucket that would fill or beat that case. The Shop tab's "🏛️ Wanted" tags
  come from it.
- `POST /app/api/donate {catchId}` or `{junkId}` returns the updated case, any trophies earned, and any collection
  completed. It fails with 409 `NOT_BIGGER` or `GONE`.
- `POST /app/api/flair {awardId | null}` pins or unpins.
- Both run after the same four session checks as every other endpoint.

### The feature switch

A new `museum` key in `src/features.ts`, on by default. With it off, the museum keeps counting quietly (so
nothing is missed), but nothing shows: no Museum tab, no trophy lines or posts, `/museum` and `/trophies` are
silent, and `/fishing` shows no flair. Donating needs `fishing` on too.

---

## Ready for later

Each of these plugs in without changing the Museum DO's schema:

| Later feature | What it adds |
|---|---|
| **Seasonal / time-based fish** | New species in `SPECIES_BANDS` appear in the field guide and join the band and tier collections automatically. New `CatalogueEntry` fields (`seasons`, `dayparts`) make season and night collections a one-line rule each. Field guide `notes` describe when a species bites. The `catch` event gains `season` and `daypart`, and new trophies read them |
| **Two-person reels** | An `assist` event and its counters. A trophy like "Wingman" |
| **Gator** | `gator_theft` and `gator_bounty` events, and a "Gator Bait" secret trophy |
| **Gifting fish** | Cases already keep the catcher and the donor separately, so a gifted fish's case credits both |
| **Cosmetics shop** | Flair entries with a source of `shop`. Pinning already accepts any emoji the person owns |
| **Headlines** | Honors and collection completions are already the chat's big moments, so they can feed the headline generator |
| **Illegal fishing (some day)** | New event kinds and counters, and a `CollectionDef.accepts(fish)` hook, in case some collection ever needs to refuse or require certain fish |
| **New trophies of any kind** | An `AWARDS` entry, plus a `STAT_RULES` line if it needs a new counter, plus a `backfill` source if history exists for it. Bump `AWARDS_VERSION` |

The rules that keep it extensible:

- Ids for trophies, collections, perks, and counters are stored, so they're never renamed, only retired.
- The DO knows nothing about any specific trophy or collection. It only counts, checks rules, and stores results.

---

## Phases

1. **Trophies and flair.**
   - The Museum DO (every table but `cases`, `donations`, and `collections_done`), `src/awards.ts`, events wired
     into fishing, the store, the pet, and bottles, and the junk table (so junk trophies start counting).
   - The backfill and every §4 trophy, honors, and the opening announcement.
   - The Museum tab with the trophy case only, `/trophies`, and pinned flair on `/fishing`.
   - This is "awards people can get right now".
2. **The museum.**
   - Cases, donating fish and junk, collections with plaques and perks, the record wall, the field guide, and
     `/museum`.
   - The "🏛️ Wanted" tags, held titles, and the monthly champion ribbons.

Each phase gets its own execution plan with work packages: backend (DOs, `awards.ts`, `museum.ts`, the storage
service, the API) and the page, run in parallel against the API contract, like the tide chart.

## Decisions

1. **Collection perks:** the small ones above (cheaper worms, cheaper charts, junk for 🫘1), none of which touch
   catch odds.
2. **A heavier donation displaces the case's specimen**, so donating stays worthwhile after the first, and the
   curator title can change hands.
3. **One opening announcement** when the museum opens. Every later backfill is silent.
4. **Trophies earned in the store page don't post to the chat.** Only honors and collection completions post.
