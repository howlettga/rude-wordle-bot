// Our Community Garden in the chat: the /garden card, its Water and Harvest buttons, and the helpers the Mini App's API uses to keep
// the card and the chat's news in step (design in docs/garden-plan.md; every line of copy is in garden-lines.ts).
//
// Exports for webapp/api.ts:
//   refreshGardenCard(api, storage, chatId, links, view?): Promise<void>
//     Edits the latest /garden card to match the garden now. Pass the view you already have (after the action's community() call)
//     so settling events aren't spent here; without one it reads the garden itself and posts any news that read produced.
//     "message is not modified" is ignored, other failures are logged. No card yet: does nothing.
//   gardenNewsFor(view, extra?): string[]
//     The posts to try from view.events (the weekly result, plots opening or closing, trouble) and, in `extra.bigCrop`, a harvest
//     of someone else's crop. Plain text. Trouble and the big crop are capped per day, which postGardenNews enforces.
//   postGardenNews(api, storage, chatId, posts): Promise<void>
//     Sends the posts to the garden card's thread (the store card's if there is no garden card), claiming the daily cap first for
//     trouble and the big crop. Failures are only logged.
//   setLastLine: the card's last line is stored as plain text and escaped when the card is drawn, so callers pass names unescaped.
import { Composer, InlineKeyboard, type Api } from "grammy";
import type { MyContext } from "./context.js";
import type { StorageService } from "./storage-service.js";
import type { CommunityView } from "./durable-objects/garden.js";
import { gardenOn } from "./features.js";
import { PLANT_BY_ID } from "./garden-plants.js";
import { GARDEN_CONFIG, type SoilBand } from "./garden-math.js";
import * as lines from "./garden-lines.js";
import { formatEasternClock } from "./eastern-time.js";
import { storeUrlFor, type StoreLinks } from "./store.js";
import { POPUP_MAX, postMuseumNews, recordMuseumEvent, withTrophyLines, type MuseumNews } from "./museum-events.js";
import type { MuseumEvent } from "./awards.js";
import { escapeHtml } from "./util.js";

const nowSec = () => Math.floor(Date.now() / 1000);

// "3:00 PM" -> "3:00pm", Eastern, the way garden lines write a time.
function untilText(epochSec: number): string {
  return formatEasternClock(epochSec).replace(/\s*(AM|PM)$/i, (_m, ap: string) => ap.toLowerCase());
}

// An empty tile shows its soil: brown for fine ground, orange once tired, yellow when worn out.
function emptySquare(band: SoilBand): string {
  if (band === "depleted") return "🟨";
  if (band === "tired") return "🟧";
  return "🟫";
}

// The card's text and buttons for a garden. openUrl is the signed Open the garden link, or null for no such button.
export function renderGardenCard(view: CommunityView, openUrl: string | null): { text: string; keyboard: InlineKeyboard } {
  const rows: string[] = [];
  for (let r = 0; r < view.size; r++) {
    rows.push(
      view.tiles
        .filter((tile) => tile.row === r)
        .sort((a, b) => a.col - b.col)
        .map((tile) => (tile.state === "empty" ? emptySquare(tile.soil) : tile.emoji))
        .join("")
    );
  }
  const parts = [
    lines.CARD_TITLE,
    rows.join("\n"),
    lines.statusLine({ thirsty: view.counts.thirsty, ripe: view.counts.ripe, wilting: view.counts.wilting, can: view.can.available }),
    lines.landLine(view.mood),
  ];
  if (view.lastLine) parts.push(escapeHtml(view.lastLine));
  const keyboard = new InlineKeyboard().text("💧 Water", "garden:water").text("🧺 Harvest", "garden:harvest");
  if (openUrl) keyboard.row().url("🌱 Open the garden", openUrl);
  return { text: parts.join("\n\n"), keyboard };
}

// The posts a view calls for. Several judgements at once (a quiet chat) say only the latest result, at the current size.
export function gardenNewsFor(
  view: CommunityView,
  extra?: { bigCrop?: { picker: string; planter: string; emoji: string; plant: string } }
): string[] {
  const posts: string[] = [];
  const latest = view.events.judged[view.events.judged.length - 1];
  if (latest) posts.push(lines.weekly(latest, view.size));
  if (view.events.plotsOpened) posts.push(lines.plotsOpened);
  if (view.events.plotsClosed) posts.push(lines.plotsClosed);
  if (view.events.trouble) posts.push(lines.trouble);
  if (extra?.bigCrop) {
    const { picker, planter, emoji, plant } = extra.bigCrop;
    posts.push(lines.bigCrop(picker, planter, emoji, plant));
  }
  return posts;
}

