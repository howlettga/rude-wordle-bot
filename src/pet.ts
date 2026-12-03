import { Composer, InlineKeyboard } from "grammy";
import type { Api, Context } from "grammy";
import { createConversation } from "@grammyjs/conversations";
import type { Conversation } from "@grammyjs/conversations";
import { type MyContext, replyToMessage, replyHTML, isNotCommand, CONVERSATION_TIMEOUT_MS } from "./context.js";
import type { StorageService } from "./storage-service.js";
import type {
  ActionCard,
  PetAction,
  PetAnimal,
  ExpiredReveal,
  PetEulogy,
  PetFundStatus,
  PetInput,
  PetInteractResult,
  PetPeek,
  PetStatus,
} from "./durable-objects/pet.js";
import type { HeldFish } from "./durable-objects/fishing.js";
import { PET_CONFIG, PET_STATUSES, PET_TRICKS, foodForFish, rollSpecies } from "./pet-config.js";
import type { FeedEffect } from "./pet-status.js";
import { heldDays, type FishFreshness } from "./spoilage.js";
import { storeUrlFor, type StoreLinks } from "./store.js";
import { ITEMS } from "./gear.js";
import { formatEasternDate } from "./eastern-time.js";
import { crimeOn } from "./features.js";
import { fillLine, FEED_BAN_LINE } from "./warden-lines.js";
import { escapeHtml, nowSec, random } from "./util.js";
import { postMuseumNews, recordMuseumEvent, withTrophyLines, type MuseumNews } from "./museum-events.js";

// The "pet" feature (see features.ts): shared pets, kept alive by everyone. A chat starts with room for one;
// the pet fund on the store page buys room for more (see PET_FUND).
//   /adopt      -> when there's a free slot: reveals a random animal then asks the adopter to name it.
//                  🙅 Pass, or a wait that runs out, sends it back to the shelter and blocks the adopter until someone else adopts
//   /pet        -> status card (food, mood) with Feed / Pet / Play buttons that update the card in place.
//                  With two or more pets, a summary of them all with a "check on" button each, which turns
//                  the same message into that pet's card (and "◀ All pets" turns it back)
//   /graveyard  -> past pets, how long they lived, and how they went
//   /petkill    -> owner-only: puts a pet down (mercy, or testing); needs its name if there are several
//   /petrevive  -> owner-only: brings the last dead pet back at full meters (in case a bug killed it)
// While the chat has fishing on, feeding costs one of the feeder's own fish: the card's Feed button takes the oldest
// legal fish from the tapper's bucket (see Fishing.takeFish), the one losing value soonest, with bigger fish worth more
// food (foodForFish). Pick a fish opens the store page, to choose one instead. Nobody sees anyone else's bucket.
// The hourly check (runHourlyCheck) only announces deaths; hunger and
// loneliness show up as the pet begging in /fish replies instead (petDesireLine). Every number lives in
// pet-config.ts.
type ConversationContext = Context;
type MyConversation = Conversation<MyContext, ConversationContext>;

const ADOPT_CONVERSATION = "pet-adopt";
const EXIT_KEYWORDS = new Set(["stop", "quit", "exit", "end", "cancel"]);
const PASS_DATA = "pet:pass";
const BUSY_LINE = "Someone's naming a pet right now. Give them a minute.";
const MAX_NAME_LENGTH = 24;
const GRAVEYARD_SIZE = 10;
// Callback data: pet:<action>:<petId>. Cards posted when Feed was three sized buttons still have :s / :m / :l on
// pet:feed:<id>, which are still accepted and now feed the oldest fish like any other.
const BUTTON_DATA = /^pet:(feed|pet|play):(\d+)(?::([sml]))?$/;
// The switcher: pet:view:<petId> turns the summary into that pet's card, and pet:all turns it back.
// Medicine: pet:med:<petId>, only on a card whose pet looks sick (see cardKeyboard).
const MEDICINE_DATA = /^pet:med:(\d+)$/;
const VIEW_DATA = /^pet:view:(\d+)$/;
const ALL_DATA = "pet:all";

export class PetComposer extends Composer<MyContext> {
  constructor(
    private storage: StorageService,
    private ownerChatId: number | undefined,
    // Without links (the hourly check, which renders no cards) there's no Pick a fish button.
    private links?: StoreLinks
  ) {
    super();
    this.use(createConversation(this.adoptDialogue.bind(this), { id: ADOPT_CONVERSATION, maxMillisecondsToWait: CONVERSATION_TIMEOUT_MS }));
    this.command("adopt", (ctx) => this.handleAdopt(ctx));
    this.command("pet", (ctx) => this.sendCard(ctx));
    this.command("graveyard", (ctx) => this.sendGraveyard(ctx));
    this.command("petkill", (ctx) => this.handleKill(ctx));
    this.command("petrevive", (ctx) => this.handleRevive(ctx));
    this.callbackQuery(PASS_DATA, (ctx) => this.handlePass(ctx));
    this.callbackQuery(BUTTON_DATA, (ctx) => this.handleButton(ctx));
    this.callbackQuery(MEDICINE_DATA, (ctx) => this.handleMedicine(ctx));
    this.callbackQuery(VIEW_DATA, (ctx) => this.handleView(ctx));
    this.callbackQuery(ALL_DATA, (ctx) => this.handleAll(ctx));
  }

  private isOwner(ctx: MyContext): boolean {
    return this.ownerChatId !== undefined && ctx.from?.id === this.ownerChatId;
  }

  // What a pet view depends on in this chat. Fishing on: feeding costs a fish (or nobody could ever feed it otherwise).
  // Store on: the card offers medicine (it's bought there) and a freshly signed link into the page, the one place the
  // page's origin is "pet", so what's done there shows on this card.
  private async viewOptions(chatId: number): Promise<PetViewOptions> {
    const features = await this.storage.getChatFeatures(chatId);
    const storeUrl = features.store.enabled && this.links ? await storeUrlFor(chatId, this.links, "pet") : null;
    return { fishFeeding: features.fishing.enabled, medicine: features.store.enabled, storeUrl };
  }

  // Remembers the card people are looking at, so a feed or medicine made in the store page can edit it (see
  // webapp/api.ts). The card is already out, so a failure here only costs that.
  private async rememberCard(chatId: number, card: { messageId: number; threadId: number | null }, petId: number | null) {
    try {
      await this.storage.recordPetCard(chatId, { ...card, petId });
    } catch (err) {
      console.error("recordPetCard failed", chatId, err);
    }
  }

