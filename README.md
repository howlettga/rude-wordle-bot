# rude-bot

A Telegram bot built with [grammY](https://grammy.dev), deployed as a Cloudflare Worker. No always-on server, no polling — Telegram delivers updates straight to the Worker via webhook.

## How it's structured

- `src/main.ts` — the Worker entrypoint (`fetch` handler). Sends `/app/api/*` to the store Mini App's API, and everything else (Telegram's webhook `POST /`) to grammY's webhook adapter, with the bot built from env-provided secrets.
- `src/bot.ts` — the `RudeBot` class. Wires every feature's handlers together, in order, each behind its feature switch.
- `src/features.ts` — the list of switchable features and their defaults (see [Feature switches](#feature-switches)).
- `src/webapp/` — the store Mini App's API (`/app/api/*`), `initData` validation, and signed store links (see [Store Mini App](#store-mini-app)).
- `public/app/` — the store Mini App's page, served as static files at `/app/` without running the Worker.
- `wrangler.jsonc` — Worker config (name, entrypoint, compatibility date, static assets, and the `dev` environment).

Routes:

| Path | What answers it |
|---|---|
| `POST /` | Telegram's webhook, handled by the bot |
| `/app/` | The store Mini App's page, static files from `public/app/` |
| `/app/api/*` | The store Mini App's API, in `src/webapp/api.ts` |

This same setup can be reused as a template for any new bot — just swap the handler logic in `src/bot.ts`.

## Prerequisites

- Node.js
- A Cloudflare account (`npx wrangler login` once, if you haven't)

No global installs needed — everything runs through `npx wrangler`.

---

## 1. Create the Telegram bot

Talk to [@BotFather](https://t.me/BotFather) in Telegram:

1. `/newbot` — follow the prompts, save the token it gives you.
2. `/setprivacy` → select your bot → **Disable**, if you want the bot to see all messages in group chats (not just commands/mentions). Leave it enabled if it should only respond to commands.

Repeat this to make a **second, separate bot** for local testing, so you never have to flip your real bot's webhook back and forth between dev and prod.

## 2. Get the bot's info (for `BOT_INFO`)

The Worker rebuilds the `Bot` instance on every request (no long-lived process to cache it in), so we pass `botInfo` explicitly to skip an extra `getMe` API round-trip per request. Fetch it once per bot token:

```sh
curl -s "https://api.telegram.org/bot<TOKEN>/getMe" | jq -c '.result'
```

Save that JSON output — you'll need it alongside the token in every step below.

## 3. Local development

Install dependencies:

```sh
npm install
```

Create a `.dev.vars` file (gitignored, never commit this) with your **test bot's** credentials:

```
BOT_TOKEN=<test bot token>
BOT_INFO=<test bot getMe result, from step 2>
TIDE_SECRET=<any long random string>
OWNER_CHAT_ID=<your own Telegram user id (optional): owner-only commands, and where @-mentions are forwarded>
```

Start the dev server with a public tunnel (Cloudflare manages `cloudflared` for you — no separate install):

```sh
npx wrangler dev --tunnel
```

This prints a random `https://<something>.trycloudflare.com` URL each time it starts — that's your public dev endpoint. It changes on every restart, so you re-register it with Telegram each time you start a new session (see step 4) using your **test bot's** token.

## 4. Register a webhook URL with Telegram

Whether it's the dev tunnel URL or the production deploy URL, registering a webhook is the same call:

```sh
curl "https://api.telegram.org/bot<TOKEN>/setWebhook" \
  --data-urlencode "url=<URL>" \
  --data-urlencode 'allowed_updates=["message","edited_message","callback_query","inline_query","chosen_inline_result","poll","poll_answer","my_chat_member","chat_join_request","message_reaction"]'
```

- For dev: `<TOKEN>` = test bot token, `<URL>` = the `trycloudflare.com` URL from step 3 (or the `rude-bot-dev` Worker URL).
- For prod: `<TOKEN>` = real bot token, `<URL>` = the deployed `*.workers.dev` URL from step 5.

**Reactions:**
- **Why the list:** `allowed_updates` has to name `message_reaction`, because Telegram leaves reactions out by default. The game warden counts them (a reaction while hot can get you caught), and so does the stock market.
- **Admin rights:** Telegram also only sends reactions in a group if **the bot is an admin there**. It needs no special admin rights.
- **What happens without them:** reactions never arrive, and everything else still works.
- **Keep the list:** re-running `setWebhook` without `allowed_updates` keeps the last list; passing a shorter one drops reactions again.

Useful checks:

```sh
# See current webhook status/errors
curl "https://api.telegram.org/bot<TOKEN>/getWebhookInfo"

# Remove a webhook (e.g. to go back to polling for local testing)
curl "https://api.telegram.org/bot<TOKEN>/deleteWebhook"
```

## 5. Deploy to Cloudflare

Set the **production bot's** secrets on the Worker (one-time, or whenever the token/info changes):

```sh
npx wrangler secret put BOT_TOKEN
# paste the real bot's token when prompted

curl -s "https://api.telegram.org/bot<TOKEN>/getMe" | jq -c '.result' | npx wrangler secret put BOT_INFO

openssl rand -hex 32 | npx wrangler secret put TIDE_SECRET

npx wrangler secret put OWNER_CHAT_ID
# your own Telegram user id: unlocks the owner-only commands, and @-mentions get forwarded there
```

`FLOUNDER_HONOREE` (optional, `npx wrangler secret put FLOUNDER_HONOREE`) is who a flounder catch's field note is in honor of, written as the chat should see it. It's a secret so the name stays out of git. Unset, the notes go out with just the 🎓.

`TIDE_SECRET` seeds the hidden daily fishing tides and the store's daily fish prices. Without it, tides stay normal and prices stay flat. Never commit it or change it casually: changing it reshuffles every chat's tides and prices.

Deploy:

```sh
npm run deploy
```

(That's `wrangler deploy --env=""`: with a `dev` environment defined, the empty `--env` says "the top-level Worker" explicitly, which is prod, and keeps wrangler from warning.)

This prints the live `https://rude-bot.<subdomain>.workers.dev` URL (here, `https://rude-bot.howlettga.workers.dev`). Register it with Telegram as in step 4, using the real bot's token, then register the bot's store Mini App (see [Store Mini App](#store-mini-app)) and its command menu (step 6).

## Dev deployment

`rude-bot-dev` is a second, separate Worker for testing on real Cloudflare without a tunnel: same code, but its own Durable Objects (so its own wallets, fish, pets, and markets), its own secrets, and the test bot. Nothing done on it touches prod. It's the `dev` environment in `wrangler.jsonc`. If you add a Durable Object binding, add it to both lists there, since environments don't inherit them.

Set the **test bot's** secrets on it (one-time):

```sh
npx wrangler secret put BOT_TOKEN --env dev
# paste the test bot's token when prompted

curl -s "https://api.telegram.org/bot<TEST TOKEN>/getMe" | jq -c '.result' | npx wrangler secret put BOT_INFO --env dev

npx wrangler secret put OWNER_CHAT_ID --env dev
# your own Telegram user id, same as prod's

openssl rand -hex 32 | npx wrangler secret put TIDE_SECRET --env dev
```

Use a fresh `TIDE_SECRET` for dev, not prod's, so dev testing can't be used to preview prod's tides and prices.

Deploy:

```sh
npm run deploy:dev
```

Then point the test bot's webhook at it, as in step 4:

```sh
curl "https://api.telegram.org/bot<TEST TOKEN>/setWebhook?url=https://rude-bot-dev.howlettga.workers.dev/"
```

The test bot can only have one webhook, so this replaces the `trycloudflare.com` one from step 3. To go back to local dev, re-register the tunnel URL. Logs: `npx wrangler tail rude-bot-dev`.

## Store Mini App

The `/store` card has a `🛒 Open store` button that opens a page over the chat, where a player sees their whole bucket, sells any fish, and buys gear without posting anything in the group. The page is static files in `public/app/` (served at `/app/`), and it talks to the Worker at `/app/api/*`.

Each bot needs its own app registered with [@BotFather](https://t.me/BotFather), once (test bot with the dev URL, real bot with the prod URL):

1. `/newapp`, then pick the bot.
2. **Title:** `General Store`. **Description:** anything short, e.g. `Sell your fish and buy gear.`
3. **Photo:** a 640×360 image. Use `assets/general_store.png`. If it asks for a GIF too, send `/empty` to skip.
4. **Web App URL:** `https://<worker host>/app/`, so `https://rude-bot-dev.howlettga.workers.dev/app/` for the test bot and `https://rude-bot.howlettga.workers.dev/app/` for the real one.
5. **Short name:** `store`. The code builds links as `https://t.me/<bot username>/store?startapp=...`, so it has to be exactly this.

To change any of it later (say, the URL), use `/myapps` in BotFather.

Until a bot has its `store` app, its card's 🛒 Open store button leads to a Telegram "app not found" error, so register it right after the first deploy that includes the page.

How it knows which group you're in: Telegram doesn't tell a Mini App which chat it was opened from, so the card's button link carries the group's chat id, signed with the bot token. The API checks Telegram's signature on the page's `initData` (who you are), checks our signature on the link (which group), and then checks you're a member of that group and the store is on there. A link is good for 24 hours from when the card was posted or last edited, and every card edit puts a fresh link on the button, so an old card's button stops working after a day. Send `/store` for a fresh one. Separately, the page asks you to reopen it once it's been open for an hour.

**Message in a bottle:** the page also has a 🍾 section where you write a note (up to 200 characters and 3 lines), pick how far to throw it (🏖️ close to shore, 1-2 days; 🛟 past the buoys, 3-5 days; 🌊 out to sea, 1-2 weeks), and pay 🫘10. Its exact wash-up time is hidden from everyone. Once it's washed up, every `/fish` by anyone but its writer has a 35% chance of reeling in the oldest one instead of a fish, and the note goes in that `/fish` reply for the whole chat to read. The cast still counts as the day's cast, but nothing goes in the bucket or on the leaderboard. The writer is never shown anywhere, and the page keeps no history of your bottles: it only knows whether you already have 5 in the water (`MAX_IN_WATER`), and one more gets a rude quip instead. A throw puts "Someone threw a bottle out to sea." on the card. Bottles stay in the chat they were thrown in. The owner can moderate them with `/bottles`, `/bottlepull`, and `/bottlewho` (see [Invisible commands](#invisible-commands-do-not-register-these)). The numbers are in `BOTTLE_CONFIG` in `src/bottles.ts`, and `npm run sim:fishing` checks how long a washed-up bottle takes to be found.

**Pet fund:** the page also has a 🐾 section where the chat pools beans (never refunded) in amounts that grow with the goal: 🫘10–100 toward the 2nd pet, 🫘50–500 toward the 3rd, 🫘100–1,000 toward the 4th (`DONATION_OPTIONS`) toward room for another pet. Every chat starts with one pet slot. Each goal reached unlocks one more, up to 4: 🫘100 for the 2nd, 🫘2,000 for the 3rd, 🫘6,000 for the 4th (`PET_FUND` in `src/pet-config.ts`). Anything past a goal carries into the next. A donation puts "Galen chipped in 🫘50 to the pet fund." on the card, and reaching a goal posts one message to the chat naming the top 3 donors toward it. A slot is how many pets can be alive at once, so when a pet dies its slot is free for the next `/adopt`. The fund is hidden while the pet feature is off.

**Goods:** the General Store's Goods section sells 🪱 worms (🫘5 each, hold up to 5; each `/fish` uses one and halves the junk chance), the 🗺️ tide chart, and 💊 medicine (🫘50 a dose, held until you give it to a sick pet). Gear is only the rod, boat, license and cooler lines. Every good is one entry in `ITEMS` in `src/gear.ts` (price, cap, days per buy), held goods live in the Store DO's `items` table (your personal inventory: worms, medicine, rat poison), and every buy goes through one Store DO step that applies the museum's perks and the sale and refuses a buy past the cap. Each goods row shows what you hold ("3 held", "5 held · full", "5 days left").

**Tide chart:** 🫘40 in the page's Goods section buys a 🗺️ chart for 7 days (buying again adds 7 more). While it's running, the owner sees, privately at the top of the page: the next 7 days' tides (today and the next 2 exact, king tides included; days 4–7 predicted, right 80% / 70% / 60% / 50% of the time, sharpening as the day gets closer), how rested their spot is (Fished out → Overfished → Recovering → Almost rested → Fully rested, and when it will be), how busy the lake is today, and a ★ on the best day to cast. Without a chart the page's data carries none of it. The forecast math is `tideForecast` / `bestCastDay` in `src/fishing-math.ts`, the price and days are `ITEMS.chart` in `src/gear.ts`, and `npm run sim:fishing` checks the exact days and the prediction hit rates.

**New day line:** under the species of the day, the store shows when the next fishing day starts, in the viewer's own time zone: "🌅 Sunrise 7:03 AM · new day in 3h 12m" ("next cast in…" once you've cast today). It's the next sunrise where the chat fishes (`nextFishingDayStart` in `src/fishing-math.ts`, which `npm run sim:fishing` checks against the day turnover), and the page fetches fresh prices on its own once it passes.

**Licenses and crime:** a 📜 license (Gear) sets how many casts a day are legal: Basic 1, Fishing 🫘250 for 2, Angler's 🫘1,000 for 3, Master angler's 🫘3,000 for 4. Nobody casts more than 4 a day.
- **Poaching:** with the `crime` switch on (the default), a cast past your license is *poached*.
  - It looks exactly like a legal cast in the chat.
  - The fish goes to a hidden 🌙 Stash, and you get heat.
  - Your first crime ever is free (a crime against nature only) and unlocks the 🕶️ Black Market place.
- **Steal and Pack up:** every fish reply has 🫳 Steal (anyone else; one a day; until sunrise) and 🎒 Pack up (the angler; secures the day's fish and ends your fishing for the day).
- **The warden:** while you're hot (8 awake hours after a crime), what you say and react to in the chat can get you arrested. Talking about fish is riskier. An arrest replies to the message that gave you away, with Pay or Run.
  - **Patrols:** staying quiet isn't safe. While you're watched (hot or on the run), the warden also rolls once every awake hour, a small chance each time, and an arrest from one is a fresh post.
  - **Red-handed:** a steal rolls once on the spot. A hit arrests the thief right there, as a reply to the fish's message, and a bust sends the fish back.
  - **Suspended people can't steal.**
  - **Pay:** seizes the Stash, fines what you've fenced since your last bust plus a flat penalty (from your wallet, never below 0), and suspends you: a first bust only for the rest of today, then 2, 4 and 7 more days (`WARDEN.SUSPEND_DAYS`). Busts count by priors, which halve every 14 days (`PRIORS_HALF_LIFE_DAYS`), so one bust is forgotten after 14 clean days. Poached and stolen fish each count at half (`WARDEN.FINE_POACHED_SHARE`, `WARDEN.FINE_STOLEN_SHARE`), so careful crime pays. The Store DO's fence rows carry a nullable `ledger.stolen` (migration 15) that the fence sets.
  - **The impound lot:** every bust after the first (but a good run) tows all your gear (rod, boat, license, cooler); a first bust tows nothing (`WARDEN.IMPOUND.FROM_PRIORS`). It all works as the first tier until you pay one release fee, `min(20%, 5% x (priors + 1))` of the list prices of the tiers you own (a Fishing license, Carbon rod, Rowboat and Cooler is 🫘710, so 🫘71 the second time, 🫘107 the third, up to 🫘142). A bust while impounded sets the fee to the larger of the two, never both. Nothing is impounded if you own nothing above the first tier. Pay on the store page (the 🚚 Impound lot row at the top of Gear; `POST /app/api/impound`) or the owner's `/pardon` lets it out free. Buying gear is refused (`IMPOUNDED`) until then. Your owned tiers stay stored; the Store DO's `gearOf` shows tier 0 while the `impound` row exists, and the cooler's timeline gets a tier 0 row, then an owned-tier row at release, so spoilage needs no special case. The status line "🔒 Your gear is in the impound lot." shows on the page.
  - **Run:** works 25% of the time and puts you on the run.
- **The Black Market:** the 🌙 Stash and its fence (stolen goods are held while the thief is hot), 🥸 fake mustaches and ☠️ rat poison.
- **The tip line:** the General Store has 📞 Call the warden, one free anonymous tip a day. It pays 🫘50 if right and costs 🫘10 if wrong, both 8 awake hours later. A victim's tip on their own thief arrests them on the spot.
- **Where it lives:**
  - The rules: `OFFENSES` in `src/warden-math.ts` (crimes against nature, a player, or the chat) and the lines in `src/warden-lines.ts`.
  - The design: `docs/poaching-plan.md`.
  - The checks: `npm run test:poaching`.
- **Dev only:** `WARDEN_DEBUG` logs every roll (`wrangler tail --env dev`).

**Spoilage and coolers:** fish go off.
- **How fast:** fresh for 2 days, then ripe (worth and feeding less, down to 25%) until day 6, then rotten. A rotten fish sells for 🫘1 at either venue and makes a pet sick. The museum turns rotten fish down.
- **What's affected:** bucket, Stash and dock fish all age. Rows show 🟢 / 🟡 / 🤢.
- **Coolers:** the 🧊 cooler line in Gear (🫘50 / 🫘200 / 🫘600) slows it to ½, ¼, then never. A cooler slows aging from the day you buy it and doesn't refresh fish that are already aging.
- **When it starts:** a chat's clock starts when the new code first runs there (`spoilage_since`), so fish already held start fresh.
- **Where it lives:** freshness is worked out from the catch time and the holder's cooler history, in the Store DO's one price function (`src/spoilage.ts`, `npm run test:spoilage`).
- **Dev only:** `SPOILAGE_SINCE_OVERRIDE` in `wrangler.jsonc`'s `env.dev.vars` backdates the clock. Never set it in prod.

**Pet status and medicine:** pets keep their two meters (food and mood) and have a status.
- **🤢 Sick** (a rotten fish): meters drain faster for 12 hours.
- **☠️ Poisoned** (a laced fish, taking hold 1 to 4 hours later): food drains 4×, meals fill half, and it starves after 4 hours empty instead of 24, until someone cures it.
- **Hidden:** the card shows "🤢 Sick" for both, and nothing is posted.
- **💊 Medicine** (🫘50, the pet card or the store page) cures either and posts who gave it.
- **☠️ Rat poison** (🫘20 at the Black Market, one a week) laces a Stash fish. Feeding it is a crime against the chat: never free, high heat, and on a bust no feeding pets for 7 days.
- **Where it lives:** the status math is in `src/pet-status.ts`, with numbers in `PET_STATUSES` / `PET_CONFIG` (`npm run test:pets`).

**Where an action shows up:** a public action shows on the card of the place it was taken.
- **The pet card's line:** pet card actions (feed, pet, play, medicine), and a feed or medicine made in the page when the page was opened from the pet card (its 🛒 Pick a fish button). That card is edited live.
- **The `/store` card's line:** sales, upgrades, bottles, fund donations and museum donations, always, and a feed or medicine made in the page when the page was opened from the `/store` card. They come from one `store_activity` log in the Store DO. That card is edited live too.
- **The impound lot** is a `/store` card line too: "🚚 {name} got their gear out of impound". Getting towed is private (a pop-up to the busted person) except for one line on the arrest message.
- **No card at all:** Black Market actions.

Which card a page was opened from is the origin in its signed link (`StoreOrigin` in `src/webapp/store-link.ts`: an optional `_p` for a pet card, nothing for the `/store` card). The Pet and Store DOs each remember the chat's latest card (`card-registry.ts`): `/pet` and every tap on a pet card record the pet card, and `/store` records the store card.

Facts (who fed a pet last, cooldowns) are recorded wherever the action happened. Only the display line depends on the card.

**Sales:** on about 1 fishing day in 10 per chat (`SALE_EVERY_DAYS`, picked at random from `TIDE_SECRET` like the tide, so it's the same all day and starts at sunrise), everything you buy in the store (rods, boats, worms, the tide chart, bottles) is 25% off (`SALE_DISCOUNT`), rounded down. The page shows a sale banner at the top and each price next to its struck-through normal price, and the `/store` card says "🏷️ Sale today: 25% off everything!". The Store DO applies the discount at purchase, so the page can't be used to fake a price. Selling fish and pet fund donations aren't affected.

**Places:** the page is a set of places, each with its own header, under a top bar showing who you are and your beans: the 🏪 General Store and the 🏛️ Museum so far (`PLACES` in `public/app/app.js`). A row of pills switches between them, listing only the places the chat has (none at all if that's only the store). A link always opens the General Store (an older link's place letter is ignored); from a pet card it opens scrolled to your fish. A new place is an entry in `PLACES`, a `<div class="place">` in `index.html`, and its block in the state.

**Garden:** with the `garden` feature on (it needs the store), the chat has **Our Community Garden**: one shared plot that everyone plants, waters and harvests together (design in `docs/garden-plan.md`, packages in `docs/community-garden-execution.md`). Its voice is kind and community-minded, the opposite of the rest of the bot (every line is in `src/garden-lines.ts`). `/garden` posts a 🌻 card (`src/garden.ts`) that shows the plot as emoji rows, a status line ("💧 4 thirsty · ✨ 2 ripe") with the rain barrel under it ("🌧️ Rain barrel: 2 waterings ready"), the land's mood and the latest thing someone did. It's edited in place after every garden action, with buttons for 💧 Water (the rain barrel on the thirstiest plants), 🧺 Harvest, and 🌱 Open the garden (the store page on the Garden place, via a link with origin `g`). In the page, the 🌱 Garden place opens on 🌻 Our Garden, with modes to plant, water chosen tiles, harvest, pull and compost, then 🛒 Seeds (the garden's own seed shop) and 🧺 Pantry (sell, feed a pet, donate, compost what's rotten). The rules:
- **The plot** starts at 6×6 and runs from 4×4 to 8×8.
- **Every tile** remembers its planter and keeps its own **soil**, never shown as a number: in the page as colour (dark loam down to grey sand), on the card as 🟫 / 🟧 / 🟨 for empty tiles.
- **Regenerative practices build soil:** living roots, perennials and cover plants, chop-and-drop (planting over an established plant), letting ripe crops go to seed (they self-sow up to two garden-owned seedlings into empty tiles around them), composting rotten produce or fish (a Stash fish too, for whoever has the Black Market), mulch and diversity. Bare land rests at neutral and dead plants left in place slowly heal it, so a garden left alone after planting drifts a little above 50 and holds its size, while one nobody plants sits at 50. **Extractive ones spend it:** tilling (pulling a living plant), stripping (harvesting one-harvest crops) and bare soil. Rich soil grows plants faster and gives bigger harvests.
- **Every Sunday at sunrise** the average soil is judged: above 55 the plot grows a size, below 50 it shrinks (edge plants go fallow, kept and paused, not lost), anything from 50 to 55 holds. A new garden's first judgement waits a week.
- **A ripe crop** belongs to its planter for a 24-hour grace window, then to anyone. It can be picked while ripe or ripe and thirsty, not once it wilts. Established plants and self-sown seedlings are the garden's.
- **Watering** uses one rain barrel for the whole chat (the "can" in the code: `CAN_SIZE`, `canState`): 3 waterings, each ready again 30 minutes after use. The shared garden drinks faster than a personal plot (`COMMUNITY.THIRST`, applied by `communityPace`): a full bar lasts 2 days on every crop (thirsty when it runs out, wilted a day later, dead 3 days after that); decorative plants go 4 to 7 days. A plant only grows while it's watered. A watering adds half a bar (`WATER_STEP`, counted from empty for a thirsty plant), and the bar holds up to one and a half (`WATER_MAX`): past full the plant is waterlogged, banks no growth and takes no water until it drains back to full at the usual rate. The tile's bar runs to one and a half with a notch at full, turns swamp green past it, and in water mode a picked tile shows a ghost of what one more watering adds; the tapped tile's line says "waterlogged". Chosen tiles can be overwatered on purpose; 💧 Water (the thirstiest) only picks plants at half a bar or less, so it never does (no such plant is `NOTHING_THIRSTY`, a waterlogged chosen tile is `FULL`). None of this is explained to players. Each person can have 3 of their own plants growing at once, 4 once the land is 8×8 (`PLANTS_BY_SIZE`, `plantsPerPerson`: each entry holds from its size up, so a bigger `MAX_SIZE` just adds an entry; a shrink keeps what's planted but blocks new ones until you're under the cap). The release notes only say 3. Harvesting is unlimited.
- **No crime in the garden.** Posts are frugal: the weekly judgement, personal plots opening or closing, the garden badly thirsty, and a big crop picked by a neighbour, at most 2 capped posts a day.

**Personal plots** (`garden_plots`, on by default) open only while Our Community Garden is at 8×8, as a 🏡 My plot tab: a 3×3 plot of your own, with an expansion ladder (4×4 🫘150, 5×5 🫘600, 6×6 🫘2,000) and sharing as emoji rows once a fishing day. A shrink closes them again, and their plants rest. Under the hood, growth, thirst, wilting, seasons (meteorological, by the chat's hemisphere from `/setlocation`; holiday plants 🎄 December and ☘️ March 1–17) and soil are computed from timestamps on read (`src/garden-math.ts`, catalog in `src/garden-plants.ts`, `npm run test:garden`, which also runs the soil balance sim). A full bar lasts a week (decorative plants 14–28 days) and a watering is half of it, the same bar rules as the shared garden, and a dry plant pauses, wilts after 3 more days and dies after a week dry. Picked produce spoils like fish (per-plant keep times, coolers count), sells at a fixed price (ledger source `produce`): produce picked in Our Community Garden sells for 3× the plant's catalog value (`COMMUNITY.VALUE_MULTIPLIER`, tagged by `produce.community`), a personal plot's at the value itself, so a 36-tile plot can't out-earn fishing. With 3 plants each, an engaged gardener makes roughly half a daily fisher's beans (`BIG_CROP_VALUE`, the neighbour's-pick post, is 🫘120 at the community price), and feeds pets as a smaller meal (not onions, garlic, peppers or flowers). Rotten produce makes a pet sick or can be composted. In the museum:
- the 🧺 Harvest Basket collection, which makes seeds 🫘1 cheaper
- trophies 🌱 Green Thumb, 🧺 Bumper Crop, 🎄 Deck the Halls, 🤝 Good Neighbor (water 50 plants your neighbours planted), 🌳 Steward (build soil) and 🍂 Brown Thumb (personal plots only)
- the public titles 🧑‍🌾 Top Gardener (most harvests this month) and 🦝 Garden Raccoon (most picked from neighbours)
- 🧑‍🌾 Gardener of the Month for the most soil built, announced with no numbers

The Garden DO (`src/durable-objects/garden.ts`, one per chat) holds the community plot, soil, the can, personal plots, seeds, produce and the harvest and soil logs. The Store DO handles all money. The endpoints are listed at the top of `src/webapp/api.ts`.

**Museum:** with the `museum` feature on, the page has a 🏛️ Museum place. It has three tabs under its header (a small segmented control, `MUSEUM_TABS` in `public/app/app.js`; it remembers the last one for the session and a reload goes back to Trophies; switching clears any selection). **Trophies** has, top to bottom: your titles (👑 Most Decorated for the most trophies, 🏛️ Head Curator for the most cases credited, 🐾 Pet's Favorite for the most feeds this month, 🧑‍🌾 Top Gardener for the most harvests this month; each has one holder at a time, kept only while held, and the page always shows all four, dimmed with the holder's name (or "Unclaimed") under the ones you don't hold; 🦹 Most Wanted, a crime title, shows too but never names its holder: it's held by "Someone" or unclaimed; `/trophies` shows only the titles its target holds; a `public` flag on a `TITLES` entry in `src/awards.ts` opts a title in, and `anonymous` hides who holds it), your trophies (the first 12, earned first, with a Show all button; tap an earned one, or a title you hold, to pin its emoji next to your name on `/fishing` and the leaderboard, with your 🦹 lawless trophies after them when you have the Black Market, which pin too, as a brag: they stay private, and the pinned emoji is the only way anyone else sees one; trophies like 🏆 Record Breaker are yours forever, and a pinned title you lose stops showing until you win it back). **Collections** has seven collections of cases (tap a case to donate your best fish, a piece of junk, or produce from your pantry to it), your junk drawer, and the field guide (undiscovered species show only their weight range). **Leaderboard** has the fishing leaderboard, the record wall (the heaviest of each species ever caught here, newest record first: the latest 12, with a Show all button for the rest), and, with poaching on, the 🚨 Crime blotter and the evidence room. The blotter is anonymous and chat-wide: this month's and all-time fish poached, fish stolen, arrests opened, getaways, tips called in and beans collected in fines, the hottest tier anyone reached this month by name only (never a person), and a line about last month's 🦹 Public Enemy that names nobody ("October's Public Enemy: 9 fish poached, 3 stolen, 2 arrests. You know who you are."). Records are records: poached fish count for the record wall, the trophies and the champion like any catch. `GET /app/api/museum` carries it as `blotter: { month: { poached, stolen, arrests, getaways, tips, fines }, allTime: { same }, hottestTier: string | null, publicEnemy: { month: "2026-10", crimes, poached, stolen, arrests } | null }` (`null` with poaching off). A fish fills an empty case or replaces a lighter one; junk only fills an empty one. A fish donation pays nothing; a new piece of junk pays its donor 🫘1 (`JUNK_DONATION_BEANS` in `src/collections.ts`, a once-per-piece bounty). Bucket fish the museum would take are tagged "🏛️ Wanted". Finishing a collection posts a plaque naming its donors, gives each a pinnable badge, and turns on its reward: Pond Life makes worms 🫘2 cheaper, Mid-Water takes 25% off tide charts, Junk Drawer lets the store buy junk for 🫘5, and Big Game makes rare fish turn up more often for the whole chat (rare weights ×1.5, about 1 catch in 7 instead of 1 in 10; `MUSEUM_PERKS.RARE_WEIGHT`). Two collections reward whoever holds their cases, and a bigger fish takes the case, and its reward, from the old holder (the chat hears about it): once Rare Finds is done, holding any one of its 6 cases makes your fish sell for 10% more at the store (it doesn't stack), and the Hall of Legends' megalodon holder collects 🫘25 every fishing day and the `/store` card is named after them ("Bob's General Store 🦈"). Replacing your own fish changes nothing.

Trophies (51 of them in `src/awards.ts`, plus monthly awards, which are one registry, `MONTHLY_AWARDS`: 🎖️ Champion and the private 🦹 Public Enemy, and collection badges) are earned by casting, selling, buying, bottles, feeding and adopting pets, the pet fund, and donating. A trophy earned on `/fish` adds a "🏅 Trophy:" line to the reply, one earned from a button goes in its pop-up, and one earned in the page shows in its notice. Only chat-wide news is posted to the chat: a chat-first (the first megalodon, the first coelacanth, the first 200 lb fish), a finished collection, and each month's champion (the biggest catch that month, poached ones included, decided by the Museum DO's own alarm on the 1st at 10:00 ET and posted as a message of its own in the fishing thread, never as a reply; a chat whose alarm was missed has it set for within the next awake hour by its next museum activity; the Public Enemy, whoever committed the most crimes, is decided in the same step but never announced: only they see it, unless they pin it). The first time a chat's museum is touched, it backfills from history (every catch, the store's ledger, bottles, and the pets), silently: people find the Museum tab on their own; junk, random sells, and casting streaks weren't recorded before, so those trophies count from launch. The museum keeps counting while its switch is off and just shows nothing. To add a trophy, add it to `awardsFor` (and a counter to `statUpdates` if it needs one) and bump `AWARDS_VERSION`; every chat re-checks everyone once, silently. `npm run test:museum` checks the catalogue, trophies, and collections. The store page's first load (`GET /app/api/state`) carries only whether the museum is on and the "Wanted" marks (read from the museum's cases); the Museum's own data is `GET /app/api/museum` (404 with the museum off), fetched the first time the Museum is opened, which also settles the backfill and posts its news. The page keeps it for the session, refreshes it after a donation or pin, and quietly after a store action once you come back to it. There's no `/museum` command: the Museum is a tab in the store page.

To look at the page's layout without Telegram, open `/app/?mock=1` (for example under `npm run dev`). It uses built-in sample data. `npm run test:webapp` checks the link signing and `initData` validation.

`npm run dev` with the tunnel is still fine for anything that isn't the page. The page itself needs a fixed URL registered with BotFather, which the tunnel doesn't have, so test it on `rude-bot-dev`.

**Going live in prod with the page for the first time:**

1. `npm run deploy`.
2. Register the real bot's `store` app with BotFather (above), with the prod URL.
3. Update the real bot's command menu (step 6), since the `store` description changed.
4. In the group, send `/store` and open the page to check it. Cards posted before this deploy still have the old Rod / Boat / Worms / Wallet buttons. Those keep working, and each card switches to the new layout the next time it's edited.

## 6. Set the command menu (optional)

Registering a command with `bot.command()` in `src/bot.ts` only wires up the handler — it doesn't make Telegram show it in the `/` autocomplete menu. That list is separate and comes from `setMyCommands`, and not every command belongs in it:

- **Visible** — normal gameplay commands. These should go in the `/` menu everyone sees.
- **Invisible** — owner-only admin controls, a redundant self-service variant, or the obligatory `/start` handler. These still work fine when typed, they just don't need to clutter the menu.

### Visible commands

| Command | Description |
|---|---|
| `wordle` | play ya game |
| `portfolio` | see what ya got |
| `market` | who's worth what |
| `delist` | remove yourself from the market |
| `scorecard` | see who drools |
| `leaderboard` | see who rules |
| `buy` | get em hot |
| `sell` | dump that fool |
| `value` | we all wanna know |
| `options` | to the moon |
| `setticker` | what ya called |
| `marketrules` | how to win |
| `instructions` | how's this work? |
| `fish` | cast a line |
| `fishing` | biggest catches |
| `store` | spend ya beans |
| `trophies` | show off |
| `adopt` | get a group pet |
| `pet` | check on the pet |
| `graveyard` | pets we've lost |
| `garden` | our community garden |

Register these with `setMyCommands`. A heredoc avoids fighting bash over the apostrophes in the descriptions:

```sh
curl "https://api.telegram.org/bot<TOKEN>/setMyCommands" \
  -H "Content-Type: application/json" \
  -d @- <<'EOF'
{"commands":[
  {"command":"wordle","description":"play ya game"},
  {"command":"portfolio","description":"see what ya got"},
  {"command":"market","description":"who's worth what"},
  {"command":"delist","description":"remove yourself from the market"},
  {"command":"scorecard","description":"see who drools"},
  {"command":"leaderboard","description":"see who rules"},
  {"command":"buy","description":"get em hot"},
  {"command":"sell","description":"dump that fool"},
  {"command":"value","description":"we all wanna know"},
  {"command":"options","description":"to the moon"},
  {"command":"setticker","description":"what ya called"},
  {"command":"marketrules","description":"how to win"},
  {"command":"instructions","description":"how's this work?"},
  {"command":"fish","description":"cast a line"},
  {"command":"fishing","description":"biggest catches"},
  {"command":"store","description":"spend ya beans"},
  {"command":"trophies","description":"show off"},
  {"command":"adopt","description":"get a group pet"},
  {"command":"pet","description":"check on the pet"},
  {"command":"graveyard","description":"pets we've lost"},
  {"command":"garden","description":"our community garden"}
]}
EOF
```

Run it once per bot (test and prod use separate tokens, so separate calls) whenever the command list changes — it persists on Telegram's side, no redeploy needed.

Alternatively, do it via chat: message [@BotFather](https://t.me/BotFather) with `/setcommands`, pick your bot, then send the list as `command - description` lines (no leading slash):

```
wordle - play ya game
portfolio - see what ya got
market - who's worth what
delist - remove yourself from the market
scorecard - see who drools
leaderboard - see who rules
buy - get em hot
sell - dump that fool
value - we all wanna know
options - to the moon
setticker - what ya called
marketrules - how to win
instructions - how's this work?
fish - cast a line
fishing - biggest catches
store - spend ya beans
trophies - show off
adopt - get a group pet
pet - check on the pet
graveyard - pets we've lost
garden - our community garden
```

### Invisible commands (do not register these)

Still real commands — grammY dispatches on `bot.command()` regardless of what's in the menu — just deliberately left out of `setMyCommands` so they don't clutter it for regular players.

| Command | What it does | Why it's hidden |
|---|---|---|
| `/reset` | Self-service: cash everyone out of your stock at today's price and start fresh | Redundant next to `/delist` in the menu — the people who need it already know it exists |
| `/restart` | Owner-only: wipes the entire chat's market — every player, holding, and price event, gone | Destructive and owner-only, no reason to advertise it |
| `/setmarketthread` | Owner-only: pins market announcements (trading halts, etc.) to whichever topic you run it in | Admin config, not gameplay |
| `/setoptionsguard` | Owner-only: `on`/`off` toggle for the anti-pump guard (blocks trading shares of anyone you hold an option on) | Admin config, not gameplay |
| `/stimulus` | Owner-only: `/stimulus <amount>` gives every active player in the market a flat cash injection | Destructive to game balance and owner-only, no reason to advertise it |
| `/pardon` | Owner-only: clears the warden's current hold on someone: reply to their message (or send it bare to pardon yourself). Ends their suspension, feed ban, heat, hot window and run, lets their gear out of the impound lot, and voids any open arrest. Priors, offense count, Black Market unlock, Stash and fish stay. Works with the crime switch off | Testing and fixing things, not gameplay |
| `/fishingwindow` | Owner-only: `/fishingwindow <days>` or `/fishingwindow forever` sets how far back the fishing leaderboard looks (default forever). Applies retroactively, since every catch is kept | Admin config, not gameplay |
| `/resetfishing` | Owner-only: starts the fishing leaderboard over. Soft reset: earlier catches stay stored but stop counting; nobody's daily cast, waiting bonus, or bucket changes | Admin control, not gameplay |
| `/setlocation` | Owner-only: `/setlocation <lat>, <lon>` sets where this chat fishes; the fishing day (your one cast, the lake, the tide, the store's price) turns over at sunrise there. `/setlocation default` goes back to the default (the `FISHING_LOCATION` var in `wrangler.jsonc`, RDU airport), and `/setlocation` alone shows the current one and today's sunrise. Replies show the location rounded to about a kilometre | Admin config, not gameplay |
| `/bottles` | Owner-only: lists the chat's messages in bottles still in the water (id, distance, when thrown, when it washes up or whether it has, the note) and the 5 most recently found (who found it, when, the note). Never the writers. Answers in the owner's private chat, not the group, then tries to delete the command from the group | Moderation, and it would spoil the notes |
| `/bottlepull` | Owner-only: `/bottlepull <id>` takes a bottle out of the water before anyone finds it. Answers in the owner's private chat | Moderation |
| `/bottlewho` | Owner-only: `/bottlewho <id>` tells the owner, privately, who wrote that bottle. Nobody else can ever find out | Moderation, and bottles are anonymous |
| `/chats` | Owner-only, in the owner's private chat with the bot: lists every group the bot has seen a message in, and its forum topics, as tap-to-copy `/forward <target>` lines. The Bot API can't list a bot's chats or topics, so the bot learns them as people talk (the `ChatDirectory` DO); a topic shows as "topic 42" until a message in it reveals its name | Admin tooling |
| `/forward` | Owner-only, in the owner's private chat: `/forward <chatId>[:<topicId>] text` posts the text in that chat as the bot, formatting kept. No topic means the main thread (General, in a forum). Reply to anything you sent the bot (sticker, photo, voice note, GIF, pre-written text...) with `/forward <target>` to post a copy of it; text after the target replaces its caption, and is refused with a reply saying so when the message can't have one. `/forward <target> caption` as a photo's (video's, GIF's, file's) own caption sends it with the rest as its caption. A message's link (Copy Link: `t.me/c/<chat>/[<topic>/]<message>`, or `t.me/<username>/<message>` in a public group) works as the target in any of these and posts as a reply to that message. Replies "Sent." or Telegram's reason it refused | Admin tooling, and the point is that nobody knows |
| `/petkill` | Owner-only: puts a pet down (posts its eulogy) — for mercy or testing. With more than one pet, `/petkill <name>` | Destructive and owner-only |
| `/petrevive` | Owner-only: brings the most recently dead pet back at full food and mood, if a pet slot is free — for when a bug killed it | Admin control, not gameplay |
| `/start` | Telegram's default entry point for a private chat — just replies "Fuck off big boi" | Not a real feature, just the obligatory handler |
| `/features` | Owner-only: turn features on/off for this chat. `/features` shows a button per feature; `/features <key> on\|off` does it by typing. Only shows bare keys and on/off in chat, never what a feature does. See [Feature switches](#feature-switches) | Admin control, not gameplay |

When adding a new command, put it in whichever list it belongs in — visible if a player should discover it via the `/` menu, invisible if it's admin-only or already implied by another command.

### Feature switches

Every feature can be turned on or off per chat by the owner, with `/features` run inside that chat. Turning a feature off makes it go completely quiet in that chat (commands, ambient replies, and its scheduled jobs) without deleting anything — turning it back on picks up where it left off.

| Key | Feature | What it covers | Default |
|---|---|---|---|
| `wordle` | Wordle Golf | Rounds, score submissions, nightly reminders | on |
| `market` | Stock market | Every market command, price tracking, and the market's scheduled jobs | on |
| `fishing` | Fishing | `/fish` (at most once a fishing day, which starts at sunrise where the chat fishes; catches are best when you've waited 4+ days and the chat hasn't cast much yet today, since everyone shares one lake), the `/fishing` leaderboard (everyone's best catch), and the owner's fishing commands. Every fish caught goes into the catcher's hidden bucket, which is what the pet eats. A flounder's reply swaps its flavor line for a field note on flounder sex research (`FLOUNDER_NOTES` in `src/fishing-lines.ts`), in honor of whoever `FLOUNDER_HONOREE` names, and every December 4 is a secret Flounder Day: flounder bite three times as often (`FLOUNDER_DAY` in `src/fishing-math.ts`). Every tuning number is in `FISHING_CONFIG` in `src/fishing-math.ts`; `npm run sim:fishing` checks the odds after a change | on |
| `pet` | Group pet | One shared pet per chat to start (more once the chat unlocks pet slots through the [pet fund](#store-mini-app), up to 4): `/adopt` (reveals an animal to name; the 🙅 Pass button, an exit word, or five minutes without a name sends it back to the shelter, gone, and blocks that person from `/adopt` until someone else adopts; the next `/adopt` rolls a fresh animal; a second `/adopt` while one is being named is told to wait), the `/pet` card with Feed / Pet / Play buttons (with fishing on, Feed gives the pet your oldest fish, and 🛒 Pick a fish opens the store page to choose one; with several pets, `/pet` shows a summary with a 🔍 Check on button per pet, and each pet's card has ◀ All pets to go back), `/graveyard`, the pet begging in `/fish` replies when it's hungry or lonely, and its eulogy when it dies. While fishing is on, feeding costs one of your own fish (the card's Feed takes your oldest; bigger fish fill it more, and old ones less). Switching it off freezes the pet rather than letting it starve. Every tuning number (how fast it gets hungry, cooldowns, how long until it dies) is in `src/pet-config.ts` | on |
| `store` | General store | The `/store` card: today's fish price, the latest sale or upgrade, and two buttons: Sell a fish (a random one from your bucket, with a secret 10% bonus for taking the gamble, `RANDOM_SELL_BONUS`, never shown to players; the pop-up says which fish) and Open store, which opens the [store Mini App](#store-mini-app), where you pick which fish to sell, buy rods, boats, worms and a weekly tide chart, see your beans, and pay 🫘10 to throw a message in a bottle out to sea (an anonymous note, at most 5 at a time; days later it washes up, and someone's `/fish` may reel it in instead of a fish and read it to the chat). Fish replies from `/fish` also get a Sell button that only the catcher can use. Rods mean bigger fish, boats soften the busy-lake penalty, and a worm halves the junk chance on your next cast. Gear only counts while the store is on. The money is beans, written with 🫘 as the currency sign (🫘18). A fish sells for a hidden flat dock fee (`FISH_DOCK_FEE`, 🫘5) plus its weight times the day's price per lb, times a hidden multiplier for rare species, and three times as much if it's the store's species of the day (shown on the card and in the page as "📈 Buying salmon today", picked at random per chat each day, except on Flounder Day, December 4, when it's always flounder; the multiplier isn't shown). Only the per-lb price is ever displayed. A player selling their catch earns about 🫘25 a day. Selling, gear, and throwing bottles need `fishing` on too (bottles already out there still turn up while the store is off, as long as fishing is on). Price numbers are in `STORE_CONFIG` in `src/store-math.ts`, gear in `src/gear.ts`, and `npm run sim:fishing` checks both | on |
| `garden` | Garden | Our Community Garden: the `/garden` card, the 🌱 Garden place in the store page (the shared plot, the seed shop, the pantry), and the garden's museum collection, trophies, titles and Gardener of the Month (see [Store Mini App](#store-mini-app)). Needs the store on. Switching it off freezes the garden as it is | on |
| `garden_plots` | Personal plots | Lets personal plots (🏡 My plot) open while Our Community Garden is at its biggest size, 8×8. Needs `garden` | on |
| `museum` | Museum | Trophies, the museum (collections of donated fish and junk, the record wall, the field guide, and the fishing leaderboard) in the store page's Museum tab, `/trophies`, trophy lines on replies, and pinned flair on `/fishing` (see [Store Mini App](#store-mini-app)). It keeps counting while off, so nothing is missed; it just shows nothing until it's back on | on |
| `crime` | Crime | Casting past your fishing license (poaching), stealing fish off other anglers' docks, the game warden (heat, arrests, fines), the black market, and the tip line. Needs fishing and the store on too. With it off, a cast past the license is refused, nothing can be stolen, and the warden never rolls; licenses still work | on |
| `beans` | Been/bean counter | Counts "been", posts the tally on "bean". Reply to that post with a question (anything with a "?") to get the bean count | on |
| `replies` | Talk-back | Replies when someone names the bot, replies to one of its jokes, or says "galen" | on |
| `eastereggs` | Easter eggs | Keyword jokes in normal conversation (gas, commute, raise, ...) | on |
| `spicy` | Spicy | The spank chain, the butthole replies, and the crudest easter-egg lines | on |

Always on, not switchable: `/start`, `/features` itself, and forwarding @-mentions and polls to the owner.

Only switches the owner has flipped are stored; everything else uses its default from `src/features.ts`. Checking them costs one Durable Object read per incoming message, no matter how many features there are.

**Adding a feature:** add an entry to `FEATURES` in `src/features.ts` (a new key, label, description, and default), then register its handlers in `src/bot.ts` with `this.gate("<key>", composer)` at the right point in the handler order. If it has scheduled jobs, have them skip chats where `(await storage.getChatFeatures(chatId)).<key>.enabled` is false. Keys are stored in the database and typed into `/features`, so never rename one.

---

## Everyday commands

| Task | Command |
|---|---|
| Local dev with public tunnel | `npx wrangler dev --tunnel` |
| Deploy to prod | `npm run deploy` |
| Deploy the dev Worker | `npm run deploy:dev` |
| Live production logs | `npx wrangler tail rude-bot` |
| Live dev logs | `npx wrangler tail rude-bot-dev` |
| Store Mini App tests | `npm run test:webapp` |
| Museum catalogue, trophy, and collection checks | `npm run test:museum` |
| Crime: the warden, heat, tips, fines, and lines | `npm run test:poaching` |
| Garden catalog, growth, seasons and economy | `npm run test:garden` |
| Spoilage and coolers | `npm run test:spoilage` |
| Pet status math | `npm run test:pets` |
| Flows across the Durable Objects (in memory, real DO classes; see `scripts/harness/setup.mjs` to add one) | `npm run test:flows` |
| Fishing, store, and bottle odds | `npm run sim:fishing` |
| List/update secrets | `npx wrangler secret list` / `npx wrangler secret put <NAME>` |
| Check webhook status | `curl "https://api.telegram.org/bot<TOKEN>/getWebhookInfo"` |

