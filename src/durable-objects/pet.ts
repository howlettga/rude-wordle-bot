import { DurableObject } from "cloudflare:workers";
import type { Env } from "../main.js";
import {
  CAR_CRASH_CHANCE,
  CAR_TRICK,
  MAX_PET_SLOTS,
  PARK_TRICK,
  PARKING_LAWSUIT_MOOD,
  PET_CONFIG,
  PET_FOODS,
  PET_FUND,
  PET_TRICKS,
  rollPlayOutcome,
  type PetRarity,
  type PetStatusId,
  type PlayOutcome,
  donationOptions,
} from "../pet-config.js";
import {
  advanceMeters,
  applyFeedEffect,
  cureStatus,
  judgeFeed,
  petFate,
  statusAt,
  type FeedEffect,
  type FeedFish,
  type PetMeters,
  type PetTimeline,
} from "../pet-math.js";
import { nowSec } from "../util.js";
import { CREATE_CARDS_TABLE_SQL, latestCard, recordCard, type CardRef } from "./card-registry.js";
import type { StatRow } from "./museum.js";

// "overfed" is no longer caused by anything (it was briefly a 3% overfeed death), but a past pet may have it. "sick" and
// "poisoned": it starved or ran away while in that status (see petFate).
export type PetDeathCause = "starved" | "ran_away" | "put_down" | "overfed" | "car_crash" | "sick" | "poisoned";

export interface PetStatus {
  id: number;
  name: string;
  species: string;
  emoji: string;
  rarity: PetRarity;
  adoptedByName: string;
  adoptedAt: number; // epoch seconds
  food: number;
  mood: number;
  threadId: number | null;
  // The most recent feed, pet, or play outcome, for the card's "who did what" line. food is the random
  // PET_FOODS emoji a feed turned out to be, and trick the PET_TRICKS name a play learned or showed off —
  // both stored so the card shows the same thing every time.
  lastAction: { kind: PetAction; by: string; food: string | null; trick: string | null } | null;
  tricksKnown: number;
  // The REAL status right now (statusAt on the timeline). Worker code may read it, but it never leaves the server: the
  // pet card shows PET_STATUSES[status].cardLabel (sick and poisoned look the same), and the page gets only a boolean.
  status: PetStatusId;
}

// What a button press turned into: a feed (or an overfeed), a pet, or one of the random Play outcomes.
// "botched" is a PARK_TRICK performance by a pet that learned it before it could drive.
export type PetAction = "fed" | "petted" | "overfed" | "botched" | "medicated" | PlayOutcome;
export type PetInput = "feed" | "pet" | "play";
// The card whose last-action line a feed or medicine goes on (see "Where an action shows up"): taps on the pet card are
// "pet", a page action is "pet" or "store" by which card the page was opened from. Every fact (meters, last_fed_*,
// caretakers) is updated whatever the card; only the pet card's last-action columns are left alone for "store".
export type ActionCard = "pet" | "store";

export interface PetEulogy {
  name: string;
  species: string;
  emoji: string;
  adoptedAt: number;
  diedAt: number;
  cause: PetDeathCause;
  threadId: number | null;
  lastFedBy: string | null;
  lastFedAt: number | null;
  lastPettedBy: string | null;
  lastPettedAt: number | null;
  lastActionBy: string | null; // who did the last feed/pet/play — for a car crash, who was playing with it
  onlyPetted: string[]; // petted it, never fed it
  onlyFed: string[]; // fed it, never petted it
  tricksKnown: number;
  // Whoever fed it the poison, when it died "poisoned" (else []). Never shown in the eulogy text: for awards and the like.
  poisonedBy: { userId: number; firstName: string }[];
}

// How the neediest living pet is doing right now, for the begging line in /fish replies (see peek).
export interface PetPeek {
  name: string;
  species: string;
  emoji: string;
  food: number;
  mood: number;
}

// Anything that settles the pets can discover one died since the last look (the meters are lazy — see
// pet-math.ts). That call returns each eulogy exactly once, and whoever made it posts them.
export type PetLookup = { pets: PetStatus[]; eulogies: PetEulogy[] }; // living pets, oldest first

// How much room the chat has for pets, and how the fund toward the next slot is going (see PET_FUND).
export interface PetFundStatus {
  slots: number; // unlocked
  maxSlots: number; // MAX_PET_SLOTS
  livingPets: number;
  raised: number; // toward the next goal
  goal: number | null; // the next goal, or null once every slot is unlocked
}

// A slot a donation just unlocked, with who gave the most toward it (at most PET_FUND.TOP_DONORS).
export interface PetFundUnlock {
  slot: number;
  goal: number;
  topDonors: { userId: number; firstName: string; amount: number }[];
}

export type PetFundDonateResult =
  | { ok: true; fund: PetFundStatus; unlocked: PetFundUnlock[] } // usually 0 or 1 unlocks; can be more
  | { ok: false; reason: "MAXED" } // every slot already unlocked
  | { ok: false; reason: "TOO_MUCH"; max: number } // more than is left across all goals
  | { ok: false; reason: "BAD_AMOUNT"; options: readonly number[] }; // not one of the current tier's amounts

export interface PetAnimal {
  species: string;
  emoji: string;
  rarity: PetRarity;
}

// The shelter is just the list of people who passed (or timed out) and are blocked until someone else adopts. Its animal
// columns (migration 8) are unused and hold empty strings.
type ShelterRow = {
  passed_by: string;
};

type RevealRow = {
  species: string;
  emoji: string;
  rarity: PetRarity;
  adopter_id: number;
  adopter_name: string;
  message_id: number | null;
  expires_at: number;
};

// A reveal that was passed on or timed out: whose it was and which message to edit.
export interface ExpiredReveal {
  animal: PetAnimal;
  adopterId: number;
  adopterName: string;
  messageId: number | null;
}

export type PetRevealStart =
  | { result: "OK"; animal: PetAnimal; expired: ExpiredReveal | null }
  | { result: "BUSY"; expired: ExpiredReveal | null }
  | { result: "PASSED"; expired: ExpiredReveal | null };

export type PetPassResult = { result: "OK"; reveal: ExpiredReveal } | { result: "NOT_YOURS" } | { result: "NONE" };

function animalOf(row: { species: string; emoji: string; rarity: PetRarity }): PetAnimal {
  return { species: row.species, emoji: row.emoji, rarity: row.rarity };
}

function expiredOf(row: RevealRow): ExpiredReveal {
  return { animal: animalOf(row), adopterId: row.adopter_id, adopterName: row.adopter_name, messageId: row.message_id };
}

export type PetAdoptResult =
  | { ok: true; pet: PetStatus; eulogies: PetEulogy[] }
  | { ok: false; type: "FULL"; pets: PetStatus[]; fund: PetFundStatus }
  | { ok: false; type: "EXPIRED"; species: string }; // the reveal timed out or was passed: the animal went back to the shelter

