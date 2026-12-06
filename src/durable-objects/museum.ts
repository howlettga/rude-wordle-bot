import { DurableObject } from "cloudflare:workers";
import type { Env } from "../main.js";
import { nowSec, weightArticle } from "../util.js";
import { EASTERN_CLOCK, easternMonth, easternParts, easternToUtc } from "../eastern-time.js";
import { AWAKE_WINDOW, awakeWindow } from "../awake-hours.js";
import { buildStorage } from "../build-storage.js";
import { announceMonthly, monthlyWinners } from "../museum-events.js";
import { CATALOGUE } from "../fishing-math.js";
import {
  AWARDS_VERSION,
  BACKFILL_SETS,
  MONTHLY_AWARDS,
  monthlyAwardOf,
  MUSEUM_STATS,
  TITLES,
  TITLE_PREFIX,
  honorDetail,
  statUpdates,
  type AwardDef,
  type AwardGroup,
  type BackfillSet,
  type MuseumEvent,
} from "../awards.js";
import {
  BADGE_PREFIX,
  HOLDER_COLLECTIONS,
  badgeId,
  collectionOf,
  type CaseHolder,
  type HolderCollection,
  type PerkKey,
} from "../collections.js";
import { AWARDS, CATALOGUE_BY_ID, COLLECTION_ITEMS, awardDef, collectionById, describeAward } from "../museum-catalogue.js";

// What 👑 Most Decorated never counts: the whole lawless group (private awards are all lawless), the lawless monthly awards
// (🦹 Public Enemy) included. 👑 is a public title, so earning a lawless trophy must never visibly move it.
const UNDECORATED_AWARD_IDS = AWARDS.filter((award) => isLawless(award)).map((award) => award.id);
const UNDECORATED_MONTHLY_PREFIXES = MONTHLY_AWARDS.filter((award) => award.group === "lawless").map((award) => award.prefix);

// Lawless trophies are private to their holder (never on /trophies, never in posts). They can be pinned, as a brag: the
// pinned emoji next to the holder's name is the one way anyone else sees one.
function isLawless(award: AwardDef | undefined): boolean {
  return award?.group === "lawless";
}

// A trophy just earned, for the /fish reply's line or the store page's toast.
export interface EarnedAward {
  id: string;
  emoji: string;
  name: string;
}

// What recording an event did. honors are chat-first announcements to post. missing lists the backfill summaries this
// chat's museum hasn't had yet (the caller fetches them and calls backfill). needsChat: the museum doesn't know its chat
// yet (the caller calls arm with it). Monthly awards are never the caller's business: the museum's own alarm decides them.
export interface MuseumRecordResult {
  earned: EarnedAward[];
  honors: string[];
  missing: BackfillSet[];
  needsChat: boolean;
}

// One counter for one person, from a source DO's awardSummary.
export interface StatRow {
  userId: number;
  firstName: string;
  key: string;
  value: number;
}

// A chat-first from history: who got there first, and when (epoch seconds).
export interface HonorRow {
  awardId: string;
  userId: number;
  firstName: string;
  at: number;
  detail: string | null;
}

export interface BackfillPart {
  set: BackfillSet;
  stats: StatRow[];
  honors: HonorRow[];
}

// opened: this was the chat's museum opening (its first backfill). Nothing is posted for it; it only starts the monthly awards.
export interface BackfillResult {
  granted: number;
  opened: boolean;
}

export interface CollectionCompletion {
  id: string;
  emoji: string;
  name: string;
  reward: string;
  donors: string[]; // first names, most cases credited first
  perk: PerkKey | null;
}

export type DonateResult =
  | {
      ok: true;
      replaced: boolean; // a lighter specimen was displaced
      earned: EarnedAward[];
      completed: CollectionCompletion | null;
      perks: PerkKey[]; // every perk the chat has now, for the Store DO when something completed
      holders: CaseHolder[]; // every case in a HOLDER_COLLECTIONS collection after this donation, for the Store DO
      // Set when a fish replaced a case held by someone else in a holder collection (Rare Finds only once it was finished,
      // since before that its cases carry nothing). from is the old holder's first name.
      takeover: { collection: HolderCollection; from: string } | null;
    }
  | { ok: false; reason: "NOT_BIGGER"; weight: number }
  | { ok: false; reason: "HAVE_ONE" | "UNKNOWN" };

export interface MuseumCase {
  item: string;
  kind: "fish" | "junk" | "produce";
  weight: number | null;
  caughtByName: string | null;
  donorName: string;
  donatedAt: number;
}

export interface TrophyEntry {
  id: string;
  emoji: string;
  name: string;
  blurb: string;
  earned: boolean;
  earnedAt: number | null;
  detail: string | null;
  secret: boolean;
  takenBy: string | null; // a chat-first someone else already holds, or a title someone else holds right now
  title: boolean; // a title (see TITLES): held for now, not kept
  group: AwardGroup | "title" | "champion" | "badge";
}

// Who won a monthly award (see Museum.grantMonthly). detail is kept on the award ("287.3 lb megalodon"); phrase is how a
// public announcement says it ("a 287.3 lb megalodon").
export interface MonthlyWinner {
  userId: number;
  firstName: string;
  detail: string;
  phrase: string;
}

// A title and who holds it right now.
export interface MuseumTitle {
  id: string;
  emoji: string;
  title: string;
  userId: number;
  name: string;
}

