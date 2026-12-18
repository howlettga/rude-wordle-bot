import type { BeenCounter } from "./durable-objects/been-counter.js";
import type { BeanCounter } from "./durable-objects/bean-counter.js";
import type { SpankChain } from "./durable-objects/spank-chain.js";
import type { ChatPause } from "./durable-objects/chat-pause.js";
import type { RudeMessages } from "./durable-objects/rude-messages.js";
import type {
  AnglerStatus,
  BottleListing,
  FishFilter,
  FishPick,
  FishUse,
  FishingLocation,
  Fishing,
  FishingCastResult,
  CastInput,
  PackResult,
  StealInput,
  StealResult,
  BucketFish,
  WardenNoticeRow,
  FishingLeaderboard,
  HeldFish,
  TakeFishByIdResult,
  TakeJunkResult,
  ThrowBottleResult,
  HeldJunk,
  SpeciesRecord,
  ResolveArrestResult,
  TipResult,
  WardenHearing,
  WardenView,
  MostWanted,
  CrimeBlotter,
  EvidenceEntry,
} from "./durable-objects/fishing.js";
import type { FineBase, WardenTriggerKey } from "./warden-math.js";
import type { WardenNoticeKind } from "./warden-lines.js";
import type {
  Store,
  StoreBuyResult,
  StoreFineResult,
  StoreImpoundResult,
  StoreReleaseResult,
  FineReason,
  StoreCard,
  StoreChargeResult,
  StoreItem,
  StoreSaleResult,
  StoreTapResult,
  JunkSaleResult,
  StorePerkPrices,
  SaleVenue,
} from "./durable-objects/store.js";
import type {
  Museum,
  BackfillPart,
  BackfillResult,
  DonateResult,
  MuseumCase,
  MuseumRecordResult,
  MuseumState,
  MuseumView,
  LiveTitle,
  StatRow,
  HonorRow,
  TrophyEntry,
} from "./durable-objects/museum.js";
import type { Garden, GardenView, ProduceUse, CommunityView } from "./durable-objects/garden.js";
import { easternMonthRange } from "./eastern-time.js";
import type { FirstCatch, MuseumEvent } from "./awards.js";
import type { CaseHolder, PerkKey } from "./collections.js";
import type { BottleDistance } from "./bottles.js";
import type { AnglerGear } from "./gear.js";
import type { PricedFish, StoreActivityInput, StockItemId, BuyableItemId, BuyItemResult, InventoryRow, BountyInput } from "./durable-objects/store.js";
import type { CoolerStep, FishFreshness } from "./spoilage.js";
import type { GeoLocation } from "./fishing-math.js";
import type {
  Pet,
  PetAdoptResult,
  PetRevealStart,
  PetPassResult,
  ExpiredReveal,
  PetFundDonateResult,
  PetFundStatus,
  PetGraveyardEntry,
  PetInteractResult,
  PetKillResult,
  PetLookup,
  PetMedicateResult,
  PetPeek,
  PetStatus,
  PetTickResult,
} from "./durable-objects/pet.js";
import type { PetRegistry } from "./durable-objects/pet-registry.js";
import { type FeatureKey, type FeatureFlags, resolveFeatures } from "./features.js";
import type {
  WordleGolf,
  WordleGolfGame,
  WordleGolfScorecard,
  WordleGolfLeaderboardEntry,
  WordleGolfSubmitResult,
} from "./durable-objects/wordle-golf.js";
import type { WordleGolfRegistry } from "./durable-objects/wordle-golf-registry.js";
import type {
  StockMarket,
  StockMarketPlayer,
  StockMarketPortfolio,
  StockMarketTradeResult,
  StockMarketSetTickerResult,
  StockMarketOptionStrikePct,
  StockMarketOptionDurationDays,
  StockMarketOptionQuote,
  StockMarketBuyOptionResult,
  StockMarketOptionSettlement,
} from "./durable-objects/stock-market.js";
import type { StockMarketRegistry } from "./durable-objects/stock-market-registry.js";
import type { ChatDirectory, DirectoryChat } from "./durable-objects/chat-directory.js";

export class StorageService {
  constructor(
    private beenCounterNs: DurableObjectNamespace<BeenCounter>,
    private beanCounterNs: DurableObjectNamespace<BeanCounter>,
    private spankChainNs: DurableObjectNamespace<SpankChain>,
    private wordleGolfNs: DurableObjectNamespace<WordleGolf>,
    private wordleGolfRegistryNs: DurableObjectNamespace<WordleGolfRegistry>,
    private stockMarketNs: DurableObjectNamespace<StockMarket>,
    private stockMarketRegistryNs: DurableObjectNamespace<StockMarketRegistry>,
    private chatPauseNs: DurableObjectNamespace<ChatPause>,
    private rudeMessagesNs: DurableObjectNamespace<RudeMessages>,
    private fishingNs: DurableObjectNamespace<Fishing>,
    private petNs: DurableObjectNamespace<Pet>,
    private petRegistryNs: DurableObjectNamespace<PetRegistry>,
    private storeNs: DurableObjectNamespace<Store>,
    private museumNs: DurableObjectNamespace<Museum>,
    private gardenNs: DurableObjectNamespace<Garden>,
    private chatDirectoryNs: DurableObjectNamespace<ChatDirectory>
  ) {}

  // The owner's /chats and /forward (see forward.ts): every group the bot has seen, and its forum topics.
  recordDirectoryChat(chat: { chatId: number; title: string; type: string }, topic?: { threadId: number; name: string | null }): Promise<void> {
    return this.chatDirectoryStub().record(chat, topic);
  }

  forgetDirectoryChat(chatId: number): Promise<void> {
    return this.chatDirectoryStub().forget(chatId);
  }

  listDirectoryChats(): Promise<DirectoryChat[]> {
    return this.chatDirectoryStub().list();
  }

