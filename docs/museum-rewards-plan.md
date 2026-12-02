# Museum rewards: collections worth donating to

The big collections cost a lot to fill: a Big Game fish sells for 🫘80–450, a rare for up to 🫘800, and a megalodon for
🫘700 to 🫘5,000+. Their rewards were badges and a 🦈 on the card, which nobody gives up a megalodon for. They also went
to the whole chat while one person paid for them. This plan gives each big collection a reward worth the fish, and makes
two of them belong to whoever holds the cases, so a bigger fish can take them over.

It ships with the Junk Drawer change already on this branch: a new piece of junk pays its donor 🫘1, and a finished
drawer makes junk sell for 🫘5.

## What players get

| Collection | Finished when | Reward | Who gets it |
|---|---|---|---|
| 🐋 Big Game | all 8 big commons are in (muskie, halibut, tarpon, tuna, swordfish, sturgeon, marlin, great white) | Rare fish turn up more often: about 1 catch in 7 instead of 1 in 10 | The whole chat |
| ✨ Rare Finds | all 6 rares are in (goldfish, blobfish, koi, electric eel, alligator gar, coelacanth) | Fish sell for 10% more at the store | The 6 current case holders |
| 🦈 Hall of Legends | a megalodon is in | 🫘25 every fishing day, and the store is named after them: "Bob's General Store 🦈" | The megalodon case holder |

Badges stay as they are: every donor to a finished collection still gets its pinnable badge.

### Holding a case

The museum already keeps the donor of each case, and a bigger fish replaces a smaller one. That person is the case's
**holder**. For Rare Finds and the Hall of Legends, the reward follows the holder:

- **Rare Finds:** holding any one of the 6 rare cases, once the collection is finished, gives +10% on every fish you
  sell at the store. Holding more than one doesn't stack. A goldfish holder gets the same 10% as a coelacanth holder, so
  the cheap cases are worth fighting over too.
- **Hall of Legends:** one case and one holder. A bigger megalodon takes the case, the 🫘25 a day and the store's name.
- **Before Rare Finds is finished,** its cases carry nothing, so taking one over isn't announced.
- **Replacing your own fish** changes nothing and isn't announced.

### Posts

