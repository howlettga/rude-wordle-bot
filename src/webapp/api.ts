import { Api, GrammyError } from "grammy";
import type { Env } from "../main.js";
import { buildStorage } from "../build-storage.js";
import type { StorageService } from "../storage-service.js";
import type { BuyableItemId, InventoryRow, StockItemId, StoreBuyResult, StoreSaleResult } from "../durable-objects/store.js";
import type { ActionCard, PetEulogy, PetFundStatus, PetFundUnlock, PetStatus } from "../durable-objects/pet.js";
import type { AnglerStatus, FishUse, FishingLeaderboard, HeldFish, TipResult, WardenNoticeRow, WardenView } from "../durable-objects/fishing.js";
import { GEAR_LINES, ITEMS, heldLine, isItemId, licenseCasts, type GearLine, type ItemDef, type ItemId } from "../gear.js";
import { SPECIES_CATALOGUE, bestCastDay, legalCastsToday, lakeTier, spotRest, tideForecast, weightRangeLabel, type SpotRest } from "../fishing-math.js";
import type { MuseumEvent } from "../awards.js";
import type { MuseumCase } from "../durable-objects/museum.js";
import { JUNK_DONATION_BEANS, MUSEUM_PERKS, caseLabel } from "../collections.js";
import { CATALOGUE_BY_ID, COLLECTION_ITEMS } from "../museum-catalogue.js";
import { liveTitles, postMuseumNews, recordMuseumEvent, syncMuseum } from "../museum-events.js";
import { BOTTLE_CONFIG, BOTTLE_DISTANCES, LITTER_LINES, cleanBottleText, isBottleDistance } from "../bottles.js";
import { PET_FUND, donationOptions } from "../pet-config.js";
import { formatBeans, salePrice, SALE_PERCENT } from "../store-math.js";
import { buildStoreLinks, renderStoreCard, sellTakenFish, storeUrlFor, type StoreLinks } from "../store.js";
import { nudgeLine } from "../fishing.js";
import { crimeOn, gardenOn, gardenPlotsOn, type FeatureFlags } from "../features.js";
import { PLANTS, PLANT_BY_ID, isDecorative, isPlantId, type PlantType } from "../garden-plants.js";
import { GARDEN_CONFIG, inSeason, isPerennialOrCover, nextPlot } from "../garden-math.js";
import * as gardenLines from "../garden-lines.js";
import type { CommunityView } from "../durable-objects/garden.js";
import { gardenNewsFor, postGardenNews, refreshGardenCard } from "../garden.js";
import {
  FEED_BANNED_LINE,
  FEED_BAN_LINE,
  FEED_LINES,
  FENCE_LINES,
  HOT_LINE,
  IMPOUNDED_REFUSAL,
  IMPOUND_RELEASED_LINE,
  IMPOUND_ROW,
  IMPOUND_STATUS_LINE,
  NOTICE_LINES,
  POISON_LINES,
  SUSPENDED_LINE,
  TIP_ANSWER,
  fillLine,
} from "../warden-lines.js";
import { fenceEager } from "../warden-math.js";
import { postArrest } from "../warden.js";
import { cooldownMessage, feedPetFish, feedPetProduce, giveMedicine, type FeedResult, overfedMessage, postPetEulogies, renderPetView } from "../pet.js";
import { easternMonth, easternMonthRange, formatEasternClock, formatEasternDate } from "../eastern-time.js";
import { nowSec, random } from "../util.js";
import { validateInitData } from "./init-data.js";
import { verifyStoreLink, type StoreOrigin } from "./store-link.js";

// The store page's API (public/app/ is the page; main.ts sends /app/api/* here). Same origin as the page, JSON
// in and out, never cached. Every request carries "Authorization: tma <Telegram.WebApp.initData>", and is checked
// in this order before anything else happens:
//   1. initData's hash (init-data.ts): proves Telegram opened the page for this user, recently.
//   2. start_param, the card's signed link (store-link.ts): says which chat, and that we put it on a card.
//   3. getChatMember: the user is in that chat now, so a forwarded link is no use to an outsider.
//   4. The chat has the store feature on.
// The page never sends a chat id; it only ever comes from the signed link.
//
//   GET  /app/api/state  the player's wallet, bucket (with quotes), gear, goods (items), today's fish price, the pet fund
//                        (null with the pet feature off), and their tide chart (null with fishing off; only the
//                        price unless they have one running), their license (casts today, a suspension), what
//                        they owe the warden, and with poaching on the warden's private words for them only
//                        (the hot line, one-time notices, the nudge) and the tip line. Never heat, tiers or odds
//   GET  /app/api/museum the Museum place's whole page (trophies, collections, records, the leaderboard with its flair, the Black
//                        Book, the evidence room, the junk drawer), loaded the first time the page opens the Museum, and again
//                        after anything that changes it. Settles the museum's backfill and news first. 404 with the museum off.
//                        The state carries only { canDonate } for it (and the "Wanted" marks), so the store loads without it
//   POST /app/api/sell   { fishId } sells that fish, the same take-then-pay as the card's Sell buttons
//   POST /app/api/buy    { item } buys it now (the page asks before it calls this): a gear line's next tier ("rod" | "boat" |
//                        "license" | "cooler"), or any good in ITEMS, routed by its delivery (see buyGood): "worms",
//                        "chart" and "medicine" at the General Store, "mustache" and "rat_poison" at the Black Market (below)
//   POST /app/api/bottle { text, distance: "shore" | "buoys" | "sea" } pays for a message in a bottle and throws it
//                        out to sea (see bottles.ts)
//   POST /app/api/fund   { amount } chips in to the pet fund (see PET_FUND in pet-config.ts); reaching a goal posts a
//                        celebration in the chat
//   POST /app/api/chart  (no body) the same as /buy { item: "chart" }, for pages from before the chart was a good
//   POST /app/api/donate { fishId }, { junkId } or { produceId } gives that fish, piece of junk or piece of produce to the museum (see museum.ts); a
//                        new piece of junk pays JUNK_DONATION_BEANS. Produce needs the garden, not fishing (409 ROTTEN for rotten produce)
//   POST /app/api/flair  { awardId } pins one of the player's trophies next to their name ({ awardId: null } unpins)
//   POST /app/api/junk   { junkId } sells a piece of junk, once the museum's Junk Drawer is done
//   POST /app/api/fence  { fishId } fences one Stash fish at the 🕶️ Black Market: one visit, one warden roll
//   POST /app/api/lace   { fishId } laces a Stash fish with a dose of rat poison (404 unless the Black Market is yours; 409 NO_POISON, ...).
//                        { item: "rat_poison" } on /buy is the dose itself (409 LIMIT once a week)
//   POST /app/api/feed   { fishId, petId } feeds a bucket fish or a Stash fish to a pet (the card's own feed; only an overfed
//                        pet's shout is posted in the chat, and only for a bucket fish). { produceId, petId } feeds a piece of
//                        produce from the garden's pantry (409 WONT_EAT for what pets won't touch)
//   POST /app/api/medicine { petId } gives a sick pet medicine (🫘50; 409 HEALTHY when it doesn't need it). The answer never says what
//                        was wrong. state.pets[].sick is the only sign of it
//   POST /app/api/impound { } pays the impound lot's release fee (🫘 from the wallet, no partial payment) and gets all the gear back
//                        (409 CANT_AFFORD, 409 NOT_IMPOUNDED). While impounded, 409 IMPOUNDED on /buy for any gear line
//   POST /app/api/tip    { userId } calls the warden with a tip on someone on the leaderboard (one a fishing day; 404 with
//                        poaching off). The answer is the same whoever it's on, right or wrong (see callInTip)
//   GET  /app/api/garden the Garden place's whole page: the plot (tiles by index, empty soil unlisted), held seeds, the seed shop
//                        (every plant in catalog order, in season or not, with today's price), the pantry (produce with its band,
//                        the store's price and a pet's food) and the balance. 409 GARDEN_OFF with the garden off. The state
//                        carries only { garden: {} } (the place's pill), so the store loads without it. Every garden POST below
//                        answers { text, garden: <that same body>, trophies }, so the page re-renders from one response
//   POST /app/api/garden/buy     { plant, count: 1-5 } buys seeds, or { plot: true } the next plot size (409 CANT_AFFORD, TOO_MANY,
//                        OUT_OF_SEASON, NOT_NEXT): charged first, refunded if the garden refuses
//   POST /app/api/garden/plant   { idx, plant } plants a held seed on an empty tile (409 OCCUPIED, NO_SEED, OUT_OF_SEASON, OFF_PLOT)
//   POST /app/api/garden/water   { idxs } waters those tiles (1-36 of them; only living planted tiles count)
//   POST /app/api/garden/harvest { idx } picks a ripe plant into the pantry (409 NOT_RIPE, EMPTY)
//   POST /app/api/garden/clear   { idx } pulls up whatever is on the tile (409 EMPTY)
//   POST /app/api/garden/sell    { produceId } sells a piece of produce at its freshness: take, then pay, then give it back on a throw
//   POST /app/api/garden/share   { } posts the plot to the chat as emoji, once a fishing day per person (409 TOO_SOON)
//   Our Community Garden (one shared plot per chat): GET /app/api/garden also carries `community` (the shared plot, its mood and
//                        status lines, the can, the viewer's plant count) and `plotsOpen`; `personal` is the old personal-plot
//                        part (tier, size, nextPlot, canShare, tiles) and is null unless the garden is at its biggest and the
//                        garden_plots switch is on. The personal plant, water, harvest, clear, share and plot-buy answer 409
//                        PLOTS_CLOSED while it is null. Seeds, selling, feeding and donating produce need only the garden.
//   POST /app/api/garden/community/plant    { row, col, plant } (409 OFF_PLOT, OCCUPIED, NOT_ESTABLISHED, IN_GRACE, NO_SEED,
//                        OUT_OF_SEASON, TOO_MANY_PLANTS)
//   POST /app/api/garden/community/water    { tiles?: [{ row, col }] } (at most the can's size; 409 CAN_RESTING, NOTHING_THIRSTY, FULL)
//   POST /app/api/garden/community/harvest  { row, col } (409 NOT_RIPE, EMPTY, FIRST_DIBS)
//   POST /app/api/garden/community/pull     { row, col } (409 EMPTY, NOT_ALLOWED)
//   POST /app/api/garden/community/compost  { row, col, produceId } or { row, col, fishId } (a rotten bucket fish; needs fishing)
//                        (409 NOT_YOURS, GONE, NOT_ROTTEN, OFF_PLOT, FISHING_OFF)
//                        Each answers { text, garden, trophies } like the rest. No soil or health number is ever sent: soil is a band
//                        per tile and the land is a mood. After each, the card's last line is set, the card refreshed and the
//                        garden's news posted (see garden.ts); a read that settled something (a Sunday judgement) does the same.
// The Black Market (state.blackMarket, fence, feed, and the mustache) is only for a viewer who has unlocked it (their first
// poach, with poaching on): anyone else gets null in the state and, from its endpoints, the same 404 as an unknown route.
// A sale, a rod or boat upgrade, a bottle, or a donation also edits the chat's latest /store card (its activity line),
// after the response. A tide chart is private, so it doesn't. Everything a player does here is reported to the museum
// (see museum-events.ts): trophies come back in the response as trophies, for the page's toast, and only chat-wide news
// (a chat-first, a finished collection, the museum opening) is posted to the chat.

const ROUTES: Record<string, { method: "GET" | "POST"; handle: (session: Session, request: Request) => Promise<Response> }> = {
  "/app/api/state": { method: "GET", handle: (session) => getState(session) },
  "/app/api/museum": { method: "GET", handle: (session) => getMuseum(session) },
  "/app/api/sell": { method: "POST", handle: (session, request) => sell(session, request) },
  "/app/api/buy": { method: "POST", handle: (session, request) => buy(session, request) },
  "/app/api/bottle": { method: "POST", handle: (session, request) => throwBottle(session, request) },
  "/app/api/fund": { method: "POST", handle: (session, request) => chipIn(session, request) },
  "/app/api/chart": { method: "POST", handle: (session) => buyGood(session, "chart") },
  "/app/api/donate": { method: "POST", handle: (session, request) => donate(session, request) },
  "/app/api/flair": { method: "POST", handle: (session, request) => pinFlair(session, request) },
  "/app/api/junk": { method: "POST", handle: (session, request) => sellJunk(session, request) },
  "/app/api/lace": { method: "POST", handle: (session, request) => lace(session, request) },
  "/app/api/fence": { method: "POST", handle: (session, request) => fence(session, request) },
  "/app/api/medicine": { method: "POST", handle: (session, request) => medicine(session, request) },
  "/app/api/feed": { method: "POST", handle: (session, request) => feedFish(session, request) },
  "/app/api/tip": { method: "POST", handle: (session, request) => callInTip(session, request) },
  "/app/api/impound": { method: "POST", handle: (session, request) => releaseImpound(session, request) },
  "/app/api/garden": { method: "GET", handle: (session) => getGarden(session) },
  "/app/api/garden/buy": { method: "POST", handle: (session, request) => gardenBuy(session, request) },
  "/app/api/garden/plant": { method: "POST", handle: (session, request) => gardenPlant(session, request) },
  "/app/api/garden/water": { method: "POST", handle: (session, request) => gardenWater(session, request) },
  "/app/api/garden/harvest": { method: "POST", handle: (session, request) => gardenHarvest(session, request) },
  "/app/api/garden/clear": { method: "POST", handle: (session, request) => gardenClear(session, request) },
  "/app/api/garden/sell": { method: "POST", handle: (session, request) => gardenSell(session, request) },
  "/app/api/garden/share": { method: "POST", handle: (session) => gardenShare(session) },
  "/app/api/garden/community/plant": { method: "POST", handle: (session, request) => communityPlant(session, request) },
  "/app/api/garden/community/water": { method: "POST", handle: (session, request) => communityWater(session, request) },
  "/app/api/garden/community/harvest": { method: "POST", handle: (session, request) => communityHarvest(session, request) },
  "/app/api/garden/community/pull": { method: "POST", handle: (session, request) => communityPull(session, request) },
  "/app/api/garden/community/compost": { method: "POST", handle: (session, request) => communityCompost(session, request) },
};

// Plain text for the player: the page shows message as it is.
const MESSAGES = {
  SESSION_EXPIRED: "This store session expired. Close and reopen the store.",
  BAD_SESSION: "Couldn't tell who you are. Close and reopen the store from the store card in your group.",
  LINK_EXPIRED: "This store link expired. Send /store in the chat for a fresh one.",
  BAD_LINK: "This store link isn't valid. Open the store from the store card in your group.",
  NOT_A_MEMBER: "Only members of this chat can use its store.",
  STORE_OFF: "The General Store is turned off in this chat.",
  FISHING_OFF: "Fishing is turned off in this chat, so there's nothing to sell or buy.",
  PET_OFF: "The group pet is turned off in this chat, so there's no pet fund.",
  NO_PETS: "The group pet is turned off in this chat.",
  PET_STALE: "That pet is no longer with us.",
  MUSEUM_OFF: "The museum is closed in this chat.",
  GARDEN_OFF: "The garden is closed in this chat.",
  NOT_YOURS: "That's not your fish.",
  GONE: "That fish is already gone.",
  NOT_FOUND: "There's nothing here.",
  SERVER_ERROR: "Something went wrong. Try again in a minute.",
} as const;

