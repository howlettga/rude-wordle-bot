# Gardening: design plan

**Our Community Garden:** one shared plot per chat that everyone plants, waters and harvests together, in the chat and in the store page. Whoever takes care of the land makes it grow, and neglect makes it shrink. It's warm and kind where the rest of the bot is rude.

This plan has two parts:
1. **The community garden (12-03), the one we're building.** See "Our Community Garden" below and `docs/community-garden-execution.md`.
2. **Personal plots, built and switched off.** Everything from "What changed since the first draft" down is the v1 personal-plot design, built on this branch (`docs/garden-execution.md`) and kept behind a switch for later. Most of its parts (the catalog, the growth math, seasons, produce, spoilage, the pantry, the seed shop, the museum hooks) are reused as they are by the community garden.

## Why the pivot (12-03)

Personal plots were tried on dev and work, but they feel like a lonely farm game: nothing happens in the chat, and nobody else is involved. What makes this bot fun is the chat doing things together (the pet, the store card, crime). So the garden starts as one shared plot: some chaos, some kindness, and a card in the chat everyone works on.

## Our Community Garden: decisions

From 12-03, revised the same day:

1. **The garden lives in the chat and the store page.** A live 🌻 garden card in the chat shows the plot and has buttons for the shared work. The store page's 🌱 Garden place has the detailed work: choosing tiles, planting, pulling, composting, the seed shop and the pantry.
2. **A ripe crop has a grace window.** Its planter has first dibs for a day; after that anyone can pick it, and whoever picks it keeps the produce.
3. **Plants are protected, with time limits.** Nobody can pull someone else's healthy plant. Anyone can pull a wilted or dead one, and the planter can always pull their own. Once a plant has been in the ground long enough (see "Chop-and-drop"), anyone can plant over it.
4. **Watering is per tile, and the watering can is shared by the whole chat.** It holds 3 waterings, and each one comes back 30 minutes after it's used. The card's 💧 button uses what's in the can on the thirstiest plants; in the page you pick the tiles.
5. **Limits:** each person can have at most 3 of their own plants growing at once. Harvesting isn't limited.
6. **The land grows with stewardship, judged weekly.** Every tile has its own **soil**, which regenerative practices build and extractive ones deplete. **Every Sunday at sunrise** the average soil is judged: above 50 the plot grows a size, below 50 it shrinks, exactly 50 it stays. It runs from 4×4 to 8×8, starting at 6×6.
7. **Personal plots unlock at 8×8.** While the garden is at its biggest, personal plots are open. A Sunday that shrinks it closes them again; their plants rest, never lost.
8. **No numbers in public.** Health and soil are never shown as numbers. The page shows soil as **colour**, and the card shows soil as coloured squares on empty tiles plus a few words about the land's mood.
9. **Plants drift toward the garden after a while.** A plant that has been in the ground long enough, and every self-sown seedling, belongs to "the garden": anyone can harvest it as soon as it's ripe, and it no longer counts toward its planter's 3-plant limit.
10. **Positive by default, negative only for over-harvesting.** Ordinary play (planting, keeping things growing, harvesting now and then) should leave the soil slightly better. The way to hurt the land is farming it for money: harvesting fast crops the moment they ripen, over and over, and ripping plants out.
11. **The chat hears about it frugally:** the card updates in place, and only a few moments post on their own (the Sunday judgement, personal plots opening or closing, the garden badly thirsty, a big crop picked by a neighbour), with a small daily cap.
12. **No crime in the garden.**
13. **Personal plots stay built** behind their own feature switch, and share almost all the infrastructure. A few things are personal-only (🍂 Brown Thumb, sharing a plot, the plot ladder).
14. **The rest carries over:** the pantry, selling, feeding pets, spoilage, seasons and holiday plants, the Harvest Basket collection, 🧑‍🌾 Top Gardener (most harvests), and the new 🦝 Garden Raccoon (most picked from neighbours).
15. **"Our Community Garden," in a kind voice:** gentle and community-minded, the opposite of the bot's usual rudeness, all in one lines file.

## Commercial vs regenerative

The idea behind the soil: **beans come from extracting, and soil comes from restraint.** Selling and buying never touch the soil directly. Only practices do.

