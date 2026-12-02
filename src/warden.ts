import { Api, Composer, InlineKeyboard, type MiddlewareFn } from "grammy";
import type { Message, MessageEntity } from "grammy/types";
import type { Env } from "./main.js";
import { replyToMessage, type MyContext } from "./context.js";
import type { StorageService } from "./storage-service.js";
import type { ArrestNotice, ArrestResolution, DockedFish, WardenEffect } from "./durable-objects/fishing.js";
import type { StoreFineResult, StoreImpoundResult, StockItemId } from "./durable-objects/store.js";
import type { FineBase } from "./warden-math.js";
import type { MuseumEvent } from "./awards.js";
import { buildStorage } from "./build-storage.js";
import { POPUP_MAX, postMuseumNews, recordMuseumEvent } from "./museum-events.js";
import { crimeOn, type FeatureFlags } from "./features.js";
import { SPECIES_CATALOGUE, rotatingLine } from "./fishing-math.js";
import { OFFENSES, WARDEN, classifyActivity, looseLipsPattern, type ActivityInput } from "./warden-math.js";
import {
  ARREST_FOOTER,
  ARREST_FOOTER_NO_RUN,
  ARREST_LINES,
  FISHING_THREAD_LINES,
  INTRO_LINE,
  STEAL_INTRO_LINE,
  OUTCOME_LINES,
  PACK_LINES,
  PAY_POPUP,
  IMPOUND_TOWED_LINE,
  IMPOUND_TOWED_POPUP,
  PENALTY_LINE,
  PENALTY_LINE_BROKE,
  STEAL_LINES,
  STEAL_POPUP,
  PARDON_LINES,
  VOID_LINE,
  fillLine,
} from "./warden-lines.js";

// The game warden's Worker glue (see docs/poaching-plan.md), like museum-events.ts for the museum: the one place that
// connects the Fishing DO (where the warden decides everything; see wardenHears, resolveArrest and alarm), the Store DO
// (fines), and Telegram (the arrest posts and their buttons). Nothing here branches on an offense: the lines come from
// ARREST_LINES by the arrest's offense and line key, and the penalty from the DO's resolution.
//
// Lines are picked with rotatingLine(lines, `${chatId}:${key}`, arrestId), so one arrest always gets the same line and
// the settled message can rebuild it.
//
// The museum hears about everything the warden does here (see reportToMuseum below): the arrest, the bust or getaway,
// a correct tip's reward, a fine paid in full, a lost trail, a false report. Every one of those trophies is
// lawless, so their lines go nowhere: the trophy is in its holder's case on the page. Only the posts go out (other
// museum news, never a lawless trophy).

// Every giveaway word, and every species by name, built once.
export const LOOSE_LIPS: RegExp = looseLipsPattern(SPECIES_CATALOGUE.map((entry) => entry.id));

// The arrest buttons, whatever the offense, and the /fish reply's Steal and Pack up (fish:steal:<catchId>, fish:pack:<catchId>).
const ARREST_BUTTON = /^warden:(\d+):(pay|run)$/;
export const FISH_BUTTON = /^fish:(steal|pack):(\d+)$/;

type ReplyTo = ArrestNotice["replyTo"];

// ---- The chat hook ----

// Sees every message and reaction in the chat, before any conversation's waitFor can swallow it (see bot.ts for where
// it's registered). For a new message or a newly added reaction from a person (not a bot, not a channel) in a group,
// while crimeOn: classifies it (classifyActivity) and asks the warden (wardenHears) before next(), so the roll uses the
// heat from before this message (a poach in this same /fish counts from the next message on). An arrest is posted after
// next() returns, so it lands after whatever the message itself got. Nothing about the message is stored: the
// loose-lips quote lives only in memory, until the arrest post. Never throws, and always calls next().
export function wardenHook(storage: StorageService, features: (ctx: MyContext) => Promise<FeatureFlags>): MiddlewareFn<MyContext> {
  return async (ctx, next) => {
    let arrest: { notice: ArrestNotice; quote: string | null } | null = null;
    try {
      arrest = await hear(storage, features, ctx);
    } catch (err) {
      console.error("warden hook failed", ctx.chat?.id, err);
    }
    try {
      await next();
    } finally {
      if (arrest && ctx.chat) {
        await postArrest(ctx.api, storage, ctx.chat.id, arrest.notice, arrest.quote).catch((err) =>
          console.error("arrest post failed", ctx.chat?.id, arrest?.notice.arrestId, err)
        );
      }
    }
  };
}