export type PetTickResult = { pets: PetStatus[]; eulogies: PetEulogy[] };

// eulogies: any deaths the kill's settle noticed on its own (posted like a lookup's), besides the one it caused.
export type PetKillResult = { eulogies: PetEulogy[] } & (
  | { eulogy: PetEulogy }
  | { needsName: true; pets: string[] } // several living pets and no name: these are their names
  | { notFound: true }
);

// livingPets on a successful tap is how many pets the chat has right now, so the card it turns into knows
// whether to offer the way back to the summary (see pet.ts).
// effect: what the feed did (see judgeFeed); "normal" for pet, play, and any OVERFED feed (it threw the fish up: no status,
// no poisoning). TOO_YOUNG: a laced fish for a pet under POISON_IMMUNE_HOURS; nothing happened (no cooldown either), and the
// caller gives the fish back.
export type PetInteractResult =
  | { result: "OK" | "OVERFED"; pet: PetStatus; livingPets: number; effect: FeedEffect }
  | { result: "TOO_YOUNG"; pet: PetStatus }
  | { result: "COOLDOWN"; pet: PetStatus; retryInSeconds: number }
  | { result: "GONE"; eulogy: PetEulogy } // died right before this tap
  | { result: "KILLED"; eulogy: PetEulogy } // this tap killed it (performing CAR_TRICK — see CAR_CRASH_CHANCE)
  | { result: "STALE" }; // button from a card for a pet that's no longer around

// was: the status medicine cured. poisoners: the open poisonings it ended (now 'cured'), for a poisoned pet; [] for a
// sick one. HEALTHY: the pet looks healthy (a poison still taking hold counts as healthy), so nothing happened: refuse,
// charge nothing.
export type PetMedicateResult =
  | { result: "CURED"; pet: PetStatus; was: "sick" | "poisoned"; poisoners: { userId: number; firstName: string }[] }
  | { result: "HEALTHY"; pet: PetStatus }
  | { result: "GONE"; eulogy: PetEulogy }
  | { result: "STALE" };

export interface PetGraveyardEntry {
  name: string;
  species: string;
  emoji: string;
  adoptedAt: number;
  diedAt: number;
  cause: PetDeathCause;
  tricksKnown: number;
}

type PetRow = {
  [column: string]: SqlStorageValue;
  id: number;
  name: string;
  species: string;
  emoji: string;
  rarity: PetRarity;
  adopted_by_id: number;
  adopted_by_name: string;
  adopted_at: number;
  thread_id: number | null;
  food: number;
  mood: number;
  updated_at: number;
  food_empty_since: number | null;
  mood_empty_since: number | null;
  frozen_at: number | null;
  last_fed_by: string | null;
  last_fed_at: number | null;
  last_petted_by: string | null;
  last_petted_at: number | null;
  last_action: PetAction | null;
  last_action_by: string | null;
  last_action_food: string | null;
  last_action_trick: string | null;
  died_at: number | null;
  cause: PetDeathCause | null;
  sick_until: number | null;
  poison_at: number | null;
};


