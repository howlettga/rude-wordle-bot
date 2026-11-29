import { Composer, InlineKeyboard } from "grammy";
import { type MyContext, realReplyTo, replyHTML } from "./context.js";
import type { StorageService } from "./storage-service.js";
import type { FeatureFlags } from "./features.js";
import { storeUrlFor, type StoreLinks } from "./store.js";
import { postMuseumNews, syncMuseum } from "./museum-events.js";
import { AWARDS } from "./museum-catalogue.js";
import { escapeHtml } from "./util.js";

// The "museum" feature (see features.ts and docs/museum-plan.md). Everything to look at lives in the store page's Museum
// tab; these two commands are the public side:
//   /museum   -> a short summary for the chat (cases filled, collections finished, the latest donation) with an
//                🏛️ Open museum button that opens the page on the Museum. Titles stay out of it: they're a mystery
//                until you hold one
//   /trophies -> your trophy case as a row of emoji, or, as a reply to someone's message, theirs
// Trophies themselves are earned everywhere else (see museum-events.ts).
export class MuseumComposer extends Composer<MyContext> {
  constructor(
    private storage: StorageService,
    private links: StoreLinks,
    private features: (ctx: MyContext) => Promise<FeatureFlags>
  ) {
    super();
    this.command("museum", (ctx) => this.sendSummary(ctx));
    this.command("trophies", (ctx) => this.sendTrophies(ctx));
  }

  // Brings the museum up to date first (a chat's very first look opens it, with its backfill), and posts whatever that
  // turned up before the answer.
  private async sync(ctx: MyContext, chatId: number) {
    await postMuseumNews(ctx.api, chatId, ctx.message?.message_thread_id ?? null, await syncMuseum(this.storage, chatId));
  }

  private async sendSummary(ctx: MyContext) {
    if (!ctx.chat) {
      return;
    }
    const chatId = ctx.chat.id;
    await this.sync(ctx, chatId);
    const features = await this.features(ctx);
    const [summary, url] = await Promise.all([
      this.storage.getMuseumSummary(chatId),
      features.store.enabled ? storeUrlFor(chatId, this.links, "museum") : Promise.resolve(null),
    ]);
    const lines = [
      `🏛️ <b>The Museum</b>`,
      "",
      `${summary.filled} of ${summary.total} cases filled · ${summary.completed} of ${summary.collections} collections complete`,
    ];
    if (summary.latest) {
      const { donorName, item, weight } = summary.latest;
      const what = weight === null ? item : `${weight.toFixed(1)} lb ${item}`;
      lines.push(`Latest: ${escapeHtml(donorName)}'s ${escapeHtml(what)}`);
    } else {
      lines.push(`Every case is empty. Donate a fish in the store.`);
    }
    await ctx.reply(lines.join("\n"), {
      parse_mode: "HTML",
      ...(url !== null && { reply_markup: new InlineKeyboard().url("🏛️ Open museum", url) }),
      ...(ctx.message?.message_thread_id !== undefined && { message_thread_id: ctx.message.message_thread_id }),
    });
  }

  // As a reply to someone, their case; otherwise your own. Earned trophies in the order they were earned.
  private async sendTrophies(ctx: MyContext) {
    if (!ctx.chat || !ctx.from) {
      return;
    }
    const chatId = ctx.chat.id;
    const replied = realReplyTo(ctx)?.from;
    const target = replied && !replied.is_bot ? replied : ctx.from;
    await this.sync(ctx, chatId);
    const { trophies } = await this.storage.getTrophies(chatId, target.id);
    const name = escapeHtml(target.first_name);
    const earned = trophies.filter((t) => t.earned).sort((a, b) => (a.earnedAt ?? 0) - (b.earnedAt ?? 0));
    const registryEarned = earned.filter((t) => AWARDS.some((a) => a.id === t.id)).length;
    if (earned.length === 0) {
      await replyHTML(ctx, `🏅 ${name} hasn't earned any trophies yet.`);
      return;
    }
    const lines = [`🏅 <b>${name}'s trophies</b> (${registryEarned} of ${AWARDS.length})`, earned.map((t) => t.emoji).join(" ")];
    const newest = earned[earned.length - 1]!;
    lines.push(`Latest: ${newest.emoji} ${escapeHtml(newest.name)}`);
    await replyHTML(ctx, lines.join("\n"));
  }
}