  private chatDirectoryStub() {
    return this.chatDirectoryNs.get(this.chatDirectoryNs.idFromName("global"));
  }

  incrementBeenCounter(name: string, by: number = 1): Promise<number> {
    const stub = this.beenCounterNs.get(this.beenCounterNs.idFromName(name));
    return stub.increment(by);
  }

  incrementBeanCounter(name: string, by: number = 1): Promise<number> {
    const stub = this.beanCounterNs.get(this.beanCounterNs.idFromName(name));
    return stub.increment(by);
  }

  isSpankChainTail(chatId: number, messageId: number): Promise<boolean> {
    const stub = this.spankChainNs.get(this.spankChainNs.idFromName(`spank_chain_${chatId}`));
    return stub.isTail(messageId);
  }

  setSpankChainTail(chatId: number, messageId: number): Promise<void> {
    const stub = this.spankChainNs.get(this.spankChainNs.idFromName(`spank_chain_${chatId}`));
    return stub.setTail(messageId);
  }

  getActiveWordleGolfGame(chatId: number): Promise<WordleGolfGame | null> {
    return this.wordleGolfStub(chatId).getActiveGame();
  }

  async startWordleGolfGame(
    chatId: number,
    config: { threadId?: number; holes: number; mulligans: number; startDate: string; initialPuzzleNumber: number }
  ): Promise<WordleGolfGame> {
    const [game] = await Promise.all([this.wordleGolfStub(chatId).startGame(config), this.registerWordleGolfChat(chatId)]);
    return game;
  }

  registerWordleGolfChat(chatId: number): Promise<void> {
    const stub = this.wordleGolfRegistryNs.get(this.wordleGolfRegistryNs.idFromName("global"));
    return stub.register(chatId);
  }

  listWordleGolfChats(): Promise<number[]> {
    const stub = this.wordleGolfRegistryNs.get(this.wordleGolfRegistryNs.idFromName("global"));
    return stub.list();
  }

  submitWordleGolfScore(
    chatId: number,
    input: {
      userId: number;
      username?: string;
      firstName: string;
      puzzleNumber: number;
      scoreValue: number;
      scoreLabel: string;
      rawMessage?: string;
    }
  ): Promise<WordleGolfSubmitResult> {
    return this.wordleGolfStub(chatId).submitScore(input);
  }

  getWordleGolfScorecard(chatId: number, gameId: number): Promise<WordleGolfScorecard> {
    return this.wordleGolfStub(chatId).getScorecard(gameId);
  }

  finalizeWordleGolfGame(chatId: number, gameId: number): Promise<WordleGolfScorecard> {
    return this.wordleGolfStub(chatId).finalizeGame(gameId);
  }

  backfillMissedWordleGolfDays(chatId: number, closedHoles: number): Promise<void> {
    return this.wordleGolfStub(chatId).backfillMissedDays(closedHoles);
  }

  getWordleGolfLeaderboard(chatId: number): Promise<WordleGolfLeaderboardEntry[]> {
    return this.wordleGolfStub(chatId).getLeaderboard();
  }

  readWordleGolfSession(chatId: number): Promise<unknown> {
    return this.wordleGolfStub(chatId).readSession();
  }

  writeWordleGolfSession(chatId: number, state: unknown): Promise<void> {
    return this.wordleGolfStub(chatId).writeSession(state);
  }

  deleteWordleGolfSession(chatId: number): Promise<void> {
    return this.wordleGolfStub(chatId).deleteSession();
  }

  private wordleGolfStub(chatId: number) {
    return this.wordleGolfNs.get(this.wordleGolfNs.idFromName(`wordle_golf_${chatId}`));
  }

  async recordStockMarketMessage(
    chatId: number,
    input: { messageId: number; userId: number; username?: string; firstName: string; threadId?: number }
  ): Promise<void> {
    await Promise.all([this.stockMarketStub(chatId).recordMessage(input), this.registerStockMarketChat(chatId)]);
  }

  recordStockMarketReply(
    chatId: number,
    input: { recipientUserId: number; recipientUsername?: string; recipientFirstName: string; replierUserId: number }
  ): Promise<void> {
    return this.stockMarketStub(chatId).recordReply(input);
  }

  recordStockMarketReaction(chatId: number, input: { messageId: number; reactorUserId: number; emoji: string }): Promise<void> {
    return this.stockMarketStub(chatId).recordReaction(input);
  }

  getStockMarketPortfolio(chatId: number, userId: number): Promise<StockMarketPortfolio | null> {
    return this.stockMarketStub(chatId).getPortfolio(userId);
  }

  getStockMarket(chatId: number): Promise<StockMarketPlayer[]> {
    return this.stockMarketStub(chatId).getMarket();
  }

  findStockMarketPlayerByTicker(chatId: number, ticker: string): Promise<StockMarketPlayer | null> {
    return this.stockMarketStub(chatId).findPlayerByTicker(ticker);
  }

  setStockMarketTicker(chatId: number, userId: number, ticker: string): Promise<StockMarketSetTickerResult> {
    return this.stockMarketStub(chatId).setTicker(userId, ticker);
  }

  getStockMarketPlayer(chatId: number, userId: number): Promise<StockMarketPlayer | null> {
    return this.stockMarketStub(chatId).getPlayer(userId);
  }

  delistStockMarketPlayer(chatId: number, userId: number): Promise<boolean> {
    return this.stockMarketStub(chatId).delist(userId);
  }

  resetStockMarketPlayer(chatId: number, userId: number): Promise<boolean> {
    return this.stockMarketStub(chatId).reset(userId);
  }

  restartStockMarket(chatId: number): Promise<void> {
    return this.stockMarketStub(chatId).restart();
  }