  private async handleAdopt(ctx: MyContext) {
    if (!ctx.chat || !ctx.from) {
      return;
    }
    const { pets, eulogies } = await this.storage.getPet(ctx.chat.id);
    await postPetEulogies(ctx.api, this.storage, ctx.chat.id, eulogies);
    if (pets.length > 0) {
      const fund = await this.storage.getPetFund(ctx.chat.id);
      if (pets.length >= fund.slots) {
        await replyHTML(ctx, `You already have ${joinList(pets.map(petTitle))}. ${await this.noRoomLine(ctx.chat.id, fund)}`);
        return;
      }
    }
    // The reveal is started here, in the DO, rather than inside the conversation: the roll happens once, and the DO decides
    // whether someone's already naming one or this adopter is blocked from an earlier pass.
    const start = await this.storage.beginPetReveal(ctx.chat.id, {
      userId: ctx.from.id,
      firstName: ctx.from.first_name,
      roll: rollSpecies(),
      timeoutSec: CONVERSATION_TIMEOUT_MS / 1000,
    });
    // An earlier reveal that timed out unnamed has just gone back to the shelter: its message says so.
    await announcePass(ctx.api, ctx.chat.id, start.expired);
    if (start.result === "BUSY") {
      await replyToMessage(ctx, BUSY_LINE);
      return;
    }
    if (start.result === "PASSED") {
      await replyToMessage(ctx, "You passed on a pet. Someone else has to adopt next.");
      return;
    }
    // enter() throws while any conversation (this one's included) is active in the chat: the same "busy" answer, and the
    // reveal just started is let go.
    try {
      await ctx.conversation.enter(ADOPT_CONVERSATION, start.animal);
    } catch {
      await this.storage.releasePetReveal(ctx.chat.id, ctx.from.id);
      await replyToMessage(ctx, BUSY_LINE);
    }
  }

  // 🙅 Pass: only the adopter's. Ends the naming conversation and sends the animal back to the shelter.
  private async handlePass(ctx: MyContext) {
    if (!ctx.chat || !ctx.from) {
      return;
    }
    const passed = await this.storage.passPetReveal(ctx.chat.id, ctx.from.id);
    if (passed.result === "NOT_YOURS") {
      await ctx.answerCallbackQuery({ text: "Not your box." });
      return;
    }
    if (passed.result === "NONE") {
      await ctx.answerCallbackQuery({ text: "Too late, that box is already gone." });
      return;
    }
    try {
      await ctx.conversation.exit(ADOPT_CONVERSATION);
    } catch {
      // Not running (it timed out, or the bot restarted): the DO already has the pass.
    }
    await ctx.answerCallbackQuery();
    await announcePass(ctx.api, ctx.chat.id, passed.reveal);
  }

  // Why /adopt won't: a nudge toward the pet fund while there's one to chip in to (and the store's on to
  // do it in), otherwise just no.
  private async noRoomLine(chatId: number, fund: PetFundStatus): Promise<string> {
    if (fund.goal !== null && (await this.storage.getChatFeatures(chatId)).store.enabled) {
      return "No room for another pet. Chip in to the pet fund in /store.";
    }
    return fund.slots === 1 ? "One pet at a time." : "No room for another pet.";
  }

  // The animal comes from handleAdopt (always a fresh roll) and is revealed before naming, so the name can fit it.
  // Only the adopter's reply counts; everyone else's messages pass straight through to the rest of the bot while this waits.
  // The DO's pending reveal (see Pet.beginReveal) is what makes a timeout count as a pass: this conversation can't run code
  // when its wait runs out, so the next /adopt or the hourly check settles it.
  private async adoptDialogue(conversation: MyConversation, ctx: ConversationContext, animal: PetAnimal) {
    if (!ctx.chat || !ctx.from) {
      return;
    }
    const chatId = ctx.chat.id;
    const adopter = ctx.from;
    const threadId = ctx.message?.message_thread_id ?? null;
    const species = animal;

    const rarityTag = species.rarity === "ultra" ? "🌟 ULTRA RARE! " : species.rarity === "rare" ? "✨ Rare! " : "";
    const intro = `📦 The box is rustling... ${rarityTag}It's a ${species.species}! ${species.emoji}\nWhat should we name it?`;
    // An inline button can't share a message with force_reply; the adopter's reply is matched by sender, not by reply-to.
    const revealMessage = await ctx.reply(intro, {
      reply_markup: new InlineKeyboard().text("🙅 Pass", PASS_DATA),
      ...(ctx.message?.message_id !== undefined && { reply_to_message_id: ctx.message.message_id }),
      ...(threadId !== null && { message_thread_id: threadId }),
    });
    await conversation.external(() => this.storage.setPetRevealMessage(chatId, { userId: adopter.id, messageId: revealMessage.message_id }));

    for (;;) {
      const response = await conversation
        .waitFor("message:text", { next: true })
        .andFrom(adopter.id, { next: true })
        .and(isNotCommand, { next: true });
      const name = response.message.text.trim().replace(/\s+/g, " ");

      if (EXIT_KEYWORDS.has(name.toLowerCase())) {
        const passed = await conversation.external(() => this.storage.passPetReveal(chatId, adopter.id));
        if (passed.result === "OK") {
          await conversation.external(() => announcePass(response.api, chatId, passed.reveal));
        }
        return;
      }
      if (name.length === 0 || name.length > MAX_NAME_LENGTH) {
        await replyToMessage(response, `Names can be up to ${MAX_NAME_LENGTH} characters. Try again, or send "cancel".`);
        continue;
      }

      const { result, options, livingPets, news } = await conversation.external(async () => {
        const adopted = await this.storage.adoptPet(chatId, {
          name,
          species: species.species,
          emoji: species.emoji,
          rarity: species.rarity,
          adoptedById: adopter.id,
          adoptedByName: adopter.first_name,
          threadId,
          revealed: true,
        });
        if (adopted.ok) {
          await this.storage.registerPetChat(chatId);
        }
        const living = adopted.ok
          ? (await this.storage.getPetFund(chatId)).livingPets
          : adopted.type === "FULL"
            ? adopted.pets.length
            : 0;
        const news = adopted.ok
          ? await recordMuseumEvent(this.storage, chatId, { kind: "adopt", userId: adopter.id, firstName: adopter.first_name })
          : { publicLines: [], posts: [] };
        // Posted for the whole chat, so publicLines: never a lawless trophy.
        return {
          result: adopted,
          options: await this.viewOptions(chatId),
          livingPets: living,
          news: { publicLines: news.publicLines, posts: news.posts },
        };
      });

      // The reveal message's button is done with, however it ended.
      await conversation.external(() => dropRevealButton(response.api, chatId, revealMessage.message_id));
      if (!result.ok && result.type === "EXPIRED") {
        await replyToMessage(response, `Too slow. The ${result.species} went back to the shelter.`);
        return;
      }
      if (!result.ok) {
        const titles = result.pets.map(petTitle);
        await replyHTML(
          response,
          titles.length === 1 ? `Too slow — ${titles[0]} already lives here.` : `Too slow — ${joinList(titles)} took the last spot.`
        );
        return;
      }
      await postPetEulogies(response.api, this.storage, chatId, result.eulogies);
      const welcome = petCardView(result.pet, livingPets >= 2, options);
      const welcomed = await response.reply(`🎉 Welcome home, ${petTitle(result.pet)}!\n\n${welcome.text}`, {
        parse_mode: "HTML",
        reply_markup: welcome.keyboard!,
        ...(threadId !== null && { message_thread_id: threadId }),
      });
      await conversation.external(() => this.rememberCard(chatId, { messageId: welcomed.message_id, threadId }, result.pet.id));
      // The trophy line (plain text) goes after the card, which is HTML, rather than in it.
      await conversation.external(() => postMuseumNews(response.api, chatId, threadId, [...news.publicLines, ...news.posts]));
      return;
    }
  }

