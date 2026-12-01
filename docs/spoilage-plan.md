# Spoilage, coolers, pet status, poison, and medicine: plan

Status: design. It ships in the **same prod release as crime** (`docs/poaching-plan.md`, branch `crime`), so this plan assumes everything crime built and only adds to it. It replaces the earlier standalone spoilage brief: the spoilage rules and the cooler line carry over, now tied into crime, the pets and the store.

## The idea

Fish go off, so holding them has a cost. That bites everywhere crime made holding interesting:
- **Waiting out the warden:** sitting on Stash fish until the trail is lost means they spoil while you wait.
- **Waiting for the market:** holding legal fish for a better price has the same cost.

🧊 Coolers buy time.

Pets keep their two meters (🍖 food and 😊 mood) and gain a **status** that changes how fast those meters drain:
- **Sick:** a rotten fish makes the pet sick.
- **Poisoned:** from the Black Market you can buy ☠️ **rat poison** and lace a fish with it, which is a crime.
- **Medicine:** from the General Store anyone can buy 💊 medicine to cure either status.

The pet card shows both statuses as the same "🤢 Sick", and nothing is posted. A poisoned pet becomes a quiet race: someone has to notice the card, keep feeding it, and pay for medicine before it starves.

## Decisions

### Where an action shows up (decided 11-30)

An action shows up on the card of the place it was taken.
- **Public actions taken in the store page go on the `/store` card's activity line.** Sales and purchases already do. Added: feeding a pet from the page (a bucket or Stash fish, both shown the same: "🍽️ Galen fed Bluey"), museum donations from the page ("🏛️ Sam donated a 32.1 lb pike"), and giving medicine from the page.
- **Actions taken on the pet card** (Feed, Pet, Play, Give medicine) go on the pet card's action line, as now. A feed from the store page goes on the `/store` card's line instead and leaves the pet card's action line alone. It's still a feed: it fills the pet, counts toward cooldowns, and updates who fed the pet last (a fact the starving eulogy uses). Facts about the pet are recorded wherever the action happened; only the *display line* depends on the place. A poisoned pet's eulogy names no feeder.
- **Black Market actions appear on no card:** fencing, buying poison or a mustache, lacing a fish.
- **For poison:** the poisoner's Stash feed shows on the store card as an ordinary feed. That is an intended clue for the tip line. The pet card only turns "🤢 Sick" when the poison takes hold.
- **Engineering:** one store activity log in the Store DO that every public store-page action writes to, and the card reads from it.

### Spoilage and coolers

The rules from the old plan, unchanged unless noted:

| Rule | Value |
|---|---|
| Start | Spoilage starts when it's deployed; there is no configured date. Each chat's clock starts when the new code first runs there: the Store DO records `spoilage_since` once, in its migration. A fish's age counts from the later of its catch and `spoilage_since`, so fish already held at deploy start fresh |
| Freshness | By spoil age: under 2 days **fresh** (full value). 2 to 6 days **ripe**, where value falls linearly from 100% to 25%. 6 days and up **rotten** |
| Cooler line | 🪣 Bucket (free, spoils at 1×), 🧊 Cooler (½×), ❄️ Ice chest (¼×), 🥶 Deep freezer (never). Bought one tier at a time. Prices are guesses to retune against the 🫘250 license: 🫘50 / 🫘200 / 🫘600 |
| Spoil age | Time held, weighted by the cooler tier at each moment, from purchase on. A new cooler slows aging from then on; it never refreshes a fish that's already aging |
| Selling | Price × freshness value. A rotten fish sells for 🫘1 |
| Feeding | Food from a fish × freshness value: a ripe fish fills the pet less. A rotten fish gives no food and makes the pet 🤢 Sick |
| Shown | Store page bucket and Stash rows get 🟢 fresh, 🟡 ripe or 🤢 rotten. No numbers or rates. |