// One per chat (idFromName(`pet_${chatId}`)): the living pets (rows with died_at NULL — at most as many as
// the chat has slots), every past pet for /graveyard, per-person caretaking history for cooldowns and
// eulogy blame, and the pet fund that buys more slots (see PET_FUND).
export class Pet extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.migrate();
  }

  // Same _schema_migrations approach as the StockMarket DO: CREATE TABLE IF NOT EXISTS is a no-op against
  // an already-existing table, so later columns need real migrations.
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
        CREATE TABLE IF NOT EXISTS pets (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          species TEXT NOT NULL,
          emoji TEXT NOT NULL,
          rarity TEXT NOT NULL,
          adopted_by_id INTEGER NOT NULL,
          adopted_by_name TEXT NOT NULL,
          adopted_at INTEGER NOT NULL,
          thread_id INTEGER,
          food REAL NOT NULL,
          mood REAL NOT NULL,
          updated_at INTEGER NOT NULL,
          food_empty_since INTEGER,
          mood_empty_since INTEGER,
          frozen_at INTEGER,
          warn_level INTEGER NOT NULL DEFAULT 0,
          mood_warned INTEGER NOT NULL DEFAULT 0,
          last_fed_by TEXT,
          last_fed_at INTEGER,
          last_petted_by TEXT,
          last_petted_at INTEGER,
          died_at INTEGER,
          cause TEXT
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS caretakers (
          pet_id INTEGER NOT NULL REFERENCES pets(id),
          user_id INTEGER NOT NULL,
          first_name TEXT NOT NULL,
          feeds INTEGER NOT NULL DEFAULT 0,
          pets INTEGER NOT NULL DEFAULT 0,
          last_fed_at INTEGER,
          last_petted_at INTEGER,
          PRIMARY KEY (pet_id, user_id)
        )
      `);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (1)`);
    }

    if (version < 2) {
      // The most recent feed/pet, shown on the card so everyone can see who did what.
      this.ctx.storage.sql.exec(`ALTER TABLE pets ADD COLUMN last_action TEXT`);
      this.ctx.storage.sql.exec(`ALTER TABLE pets ADD COLUMN last_action_by TEXT`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (2)`);
    }

    if (version < 3) {
      this.ctx.storage.sql.exec(`ALTER TABLE pets ADD COLUMN last_action_food TEXT`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (3)`);
    }

    if (version < 4) {
      // 🎾 Play: its own per-person cooldown and count.
      this.ctx.storage.sql.exec(`ALTER TABLE caretakers ADD COLUMN plays INTEGER NOT NULL DEFAULT 0`);
      this.ctx.storage.sql.exec(`ALTER TABLE caretakers ADD COLUMN last_played_at INTEGER`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (4)`);
    }

    if (version < 5) {
      // Tricks learned through 🎾 Play (see PET_TRICKS).
      this.ctx.storage.sql.exec(`
        CREATE TABLE pet_tricks (
          pet_id INTEGER NOT NULL REFERENCES pets(id),
          trick TEXT NOT NULL,
          taught_by TEXT NOT NULL,
          learned_at INTEGER NOT NULL,
          PRIMARY KEY (pet_id, trick)
        )
      `);
      this.ctx.storage.sql.exec(`ALTER TABLE pets ADD COLUMN last_action_trick TEXT`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (5)`);
    }

    if (version < 6) {
      // The pet fund. slots is how many pets can be alive at once; raised counts toward the next goal, and
      // starts over at 0 each time one is reached. A chat's existing pet (if any) is its one pet in slot 1.
      this.ctx.storage.sql.exec(`
        CREATE TABLE pet_fund (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          slots INTEGER NOT NULL DEFAULT 1,
          raised INTEGER NOT NULL DEFAULT 0
        )
      `);
      this.ctx.storage.sql.exec(`INSERT INTO pet_fund (id) VALUES (1)`);
      // One row per donation per slot: a donation that crosses a goal is split, each part recorded against
      // the slot it went toward, so each unlock's thank-you names who actually paid for that one.
      this.ctx.storage.sql.exec(`
        CREATE TABLE fund_donations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          first_name TEXT NOT NULL,
          amount INTEGER NOT NULL,
          slot INTEGER NOT NULL,
          at INTEGER NOT NULL
        )
      `);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (6)`);
    }

    if (version < 7) {
      // The status, as two times (see PetTimeline in pet-status.ts): sick from a rotten fish until sick_until, poisoned
      // from poison_at (possibly still ahead: taking hold) until medicine. NULL is neither. Each laced feed is a
      // poisonings row, open (outcome NULL) until medicine ('cured'), a poisoned death ('died'), or any other death ('void').
      this.ctx.storage.sql.exec(`ALTER TABLE pets ADD COLUMN sick_until INTEGER`);
      this.ctx.storage.sql.exec(`ALTER TABLE pets ADD COLUMN poison_at INTEGER`);
      this.ctx.storage.sql.exec(`
        CREATE TABLE poisonings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          pet_id INTEGER NOT NULL REFERENCES pets(id),
          user_id INTEGER NOT NULL,
          first_name TEXT NOT NULL,
          at INTEGER NOT NULL,
          outcome TEXT
        )
      `);
      this.ctx.storage.sql.exec(`CREATE INDEX idx_poisonings_pet ON poisonings(pet_id, outcome)`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (7)`);
    }

    if (version < 8) {
      // The shelter: who passed (or timed out) and is blocked until someone else adopts. passed_by is a JSON array of user ids.
      // At most one row. (The animal columns went unused.)
      this.ctx.storage.sql.exec(`
        CREATE TABLE pet_shelter (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          species TEXT NOT NULL,
          emoji TEXT NOT NULL,
          rarity TEXT NOT NULL,
          passed_by TEXT NOT NULL DEFAULT '[]',
          since INTEGER NOT NULL
        )
      `);
      // The reveal being named right now (at most one): who's naming it, the reveal message (to edit when it's passed on), and when
      // it counts as passed on if nobody's named it (the conversation can't run code on its own timeout).
      this.ctx.storage.sql.exec(`
        CREATE TABLE pet_reveal (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          species TEXT NOT NULL,
          emoji TEXT NOT NULL,
          rarity TEXT NOT NULL,
          adopter_id INTEGER NOT NULL,
          adopter_name TEXT NOT NULL,
          message_id INTEGER,
          from_shelter INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        )
      `);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (8)`);
    }

    if (version < 9) {
      // The chat's most recent pet card (see card-registry.ts), so a feed or medicine made in the store page can edit it.
      // pet_id is the pet the card shows, or NULL for the summary of several pets.
      this.ctx.storage.sql.exec(CREATE_CARDS_TABLE_SQL);
      this.ctx.storage.sql.exec(`ALTER TABLE cards ADD COLUMN pet_id INTEGER`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (9)`);
    }
  }

  // Remembers the pet card people are looking at: a newly posted one, or the one a tap just edited. petId is the pet it
  // shows, or null for the summary of several pets.
  async recordCard(card: CardRef & { petId: number | null }): Promise<void> {
    recordCard(this.ctx.storage.sql, card);
    this.ctx.storage.sql.exec(`UPDATE cards SET pet_id = ? WHERE id = 1`, card.petId);
  }

  async latestCard(): Promise<(CardRef & { petId: number | null }) | null> {
    const card = latestCard(this.ctx.storage.sql);
    if (!card) {
      return null;
    }
    const { pet_id } = this.ctx.storage.sql.exec<{ pet_id: number | null }>(`SELECT pet_id FROM cards WHERE id = 1`).one();
    return { ...card, petId: pet_id };
  }

  private shelterRow(): ShelterRow | undefined {
    return this.ctx.storage.sql.exec<ShelterRow>(`SELECT * FROM pet_shelter WHERE id = 1`).toArray()[0];
  }

  private revealRow(): RevealRow | undefined {
    return this.ctx.storage.sql.exec<RevealRow>(`SELECT * FROM pet_reveal WHERE id = 1`).toArray()[0];
  }

  // Ends the pending reveal: the animal is gone (back to the shelter), and the adopter joins the blocked passers when they
  // passed (or timed out). A reveal let go without a pass (the chat filled up) blocks nobody.
  private endReveal(reveal: RevealRow, passed: boolean): void {
    const sql = this.ctx.storage.sql;
    sql.exec(`DELETE FROM pet_reveal WHERE id = 1`);
    if (!passed) {
      return;
    }
    const shelter = this.shelterRow();
    const passers = shelter ? (JSON.parse(shelter.passed_by) as number[]) : [];
    if (!passers.includes(reveal.adopter_id)) {
      passers.push(reveal.adopter_id);
    }
    // The animal columns are unused (NOT NULL from migration 8), so they're left empty.
    sql.exec(
      `INSERT INTO pet_shelter (id, species, emoji, rarity, passed_by, since) VALUES (1, '', '', '', ?, ?)
       ON CONFLICT(id) DO UPDATE SET passed_by = excluded.passed_by`,
      JSON.stringify(passers),
      nowSec()
    );
  }

  // A pending reveal past its expiry counts as passed on. Returns it, for the caller to edit its message.
  private settleReveal(now: number): ExpiredReveal | null {
    const reveal = this.revealRow();
    if (!reveal || reveal.expires_at > now) {
      return null;
    }
    this.endReveal(reveal, true);
    return expiredOf(reveal);
  }

  // Settles an expired reveal on its own (the hourly check).
  async expireReveal(): Promise<ExpiredReveal | null> {
    return this.settleReveal(nowSec());
  }

  // Starts a reveal for this adopter: BUSY while someone else's (or their own) is being named; PASSED while they're blocked from
  // an earlier pass; else OK with the animal rolled by the caller (always fresh). The new reveal expires after timeoutSec, like
  // the conversation's wait. expired is the reveal that just timed out, if one did.
  async beginReveal(input: {
    userId: number;
    firstName: string;
    roll: PetAnimal;
    timeoutSec: number;
  }): Promise<PetRevealStart> {
    const now = nowSec();
    const expired = this.settleReveal(now);
    if (this.revealRow()) {
      return { result: "BUSY", expired };
    }
    const shelter = this.shelterRow();
    if (shelter && (JSON.parse(shelter.passed_by) as number[]).includes(input.userId)) {
      return { result: "PASSED", expired };
    }
    // from_shelter is unused (NOT NULL from migration 8): always 0.
    this.ctx.storage.sql.exec(
      `INSERT INTO pet_reveal (id, species, emoji, rarity, adopter_id, adopter_name, message_id, from_shelter, expires_at)
       VALUES (1, ?, ?, ?, ?, ?, NULL, 0, ?)`,
      input.roll.species,
      input.roll.emoji,
      input.roll.rarity,
      input.userId,
      input.firstName,
      now + input.timeoutSec
    );
    return { result: "OK", animal: input.roll, expired };
  }

  // The reveal message's id, so passing on it (or its timing out) can edit it.
  async setRevealMessage(input: { userId: number; messageId: number }): Promise<void> {
    this.ctx.storage.sql.exec(`UPDATE pet_reveal SET message_id = ? WHERE id = 1 AND adopter_id = ?`, input.messageId, input.userId);
  }

  // Pass on the reveal being named. NOT_YOURS for anyone but its adopter; NONE when there's none (it already timed out and was
  // settled, or already passed on).
  async passReveal(input: { userId: number }): Promise<PetPassResult> {
    const reveal = this.revealRow();
    if (!reveal) {
      return { result: "NONE" };
    }
    if (reveal.adopter_id !== input.userId) {
      return { result: "NOT_YOURS" };
    }
    this.endReveal(reveal, true);
    return { result: "OK", reveal: expiredOf(reveal) };
  }

  // The adopter's reveal ends without a pass (the chat filled up before they named it).
  async releaseReveal(input: { userId: number }): Promise<void> {
    const reveal = this.revealRow();
    if (reveal && reveal.adopter_id === input.userId) {
      this.endReveal(reveal, false);
    }
  }

  async lookup(): Promise<PetLookup> {
    const { rows, eulogies } = this.settle(nowSec());
    return { pets: rows.map((row) => this.status(row)), eulogies };
  }

  // Fails if every slot already has a living pet — two people finishing /adopt for the last slot at once
  // can't both get one.
  async adopt(input: {
    name: string;
    species: string;
    emoji: string;
    rarity: PetRarity;
    adoptedById: number;
    adoptedByName: string;
    threadId: number | null;
    revealed?: boolean; // true from /adopt's naming dialogue: the name must answer a reveal that is still open
  }): Promise<PetAdoptResult> {
    const now = nowSec();
    // Only the adopter whose reveal is still open can name its animal. A name that arrives after the reveal expired, was
    // passed on, or was settled by someone's /adopt or the hourly check finds the animal already back at the shelter: naming
    // it then would hatch an animal nobody is offered any more.
    const open = this.revealRow();
    if (input.revealed && (!open || open.adopter_id !== input.adoptedById || open.species !== input.species || open.expires_at <= now)) {
      return { ok: false, type: "EXPIRED", species: input.species };
    }
    const { rows, eulogies } = this.settle(now);
    const fund = this.fund();
    if (rows.length >= fund.slots) {
      const reveal = this.revealRow();
      if (reveal && reveal.adopter_id === input.adoptedById) {
        this.endReveal(reveal, false);
      }
      return { ok: false, type: "FULL", pets: rows.map((row) => this.status(row)), fund: fundStatus(fund, rows.length) };
    }

    const inserted = this.ctx.storage.sql
      .exec<PetRow>(
        `INSERT INTO pets (name, species, emoji, rarity, adopted_by_id, adopted_by_name, adopted_at, thread_id, food, mood, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 100, 100, ?)
         RETURNING *`,
        input.name,
        input.species,
        input.emoji,
        input.rarity,
        input.adoptedById,
        input.adoptedByName,
        now,
        input.threadId,
        now
      )
      .one();
    // Someone adopted: their reveal (if it's theirs) is done, and everyone who passed can /adopt again.
    const reveal = this.revealRow();
    if (reveal && reveal.adopter_id === input.adoptedById) {
      this.ctx.storage.sql.exec(`DELETE FROM pet_reveal WHERE id = 1`);
    }
    this.ctx.storage.sql.exec(`DELETE FROM pet_shelter WHERE id = 1`);
    return { ok: true, pet: this.status(inserted), eulogies };
  }

  // feedAmount: how much food a feed adds — set by the caller, since it depends on the fish being fed
  // (see foodForFish), or PET_CONFIG.FEED_AMOUNT when the chat has fishing switched off. Settles only the
  // pet being tapped; any others are left for the next lookup to notice.
  // fish: the fed fish's freshness and whether it's laced (null or left out for a plain feed, and for pet and play); the
  // pet's status scales the meal, a rotten fish makes it sick and a laced one poisons it (see judgeFeed). card: which card
  // shows the action (see ActionCard).
  async interact(input: {
    petId: number;
    action: PetInput;
    userId: number;
    firstName: string;
    feedAmount: number;
    fish?: FeedFish | null;
    card: ActionCard;
  }): Promise<PetInteractResult> {
    const now = nowSec();
    const living = this.ctx.storage.sql
      .exec<PetRow>(`SELECT * FROM pets WHERE id = ? AND died_at IS NULL`, input.petId)
      .toArray()[0];
    if (!living) {
      return { result: "STALE" };
    }
    const { row, eulogy } = this.settleOne(living, now);
    if (eulogy) {
      return { result: "GONE", eulogy };
    }
    if (!row) {
      return { result: "STALE" };
    }

    // settleOne has thawed the timeline and written it back, so the row's is current. A laced fish for a pet too young to
    // be poisoned is refused before the cooldown: nothing happened, so it costs the feeder nothing.
    const timeline: PetTimeline = { sickUntil: row.sick_until, poisonAt: row.poison_at };
    let meal: { effect: FeedEffect; food: number } = { effect: "normal", food: 0 };
    if (input.action === "feed") {
      const judgement = judgeFeed({
        baseFood: input.feedAmount,
        fish: input.fish ?? null,
        petAgeSeconds: now - row.adopted_at,
        status: statusAt(timeline, now),
      });
      if (judgement.effect === "too_young") {
        return { result: "TOO_YOUNG", pet: this.status(row) };
      }
      meal = judgement;
    }

    const caretaker = this.ctx.storage.sql
      .exec<{ last_fed_at: number | null; last_petted_at: number | null; last_played_at: number | null }>(
        `SELECT last_fed_at, last_petted_at, last_played_at FROM caretakers WHERE pet_id = ? AND user_id = ?`,
        row.id,
        input.userId
      )
      .toArray()[0];
    const last = { feed: caretaker?.last_fed_at, pet: caretaker?.last_petted_at, play: caretaker?.last_played_at }[input.action];
    const cooldownHours = {
      feed: PET_CONFIG.FEED_COOLDOWN_HOURS,
      pet: PET_CONFIG.PET_COOLDOWN_HOURS,
      play: PET_CONFIG.PLAY_COOLDOWN_HOURS,
    }[input.action];
    if (last != null && now - last < cooldownHours * 3600) {
      return { result: "COOLDOWN", pet: this.status(row), retryInSeconds: last + cooldownHours * 3600 - now };
    }

    let food = row.food;
    let mood = row.mood;
    let kind: PetAction;
    let trick: string | null = null;
    // An overfed pet throws the fish up: no food, and no status or poisoning from it either.
    let effect: FeedEffect = "normal";
    let next = timeline;
    if (input.action === "feed") {
      if (food >= PET_CONFIG.OVERFED_AT) {
        kind = "overfed";
        mood -= PET_CONFIG.OVERFED_MOOD_PENALTY;
      } else {
        kind = "fed";
        food += meal.food;
        effect = meal.effect;
        next = applyFeedEffect(timeline, effect, now, Math.random);
      }
    } else if (input.action === "pet") {
      kind = "petted";
      mood += PET_CONFIG.PET_AMOUNT;
    } else {
      const known = this.knownTricks(row.id);
      const outcome = rollPlayOutcome({ learn: known.length < PET_TRICKS.length, showOff: known.length > 0 });
      kind = outcome.kind;
      food += outcome.food;
      mood += outcome.mood;
      if (kind === "learned") {
        const unknown = PET_TRICKS.map((t) => t.name).filter((name) => !known.includes(name));
        trick = unknown[Math.floor(Math.random() * unknown.length)]!;
        this.ctx.storage.sql.exec(
          `INSERT INTO pet_tricks (pet_id, trick, taught_by, learned_at) VALUES (?, ?, ?, ?)`,
          row.id,
          trick,
          input.firstName,
          now
        );
      } else if (kind === "trick") {
        trick = known[Math.floor(Math.random() * known.length)]!;
        if (trick === PARK_TRICK && this.learnedParkingBeforeDriving(row.id)) {
          kind = "botched";
          mood = row.mood + PARKING_LAWSUIT_MOOD;
        }
      }
    }
    food = Math.max(0, Math.min(100, food));
    mood = Math.max(0, Math.min(100, mood));

    const fed = input.action === "feed";
    const petted = input.action === "pet";
    // Facts (meters, last_fed_*, caretakers) are written wherever it happened; the last-action columns are the pet card's
    // display line, so an action shown on the store card leaves them as they were.
    const display = input.card === "pet";
    const updated = this.ctx.storage.sql
      .exec<PetRow>(
        `UPDATE pets SET food = ?, mood = ?, updated_at = ?, food_empty_since = ?, mood_empty_since = ?,
           last_fed_by = ?, last_fed_at = ?, last_petted_by = ?, last_petted_at = ?, last_action = ?,
           last_action_by = ?, last_action_food = ?, last_action_trick = ?, sick_until = ?, poison_at = ?
         WHERE id = ?
         RETURNING *`,
        food,
        mood,
        now,
        food > 0 ? null : (row.food_empty_since ?? now),
        mood > 0 ? null : (row.mood_empty_since ?? now),
        fed ? input.firstName : row.last_fed_by,
        fed ? now : row.last_fed_at,
        petted ? input.firstName : row.last_petted_by,
        petted ? now : row.last_petted_at,
        display ? kind : row.last_action,
        display ? input.firstName : row.last_action_by,
        display ? (fed ? PET_FOODS[Math.floor(Math.random() * PET_FOODS.length)]! : null) : row.last_action_food,
        display ? trick : row.last_action_trick,
        next.sickUntil,
        next.poisonAt,
        row.id
      )
      .one();

    // Every laced feed the pet ate is a poisoning, even one into a pet already poisoned (the first one's onset stands).
    if (kind === "fed" && effect === "poison") {
      this.ctx.storage.sql.exec(
        `INSERT INTO poisonings (pet_id, user_id, first_name, at) VALUES (?, ?, ?, ?)`,
        row.id,
        input.userId,
        input.firstName,
        now
      );
    }

    this.ctx.storage.sql.exec(
      `INSERT INTO caretakers (pet_id, user_id, first_name, feeds, pets, plays, last_fed_at, last_petted_at, last_played_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(pet_id, user_id) DO UPDATE SET
         first_name = excluded.first_name,
         feeds = feeds + excluded.feeds,
         pets = pets + excluded.pets,
         plays = plays + excluded.plays,
         last_fed_at = COALESCE(excluded.last_fed_at, last_fed_at),
         last_petted_at = COALESCE(excluded.last_petted_at, last_petted_at),
         last_played_at = COALESCE(excluded.last_played_at, last_played_at)`,
      row.id,
      input.userId,
      input.firstName,
      fed ? 1 : 0,
      petted ? 1 : 0,
      input.action === "play" ? 1 : 0,
      fed ? now : null,
      petted ? now : null,
      input.action === "play" ? now : null
    );

    // Recorded after the play above, so the eulogy knows who it was with.
    if (kind === "trick" && trick === CAR_TRICK && Math.random() < CAR_CRASH_CHANCE) {
      this.ctx.storage.sql.exec(`UPDATE pets SET died_at = ?, cause = 'car_crash' WHERE id = ?`, now, row.id);
      this.closePoisonings(row.id, "car_crash");
      return { result: "KILLED", eulogy: this.eulogy(row.id) };
    }

    return {
      result: kind === "overfed" ? "OVERFED" : "OK",
      pet: this.status(updated),
      livingPets: this.livingCount(now),
      effect,
    };
  }

  // 💊 Medicine (the beans are already charged: the Worker refunds them unless this cures). Settles the pet, then cures
  // the status it's in right now (see cureStatus): a poisoned pet is cleared and its open poisonings end 'cured'; a sick
  // one stops being sick, but a poison still taking hold keeps coming. A pet that looks healthy is refused. A medicine
  // shown on the pet card is its last action; one shown on the store card leaves that line alone. No cooldown.
  async medicate(input: { petId: number; userId: number; firstName: string; card: ActionCard }): Promise<PetMedicateResult> {
    const now = nowSec();
    const living = this.ctx.storage.sql
      .exec<PetRow>(`SELECT * FROM pets WHERE id = ? AND died_at IS NULL`, input.petId)
      .toArray()[0];
    if (!living) {
      return { result: "STALE" };
    }
    const { row, eulogy } = this.settleOne(living, now);
    if (eulogy) {
      return { result: "GONE", eulogy };
    }
    if (!row) {
      return { result: "STALE" };
    }

    const { timeline, cured } = cureStatus({ sickUntil: row.sick_until, poisonAt: row.poison_at }, now);
    if (cured === "healthy") {
      return { result: "HEALTHY", pet: this.status(row) };
    }
    const display = input.card === "pet";
    const updated = this.ctx.storage.sql
      .exec<PetRow>(
        `UPDATE pets SET sick_until = ?, poison_at = ?, last_action = ?, last_action_by = ?, last_action_food = ?,
           last_action_trick = ?
         WHERE id = ?
         RETURNING *`,
        timeline.sickUntil,
        timeline.poisonAt,
        display ? "medicated" : row.last_action,
        display ? input.firstName : row.last_action_by,
        display ? null : row.last_action_food,
        display ? null : row.last_action_trick,
        row.id
      )
      .one();
    let poisoners: { userId: number; firstName: string }[] = [];
    if (cured === "poisoned") {
      poisoners = this.poisoners(row.id, null);
      this.ctx.storage.sql.exec(`UPDATE poisonings SET outcome = 'cured' WHERE pet_id = ? AND outcome IS NULL`, row.id);
    }
    return { result: "CURED", pet: this.status(updated), was: cured, poisoners };
  }

  // The hourly check (see PetComposer.runHourlyCheck). Settles every pet — which is where deaths get
  // noticed if nobody's looked in a while — and returns the eulogies to announce. It posts no warnings.
  async tick(): Promise<PetTickResult> {
    const { rows, eulogies } = this.settle(nowSec());
    return { pets: rows.map((row) => this.status(row)), eulogies };
  }

  // A read-only look at the neediest living pet as of now (lowest food, then lowest mood). Changes
  // nothing: a pet that has died since anyone last looked is skipped, and its death left for the next real
  // lookup (or the hourly check) to record and announce, so the eulogy is never lost.
  async peek(): Promise<PetPeek | null> {
    const now = nowSec();
    const alive = this.livingRows()
      .map((row) => ({ row, ...projectMeters(row, now) }))
      .filter(({ meters, timeline }) => !petFate(meters, timeline))
      .sort((a, b) => a.meters.food - b.meters.food || a.meters.mood - b.meters.mood);
    const neediest = alive[0];
    if (!neediest) {
      return null;
    }
    const { row, meters } = neediest;
    return { name: row.name, species: row.species, emoji: row.emoji, food: meters.food, mood: meters.mood };
  }

  // Called by the hourly check while the "pet" feature is switched off in this chat: stops the clock, so
  // switching a feature off never quietly kills anything. The next settle (with the feature back on)
  // shifts every timestamp forward by however long it was frozen. Hourly granularity means up to an hour
  // of decay can slip in around the switch — not worth more machinery.
  async freeze(): Promise<void> {
    this.ctx.storage.sql.exec(`UPDATE pets SET frozen_at = ? WHERE died_at IS NULL AND frozen_at IS NULL`, nowSec());
  }

  async graveyard(limit: number): Promise<PetGraveyardEntry[]> {
    this.settle(nowSec());
    return this.ctx.storage.sql
      .exec<PetRow>(`SELECT * FROM pets WHERE died_at IS NOT NULL ORDER BY died_at DESC LIMIT ?`, limit)
      .toArray()
      .map((row) => ({
        name: row.name,
        species: row.species,
        emoji: row.emoji,
        adoptedAt: row.adopted_at,
        diedAt: row.died_at!,
        cause: row.cause!,
        tricksKnown: this.knownTricks(row.id).length,
      }));
  }

  // Owner-only (see PetComposer): mercy, or testing. With one living pet the name is optional; with
  // several it has to match one of them (ignoring case — the oldest, if two share it).
  async kill(name?: string): Promise<PetKillResult> {
    const now = nowSec();
    const { rows, eulogies } = this.settle(now);
    const wanted = name?.trim().toLowerCase();
    if (!wanted && rows.length > 1) {
      return { eulogies, needsName: true, pets: rows.map((row) => row.name) };
    }
    const row = wanted ? rows.find((r) => r.name.toLowerCase() === wanted) : rows[0];
    if (!row) {
      return { eulogies, notFound: true };
    }
    this.ctx.storage.sql.exec(`UPDATE pets SET died_at = ?, cause = 'put_down' WHERE id = ?`, now, row.id);
    this.closePoisonings(row.id, "put_down");
    return { eulogies, eulogy: this.eulogy(row.id) };
  }

  // Owner-only: brings the most recent dead pet back at full meters and healthy, in case a bug killed it. No-op if
  // every slot already has a living pet.
  async revive(): Promise<PetStatus | null> {
    const now = nowSec();
    if (this.settle(now).rows.length >= this.fund().slots) {
      return null;
    }
    const revived = this.ctx.storage.sql
      .exec<PetRow>(
        `UPDATE pets SET died_at = NULL, cause = NULL, food = 100, mood = 100, updated_at = ?, food_empty_since = NULL,
           mood_empty_since = NULL, frozen_at = NULL, last_action = NULL, last_action_by = NULL,
           last_action_food = NULL, last_action_trick = NULL, sick_until = NULL, poison_at = NULL
         WHERE id = (SELECT id FROM pets WHERE died_at IS NOT NULL ORDER BY died_at DESC LIMIT 1)
         RETURNING *`,
        now
      )
      .toArray()[0];
    if (revived) {
      // A revived pet starts with a clean record: the poisonings that killed it no longer count, so a later death
      // never blames an earlier poisoner (and Cold Blooded isn't awarded twice for the same death).
      this.ctx.storage.sql.exec(`UPDATE poisonings SET outcome = 'void' WHERE pet_id = ? AND outcome = 'died'`, revived.id);
    }
    return revived ? this.status(revived) : null;
  }

  async fundStatus(): Promise<PetFundStatus> {
    return fundStatus(this.fund(), this.livingCount(nowSec()));
  }

  // A store-page donation (the beans are already charged — see the store API, which refunds them if this
  // refuses). Fills the current goal, and anything past it carries into the next, possibly unlocking more
  // than one slot at once; each part is recorded against the slot it went toward. Refuses outright once
  // every slot is unlocked, or if it's more than every remaining goal still needs.
  async donateToFund(input: { userId: number; firstName: string; amount: number }): Promise<PetFundDonateResult> {
    if (!Number.isInteger(input.amount) || input.amount <= 0) {
      throw new Error(`Bad pet fund donation: ${input.amount}`);
    }
    const now = nowSec();
    let { slots, raised } = this.fund();
    if (slots >= MAX_PET_SLOTS) {
      return { ok: false, reason: "MAXED" };
    }
    // Only the amounts on offer for the goal being funded (see donationOptions), checked here where the tier is known.
    const options = donationOptions(slots);
    if (!options.includes(input.amount)) {
      return { ok: false, reason: "BAD_AMOUNT", options };
    }
    const max = PET_FUND.SLOT_GOALS.slice(slots - 1).reduce((sum, goal) => sum + goal, 0) - raised;
    if (input.amount > max) {
      return { ok: false, reason: "TOO_MUCH", max };
    }

    const unlocked: PetFundUnlock[] = [];
    let left = input.amount;
    while (left > 0 && slots < MAX_PET_SLOTS) {
      const goal = PET_FUND.SLOT_GOALS[slots - 1]!;
      const part = Math.min(left, goal - raised);
      this.ctx.storage.sql.exec(
        `INSERT INTO fund_donations (user_id, first_name, amount, slot, at) VALUES (?, ?, ?, ?, ?)`,
        input.userId,
        input.firstName,
        part,
        slots + 1,
        now
      );
      left -= part;
      raised += part;
      if (raised >= goal) {
        slots += 1;
        raised = 0;
        unlocked.push({ slot: slots, goal, topDonors: this.topDonors(slots) });
      }
    }
    this.ctx.storage.sql.exec(`UPDATE pet_fund SET slots = ?, raised = ? WHERE id = 1`, slots, raised);
    return { ok: true, fund: fundStatus({ slots, raised }, this.livingCount(now)), unlocked };
  }

  // Who gave the most toward one slot, by total, under the name they last gave with. Ties go to whoever
  // gave first.
  private topDonors(slot: number): PetFundUnlock["topDonors"] {
    return this.ctx.storage.sql
      .exec<{ user_id: number; first_name: string; total: number }>(
        `SELECT user_id,
           (SELECT first_name FROM fund_donations AS latest WHERE latest.user_id = d.user_id ORDER BY latest.id DESC LIMIT 1) AS first_name,
           SUM(amount) AS total
         FROM fund_donations AS d
         WHERE slot = ?
         GROUP BY user_id
         ORDER BY total DESC, MIN(id)
         LIMIT ?`,
        slot,
        PET_FUND.TOP_DONORS
      )
      .toArray()
      .map((row) => ({ userId: row.user_id, firstName: row.first_name, amount: row.total }));
  }

  // The museum's "pet:1" backfill (see BACKFILL_SETS in awards.ts). Keys and meanings must match what statUpdates does
  // for live feeds, adoptions, crashes, and donations. A car crash happens during Play, so whoever was playing with the
  // pet is the caretaker whose last play is the moment it died. Founding Donor: the top donor toward each slot that got
  // unlocked (slots 2 up to the chat's current count).
  async awardSummary(): Promise<StatRow[]> {
    const sql = this.ctx.storage.sql;
    const rows: StatRow[] = [];
    for (const row of sql
      .exec<{ user_id: number; first_name: string; feeds: number }>(
        `SELECT user_id, MAX(first_name) AS first_name, SUM(feeds) AS feeds FROM caretakers GROUP BY user_id HAVING SUM(feeds) > 0`
      )
      .toArray()) {
      rows.push({ userId: row.user_id, firstName: row.first_name, key: "feeds", value: row.feeds });
    }
    for (const row of sql
      .exec<{ adopted_by_id: number; adopted_by_name: string }>(`SELECT DISTINCT adopted_by_id, adopted_by_name FROM pets`)
      .toArray()) {
      rows.push({ userId: row.adopted_by_id, firstName: row.adopted_by_name, key: "adopted", value: 1 });
    }
    for (const row of sql
      .exec<{ user_id: number; first_name: string }>(
        `SELECT DISTINCT c.user_id, c.first_name FROM pets p JOIN caretakers c ON c.pet_id = p.id
         WHERE p.cause = 'car_crash' AND c.last_played_at = p.died_at`
      )
      .toArray()) {
      rows.push({ userId: row.user_id, firstName: row.first_name, key: "crashed", value: 1 });
    }
    for (const row of sql
      .exec<{ user_id: number; first_name: string; total: number }>(
        `SELECT user_id, MAX(first_name) AS first_name, SUM(amount) AS total FROM fund_donations GROUP BY user_id`
      )
      .toArray()) {
      rows.push({ userId: row.user_id, firstName: row.first_name, key: "fund_total", value: row.total });
    }
    const { slots } = this.fund();
    for (let slot = 2; slot <= slots; slot++) {
      const top = this.topDonors(slot)[0];
      if (top) {
        rows.push({ userId: top.userId, firstName: top.firstName, key: "fund_top", value: 1 });
      }
    }
    return rows;
  }

  private fund(): { slots: number; raised: number } {
    const row = this.ctx.storage.sql.exec<{ slots: number; raised: number }>(`SELECT slots, raised FROM pet_fund WHERE id = 1`).toArray()[0];
    return row ?? { slots: 1, raised: 0 };
  }

  private livingRows(): PetRow[] {
    return this.ctx.storage.sql.exec<PetRow>(`SELECT * FROM pets WHERE died_at IS NULL ORDER BY adopted_at, id`).toArray();
  }

  // How many pets are alive as of now, without settling anyone: one that has died unnoticed doesn't count,
  // but its death is left for the next settle to record and announce.
  private livingCount(now: number): number {
    return this.livingRows().filter((row) => {
      const { meters, timeline } = projectMeters(row, now);
      return !petFate(meters, timeline);
    }).length;
  }

  // Settles every living pet (see settleOne), oldest first, collecting the eulogies of any that died (in
  // the order they died).
  private settle(now: number): { rows: PetRow[]; eulogies: PetEulogy[] } {
    const rows: PetRow[] = [];
    const eulogies: PetEulogy[] = [];
    for (const living of this.livingRows()) {
      const { row, eulogy } = this.settleOne(living, now);
      if (row) {
        rows.push(row);
      }
      if (eulogy) {
        eulogies.push(eulogy);
      }
    }
    return { rows, eulogies: eulogies.sort((a, b) => a.diedAt - b.diedAt) };
  }

  // Brings one living pet's meters up to `now`, thawing it first if the hourly check froze it. If it died
  // in the meantime, records that (at the moment it actually happened, not now) and returns the eulogy —
  // this is the only place a pet dies on its own. It only ever sees pets with died_at NULL, so each death
  // is recorded, and its eulogy returned, once.
  // The timeline is written back thawed too, and a sickness that has run its course is cleared (the meters are settled
  // past it, so nothing reads it again).
  private settleOne(row: PetRow, now: number): { row: PetRow | null; eulogy?: PetEulogy } {
    const { meters, timeline } = projectMeters(row, now);
    const fate = petFate(meters, timeline);
    const sickUntil = timeline.sickUntil !== null && timeline.sickUntil > meters.at ? timeline.sickUntil : null;

    this.ctx.storage.sql.exec(
      `UPDATE pets SET food = ?, mood = ?, updated_at = ?, food_empty_since = ?, mood_empty_since = ?, frozen_at = NULL,
         died_at = ?, cause = ?, sick_until = ?, poison_at = ?
       WHERE id = ?`,
      meters.food,
      meters.mood,
      meters.at,
      meters.foodEmptySince,
      meters.moodEmptySince,
      fate?.at ?? null,
      fate?.cause ?? null,
      sickUntil,
      timeline.poisonAt,
      row.id
    );

    if (fate) {
      this.closePoisonings(row.id, fate.cause);
      return { row: null, eulogy: this.eulogy(row.id) };
    }
    return {
      row: {
        ...row,
        food: meters.food,
        mood: meters.mood,
        updated_at: meters.at,
        food_empty_since: meters.foodEmptySince,
        mood_empty_since: meters.moodEmptySince,
        frozen_at: null,
        sick_until: sickUntil,
        poison_at: timeline.poisonAt,
      },
    };
  }

  // A pet's death ends its open poisonings: 'died' if the poison killed it, 'void' for any other death.
  private closePoisonings(petId: number, cause: PetDeathCause): void {
    this.ctx.storage.sql.exec(
      `UPDATE poisonings SET outcome = ? WHERE pet_id = ? AND outcome IS NULL`,
      cause === "poisoned" ? "died" : "void",
      petId
    );
  }

  // Who poisoned a pet, by the poisonings with this outcome (null: still open), once each, under the name they last
  // used, in the order they first did it.
  private poisoners(petId: number, outcome: "died" | null): { userId: number; firstName: string }[] {
    return this.ctx.storage.sql
      .exec<{ user_id: number; first_name: string }>(
        `SELECT user_id,
           (SELECT first_name FROM poisonings AS latest WHERE latest.pet_id = p.pet_id AND latest.user_id = p.user_id
            ORDER BY latest.id DESC LIMIT 1) AS first_name
         FROM poisonings AS p
         WHERE pet_id = ? AND outcome IS ?
         GROUP BY user_id
         ORDER BY MIN(id)`,
        petId,
        outcome
      )
      .toArray()
      .map((row) => ({ userId: row.user_id, firstName: row.first_name }));
  }

  private eulogy(petId: number): PetEulogy {
    const row = this.ctx.storage.sql.exec<PetRow>(`SELECT * FROM pets WHERE id = ?`, petId).one();
    const caretakers = this.ctx.storage.sql
      .exec<{ first_name: string; feeds: number; pets: number }>(`SELECT first_name, feeds, pets FROM caretakers WHERE pet_id = ?`, petId)
      .toArray();
    return {
      name: row.name,
      species: row.species,
      emoji: row.emoji,
      adoptedAt: row.adopted_at,
      diedAt: row.died_at!,
      cause: row.cause!,
      threadId: row.thread_id,
      lastFedBy: row.last_fed_by,
      lastFedAt: row.last_fed_at,
      lastPettedBy: row.last_petted_by,
      lastPettedAt: row.last_petted_at,
      lastActionBy: row.last_action_by,
      onlyPetted: caretakers.filter((c) => c.feeds === 0 && c.pets > 0).map((c) => c.first_name),
      onlyFed: caretakers.filter((c) => c.pets === 0 && c.feeds > 0).map((c) => c.first_name),
      tricksKnown: this.knownTricks(petId).length,
      poisonedBy: row.cause === "poisoned" ? this.poisoners(petId, "died") : [],
    };
  }

  // True if it knows PARK_TRICK and either can't drive (CAR_TRICK) or learned to drive afterwards.
  private learnedParkingBeforeDriving(petId: number): boolean {
    const learnedAt = (trick: string) =>
      this.ctx.storage.sql
        .exec<{ learned_at: number }>(`SELECT learned_at FROM pet_tricks WHERE pet_id = ? AND trick = ?`, petId, trick)
        .toArray()[0]?.learned_at;
    const park = learnedAt(PARK_TRICK);
    const drive = learnedAt(CAR_TRICK);
    return park !== undefined && (drive === undefined || drive > park);
  }

  private knownTricks(petId: number): string[] {
    return this.ctx.storage.sql
      .exec<{ trick: string }>(`SELECT trick FROM pet_tricks WHERE pet_id = ?`, petId)
      .toArray()
      .map((row) => row.trick);
  }

  private status(row: PetRow): PetStatus {
    const now = nowSec();
    return toStatusRow(row, this.knownTricks(row.id).length, statusAt(timelineOf(row, now), now));
  }
}

