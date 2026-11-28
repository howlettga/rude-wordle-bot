# Gardening: design plan

A personal garden for every player: buy seeds in the store, plant them in a square plot you design in the store page, water them over days and weeks, and harvest produce to sell, feed the pet, or keep growing. Gardens can be shared to the chat as an emoji picture. A collaborative chat plot and a garden explorer come later.

This is a **design** plan: the systems, the data model, the first plant catalog, and the decisions still open. Once those are settled, it gets split into worker packages like the earlier plans.

## What other games teach (research)

Farming and garden games have converged on a handful of mechanics. We borrow those mechanics, which are common to the genre, and keep our own content and emoji.

| Pattern | Seen in | What it does | What we take |
|---|---|---|---|
| **Growth stages over days** | Farm sims: each crop has a fixed number of days to mature, shown in stages ([crop data](https://stardewvalleywiki.com/Crop)) | Visible progress and a clear wait | Each plant has its own grow time and 3–4 emoji stages |
| **Water to grow** | Farm sims: an unwatered crop doesn't grow that day, but it doesn't die ([crops](https://stardewvalleywiki.com/Crops)) | A daily reason to check in that never feels cruel | Watering keeps a plant growing. A dry plant pauses instead of dying |
| **Regrowing crops** | Some crops give a harvest every few days after maturing ([strawberry](https://stardewvalleywiki.com/Strawberry)) | A long-term reason to keep a plant | Plants are either one-harvest or regrowing |
| **Seasons** | Crops only grow in certain seasons, and most die when the season changes ([seasons](https://stardewvalleywiki.com/Seasons)) | Variety through the year, and a reason to replant | Seasonal plants, but gentler: out of season they go **dormant** instead of dying |
| **Withering if neglected** | Social farm games wither crops left too long after ripening to pull players back ([FarmVille](https://www.gamepressure.com/farmville/guide/z228dd)). Its designers found withered plants disappointing but less harsh than losing animals ([interview](https://www.aol.com/2010/06/01/farmville-vp-of-product-development-mark-skaggs-on-time-based-ga/)) | Urgency | A **soft** version: long neglect wilts a plant, wilting is recoverable for a while, and only very long neglect kills it |
| **Slow and forgiving** | Real-time plant care games keep growing while the app is closed, and checking in every day or two is enough ([Viridi](https://www.mentalfloss.com/article/67770/there-video-game-where-you-just-take-care-succulents), [review](https://twinfinite.net/2015/08/viridi-review/)) | Days-to-weeks pacing that fits a group chat | Our pacing target: check in every 1–3 days |
| **Neighbors help** | Life sims raise breeding odds when visitors water your flowers ([flowers](https://allthings.how/acnh-flower-breeding-hybrids-layouts-and-cloning-explained/)) | Social play around a personal space | Later: others can water your plants from the garden explorer |
| **Layout matters** | Some crops grow huge when planted in a block ([giant crops](https://stardewvalleywiki.com/Giant_Crop)), and flowers breed with neighbors | Makes designing the plot a game, not just decoration | Later: adjacency bonuses (bees next to flowers, companion planting) |
| **Lazy timers** | Idle games store a last-updated time and compute progress on read, never a timer per entity ([devlog](https://hashnode.com/posts/first-post-on-creating-my-game/68961e36e57d262366023408)) | Free offline growth that scales | Exactly how the pet's meters already work (`pet-math.ts`). Growth is computed from timestamps |

## Goals and constraints

- **Personal plots first.** Each player has their own, to learn the systems. A collaborative chat plot comes later.
- **Plants are both decoration and economy.** They make the plot look good, and they harvest into produce worth beans or pet food.
- **Days to weeks.** Fast plants take about 2–3 days, slow ones 2–3 weeks. Watering once a week keeps a plant alive and growing; checking in more often is only for harvesting and designing.
- **Everything is an emoji.** Each plant's stages, its produce, and decorations are all single emoji, so a garden can be pasted into chat as text.
- **Quiet in chat.** All the gardening happens in the store page. The chat only sees what people choose to share, at most once a day each.
- **Built like everything else:** lazy timestamps, no scheduled jobs, one Durable Object per chat, and the store charges beans the same way it does now.

## Core loop

1. **Buy seeds** in the store page with beans.
2. **Plant** them in your plot by tapping a seed in the tray, then a tile.
3. **Water** them by tapping with the watering can. A watered plant grows. A dry one pauses.
4. **Watch** them grow through emoji stages over days. Neglected plants wilt (🥀), recover if watered in time, and eventually die (🍂).
5. **Harvest** when ripe. Produce goes into your pantry, and regrowing plants start their next round.
6. **Use the produce:** sell it at the store, feed vegetables to the pet, or keep flowers growing purely as decoration.
7. **Design and share:** arrange plants and decorations, then post the plot to the chat.

## The plant catalog (data model)

One table in code (`src/garden-plants.ts`, pure data, no runtime imports so the sim can load it), like `GEAR_LINES`. **Never rename or reuse an id**, because ids are stored with every planted tile.

```ts
export type PlantKind = "flower" | "vegetable" | "fruit" | "herb" | "tree";
export type Season = "spring" | "summer" | "fall" | "winter";

export interface PlantType {
  id: string;                 // "tulip", "tomato": stored, never renamed
  name: string;               // "Tulip"
  kind: PlantKind;
  stages: string[];           // emoji per stage, e.g. ["🌱", "🌿", "🌷"]: the last is mature
  seedPrice: number;          // beans
  growDays: number;           // watered days from planting to mature
  seasons: Season[] | "all";  // when it grows; out of season it goes dormant
  thirstDays: number;         // how long one watering lasts before it's dry and growth pauses
  harvest: {
    produce: string;          // emoji of what you get: "🍅" (or the flower itself)
    count: [min: number, max: number];
    regrowDays: number | null;  // null: one harvest, then the tile clears. Else: ripe again after this many watered days
    maxHarvests: number | null; // regrowing plants eventually die back
  } | null;                   // null: purely decorative (never harvested)
  produceValue: number;       // beans per produce at the store
  petFood: number;            // food per produce if fed to the pet (0 = the pet won't eat it)
  rarity: "common" | "seasonal" | "rare";
}
```

**Decorations** are a smaller, separate catalog: an id, an emoji, a price, and no growth. Examples: 🪨 rock, 🪵 log, ⛲ fountain, 🟫 path, 🦩 lawn flamingo, 🐝 beehive (bees matter later).

**Produce** is an inventory of counts by produce emoji, per player (the pantry).

## Growth model (lazy, from timestamps)

Each planted tile stores `plantedAt`, `lastWateredAt`, `growth` (watered days so far, banked at each update), `harvests`, and `updatedAt`. Every read brings it up to date, the same way the pet's meters work:

- **Growth:** a plant grows only while it's **moist**, meaning within `thirstDays` of its last watering (7 for most plants), and **in season**. Growth = moist, in-season time since the last update.
- **Thirsty:** after `thirstDays` without water, growth pauses. No penalty yet.
- **Wilted:** `WILT_AFTER_DRY_DAYS` (3) days after that, it wilts (🥀). Watering revives it, but it loses `WILT_SETBACK` (25%) of its growth.
- **Dead:** `DEATH_AFTER_DRY_DAYS` (7) days after it went thirsty, it dies (🍂) and only takes up space until cleared. For a typical plant that's **two weeks without water**: watered on day 0, thirsty from day 7, wilted from day 10, dead on day 14.
- **Ripe:** at `growDays` of growth it's ripe. Produce holds for a while once ripe. Later, overripe produce could tie into fish-spoilage-style decay.
- **Regrowing:** after a harvest, growth resets to `growDays - regrowDays` (so it's ripe again after `regrowDays`), until `maxHarvests`.
- **Watering resets the plant's clock** to a full `thirstDays`, whenever you do it. It never adds growth by itself, so tapping more often can't speed anything up; it only keeps the plant moist.

Defaults, all in one `GARDEN_CONFIG`: `THIRST_DAYS 7` (per-plant overrides, e.g. cactus 21), `WILT_AFTER_DRY_DAYS 3`, `DEATH_AFTER_DRY_DAYS 7`, `WILT_SETBACK 25%`. The sim checks that watering once a week never loses a plant or slows it down, and that a plant survives a skipped week (watered on day 0, then day 13).

## Seasons

- **The real calendar's meteorological seasons:** spring is Mar–May, and so on. The southern hemisphere is flipped, using the chat's location (`/setlocation`, default RDU), so a chat south of the equator gets summer in January.
- **Seasonal plants can only be planted in season.** Out of season they go dormant: growth pauses, no wilting, and they wake up next year. That's gentler than games where they die at the season change.
- **"All" plants** (the base set) grow year-round.
- **The store page shows what's in season**, and a seasonal seed shows a ❄️ when it isn't.

## Plots and the editor

- **Plot sizes** are a store upgrade line like rods: 3×3 free, then 4×4, 6×6, 8×8. Cells are about 40px at 8 across on a 375px phone.
- **Tiles hold** one plant or one decoration, or empty soil (🟫).
- **The editor is tap-based** (drag and drop is unreliable inside Telegram's webview):
  - A tray of your seeds and decorations at the bottom.
  - Modes: 🌱 Plant, 💧 Water, ✋ Move, 🧺 Harvest, 🧹 Clear.
  - It saves as you go, with one undo step.
- **The plot shows each tile's current emoji stage,** plus small badges: 💧 thirsty, ✨ ripe, 💤 dormant.

## Showing water

Emoji can't be recoloured, but the tile *behind* each emoji can, so the plot shows moisture through its soil:

- **Soil colour is the moisture meter.** Just watered: dark, rich brown with a faint sheen. Drying through the week: steadily lighter. Thirsty: pale, cracked tan (a CSS crack pattern). Wilted: greyish. One glance at the plot shows who needs water, with no numbers.
- **A thin water line** along the bottom of each tile drains from full to empty over the plant's `thirstDays`, for anyone who wants the detail.
- **Badges** in a tile's corner: 💧 thirsty (needs water now), ✨ ripe, 💤 dormant (out of season).
- **In water mode** thirsty tiles get a gentle pulse, so they're easy to find, and a small "N plants need water" count shows at the top.
- **Watering animates:** a 💧 drops onto the tile, the soil darkens over about half a second (a CSS transition), there's a little splash ripple, and a light haptic tap. All plain CSS and the page's existing Telegram haptics, no libraries.
- **The shared emoji message** shows only the plants, since soil colour can't travel as text. Neglect still shows there, as 🥀 and 🍂.

## Sharing

- **Share** in the page has the bot post to the chat, at most once a day per person:

  ```
  🌻 Galen's garden
  🟫🌷🌷🌱🟫
  🟫🌻🪨🍅🟫
  🟫🌻⛲🍅🟫
  ```

- It's plain text with one emoji per tile, and wilted or dead tiles show as 🥀 / 🍂, so neglect is visible too. It goes into the thread of the latest store card.
- **Later:** the garden explorer in the page (browse everyone's plots, and maybe water a friend's), alongside the collaborative plot.

## Economy (to tune with the sim)

- **The chat earns about 🫘20 a day from fishing.** Gardening should be a slower second income, not a replacement.
- **Seeds:** 🫘2–5 for fast base plants, 🫘8–15 for seasonal and slow ones.
- **Return on a seed:** about 1.5–3× its price over its full life, more for regrowing plants that are cared for, less for neglect.
- **Selling produce:** at fixed prices, `produceValue`. Tying them to the swinging market price could come later.
- **Feeding the pet:** a vegetable feeds it (`petFood`), which gives the pet a second food source besides fish.
- **Plot upgrades:** priced like rods (🫘40 / 🫘350 / 🫘1,500 range), to be tuned.

## The first catalog

**Base plants (year-round):**

| Plant | Stages | Grow | Harvest | Notes |
|---|---|---|---|---|
| Carrot | 🌱🌿🥕 | 3 d | 🥕 ×1–2, once | Fast starter; pet food |
| Potato | 🌱🌿🥔 | 5 d | 🥔 ×2–3, once | Pet food |
| Lettuce | 🌱🥬 | 3 d | 🥬 ×1, once | Cheapest |
| Onion | 🌱🌿🧅 | 6 d | 🧅 ×1–2, once | |
| Garlic | 🌱🌿🧄 | 8 d | 🧄 ×2–4, once | |
| Herbs | 🌱🌿 | 4 d | 🌿 ×1, regrows every 3 d | Small steady income |
| Tulip | 🌱🌿🌷 | 5 d | 🌷 ×1, once (or keep as decoration) | Flower |
| Daisy | 🌱🌿🌼 | 4 d | none (decorative) | Cheap decoration |
| Rose | 🌱🌿🌹 | 10 d | 🌹 ×1, regrows every 5 d | Perennial flower |
| Cactus | 🌱🌵 | 14 d | none | Thirsty only every 21 days: low-maintenance decoration |
| Tree | 🌱🌿🌳 | 21 d | none | Slow, big, decorative |

**Seasonal plants:**

| Season | Plants |
|---|---|
| Spring | 🍓 Strawberry (regrows), 🌸 Cherry blossom (decorative tree) |
| Summer | 🍅 Tomato (regrows), 🌽 Corn, 🍉 Watermelon (rare, slow, valuable), 🌻 Sunflower |
| Fall | 🎃 Pumpkin (slow, valuable), 🍎 Apple tree (weeks to mature, then regrows) |
| Winter | 🌲 Evergreen (decorative), plus a holiday plant in December |

🍆 and 🍑 stay out, the same as the pet's food list.

## Architecture (when we build)

- **A new `Garden` Durable Object per chat:**
  - Plots (size, tiles) and planted tiles (type, timestamps, growth) per player.
  - The pantry (produce counts).
  - Owned seeds and decorations.
  - The last-shared time.
- **Pure logic in `src/garden-math.ts`:** growth, wilting, harvest rolls, and seasons. No runtime imports, so the sim can test it.
- **Money stays in the Store DO,** with the same take-then-pay-then-refund pattern used for fish and bottles:
  - Buying seeds and decorations: charge, then add to the garden, refund on failure.
  - Selling produce: take from the pantry, then pay.
- **The API:** `/app/api/garden` (state), plus plant, water, move, harvest, clear, buy, sell, and share actions. Same session checks as the rest of the page.
- **The page:** a new 🌱 Garden view (tab or section) with the plot editor, tray, and pantry.
- **A new feature switch: `garden`.**
- **The sim:** the neglect thresholds above, seed return ranges, and catalog sanity (stage counts, ids unique, prices positive).

## Phases

1. **v1 (this branch):**
   - Personal plots (3×3 free, plus the size upgrade line).
   - The base and seasonal catalog.
   - Buy seeds, plant, water, grow, wilt, harvest, sell produce.
   - Vegetables as pet food.
   - Sharing as an emoji message.
2. **v2:**
   - Decorations shop.
   - Adjacency bonuses (🐝 next to flowers grows them faster).
   - Rain days (a seeded "rain" waters every plot, like the tide).
   - Digging up 🪱 worms for fishing.
   - Overripe decay.
3. **v3:**
   - The collaborative chat plot.
   - The garden explorer.
   - Watering a friend's plants.

## Open decisions

1. **Plot size ladder and prices:** 3×3 free → 4×4 → 6×6 → 8×8?
2. **Harvest choice:** should every flower be harvestable, with keeping it as decoration as a choice? Or are some flowers (daisy) always decorative?
3. **Selling produce:** fixed prices, or swinging daily like fish?
4. **Pet food:** vegetables only, or fruit too? Should a carrot be worth less than a fish?
5. **Where it lives in the page:** a Garden tab next to the store, or its own entry from the card (a 🌱 Garden button)?