  setStockMarketAnnouncementThread(chatId: number, threadId: number | null): Promise<void> {
    return this.stockMarketStub(chatId).setAnnouncementThread(threadId);
  }

  getStockMarketAnnouncementThread(chatId: number): Promise<number | null> {
    return this.stockMarketStub(chatId).getAnnouncementThread();
  }

  purgeStockMarketGhostPlayers(chatId: number): Promise<void> {
    return this.stockMarketStub(chatId).purgeGhostPlayers();
  }

  buyStock(
    chatId: number,
    input: { buyerUserId: number; buyerUsername?: string; buyerFirstName: string; targetUserId: number; shares: number }
  ): Promise<StockMarketTradeResult> {
    return this.stockMarketStub(chatId).buy(input);
  }

  sellStock(chatId: number, input: { sellerUserId: number; targetUserId: number; shares: number }): Promise<StockMarketTradeResult> {
    return this.stockMarketStub(chatId).sell(input);
  }

  quoteStockMarketOption(
    chatId: number,
    underlyingUserId: number,
    strikePct: StockMarketOptionStrikePct,
    durationDays: StockMarketOptionDurationDays
  ): Promise<StockMarketOptionQuote | null> {
    return this.stockMarketStub(chatId).quoteOption(underlyingUserId, strikePct, durationDays);
  }

  buyStockMarketOption(
    chatId: number,
    input: {
      buyerUserId: number;
      buyerUsername?: string;
      buyerFirstName: string;
      underlyingUserId: number;
      strikePct: StockMarketOptionStrikePct;
      durationDays: StockMarketOptionDurationDays;
    }
  ): Promise<StockMarketBuyOptionResult> {
    return this.stockMarketStub(chatId).buyOption(input);
  }

  settleStockMarketOptions(chatId: number): Promise<StockMarketOptionSettlement[]> {
    return this.stockMarketStub(chatId).settleExpiredOptions();
  }

  setStockMarketOptionsGuard(chatId: number, enabled: boolean): Promise<void> {
    return this.stockMarketStub(chatId).setOptionsSelfPumpGuard(enabled);
  }

  getStockMarketOptionsGuard(chatId: number): Promise<boolean> {
    return this.stockMarketStub(chatId).getOptionsSelfPumpGuard();
  }

  registerStockMarketChat(chatId: number): Promise<void> {
    const stub = this.stockMarketRegistryNs.get(this.stockMarketRegistryNs.idFromName("global"));
    return stub.register(chatId);
  }

  listStockMarketChats(): Promise<number[]> {
    const stub = this.stockMarketRegistryNs.get(this.stockMarketRegistryNs.idFromName("global"));
    return stub.list();
  }

  applyStockMarketWeeklyAllowance(chatId: number): Promise<void> {
    return this.stockMarketStub(chatId).applyWeeklyAllowance();
  }

  awardStockMarketCash(chatId: number, userId: number, amount: number): Promise<void> {
    return this.stockMarketStub(chatId).awardCash(userId, amount);
  }

  stimulusStockMarket(chatId: number, amount: number): Promise<number> {
    return this.stockMarketStub(chatId).stimulus(amount);
  }

  getStockMarketThreadSilenceGap(
    chatId: number,
    threadId: number | null
  ): Promise<
    | {
        userId: number;
        firstName: string;
        ticker: string | null;
        messageId: number;
        lastEpochSec: number;
        nowEpochSec: number;
        hasReaction: boolean;
      }
    | null
  > {
    return this.stockMarketStub(chatId).getThreadSilenceGap(threadId);
  }

  getStockMarketChatSilenceGap(chatId: number): Promise<{ userId: number; lastEpochSec: number; nowEpochSec: number } | null> {
    return this.stockMarketStub(chatId).getChatSilenceGap();
  }

  claimStockMarketNecromancy(chatId: number, messageId: number): Promise<boolean> {
    return this.stockMarketStub(chatId).claimNecromancy(messageId);
  }

  applyStockMarketDailyDecay(chatId: number): Promise<void> {
    return this.stockMarketStub(chatId).applyDailyDecay();
  }

  rollStockMarketHalt(chatId: number): Promise<{ userId: number; firstName: string; ticker: string | null } | null> {
    return this.stockMarketStub(chatId).rollHalt();
  }

  purgeStockMarketOldData(chatId: number): Promise<void> {
    return this.stockMarketStub(chatId).purgeOldData();
  }

  private stockMarketStub(chatId: number) {
    return this.stockMarketNs.get(this.stockMarketNs.idFromName(`stock_market_${chatId}`));
  }

  // Every feature's switch for this chat, defaults filled in — one Durable Object call no matter how many
  // features there are.
  async getChatFeatures(chatId: number): Promise<FeatureFlags> {
    return resolveFeatures(await this.chatPauseStub(chatId).getFeatureOverrides());
  }

  setChatFeature(chatId: number, key: FeatureKey, enabled: boolean): Promise<void> {
    return this.chatPauseStub(chatId).setFeature(key, enabled);
  }

  // The `chat_pause_` id prefix predates feature switches — changing it would orphan every chat's
  // existing switches, so it stays.
  private chatPauseStub(chatId: number) {
    return this.chatPauseNs.get(this.chatPauseNs.idFromName(`chat_pause_${chatId}`));
  }

  recordRudeMessage(chatId: number, messageId: number): Promise<void> {
    return this.rudeMessagesStub(chatId).record(messageId);
  }

  isRudeMessage(chatId: number, messageId: number): Promise<boolean> {
    return this.rudeMessagesStub(chatId).has(messageId);
  }

  private rudeMessagesStub(chatId: number) {
    return this.rudeMessagesNs.get(this.rudeMessagesNs.idFromName(`rude_messages_${chatId}`));
  }