**How it ties into crime:**
- **The Stash spoils too,** with the same cooler, so holding stolen or poached fish until the warden loses the trail costs freshness. That's the point: it pushes back against "wait to fence", which the sim found was the safest poaching play.
- **The fence pays** its heat and demand price × freshness. A rotten fish fetches 🫘1 at the fence too.
- **Fish on the dock** (not yet packed) spoil like any other.
- **The museum turns down rotten fish:** "The curator holds their nose." Ripe ones are fine.
- **A bust** seizes the Stash whatever its freshness, and stolen fish go back to their owner as they are.

### Pet status

**No new meter.** Pets keep 🍖 food and 😊 mood, which drain over time (food empties in about 72 hours, mood in about 96). They still die the existing ways: 24 hours at 0 food (starved), 48 hours at 0 mood (ran away), or the car crash.

Each pet now has one **status**, which changes how fast the meters drain and how long it survives at 0 food:

| Status | How it starts | Food drains | Mood drains | Meals fill | Starves after, at 0 food | Ends |
|---|---|---|---|---|---|---|
| 😊 Healthy | the default | 1× | 1× | full | 24 hours | n/a |
| 🤢 Sick | fed a rotten fish | 2× | 1.5× | full | 24 hours | after 12 hours, or medicine |
| ☠️ Poisoned | fed a laced fish; it takes hold 1 to 4 hours later (random) | 4× | 2× | half | 4 hours | only medicine (or death) |

From full food with nobody feeding it, a healthy pet lasts about 96 hours, and a poisoned one about 22. Feeding a poisoned pet buys time, at half value against a 4× drain, but only medicine fixes it.

**The rules:**
- **Worst wins.** If a pet is already poisoned, a rotten fish doesn't downgrade it to sick. If it's sick, poison takes over.
- **Death causes:** dying while poisoned is cause `poisoned`, and dying while sick is cause `sick`. Starving and running away stay as they are. All of these go through the existing death checks, whose rates now read the status: no new way to die.
- **Eulogies name nobody.** Poisoned: "☠️ Bluey died. The vet found rat poison." Sick: "Bluey died sick. Something it ate didn't agree with it."
- **On the card:** "🤢 Sick" for **both** sick and poisoned, so the chat can't tell bad fish from rat poison.
- **No posts:** nothing is posted when a pet gets sick or poisoned, and there's no countdown (the owner removed the "hours left" warning because it made saving the pet too easy).
- **Computed lazily, like the meters:** the status is stored with its start, its end and, for poison, the time it takes hold. Each settle works out the drain for the time spent in each status, so changing a rate in `PET_CONFIG` applies to the elapsed time.

### 💊 Medicine

- **Where:** a General Store item, 🫘50, single use.
- **What it does:** cures a 🤢 Sick or ☠️ Poisoned pet, back to 😊 Healthy. It doesn't refill the meters.
- **Who:** anyone can give it to any sick pet, with a "💊 Give medicine" button on the pet card (shown only while that pet is sick) or from the store page.
- **Public post:** "💊 Sam gave Bluey medicine." Saving the pet is a legal act, and the chat should see who did it. It doesn't say what the pet had.
- **On a healthy pet:** refused, so nobody wastes it.

### ☠️ Rat poison (a crime)

- **Buying it:** a Black Market good next to the 🥸 mustache, 🫘20, one dose per purchase. One dose bought per person per week.
- **Lacing:** in the 🌙 Stash, *Lace it* on one of your fish. A laced fish shows ☠️ only to you. It can only be fed: it can't be fenced, sold or donated.
- **Feeding it:** through the Stash's existing Feed chips. A page feed posts nothing, so the chat never sees the feed. A pet younger than 24 hours can't be poisoned.
- **A new offense, `poisoning`,** in `OFFENSES`, in a third category: **against the chat**. It's not a crime against nature and has no single victim, so:
  - It's never free.
  - There's no victim tip, no restitution and no fence hold.
  - Heat is high (a guessed 6): one poisoning makes you "wanted".
- **Tips:** a tip on the poisoner is correct while they're hot from it, the same as other crimes.
- **The penalty on a bust:** the normal fine and suspension, plus **no feeding pets for 7 days**, as a field on the offense's penalty. Their laced fish and unused poison are seized.
- **The crime blotter** gains "☠️ pets poisoned".

