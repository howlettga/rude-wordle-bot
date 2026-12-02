# Fishing licenses and poaching: design plan

Status: design. The first sim pass on real data is in **Sim findings**, and it proposes changes to some decisions below. The numbers are still guesses until those are agreed and retuned.

Added 11-28, after two rounds of feedback. What was agreed is in **Settled on 11-28**. The rest is proposed:
- **Lying low.** The warden is in the chat: after you poach, being active in the chat is what gets you caught. It replaces the scheduled tip-off checks, and a slower patrol stays as a backstop.
- **Nobody knows for sure.** Licenses are private, and poached casts look like any other.
- **The black market:** the fence and goods. It unlocks with your first crime.
- **The tip line:** anonymous reports in the General Store, for a reward.
- **Rat poison** for the pets.
- **Fun gameplay** and **lawless awards**.

## The idea

You can fish more than once a day. Each cast after the first goes deeper and lands bigger fish. A license sets how many of those casts are legal. Any cast past that is poaching: you confirm it on purpose, it builds heat, and a warden may bust you later at a random time. A bust can cost you even if you've already sold the fish.

You still need to rest between days. One big outing every few days beats fishing every day.

## Decisions so far

| Topic | Decision |
|---|---|
| Unit of fishing | An **outing**: all of one angler's casts on one fishing day |
| Rest | The wait factor counts days since your last **outing**. Soften the daily penalty: `WAIT_FACTOR` 0.5 / 0.7 / 0.88 / 1.0 → about 0.6 / 0.75 / 0.9 / 1.0 |
| Depth ramp | Cast k of an outing has quality `rest × tide × depth[k]`. Only the first cast uses the lake factor. Starting guess for depth[2..6]: 1.0, 1.2, 1.45, 1.75, 2.1 (capped after that) |
| Lake | Only the first cast of an outing counts toward `lake_days` or feels the lake. Extra casts, legal or not, never touch the shared lake |
| Big outings need more rest | Each cast past the 2nd pushes your rest back half a day: `effective rest = days since last outing − 0.5 × max(0, casts last outing − 2)`. This needs one new column (`anglers.last_outing_casts`). The spot-rest label and the tide chart's ★ have to use the same formula |
| Reward of poaching | Heavier fish only, from the depth ramp. No extra rare-fish odds for now |
| Licenses | Permanent store gear, bought one tier at a time like rods and boats. Everyone starts with 1 legal cast a day. A cheap first license (about 3–4 days of beans) gives 2, and higher tiers give 3 and 4. Priced on the same curve as rods and boats |
| Poaching v1 | Over the limit only. Protected species (keep or release) and out-of-season fish come later |
| Consent | Poaching is always deliberate. ~~Past your legal casts, `/fish` asks for confirmation~~ **Proposed:** no prompt. A cast past your license is poached, and a poached cast looks like any other in chat. Your first one ever is free and unlocks the black market, so from then on you know what you're doing (see Nobody knows for sure) |
| Busts | Announced publicly, always |
| Wanted level | Heat that builds up and decays. ~~Shown as a tier next to the angler on the `/fishing` leaderboard~~ **Proposed:** shown only through the 🦹 Most Wanted title (see Lawless awards) |
| Penalties | Take the poached fish still in the bucket, a fine, and a license suspension. Each one gets worse with prior busts |
| No negative totals | A fine never takes a balance below 0. If the fine is more than the balance, the rest becomes extra suspension days |
| Bust choice | **Pay**, **Bribe** or **Run**. If nobody taps in time, it's Pay. Run has the lowest odds. A successful run means no penalty, but your heat stays high |
| Snitching | An anonymous paid report on someone. **Proposed:** the tip line in the General Store, with a bounty (see The tip line) |

## Sim findings (export of 2026-11-28)

These come from `scripts/sim-poaching.mjs`, which reads the export from `scripts/data/fishing-export/` (gitignored, user ids anonymized). The rows below that change a decision above are **proposed**, not agreed yet.

**What the real chat looks like** (11 fishing days, 11-18 to 11-28):
- 18 active anglers and 8.1 casts a day. `sim-fishing.mjs` still assumes about 3 casts a day, so the real lake is about 3 times as crowded.
- 58% of catches came one day after the angler's last cast, and the median cast quality is 0.63. Most people fish daily.
- 18% of casts are junk or a bottle, which isn't stored as a catch.
- People sell the moment they catch: since the store opened, the median time from catch to sale is 0 minutes. Of all catches, 47% went to the pet.
- Wallets are tiny: a median of 6 beans and a max of 30. People spend right away.
- The day boundary moved twice: midnight ET until 11-26, then 5am, then sunrise from 11-27 evening. Under midnight, people raced to cast at about 12:15am. Under sunrise, first casts land around 7:45am. There's almost no activity from 1am to 6am ET.
- The 11-28 price change (5x base) means the ledger mixes two economies. The sim prices fish with the current store math instead.

**What the sim showed:**
1. **Beans grow with the number of fish.** Every fish pays a dock fee, so even a tiny one is worth about 12 beans. Under the outing model above, a license is a straight income multiplier: license 2 fished daily earns 55 beans a day against 27 today, so the whole economy doubles. Rest debt can't stop it, because daily casters are already at the lowest rest tier.
2. **Proposed: replace "days since last outing" with spot stamina.**
   - Your spot gains 1 stamina a day, up to 8.
   - Every legal cast spends 2. A cast's rest factor comes from the stamina it's cast at.
   - A cast with under 1 stamina left is exhausted: factor 0.3 and 95% junk.

   One cast a day comes out exactly like today. You get about 3.5 good casts a week however you bunch them, so a license can't multiply income. Every legal strategy lands at 25–32 beans a day, and waiting still gets the trophies: 110 lb for the best fish of a year at one cast every 3 days, against 77 lb daily. This replaces the rest-debt row.
3. **Under stamina, poaching only pays if poached water is fresh.** Otherwise casts 5 and 6 of a big outing are exhausted.
   - **Proposed:** poached casts are in protected water nobody fishes. They're cast fully rested, don't spend stamina, and still follow the depth ramp. The warden is then the only limit on them.
   - A license's job becomes how deep you can go before it counts as poaching.
4. **Fines capped at the wallet do almost nothing,** because wallets hover around 6 beans.
   - **Proposed:** whatever the wallet can't cover is taken from your next sales ("the warden takes it as you sell") until it's paid.
   - This never takes a balance below 0, and it replaces "the rest becomes extra suspension days."
   - A fine of 1× the poached beans since your last bust means a bust takes back everything poaching earned since the one before.

**With those changes** (sim defaults: `BUST_K` 0.0015, the heat and warden numbers below otherwise):