async function hear(
  storage: StorageService,
  features: (ctx: MyContext) => Promise<FeatureFlags>,
  ctx: MyContext
): Promise<{ notice: ArrestNotice; quote: string | null } | null> {
  const chat = ctx.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    return null;
  }
  const activity = activityOf(ctx);
  if (!activity || !crimeOn(await features(ctx))) {
    return null;
  }
  const trigger = classifyActivity(activity.input, LOOSE_LIPS);
  const hearing = await storage.wardenHears(chat.id, {
    userId: activity.userId,
    firstName: activity.firstName,
    trigger,
    replyTo: activity.replyTo,
  });
  if (hearing.kind !== "arrest") {
    return null;
  }
  return { notice: hearing.notice, quote: trigger === "loose_lips" ? quoteOf(activity.input.text) : null };
}

// Who did what: a new message (edits never reach here: they're edited_message updates), or a reaction with at least one
// newly added emoji. A reaction's arrest replies to the message reacted to (its thread isn't in the update; Telegram
// keeps a reply in the replied message's topic).
function activityOf(ctx: MyContext): { userId: number; firstName: string; input: ActivityInput; replyTo: ReplyTo } | null {
  const message = ctx.message;
  if (message) {
    const from = message.from;
    // sender_chat: a channel post or an anonymous admin, not a person.
    if (!from || from.is_bot || message.sender_chat) {
      return null;
    }
    const entity = message.entities?.find((e) => e.type === "bot_command" && e.offset === 0);
    const command = entity && message.text ? (message.text.slice(1, entity.length).split("@")[0] ?? "").toLowerCase() : null;
    return {
      userId: from.id,
      firstName: from.first_name,
      input: { text: message.text ?? message.caption ?? null, command, isReaction: false },
      replyTo: { messageId: message.message_id, threadId: message.message_thread_id ?? null },
    };
  }
  const reaction = ctx.messageReaction;
  if (reaction) {
    const user = reaction.user;
    if (!user || user.is_bot) {
      return null;
    }
    const { emojiAdded, customEmojiAdded, paidAdded } = ctx.reactions();
    if (emojiAdded.length === 0 && customEmojiAdded.length === 0 && !paidAdded) {
      return null;
    }
    return {
      userId: user.id,
      firstName: user.first_name,
      input: { text: null, command: null, isReaction: true },
      replyTo: { messageId: reaction.message_id, threadId: null },
    };
  }
  return null;
}

// The start of the giveaway, LOOSE_LIPS_QUOTE_MAX characters (whole characters, so an emoji is never cut in half), on
// one line.
function quoteOf(text: string | null): string | null {
  if (text === null) {
    return null;
  }
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  return chars.length > WARDEN.LOOSE_LIPS_QUOTE_MAX ? `${chars.slice(0, WARDEN.LOOSE_LIPS_QUOTE_MAX).join("").trimEnd()}…` : chars.join("");
}

// ---- Posting and settling an arrest ----

// The arrest's own line. Loose lips without its quote (only the hook has it) falls back to the message lines.
function arrestLine(chatId: number, arrest: Pick<ArrestNotice, "arrestId" | "firstName" | "offense" | "lineKey">, quote: string | null): string {
  const key = arrest.lineKey === "loose_lips" && quote === null ? "message" : arrest.lineKey;
  const line = rotatingLine(ARREST_LINES[arrest.offense][key], `${chatId}:arrest:${key}`, arrest.arrestId);
  return fillLine(line, { name: arrest.firstName, quote: quote ?? "" });
}