  private async sendCard(ctx: MyContext) {
    if (!ctx.chat) {
      return;
    }
    const { pets, eulogies } = await this.storage.getPet(ctx.chat.id);
    await postPetEulogies(ctx.api, this.storage, ctx.chat.id, eulogies);
    if (pets.length === 0) {
      // A eulogy just posted already says so.
      if (eulogies.length === 0) {
        await replyToMessage(ctx, NO_PET_MESSAGE);
      }
      return;
    }
    const view = renderPetView(pets, null, await this.viewOptions(ctx.chat.id));
    const sent = await ctx.reply(view.text, {
      parse_mode: "HTML",
      ...(view.keyboard && { reply_markup: view.keyboard }),
      ...(ctx.message?.message_thread_id !== undefined && { message_thread_id: ctx.message.message_thread_id }),
    });
    await this.rememberCard(ctx.chat.id, { messageId: sent.message_id, threadId: sent.message_thread_id ?? null }, view.petId);
  }

  // "🔍 Check on Bingo": turns the summary into Bingo's card. If Bingo has died since, a pop-up says so and
  // the message shows the summary of whoever's left instead.
  private async handleView(ctx: MyContext) {
    const match = ctx.callbackQuery?.data?.match(VIEW_DATA);
    if (!match || !ctx.chat) {
      return;
    }
    const petId = Number(match[1]);
    const { pets, eulogies } = await this.storage.getPet(ctx.chat.id);
    const view = renderPetView(pets, petId, await this.viewOptions(ctx.chat.id));
    // Edit first, then the pop-up (see handleButton for why).
    await this.editInto(ctx, view);
    if (view.petId === petId) {
      await ctx.answerCallbackQuery();
    } else {
      await ctx.answerCallbackQuery({ text: "That pet is no longer with us.", show_alert: true });
    }
    await postPetEulogies(ctx.api, this.storage, ctx.chat.id, eulogies);
  }

  // "◀ All pets": back to the summary (or, if only one pet is left, its card).
  private async handleAll(ctx: MyContext) {
    if (!ctx.chat) {
      return;
    }
    const { pets, eulogies } = await this.storage.getPet(ctx.chat.id);
    await this.editInto(ctx, renderPetView(pets, null, await this.viewOptions(ctx.chat.id)));
    await ctx.answerCallbackQuery();
    await postPetEulogies(ctx.api, this.storage, ctx.chat.id, eulogies);
  }

  // Edits the card the tap came from into view. It's now the card people are looking at, so it's the one remembered for
  // the store page to edit.
  private async editInto(ctx: MyContext, view: PetView) {
    await ctx
      .editMessageText(view.text, { parse_mode: "HTML", ...(view.keyboard && { reply_markup: view.keyboard }) })
      .catch((err) => console.error(err)); // e.g. "message is not modified"
    const card = ctx.callbackQuery?.message;
    if (ctx.chat && card) {
      await this.rememberCard(ctx.chat.id, { messageId: card.message_id, threadId: card.message_thread_id ?? null }, view.petId);
    }
  }

  // Feed / Pet buttons work on any message that carries them (the card) and turn it into an
  // up-to-date card. Everything else is a private toast, so caring for the pet doesn't flood the chat.
  //
  // A feed (with fishing on) takes the fish first, then asks the pet, and puts the fish back if the feed
  // didn't happen (cooldown, stale card, pet just died). Doing it in that order here, rather than inside
  // the Pet DO, keeps the pet's cooldown check and its write free of any await, so a double tap can't get
  // two feeds through; each tap takes its own fish, and the one that hits the cooldown gets it back.
  private async handleButton(ctx: MyContext) {
    const match = ctx.callbackQuery?.data?.match(BUTTON_DATA);
    if (!match || !ctx.chat || !ctx.from) {
      return;
    }
    const chatId = ctx.chat.id;
    const action = match[1] as PetInput;
    const petId = Number(match[2]);
    const options = await this.viewOptions(chatId);

    // The card never feeds a Stash fish, so it can never feed a laced one.
    let fish: HeldFish | null = null;
    if (action === "feed" && options.fishFeeding) {
      fish = await this.storage.takeFish(chatId, ctx.from.id, "oldest", `pet:${petId}`, "eaten", "legal");
      if (!fish) {
        const { pets, eulogies } = await this.storage.getPet(chatId);
        const pet = pets.find((p) => p.id === petId);
        await ctx.answerCallbackQuery({ text: emptyBucketMessage(pet?.name ?? "The pet"), show_alert: true });
        await postPetEulogies(ctx.api, this.storage, chatId, eulogies);
        return;
      }
    }

    const who = { petId, userId: ctx.from.id, firstName: ctx.from.first_name };
    const result = fish
      ? await feedPetFish(this.storage, chatId, { ...who, fish, card: "pet" })
      : await this.storage.interactWithPet(chatId, { ...who, action, feedAmount: PET_CONFIG.FEED_AMOUNT, card: "pet" });

    switch (result.result) {
      case "STALE":
        await ctx.answerCallbackQuery({ text: "That pet is no longer with us." });
        return;
      case "GONE":
        await ctx.answerCallbackQuery({ text: "Too late." });
        await postPetEulogies(ctx.api, this.storage, ctx.chat.id, [result.eulogy]);
        return;
      case "BANNED":
        // The fish is already back in the bucket. Private, and never mentions why.
        await ctx.answerCallbackQuery({ text: fillLine(FEED_BAN_LINE, { day: formatDate(result.until) }), show_alert: true });
        return;
      case "TOO_YOUNG":
        // Only a laced fish is refused for youth (slice 4); the fish is already back in the bucket.
        await ctx.answerCallbackQuery({ text: "That pet is no longer with us." });
        return;
      case "KILLED": {
        const news = await recordMuseumEvent(this.storage, chatId, { kind: "pet_crash", userId: ctx.from.id, firstName: ctx.from.first_name });
        await ctx.answerCallbackQuery({
          text: withTrophyLines(`🚗💥 ${result.eulogy.name} crashed the car and died. The car curse is real.`, news.lines),
          show_alert: true,
        });
        await postPetEulogies(ctx.api, this.storage, ctx.chat.id, [result.eulogy]);
        await postMuseumNews(ctx.api, chatId, ctx.callbackQuery?.message?.message_thread_id ?? null, news.posts);
        return;
      }
      case "COOLDOWN":
        // Deliberately vague about when: it's a nudge to share, not a timer to watch. show_alert keeps it up
        // until dismissed — Telegram gives bots no control over how long a normal toast stays.
        await ctx.answerCallbackQuery({ text: cooldownMessage(result.pet.name, action), show_alert: true });
        return;
      case "OVERFED":
      case "OK": {
        const news =
          action === "feed"
            ? await recordMuseumEvent(this.storage, chatId, { kind: "feed", userId: ctx.from.id, firstName: ctx.from.first_name, rotten: result.effect === "sick" })
            : { lines: [], posts: [] };
        // Card first, then the pop-up (one that stays until dismissed, since a toast vanishes before anyone
        // can read it). The other order edits the card's buttons while the alert is open, and Telegram's
        // mobile apps then leave those buttons dead after the alert is dismissed.
        await this.editInto(ctx, petCardView(result.pet, result.livingPets >= 2, options));
        await ctx.answerCallbackQuery({ text: withTrophyLines(actionPopup(result.pet, result.effect, fish), news.lines), show_alert: true });
        await postMuseumNews(ctx.api, chatId, ctx.callbackQuery?.message?.message_thread_id ?? null, news.posts);
        // Everything else stays on the card, but throwing up, biting, and learning a trick go public.
        const kind = result.pet.lastAction!.kind;
        const shout =
          kind === "overfed"
            ? overfedMessage(result.pet, ctx.from.first_name)
            : kind === "bit"
              ? bitMessage(result.pet, ctx.from.first_name)
              : kind === "botched"
                ? parkingMessage(result.pet, ctx.from.first_name)
                : kind === "learned"
                  ? `🎓 ${escapeHtml(ctx.from.first_name)} taught <b>${escapeHtml(result.pet.name)}</b> a new trick: <b>${trickTitle(result.pet.lastAction!.trick)}</b>!`
                  : null;
        if (shout) {
          await this.postShout(ctx, result.pet, shout);
        }
        return;
      }
    }
  }