// How far a frozen pet's timestamps move forward (see freeze): however long it has been frozen, so that time doesn't count.
function frozenShift(row: PetRow, now: number): number {
  return row.frozen_at !== null ? now - row.frozen_at : 0;
}

// The pet's status timeline as of `now`, shifted like the meters, so a sickness or a poison taking hold waits out a freeze too.
function timelineOf(row: PetRow, now: number): PetTimeline {
  const shift = frozenShift(row, now);
  return {
    sickUntil: row.sick_until !== null ? row.sick_until + shift : null,
    poisonAt: row.poison_at !== null ? row.poison_at + shift : null,
  };
}

// A living pet's meters as of `now`, and the (shifted) timeline they were advanced through. A frozen pet (see freeze)
// has every timestamp shifted forward by how long it's been frozen first, so the time it spent frozen doesn't count.
function projectMeters(row: PetRow, now: number): { meters: PetMeters; timeline: PetTimeline } {
  const shift = frozenShift(row, now);
  const timeline = timelineOf(row, now);
  const meters = advanceMeters(
    {
      food: row.food,
      mood: row.mood,
      at: row.updated_at + shift,
      foodEmptySince: row.food_empty_since !== null ? row.food_empty_since + shift : null,
      moodEmptySince: row.mood_empty_since !== null ? row.mood_empty_since + shift : null,
    },
    now,
    timeline
  );
  return { meters, timeline };
}

function fundStatus(fund: { slots: number; raised: number }, livingPets: number): PetFundStatus {
  return {
    slots: fund.slots,
    maxSlots: MAX_PET_SLOTS,
    livingPets,
    raised: fund.raised,
    goal: fund.slots < MAX_PET_SLOTS ? (PET_FUND.SLOT_GOALS[fund.slots - 1] ?? null) : null,
  };
}

function toStatusRow(row: PetRow, tricksKnown: number, status: PetStatusId): PetStatus {
  return {
    id: row.id,
    name: row.name,
    species: row.species,
    emoji: row.emoji,
    rarity: row.rarity,
    adoptedByName: row.adopted_by_name,
    adoptedAt: row.adopted_at,
    food: row.food,
    mood: row.mood,
    threadId: row.thread_id,
    lastAction:
      row.last_action && row.last_action_by
        ? { kind: row.last_action, by: row.last_action_by, food: row.last_action_food, trick: row.last_action_trick }
        : null,
    tricksKnown,
    status,
  };
}
