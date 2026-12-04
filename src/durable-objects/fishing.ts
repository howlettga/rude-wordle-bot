import { DurableObject } from "cloudflare:workers";
import type { Env } from "../main.js";
import { fishingDayNow, nextFishingDayStartNow } from "../fishing-day.js";
import { nowSec } from "../util.js";
import {
  FISHING_CONFIG,
  castFactors,
  castLegality,
  defaultLocation,
  hintFor,
  isFlounderDay,
  lakeTier,
  outingRest,
  poachedCastsBefore,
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
import { awakeWindow } from "../awake-hours.js";
import { EASTERN_CLOCK, easternMonth, easternMonthRange, toSqliteDatetime } from "../eastern-time.js";
import {
  DEFAULT_OFFENSE,
  OFFENSES,
  WARDEN,
  WARDEN_TRIGGERS,
  decayHeat,
  decayPriors,
  HEAT_TIER_NAMES,
  heatTier,
  hotUntil,
  AGAINST_PLAYER_RULES,
  fenceHolds,
  offenseIsFree,
  victimTipOffense,
  mayRoll,
  onTheRunUntil,
  rollChance,
  rollMultiplier,
  shouldNudge,
  tipAutoCatches,
  tipExpiresAt,
  patrolAt,
  roundPriors,
  tipPayable,
  trailLostHeat,
  type ArrestLineKey,
  type FineBase,
  type OffenseContext,
  type OffenseId,
  type WardenTriggerKey,
  type WatchKind,
} from "../warden-math.js";
import type { WardenNoticeKind } from "../warden-lines.js";
import { crimeOn } from "../features.js";
import { buildStorage } from "../build-storage.js";
import { runWardenEffects } from "../warden.js";

// The warden counts its hot windows, runs and tips in awake hours (10am-10pm ET; see awake-hours.ts).
const AWAKE = awakeWindow(EASTERN_CLOCK);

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
//   date / dayNumber / castsToday: the fishing day (its date and number) and how many casts the chat made before this one,
//             so the reply's flavor lines can rotate (see rotatingLine).
//   tide / daysWaited: today's real tide and the whole fishing days since this angler's previous cast (0 on an outing's
//             later casts), for the museum's trophies only (never shown: the reply still only says "high tide").
//   castNumber: this cast's number in the angler's outing today, 1-based (see castLegality), so the reply's lines rotate
//             and the museum only counts an outing's first cast toward the streak and the lake trophies.
//   poached:  past the angler's license (see castLegality). Server-side only: the Worker reports a poach event to the museum
//             as well as the normal cast one (records are records). Never shown: a poached cast's reply looks exactly like a legal one.
//   nudge:    show a NUDGE_LINES line on this reply (see shouldNudge).
//   cleanDays: fishing days since the later of the angler's last bust and last offense, as they stood before this cast;
//             null if never busted. For the museum's 😇 Reformed only (the cast event carries it).
type CastReport = {
  highTide: boolean;
  lake: LakeTier;
  hint: CatchHint | null;
  date: string;
  dayNumber: number;
  castsToday: number;
  tide: Tide;
  daysWaited: number;
  castNumber: number;
  poached: boolean;
  nudge: boolean;
  cleanDays: number | null;
};

export type FishingCastResult =
  // ALREADY_FISHED: past the angler's legal casts today, past MAX_CASTS_PER_DAY whatever the license, or packed up for the day.
  // reason: "packed" when they packed up today (public: see packUp), "done" for the license's casts or the daily cap.
  | { ok: false; type: "ALREADY_FISHED"; reason: "packed" | "done" }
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
      catchId: number; // for the reply's buttons: Steal and Pack up with crime on, else the store's Sell
      // All three are judged within the current leaderboard (window + last reset), same as /fishing.
      // previousBest is null when this is the angler's first catch on the current leaderboard.
      previousBest: number | null;
      chatRecord: boolean;
      rank: number;
    } & CastReport);

// What takeFish can be asked for: the fish that has been held longest (the one losing value soonest, see spoilage.ts;
// the pet card's Feed), or any fish at all (the store's Sell button).
export type FishPick = "oldest" | "random";

export interface HeldFish extends FishingCatch {
  id: number;
  caughtAt: number; // epoch seconds
  laced: boolean; // a Stash fish with rat poison on it (see lace): it can only be fed
}

// What takeFish / takeFishById marks a fish as: eaten by the pet, sold at the store, donated to the museum, or seized
// by the game warden (see returnFish: a seized fish never comes back).
export type FishUse = "eaten" | "sold" | "donated" | "seized" | "composted";

// Which of an angler's held fish a take or a list is about: the legal ones (the General Store's bucket, the card, pets,
// the museum), or the poached ones (the Stash and the fence): STASH_SQL (see the version 11 and 15 migrations).
// Required everywhere, so a poached fish can't slip into the General Store, or a legal one into the Stash, through a default.
export type FishFilter = "legal" | "poached";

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
  caughtAt: number; // epoch seconds
  daysHeld: number;
  held: boolean; // a Stash fish the fence won't take right now (stolen, and its holder is watched; see fenceHolds)
  laced: boolean; // see HeldFish.laced
}

// POACHED: asked for a legal fish, and this one's poached. LEGAL: the reverse. LACED: the fish is laced, and the use wasn't "eaten".
export type TakeFishByIdResult =
  | { ok: true; fish: HeldFish; stolen: boolean } // stolen: taken from another angler (the fence records it, see SaleVenue)
  | { ok: false; reason: "NOT_YOURS" | "GONE" | "POACHED" | "LEGAL" | "HELD" | "LACED" };

// A one-time line for the page: its kind, a beans amount, and a fish ("32.1 lb pike") for the ones that name one.
export interface WardenNoticeRow {
  kind: WardenNoticeKind;
  amount: number | null;
  detail: string | null;
}

// What the owner's /bottles shows: every bottle still in the water, and the last few found. Never the author (see
// bottleAuthor for that). Times are epoch seconds.
export interface BottleListing {
  drifting: { id: number; distance: BottleDistance; thrownAt: number; washesUpAt: number; washedUp: boolean; text: string }[];
  found: { id: number; caughtAt: number; caughtByName: string; text: string }[];
}

export type ThrowBottleResult = { ok: true } | { ok: false; reason: "LIMIT" };

// What cast takes.
export interface CastInput {
  chatId: number;
  userId: number;
  username?: string;
  firstName: string;
  gear?: CastGear;
  license: number;
  crime: boolean;
  threadId?: number | null;
}

// See anglerStatus.
export interface AnglerStatus {
  restDays: number | null; // the next outing's rest as of now (outingRest; see spotRest); null = never cast
  castsMine: number; // this angler's casts today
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

// ---- The game warden (see warden-math.ts and the version 8 migration) ----

// An arrest to post: what gave this person away, and whether they may run. replyTo: the message to reply to (the one that
// gave them away, or the one they reacted to), or null for a fresh post in the main thread (see WARDEN_TRIGGERS' post).
export interface ArrestNotice {
  arrestId: number;
  userId: number;
  firstName: string;
  offense: OffenseId;
  lineKey: ArrestLineKey;
  canRun: boolean;
  replyTo: { messageId: number; threadId: number | null } | null;
  minutesSinceHot: number | null; // since the offense that opened this window (the arrest's hot_since), for the museum
}

// What the warden made of one trigger: nothing (not watched, an open arrest, the grace or the burst, or a mustache), a
// roll that missed, or an arrest.
export type WardenHearing = { kind: "ignored" } | { kind: "rolled" } | { kind: "arrest"; notice: ArrestNotice };

// How an arrest ended. seized / suspendDays / fine are the penalty, empty for "ran". lineKey is the arrest's own line set,
// so the settled message can keep its first line.
export interface ArrestResolution {
  arrestId: number;
  userId: number;
  firstName: string;
  offense: OffenseId;
  lineKey: ArrestLineKey;
  outcome: "paid" | "defaulted" | "ran" | "run_failed";
  messageId: number | null;
  threadId: number | null;
  seized: { species: string; emoji: string; weight: number }[];
  suspendDays: number;
  backOn: string | null; // the fishing date (YYYY-MM-DD) the suspension ends and they can fish again; null for "ran"
  fine: FineBase;
  priors: number; // p: the rounded, capped priors from before this bust, the one the fine and suspension used (the impound fee's too)
}
export type ResolveArrestResult = { ok: true; resolution: ArrestResolution } | { ok: false; reason: "NOT_YOURS" | "SETTLED" };

// Steal and Pack up (see steal and packUp). dock: the fish and its reply, for the edit.
// arrest: the red-handed roll's arrest (a reply to the dock message), null on a miss.
export interface StealInput {
  chatId: number;
  catchId: number;
  userId: number;
  firstName: string;
  replyTo: ArrestNotice["replyTo"]; // the dock message the Steal was tapped on
}
export type StealResult =
  | { ok: true; dock: DockedFish; intro: boolean; arrest: ArrestNotice | null }
  | { ok: false; reason: "OWN" | "PACKED" | "LATE" | "LIMIT" | "SUSPENDED" };
export type PackResult =
  | { ok: true; tapped: DockedFish; others: DockedFish[]; intro: boolean }
  | { ok: false; reason: "NOT_YOURS" | "PACKED" | "GONE" };

// One person's standing with the warden, for the page. heat is server-side only: never sent to the page.
export interface WardenView {
  unlocked: boolean; // offenses_committed > 0: the Black Market is yours
  watched: boolean; // hot or on the run right now
  heat: number; // decayed to now
  suspendedUntilDay: number | null; // fishing day number the suspension ends (exclusive), while one is running
  mustacheLeft: number;
  nudgedToday: boolean;
  tippedToday: boolean; // has used the tip line this fishing day (see tip)
  feedBannedUntil: number | null; // epoch seconds while a feed ban runs (a poisoning bust's penalty), else null
}

// Whoever has the highest heat in the chat right now (see mostWanted): the museum's live 🦹 Most Wanted title.
export interface MostWanted {
  userId: number;
  firstName: string;
}

// The museum's 🚨 Crime blotter (see Fishing.crimeBlotter): anonymous chat-wide totals, never a name.
export interface CrimeTotals {
  poached: number; // fish poached
  stolen: number; // fish stolen
  arrests: number; // arrests opened (a void one doesn't count)
  getaways: number; // successful runs
  tips: number; // tips called in
  poisoned: number; // pets poisoned (forward-only: crime_months.poisons)
}
export interface CrimeBlotter {
  month: CrimeTotals;
  allTime: CrimeTotals;
  hottestTier: string | null; // the hottest tier anyone reached this month, by name; null if nobody got past clean
  // Last month's 🦹 Public Enemy, as a breakdown with no name. month: "2026-10".
  publicEnemy: { month: string; crimes: number; poached: number; stolen: number; arrests: number } | null;
}

// The museum's 🗄️ Evidence room: one fish the warden seized, who it was seized from, and when (epoch seconds).
export interface EvidenceEntry {
  species: string;
  emoji: string;
  weight: number;
  fromName: string;
  seizedAt: number;
}

// A tip on the tip line (see tip). ok: it went in, right or wrong (the caller answers the same either way); arrest: the
// one roll a correct tip makes at once hit, or the automatic catch of a tip on someone on the run: a fresh post. The refusals
// never depend on whether the target is watched.
export type TipResult =
  | { ok: true; arrest: ArrestNotice | null }
  | { ok: false; reason: "NOT_ON_LEADERBOARD" | "SELF" | "TIPPED_TODAY" };

// A fish still on the dock, or just off it: what a reply edit needs. replyTo: the /fish reply (null if it was never recorded).
export interface DockedFish {
  catchId: number;
  userId: number; // the angler
  firstName: string;
  fish: FishingCatch;
  replyTo: { messageId: number; threadId: number | null } | null;
}

// What the alarm hands to the Worker side (runWardenEffects in warden.ts), once everything it decided is written.
export type WardenEffect =
  | { kind: "arrest"; notice: ArrestNotice }
  | { kind: "settle"; resolution: ArrestResolution }
  // An arrest dropped (crime off, or its post never landed): its post, if there is one, is edited to VOID_LINE.
  | { kind: "void"; arrestId: number; firstName: string; messageId: number; threadId: number | null }
  | { kind: "trail_lost"; userId: number; firstName: string; messages: number; fencedHot: boolean }
  // A wrong tip's fine, and a correct tip's reward: both retried until marked done (markFineDone), both idempotent by tip id.
  | { kind: "false_report"; tipId: number; userId: number; firstName: string }
  | { kind: "tip_reward"; tipId: number; userId: number; firstName: string }
  // A settled bust's fine whose effect hasn't been marked done (markFineDone): charged again, safe because collectFine is
  // idempotent by id. No message, no museum.
  // priors: the bust's p, for the impound (undefined on a row from before it was stored: no impound then).
  | { kind: "collect_fine"; arrestId: number; userId: number; firstName: string; fine: FineBase; priors?: number }
  // A fish nobody packed or stole, packed by its dock time running out: its reply loses its buttons.

// Everything the warden schedules is a row in warden_timers. Kinds are stored: never rename them. arrest_fine / tip_fine
// (ref_id the arrest or tip id) are the fine outbox's retries (see retryFine); tip_fine covers a tip's reward as well as its
// fine. patrol (ref_id 0) is the warden's hourly roll on someone watched: set when they become watched, re-armed after a roll that
// doesn't arrest, deleted when watching ends. (An older 'patrol' kind was deleted by the version 11 migration; this one
// is new, and only ever exists for someone watched.)
type WardenTimerKind = "hot_end" | "run_end" | "patrol" | "arrest_default" | "tip_expiry" | "arrest_fine" | "tip_fine";

// A settled bust's or false report's fine (or a tip's reward) not marked done is charged again after FINE_RETRY_AFTER seconds, then every
// FINE_RETRY_EVERY, until FINE_RETRY_GIVE_UP after it was settled.
const FINE_RETRY_AFTER = 5 * 60;
const FINE_RETRY_EVERY = 10 * 60;
const FINE_RETRY_GIVE_UP = 3 * 24 * 60 * 60;

type WardenRow = {
  user_id: number;
  first_name: string;
  offenses_committed: number;
  last_offense: OffenseId | null;
  heat: number;
  heat_at: number;
  hot_since: number | null;
  hot_until: number | null;
  grace_until: number | null;
  hot_messages: number;
  fenced_hot: number;
  last_roll_at: number | null;
  on_the_run_until: number | null;
  pending_arrest_id: number | null;
  priors: number;
  priors_at: number;
  suspended_until_day: number | null;
  feed_banned_until: number | null;
  last_bust_day: number | null;
  last_offense_day: number | null;
  mustache_left: number;
  nudged_day: number | null;
  intro_popup_shown: number;
};

type ArrestRow = {
  id: number;
  user_id: number;
  first_name: string;
  offense: OffenseId;
  line_key: ArrestLineKey;
  can_run: number;
  message_id: number | null;
  thread_id: number | null;
  status: string;
};

type TipRow = { id: number; tipster_id: number; tipster_name: string; target_id: number; correct: number; status: string };

// Watched: hot, or on the run. Only a watched person's triggers roll.
function isWatched(row: WardenRow, now: number): boolean {
  return (row.hot_until ?? 0) > now || (row.on_the_run_until ?? 0) > now;
}

// What watching this person is right now: on the run (a good run, still ahead) beats merely hot. null if not watched.
function watchKindOf(row: WardenRow, now: number): WatchKind | null {
  if ((row.on_the_run_until ?? 0) > now) {
    return "on_the_run";
  }
  return (row.hot_until ?? 0) > now ? "hot" : null;
}

// Whether a tip on this person right now is correct: what their latest offense's tipCorrect asks for.
function tipIsCorrect(row: WardenRow, now: number): boolean {
  switch (OFFENSES[row.last_offense ?? DEFAULT_OFFENSE].tipCorrect) {
    case "watched":
      return isWatched(row, now);
  }
}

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