| Strategy, for a year | beans/day | 10%–90% | best fish | busts/yr |
|---|---|---|---|---|
| Today: 1 cast every day | 27.5 | 24–31 | 77 lb | 0 |
| License 4, every day (best legal) | 31.7 | 28–35 | 77 lb | 0 |
| License 2, poach to 6 every 4 days, laying low after | 35.5 | 25–49 | 208 lb | 4.9 |
| License 4, poach to 6 every 3 days, laying low after | 47.7 | 28–69 | 216 lb | 1.4 |
| License 2, poach to 6 every 4 days, never laying low | 27.8 | 19–38 | 245 lb | 15.7 |
| License 2, poach to 6 every day | 30.2 | 25–36 | 348 lb | 90 (suspended all year) |

Careful poaching is the high-risk, high-reward play, and reckless poaching loses to it. The catch: poached fish set records far beyond legal ones (a 348 lb best). Leaning: poached fish get an asterisk on the leaderboard, or don't count toward records.

## Heat and the warden

Busts must feel random and come late. They should never fire at a fixed time like "5pm every day."

**Heat.** Each poached cast adds heat. The amount grows with the cast's depth and with how busy the lake was that day (more witnesses):

| Lake that day | fresh | calm | busy | crowded | fished out |
|---|---|---|---|---|---|
| Heat multiplier | 0.6 | 0.8 | 1.0 | 1.3 | 1.6 |

Heat decays each day you don't poach (half-life of about 2 days, to be tuned). Wanted-level tiers are bands of heat, for example: Clean, Person of interest, Wanted, Most wanted.

Heat sets **how likely** you are to get caught. Lying low sets **when** that chance gets rolled.

### Lying low: the warden is in the chat (proposed)

The bot already sees every message in the chat. The stock market's `trackActivity` records each one, and Telegram privacy mode is off. So the warden doesn't need a schedule. Poach, and then **being seen in the chat is what gets you caught.**

**Hot.** A poached cast makes you *hot* for the next **8 awake hours** (for now; it will need tuning). They're counted in the stock market's awake window, 10am to 10pm ET (see `awakeHoursBetween`). A second poached cast restarts the clock.
- Nobody is told how long it lasts. The only signs are vague:
  - The store page shows "🚨 The game warden is looking for you." in place of the sunrise line.
  - Tapping Sell on a poached catch gives the same line as a pop-up.
- When the window ends without a bust, the page says once: "🌅 The warden lost your trail."
- Why not "until sunrise": the fishing day turns over at sunrise, so a cast at 6:50am would only need 10 minutes of silence. Counting awake hours also means a 10pm poach can't be slept off.

**Everything you do in the chat is a roll.** While you're hot, each message you send rolls `1 − exp(−K_MSG × heat × trigger)`. So does each reaction you add. Starting guesses:
- About 3% a message as a Person of interest, 7% as Wanted, and 15% as Most wanted.
- Ten ordinary messages as Wanted is about a 50% chance of being caught. Silence is 0%.
- A burst only rolls once: after a roll, your messages in the next 3 minutes don't roll again. That way a fast typist isn't punished for splitting one thought into five messages.
- Nothing rolls in the first 5 minutes after the cast.

| Trigger | × | Why |
|---|---|---|
| An ordinary message (text, sticker, photo, a Wordle paste) | 1 | You were seen around |
| A reaction | 0.5 | Less likely, but still seen. The stock market already receives `message_reaction` |
| **Loose lips**: the message mentions fishing (fish, caught, lb, lake, warden, poach, any species name, 🎣🐟🦈) | 3 | Bragging |
| **At the lake**: a fishing command (`/fish`, `/store`, `/tide`, …) | 2 | Seen at the dock |
| **Fencing while hot**: each poached fish sold at the black market (see The black market) | 2 | Selling too soon is the riskiest thing a poacher can do |
| During a **sweep** (see Fun gameplay) | 2 | The warden is right there |
| A tip about you is active (see The tip line) | 2 | The warden has a lead |
| **On the run** (see Fun gameplay) | 4 | Every eye is on you |

**The arrest is a reply to what gave you away,** in that message's thread:
- A message: "🚔 Speaking of fish, Dan. The game warden would like a word."
- A reaction: the warden replies to the message you reacted to, "Nice 😂, Dan. The warden saw that."
- The lines rotate, with one set per trigger, like `fishing-lines.ts`. Loose lips quotes the giveaway back.
- The Pay, Bribe and Run buttons are on the arrest message (see A bust).
- A black-market sale or a tip isn't a chat message, so those arrests are a fresh post in the main thread instead.

**What the warden sees.** The warden only looks at messages from someone who is hot. The loose-lips keyword check runs on the text in memory, and nothing about the message is stored except the roll's outcome. That keeps it in line with the TODO's privacy overhaul.

**Patrol, as the backstop.**
- While your heat is Wanted or higher, one patrol stays scheduled for you. The gap is exponential-random, with a mean of about 2 days at Wanted and 12 hours at Most wanted. It only fires inside the awake window.
- A patrol is a fresh post: "The game warden knocked on Dan's door."
- This is how a week of poaching catches up with someone who never speaks. Lying low protects a single day, and only heat decay protects a habit.
- The scheduled tip-off checks are dropped: the chat and the tip line replace them.

Each roll uses your heat **at that moment**. Poaching again while hot raises the odds on everything after it. A bust ends the hot window, cancels the patrol, and resets heat to a low level. A successful Run keeps your heat as it is (see "On the run").

**Wiring.**
- **Message hook.** A bot-level middleware like `registerMentionForwarding` sees every message, commands included, and always calls `next()`. It has to be registered ahead of the conversations, or a Wordle paste caught by a `waitFor` would slip past the warden. Reactions go through the same check from a `message_reaction` handler.
- **Fishing DO call.** For each message the middleware calls `wardenHears(userId, { messageId, threadId, trigger })`. It returns at once when that person isn't hot. At this chat's volume, a few hundred messages a day, one more DO call per message is fine.
- **Patrols and window ends.** A Durable Object alarm on the Fishing DO handles patrols and the end of each hot window, which is what the "lost your trail" line and the awards need. It uses a `warden(user_id, hot_until, heat, heat_at, patrol_at, last_roll_at, on_the_run_until)` table, with the alarm set to the earliest due time. It's not the hourly cron: busts at the top of the hour would be easy to spot.
- **Quiet hours.** Settled: chat busts happen when the person is active, and patrols only fire in the awake window, so there are no 3am raids.

## A bust

- Posted publicly in the chat, as a reply to what gave you away (or a fresh post for a patrol, a black-market sale or a tip). Only the busted angler can tap Pay, Bribe or Run, and they have a window (about 1 hour) before it defaults to Pay.
- **Pay:**
  - Takes every poached fish still in the bucket.
  - Fines a multiple of what that angler's poached fish sold for since their last bust, capped at their balance.
  - Suspends the license for N days, with N growing with prior busts. While suspended, the angler gets 1 legal cast a day.