  // "💊 Give medicine": charges, cures, and edits the card (giveMedicine does the rest). Card first, then the pop-up (see handleButton).
  private async handleMedicine(ctx: MyContext) {
    const match = ctx.callbackQuery?.data?.match(MEDICINE_DATA);
    if (!match || !ctx.chat || !ctx.from) {
      return;
    }
    const chatId = ctx.chat.id;
    const outcome = await giveMedicine(ctx.api, this.storage, chatId, {
      petId: Number(match[1]),
      userId: ctx.from.id,
      firstName: ctx.from.first_name,
      card: "pet",
    });
    switch (outcome.kind) {
      case "STALE":
        await ctx.answerCallbackQuery({ text: "That pet is no longer with us." });
        return;
      case "GONE":
        await ctx.answerCallbackQuery({ text: "Too late." });
        await postPetEulogies(ctx.api, this.storage, chatId, [outcome.eulogy]);
        return;
      case "CANT_AFFORD":
        await ctx.answerCallbackQuery({ text: `Medicine costs 🫘${outcome.price}. You have 🫘${outcome.balance}.`, show_alert: true });
        return;
      case "HEALTHY":
        // The card may be stale (it still offers the button): bring it up to date.
        await this.editInto(ctx, await this.cardViewOf(chatId, outcome.pet));
        await ctx.answerCallbackQuery({ text: `${outcome.pet.name} doesn't need it.`, show_alert: true });
        return;
      case "CURED":
        await this.editInto(ctx, await this.cardViewOf(chatId, outcome.pet));
        await ctx.answerCallbackQuery({ text: withTrophyLines(`💊 ${outcome.pet.name} is feeling better.${outcome.usedHeld ? ` (${outcome.held} left)` : ""}`, outcome.news.lines), show_alert: true });
        await postMuseumNews(ctx.api, chatId, ctx.callbackQuery?.message?.message_thread_id ?? null, outcome.news.posts);
        return;
    }
  }

  // A pet's card as it stands, for a tap that doesn't return how many pets there are.
  private async cardViewOf(chatId: number, pet: PetStatus): Promise<PetView> {
    const [fund, options] = await Promise.all([this.storage.getPetFund(chatId), this.viewOptions(chatId)]);
    return petCardView(pet, fund.livingPets >= 2, options);
  }

  // Replies to the card the button was on, quoting just the pet's title, so the reply preview shows
  // "Bingo the rabbit 🐇" rather than however much of the whole card fits on a wide screen. Telegram
  // rejects a quote that isn't exact text from that message; if it ever does, post plainly into the same
  // topic instead, so the message itself never gets lost.
  private async postShout(ctx: MyContext, pet: PetStatus, text: string) {
    const card = ctx.callbackQuery?.message;
    if (!ctx.chat || !card) {
      return;
    }
    const thread = card.message_thread_id !== undefined ? { message_thread_id: card.message_thread_id } : {};
    try {
      await ctx.api.sendMessage(ctx.chat.id, text, {
        parse_mode: "HTML",
        reply_parameters: { message_id: card.message_id, quote: `${pet.name} the ${pet.species} ${pet.emoji}` },
        ...thread,
      });
    } catch (err) {
      console.error(err);
      await ctx.api.sendMessage(ctx.chat.id, text, { parse_mode: "HTML", ...thread });
    }
  }

  private async sendGraveyard(ctx: MyContext) {
    if (!ctx.chat) {
      return;
    }
    const entries = await this.storage.getPetGraveyard(ctx.chat.id, GRAVEYARD_SIZE);
    if (entries.length === 0) {
      await replyToMessage(ctx, "The graveyard is empty. For now.");
      return;
    }
    const lines = entries.map(
      (e) =>
        `${e.emoji} <b>${escapeHtml(e.name)}</b> the ${e.species} — ${formatDate(e.adoptedAt)} to ${formatDate(e.diedAt)} ` +
        `(${formatLifespan(e.diedAt - e.adoptedAt)}), ${CAUSE_LABELS[e.cause]}` +
        (e.tricksKnown > 0 ? `, knew ${pluralTricks(e.tricksKnown)}` : "")
    );
    await replyHTML(ctx, [`🪦 <b>Graveyard</b>`, ``, ...lines].join("\n"));
  }

  private async handleKill(ctx: MyContext) {
    if (!this.isOwner(ctx) || !ctx.chat) {
      return;
    }
    const name = String(ctx.match ?? "").trim();
    const result = await this.storage.killPet(ctx.chat.id, name || undefined);
    await postPetEulogies(ctx.api, this.storage, ctx.chat.id, result.eulogies);
    if ("eulogy" in result) {
      await postPetEulogies(ctx.api, this.storage, ctx.chat.id, [result.eulogy]);
    } else if ("needsName" in result) {
      await replyToMessage(ctx, `Which one? /petkill <name>, out of: ${result.pets.join(", ")}.`);
    } else if (name) {
      await replyToMessage(ctx, `There's no pet named "${name}".`);
    } else if (result.eulogies.length === 0) {
      // (A eulogy just posted already says there's nobody left.)
      await replyToMessage(ctx, "There's no pet to put down.");
    }
  }