  castFishing(chatId: number, input: Omit<CastInput, "chatId">): Promise<FishingCastResult> {
    return this.fishingStub(chatId).cast({ ...input, chatId });
  }

  // The /fish reply's message, recorded on its catch so a pack up can edit it (see Fishing.recordFishReply).
  recordFishReply(chatId: number, catchId: number, messageId: number, threadId: number | null): Promise<void> {
    return this.fishingStub(chatId).recordFishReply(catchId, messageId, threadId);
  }

  // Steal and Pack up on a /fish reply (see Fishing.steal and Fishing.packUp).
  stealFish(chatId: number, input: Omit<StealInput, "chatId">): Promise<StealResult> {
    return this.fishingStub(chatId).steal({ ...input, chatId });
  }

  packUp(chatId: number, input: { catchId: number; userId: number }): Promise<PackResult> {
    return this.fishingStub(chatId).packUp(input);
  }

  // Where fresh warden posts go (see Fishing.wardenThread), and the owner's /setfishingthread.
  getWardenThread(chatId: number): Promise<number | null> {
    return this.fishingStub(chatId).wardenThread();
  }

  setFishingThread(chatId: number, threadId: number | null): Promise<void> {
    return this.fishingStub(chatId).setFishingThread(threadId);
  }

  // The owner's /pardon (see Fishing.pardon).
  pardon(chatId: number, userId: number) {
    return this.fishingStub(chatId).pardon(userId);
  }

  getFishingLeaderboard(chatId: number): Promise<FishingLeaderboard> {
    return this.fishingStub(chatId).getLeaderboard();
  }

  // The owner's /setlocation. The Fishing DO (casts, the lake, the tide) and the Store DO (the fish price) each turn
  // their day over at sunrise there, and the Garden DO's seasons and share day follow it, so all three get it.
  async setFishingLocation(chatId: number, location: GeoLocation | null): Promise<void> {
    await Promise.all([
      this.fishingStub(chatId).setLocation(location),
      this.storeStub(chatId).setLocation(location),
      this.gardenStub(chatId).setLocation(location),
    ]);
  }

  getFishingLocation(chatId: number): Promise<FishingLocation> {
    return this.fishingStub(chatId).getLocation();
  }

  setFishingWindow(chatId: number, days: number | null): Promise<void> {
    return this.fishingStub(chatId).setWindow(days);
  }

  resetFishing(chatId: number): Promise<void> {
    return this.fishingStub(chatId).reset();
  }

  takeFish(chatId: number, userId: number, size: FishPick, usedFor: string, use: FishUse, filter: FishFilter): Promise<HeldFish | null> {
    return this.fishingStub(chatId).takeFish(userId, size, usedFor, use, filter);
  }

  takeFishById(
    chatId: number,
    userId: number,
    fishId: number,
    usedFor: string,
    use: FishUse,
    filter: FishFilter,
    fence = false
  ): Promise<TakeFishByIdResult> {
    return this.fishingStub(chatId).takeFishById(userId, fishId, usedFor, use, filter, fence);
  }

  getFishBucket(chatId: number, userId: number, filter: FishFilter): Promise<BucketFish[]> {
    return this.fishingStub(chatId).bucket(userId, filter);
  }

  returnFish(chatId: number, fishId: number): Promise<void> {
    return this.fishingStub(chatId).returnFish(fishId);
  }

  paidFor(chatId: number, fishIds: number[]): Promise<number[]> {
    return this.storeStub(chatId).paidFor(fishIds);
  }

  paidForJunk(chatId: number, junkIds: number[]): Promise<number[]> {
    return this.storeStub(chatId).paidForJunk(junkIds);
  }

  // Puts fish taken from a bucket or the Stash back, for anything that didn't sell them (feeding, donating, a take that
  // couldn't finish). A fish that won't go back is only logged: a lost fish is better than a broken tap.
  async giveBackFish(chatId: number, fish: { id: number }[]): Promise<void> {
    await Promise.all(fish.map((one) => this.returnFish(chatId, one.id).catch((err) => console.error("returnFish failed", one, err))));
  }

  async giveBackJunk(chatId: number, junkId: number): Promise<void> {
    await this.returnJunk(chatId, junkId).catch((err) => console.error("returnJunk failed", junkId, err));
  }

  // Gives back, after a sale or fence call threw, only the fish the sale didn't commit for (the call may have written its
  // rows before failing). If the paid-for check itself fails, nothing goes back and it's logged: a stuck fish beats a fish
  // sold twice.
  async giveBackUnpaidFish(chatId: number, fish: { id: number }[]): Promise<void> {
    try {
      const paid = new Set(await this.paidFor(chatId, fish.map((one) => one.id)));
      await this.giveBackFish(chatId, fish.filter((one) => !paid.has(one.id)));
    } catch (err) {
      console.error("paidFor failed, not giving fish back", fish, err);
    }
  }

  async giveBackUnpaidJunk(chatId: number, junkId: number): Promise<void> {
    try {
      if ((await this.paidForJunk(chatId, [junkId])).length === 0) {
        await this.giveBackJunk(chatId, junkId);
      }
    } catch (err) {
      console.error("paidForJunk failed, not giving junk back", junkId, err);
    }
  }

  throwBottle(
    chatId: number,
    input: { authorId: number; authorName: string; text: string; distance: BottleDistance }
  ): Promise<ThrowBottleResult> {
    return this.fishingStub(chatId).throwBottle(input);
  }

  countBottlesInWater(chatId: number, authorId: number): Promise<number> {
    return this.fishingStub(chatId).bottlesInWater(authorId);
  }

  listBottles(chatId: number): Promise<BottleListing> {
    return this.fishingStub(chatId).listBottles();
  }

  removeBottle(chatId: number, bottleId: number): Promise<boolean> {
    return this.fishingStub(chatId).removeBottle(bottleId);
  }