| Practice | Real-world idea | In the garden | Soil |
|---|---|---|---|
| **Roots in the ground** | Living roots feed soil life | A tile with a living plant gains soil a little each day | + |
| **Perennials and cover crops** | Plants that stay put protect and build soil | Regrowing plants (herbs, rose, strawberry, peas, tomato, pepper, apple) and decorative plants gain soil faster | ++ |
| **Chop-and-drop (no-till)** | Cut the old plant and leave it as mulch instead of digging it up | Planting over an established plant chops it in place | ++ |
| **Going to seed** | Let some crops finish their life and reseed | A ripe crop left unpicked goes to seed: it enriches its tile and self-sows a seedling next door | ++ |
| **Compost** | Turn waste back into soil | Rotten produce can be composted onto a tile instead of sold for 🫘1 | ++ |
| **Mulch** | Dead plant matter left on the surface | A dead plant left in place gains a little soil until it's cleared | + |
| **Diversity** | Polycultures beat monocultures | Many different plants growing at once gives every planted tile a small daily bonus | + |
| **Bare soil** | Exposed soil erodes | An empty tile loses soil a little each day | − |
| **Tilling** | Digging up the soil breaks its structure | Pulling a living plant | −− |
| **Stripping** | Harvesting and removing the whole crop takes nutrients out | Harvesting a one-harvest plant (the tile clears) costs its tile; a regrowing plant's harvest costs a little | − to −− |

How it adds up:
- **Fast annuals farmed for money lose soil.** Lettuce and carrots replanted and picked the moment they ripen spend more soil than their few days of roots give back.
- **Slow annuals roughly break even.** Garlic, pumpkin and watermelon have many days of roots per harvest.
- **Perennials, cover crops, going to seed and chop-and-drop build soil.**

So a chat that plants a mix, keeps things growing and lets some crops finish ends the week above 50. A chat that strips the garden for beans ends it below.

**Soil pays back.** Rich soil grows plants faster (up to about +25%) and gives bigger harvests (+1 at the top). Poor soil grows slower (down to about −20%) and gives smaller ones (−1, never below 1). That makes regenerative play the better long game: commercial play earns more this week, and it drains the plot.

## How it works

### The plot

- **One per chat,** stored by row and column, so resizing never moves a plant.
- **Sizes run from 4×4 to 8×8, starting at 6×6** (36 tiles). New tiles from a grow start at neutral soil.
- **Every tile remembers its planter.** The page shows it on tap ("Ann's tomato · ripe · Ann has first dibs until 3:00pm").
- **When the land shrinks,** the last row and column go **fallow**: their plants and soil are kept, paused and hidden, and come back when the land grows. Nobody loses a plant to shrinking.

### Soil

- **Each tile has soil from 0 to 100,** starting at 50 (neutral). It's computed lazily, like growth.
- **Daily, per tile:** a living plant +1; a perennial or decorative plant +2 instead; a dead plant (mulch) +0.5; an empty tile −1. With 6 or more different plants growing in the garden, every planted tile gets +0.5 more.
- **Events, on the tile:** chop-and-drop +8, going to seed +5, compost +6, pulling a living plant −8, a one-harvest plant harvested −6, a regrowing plant harvested −2.
- **Drift:** every day, soil moves 2% of the way back toward 50, so a rich garden needs ongoing care and a poor one slowly heals when left alone.
- **Effects:** growth speed and harvest size scale with the tile's soil as above.
- **The weekly judgement** is the average soil over the visible tiles.
- **All numbers are in `GARDEN_CONFIG.COMMUNITY.SOIL`,** to be tuned with the sim.
  - **Sim targets:** a mixed, cared-for garden ends weeks above 50. Fast annuals stripped for beans end below. A garden left alone with a few plants drifts down slowly through bare soil. A garden fully neglected for two weeks shrinks.

### Showing soil (no numbers)

- **In the page, the soil colour is soil richness:**
  - rich soil is dark, almost black loam
  - neutral is mid brown
  - tired soil is pale tan
  - depleted soil is grey and sandy

  It's sent to the page as one of five bands, never as a number.
- **Moisture moves off the soil colour,** since soil now has its own. It shows as the water bar along the bottom of each tile, a cracked overlay when thirsty, and the 💧 badge.
- **In the card,** empty tiles show their soil as a coloured square: 🟫 rich or good, 🟧 tired, 🟨 depleted. A line about the land's mood (thriving, healthy, needs some love, struggling) comes from the average soil.

### Growing, watering, ripening