// Posts an arrest: its line and the footer, plain text, with "💸 Pay up" and (unless they're on the run) "🏃 Run for it".
// A reply to what gave them away, in its thread, or a fresh post in the main thread; if the reply fails (the message is
// gone), a fresh post instead. Then the DO learns the post's id, so the settlement can edit it.
export async function postArrest(api: Api, storage: StorageService, chatId: number, notice: ArrestNotice, quote: string | null): Promise<void> {
  const text = `${arrestLine(chatId, notice, quote)}\n\n${notice.canRun ? ARREST_FOOTER : ARREST_FOOTER_NO_RUN}`;
  const keyboard = new InlineKeyboard().text("💸 Pay up", `warden:${notice.arrestId}:pay`);
  if (notice.canRun) {
    keyboard.text("🏃 Run for it", `warden:${notice.arrestId}:run`);
  }
  let sent: Message.TextMessage | null = null;
  const replyTo = notice.replyTo;
  if (replyTo) {
    sent = await api
      .sendMessage(chatId, text, {
        reply_markup: keyboard,
        reply_parameters: { message_id: replyTo.messageId },
        ...(replyTo.threadId !== null && { message_thread_id: replyTo.threadId }),
      })
      .catch((err) => {
        console.error("arrest reply failed, posting fresh", chatId, notice.arrestId, err);
        return null;
      });
  }
  if (!sent) {
    const thread = await freshThread(storage, chatId);
    sent = await api.sendMessage(chatId, text, { reply_markup: keyboard, ...(thread !== null && { message_thread_id: thread }) });
  }
  const threadId = sent.is_topic_message ? (sent.message_thread_id ?? null) : null;
  await storage.recordArrestMessage(chatId, notice.arrestId, sent.message_id, threadId);
  await reportToMuseum(api, storage, chatId, threadId, [
    {
      userId: notice.userId,
      firstName: notice.firstName,
      kind: "arrest",
      offense: notice.offense,
      trigger: notice.lineKey,
      minutesSinceHot: notice.minutesSinceHot,
    },
  ]);
}

// What the tapper's pop-up needs: the outcome, and the fine as charged (null for a good run, or if charging failed).
// impound: what the bust towed, null for a good run or if impounding failed (the retry will do it).
export interface SettledArrest {
  outcome: ArrestResolution["outcome"];
  fine: StoreFineResult | null;
  impound: StoreImpoundResult | null;
}

// Finishes a resolved arrest (the DO has already decided and written it): the fine through collectFine (every outcome
// but a good run; wallet only, retry-safe by arrest id), then the arrest message edited (buttons off, the outcome, and the
// penalty unless they got away), then the museum's events. Each step's failure is logged and the rest still run. Nothing
// public ever says there was a tip, or who called it in. shown: the arrest message's text as posted, when the caller has it
// (a button tap), so the edit keeps its first line exactly; otherwise it's rebuilt (a loose-lips quote can't be, so that
// line is left off).
export async function settleArrest(
  api: Api,
  storage: StorageService,
  chatId: number,
  resolution: ArrestResolution,
  shown?: string | null
): Promise<SettledArrest> {
  let fine: StoreFineResult | null = null;
  let impound: StoreImpoundResult | null = null;
  if (resolution.outcome !== "ran") {
    ({ fine, impound } = await collectBust(storage, chatId, resolution));
    // The offense's penalty names the held goods a bust takes (rat poison, for poisoning). A failure is logged, never fatal.
    for (const item of OFFENSES[resolution.offense].penalty.seizeItems) {
      await storage
        .seizeStoreItems(chatId, resolution.userId, item as StockItemId)
        .catch((err) => console.error("arrest seize failed", chatId, resolution.arrestId, item, err));
    }
  }

  const first = shown ? (shown.split("\n\n")[0] ?? null) : resolution.lineKey === "loose_lips" ? null : arrestLine(chatId, resolution, null);
  const outcome = [outcomeLine(chatId, resolution), ...(resolution.outcome === "ran" ? [] : [penaltyLine(resolution, fine, impound)])].join("\n");
  const text = first ? `${first}\n\n${outcome}` : outcome;
  try {
    if (resolution.messageId === null) {
      throw new Error("the arrest was never posted");
    }
    await api.editMessageText(chatId, resolution.messageId, text);
  } catch (err) {
    console.error("arrest edit failed, posting fresh", chatId, resolution.arrestId, err);
    await api
      .sendMessage(chatId, text, { ...(resolution.threadId !== null && { message_thread_id: resolution.threadId }) })
      .catch((postErr) => console.error("arrest outcome post failed", chatId, resolution.arrestId, postErr));
  }

  // The museum: how it ended for them, and 🧾 Paid in Full when the wallet covered the whole fine (private, like every lawless
  // trophy).
  const arrested = { userId: resolution.userId, firstName: resolution.firstName };
  const paidInFull = fine !== null && fine.amount > 0 && fine.paid === fine.amount;
  await reportToMuseum(api, storage, chatId, resolution.threadId, [
    { ...arrested, kind: "bust_choice", choice: OUTCOME_KEY[resolution.outcome] },
    ...(paidInFull ? [{ ...arrested, kind: "fine_cleared" as const }] : []),
  ]);
  return { outcome: resolution.outcome, fine, impound };
}