  getBottleAuthor(chatId: number, bottleId: number): Promise<{ authorName: string; authorId: number } | null> {
    return this.fishingStub(chatId).bottleAuthor(bottleId);
  }

  getAnglerStatus(chatId: number, userId: number): Promise<AnglerStatus> {
    return this.fishingStub(chatId).anglerStatus(userId);
  }

  getHeldJunk(chatId: number, userId: number): Promise<HeldJunk[]> {
    return this.fishingStub(chatId).heldJunk(userId);
  }

  takeJunk(chatId: number, userId: number, junkId: number, use: "donated" | "sold"): Promise<TakeJunkResult> {
    return this.fishingStub(chatId).takeJunk(userId, junkId, use);
  }

  returnJunk(chatId: number, junkId: number): Promise<void> {
    return this.fishingStub(chatId).returnJunk(junkId);
  }

  getSpeciesRecords(chatId: number): Promise<SpeciesRecord[]> {
    return this.fishingStub(chatId).speciesRecords();
  }

  getSpeciesSeen(chatId: number): Promise<{ species: string; caught: number }[]> {
    return this.fishingStub(chatId).speciesSeen();
  }

  getAnglersFishedToday(chatId: number): Promise<number[]> {
    return this.fishingStub(chatId).anglersFishedToday();
  }

  getFishingAwardSummary(chatId: number): Promise<{ fishing: StatRow[]; bottles: StatRow[] }> {
    return this.fishingStub(chatId).awardSummary();
  }

  getFirstCatches(chatId: number, wanted: { awardId: string; first: FirstCatch }[]): Promise<HonorRow[]> {
    return this.fishingStub(chatId).firstCatches(wanted);
  }

  getBiggestCatchBetween(chatId: number, from: string, to: string) {
    return this.fishingStub(chatId).biggestCatchBetween(from, to);
  }

  // The game warden (see warden.ts, which is the Worker glue around these).
  wardenHears(
    chatId: number,
    input: {
      userId: number;
      firstName: string;
      trigger: WardenTriggerKey;
      replyTo: { messageId: number; threadId: number | null } | null;
    }
  ): Promise<WardenHearing> {
    return this.fishingStub(chatId).wardenHears({ ...input, chatId });
  }

  recordArrestMessage(chatId: number, arrestId: number, messageId: number, threadId: number | null): Promise<void> {
    return this.fishingStub(chatId).recordArrestMessage(arrestId, messageId, threadId);
  }

  resolveArrest(chatId: number, input: { arrestId: number; userId: number; choice: "pay" | "run" | "default" }): Promise<ResolveArrestResult> {
    return this.fishingStub(chatId).resolveArrest(input);
  }

  getWardenView(chatId: number, userId: number): Promise<WardenView> {
    return this.fishingStub(chatId).wardenView(userId);
  }

  addMustache(chatId: number, userId: number, messages: number): Promise<number> {
    return this.fishingStub(chatId).addMustache(userId, messages);
  }

  takeWardenNotices(chatId: number, userId: number): Promise<WardenNoticeRow[]> {
    return this.fishingStub(chatId).takeNotices(userId);
  }

  addWardenNotice(chatId: number, userId: number, kind: WardenNoticeKind, amount: number | null): Promise<void> {
    return this.fishingStub(chatId).addNotice(userId, kind, amount);
  }

  // The tip line (see Fishing.tip). A correct tip's reward is payBounty, on the Store DO.
  tipWarden(chatId: number, input: { tipsterId: number; tipsterName: string; targetId: number }): Promise<TipResult> {
    return this.fishingStub(chatId).tip({ ...input, chatId });
  }

  // For the museum: the live 🦹 Most Wanted title's holder (see liveTitles in museum-events.ts), the 🚨 Crime blotter, and
  // the 🗄️ Evidence room.
  getMostWanted(chatId: number): Promise<MostWanted | null> {
    return this.fishingStub(chatId).mostWanted();
  }

  getCrimeBlotter(chatId: number, month: string): Promise<CrimeBlotter> {
    return this.fishingStub(chatId).crimeBlotter(month);
  }

  // The month's 🦹 Public Enemy ("2026-10"), for the museum's monthly awards.
  getPublicEnemy(chatId: number, month: string) {
    return this.fishingStub(chatId).publicEnemyOf(month);
  }

  // Beans collected in fines, in a span of epoch seconds and all time (the blotter's).
  getFinesCollected(chatId: number, fromSec: number, toSec: number) {
    return this.storeStub(chatId).finesCollected(fromSec, toSec);
  }

  getEvidenceRoom(chatId: number, limit: number): Promise<EvidenceEntry[]> {
    return this.fishingStub(chatId).evidenceRoom(limit);
  }

  private fishingStub(chatId: number) {
    return this.fishingNs.get(this.fishingNs.idFromName(`fishing_${chatId}`));
  }

  getStoreCard(chatId: number): Promise<StoreCard> {
    return this.storeStub(chatId).card(chatId);
  }

  quoteFish(chatId: number, userId: number, fish: PricedFish, venue: SaleVenue): Promise<number> {
    return this.storeStub(chatId).quoteFish(chatId, userId, fish, venue);
  }

  quoteFishes(chatId: number, userId: number, fish: PricedFish[], venue: SaleVenue): Promise<number[]> {
    return this.storeStub(chatId).quoteFishes(chatId, userId, fish, venue);
  }

  getFishFreshness(chatId: number, userId: number, caughtAts: number[]): Promise<FishFreshness[]> {
    return this.storeStub(chatId).freshness(userId, caughtAts);
  }

  getCoolerLog(chatId: number, userId: number): Promise<CoolerStep[]> {
    return this.storeStub(chatId).coolerLog(userId);
  }