  private async handleRevive(ctx: MyContext) {
    if (!this.isOwner(ctx) || !ctx.chat) {
      return;
    }
    const pet = await this.storage.revivePet(ctx.chat.id);
    if (!pet) {
      await replyToMessage(ctx, "Nothing to revive: either every pet slot is taken, or the graveyard is empty.");
      return;
    }
    const { livingPets } = await this.storage.getPetFund(ctx.chat.id);
    const view = petCardView(pet, livingPets >= 2, await this.viewOptions(ctx.chat.id));
    const sent = await ctx.reply(`⚡ ${petTitle(pet)} is back from the dead.\n\n${view.text}`, {
      parse_mode: "HTML",
      reply_markup: view.keyboard!,
      ...(ctx.message?.message_thread_id !== undefined && { message_thread_id: ctx.message.message_thread_id }),
    });
    await this.rememberCard(ctx.chat.id, { messageId: sent.message_id, threadId: sent.message_thread_id ?? null }, pet.id);
  }

  /** Driven by main.ts's scheduled() handler, every hour. */

  // Settles every chat's pets (catching deaths nobody's been around to notice), then posts whatever's due:
  // eulogies. Chats with the feature switched off get their pets frozen instead — see the Pet DO's freeze().
  async runHourlyCheck(api: Api): Promise<void> {
    const chatIds = await this.storage.listPetChats();

    for (const chatId of chatIds) {
      // One chat failing (e.g. the bot was removed from it) shouldn't skip every chat after it.
      try {
        const features = await this.storage.getChatFeatures(chatId);
        if (!features.pet.enabled) {
          await this.storage.freezePet(chatId);
          continue;
        }
        const { eulogies } = await this.storage.tickPet(chatId);
        await postPetEulogies(api, this.storage, chatId, eulogies);
        // A reveal nobody named in time goes back to the shelter, and its message is edited to say so.
        await announcePass(api, chatId, await this.storage.expirePetReveal(chatId));
      } catch (err) {
        console.error(err);
      }
    }
  }
}

// "🙅 Ann passed on the dog. It went back to the shelter. Someone else can /adopt." in place of the reveal message (its Pass button goes with the
// old text). Does nothing without a reveal; a message that can't be edited (deleted, too old) is left alone.
async function announcePass(api: Api, chatId: number, reveal: ExpiredReveal | null | undefined): Promise<void> {
  if (!reveal || reveal.messageId === null) {
    return;
  }
  try {
    await api.editMessageText(
      chatId,
      reveal.messageId,
      `🙅 ${reveal.adopterName} passed on the ${reveal.animal.species}. It went back to the shelter. Someone else can /adopt.`
    );
  } catch {
    // Nothing to do about a reveal message that's gone.
  }
}

async function dropRevealButton(api: Api, chatId: number, messageId: number): Promise<void> {
  try {
    await api.editMessageReplyMarkup(chatId, messageId);
  } catch {
    // Already edited or gone.
  }
}

export type FeedResult = PetInteractResult | { result: "BANNED"; until: number };

// The one feed from a fish, for the card's Feed buttons and the store page's bucket and Stash feeds: the caller has already
// taken the fish with its own filter, marked eaten. Looks up the fish's freshness (the owner's cooler), asks the pet with
// foodForFish's worth of food, and puts the fish back unless the pet ate it (OK or OVERFED): a cooldown, a stale card, a pet
// that just died. On an error it puts the fish back, then rethrows. A feed shown on the store card is a store activity line; one shown on the pet card is that card's
// own last action (no store activity). A feed ban (a poisoning bust's) gives the fish back as BANNED. A laced fish that
// the pet ate commits the poisoning crime.
export async function feedPetFish(
  storage: StorageService,
  chatId: number,
  input: { petId: number; userId: number; firstName: string; fish: HeldFish; card: ActionCard }
): Promise<FeedResult> {
  const { fish, ...who } = input;
  return feedPetMeal(storage, chatId, who, {
    freshness: async () => {
      const [freshness] = await storage.getFishFreshness(chatId, who.userId, [fish.caughtAt]);
      return freshness;
    },
    amount: foodForFish(fish.weight),
    laced: fish.laced,
    giveBack: () => storage.giveBackFish(chatId, [fish]),
  });
}

// The same feed for a piece of produce the caller has already taken (marked eaten) and quoted: its freshness and the plant's
// petFood are the caller's, since the caller has already refused what pets won't eat. Produce is never laced.
export async function feedPetProduce(
  storage: StorageService,
  chatId: number,
  input: { petId: number; userId: number; firstName: string; produceId: number; freshness: FishFreshness; food: number; card: ActionCard }
): Promise<FeedResult> {
  const { produceId, freshness, food, ...who } = input;
  return feedPetMeal(storage, chatId, who, {
    freshness: async () => freshness,
    amount: food,
    laced: false,
    giveBack: () => storage.gardenReturnProduce(chatId, produceId),
  });
}

// The one feed path under both: a fish's and a piece of produce's differ only in how fresh it is, how much food it is, whether
// it's laced, and how to put it back.
async function feedPetMeal(
  storage: StorageService,
  chatId: number,
  who: { petId: number; userId: number; firstName: string; card: ActionCard },
  meal: { freshness: () => Promise<FishFreshness | undefined>; amount: number; laced: boolean; giveBack: () => Promise<void> }
): Promise<FeedResult> {
  let result: PetInteractResult;
  try {
    // A feed ban (a poisoning bust's penalty) is checked before the pet is asked, and only while the crime is on.
    if (crimeOn(await storage.getChatFeatures(chatId))) {
      const { feedBannedUntil } = await storage.getWardenView(chatId, who.userId);
      if (feedBannedUntil !== null) {
        await meal.giveBack();
        return { result: "BANNED", until: feedBannedUntil };
      }
    }
    const freshness = await meal.freshness();
    if (!freshness) {
      throw new Error("no freshness for the meal");
    }
    result = await storage.interactWithPet(chatId, {
      ...who,
      action: "feed",
      feedAmount: meal.amount,
      fish: { freshness, laced: meal.laced },
    });
  } catch (err) {
    await meal.giveBack();
    throw err;
  }
  if (result.result !== "OK" && result.result !== "OVERFED") {
    await meal.giveBack();
    return result;
  }
  // The poisoning crime, in this one place. If it fails the pet is already poisoned and the poisoner escapes the heat: rare, and it
  // fails in their favour, so log it and move on.
  if (result.effect === "poison") {
    await storage
      .poisonPet(chatId, { userId: who.userId, firstName: who.firstName })
      .catch((err) => console.error("poisoning crime failed", chatId, who.userId, err));
  }
  if (who.card === "store") {
    await storage.recordStoreActivity(chatId, { kind: "feed", userId: who.userId, firstName: who.firstName, label: result.pet.name });
  }
  return result;
}

export type MedicineOutcome =
  | { kind: "CURED"; pet: PetStatus; price: number; balance: number | null; usedHeld: boolean; held: number; was: "sick" | "poisoned"; poisoners: { userId: number; firstName: string }[]; news: MuseumNews }
  | { kind: "HEALTHY"; pet: PetStatus }
  | { kind: "CANT_AFFORD"; price: number; balance: number }
  | { kind: "GONE"; eulogy: PetEulogy }
  | { kind: "STALE" };