- **Thirst, wilting and death** work as for personal plots (7 / 10 / 14 days for a typical plant; decorative plants are hardier). Growth speed is scaled by the tile's soil.
- **The grace window:** when a plant ripens, its planter has first dibs for 24 hours. Garden-owned plants (see below) have no grace window.
- **Going to seed:** a ripe crop nobody picks for 3 days after its grace window goes to seed.
  - The tile gains soil, and a garden-owned seedling of the same plant appears on a random empty neighbouring tile, if there is one.
  - A one-harvest plant is then spent and left as mulch.
  - A regrowing plant drops that crop and starts its next round.
  - This replaces "overripe crops harm the land": not harvesting is now a regenerative choice, not a mistake.

### Chop-and-drop and garden ownership

- **A plant is established** once it's been in the ground for its grow time plus a few days: `growDays + ESTABLISH_EXTRA_DAYS` (4), and at least 7 days.
  - Lettuce: 7 days.
  - Carrot: 7.
  - Garlic: 12.
  - Pumpkin: 18.
  - Rose: 14.
  - Tree: 25.

  These are starting numbers to tune.
- **Anyone can plant over an established plant** (chop-and-drop), except while its grace window is open. The old plant becomes mulch (+8 soil), and any crop on it goes back into the soil.
- **An established plant belongs to the garden.** Anyone can harvest it as soon as it's ripe, and it stops counting toward its planter's 3-plant limit. The page still shows who planted it ("Planted by Ann · now the garden's").
- **Self-sown seedlings belong to the garden** from the start.

### The shared watering can

- **One can for the chat,** holding 3 waterings. Each watering comes back 30 minutes after it's used. The page shows how many are in it and when the next one is back.
- **Watering a thirsty or wilted plant** revives it. Watering a moist plant isn't allowed (it would waste the can), so the card's button and the page skip moist plants.
- **Watering is care for the plants, not the soil.** It keeps them alive and yielding, and it counts for 🤝 Good Neighbor.

### Limits

- **Your own plants:** at most 3 growing at once. Garden-owned plants, spent plants and dead plants don't count.
- **Seeds cost beans** in the Garden's seed shop.
- **Harvesting isn't limited.**

### The weekly judgement (Sunday at sunrise)

- **It happens lazily,** on the first touch after Sunday's sunrise (a quiet chat catches up all the Sundays it missed, one at a time).
- **Average soil above 50:** grow one size (up to 8×8). **Below 50:** shrink one size (down to 4×4). **Exactly 50:** stay.
- **The post:** "🌳 Our garden grew to 7×7 this week! Thank you, everyone." or "🌱 Our garden is resting at 5×5 this week. A little care will bring it back."
- **At 8×8,** personal plots open, with a post when they do. A shrink below 8×8 closes them, with a gentle post.

### The garden card

- **`/garden`** posts it, and it's edited in place after every garden action, from the chat or the page.

  ```
  🌻 Our Community Garden
  🟫🥕🥕🌷🟫🟧
  🌱🍅🍅🟫🥦🟫
  🟫🌿🥀🟫🟫🌲
  🟫🟫🟨🟫🎄🟫
  🟫🌼🟫🥔🟫🟫
  🟫🟫🟫🟫🟫🟫
  💧 4 thirsty · ✨ 2 ripe · 🥀 1 wilting · 🪣 2 in the can
  🌱 The land is thriving
  Ann watered the garden. Thank you! 💧
  ```

