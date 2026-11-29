import { DurableObject } from "cloudflare:workers";
import type { Env } from "../main.js";
import { fishingDayNow, nextFishingDayStartNow } from "../fishing-day.js";
import { nowSec } from "../util.js";
import {
  FISHING_CONFIG,
  castFactors,
  defaultLocation,
  hintFor,
  lakeTier,
  rollTrash,
  rollCatch,
  speciesForWeight,
  storedOrDefaultLocation,
  tideFor,
  type CastGear,
  type GeoLocation,
  type CatchHint,
  type LakeTier,
  type Tide,
} from "../fishing-math.js";
import { BOTTLE_CONFIG, washUpTime, type BottleDistance } from "../bottles.js";
import type { FirstCatch } from "../awards.js";
import type { HonorRow, StatRow } from "./museum.js";

export interface FishingCatch {
  species: string;
  emoji: string;
  weight: number;
}

// Every cast also reports:
//   highTide: today's tide in this chat is high or king (see tideFor) — reported as just "high tide", so a
//             king tide stays a surprise.
//   lake:     how busy the lake was when this cast went in (see lakeTier).
//   hint:     on a poor catch, what dragged it down most, if anything worth naming (see hintFor).
//   date / castsToday: the Eastern date and how many casts the chat made before this one, so the reply's
//             flavor lines can rotate (see rotatingLine).
//   tide / daysWaited: today's real tide and the days since this angler's last cast, for the museum's trophies only
//             (never shown: the reply still only says "high tide").
type CastReport = {
  highTide: boolean;
  lake: LakeTier;
  hint: CatchHint | null;
  date: string;
  castsToday: number;
  tide: Tide;
  daysWaited: number;
};

export type FishingCastResult =
  | { ok: false; type: "ALREADY_FISHED" }
  // Junk instead of a fish (see rollTrash): never in the bucket or on the leaderboard, but it goes in the angler's junk
  // drawer (for the museum), and the cast is still used up.
  | ({ ok: true; kind: "trash"; item: string; emoji: string } & CastReport)
  // Someone's message in a bottle instead of a fish or junk (see bottles.ts): text is the note. No catch row, so
  // nothing goes in the bucket or on the leaderboard, but the cast is still used up and counted.
  | ({ ok: true; kind: "bottle"; text: string; distance: BottleDistance } & CastReport)
  | ({
      ok: true;
      kind: "fish";
      catch: FishingCatch;
      catchId: number; // for the store's Sell button on the reply
      // All three are judged within the current leaderboard (window + last reset), same as /fishing.
      // previousBest is null when this is the angler's first catch on the current leaderboard.
      previousBest: number | null;
      chatRecord: boolean;
      rank: number;
    } & CastReport);

// Which of an angler's held fish to take: their lightest, their heaviest, or the one in the middle. Relative
// to their own bucket, so nobody has to see what's in it.
export type FishSize = "small" | "medium" | "large";
// What takeFish can be asked for: a size, or any fish at all (the store's Sell button).
export type FishPick = FishSize | "random";

export interface HeldFish extends FishingCatch {
  id: number;
}

// What takeFish / takeFishById marks a fish as: eaten by the pet, sold at the store, or donated to the museum.
export type FishUse = "eaten" | "sold" | "donated";

// A piece of junk in its angler's junk drawer (see the version 5 migration).
export interface HeldJunk {
  id: number;
  item: string;
  emoji: string;
}

export type TakeJunkResult = { ok: true; junk: HeldJunk } | { ok: false; reason: "NOT_YOURS" | "GONE" };

// The heaviest catch of one species in the chat, ever, and how many the chat has caught: the museum's record wall and
// field guide. caughtAt: when the record was set (epoch seconds).
export interface SpeciesRecord {
  species: string;
  emoji: string;
  weight: number;
  userId: number;
  firstName: string;
  caught: number;
  caughtAt: number;
}

// A fish still in its catcher's bucket, and how long it's been there (for the store's freshness hints). id is
// the catch id, so the store page can sell that exact fish (see takeFishById).
export interface BucketFish extends FishingCatch {
  id: number;
  daysHeld: number;
}

export type TakeFishByIdResult = { ok: true; fish: HeldFish } | { ok: false; reason: "NOT_YOURS" | "GONE" };

// What the owner's /bottles shows: every bottle still in the water, and the last few found. Never the author (see
// bottleAuthor for that). Times are epoch seconds.
export interface BottleListing {
  drifting: { id: number; distance: BottleDistance; thrownAt: number; washesUpAt: number; washedUp: boolean; text: string }[];
  found: { id: number; caughtAt: number; caughtByName: string; text: string }[];
}

export type ThrowBottleResult = { ok: true } | { ok: false; reason: "LIMIT" };