// Medicine: the one path for the pet card's button and the store page. A held dose goes first (nothing charged); with none held it
// charges ITEMS.medicine (cheaper on sale days) as a buy-and-use. Either way it asks the pet, and gives back exactly what it took
// (the dose, or the beans) unless the pet was cured, throw included. The post names nobody's reason: it never says what was
// cured, so poison looks like any other sickness. One shown on the store card is a store activity line; one shown on the pet card is that card's own last action.
export async function giveMedicine(
  api: Api,
  storage: StorageService,
  chatId: number,
  input: { petId: number; userId: number; firstName: string; card: ActionCard; museum?: boolean }
): Promise<MedicineOutcome> {
  const { petId, userId, firstName, card, museum } = input;
  const item = ITEMS.medicine;
  const usedHeld = await storage.useStoreItem(chatId, userId, "medicine");
  let price = 0;
  let balance: number | null = null;
  if (!usedHeld) {
    const charged = await storage.chargeWallet(chatId, {
      userId,
      firstName,
      amount: item.price,
      source: "medicine",
      label: item.name,
      onSale: item.onSale,
    });
    if (!charged.ok) {
      return { kind: "CANT_AFFORD", price: charged.amount, balance: charged.balance };
    }
    price = charged.amount;
    balance = charged.balance;
  }
  const undo = () =>
    usedHeld
      ? storage.giveBackStoreItem(chatId, userId, "medicine")
      : storage.refundWallet(chatId, { userId, firstName, amount: price, source: "medicine", label: "Medicine (refund)" });
  let result: Awaited<ReturnType<StorageService["medicatePet"]>>;
  try {
    result = await storage.medicatePet(chatId, { petId, userId, firstName, card });
  } catch (err) {
    await undo();
    throw err;
  }
  if (result.result !== "CURED") {
    await undo();
    if (result.result === "HEALTHY") {
      return { kind: "HEALTHY", pet: result.pet };
    }
    return result.result === "GONE" ? { kind: "GONE", eulogy: result.eulogy } : { kind: "STALE" };
  }
  const pet = result.pet;
  try {
    await api.sendMessage(chatId, `💊 ${firstName} gave ${pet.name} medicine.`, {
      ...(pet.threadId !== null && { message_thread_id: pet.threadId }),
    });
    if (card === "store") {
      await storage.recordStoreActivity(chatId, { kind: "medicine", userId, firstName, label: pet.name });
    }
  } catch (err) {
    console.error(err); // the cure stands; only its announcement failed
  }
  // The giver's trophies (Nurse, Paramedic) come back for their pop-up or toast. Each poisoner's Pulled Through (lawless) is only
  // recorded: they see it on their own page, and nothing here ever names them.
  const news = await recordMuseumEvent(storage, chatId, { kind: "cure", userId, firstName, was: result.was }, museum);
  for (const poisoner of result.poisoners) {
    await recordMuseumEvent(storage, chatId, { kind: "poison_ended", userId: poisoner.userId, firstName: poisoner.firstName, outcome: "survived" });
  }
  const held = await storage.getItemCount(chatId, userId, "medicine");
  return { kind: "CURED", pet, price, balance, usedHeld, held, was: result.was, poisoners: result.poisoners, news };
}

// One message per death, in the order they happened, into the pet's own topic. For anything that settles the pets (a
// lookup can find one died since the last look, and returns its eulogy exactly once), here and on the store page.
export async function postPetEulogies(api: Api, storage: StorageService, chatId: number, eulogies: PetEulogy[]): Promise<void> {
  for (const eulogy of eulogies) {
    await api.sendMessage(chatId, formatEulogy(eulogy), {
      parse_mode: "HTML",
      ...(eulogy.threadId !== null && { message_thread_id: eulogy.threadId }),
    });
    // The poisoner's trophy (lawless): recorded, never posted. They see it on their own page.
    for (const { userId, firstName } of eulogy.poisonedBy) {
      await recordMuseumEvent(storage, chatId, { kind: "poison_ended", userId, firstName, outcome: "died" });
    }
  }
}

const CAUSE_LABELS: Record<PetEulogy["cause"], string> = {
  starved: "starved",
  ran_away: "ran away",
  put_down: "put down",
  overfed: "overfed to death",
  car_crash: "crashed the car",
  sick: "died sick",
  poisoned: "poisoned",
};

function petTitle(pet: { name: string; species: string; emoji: string }): string {
  return `<b>${escapeHtml(pet.name)}</b> the ${pet.species} ${pet.emoji}`;
}

const NO_PET_MESSAGE = "There's no pet here. Use /adopt to get one.";

// What a pet view depends on in a chat (see PetComposer.viewOptions). storeUrl is a freshly signed link into the store page
// for a Pick a fish button, or null for none.
export interface PetViewOptions {
  fishFeeding: boolean;
  medicine: boolean;
  storeUrl: string | null;
}

// A card's text and buttons. petId is the pet it shows, or null for the summary of several pets (or nobody), which is
// what the chat's remembered pet card records.
export interface PetView {
  text: string;
  keyboard: InlineKeyboard | null;
  petId: number | null;
}

// The one place a pet card's text and buttons are put together. allPets: the chat has two or more pets, so the card
// has a button back to the summary.
function petCardView(pet: PetStatus, allPets: boolean, options: PetViewOptions): PetView {
  return { text: formatCard(pet), keyboard: cardKeyboard(pet, allPets, options), petId: pet.id };
}

// What /pet shows and every tap on a pet card turns into: the card of the pet with petId if it's still living, else
// (petId null, or that pet has died) what /pet shows: one pet's card as it's always been, or with two or more, a summary
// with a "check on" button each. With none (everyone died since the card was posted), just the nudge to adopt, and no
// buttons. Used by the composer and by the store page's refresh of the latest card.
export function renderPetView(pets: PetStatus[], petId: number | null, options: PetViewOptions): PetView {
  const chosen = petId === null ? undefined : pets.find((p) => p.id === petId);
  if (chosen) {
    return petCardView(chosen, pets.length >= 2, options);
  }
  const [only] = pets;
  if (pets.length === 0 || !only) {
    return { text: NO_PET_MESSAGE, keyboard: null, petId: null };
  }
  if (pets.length === 1) {
    return petCardView(only, false, options);
  }
  const keyboard = new InlineKeyboard();
  for (const pet of pets) {
    keyboard.text(`🔍 Check on ${pet.name}`, `pet:view:${pet.id}`).row();
  }
  return { text: formatSummary(pets), keyboard, petId: null };
}

// Each pet on two lines, its name and then its meters indented under it:
//   🐶 Bluey the dog
//      🍖 80% · 💛 60%
function formatSummary(pets: PetStatus[]): string {
  const lines = pets.flatMap((pet) => [
    `${pet.emoji} <b>${escapeHtml(pet.name)}</b> the ${pet.species}`,
    `   🍖 ${Math.round(pet.food)}% · 💛 ${Math.round(pet.mood)}%${statusSuffix(pet)}`,
  ]);
  return [`🐾 <b>The pets</b>`, ``, ...lines].join("\n");
}