    if (version < 6) {
      // Outings (see castLegality): an angler's casts on one fishing day. last_outing_casts is how many casts the outing
      // on last_cast_date has had (everyone before licenses cast once a day), and outing_rest is that outing's rest
      // (outingRest), set on its first cast, so its later casts are cast at the same rest. NULL before this migration.
      this.ctx.storage.sql.exec(`ALTER TABLE anglers ADD COLUMN last_outing_casts INTEGER NOT NULL DEFAULT 1`);
      this.ctx.storage.sql.exec(`ALTER TABLE anglers ADD COLUMN outing_rest REAL`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (6)`);
    }

    if (version < 7) {
      // Poached fish (cast past the angler's license; see castLegality): they still count on the leaderboard, but they
      // live in the angler's hidden Stash, not the General Store's bucket. (They count for the museum's records like any
      // catch: see the 11-30 note in docs/poaching-plan.md.) Every take and list says which it wants (FishFilter). Everything before this is legal.
      this.ctx.storage.sql.exec(`ALTER TABLE catches ADD COLUMN poached INTEGER NOT NULL DEFAULT 0`);
      this.ctx.storage.sql.exec(`CREATE INDEX idx_catches_owner_poached ON catches(owner_id, status, poached, weight)`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (7)`);
    }

    if (version < 8) {
      // The game warden (see warden-math.ts). settings.chat_id: the alarm has no update to read the chat from, so every
      // cast stores it. Times are epoch seconds; days are fishing day numbers.
      //   warden: one row per person who has ever offended (or been nudged). offenses_committed counts every offense,
      //           the free first included (> 0 unlocks the black market); last_offense is the latest one's id (the one an
      //           arrest is for). heat is as of heat_at (it decays; see decayHeat), priors as of priors_at. Watched =
      //           hot_until or on_the_run_until still ahead. hot_messages / fenced_hot: what happened in this window, for
      //           the museum. pending_arrest_id: no rolls while an arrest is open. suspended_until_day is exclusive.
      //   warden_timers: every due time the one alarm serves (see alarm()). ref_id is the arrest or tip id, 0 otherwise.
      //   arrests: every arrest and how it ended. line_key is the ArrestLineKey. message_id / thread_id: the arrest post.
      //   notices: one-time lines for the page (WardenNoticeKind), marked seen once shown.
      const sql = this.ctx.storage.sql;
      sql.exec(`ALTER TABLE settings ADD COLUMN chat_id INTEGER`);
      sql.exec(`
        CREATE TABLE warden (
          user_id INTEGER PRIMARY KEY,
          first_name TEXT NOT NULL,
          offenses_committed INTEGER NOT NULL DEFAULT 0,
          last_offense TEXT,
          heat REAL NOT NULL DEFAULT 0,
          heat_at INTEGER NOT NULL DEFAULT 0,
          hot_since INTEGER,
          hot_until INTEGER,
          grace_until INTEGER,
          hot_messages INTEGER NOT NULL DEFAULT 0,
          fenced_hot INTEGER NOT NULL DEFAULT 0,
          last_roll_at INTEGER,
          on_the_run_until INTEGER,
          pending_arrest_id INTEGER,
          priors REAL NOT NULL DEFAULT 0,
          priors_at INTEGER NOT NULL DEFAULT 0,
          suspended_until_day INTEGER,
          last_bust_day INTEGER,
          last_offense_day INTEGER,
          mustache_left INTEGER NOT NULL DEFAULT 0,
          nudged_day INTEGER,
          intro_popup_shown INTEGER NOT NULL DEFAULT 0
        )
      `);
      sql.exec(`
        CREATE TABLE warden_timers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL,
          user_id INTEGER NOT NULL,
          ref_id INTEGER NOT NULL DEFAULT 0,
          due_at INTEGER NOT NULL
        )
      `);
      sql.exec(`CREATE UNIQUE INDEX idx_warden_timers_one ON warden_timers(kind, user_id, ref_id)`);
      sql.exec(`CREATE INDEX idx_warden_timers_due ON warden_timers(due_at)`);
      sql.exec(`
        CREATE TABLE arrests (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          first_name TEXT NOT NULL,
          offense TEXT NOT NULL,
          line_key TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          hot_since INTEGER,
          can_run INTEGER NOT NULL,
          message_id INTEGER,
          thread_id INTEGER,
          status TEXT NOT NULL DEFAULT 'pending',
          seized INTEGER NOT NULL DEFAULT 0,
          suspend_days INTEGER NOT NULL DEFAULT 0,
          settled_at INTEGER
        )
      `);
      sql.exec(`
        CREATE TABLE notices (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          kind TEXT NOT NULL,
          amount INTEGER,
          at INTEGER NOT NULL,
          seen INTEGER NOT NULL DEFAULT 0
        )
      `);
      sql.exec(`CREATE INDEX idx_notices_user_seen ON notices(user_id, seen)`);
      sql.exec(`INSERT INTO _schema_migrations (id) VALUES (8)`);
    }

    if (version < 9) {
      // The tip line (see tip): one row per tip. correct is decided when it's called in (the target watched then; see
      // OFFENSES' tipCorrect) and never shown. status: 'active' until it expires (expires_at, a tip_expiry timer), then
      // 'expired' (a correct one, or a wrong one with crime off) or 'fined' (a wrong one: a false report), or 'hit'
      // when the target was busted while it was active (the tipster's bounty). day_number: the fishing day it was called in.
      const sql = this.ctx.storage.sql;
      sql.exec(`
        CREATE TABLE tips (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tipster_id INTEGER NOT NULL,
          tipster_name TEXT NOT NULL,
          target_id INTEGER NOT NULL,
          day_number INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          correct INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'active'
        )
      `);
      sql.exec(`CREATE INDEX idx_tips_target ON tips(target_id, status)`);
      sql.exec(`INSERT INTO _schema_migrations (id) VALUES (9)`);
    }

    if (version < 10) {
      // The fine outbox: the Worker charges a fine (and its bounties) after the DO has settled, and says so with
      // markFineDone. fine_done 0 = not yet (retried by the alarm; see retryFine). Rows before this migration are done.
      // arrests.fine_base: the FineBase JSON the retry charges. tips.arrest_id: the bust a tip was a hit for, for its bounty.
      // arrests.status 'void': the arrest never reached its person, or crime was off (see voidArrest): nothing taken.
      const sql = this.ctx.storage.sql;
      sql.exec(`ALTER TABLE arrests ADD COLUMN fine_done INTEGER NOT NULL DEFAULT 0`);
      sql.exec(`ALTER TABLE arrests ADD COLUMN fine_base TEXT`);
      sql.exec(`ALTER TABLE tips ADD COLUMN fine_done INTEGER NOT NULL DEFAULT 0`);
      sql.exec(`ALTER TABLE tips ADD COLUMN arrest_id INTEGER`);
      sql.exec(`UPDATE arrests SET fine_done = 1`);
      sql.exec(`UPDATE tips SET fine_done = 1`);
      sql.exec(`INSERT INTO _schema_migrations (id) VALUES (10)`);
    }

    if (version < 11) {
      // Steal and Pack up (crime on; see steal and packUp), flat tips, and /setfishingthread. Times are epoch seconds.
      //   catches.reply_message_id / reply_thread_id: the /fish reply, so a steal or a pack can edit it.
      //   catches.dock_until: the fish is on the dock (stealable) until then (the end of the fishing day it was caught on; v12); NULL
      //     when it was never docked (before this migration, or crime off). packed: 1 once it's packed up.
      //   catches.stolen: 1 once a thief took it. NOT poached: a stolen fish still counts for its catcher in the museum's
      //     records, while the Stash holds poached = 1 OR stolen = 1. stolen_by / stolen_day: the
      //     thief and the fishing day number, for the one-steal-a-day limit.
      //   anglers.packed_day: the fishing day number the angler packed up on: no more casts that day.
      //   settings.fishing_thread: /setfishingthread's thread; last_fish_thread: the thread of the latest /fish. Both NULL =
      //     the main chat.
      //   tip_payouts: when a tipster was last paid for a correct tip on a target (WARDEN.TIP.REPAY_DAYS apart). Tips that were
      //     'hit' before this migration just stay as they were: there is no bounty any more.
      //   There are no patrols any more: any patrol timer is deleted. Fines are wallet-only and FineBase is { flat }, so an
      //   arrest's old-format fine_base can't be charged again: its retry is dropped.
      const sql = this.ctx.storage.sql;
      sql.exec(`ALTER TABLE catches ADD COLUMN reply_message_id INTEGER`);
      sql.exec(`ALTER TABLE catches ADD COLUMN reply_thread_id INTEGER`);
      sql.exec(`ALTER TABLE catches ADD COLUMN dock_until INTEGER`);
      sql.exec(`ALTER TABLE catches ADD COLUMN packed INTEGER NOT NULL DEFAULT 0`);
      sql.exec(`ALTER TABLE catches ADD COLUMN stolen INTEGER NOT NULL DEFAULT 0`);
      sql.exec(`ALTER TABLE catches ADD COLUMN stolen_by INTEGER`);
      sql.exec(`ALTER TABLE catches ADD COLUMN stolen_day INTEGER`);
      sql.exec(`CREATE INDEX idx_catches_stolen_by ON catches(stolen_by, stolen_day)`);
      sql.exec(`ALTER TABLE anglers ADD COLUMN packed_day INTEGER`);
      sql.exec(`ALTER TABLE settings ADD COLUMN fishing_thread INTEGER`);
      sql.exec(`ALTER TABLE settings ADD COLUMN last_fish_thread INTEGER`);
      sql.exec(`
        CREATE TABLE tip_payouts (
          tipster_id INTEGER NOT NULL,
          target_id INTEGER NOT NULL,
          paid_at INTEGER NOT NULL,
          PRIMARY KEY (tipster_id, target_id)
        )
      `);
      sql.exec(`DELETE FROM warden_timers WHERE kind IN ('patrol', 'arrest_fine')`);
      sql.exec(`UPDATE arrests SET fine_done = 1`);
      sql.exec(`INSERT INTO _schema_migrations (id) VALUES (11)`);
    }

    if (version < 12) {
      // A fish stays on the dock until its angler packs up or its fishing day ends (catches.dock_until is the next sunrise), so
      // there is no auto-pack any more: any auto_pack timer is deleted.
      this.ctx.storage.sql.exec(`DELETE FROM warden_timers WHERE kind = 'auto_pack'`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (12)`);
    }

    if (version < 13) {
      // Crimes against a player (see OFFENSES' against): a bust gives a stolen fish back to its angler, who is told on the page
      // ("recovered"). notices.detail: the fish that notice names ("32.1 lb pike"), NULL for the others.
      this.ctx.storage.sql.exec(`ALTER TABLE notices ADD COLUMN detail TEXT`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (13)`);
    }