  sellFish(
    chatId: number,
    input: { userId: number; firstName: string; fish: HeldFish; bonus?: number; venue: SaleVenue }
  ): Promise<StoreSaleResult> {
    return this.storeStub(chatId).sellFish({ ...input, chatId });
  }

  getFenceDemand(chatId: number): Promise<number> {
    return this.storeStub(chatId).fenceDemand();
  }

  getWallet(chatId: number, userId: number): Promise<{ balance: number; gear: AnglerGear }> {
    return this.storeStub(chatId).wallet(userId);
  }

  getGear(chatId: number, userId: number): Promise<AnglerGear> {
    return this.storeStub(chatId).gear(userId);
  }

  tapStoreGear(chatId: number, input: { userId: number; firstName: string; item: StoreItem }): Promise<StoreTapResult> {
    return this.storeStub(chatId).tapGear({ ...input, chatId });
  }

  buyStoreGear(chatId: number, input: { userId: number; firstName: string; item: StoreItem }): Promise<StoreBuyResult> {
    return this.storeStub(chatId).buyGear({ ...input, chatId });
  }

  chargeWallet(
    chatId: number,
    input: { userId: number; firstName: string; amount: number; source: string; label: string; onSale?: boolean }
  ): Promise<StoreChargeResult> {
    return this.storeStub(chatId).charge({ ...input, chatId });
  }

  refundWallet(chatId: number, input: { userId: number; firstName: string; amount: number; source: string; label: string }): Promise<number> {
    return this.storeStub(chatId).refund(input);
  }

  getChartUntil(chatId: number, userId: number): Promise<number | null> {
    return this.storeStub(chatId).chartUntil(userId);
  }

  recordStoreActivity(chatId: number, input: StoreActivityInput): Promise<void> {
    return this.storeStub(chatId).recordStoreActivity(input);
  }

  recordStoreCard(chatId: number, messageId: number, threadId: number | null): Promise<void> {
    return this.storeStub(chatId).recordCard(messageId, threadId);
  }

  getLatestStoreCard(chatId: number): Promise<{ messageId: number; threadId: number | null } | null> {
    return this.storeStub(chatId).latestCard();
  }

  recordPetCard(chatId: number, card: { messageId: number; threadId: number | null; petId: number | null }): Promise<void> {
    return this.petStub(chatId).recordCard(card);
  }

  getLatestPetCard(chatId: number): Promise<{ messageId: number; threadId: number | null; petId: number | null } | null> {
    return this.petStub(chatId).latestCard();
  }

  getStorePerkPrices(chatId: number): Promise<StorePerkPrices> {
    return this.storeStub(chatId).perkPrices();
  }

  syncStoreMuseum(chatId: number, input: { perks: PerkKey[]; holders: CaseHolder[] }): Promise<void> {
    return this.storeStub(chatId).syncMuseum(input);
  }

  getMuseumStoreSnapshot(chatId: number): Promise<{ perks: PerkKey[]; holders: CaseHolder[] }> {
    return this.museumStub(chatId).storeSnapshot();
  }

  getCastPerks(chatId: number): Promise<{ rareWeight: number }> {
    return this.storeStub(chatId).castPerks();
  }

  // The garden's prices and a pantry's quotes (see Store.gardenPrices, Store.produceQuotes), and paying for produce the Garden DO
  // already marked sold (see Store.sellProduce; paidForProduce says which sales committed after a throw).
  getGardenPrices(chatId: number) {
    return this.storeStub(chatId).gardenPrices(chatId);
  }

  getProduceQuotes(chatId: number, userId: number, items: { plant: string; pickedAt: number; community: boolean }[]) {
    return this.storeStub(chatId).produceQuotes(userId, items);
  }

  sellProduce(chatId: number, input: { userId: number; firstName: string; produceId: number; plant: string; pickedAt: number; community: boolean }) {
    return this.storeStub(chatId).sellProduce(input);
  }

  paidForProduce(chatId: number, produceIds: number[]) {
    return this.storeStub(chatId).paidForProduce(produceIds);
  }

  sellJunk(chatId: number, input: { userId: number; firstName: string; junkId: number; item: string }): Promise<JunkSaleResult> {
    return this.storeStub(chatId).sellJunk(input);
  }

  getStoreAwardSummary(chatId: number): Promise<StatRow[]> {
    return this.storeStub(chatId).awardSummary();
  }

  // The warden's fines, from the wallet only (see Store.collectFine).
  collectFine(
    chatId: number,
    input: { userId: number; firstName: string; reason: FineReason; refId: number; base: FineBase }
  ): Promise<StoreFineResult> {
    return this.storeStub(chatId).collectFine(input);
  }

  // The impound lot (see Store.impound): a bust tows all of someone's gear. priors: the bust's p.
  impoundGear(chatId: number, input: { userId: number; arrestId: number; priors: number }): Promise<StoreImpoundResult> {
    return this.storeStub(chatId).impound(input);
  }

  // The store page's release (see Store.releaseImpound), and the owner's /pardon's free one (see Store.pardonImpound).
  releaseImpound(chatId: number, input: { userId: number; firstName: string }): Promise<StoreReleaseResult> {
    return this.storeStub(chatId).releaseImpound(input);
  }

  pardonImpound(chatId: number, userId: number): Promise<boolean> {
    return this.storeStub(chatId).pardonImpound(userId);
  }

  getImpound(chatId: number, userId: number) {
    return this.storeStub(chatId).impoundView(userId);
  }

  // The Worker's word that an arrest's or a false report's fine (and bounties) went through, so the DO stops retrying.
  markFineDone(chatId: number, kind: "arrest" | "tip", id: number): Promise<void> {
    return this.fishingStub(chatId).markFineDone(kind, id);
  }

  payBounty(chatId: number, input: BountyInput): Promise<{ paid: boolean; balance: number }> {
    return this.storeStub(chatId).payBounty(input);
  }