- **Bribe:** costs more beans up front. It may work (no penalty, heat stays) or fail (Pay, plus losing the bribe).
- **Run:** the lowest odds. Success means no penalty, but heat stays high and you're on the run. Failure means the normal Pay outcome.
- Prior busts decay more slowly than heat, so a repeat offender stays known for a while.

Every catch needs a `poached` flag, so the bust knows what to take, and the fine can be worked out from ledger sales of poached catch ids.

## Nobody knows for sure (proposed)

The chat can't see who poached. All it can do is guess, and report its guess to the tip line for a reward.
- **Licenses are private.** Nobody else sees your tier: not the leaderboard, not `/fish`, not the store page.
- **Every cast looks the same.** A poached cast posts in the chat exactly like a legal one. In chat there's no prompt, no button and no mark.
- **Fishing past your limit is the crime.** There's no prompt and no switch: once your legal casts are used, another `/fish` just casts, and that cast is poached.
  - `/fish` never refuses, so it never gives away when you've run out of legal casts.
  - With the `crime` feature off, licenses still work as legal gear, and `/fish` past your limit refuses as it does today.
- **The first one's free.** Your first poached cast ever adds no heat and opens no hot window. It unlocks the black market, and you hear about it privately with the "I know a guy" line (see The black market).
  - So nobody gets busted for not knowing the rules.
  - From the second time on, you know what you're doing, and that's the consent.
- **What others can see:** Dan cast 4 times today, the fish got heavier, and Dan has gone very quiet. Does Dan have a license 4? That guess is the game.

### Hinting that you can cast again

Mostly, the store says it without saying it. The hints stay subtle.
- **Licenses** on the shelf ("📜 Fishing license: 2 casts a day") tell people more casts exist.
- **The tip line** ("📞 Call the warden") tells them poaching exists.
- **The license row** shows how much of today's license you've used, and nothing more: "1 of 1 used today."

**An occasional nudge, only to people who haven't poached yet:** "🎣 The fish are still biting."
- It goes on a day's first cast reply, now and then: about 1 in 5, and at most once a week per person. The lines rotate, like "🌊 The lake's still open."
- It never shows to anyone who has unlocked the black market. They already know.
- It's a true line for everyone, since anyone can cast again legally or not. Seeing it only tells the chat that this person hasn't poached yet. That's old news, not a sign of who's hot now.

## The black market (proposed)

A new place in the store page: 🕶️ **Black Market**. It's a `PLACES` entry with place code `_b`, alongside the General Store and the Museum.

**Hidden until you go looking.** Nobody sees its pill at first.
- **The unlock is your first crime:** the first poached cast (the free one, see Nobody knows for sure). From then on the Black Market pill is yours, for good.
- **"I know a guy."** You hear about the black market privately, at the first moment you'd look.
  - People sell the second they catch, so it's the pop-up when you tap Sell on that first poached fish: "🕶️ The shopkeeper squints at your fish. \"Didn't catch this one legal, did you? I can't take it. But I know a guy.\""
  - The store page says it too, once, at the top of the General Store: "🕶️ The shopkeeper leans in: \"That last one was past your license. Warden didn't see. This time. I know a guy.\""
  - The lines rotate, and the pill appears with them.
- **Any offense unlocks it.** Every offense in the registry unlocks it the same way, so a later crime needs nothing extra.
- **Legal players** never see it, and the tip line stays in the General Store for everyone.

It has two parts.

**The fence.** The only place poached fish can be sold.
- **Poached fish live only in the black market.** They're in its own 🌙 **Stash**, never in the General Store's bucket.
  - The General Store only ever shows and sells legal fish. Its bucket and quotes need no marks or exceptions, and someone glancing at your screen sees nothing.
  - The black market opens with your first poached fish, so there's never a poached fish without a place to put it.