// See anglerStatus.
export interface AnglerStatus {
  daysSinceLastCast: number | null;
  castsToday: number;
  dayNumber: number; // today's fishing day at this chat's location, for the tide chart
  nextDayAt: number; // when the next fishing day starts (the next sunrise there), epoch seconds
}

// The chat's location for its sunrise (see fishingDay), and whether it's the default rather than set by /setlocation.
export interface FishingLocation {
  location: GeoLocation;
  isDefault: boolean;
}

export interface FishingLeaderboardEntry extends FishingCatch {
  userId: number;
  firstName: string;
}

export interface FishingLeaderboard {
  entries: FishingLeaderboardEntry[];
  windowDays: number | null; // null = forever
}

type LeaderboardRow = {
  [column: string]: SqlStorageValue;
  user_id: number;
  first_name: string;
  species: string;
  emoji: string;
  weight: number;
};

// One per chat (idFromName(`fishing_${chatId}`)). Every catch is kept, not just each angler's best, so
// changing the leaderboard window applies retroactively in both directions — and every catch is also an
// item in its owner's bucket (see the version 2 migration), which the leaderboard ignores. /resetfishing is a soft reset:
// it records the newest catch id at reset time, and the leaderboard only counts catches after it — so it
// never deletes anything, and catches made in the same second as the reset can't land on the wrong side.
export class Fishing extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.migrate();
  }

  // Same _schema_migrations approach as the Pet DO: CREATE TABLE IF NOT EXISTS is a no-op against an
  // already-existing table, so later columns need real migrations. Version 1 is the original schema, which
  // every chat that has fished already has.
  private migrate(): void {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS _schema_migrations (
        id INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);
    const version = this.ctx.storage.sql
      .exec<{ version: number }>(`SELECT COALESCE(MAX(id), 0) as version FROM _schema_migrations`)
      .one().version;

    if (version < 1) {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS anglers (
          user_id INTEGER PRIMARY KEY,
          username TEXT,
          first_name TEXT NOT NULL,
          last_cast_date TEXT NOT NULL
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS catches (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES anglers(user_id),
          species TEXT NOT NULL,
          emoji TEXT NOT NULL,
          weight REAL NOT NULL,
          caught_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);
      this.ctx.storage.sql.exec(`CREATE INDEX IF NOT EXISTS idx_catches_user_weight ON catches(user_id, weight)`);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS settings (
          id INTEGER PRIMARY KEY,
          window_days INTEGER,
          reset_after_catch_id INTEGER NOT NULL DEFAULT 0
        )
      `);
      this.ctx.storage.sql.exec(`INSERT INTO settings (id) VALUES (1) ON CONFLICT(id) DO NOTHING`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (1)`);
    }

    if (version < 2) {
      // Every catch becomes an inventory item. user_id stays "who caught it" forever, so the leaderboard
      // never changes when a fish is eaten, gifted, or sold; owner_id is who holds it now, and status says
      // whether it's still in their bucket. Everything caught before this goes into its catcher's bucket.
      // The cast context columns are for tuning (and maybe a future sell price); NULL on older catches.
      this.ctx.storage.sql.exec(`ALTER TABLE catches ADD COLUMN owner_id INTEGER`);
      this.ctx.storage.sql.exec(`ALTER TABLE catches ADD COLUMN status TEXT NOT NULL DEFAULT 'held'`); // 'held' | 'eaten' | 'sold'
      this.ctx.storage.sql.exec(`ALTER TABLE catches ADD COLUMN used_at TEXT`);
      this.ctx.storage.sql.exec(`ALTER TABLE catches ADD COLUMN used_for TEXT`); // e.g. 'pet:3'
      this.ctx.storage.sql.exec(`ALTER TABLE catches ADD COLUMN quality REAL`);
      this.ctx.storage.sql.exec(`ALTER TABLE catches ADD COLUMN tide TEXT`);
      this.ctx.storage.sql.exec(`ALTER TABLE catches ADD COLUMN days_waited INTEGER`);
      this.ctx.storage.sql.exec(`ALTER TABLE catches ADD COLUMN lake_casts INTEGER`);
      this.ctx.storage.sql.exec(`UPDATE catches SET owner_id = user_id`);
      this.ctx.storage.sql.exec(`CREATE INDEX idx_catches_owner ON catches(owner_id, status, weight)`);
      // The lake: how many casts the whole chat has made each Eastern day. A new day is just a new row.
      // Seeded with today's casts so far (one per angler who's cast today), so a deploy mid-day doesn't
      // hand out first-cast bonuses to people casting after it.
      this.ctx.storage.sql.exec(`
        CREATE TABLE lake_days (
          date TEXT PRIMARY KEY,
          casts INTEGER NOT NULL
        )
      `);
      // Not this.today(): the location columns don't exist until migration 4, so this uses the default location.
      const today = fishingDayNow(defaultLocation(this.env)).date;
      this.ctx.storage.sql.exec(
        `INSERT INTO lake_days (date, casts) SELECT ?, COUNT(*) FROM anglers WHERE last_cast_date = ?`,
        today,
        today
      );
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (2)`);
    }

    if (version < 3) {
      // Messages in bottles (see bottles.ts), thrown from the store page. author_* is never shown to players: it's
      // only so nobody catches their own, for the MAX_IN_WATER limit, and for the owner's /bottlewho. Times are
      // epoch seconds. status: 'drifting' (in the water, washed up or not), 'caught', or 'removed' (/bottlepull).
      this.ctx.storage.sql.exec(`
        CREATE TABLE bottles (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          author_id INTEGER NOT NULL,
          author_name TEXT NOT NULL,
          text TEXT NOT NULL,
          distance TEXT NOT NULL,
          thrown_at INTEGER NOT NULL,
          washes_up_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'drifting',
          caught_by INTEGER,
          caught_by_name TEXT,
          caught_at INTEGER
        )
      `);
      this.ctx.storage.sql.exec(`CREATE INDEX idx_bottles_status_washes_up ON bottles(status, washes_up_at)`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (3)`);
    }

    if (version < 4) {
      // Where this chat fishes, for its sunrise (see fishingDay): set by the owner's /setlocation. NULL means the
      // default (the FISHING_LOCATION var, else RDU).
      this.ctx.storage.sql.exec(`ALTER TABLE settings ADD COLUMN lat REAL`);
      this.ctx.storage.sql.exec(`ALTER TABLE settings ADD COLUMN lon REAL`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (4)`);
    }

    if (version < 5) {
      // Junk used to be thrown away. Now each piece goes in its angler's junk drawer, for the museum's Junk Drawer
      // collection (and selling it, once that collection is done). Never in the bucket or on the leaderboard. item is
      // the junk's text as the catch reply says it ("an old boot"). status: 'held', 'donated', or 'sold'.
      this.ctx.storage.sql.exec(`
        CREATE TABLE junk (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          item TEXT NOT NULL,
          emoji TEXT NOT NULL,
          caught_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'held'
        )
      `);
      this.ctx.storage.sql.exec(`CREATE INDEX idx_junk_user_status ON junk(user_id, status)`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (5)`);
    }
  }

  // One cast per fishing day (starting DAY_STARTS_HOUR_ET, not midnight). Days waited since the angler's last
  // cast, today's tide, and how many casts the chat has already made today set the cast's quality (see
  // fishing-math.ts); a first-ever cast counts as FIRST_CAST_WAIT_DAYS. No await anywhere in here, so two
  // /fish sent at once can't both get through, or both see the same lake count.
  // gear: what the angler's store gear does to this cast (see gear.ts); none when the store is off.
  // Once the cast is used up and counted, a washed-up bottle someone else threw may take the place of the fish or
  // junk (see claimBottle), still with no await, so two casts at once can't both reel in the same one.
  async cast(input: { chatId: number; userId: number; username?: string; firstName: string; gear?: CastGear }): Promise<FishingCastResult> {
    const { date: today, dayNumber } = this.today();
    // Without the secret, tides just stay normal rather than becoming predictable from the source code.
    const tide = this.env.TIDE_SECRET ? tideFor(this.env.TIDE_SECRET, input.chatId, dayNumber) : "normal";
    const highTide = tide === "high" || tide === "king";

    const angler = this.ctx.storage.sql
      .exec<{ last_cast_date: string }>(`SELECT last_cast_date FROM anglers WHERE user_id = ?`, input.userId)
      .toArray()[0];
    // >= rather than ===: a cast made between midnight and the day's start, before the start moved off
    // midnight, is stamped with what is now tomorrow's date.
    if (angler && angler.last_cast_date >= today) {
      return { ok: false, type: "ALREADY_FISHED" };
    }
    const daysWaited = angler ? daysBetween(angler.last_cast_date, today) : FISHING_CONFIG.FIRST_CAST_WAIT_DAYS;
    const castsToday =
      this.ctx.storage.sql.exec<{ casts: number }>(`SELECT casts FROM lake_days WHERE date = ?`, today).toArray()[0]?.casts ?? 0;

    this.ctx.storage.sql.exec(
      `INSERT INTO anglers (user_id, username, first_name, last_cast_date) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET username = excluded.username, first_name = excluded.first_name, last_cast_date = excluded.last_cast_date`,
      input.userId,
      input.username ?? null,
      input.firstName,
      today
    );
    this.ctx.storage.sql.exec(
      `INSERT INTO lake_days (date, casts) VALUES (?, 1) ON CONFLICT(date) DO UPDATE SET casts = casts + 1`,
      today
    );

    const lake = lakeTier(castsToday);
    const report = { highTide, lake, date: today, castsToday, tide, daysWaited };
    const bottle = this.claimBottle(input.userId, input.firstName);
    if (bottle !== null) {
      return { ok: true, kind: "bottle", text: bottle.text, distance: bottle.distance, hint: null, ...report };
    }

    const factors = castFactors({ daysWaited, tide, castsToday, ...(input.gear && { gear: input.gear }) });
    const trash = rollTrash(factors.quality, input.gear?.junk);
    if (trash) {
      this.ctx.storage.sql.exec(
        `INSERT INTO junk (user_id, item, emoji, caught_at) VALUES (?, ?, ?, ?)`,
        input.userId,
        trash.item,
        trash.emoji,
        nowSec()
      );
      return { ok: true, kind: "trash", ...trash, hint: hintFor(factors), ...report };
    }

    const weight = rollCatch(factors.quality, input.gear?.rolls);
    const { species, emoji } = speciesForWeight(weight);

    // Judged against the leaderboard as it stood before this catch.
    const { afterId, since } = this.leaderboardScope();
    const previousBest = this.ctx.storage.sql
      .exec<{ best: number | null }>(
        `SELECT MAX(weight) as best FROM catches WHERE user_id = ? AND id > ? AND caught_at >= ?`,
        input.userId,
        afterId,
        since
      )
      .one().best;
    const previousRecord = this.ctx.storage.sql
      .exec<{ best: number | null }>(`SELECT MAX(weight) as best FROM catches WHERE id > ? AND caught_at >= ?`, afterId, since)
      .one().best;

    const catchId = this.ctx.storage.sql
      .exec<{ id: number }>(
        `INSERT INTO catches (user_id, owner_id, species, emoji, weight, quality, tide, days_waited, lake_casts)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING id`,
        input.userId,
        input.userId,
        species,
        emoji,
        weight,
        factors.quality,
        tide,
        daysWaited,
        castsToday
      )
      .one().id;

    const rank = this.leaderboardRows().findIndex((row) => row.user_id === input.userId) + 1;
    return {
      ok: true,
      kind: "fish",
      ...report,
      hint: weight < FISHING_CONFIG.POOR_CATCH_LB ? hintFor(factors) : null,
      catch: { species, emoji, weight },
      catchId,
      previousBest,
      chatRecord: weight > (previousRecord ?? 0),
      rank,
    };
  }

  // With CATCH_CHANCE, if any bottle someone else threw has washed up and nobody's found it yet, marks the oldest
  // (by wash-up time) caught by this angler and returns its note. Otherwise null, and the cast goes on as normal.
  // Synchronous, so nothing can run between finding the bottle and claiming it.
  private claimBottle(userId: number, firstName: string): { text: string; distance: BottleDistance } | null {
    const now = nowSec();
    const bottle = this.ctx.storage.sql
      .exec<{ id: number; text: string; distance: BottleDistance }>(
        `SELECT id, text, distance FROM bottles WHERE status = 'drifting' AND washes_up_at <= ? AND author_id != ?
         ORDER BY washes_up_at ASC, id ASC LIMIT 1`,
        now,
        userId
      )
      .toArray()[0];
    if (!bottle || Math.random() >= BOTTLE_CONFIG.CATCH_CHANCE) {
      return null;
    }
    this.ctx.storage.sql.exec(
      `UPDATE bottles SET status = 'caught', caught_by = ?, caught_by_name = ?, caught_at = ? WHERE id = ?`,
      userId,
      firstName,
      now,
      bottle.id
    );
    return { text: bottle.text, distance: bottle.distance };
  }

  // A note from the store page (the store has already charged for it; see webapp/api.ts), out into the water with a
  // hidden wash-up time. Refused once the author has MAX_IN_WATER still drifting. No await between the count and
  // the insert, so two throws at once can't both slip under the limit.
  async throwBottle(input: { authorId: number; authorName: string; text: string; distance: BottleDistance }): Promise<ThrowBottleResult> {
    if (this.drifting(input.authorId) >= BOTTLE_CONFIG.MAX_IN_WATER) {
      return { ok: false, reason: "LIMIT" };
    }
    const now = nowSec();
    this.ctx.storage.sql.exec(
      `INSERT INTO bottles (author_id, author_name, text, distance, thrown_at, washes_up_at) VALUES (?, ?, ?, ?, ?, ?)`,
      input.authorId,
      input.authorName,
      input.text,
      input.distance,
      now,
      washUpTime(input.distance, now)
    );
    return { ok: true };
  }

  // How many of this author's bottles are still in the water (for the store page's atLimit).
  async bottlesInWater(authorId: number): Promise<number> {
    return this.drifting(authorId);
  }

  private drifting(authorId: number): number {
    return this.ctx.storage.sql
      .exec<{ count: number }>(`SELECT COUNT(*) as count FROM bottles WHERE author_id = ? AND status = 'drifting'`, authorId)
      .one().count;
  }

  // For the owner's /bottles: everything still in the water, next to wash up first, and the 5 most recently found.
  async listBottles(): Promise<BottleListing> {
    const now = nowSec();
    const drifting = this.ctx.storage.sql
      .exec<{ id: number; distance: string; thrown_at: number; washes_up_at: number; text: string }>(
        `SELECT id, distance, thrown_at, washes_up_at, text FROM bottles WHERE status = 'drifting' ORDER BY washes_up_at ASC, id ASC`
      )
      .toArray()
      .map((row) => ({
        id: row.id,
        distance: row.distance as BottleDistance,
        thrownAt: row.thrown_at,
        washesUpAt: row.washes_up_at,
        washedUp: row.washes_up_at <= now,
        text: row.text,
      }));
    const found = this.ctx.storage.sql
      .exec<{ id: number; caught_at: number; caught_by_name: string; text: string }>(
        `SELECT id, caught_at, caught_by_name, text FROM bottles WHERE status = 'caught' ORDER BY caught_at DESC, id DESC LIMIT 5`
      )
      .toArray()
      .map((row) => ({ id: row.id, caughtAt: row.caught_at, caughtByName: row.caught_by_name, text: row.text }));
    return { drifting, found };
  }

  // The owner's /bottlepull: takes a bottle out of the water before anyone finds it. False if it isn't drifting
  // (already found, already pulled, or no such bottle).
  async removeBottle(id: number): Promise<boolean> {
    return (
      this.ctx.storage.sql
        .exec<{ id: number }>(`UPDATE bottles SET status = 'removed' WHERE id = ? AND status = 'drifting' RETURNING id`, id)
        .toArray().length > 0
    );
  }

  // The owner's /bottlewho: who wrote any bottle, whatever happened to it.
  async bottleAuthor(id: number): Promise<{ authorName: string; authorId: number } | null> {
    const row = this.ctx.storage.sql
      .exec<{ author_name: string; author_id: number }>(`SELECT author_name, author_id FROM bottles WHERE id = ?`, id)
      .toArray()[0];
    return row ? { authorName: row.author_name, authorId: row.author_id } : null;
  }

  async getLeaderboard(): Promise<FishingLeaderboard> {
    return {
      entries: this.leaderboardRows().map((row) => ({
        userId: row.user_id,
        firstName: row.first_name,
        species: row.species,
        emoji: row.emoji,
        weight: row.weight,
      })),
      windowDays: this.settings().window_days,
    };
  }

  // Takes one of the angler's held fish out of their bucket (marks it eaten or sold, with usedFor saying
  // what for, e.g. "pet:3"), or null if their bucket is empty. Single-statement reads and writes with no
  // await, so two taps at once each get a different fish.
  async takeFish(userId: number, size: FishPick, usedFor: string, use: FishUse = "eaten"): Promise<HeldFish | null> {
    const held = this.ctx.storage.sql
      .exec<{ count: number }>(`SELECT COUNT(*) as count FROM catches WHERE owner_id = ? AND status = 'held'`, userId)
      .one().count;
    if (held === 0) {
      return null;
    }
    const offset =
      size === "random"
        ? Math.floor(Math.random() * held)
        : size === "small"
          ? 0
          : size === "large"
            ? held - 1
            : Math.floor((held - 1) / 2);
    const fish = this.ctx.storage.sql
      .exec<{ id: number; species: string; emoji: string; weight: number }>(
        `SELECT id, species, emoji, weight FROM catches WHERE owner_id = ? AND status = 'held'
         ORDER BY weight ASC, id ASC LIMIT 1 OFFSET ?`,
        userId,
        offset
      )
      .one();
    this.ctx.storage.sql.exec(
      `UPDATE catches SET status = ?, used_at = datetime('now'), used_for = ? WHERE id = ?`,
      use,
      usedFor,
      fish.id
    );
    return fish;
  }

  // One specific fish (the one a /fish reply's Sell button is for), if it's still in this angler's bucket.
  async takeFishById(userId: number, id: number, usedFor: string, use: FishUse): Promise<TakeFishByIdResult> {
    const fish = this.ctx.storage.sql
      .exec<{ id: number; species: string; emoji: string; weight: number; owner_id: number; status: string }>(
        `SELECT id, species, emoji, weight, owner_id, status FROM catches WHERE id = ?`,
        id
      )
      .toArray()[0];
    if (!fish || fish.owner_id !== userId) {
      return { ok: false, reason: "NOT_YOURS" };
    }
    if (fish.status !== "held") {
      return { ok: false, reason: "GONE" };
    }
    this.ctx.storage.sql.exec(
      `UPDATE catches SET status = ?, used_at = datetime('now'), used_for = ? WHERE id = ?`,
      use,
      usedFor,
      id
    );
    return { ok: true, fish: { id: fish.id, species: fish.species, emoji: fish.emoji, weight: fish.weight } };
  }

  // Puts a fish taken by takeFish / takeFishById back, when whatever it was for didn't happen (e.g. the pet
  // was on cooldown, or the store's write failed).
  async returnFish(id: number): Promise<void> {
    this.ctx.storage.sql.exec(
      `UPDATE catches SET status = 'held', used_at = NULL, used_for = NULL WHERE id = ? AND status IN ('eaten', 'sold')`,
      id
    );
  }

  // Everything in this angler's bucket, heaviest first, for the store's private Wallet pop-up and the store page.
  async bucket(userId: number): Promise<BucketFish[]> {
    return this.ctx.storage.sql
      .exec<{ id: number; species: string; emoji: string; weight: number; days_held: number }>(
        `SELECT id, species, emoji, weight, julianday('now') - julianday(caught_at) AS days_held
         FROM catches WHERE owner_id = ? AND status = 'held'
         ORDER BY weight DESC, id ASC`,
        userId
      )
      .toArray()
      .map((row) => ({ id: row.id, species: row.species, emoji: row.emoji, weight: row.weight, daysHeld: row.days_held }));
  }

  // Everything in this angler's junk drawer, newest first (the page's Museum).
  async heldJunk(userId: number): Promise<HeldJunk[]> {
    return this.ctx.storage.sql
      .exec<{ id: number; item: string; emoji: string }>(
        `SELECT id, item, emoji FROM junk WHERE user_id = ? AND status = 'held' ORDER BY id DESC`,
        userId
      )
      .toArray()
      .map((row) => ({ id: row.id, item: row.item, emoji: row.emoji }));
  }

  // One piece of junk out of its angler's drawer (marked donated or sold), the way takeFishById takes a fish.
  async takeJunk(userId: number, id: number, use: "donated" | "sold"): Promise<TakeJunkResult> {
    const row = this.ctx.storage.sql
      .exec<{ id: number; user_id: number; item: string; emoji: string; status: string }>(`SELECT id, user_id, item, emoji, status FROM junk WHERE id = ?`, id)
      .toArray()[0];
    if (!row || row.user_id !== userId) {
      return { ok: false, reason: "NOT_YOURS" };
    }
    if (row.status !== "held") {
      return { ok: false, reason: "GONE" };
    }
    this.ctx.storage.sql.exec(`UPDATE junk SET status = ? WHERE id = ?`, use, id);
    return { ok: true, junk: { id: row.id, item: row.item, emoji: row.emoji } };
  }

  // Puts junk taken by takeJunk back, when the donation or sale didn't happen.
  async returnJunk(id: number): Promise<void> {
    this.ctx.storage.sql.exec(`UPDATE junk SET status = 'held' WHERE id = ? AND status IN ('donated', 'sold')`, id);
  }

  // The heaviest catch of every species ever caught in this chat, whoever holds it now and whatever the leaderboard's
  // window or last reset (the museum's record wall is all-time), with how many of each the chat has caught. Newest
  // record first, so the wall leads with whatever was just broken.
  async speciesRecords(): Promise<SpeciesRecord[]> {
    return this.ctx.storage.sql
      .exec<{ species: string; emoji: string; weight: number; user_id: number; first_name: string; caught: number; caught_at: number }>(
        `SELECT c.species, c.emoji, c.weight, c.user_id, a.first_name,
           (SELECT COUNT(*) FROM catches n WHERE n.species = c.species) AS caught,
           CAST(strftime('%s', c.caught_at) AS INTEGER) AS caught_at
         FROM catches c JOIN anglers a ON a.user_id = c.user_id
         WHERE c.id = (SELECT c2.id FROM catches c2 WHERE c2.species = c.species ORDER BY c2.weight DESC, c2.id ASC LIMIT 1)
         ORDER BY c.id DESC`
      )
      .toArray()
      .map((row) => ({
        species: row.species,
        emoji: row.emoji,
        weight: row.weight,
        userId: row.user_id,
        firstName: row.first_name,
        caught: row.caught,
        caughtAt: row.caught_at,
      }));
  }

  // The museum's backfill from this chat's history (see BACKFILL_SETS in awards.ts): the "fishing:1" counters from
  // every catch, and the "bottles:1" counters from bottles found. Keys and meanings must match what statUpdates does
  // for a live cast. Catches from before Fishing v2 have no tide, wait, or lake count, so those counters skip them.
  async awardSummary(): Promise<{ fishing: StatRow[]; bottles: StatRow[] }> {
    const sql = this.ctx.storage.sql;
    const fishing: StatRow[] = [];
    const push = (rows: StatRow[], userId: number, firstName: string, key: string, value: number | null) => {
      if (value !== null && value > 0) {
        rows.push({ userId, firstName, key, value });
      }
    };
    const perAngler = sql
      .exec<{
        user_id: number;
        first_name: string;
        fish: number;
        heaviest: number;
        tiny: number | null;
        king: number | null;
        low40: number | null;
        longest: number | null;
        first_casts: number | null;
        bottom: number | null;
      }>(
        `SELECT c.user_id, a.first_name, COUNT(*) AS fish, MAX(c.weight) AS heaviest,
           MAX(c.weight < 0.5) AS tiny,
           MAX(c.tide = 'king') AS king,
           MAX(c.tide = 'low' AND c.weight >= 40) AS low40,
           MAX(c.days_waited) AS longest,
           SUM(c.lake_casts = 0) AS first_casts,
           MAX(c.lake_casts >= 9 AND c.weight >= 40) AS bottom
         FROM catches c JOIN anglers a ON a.user_id = c.user_id
         GROUP BY c.user_id`
      )
      .toArray();
    const names = new Map<number, string>();
    for (const row of perAngler) {
      names.set(row.user_id, row.first_name);
      push(fishing, row.user_id, row.first_name, "fish", row.fish);
      push(fishing, row.user_id, row.first_name, "heaviest", row.heaviest);
      push(fishing, row.user_id, row.first_name, "tiny", row.tiny);
      push(fishing, row.user_id, row.first_name, "king_tide", row.king);
      push(fishing, row.user_id, row.first_name, "low_tide_40", row.low40);
      push(fishing, row.user_id, row.first_name, "longest_wait", row.longest);
      push(fishing, row.user_id, row.first_name, "first_casts", row.first_casts);
      push(fishing, row.user_id, row.first_name, "bottom_feeder", row.bottom);
    }
    for (const row of sql.exec<{ user_id: number; species: string }>(`SELECT DISTINCT user_id, species FROM catches`).toArray()) {
      push(fishing, row.user_id, names.get(row.user_id) ?? "", `species:${row.species}`, 1);
    }
    // Record Breaker: anyone who ever held the chat record, replaying every catch in order (all-time, ignoring resets).
    let best = 0;
    const breakers = new Set<number>();
    for (const row of sql.exec<{ user_id: number; weight: number }>(`SELECT user_id, weight FROM catches ORDER BY id`)) {
      if (row.weight > best) {
        best = row.weight;
        breakers.add(row.user_id);
      }
    }
    for (const userId of breakers) {
      push(fishing, userId, names.get(userId) ?? "", "record", 1);
    }

    const bottles: StatRow[] = [];
    const finders = sql
      .exec<{ caught_by: number; caught_by_name: string; found: number; sea: number }>(
        `SELECT caught_by, caught_by_name, COUNT(*) AS found, MAX(distance = 'sea') AS sea
         FROM bottles WHERE status = 'caught' AND caught_by IS NOT NULL GROUP BY caught_by`
      )
      .toArray();
    for (const row of finders) {
      push(bottles, row.caught_by, names.get(row.caught_by) ?? row.caught_by_name, "bottles_found", row.found);
      push(bottles, row.caught_by, names.get(row.caught_by) ?? row.caught_by_name, "bottle_sea", row.sea);
    }
    return { fishing, bottles };
  }

  // Who landed the chat's first catch matching each of these (the museum's chat-first honors, for the backfill): the
  // first of a species, or the first fish of at least minLb. Missing from the result if nobody has yet.
  async firstCatches(wanted: { awardId: string; first: FirstCatch }[]): Promise<HonorRow[]> {
    const honors: HonorRow[] = [];
    for (const { awardId, first } of wanted) {
      const [where, arg] = "species" in first ? ["c.species = ?", first.species] : ["c.weight >= ?", first.minLb];
      const row = this.ctx.storage.sql
        .exec<{ user_id: number; first_name: string; species: string; weight: number; at: number }>(
          `SELECT c.user_id, a.first_name, c.species, c.weight, CAST(strftime('%s', c.caught_at) AS INTEGER) AS at
           FROM catches c JOIN anglers a ON a.user_id = c.user_id WHERE ${where} ORDER BY c.id LIMIT 1`,
          arg
        )
        .toArray()[0];
      if (row) {
        honors.push({ awardId, userId: row.user_id, firstName: row.first_name, at: row.at, detail: `${row.weight.toFixed(1)} lb ${row.species}` });
      }
    }
    return honors;
  }

  // The biggest catch caught at or after from and before to (SQLite datetimes, UTC), for a monthly champion.
  async biggestCatchBetween(from: string, to: string): Promise<{ userId: number; firstName: string; species: string; weight: number } | null> {
    const row = this.ctx.storage.sql
      .exec<{ user_id: number; first_name: string; species: string; weight: number }>(
        `SELECT c.user_id, a.first_name, c.species, c.weight FROM catches c JOIN anglers a ON a.user_id = c.user_id
         WHERE c.caught_at >= ? AND c.caught_at < ? ORDER BY c.weight DESC, c.id ASC LIMIT 1`,
        from,
        to
      )
      .toArray()[0];
    return row ? { userId: row.user_id, firstName: row.first_name, species: row.species, weight: row.weight } : null;
  }

  // For the store page's tide chart: whole fishing days since this angler's last cast (0 = cast today, null = never
  // cast), and how many casts the whole chat has made today. Read-only, one synchronous look at both.
  async anglerStatus(userId: number): Promise<AnglerStatus> {
    const today = this.today().date;
    const angler = this.ctx.storage.sql
      .exec<{ last_cast_date: string }>(`SELECT last_cast_date FROM anglers WHERE user_id = ?`, userId)
      .toArray()[0];
    const castsToday =
      this.ctx.storage.sql.exec<{ casts: number }>(`SELECT casts FROM lake_days WHERE date = ?`, today).toArray()[0]?.casts ?? 0;
    // At least 0: a cast stamped with what is now tomorrow's date (see cast) still counts as today's.
    return {
      daysSinceLastCast: angler ? Math.max(0, daysBetween(angler.last_cast_date, today)) : null,
      castsToday,
      dayNumber: this.today().dayNumber,
      nextDayAt: nextFishingDayStartNow(storedOrDefaultLocation(this.storedLocation(), this.env)),
    };
  }

  // The owner's /setlocation: where this chat fishes, for its sunrise. null goes back to the default.
  async setLocation(location: GeoLocation | null): Promise<void> {
    this.ctx.storage.sql.exec(`UPDATE settings SET lat = ?, lon = ? WHERE id = 1`, location?.lat ?? null, location?.lon ?? null);
  }

  async getLocation(): Promise<FishingLocation> {
    const stored = this.storedLocation();
    return { location: storedOrDefaultLocation(stored, this.env), isDefault: stored.lat === null || stored.lon === null };
  }

  // Today's fishing day at this chat's location: it turns over at sunrise there (see fishingDay).
  private today(): { date: string; dayNumber: number } {
    return fishingDayNow(storedOrDefaultLocation(this.storedLocation(), this.env));
  }

  private storedLocation(): { lat: number | null; lon: number | null } {
    return this.ctx.storage.sql.exec<{ lat: number | null; lon: number | null }>(`SELECT lat, lon FROM settings WHERE id = 1`).one();
  }

  async setWindow(days: number | null): Promise<void> {
    this.ctx.storage.sql.exec(`UPDATE settings SET window_days = ? WHERE id = 1`, days);
  }

  async reset(): Promise<void> {
    this.ctx.storage.sql.exec(
      `UPDATE settings SET reset_after_catch_id = (SELECT COALESCE(MAX(id), 0) FROM catches) WHERE id = 1`
    );
  }

  // Each angler's single best catch on the current leaderboard, ranked by weight; ties go to whoever
  // caught theirs first (lower id).
  private leaderboardRows(): LeaderboardRow[] {
    const { afterId, since } = this.leaderboardScope();
    return this.ctx.storage.sql
      .exec<LeaderboardRow>(
        `SELECT c.user_id, a.first_name, c.species, c.emoji, c.weight
         FROM catches c JOIN anglers a ON a.user_id = c.user_id
         WHERE c.id = (
           SELECT c2.id FROM catches c2
           WHERE c2.user_id = c.user_id AND c2.id > ? AND c2.caught_at >= ?
           ORDER BY c2.weight DESC, c2.id ASC
           LIMIT 1
         )
         ORDER BY c.weight DESC, c.id ASC`,
        afterId,
        since
      )
      .toArray();
  }

  // Which catches count right now: after the last reset, and inside the window. since is a SQLite
  // datetime string ("" when the window is forever — sorts before every real timestamp).
  private leaderboardScope(): { afterId: number; since: string } {
    const settings = this.settings();
    const since =
      settings.window_days === null
        ? ""
        : this.ctx.storage.sql
            .exec<{ since: string }>(`SELECT datetime('now', ?) as since`, `-${settings.window_days} days`)
            .one().since;
    return { afterId: settings.reset_after_catch_id, since };
  }

  private settings() {
    return this.ctx.storage.sql
      .exec<{ window_days: number | null; reset_after_catch_id: number }>(
        `SELECT window_days, reset_after_catch_id FROM settings WHERE id = 1`
      )
      .one();
  }
}

// Whole calendar days between two "YYYY-MM-DD" dates.
function daysBetween(from: string, to: string): number {
  const toUtc = (date: string) => {
    const [year, month, day] = date.split("-").map(Number);
    return Date.UTC(year!, month! - 1, day!);
  };
  return Math.round((toUtc(to) - toUtc(from)) / (24 * 60 * 60 * 1000));
}