  private storeStub(chatId: number) {
    return this.storeNs.get(this.storeNs.idFromName(`store_${chatId}`));
  }

  getPet(chatId: number): Promise<PetLookup> {
    return this.petStub(chatId).lookup();
  }

  adoptPet(chatId: number, input: Parameters<Pet["adopt"]>[0]): Promise<PetAdoptResult> {
    return this.petStub(chatId).adopt(input);
  }

  beginPetReveal(chatId: number, input: Parameters<Pet["beginReveal"]>[0]): Promise<PetRevealStart> {
    return this.petStub(chatId).beginReveal(input);
  }

  setPetRevealMessage(chatId: number, input: Parameters<Pet["setRevealMessage"]>[0]): Promise<void> {
    return this.petStub(chatId).setRevealMessage(input);
  }

  passPetReveal(chatId: number, userId: number): Promise<PetPassResult> {
    return this.petStub(chatId).passReveal({ userId });
  }

  releasePetReveal(chatId: number, userId: number): Promise<void> {
    return this.petStub(chatId).releaseReveal({ userId });
  }

  expirePetReveal(chatId: number): Promise<ExpiredReveal | null> {
    return this.petStub(chatId).expireReveal();
  }

  peekPet(chatId: number): Promise<PetPeek | null> {
    return this.petStub(chatId).peek();
  }

  interactWithPet(chatId: number, input: Parameters<Pet["interact"]>[0]): Promise<PetInteractResult> {
    return this.petStub(chatId).interact(input);
  }

  medicatePet(chatId: number, input: Parameters<Pet["medicate"]>[0]): Promise<PetMedicateResult> {
    return this.petStub(chatId).medicate(input);
  }

  poisonPet(chatId: number, input: Parameters<Fishing["poison"]>[0]): Promise<void> {
    return this.fishingStub(chatId).poison(input);
  }

  laceFish(chatId: number, userId: number, fishId: number): ReturnType<Fishing["lace"]> {
    return this.fishingStub(chatId).lace(userId, fishId);
  }

  // The one buy path for goods the Store DO delivers: held goods (worms, medicine, rat poison) and the tide chart pass.
  buyStoreItem(chatId: number, input: { userId: number; firstName: string; item: BuyableItemId }): Promise<BuyItemResult> {
    return this.storeStub(chatId).buyItem({ chatId, ...input });
  }

  // The personal inventory, one look (see Store.inventory).
  getInventory(chatId: number, userId: number): Promise<Partial<Record<StockItemId, InventoryRow>>> {
    return this.storeStub(chatId).inventory(userId);
  }

  getItemCount(chatId: number, userId: number, item: StockItemId): Promise<number> {
    return this.storeStub(chatId).itemCount(userId, item);
  }

  getItemLastBought(chatId: number, userId: number, item: StockItemId): Promise<number | null> {
    return this.storeStub(chatId).itemLastBought(userId, item);
  }

  useStoreItem(chatId: number, userId: number, item: StockItemId): Promise<boolean> {
    return this.storeStub(chatId).useItem(userId, item);
  }

  giveBackStoreItem(chatId: number, userId: number, item: StockItemId): Promise<void> {
    return this.storeStub(chatId).giveItemBack(userId, item);
  }

  seizeStoreItems(chatId: number, userId: number, item: StockItemId): Promise<number> {
    return this.storeStub(chatId).seizeItems(userId, item);
  }

  tickPet(chatId: number): Promise<PetTickResult> {
    return this.petStub(chatId).tick();
  }

  freezePet(chatId: number): Promise<void> {
    return this.petStub(chatId).freeze();
  }

  getPetGraveyard(chatId: number, limit: number): Promise<PetGraveyardEntry[]> {
    return this.petStub(chatId).graveyard(limit);
  }

  killPet(chatId: number, name?: string): Promise<PetKillResult> {
    return this.petStub(chatId).kill(name);
  }

  revivePet(chatId: number): Promise<PetStatus | null> {
    return this.petStub(chatId).revive();
  }

  getPetFund(chatId: number): Promise<PetFundStatus> {
    return this.petStub(chatId).fundStatus();
  }

  donateToPetFund(chatId: number, input: { userId: number; firstName: string; amount: number }): Promise<PetFundDonateResult> {
    return this.petStub(chatId).donateToFund(input);
  }

  getPetAwardSummary(chatId: number): Promise<StatRow[]> {
    return this.petStub(chatId).awardSummary();
  }

  private petStub(chatId: number) {
    return this.petNs.get(this.petNs.idFromName(`pet_${chatId}`));
  }

  registerPetChat(chatId: number): Promise<void> {
    return this.petRegistryNs.get(this.petRegistryNs.idFromName("global")).register(chatId);
  }

  listPetChats(): Promise<number[]> {
    return this.petRegistryNs.get(this.petRegistryNs.idFromName("global")).list();
  }

  // The museum (see durable-objects/museum.ts). Recording events goes through museum-events.ts, which also runs the
  // backfill and the monthly awards; these are the plain calls.
  recordMuseumEvent(chatId: number, event: MuseumEvent): Promise<MuseumRecordResult> {
    return this.museumStub(chatId).record(event);
  }

  getMuseumPending(chatId: number) {
    return this.museumStub(chatId).pending();
  }

  backfillMuseum(chatId: number, parts: BackfillPart[]): Promise<BackfillResult> {
    return this.museumStub(chatId).backfill(parts);
  }

  // Tells the museum its chat, for its monthly alarm (see Museum.arm).
  armMuseum(chatId: number): Promise<void> {
    return this.museumStub(chatId).arm(chatId);
  }

  donateToMuseum(chatId: number, input: Parameters<Museum["donate"]>[0]): Promise<DonateResult> {
    return this.museumStub(chatId).donate(input);
  }

