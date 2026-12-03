import { Api } from "grammy";
import type { Env } from "./main.js";
import type { StorageService } from "./storage-service.js";
import { buildStorage } from "./build-storage.js";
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
//   3. tells the museum its chat, if it doesn't know it yet (see Museum.arm);
// and hands back what to tell people: lines for the reply (a new trophy) and posts for the chat (chat-firsts). The museum
// counts even while its feature is switched off, so nothing is missed, but then nothing is shown: the news comes back empty.
//
// The monthly awards (the champion, the public enemy, the gardener) are never decided here: the Museum DO's own alarm decides them on the
// 1st at 10:00 ET (or soon, if a month is overdue), and announceMonthly posts the champion as a message of its own.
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
    await settle(storage, chatId, result.missing, result.needsChat);
    const posts = result.honors;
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

// Brings the museum up to date without an event (before showing it): any missing backfill, and the monthly alarm. Posts
// nothing: the backfill is silent and the monthly awards are announced by the museum's own alarm (see announceMonthly).
export async function syncMuseum(storage: StorageService, chatId: number): Promise<void> {
  try {
    const { missing, needsChat } = await storage.getMuseumPending(chatId);
    await settle(storage, chatId, missing, needsChat);
    // Catches existing chats up on the store's copy of the perks and case holders; both writes are idempotent.
    await storage.syncStoreMuseum(chatId, await storage.getMuseumStoreSnapshot(chatId));
  } catch (err) {
    console.error("museum sync failed", chatId, err);
  }
}

async function museumOn(storage: StorageService, chatId: number): Promise<boolean> {
  return (await storage.getChatFeatures(chatId)).museum.enabled;
}

async function settle(storage: StorageService, chatId: number, missing: string[], needsChat: boolean): Promise<void> {
  let opened = false;
  if (missing.length > 0) {
    const parts = await backfillParts(storage, chatId, missing);
    // The backfill (the museum opening, or a later version's new counters) is always silent: people find the Museum tab
    // on their own.
    opened = (await storage.backfillMuseum(chatId, parts)).opened;
  }
  // A museum that doesn't know its chat can't set its monthly alarm: the opening, or a chat from before the alarm. Once
  // told, it keeps the alarm set itself (next month's, or soon if a month is overdue).
  if (needsChat || opened) {
    await storage.armMuseum(chatId);
  }
}

// Every monthly award's winner for a finished month (see MONTHLY_AWARDS), by prefix: each asks its own source. For the
// Museum DO's alarm, which hands the result to grantMonthly.
export async function monthlyWinners(storage: StorageService, chatId: number, month: string): Promise<Record<string, MonthlyWinner | null>> {
  const winners: Record<string, MonthlyWinner | null> = {};
  for (const def of MONTHLY_AWARDS) {
    winners[def.prefix] = await MONTHLY_SOURCES[def.source](storage, chatId, month);
  }
  return winners;
}

// The Museum DO alarm's Worker side: posts each monthly announcement (grantMonthly's posts: the champion and the gardener; the public enemy
// is never one) as a fresh message of its own, not a reply, in the chat's fishing thread (/setfishingthread's, else the
// last /fish's, else the main chat). Nothing while the museum is switched off. Failures are only logged.
export async function announceMonthly(env: Env, chatId: number, posts: string[]): Promise<void> {
  if (posts.length === 0) {
    return;
  }
  const storage = buildStorage(env);
  if (!(await museumOn(storage, chatId))) {
    return;
  }
  const threadId = await storage.getWardenThread(chatId).catch((err) => {
    console.error("museum: reading the fishing thread failed", chatId, err);
    return null;
  });
  await postMuseumNews(new Api(env.BOT_TOKEN), chatId, threadId, posts);
}

// Who wins a month for each source of MONTHLY_AWARDS, from the Fishing and Garden DOs. The biggest catch counts poached fish; a
// chat with no crimes has no public enemy, and one that harvested nothing has no gardener.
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
  async most_harvests(storage, chatId, month) {
    const gardener = await storage.getTopGardener(chatId, month);
    if (!gardener) {
      return null;
    }
    const detail = `${gardener.harvests} ${gardener.harvests === 1 ? "harvest" : "harvests"}`;
    return { userId: gardener.userId, firstName: gardener.firstName, detail, phrase: detail };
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