- **Buttons:** 💧 Water (what's in the can, on the thirstiest), 🧺 Harvest (one ripe plant you may pick), and 🌱 Open the garden (the page, on the Garden place).

### Posts (frugal)

At most 2 garden posts a fishing day per chat (the Sunday judgement doesn't count toward the cap), only for:
- the Sunday judgement
- personal plots opening or closing
- the garden badly thirsty (a third or more of its plants wilting), at most once a day
- a crop worth 🫘40 or more picked by someone other than its planter

### The page

- **The 🌱 Garden place** opens on 🌻 **Our Garden**:
  - Tap a tile for its plant, planter, ownership, state and soil (in words).
  - **Modes:** 🌱 Plant (also plants over an established plant), 💧 Water, 🧺 Harvest, 🧹 Pull, 🍂 Compost (put a rotten piece of produce from your pantry onto a tile).
- 🛒 **Seeds** and 🧺 **Pantry** are as built. The pantry's rotten produce gets a "Compost" action that takes you to a tile.
- **🏡 My plot** shows only while personal plots are open (8×8 and the switch on).

### Museum and awards

- **Shared:** the 🧺 Harvest Basket collection, 🌱 Green Thumb, 🧺 Bumper Crop, 🎄 Deck the Halls, and 🧑‍🌾 Top Gardener (most harvests this month).
- **Community-only:**
  - 🤝 **Good Neighbor:** water 50 thirsty plants someone else planted.
  - 🌳 **Steward:** build 100 soil through your own actions (chop-and-drop, compost, going to seed on your plants, planting perennials and cover crops).
  - 🦝 **Garden Raccoon** title: the most harvests from other people's plants this month.
  - 🧑‍🌾 **Gardener of the Month:** the most soil built in a month.
- **Personal-only:** 🍂 Brown Thumb and sharing a plot.

### Feature switches

- **`garden`** (on by default, needs the store): the community garden, its card, the Garden place, seeds and the pantry.
- **`garden_plots`** (on by default, needs `garden`): lets personal plots open while the community garden is at 8×8. Turning it off keeps them closed whatever the size.

### Phases

1. **Community v1:** everything above.
2. **Later:**
   - More things that harm or help the land (weeds, pests, rain days that water everything, a compost bin).
   - 🐝 Bees and companion planting.
   - Rotation memory per tile.
   - Giant produce on the record wall.

---

# Personal plots (built, switched off)

## What changed since the first draft (11-28)

The first draft was written before the fish economy rescale, spoilage, crime, the museum and the page's places. This version fits the garden into what exists now:

- **Economy:** the old draft assumed the chat earned 🫘20 a day in total. A player now earns about 🫘25 a day from fishing, and a typical fish sells for about 🫘30, so every price here is rescaled.
- **The page has places** (🏪 Store, 🏛️ Museum, 🕶️ Black Market). The Garden becomes a fourth place with its own pill, which settles the old "where does it live" question.
- **Spoilage exists,** so produce can go off the same way fish do, and coolers can protect it.
- **Pets can be sick** from rotten food, and medicine cures them. Produce plugs into the same rules.
- **The museum has collections, trophies and holder rewards,** so gardening gets its own collection and trophies.
- **The store has a goods inventory** (worms, tide charts, medicine), and the tide chart already forecasts a seeded daily value, which is exactly what rain needs.
- **Neglect is gentler** (agreed 11-28): one watering lasts a week, and only two weeks without water kills a plant.

## Decided so far

From 11-28:

1. **Personal plots first,** so people learn the systems. A collaborative chat plot comes later.
2. **Plants are both decoration and economy,** with a designed plant catalog (types, growth time, harvest).
3. **Plants grow over days to weeks.**
4. **Sharing is an emoji message for now.** A garden explorer in the page comes later, with the group plot.
5. **Base plants and seasonal plants, all emoji,** with more added later.
6. **Gentle neglect:** watered on day 0, thirsty on day 7 (growth pauses), wilted on day 10 (🥀, reviving costs 25% of its growth), dead on day 14 (🍂). Cacti go 21 days between waterings.
7. **Seasons follow the chat's hemisphere** from `/setlocation` (default RDU).

## What other games teach (research)

Farming and garden games have settled on a handful of mechanics. We borrow those, and keep our own content and emoji.

| Pattern | Seen in | What we take |
|---|---|---|
| **Growth in stages over days** | Farm sims: each crop has a fixed number of days to mature, shown in stages ([crop data](https://stardewvalleywiki.com/Crop)) | Each plant has its own grow time and 2–4 emoji stages |
| **Water to grow, without dying** | Farm sims: an unwatered crop skips a day of growth but doesn't die ([crops](https://stardewvalleywiki.com/Crops)) | A dry plant pauses. Only long neglect wilts and kills it |
| **Regrowing crops** | Some crops give a harvest every few days after maturing ([strawberry](https://stardewvalleywiki.com/Strawberry)) | Plants are either one-harvest or regrowing |
| **Seasons** | Crops grow only in certain seasons, and most die when it changes ([seasons](https://stardewvalleywiki.com/Seasons)) | Gentler: out of season a plant goes **dormant** |
| **Soft withering** | Social farm games wither neglected crops to pull players back; their designers found it disappointing ([FarmVille](https://www.gamepressure.com/farmville/guide/z228dd), [interview](https://www.aol.com/2010/06/01/farmville-vp-of-product-development-mark-skaggs-on-time-based-ga/)) | Wilting is recoverable for days, and death takes two weeks |
| **Slow and forgiving** | Real-time plant care games keep growing while closed; a check-in every day or two is enough ([Viridi](https://www.mentalfloss.com/article/67770/there-video-game-where-you-just-take-care-succulents), [review](https://twinfinite.net/2015/08/viridi-review/)) | Our pacing: water weekly, visit every 1–3 days to harvest |
| **Neighbors help** | Visitors watering your flowers raises breeding odds ([flowers](https://allthings.how/acnh-flower-breeding-hybrids-layouts-and-cloning-explained/)) | Later: water a friend's plants from the explorer |
| **Layout matters** | Crops planted in a block can grow huge ([giant crops](https://stardewvalleywiki.com/Giant_Crop)) | Later: adjacency bonuses (🐝 next to flowers) |
| **Lazy timers** | Idle games compute progress from a stored timestamp on read ([devlog](https://hashnode.com/posts/first-post-on-creating-my-game/68961e36e57d262366023408)) | Exactly how pets, spoilage and royalties already work |

## Core loop

1. **Buy seeds** on the store page with beans.
2. **Plant** them by tapping a seed in the tray, then a tile.
3. **Water** with the watering can. A watered plant grows; a dry one pauses.
4. **Watch** it grow through emoji stages over days. Neglect wilts it (🥀), and very long neglect kills it (🍂).
5. **Harvest** when ripe. Produce goes into your pantry, and regrowing plants start their next round.
6. **Use the produce:** sell it at the store, feed it to a pet, donate it to the museum, or leave flowers growing as decoration.
7. **Design and share:** arrange your plot, then post it to the chat.

## The plant catalog (data model)

One registry in code, `src/garden-plants.ts`: pure data with no runtime imports, so the sim and tests can load it, like `GEAR_LINES` and `ITEMS`. **Ids are stored with every tile, seed and produce row, so they're never renamed or reused.**

```ts
export type PlantKind = "vegetable" | "fruit" | "flower" | "herb" | "tree";
export type Season = "spring" | "summer" | "fall" | "winter";

export interface PlantType {
  id: string;                  // "carrot": stored, never renamed
  name: string;                // "Carrot"
  kind: PlantKind;
  stages: string[];            // one emoji per stage, the last is mature: ["🌱", "🌿", "🥕"]
  seedPrice: number;           // beans, before the sale and museum perks
  growDays: number;            // moist, in-season days from planting to ripe
  seasons: Season[] | "all";   // when it grows and can be planted; out of season it's dormant
  thirstDays: number;          // how long one watering lasts (7; cactus 21)
  harvest: {
    produce: string;           // emoji of what you pick: "🥕"
    count: [min: number, max: number];
    regrowDays: number | null; // null: one harvest, then the tile clears
    maxHarvests: number | null;
  } | null;                    // null: purely decorative
  value: number;               // beans per produce at the store, when fresh
  keepDays: [fresh: number, rotten: number]; // spoilage, like SPOILAGE's FRESH_DAYS / ROTTEN_DAYS
  petFood: number;             // food per produce for a pet; 0 = pets won't eat it
}
```

- **Produce** is per player, with when it was picked, so it can spoil (see "Produce and spoilage").
- **Seeds** are counts per player and plant id, held until planted.
- **Decorations** (v2) are a smaller registry: an id, an emoji and a price, with no growth.

## Growth model (lazy, from timestamps)

Each planted tile stores `plantedAt`, `wateredAt`, `growth` (moist in-season days banked so far), `harvests`, `setbacks` and `updatedAt`. Every read brings it up to date, the same way the pet's meters do:

- **Growth** happens only while the plant is **moist** (within `thirstDays` of its last watering) and **in season**.
- **Thirsty:** after `thirstDays` without water, growth pauses, with no penalty yet.
- **Wilted:** `WILT_AFTER_DRY_DAYS` (3) days later it wilts (🥀). Watering revives it but takes `WILT_SETBACK` (25%) of its growth.
- **Dead:** `DEATH_AFTER_DRY_DAYS` (7) days after it went thirsty, it dies (🍂) and sits there until cleared.
- **Ripe** at `growDays`. A ripe plant holds its harvest until you pick it. Picked produce starts spoiling; produce on the plant doesn't, so there's no rush to harvest.
- **Regrowing:** after a harvest, growth drops back to `growDays - regrowDays`, until `maxHarvests`.
- **Watering** resets the clock to a full `thirstDays` and adds no growth, so tapping more often can't speed anything up.

All in one `GARDEN_CONFIG`. The sim checks that watering once a week never loses or slows a plant, and that a plant survives a skipped week (watered on day 0, then day 13).

## Seasons

- **Meteorological seasons on the real calendar:** spring is Mar–May, summer Jun–Aug, fall Sep–Nov, winter Dec–Feb. They flip south of the equator, using the latitude the store already keeps for sunrise (`store_settings`, set by `/setlocation`).
- **Seasonal seeds can only be planted in season.** Out of season the plant goes dormant: no growth, no thirst, no wilting. It wakes up next year.
- **The store page shows what's in season,** and an out-of-season seed shows a ❄️ and can't be bought.
- **Launch timing:** a December launch is winter in the north. The year-round set and the winter plants carry the first months, so the winter list matters most at launch.

## Plots and the editor

- **Plot sizes are a new gear line**, `plot`, in `GEAR_LINES`: 3×3 free, then larger tiers bought in the store like rods. Tiers live in the Store's `gear` table like the rest.
- **Tiles** hold one plant, or empty soil (🟫). Decorations come in v2.
- **The editor is tap-based** (drag and drop is unreliable in Telegram's webview):
  - A tray of your seeds at the bottom.
  - Modes: 🌱 Plant, 💧 Water, 🧺 Harvest, 🧹 Clear (and ✋ Move in v2, with decorations).
  - It saves as you go. Telegram's bottom button does the selected action, like the rest of the page.
- **Each tile** shows its current emoji stage, plus a corner badge: 💧 thirsty, ✨ ripe, 💤 dormant.

## Showing water

Emoji can't be recoloured, but the tile behind each one can:

- **The soil colour is the moisture meter:** dark brown just after watering, lighter through the week, pale cracked tan when thirsty, greyish when wilted.
- **A thin water line** along the bottom of each tile drains over the plant's `thirstDays`.
- **Water mode** pulses the thirsty tiles and shows "N plants need water" at the top.
- **Watering animates:** a 💧 drops, the soil darkens over about half a second, a small splash, and the page's existing haptic tap. Plain CSS.
- **The shared message** shows only the plants (soil colour can't travel as text). Neglect still shows as 🥀 and 🍂.

## Produce and spoilage

- **Picked produce spoils like fish:** fresh for `keepDays[0]`, then worth less each day, rotten at `keepDays[1]`. It reuses `spoilage.ts`'s bands with per-plant days instead of the fish constants.
- **Keepers keep:** greens spoil fast (lettuce fresh 2 days), roots and storage crops last (potatoes, onions and garlic fresh 7 days, rotten at 21), and pumpkins last longest.
- **Coolers count** for produce, the same as for fish. That makes the cooler worth more and needs no new gear.
- **Rotten produce** sells for 🫘1 and makes a pet sick, exactly like a rotten fish.

## Using produce

- **Selling:** at the store, at `value` scaled by freshness. Prices are fixed by plant (see the decisions on daily swings).
- **Feeding pets:** a vegetable or fruit is a smaller meal than a fish (a carrot about 10 food, against a median fish's 30), so fish stay the best food, but a gardener can keep a pet fed without fishing. The pet card's 🐟 Feed keeps giving the oldest fish; produce is fed from the store page.
- **Donating:** to the museum's garden collection (see "Museum").
- **Keeping:** flowers can stay in the plot as decoration instead of being picked.

## Economy (to tune with the sim)

The reference points today: a player earns about 🫘25 a day fishing, a typical fish is 🫘30, worms are 🫘5, the tide chart 🫘40, medicine 🫘50, and a Carbon rod 🫘350.

- **Gardening is a steady second income, not a replacement.** Target: a free 3×3 plot, looked after every couple of days, earns about 🫘5–8 a day. A maxed plot looked after well earns about 🫘20–25, the same as fishing, after a real investment.
- **Per tile:** about 🫘0.5–1.5 a day over a plant's life, after the seed. Regrowers and slow seasonal plants pay best per tile; fast base plants pay best per visit.
- **Seeds:** 🫘2–5 for fast base plants, 🫘10–25 for slow and seasonal ones.
- **Plot ladder (proposed):** 3×3 free → 4×4 🫘150 → 5×5 🫘600 → 6×6 🫘2,000. The old draft's 8×8 is dropped: 64 tiles is too much tapping, and it would outearn fishing.
- **Store sales** (25% off, about 1 day in 10) apply to seeds and plot upgrades, like everything else you buy.

## The first catalog (proposed numbers)

Grow days are moist days. Values are fresh, per produce.

**Year-round:**

| Plant | Stages | Seed | Grow | Harvest | Value | Keeps | Notes |
|---|---|---|---|---|---|---|---|
| Lettuce | 🌱🥬 | 🫘2 | 2 d | 🥬 ×1, once | 🫘4 | 2 / 5 d | Cheapest, fastest, spoils fast |
| Carrot | 🌱🌿🥕 | 🫘3 | 3 d | 🥕 ×1–2, once | 🫘4 | 5 / 14 d | Starter; pet food |
| Potato | 🌱🌿🥔 | 🫘4 | 5 d | 🥔 ×2–3, once | 🫘3 | 7 / 21 d | Keeper; pet food |
| Onion | 🌱🌿🧅 | 🫘4 | 6 d | 🧅 ×1–2, once | 🫘5 | 7 / 21 d | Keeper |
| Garlic | 🌱🌿🧄 | 🫘5 | 8 d | 🧄 ×2–4, once | 🫘4 | 7 / 21 d | Keeper |
| Herbs | 🌱🌿 | 🫘8 | 4 d | 🌿 ×1, regrows every 3 d (×10) | 🫘3 | 2 / 5 d | Small steady income |
| Tulip | 🌱🌿🌷 | 🫘4 | 5 d | 🌷 ×1, once (or keep) | 🫘8 | 3 / 7 d | Flower |
| Rose | 🌱🌿🌹 | 🫘12 | 10 d | 🌹 ×1, regrows every 5 d (×8) | 🫘8 | 3 / 7 d | Perennial flower |
| Daisy | 🌱🌿🌼 | 🫘2 | 4 d | none | – | – | Cheap decoration |
| Cactus | 🌱🌵 | 🫘10 | 14 d | none | – | – | Water every 21 days |
| Tree | 🌱🌿🌳 | 🫘20 | 21 d | none | – | – | Slow, big decoration |

**Seasonal:**

| Season | Plants |
|---|---|
| Winter (launch) | 🥦 Broccoli (cool-season, ×1, 6 d), 🌲 Evergreen (decorative), 🎄 Holiday tree (December only, decorative, a trophy) |
| Spring | 🍓 Strawberry (regrows), 🫛 Peas (regrows), 🌸 Cherry blossom (decorative tree) |
| Summer | 🍅 Tomato (regrows), 🌽 Corn, 🌶️ Pepper (regrows), 🍉 Watermelon (slow, valuable), 🌻 Sunflower |
| Fall | 🎃 Pumpkin (slow, valuable, keeps for weeks), 🍎 Apple tree (weeks to mature, then regrows) |

🍆 and 🍑 stay out, the same as the pet's food list.

## Museum

The museum is a good fit, and most of the machinery exists:

- **A garden collection:** the catalogue gains a `plant` kind, one case per harvestable plant. Donating a piece of produce fills its case, like junk (no weights). Finishing it gives a perk; suggestion: seeds 🫘1 cheaper, like Pond Life's worm discount.
- **Trophies** in the awards registry: 🌱 Green Thumb (first harvest), 🧺 a hundred harvests, 🍂 Brown Thumb (first plant lost, a joke trophy), 🎄 the holiday tree.
- **Monthly award (optional):** 🥇 Gardener of the Month for the most harvested, next to the Champion.

## Sharing

- **A Share button** in the Garden has the bot post your plot, at most once a day per person:

  ```
  🌻 Galen's garden
  🟫🌷🌷🌱
  🟫🌻🥦🍅
  🟫🌻🥀🍅
  ```

- Plain text with one emoji per tile, so it pastes and reads anywhere. It goes to the latest store card's thread, the same as museum posts.

## How it fits the current code

- **A new `Garden` Durable Object per chat** (wrangler migration `v13`): plots, tiles, held seeds, the pantry (produce with picked times), and the last-share time. It follows the existing rule that **things to sell live with whatever game produced them** (fish stay in the Fishing DO), and **the Store DO prices and pays.**
- **Pure logic in `src/garden-math.ts`:** growth, thirst, wilting, harvest rolls and seasons, with no runtime imports, like `fishing-math.ts`.
- **Money stays in the Store DO,** with the existing take-then-pay-then-give-back shape:
  - Buying seeds: the Store charges, the Garden adds them, and a failure refunds (like bottles and the pet fund).
  - Selling produce: the Garden takes it, the Store pays with a `produce` ledger source (like junk), and a failure gives it back.
  - A plot upgrade is a gear buy, like a rod.
- **The page:** a 🌱 Garden place in `PLACES`, visible when the state carries a garden. It loads its own `GET /app/api/garden`, the way the Museum loads its own data, plus POST actions for buy, plant, water, harvest, clear, sell, feed, donate and share. Links don't name a place any more, so nothing changes in link signing.
- **Pets:** the feed API grows a produce source next to `fishId`. The pet's sick/poisoned rules apply unchanged, and the action card reporting (pet card vs store card) works as it does for fish.
- **A feature switch, `garden`,** live only with the store on: a `gardenOn(flags)` like `crimeOn`.
- **Tests:** the flow harness gets the Garden DO, with a flow for planting, the neglect timeline, harvest, sale, feeding and sharing. A `sim-garden` (or a section in `sim:fishing`) checks the neglect targets, returns per seed and per tile, and the daily income targets.

## Suggestions beyond v1

- **🌧️ Rain days:** a seeded daily roll (like the tide and sale days) waters every plot on a rainy day. The 📜 tide chart could forecast rain too, so it's worth more to gardeners.
- **🪱 Digging up worms:** clearing or harvesting a tile sometimes finds a worm, which goes into the existing worms inventory (max 5).
- **🌻 Day length:** the sunrise code knows how long each day is, so sunflowers could grow faster in long summer days.
- **🐝 Bees and companion planting:** a beehive decoration speeds up flowers next to it, so layout matters.
- **🏆 Giant produce:** pumpkins and watermelons roll a weight, so the museum's record wall and a "biggest pumpkin" can join in.
- **🕶️ Garden raids (with the explorer, v3):** stealing ripe produce from someone's plot is a new offense row in the warden's registry. Rat poison could lace produce the way it laces fish.
- **🤝 The group plot (v3):** one shared plot per chat, every tile remembering who planted it, with neglect a group problem like the pet's hunger.

## Phases

1. **v1:**
   - Personal plots (3×3 free plus the plot ladder).
   - The year-round and winter catalog, with the other seasons in the catalog for later in the year.
   - Buy seeds, plant, water, grow, wilt, harvest.
   - Produce spoils; sell it or feed it to a pet.
   - Sharing as an emoji message.
   - The museum's garden collection and the first trophies.
2. **v2:** decorations and Move, rain days, worms from digging, bees and adjacency, giant produce.
3. **v3:** the collaborative chat plot, the garden explorer, watering a friend's plants, garden raids.

## Decided (12-03)

1. **Plot ladder:** 3×3 free → 4×4 🫘150 → 5×5 🫘600 → 6×6 🫘2,000. No 8×8.
2. **Income targets:** about 🫘5–8 a day from the free plot, up to about 🫘20–25 from a maxed one.
3. **Produce spoils like fish,** with per-plant keep times, and coolers count.
4. **Produce is pet food,** vegetables and fruit, a smaller meal than fish. Rotten produce makes a pet sick.
5. **A ripe plant waits on the vine;** spoiling starts when it's picked.
6. **A new `Garden` Durable Object,** with the Store DO handling all money.
7. **The Garden is a fourth place,** behind a `garden` switch that needs the store.
8. **Shares go to the store card's thread,** at most once a fishing day per person.
9. **v1 has the museum garden collection and the trophies.**
10. **Produce prices are fixed** per plant.
11. **Some plants are always decorative** (daisy, cactus, trees, evergreen, cherry blossom, holiday plants), and **they last longer in the garden:** their `thirstDays` are 14–28 instead of 7.
12. **No crime carryover for now.** The garden isn't impounded and can't be stolen from. That's why the plot size lives in the Garden DO, not in the Store's gear lines (which the impound tows and counts).
13. **Launch in winter,** with the year-round and winter plants.
14. **Holiday plants:** 🎄 Holiday tree (all of December) and ☘️ Shamrock (March 1–17), decorative, plantable only in their window. Outside it they rest instead of dying. More holidays later.
15. **Gardener of the Month** joins the monthly awards: the most harvests in a month, announced like the Champion.

And from the same conversation:

- **Seeds get their own shop.** The General Store is already busy, so the Garden place has its own 🛒 Seeds tab (and the plot upgrade). Money still goes through the Store DO, so sales and museum perks apply as everywhere else.
- **A 🧑‍🌾 Top Gardener title** (the most harvests this month), public like the other titles (see the `public-titles` branch, which this branch is stacked on).