### Awards

| Trophy | Group | Earned by |
|---|---|---|
| 💊 Nurse | pet (legal) | Cure a sick pet |
| 🚑 Paramedic | pet (legal) | Cure a poisoned pet. You only learn the sickness was poison when you earn it, but the trophy isn't secret |
| 🤢 Food Critic | pet (legal, secret) | Feed a pet a rotten fish |
| ☠️ Cold Blooded | lawless | A pet you poisoned died |
| 🩺 Pulled Through | lawless | A pet you poisoned survived |

Lawless trophies are private and pinnable, as crime already does.

## Engineering approach

Same rules as crime: pure modules first, registries over special cases, one path per action.

- **New pure `src/spoilage.ts`:** `spoilAgeDays` and `freshnessOf`, as in the old plan, with no runtime imports.
- **Pet status in `src/pet-math.ts`:** a `PET_STATUSES` registry (drain multipliers, meal multiplier, starve window, duration), and settling that splits elapsed time at status changes. Settling stays lazy, and the knobs live in `PET_CONFIG`.
- **Items:** medicine and rat poison join the item registry in `src/gear.ts` (like `MUSTACHE_ITEM`), each saying which place sells it, so the store and the Black Market render goods from one list.
- **Coolers** are a `GEAR_LINES` entry like rods, boats and licenses.
- **Offense categories:** `OFFENSES` gains the `against: "chat"` category, with its rules in `CATEGORY_RULES`. Poisoning's feed ban is a field on its penalty, read by the Pet side, never `if (offense === "poisoning")`.
- **Freshness is applied once,** in the Store DO's sell path, for both venues (store and fence), the same way debt used to be.
- **Feeding:** `feedPetFish` passes the fish's freshness and whether it's laced, and the Pet DO's `interact` decides: food poisoning, poison onset, or a normal feed. The pet card, the store page and the Stash all feed through it.
- **One place to post:** the medicine post and the new eulogies go through the pet's existing posting helpers. There are no onset posts. Poison takes hold lazily at its stored time, worked out by the settle like everything else.

## Build slices

1. **Pure modules and tests:** `spoilage.ts`, the pet status registry and status-aware settling in `pet-math.ts`, the cooler line and both items in `gear.ts`, the `poisoning` offense and the chat category, the new lines, `test-poaching` / `test-museum` / a pet test, and sim updates (does spoilage tame "wait to fence"?).
2. **Spoilage and coolers:** caught-at times on the bucket, Stash and dock fish, freshness in the store and fence prices, buying a cooler, each chat's `spoilage_since`, and the page marks.
3. **Pet status and medicine:** a Pet DO migration (status, its start, end and take-hold times), feeding ripe and rotten fish, status-aware drain and starve windows, the new death causes and eulogies, "🤢 Sick" on the card, medicine on the pet card and the page, and the medicine post.
4. **Rat poison and the poisoning crime:** the Black Market good, *Lace it*, the laced flag on a catch, feeding a laced fish, the offense, tips, the feed ban, and the blotter count.
5. **Awards, docs and the release:** the five trophies, the README, release notes for crime and spoilage together, and the prod checklist below.

## Combined prod release checklist

- Deploy `crime` + spoilage together. The `crime` switch is on by default, and spoilage begins at deploy, per chat, when the Store DO's migration first runs there.
- Re-register the prod webhook with the README's `allowed_updates` list, which includes `message_reaction`, and make the bot a group admin.
- Re-run `setMyCommands`: `/museum` is gone. Add `/setfishingthread` to the owner's notes, not the public menu.
- Announce spoilage and coolers in the release notes, the same day: fish start spoiling now, and coolers are in the store.
- Delete `WARDEN_DEBUG` from the dev vars, or leave it dev-only (it's never in prod vars).

## Open questions

- Cooler prices, after a sim run.
- Whether about 22 hours (poisoned, unfed) is the right length of race, once it has been played.
