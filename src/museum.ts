import { Composer } from "grammy";
import { type MyContext, realReplyTo, replyHTML } from "./context.js";
import type { StorageService } from "./storage-service.js";
import { postMuseumNews, syncMuseum } from "./museum-events.js";
import { AWARDS } from "./museum-catalogue.js";
import { escapeHtml } from "./util.js";

// The trophies /trophies counts against: everything but the lawless group.
const PUBLIC_AWARDS = AWARDS.filter((award) => award.group !== "lawless");

// The "museum" feature (see features.ts and docs/museum-plan.md). Everything to look at lives in the store page's Museum
// tab, which people find on their own: there's no /museum command and no "the museum is open" post. The one command is
// the public side:
//   /trophies -> your trophy case as a row of emoji, or, as a reply to someone's message, theirs
// Trophies themselves are earned everywhere else (see museum-events.ts).
export class MuseumComposer extends Composer<MyContext> {
  constructor(private storage: StorageService) {
    super();
    this.command("trophies", (ctx) => this.sendTrophies(ctx));
  }

  // Brings the museum up to date first (a chat's very first look opens it, with its backfill), and posts whatever that
  // turned up before the answer.
  private async sync(ctx: MyContext, chatId: number) {
    await postMuseumNews(ctx.api, chatId, ctx.message?.message_thread_id ?? null, await syncMuseum(this.storage, chatId));
  }

  // As a reply to someone, their case; otherwise your own. Earned trophies in the order they were earned. It's public, so
  // the lawless group is left out entirely, even from your own (getTrophies never sends it), and from the "x of N" count.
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
    const registryEarned = earned.filter((t) => PUBLIC_AWARDS.some((a) => a.id === t.id)).length;
    if (earned.length === 0) {
      await replyHTML(ctx, `🏅 ${name} hasn't earned any trophies yet.`);
      return;
    }
    const lines = [`🏅 <b>${name}'s trophies</b> (${registryEarned} of ${PUBLIC_AWARDS.length})`, earned.map((t) => t.emoji).join(" ")];
    const newest = earned[earned.length - 1]!;
    lines.push(`Latest: ${newest.emoji} ${escapeHtml(newest.name)}`);
    await replyHTML(ctx, lines.join("\n"));
  }
}