  getMuseumState(chatId: number, userId: number, view: MuseumView): Promise<MuseumState> {
    return this.museumStub(chatId).state(userId, view);
  }

  getMuseumCases(chatId: number): Promise<MuseumCase[]> {
    return this.museumStub(chatId).cases();
  }

  getTrophies(chatId: number, userId: number): Promise<{ firstName: string | null; trophies: TrophyEntry[] }> {
    return this.museumStub(chatId).trophies(userId);
  }

  setMuseumFlair(chatId: number, userId: number, awardId: string | null, live: LiveTitle[]): Promise<boolean> {
    return this.museumStub(chatId).setFlair(userId, awardId, live);
  }

  getMuseumFlair(chatId: number, userIds: number[], live: LiveTitle[]): Promise<Record<number, string>> {
    return this.museumStub(chatId).flairFor(userIds, live);
  }

  private museumStub(chatId: number) {
    return this.museumNs.get(this.museumNs.idFromName(`museum_${chatId}`));
  }

  // The garden (see durable-objects/garden.ts). Seeds and plots are charged by the Store DO first (take, pay, give back).
  gardenView(chatId: number, userId: number, firstName: string): Promise<GardenView> {
    return this.gardenStub(chatId).view(userId, firstName);
  }

  gardenAddSeeds(chatId: number, input: { userId: number; firstName: string; plant: string; count: number }) {
    return this.gardenStub(chatId).addSeeds(input);
  }

  gardenUpgradePlot(chatId: number, input: { userId: number; toTier: number }) {
    return this.gardenStub(chatId).upgradePlot(input);
  }

  gardenPlant(chatId: number, input: { userId: number; firstName: string; idx: number; plant: string }) {
    return this.gardenStub(chatId).plant(input);
  }

  gardenWater(chatId: number, input: { userId: number; idxs: number[] }) {
    return this.gardenStub(chatId).water(input);
  }

  gardenHarvest(chatId: number, input: { userId: number; firstName: string; idx: number }) {
    return this.gardenStub(chatId).harvest(input);
  }

  gardenClear(chatId: number, input: { userId: number; idx: number }) {
    return this.gardenStub(chatId).clear(input);
  }

  gardenTakeProduce(chatId: number, input: { userId: number; produceId: number; use: ProduceUse }) {
    return this.gardenStub(chatId).takeProduce(input);
  }

  gardenReturnProduce(chatId: number, produceId: number): Promise<void> {
    return this.gardenStub(chatId).returnProduce(produceId);
  }

  gardenMarkShared(chatId: number, userId: number) {
    return this.gardenStub(chatId).markShared(userId);
  }

  // The month's 🧑‍🌾 Top Gardener ("2026-10"), for the museum's monthly awards and title: the most harvested in that Eastern month.
  getTopGardener(chatId: number, month: string) {
    const { from, to } = easternMonthRange(month);
    return this.gardenStub(chatId).topGardener(Math.floor(from.getTime() / 1000), Math.floor(to.getTime() / 1000));
  }

  // Our Community Garden (see the Garden DO): one shared plot per chat. The caller posts and edits the card.
  community(chatId: number, userId: number, firstName: string): Promise<CommunityView> {
    return this.gardenStub(chatId).community(userId, firstName);
  }

  communityPlant(chatId: number, input: { userId: number; firstName: string; row: number; col: number; plant: string }) {
    return this.gardenStub(chatId).communityPlant(input);
  }

  communityWater(chatId: number, input: { userId: number; firstName: string; tiles?: { row: number; col: number }[] }) {
    return this.gardenStub(chatId).communityWater(input);
  }

  communityHarvest(chatId: number, input: { userId: number; firstName: string; row?: number; col?: number }) {
    return this.gardenStub(chatId).communityHarvest(input);
  }

  communityPull(chatId: number, input: { userId: number; firstName: string; row: number; col: number }) {
    return this.gardenStub(chatId).communityPull(input);
  }

  communityCompost(chatId: number, input: { userId: number; firstName: string; row: number; col: number; produceId: number | null; rotten: boolean }) {
    return this.gardenStub(chatId).communityCompost(input);
  }

  setCommunityLine(chatId: number, line: string): Promise<void> {
    return this.gardenStub(chatId).setCommunityLine(line);
  }

  // The garden's capped posts: trouble and a big crop (the weekly and plots posts aren't capped).
  claimGardenPost(chatId: number, kind: "trouble" | "big_crop"): Promise<boolean> {
    return this.gardenStub(chatId).claimPost(kind);
  }

  // The month's most soil built ("2026-10"), for the Gardener of the Month award.
  getTopSoilBuilder(chatId: number, month: string) {
    const { from, to } = easternMonthRange(month);
    return this.gardenStub(chatId).topSoilBuilder(Math.floor(from.getTime() / 1000), Math.floor(to.getTime() / 1000));
  }

  getTopSoilBuilders(chatId: number, fromSec: number, toSec: number, n: number) {
    return this.gardenStub(chatId).topSoilBuilders(fromSec, toSec, n);
  }

  // Whether personal plots are open (the community garden is at its biggest). The API also checks gardenPlotsOn.
  getPersonalOpen(chatId: number): Promise<boolean> {
    return this.gardenStub(chatId).personalOpen();
  }

  recordGardenCard(chatId: number, card: { messageId: number; threadId: number | null }): Promise<void> {
    return this.gardenStub(chatId).recordGardenCard(card);
  }

  latestGardenCard(chatId: number): Promise<{ messageId: number; threadId: number | null } | null> {
    return this.gardenStub(chatId).latestGardenCard();
  }

  private gardenStub(chatId: number) {
    return this.gardenNs.get(this.gardenNs.idFromName(`garden_${chatId}`));
  }
}
