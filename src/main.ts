import { Api } from "grammy";
import { RudeBot } from "./bot.js";
import { BeenCounter } from "./durable-objects/been-counter.js";
import { BeanCounter } from "./durable-objects/bean-counter.js";
import { SpankChain } from "./durable-objects/spank-chain.js";
import { WordleGolf } from "./durable-objects/wordle-golf.js";
import { WordleGolfRegistry } from "./durable-objects/wordle-golf-registry.js";
import { StockMarket } from "./durable-objects/stock-market.js";
import { StockMarketRegistry } from "./durable-objects/stock-market-registry.js";
import { ChatPause } from "./durable-objects/chat-pause.js";
import { RudeMessages } from "./durable-objects/rude-messages.js";
import { Fishing } from "./durable-objects/fishing.js";
import { Pet } from "./durable-objects/pet.js";
import { PetRegistry } from "./durable-objects/pet-registry.js";
import { Store } from "./durable-objects/store.js";
import { Museum } from "./durable-objects/museum.js";
import { Garden } from "./durable-objects/garden.js";
import { ChatDirectory } from "./durable-objects/chat-directory.js";
import { buildStorage } from "./build-storage.js";
import { handleStoreApi } from "./webapp/api.js";
import { WordleGolfComposer } from "./wordle-golf.js";
import { StockMarketComposer } from "./stock-market.js";
import { PetComposer } from "./pet.js";
import { easternParts } from "./eastern-time.js";

export { BeenCounter, BeanCounter, SpankChain, WordleGolf, WordleGolfRegistry, StockMarket, StockMarketRegistry, ChatPause, RudeMessages, Fishing, Pet, PetRegistry, Store, Museum, Garden, ChatDirectory };

// Cron Triggers are UTC-only, and every job here is scheduled in Eastern time, which shifts an hour
// against UTC across DST. So wrangler.jsonc runs a single hourly trigger, and scheduled() below works out
// the Eastern hour itself and runs whichever jobs are due. Apart from the pet check, which runs every
// hour, the 20-odd other runs a day exit before touching any storage.
const MIDNIGHT_ET = 0;
// Split out from midnight — nobody's awake to see a halt announcement land at midnight.
const MORNING_ET = 8;
// The exact boundary tradingDayStart computes in the stock market DO, and the only time long-call
// options ever settle.
const OPTIONS_SETTLEMENT_ET = 17;

export interface Env {
  BOT_TOKEN: string;
  BOT_INFO: string;
  BEEN_COUNTER: DurableObjectNamespace<BeenCounter>;
  BEAN_COUNTER: DurableObjectNamespace<BeanCounter>;
  SPANK_CHAIN: DurableObjectNamespace<SpankChain>;
  WORDLE_GOLF: DurableObjectNamespace<WordleGolf>;
  WORDLE_GOLF_REGISTRY: DurableObjectNamespace<WordleGolfRegistry>;
  STOCK_MARKET: DurableObjectNamespace<StockMarket>;
  STOCK_MARKET_REGISTRY: DurableObjectNamespace<StockMarketRegistry>;
  CHAT_PAUSE: DurableObjectNamespace<ChatPause>;
  RUDE_MESSAGES: DurableObjectNamespace<RudeMessages>;
  FISHING: DurableObjectNamespace<Fishing>;
  PET: DurableObjectNamespace<Pet>;
  PET_REGISTRY: DurableObjectNamespace<PetRegistry>;
  STORE: DurableObjectNamespace<Store>;
  MUSEUM: DurableObjectNamespace<Museum>;
  GARDEN: DurableObjectNamespace<Garden>;
  CHAT_DIRECTORY: DurableObjectNamespace<ChatDirectory>;
  OWNER_CHAT_ID?: string;
  // Seeds fishing tides (see tideFor in fishing-math.ts) and the store's daily fish prices (see
  // Store.fishPriceIndex). Unset means tides stay normal and prices stay flat.
  TIDE_SECRET?: string;
  // This Worker's own public address (a plain var in wrangler.jsonc, different for dev and prod), for links back to
  // itself, like the store card's banner image. Unset (e.g. under npm run dev) just means no banner.
  PUBLIC_URL?: string;
  // Default "lat,lon" for chats that haven't set their own with /setlocation: the fishing day turns over at sunrise
  // there (see fishingDay in fishing-math.ts). Unset or unparseable means RDU.
  FISHING_LOCATION?: string;
  // Who the flounder's field notes are in honor of, as the chat should see it (see FLOUNDER_NOTES). A secret, so the
  // name never lands in git. Unset means the notes go out with just the 🎓.
  FLOUNDER_HONOREE?: string;
  // "1" logs every warden hearing (see Fishing.wardenLog) for `wrangler tail --env dev`. Set only in env.dev.vars.
  WARDEN_DEBUG?: string;
  // Dev only: epoch seconds that replace the Store DO's stored spoilage_since, so fish age on dev without waiting days (see
  // Store.spoilingSince). Set only in env.dev.vars, never in prod.
  SPOILAGE_SINCE_OVERRIDE?: string;
}

export default {
  // /app/api/* is the store page's API (see webapp/api.ts); the page itself is a static asset that never reaches
  // the Worker. Everything else is a Telegram webhook update, as it always was.
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/app/api" || pathname.startsWith("/app/api/")) {
      return handleStoreApi(request, env, ctx);
    }
    const ownerChatId = env.OWNER_CHAT_ID ? Number(env.OWNER_CHAT_ID) : undefined;
    const bot = new RudeBot(env.BOT_TOKEN, JSON.parse(env.BOT_INFO), buildStorage(env), ownerChatId, env.PUBLIC_URL, env.FLOUNDER_HONOREE);
    return bot.handleUpdate(request);
  },

  // Not triggered by a Telegram update, so there's no webhook request to build a RudeBot from — just the
  // pieces each job actually needs.
  // scheduledTime (not the current time) so a trigger delivered a few seconds late still reads as the
  // hour it was scheduled for.
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    const storage = buildStorage(env);
    const api = new Api(env.BOT_TOKEN);

    // The only every-hour job: pet warnings and deaths (see PetComposer.runHourlyCheck). Chats that have
    // never adopted a pet aren't touched, so this is a no-op until someone runs /adopt. Caught so a pet
    // failure can never stop the Wordle and market jobs below.
    await new PetComposer(storage, undefined).runHourlyCheck(api).catch((err) => console.error(err));

    const { hour, weekday } = easternParts(new Date(controller.scheduledTime));
    if (hour !== MIDNIGHT_ET && hour !== MORNING_ET && hour !== OPTIONS_SETTLEMENT_ET) {
      return;
    }

    const composer = new StockMarketComposer(storage);

    if (hour === MIDNIGHT_ET) {
      // Wordle Golf's reminder/finalize sweep has to run after NYT's midnight-ET puzzle rollover, so it
      // sees the new day's puzzle and counts yesterday as a completed hole. Monday's run also pays out
      // the weekly cash allowance.
      await Promise.all([
        new WordleGolfComposer(storage).runDailyCheck(api),
        composer.runDailyDecay(),
        ...(weekday === "Mon" ? [composer.runWeeklyAllowance()] : []),
      ]);
    } else if (hour === MORNING_ET) {
      // By 8am, midnight's decay run has already settled, so the halt check naturally picks its leader
      // off the day's post-decay standings for free. The daily data purge rides along since it's pure
      // storage mutation with nothing to announce.
      await Promise.all([composer.runDailyHaltCheck(api), composer.runDailyCleanup()]);
    } else {
      await composer.runOptionsSettlement(api);
    }
  },
};