// Which daily cap a post falls under, if any: trouble and the big crop. (The weekly and plots posts start differently.)
function cappedKind(post: string): "trouble" | "big_crop" | null {
  if (post === lines.trouble) return "trouble";
  if (post.startsWith("🧺 ")) return "big_crop";
  return null;
}

async function newsThread(storage: StorageService, chatId: number): Promise<number | null> {
  const garden = await storage.latestGardenCard(chatId).catch(() => null);
  if (garden) return garden.threadId;
  const store = await storage.getLatestStoreCard(chatId).catch(() => null);
  return store ? store.threadId : null;
}

export async function postGardenNews(api: Api, storage: StorageService, chatId: number, posts: string[]): Promise<void> {
  if (posts.length === 0) return;
  const allowed: string[] = [];
  for (const post of posts) {
    const kind = cappedKind(post);
    if (kind !== null) {
      const claimed = await storage.claimGardenPost(chatId, kind).catch((err) => {
        console.error("claimGardenPost failed", chatId, err);
        return false;
      });
      if (!claimed) continue;
    }
    allowed.push(post);
  }
  if (allowed.length === 0) return;
  await postMuseumNews(api, chatId, await newsThread(storage, chatId), allowed);
}

// What went to seed becomes the card's last line when nothing else just happened.
function seedLine(view: CommunityView): string | null {
  const seeded = view.events.wentToSeed[view.events.wentToSeed.length - 1];
  if (!seeded) return null;
  const plant = PLANT_BY_ID.get(seeded.plant);
  if (!plant) return null;
  return lines.wentToSeed(plant.stages[plant.stages.length - 1] ?? "🌱", plant.name.toLowerCase());
}

async function cardFor(storage: StorageService, chatId: number, links: StoreLinks, view: CommunityView) {
  return renderGardenCard(view, await storeUrlFor(chatId, links, "garden"));
}

export async function refreshGardenCard(api: Api, storage: StorageService, chatId: number, links: StoreLinks, view?: CommunityView): Promise<void> {
  try {
    const card = await storage.latestGardenCard(chatId);
    if (!card) return;
    let current = view;
    if (!current) {
      // No user here: the card reads the same for everyone.
      current = await storage.community(chatId, 0, "");
      const seed = seedLine(current);
      if (seed) {
        await storage.setCommunityLine(chatId, seed);
        current = { ...current, lastLine: seed };
      }
      await postGardenNews(api, storage, chatId, gardenNewsFor(current));
    }
    const { text, keyboard } = await cardFor(storage, chatId, links, current);
    await api
      .editMessageText(chatId, card.messageId, text, { parse_mode: "HTML", reply_markup: keyboard, link_preview_options: { is_disabled: true } })
      .catch((err) => {
        if (!/message is not modified/i.test(String(err?.description ?? err?.message ?? err))) console.error("garden card edit failed", chatId, err);
      });
  } catch (err) {
    console.error("refreshGardenCard failed", chatId, err);
  }
}

export class GardenComposer extends Composer<MyContext> {
  constructor(
    private storage: StorageService,
    private links: StoreLinks
  ) {
    super();
    this.command("garden", (ctx) => this.sendCard(ctx));
    this.callbackQuery("garden:water", (ctx) => this.water(ctx));
    this.callbackQuery("garden:harvest", (ctx) => this.harvest(ctx));
  }

  private async live(chatId: number): Promise<boolean> {
    return gardenOn(await this.storage.getChatFeatures(chatId));
  }

  private async sendCard(ctx: MyContext) {
    if (!ctx.chat || !ctx.from) return;
    const chatId = ctx.chat.id;
    if (!(await this.live(chatId))) {
      await ctx.reply("The garden is turned off in this chat.");
      return;
    }
    let view = await this.storage.community(chatId, ctx.from.id, ctx.from.first_name);
    const seed = seedLine(view);
    if (seed) {
      await this.storage.setCommunityLine(chatId, seed);
      view = { ...view, lastLine: seed };
    }
    const { text, keyboard } = await cardFor(this.storage, chatId, this.links, view);
    const sent = await ctx.reply(text, {
      parse_mode: "HTML",
      reply_markup: keyboard,
      link_preview_options: { is_disabled: true },
      ...(ctx.message?.message_thread_id !== undefined && { message_thread_id: ctx.message.message_thread_id }),
    });
    await this.storage
      .recordGardenCard(chatId, { messageId: sent.message_id, threadId: sent.message_thread_id ?? null })
      .catch((err) => console.error("recordGardenCard failed", chatId, err));
    await postGardenNews(ctx.api, this.storage, chatId, gardenNewsFor(view));
  }