// With fishing on, Feed takes the tapper's oldest fish, and Pick a fish (when the store page is on offer) opens the page
// to choose one; the page's origin is the pet card, so what's done there shows on this card. allPets adds a last row back
// to the summary, for chats with two or more pets. medicine: the store is on here, so a sick pet's card offers the cure
// (it shows for sick and poisoned alike).
function cardKeyboard(pet: PetStatus, allPets: boolean, options: PetViewOptions): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  if (options.fishFeeding) {
    keyboard.text("🐟 Feed", `pet:feed:${pet.id}`);
    if (options.storeUrl) {
      keyboard.url("🛒 Pick a fish", options.storeUrl);
    }
    keyboard.row();
  } else {
    keyboard.text("🍖 Feed", `pet:feed:${pet.id}`);
  }
  keyboard.text("🤚 Pet", `pet:pet:${pet.id}`).text("🎾 Play", `pet:play:${pet.id}`);
  if (options.medicine && pet.status !== "healthy") {
    keyboard.row().text("💊 Give medicine", `pet:med:${pet.id}`);
  }
  return allPets ? keyboard.row().text("◀ All pets", ALL_DATA) : keyboard;
}

// The tapper's own pop-up, in second person. Plain text: Telegram pop-ups don't render HTML. fish: the one the pet was
// fed, named in a feed's pop-up with how long it was held.
export function actionPopup(pet: PetStatus, effect: FeedEffect = "normal", fish: Pick<HeldFish, "species" | "caughtAt"> | null = null): string {
  const { kind, food, trick } = pet.lastAction!;
  const name = pet.name;
  const popups: Record<PetAction, () => string> = {
    // A poisoned feed reads exactly like a normal one.
    fed: () => {
      if (effect === "sick") {
        return `🤢 You fed ${name} a rotten ${fish?.species ?? "fish"}.`;
      }
      if (!fish) {
        return `${food ?? "🍖"} You fed ${name}!`;
      }
      const days = heldDays(fish.caughtAt, nowSec());
      return `🍽️ You fed ${name} your ${days === 0 ? `${fish.species}, caught today` : `${days}-day-old ${fish.species}`}.`;
    },
    medicated: () => `💊 You gave ${name} medicine.`,
    petted: () => `🤚 You pet ${name}!`,
    overfed: () => `🤮 ${name} was already full and threw up on you!`,
    zoomies: () => `💨 ${name} zoomZoom'd with you!`,
    fetch: () => `🎾 ${name} played fetch with you!`,
    bored: () => `🥱 ${name} ignored you!`,
    bit: () => `🦷 ${name} bit you!`,
    learned: () => `🎓 You taught ${name} a new trick: ${trickTitle(trick)}!`,
    trick: () => `🪄 ${trickLine(trick, name, "you", "your")}`,
    botched: () => `💥 ${name} tried to parallel park your car, hit a parked minivan, and is now being sued. ${name} never learned to drive.`,
  };
  return popups[kind]();
}

// A PET_TRICKS line with the names filled in. A trick that's since been removed from the list still
// gets a generic line.
function trickLine(trick: string | null, pet: string, person: string, possessive: string): string {
  const template = PET_TRICKS.find((t) => t.name === trick)?.line ?? "{pet} did a trick for {person}.";
  return template.replace("{pet}", pet).replace("{person's}", possessive).replace("{person}", person);
}

function formatCard(pet: PetStatus): string {
  const rarity = pet.rarity === "ultra" ? " 🌟" : pet.rarity === "rare" ? " ✨" : "";
  return [
    `${petTitle(pet)}${rarity}`,
    `<i>${moodLine(pet)}</i>`,
    // Bar lines start with an emoji (all the same width) so the bars line up; the words go underneath,
    // since "Food" and "Mood" render at different widths in Telegram's proportional font.
    `🍖 ${meterBar(pet.food, "🟥")}`,
    `Food ${Math.round(pet.food)}%`,
    `💛 ${meterBar(pet.mood, "🟦")}`,
    `Mood ${Math.round(pet.mood)}%`,
    ...(PET_STATUSES[pet.status].cardLabel ? [PET_STATUSES[pet.status].cardLabel] : []),
    ...(pet.tricksKnown > 0 ? [`🎓 Knows ${pluralTricks(pet.tricksKnown)}`] : []),
    ...(pet.lastAction ? [lastActionLine(pet)] : []),
  ].join("\n");
}

// " · 🤢 Sick" on the summary's meter line (sick and poisoned alike), or nothing for a healthy pet.
function statusSuffix(pet: PetStatus): string {
  const label = PET_STATUSES[pet.status].cardLabel;
  return label ? ` · ${label}` : "";
}

function lastActionLine(pet: PetStatus): string {
  const { kind, by, food, trick } = pet.lastAction!;
  const who = escapeHtml(by);
  const name = escapeHtml(pet.name);
  switch (kind) {
    case "fed":
      return `${food ?? "🍖"} ${who} fed ${name}.`;
    case "petted":
      return `🤚 ${who} pet ${name}.`;
    case "overfed":
      return `🤮 ${who} overfed ${name}.`;
    case "zoomies":
      return `💨 ${name} zoomZoom'd with ${who}.`;
    case "fetch":
      return `🎾 ${who} played fetch with ${name}.`;
    case "bored":
      return `🥱 ${name} ignored ${who}.`;
    case "bit":
      return `🦷 ${name} bit ${who}.`;
    case "learned":
      return `🎓 ${who} taught ${name} a new trick: ${trickTitle(trick)}.`;
    case "trick":
      return `🪄 ${trickLine(trick, name, who, `${who}'s`)}`;
    case "medicated":
      return `💊 ${who} gave ${name} medicine.`;
    case "botched":
      return `💥 ${name} botched parallel parking ${who}'s car. Lawsuit pending.`;
  }
}

