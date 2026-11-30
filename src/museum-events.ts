import type { Api } from "grammy";
import type { StorageService } from "./storage-service.js";
import { MONTHLY_AWARDS, type MonthlySource, type MuseumEvent } from "./awards.js";
import type { BackfillPart, EarnedAward, LiveTitle, MonthlyWinner } from "./durable-objects/museum.js";
import { AWARDS, awardDef } from "./museum-catalogue.js";
import { easternMonthRange, toSqliteDatetime } from "./eastern-time.js";
import { weightArticle } from "./util.js";
import { crimeOn, type FeatureFlags } from "./features.js";

// See TITLES in awards.ts. Stored when someone pins it, so never rename.
const MOST_WANTED_TITLE = "title:most_wanted";

// The one way anything reports to the museum (see docs/museum-plan.md). After a cast, a sale, a feed, and so on, the
// code that did it calls recordMuseumEvent, which:
//   1. records the event in the Museum DO (counters, trophies, chat-firsts);
//   2. runs any backfill the chat's museum hasn't had yet, from the Fishing, Store, and Pet DOs' summaries (the very
//      first one opens the museum, with one announcement);
//   3. decides last month's monthly awards (the champion, the public enemy), if that's due, from the Fishing DO;
// and hands back what to tell people: lines for the reply (a new trophy) and posts for the chat (chat-firsts, the
// opening, a champion; the public enemy is never announced). The museum counts even while its feature is switched off, so nothing is missed, but then
// nothing is shown: the news comes back empty.
//
// A museum problem never breaks whatever reported to it: every failure is logged and comes back as no news.

// lines and publicLines say the same thing, for two audiences. lines (and earned) are for whoever earned them alone: a
// private pop-up, or the page. publicLines are for a reply the whole chat sees, and never mention a lawless trophy: a
// lawless trophy (private ones among them) is between its holder and the museum. posts are public too, and never
// mention a lawless trophy either.
export interface MuseumNews {
  earned: EarnedAward[];
  lines: string[]; // for private pop-ups and the page: every new trophy
  publicLines: string[]; // for public replies: no lawless trophy, ever
  posts: string[]; // for the chat, as messages of their own
}

const NO_NEWS: MuseumNews = { earned: [], lines: [], publicLines: [], posts: [] };

// show: whether the museum feature is on in this chat (callers usually have the flags already). Omitted, it's looked up.
export async function recordMuseumEvent(storage: StorageService, chatId: number, event: MuseumEvent, show?: boolean): Promise<MuseumNews> {
  try {
    const result = await storage.recordMuseumEvent(chatId, event);
    const posts = [...result.honors, ...(await settle(storage, chatId, result.missing, result.monthDue))];
    if (!(show ?? (await museumOn(storage, chatId)))) {
      return NO_NEWS;
    }
    const lawful = result.earned.filter((award) => awardDef(award.id)?.group !== "lawless");
    return { earned: result.earned, lines: trophyLines(result.earned), publicLines: trophyLines(lawful), posts };
  } catch (err) {
    console.error("museum event failed", chatId, event.kind, err);
    return NO_NEWS;
  }
}

// The live titles right now, for showing a trophy case or flair (see LiveTitle): 🦹 Most Wanted, whoever has the highest
// heat in the chat (the Fishing DO works it out; the heat itself never leaves it). [] unless crime is on.
export async function liveTitles(storage: StorageService, chatId: number, flags: FeatureFlags): Promise<LiveTitle[]> {
  if (!crimeOn(flags)) {
    return [];
  }
  const wanted = await storage.getMostWanted(chatId);
  return wanted ? [{ id: MOST_WANTED_TITLE, userId: wanted.userId, name: wanted.firstName }] : [];
}

// Brings the museum up to date without an event (before showing it): any missing backfill and the monthly awards. Returns
// posts for the chat, like recordMuseumEvent's.
export async function syncMuseum(storage: StorageService, chatId: number): Promise<string[]> {
  try {
    const { missing, monthDue } = await storage.getMuseumPending(chatId);
    return await settle(storage, chatId, missing, monthDue);
  } catch (err) {
    console.error("museum sync failed", chatId, err);
    return [];
  }
}

async function museumOn(storage: StorageService, chatId: number): Promise<boolean> {
  return (await storage.getChatFeatures(chatId)).museum.enabled;
}

async function settle(storage: StorageService, chatId: number, missing: string[], monthDue: string | null): Promise<string[]> {
  const posts: string[] = [];
  if (missing.length > 0) {
    const parts = await backfillParts(storage, chatId, missing);
    // The backfill (the museum opening, or a later version's new counters) is always silent: people find the Museum tab
    // on their own.
    await storage.backfillMuseum(chatId, parts);
  }
  // At most a few months behind (a chat that hasn't fished in a while); each event catches up one more. Every monthly award
  // (MONTHLY_AWARDS) is decided in this one step: each asks its own source for the month's winner.
  if (monthDue !== null) {
    const winners: Record<string, MonthlyWinner | null> = {};
    for (const def of MONTHLY_AWARDS) {
      winners[def.prefix] = await MONTHLY_SOURCES[def.source](storage, chatId, monthDue);
    }
    posts.push(...(await storage.grantMuseumMonthly(chatId, monthDue, winners)));
  }
  return posts;
}

// Who wins a month for each source of MONTHLY_AWARDS, from the Fishing DO. The biggest catch counts poached fish; a chat
// with no crimes has no public enemy.
const MONTHLY_SOURCES: Record<MonthlySource, (storage: StorageService, chatId: number, month: string) => Promise<MonthlyWinner | null>> = {
  async biggest_catch(storage, chatId, month) {
    const { from, to } = easternMonthRange(month);
    const winner = await storage.getBiggestCatchBetween(chatId, toSqliteDatetime(from), toSqliteDatetime(to));
    if (!winner) {
      return null;
    }
    const detail = `${winner.weight.toFixed(1)} lb ${winner.species}`;
    return { userId: winner.userId, firstName: winner.firstName, detail, phrase: `${weightArticle(winner.weight.toFixed(1))} ${detail}` };
  },
  async most_crimes(storage, chatId, month) {
    const enemy = await storage.getPublicEnemy(chatId, month);
    if (!enemy) {
      return null;
    }
    const detail = `${enemy.crimes} ${enemy.crimes === 1 ? "crime" : "crimes"}`;
    return { userId: enemy.userId, firstName: enemy.firstName, detail, phrase: detail };
  },
};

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
export const POPUP_MAX = 200;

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