- **Everywhere outside the black market leaves them alone:**
  - The `/store` card's random Sell a fish only picks legal fish.
  - Pet feeding from the pet card takes legal fish only.
  - Museum donations only take legal fish (the donation flow is for the General Store's bucket; see the 11-30 note on records).
- **The Sell button on a poached cast's `/fish` reply** is still there, because every cast reply has to look the same. Tapping it gives a private pop-up pointing to the fence:
  - The first time: the "I know a guy" line.
  - After that: "The shopkeeper won't take this one. Try your guy."
  - While you're hot, it adds: "Word is the game warden is looking for you."
- **The Stash** lists each poached fish with the fence's quote. Each one has **Fence it** and **🍽️ Feed it to a pet** (destroy the evidence), and the latter uses the same feed path as the pet card, by fish id.
- **The fence pays more than the store.** That's the pull. Its price is the General Store's price for the fish × **heat** × **demand**, between about 0.8× and 1.6×. The sim has to be rerun with it.
  - **Heat (hot money):** the hotter you are, the more the fence pays to move the fish fast. It's about 1.5× at Most wanted, sliding to 1.1× once you're cold. It pays most exactly when selling is riskiest, since every sale while hot also rolls the warden at ×2 (and heat raises that roll too).
    - Selling now is more beans and more risk. Waiting is safe and cheaper, and the fish spoil.
    - The realistic version, where hot goods pay less, makes waiting better on every count, so there would be no decision.
  - **Demand:** each poached fish fenced in the chat today knocks about 10% off the fence's price for everyone, down to a floor, and it recovers at sunrise.
    - Anyone with the black market sees the price, so a drop is a tell: "the fence is paying less today. Somebody's been selling." That feeds the tip line.
    - It also races poachers against each other: the first to sell gets the best price, which pushes them to sell early, while they're hot.
  - **Optional, a fence mood:** its own daily index, built from the store's `fishPriceIndex` with a different seed. Some days the General Store beats it, and the fence is lowballing.
  - **No numbers on the page.** The quote shows just the price per fish, with a vague line when heat is pushing it up: "The fence is eager to move these." Your heat level is never shown, but an eager fence is a hint you're still hot.
- **Selling too soon is the gamble.** People sell within a minute of catching today, so the instinct will be to fence right away. That's the worst time.
  - Every other choice costs something: hold the fish and a bust takes them, or wait and they start to spoil.
  - With the spoilage branch, fish are fresh for 2 days, then lose value. Lying low for 8 awake hours fits inside that, and a 🧊 cooler becomes a poacher's tool.
- **Destroy the evidence.** Feeding a poached fish to a pet is always safe and leaves nothing for a bust to take. You just don't get paid.

**Goods.** Buying here never rolls the warden. Prices are guesses:

| Item | Price | Does |
|---|---|---|
| ☠️ Rat poison | 🫘30 | Lace a fish for a pet (see Rat poison). One dose |
| 🥸 Fake mustache | 🫘15 | Your next 5 messages while hot don't roll |

A lawyer (half off your next Pay) is an idea for later, not v1.

**The ledger.** Black-market sales and purchases go in the Store DO's ledger with their own reason. Fenced beans don't count toward the legal store trophies (Bean Counter, Big Score). They count toward the lawless ones.

## The tip line (proposed)

It's in the **General Store**, under Message in a bottle, and always shown while the `crime` feature is on. A tip is made on the page, not in the chat, so it's anonymous.

- **📞 Call the warden:** a tip is free, and you get one a day.
  - Only people on the current `/fishing` leaderboard can tip, and only they can be tipped.
  - The list comes from the Fishing DO's `leaderboardRows()`, so it follows the same window and the same `/resetfishing`. It shows nobody's license.
- **The answer** is always the same, right or wrong: "The warden will look into it." Nothing is posted, and nobody is told. The fixed answer means a tip can't be used to check whether someone is hot.
- **A correct tip** is one on someone who's hot right now (or who poisoned a pet, see Rat poison):
  - The warden makes one roll right away at the person's heat ×2.
  - Every roll for the rest of their window is ×2.
  - An arrest from the immediate roll is a fresh post: "Acting on an anonymous tip, the game warden picked up Dan."
- **The bounty:** if they're busted while your tip is active, you get 25% of the fine, shown privately on your page: "📞 Your tip paid off: 🫘14."
  - Several tipsters on the same person split the bounty.
  - The ×2s don't stack past ×4.
- **A wrong tip is a false report:** a 🫘10 fine, collected like any warden fine (see Penalties and the Sim findings' "taken from your next sales").
  - It's charged when the tip **expires**, 8 awake hours later, not when you tip: "📞 The warden found nothing. Filing a false report: 🫘10."
  - Charging it right away would tell you on the spot that the person was clean. A day later the information is stale.
  - A correct tip that didn't lead to an arrest just expires, with no fine and no bounty.

This replaces the "Snitching: comes with the black market" row. The tip line is the legal side, which is funnier.

## Rat poison (proposed)

Bought at the black market. It builds on the spoilage plan (`docs/spoilage-plan.md` on the `spoilage` branch), where a rotten fish makes the pet sick: a new `sick` pet outcome of food −15, mood −5, and a public 🤢 line that names the feeder. Rotten fish are the accidental, mild version. Rat poison is the deliberate one: delayed, anonymous, and it can kill.

**Using it.** In the black market, *Lace a fish*: pick a fish in your bucket.
- It shows ☠️ to you only.
- The next time you feed a pet, the laced fish is the one it eats. That needs feeding to pick a laced fish first.
- The feed looks like any other in the chat: "🌮 Galen fed Bluey."

**Sickness comes later.** It hits 1 to 4 hours after the feed (random, inside the pet's existing warning window, 9am to 10pm ET), posted publicly with no name: "🤢 Bluey's sick. Something it ate."
- **At once:** food −30 and mood −25.
- **Sick for 24 hours:** mood falls twice as fast, and Play is refused ("Bluey's too sick to play").
- **A roll to die:** 25% (`POISON_DEATH_CHANCE`). The death cause is `poisoned`, and the eulogy names nobody: "☠️ Bluey died. The vet found rat poison."
- **A second dose while sick** doubles the death chance.

Pets have no health meter today, only food and mood, and they die by starving, running away or a car crash. Sick is a status on the pet (`sick_until`), not a new meter. A real health meter could come later, but this doesn't need one.

**It's a crime.** Lacing a fish that gets eaten makes you hot, at Most wanted heat, so the poisoner has to lie low like a poacher.
- The tip line takes poisoning reports. A tip is correct if the person laced a fish that was eaten in the last 24 hours.
- An arrest for poisoning: "🚔 Galen was arrested for poisoning Bluey."
- The penalty is a bigger fine and no feeding pets for 7 days.

**Guardrails.**
- One dose per person a week.
- A pet can't be poisoned in its first 24 hours, so a new adoption isn't killed on arrival.
- The chat paid for pet slots through the pet fund, so the death chance should stay well under the car crash's 33%.

**Order.** Build spoilage's `sick` outcome first, then poison reuses it, adding the delay, the 24-hour status and the death roll. If poison comes first, it introduces `sick` and spoilage reuses it.

**Wiring.**
- The Pet DO's `interact` input gains `laced`.
- Each pet gets `sick_until` and `poison_due_at`.
- A due poisoning resolves at the pet's next settle after its due time, using the hourly check (`PetComposer.runHourlyCheck`) like the starving warning. Hourly is fine here because the delay is already random.
- `PetDeathCause` gains `poisoned`.

## Fun gameplay (suggestions)

Lying low turns poaching into a social game: the chat doesn't know for sure who poached, and the poacher has to stay quiet in a chat where people post their Wordle every morning.

1. **Baiting** needs no code. Dan cast 4 times and went quiet, so the chat asks him how the lake was. He can answer and risk it, or not answer and look guilty.
2. **Sweeps, without posts.** A sweep is a 30-minute window at a random awake time, when everyone hot rolls ×2. It has no message of its own.
   - Its only sign is a line on a reply the bot is already sending: a `/fish` cast reply, the `/store` card, or one of the random replies: "🚨 Warden's truck spotted at the boat ramp."
   - If the bot doesn't happen to reply during a sweep, nobody knows there was one.
   - Sweeps also happen on days nobody poached, so they give nothing away.
3. **On the run.** A successful Run doesn't end it. You're on the run for 2 awake hours, and everything rolls at ×4.
   - Get caught then, and there's no Run button the second time.
   - "Ran from the warden, then posted a Wordle. Bold."
4. **Lose the trail.** If you get through the window without a bust, your heat drops a step on top of its normal decay, and the page says "🌅 The warden lost your trail." That makes lying low pay off, beyond just not getting caught.
5. **The evidence room.** Fish seized in a bust go on display in the museum: "Seized from Dan, Nov 28."
   - The warden fills it, and nobody earns from it.
   - Public shame, a permanent record, and no new economy.
6. **Brag.** A 📣 *Show off* button on a poached catch posts it publicly with its weight. Everything you do for the rest of the window rolls ×3, and you earn a trophy if you get through it.

Things to keep in mind:
- **Don't make the chat quieter.** The chat exists to talk, and only people who chose to poach or poison ever get rolled, so lying low is a cost they opted into.
- **Watch the activity drop.** If poaching days visibly quiet the chat, shorten the hot window before lowering the odds.
- **Fewer bot posts.** Nothing here adds a scheduled bot post. Arrests reply to the message that caused them, sweeps ride on replies the bot already sends, and tips post nothing. That fits the TODO's "less invasive chat".

## Lawless awards (proposed)

These are a new trophy group, `lawless`. The whole group is hidden on the museum page until the black market unlocks for you (the same flag), so legal players don't see a wall of locked tiles. Within it, the cruel ones are `secret` (??? until earned) like Designated Driver.

Some awards would give away something anonymous, like who tipped or who poisoned. These are **private**:
- Only you see them in your case.
- They don't show on others' `/trophies`.
- They don't post when you earn them.

This needs a new `private` flag on `AwardDef`, honored by the Museum DO's trophy case. The awards are forward-only, so no `BACKFILL_SETS` entry is needed.

| Emoji | Name | Blurb | |
|---|---|---|---|
| 🌙 | Moonlighter | Fish past your license | |
| 🤫 | Lying Low | Poach and stay quiet until the warden loses your trail | |
| 🫥 | Ghost | Lose the warden's trail 10 times | |
| 🕶️ | Hiding in Plain Sight | Send 20 messages while hot and never get caught | |
| 🐟 | Contraband | Poach a fish of 100 lb or more | |
| 🧥 | Hot Goods | Fence a fish while hot and get away with it | |
| 🍽️ | Destroy the Evidence | Feed a poached fish to a pet | |
| 🗣️ | Loose Lips | Get arrested for talking about fish | secret |
| 💬 | Couldn't Help It | Get arrested within 10 minutes of poaching | secret |
| 🏃 | Clean Getaway | Run from the warden and make it | |
| 🚨 | Fugitive | Get caught again while on the run | secret |
| 💼 | Greased Palms | Bribe the warden successfully | |
| 🧾 | Paid in Full | Pay off a fine through your sales | |
| 🚔 | Usual Suspect | Get busted 3 times | |
| 📇 | Rap Sheet | Get busted 10 times | |
| 📣 | Witness Me | Show off a poached fish and get away with it (needs Brag) | |
| 😇 | Reformed | Go 30 fishing days clean after a bust | |
| 🐀 | Snitch | A tip of yours led to an arrest | private |
| 📟 | Prank Caller | File 3 false reports | private |
| 🔎 | Pet Detective | A tip of yours caught a poisoner | private |
| 🩺 | Pulled Through | A pet you poisoned survived | private |
| ☠️ | Cold Blooded | A pet you poisoned died | private |

**⚖️ The Long Arm of the Law:** an ordinary private lawless trophy for your first real bust (Pay, a failed Run, or no tap). Changed 11-30: it was a public chat-first honor ("The chat's first arrest…"), which the owner didn't like, and it fired when the warden merely showed up, even if you ran. There's no public post.
- Honors today only know first catches (`FirstCatch`), so this needs a generic "first event" honor.

**Title: 🦹 Most Wanted.** Whoever has the highest heat in the chat right now holds it. It's live, never stored, and a mystery until you hold it, like the other titles.
- Pinned, it's the leaderboard flair. That gives the wanted level a home without a new leaderboard column.
- Pinning it is a dare, because everyone can see who it is. Maybe pinning it makes the fence pay 10% more, so it's worth the risk.

**Museum events and stats.** New `MuseumEvent` kinds:
- `poach` (species, weight)
- `fence` (amount, hot)
- `arrest` (trigger: chatter, reaction, loose lips, lake, fence, sweep, patrol, tip, or on the run; for poaching or poisoning; minutes since the window opened)
- `bust_choice` (pay, bribe_ok, bribe_fail, run_ok, run_fail)
- `false_report`
- `trail_lost` (messages sent while hot)
- `fine_cleared`
- `brag_survived`
- `tip_hit` (poacher or poisoner)
- `poison_outcome` (survived or died)
- `evidence_fed`

New stats: `poached`, `fenced`, `busts`, `getaways`, `bribes`, `trails_lost`, `best_hot_chatter` (max), `heaviest_poached` (max), `clean_days` (set; `max` for Reformed).
- The `trail_lost` event comes from the Fishing DO's alarm, when a hot window ends without a bust.
- `poison_outcome` comes from the Pet DO's settle.

**Records.** *(Superseded 11-30: records are records. See "Records are records" below.)* Poached fish used to stay out of the legal trophies, the record wall and the champion, with a **Black Book** of their own instead.

## Engineering approach

This is the biggest feature yet, and it touches fishing, the store, the pets, the museum and the chat hook. The rules below keep it from turning into one-off code scattered across all of them.

### One crime engine, not one per crime

Poaching and poisoning are two **offenses** on the same engine, and any later crime (protected species, out-of-season fish) is a new registry entry, not new machinery.
- **The registry:** an `OFFENSES` registry, like `PLACES` or the award list, gives each offense:
  - its id
  - the heat it adds
  - its arrest lines
  - its penalty (fine formula, what's seized, any ban)
  - what makes a tip about it correct
- **The engine:** one warden handles heat, the hot window, rolls, patrols, tips and arrests for every offense. It doesn't branch on poaching or poisoning.
- **Triggers are data:** a `WARDEN_TRIGGERS` table (the trigger table above) holds each trigger's multiplier. The same keys pick the arrest line set and fill the museum `arrest` event's `trigger`. Adding a trigger is one row.

### Pure math first, shared by the bot, the tests and the sim

- **`src/warden-math.ts`, new and pure, with no runtime imports:**
  - heat and its decay
  - the roll (`1 − exp(−k × heat × trigger)`)
  - the burst and grace rules
  - the hot window's end
  - patrol gaps
  - fence prices
  - false-report timing

  Randomness is passed in (`random = Math.random`), like `rollPlayOutcome`.
- **`src/awake-hours.ts`:** the stock market's `isWithinAwakeWindow` / `awakeHoursBetween` move here from `src/stock-market.ts` (they're private there now), and both features import them.
- **The license math** (legal casts, the depth ramp, and stamina if that's agreed) goes in `src/fishing-math.ts` next to the cast math it changes.
- **`scripts/sim-poaching.mjs` imports these modules** instead of keeping its own copy in `PROPOSAL`. Once a number is agreed, it moves into the module, and the sim's `--KEY=value` overrides patch the module's config. The sim and the bot can never drift apart.
- **`scripts/test-poaching.mjs`** checks the pure pieces, like `test-museum.mjs`:
  - burst spacing
  - grace
  - the awake-hour window across midnight and weekends
  - tip expiry
  - trigger stacking caps

### Reuse what's already there

| Need | Reuse |
|---|---|
| Fines (bust, false report, poisoning) | **One** `collectFine(userId, amount, reason)` in the Store DO. It takes what the wallet can cover and records the rest as a debt that the sale path takes from your next sales. Every fine goes through it, and so does every sale |
| The fence and the Stash | The Store DO's existing `quoteFishes` / `sellFish`, given a `venue: "store" \| "fence"` that sets the price factor. The Fishing DO's existing `bucket()` / `takeFish` / `takeFishById` take a `poached` filter, and every caller passes one explicitly: the General Store bucket, the card's random sell, pet feeding and museum donations pass legal, and the Stash and the fence pass poached. That's one bucket table and one sell path, so debts and spoilage apply to fence sales for free, and a caller can't forget the filter |
| Black-market goods and licenses | The gear and item registries in `src/gear.ts` (`GEAR_LINES` for the license tiers, the `TIDE_CHART_ITEM` pattern for goods) and the existing buy endpoint and Store DO buy path. Sales prices apply to the license, and goods follow whatever the registry says |
| The black market place | The `PLACES` registry, place codes and signed links. Visibility becomes a per-place rule (`visible(state)`) instead of special-casing, which the garden can use later |
| The black-market unlock and the free first offense | One `offenses_committed` count per person in the Fishing DO. Every offense goes through it, and the state's black-market flag comes from it |
| Tip line candidates | The Fishing DO's `leaderboardRows()`, the same rows `/fishing` shows |
| Arrest buttons | One `WardenComposer` with a single callback pattern (`warden:<arrestId>:pay\|bribe\|run`), whatever the offense. It checks the tapper is the person arrested, like the other owner-only buttons |
| Chat hook | One bot-level middleware with a pure `classifyActivity({ text, isCommand, isReaction })` that returns a trigger key. The keyword list lives next to `WARDEN_TRIGGERS` |
| Timers | One Durable Object alarm on the Fishing DO for everything the warden schedules: hot-window ends, patrols, tip expiries, on-the-run ends, sweeps. One `warden_timers(kind, user_id, due_at)` table, and the alarm always set to the earliest |
| Lines | `src/warden-lines.ts`, in the shape of `fishing-lines.ts`, keyed by trigger and offense |
| The pets' sickness | The spoilage plan's `sick` outcome. Poison adds the delay and the status, not a second kind of sick |
| Awards | `awards.ts` / `recordMuseumEvent` as they are. The only new engine piece is the `private` flag, handled in one place in the Museum DO's trophy case |
| On/off | A `crime` key in `src/features.ts`, gated in `bot.ts` like the museum. With it off, nothing rolls, the black market and tip line are hidden, and licenses still work as legal gear |

### Boundaries

- **The Fishing DO owns the warden:** offenses, heat, timers, arrests and tips. It already owns the catches the warden seizes.
- **The Store DO owns money:** fines, debts, fence prices, goods.
- **The Pet DO owns sickness.**
- **The Worker connects them**, the way `museum-events.ts` connects the Museum DO today. No DO calls another DO's internals.
- **The page** only shows what the API sends. All the hiding (the black market pill, the Stash, the vague warden line) happens server-side, so nothing secret is in the state of someone who shouldn't see it.

### Build in slices

Each slice ships behind the `crime` feature switch, is tested on its own, and leaves `main` working:

1. **Pure modules and tests:** `warden-math.ts`, `awake-hours.ts` (with the stock market switched over), the license math, and `test-poaching.mjs`. The sim switches to the modules.
2. **Licenses and outings,** all legal: more casts a day and the depth ramp. Shippable on its own.
3. **The warden:** offenses, heat, hot windows, the chat hook, arrests, Pay and Run, patrols, and debts through `collectFine`.
4. **The black market:** the place, the unlock, the fence and the mustache.
5. **The tip line,** the bounty and false reports.
6. **Lawless awards,** the `private` flag, the Black Book and the evidence room.
7. **Rat poison,** after spoilage's `sick` lands.

Bribe, sweeps and Brag can slot in after slice 3.

## Sim and data

Extend `scripts/sim-fishing.mjs` to compare a year of each strategy on beans per day, fish per day, best fish of the year, and bust costs:

- 1 cast every day
- the full license every day
- the full license every 3 days
- 6-cast poaching every 4 days
- poaching every day

Target: poaching every 4 days has the highest expected beans but the widest spread. Poaching every day should lose to legal play once busts are counted. Legal players should end up about where they are now (around 25 beans a day) plus whatever the license adds.

To make the sim behave like the real chat, it needs real rhythms instead of the "~5 others a day" assumption.

**Data to export** (from each chat's DOs, with user ids replaced by anonymous labels; keep the export out of git):

Fishing DO:
- `SELECT user_id, species, weight, quality, tide, days_waited, lake_casts, caught_at, status, used_for, used_at FROM catches`: rhythm, odds as played, and what people do with fish.
- `SELECT date, casts FROM lake_days`: how busy the lake really gets. `casts` minus that day's catches gives junk and bottle casts, which aren't stored as catches.
- `SELECT user_id, last_cast_date FROM anglers`

Store DO:
- `SELECT user_id, delta, reason, source, item_id, label, at FROM ledger`: sale prices, how long after a catch people sell, and spending.
- `SELECT user_id, balance FROM wallets`: how hard a fine that's capped at the balance would hit.
- `SELECT user_id, rod, boat, worms FROM gear`

Stock Market DO, for lying low:
- `SELECT user_id, created_at FROM message_authors`: who talks and when, kept only as far back as `MESSAGE_AUTHOR_RETENTION_DAYS`. The sim needs each person's message rate by hour to answer "how likely is a normal day of talking to get you caught" and to tune `K_MSG` and the hot window. Message text isn't stored, and isn't needed.

Strategies for the sim to add:
- Poach, then talk as normal.
- Poach, then go silent for the window.
- Poach at 10pm.
- Fence right away, against waiting until the trail's lost.
- Poach every day, staying silent every time. Only the patrol and the tip line should catch this one, so it shows whether they're enough of a backstop.

This data answers:
- How often each person really fishes.
- What time of day they cast, which matters for quiet hours and for when busts should land.
- How busy the lake gets.
- What share of fish gets sold or fed to the pet.
- How big balances get.

## Settled on 11-28

- **Hot window:** 8 awake hours for now, to be adjusted once it's live.
- **Hints:** no specifics, just "the game warden is looking for you".
- **Reactions:** they count, at half the odds of a message.
- **Sweeps:** no posts of their own. They ride on replies the bot sends anyway.
- **On the run:** in.
- **Reports:** an anonymous tip line in the General Store, under Message in a bottle.
  - Tips are free and pay a reward. A wrong one is fined as a false report.
  - Only people on the `/fishing` leaderboard take part.
- **Rat poison:** sold at the black market, building on spoilage's sick pet.
- **No lawyer** in v1.
- **The fence** pays more than the store.
- **The black market** stays hidden until your first crime: fishing past your license.
  - That first poached cast is free (no heat), and the shopkeeper's private "I know a guy" line tells you about it.
- **No prompt in chat:** a cast past your license is simply poached.
- **Hints stay subtle.** Licenses and the tip line do most of the informing, plus an occasional "🎣 The fish are still biting." for people who haven't poached yet.

## v1 scope (agreed 11-29)

What the first build includes. Where this conflicts with anything above, this wins.

- **Rest stays "days since your last outing,"** the agreed model, not stamina.
  - The softer `WAIT_FACTOR`, the depth ramp, the lake on the first cast only, and the rest debt for big outings (`anglers.last_outing_casts`) are all in.
  - Poached casts use the same formula (rest × tide × depth), without the lake.
  - Accepted knowingly: the sim says a license roughly doubles a daily fisher's income under this model.
- **Fines** that the wallet can't cover are taken from your next sales (`collectFine` and debts), from the Sim findings.
- **In:**
  - licenses
  - poaching past your license, with the first poach free
  - heat, the hot window and lying low, with every trigger in the table above except sweeps
  - patrols
  - arrests with **Pay** and **Run**, On the run, and losing the trail
  - the black market: the unlock, the "I know a guy" lines, the Stash, the fence and its pricing, and the 🥸 fake mustache
  - the tip line, the bounty and false reports
  - the cast-again nudge
  - the lawless awards that don't depend on anything left out, with the `private` flag
  - the museum extras: 🦹 Most Wanted, the evidence room and the Black Book
- **Out of v1:** Bribe, sweeps, Brag (and Witness Me), the lawyer, and rat poison with its awards. Rat poison waits for spoilage's `sick` outcome.
- **What's public:**
  - Public surfaces treat a poached fish exactly like a legal one, so they give nothing away: the cast reply, its rank and record lines, and the `/fishing` leaderboard.
  - *(Superseded 11-30: poached fish count for records and trophies; the Black Book became the crime blotter.)*
  - A missing record or trophy is a clue an attentive player can spot. It feeds the tip line, like the fish getting heavier does.
  - Lawless trophies are never in public replies or posts: you only see them in pop-ups and on the page. No exceptions.

## Changes agreed 11-30 (after dev play)

These override everything above.

**Casting**
- **Switch:** the feature key is `crime` (renamed from `poaching`, 11-30) and it is on by default; `/features crime off` turns it off per chat. It covers poaching, stealing, the warden, the black market and the tip line.
- **Cast cap:** at most 4 casts a day for everyone (`MAX_CASTS_PER_DAY` 4). The refusal is today's "You already fished today. Come back tomorrow."; the separate "lake's closed" reply is gone.
- **Steal and Pack up, with crime on.** A fish reply's 💰 Sell button is replaced by two buttons:
  - **🫳 Steal**, for anyone but the angler:
    - It moves the fish to the thief's 🌙 Stash as hot goods, which can be fenced, fed or donated like poached fish.
    - It's a new `theft` offense in `OFFENSES`: it adds heat (4, so one steal makes you wanted), opens a hot window, and unlocks the Black Market. It is never free: see Crimes against nature vs against a player.
    - It's anonymous. The reply is edited to "someone stole it".
    - It works all day: a fish stays on the dock, stealable, until its angler packs up or the fishing day it was caught on ends (the next sunrise). Each person gets one steal a day. Junk and bottles can't be stolen.
    - The catch keeps its angler for the leaderboard and records; only the holder changes.
  - **🎒 Pack up**, for the angler only:
    - It secures every fish of theirs still sitting on the dock (caught today), and ends their fishing for the day (legal and poached).
    - Its pop-up after a first poach is the "I know a guy" line.
  - **No auto-pack** (changed 11-30; the 15-minute window is gone). Steal on a fish from an earlier fishing day answers privately with "Too late."; its buttons stay on the old message, with no edits at sunrise.
  - **With crime off,** replies keep the Sell button. No Steal, no Pack up.

**Crimes against nature vs against a player**
- Every row in `OFFENSES` has `against: "nature" | "player"`, and the category sets the rules (`CATEGORY_RULES` in `warden-math.ts`), so a future crime against a player gets all of them for free. Poaching is against nature; theft is against a player.
- **`freeFirst` (nature only):** the first offense ever is free (no heat, no hot window). A crime against a player is never free: a first steal always adds heat and opens a hot window. It still counts toward the Black Market unlock, and a thief who has never heard the shopkeeper hears from the shopkeeper in the Steal pop-up: "🕶️ The shopkeeper leans in: \"Hot fish? I know a guy.\"" (the same show-once flag as the poach intro).
- **Theft heat is 4** (was 1.5). One steal makes you wanted (the tier floor is 3), an ordinary message rolls about 9%, and the window ends at about 2.8.
- **`fenceHoldWhileHot` (player only):** the fence won't take a stolen fish while its holder is watched (hot or on the run). A fence visit is one fish, and a held one is refused (409 HELD). The Stash shows it with the note "Too hot to move" and no Fence chip (`held: true` in `blackMarket.stash[]`, only to its holder), and Feed still works (and the museum's case donation still offers it). Once the trail is lost it fences like any other.
- **`restitution` (player only):** a bust (Pay, a failed run, or no tap) sends each stolen fish in the thief's Stash back to the angler who caught it (their bucket, not stolen, packed), with a private notice "🎣 The warden got your {fish} back." The rest of the Stash is seized as before, and the public penalty line counts only what was seized.
- **`victimTipCatches` (player only):** if the tipster is the victim (a fish of theirs is still in the target's Stash) and the target is still watched, the tip is an automatic arrest for the theft on the spot: no roll, a fresh public post with Pay and Run (no Run if they're on the run). It uses the ordinary anonymous tip lines, not lines of its own: the steal line already named the victim, so "the victim called it in" would name the tipster (changed 11-30). The tip's answer is unchanged, it settles at expiry like any correct tip (🫘50), and a wrong guess is a normal tip.
- Schema: Fishing DO version 13 adds `notices.detail` (the fish a notice names).

**The warden**
- **Burst:** 60 seconds.
- **Loose lips:** also triggers on "beans" and 🫘, but not on "bean", because of the been/bean counter.
- **No patrols.** Removed entirely: the timer kind, scheduling, the trigger and the lines. Tips are the backstop.
- **A tip on someone on the run** is an automatic catch, with no roll.

**Fines: no debt, GTA rules**
- **Wallet only:** a fine takes what's in the wallet, down to 0 and never lower.
- **No debt:** the debts table, taking from later sales, the debt lines and both 🫘200 caps all go.
- **The fine:** the beans you've made at the fence since your last bust, plus a flat penalty of 🫘10 × (earlier busts + 1). Earlier busts count at most 3.
- **Seizure:** the whole Stash is seized.
- **Purchases are safe:** gear, licenses and mustaches already bought are never taken.
- **Paid in Full:** the trophy now means paying a fine in full from your wallet.

**Suspension:** the rest of today plus 1, 3, 5, then 7 fishing days, by earlier busts. That's 7 at most. During it you get 1 legal cast a day and no poaching.

**Tips are flat**
- A correct tip (the person was hot or on the run when you tipped) pays **🫘50**.
- A wrong one costs **🫘10**, from the wallet only, never below 0.
- Both are settled 8 awake hours later, so a tip's result is never instant.
- The same tipster is paid for the same target at most once every 3 days.
- The bounty that came out of the fine is gone.

**/setfishingthread**
- The owner sets the thread that fresh warden posts go to: arrests at the fence or from a tip, steals that can't reply in place, and "the warden let it go".
- Without it set, the last `/fish` thread is used; failing that, the main chat.
- `off` clears it.

**Copy**
- All lines live in `src/warden-lines.ts`, as agreed with the owner on 11-30.
- Private lines have one version each.
- Public lines have several, ruder and aimed at the whole chat.

### Records are records, the crime blotter, and Public Enemy (11-30)

- **Records are records.** Every catch counts for the museum's public stats, however it was caught: the record wall, the backfill, the chat-first honors (the first megalodon) and the monthly champion. A stolen fish still counts for its catcher.
  - A poached cast reports the normal `cast` event as well as a `poach` event. The `cast` event feeds the normal trophies (a poached megalodon is a 🦈 Megalodon Hunter); the `poach` event moves only lawless counters, so nothing counts twice.
  - The public reply shows `publicLines` exactly as a legal cast would. They never include a lawless trophy.
- **The 📕 Black Book is gone.** In its place the Leaderboard tab has a **🚨 Crime blotter**: anonymous chat-wide totals for this month and all time (fish poached, fish stolen, arrests opened, getaways, tips called in, beans collected in fines), the hottest tier anyone reached this month by name only, and one line about last month's Public Enemy that names nobody: "October's Public Enemy: 9 fish poached, 3 stolen, 2 arrests. You know who you are." (Only the categories above 0.)
  - The Fishing DO's `crimeBlotter(month)` computes it read-only from `catches`, `arrests` and `tips`, and the Store DO's `finesCollected` adds the fines. Months are Eastern calendar months. `crime_months` (Fishing DO migration 14) is written by `commitOffense` and keeps each person's crimes and peak heat per month.
- **Monthly awards are one registry** (`MONTHLY_AWARDS` in `src/awards.ts`), granted by one lazy catch-up (`Museum.grantMonthly`, driven by `syncMuseum`): 🎖️ Champion (the biggest catch, announced) and 🦹 Public Enemy (`enemy:YYYY-MM`, most crimes, lawless group, never announced).
  - Public Enemy: the most poaches + steals in the month; a tie goes to the higher peak heat, then to whoever reached the count first. Months with no crimes get no award.
- **Lawless trophies and ribbons can be pinned.** They stay private (never on someone else's `/trophies`, never in posts, never counted by 👑 Most Decorated), and the pinned flair emoji is the one way anyone else sees one. This replaces the earlier "lawless can't be pinned" rule.
- **The tip line wording is generic** ("Seen someone up to no good?"), and its candidates are those who fished today first, then alphabetical within each group.

## Changes agreed 12-01

- **Patrols come back, small: x0.15 every awake hour while watched.** The 11-30 "no patrols" change left silence as perfect immunity: poach, say nothing, and only a tip could catch you. In the sim, one outing at heat about 4.35 comes to roughly a 12% chance over the 8-hour window, enough to make lying low a risk without punishing it. It is one `patrol` timer per watched person (set when the window opens or a run starts, re-armed on a miss, deleted when watching ends), rolling through the same path as every other trigger, and its arrest is a fresh post.
- **Red-handed: a steal rolls x1 on the spot.** A theft was otherwise safe until the thief next spoke; a flat heat of 4 at x1 is about a 9% chance (1 - exp(-0.024 x 4)) of being caught in the act, so stealing is a gamble from the first second. It is the `red_handed` trigger, not a chat one (the grace doesn't cover it), and its arrest replies to the fish's dock message.
- **No stealing while suspended.** A bust is meant to cost you your hands as well as your casts; the sim models it as a proposal knob, on. A steal is refused with SUSPENDED, before anything changes.

- **A bust takes back half of what you fenced.** Crime should pay: poaching is the main crime, and stealing a little should be worth it. The fine is the fence rows since the last bust (poached at `WARDEN.FINE_POACHED_SHARE` = 0.5, stolen at `WARDEN.FINE_STOLEN_SHARE` = 0.5, rounded once) plus the flat penalty. In the sim (option C), a careful poacher ends about 35-70% ahead of legal play, a chatty or daily one still loses, and stealing a little with no gear is about +5%. The Store DO records which fence rows were stolen with a nullable `ledger.stolen` (migration 15), set by the fence call from the Fishing DO's `catches.stolen`; the source, the one-fence index and the already-sold check are untouched.
- **The impound lot (GTA style): one fee gets all your gear back.** Every bust but a good run impounds all the person's gear, which works as tier 0 until one release fee is paid. The fee is set at the bust: `round(min(MAX_RATE 0.2, RATE_PER_PRIOR 0.05 x (p + 1)) x the list prices of the owned tiers, summed)`, with p the same rounded, capped priors the fine and suspension use (passed through on the resolution). A bust while impounded keeps the larger fee. The Store DO owns it: an `impound` row per person, idempotent by arrest id (`impound_arrests`), `gearOf` shows tier 0, and the cooler timeline gets a tier 0 row and an owned-tier row at release. Release: `POST /app/api/impound` (the wallet pays, CANT_AFFORD with no partial payment) or `/pardon`, free. Buying gear is refused (IMPOUNDED) in the meantime.

## Open questions

- The fence's pricing model: are hot money and demand the right levers, and is a fence mood worth adding? The ranges come after a sim rerun.
- The cast-again nudge's rate (1 in 5 first casts, at most once a week each), after a week live.
- The false-report fine (🫘10?). Should it grow for repeat prank callers?
- Rat poison: the price, the death chance (25%?), one dose a week, and the 7-day feeding ban.
- Whether the awake window should follow the chat's location like sunrise does, instead of ET.
- Whether a second poached cast restarts the hot window or extends it.
- The exact Bribe odds and cost, and whether the bribe-fail extra is just losing the bribe.
- License tier prices and cast counts, after the sim.
- Wanted-level tier names, if the Most Wanted title isn't enough.