// "file taxes" -> "File taxes", for "a new trick: File taxes!"
function trickTitle(trick: string | null): string {
  const name = trick ?? "something";
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function pluralTricks(count: number): string {
  return `${count} trick${count === 1 ? "" : "s"}`;
}

function bitMessage(pet: PetStatus, by: string): string {
  const name = `<b>${escapeHtml(pet.name)}</b>`;
  const who = escapeHtml(by);
  return random([
    `🦷 ${who} tried to play with ${name}. ${name} bit ${who}.`,
    `🦷 ${name} bit ${who}. Hard.`,
    `🦷 ${who} played too rough and ${name} bit back.`,
  ]);
}

function parkingMessage(pet: PetStatus, by: string): string {
  const name = `<b>${escapeHtml(pet.name)}</b>`;
  const who = escapeHtml(by);
  return random([
    `💥 ${name} tried to parallel park ${who}'s car and backed straight into a minivan. The owner is suing. ${name} never learned to drive.`,
    `💥 ${name} parallel parked ${who}'s car into another car. Lawyers have been contacted.`,
    `💥 ${name} learned to park before it learned to drive. ${who}'s car is totaled and there's a lawsuit.`,
  ]);
}

export function overfedMessage(pet: PetStatus, by: string): string {
  const name = `<b>${escapeHtml(pet.name)}</b>`;
  const who = escapeHtml(by);
  return random([
    `🤮 ${who} fed ${name} when it was already full. ${name} threw up everywhere.`,
    `🤮 ${name} threw up all over ${who}'s shoes. It was already full, ${who}.`,
    `🤮 ${who} overfed ${name}. Someone get a mop.`,
  ]);
}

// Telegram can't color text, so the bars are colored square emoji: 10 squares, one per 10%.
function meterBar(value: number, filledSquare: string): string {
  const filled = Math.round(Math.max(0, Math.min(100, value)) / 10);
  return filledSquare.repeat(filled) + "⬜".repeat(10 - filled);
}

function moodLine(pet: PetStatus): string {
  const name = escapeHtml(pet.name);
  if (pet.food <= 0) {
    return `${name} is starving. This is not a drill.`;
  }
  if (pet.food < PET_CONFIG.HUNGRY_BELOW) {
    return `${name} keeps looking at you, then at the empty bowl.`;
  }
  if (pet.mood <= PET_CONFIG.MISERABLE_WARNING_AT) {
    return `${name} is staring at the wall with dead eyes.`;
  }
  if (pet.mood < 40) {
    return `${name} seems a little down.`;
  }
  if (pet.mood >= 80 && pet.food >= 60) {
    return `${name} is thriving.`;
  }
  return `${name} is doing fine, all things considered.`;
}

// The pet begging in someone's /fish reply (see fishing.ts), when it's hungry or lonely — the only nudge
// before it's dying, and it lands on the one person holding a fresh fish. Plain text, like the rest of
// that reply. null when the pet's fine.
export function petDesireLine(pet: PetPeek, caught: "fish" | "trash"): string | null {
  const name = pet.name;
  const lead = `${pet.emoji} ${name}`;
  if (pet.food <= PET_CONFIG.STARVING_WARNING_AT) {
    return random(
      caught === "fish"
        ? [`${lead} is trying to climb into your bucket. Feed it from /pet.`, `${lead} hasn't eaten in ages and is staring at your fish. /pet`]
        : [`${lead} tried to eat that anyway. It's starving. /pet`, `${lead} is so hungry it's licking the bucket. /pet`]
    );
  }
  if (pet.food <= PET_CONFIG.HUNGRY_WARNING_AT) {
    return random(
      caught === "fish"
        ? [`${lead} smells your catch and drools.`, `${lead} followed you down to the dock. It looks hungry.`, `${lead} is eyeing your fish.`]
        : [`${lead} sniffs it hopefully. It's hungry.`, `${lead} looks at your catch, then at you. It was hoping for a fish.`]
    );
  }
  if (pet.mood <= PET_CONFIG.MISERABLE_WARNING_AT) {
    return random([
      `${lead} watches you fish from a distance. It looks lonely.`,
      `${lead} sat next to you on the dock and sighed. Nobody's played with it lately.`,
    ]);
  }
  return null;
}

// Feeding with an empty bucket: in-character, and a pointer to where fish come from. Plain text (pop-up).
function emptyBucketMessage(name: string): string {
  return random([
    `🪣 Your bucket's empty. ${name} sniffs your hands and looks away. Go /fish first.`,
    `🪣 ${name} stares at your empty hands. No fish, no food. Try /fish.`,
    `🪣 You don't have any fish. ${name} has standards. /fish`,
  ]);
}

function formatEulogy(e: PetEulogy): string {
  const title = petTitle(e);
  const headline =
    e.cause === "starved"
      ? `🪦 ${title} has died of starvation.`
      : e.cause === "ran_away"
        ? `🧳 ${title} ran away. Nobody showed it any love.`
        : e.cause === "car_crash"
          ? `🚗💥 ${title} crashed the car and died. The car curse is real.`
          : e.cause === "overfed"
            ? `🤮 ${title} threw up one last time and never got back up.`
            : e.cause === "poisoned"
              ? `☠️ ${title} died. The vet found rat poison.`
              : e.cause === "sick"
                ? `🪦 ${title} died sick. Something it ate didn't agree with it.`
                : `🪦 ${title} has been put down by management.`;
  const lines = [
    headline,
    `${formatDate(e.adoptedAt)} – ${formatDate(e.diedAt)} (${formatLifespan(e.diedAt - e.adoptedAt)})`,
    ...(e.tricksKnown > 0 ? [`It knew ${pluralTricks(e.tricksKnown)}.`] : []),
    ``,
  ];

  if (e.cause === "starved") {
    lines.push(
      e.lastFedBy && e.lastFedAt !== null
        ? `Last fed by ${escapeHtml(e.lastFedBy)}, ${formatLifespan(e.diedAt - e.lastFedAt)} before the end.`
        : `Nobody ever fed it.`
    );
    if (e.onlyPetted.length > 0) {
      lines.push(`${listNames(e.onlyPetted)} petted it but never fed it.`);
    }
  } else if (e.cause === "ran_away") {
    lines.push(
      e.lastPettedBy && e.lastPettedAt !== null
        ? `Last petted by ${escapeHtml(e.lastPettedBy)}, ${formatLifespan(e.diedAt - e.lastPettedAt)} before it left.`
        : `Nobody ever petted it.`
    );
    if (e.onlyFed.length > 0) {
      lines.push(`${listNames(e.onlyFed)} fed it but never once petted it.`);
    }
  } else if (e.cause === "car_crash" && e.lastActionBy) {
    lines.push(`${escapeHtml(e.lastActionBy)} was the one who handed it the keys.`);
  }
  lines.push(``, `Use /adopt to try again.`);
  return lines.join("\n");
}

function listNames(names: string[]): string {
  return joinList(names.map(escapeHtml));
}

// "A", "A and B", "A, B, and C". Joins as-is, so escape first.
function joinList(items: string[]): string {
  return items.length <= 2 ? items.join(" and ") : `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

function formatDate(epochSec: number): string {
  return formatEasternDate(epochSec);
}

function formatLifespan(seconds: number): string {
  const hours = Math.max(0, Math.round(seconds / 3600));
  if (hours < 48) {
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  }
  const days = Math.round(hours / 24);
  return `${days} days`;
}

// The tapper's cooldown pop-up (also the Stash's feed refusal on the store page). Plain text.
export function cooldownMessage(name: string, action: PetInput): string {
  return random(
    {
      feed: [`You fed ${name} recently. Give someone else a turn!`, `${name} is still chewing your last meal. Let someone else have a go!`],
      pet: [`You pet ${name} recently. Give someone else a turn!`, `${name} has had plenty of you for now. Let someone else have a go!`],
      play: [`You played with ${name} recently. Give someone else a turn!`, `${name} is worn out from you. Let someone else have a go!`],
    }[action]
  );
}