// Records each event with the museum, in order, and posts whatever it has for the whole chat (a chat-first honor,
// the museum's opening, a champion) in threadId. The trophy lines are never shown anywhere public (see the top of this
// file). A museum problem never breaks the warden: recordMuseumEvent and postMuseumNews only log.
async function reportToMuseum(api: Api, storage: StorageService, chatId: number, threadId: number | null, events: MuseumEvent[]): Promise<void> {
  const posts: string[] = [];
  for (const event of events) {
    posts.push(...(await recordMuseumEvent(storage, chatId, event)).posts);
  }
  await postMuseumNews(api, chatId, threadId, posts);
}

// A bust's fine through collectFine (wallet only), then its impound (every outcome but a good run; both idempotent by arrest id),
// then markFineDone (else the DO's alarm runs this again; see Fishing.retryFine). Returns the fine, or null if charging it failed,
// and the impound, or null if that failed (the retry does it again, or never for a row from before p was stored: priors undefined).
async function collectBust(
  storage: StorageService,
  chatId: number,
  bust: { arrestId: number; userId: number; firstName: string; fine: FineBase; priors?: number }
): Promise<{ fine: StoreFineResult | null; impound: StoreImpoundResult | null }> {
  let fine: StoreFineResult;
  try {
    fine = await storage.collectFine(chatId, {
      userId: bust.userId,
      firstName: bust.firstName,
      reason: "bust",
      refId: bust.arrestId,
      base: bust.fine,
    });
  } catch (err) {
    console.error("arrest fine failed", chatId, bust.arrestId, err);
    return { fine: null, impound: null };
  }
  let impound: StoreImpoundResult | null = null;
  if (bust.priors !== undefined) {
    try {
      impound = await storage.impoundGear(chatId, { userId: bust.userId, arrestId: bust.arrestId, priors: bust.priors });
    } catch (err) {
      console.error("arrest impound failed", chatId, bust.arrestId, err);
      return { fine, impound: null }; // not marked done: the retry runs the fine (a no-op) and the impound again
    }
  }
  await markFineDone(storage, chatId, "arrest", bust.arrestId);
  return { fine, impound };
}

async function markFineDone(storage: StorageService, chatId: number, kind: "arrest" | "tip", id: number): Promise<void> {
  try {
    await storage.markFineDone(chatId, kind, id);
  } catch (err) {
    console.error("marking the fine done failed", chatId, kind, id, err);
  }
}

// Beans as the lines want them: no 🫘 (the line adds it), thousands separated.
function beans(amount: number): string {
  return amount.toLocaleString("en-US");
}

const OUTCOME_KEY = { paid: "pay", defaulted: "default", ran: "run_ok", run_failed: "run_fail" } as const;

function outcomeLine(chatId: number, resolution: ArrestResolution): string {
  const key = OUTCOME_KEY[resolution.outcome];
  return fillLine(rotatingLine(OUTCOME_LINES[key], `${chatId}:arrest_outcome:${key}`, resolution.arrestId), { name: resolution.firstName });
}