// A title another DO knows and the museum doesn't (🦹 Most Wanted, from the Fishing DO's heat; see liveTitles in
// museum-events.ts). Passed in whenever it's shown, never stored.
export interface LiveTitle {
  id: string;
  userId: number;
  name: string;
}

// How a trophy case is being looked at. lawless: show the whole lawless group, private trophies included (the page, for a
// viewer who has unlocked the Black Market: it's always their own case; see trophyCase). live: the live titles right now.
export interface MuseumView {
  lawless: boolean;
  live: LiveTitle[];
}

// What /trophies and everyone else's eyes get: no lawless group, no live titles.
const PUBLIC_VIEW: MuseumView = { lawless: false, live: [] };

// Everything the page's Museum shows that the museum itself knows (the record wall and field guide come
// from the Fishing DO).
export interface MuseumState {
  trophies: TrophyEntry[];
  pinned: string | null;
  cases: MuseumCase[];
  completed: { id: string; completedAt: number }[];
}

type StatsMap = Map<string, number>;

const AWAKE = awakeWindow(EASTERN_CLOCK);

// One per chat (idFromName(`museum_${chatId}`)): trophies, the museum's cases, finished collections, and everyone's
// pinned flair. It knows nothing about any particular trophy or collection: it applies the counter updates awards.ts
// says an event makes, checks the rules, and stores what came of it. Every method is synchronous inside, with no await
// between a read and the write that depends on it, so two events at once can't both claim the same chat-first.
export class Museum extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.migrate();
  }

  // Same _schema_migrations approach as the other DOs.
  private migrate(): void {
    const sql = this.ctx.storage.sql;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS _schema_migrations (
        id INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);
    const version = sql.exec<{ version: number }>(`SELECT COALESCE(MAX(id), 0) as version FROM _schema_migrations`).one().version;

    if (version < 1) {
      // awards_version: the AWARDS_VERSION everyone was last checked against. opened_at: the first backfill (NULL until
      // the museum opens). champion_through: the last month whose monthly awards (champion, public enemy) have been decided
      // ("2026-11"); it kept its first name.
      sql.exec(`
        CREATE TABLE settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          awards_version INTEGER NOT NULL DEFAULT 0,
          opened_at INTEGER,
          champion_through TEXT
        )
      `);
      sql.exec(`INSERT INTO settings (id) VALUES (1)`);
      // Everyone the museum has heard of, under the name they last used, for plaques and titles.
      sql.exec(`CREATE TABLE people (user_id INTEGER PRIMARY KEY, first_name TEXT NOT NULL)`);
      sql.exec(`
        CREATE TABLE stats (
          user_id INTEGER NOT NULL,
          key TEXT NOT NULL,
          value REAL NOT NULL,
          PRIMARY KEY (user_id, key)
        )
      `);
      // Which BACKFILL_SETS this chat has had (see backfill).
      sql.exec(`CREATE TABLE stat_backfills (set_id TEXT PRIMARY KEY, at INTEGER NOT NULL)`);
      // Earned trophies, monthly champion ribbons, and collection badges. detail: what earned it, e.g. "287.3 lb megalodon".
      sql.exec(`
        CREATE TABLE awards (
          user_id INTEGER NOT NULL,
          award_id TEXT NOT NULL,
          earned_at INTEGER NOT NULL,
          detail TEXT,
          PRIMARY KEY (user_id, award_id)
        )
      `);
      // Chat-firsts: one holder ever per award.
      sql.exec(`
        CREATE TABLE honors (
          award_id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL,
          first_name TEXT NOT NULL,
          at INTEGER NOT NULL,
          detail TEXT
        )
      `);
      // The specimen on display for each species or junk item (a catalogue id). catch_id is the Fishing DO's catch or
      // junk id. caught_by_name and donor are kept apart, ready for fish that change hands.
      sql.exec(`
        CREATE TABLE cases (
          item TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          catch_id INTEGER,
          weight REAL,
          caught_by_name TEXT,
          donor_id INTEGER NOT NULL,
          donor_name TEXT NOT NULL,
          donated_at INTEGER NOT NULL
        )
      `);
      // Every donation, including ones a heavier fish later displaced.
      sql.exec(`
        CREATE TABLE donations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          first_name TEXT NOT NULL,
          item TEXT NOT NULL,
          kind TEXT NOT NULL,
          weight REAL,
          catch_id INTEGER,
          at INTEGER NOT NULL,
          displaced INTEGER NOT NULL DEFAULT 0
        )
      `);
      sql.exec(`CREATE TABLE collections_done (collection TEXT PRIMARY KEY, completed_at INTEGER NOT NULL)`);
      sql.exec(`CREATE TABLE flair (user_id INTEGER PRIMARY KEY, award_id TEXT NOT NULL)`);
      sql.exec(`INSERT INTO _schema_migrations (id) VALUES (1)`);
    }

    if (version < 2) {
      // chat_id: the chat this museum belongs to, for the monthly awards' alarm (see alarm()), which has no update to read
      // it from. Set by arm(); NULL until the first one.
      sql.exec(`ALTER TABLE settings ADD COLUMN chat_id INTEGER`);
      sql.exec(`INSERT INTO _schema_migrations (id) VALUES (2)`);
    }
  }

  // Counts what an event did (see statUpdates), skipping counters whose backfill hasn't run yet, and grants whatever it
  // earned. The caller handles missing and needsChat (see museum-events.ts). Keeps the monthly alarm set (see keepAlarm).
  async record(event: MuseumEvent): Promise<MuseumRecordResult> {
    const alarm = await this.ctx.storage.getAlarm();
    this.ensureVersion();
    const now = nowSec();
    const done = this.backfilled();
    this.touchPerson(event.userId, event.firstName);
    const stats = this.statsOf(event.userId);
    const get = (key: string) => stats.get(key) ?? 0;
    for (const update of statUpdates(event, get, monthOf(now))) {
      if (update.set && !done.has(update.set)) {
        continue;
      }
      const current = get(update.key);
      const value = update.op === "add" ? current + update.value : update.op === "max" ? Math.max(current, update.value) : update.value;
      this.setStat(event.userId, update.key, value);
      stats.set(update.key, value);
    }
    const { earned, honors } = this.evaluate(event.userId, event.firstName, stats, honorDetail(event), true, now);
    const result = { earned, honors, missing: BACKFILL_SETS.filter((set) => !done.has(set)), needsChat: this.settings().chat_id === null };
    await this.keepAlarm(alarm, now);
    return result;
  }

  // What's owed without recording anything (the page or a command opening the museum before any event has): missing
  // backfills and an unknown chat, as in record.
  async pending(): Promise<{ missing: BackfillSet[]; needsChat: boolean }> {
    const alarm = await this.ctx.storage.getAlarm();
    this.ensureVersion();
    const done = this.backfilled();
    const result = { missing: BACKFILL_SETS.filter((set) => !done.has(set)), needsChat: this.settings().chat_id === null };
    await this.keepAlarm(alarm, nowSec());
    return result;
  }

  // Tells the museum its chat (the alarm has no update to read it from) and keeps the monthly alarm set. The caller sends
  // it when record or pending said needsChat, and after the museum's opening backfill.
  async arm(chatId: number): Promise<void> {
    const alarm = await this.ctx.storage.getAlarm();
    this.ctx.storage.sql.exec(`UPDATE settings SET chat_id = ? WHERE id = 1`, chatId);
    await this.keepAlarm(alarm, nowSec());
  }

  // The monthly awards' alarm (see keepAlarm): settles every month that's due (each award's winner from MONTHLY_SOURCES in
  // museum-events.ts, then grantMonthly, which never grants a month twice), sets the alarm again in a finally (next month's,
  // or soon again if a month is still due because settling failed), then hands the posts to the Worker side
  // (announceMonthly), which posts each one on its own. Never throws: every failure is logged.
  async alarm(): Promise<void> {
    const chatId = this.settings().chat_id;
    if (chatId === null) {
      return; // nowhere to post; keepAlarm never sets an alarm without a chat, and arm() sets it again
    }
    const posts: string[] = [];
    try {
      const storage = buildStorage(this.env);
      for (let month = this.monthDue(nowSec()); month !== null; month = this.monthDue(nowSec())) {
        const winners = await monthlyWinners(storage, chatId, month);
        posts.push(...(await this.grantMonthly(month, winners)));
      }
    } catch (err) {
      console.error("museum alarm: monthly awards failed", chatId, err);
    } finally {
      try {
        await this.keepAlarm(await this.ctx.storage.getAlarm(), nowSec());
      } catch (err) {
        console.error("museum alarm: setting the next alarm failed", chatId, err);
      }
    }
    try {
      await announceMonthly(this.env, chatId, posts);
    } catch (err) {
      console.error("museum alarm: announcing failed", chatId, err);
    }
  }

  // Fills counters from history (each part is one source DO's awardSummary) and grants what they've earned, silently.
  // A set that's already been backfilled is ignored, so two callers racing to backfill the same chat can't double it.
  async backfill(parts: BackfillPart[]): Promise<BackfillResult> {
    const alarm = await this.ctx.storage.getAlarm();
    this.ensureVersion();
    const now = nowSec();
    const done = this.backfilled();
    const touched = new Map<number, string>();
    for (const part of parts) {
      if (done.has(part.set)) {
        continue;
      }
      done.add(part.set);
      this.ctx.storage.sql.exec(`INSERT INTO stat_backfills (set_id, at) VALUES (?, ?) ON CONFLICT(set_id) DO NOTHING`, part.set, now);
      for (const row of part.stats) {
        this.touchPerson(row.userId, row.firstName);
        touched.set(row.userId, row.firstName);
        this.ctx.storage.sql.exec(
          `INSERT INTO stats (user_id, key, value) VALUES (?, ?, ?)
           ON CONFLICT(user_id, key) DO UPDATE SET value = MAX(value, excluded.value)`,
          row.userId,
          row.key,
          row.value
        );
      }
      for (const honor of part.honors) {
        this.touchPerson(honor.userId, honor.firstName);
        touched.set(honor.userId, honor.firstName);
        const claimed = this.ctx.storage.sql
          .exec(
            `INSERT INTO honors (award_id, user_id, first_name, at, detail) VALUES (?, ?, ?, ?, ?) ON CONFLICT(award_id) DO NOTHING RETURNING award_id`,
            honor.awardId,
            honor.userId,
            honor.firstName,
            honor.at,
            honor.detail
          )
          .toArray().length;
        if (claimed) {
          this.grant(honor.userId, honor.awardId, honor.at, honor.detail);
        }
      }
    }
    let granted = 0;
    for (const [userId, firstName] of touched) {
      granted += this.evaluate(userId, firstName, this.statsOf(userId), null, false, now).earned.length;
    }
    const settings = this.settings();
    const opened = settings.opened_at === null && done.size > 0;
    if (opened) {
      // The first monthly awards are the opening month's, decided once it's over.
      this.ctx.storage.sql.exec(`UPDATE settings SET opened_at = ?, champion_through = ? WHERE id = 1`, now, previousMonth(monthOf(now)));
      granted = this.ctx.storage.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM awards`).one().n;
    }
    await this.keepAlarm(alarm, now);
    return { granted, opened };
  }

  // Decides a finished month's monthly awards (see MONTHLY_AWARDS), all at once: winners has each award's winner by prefix, or
  // null/missing if nobody earned it that month (no catch, no crime). Returns the chat announcements (only for the announced
  // awards), none if the month was already decided. One month at a time, oldest first; alarm() is its one caller.
  async grantMonthly(month: string, winners: Record<string, MonthlyWinner | null>): Promise<string[]> {
    const through = this.settings().champion_through;
    if (through !== null && month <= through) {
      return [];
    }
    this.ctx.storage.sql.exec(`UPDATE settings SET champion_through = ? WHERE id = 1`, month);
    const posts: string[] = [];
    for (const def of MONTHLY_AWARDS) {
      const winner = winners[def.prefix];
      if (!winner) {
        continue;
      }
      const id = `${def.prefix}${month}`;
      this.touchPerson(winner.userId, winner.firstName);
      this.grant(winner.userId, id, nowSec(), winner.detail);
      if (def.announced) {
        posts.push(`${def.emoji} ${describeAward(id)!.name}: ${winner.firstName}, with ${winner.phrase}. A ribbon for the trophy case.`);
      }
    }
    return posts;
  }

  // A donation, already taken from the donor's bucket or junk drawer (the caller puts it back unless this says ok). A
  // fish fills an empty case or replaces a lighter one; junk and produce only fill an empty case (for produce, catchId is the
  // Garden DO's produce id). Checks whether that finished a
  // collection, and if so gives every donor its badge and the top donor the keys.
  async donate(input: {
    userId: number;
    firstName: string;
    item: string;
    kind: "fish" | "junk" | "produce";
    weight: number | null;
    catchId: number;
    caughtByName: string;
  }): Promise<DonateResult> {
    this.ensureVersion();
    const now = nowSec();
    const entry = CATALOGUE_BY_ID.get(input.item);
    if (!entry || entry.kind !== input.kind) {
      return { ok: false, reason: "UNKNOWN" };
    }
    const existing = this.ctx.storage.sql
      .exec<{ weight: number | null; donor_id: number; donor_name: string }>(
        `SELECT weight, donor_id, donor_name FROM cases WHERE item = ?`,
        input.item
      )
      .toArray()[0];
    if (existing) {
      if (input.kind !== "fish" || input.weight === null) {
        return { ok: false, reason: "HAVE_ONE" };
      }
      if (input.weight <= (existing.weight ?? 0)) {
        return { ok: false, reason: "NOT_BIGGER", weight: existing.weight ?? 0 };
      }
      this.ctx.storage.sql.exec(`UPDATE donations SET displaced = 1 WHERE item = ? AND displaced = 0`, input.item);
    }
    this.touchPerson(input.userId, input.firstName);
    this.ctx.storage.sql.exec(
      `INSERT INTO cases (item, kind, catch_id, weight, caught_by_name, donor_id, donor_name, donated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(item) DO UPDATE SET catch_id = excluded.catch_id, weight = excluded.weight, caught_by_name = excluded.caught_by_name,
         donor_id = excluded.donor_id, donor_name = excluded.donor_name, donated_at = excluded.donated_at`,
      input.item,
      input.kind,
      input.catchId,
      input.weight,
      input.caughtByName,
      input.userId,
      input.firstName,
      now
    );
    this.ctx.storage.sql.exec(
      `INSERT INTO donations (user_id, first_name, item, kind, weight, catch_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      input.userId,
      input.firstName,
      input.item,
      input.kind,
      input.weight,
      input.catchId,
      now
    );
    const stats = this.statsOf(input.userId);
    for (const key of [MUSEUM_STATS.DONATIONS, MUSEUM_STATS.CASES]) {
      const value = (stats.get(key) ?? 0) + 1;
      this.setStat(input.userId, key, value);
      stats.set(key, value);
    }

    let completed: CollectionCompletion | null = null;
    const collection = collectionOf(entry);
    const wasDone = collection ? this.completedIds().has(collection.id) : false;
    const members = collection ? COLLECTION_ITEMS.find((c) => c.collection.id === collection.id)!.items : [];
    if (collection) {
      const alreadyDone = this.completedIds().has(collection.id);
      if (alreadyDone) {
        // Late donors to a finished collection still get its badge.
        this.grant(input.userId, badgeId(collection.id), now, null);
      } else if (this.filledCount(members) === members.length) {
        this.ctx.storage.sql.exec(`INSERT INTO collections_done (collection, completed_at) VALUES (?, ?)`, collection.id, now);
        const donors = this.collectionDonors(members);
        for (const donor of donors) {
          this.grant(donor.userId, badgeId(collection.id), now, null);
        }
        const top = donors[0];
        if (top) {
          this.setStat(top.userId, MUSEUM_STATS.KEYS, 1);
          if (top.userId === input.userId) {
            stats.set(MUSEUM_STATS.KEYS, 1);
          } else {
            this.evaluate(top.userId, top.firstName, this.statsOf(top.userId), null, false, now);
          }
        }
        completed = {
          id: collection.id,
          emoji: collection.emoji,
          name: collection.name,
          reward: collection.reward,
          donors: donors.map((d) => d.firstName),
          perk: collection.perk ?? null,
        };
      }
    }
    const { earned } = this.evaluate(input.userId, input.firstName, stats, null, true, now);
    const isHolderCollection = collection !== undefined && (HOLDER_COLLECTIONS as readonly string[]).includes(collection.id);
    const takeover =
      existing !== undefined && existing.donor_id !== input.userId && isHolderCollection && (collection.id !== "rare_finds" || wasDone)
        ? { collection: collection.id as HolderCollection, from: existing.donor_name }
        : null;
    return { ok: true, replaced: existing !== undefined, earned, completed, perks: this.perksNow(), holders: this.holders(), takeover };
  }

  // What the Store DO keeps a copy of: every perk, and who holds each case that pays its holder. Pushed on every donation, and
  // again when the museum opens, so a chat that finished a collection before the rewards existed catches up.
  async storeSnapshot(): Promise<{ perks: PerkKey[]; holders: CaseHolder[] }> {
    this.ensureVersion();
    return { perks: this.perksNow(), holders: this.holders() };
  }

  // Every perk from a finished collection.
  async perks(): Promise<PerkKey[]> {
    return this.perksNow();
  }

  // The page's Museum, for one person: their own case, seen through view (see MuseumView).
  async state(userId: number, view: MuseumView): Promise<MuseumState> {
    this.ensureVersion();
    const titles = this.titles(view.live);
    return {
      trophies: this.trophyCase(userId, titles, view, true),
      pinned: this.pinnedOf(userId, titles),
      cases: this.allCases(),
      completed: this.ctx.storage.sql
        .exec<{ collection: string; completed_at: number }>(`SELECT collection, completed_at FROM collections_done`)
        .toArray()
        .map((row) => ({ id: row.collection, completedAt: row.completed_at })),
    };
  }

  // Only what's on display, for the store's "Wanted" marks: a read-only look (no version check, no write) that is the whole
  // cost of a store page load. state() carries the same list with everything else.
  async cases(): Promise<MuseumCase[]> {
    return this.allCases();
  }

  // One person's trophy case, for /trophies. That's public (it answers in the chat, and about anyone), so it's never the
  // lawless group, private trophies included, and never a live title.
  async trophies(userId: number): Promise<{ firstName: string | null; trophies: TrophyEntry[] }> {
    this.ensureVersion();
    const person = this.ctx.storage.sql.exec<{ first_name: string }>(`SELECT first_name FROM people WHERE user_id = ?`, userId).toArray()[0];
    return { firstName: person?.first_name ?? null, trophies: this.trophyCase(userId, this.titles(PUBLIC_VIEW.live), PUBLIC_VIEW, false) };
  }

  // Pins one of this person's earned awards, or a title they hold right now (live ones included), next to their name
  // (null unpins). False if they haven't earned it or don't hold it. Lawless trophies and ribbons can be pinned (the holder's brag).
  // 🦹 Most Wanted is a title, so it can be pinned, as a dare.
  async setFlair(userId: number, awardId: string | null, live: LiveTitle[]): Promise<boolean> {
    if (awardId === null) {
      this.ctx.storage.sql.exec(`DELETE FROM flair WHERE user_id = ?`, userId);
      return true;
    }
    const allowed = awardId.startsWith(TITLE_PREFIX)
      ? this.titles(live).some((t) => t.id === awardId && t.userId === userId)
      : this.hasAward(userId, awardId);
    if (!allowed || !describeAward(awardId)) {
      return false;
    }
    this.ctx.storage.sql.exec(
      `INSERT INTO flair (user_id, award_id) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET award_id = excluded.award_id`,
      userId,
      awardId
    );
    return true;
  }

  // The pinned emoji for each of these people who has one (for /fishing). A pinned title someone has since lost shows
  // nothing until they win it back. live: the live titles right now (🦹 shows only while its pinner still holds it).
  async flairFor(userIds: number[], live: LiveTitle[]): Promise<Record<number, string>> {
    const out: Record<number, string> = {};
    const titles = this.titles(live);
    for (const userId of userIds) {
      const pinned = this.pinnedOf(userId, titles);
      const emoji = pinned ? describeAward(pinned)?.emoji : undefined;
      if (emoji) {
        out[userId] = emoji;
      }
    }
    return out;
  }

  // ---- Internals ----

  // After AWARDS_VERSION goes up (a trophy added or changed), checks everyone once against the current rules,
  // silently. Chat-firsts are skipped: who got there first is history a re-check can't know.
  private ensureVersion(): void {
    if (this.settings().awards_version >= AWARDS_VERSION) {
      return;
    }
    const now = nowSec();
    for (const person of this.ctx.storage.sql.exec<{ user_id: number; first_name: string }>(`SELECT user_id, first_name FROM people`).toArray()) {
      this.evaluate(person.user_id, person.first_name, this.statsOf(person.user_id), null, false, now);
    }
    this.ctx.storage.sql.exec(`UPDATE settings SET awards_version = ? WHERE id = 1`, AWARDS_VERSION);
  }

  // Grants every trophy whose rule this person now meets and they don't have yet. live: this is happening right now,
  // so chat-firsts can be claimed (and their announcements returned); otherwise they're skipped.
  private evaluate(
    userId: number,
    firstName: string,
    stats: StatsMap,
    detail: string | null,
    live: boolean,
    now: number
  ): { earned: EarnedAward[]; honors: string[] } {
    const have = this.awardIds(userId);
    const get = (key: string) => stats.get(key) ?? 0;
    const earned: EarnedAward[] = [];
    const honors: string[] = [];
    for (const award of AWARDS) {
      if (have.has(award.id) || !award.rule(get)) {
        continue;
      }
      if (award.honor) {
        if (!live) {
          continue;
        }
        const claimed = this.ctx.storage.sql
          .exec(
            `INSERT INTO honors (award_id, user_id, first_name, at, detail) VALUES (?, ?, ?, ?, ?) ON CONFLICT(award_id) DO NOTHING RETURNING award_id`,
            award.id,
            userId,
            firstName,
            now,
            detail
          )
          .toArray().length;
        if (!claimed) {
          continue;
        }
        honors.push(award.honor.announce(firstName, detail));
      }
      this.grant(userId, award.id, now, award.honor ? detail : null);
      earned.push({ id: award.id, emoji: award.emoji, name: award.name });
    }
    return { earned, honors };
  }

  private grant(userId: number, awardId: string, at: number, detail: string | null): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO awards (user_id, award_id, earned_at, detail) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, award_id) DO NOTHING`,
      userId,
      awardId,
      at,
      detail
    );
  }

  private hasAward(userId: number, awardId: string): boolean {
    return (
      this.ctx.storage.sql.exec(`SELECT 1 FROM awards WHERE user_id = ? AND award_id = ?`, userId, awardId).toArray().length > 0
    );
  }

  private awardIds(userId: number): Set<string> {
    return new Set(
      this.ctx.storage.sql.exec<{ award_id: string }>(`SELECT award_id FROM awards WHERE user_id = ?`, userId).toArray().map((r) => r.award_id)
    );
  }

  // The titles first: the ones this person holds right now, and, in their own case, every other public title too (see
  // TitleDef.public) as unearned, with its holder's name. Then the registry's trophies in order, then any champion ribbons and collection badges they have. Secret ones they
  // haven't earned keep their name and blurb hidden.
  //
  // The one rule for lawless and private trophies, for every way a case is shown. They're only ever in the holder's own
  // case (own: the page; /trophies is public and answers about anyone, so it never has them). There, the whole lawless
  // group comes when view.lawless (the viewer has unlocked the Black Market); without it, only the lawless trophies
  // they've actually earned, so a tipster who never poached still sees their own 🐀 Snitch, but not the rest of the
  // group. Private trophies are all lawless, so the same rule covers them. The lawless group can be pinned, though: the pinned emoji is the one way anyone else sees one.
  private trophyCase(userId: number, held: MuseumTitle[], view: MuseumView, own: boolean): TrophyEntry[] {
    const mine = new Map(
      this.ctx.storage.sql
        .exec<{ award_id: string; earned_at: number; detail: string | null }>(
          `SELECT award_id, earned_at, detail FROM awards WHERE user_id = ? ORDER BY earned_at, award_id`,
          userId
        )
        .toArray()
        .map((row) => [row.award_id, row])
    );
    const takenBy = new Map(
      this.ctx.storage.sql
        .exec<{ award_id: string; first_name: string; user_id: number }>(`SELECT award_id, first_name, user_id FROM honors`)
        .toArray()
        .filter((row) => row.user_id !== userId)
        .map((row) => [row.award_id, row.first_name])
    );
    // Titles in TITLES order. One you hold is earned (and pinnable). In your own case, a public one you don't hold is
    // still there, unearned, with the name of whoever holds it now (null when nobody does). Titles aren't awards rows, so
    // none of this touches anyone's Most Decorated count.
    const titleEntries: TrophyEntry[] = [];
    for (const def of TITLES) {
      const holder = held.find((t) => t.id === def.id);
      const mineNow = holder?.userId === userId;
      if (!mineNow && !(own && def.public)) {
        continue;
      }
      titleEntries.push({
        id: def.id,
        emoji: def.emoji,
        name: def.name,
        blurb: def.blurb,
        earned: mineNow,
        earnedAt: null,
        detail: null,
        secret: false,
        // An anonymous title never names its holder.
        takenBy: mineNow ? null : def.anonymous ? (holder ? "Someone" : null) : (holder?.name ?? null),
        title: true,
        group: "title",
      });
    }
    const shown = AWARDS.filter((award) =>
      isLawless(award) || award.private === true ? own && (view.lawless || mine.has(award.id)) : true
    );
    const entries: TrophyEntry[] = shown.map((award) => {
      const row = mine.get(award.id);
      const hidden = !row && award.secret === true;
      return {
        id: award.id,
        emoji: hidden ? "❔" : award.emoji,
        name: hidden ? "???" : award.name,
        blurb: hidden ? "A secret" : award.blurb,
        earned: row !== undefined,
        earnedAt: row?.earned_at ?? null,
        detail: row?.detail ?? null,
        secret: award.secret === true,
        takenBy: row ? null : (takenBy.get(award.id) ?? null),
        title: false,
        group: award.group,
      };
    });
    for (const [id, row] of mine) {
      const monthly = monthlyAwardOf(id);
      const group = monthly ? monthly.def.group : id.startsWith(BADGE_PREFIX) ? "badge" : null;
      const described = group ? describeAward(id) : null;
      // A lawless monthly award (🦹 Public Enemy) is in the holder's own case only, like the rest of the lawless group.
      if (group && described && (own || group !== "lawless")) {
        entries.push({
          id,
          ...described,
          earned: true,
          earnedAt: row.earned_at,
          detail: row.detail,
          secret: false,
          takenBy: null,
          title: false,
          group,
        });
      }
    }
    return [...titleEntries, ...entries];
  }

  // What this person has pinned, if they still have it: an earned award, or a title they hold right now. A lawless one
  // too, if they chose to pin it.
  private pinnedOf(userId: number, held: MuseumTitle[]): string | null {
    const row = this.ctx.storage.sql.exec<{ award_id: string }>(`SELECT award_id FROM flair WHERE user_id = ?`, userId).toArray()[0];
    if (!row) {
      return null;
    }
    if (row.award_id.startsWith(TITLE_PREFIX)) {
      return held.some((t) => t.id === row.award_id && t.userId === userId) ? row.award_id : null;
    }
    return this.hasAward(userId, row.award_id) ? row.award_id : null;
  }

  private allCases(): MuseumCase[] {
    return this.ctx.storage.sql
      .exec<{ item: string; kind: string; weight: number | null; caught_by_name: string | null; donor_name: string; donated_at: number }>(
        `SELECT item, kind, weight, caught_by_name, donor_name, donated_at FROM cases`
      )
      .toArray()
      .map((row) => ({
        item: row.item,
        kind: row.kind === "junk" ? "junk" : row.kind === "produce" ? "produce" : "fish",
        weight: row.weight,
        caughtByName: row.caught_by_name,
        donorName: row.donor_name,
        donatedAt: row.donated_at,
      }));
  }

  private filledCount(items: string[]): number {
    const filled = new Set(this.allCases().map((c) => c.item));
    return items.filter((item) => filled.has(item)).length;
  }

  // Who's credited on a collection's cases, most cases first (ties: whoever's earliest case came first).
  private collectionDonors(items: string[]): { userId: number; firstName: string }[] {
    const rows = this.ctx.storage.sql
      .exec<{ item: string; donor_id: number; donor_name: string; donated_at: number }>(`SELECT item, donor_id, donor_name, donated_at FROM cases`)
      .toArray()
      .filter((row) => items.includes(row.item));
    const byDonor = new Map<number, { userId: number; firstName: string; count: number; first: number }>();
    for (const row of rows) {
      const donor = byDonor.get(row.donor_id) ?? { userId: row.donor_id, firstName: row.donor_name, count: 0, first: row.donated_at };
      donor.count += 1;
      donor.first = Math.min(donor.first, row.donated_at);
      byDonor.set(row.donor_id, donor);
    }
    return [...byDonor.values()].sort((a, b) => b.count - a.count || a.first - b.first).map(({ userId, firstName }) => ({ userId, firstName }));
  }

  private completedIds(): Set<string> {
    return new Set(
      this.ctx.storage.sql.exec<{ collection: string }>(`SELECT collection FROM collections_done`).toArray().map((r) => r.collection)
    );
  }

  // The donor of every case in a HOLDER_COLLECTIONS collection, in catalogue order.
  private holders(): CaseHolder[] {
    const donors = new Map(
      this.ctx.storage.sql
        .exec<{ item: string; donor_id: number; donor_name: string }>(`SELECT item, donor_id, donor_name FROM cases`)
        .toArray()
        .map((row) => [row.item, row] as const)
    );
    const holders: CaseHolder[] = [];
    for (const { collection, items } of COLLECTION_ITEMS) {
      if (!(HOLDER_COLLECTIONS as readonly string[]).includes(collection.id)) {
        continue;
      }
      for (const item of items) {
        const row = donors.get(item);
        if (row) {
          holders.push({ item, collection: collection.id as HolderCollection, userId: row.donor_id, firstName: row.donor_name });
        }
      }
    }
    return holders;
  }

  private perksNow(): PerkKey[] {
    const perks: PerkKey[] = [];
    for (const id of this.completedIds()) {
      const perk = collectionById(id)?.perk;
      if (perk) {
        perks.push(perk);
      }
    }
    return perks;
  }

  // Who holds each title right now (see TITLES): 👑 Most Decorated for the most awards (trophies, ribbons, and badges,
  // but nothing lawless: 👑 is public), 🏛️ Head Curator for the most cases credited, 🐾 Pet's Favorite for the most feeds
  // this Eastern month, 🧑‍🌾 Top Gardener for the most harvests this month, 🦝 Garden Raccoon for the most harvests from others' plants this month. Each needs at least one, and ties go to whoever got there first (or whose name sorts first), so a
  // title doesn't flicker. Then the live titles another DO worked out (see LiveTitle), as given.
  private titles(live: LiveTitle[]): MuseumTitle[] {
    const titles: MuseumTitle[] = [];
    const add = (id: string, userId: number, name: string) => {
      const def = TITLES.find((t) => t.id === id);
      if (def) {
        titles.push({ id, emoji: def.emoji, title: def.name, userId, name });
      }
    };
    const decorated = this.ctx.storage.sql
      .exec<{ user_id: number; first_name: string; n: number }>(
        `SELECT a.user_id, p.first_name, COUNT(*) AS n FROM awards a JOIN people p ON p.user_id = a.user_id
         WHERE a.award_id NOT IN (${UNDECORATED_AWARD_IDS.map(() => "?").join(", ")})
           ${UNDECORATED_MONTHLY_PREFIXES.map(() => "AND a.award_id NOT LIKE ?").join(" ")}
         GROUP BY a.user_id ORDER BY n DESC, MAX(a.earned_at) ASC LIMIT 1`,
        ...UNDECORATED_AWARD_IDS,
        ...UNDECORATED_MONTHLY_PREFIXES.map((prefix) => `${prefix}%`)
      )
      .toArray()[0];
    if (decorated) {
      add("title:most_decorated", decorated.user_id, decorated.first_name);
    }
    const curator = this.ctx.storage.sql
      .exec<{ donor_id: number; donor_name: string; n: number }>(
        `SELECT c.donor_id, p.first_name AS donor_name, COUNT(*) AS n FROM cases c JOIN people p ON p.user_id = c.donor_id
         GROUP BY c.donor_id ORDER BY n DESC, MIN(c.donated_at) LIMIT 1`
      )
      .toArray()[0];
    if (curator) {
      add("title:head_curator", curator.donor_id, curator.donor_name);
    }
    const monthLeader = (key: string) =>
      this.ctx.storage.sql
        .exec<{ user_id: number; first_name: string; value: number }>(
          `SELECT s.user_id, p.first_name, s.value FROM stats s JOIN people p ON p.user_id = s.user_id
           WHERE s.key = ? AND s.value > 0 ORDER BY s.value DESC, p.first_name LIMIT 1`,
          `${key}:${monthOf(nowSec())}`
        )
        .toArray()[0];
    const favorite = monthLeader("feeds");
    if (favorite) {
      add("title:pets_favorite", favorite.user_id, favorite.first_name);
    }
    const gardener = monthLeader("harvests");
    if (gardener) {
      add("title:top_gardener", gardener.user_id, gardener.first_name);
    }
    const raccoon = monthLeader("harvests_others");
    if (raccoon) {
      add("title:garden_raccoon", raccoon.user_id, raccoon.first_name);
    }
    for (const title of live) {
      add(title.id, title.userId, title.name);
    }
    return titles;
  }

  // The oldest finished month whose monthly awards haven't been decided, once the museum is open.
  private monthDue(now: number): string | null {
    const { opened_at, champion_through } = this.settings();
    if (opened_at === null || champion_through === null) {
      return null;
    }
    const lastFinished = previousMonth(monthOf(now));
    return champion_through < lastFinished ? nextMonth(champion_through) : null;
  }

  // The one alarm, for the monthly awards; current is getAlarm(), read before anything else in the calling method. Only
  // once the museum is open and knows its chat. With its pointer current, the alarm is next month's (nextMonthlyAlarm).
  // With a month due (a chat from before the alarm, or a missed or failed one), it's soon (soonAlarm), unless it's
  // already set by then. Posting is always the alarm's: nothing that calls this decides or posts a month.
  private async keepAlarm(current: number | null, now: number): Promise<void> {
    const { opened_at, chat_id } = this.settings();
    if (opened_at === null || chat_id === null) {
      return;
    }
    if (this.monthDue(now) !== null) {
      if (current === null || current > AWAKE.deadline(now + 60, 1) * 1000) {
        await this.ctx.storage.setAlarm(soonAlarm(now, Math.random) * 1000);
      }
      return;
    }
    const next = nextMonthlyAlarm(now) * 1000;
    if (current !== next) {
      await this.ctx.storage.setAlarm(next);
    }
  }

  private backfilled(): Set<string> {
    return new Set(
      this.ctx.storage.sql.exec<{ set_id: string }>(`SELECT set_id FROM stat_backfills`).toArray().map((r) => r.set_id)
    );
  }

  private statsOf(userId: number): StatsMap {
    return new Map(
      this.ctx.storage.sql
        .exec<{ key: string; value: number }>(`SELECT key, value FROM stats WHERE user_id = ?`, userId)
        .toArray()
        .map((row) => [row.key, row.value])
    );
  }

  private setStat(userId: number, key: string, value: number): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO stats (user_id, key, value) VALUES (?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value`,
      userId,
      key,
      value
    );
  }

  private touchPerson(userId: number, firstName: string): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO people (user_id, first_name) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET first_name = excluded.first_name`,
      userId,
      firstName
    );
  }

  private settings(): { awards_version: number; opened_at: number | null; champion_through: string | null; chat_id: number | null } {
    return this.ctx.storage.sql
      .exec<{ awards_version: number; opened_at: number | null; champion_through: string | null; chat_id: number | null }>(
        `SELECT awards_version, opened_at, champion_through, chat_id FROM settings WHERE id = 1`
      )
      .one();
  }
}

// When the monthly awards are next decided (epoch seconds): the 1st of next Eastern month, at the awake window's start
// (10:00 ET), so the champion lands as the chat wakes up.
export function nextMonthlyAlarm(epochSec: number): number {
  const { year, month } = easternParts(new Date(epochSec * 1000));
  const [y, m] = month === 12 ? [year + 1, 1] : [year, month + 1];
  return easternToUtc(y, m, 1, AWAKE_WINDOW.START_HOUR_ET).getTime() / 1000;
}

// A month that's due, settled soon (epoch seconds): a random moment in the next awake hour, at least a minute out
// (1-59 awake minutes after a minute from now; overnight, that's just after 10:00 ET).
export function soonAlarm(epochSec: number, random: () => number): number {
  return Math.ceil(AWAKE.deadline(epochSec + 60, (1 + 58 * random()) / 60));
}

// The Eastern month of an epoch-seconds time, as "2026-11".
export function monthOf(epochSec: number): string {
  return easternMonth(epochSec);
}

export function previousMonth(month: string): string {
  const [year, m] = month.split("-").map(Number) as [number, number];
  return m === 1 ? `${year - 1}-12` : `${year}-${String(m - 1).padStart(2, "0")}`;
}

function nextMonth(month: string): string {
  const [year, m] = month.split("-").map(Number) as [number, number];
  return m === 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, "0")}`;
}

