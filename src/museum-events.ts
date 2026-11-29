import type { Api } from "grammy";
import type { StorageService } from "./storage-service.js";
import type { MuseumEvent } from "./awards.js";
import type { BackfillPart, EarnedAward } from "./durable-objects/museum.js";
import { AWARDS } from "./museum-catalogue.js";
import { easternToUtc, toSqliteDatetime } from "./eastern-time.js";

// The one way anything reports to the museum (see docs/museum-plan.md). After a cast, a sale, a feed, and so on, the
// code that did it calls recordMuseumEvent, which:
//   1. records the event in the Museum DO (counters, trophies, chat-firsts);
//   2. runs any backfill the chat's museum hasn't had yet, from the Fishing, Store, and Pet DOs' summaries (the very
//      first one opens the museum, with one announcement);
//   3. decides last month's champion, if that's due, from the Fishing DO's biggest catch;
// and hands back what to tell people: lines for the reply (a new trophy) and posts for the chat (chat-firsts, the
// opening, a champion). The museum counts even while its feature is switched off, so nothing is missed, but then
// nothing is shown: the news comes back empty.
//
// A museum problem never breaks whatever reported to it: every failure is logged and comes back as no news.

export interface MuseumNews {
  earned: EarnedAward[];
  lines: string[]; // for the reply to whatever earned them
  posts: string[]; // for the chat, as messages of their own
}

const NO_NEWS: MuseumNews = { earned: [], lines: [], posts: [] };

// show: whether the museum feature is on in this chat (callers usually have the flags already). Omitted, it's looked up.
export async function recordMuseumEvent(storage: StorageService, chatId: number, event: MuseumEvent, show?: boolean): Promise<MuseumNews> {
  try {
    const result = await storage.recordMuseumEvent(chatId, event);
    const posts = [...result.honors, ...(await settle(storage, chatId, result.missing, result.championMonth))];
    if (!(show ?? (await museumOn(storage, chatId)))) {
      return NO_NEWS;
    }
    return { earned: result.earned, lines: trophyLines(result.earned), posts };
  } catch (err) {
    console.error("museum event failed", chatId, event.kind, err);
    return NO_NEWS;
  }
}

// Brings the museum up to date without an event (before showing it): any missing backfill and the champion. Returns
// posts for the chat, like recordMuseumEvent's.
export async function syncMuseum(storage: StorageService, chatId: number): Promise<string[]> {
  try {
    const { missing, championMonth } = await storage.getMuseumPending(chatId);
    return await settle(storage, chatId, missing, championMonth);
  } catch (err) {
    console.error("museum sync failed", chatId, err);
    return [];
  }
}

async function museumOn(storage: StorageService, chatId: number): Promise<boolean> {
  return (await storage.getChatFeatures(chatId)).museum.enabled;
}

async function settle(storage: StorageService, chatId: number, missing: string[], championMonth: string | null): Promise<string[]> {
  const posts: string[] = [];
  if (missing.length > 0) {
    const parts = await backfillParts(storage, chatId, missing);
    const { granted, opened } = await storage.backfillMuseum(chatId, parts);
    if (opened) {
      posts.push(
        granted > 0
          ? `🏛️ The museum is open. ${granted.toLocaleString("en-US")} ${granted === 1 ? "trophy" : "trophies"} awarded for past glory. /museum`
          : `🏛️ The museum is open. /museum`
      );
    }
  }
  // At most a few months behind (a chat that hasn't fished in a while); each event catches up one more.
  if (championMonth !== null) {
    const [year, month] = championMonth.split("-").map(Number) as [number, number];
    const next = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
    const from = toSqliteDatetime(easternToUtc(year, month, 1, 0));
    const to = toSqliteDatetime(easternToUtc(next.year, next.month, 1, 0));
    const winner = await storage.getBiggestCatchBetween(chatId, from, to);
    const line = await storage.grantMuseumChampion(chatId, championMonth, winner);
    if (line) {
      posts.push(line);
    }
  }
  return posts;
}

// Each missing backfill set's summary, fetched in parallel. fishing:1 and bottles:1 come from the same call.
async function backfillParts(storage: StorageService, chatId: number, missing: string[]): Promise<BackfillPart[]> {
  const wants = (set: string) => missing.includes(set);
  const honorsWanted = AWARDS.flatMap((award) => (award.honor ? [{ awardId: award.id, first: award.honor.first }] : []));
  const [fishing, honors, store, pet] = await Promise.all([
    wants("fishing:1") || wants("bottles:1") ? storage.getFishingAwardSummary(chatId) : null,
    wants("fishing:1") ? storage.getFirstCatches(chatId, honorsWanted) : [],
    wants("store:1") ? storage.getStoreAwardSummary(chatId) : null,
    wants("pet:1") ? storage.getPetAwardSummary(chatId) : null,
  ]);
  const parts: BackfillPart[] = [];
  if (fishing && wants("fishing:1")) {
    parts.push({ set: "fishing:1", stats: fishing.fishing, honors });
  }
  if (fishing && wants("bottles:1")) {
    parts.push({ set: "bottles:1", stats: fishing.bottles, honors: [] });
  }
  if (store) {
    parts.push({ set: "store:1", stats: store, honors: [] });
  }
  if (pet) {
    parts.push({ set: "pet:1", stats: pet, honors: [] });
  }
  return parts;
}

// "🏅 Trophy: 🦴 Living Fossil", or "🏅 3 new trophies: 🎣 💯 🐓. /trophies".
export function trophyLines(earned: EarnedAward[]): string[] {
  if (earned.length === 0) {
    return [];
  }
  if (earned.length === 1) {
    return [`🏅 Trophy: ${earned[0]!.emoji} ${earned[0]!.name}`];
  }
  return [`🏅 ${earned.length} new trophies: ${earned.map((a) => a.emoji).join(" ")}. /trophies`];
}

// Telegram rejects pop-ups longer than this.
const POPUP_MAX = 200;

// A pop-up's text with museum trophy lines after it, if they fit (they're only a bonus: the trophy is in the case
// either way).
export function withTrophyLines(text: string, lines: string[]): string {
  const withLines = [text, ...lines].join("\n");
  return withLines.length <= POPUP_MAX ? withLines : text;
}

// Posts museum news into the chat (plain text, so names need no escaping), in a forum topic if threadId is set.
// Failures are only logged.
export async function postMuseumNews(api: Api, chatId: number, threadId: number | null, posts: string[]): Promise<void> {
  for (const text of posts) {
    await api
      .sendMessage(chatId, text, {
        link_preview_options: { is_disabled: true },
        ...(threadId !== null && { message_thread_id: threadId }),
      })
      .catch((err) => console.error("museum post failed", chatId, err));
  }
}