// "The warden took a 141.6 lb tuna and 2 more and 🫘140 off Dan. Suspended until Thursday." The fine is the one assessed; if
// the wallet couldn't cover it (PENALTY_LINE_BROKE), what it did cover; if charging it failed, the base's flat part.
function penaltyLine(resolution: ArrestResolution, fine: StoreFineResult | null, impound: StoreImpoundResult | null): string {
  const vars = {
    name: resolution.firstName,
    fish: seizedText(resolution.seized),
    amount: beans(fine?.amount ?? resolution.fine.flat),
    paid: beans(fine?.paid ?? 0),
    days: suspensionText(resolution),
  };
  const line = fillLine(fine && fine.paid < fine.amount ? PENALTY_LINE_BROKE : PENALTY_LINE, vars);
  return impound?.impounded ? `${line}\n${fillLine(IMPOUND_TOWED_LINE, { name: resolution.firstName })}` : line;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// What {days} reads as in the penalty line: "for the rest of today" with no days after it, else "until Thursday" (the weekday
// they can fish again), or "until next Thursday" a week or more out.
function suspensionText(resolution: Pick<ArrestResolution, "suspendDays" | "backOn">): string {
  if (resolution.suspendDays <= 0 || resolution.backOn === null) {
    return "for the rest of today";
  }
  const [year, month, day] = resolution.backOn.split("-").map(Number);
  const weekday = WEEKDAYS[new Date(Date.UTC(year!, month! - 1, day!)).getUTCDay()]!;
  return `until ${resolution.suspendDays + 1 >= 7 ? "next " : ""}${weekday}`;
}

// The heaviest seized fish by name, and how many more: "a 141.6 lb tuna and 2 more", "an 8.2 lb pike", "nothing".
function seizedText(seized: ArrestResolution["seized"]): string {
  const [heaviest, ...rest] = seized;
  if (!heaviest) {
    return "nothing";
  }
  const weight = heaviest.weight.toFixed(1);
  const whole = weight.split(".")[0]!;
  const article = whole.startsWith("8") || whole === "11" || whole === "18" ? "an" : "a";
  const fish = `${article} ${weight} lb ${heaviest.species}`;
  return rest.length > 0 ? `${fish} and ${rest.length} more` : fish;
}

// ---- Fresh posts ----

// Where a fresh warden post goes (an arrest with no message to reply to, a void or a steal that can't edit in
// place): /setfishingthread's thread, else the thread of the last /fish, else the main chat (null). A problem reading it is
// the main chat.
async function freshThread(storage: StorageService, chatId: number): Promise<number | null> {
  try {
    return await storage.getWardenThread(chatId);
  } catch (err) {
    console.error("reading the fishing thread failed", chatId, err);
    return null;
  }
}

// Edits a post to text (buttons off), or if there's nothing to edit or the edit fails, posts it fresh in freshThread.
async function editOrPost(api: Api, storage: StorageService, chatId: number, replyTo: ArrestNotice["replyTo"], text: string): Promise<void> {
  if (replyTo) {
    try {
      await api.editMessageText(chatId, replyTo.messageId, text);
      return;
    } catch (err) {
      console.error("warden edit failed, posting fresh", chatId, replyTo.messageId, err);
    }
  }
  const thread = await freshThread(storage, chatId);
  await api
    .sendMessage(chatId, text, { ...(thread !== null && { message_thread_id: thread }) })
    .catch((err) => console.error("warden post failed", chatId, err));
}

// A /fish reply with a line added under its catch (blank line between) and its buttons off: the one way a steal or a pack up
// edits a reply. original is the reply as it was sent (the tapped message's text and entities: Telegram hands both back on
// the callback, and the reply was sent plain, so editing with the same entities keeps it exactly). The offsets stay valid
// because the line is only appended. With no original (the message is gone from the callback), the catch can't be kept: the
// buttons are just removed and the line is posted fresh (editOrPost), never an edit that would wipe the catch.
async function appendToFishReply(
  api: Api,
  storage: StorageService,
  chatId: number,
  replyTo: ArrestNotice["replyTo"],
  original: { text: string; entities?: MessageEntity[] } | null,
  line: string
): Promise<void> {
  if (replyTo && original) {
    try {
      await api.editMessageText(chatId, replyTo.messageId, `${original.text}\n\n${line}`, {
        ...(original.entities && original.entities.length > 0 && { entities: original.entities }),
      });
      return;
    } catch (err) {
      console.error("fish reply edit failed, posting fresh", chatId, replyTo.messageId, err);
    }
  } else if (replyTo) {
    await api.editMessageReplyMarkup(chatId, replyTo.messageId).catch((err) => console.error("fish reply buttons failed", chatId, err));
  }
  await editOrPost(api, storage, chatId, null, line);
}

// "32.1 lb pike": the {fish} of the steal and pack lines.
function dockFishText(fish: DockedFish["fish"]): string {
  return `${fish.weight.toFixed(1)} lb ${fish.species}`;
}

// A /fish reply's line when it's stolen or packed, the same one every time it's rebuilt.
function dockLine(lines: readonly string[], set: string, chatId: number, dock: DockedFish): string {
  return fillLine(rotatingLine(lines, `${chatId}:${set}`, dock.catchId), { name: dock.firstName, fish: dockFishText(dock.fish) });
}

// ---- The alarm's outbound half ----

// What the Fishing DO's alarm decided, done on the Worker side: an arrest posted (a tip's or a settled one: a fresh post, no
// quote), a default settled, a void arrest's post edited to VOID_LINE, a false report fined (FALSE_REPORT_FINE through
// collectFine, wallet only, retry-safe by tip id) with its private notice and its museum event, a correct tip's reward
// (payBounty, retry-safe by tip id) with its notice, a bust's fine charged again (collect_fine: the DO's retry of a fine not
// marked done), a lost trail's museum event. Each effect's failure is logged and the rest
// still run. Never throws.
export async function runWardenEffects(env: Env, chatId: number, effects: WardenEffect[]): Promise<void> {
  if (effects.length === 0) {
    return;
  }
  const storage = buildStorage(env);
  const api = new Api(env.BOT_TOKEN);
  for (const effect of effects) {
    try {
      switch (effect.kind) {
        case "arrest":
          await postArrest(api, storage, chatId, effect.notice, null);
          break;
        case "settle":
          await settleArrest(api, storage, chatId, effect.resolution);
          break;
        case "void":
          await editOrPost(api, storage, chatId, { messageId: effect.messageId, threadId: effect.threadId }, fillLine(VOID_LINE, { name: effect.firstName }));
          break;
        case "collect_fine":
          await collectBust(storage, chatId, effect);
          break;
        case "false_report": {
          const fine = await storage.collectFine(chatId, {
            userId: effect.userId,
            firstName: effect.firstName,
            reason: "false_report",
            refId: effect.tipId,
            base: { flat: WARDEN.TIP.FALSE_REPORT_FINE },
          });
          await markFineDone(storage, chatId, "tip", effect.tipId);
          const broke = fine.paid === 0;
          await storage.addWardenNotice(chatId, effect.userId, broke ? "false_report_broke" : "false_report", broke ? fine.amount : fine.paid);
          await reportToMuseum(api, storage, chatId, null, [{ userId: effect.userId, firstName: effect.firstName, kind: "false_report" }]);
          break;
        }
        case "tip_reward": {
          const reward = await storage.payBounty(chatId, {
            userId: effect.userId,
            firstName: effect.firstName,
            source: "tip",
            itemId: effect.tipId,
            amount: WARDEN.TIP.REWARD,
            label: `Tip reward 🫘${WARDEN.TIP.REWARD}`,
          });
          await markFineDone(storage, chatId, "tip", effect.tipId);
          if (reward.paid) {
            await storage.addWardenNotice(chatId, effect.userId, "tip_paid", WARDEN.TIP.REWARD);
            await reportToMuseum(api, storage, chatId, null, [{ userId: effect.userId, firstName: effect.firstName, kind: "tip_hit" }]);
          }
          break;
        }
        case "trail_lost":
          // Its notice is already written. The museum gets what happened in the window: messages sent while hot, and
          // whether they fenced while hot (🤫 Lying Low, 🕶️ Hiding in Plain Sight, 🧥 Hot Goods).
          await reportToMuseum(api, storage, chatId, null, [
            { userId: effect.userId, firstName: effect.firstName, kind: "trail_lost", messages: effect.messages, fencedHot: effect.fencedHot },
          ]);
          break;
      }
    } catch (err) {
      console.error("warden effect failed", chatId, effect.kind, err);
    }
  }
}

// The owner's /pardon, ungated: it works whether or not the crime switch is on. A reply to someone's message pardons that
// person, otherwise the owner. Their open arrest's post, if there is one, is edited to VOID_LINE.
export class PardonComposer extends Composer<MyContext> {
  constructor(
    private storage: StorageService,
    private ownerChatId: number | undefined
  ) {
    super();
    this.command("pardon", (ctx) => this.handlePardon(ctx));
  }

  private async handlePardon(ctx: MyContext) {
    if (!ctx.from || !ctx.chat) {
      return;
    }
    if (this.ownerChatId === undefined || ctx.from.id !== this.ownerChatId) {
      await replyToMessage(ctx, PARDON_LINES.notOwner);
      return;
    }
    const target = ctx.message?.reply_to_message?.from ?? ctx.from;
    const result = await this.storage.pardon(ctx.chat.id, target.id);
    // The gear comes out of the impound lot too, free (the Store DO owns it). A failure there is logged, never fatal.
    const released = await this.storage
      .pardonImpound(ctx.chat.id, target.id)
      .catch((err) => (console.error("pardon impound failed", ctx.chat?.id, target.id, err), false));
    if (!result.pardoned && !released) {
      await replyToMessage(ctx, PARDON_LINES.nothing);
      return;
    }
    if (result.voided) {
      await editOrPost(
        ctx.api,
        this.storage,
        ctx.chat.id,
        { messageId: result.voided.messageId, threadId: result.voided.threadId },
        fillLine(VOID_LINE, { name: result.voided.firstName })
      ).catch((err) => console.error("pardon void edit failed", ctx.chat?.id, err));
    }
    await replyToMessage(ctx, fillLine(PARDON_LINES.done, { name: target.first_name }));
  }
}

// ---- The buttons ----

// warden:<arrestId>:pay|run, whatever the offense. Only the arrested person can tap; the DO says so. The tap settles it
// (settleArrest), then a private pop-up: what the fine took, or how the run went. And fish:steal|pack:<catchId> on a /fish
// reply (see tapFish). Gated in bot.ts by the poaching switch.
export class WardenComposer extends Composer<MyContext> {
  constructor(
    private storage: StorageService,
    private ownerChatId: number | undefined
  ) {
    super();
    this.callbackQuery(ARREST_BUTTON, (ctx) => this.tap(ctx));
    this.callbackQuery(FISH_BUTTON, (ctx) => this.tapFish(ctx));
    this.command("setfishingthread", (ctx) => this.handleSetFishingThread(ctx));
  }

  // Owner-only, like /setmarketthread. Run inside a topic, it sets where fresh warden posts go (see freshThread). With `off`, or
  // outside a topic (in General), it clears it: they go to the thread of the last /fish, else the main chat.
  private async handleSetFishingThread(ctx: MyContext) {
    if (this.ownerChatId === undefined || ctx.from?.id !== this.ownerChatId || !ctx.chat) {
      return;
    }
    const off = String(ctx.match ?? "").trim().toLowerCase() === "off";
    const threadId = off ? null : (ctx.message?.message_thread_id ?? null);
    await this.storage.setFishingThread(ctx.chat.id, threadId);
    await replyToMessage(ctx, threadId !== null ? FISHING_THREAD_LINES.set : FISHING_THREAD_LINES.off);
  }

  private async tap(ctx: MyContext) {
    const match = typeof ctx.match === "string" ? null : ctx.match;
    if (!ctx.chat || !ctx.from || !ctx.callbackQuery || !match) {
      await ctx.answerCallbackQuery();
      return;
    }
    const chatId = ctx.chat.id;
    const result = await this.storage.resolveArrest(chatId, {
      arrestId: Number(match[1]),
      userId: ctx.from.id,
      choice: match[2] === "run" ? "run" : "pay",
    });
    if (!result.ok) {
      await ctx.answerCallbackQuery({
        text: result.reason === "NOT_YOURS" ? "That's not your arrest." : "That's already settled.",
        show_alert: true,
      });
      return;
    }
    const message = ctx.callbackQuery.message;
    const shown = message && "text" in message ? (message.text ?? null) : null;
    const settled = await settleArrest(ctx.api, this.storage, chatId, result.resolution, shown);
    await ctx.answerCallbackQuery({ text: tapPopup(chatId, result.resolution, settled), show_alert: true });
  }

  // 🫳 Steal and 🎒 Pack up on a /fish reply. The tapped reply is edited in place (the Worker has its message), falling back
  // to a fresh post in freshThread. The other docked replies a pack up secures lose their buttons (a failure is logged).
  private async tapFish(ctx: MyContext) {
    const match = typeof ctx.match === "string" ? null : ctx.match;
    if (!ctx.chat || !ctx.from || !ctx.callbackQuery || !match) {
      await ctx.answerCallbackQuery();
      return;
    }
    const chatId = ctx.chat.id;
    const catchId = Number(match[2]);
    const message = ctx.callbackQuery.message;
    const here: ArrestNotice["replyTo"] = message ? { messageId: message.message_id, threadId: message.message_thread_id ?? null } : null;
    const original = message && "text" in message && message.text ? { text: message.text, ...(message.entities && { entities: message.entities }) } : null;

    if (match[1] === "steal") {
      const result = await this.storage.stealFish(chatId, { catchId, userId: ctx.from.id, firstName: ctx.from.first_name, replyTo: here });
      if (!result.ok) {
        const text =
          result.reason === "OWN"
            ? STEAL_POPUP.own
            : result.reason === "LIMIT"
              ? STEAL_POPUP.limit
              : result.reason === "LATE"
                ? STEAL_POPUP.late
                : result.reason === "SUSPENDED"
                  ? STEAL_POPUP.suspended
                  : STEAL_POPUP.packed;
        await ctx.answerCallbackQuery({ text, show_alert: true });
        return;
      }
      await appendToFishReply(ctx.api, this.storage, chatId, here, original, dockLine(STEAL_LINES, "steal", chatId, result.dock));
      // Caught red-handed: the arrest replies to this dock message, after the anonymous steal line above.
      if (result.arrest) {
        await postArrest(ctx.api, this.storage, chatId, result.arrest, null).catch((err) =>
          console.error("arrest post failed", chatId, result.arrest?.arrestId, err)
        );
      }
      await ctx.answerCallbackQuery({
        text: popup([result.arrest ? STEAL_POPUP.caught : STEAL_POPUP.stolen, ...(result.intro ? [STEAL_INTRO_LINE] : [])]),
        show_alert: true,
      });
      return;
    }

    const result = await this.storage.packUp(chatId, { catchId, userId: ctx.from.id });
    if (!result.ok) {
      const text =
        result.reason === "NOT_YOURS" ? "That's not your fish." : result.reason === "PACKED" ? STEAL_POPUP.packed : "That fish is already gone.";
      await ctx.answerCallbackQuery({ text, show_alert: true });
      return;
    }
    await appendToFishReply(ctx.api, this.storage, chatId, here, original, dockLine(PACK_LINES, "pack", chatId, result.tapped));
    for (const other of result.others) {
      if (other.replyTo) {
        await ctx.api.editMessageReplyMarkup(chatId, other.replyTo.messageId).catch((err) => console.error("pack up edit failed", chatId, other.catchId, err));
      }
    }
    await ctx.answerCallbackQuery({ text: result.intro ? INTRO_LINE : "Packed up.", show_alert: true });
  }
}

// A pop-up's lines, kept inside the pop-up limit.
function popup(lines: string[]): string {
  const text = lines.join("\n");
  return text.length <= POPUP_MAX ? text : (lines[0] ?? "").slice(0, POPUP_MAX);
}

// The tapper's pop-up: how the run went (the same line the message got), then what the fine took from the wallet.
function tapPopup(chatId: number, resolution: ArrestResolution, settled: SettledArrest): string {
  const lines: string[] = [];
  if (resolution.outcome === "ran" || resolution.outcome === "run_failed") {
    lines.push(outcomeLine(chatId, resolution));
  }
  const { fine } = settled;
  if (fine) {
    lines.push(
      fine.paid >= fine.amount
        ? fillLine(PAY_POPUP.paid, { amount: beans(fine.amount) })
        : fillLine(PAY_POPUP.broke, { paid: beans(fine.paid) })
    );
  }
  if (settled.impound?.impounded) {
    lines.push(fillLine(IMPOUND_TOWED_POPUP, { fee: beans(settled.impound.fee) }));
  }
  const text = lines.join("\n");
  return text.length <= POPUP_MAX ? text : (lines[lines.length - 1] ?? "").slice(0, POPUP_MAX);
}