  // Tells the museum about something done from a button, and returns its news (see museum-events.ts). The garden_water and
  // harvest shapes are the ones awards.ts defines (garden_water {tiles, others}; harvest {plant, count, fromOther, garden}).
  private async museum(ctx: MyContext, chatId: number, event: Record<string, unknown>): Promise<MuseumNews> {
    return recordMuseumEvent(this.storage, chatId, { ...event, userId: ctx.from!.id, firstName: ctx.from!.first_name } as MuseumEvent);
  }

  // After a button: store the line, redraw the card, send whatever the garden's settling and the action call for, then the pop-up.
  private async finish(ctx: MyContext, chatId: number, line: string, popup: string, news: MuseumNews, extra?: Parameters<typeof gardenNewsFor>[1]) {
    await this.storage.setCommunityLine(chatId, line).catch((err) => console.error("setCommunityLine failed", chatId, err));
    const view = await this.storage.community(chatId, ctx.from!.id, ctx.from!.first_name);
    await refreshGardenCard(ctx.api, this.storage, chatId, this.links, { ...view, lastLine: line });
    await ctx.answerCallbackQuery({ text: withTrophyLines(popup, news.lines).slice(0, POPUP_MAX), show_alert: true });
    await postGardenNews(ctx.api, this.storage, chatId, gardenNewsFor(view, extra));
    if (news.posts.length > 0) {
      await postMuseumNews(ctx.api, chatId, ctx.callbackQuery?.message?.message_thread_id ?? null, news.posts);
    }
  }

  private async water(ctx: MyContext) {
    if (!ctx.chat || !ctx.from) return;
    const chatId = ctx.chat.id;
    if (!(await this.live(chatId))) {
      await ctx.answerCallbackQuery({ text: "The garden is turned off in this chat." });
      return;
    }
    const result = await this.storage.communityWater(chatId, { userId: ctx.from.id, firstName: ctx.from.first_name });
    if (!result.ok) {
      const text = result.reason === "CAN_RESTING" ? lines.canResting((result.nextAt - nowSec()) / 60) : lines.nothingThirsty;
      await ctx.answerCallbackQuery({ text, show_alert: true });
      return;
    }
    const news = await this.museum(ctx, chatId, { kind: "garden_water", tiles: result.watered, others: result.others });
    await this.finish(ctx, chatId, lines.activityWatered(ctx.from.first_name, Math.random), lines.watered(result.watered, Math.random), news);
  }

  private async harvest(ctx: MyContext) {
    if (!ctx.chat || !ctx.from) return;
    const chatId = ctx.chat.id;
    if (!(await this.live(chatId))) {
      await ctx.answerCallbackQuery({ text: "The garden is turned off in this chat." });
      return;
    }
    const result = await this.storage.communityHarvest(chatId, { userId: ctx.from.id, firstName: ctx.from.first_name });
    if (!result.ok) {
      const text = result.reason === "FIRST_DIBS" ? lines.firstDibs(result.planterName, untilText(result.until)) : lines.nothingToHarvest;
      await ctx.answerCallbackQuery({ text, show_alert: true });
      return;
    }
    const plant = PLANT_BY_ID.get(result.plant);
    const emoji = plant?.harvest?.produce ?? "🧺";
    const fromOther = !result.garden && result.planterId !== null && result.planterId !== ctx.from.id;
    const news = await this.museum(ctx, chatId, { kind: "harvest", plant: result.plant, count: result.count, fromOther, garden: "community" });
    const big =
      fromOther && plant !== undefined && result.count * plant.value >= GARDEN_CONFIG.COMMUNITY.BIG_CROP_VALUE
        ? { picker: ctx.from.first_name, planter: result.planterName ?? "a neighbour", emoji, plant: plant.name.toLowerCase() }
        : undefined;
    await this.finish(
      ctx,
      chatId,
      lines.activityHarvested(ctx.from.first_name, result.count, emoji, Math.random),
      lines.harvested(result.count, emoji, Math.random),
      news,
      big ? { bigCrop: big } : undefined
    );
  }
}