    if (version < 14) {
      // The museum's crime blotter and 🦹 Public Enemy (see crimeBlotter and publicEnemyOf).
      //   crime_months: one row per person and Eastern month ("2026-11") they offended in, written by commitOffense in the same
      //     step as the offense. crimes = poaches + steals (every offense, the free first included); heat_peak = the highest heat an
      //     offense of theirs left them with that month (0 for a free first offense); last_at = when the latest one happened (the
      //     tie-break: whoever reached the count first). Forward-only: nothing is backfilled.
      //   catches.stolen_at: when a thief took it (epoch seconds), for the blotter's monthly count.
      const sql = this.ctx.storage.sql;
      sql.exec(`
        CREATE TABLE crime_months (
          month TEXT NOT NULL,
          user_id INTEGER NOT NULL,
          crimes INTEGER NOT NULL DEFAULT 0,
          poaches INTEGER NOT NULL DEFAULT 0,
          steals INTEGER NOT NULL DEFAULT 0,
          heat_peak REAL NOT NULL DEFAULT 0,
          last_at INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (month, user_id)
        )
      `);
      sql.exec(`ALTER TABLE catches ADD COLUMN stolen_at INTEGER`);
      sql.exec(`INSERT INTO _schema_migrations (id) VALUES (14)`);
    }