// Everything a route needs once the request has passed all four checks.
interface Session {
  env: Env;
  ctx: ExecutionContext;
  storage: StorageService;
  chatId: number;
  origin: StoreOrigin; // which card the page was opened from (see actionCard)
  user: { id: number; first_name: string };
  fishing: boolean;
  pet: boolean;
  museum: boolean;
  garden: boolean; // gardenOn: the Garden place is live in this chat
  crime: boolean; // crimeOn: the warden, the Stash and the black market are live in this chat
  flags: FeatureFlags; // everything above came from these (liveTitles reads them too)
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

function fail(status: number, error: string, message: string, headers?: Record<string, string>): Response {
  return json(status, { error, message }, headers);
}

export async function handleStoreApi(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { pathname } = new URL(request.url);
  const route = ROUTES[pathname];
  if (!route) {
    return notFound();
  }
  if (request.method !== route.method) {
    return fail(405, "METHOD_NOT_ALLOWED", `Use ${route.method} for this.`, { Allow: route.method });
  }
  try {
    const session = await authenticate(request, env, ctx);
    return session instanceof Response ? session : await route.handle(session, request);
  } catch (err) {
    console.error("store api failed", request.method, pathname, err);
    return fail(500, "SERVER_ERROR", MESSAGES.SERVER_ERROR);
  }
}

// The four checks, in order. Returns the error response for the first one that fails.
async function authenticate(request: Request, env: Env, ctx: ExecutionContext): Promise<Session | Response> {
  const now = nowSec();

  const auth = request.headers.get("Authorization") ?? "";
  const initData = auth.startsWith("tma ") ? auth.slice("tma ".length) : null;
  const validated = initData ? await validateInitData(initData, env.BOT_TOKEN, now) : null;
  if (!validated?.ok) {
    return validated?.reason === "EXPIRED"
      ? fail(401, "SESSION_EXPIRED", MESSAGES.SESSION_EXPIRED)
      : fail(401, "BAD_SESSION", MESSAGES.BAD_SESSION);
  }
  const { user, startParam } = validated;

  const link = startParam === null ? null : await verifyStoreLink(startParam, env.BOT_TOKEN, now);
  if (!link?.ok) {
    return link?.reason === "EXPIRED" ? fail(401, "LINK_EXPIRED", MESSAGES.LINK_EXPIRED) : fail(403, "BAD_LINK", MESSAGES.BAD_LINK);
  }
  const { chatId, origin } = link;

  if (!(await isMember(env, chatId, user.id))) {
    return fail(403, "NOT_A_MEMBER", MESSAGES.NOT_A_MEMBER);
  }

  const storage = buildStorage(env);
  const features = await storage.getChatFeatures(chatId);
  if (!features.store.enabled) {
    return fail(403, "STORE_OFF", MESSAGES.STORE_OFF);
  }

  return {
    env,
    ctx,
    storage,
    chatId,
    origin,
    user: { id: user.id, first_name: user.first_name },
    fishing: features.fishing.enabled,
    pet: features.pet.enabled,
    museum: features.museum.enabled,
    garden: gardenOn(features),
    crime: crimeOn(features),
    flags: features,
  };
}

// Telegram refusing the lookup (user or chat not found, bot no longer in the chat) counts as not a member; anything
// else (a network failure) is thrown and becomes a 500. A /store card in the bot's private chat with someone has
// that person's id as its chat id, and they're the only member.
async function isMember(env: Env, chatId: number, userId: number): Promise<boolean> {
  if (chatId === userId) {
    return true;
  }
  try {
    const member = await new Api(env.BOT_TOKEN).getChatMember(chatId, userId);
    return (
      member.status === "creator" ||
      member.status === "administrator" ||
      member.status === "member" ||
      (member.status === "restricted" && member.is_member)
    );
  } catch (err) {
    if (err instanceof GrammyError) {
      console.error("store api getChatMember refused", chatId, userId, err.description);
      return false;
    }
    throw err;
  }
}

async function getState(session: Session): Promise<Response> {
  const { storage, chatId, user, fishing, pet, crime } = session;
  // With fishing on, not just poaching: a suspension still holds the license to 1 cast if crime is switched off.
  const wardenViewLook = fishing ? storage.getWardenView(chatId, user.id) : Promise.resolve(null);
  const [card, wallet, held, bottlesOut, fund, chartUntil, angler, prices, museumCases, wardenView, notices, leaderboard, lot] = await Promise.all([
    storage.getStoreCard(chatId),
    storage.getWallet(chatId, user.id),
    fishing ? storage.getFishBucket(chatId, user.id, "legal") : Promise.resolve([]),
    fishing ? storage.countBottlesInWater(chatId, user.id) : Promise.resolve(0),
    pet ? storage.getPetFund(chatId) : Promise.resolve(null),
    fishing ? storage.getChartUntil(chatId, user.id) : Promise.resolve(null),
    fishing ? storage.getAnglerStatus(chatId, user.id) : Promise.resolve(null),
    storage.getStorePerkPrices(chatId),
    // Only the museum's cases, for the "Wanted" marks: the Museum place loads the rest itself (see getMuseum).
    session.museum ? storage.getMuseumCases(chatId) : Promise.resolve(null),
    wardenViewLook,
    // Marks them seen: the page shows each notice once.
    crime ? storage.takeWardenNotices(chatId, user.id) : Promise.resolve([]),
    // The tip line's names: the same leaderboard the tip itself is checked against (see Fishing.tip).
    crime ? storage.getFishingLeaderboard(chatId) : Promise.resolve(null),
    // The impound lot: null unless this viewer's gear is towed (wallet.gear is then all tier 0; lot.owned is what they get back).
    fishing ? storage.getImpound(chatId, user.id) : Promise.resolve(null),
  ]);
  const fishedToday = crime ? new Set(await storage.getAnglersFishedToday(chatId)) : new Set<number>();
  // The living pets a fish can be fed to ([] with the pet feature off): the General Store's and the Stash's feed chips.
  const pets = pet ? await livingPets(session) : [];
  const [quotes, freshness, blackMarket, inventory] = await Promise.all([
    held.length > 0 ? storage.quoteFishes(chatId, user.id, held, { kind: "store" }) : Promise.resolve([]),
    held.length > 0 ? storage.getFishFreshness(chatId, user.id, held.map((fish) => fish.caughtAt)) : Promise.resolve([]),
    crime && wardenView?.unlocked ? blackMarketJson(session, wardenView) : Promise.resolve(null),
    storage.getInventory(chatId, user.id),
  ]);
  // The museum's candidates are the bucket plus, for a viewer with the Black Market, the Stash: the curator doesn't ask
  // questions, so a Stash fish is wanted (and donated) like any other. Only ever the viewer's own, so nothing leaks.
  // A laced fish can't be donated, so it's never wanted.
  const candidates = [...held, ...(blackMarket?.stash.filter((fish) => !fish.laced) ?? [])];
  const wanted = museumCases ? wantedFish(candidates, museumCases) : new Set<number>();
  const bucket = held.map((fish, i) => ({
    id: fish.id,
    species: fish.species,
    emoji: fish.emoji,
    weight: fish.weight,
    quote: quotes[i] ?? 0,
    daysHeld: Math.round(fish.daysHeld * 10) / 10,
    fresh: freshness[i]?.band ?? "fresh",
    // The museum would take it: it fills an empty case, or beats the one on display (only the best of each species).
    wanted: wanted.has(fish.id),
  }));
  // A tier's own pitch (the license's casts) beats the line's.
  const gear = (["rod", "boat", "license", "cooler"] as const satisfies GearLine[]).map((line) => {
    const { emoji, pitch, tiers } = GEAR_LINES[line];
    // Impounded: the owned tier's name with the lot's sub, and no upgrade offer (a buy is refused until the gear is out).
    if (lot) {
      return { line, emoji, current: (tiers[lot.owned[line]] ?? tiers[0]!).name, next: null, sub: IMPOUND_ROW.gearSub };
    }
    const tier = wallet.gear[line];
    const next = tiers[tier + 1];
    return {
      line,
      emoji,
      current: (tiers[tier] ?? tiers[0]!).name,
      next: next ? { name: next.name, ...priced(next.price, card.sale), pitch: next.pitch ?? pitch } : null,
    };
  });
  // The license's legal casts today and how many this player has used: 1 while suspended, whatever the tier (the cast
  // enforces it; see Fishing.cast). Nothing about it is ever shown in the chat.
  const suspendedUntilDay = wardenView?.suspendedUntilDay ?? null;
  const casts = legalCastsToday(licenseCasts(wallet.gear), suspendedUntilDay !== null);
  // The viewer's own status lines, at the top of the store: a suspension (shown even with crime off, as it still holds the
  // license to 1 cast) and, with crime on, a running feed ban. Nobody else's state carries them.
  const suspendedDay = angler && suspendedUntilDay !== null ? suspensionEnd(suspendedUntilDay, angler.dayNumber) : null;
  const status = [
    ...(suspendedDay !== null ? [fillLine(SUSPENDED_LINE, { day: suspendedDay })] : []),
    ...(crime && wardenView?.feedBannedUntil != null && wardenView.feedBannedUntil > nowSec()
      ? [fillLine(FEED_BANNED_LINE, { date: formatEasternDate(wardenView.feedBannedUntil) })]
      : []),
    ...(lot ? [IMPOUND_STATUS_LINE] : []),
  ];
  return json(200, {
    status,
    // The impound lot's row at the top of the Gear section, or null: the release fee (never on sale), and its words.
    impound: lot ? { fee: lot.fee, emoji: "🚚", title: IMPOUND_ROW.title, sub: IMPOUND_ROW.sub } : null,
    origin: session.origin,
    firstName: user.first_name,
    balance: wallet.balance,
    fishing,
    price: { perLb: card.fish.perLb, yesterdayPerLb: card.fish.yesterdayPerLb },
    // The species of the day (shown as "Buying salmon today"); its multiplier is never sent.
    demand: card.demand,
    bucket,
    // The rod, boat, license and cooler lines only: worms and the tide chart are goods (items).
    gear,
    // atLimit is the only thing the page learns about the player's own bottles: there's no history, by design.
    bottles: {
      ...priced(BOTTLE_CONFIG.PRICE, card.sale),
      maxChars: BOTTLE_CONFIG.MAX_CHARS,
      maxLines: BOTTLE_CONFIG.MAX_LINES,
      atLimit: bottlesOut >= BOTTLE_CONFIG.MAX_IN_WATER,
      // No hint (the wash-up ranges) on purpose: how long a throw takes is part of the mystery.
      distances: Object.entries(BOTTLE_DISTANCES).map(([id, { emoji, label }]) => ({ id, emoji, label })),
    },
    petFund: fund ? petFundJson(fund) : null,
    // The running chart's contents (its row to buy it is in items).
    tideChart: angler ? tideChartJson(session, chartUntil, angler, card.sale && ITEMS.chart.onSale, prices.items.chart) : null,
    sale: card.sale ? { discount: SALE_PERCENT } : null,
    // suspendedUntil: the day a suspension ends (see suspensionEnd), or null. null with fishing off.
    license: angler
      ? {
          casts,
          used: Math.min(angler.castsMine, casts),
          suspendedUntil: suspendedUntilDay !== null ? suspensionEnd(suspendedUntilDay, angler.dayNumber) : null,
        }
      : null,
    // When the next fishing day starts (sunrise where the chat fishes): fresh casts, new prices, a new tide. castToday:
    // this player has already used every legal cast today. null with fishing off.
    day: angler ? { nextAt: angler.nextDayAt, castToday: angler.castsMine >= casts } : null,
    // Whether there's a Museum place, and whether it takes donations (the "Wanted" marks); the place itself is GET /app/api/museum.
    museum: museumCases ? { canDonate: fishing || session.garden } : null,
    // The Garden place is there (its pill) when the garden is on; the place loads GET /app/api/garden itself.
    garden: session.garden ? {} : null,
    // "garden" when the page was opened from the /garden card, so it lands on the Garden place.
    openOn: session.garden && session.origin === "garden" ? "garden" : null,
    // The warden, for this viewer only, with poaching on (null, [] and null otherwise). Never heat, tiers or odds: only the
    // hot line while they're watched, their one-time notices, and the nudge line they got on /fish today.
    ...wardenJson(session, crime ? wardenView : null, notices, angler),
    // The 🕶️ Black Market, only for a viewer who has unlocked it, with poaching on; null for everyone else.
    blackMarket: blackMarket ? { ...blackMarket, stash: blackMarket.stash.map((fish) => ({ ...fish, wanted: wanted.has(fish.id) })) } : null,
    // The living pets a bucket or Stash fish can be fed to, for both the General Store and the Black Market.
    // sick: the card's "🤢 Sick", for sick and poisoned alike. The real status never leaves the server.
    pets: pets.map(({ id, name, emoji, status }) => ({ id, name, emoji, sick: status !== "healthy" })),
    items: itemsJson(session, {
      onSale: card.sale,
      prices: prices.items,
      unlocked: blackMarket !== null,
      inventory,
      chartUntil,
      mustacheLeft: wardenView?.mustacheLeft ?? 0,
    }),
    // The 📞 tip line, for everyone while crime is on; null otherwise.
    tipLine: leaderboard && wardenView ? tipLineJson(user.id, leaderboard, wardenView, fishedToday) : null,
  });
}

// GET /app/api/museum: the Museum place's page, as the state used to carry it. The sync goes first, so a chat opening its
// museum for the first time sees its backfilled trophies; its news is posted after the response.
async function getMuseum(session: Session): Promise<Response> {
  const { storage, chatId, user, fishing, crime } = session;
  if (!session.museum) {
    return notFound();
  }
  await syncMuseum(storage, chatId);
  const wardenView = fishing ? await storage.getWardenView(chatId, user.id) : null;
  const [sources, held, stash, prices] = await Promise.all([
    museumSources(session, Promise.resolve(wardenView)),
    fishing ? storage.getFishBucket(chatId, user.id, "legal") : Promise.resolve([]),
    // The curator doesn't ask questions: a Stash fish is wanted like any other, for a viewer with the Black Market.
    crime && wardenView?.unlocked ? storage.getFishBucket(chatId, user.id, "poached").then((fish) => fish.filter((f) => !f.laced)) : Promise.resolve([]),
    storage.getStorePerkPrices(chatId),
  ]);
  return json(200, museumJson(session, sources, [...held, ...stash], prices.junk));
}

// The page's tipLine block. open: the viewer is on the leaderboard and hasn't called today; reason: why not, when it's
// closed. candidates: everyone else on the leaderboard, by name: those who cast this fishing day first (already public in
// the chat), then the rest, each group alphabetical by name (case-insensitive). Nothing else in it says anything about them (whether they're
// watched, or tipped on), or about the viewer's own past tips.
function tipLineJson(viewerId: number, leaderboard: FishingLeaderboard, view: WardenView, fishedToday: Set<number>) {
  const onBoard = leaderboard.entries.some((entry) => entry.userId === viewerId);
  const others = leaderboard.entries.filter((entry) => entry.userId !== viewerId);
  const reason = !onBoard ? "NOT_ON_LEADERBOARD" : view.tippedToday ? "TIPPED_TODAY" : null;
  return {
    open: reason === null,
    reason,
    candidates: others
      .map((entry) => ({ id: entry.userId, name: entry.firstName, fishedToday: fishedToday.has(entry.userId) }))
      .sort((a, b) => Number(b.fishedToday) - Number(a.fishedToday) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" })),
  };
}

// The page's blackMarket block, for a viewer who has unlocked it. The heat prices the Stash and picks the "eager" line, and
// never leaves the server. Each quote is that fish fenced on its own at today's demand: every fish fenced steps the demand
// down, so fencing several can come to less than the quotes added up. The page shows no total for that reason.
async function blackMarketJson(session: Session, view: WardenView) {
  const { storage, chatId, user } = session;
  const [stash, demand] = await Promise.all([storage.getFishBucket(chatId, user.id, "poached"), storage.getFenceDemand(chatId)]);
  const [quotes, freshness] =
    stash.length > 0
      ? await Promise.all([
          storage.quoteFishes(chatId, user.id, stash, { kind: "fence", heat: view.heat }),
          storage.getFishFreshness(chatId, user.id, stash.map((fish) => fish.caughtAt)),
        ])
      : [[], []];
  return {
    stash: stash.map((fish, i) => ({
      id: fish.id,
      species: fish.species,
      emoji: fish.emoji,
      weight: fish.weight,
      // A laced fish can only be fed: no quote, never held (and the fence refuses it anyway).
      quote: fish.laced ? 0 : (quotes[i] ?? 0),
      daysHeld: Math.round(fish.daysHeld * 10) / 10,
      fresh: freshness[i]?.band ?? "fresh",
      held: fish.laced ? false : fish.held, // too hot to fence (see fenceHolds); the page says so and shows no Fence chip
      laced: fish.laced, // only ever in the viewer's own block
    })),
    lines: [...(fenceEager(view.heat) ? [FENCE_LINES.eager] : []), ...(demand < 1 ? [FENCE_LINES.slow] : [])],
  };
}

// The page's goods list, from the item registry: General Store goods (each listed only with the feature it needs on: worms and the
// tide chart need fishing, medicine the pet) for everyone, Black Market goods only for an unlocked viewer. Each row:
//   { id, emoji, name, blurb, place, price, fullPrice?, delivery, held, heldLine, nextAt, full? }
// price: today's, after the museum's perks and any sale (fullPrice: before the sale, only on a sale day). held: what the viewer has
// now (a held good's count, the chart's whole days left or null when it isn't running, the mustache's messages left); heldLine:
// the row's own line for it ("3 held", "5 held · full", "2 doses held", "5 days left", "5 messages left"), null when nothing is
// held. nextAt: the date a limited good can be bought again, only while that's still ahead. full: only on a good with a cap,
// true when the cap is reached (the buy is refused, so the page disables it).
function nextBuyDate(item: ItemDef, lastBought: number | null): string | null {
  if (lastBought === null || item.everyDays === null) {
    return null;
  }
  const at = lastBought + item.everyDays * 86400;
  return at > nowSec() ? formatEasternDate(at) : null;
}

function itemsJson(
  session: Session,
  input: {
    onSale: boolean;
    prices: Record<ItemId, number>;
    unlocked: boolean;
    inventory: Partial<Record<StockItemId, InventoryRow>>;
    chartUntil: number | null;
    mustacheLeft: number;
  }
) {
  const now = nowSec();
  const listed = (item: ItemDef) =>
    item.place === "black_market" ? input.unlocked : item.needs === "fishing" ? session.fishing : item.needs === "pet" ? session.pet : true;
  return Object.values(ITEMS)
    .filter(listed)
    .map((item) => {
      const row = item.delivery === "inventory" ? input.inventory[item.id as StockItemId] : undefined;
      const held =
        item.delivery === "inventory"
          ? (row?.count ?? 0)
          : item.delivery === "pass"
            ? input.chartUntil !== null && input.chartUntil > now
              ? daysLeft(input.chartUntil, now)
              : null
            : input.mustacheLeft;
      return {
        id: item.id,
        emoji: item.emoji,
        name: item.name,
        blurb: item.blurb,
        place: item.place,
        ...priced(input.prices[item.id], input.onSale && item.onSale),
        delivery: item.delivery,
        held,
        heldLine: heldLine(item, held),
        nextAt: nextBuyDate(item, row?.lastBoughtAt ?? null),
        ...(item.maxHeld !== undefined && { full: (held ?? 0) >= item.maxHeld }),
      };
    });
}

// The chat's living pets. The look settles them, so it can find one died since anyone last looked: its eulogy comes back
// exactly once, and goes to the chat after the response, as /pet would post it.
async function livingPets(session: Session): Promise<PetStatus[]> {
  const { pets, eulogies } = await session.storage.getPet(session.chatId);
  postEulogies(session, eulogies);
  return pets;
}

function postEulogies(session: Session, eulogies: PetEulogy[]) {
  if (eulogies.length === 0) {
    return;
  }
  const { env, ctx, chatId } = session;
  ctx.waitUntil(postPetEulogies(new Api(env.BOT_TOKEN), session.storage, chatId, eulogies).catch((err) => console.error("eulogy post failed", chatId, err)));
}

// The viewer's warden view when the Black Market is theirs (poaching on, and they've unlocked it), else null. Every
// black-market endpoint checks this first, before even reading the body, and answers null with notFound().
async function marketView(session: Session): Promise<WardenView | null> {
  if (!session.crime) {
    return null;
  }
  const view = await session.storage.getWardenView(session.chatId, session.user.id);
  return view.unlocked ? view : null;
}

// Exactly what an unknown route answers.
function notFound(): Response {
  return fail(404, "NOT_FOUND", MESSAGES.NOT_FOUND);
}

// The page's warden blocks. view is null with poaching off.
function wardenJson(
  session: Session,
  view: WardenView | null,
  notices: WardenNoticeRow[],
  angler: AnglerStatus | null
): { warden: { line: string } | null; notices: string[]; nudge: string | null } {
  if (!view || !angler) {
    return { warden: null, notices: [], nudge: null };
  }
  const { chatId, user } = session;
  return {
    warden: view.watched ? { line: HOT_LINE } : null,
    notices: notices.map(({ kind, amount, detail }) =>
      fillLine(NOTICE_LINES[kind], { amount: (amount ?? 0).toLocaleString("en-US"), fish: detail ?? "fish" })
    ),
    // The same line the /fish reply showed (see nudgeLine).
    nudge: view.nudgedToday ? nudgeLine(chatId, user.id, angler.dayNumber) : null,
  };
}

// When a suspension ends: untilDay is the first fishing day with the full license back. Its weekday ("Fri") within the
// coming week, else its date ("Dec 21"), since a bare weekday a few weeks out would read as this week's.
function suspensionEnd(untilDay: number, today: number): string {
  if (untilDay - today <= 6) {
    return weekdayOf(untilDay);
  }
  return new Date(untilDay * 86_400_000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

// The 🚨 crime blotter (see Fishing.crimeBlotter): this Eastern month's and all-time totals, with the beans collected in fines
// from the Store DO, the hottest tier anyone reached this month by name, and last month's Public Enemy as a breakdown with no
// name. { month, allTime: { poached, stolen, arrests, getaways, tips, fines }, hottestTier, publicEnemy }.
async function crimeBlotter(storage: StorageService, chatId: number) {
  const thisMonth = easternMonth(nowSec());
  const { from, to } = easternMonthRange(thisMonth);
  const [blotter, fines] = await Promise.all([
    storage.getCrimeBlotter(chatId, thisMonth),
    storage.getFinesCollected(chatId, from.getTime() / 1000, to.getTime() / 1000),
  ]);
  return {
    month: { ...blotter.month, fines: fines.month },
    allTime: { ...blotter.allTime, fines: fines.allTime },
    hottestTier: blotter.hottestTier,
    publicEnemy: blotter.publicEnemy,
  };
}

// How many seized fish the 🗄️ Evidence room shows, newest first.
const EVIDENCE_ROOM_LIMIT = 50;

// Everything the Museum place needs from the DOs, fetched at once. wardenView: the viewer's own (getState's look), which
// decides whether their case includes the lawless group: only once they've unlocked the Black Market. live: the live
// titles (🦹 Most Wanted), for their case and the leaderboard's flair. The 🚨 Crime blotter and 🗄️ Evidence room are public,
// with poaching on.
async function museumSources(session: Session, wardenView: Promise<WardenView | null>) {
  const { storage, chatId, user, fishing, crime } = session;
  const [view, live] = await Promise.all([wardenView, liveTitles(storage, chatId, session.flags)]);
  // The viewer's held produce, for the Harvest Basket's "wanted" marks (rotten produce is never wanted: the curator won't take it).
  const produce = session.garden ? await pantryOf(session) : [];
  const [state, records, seen, junk, leaderboard, blotter, evidence] = await Promise.all([
    storage.getMuseumState(chatId, user.id, { lawless: view?.unlocked ?? false, live }),
    fishing ? storage.getSpeciesRecords(chatId) : Promise.resolve([]),
    // The field guide's own count: every catch, poached or legal.
    fishing ? storage.getSpeciesSeen(chatId) : Promise.resolve([]),
    fishing ? storage.getHeldJunk(chatId, user.id) : Promise.resolve([]),
    fishing ? storage.getFishingLeaderboard(chatId) : Promise.resolve(null),
    crime ? crimeBlotter(storage, chatId) : Promise.resolve(null),
    crime ? storage.getEvidenceRoom(chatId, EVIDENCE_ROOM_LIMIT) : Promise.resolve([]),
  ]);
  const flair =
    leaderboard && leaderboard.entries.length > 0 ? await storage.getMuseumFlair(chatId, leaderboard.entries.map((e) => e.userId), live) : {};
  return { state, records, seen, junk, leaderboard, flair, blotter, evidence, produce };
}

type MuseumSources = Awaited<ReturnType<typeof museumSources>>;

// The ids of the bucket fish the museum would take: for each species, the heaviest one held, if its case is empty or
// holds a lighter fish.
function wantedFish(held: { id: number; species: string; weight: number }[], cases: MuseumCase[]): Set<number> {
  const onDisplay = new Map(cases.filter((c) => c.kind === "fish").map((c) => [c.item, c.weight ?? 0]));
  const best = new Map<string, { id: number; weight: number }>();
  for (const fish of held) {
    const current = best.get(fish.species);
    if (!current || fish.weight > current.weight) {
      best.set(fish.species, { id: fish.id, weight: fish.weight });
    }
  }
  const wanted = new Set<number>();
  for (const [species, fish] of best) {
    const shown = onDisplay.get(species);
    if (CATALOGUE_BY_ID.has(species) && (shown === undefined || fish.weight > shown)) {
      wanted.add(fish.id);
    }
  }
  return wanted;
}

// The page's museum block (see docs/museum-plan.md). Each case says which of the player's own fish or junk would go in
// it (wanted), so the page can offer the donation. Undiscovered species keep their name and emoji to themselves.
function museumJson(session: Session, sources: MuseumSources, held: { id: number; species: string; weight: number }[], junkPrice: number | null) {
  const { state, records, seen, junk, leaderboard, flair, blotter, evidence, produce } = sources;
  const cases = new Map(state.cases.map((c) => [c.item, c]));
  const completed = new Set(state.completed.map((c) => c.id));
  const wanted = wantedFish(held, state.cases);
  const wantedBySpecies = new Map(held.filter((f) => wanted.has(f.id)).map((f) => [f.species, f.id]));
  const junkByItem = new Map<string, number>();
  for (const piece of junk) {
    if (!cases.has(piece.item) && !junkByItem.has(piece.item)) {
      junkByItem.set(piece.item, piece.id);
    }
  }
  // Produce works like junk: the first fresh-enough piece of each plant whose case is empty.
  const produceByPlant = new Map<string, number>();
  for (const piece of produce) {
    if (!piece.rotten && !cases.has(piece.plant) && !produceByPlant.has(piece.plant)) {
      produceByPlant.set(piece.plant, piece.id);
    }
  }
  const seenBySpecies = new Map(seen.map((s) => [s.species, s.caught]));
  return {
    canDonate: session.fishing || session.garden,
    // What a new piece of junk pays its donor (the donate button says so).
    junkReward: JUNK_DONATION_BEANS,
    legendRoyalty: MUSEUM_PERKS.LEGEND_ROYALTY,
    holderBonusPercent: Math.round((MUSEUM_PERKS.HOLDER_SALE_BONUS - 1) * 100),
    // group is "lawless" for the lawless trophies: the whole group for a viewer who has unlocked the Black Market, else only
    // the ones they've earned (see Museum.trophyCase). They can be pinned: the pinned emoji is the one way anyone else sees one.
    trophies: state.trophies.map(({ id, emoji, name, blurb, earned, earnedAt, detail, secret, takenBy, title, group }) => ({
      id,
      emoji,
      name,
      blurb,
      earned,
      earnedAt,
      detail,
      secret,
      takenBy,
      title,
      group,
    })),
    // 🚨 The crime blotter: anonymous chat-wide totals, never a name (null with poaching off); 🗄️ fish the warden seized,
    // newest first, with who they were seized from (public, and [] with poaching off).
    blotter,
    evidence: evidence.map((e) => ({ species: e.species, emoji: e.emoji, weight: e.weight, from: e.fromName, at: e.seizedAt })),
    pinned: state.pinned,
    collections: COLLECTION_ITEMS.map(({ collection, items }) => ({
      id: collection.id,
      emoji: collection.emoji,
      name: collection.name,
      reward: collection.reward,
      completed: completed.has(collection.id),
      filled: items.filter((item) => cases.has(item)).length,
      total: items.length,
      cases: items.map((item) => {
        const entry = CATALOGUE_BY_ID.get(item)!;
        const shown = cases.get(item);
        return {
          item,
          kind: entry.kind,
          emoji: entry.emoji,
          label: caseLabel(entry),
          filled: shown !== undefined,
          weight: shown?.weight ?? null,
          caughtBy: shown?.caughtByName ?? null,
          donor: shown?.donorName ?? null,
          wanted: (entry.kind === "fish" ? wantedBySpecies.get(item) : entry.kind === "produce" ? produceByPlant.get(item) : junkByItem.get(item)) ?? null,
        };
      }),
    })),
    // Newest record first (see Fishing.speciesRecords); the page shows the latest few and expands to the rest.
    records: records.map((r) => ({ species: r.species, emoji: r.emoji, weight: r.weight, by: r.firstName, at: r.caughtAt })),
    guide: SPECIES_CATALOGUE.map((entry) => {
      // "Seen in this lake": any catch discovers a species, a poached or stolen one included.
      const caught = seenBySpecies.get(entry.id);
      return caught
        ? { discovered: true, name: entry.id, emoji: entry.emoji, caught, range: weightRangeLabel(entry) }
        : { discovered: false, name: null, emoji: null, caught: 0, range: weightRangeLabel(entry) };
    }),
    leaderboard: leaderboard
      ? {
          windowDays: leaderboard.windowDays,
          entries: leaderboard.entries.map((e) => ({
            name: e.firstName,
            flair: flair[e.userId] ?? null,
            species: e.species,
            emoji: e.emoji,
            weight: e.weight,
            me: e.userId === session.user.id,
          })),
        }
      : null,
    junk: junk.map((piece) => ({
      id: piece.id,
      emoji: piece.emoji,
      label: caseLabel(CATALOGUE_BY_ID.get(piece.item) ?? { id: piece.item, emoji: piece.emoji, kind: "junk", tier: "junk", minLb: 0, maxLb: 0 }),
      wanted: junkByItem.get(piece.item) === piece.id,
      sellPrice: junkPrice,
    })),
  };
}

// A purchasable price for the page: price is what it costs today, and on a sale day fullPrice is the normal price
// (for the struck-through display). The Store DO applies the same discount when the purchase actually happens.
function priced(price: number, onSale: boolean): { price: number; fullPrice?: number } {
  return onSale ? { price: salePrice(price, true), fullPrice: price } : { price };
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
// A fishing day's weekday ("Thu"), from its date: day 0 of the epoch was a Thursday.
const weekdayOf = (dayNumber: number) => WEEKDAYS[new Date(dayNumber * 86_400_000).getUTCDay()]!;
const SPOT_METER: Record<SpotRest, number> = { fished_out: 0, overfished: 1, recovering: 2, almost: 3, rested: 4 };
// Days of rest that make a spot fully rested (spotRest's "rested").
const RESTED_AFTER_DAYS = 4;

// The page's tideChart block. Without a chart running it's only the price and days, so the forecast, the spot, and
// the lake never leave the server unpaid for.
// price: today's price before any sale (the museum's Mid-Water perk can lower it).
function tideChartJson(session: Session, chartUntil: number | null, angler: AnglerStatus, onSale: boolean, price: number) {
  const days = ITEMS.chart.perBuy;
  const pricing = priced(price, onSale);
  const now = nowSec();
  if (chartUntil === null || chartUntil <= now) {
    return { ...pricing, days, active: false };
  }
  // Today's fishing day comes from the Fishing DO, which knows the chat's location (the day turns over at sunrise).
  const { dayNumber } = angler;
  const forecast = tideForecast(session.env.TIDE_SECRET, session.chatId, dayNumber);
  // The next outing's rest as of now (a big outing lately takes some off), so the spot and the ★ match the cast.
  const { restDays, castsMine, castsToday } = angler;
  const best = bestCastDay(forecast, restDays, castsMine > 0);
  const rest = spotRest(restDays);
  return {
    ...pricing,
    days,
    active: true,
    until: chartUntil,
    daysLeft: daysLeft(chartUntil, now),
    forecast: forecast.map((day, i) => ({ weekday: weekdayOf(day.dayNumber), tide: day.tide, exact: day.exact, best: i === best })),
    spot: {
      rest,
      meter: SPOT_METER[rest],
      restedOn: restDays === null || restDays >= RESTED_AFTER_DAYS ? null : weekdayOf(dayNumber + Math.ceil(RESTED_AFTER_DAYS - restDays)),
    },
    lake: lakeTier(castsToday),
  };
}

// Whole days left on a chart, rounded up, so a chart bought just now says the full 7.
function daysLeft(until: number, now: number): number {
  return Math.ceil((until - now) / 86_400);
}

// The page's petFund block: the fund's status plus the amounts it offers. goal is null once every slot is unlocked.
function petFundJson(fund: PetFundStatus) {
  const { raised, goal, slots, maxSlots, livingPets } = fund;
  return { raised, goal, slots, maxSlots, livingPets, options: [...donationOptions(slots)] };
}

// The body as a JSON object, or null if it isn't one.
async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// Same order as StoreComposer.sellCaught: take the fish out of the bucket (marked sold), pay for it, and put it
// back if the payout fails, so a broken sale never just eats someone's fish.
async function sell(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const fishId = body?.fishId;
  if (typeof fishId !== "number" || !Number.isSafeInteger(fishId) || fishId <= 0) {
    return fail(400, "BAD_REQUEST", "Pick a fish to sell.");
  }
  const { storage, chatId, user } = session;
  if (!session.fishing) {
    return fail(409, "FISHING_OFF", MESSAGES.FISHING_OFF);
  }

  // A poached fish (never in the page's bucket) answers GONE, like any fish that isn't there.
  const taken = await storage.takeFishById(chatId, user.id, fishId, "store", "sold", "legal");
  if (!taken.ok) {
    return taken.reason === "NOT_YOURS" ? fail(403, "NOT_YOURS", MESSAGES.NOT_YOURS) : fail(409, "GONE", MESSAGES.GONE);
  }
  const { fish } = taken;
  // The sale and its museum news are the same flow as the /fish Sell button (sellTakenFish); here the trophies go in the
  // response and the chat-wide posts go out after it.
  const { sale, news } = await sellTakenFish(storage, chatId, user, fish, {
    random: false,
    record: (event) => recordMuseumEvent(storage, chatId, { ...event, userId: user.id, firstName: user.first_name } as MuseumEvent, session.museum),
  });
  postToChat(session, news.posts);
  refreshLatestStoreCard(session);
  const trophies = news.earned.map(({ emoji, name }) => ({ emoji, name }));
  return json(200, {
    amount: sale.amount,
    balance: sale.balance,
    fish: { species: fish.species, emoji: fish.emoji, weight: fish.weight },
    trophies,
  });
}

async function buy(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const item = body?.item;
  if (isItemId(item)) {
    return buyGood(session, item);
  }
  if (item !== "rod" && item !== "boat" && item !== "license" && item !== "cooler") {
    return fail(400, "BAD_REQUEST", "That's not something the store sells.");
  }
  const { storage, chatId, user } = session;
  if (!session.fishing) {
    return fail(409, "FISHING_OFF", MESSAGES.FISHING_OFF);
  }

  const result = await storage.buyStoreGear(chatId, { userId: user.id, firstName: user.first_name, item: item satisfies GearLine });
  if (result.kind !== "BOUGHT") {
    return fail(409, result.kind, buyRefusal(result));
  }
  // Only a rod or boat upgrade is news on the card (see Store.card): licenses and coolers never show there.
  if (item === "rod" || item === "boat") {
    refreshLatestStoreCard(session);
  }
  const trophies = await reportToMuseum(session, {
    kind: "buy",
    item,
    onSale: result.onSale,
    rod: result.gear.rod,
    boat: result.gear.boat,
  });
  return json(200, { name: result.name, price: result.price, balance: result.balance, trophies });
}

// Every good in ITEMS, routed by its delivery: a Black Market good is 404 unless the market is the viewer's, a General Store
// good is refused while the feature it needs is off, an "effect" (the mustache) is the Worker's debit and then the hand-over,
// and a held good or the chart pass is one Store DO step (buyHeld).
async function buyGood(session: Session, item: ItemId): Promise<Response> {
  const def = ITEMS[item];
  if (def.place === "black_market" && !(await marketView(session))) {
    return notFound();
  }
  if (def.needs === "fishing" && !session.fishing) {
    return fail(409, "FISHING_OFF", MESSAGES.FISHING_OFF);
  }
  if (def.needs === "pet" && !session.pet) {
    return fail(409, "PET_OFF", MESSAGES.NO_PETS);
  }
  switch (def.delivery) {
    case "effect":
      return buyMustache(session);
    case "inventory":
    case "pass":
      return buyHeld(session, item as BuyableItemId); // every good that isn't an effect is a BuyableItemId
  }
}

// A 🥸 fake mustache, from the Black Market (buyGood has checked it's the viewer's): pay first (never on sale), then add its
// messages to the warden's count, and give the beans back if that fails, like throwBottle. Buying never rolls, and more stacks.
// mustache: how many messages it now covers.
async function buyMustache(session: Session): Promise<Response> {
  const { storage, chatId, user } = session;
  const { name, price, perBuy: messages } = ITEMS.mustache;
  const purchase = { userId: user.id, firstName: user.first_name, amount: price, source: "mustache", label: name };
  const charged = await storage.chargeWallet(chatId, { ...purchase, onSale: false });
  if (!charged.ok) {
    return fail(409, "CANT_AFFORD", `A fake mustache costs ${formatBeans(charged.amount)}. You have ${formatBeans(charged.balance)}. Sell some fish.`);
  }
  let left: number;
  try {
    left = await storage.addMustache(chatId, user.id, messages);
  } catch (err) {
    await storage
      .refundWallet(chatId, { ...purchase, amount: charged.amount })
      .catch((refundErr) => console.error("mustache refund failed", chatId, user.id, refundErr));
    throw err;
  }
  return json(200, { name, price: charged.amount, balance: charged.balance, mustache: left, trophies: [] });
}

// A held good (delivery "inventory": worms, medicine, rat poison) or the tide chart ("pass"): the Store DO prices it (perks, the
// sale), checks the weekly limit and the cap, debits and delivers in one step. No store activity, nothing on any card. Worms and the
// chart tell the museum, as they always have (the chart's trophy); medicine and rat poison don't. held / heldLine are the goods
// row's new values; worms, doses and until / daysLeft are kept for pages from before the goods rows.
async function buyHeld(session: Session, item: BuyableItemId): Promise<Response> {
  const { storage, chatId, user } = session;
  const def = ITEMS[item];
  const result = await storage.buyStoreItem(chatId, { userId: user.id, firstName: user.first_name, item });
  if (!result.ok) {
    switch (result.reason) {
      case "LIMIT":
        return fail(409, "LIMIT", `${item === "rat_poison" ? POISON_LINES.limit : "Not yet."} Until ${formatEasternDate(result.availableAt)}.`);
      case "FULL":
        return fail(
          409,
          "FULL",
          item === "worms" ? `Your worm can is full (${result.count}). Go use some.` : `You can't hold more than ${result.maxHeld}. Use some first.`
        );
      case "CANT_AFFORD":
        return fail(409, "CANT_AFFORD", `${def.oneName ?? def.name} costs ${formatBeans(result.price)}. You have ${formatBeans(result.balance)}. Sell some fish.`);
    }
  }
  const held = result.until !== null ? daysLeft(result.until, nowSec()) : result.count;
  // A good never changes the rod or boat, and the museum keeps the max of those counters, so 0 is safe for them here.
  const trophies =
    item === "worms" || item === "chart" ? await reportToMuseum(session, { kind: "buy", item, onSale: result.onSale, rod: 0, boat: 0 }) : [];
  return json(200, {
    name: result.name,
    price: result.price,
    balance: result.balance,
    held,
    heldLine: heldLine(def, held),
    ...(item === "worms" && { worms: result.count }),
    ...(item === "rat_poison" && { doses: result.count }),
    ...(result.until !== null && { until: result.until, daysLeft: held }),
    trophies,
  });
}

// ☠️ Lace a Stash fish (404 unless the Black Market is yours): spend a dose first (NO_POISON), then lace, and give the dose
// back if that is refused or throws. Public to no one: no post, no store activity, nothing for the museum.
async function lace(session: Session, request: Request): Promise<Response> {
  if (!(await marketView(session))) {
    return notFound();
  }
  const body = await readBody(request);
  const fishId = body?.fishId;
  if (!isId(fishId)) {
    return fail(400, "BAD_REQUEST", "Pick a fish to lace.");
  }
  const { storage, chatId, user } = session;
  if (!(await storage.useStoreItem(chatId, user.id, "rat_poison"))) {
    return fail(409, "NO_POISON", POISON_LINES.none);
  }
  let result;
  try {
    result = await storage.laceFish(chatId, user.id, fishId);
  } catch (err) {
    await storage.giveBackStoreItem(chatId, user.id, "rat_poison").catch((e) => console.error("lace give-back failed", chatId, user.id, e));
    throw err;
  }
  if (!result.ok) {
    await storage.giveBackStoreItem(chatId, user.id, "rat_poison");
    switch (result.reason) {
      case "NOT_YOURS":
        return fail(409, "NOT_YOURS", MESSAGES.NOT_YOURS);
      case "LACED":
        return fail(409, "LACED", POISON_LINES.already);
      case "DOCK":
        return fail(409, "DOCK", POISON_LINES.dock);
      default:
        return fail(409, "GONE", MESSAGES.GONE);
    }
  }
  return json(200, { text: POISON_LINES.laced, doses: await storage.getItemCount(chatId, user.id, "rat_poison") });
}

const BOTTLE_TEXT_ERRORS = {
  EMPTY: "Write something first.",
  TOO_LONG: `That's too long for a bottle (${BOTTLE_CONFIG.MAX_CHARS} characters max).`,
  TOO_MANY_LINES: `Keep it to ${BOTTLE_CONFIG.MAX_LINES} lines.`,
} as const;

// Pay first, then throw: the Store and Fishing DOs are separate, so there's no one transaction. If the throw is
// refused (the player already has MAX_IN_WATER out, maybe from another throw a moment ago) or fails, the beans go
// back. The card's activity line skips a refunded bottle (see Store.card).
async function throwBottle(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const distance = body?.distance;
  if (!isBottleDistance(distance)) {
    return fail(400, "BAD_REQUEST", "Pick how far to throw it.");
  }
  const cleaned = cleanBottleText(typeof body?.text === "string" ? body.text : "");
  if (!cleaned.ok) {
    return fail(400, "BAD_REQUEST", BOTTLE_TEXT_ERRORS[cleaned.reason]);
  }
  const { storage, chatId, user } = session;
  if (!session.fishing) {
    return fail(409, "FISHING_OFF", MESSAGES.FISHING_OFF);
  }

  const purchase = { userId: user.id, firstName: user.first_name, amount: BOTTLE_CONFIG.PRICE, source: "bottle", label: "Message in a bottle" };
  const charged = await storage.chargeWallet(chatId, { ...purchase, onSale: true });
  if (!charged.ok) {
    return fail(409, "CANT_AFFORD", `A bottle costs ${formatBeans(charged.amount)}. You have ${formatBeans(charged.balance)}. Sell some fish.`);
  }
  // Refunds give back exactly what was taken, which is less than the list price on a sale day.
  const refund = { ...purchase, amount: charged.amount };
  let thrown;
  try {
    thrown = await storage.throwBottle(chatId, { authorId: user.id, authorName: user.first_name, text: cleaned.text, distance });
  } catch (err) {
    await storage.refundWallet(chatId, refund).catch((refundErr) => console.error("bottle refund failed", chatId, user.id, refundErr));
    throw err;
  }
  if (!thrown.ok) {
    await storage.refundWallet(chatId, refund);
    return fail(409, "LIMIT", random([...LITTER_LINES]));
  }

  await recordActivity(session, { kind: "bottle" });
  refreshLatestStoreCard(session);
  const trophies = await reportToMuseum(session, { kind: "bottle_thrown" });
  return json(200, { balance: charged.balance, trophies });
}

// Just the shape here: which amounts are allowed depends on the tier being funded, which the Pet DO checks.
function isDonationOption(amount: unknown): amount is number {
  return typeof amount === "number" && Number.isSafeInteger(amount) && amount > 0;
}

// Same shape as throwBottle: pay first, then donate (the Store and Pet DOs are separate), and give the beans back if
// the fund refuses (every slot already unlocked, or more than it still needs) or the donation fails. The card's
// activity line skips a refunded donation (see Store.card). A donation that goes through is final.
async function chipIn(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const amount = body?.amount;
  if (!isDonationOption(amount)) {
    return fail(400, "BAD_REQUEST", "Pick an amount.");
  }
  const { env, ctx, storage, chatId, user } = session;
  if (!session.pet) {
    return fail(409, "PET_OFF", MESSAGES.PET_OFF);
  }

  const purchase = { userId: user.id, firstName: user.first_name, amount, source: "fund", label: "pet fund" };
  const charged = await storage.chargeWallet(chatId, purchase);
  if (!charged.ok) {
    return fail(409, "CANT_AFFORD", `That's ${formatBeans(amount)}. You have ${formatBeans(charged.balance)}. Sell some fish.`);
  }
  let donated;
  try {
    donated = await storage.donateToPetFund(chatId, { userId: user.id, firstName: user.first_name, amount });
  } catch (err) {
    await storage.refundWallet(chatId, purchase).catch((refundErr) => console.error("fund refund failed", chatId, user.id, refundErr));
    throw err;
  }
  if (!donated.ok) {
    await storage.refundWallet(chatId, purchase);
    return donated.reason === "MAXED"
      ? fail(409, "MAXED", "Every pet slot is already unlocked.")
      : donated.reason === "TOO_MUCH"
        ? fail(409, "TOO_MUCH", `The fund only needs ${formatBeans(donated.max)} more.`)
        : fail(400, "BAD_REQUEST", "Pick an amount.");
  }

  await recordActivity(session, { kind: "fund", amount });
  refreshLatestStoreCard(session);
  if (donated.unlocked.length > 0) {
    const unlocked = donated.unlocked;
    const celebrate = async () => {
      // Into the latest store card's topic, if it's in one, since that's where the store lives in this chat.
      const latest = await storage.getLatestStoreCard(chatId).catch((err) => {
        console.error("getLatestStoreCard failed", chatId, err);
        return null;
      });
      const api = new Api(env.BOT_TOKEN);
      for (const unlock of unlocked) {
        await api
          .sendMessage(chatId, celebration(unlock), {
            link_preview_options: { is_disabled: true },
            ...(latest?.threadId != null && { message_thread_id: latest.threadId }),
          })
          .catch((err) => console.error("pet fund celebration failed", chatId, unlock.slot, err));
      }
    };
    ctx.waitUntil(celebrate());
  }
  const trophies = await reportToMuseum(session, { kind: "fund", amount });
  // Whoever's the top donor toward a slot this unlocked gets the Founding Donor trophy, even if it isn't this player.
  for (const unlock of donated.unlocked) {
    const top = unlock.topDonors[0];
    if (top) {
      const news = await recordMuseumEvent(storage, chatId, { kind: "fund_top", userId: top.userId, firstName: top.firstName }, session.museum);
      postToChat(session, news.posts);
      if (top.userId === user.id) {
        trophies.push(...news.earned.map(({ emoji, name }) => ({ emoji, name })));
      }
    }
  }
  return json(200, { balance: charged.balance, fund: petFundJson(donated.fund), unlocked: donated.unlocked.length, trophies });
}

// Tells the museum what the player just did (see museum-events.ts). Returns the trophies it earned, for the page's toast,
// and posts anything chat-wide to the chat after the response. A museum problem never fails the request.
async function reportToMuseum(session: Session, event: DistributiveOmit<MuseumEvent, "userId" | "firstName">): Promise<{ emoji: string; name: string }[]> {
  const { storage, chatId, user } = session;
  const news = await recordMuseumEvent(storage, chatId, { ...event, userId: user.id, firstName: user.first_name } as MuseumEvent, session.museum);
  postToChat(session, news.posts);
  return news.earned.map(({ emoji, name }) => ({ emoji, name }));
}

// After the response: posts museum news into the latest store card's topic, if it's in one, since that's where the
// store lives in this chat.
function postToChat(session: Session, posts: string[]) {
  if (posts.length === 0) {
    return;
  }
  const { env, ctx, storage, chatId } = session;
  const post = async () => {
    const latest = await storage.getLatestStoreCard(chatId).catch(() => null);
    await postMuseumNews(new Api(env.BOT_TOKEN), chatId, latest?.threadId ?? null, posts);
  };
  ctx.waitUntil(post());
}

// Donating a fish or a piece of junk: take it out of the player's bucket or junk drawer first (marked donated), then
// offer it to the museum, and put it back if the museum turns it down (it already has a bigger one) or fails, the same
// take-then-pay shape as selling. Every donation hands the museum's perks and case holders to the store (see
// Store.syncMuseum), a finished collection posts its plaque, and a bigger fish taking a Rare Finds or Hall of Legends case
// from someone else posts the takeover. The card is refreshed each time (the Hall of Legends holder's name is its title).
async function donate(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const fishId = body?.fishId;
  const junkId = body?.junkId;
  const produceId = body?.produceId;
  if (!isId(fishId) && !isId(junkId) && !isId(produceId)) {
    return fail(400, "BAD_REQUEST", "Pick something to donate.");
  }
  const { storage, chatId, user } = session;
  if (!session.museum) {
    return fail(409, "MUSEUM_OFF", MESSAGES.MUSEUM_OFF);
  }
  // Produce comes from the garden, so it needs the garden rather than fishing.
  if (isId(produceId) && !isId(fishId) && !isId(junkId)) {
    return donateProduce(session, produceId);
  }
  if (!session.fishing) {
    return fail(409, "FISHING_OFF", MESSAGES.FISHING_OFF);
  }

  let taken: { kind: "fish"; id: number; item: string; emoji: string; weight: number | null } | { kind: "junk"; id: number; item: string; emoji: string; weight: null };
  if (isId(fishId)) {
    // The curator doesn't ask questions: a Stash fish (for an unlocked viewer only, else GONE) is donated like any other,
    // under the donor's name, with nothing in the museum or its events to say it was poached.
    const fish = await takeOwnFish(session, fishId, "museum", "donated");
    if (!fish.ok) {
      return fish.reason === "NOT_YOURS" ? fail(403, "NOT_YOURS", MESSAGES.NOT_YOURS) : fail(409, "GONE", MESSAGES.GONE);
    }
    taken = { kind: "fish", id: fish.fish.id, item: fish.fish.species, emoji: fish.fish.emoji, weight: fish.fish.weight };
    // The curator won't take a rotten fish: put it back, as with any other refusal.
    const [state] = await storage.getFishFreshness(chatId, user.id, [fish.fish.caughtAt]).catch(async (err) => {
      await storage.giveBackFish(chatId, [taken]);
      throw err;
    });
    if (state?.band === "rotten") {
      await storage.giveBackFish(chatId, [taken]);
      return fail(409, "ROTTEN", "The curator holds their nose.");
    }
  } else {
    const piece = await storage.takeJunk(chatId, user.id, junkId as number, "donated");
    if (!piece.ok) {
      return piece.reason === "NOT_YOURS" ? fail(403, "NOT_YOURS", "That's not your junk.") : fail(409, "GONE", "That's already gone.");
    }
    taken = { kind: "junk", id: piece.junk.id, item: piece.junk.item, emoji: piece.junk.emoji, weight: null };
  }
  const giveBack = () => (taken.kind === "fish" ? storage.giveBackFish(chatId, [taken]) : storage.giveBackJunk(chatId, taken.id));

  let result;
  try {
    result = await storage.donateToMuseum(chatId, {
      userId: user.id,
      firstName: user.first_name,
      item: taken.item,
      kind: taken.kind,
      weight: taken.weight,
      catchId: taken.id,
      // Fish don't change hands yet, so whoever's donating it caught it.
      caughtByName: user.first_name,
    });
  } catch (err) {
    await giveBack();
    throw err;
  }
  if (!result.ok) {
    await giveBack();
    return result.reason === "NOT_BIGGER"
      ? fail(409, "NOT_BIGGER", `The museum already has a bigger one (${result.weight.toFixed(1)} lb).`)
      : result.reason === "HAVE_ONE"
        ? fail(409, "HAVE_ONE", "The museum already has one of those.")
        : fail(409, "UNKNOWN", "The museum doesn't know what that is.");
  }

  const label = taken.kind === "fish" ? `${taken.emoji} ${taken.weight!.toFixed(1)} lb ${taken.item}` : `${taken.emoji} ${taken.item}`;
  // A new piece of junk earns its donor JUNK_DONATION_BEANS. The museum already has it, so a failed payout is logged rather
  // than undoing the donation; the bounty is once per junk id, so it can never pay twice.
  let reward: { beans: number; balance: number } | null = null;
  if (taken.kind === "junk") {
    const paid = await storage
      .payBounty(chatId, {
        userId: user.id,
        firstName: user.first_name,
        source: "junk_donation",
        itemId: taken.id,
        amount: JUNK_DONATION_BEANS,
        label: `Donated ${taken.item}`,
      })
      .catch((err) => {
        console.error("junk donation bounty failed", chatId, taken.id, err);
        return null;
      });
    if (paid?.paid) {
      reward = { beans: JUNK_DONATION_BEANS, balance: paid.balance };
    }
  }
  await afterDonation(session, result, taken.kind === "fish" ? `${taken.weight!.toFixed(1)} lb ${taken.item}` : taken.item);
  if (result.takeover && taken.kind === "fish") {
    const me = user.first_name;
    const { from } = result.takeover;
    const weight = taken.weight!.toFixed(1);
    postToChat(session, [
      result.takeover.collection === "rare_finds"
        ? `✨ ${me}'s ${weight} lb ${taken.item} just took ${from}'s spot in Rare Finds. ${me}'s fish sell for 10% more now.`
        : `🦈 ${me}'s ${weight} lb megalodon just took ${from}'s spot in the Hall of Legends. The store is ${me}'s now, and so are the royalties.`,
    ]);
  }
  return json(200, {
    label,
    replaced: result.replaced,
    completed: result.completed ? result.completed.name : null,
    // The beans a new piece of junk paid (null for a fish), and the balance after.
    beans: reward?.beans ?? null,
    balance: reward?.balance ?? null,
    trophies: result.earned.map(({ emoji, name }) => ({ emoji, name })),
  });
}

type DonatedOk = Extract<Awaited<ReturnType<StorageService["donateToMuseum"]>>, { ok: true }>;

// What every accepted donation does after the museum has it: the card's activity line, the museum's perks and case holders
// handed to the store, and a finished collection's plaque in the chat.
async function afterDonation(session: Session, result: DonatedOk, activityLabel: string) {
  const { storage, chatId } = session;
  await recordActivity(session, { kind: "donate", label: activityLabel });
  refreshLatestStoreCard(session);
  await storage
    .syncStoreMuseum(chatId, { perks: result.perks, holders: result.holders })
    .catch((err) => console.error("syncStoreMuseum failed", chatId, err));
  if (result.completed) {
    const { completed } = result;
    postToChat(session, [
      `🏛️ The ${completed.name} collection is complete! ${completed.emoji} Thanks to ${joinNames(completed.donors)}. ${completed.reward}.`,
    ]);
  }
}

// Donating a piece of produce: take it from the pantry (marked donated), offer it to the museum, and put it back if the
// museum already has one (HAVE_ONE), won't take it rotten, or fails. Like junk it only fills an empty case.
async function donateProduce(session: Session, produceId: number): Promise<Response> {
  const { storage, chatId, user } = session;
  if (!session.garden) {
    return fail(409, "GARDEN_OFF", MESSAGES.GARDEN_OFF);
  }
  const taken = await storage.gardenTakeProduce(chatId, { userId: user.id, produceId, use: "donated" });
  if (!taken.ok) {
    return taken.reason === "NOT_YOURS" ? fail(403, "NOT_YOURS", "That's not your produce.") : fail(409, "GONE", "That's already gone.");
  }
  const { produce } = taken;
  const giveBack = () => storage.gardenReturnProduce(chatId, produceId);
  const plant = PLANT_BY_ID.get(produce.plant);
  let result;
  try {
    const [quote] = await storage.getProduceQuotes(chatId, user.id, [produce]);
    if (!plant || quote?.freshness.band === "rotten") {
      await giveBack();
      return fail(409, "ROTTEN", "The curator holds their nose.");
    }
    result = await storage.donateToMuseum(chatId, {
      userId: user.id,
      firstName: user.first_name,
      item: produce.plant,
      kind: "produce",
      weight: null,
      catchId: produceId,
      caughtByName: user.first_name,
    });
  } catch (err) {
    await giveBack();
    throw err;
  }
  if (!result.ok) {
    await giveBack();
    return result.reason === "HAVE_ONE"
      ? fail(409, "HAVE_ONE", "The museum already has one of those.")
      : fail(409, "UNKNOWN", "The museum doesn't know what that is.");
  }
  await afterDonation(session, result, plant!.name);
  const { garden, trophies } = await gardenBody(session);
  return json(200, {
    label: `${plantEmoji(plant!)} ${plant!.name}`,
    replaced: false,
    completed: result.completed ? result.completed.name : null,
    beans: null,
    balance: garden.balance,
    garden,
    trophies: [...result.earned.map(({ emoji, name }) => ({ emoji, name })), ...trophies],
  });
}

// Pins one of the player's earned trophies (or badges, or ribbons) next to their name, or unpins with null.
async function pinFlair(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const awardId = body?.awardId;
  if (awardId !== null && (typeof awardId !== "string" || awardId.length === 0 || awardId.length > 64)) {
    return fail(400, "BAD_REQUEST", "Pick a trophy.");
  }
  if (!session.museum) {
    return fail(409, "MUSEUM_OFF", MESSAGES.MUSEUM_OFF);
  }
  // Any earned award can be pinned, a lawless one too (the holder's brag); 🦹 Most Wanted is a live title, so it needs the
  // live titles to be pinned.
  const live = awardId?.startsWith("title:") ? await liveTitles(session.storage, session.chatId, session.flags) : [];
  const ok = await session.storage.setMuseumFlair(session.chatId, session.user.id, awardId, live);
  return ok
    ? json(200, { pinned: awardId })
    : fail(409, "NOT_EARNED", awardId?.startsWith("title:") ? "You don't hold that title right now." : "You haven't earned that one.");
}

// Selling a piece of junk (MUSEUM_PERKS.JUNK_PRICE), once the museum's Junk Drawer is done: take, then pay, then give it back if the store
// won't buy (the perk isn't there) or fails.
async function sellJunk(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const junkId = body?.junkId;
  if (typeof junkId !== "number" || !Number.isSafeInteger(junkId) || junkId <= 0) {
    return fail(400, "BAD_REQUEST", "Pick something to sell.");
  }
  const { storage, chatId, user } = session;
  if (!session.fishing) {
    return fail(409, "FISHING_OFF", MESSAGES.FISHING_OFF);
  }
  const piece = await storage.takeJunk(chatId, user.id, junkId, "sold");
  if (!piece.ok) {
    return piece.reason === "NOT_YOURS" ? fail(403, "NOT_YOURS", "That's not your junk.") : fail(409, "GONE", "That's already gone.");
  }
  let sale;
  try {
    sale = await storage.sellJunk(chatId, { userId: user.id, firstName: user.first_name, junkId, item: piece.junk.item });
  } catch (err) {
    await storage.giveBackUnpaidJunk(chatId, junkId);
    throw err;
  }
  if (!sale.ok) {
    await storage.giveBackJunk(chatId, junkId);
    return fail(409, "NOT_BUYING", "The store doesn't buy junk. Yet.");
  }
  return json(200, {
    amount: sale.amount,
    balance: sale.balance,
    label: `${piece.junk.emoji} ${piece.junk.item}`,
    trophies: [],
  });
}

const isId = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

// The Stash take's refusals, the same for fence and feed. LEGAL (a bucket fish, never in the Stash) answers GONE, like
// any fish that isn't there.
function stashRefusal(reason: "NOT_YOURS" | "GONE" | "POACHED" | "LEGAL" | "HELD" | "LACED"): Response {
  if (reason === "HELD") {
    return fail(409, "HELD", FENCE_LINES.held);
  }
  if (reason === "LACED") {
    return fail(409, "LACED", FENCE_LINES.laced);
  }
  return reason === "NOT_YOURS" ? fail(409, "NOT_YOURS", MESSAGES.NOT_YOURS) : fail(409, "GONE", MESSAGES.GONE);
}

// One visit to the fence: one Stash fish (404 unless the Black Market is yours). A fish the fence holds (HELD: stolen, while
// its holder is watched) is refused. Take it out of the Stash (marked sold); then the fence pays for it at the seller's
// heat now (sellFish with the fence venue), and it goes back if that fails. Then the warden hears the visit: one roll for
// each fish fenced, so selling more fish is more rolls. An arrest is a fresh post in the chat, after the response, and the
// page gets FENCE_LINES.caught as its note. Fence sales never show on the card.
async function fence(session: Session, request: Request): Promise<Response> {
  if (!(await marketView(session))) {
    return notFound();
  }
  const body = await readBody(request);
  const fishId = body?.fishId;
  if (!isId(fishId)) {
    return fail(400, "BAD_REQUEST", "Pick a fish to fence.");
  }
  const { env, ctx, storage, chatId, user } = session;
  const result = await storage.takeFishById(chatId, user.id, fishId, "fence", "sold", "poached", true);
  if (!result.ok) {
    return stashRefusal(result.reason);
  }
  const fish = result.fish;

  let sale: StoreSaleResult;
  let hot: boolean;
  try {
    const view = await storage.getWardenView(chatId, user.id);
    hot = view.watched;
    sale = await storage.sellFish(chatId, { userId: user.id, firstName: user.first_name, fish, venue: { kind: "fence", heat: view.heat, stolen: result.stolen } });
  } catch (err) {
    await storage.giveBackUnpaidFish(chatId, [fish]);
    throw err;
  }

  // The sale is paid for: a problem with the warden from here on is only logged.
  const hearing = await storage
    .wardenHears(chatId, { userId: user.id, firstName: user.first_name, trigger: "fence", replyTo: null })
    .catch((err) => {
      console.error("fence wardenHears failed", chatId, user.id, err);
      return null;
    });
  if (hearing?.kind === "arrest") {
    const { notice } = hearing;
    ctx.waitUntil(
      postArrest(new Api(env.BOT_TOKEN), storage, chatId, notice, null).catch((err) => console.error("arrest post failed", chatId, notice.arrestId, err))
    );
  }
  // hot: watched when they walked in (🧥 Hot Goods comes later, from losing the trail after fencing hot).
  const trophies = await reportToMuseum(session, { kind: "fence", amount: sale.amount, hot });
  return json(200, {
    amount: sale.amount,
    balance: sale.balance,
    fish: { species: fish.species, emoji: fish.emoji, weight: fish.weight },
    note: hearing?.kind === "arrest" ? FENCE_LINES.caught : null,
    trophies,
  });
}

// Takes one of the viewer's own fish for a use that accepts either kind (feed, donate): as a legal bucket fish first, and
// when that says it's POACHED, from the Stash, but only for a viewer whose Black Market is unlocked (anyone else gets GONE,
// the same as a fish that isn't there, so nothing leaks). Returns the fish and whether it came from the Stash, or the
// refusal reason (each caller words it its own way).
async function takeOwnFish(
  session: Session,
  fishId: number,
  usedFor: string,
  use: FishUse
): Promise<{ ok: true; fish: HeldFish; poached: boolean } | { ok: false; reason: "NOT_YOURS" | "GONE" | "POACHED" | "LEGAL" | "HELD" | "LACED" }> {
  const { storage, chatId, user } = session;
  let taken = await storage.takeFishById(chatId, user.id, fishId, usedFor, use, "legal");
  let poached = false;
  if (!taken.ok && taken.reason === "POACHED") {
    if (!(await marketView(session))) {
      return { ok: false, reason: "GONE" };
    }
    poached = true;
    taken = await storage.takeFishById(chatId, user.id, fishId, usedFor, use, "poached");
  }
  return taken.ok ? { ok: true, fish: taken.fish, poached } : { ok: false, reason: taken.reason };
}

// Feeding a fish to a pet: a legal bucket fish for anyone, or a poached Stash fish for a viewer whose Black Market is
// unlocked. It's decided by which one the fish is: take it as a legal one first (marked eaten), and when that says it's
// POACHED, take it from the Stash only for an unlocked viewer (anyone else gets GONE, the same as a fish that isn't
// there, so nothing leaks). Then the card's own feed (feedPetFish), which puts it back unless the pet ate it. A legal
// fish records the card's "feed" museum event and, when the pet is overfed, posts the card's shout in the chat (the page
// has no card to reply to, so it's a plain post). A Stash fish destroys the evidence ("feed" and "evidence_fed"), never
// rolls the warden, and posts nothing, not even that shout. A pet that turns out to have died gets its eulogy, as any
// look would. The feed shows on the card the page was opened from (see actionCard), like any feed.
async function feedFish(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const fishId = body?.fishId;
  const produceId = body?.produceId;
  const petId = body?.petId;
  if (!isId(petId) || (!isId(fishId) && !isId(produceId))) {
    return fail(400, "BAD_REQUEST", "Pick a fish and a pet.");
  }
  if (!session.pet) {
    return fail(409, "PET_OFF", MESSAGES.NO_PETS);
  }
  if (!isId(fishId)) {
    return feedProduce(session, produceId as number, petId);
  }
  const { storage, chatId, user } = session;
  const taken = await takeOwnFish(session, fishId, `pet:${petId}`, "eaten");
  if (!taken.ok) {
    return stashRefusal(taken.reason);
  }
  const { fish, poached } = taken;
  const result = await feedPetFish(storage, chatId, { petId, userId: user.id, firstName: user.first_name, fish, card: actionCard(session) });
  return feedResponse(session, result, { poached });
}

// Feeding a piece of produce: the same feed as a bucket fish's, once the pet is known to eat it. Pets walk away from what
// petFood says they won't eat (onions, flowers), and the produce goes back; rotten produce makes the pet sick as a fish does.
async function feedProduce(session: Session, produceId: number, petId: number): Promise<Response> {
  const { storage, chatId, user } = session;
  if (!session.garden) {
    return fail(409, "GARDEN_OFF", MESSAGES.GARDEN_OFF);
  }
  const pet = (await livingPets(session)).find((p) => p.id === petId);
  if (!pet) {
    return fail(409, "STALE", MESSAGES.PET_STALE);
  }
  const taken = await storage.gardenTakeProduce(chatId, { userId: user.id, produceId, use: "eaten" });
  if (!taken.ok) {
    return taken.reason === "NOT_YOURS" ? fail(403, "NOT_YOURS", "That's not your produce.") : fail(409, "GONE", "That's already gone.");
  }
  const { produce } = taken;
  let quote;
  try {
    [quote] = await storage.getProduceQuotes(chatId, user.id, [produce]);
  } catch (err) {
    await storage.gardenReturnProduce(chatId, produceId);
    throw err;
  }
  const petFood = PLANT_BY_ID.get(produce.plant)?.petFood ?? 0;
  if (petFood === 0 || !quote) {
    await storage.gardenReturnProduce(chatId, produceId);
    return fail(409, "WONT_EAT", `${pet.name} sniffs it and walks away.`);
  }
  const result = await feedPetProduce(storage, chatId, {
    petId,
    userId: user.id,
    firstName: user.first_name,
    produceId,
    freshness: quote.freshness,
    food: petFood,
    card: actionCard(session),
  });
  return feedResponse(session, result, { poached: false, garden: true });
}

// The answer to a feed, for a fish and for produce alike: a refusal as its error, or the museum's feed event, the overfed
// shout, and the pop-up text. garden: also send the garden's page body, so the pantry re-renders from the response.
async function feedResponse(session: Session, result: FeedResult, how: { poached: boolean; garden?: boolean }): Promise<Response> {
  const { env, ctx, chatId, user } = session;
  const { poached } = how;
  switch (result.result) {
    case "COOLDOWN":
      return fail(409, "COOLDOWN", cooldownMessage(result.pet.name, "feed"));
    case "BANNED":
      return fail(409, "FEED_BANNED", fillLine(FEED_BAN_LINE, { day: formatEasternDate(result.until) }));
    case "TOO_YOUNG":
      return fail(409, "TOO_YOUNG", fillLine(POISON_LINES.tooYoung, { pet: result.pet.name }));
    case "STALE":
      return fail(409, "STALE", MESSAGES.PET_STALE);
    case "GONE":
    case "KILLED":
      postEulogies(session, [result.eulogy]);
      return fail(409, "STALE", MESSAGES.PET_STALE);
    case "OK":
    case "OVERFED": {
      refreshActionCard(session);
      const trophies = [...(await reportToMuseum(session, { kind: "feed", rotten: result.effect === "sick" })), ...(poached ? await reportToMuseum(session, { kind: "evidence_fed" }) : [])];
      if (!poached && result.result === "OVERFED") {
        const shout = overfedMessage(result.pet, user.first_name);
        ctx.waitUntil(
          new Api(env.BOT_TOKEN)
            .sendMessage(chatId, shout, { parse_mode: "HTML" })
            .catch((err) => console.error("overfed post failed", chatId, err))
        );
      }
      // A Stash fish gets the evidence lines. A bucket fish a plain thanks, or the rotten pop-up: a page feed's line goes on
      // whichever card the page was opened from (a store card line isn't the pet card's text, and the pet card's line is
      // the card's own), so the page words its own pop-up for both. A poisoned feed reads like any other.
      const name = result.pet.name;
      const text = poached ? fillLine(FEED_LINES, { pet: name }) : result.effect === "sick" ? `🤢 ${name} ate it. It was rotten.` : `🍽️ You fed ${name}!`;
      if (how.garden) {
        const garden = await gardenBody(session);
        return json(200, { text, garden: garden.garden, trophies: [...trophies, ...garden.trophies] });
      }
      return json(200, { text, trophies });
    }
  }
}

// Medicine for a sick pet (409 PET_OFF with the pet feature off): giveMedicine spends a held dose (or charges 🫘50), cures, posts "{name} gave {pet}
// medicine" to the chat and writes the line on the card the page was opened from. It never says what was wrong. Refreshes that card.
async function medicine(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const petId = body?.petId;
  if (!isId(petId)) {
    return fail(400, "BAD_REQUEST", "Pick a pet.");
  }
  if (!session.pet) {
    return fail(409, "PET_OFF", MESSAGES.NO_PETS);
  }
  const { env, storage, chatId, user } = session;
  const result = await giveMedicine(new Api(env.BOT_TOKEN), storage, chatId, { petId, userId: user.id, firstName: user.first_name, card: actionCard(session), museum: session.museum });
  switch (result.kind) {
    case "HEALTHY":
      return fail(409, "HEALTHY", `${result.pet.name} doesn't need it.`);
    case "CANT_AFFORD":
      return fail(409, "CANT_AFFORD", `Medicine costs ${formatBeans(result.price)}. You have ${formatBeans(result.balance)}. Sell some fish.`);
    case "STALE":
      return fail(409, "STALE", MESSAGES.PET_STALE);
    case "GONE":
      postEulogies(session, [result.eulogy]);
      return fail(409, "STALE", MESSAGES.PET_STALE);
    case "CURED":
      refreshActionCard(session);
      postToChat(session, result.news.posts);
      return json(200, {
        text: `💊 ${result.pet.name} is feeling better.`,
        ...(result.balance !== null && { balance: result.balance }),
        held: result.held,
        heldLine: heldLine(ITEMS.medicine, result.held),
        trophies: result.news.earned.map(({ emoji, name }) => ({ emoji, name })),
      });
  }
}

// The tip line's refusals. None of them depends on whether the target is watched: only on the public leaderboard and
// the viewer's own day.
const TIP_REFUSALS: Record<Extract<TipResult, { ok: false }>["reason"], string> = {
  NOT_ON_LEADERBOARD: "Only people on the leaderboard can call the tip line, or be tipped on.",
  SELF: "You can't call in a tip on yourself.",
  TIPPED_TODAY: "You already called today. Try again tomorrow.",
};

// A tip on someone (404 with poaching off, like an unknown route). The Fishing DO decides it all (see Fishing.tip): a tip
// that goes in always answers TIP_ANSWER, right or wrong, and nothing in the response, its timing or the state after it
// says which. A correct tip's immediate roll can end in an arrest: a fresh post in the chat, after the response.
async function callInTip(session: Session, request: Request): Promise<Response> {
  if (!session.crime) {
    return notFound();
  }
  const body = await readBody(request);
  const targetId = body?.userId;
  if (!isId(targetId)) {
    return fail(400, "BAD_REQUEST", "Pick someone to call in a tip on.");
  }
  const { env, ctx, storage, chatId, user } = session;
  const result = await storage.tipWarden(chatId, { tipsterId: user.id, tipsterName: user.first_name, targetId });
  if (!result.ok) {
    return fail(409, result.reason, TIP_REFUSALS[result.reason]);
  }
  const notice = result.arrest;
  if (notice) {
    ctx.waitUntil(
      postArrest(new Api(env.BOT_TOKEN), storage, chatId, notice, null).catch((err) => console.error("arrest post failed", chatId, notice.arrestId, err))
    );
  }
  return json(200, { message: TIP_ANSWER });
}

// "Kyle", "Kyle and Sam", "Kyle, Sam, and Galen".
function joinNames(names: string[]): string {
  if (names.length <= 2) {
    return names.join(" and ");
  }
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

// Omit over each member of a union, so an event without its "who" keeps its kind-specific fields.
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

// Plain text:
//   🎉 The pet fund hit 🫘100! There's room for another pet. Use /adopt.
//   Thanks to Galen (🫘60), Kyle (🫘30), and Sam (🫘10).
function celebration(unlock: PetFundUnlock): string {
  const names = unlock.topDonors.slice(0, PET_FUND.TOP_DONORS).map(({ firstName, amount }) => `${firstName} (${formatBeans(amount)})`);
  const headline = `🎉 The pet fund hit ${formatBeans(unlock.goal)}! There's room for another pet. Use /adopt.`;
  if (names.length === 0) {
    return headline;
  }
  const thanks =
    names.length === 1
      ? names[0]
      : names.length === 2
        ? `${names[0]} and ${names[1]}`
        : `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
  return `${headline}\nThanks to ${thanks}.`;
}

// Plain text, like the card's gear pop-ups (see gearPopup in store.ts).
function buyRefusal(result: Exclude<StoreBuyResult, { kind: "BOUGHT" }>): string {
  switch (result.kind) {
    case "CANT_AFFORD": {
      // "A Carbon rod", "An Inner tube", "A worm".
      const name = result.item === "worms" ? "worm" : result.name;
      const article = /^[aeiou]/i.test(name) ? "An" : "A";
      return `${article} ${name} costs ${formatBeans(result.price)}. You have ${formatBeans(result.balance)}. Sell some fish.`;
    }
    case "MAXED":
      return `You already have the ${result.name}. It doesn't get better than this.`;
    case "FULL":
      return `Your worm can is full (${result.worms}). Go use some.`;
    case "IMPOUNDED":
      return IMPOUNDED_REFUSAL;
  }
}

// Pays the impound lot's release fee (see Store.releaseImpound): one synchronous Store DO step, so a short wallet changes nothing.
// The card's activity line says they got their gear out, after the response.
async function releaseImpound(session: Session, request: Request): Promise<Response> {
  await readBody(request); // the body is empty ({}), read like every other POST's
  const { storage, chatId, user } = session;
  if (!session.fishing) {
    return fail(409, "FISHING_OFF", MESSAGES.FISHING_OFF);
  }
  const result = await storage.releaseImpound(chatId, { userId: user.id, firstName: user.first_name });
  if (!result.ok) {
    if (result.reason === "NOT_IMPOUNDED") {
      return fail(409, "NOT_IMPOUNDED", "Your gear isn't in the impound lot.");
    }
    return fail(409, "CANT_AFFORD", `The impound lot wants ${formatBeans(result.fee)}. You have ${formatBeans(result.balance)}. Sell some fish.`);
  }
  await recordActivity(session, { kind: "impound" });
  refreshLatestStoreCard(session);
  return json(200, { name: IMPOUND_ROW.title, price: result.fee, balance: result.balance, text: IMPOUND_RELEASED_LINE, trophies: [] });
}

// Writes the store card's activity line for a page action (see Store.recordStoreActivity). Never fails the action: the
// money or the fish has already moved, so a failed write is only logged.
async function recordActivity(session: Session, input: { kind: "bottle" | "fund" | "donate" | "impound"; label?: string; amount?: number }) {
  const { storage, chatId, user } = session;
  await storage
    .recordStoreActivity(chatId, { ...input, userId: user.id, firstName: user.first_name })
    .catch((err) => console.error("recordStoreActivity failed", chatId, input.kind, err));
}

// After the response goes out: edits a chat's most recent card with a fresh render. latest finds that card (older ones are
// left alone) and render builds its new text and options; this does the waitUntil, the edit and the error log. Failures,
// like "message is not modified" or a deleted card, are only logged.
function refreshCard<T extends { messageId: number }>(
  session: Session,
  label: string,
  latest: () => Promise<T | null>,
  render: (card: T) => Promise<{ text: string; options: Parameters<Api["editMessageText"]>[3] }>
) {
  const { env, ctx, chatId } = session;
  const refresh = async () => {
    const card = await latest();
    if (!card) {
      return;
    }
    const { text, options } = await render(card);
    await new Api(env.BOT_TOKEN).editMessageText(chatId, card.messageId, text, options);
  };
  ctx.waitUntil(refresh().catch((err) => console.error(`${label} card refresh failed`, chatId, err)));
}

// Puts the new activity line (and a freshly signed Open store link) on the chat's most recent /store card. Fishing is on
// for a sale, upgrade, or bottle, but a pet fund donation doesn't need it, so the card follows the chat's switch.
function refreshLatestStoreCard(session: Session) {
  const { env, storage, chatId, fishing } = session;
  refreshCard(
    session,
    "store",
    () => storage.getLatestStoreCard(chatId),
    async () => {
      const links = storeLinks(env);
      const [card, storeUrl] = await Promise.all([storage.getStoreCard(chatId), storeUrlFor(chatId, links)]);
      const { text, reply_markup, link_preview_options } = renderStoreCard(card, fishing, storeUrl, links.bannerUrl);
      return { text, options: { parse_mode: "HTML", reply_markup, link_preview_options } };
    }
  );
}

// Puts the new last-action line on the chat's most recent pet card (the one /pet posted or a tap last edited), showing what
// that card showed, with a freshly signed Pick a fish link. A pet that died since the last look gets its eulogy, as any look would.
function refreshLatestPetCard(session: Session) {
  const { env, storage, chatId, fishing } = session;
  refreshCard(
    session,
    "pet",
    () => storage.getLatestPetCard(chatId),
    async (latest) => {
      const [{ pets, eulogies }, storeUrl] = await Promise.all([storage.getPet(chatId), storeUrlFor(chatId, storeLinks(env), "pet")]);
      postEulogies(session, eulogies);
      const view = renderPetView(pets, latest.petId, { fishFeeding: fishing, medicine: true, storeUrl });
      return { text: view.text, options: { parse_mode: "HTML", ...(view.keyboard && { reply_markup: view.keyboard }) } };
    }
  );
}

// The card whose last-action line a feed or medicine made in the page goes on: the card the page was opened from.
function actionCard(session: Session): ActionCard {
  return session.origin === "pet" ? "pet" : "store";
}

// Refreshes the card that shows this page's feeds and medicines (see actionCard). Sells, buys, upgrades, bottles and the fund
// are always store-card lines, so they refresh the store card whatever the origin.
function refreshActionCard(session: Session) {
  if (actionCard(session) === "pet") {
    refreshLatestPetCard(session);
  } else {
    refreshLatestStoreCard(session);
  }
}

// The same link signing bot.ts gives StoreComposer, built from the env since there's no Bot here.
function storeLinks(env: Env): StoreLinks {
  let botUsername: string | undefined;
  try {
    const info: unknown = JSON.parse(env.BOT_INFO);
    const username = (info as { username?: unknown } | null)?.username;
    botUsername = typeof username === "string" ? username : undefined;
  } catch (err) {
    console.error("BOT_INFO is not valid JSON", err);
  }
  return buildStoreLinks({ token: env.BOT_TOKEN, botUsername, publicUrl: env.PUBLIC_URL });
}

// ---- The garden (see durable-objects/garden.ts; the Store DO prices and pays) ----

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

// The emoji for a plant in a seed row or the pantry: what it gives when it has a harvest, else its mature stage.
function plantEmoji(plant: PlantType): string {
  return plant.harvest?.produce ?? plant.stages[plant.stages.length - 1]!;
}

// "🥕 ×1-2" or "🌿 ×1 every 3 days": what a plant gives, for the seed shop.
function harvestLabel(plant: PlantType): string | null {
  const { harvest } = plant;
  if (!harvest) {
    return null;
  }
  const [min, max] = harvest.count;
  const count = min === max ? `${min}` : `${min}\u2013${max}`;
  return `${harvest.produce} ×${count}${harvest.regrowDays !== null ? ` every ${harvest.regrowDays} days` : ""}`;
}

// { fullPrice } (the price before today's sale) only on a sale day, so the page can strike it through; nothing otherwise.
function fullPriceOf(onSale: boolean, listPrice: number | undefined): { fullPrice?: number } {
  return onSale && listPrice !== undefined ? { fullPrice: listPrice } : {};
}

// The viewer's garden as the Garden DO sees it now, for any caller that needs it. A plant that has died of neglect since the
// last look is reported to the museum once (🍂 Brown Thumb): the DO marks it reported as it reads, so only this read sees it.
async function readGarden(session: Session) {
  const { storage, chatId, user } = session;
  const view = await storage.gardenView(chatId, user.id, user.first_name);
  const trophies = view.newlyDead > 0 ? await reportToMuseum(session, { kind: "plant_lost" }) : [];
  return { view, trophies };
}

// The viewer's held produce with whether each piece has gone rotten, oldest first.
async function pantryOf(session: Session) {
  const { storage, chatId, user } = session;
  const { view } = await readGarden(session);
  const quotes = view.produce.length > 0 ? await storage.getProduceQuotes(chatId, user.id, view.produce) : [];
  return view.produce.map((piece, i) => ({ ...piece, rotten: quotes[i]?.freshness.band === "rotten" }));
}

// GET /app/api/garden's body, and what every garden POST answers with beside its text: the plot, seeds, the shop, the pantry
// and the balance, so the page re-renders from one response. trophies: what reading it earned (a plant lost).
async function gardenBody(session: Session, known?: CommunityView) {
  const { storage, chatId, user } = session;
  const { view, trophies } = await readGarden(session);
  // The community garden as it is now. A caller that just acted passes the view it already announced; a plain read that settled
  // something (a Sunday judgement, trouble) announces it here, since settling's events come back once.
  let community = known;
  if (!community) {
    community = await storage.community(chatId, user.id, user.first_name);
    if (hasCommunityEvents(community)) {
      announceCommunity(session, community);
    }
  }
  const personalOpen = gardenPlotsOn(session.flags) && community.plotsOpen;
  const [prices, location, wallet, quotes] = await Promise.all([
    storage.getGardenPrices(chatId),
    storage.getFishingLocation(chatId),
    storage.getWallet(chatId, user.id),
    view.produce.length > 0 ? storage.getProduceQuotes(chatId, user.id, view.produce) : Promise.resolve([]),
  ]);
  const now = nowSec();
  const held = new Map(view.seeds.map((seed) => [seed.plant, seed.count]));
  const next = nextPlot(view.tier);
  const garden = {
    community: {
      size: community.size,
      mood: community.mood,
      moodLine: gardenLines.landLine(community.mood),
      statusLine: gardenLines.statusLine(community.counts),
      tiles: community.tiles,
      counts: community.counts,
      can: { available: community.can.available, size: GARDEN_CONFIG.COMMUNITY.CAN_SIZE, nextAt: community.can.nextAt },
      myPlants: community.myPlants,
      maxPlants: community.maxPlants,
      lastLine: community.lastLine,
    },
    // The personal plot, only while the garden is at its biggest and personal plots are switched on.
    personal: personalOpen
      ? {
          tier: view.tier,
          size: view.size,
          // The next plot size and what it costs after today's sale (fullPrice: before it, only on a sale day, for the strikethrough).
          nextPlot: next ? { size: next.size, price: prices.plots[next.tier] ?? next.price, ...fullPriceOf(prices.onSale, prices.listPlots[next.tier]) } : null,
          canShare: view.canShare,
          tiles: view.tiles,
        }
      : null,
    plotsOpen: community.plotsOpen,
    season: view.season,
    onSale: prices.onSale,
    seeds: view.seeds.flatMap((seed) => {
      const plant = PLANT_BY_ID.get(seed.plant);
      return plant ? [{ plant: plant.id, name: plant.name, emoji: plantEmoji(plant), count: seed.count }] : [];
    }),
    // Every plant in catalog order, in season or not; the page sorts and greys them.
    shop: PLANTS.map((plant) => ({
      plant: plant.id,
      name: plant.name,
      emoji: plantEmoji(plant),
      kind: plant.kind,
      price: prices.seeds[plant.id] ?? plant.seedPrice,
      ...fullPriceOf(prices.onSale, prices.listSeeds[plant.id]),
      inSeason: inSeason(plant, now, location.location.lat),
      decorative: isDecorative(plant),
      growDays: plant.growDays,
      thirstDays: plant.thirstDays,
      seasons: plant.seasons,
      holiday: plant.holiday ? `${MONTH_NAMES[plant.holiday.month - 1]} ${plant.holiday.fromDay}\u2013${plant.holiday.toDay}` : null,
      harvest: harvestLabel(plant),
      held: held.get(plant.id) ?? 0,
    })),
    pantry: view.produce.flatMap((piece, i) => {
      const plant = PLANT_BY_ID.get(piece.plant);
      const quote = quotes[i];
      return plant && quote
        ? [{ id: piece.id, plant: plant.id, name: plant.name, emoji: plantEmoji(plant), band: quote.freshness.band, price: quote.price, food: Math.round(quote.food * 10) / 10 }]
        : [];
    }),
    balance: wallet.balance,
  };
  return { garden, trophies };
}

function hasCommunityEvents(view: CommunityView): boolean {
  const e = view.events;
  return e.judged.length > 0 || e.plotsOpened || e.plotsClosed || e.trouble || e.wentToSeed.length > 0;
}

// After the response: the garden's news (the capped posts claim their slot there) and the card refreshed from the view we
// already hold (reading it again would spend events that belong to this one).
function announceCommunity(session: Session, view: CommunityView, extra?: Parameters<typeof gardenNewsFor>[1]) {
  const { env, ctx, storage, chatId } = session;
  const announce = async () => {
    const api = new Api(env.BOT_TOKEN);
    await postGardenNews(api, storage, chatId, gardenNewsFor(view, extra));
    await refreshGardenCard(api, storage, chatId, storeLinks(env), view);
  };
  ctx.waitUntil(announce().catch((err) => console.error("garden announce failed", chatId, err)));
}

// "3:00pm" today, "Dec 5, 3:00pm" on another day (Eastern), for the garden lines' `until`.
function untilWords(sec: number): string {
  const clock = formatEasternClock(sec).replace(/\s+/g, "").toLowerCase();
  const date = formatEasternDate(sec);
  return date === formatEasternDate(nowSec()) ? clock : `${date}, ${clock}`;
}

// What every garden POST answers: its text, the fresh garden, and any trophies (the action's, then a read's).
async function gardenReply(session: Session, text: string, earned: { emoji: string; name: string }[] = []): Promise<Response> {
  const { garden, trophies } = await gardenBody(session);
  return json(200, { text, garden, trophies: [...earned, ...trophies] });
}

function gardenOff(session: Session): Response | null {
  return session.garden ? null : fail(409, "GARDEN_OFF", MESSAGES.GARDEN_OFF);
}

// Personal plots are open only while the garden is at its biggest and their switch is on; every personal endpoint but the seed
// shop and the pantry's needs that.
async function plotsClosed(session: Session): Promise<Response | null> {
  if (gardenPlotsOn(session.flags) && (await session.storage.getPersonalOpen(session.chatId))) {
    return null;
  }
  return fail(409, "PLOTS_CLOSED", gardenLines.plotsClosed);
}

const isTileIdx = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value < 64;

async function getGarden(session: Session): Promise<Response> {
  const off = gardenOff(session);
  if (off) {
    return off;
  }
  const { garden, trophies } = await gardenBody(session);
  // Trophies only ride along when a read earned some (a plant lost since the last look).
  return json(200, trophies.length > 0 ? { ...garden, trophies } : garden);
}

// Buying seeds or the next plot size: charge first (the Store and Garden DOs are separate), then the Garden DO, and give the
// beans back if it refuses (too many held, out of season, not the next size) or throws. The price is today's (the museum's
// seed discount, then the sale), already applied by the Store DO, so the charge itself takes no further sale.
async function gardenBuy(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const buyingPlot = body?.plot === true;
  const plantId = body?.plant;
  const count = body?.count;
  if (!buyingPlot && (!isPlantId(plantId) || typeof count !== "number" || !Number.isSafeInteger(count) || count < 1 || count > 5)) {
    return fail(400, "BAD_REQUEST", "Pick a seed and how many (1 to 5).");
  }
  const off = gardenOff(session);
  if (off) {
    return off;
  }
  const closed = buyingPlot ? await plotsClosed(session) : null;
  if (closed) {
    return closed;
  }
  const { storage, chatId, user } = session;
  const prices = await storage.getGardenPrices(chatId);

  let amount: number;
  let label: string;
  let source: "seed" | "plot";
  let next: ReturnType<typeof nextPlot> = null;
  let plant: PlantType | undefined;
  if (buyingPlot) {
    const { view } = await readGarden(session);
    next = nextPlot(view.tier);
    if (!next) {
      return fail(409, "NOT_NEXT", "Your plot is as big as it gets.");
    }
    amount = prices.plots[next.tier] ?? next.price;
    label = `${next.size}x${next.size} plot`;
    source = "plot";
  } else {
    plant = PLANT_BY_ID.get(plantId as string)!;
    amount = (prices.seeds[plant.id] ?? plant.seedPrice) * (count as number);
    label = `${count} ${plant.name} seed${count === 1 ? "" : "s"}`;
    source = "seed";
  }

  const purchase = { userId: user.id, firstName: user.first_name, amount, source, label };
  const charged = await storage.chargeWallet(chatId, purchase);
  if (!charged.ok) {
    return fail(409, "CANT_AFFORD", `That's ${formatBeans(amount)}. You have ${formatBeans(charged.balance)}. Sell some fish.`);
  }
  const giveBack = () => storage.refundWallet(chatId, purchase).catch((err) => console.error("garden refund failed", chatId, user.id, err));
  let result;
  try {
    result = next
      ? await storage.gardenUpgradePlot(chatId, { userId: user.id, toTier: next.tier })
      : await storage.gardenAddSeeds(chatId, { userId: user.id, firstName: user.first_name, plant: plant!.id, count: count as number });
  } catch (err) {
    await giveBack();
    throw err;
  }
  if (!result.ok) {
    await giveBack();
    switch (result.reason) {
      case "TOO_MANY":
        return fail(409, "TOO_MANY", `You can only hold ${GARDEN_CONFIG.SEED_MAX_HELD} of those seeds.`);
      case "OUT_OF_SEASON":
        return fail(409, "OUT_OF_SEASON", "That one can't be planted this time of year.");
      case "NOT_NEXT":
        return fail(409, "NOT_NEXT", "That isn't your next plot size.");
      default:
        return fail(400, "BAD_REQUEST", "Pick a seed and how many (1 to 5).");
    }
  }
  return gardenReply(session, next ? `🌱 Your garden is now ${next.size}x${next.size}.` : `🌱 Bought ${label} for ${formatBeans(charged.amount)}.`);
}

const PLANT_REFUSALS = {
  OCCUPIED: "Something is already growing there.",
  NO_SEED: "You don't have a seed for that.",
  OUT_OF_SEASON: "That one can't be planted this time of year.",
  OFF_PLOT: "That's outside your plot.",
  UNKNOWN: "Pick a seed and a tile.",
} as const;

async function gardenPlant(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const idx = body?.idx;
  const plantId = body?.plant;
  if (!isTileIdx(idx) || !isPlantId(plantId)) {
    return fail(400, "BAD_REQUEST", "Pick a seed and a tile.");
  }
  const off = gardenOff(session);
  if (off) {
    return off;
  }
  const closed = await plotsClosed(session);
  if (closed) {
    return closed;
  }
  const { storage, chatId, user } = session;
  const result = await storage.gardenPlant(chatId, { userId: user.id, firstName: user.first_name, idx, plant: plantId });
  if (!result.ok) {
    return fail(result.reason === "UNKNOWN" ? 400 : 409, result.reason, PLANT_REFUSALS[result.reason]);
  }
  const plant = PLANT_BY_ID.get(plantId)!;
  const trophies = await reportToMuseum(session, { kind: "planted", plant: plantId, holiday: plant.holiday !== undefined, garden: "personal" });
  return gardenReply(session, `🌱 Planted ${plant.name}.`, trophies);
}

async function gardenWater(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const idxs = body?.idxs;
  if (!Array.isArray(idxs) || idxs.length < 1 || idxs.length > 36 || !idxs.every(isTileIdx)) {
    return fail(400, "BAD_REQUEST", "Pick some tiles to water.");
  }
  const off = gardenOff(session);
  if (off) {
    return off;
  }
  const closed = await plotsClosed(session);
  if (closed) {
    return closed;
  }
  const { storage, chatId, user } = session;
  const { watered } = await storage.gardenWater(chatId, { userId: user.id, idxs });
  return gardenReply(session, watered > 0 ? `💧 Watered ${watered} plant${watered === 1 ? "" : "s"}.` : "Nothing there could take more water.");
}

async function gardenHarvest(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const idx = body?.idx;
  if (!isTileIdx(idx)) {
    return fail(400, "BAD_REQUEST", "Pick a tile.");
  }
  const off = gardenOff(session);
  if (off) {
    return off;
  }
  const closed = await plotsClosed(session);
  if (closed) {
    return closed;
  }
  const { storage, chatId, user } = session;
  const result = await storage.gardenHarvest(chatId, { userId: user.id, firstName: user.first_name, idx });
  if (!result.ok) {
    return result.reason === "NOT_RIPE" ? fail(409, "NOT_RIPE", "That isn't ripe yet.") : fail(409, "EMPTY", "There's nothing planted there.");
  }
  const plant = PLANT_BY_ID.get(result.plant)!;
  const trophies = await reportToMuseum(session, { kind: "harvest", plant: result.plant, count: result.count, fromOther: false, garden: "personal" });
  return gardenReply(session, `🧺 Picked ${result.count} ${plant.harvest?.produce ?? ""} ${plant.name}.`, trophies);
}

async function gardenClear(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const idx = body?.idx;
  if (!isTileIdx(idx)) {
    return fail(400, "BAD_REQUEST", "Pick a tile.");
  }
  const off = gardenOff(session);
  if (off) {
    return off;
  }
  const closed = await plotsClosed(session);
  if (closed) {
    return closed;
  }
  const { storage, chatId, user } = session;
  const result = await storage.gardenClear(chatId, { userId: user.id, idx });
  if (!result.ok) {
    return fail(409, "EMPTY", "There's nothing planted there.");
  }
  return gardenReply(session, `🧹 Cleared the ${PLANT_BY_ID.get(result.plant)?.name ?? "tile"}.`);
}

// Selling produce: take it from the pantry (marked sold), pay for it at its freshness, and put it back if the payout throws and
// the sale didn't commit (the sale row says), the same take-then-pay as a fish.
async function gardenSell(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const produceId = body?.produceId;
  if (!isId(produceId)) {
    return fail(400, "BAD_REQUEST", "Pick something to sell.");
  }
  const off = gardenOff(session);
  if (off) {
    return off;
  }
  const { storage, chatId, user } = session;
  const taken = await storage.gardenTakeProduce(chatId, { userId: user.id, produceId, use: "sold" });
  if (!taken.ok) {
    return taken.reason === "NOT_YOURS" ? fail(403, "NOT_YOURS", "That's not your produce.") : fail(409, "GONE", "That's already gone.");
  }
  const { produce } = taken;
  let sale;
  try {
    sale = await storage.sellProduce(chatId, { userId: user.id, firstName: user.first_name, produceId, plant: produce.plant, pickedAt: produce.pickedAt, community: produce.community });
  } catch (err) {
    // Only give it back if it wasn't paid for; when the lookup itself fails, leave it taken rather than risk paying twice.
    const paid = await storage.paidForProduce(chatId, [produceId]).catch(() => [produceId]);
    if (paid.length === 0) {
      await storage.gardenReturnProduce(chatId, produceId).catch((returnErr) => console.error("returnProduce failed", produceId, returnErr));
    }
    throw err;
  }
  const plant = PLANT_BY_ID.get(produce.plant);
  return gardenReply(session, `Sold ${plant ? `${plantEmoji(plant)} ${plant.name}` : "it"} for ${formatBeans(sale.amount)}.`);
}

// Sharing the plot: the Garden DO allows one a fishing day per person, then the bot posts it as plain emoji, one row per
// line, into the store card's thread (an empty tile is 🟫).
async function gardenShare(session: Session): Promise<Response> {
  const off = gardenOff(session);
  if (off) {
    return off;
  }
  const closed = await plotsClosed(session);
  if (closed) {
    return closed;
  }
  const { storage, chatId, user } = session;
  const marked = await storage.gardenMarkShared(chatId, user.id);
  if (!marked.ok) {
    return fail(409, "TOO_SOON", "You already shared your garden today. Come back tomorrow.");
  }
  const { view } = await readGarden(session);
  const emoji = new Map(view.tiles.map((tile) => [tile.idx, tile.emoji]));
  const rows = Array.from({ length: view.size }, (_, row) =>
    Array.from({ length: view.size }, (_, col) => emoji.get(row * view.size + col) ?? "🟫").join("")
  );
  postToChat(session, [`🌻 ${user.first_name}'s garden\n${rows.join("\n")}`]);
  return gardenReply(session, "📣 Shared your garden with the chat.");
}

// ---- Our Community Garden: the shared plot (see durable-objects/garden.ts; the card and news are in garden.ts) ----

const isCoord = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < GARDEN_CONFIG.COMMUNITY.MAX_SIZE;

// What a community action answers: the card's last line stored first (so the refreshed card shows it), then the garden read
// once more for the response and handed to the card and the news, and the garden's page body built from that same view.
async function communityReply(
  session: Session,
  done: { text: string; line: string; earned?: { emoji: string; name: string }[]; extra?: Parameters<typeof gardenNewsFor>[1] }
): Promise<Response> {
  const { storage, chatId, user } = session;
  await storage.setCommunityLine(chatId, done.line);
  const view = await storage.community(chatId, user.id, user.first_name);
  announceCommunity(session, view, done.extra);
  const { garden, trophies } = await gardenBody(session, view);
  return json(200, { text: done.text, garden, trophies: [...(done.earned ?? []), ...trophies] });
}

async function communityPlant(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const { row, col, plant: plantId } = body ?? {};
  if (!isCoord(row) || !isCoord(col) || !isPlantId(plantId)) {
    return fail(400, "BAD_REQUEST", "Pick a seed and a tile.");
  }
  const off = gardenOff(session);
  if (off) {
    return off;
  }
  const { storage, chatId, user } = session;
  const result = await storage.communityPlant(chatId, { userId: user.id, firstName: user.first_name, row, col, plant: plantId });
  if (!result.ok) {
    switch (result.reason) {
      case "OFF_PLOT":
        return fail(409, "OFF_PLOT", gardenLines.offPlot);
      case "OCCUPIED":
        return fail(409, "OCCUPIED", gardenLines.occupied);
      case "NOT_ESTABLISHED":
        return fail(409, "NOT_ESTABLISHED", gardenLines.notEstablished(untilWords(result.until ?? nowSec())));
      case "IN_GRACE": {
        const view = await storage.community(chatId, user.id, user.first_name);
        const planter = view.tiles.find((tile) => tile.row === row && tile.col === col)?.planterName ?? "The planter";
        return fail(409, "IN_GRACE", gardenLines.inGrace(planter, untilWords(result.until ?? nowSec())));
      }
      case "NO_SEED":
        return fail(409, "NO_SEED", gardenLines.noSeed);
      case "OUT_OF_SEASON":
        return fail(409, "OUT_OF_SEASON", gardenLines.outOfSeason);
      case "TOO_MANY_PLANTS":
        return fail(409, "TOO_MANY_PLANTS", gardenLines.tooManyPlants(result.max));
      default:
        return fail(400, "BAD_REQUEST", "Pick a seed and a tile.");
    }
  }
  const plant = PLANT_BY_ID.get(plantId)!;
  // Soil built by this action, for 🌳 Steward: chop-and-drop and a perennial or cover plant (the DO's own soil_log credits).
  // The DO doesn't hand the amount back, so this is the configured amount, not the clamped change.
  const soil = GARDEN_CONFIG.COMMUNITY.SOIL;
  const built = (result.choppedAndDropped ? soil.CHOP_DROP : 0) + (isPerennialOrCover(plant) ? soil.PERENNIAL_OR_COVER : 0);
  const earned = await reportToMuseum(session, { kind: "planted", plant: plantId, holiday: plant.holiday !== undefined, garden: "community" });
  const soilEarned = built > 0 ? await reportToMuseum(session, { kind: "soil_built", amount: built }) : [];
  return communityReply(session, {
    text: result.choppedAndDropped ? gardenLines.choppedAndDropped(plant.name) : gardenLines.planted,
    line: result.choppedAndDropped ? gardenLines.activityChopped(user.first_name, plant.name) : gardenLines.activityPlanted(user.first_name, plant.name),
    earned: [...earned, ...soilEarned],
  });
}

async function communityWater(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const tiles = body?.tiles;
  const picked =
    tiles === undefined
      ? undefined
      : Array.isArray(tiles) && tiles.length >= 1 && tiles.length <= GARDEN_CONFIG.COMMUNITY.CAN_SIZE && tiles.every((t) => t && isCoord(t.row) && isCoord(t.col))
        ? (tiles as { row: number; col: number }[]).map((t) => ({ row: t.row, col: t.col }))
        : null;
  if (picked === null) {
    return fail(400, "BAD_REQUEST", "Pick a few tiles to water.");
  }
  const off = gardenOff(session);
  if (off) {
    return off;
  }
  const { storage, chatId, user } = session;
  const result = await storage.communityWater(chatId, { userId: user.id, firstName: user.first_name, ...(picked && { tiles: picked }) });
  if (!result.ok) {
    return result.reason === "CAN_RESTING"
      ? fail(409, "CAN_RESTING", gardenLines.canResting(Math.max(0, result.nextAt - nowSec()) / 60))
      : result.reason === "FULL"
        ? fail(409, "FULL", gardenLines.tooWet)
        : fail(409, "NOTHING_THIRSTY", gardenLines.nothingThirsty);
  }
  const earned = await reportToMuseum(session, { kind: "garden_water", tiles: result.watered, others: result.others });
  return communityReply(session, {
    text: gardenLines.watered(result.watered, Math.random),
    line: gardenLines.activityWatered(user.first_name, Math.random),
    earned,
  });
}

async function communityHarvest(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const { row, col } = body ?? {};
  if (!isCoord(row) || !isCoord(col)) {
    return fail(400, "BAD_REQUEST", "Pick a tile.");
  }
  const off = gardenOff(session);
  if (off) {
    return off;
  }
  const { storage, chatId, user } = session;
  const result = await storage.communityHarvest(chatId, { userId: user.id, firstName: user.first_name, row, col });
  if (!result.ok) {
    if (result.reason === "FIRST_DIBS") {
      return fail(409, "FIRST_DIBS", gardenLines.firstDibs(result.planterName, untilWords(result.until)));
    }
    return fail(409, result.reason === "EMPTY" ? "EMPTY" : "NOT_RIPE", gardenLines.nothingToHarvest);
  }
  const plant = PLANT_BY_ID.get(result.plant)!;
  const emoji = plant.harvest?.produce ?? "";
  const fromOther = !result.garden && result.planterId !== null && result.planterId !== user.id;
  // A big crop picked from a neighbour: worth the configured amount fresh. Only that one is a news post (capped a day).
  let extra: Parameters<typeof gardenNewsFor>[1];
  if (fromOther) {
    const quotes = await storage.getProduceQuotes(chatId, user.id, [{ plant: result.plant, pickedAt: nowSec(), community: true }]).catch(() => []);
    if ((quotes[0]?.price ?? 0) * result.count >= GARDEN_CONFIG.COMMUNITY.BIG_CROP_VALUE) {
      extra = { bigCrop: { picker: user.first_name, planter: result.planterName ?? "a neighbour", emoji, plant: plant.name } };
    }
  }
  const earned = await reportToMuseum(session, { kind: "harvest", plant: result.plant, count: result.count, fromOther, garden: "community" });
  return communityReply(session, {
    text: gardenLines.harvested(result.count, emoji, Math.random),
    line: gardenLines.activityHarvested(user.first_name, result.count, emoji, Math.random),
    earned,
    extra,
  });
}

async function communityPull(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const { row, col } = body ?? {};
  if (!isCoord(row) || !isCoord(col)) {
    return fail(400, "BAD_REQUEST", "Pick a tile.");
  }
  const off = gardenOff(session);
  if (off) {
    return off;
  }
  const { storage, chatId, user } = session;
  const result = await storage.communityPull(chatId, { userId: user.id, firstName: user.first_name, row, col });
  if (!result.ok) {
    return result.reason === "EMPTY"
      ? fail(409, "EMPTY", "There's nothing planted there.")
      : fail(409, "NOT_ALLOWED", gardenLines.notAllowedToPull(result.planterName ?? "The planter"));
  }
  const plant = PLANT_BY_ID.get(result.plant)?.name ?? "plant";
  return communityReply(session, { text: gardenLines.pulled, line: gardenLines.activityPulled(user.first_name, plant) });
}

// Composting something rotten onto a tile: a piece of produce from the pantry, or a fish from the bucket. Produce: the Store
// prices it first (the Garden DO can't), and only a rotten one goes in. A fish: taken out of the bucket first (marked
// composted), checked rotten by the Store, then fed to the tile, and put back if anything says no, the same take-then-give-back
// shape as donating. A Stash fish works too for a viewer whose Black Market is unlocked (anyone else gets GONE, as with feeding),
// and nothing about it says it was poached. A laced fish is refused.
async function communityCompost(session: Session, request: Request): Promise<Response> {
  const body = await readBody(request);
  const { row, col, produceId, fishId } = body ?? {};
  if (!isCoord(row) || !isCoord(col) || isId(produceId) === isId(fishId)) {
    return fail(400, "BAD_REQUEST", "Pick something rotten and a tile.");
  }
  const off = gardenOff(session);
  if (off) {
    return off;
  }
  const { storage, chatId, user } = session;
  let rotten: boolean;
  let giveBack: () => Promise<void> = async () => {};
  if (isId(fishId)) {
    if (!session.fishing) {
      return fail(409, "FISHING_OFF", MESSAGES.FISHING_OFF);
    }
    const taken = await takeOwnFish(session, fishId, "compost", "composted");
    if (!taken.ok) {
      if (taken.reason === "NOT_YOURS") return fail(403, "NOT_YOURS", MESSAGES.NOT_YOURS);
      if (taken.reason === "LACED") return fail(409, "LACED", gardenLines.lacedCompost);
      return fail(409, "GONE", "That's already gone.");
    }
    giveBack = () => storage.giveBackFish(chatId, [taken.fish]);
    try {
      const [state] = await storage.getFishFreshness(chatId, user.id, [taken.fish.caughtAt]);
      rotten = state?.band === "rotten";
    } catch (err) {
      await giveBack();
      throw err;
    }
  } else {
    const { view } = await readGarden(session);
    const piece = view.produce.find((p) => p.id === produceId);
    // Not in the pantry: the DO says whose it was or that it's gone (rotten is moot then).
    const quote = piece ? (await storage.getProduceQuotes(chatId, user.id, [piece]))[0] : undefined;
    rotten = quote?.freshness.band === "rotten";
  }
  let result;
  try {
    result = await storage.communityCompost(chatId, {
      userId: user.id,
      firstName: user.first_name,
      row,
      col,
      produceId: isId(produceId) ? produceId : null,
      rotten,
    });
  } catch (err) {
    await giveBack();
    throw err;
  }
  if (!result.ok) {
    await giveBack();
    switch (result.reason) {
      case "OFF_PLOT":
        return fail(409, "OFF_PLOT", gardenLines.offPlot);
      case "NOT_YOURS":
        return fail(403, "NOT_YOURS", "That's not your produce.");
      case "GONE":
        return fail(409, "GONE", "That's already gone.");
      default:
        return fail(409, "NOT_ROTTEN", gardenLines.notRotten);
    }
  }
  const earned = await reportToMuseum(session, { kind: "soil_built", amount: GARDEN_CONFIG.COMMUNITY.SOIL.COMPOST });
  return communityReply(session, { text: gardenLines.composted, line: gardenLines.activityComposted(user.first_name), earned });
}