A takeover posts to the chat (the store card's thread, like the collection plaques):

- Rare Finds: `✨ Bob's 9.2 lb koi just took Ann's spot in Rare Finds. Bob's fish sell for 10% more now.` The same line
  whether or not Ann still holds another rare case.
- Hall of Legends: `🦈 Bob's 412.6 lb megalodon just took Ann's spot in the Hall of Legends. The store is Bob's now, and so are the royalties.`
- The first megalodon is a completion, not a takeover. Its plaque changes to name the reward:
  `🏛️ The Hall of Legends collection is complete! 🦈 Thanks to Bob. Bob collects 🫘25 a day and the store is named after them.`

Royalties themselves are silent. They show up in the wallet and on the Hall of Legends case in the store page
("Bob collects 🫘25 a day").

### The store card

The card's title is `🏪 General Store` until a megalodon is in, then `🏪 Bob's General Store 🦈` with the current
holder's first name. A takeover refreshes the card.

## Numbers

| Knob | Value | Where |
|---|---|---|
| Rare boost after Big Game | rare weights ×1.5 (about 1 in 10 → 1 in 7) | `MUSEUM_PERKS.RARE_WEIGHT` in `collections.ts` |
| Rare Finds holder bonus | ×1.1 on store sales | `MUSEUM_PERKS.HOLDER_SALE_BONUS` |
| Hall of Legends royalty | 🫘25 a fishing day | `MUSEUM_PERKS.LEGEND_ROYALTY` |

- **Royalty scale:** 🫘25 a day is about what one player earns from fishing, so a megalodon pays back its typical sale in
  1–7 months.
- **The boost changes the catch odds,** a first for the museum, so `npm run sim:fishing` gets a "Big Game done" run.
  Rares sell for 3×, so it raises the chat's income a little. The sim should show how much.
- The megalodon is legendary, not rare, so the boost never touches it.

## How it works

The Museum DO stays the source of truth for cases and holders. The Store DO keeps a copy of what it needs to price
sales and pay royalties, the same way it already keeps a copy of the perks (`Store.setPerks`).

### Perks

- Big Game gets a perk, `rare_boost`. Rare Finds gets `holder_bonus`. The Hall of Legends keeps its stored key
  `legend_card` (perk keys are stored, never renamed), which now means royalties and the nameplate.
- Reward text in `COLLECTIONS`:
  - Big Game: "Rare fish turn up more often"
  - Rare Finds: "Case holders sell fish for 10% more"
  - Hall of Legends: "The holder collects 🫘25 a day, and the store gets their name"

### Holders in the Store DO

- A Store migration adds `case_holders (item TEXT PRIMARY KEY, collection TEXT, user_id, first_name, since_day)` for the
  Rare Finds and Hall of Legends cases, and `royalty_paid_through INTEGER` in the settings.
- `Museum.donate` returns who it displaced: `displaced: { userId, firstName, weight } | null` (null for an empty case
  or the same person's own fish). The donate API pushes the new holder to the Store (`setCaseHolder`) when the case is in
  one of those two collections.
- **Catching up existing chats:** prod may already have rare cases filled, or Big Game finished. `syncMuseum` (run when
  the museum opens in the page and on `/trophies`) pushes `perksNow()` and every holder once per Store holders version.
  Both writes are idempotent.

### Rare boost (Big Game)

- `speciesForWeight(weight, random, rareWeight = 1)` multiplies each rare entry's weight.
- The cast gets the factor the same way it gets gear: the Store answers it alongside the gear (`castGear`), since the
  Store holds the perks.

### Holder bonus (Rare Finds)

- `Store.priceOf` multiplies the store-venue price by `HOLDER_SALE_BONUS` when `holder_bonus` is on and the seller holds
  any Rare Finds case.
- It covers every store sale and every quote: the page's bucket prices, the `/fish` reply's Sell, and the card's random
  Sell. Not the fence.

### Royalties (Hall of Legends)

- The Store pays lazily, with no alarm: on its first touch of a fishing day, it pays each finished day since
  `royalty_paid_through` to whoever held the case at that day's sunrise (`case_holders.since_day`, plus a small
  `holder_log` so a takeover mid-week pays each day to the right person).
- Each day is a `payBounty` with source `royalty` and item id the fishing day number, so the unique index makes every
  day pay at most once.
- A takeover on day D counts from day D+1. The first donor's first 🫘25 lands on the next sunrise.
- A quiet chat catches up exactly when someone next touches the store.

### The card

`StoreCard.legend: boolean` becomes `legendHolder: string | null` (the first name), and `src/store.ts` renders
`🏪 <b>${name}'s General Store</b> 🦈`.

### The page

- The Hall of Legends case shows "Bob collects 🫘25 a day".
- A Rare Finds case shows "Holder sells fish for 10% more" once the collection is done.
- When the viewer holds a rare case, their bucket quotes already include the 10% (they come from the Store).

## Tests

- **A flow, `museum-rewards.mjs`:**
  - Finishing Big Game sets `rare_boost`, and the cast's species roll uses the factor.
  - Rare Finds pays its holders +10% on a sale and a quote, and nobody else.
  - A bigger koi takes the case and the bonus, and posts the takeover line.
  - A megalodon pays 🫘25 on the next sunrise, catches up three quiet days exactly, and a takeover moves the next
    day's royalty and the card's name.
  - A retry pays nothing more.
- **`test:museum`:** the new reward text and perk keys.
- **`sim:fishing`:** a "Big Game done" run with the rare boost.

## Decided

- The takeover post never mentions the cases the old holder still has.
- The displaced holder gets nothing: no consolation and no trophy for now.