    if (version < 15) {
      // Rat poison. catches.laced: a Stash fish with poison on it (see lace; only ever fed, see takeFish). warden.feed_banned_until:
      // epoch seconds, no feeding pets until then (a poisoning bust's penalty, see bust). crime_months.poisons: forward-only, for the
      // blotter's "pets poisoned".
      const sql = this.ctx.storage.sql;
      sql.exec(`ALTER TABLE catches ADD COLUMN laced INTEGER NOT NULL DEFAULT 0`);
      sql.exec(`ALTER TABLE warden ADD COLUMN feed_banned_until INTEGER`);
      sql.exec(`ALTER TABLE crime_months ADD COLUMN poisons INTEGER NOT NULL DEFAULT 0`);
      sql.exec(`INSERT INTO _schema_migrations (id) VALUES (15)`);
    }
  }

  // An angler's casts on one fishing day (starting at sunrise, not midnight) are an outing: as many legal casts as their
  // license allows (see castLegality), up to MAX_CASTS_PER_DAY, and none once they've packed up (see packUp). The outing's rest (days since the last outing, less the
  // debt from a big one; see outingRest), today's tide, and how many outings the chat has already started today set the
  // first cast's quality (see fishing-math.ts); a first-ever cast counts as FIRST_CAST_WAIT_DAYS. Later casts reuse that
  // rest, skip the lake, and don't count in it. No await anywhere in here, so two /fish sent at once can't both get
  // through, or both see the same lake count.
  // gear: what the angler's store gear does to this cast (see gear.ts); none when the store is off. license: the
  // license's legal casts a day (licenseCasts), 1 while the store is off. crime: crimeOn(flags). With it off,
  // past the license is ALREADY_FISHED; with it on, a cast past the license is poached (unless suspended): it commits
  // the offense (see commitOffense) and its fish goes in the Stash. A suspended angler gets 1 legal cast and no poaching.
  // Once the cast is used up and counted, a washed-up bottle someone else threw may take the place of the fish or
  // junk (see claimBottle), still with no await, so two casts at once can't both reel in the same one.
  // threadId: the thread of this /fish (null: the main chat), kept so fresh warden posts have somewhere to go (see wardenThread).
  // With crime on, a fish goes on the dock until the angler packs up or the fishing day ends (the next sunrise).
  async cast(input: CastInput): Promise<FishingCastResult> {
    const result = this.castNow(input);
    if (result.ok && (result.poached || (input.crime && result.kind === "fish"))) {
      await this.scheduleAlarm(); // last, after everything the cast decided is written
    }
    return result;
  }

  private castNow(input: CastInput): FishingCastResult {
    // The alarm has no update to read the chat from.
    this.ctx.storage.sql.exec(
      `UPDATE settings SET chat_id = ?, last_fish_thread = ? WHERE id = 1`,
      input.chatId,
      input.threadId ?? null
    );
    const { date: today, dayNumber } = this.today();
    // Without the secret, tides just stay normal rather than becoming predictable from the source code.
    const tide = this.env.TIDE_SECRET ? tideFor(this.env.TIDE_SECRET, input.chatId, dayNumber) : "normal";
    const highTide = tide === "high" || tide === "king";

    const angler = this.anglerRow(input.userId);
    const { castsMine, daysSince, restDays } = outingOf(angler, today);
    const castNumber = castsMine + 1;
    const warden = this.wardenRow(input.userId);
    const suspended = (warden?.suspended_until_day ?? 0) > dayNumber;
    const lastBust = warden?.last_bust_day ?? null;
    const cleanDays = lastBust === null ? null : Math.max(0, dayNumber - Math.max(lastBust, warden?.last_offense_day ?? lastBust));
    const legality = castLegality(castNumber, input.license, input.crime, suspended);
    if (angler?.packed_day === dayNumber) {
      return { ok: false, type: "ALREADY_FISHED", reason: "packed" };
    }
    if (legality === "refused") {
      return { ok: false, type: "ALREADY_FISHED", reason: "done" };
    }
    // A later cast is cast at its outing's rest (NULL only for an outing started before outings were stored: count it
    // as cast too recently).
    const later = castNumber > 1;
    const daysWaited = later ? 0 : (daysSince ?? FISHING_CONFIG.FIRST_CAST_WAIT_DAYS);
    const rest = later ? (angler?.outing_rest ?? 0) : (restDays ?? FISHING_CONFIG.FIRST_CAST_WAIT_DAYS);
    const castsToday = this.castsOn(today);

    // MAX keeps a later cast's date as it was (see outingOf for why it can be ahead of today).
    this.ctx.storage.sql.exec(
      `INSERT INTO anglers (user_id, username, first_name, last_cast_date, last_outing_casts, outing_rest) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET username = excluded.username, first_name = excluded.first_name,
         last_cast_date = MAX(last_cast_date, excluded.last_cast_date), last_outing_casts = excluded.last_outing_casts,
         outing_rest = excluded.outing_rest`,
      input.userId,
      input.username ?? null,
      input.firstName,
      today,
      castNumber,
      rest
    );
    if (!later) {
      this.ctx.storage.sql.exec(
        `INSERT INTO lake_days (date, casts) VALUES (?, 1) ON CONFLICT(date) DO UPDATE SET casts = casts + 1`,
        today
      );
    }

    const lake = lakeTier(castsToday);
    const now = nowSec();
    const poached = legality === "poached";
    if (poached) {
      // priorToday: this angler's poached casts earlier today (every cast past the license is one).
      const priorToday = poachedCastsBefore(castNumber, input.license);
      this.commitOffense(input.userId, input.firstName, "poaching", { priorToday, lake }, now, dayNumber);
    }
    const nudge = !later && input.crime && this.nudge(input.userId, input.firstName, dayNumber);
    const report = { highTide, lake, date: today, dayNumber, castsToday, tide, daysWaited, castNumber, poached, nudge, cleanDays };
    const bottle = this.claimBottle(input.userId, input.firstName);
    if (bottle !== null) {
      return { ok: true, kind: "bottle", text: bottle.text, distance: bottle.distance, hint: null, ...report };
    }

    const factors = castFactors({
      daysWaited: rest,
      tide,
      castsToday,
      castNumber,
      poached,
      ...(input.gear && { gear: input.gear }),
    });
    // The factors, not just the quality: an outing's later legal casts carry their junk floor (LEGAL_JUNK).
    const trash = rollTrash(factors, input.gear?.junk);
    if (trash) {
      this.ctx.storage.sql.exec(
        `INSERT INTO junk (user_id, item, emoji, caught_at) VALUES (?, ?, ?, ?)`,
        input.userId,
        trash.item,
        trash.emoji,
        now
      );
      return { ok: true, kind: "trash", ...trash, hint: hintFor(factors), ...report };
    }

    const weight = rollCatch(factors.quality, input.gear?.rolls);
    const { species, emoji } = speciesForWeight(weight, Math.random, input.gear?.rareWeight ?? 1, isFlounderDay(dayNumber));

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

    // lake_casts is NULL on an outing's later casts, which don't feel the lake, so the museum's backfill (awardSummary)
    // counts the lake trophies from first casts only, like a live cast does. A poached fish goes in the Stash.
    // With crime on the fish sits on the dock (stealable) until dockUntil: the end of this fishing day, unless the angler packs up
    // first (see packUp). A poached fish docks exactly like a legal one.
    const dockUntil = input.crime ? nextFishingDayStartNow(storedOrDefaultLocation(this.storedLocation(), this.env)) : null;
    const catchId = this.ctx.storage.sql
      .exec<{ id: number }>(
        `INSERT INTO catches (user_id, owner_id, species, emoji, weight, quality, tide, days_waited, lake_casts, poached, dock_until)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING id`,
        input.userId,
        input.userId,
        species,
        emoji,
        weight,
        factors.quality,
        tide,
        daysWaited,
        later ? null : castsToday,
        poached ? 1 : 0,
        dockUntil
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

  // How many outings the whole chat has started on this fishing date (the lake's casts).
  private castsOn(date: string): number {
    return this.ctx.storage.sql.exec<{ casts: number }>(`SELECT casts FROM lake_days WHERE date = ?`, date).toArray()[0]?.casts ?? 0;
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

  // Takes one of the angler's held fish of the filter's kind out of their bucket or Stash (marks it eaten or sold, with
  // usedFor saying what for, e.g. "pet:3"), or null if there's none. "oldest" is the earliest caught_at (then the lowest id).
  // Single-statement reads and writes with no await, so two taps at once each get a different fish.
  async takeFish(userId: number, pick: FishPick, usedFor: string, use: FishUse, filter: FishFilter): Promise<HeldFish | null> {
    // A laced fish is only ever fed: any other use skips it.
    const kind = `${fishKind(filter)}${use === "eaten" ? "" : " AND laced = 0"}`;
    const held = this.ctx.storage.sql
      .exec<{ count: number }>(`SELECT COUNT(*) as count FROM catches WHERE owner_id = ? AND status = 'held' AND ${kind}`, userId)
      .one().count;
    if (held === 0) {
      return null;
    }
    const offset = pick === "random" ? Math.floor(Math.random() * held) : 0;
    const fish = this.ctx.storage.sql
      .exec<{ id: number; species: string; emoji: string; weight: number; caughtAt: number; laced: number }>(
        `SELECT id, species, emoji, weight, CAST(strftime('%s', caught_at) AS INTEGER) AS caughtAt, laced FROM catches WHERE owner_id = ? AND status = 'held' AND ${kind}
         ORDER BY caught_at ASC, id ASC LIMIT 1 OFFSET ?`,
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
    return { id: fish.id, species: fish.species, emoji: fish.emoji, weight: fish.weight, caughtAt: fish.caughtAt, laced: fish.laced === 1 };
  }

  // One specific fish (the one a /fish reply's Sell button is for), if it's still in this angler's bucket (or Stash) and
  // is the filter's kind. A held fish of the other kind is POACHED (asked for legal) or LEGAL (asked for poached).
  // fence: the take is for the fence, which refuses a fish taken by a crime against a player while its holder is watched (HELD),
  // decided here in the same step as the take, so a tap at the wrong moment can't slip one through.
  async takeFishById(userId: number, id: number, usedFor: string, use: FishUse, filter: FishFilter, fence = false): Promise<TakeFishByIdResult> {
    const fish = this.ctx.storage.sql
      .exec<{ id: number; species: string; emoji: string; weight: number; owner_id: number; status: string; stash: number; stolen: number; caughtAt: number; laced: number }>(
        `SELECT id, species, emoji, weight, CAST(strftime('%s', caught_at) AS INTEGER) AS caughtAt, owner_id, status, ${STASH_SQL} AS stash, stolen, laced FROM catches WHERE id = ?`,
        id
      )
      .toArray()[0];
    if (!fish || fish.owner_id !== userId) {
      return { ok: false, reason: "NOT_YOURS" };
    }
    if (fish.status !== "held") {
      return { ok: false, reason: "GONE" };
    }
    if (fish.laced === 1 && use !== "eaten") {
      return { ok: false, reason: "LACED" };
    }
    if (fish.stash !== (filter === "poached" ? 1 : 0)) {
      return { ok: false, reason: filter === "legal" ? "POACHED" : "LEGAL" };
    }
    if (fence && this.fishIsHeld(userId, fish.stolen === 1, nowSec())) {
      return { ok: false, reason: "HELD" };
    }
    this.ctx.storage.sql.exec(
      `UPDATE catches SET status = ?, used_at = datetime('now'), used_for = ? WHERE id = ?`,
      use,
      usedFor,
      id
    );
    return { ok: true, fish: { id: fish.id, species: fish.species, emoji: fish.emoji, weight: fish.weight, caughtAt: fish.caughtAt, laced: fish.laced === 1 }, stolen: fish.stolen === 1 };
  }

  // Whether the fence holds a fish of this holder's right now (fenceHolds): taken by a crime against a player, and the holder watched.
  private fishIsHeld(holderId: number, stolen: boolean, now: number): boolean {
    const row = this.wardenRow(holderId);
    return fenceHolds(stolen, row !== undefined && isWatched(row, now));
  }

  // Puts a fish taken by takeFish / takeFishById back, when whatever it was for didn't happen (e.g. the pet
  // was on cooldown, the store's write failed, or the museum turned the donation down). Never a seized fish: the
  // warden keeps those.
  async returnFish(id: number): Promise<void> {
    this.ctx.storage.sql.exec(
      `UPDATE catches SET status = 'held', used_at = NULL, used_for = NULL WHERE id = ? AND status IN ('eaten', 'sold', 'donated', 'composted')`,
      id
    );
  }

  // Everything of the filter's kind in this angler's bucket (legal) or Stash (poached), heaviest first, for the store's
  // private Wallet pop-up and the store page.
  async bucket(userId: number, filter: FishFilter): Promise<BucketFish[]> {
    const now = nowSec();
    const warden = this.wardenRow(userId);
    const watched = warden !== undefined && isWatched(warden, now);
    return this.ctx.storage.sql
      .exec<{ id: number; species: string; emoji: string; weight: number; caught_at: number; days_held: number; stolen: number; laced: number }>(
        `SELECT id, species, emoji, weight, CAST(strftime('%s', caught_at) AS INTEGER) AS caught_at, julianday('now') - julianday(caught_at) AS days_held, stolen, laced
         FROM catches WHERE owner_id = ? AND status = 'held' AND ${fishKind(filter)}
         ORDER BY weight DESC, id ASC`,
        userId
      )
      .toArray()
      .map((row) => ({
        id: row.id,
        species: row.species,
        emoji: row.emoji,
        weight: row.weight,
        caughtAt: row.caught_at,
        daysHeld: row.days_held,
        held: fenceHolds(row.stolen === 1, watched),
        laced: row.laced === 1,
      }));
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
  // record first, so the wall leads with whatever was just broken. Every catch counts, however it was caught (records are
  // records): poached and stolen fish too, stolen ones for their catcher.
  async speciesRecords(): Promise<SpeciesRecord[]> {
    return this.ctx.storage.sql
      .exec<{ species: string; emoji: string; weight: number; user_id: number; first_name: string; caught: number; caught_at: number }>(
        `SELECT c.species, c.emoji, c.weight, c.user_id, a.first_name,
           (SELECT COUNT(*) FROM catches n WHERE n.species = c.species) AS caught,
           CAST(strftime('%s', c.caught_at) AS INTEGER) AS caught_at
         FROM catches c JOIN anglers a ON a.user_id = c.user_id
         WHERE c.id = (
           SELECT c2.id FROM catches c2 WHERE c2.species = c.species ORDER BY c2.weight DESC, c2.id ASC LIMIT 1
         )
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

  // Every species ever caught in this chat, poached or legal, with how many catches of each (a stolen fish was still
  // caught once, so it counts catches, not holders). The museum's field guide only: "seen in this lake". Unlike
  // speciesRecords it takes poached fish, and it has no record holder to leak.
  async speciesSeen(): Promise<{ species: string; caught: number }[]> {
    return this.ctx.storage.sql
      .exec<{ species: string; caught: number }>(`SELECT species, COUNT(*) AS caught FROM catches GROUP BY species`)
      .toArray();
  }

  // The ids of everyone who cast this fishing day (it turns over at sunrise here): their last cast is today's. Public in
  // the chat already; the tip line sorts its names by it.
  async anglersFishedToday(): Promise<number[]> {
    return this.ctx.storage.sql
      .exec<{ user_id: number }>(`SELECT user_id FROM anglers WHERE last_cast_date = ?`, this.today().date)
      .toArray()
      .map((row) => row.user_id);
  }

  // The museum's backfill from this chat's history (see BACKFILL_SETS in awards.ts): the "fishing:1" counters from
  // every catch, and the "bottles:1" counters from bottles found. Keys and meanings must match what statUpdates does
  // for a live cast. Catches from before Fishing v2 have no tide, wait, or lake count, so those counters skip them.
  // Every catch, poached or stolen too (a poached cast reports the normal cast event as well as a poach event), the Record
  // Breaker replay included.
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
    for (const row of sql
      .exec<{ user_id: number; species: string }>(`SELECT DISTINCT user_id, species FROM catches`)
      .toArray()) {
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
  // first of a species, or the first fish of at least minLb. Missing from the result if nobody has yet. Every catch counts, poached ones too.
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

  // The biggest catch caught at or after from and before to (SQLite datetimes, UTC), for a monthly champion. Poached too.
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

  // The month's 🦹 Public Enemy, for the museum's lazy monthly awards (see MONTHLY_AWARDS): whoever committed the most crimes
  // (poaches + steals) in the Eastern month ("2026-10"); a tie goes to the higher peak heat, then to whoever got there first
  // (the earlier last crime), then the lower id. null if nobody offended. Read-only.
  async publicEnemyOf(month: string): Promise<{ userId: number; firstName: string; crimes: number } | null> {
    const row = this.ctx.storage.sql
      .exec<{ user_id: number; first_name: string | null; crimes: number }>(
        `SELECT cm.user_id, w.first_name, cm.crimes FROM crime_months cm LEFT JOIN warden w ON w.user_id = cm.user_id
         WHERE cm.month = ? ORDER BY cm.crimes DESC, cm.heat_peak DESC, cm.last_at ASC, cm.user_id ASC LIMIT 1`,
        month
      )
      .toArray()[0];
    return row ? { userId: row.user_id, firstName: row.first_name ?? "", crimes: row.crimes } : null;
  }

  // The museum's 🚨 Crime blotter, anonymous and chat-wide, for one Eastern month and for all time. Read-only. Fish poached:
  // poached catches; stolen: fish a thief took (even if a bust later gave it back); arrests: arrests opened, a void one (it never
  // reached its person) not counted; getaways: successful runs; tips: tips called in. Fines (beans) come from the Store DO.
  // hottestTier: the name of the hottest tier anyone reached this month (null if nobody got past clean). publicEnemy: last
  // month's, as a breakdown with no name: fish they poached, fish they stole, arrests opened.
  async crimeBlotter(month: string): Promise<CrimeBlotter> {
    const sql = this.ctx.storage.sql;
    const count = (query: string, ...args: (string | number)[]) => sql.exec<{ n: number }>(query, ...args).one().n;
    const range = (month: string) => {
      const { from, to } = easternMonthRange(month);
      return { from, to, fromSec: from.getTime() / 1000, toSec: to.getTime() / 1000 };
    };
    const totals = (bounds: ReturnType<typeof range> | null): CrimeTotals => {
      const [catchWhere, secWhere, args] = bounds
        ? [`AND caught_at >= ? AND caught_at < ?`, `AND %c >= ? AND %c < ?`, [toSqliteDatetime(bounds.from), toSqliteDatetime(bounds.to)]]
        : ["", "", []];
      const sec = (column: string) => secWhere.replaceAll("%c", column);
      const secArgs = bounds ? [bounds.fromSec, bounds.toSec] : [];
      return {
        poached: count(`SELECT COUNT(*) AS n FROM catches WHERE poached = 1 ${catchWhere}`, ...args),
        stolen: count(`SELECT COUNT(*) AS n FROM catches WHERE stolen_by IS NOT NULL ${sec("stolen_at")}`, ...secArgs),
        arrests: count(`SELECT COUNT(*) AS n FROM arrests WHERE status != 'void' ${sec("created_at")}`, ...secArgs),
        getaways: count(`SELECT COUNT(*) AS n FROM arrests WHERE status = 'ran' ${sec("settled_at")}`, ...secArgs),
        tips: count(`SELECT COUNT(*) AS n FROM tips WHERE 1 = 1 ${sec("created_at")}`, ...secArgs),
        poisoned: bounds
          ? count(`SELECT COALESCE(SUM(poisons), 0) AS n FROM crime_months WHERE month = ?`, month)
          : count(`SELECT COALESCE(SUM(poisons), 0) AS n FROM crime_months`),
      };
    };
    const peak = sql
      .exec<{ peak: number | null }>(`SELECT MAX(heat_peak) AS peak FROM crime_months WHERE month = ?`, month)
      .one().peak;
    const tier = heatTier(peak ?? 0);
    const last = previousMonthOf(month);
    const enemy = this.publicEnemyOfRow(last);
    let publicEnemy: CrimeBlotter["publicEnemy"] = null;
    if (enemy) {
      const { from, to, fromSec, toSec } = range(last);
      publicEnemy = {
        month: last,
        crimes: enemy.crimes,
        poached: count(
          `SELECT COUNT(*) AS n FROM catches WHERE poached = 1 AND user_id = ? AND caught_at >= ? AND caught_at < ?`,
          enemy.user_id,
          toSqliteDatetime(from),
          toSqliteDatetime(to)
        ),
        stolen: enemy.steals,
        arrests: count(
          `SELECT COUNT(*) AS n FROM arrests WHERE status != 'void' AND user_id = ? AND created_at >= ? AND created_at < ?`,
          enemy.user_id,
          fromSec,
          toSec
        ),
      };
    }
    return {
      month: totals(range(month)),
      allTime: totals(null),
      hottestTier: tier === "clean" ? null : HEAT_TIER_NAMES[tier],
      publicEnemy,
    };
  }

  // publicEnemyOf's row with the person's steals, for the blotter's breakdown.
  private publicEnemyOfRow(month: string): { user_id: number; crimes: number; steals: number } | null {
    return (
      this.ctx.storage.sql
        .exec<{ user_id: number; crimes: number; steals: number }>(
          `SELECT user_id, crimes, steals FROM crime_months WHERE month = ?
           ORDER BY crimes DESC, heat_peak DESC, last_at ASC, user_id ASC LIMIT 1`,
          month
        )
        .toArray()[0] ?? null
    );
  }

  // The museum's 🗄️ Evidence room: fish the warden seized in a bust (see bust), newest first, with the name of who they
  // were seized from as it was on the arrest.
  async evidenceRoom(limit: number): Promise<EvidenceEntry[]> {
    return this.ctx.storage.sql
      .exec<{ species: string; emoji: string; weight: number; from_name: string; seized_at: number }>(
        `SELECT c.species, c.emoji, c.weight, COALESCE(ar.first_name, a.first_name, '') AS from_name,
           CAST(strftime('%s', c.used_at) AS INTEGER) AS seized_at
         FROM catches c
         LEFT JOIN arrests ar ON c.used_for = 'warden:' || ar.id
         LEFT JOIN anglers a ON a.user_id = c.owner_id
         WHERE c.status = 'seized' AND c.used_for LIKE 'warden:%'
         ORDER BY c.used_at DESC, c.id DESC
         LIMIT ?`,
        Math.max(0, Math.floor(limit))
      )
      .toArray()
      .filter((row) => row.from_name !== "")
      .map((row) => ({ species: row.species, emoji: row.emoji, weight: row.weight, fromName: row.from_name, seizedAt: row.seized_at }));
  }

  // For the store page's tide chart and license row: whole fishing days since this angler's last cast (0 = cast today,
  // null = never cast), the rest their next outing would get as of now, their own casts today, and how many casts the
  // whole chat has made today. Read-only, one synchronous look at all of it.
  async anglerStatus(userId: number): Promise<AnglerStatus> {
    const { date, dayNumber } = this.today();
    const { castsMine, restDays } = outingOf(this.anglerRow(userId), date);
    const castsToday = this.castsOn(date);
    return {
      restDays,
      castsMine,
      castsToday,
      dayNumber,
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

  // ---- The game warden (see warden-math.ts: OFFENSES and WARDEN_TRIGGERS drive all of it) ----
  // Every decision (an offense, a roll, an arrest, a settlement, a timer) is made and written synchronously; the only
  // await is scheduleAlarm, last. The Worker side (posting, fines, the museum) is in warden.ts.

  // One trigger for one person: a chat message or reaction (from the hook in warden.ts), a fence visit, a tip. Ignored
  // unless they're watched (hot or on the run) with no open arrest. A chat trigger counts toward hot_messages, then needs
  // mayRoll (the grace after an offense, the burst after a roll), and spends a mustache message instead of rolling if
  // there's one left. A hit opens an arrest that defaults to Pay after ARREST_WINDOW_SECONDS.
  async wardenHears(
    input: {
      chatId: number;
      userId: number;
      firstName: string;
      trigger: WardenTriggerKey;
      replyTo: { messageId: number; threadId: number | null } | null;
    },
    random: () => number = Math.random
  ): Promise<WardenHearing> {
    const hearing = this.hear(input, nowSec(), random);
    if (hearing.kind === "arrest") {
      await this.scheduleAlarm();
    }
    return hearing;
  }

  private hear(
    input: { chatId: number; userId: number; firstName: string; trigger: WardenTriggerKey; replyTo: ArrestNotice["replyTo"] },
    now: number,
    random: () => number
  ): WardenHearing {
    const sql = this.ctx.storage.sql;
    const row = this.wardenRow(input.userId);
    const heat = row ? decayHeat(row.heat, now - row.heat_at) : 0;
    const watched = row !== undefined && isWatched(row, now);
    if (!row || row.pending_arrest_id !== null || !watched) {
      this.wardenLog(input, `ignored (${row && row.pending_arrest_id !== null ? "pending arrest" : "not watched"})`, heat, null, watched);
      return { kind: "ignored" };
    }
    if (WARDEN_TRIGGERS[input.trigger].chat) {
      sql.exec(`UPDATE warden SET hot_messages = hot_messages + 1 WHERE user_id = ?`, input.userId);
      if (!mayRoll({ trigger: input.trigger, now, graceUntil: row.grace_until, lastRollAt: row.last_roll_at })) {
        const grace = row.grace_until !== null && now < row.grace_until;
        this.wardenLog(input, `ignored (${grace ? "grace" : "burst"})`, heat, null, watched);
        return { kind: "ignored" };
      }
      // The burst clock starts on a mustache message too, so one mustache message covers one quick run of messages.
      sql.exec(
        `UPDATE warden SET last_roll_at = ?, mustache_left = MAX(0, mustache_left - 1) WHERE user_id = ?`,
        now,
        input.userId
      );
      if (row.mustache_left > 0) {
        this.wardenLog(input, "ignored (mustache)", heat, null, watched);
        return { kind: "ignored" };
      }
    }
    if (input.trigger === "fence") {
      sql.exec(`UPDATE warden SET fenced_hot = 1 WHERE user_id = ?`, input.userId);
    }
    const notice = this.roll({ ...row, first_name: input.firstName }, input.trigger, input.replyTo, now, random);
    this.wardenLog(input, notice ? "arrest" : "rolled", heat, this.lastChance, watched);
    return notice ? { kind: "arrest", notice } : { kind: "rolled" };
  }

  // The chance the latest roll used, kept only so wardenLog can print it.
  private lastChance = 0;

  // The one debug line per hearing, on when env.WARDEN_DEBUG is "1" (dev only; read it with `wrangler tail --env dev`).
  private wardenLog(
    input: { chatId: number; userId: number; trigger: WardenTriggerKey },
    outcome: string,
    heat: number,
    chance: number | null,
    watched: boolean
  ): void {
    if (this.env.WARDEN_DEBUG !== "1") {
      return;
    }
    console.log(
      `warden chat=${input.chatId} user=${input.userId} trigger=${input.trigger} ${outcome} heat=${heat.toFixed(2)} ` +
        `chance=${chance === null ? "-" : `${(chance * 100).toFixed(1)}%`} watched=${watched}`
    );
  }

  // One roll of a trigger at this person's heat now. A hit opens the arrest (see openArrest) and returns it.
  private roll(
    row: WardenRow,
    trigger: WardenTriggerKey,
    replyTo: ArrestNotice["replyTo"],
    now: number,
    random: () => number
  ): ArrestNotice | null {
    const onTheRun = (row.on_the_run_until ?? 0) > now;
    const correctTips = this.correctTipsters(row.user_id, now);
    const chance = rollChance(decayHeat(row.heat, now - row.heat_at), rollMultiplier(trigger, { correctTips, onTheRun }));
    this.lastChance = chance;
    if (random() >= chance) {
      return null;
    }
    return this.openArrest(row, onTheRun ? "on_the_run" : trigger, !onTheRun, WARDEN_TRIGGERS[trigger].post === "reply" ? replyTo : null, now);
  }

  // Opens an arrest on this person (they're watched, with no arrest open) that defaults to Pay after ARREST_WINDOW_SECONDS:
  // a roll that hit, or a tip's automatic catch. replyTo: the message to reply to, null for a fresh post.
  // offense: what they're arrested for, their latest unless the caller knows better (a victim's tip is for the crime against them).
  private openArrest(
    row: WardenRow,
    lineKey: ArrestLineKey,
    canRun: boolean,
    replyTo: ArrestNotice["replyTo"],
    now: number,
    offense: OffenseId = row.last_offense ?? DEFAULT_OFFENSE
  ): ArrestNotice {
    const sql = this.ctx.storage.sql;
    const arrestId = sql
      .exec<{ id: number }>(
        `INSERT INTO arrests (user_id, first_name, offense, line_key, created_at, hot_since, can_run) VALUES (?, ?, ?, ?, ?, ?, ?)
         RETURNING id`,
        row.user_id,
        row.first_name,
        offense,
        lineKey,
        now,
        row.hot_since,
        canRun ? 1 : 0
      )
      .one().id;
    sql.exec(`UPDATE warden SET pending_arrest_id = ?, first_name = ? WHERE user_id = ?`, arrestId, row.first_name, row.user_id);
    this.setTimer("arrest_default", row.user_id, arrestId, now + WARDEN.ARREST_WINDOW_SECONDS);
    return {
      arrestId,
      userId: row.user_id,
      firstName: row.first_name,
      offense,
      lineKey,
      canRun,
      replyTo,
      minutesSinceHot: row.hot_since === null ? null : Math.max(0, (now - row.hot_since) / 60),
    };
  }

  // The arrest post's message, once it's up, so the settlement can edit it.
  async recordArrestMessage(arrestId: number, messageId: number, threadId: number | null): Promise<void> {
    this.ctx.storage.sql.exec(`UPDATE arrests SET message_id = ?, thread_id = ? WHERE id = ?`, messageId, threadId, arrestId);
  }

  // The arrested person's tap (pay or run), or the alarm's default. Pay, default and a failed run take the offense's
  // penalty (see bust). A good run (RUN_ODDS) puts them on the run with their heat as it was. Run without the right to
  // run (caught while on the run) is Pay. Only the arrested person can settle their arrest, and only once.
  async resolveArrest(
    input: { arrestId: number; userId: number; choice: "pay" | "run" | "default" },
    random: () => number = Math.random
  ): Promise<ResolveArrestResult> {
    const result = this.settle(input.arrestId, input.userId, input.choice, nowSec(), random);
    if (result.ok) {
      await this.scheduleAlarm();
    }
    return result;
  }

  private settle(arrestId: number, userId: number, choice: "pay" | "run" | "default", now: number, random: () => number): ResolveArrestResult {
    const sql = this.ctx.storage.sql;
    const arrest = sql
      .exec<ArrestRow>(
        `SELECT id, user_id, first_name, offense, line_key, can_run, message_id, thread_id, status FROM arrests WHERE id = ?`,
        arrestId
      )
      .toArray()[0];
    if (!arrest || arrest.user_id !== userId) {
      return { ok: false, reason: "NOT_YOURS" };
    }
    if (arrest.status !== "pending") {
      return { ok: false, reason: "SETTLED" };
    }
    const base = {
      arrestId,
      userId,
      firstName: arrest.first_name,
      offense: arrest.offense,
      lineKey: arrest.line_key,
      messageId: arrest.message_id,
      threadId: arrest.thread_id,
    };

    const running = choice === "run" && arrest.can_run === 1;
    if (running && random() < WARDEN.RUN_ODDS) {
      const until = Math.ceil(onTheRunUntil(now, AWAKE)); // whole seconds, like its timer (see setTimer)
      sql.exec(`UPDATE arrests SET status = 'ran', settled_at = ?, fine_done = 1 WHERE id = ?`, now, arrestId);
      sql.exec(`UPDATE warden SET pending_arrest_id = NULL, on_the_run_until = ? WHERE user_id = ?`, until, userId);
      this.deleteTimer("arrest_default", userId, arrestId);
      this.setTimer("run_end", userId, 0, until);
      this.setTimer("patrol", userId, 0, patrolAt(now, AWAKE));
      return {
        ok: true,
        resolution: { ...base, outcome: "ran", seized: [], suspendDays: 0, backOn: null, fine: { flat: 0 }, priors: 0 },
      };
    }

    const outcome = running ? "run_failed" : choice === "default" ? "defaulted" : "paid";
    const { seized, suspendDays, backOn, fine, priors } = this.bust(arrest, now);
    sql.exec(
      `UPDATE arrests SET status = ?, seized = ?, suspend_days = ?, settled_at = ?, fine_base = ? WHERE id = ?`,
      outcome,
      seized.length,
      suspendDays,
      now,
      JSON.stringify({ ...fine, priors }), // the retry (see retryFine) needs p for the impound fee as well
      arrestId
    );
    this.setTimer("arrest_fine", userId, arrestId, now + FINE_RETRY_AFTER);
    return { ok: true, resolution: { ...base, outcome, seized, suspendDays, backOn, fine, priors } };
  }

  // The offense's penalty (OFFENSES[offense].penalty): seize what it says (the whole Stash), suspend by the priors before
  // this bust (suspensionDays: the rest of today plus SUSPEND_DAYS fishing days), and the fine base for collectFine (charged
  // by the Worker; see settleArrest). Then heat to BUST_HEAT, the window and any run over, the person's timers gone, and a
  // prior added.
  private bust(arrest: ArrestRow, now: number): Pick<ArrestResolution, "seized" | "suspendDays" | "backOn" | "fine" | "priors"> {
    const sql = this.ctx.storage.sql;
    const row = this.wardenRow(arrest.user_id)!;
    const { penalty } = OFFENSES[arrest.offense];
    const priors = decayPriors(row.priors, now - row.priors_at);
    // A crime against a player doesn't seize what it took: it goes back to its angler's bucket (packed, so it can't be stolen
    // again), with a private notice, before the rest of the Stash is seized.
    if (AGAINST_PLAYER_RULES.restitution) {
      this.restoreStolenFish(arrest.user_id, now);
    }
    const seized =
      penalty.seize === "poached_fish"
        ? sql
            .exec<{ species: string; emoji: string; weight: number }>(
              `UPDATE catches SET status = 'seized', used_at = datetime('now'), used_for = ?
               WHERE owner_id = ? AND status = 'held' AND ${STASH_SQL} RETURNING species, emoji, weight`,
              `warden:${arrest.id}`,
              arrest.user_id
            )
            .toArray()
            .map((f) => ({ species: f.species, emoji: f.emoji, weight: f.weight }))
            .sort((a, b) => b.weight - a.weight)
        : [];
    const suspendDays = penalty.suspendDays(priors);
    const fine = penalty.fine(priors);
    const p = roundPriors(priors); // the same rounding and cap penalty.fine / suspendDays use, for the impound fee
    const { date, dayNumber } = this.today();
    // The rest of today, plus suspendDays fishing days (suspended_until_day is exclusive). A longer one already running stays.
    sql.exec(
      `UPDATE warden SET heat = ?, heat_at = ?, hot_until = NULL, grace_until = NULL, on_the_run_until = NULL,
         hot_messages = 0, fenced_hot = 0, pending_arrest_id = NULL, priors = ?, priors_at = ?,
         suspended_until_day = MAX(COALESCE(suspended_until_day, 0), ?), last_bust_day = ?
       WHERE user_id = ?`,
      WARDEN.BUST_HEAT,
      now,
      priors + 1,
      now,
      dayNumber + 1 + suspendDays,
      dayNumber,
      arrest.user_id
    );
    sql.exec(
      `DELETE FROM warden_timers WHERE user_id = ? AND kind IN ('hot_end', 'run_end', 'patrol', 'arrest_default')`,
      arrest.user_id
    );
    // The offense's feed ban (poisoning's; 0 days for the rest), from this bust. A longer one already running stays.
    const banDays = penalty.feedBanDays(priors);
    if (banDays > 0) {
      sql.exec(
        `UPDATE warden SET feed_banned_until = MAX(COALESCE(feed_banned_until, 0), ?) WHERE user_id = ?`,
        now + banDays * 86400,
        arrest.user_id
      );
    }
    // A longer suspension already running is the one that counts.
    const until = this.wardenRow(arrest.user_id)?.suspended_until_day ?? dayNumber + 1 + suspendDays;
    return { seized, suspendDays, backOn: addDays(date, until - dayNumber), fine, priors: p };
  }

  // Every fish this thief holds that was taken from someone else (stolen = 1), back to the angler who caught it: owner_id is
  // the catcher, no longer stolen, packed. Each angler hears about it once per fish.
  private restoreStolenFish(thiefId: number, now: number): void {
    const sql = this.ctx.storage.sql;
    const back = sql
      .exec<{ user_id: number; species: string; weight: number }>(
        `UPDATE catches SET owner_id = user_id, stolen = 0, laced = 0, packed = 1
         WHERE owner_id = ? AND status = 'held' AND stolen = 1 AND user_id != ? RETURNING user_id, species, weight`,
        thiefId,
        thiefId
      )
      .toArray();
    for (const fish of back) {
      this.insertNotice(fish.user_id, "recovered", null, now, `${fish.weight.toFixed(1)} lb ${fish.species}`);
    }
  }

  // An offense (OFFENSES[offense]). The first ever, of any kind, is free if the offense is against nature (offenseIsFree):
  // counted (it unlocks the black market), with the intro notice, but no heat and no window; returns true for it. After that: heat (decayed first, then the offense's own), a
  // fresh hot window and grace, and the hot_end timer.
  private commitOffense(userId: number, firstName: string, offense: OffenseId, context: OffenseContext, now: number, dayNumber: number): boolean {
    const sql = this.ctx.storage.sql;
    const row = this.ensureWarden(userId, firstName);
    if (offenseIsFree(offense, row.offenses_committed)) {
      sql.exec(
        `UPDATE warden SET offenses_committed = offenses_committed + 1, last_offense = ?, last_offense_day = ? WHERE user_id = ?`,
        offense,
        dayNumber,
        userId
      );
      this.insertNotice(userId, "intro", null, now);
      this.recordCrime(userId, offense, 0, now);
      return true;
    }
    const heat = decayHeat(row.heat, now - row.heat_at) + OFFENSES[offense].heat(context);
    this.recordCrime(userId, offense, heat, now);
    const until = Math.ceil(hotUntil(now, AWAKE)); // whole seconds, like its timer (see setTimer)
    sql.exec(
      `UPDATE warden SET offenses_committed = offenses_committed + 1, last_offense = ?, last_offense_day = ?, heat = ?,
         heat_at = ?, hot_since = ?, hot_until = ?, grace_until = ?
       WHERE user_id = ?`,
      offense,
      dayNumber,
      heat,
      now,
      now,
      until,
      now + WARDEN.GRACE_SECONDS,
      userId
    );
    this.setTimer("hot_end", userId, 0, until);
    this.setTimer("patrol", userId, 0, patrolAt(now, AWAKE));
    return false;
  }

  // The month's tally for 🦹 Public Enemy and the blotter's hottest tier, in the same synchronous step as the offense.
  private recordCrime(userId: number, offense: OffenseId, heat: number, now: number): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO crime_months (month, user_id, crimes, poaches, steals, poisons, heat_peak, last_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?)
       ON CONFLICT(month, user_id) DO UPDATE SET crimes = crimes + 1, poaches = poaches + excluded.poaches, steals = steals + excluded.steals,
         poisons = poisons + excluded.poisons, heat_peak = MAX(heat_peak, excluded.heat_peak), last_at = excluded.last_at`,
      easternMonth(now),
      userId,
      offense === "poaching" ? 1 : 0,
      offense === "theft" ? 1 : 0,
      offense === "poisoning" ? 1 : 0,
      heat,
      now
    );
  }

  // The cast-again nudge, on an outing's first cast (see shouldNudge). True when this reply should show it.
  private nudge(userId: number, firstName: string, dayNumber: number): boolean {
    const row = this.wardenRow(userId);
    const show = shouldNudge({
      firstCastToday: true,
      offensesCommitted: row?.offenses_committed ?? 0,
      lastNudgeDay: row?.nudged_day ?? null,
      dayNumber,
    });
    if (show) {
      this.ensureWarden(userId, firstName);
      this.ctx.storage.sql.exec(`UPDATE warden SET nudged_day = ? WHERE user_id = ?`, dayNumber, userId);
    }
    return show;
  }

  // One person's standing, for the page. Read-only.
  async wardenView(userId: number): Promise<WardenView> {
    const now = nowSec();
    const { dayNumber } = this.today();
    const row = this.wardenRow(userId);
    // A tipster needn't have a warden row: the tip line is for everyone on the leaderboard.
    const tippedToday = this.tippedToday(userId, dayNumber);
    if (!row) {
      return { unlocked: false, watched: false, heat: 0, suspendedUntilDay: null, mustacheLeft: 0, nudgedToday: false, tippedToday, feedBannedUntil: null };
    }
    return {
      unlocked: row.offenses_committed > 0,
      watched: isWatched(row, now),
      heat: decayHeat(row.heat, now - row.heat_at),
      suspendedUntilDay: (row.suspended_until_day ?? 0) > dayNumber ? row.suspended_until_day : null,
      mustacheLeft: row.mustache_left,
      nudgedToday: row.nudged_day === dayNumber,
      tippedToday,
      feedBannedUntil: (row.feed_banned_until ?? 0) > now ? row.feed_banned_until : null,
    };
  }

  // Who holds 🦹 Most Wanted right now (a live title: see liveTitles in museum-events.ts): the highest heat decayed to now,
  // at least a person of interest, ties to whoever's held their heat longest (then the lower id), so it doesn't flicker.
  // Only the holder leaves the DO, never the heat. Read-only.
  async mostWanted(): Promise<MostWanted | null> {
    const now = nowSec();
    let best: { userId: number; firstName: string; heat: number; heatAt: number } | null = null;
    for (const row of this.ctx.storage.sql
      .exec<{ user_id: number; first_name: string; heat: number; heat_at: number }>(
        `SELECT user_id, first_name, heat, heat_at FROM warden WHERE heat > 0 ORDER BY user_id`
      )
      .toArray()) {
      const heat = decayHeat(row.heat, now - row.heat_at);
      if (heatTier(heat) === "clean") {
        continue;
      }
      if (!best || heat > best.heat || (heat === best.heat && row.heat_at < best.heatAt)) {
        best = { userId: row.user_id, firstName: row.first_name, heat, heatAt: row.heat_at };
      }
    }
    return best ? { userId: best.userId, firstName: best.firstName } : null;
  }

  // ---- The dock: Steal and Pack up (crime on; see WARDEN.STEAL) ----

  // The /fish reply's message, once it's sent, so a pack up can edit it.
  async recordFishReply(catchId: number, messageId: number, threadId: number | null): Promise<void> {
    this.ctx.storage.sql.exec(`UPDATE catches SET reply_message_id = ?, reply_thread_id = ? WHERE id = ?`, messageId, threadId, catchId);
  }

  // Where a fresh warden post goes: /setfishingthread's thread, else the thread of the latest /fish, else null (the main chat).
  async wardenThread(): Promise<number | null> {
    const row = this.ctx.storage.sql
      .exec<{ fishing_thread: number | null; last_fish_thread: number | null }>(
        `SELECT fishing_thread, last_fish_thread FROM settings WHERE id = 1`
      )
      .one();
    return row.fishing_thread ?? row.last_fish_thread;
  }

  // The owner's /pardon: one person's current trouble gone, in one synchronous step. Suspension, feed ban, heat, the hot window
  // and the run, any open arrest (voided like a default on a dead post: nothing taken) and their warden timers. Priors, the
  // offense count, the Black Market unlock, the Stash and the fish stay. voided: the open arrest's post, for the Worker to edit.
  async pardon(userId: number): Promise<{ pardoned: boolean; voided: { messageId: number; threadId: number | null; firstName: string } | null }> {
    const sql = this.ctx.storage.sql;
    const row = this.wardenRow(userId);
    if (!row) {
      return { pardoned: false, voided: null };
    }
    const now = nowSec();
    // The window and run first (pending_arrest_id still set, so nothing below reads them as a lost trail).
    sql.exec(
      `UPDATE warden SET suspended_until_day = NULL, feed_banned_until = NULL, heat = 0, heat_at = ?, hot_since = NULL, hot_until = NULL,
         grace_until = NULL, on_the_run_until = NULL, hot_messages = 0, fenced_hot = 0 WHERE user_id = ?`,
      now,
      userId
    );
    this.deleteTimer("hot_end", userId, 0);
    this.deleteTimer("run_end", userId, 0);
    this.deleteTimer("patrol", userId, 0);
    let voided: { messageId: number; threadId: number | null; firstName: string } | null = null;
    if (row.pending_arrest_id !== null) {
      const arrestId = row.pending_arrest_id;
      const open = sql
        .exec<{ message_id: number | null; thread_id: number | null; first_name: string; status: string }>(
          `SELECT message_id, thread_id, first_name, status FROM arrests WHERE id = ?`,
          arrestId
        )
        .toArray()[0];
      this.deleteTimer("arrest_default", userId, arrestId);
      if (open?.status === "pending") {
        const effects: WardenEffect[] = [];
        this.voidArrest(arrestId, userId, open.message_id, now, effects);
        if (open.message_id !== null) {
          voided = { messageId: open.message_id, threadId: open.thread_id, firstName: open.first_name };
        }
      } else {
        sql.exec(`UPDATE warden SET pending_arrest_id = NULL WHERE user_id = ?`, userId);
      }
    }
    await this.scheduleAlarm(); // last, after everything is written
    return { pardoned: true, voided };
  }

  // The owner's /setfishingthread: null clears it.
  async setFishingThread(threadId: number | null): Promise<void> {
    this.ctx.storage.sql.exec(`UPDATE settings SET fishing_thread = ? WHERE id = 1`, threadId);
  }

  // Rat poison on one of the angler's Stash fish: yours, held, in the Stash (not a legal fish), not already laced, and off the dock
  // (a fish still on the dock can be stolen, so it has to be packed up first). One synchronous step. After this the fish can only be
  // fed (see takeFish). The dose is the Store DO's business (the Worker spends it first, and gives it back on a refusal).
  async lace(userId: number, fishId: number): Promise<{ ok: true } | { ok: false; reason: "NOT_YOURS" | "GONE" | "LEGAL" | "LACED" | "DOCK" }> {
    const sql = this.ctx.storage.sql;
    const fish = sql
      .exec<{ owner_id: number; status: string; stash: number; laced: number }>(
        `SELECT owner_id, status, ${STASH_SQL} AS stash, laced FROM catches WHERE id = ?`,
        fishId
      )
      .toArray()[0];
    if (!fish || fish.owner_id !== userId) {
      return { ok: false, reason: "NOT_YOURS" };
    }
    if (fish.status !== "held") {
      return { ok: false, reason: "GONE" };
    }
    if (fish.stash !== 1) {
      return { ok: false, reason: "LEGAL" };
    }
    if (fish.laced === 1) {
      return { ok: false, reason: "LACED" };
    }
    const dock = this.dockRow(fishId);
    if (dock && onDock(dock, nowSec())) {
      return { ok: false, reason: "DOCK" };
    }
    sql.exec(`UPDATE catches SET laced = 1 WHERE id = ?`, fishId);
    return { ok: true };
  }

  // The poisoning offense, committed when a laced fish is fed to a pet (the Worker calls this after the feed took). Never free
  // (CATEGORY_RULES.chat): heat, the hot window, the unlock, and crime_months.poisons.
  async poison(input: { userId: number; firstName: string }): Promise<void> {
    const { date, dayNumber } = this.today();
    this.commitOffense(input.userId, input.firstName, "poisoning", { priorToday: 0, lake: lakeTier(this.castsOn(date)) }, nowSec(), dayNumber);
    await this.scheduleAlarm();
  }

  // Steal tapped on a /fish reply. Anyone but the angler, at most STEAL.PER_DAY a fishing day, only while the fish is on the
  // dock and still the angler's. The thief becomes its holder (owner_id) and it goes in their Stash: stolen = 1, never
  // poached = 1, so a stolen legal fish stays a legal catch. The catch keeps its angler for the leaderboard.
  // The thief commits the theft offense (heat, the hot window, the unlock): a crime against a player is never free. intro: the
  // shopkeeper's first word (STEAL_INTRO_LINE), true if they've never heard it, on the same show-once flag as the poach intro
  // (takeIntro), so a thief whose first crime is a steal still learns there's a Black Market. One synchronous step, so two
  // thieves at once can't both take it.
  async steal(input: StealInput, random: () => number = Math.random): Promise<StealResult> {
    const result = this.stealNow(input, nowSec(), random);
    if (result.ok) {
      await this.scheduleAlarm();
    }
    return result;
  }

  private stealNow(input: StealInput, now: number, random: () => number): StealResult {
    const sql = this.ctx.storage.sql;
    const { date, dayNumber } = this.today();
    const row = this.dockRow(input.catchId);
    if (!row) {
      return { ok: false, reason: "PACKED" };
    }
    if (row.user_id === input.userId) {
      return { ok: false, reason: "OWN" };
    }
    if (!onDock(row, now)) {
      // Still the angler's and unpacked, so only the fishing day it was caught on is over.
      const late = row.status === "held" && row.owner_id === row.user_id && row.packed === 0 && row.dock_until !== null;
      return { ok: false, reason: late ? "LATE" : "PACKED" };
    }
    // A suspended thief can't steal (the same day check as the cast path), refused before anything changes.
    if ((this.wardenRow(input.userId)?.suspended_until_day ?? 0) > dayNumber) {
      return { ok: false, reason: "SUSPENDED" };
    }
    const stolenToday = sql
      .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM catches WHERE stolen_by = ? AND stolen_day = ?`, input.userId, dayNumber)
      .one().n;
    if (stolenToday >= WARDEN.STEAL.PER_DAY) {
      return { ok: false, reason: "LIMIT" };
    }
    sql.exec(`UPDATE catches SET owner_id = ?, stolen = 1, stolen_by = ?, stolen_day = ?, stolen_at = ? WHERE id = ?`, input.userId, input.userId, dayNumber, now, row.id);
    this.commitOffense(input.userId, input.firstName, "theft", { priorToday: 0, lake: lakeTier(this.castsOn(date)) }, now, dayNumber);
    // Caught red-handed: the warden rolls on the spot with the heat the theft just added. Not a chat trigger, so the grace
    // period doesn't cover it; the arrest replies to the dock message the fish came from and, being a theft, gives it back on a bust.
    const hearing = this.hear(
      { chatId: input.chatId, userId: input.userId, firstName: input.firstName, trigger: "red_handed", replyTo: input.replyTo },
      now,
      random
    );
    return { ok: true, dock: dockedFish(row), intro: this.takeIntro(input.userId), arrest: hearing.kind === "arrest" ? hearing.notice : null };
  }

  // Pack up tapped on a /fish reply: only the angler. Packs every fish of theirs still on the dock (its dock time ends now),
  // and ends their fishing for the day (anglers.packed_day: see cast). tapped is the fish whose button it was; others are
  // their other docked replies, which just lose their buttons. intro: they poached today and haven't heard the shopkeeper's
  // first word yet. PACKED: the fish was already packed (or its dock time just ended); GONE: it isn't theirs any more.
  async packUp(input: { catchId: number; userId: number }): Promise<PackResult> {
    const sql = this.ctx.storage.sql;
    const now = nowSec();
    const { dayNumber } = this.today();
    const row = this.dockRow(input.catchId);
    if (!row) {
      return { ok: false, reason: "GONE" };
    }
    if (row.user_id !== input.userId) {
      return { ok: false, reason: "NOT_YOURS" };
    }
    if (row.status !== "held" || row.owner_id !== row.user_id || row.dock_until === null) {
      return { ok: false, reason: "GONE" };
    }
    if (!onDock(row, now)) {
      return { ok: false, reason: "PACKED" };
    }
    const docked = sql
      .exec<DockRow>(
        `${DOCK_SELECT} WHERE c.user_id = ? AND c.owner_id = ? AND c.status = 'held' AND c.packed = 0 AND c.dock_until > ? ORDER BY c.id`,
        input.userId,
        input.userId,
        now
      )
      .toArray();
    sql.exec(`UPDATE catches SET packed = 1, dock_until = ? WHERE user_id = ? AND owner_id = ? AND status = 'held' AND packed = 0 AND dock_until > ?`, now, input.userId, input.userId, now);
    sql.exec(`UPDATE anglers SET packed_day = ? WHERE user_id = ?`, dayNumber, input.userId);
    const warden = this.wardenRow(input.userId);
    const poachedToday = warden?.last_offense === "poaching" && warden.last_offense_day === dayNumber;
    const intro = poachedToday && this.takeIntro(input.userId);
    await this.scheduleAlarm(); // last, after everything is written
    return { ok: true, tapped: dockedFish(row), others: docked.filter((fish) => fish.id !== row.id).map(dockedFish), intro };
  }

  // The shopkeeper's first word about poaching (INTRO_LINE) as a pop-up, once ever: true the first time, and marked shown.
  private takeIntro(userId: number): boolean {
    const row = this.wardenRow(userId);
    if (!row || row.offenses_committed === 0 || row.intro_popup_shown === 1) {
      return false;
    }
    this.ctx.storage.sql.exec(`UPDATE warden SET intro_popup_shown = 1 WHERE user_id = ?`, userId);
    return true;
  }

  private dockRow(catchId: number): DockRow | undefined {
    return this.ctx.storage.sql.exec<DockRow>(`${DOCK_SELECT} WHERE c.id = ?`, catchId).toArray()[0];
  }

  // A fake mustache bought (the store has already charged for it): this many more chat triggers that don't roll.
  // Returns how many are left. Only an unlocked person can buy one, so the row is there; first_name is a fallback.
  async addMustache(userId: number, messages: number): Promise<number> {
    return this.ctx.storage.sql
      .exec<{ remaining: number }>(
        `INSERT INTO warden (user_id, first_name, mustache_left) VALUES (?, '', ?)
         ON CONFLICT(user_id) DO UPDATE SET mustache_left = mustache_left + excluded.mustache_left
         RETURNING mustache_left AS remaining`,
        userId,
        Math.max(0, messages)
      )
      .one().remaining;
  }

  // This person's unseen notices, oldest first, marked seen.
  async takeNotices(userId: number): Promise<WardenNoticeRow[]> {
    return this.ctx.storage.sql
      .exec<{ id: number; kind: WardenNoticeKind; amount: number | null; detail: string | null }>(
        `UPDATE notices SET seen = 1 WHERE user_id = ? AND seen = 0 RETURNING id, kind, amount, detail`,
        userId
      )
      .toArray()
      .sort((a, b) => a.id - b.id)
      .map((row) => ({ kind: row.kind, amount: row.amount, detail: row.detail }));
  }

  async addNotice(userId: number, kind: WardenNoticeKind, amount: number | null): Promise<void> {
    this.insertNotice(userId, kind, amount, nowSec());
  }

  private insertNotice(userId: number, kind: WardenNoticeKind, amount: number | null, now: number, detail: string | null = null): void {
    this.ctx.storage.sql.exec(`INSERT INTO notices (user_id, kind, amount, at, detail) VALUES (?, ?, ?, ?, ?)`, userId, kind, amount, now, detail);
  }

  // ---- The tip line (see WARDEN.TIP) ----

  // A tip from the page: free, WARDEN.TIP.PER_DAY a fishing day, only between people on the current leaderboard, never on
  // yourself. It's correct if the target is what the offense's tipCorrect says (watched: hot or on the run) right now.
  // Either way it goes in with its tip_expiry timer, EXPIRY_AWAKE_HOURS out: a correct one is paid then and a wrong one is
  // fined (see tipExpired), never now, so nothing at tip time tells the tipster which it was, and neither depends on a bust.
  // A correct tip on someone merely hot makes one roll at once (the tip trigger) and doubles every later roll on them while
  // it's active (see roll); on someone on the run (tipAutoCatches) it's an automatic arrest with no roll, and so is a victim's
  // tip on their thief (a crime against a player: OFFENSES' victimTipCatches, while the thief still holds the stolen fish and is
  // watched: the arrest is for that crime, with its own victim_tip lines). None of them happens
  // while the target already has an open arrest. The new tip doesn't multiply its own roll: it's rolled before the tip goes
  // in. All of it in one synchronous step.
  async tip(input: { chatId: number; tipsterId: number; tipsterName: string; targetId: number }, random: () => number = Math.random): Promise<TipResult> {
    const result = this.callIn(input, nowSec(), random);
    if (result.ok) {
      await this.scheduleAlarm();
    }
    return result;
  }

  private callIn(
    input: { chatId: number; tipsterId: number; tipsterName: string; targetId: number },
    now: number,
    random: () => number
  ): TipResult {
    const sql = this.ctx.storage.sql;
    const { dayNumber } = this.today();
    const onBoard = new Set(this.leaderboardRows().map((row) => row.user_id));
    if (!onBoard.has(input.tipsterId)) {
      return { ok: false, reason: "NOT_ON_LEADERBOARD" };
    }
    if (input.targetId === input.tipsterId) {
      return { ok: false, reason: "SELF" };
    }
    if (this.tippedToday(input.tipsterId, dayNumber)) {
      return { ok: false, reason: "TIPPED_TODAY" };
    }
    if (!onBoard.has(input.targetId)) {
      return { ok: false, reason: "NOT_ON_LEADERBOARD" };
    }

    const target = this.wardenRow(input.targetId);
    const correct = target !== undefined && tipIsCorrect(target, now);
    let arrest: ArrestNotice | null = null;
    if (correct && target) {
      const victimOffense = this.victimOf(input.tipsterId, target) ? victimTipOffense(target.last_offense) : null;
      if (victimOffense !== null) {
        // The victim naming their thief: arrested on the spot, no roll. They can run unless they already are on the run.
        const onTheRun = watchKindOf(target, now) === "on_the_run";
        arrest = target.pending_arrest_id === null ? this.openArrest(target, "victim_tip", !onTheRun, null, now, victimOffense) : null;
      } else if (tipAutoCatches(watchKindOf(target, now))) {
        arrest = target.pending_arrest_id === null ? this.openArrest(target, "tip_on_the_run", false, null, now) : null;
      } else {
        const hearing = this.hear(
          { chatId: input.chatId, userId: target.user_id, firstName: target.first_name, trigger: "tip", replyTo: null },
          now,
          random
        );
        arrest = hearing.kind === "arrest" ? hearing.notice : null;
      }
    }
    const expiresAt = Math.ceil(tipExpiresAt(now, AWAKE)); // whole seconds, like its timer (see setTimer)
    const tipId = sql
      .exec<{ id: number }>(
        `INSERT INTO tips (tipster_id, tipster_name, target_id, day_number, created_at, expires_at, correct) VALUES (?, ?, ?, ?, ?, ?, ?)
         RETURNING id`,
        input.tipsterId,
        input.tipsterName,
        input.targetId,
        dayNumber,
        now,
        expiresAt,
        correct ? 1 : 0
      )
      .one().id;
    this.setTimer("tip_expiry", input.tipsterId, tipId, expiresAt);
    // The alarm reads the chat from here, and a chat whose last cast came before the warden existed hasn't stored it.
    sql.exec(`UPDATE settings SET chat_id = ? WHERE id = 1`, input.chatId);
    return { ok: true, arrest };
  }

  // Whether this person was robbed by the target and the target still holds the fish: a stolen fish of theirs in the target's Stash.
  private victimOf(victimId: number, target: WardenRow): boolean {
    return (
      this.ctx.storage.sql
        .exec(
          `SELECT 1 FROM catches WHERE user_id = ? AND owner_id = ? AND status = 'held' AND stolen = 1 LIMIT 1`,
          victimId,
          target.user_id
        )
        .toArray().length > 0
    );
  }

  private tippedToday(tipsterId: number, dayNumber: number): boolean {
    const { n } = this.ctx.storage.sql
      .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM tips WHERE tipster_id = ? AND day_number = ?`, tipsterId, dayNumber)
      .one();
    return n >= WARDEN.TIP.PER_DAY;
  }

  // How many different people have a correct active tip on this person: one tipster's tips count once.
  private correctTipsters(targetId: number, now: number): number {
    return this.ctx.storage.sql
      .exec<{ n: number }>(
        `SELECT COUNT(DISTINCT tipster_id) AS n FROM tips WHERE target_id = ? AND status = 'active' AND correct = 1 AND expires_at > ?`,
        targetId,
        now
      )
      .one().n;
  }

  // A tip's tip_expiry timer. A correct one is paid TIP.REWARD (status 'rewarded'; the Worker pays it, see runWardenEffects) when
  // the tipster wasn't paid for the same target in the last TIP.REPAY_DAYS days (tipPayable), else it just expires. A wrong
  // one is a false report: 'fined', and the Worker charges FALSE_REPORT_FINE from the wallet. With crime switched off
  // since, a wrong one just expires: nothing lawless is charged while the feature's off. Nothing depends on a bust.
  private tipExpired(tipId: number, crime: boolean, now: number, effects: WardenEffect[]): void {
    const sql = this.ctx.storage.sql;
    const tip = sql
      .exec<TipRow>(`SELECT id, tipster_id, tipster_name, target_id, correct, status FROM tips WHERE id = ?`, tipId)
      .toArray()[0];
    if (!tip || tip.status !== "active") {
      return;
    }
    if (tip.correct === 1) {
      const lastPaidAt =
        sql
          .exec<{ paid_at: number }>(`SELECT paid_at FROM tip_payouts WHERE tipster_id = ? AND target_id = ?`, tip.tipster_id, tip.target_id)
          .toArray()[0]?.paid_at ?? null;
      const paid = tipPayable(now, lastPaidAt);
      sql.exec(`UPDATE tips SET status = ? WHERE id = ?`, paid ? "rewarded" : "expired", tipId);
      if (paid) {
        sql.exec(
          `INSERT INTO tip_payouts (tipster_id, target_id, paid_at) VALUES (?, ?, ?)
           ON CONFLICT(tipster_id, target_id) DO UPDATE SET paid_at = excluded.paid_at`,
          tip.tipster_id,
          tip.target_id,
          now
        );
        effects.push({ kind: "tip_reward", tipId, userId: tip.tipster_id, firstName: tip.tipster_name });
        this.setTimer("tip_fine", tip.tipster_id, tipId, now + FINE_RETRY_AFTER);
      }
      return;
    }
    const fined = crime;
    sql.exec(`UPDATE tips SET status = ? WHERE id = ?`, fined ? "fined" : "expired", tipId);
    if (fined) {
      effects.push({ kind: "false_report", tipId, userId: tip.tipster_id, firstName: tip.tipster_name });
      this.setTimer("tip_fine", tip.tipster_id, tipId, now + FINE_RETRY_AFTER);
    }
  }

  // The Worker's word that a fine (or a tip's reward) went through: the retry stops.
  async markFineDone(kind: "arrest" | "tip", id: number): Promise<void> {
    const sql = this.ctx.storage.sql;
    sql.exec(`UPDATE ${kind === "arrest" ? "arrests" : "tips"} SET fine_done = 1 WHERE id = ?`, id);
    sql.exec(`DELETE FROM warden_timers WHERE kind = ? AND ref_id = ?`, kind === "arrest" ? "arrest_fine" : "tip_fine", id);
    await this.scheduleAlarm();
  }

  // An arrest_fine or tip_fine timer: if the fine (or a tip's reward) still isn't marked done, emit it again and look again in FINE_RETRY_EVERY
  // (until FINE_RETRY_GIVE_UP). Runs whatever the crime switch says: the fine was assessed while it was on.
  private retryFine(kind: "arrest" | "tip", id: number, userId: number, now: number, effects: WardenEffect[]): void {
    const sql = this.ctx.storage.sql;
    if (kind === "arrest") {
      const arrest = sql
        .exec<{ first_name: string; fine_done: number; fine_base: string | null; settled_at: number | null }>(
          `SELECT first_name, fine_done, fine_base, settled_at FROM arrests WHERE id = ?`,
          id
        )
        .toArray()[0];
      const age = now - (arrest?.settled_at ?? now);
      if (!arrest || arrest.fine_done === 1 || arrest.fine_base === null || age > FINE_RETRY_GIVE_UP) {
        return;
      }
      const { priors, ...fine } = JSON.parse(arrest.fine_base) as FineBase & { priors?: number };
      effects.push({ kind: "collect_fine", arrestId: id, userId, firstName: arrest.first_name, fine, ...(priors !== undefined && { priors }) });
    } else {
      const tip = sql
        .exec<{ tipster_name: string; status: string; fine_done: number; expires_at: number }>(
          `SELECT tipster_name, status, fine_done, expires_at FROM tips WHERE id = ?`,
          id
        )
        .toArray()[0];
      if (!tip || (tip.status !== "fined" && tip.status !== "rewarded") || tip.fine_done === 1 || now - tip.expires_at > FINE_RETRY_GIVE_UP) {
        return;
      }
      effects.push({ kind: tip.status === "fined" ? "false_report" : "tip_reward", tipId: id, userId, firstName: tip.tipster_name });
    }
    this.setTimer(kind === "arrest" ? "arrest_fine" : "tip_fine", userId, id, now + FINE_RETRY_EVERY);
  }

  // An arrest_default that settles as void: crime is off for the chat now, or the arrest's post never landed (no
  // message_id: its person never saw Pay or Run). Nothing is taken: no seizure, fine, suspension, prior or museum event, and
  // heat stays. The arrest is cleared so they can be rolled again, and the window its settlement would have scheduled is
  // picked up by watchEnded. If the post exists, the Worker edits it to VOID_LINE (a void effect).
  private voidArrest(arrestId: number, userId: number, messageId: number | null, now: number, effects: WardenEffect[]): void {
    const sql = this.ctx.storage.sql;
    const arrest = sql.exec<{ first_name: string; thread_id: number | null }>(`SELECT first_name, thread_id FROM arrests WHERE id = ?`, arrestId).one();
    sql.exec(`UPDATE arrests SET status = 'void', settled_at = ?, fine_done = 1 WHERE id = ?`, now, arrestId);
    sql.exec(`UPDATE warden SET pending_arrest_id = NULL WHERE user_id = ? AND pending_arrest_id = ?`, userId, arrestId);
    if (messageId !== null) {
      effects.push({ kind: "void", arrestId, firstName: arrest.first_name, messageId, threadId: arrest.thread_id });
    }
    this.watchEnded(userId, now, effects);
  }

  // The one alarm, for everything the warden schedules (warden_timers). The feature switches are fetched first, before
  // any read they decide; then every due timer is handled synchronously; then the alarm is set to the next one; then the
  // Worker side (posts, fines) runs, its failures logged and never thrown, so a retry never redoes written work.
  // A feature-switch read that fails counts as crime on (and is logged); the alarm is always set again at the end, so
  // pending timers are never stranded.
  async alarm(): Promise<void> {
    const chatId = this.ctx.storage.sql.exec<{ chat_id: number | null }>(`SELECT chat_id FROM settings WHERE id = 1`).one().chat_id;
    let effects: WardenEffect[] = [];
    try {
      if (chatId === null) {
        this.ctx.storage.sql.exec(`DELETE FROM warden_timers WHERE due_at <= ?`, nowSec());
        return;
      }
      let crime = true;
      try {
        crime = crimeOn(await buildStorage(this.env).getChatFeatures(chatId));
      } catch (err) {
        console.error("warden alarm: feature read failed, treating crime as on", chatId, err);
      }
      effects = this.runTimers(nowSec(), crime, Math.random);
    } finally {
      await this.scheduleAlarm();
    }
    if (chatId === null) {
      return;
    }
    try {
      await runWardenEffects(this.env, chatId, effects);
    } catch (err) {
      console.error("warden effects failed", chatId, err);
    }
  }

  // Every timer due by now, each deleted, then handled. Synchronous: no await between reading a timer and acting on it.
  private runTimers(now: number, crime: boolean, random: () => number): WardenEffect[] {
    const sql = this.ctx.storage.sql;
    const effects: WardenEffect[] = [];
    const due = sql
      .exec<{ id: number; kind: WardenTimerKind; user_id: number; ref_id: number }>(
        `SELECT id, kind, user_id, ref_id FROM warden_timers WHERE due_at <= ? ORDER BY due_at, id`,
        now
      )
      .toArray();
    for (const timer of due) {
      sql.exec(`DELETE FROM warden_timers WHERE id = ?`, timer.id);
      switch (timer.kind) {
        case "hot_end":
          this.watchEnded(timer.user_id, now, effects);
          break;
        case "run_end":
          sql.exec(`UPDATE warden SET on_the_run_until = NULL WHERE user_id = ? AND on_the_run_until <= ?`, timer.user_id, now);
          this.watchEnded(timer.user_id, now, effects);
          break;
        case "patrol":
          this.patrol(timer.user_id, crime, now, random, effects);
          break;
        case "arrest_default": {
          const open = sql
            .exec<{ message_id: number | null; status: string }>(`SELECT message_id, status FROM arrests WHERE id = ?`, timer.ref_id)
            .toArray()[0];
          if (open?.status === "pending" && (!crime || open.message_id === null)) {
            this.voidArrest(timer.ref_id, timer.user_id, open.message_id, now, effects);
            break;
          }
          const result = this.settle(timer.ref_id, timer.user_id, "default", now, random);
          if (result.ok) {
            effects.push({ kind: "settle", resolution: result.resolution });
          }
          break;
        }
        case "tip_expiry":
          this.tipExpired(timer.ref_id, crime, now, effects);
          break;
        case "arrest_fine":
          this.retryFine("arrest", timer.ref_id, timer.user_id, now, effects);
          break;
        case "tip_fine":
          this.retryFine("tip", timer.ref_id, timer.user_id, now, effects);
          break;
      }
    }
    return effects;
  }

  // The hourly patrol: one roll of the patrol trigger through hear (heat, modifiers, an open arrest and the debug log all apply).
  // Only for someone still watched, and only while crime is on. A hit is an arrest posted fresh (an "arrest" effect, like a tip's);
  // anything else re-arms it, as long as they're still watched. An arrest's settlement owns the timer after that: a bust deletes it
  // and a good run sets it again.
  private patrol(userId: number, crime: boolean, now: number, random: () => number, effects: WardenEffect[]): void {
    const row = this.wardenRow(userId);
    if (!crime || !row || !isWatched(row, now)) {
      return;
    }
    const chatId = this.ctx.storage.sql.exec<{ chat_id: number | null }>(`SELECT chat_id FROM settings WHERE id = 1`).one().chat_id ?? 0;
    const hearing = this.hear({ chatId, userId, firstName: row.first_name, trigger: "patrol", replyTo: null }, now, random);
    if (hearing.kind === "arrest") {
      effects.push({ kind: "arrest", notice: hearing.notice });
      return;
    }
    this.setTimer("patrol", userId, 0, patrolAt(now, AWAKE));
  }

  // A hot window's end or a run's end. Nothing while still watched (a later offense or run has its own timer) or while
  // an arrest is open (its settlement decides). Otherwise, if a hot window just ran out, the trail is lost: heat down
  // (trailLostHeat, on top of decay), the notice, and the effect.
  private watchEnded(userId: number, now: number, effects: WardenEffect[]): void {
    const row = this.wardenRow(userId);
    if (!row || row.pending_arrest_id !== null || isWatched(row, now)) {
      return;
    }
    this.deleteTimer("patrol", userId, 0);
    if (row.hot_until !== null) {
      const heat = trailLostHeat(decayHeat(row.heat, now - row.heat_at));
      this.ctx.storage.sql.exec(
        `UPDATE warden SET heat = ?, heat_at = ?, hot_until = NULL, grace_until = NULL, hot_messages = 0, fenced_hot = 0
         WHERE user_id = ?`,
        heat,
        now,
        userId
      );
      this.insertNotice(userId, "trail_lost", null, now);
      effects.push({ kind: "trail_lost", userId, firstName: row.first_name, messages: row.hot_messages, fencedHot: row.fenced_hot === 1 });
    }
  }

  // dueAt is rounded up to a whole second: awake-window deadlines can be fractional, and the alarm compares against
  // whole seconds (nowSec), so a fractional due time would wake the alarm a moment before it's due.
  private setTimer(kind: WardenTimerKind, userId: number, refId: number, dueAt: number): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO warden_timers (kind, user_id, ref_id, due_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(kind, user_id, ref_id) DO UPDATE SET due_at = excluded.due_at`,
      kind,
      userId,
      refId,
      Math.ceil(dueAt)
    );
  }

  private deleteTimer(kind: WardenTimerKind, userId: number, refId: number): void {
    this.ctx.storage.sql.exec(`DELETE FROM warden_timers WHERE kind = ? AND user_id = ? AND ref_id = ?`, kind, userId, refId);
  }

  // The alarm always points at the earliest timer. Called after every write to warden_timers, last.
  private async scheduleAlarm(): Promise<void> {
    const next = this.ctx.storage.sql.exec<{ due: number | null }>(`SELECT MIN(due_at) AS due FROM warden_timers`).one().due;
    if (next === null) {
      await this.ctx.storage.deleteAlarm();
    } else {
      await this.ctx.storage.setAlarm(next * 1000);
    }
  }

  private wardenRow(userId: number): WardenRow | undefined {
    return this.ctx.storage.sql.exec<WardenRow>(`SELECT * FROM warden WHERE user_id = ?`, userId).toArray()[0];
  }

  private ensureWarden(userId: number, firstName: string): WardenRow {
    this.ctx.storage.sql.exec(
      `INSERT INTO warden (user_id, first_name) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET first_name = excluded.first_name`,
      userId,
      firstName
    );
    return this.wardenRow(userId)!;
  }

  private anglerRow(userId: number): AnglerRow | undefined {
    return this.ctx.storage.sql
      .exec<AnglerRow>(`SELECT last_cast_date, last_outing_casts, outing_rest, packed_day FROM anglers WHERE user_id = ?`, userId)
      .toArray()[0];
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

type DockRow = {
  [column: string]: SqlStorageValue;
  id: number;
  user_id: number;
  first_name: string;
  owner_id: number;
  status: string;
  packed: number;
  dock_until: number | null;
  species: string;
  emoji: string;
  weight: number;
  reply_message_id: number | null;
  reply_thread_id: number | null;
};

const DOCK_SELECT = `SELECT c.id, c.user_id, a.first_name, c.owner_id, c.status, c.packed, c.dock_until, c.species, c.emoji, c.weight,
  c.reply_message_id, c.reply_thread_id FROM catches c JOIN anglers a ON a.user_id = c.user_id`;

// A fish is on the dock while its angler still holds it, nobody has packed it, and the fishing day it was caught on isn't over
// (dock_until is that day's end, the next sunrise, or the moment the angler packed up).
function onDock(row: DockRow, now: number): boolean {
  return row.status === "held" && row.owner_id === row.user_id && row.packed === 0 && row.dock_until !== null && row.dock_until > now;
}

function dockedFish(row: DockRow): DockedFish {
  return {
    catchId: row.id,
    userId: row.user_id,
    firstName: row.first_name,
    fish: { species: row.species, emoji: row.emoji, weight: row.weight },
    replyTo: row.reply_message_id === null ? null : { messageId: row.reply_message_id, threadId: row.reply_thread_id },
  };
}

type AnglerRow = { last_cast_date: string; last_outing_casts: number; outing_rest: number | null; packed_day: number | null };

// The Stash, as a catches condition: poached, stolen, or laced (a laced fish is always one of the first two; the third is the
// safety net). The one place it's written: everything that asks "is this Stash?" goes through here.
const STASH_SQL = "(poached = 1 OR stolen = 1 OR laced = 1)";

// The catches condition for a filter: the Stash is STASH_SQL, the General Store's bucket the rest (see the version 7, 11 and 15
// migrations). The museum's records take every catch.
function fishKind(filter: FishFilter): string {
  return filter === "poached" ? STASH_SQL : `NOT ${STASH_SQL}`;
}

// Where an angler's outings stand today: their casts so far today (castsMine, 0 before the first), whole fishing days
// since their last cast (daysSince, 0 = today), and the rest their next outing would be cast at (restDays, from
// outingRest: the debt from a big last outing comes off). Both null if they've never cast. daysSince is at least 0: a
// cast made between midnight and the day's start, before the start moved off midnight, is stamped with what is now
// tomorrow's date, and still counts as today's.
function outingOf(angler: AnglerRow | undefined, today: string): { castsMine: number; daysSince: number | null; restDays: number | null } {
  if (!angler) {
    return { castsMine: 0, daysSince: null, restDays: null };
  }
  const daysSince = Math.max(0, daysBetween(angler.last_cast_date, today));
  return {
    castsMine: daysSince === 0 ? angler.last_outing_casts : 0,
    daysSince,
    restDays: outingRest(daysSince, angler.last_outing_casts),
  };
}

// A "YYYY-MM-DD" date n days on.
function addDays(date: string, n: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, day! + n)).toISOString().slice(0, 10);
}

// Whole calendar days between two "YYYY-MM-DD" dates.
function daysBetween(from: string, to: string): number {
  const toUtc = (date: string) => {
    const [year, month, day] = date.split("-").map(Number);
    return Date.UTC(year!, month! - 1, day!);
  };
  return Math.round((toUtc(to) - toUtc(from)) / (24 * 60 * 60 * 1000));
}

// "2026-11" -> "2026-10".
function previousMonthOf(month: string): string {
  const [year, m] = month.split("-").map(Number) as [number, number];
  return m === 1 ? `${year - 1}-12` : `${year}-${String(m - 1).padStart(2, "0")}`;
}
