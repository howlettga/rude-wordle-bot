import { DurableObject } from "cloudflare:workers";
import type { Env } from "../main.js";
import { seededNormal, seededUniform, speciesOfTheDay, speciesTier, storedOrDefaultLocation, type GeoLocation } from "../fishing-math.js";
import { fishingDayNow } from "../fishing-day.js";
import { nowSec } from "../util.js";
import { STORE_CONFIG, fishPriceIndex, fishPricePerLb, fishSalePrice, saleBonus, isSaleDay, salePrice } from "../store-math.js";
import { GEAR_LINES, STARTER_GEAR, TIDE_CHART_ITEM, WORMS, type AnglerGear, type GearLine } from "../gear.js";
import { MUSEUM_PERKS, type PerkKey } from "../collections.js";
import { chargeFine, fenceDemandFactor, fencePrice, type FineBase } from "../warden-math.js";
import type { HeldFish } from "./fishing.js";
import type { StatRow } from "./museum.js";

export interface StoreFishPrice {
  perLb: number;
  yesterdayPerLb: number;
}

// The card's latest-activity line: a sale, someone upgrading their rod or boat (worms and licenses aren't news), a message in a
// bottle going out to sea, which stays anonymous, so it carries no name, or someone chipping in to the pet fund.
export type StoreActivity =
  | { kind: "sale"; firstName: string; label: string; amount: number } // label e.g. "14.2 lb carp"
  | { kind: "upgrade"; firstName: string; label: string; line: GearLine } // label e.g. "Carbon rod"
  | { kind: "bottle" }
  | { kind: "fund"; firstName: string; amount: number };

export interface StoreCard {
  fish: StoreFishPrice;
  lastActivity: StoreActivity | null;
  sale: boolean; // today is a store sale day (see saleOn)
  demand: { species: string; emoji: string } | null; // today's species of the day (see demandOn), shown on the card
  legend: boolean; // the museum's Hall of Legends is complete: a 🦈 in the card's title (see collections.ts)
}

// Today's prices for what the museum's perks change (before any sale): worms, the tide chart, and what the store pays
// for junk (null until the Junk Drawer collection is done).
export interface StorePerkPrices {
  worm: number;
  chart: number;
  junk: number | null;
}

export type JunkSaleResult =
  | { ok: true; amount: number; balance: number }
  | { ok: false; reason: "NOT_BUYING" };

// What a fine is for: a bust (refId: the arrest id) or a false report on the tip line (refId: the tip id).
export type FineReason = "bust" | "false_report";

// One fine, from collectFine (see chargeFine in warden-math.ts for how it's worked out).
export interface StoreFineResult {
  amount: number; // the fine assessed
  paid: number; // taken from the wallet now
  forgiven: number; // what the wallet couldn't cover: never charged, never owed
  balance: number;
}

export type StoreItem = GearLine | "worms";

// A tap on one of the card's gear buttons. For a rod or boat, the first tap only quotes (CONFIRM), and a
// second tap on the same button within BUY_CONFIRM_SECONDS buys (BOUGHT), so nobody spends hundreds of
// beans by accident and no confirmation message is ever posted. Worms are cheap: one tap buys one.
export type StoreTapResult =
  | { kind: "CONFIRM"; item: StoreItem; name: string; price: number; balance: number }
  | { kind: "BOUGHT"; item: StoreItem; name: string; price: number; balance: number; gear: AnglerGear; onSale: boolean }
  | { kind: "CANT_AFFORD"; item: StoreItem; name: string; price: number; balance: number }
  | { kind: "MAXED"; item: StoreItem; name: string } // already has the top tier, or a full worm can
  | { kind: "FULL"; item: "worms"; worms: number };

// A buy from the store page (see buyGear), which has its own confirm step, so it never asks for a second tap.
export type StoreBuyResult = Exclude<StoreTapResult, { kind: "CONFIRM" }>;

export const BUY_CONFIRM_SECONDS = 15;

// A purchase that isn't gear (a message in a bottle, a pet fund donation), from charge.
// amount is what was actually taken (after any sale discount), so a refund gives back exactly that.
export type StoreChargeResult = { ok: true; balance: number; amount: number } | { ok: false; balance: number; amount: number };

// A tide chart bought on the store page (see buyTideChart). until is epoch seconds.
export type TideChartBuyResult = { ok: true; until: number; balance: number } | { ok: false; reason: "CANT_AFFORD"; balance: number };

export interface StoreSaleResult {
  amount: number; // everything the sale earned, bonus included
  balance: number;
  bonus: number; // the part of amount a sale bonus added (0 for a plain sale)
}

// Where a fish is sold: the General Store (legal fish), or the black market's fence (poached fish), which pays the store's
// price times a heat factor (heat: the seller's, decayed to now, from the Fishing DO's wardenView) and today's demand.
// Every quote and sale says which: there's no default.
export type SaleVenue = { kind: "store" } | { kind: "fence"; heat: number };

// What sell takes: one fish at one venue. A visit to the fence is one fish.
type SellInput = { chatId: number; userId: number; firstName: string; fish: HeldFish; bonus?: number; venue: SaleVenue };

// One per chat (idFromName(`store_${chatId}`)): everyone's wallet, and a ledger of every bean in or out.
// Things to sell live with whatever game produced them (fish stay in the Fishing DO, which marks them
// sold); this DO only prices them and pays out. The ledger has one row per sale of a given item (see the
// unique index), so a retried sale can't pay twice. Callers pass chatId because a DO doesn't know the
// name it was created from, and the chat's prices are seeded from it.
export class Store extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.migrate();
  }

  // Same _schema_migrations approach as the Pet and Fishing DOs.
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
        CREATE TABLE wallets (
          user_id INTEGER PRIMARY KEY,
          first_name TEXT NOT NULL,
          balance INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);
      // reason: 'sale', 'buy', or 'refund'. source + item_id say what was sold: ('fish', catch id). A refund's
      // item_id is the ledger id of the buy it gives back (see refund).
      this.ctx.storage.sql.exec(`
        CREATE TABLE ledger (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          first_name TEXT NOT NULL,
          delta INTEGER NOT NULL,
          reason TEXT NOT NULL,
          source TEXT,
          item_id INTEGER,
          label TEXT,
          at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);
      this.ctx.storage.sql.exec(`CREATE UNIQUE INDEX idx_ledger_one_sale ON ledger(source, item_id) WHERE reason = 'sale'`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (1)`);
    }

    if (version < 2) {
      // Gear (see gear.ts): rod and boat tiers by number, and how many worms are left. No row means
      // starter gear. pending_buys holds a first tap on a gear button until the confirming second tap.
      this.ctx.storage.sql.exec(`
        CREATE TABLE gear (
          user_id INTEGER PRIMARY KEY,
          rod INTEGER NOT NULL DEFAULT 0,
          boat INTEGER NOT NULL DEFAULT 0,
          worms INTEGER NOT NULL DEFAULT 0
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE pending_buys (
          user_id INTEGER PRIMARY KEY,
          item TEXT NOT NULL,
          tapped_at INTEGER NOT NULL
        )
      `);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (2)`);
    }

    if (version < 3) {
      // The chat's most recent /store card (one row, replaced by each new card), so a sale or upgrade made in
      // the store page can update that card's activity line. thread_id is NULL outside forum topics.
      this.ctx.storage.sql.exec(`
        CREATE TABLE cards (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          message_id INTEGER NOT NULL,
          thread_id INTEGER,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (3)`);
    }

    if (version < 4) {
      // The tide chart (see TIDE_CHART_ITEM in gear.ts): epoch seconds it's good until, NULL if never bought. Kept
      // with the gear, so a chart bought by someone with starter gear gets a gear row with the starter tiers.
      this.ctx.storage.sql.exec(`ALTER TABLE gear ADD COLUMN chart_until INTEGER`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (4)`);
    }

    if (version < 5) {
      // This chat's location for its sunrise, so the fish price turns over with the fishing day (see fishingDay).
      // A copy of the Fishing DO's: the owner's /setlocation writes both. NULL means the default.
      this.ctx.storage.sql.exec(`
        CREATE TABLE store_settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          lat REAL,
          lon REAL
        )
      `);
      this.ctx.storage.sql.exec(`INSERT INTO store_settings (id) VALUES (1)`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (5)`);
    }

    if (version < 6) {
      // Perks from the museum's finished collections (see collections.ts), written by setPerks when one completes.
      this.ctx.storage.sql.exec(`CREATE TABLE store_perks (perk TEXT PRIMARY KEY, granted_at INTEGER NOT NULL)`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (6)`);
    }

    if (version < 7) {
      // The 📜 license line (see gear.ts), by tier number like the rod and boat. Everyone starts on the Basic license.
      this.ctx.storage.sql.exec(`ALTER TABLE gear ADD COLUMN license INTEGER NOT NULL DEFAULT 0`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (7)`);
    }

    if (version < 8) {
      // The warden's fines (see collectFine). The debts table is retired (migration 8 made it; nothing reads or writes it
      // any more: a fine comes out of the wallet only, never below 0), left in place so no data is edited. A fine is one 'fine' ledger row per (source, item_id): the bust's arrest
      // id or the false report's tip id, so a retried fine charges nothing more. fines keeps each fine's whole result, so
      // a retry can report it exactly (the ledger only has what was paid).
      this.ctx.storage.sql.exec(`CREATE TABLE debts (user_id INTEGER PRIMARY KEY, owed INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
      this.ctx.storage.sql.exec(`CREATE UNIQUE INDEX idx_ledger_one_fine ON ledger(source, item_id) WHERE reason = 'fine'`);
      this.ctx.storage.sql.exec(`
        CREATE TABLE fines (
          reason TEXT NOT NULL,
          ref_id INTEGER NOT NULL,
          user_id INTEGER NOT NULL,
          amount INTEGER NOT NULL,
          paid INTEGER NOT NULL,
          owed INTEGER NOT NULL,
          forgiven INTEGER NOT NULL,
          debt INTEGER NOT NULL,
          at INTEGER NOT NULL,
          PRIMARY KEY (reason, ref_id)
        )
      `);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (8)`);
    }

    if (version < 9) {
      // The black market's fence (see sell). A fenced fish is a 'fence' ledger row (source 'fish', item_id the catch id,
      // delta the gross), one per catch like a sale, so a retried visit can't pay twice. fence_days counts the chat's
      // poached fish fenced each fishing day, which sets the fence's demand: a new day has no row, so it resets at sunrise.
      this.ctx.storage.sql.exec(`CREATE UNIQUE INDEX idx_ledger_one_fence ON ledger(source, item_id) WHERE reason = 'fence'`);
      this.ctx.storage.sql.exec(`CREATE TABLE fence_days (day_number INTEGER PRIMARY KEY, fenced INTEGER NOT NULL)`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (9)`);
    }

    if (version < 10) {
      // The tip line's rewards (see payTipReward): one 'bounty' ledger row per tip (source 'tip', item_id the tip id), so a
      // retried reward can't pay twice.
      this.ctx.storage.sql.exec(`CREATE UNIQUE INDEX idx_ledger_one_bounty ON ledger(source, item_id) WHERE reason = 'bounty'`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (10)`);
    }
  }

  // Every perk the chat's museum has earned so far (the Museum DO is the source of truth; this is the store's copy).
  async setPerks(perks: PerkKey[]): Promise<void> {
    const now = nowSec();
    for (const perk of perks) {
      this.ctx.storage.sql.exec(`INSERT INTO store_perks (perk, granted_at) VALUES (?, ?) ON CONFLICT(perk) DO NOTHING`, perk, now);
    }
  }

  private hasPerk(perk: PerkKey): boolean {
    return this.ctx.storage.sql.exec(`SELECT 1 FROM store_perks WHERE perk = ?`, perk).toArray().length > 0;
  }

  async perkPrices(): Promise<StorePerkPrices> {
    return this.perkPricesNow();
  }

  private perkPricesNow(): StorePerkPrices {
    return {
      worm: Math.max(1, WORMS.price - (this.hasPerk("pond_life") ? MUSEUM_PERKS.WORM_DISCOUNT : 0)),
      chart: this.hasPerk("mid_water")
        ? Math.max(1, Math.round(TIDE_CHART_ITEM.price * (1 - MUSEUM_PERKS.CHART_DISCOUNT)))
        : TIDE_CHART_ITEM.price,
      junk: this.hasPerk("junk_buyer") ? MUSEUM_PERKS.JUNK_PRICE : null,
    };
  }

  // Pays for a piece of junk the Fishing DO has already marked sold, once the museum's Junk Drawer is done. Like
  // sellFish, a retried sale of the same piece pays nothing more. Junk sales never show on the card.
  async sellJunk(input: { userId: number; firstName: string; junkId: number; item: string }): Promise<JunkSaleResult> {
    return this.ctx.storage.transactionSync(() => this.sellJunkNow(input));
  }

  // Which of these pieces of junk already have their sale row, so a caller whose sellJunk call threw (the sale may have
  // committed anyway) can tell which are paid for and which are safe to give back. Read-only.
  async paidForJunk(junkIds: number[]): Promise<number[]> {
    const sql = this.ctx.storage.sql;
    return junkIds.filter((id) => sql.exec(`SELECT 1 FROM ledger WHERE reason = 'sale' AND source = 'junk' AND item_id = ?`, id).toArray().length > 0);
  }

  // sellJunk's body, inside its transaction: a throw midway rolls the row and the payout back together.
  private sellJunkNow(input: { userId: number; firstName: string; junkId: number; item: string }): JunkSaleResult {
    const price = this.perkPricesNow().junk;
    if (price === null) {
      return { ok: false, reason: "NOT_BUYING" };
    }
    const previous = this.ctx.storage.sql
      .exec<{ delta: number }>(`SELECT delta FROM ledger WHERE reason = 'sale' AND source = 'junk' AND item_id = ?`, input.junkId)
      .toArray()[0];
    if (previous) {
      return { ok: true, amount: previous.delta, balance: this.balance(input.userId) };
    }
    this.ctx.storage.sql.exec(
      `INSERT INTO ledger (user_id, first_name, delta, reason, source, item_id, label) VALUES (?, ?, ?, 'sale', 'junk', ?, ?)`,
      input.userId,
      input.firstName,
      price,
      input.junkId,
      input.item
    );
    return { ok: true, amount: price, balance: this.payOut({ ...input, amount: price }) };
  }

  // Puts a sale's beans in the wallet, in the same synchronous step as its ledger row, so nothing can spend them in
  // between: every sale path comes through here. Returns the balance.
  private payOut(input: { userId: number; firstName: string; amount: number }): number {
    return this.ctx.storage.sql
      .exec<{ balance: number }>(
        `INSERT INTO wallets (user_id, first_name, balance) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET first_name = excluded.first_name, balance = balance + excluded.balance,
           updated_at = datetime('now')
         RETURNING balance`,
        input.userId,
        input.firstName,
        input.amount
      )
      .one().balance;
  }

  // Charges a fine: the one way every fine is charged (a bust, a false report). chargeFine works out what it costs from
  // the base, the beans fenced since this person's last bust, and the wallet: the wallet pays what it covers, down to 0
  // and never lower, and the rest is forgiven (no debt). One synchronous step. A retry with the
  // same reason and refId charges nothing more and reports the original fine (with today's balance).
  async collectFine(input: {
    userId: number;
    firstName: string;
    reason: FineReason;
    refId: number;
    base: FineBase;
  }): Promise<StoreFineResult> {
    return this.ctx.storage.transactionSync(() => this.collectFineNow(input));
  }

  // collectFine's body, inside its transaction: the ledger row, the fines row and the wallet land together or not at all.
  private collectFineNow(input: { userId: number; firstName: string; reason: FineReason; refId: number; base: FineBase }): StoreFineResult {
    const { userId, reason, refId } = input;
    const sql = this.ctx.storage.sql;
    const previous = sql
      .exec<{ amount: number; paid: number; forgiven: number }>(
        `SELECT amount, paid, forgiven FROM fines WHERE reason = ? AND ref_id = ?`,
        reason,
        refId
      )
      .toArray()[0];
    if (previous) {
      return { ...previous, balance: this.balance(userId) };
    }

    const balance = this.balance(userId);
    const fenced = reason === "bust" ? this.fencedSinceBust(userId) : 0;
    const fine = chargeFine({ base: input.base, fenced, balance });
    sql.exec(
      `INSERT INTO ledger (user_id, first_name, delta, reason, source, item_id, label) VALUES (?, ?, ?, 'fine', ?, ?, ?)`,
      userId,
      input.firstName,
      -fine.paid,
      reason,
      refId,
      `Fine 🫘${fine.amount}`
    );
    sql.exec(
      `INSERT INTO fines (reason, ref_id, user_id, amount, paid, owed, forgiven, debt, at) VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?)`,
      reason,
      refId,
      userId,
      fine.amount,
      fine.paid,
      fine.forgiven,
      nowSec()
    );
    const newBalance =
      fine.paid > 0
        ? sql
            .exec<{ balance: number }>(
              `UPDATE wallets SET balance = balance - ?, first_name = ?, updated_at = datetime('now') WHERE user_id = ? RETURNING balance`,
              fine.paid,
              input.firstName,
              userId
            )
            .one().balance
        : balance;
    return { amount: fine.amount, paid: fine.paid, forgiven: fine.forgiven, balance: newBalance };
  }

  // Beans collected in fines (what was actually paid, not forgiven), for the museum's crime blotter: from the start of an Eastern
  // month to the start of the next (epoch seconds), and all time. Read-only.
  async finesCollected(fromSec: number, toSec: number): Promise<{ month: number; allTime: number }> {
    return this.ctx.storage.sql
      .exec<{ month: number; allTime: number }>(
        `SELECT COALESCE(SUM(CASE WHEN at >= ? AND at < ? THEN paid ELSE 0 END), 0) AS month, COALESCE(SUM(paid), 0) AS allTime FROM fines`,
        fromSec,
        toSec
      )
      .one();
  }

  // A tipster's reward for a correct tip (WARDEN.TIP.REWARD), minted: it isn't taken from anyone. A 'bounty' ledger row
  // (source 'tip', item_id the tip id) and the wallet credited, in one synchronous step. A retry for the same tip pays
  // nothing more (paid: false). Returns the balance.
  async payTipReward(input: { userId: number; firstName: string; tipId: number; amount: number }): Promise<{ paid: boolean; balance: number }> {
    return this.ctx.storage.transactionSync(() => this.payTipRewardNow(input));
  }

  // payTipReward's body, inside its transaction: the ledger row and the wallet credit land together or not at all.
  private payTipRewardNow(input: { userId: number; firstName: string; tipId: number; amount: number }): { paid: boolean; balance: number } {
    const { userId, amount } = input;
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new Error(`tip reward must be a positive integer, got ${amount}`);
    }
    const sql = this.ctx.storage.sql;
    if (sql.exec(`SELECT 1 FROM ledger WHERE reason = 'bounty' AND source = 'tip' AND item_id = ?`, input.tipId).toArray().length > 0) {
      return { paid: false, balance: this.balance(userId) };
    }
    sql.exec(
      `INSERT INTO ledger (user_id, first_name, delta, reason, source, item_id, label) VALUES (?, ?, ?, 'bounty', 'tip', ?, ?)`,
      userId,
      input.firstName,
      amount,
      input.tipId,
      `Tip reward 🫘${amount}`
    );
    return { paid: true, balance: this.payOut({ userId, firstName: input.firstName, amount }) };
  }

  // The beans this person got from the fence (each 'fence' row's gross) since their last bust's 'fine' row, or ever.
  private fencedSinceBust(userId: number): number {
    return this.ctx.storage.sql
      .exec<{ fenced: number }>(
        `SELECT COALESCE(SUM(delta), 0) AS fenced FROM ledger
         WHERE user_id = ? AND reason = 'fence'
           AND id > COALESCE((SELECT MAX(id) FROM ledger WHERE user_id = ? AND reason = 'fine' AND source = 'bust'), 0)`,
        userId,
        userId
      )
      .one().fenced;
  }

  // The museum's "store:1" backfill (see BACKFILL_SETS in awards.ts), from the ledger and the gear table. Keys and
  // meanings must match what statUpdates does for live sales and buys. A rod or boat counts as bought on sale when it
  // cost less than its list price. Random sells can't be told apart in the ledger, so the Gambler starts from zero.
  async awardSummary(): Promise<StatRow[]> {
    const sql = this.ctx.storage.sql;
    const rows: StatRow[] = [];
    const names = new Map(
      sql.exec<{ user_id: number; first_name: string }>(`SELECT user_id, first_name FROM wallets`).toArray().map((r) => [r.user_id, r.first_name])
    );
    const push = (userId: number, key: string, value: number | null, firstName?: string) => {
      if (value !== null && value > 0) {
        rows.push({ userId, firstName: names.get(userId) ?? firstName ?? "", key, value });
      }
    };
    const sales = sql
      .exec<{ user_id: number; first_name: string; sales: number; earned: number; best: number }>(
        `SELECT user_id, MAX(first_name) AS first_name, COUNT(*) AS sales, SUM(delta) AS earned, MAX(delta) AS best
         FROM ledger WHERE reason = 'sale' AND source = 'fish' GROUP BY user_id`
      )
      .toArray();
    for (const row of sales) {
      push(row.user_id, "sales", row.sales, row.first_name);
      push(row.user_id, "earned", row.earned, row.first_name);
      push(row.user_id, "best_sale", row.best, row.first_name);
    }
    const listPrice = new Map<string, number>();
    for (const line of Object.values(GEAR_LINES)) {
      for (const tier of line.tiers) {
        listPrice.set(tier.name, tier.price);
      }
    }
    const bargains = new Set<number>();
    for (const row of sql
      .exec<{ user_id: number; delta: number; label: string }>(`SELECT user_id, delta, label FROM ledger WHERE reason = 'buy' AND source IN ('rod', 'boat')`)
      .toArray()) {
      const list = listPrice.get(row.label);
      if (list !== undefined && -row.delta < list) {
        bargains.add(row.user_id);
      }
    }
    for (const userId of bargains) {
      push(userId, "bargain", 1);
    }
    for (const row of sql.exec<{ user_id: number }>(`SELECT DISTINCT user_id FROM ledger WHERE reason = 'buy' AND source = 'chart'`).toArray()) {
      push(row.user_id, "chart", 1);
    }
    const thrown = sql
      .exec<{ user_id: number; n: number }>(
        `SELECT user_id, COUNT(*) AS n FROM ledger l WHERE reason = 'buy' AND source = 'bottle'
           AND NOT EXISTS (SELECT 1 FROM ledger r WHERE r.reason = 'refund' AND r.item_id = l.id)
         GROUP BY user_id`
      )
      .toArray();
    for (const row of thrown) {
      push(row.user_id, "bottles_thrown", row.n);
    }
    for (const row of sql.exec<{ user_id: number; rod: number; boat: number }>(`SELECT user_id, rod, boat FROM gear`).toArray()) {
      push(row.user_id, "rod_tier", row.rod);
      push(row.user_id, "boat_tier", row.boat);
    }
    return rows;
  }

  // A bottle or pet fund donation that was refunded (it never went in the water, or the fund refused it; see refund)
  // isn't news.
  async card(chatId: number): Promise<StoreCard> {
    const row = this.ctx.storage.sql
      .exec<{ first_name: string; label: string; delta: number; reason: string; source: string }>(
        `SELECT first_name, label, delta, reason, source FROM ledger l
         WHERE (reason = 'sale' AND source = 'fish')
            OR (reason = 'buy' AND source IN ('rod', 'boat'))
            OR (reason = 'buy' AND source IN ('bottle', 'fund')
                AND NOT EXISTS (SELECT 1 FROM ledger r WHERE r.reason = 'refund' AND r.item_id = l.id))
         ORDER BY id DESC LIMIT 1`
      )
      .toArray()[0];
    const lastActivity: StoreActivity | null = !row
      ? null
      : row.reason === "sale"
        ? { kind: "sale", firstName: row.first_name, label: row.label, amount: row.delta }
        : row.source === "bottle"
          ? { kind: "bottle" }
          : row.source === "fund"
            ? { kind: "fund", firstName: row.first_name, amount: -row.delta } // a buy's delta is negative
            : { kind: "upgrade", firstName: row.first_name, label: row.label, line: row.source as GearLine };
    return {
      fish: this.fishPrice(chatId),
      lastActivity,
      sale: this.saleOn(chatId),
      demand: this.demandOn(chatId),
      legend: this.hasPerk("legend_card"),
    };
  }

  // Remembers a newly posted /store card, replacing the last one (older cards are left as they are).
  async recordCard(messageId: number, threadId: number | null): Promise<void> {
    this.ctx.storage.sql.exec(
      `INSERT INTO cards (id, message_id, thread_id) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET message_id = excluded.message_id, thread_id = excluded.thread_id, updated_at = datetime('now')`,
      messageId,
      threadId
    );
  }

  // The chat's most recent /store card, or null if none has been posted since cards were recorded.
  async latestCard(): Promise<{ messageId: number; threadId: number | null } | null> {
    const row = this.ctx.storage.sql
      .exec<{ message_id: number; thread_id: number | null }>(`SELECT message_id, thread_id FROM cards WHERE id = 1`)
      .toArray()[0];
    return row ? { messageId: row.message_id, threadId: row.thread_id } : null;
  }

  async gear(userId: number): Promise<AnglerGear> {
    return this.gearOf(userId);
  }

  private gearOf(userId: number): AnglerGear {
    const row = this.ctx.storage.sql
      .exec<{ rod: number; boat: number; license: number; worms: number }>(`SELECT rod, boat, license, worms FROM gear WHERE user_id = ?`, userId)
      .toArray()[0];
    return row ? { rod: row.rod, boat: row.boat, license: row.license, worms: row.worms } : { ...STARTER_GEAR };
  }

  // Called after a cast that used a worm went through (not before, so a cast that never happens, like a
  // second /fish today, never costs one).
  async useWorm(userId: number): Promise<void> {
    this.ctx.storage.sql.exec(`UPDATE gear SET worms = worms - 1 WHERE user_id = ? AND worms > 0`, userId);
  }

  // A tap on a gear button (see StoreTapResult). No await in here, so a double tap can't buy twice or
  // spend beans it doesn't have. A rod or boat tap that isn't confirming a recent first tap only quotes;
  // everything else goes to purchase, which checks the price and balance again, still with no await between.
  async tapGear(input: { chatId: number; userId: number; firstName: string; item: StoreItem }): Promise<StoreTapResult> {
    const now = nowSec();
    const { userId, item } = input;

    if (item !== "worms") {
      const offer = this.offer(this.gearOf(userId), item, this.saleOn(input.chatId));
      if (offer.kind !== "OFFER") {
        return offer;
      }
      const { name, price } = offer;
      const balance = this.balance(userId);
      if (balance < price) {
        this.ctx.storage.sql.exec(`DELETE FROM pending_buys WHERE user_id = ?`, userId);
        return { kind: "CANT_AFFORD", item, name, price, balance };
      }
      const pending = this.ctx.storage.sql
        .exec<{ item: string; tapped_at: number }>(`SELECT item, tapped_at FROM pending_buys WHERE user_id = ?`, userId)
        .toArray()[0];
      if (!(pending?.item === item && now - pending.tapped_at <= BUY_CONFIRM_SECONDS)) {
        this.ctx.storage.sql.exec(
          `INSERT INTO pending_buys (user_id, item, tapped_at) VALUES (?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET item = excluded.item, tapped_at = excluded.tapped_at`,
          userId,
          item,
          now
        );
        return { kind: "CONFIRM", item, name, price, balance };
      }
    }

    return this.purchase(input);
  }

  // A buy from the store page: no second tap, since the page asks before it calls this.
  async buyGear(input: { chatId: number; userId: number; firstName: string; item: StoreItem }): Promise<StoreBuyResult> {
    return this.purchase(input);
  }

  // What the next one of item costs this angler, or why there isn't one (top tier, or a full worm can).
  private offer(
    gear: AnglerGear,
    item: StoreItem,
    onSale: boolean
  ): { kind: "OFFER"; name: string; price: number } | Extract<StoreTapResult, { kind: "MAXED" | "FULL" }> {
    if (item === "worms") {
      return gear.worms >= WORMS.maxHeld
        ? { kind: "FULL", item, worms: gear.worms }
        : { kind: "OFFER", name: "Worm", price: salePrice(this.perkPricesNow().worm, onSale) };
    }
    const tiers = GEAR_LINES[item].tiers;
    const next = tiers[gear[item] + 1];
    return next
      ? { kind: "OFFER", name: next.name, price: salePrice(next.price, onSale) }
      : { kind: "MAXED", item, name: tiers[gear[item]]!.name };
  }

  // Buys item now, for tapGear (once confirmed) and buyGear. Synchronous, so nothing can run between reading
  // the gear and balance and writing the purchase. Any half-finished tap on the card is cleared either way.
  private purchase(input: { chatId: number; userId: number; firstName: string; item: StoreItem }): StoreBuyResult {
    const { userId, item } = input;
    const gear = this.gearOf(userId);
    const onSale = this.saleOn(input.chatId);
    const offer = this.offer(gear, item, onSale);
    if (offer.kind !== "OFFER") {
      return offer;
    }
    const { name, price } = offer;

    const balance = this.balance(userId);
    this.ctx.storage.sql.exec(`DELETE FROM pending_buys WHERE user_id = ?`, userId);
    if (balance < price) {
      return { kind: "CANT_AFFORD", item, name, price, balance };
    }
    const newBalance = this.ctx.storage.sql
      .exec<{ balance: number }>(
        `UPDATE wallets SET balance = balance - ?, first_name = ?, updated_at = datetime('now') WHERE user_id = ? RETURNING balance`,
        price,
        input.firstName,
        userId
      )
      .one().balance;
    this.ctx.storage.sql.exec(
      `INSERT INTO ledger (user_id, first_name, delta, reason, source, label) VALUES (?, ?, ?, 'buy', ?, ?)`,
      userId,
      input.firstName,
      -price,
      item === "worms" ? "bait" : item,
      name
    );
    const updated: AnglerGear =
      item === "worms" ? { ...gear, worms: gear.worms + 1 } : { ...gear, [item]: gear[item] + 1 };
    this.ctx.storage.sql.exec(
      `INSERT INTO gear (user_id, rod, boat, license, worms) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET rod = excluded.rod, boat = excluded.boat, license = excluded.license, worms = excluded.worms`,
      userId,
      updated.rod,
      updated.boat,
      updated.license,
      updated.worms
    );
    return { kind: "BOUGHT", item, name, price, balance: newBalance, gear: updated, onSale };
  }

  // Takes amount out of the wallet for something that isn't gear (source says what, e.g. 'bottle'), or refuses if
  // the balance is short. Synchronous inside, so nothing can spend the same beans between the check and the debit.
  // onSale: a purchase today's store sale applies to (a bottle, not a pet fund donation). The result's amount is
  // what was actually taken, which is what a refund must give back.
  async charge(input: {
    chatId: number;
    userId: number;
    firstName: string;
    amount: number;
    source: string;
    label: string;
    onSale?: boolean;
  }): Promise<StoreChargeResult> {
    const amount = salePrice(input.amount, input.onSale === true && this.saleOn(input.chatId));
    return this.debit({ ...input, amount });
  }

  // A tide chart (see TIDE_CHART_ITEM): charges for it and pushes chart_until out by its days, from now or from
  // when the current one runs out, whichever is later. One synchronous step, so a double tap can't pay once and
  // extend twice. Its ledger rows (source 'chart') never show on the card's activity line (see card).
  async buyTideChart(input: { chatId: number; userId: number; firstName: string }): Promise<TideChartBuyResult> {
    const now = nowSec();
    const price = salePrice(this.perkPricesNow().chart, this.saleOn(input.chatId));
    const charged = this.debit({ ...input, amount: price, source: "chart", label: "Tide chart" });
    if (!charged.ok) {
      return { ok: false, reason: "CANT_AFFORD", balance: charged.balance };
    }
    const until = Math.max(now, this.chartUntilOf(input.userId) ?? 0) + TIDE_CHART_ITEM.days * 24 * 60 * 60;
    this.ctx.storage.sql.exec(
      `INSERT INTO gear (user_id, chart_until) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET chart_until = excluded.chart_until`,
      input.userId,
      until
    );
    return { ok: true, until, balance: charged.balance };
  }

  // When this angler's tide chart runs out (epoch seconds, maybe already past), or null if they never bought one.
  async chartUntil(userId: number): Promise<number | null> {
    return this.chartUntilOf(userId);
  }

  private chartUntilOf(userId: number): number | null {
    return (
      this.ctx.storage.sql
        .exec<{ chart_until: number | null }>(`SELECT chart_until FROM gear WHERE user_id = ?`, userId)
        .toArray()[0]?.chart_until ?? null
    );
  }

  // charge's body, synchronous so buyTideChart can debit and write in the same step.
  private debit(input: { userId: number; firstName: string; amount: number; source: string; label: string }): StoreChargeResult {
    const { userId, amount } = input;
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new Error(`charge amount must be a positive integer, got ${amount}`);
    }
    const balance = this.balance(userId);
    if (balance < amount) {
      return { ok: false, balance, amount };
    }
    const newBalance = this.ctx.storage.sql
      .exec<{ balance: number }>(
        `UPDATE wallets SET balance = balance - ?, first_name = ?, updated_at = datetime('now') WHERE user_id = ? RETURNING balance`,
        amount,
        input.firstName,
        userId
      )
      .one().balance;
    this.ctx.storage.sql.exec(
      `INSERT INTO ledger (user_id, first_name, delta, reason, source, label) VALUES (?, ?, ?, 'buy', ?, ?)`,
      userId,
      input.firstName,
      -amount,
      input.source,
      input.label
    );
    return { ok: true, balance: newBalance, amount };
  }

  // Gives back a charge whose purchase didn't go through (e.g. the bottle limit was hit after paying). The refund's
  // item_id points at the most recent matching buy that hasn't been refunded yet, so the card can tell that buy never
  // really happened. Returns the new balance.
  async refund(input: { userId: number; firstName: string; amount: number; source: string; label: string }): Promise<number> {
    const { userId, amount } = input;
    const buy = this.ctx.storage.sql
      .exec<{ id: number }>(
        `SELECT id FROM ledger l
         WHERE user_id = ? AND reason = 'buy' AND source = ? AND delta = ?
           AND NOT EXISTS (SELECT 1 FROM ledger r WHERE r.reason = 'refund' AND r.item_id = l.id)
         ORDER BY id DESC LIMIT 1`,
        userId,
        input.source,
        -amount
      )
      .toArray()[0];
    this.ctx.storage.sql.exec(
      `INSERT INTO ledger (user_id, first_name, delta, reason, source, item_id, label) VALUES (?, ?, ?, 'refund', ?, ?, ?)`,
      userId,
      input.firstName,
      amount,
      input.source,
      buy?.id ?? null,
      input.label
    );
    return this.ctx.storage.sql
      .exec<{ balance: number }>(
        `INSERT INTO wallets (user_id, first_name, balance) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET first_name = excluded.first_name, balance = balance + excluded.balance,
           updated_at = datetime('now')
         RETURNING balance`,
        userId,
        input.firstName,
        amount
      )
      .one().balance;
  }

  // What this fish would sell for right now at the venue (the label on a /fish reply's Sell button, a Stash row).
  async quoteFish(chatId: number, fish: { species: string; weight: number }, venue: SaleVenue): Promise<number> {
    return this.quoter(chatId, venue)(fish);
  }

  // quoteFish for a whole bucket or Stash (the page), in the same order, from one look at today's market. Each fish is
  // quoted on its own: at the fence that's a visit at today's demand, and every fish sold steps the demand down (see sell),
  // so fencing several can come to less than the sum of their quotes.
  async quoteFishes(chatId: number, fish: { species: string; weight: number }[], venue: SaleVenue): Promise<number[]> {
    return fish.map(this.quoter(chatId, venue));
  }

  // One fish's price at the venue right now: the store's pricer, or fencePrice on top of it at today's demand.
  private quoter(chatId: number, venue: SaleVenue): (fish: { species: string; weight: number }) => number {
    const store = this.pricer(chatId);
    if (venue.kind === "store") {
      return store;
    }
    const fencedToday = this.fencedToday();
    return (fish) => fencePrice(store(fish), venue.heat, fencedToday);
  }

  // The fence's demand factor right now (1 until someone in the chat fences a fish today; see fenceDemandFactor).
  async fenceDemand(): Promise<number> {
    return fenceDemandFactor(this.fencedToday());
  }

  // The chat's poached fish fenced this fishing day (it turns over at sunrise, with the fish price).
  private fencedToday(): number {
    return (
      this.ctx.storage.sql.exec<{ fenced: number }>(`SELECT fenced FROM fence_days WHERE day_number = ?`, this.dayNumber()).toArray()[0]
        ?.fenced ?? 0
    );
  }

  // Today's fish prices for this chat as one function: the per-lb price, the hidden dock fee, rarity, and the species
  // of the day, all from a single look at the market. Every quote and sale goes through this.
  private pricer(chatId: number): (fish: { species: string; weight: number }) => number {
    const { perLb } = this.fishPrice(chatId);
    const demand = this.demandOn(chatId);
    return (fish) => fishSalePrice(fish.weight, speciesTier(fish.species), perLb, fish.species === demand?.species);
  }

  // Pays for a fish the Fishing DO has already marked sold, at the venue: the General Store, or the fence (one fish a
  // visit; see sell). bonus is an extra share of the price (the card's random sell passes RANDOM_SELL_BONUS); the
  // result's bonus is how many of the beans it added. The warden's fence roll is the caller's: once per fish fenced.
  async sellFish(input: {
    chatId: number;
    userId: number;
    firstName: string;
    fish: HeldFish;
    bonus?: number;
    venue: SaleVenue;
  }): Promise<StoreSaleResult> {
    return this.sell(input);
  }

  // The one sell path, for both venues. No await in here, so the ledger check, the pricing and the payout can't
  // interleave with another sale. Each fish gets a ledger row of the venue's reason ('sale' at the store, 'fence' at the
  // fence; the unique indexes make each catch pay once), and the total goes through payOut. A fish already
  // paid for at this venue (a retry after the caller lost the reply) pays nothing more and reports its original price. At
  // the fence, fencePrice prices the fish from the store's price, the seller's heat and the chat's demand, and fence_days
  // counts it toward the rest of today's demand. 'fence' rows never show on the card or count toward the store's trophies (see card and
  // awardSummary), and collectFine's "fenced since the last bust" reads them.
  private sell(input: SellInput): StoreSaleResult {
    return this.ctx.storage.transactionSync(() => this.sellNow(input));
  }

  // Which of these catches already have their 'sale' or 'fence' row, so a caller whose sell call threw (the sale may have
  // committed anyway) can tell which fish are paid for and which are safe to give back. Read-only.
  async paidFor(fishIds: number[]): Promise<number[]> {
    const sql = this.ctx.storage.sql;
    return fishIds.filter(
      (id) => sql.exec(`SELECT 1 FROM ledger WHERE reason IN ('sale', 'fence') AND source = 'fish' AND item_id = ?`, id).toArray().length > 0
    );
  }

  // sell's body, inside its transaction: every fish's row, the fence day and the payout land together or not at all.
  private sellNow(input: SellInput): StoreSaleResult {
    const sql = this.ctx.storage.sql;
    const { venue, fish } = input;
    const reason = venue.kind === "store" ? "sale" : "fence";
    const paid = sql
      .exec<{ delta: number }>(`SELECT delta FROM ledger WHERE reason = ? AND source = 'fish' AND item_id = ?`, reason, fish.id)
      .toArray()[0];
    if (paid) {
      // A retry: what the original sale did.
      return { amount: paid.delta, bonus: 0, balance: this.balance(input.userId) };
    }

    let price = this.pricer(input.chatId)(fish);
    if (venue.kind === "fence") {
      const fencedToday = this.fencedToday();
      price = fencePrice(price, venue.heat, fencedToday);
      sql.exec(
        `INSERT INTO fence_days (day_number, fenced) VALUES (?, ?) ON CONFLICT(day_number) DO UPDATE SET fenced = excluded.fenced`,
        this.dayNumber(),
        fencedToday + 1
      );
    }
    const bonus = saleBonus(price, input.bonus ?? 0);
    const amount = price + bonus;
    sql.exec(
      `INSERT INTO ledger (user_id, first_name, delta, reason, source, item_id, label) VALUES (?, ?, ?, ?, 'fish', ?, ?)`,
      input.userId,
      input.firstName,
      amount,
      reason,
      fish.id,
      `${fish.weight.toFixed(1)} lb ${fish.species}`
    );
    return { amount, bonus, balance: this.payOut({ userId: input.userId, firstName: input.firstName, amount }) };
  }

  // A wallet's balance and gear, for the private Wallet pop-up.
  async wallet(userId: number): Promise<{ balance: number; gear: AnglerGear }> {
    return { balance: this.balance(userId), gear: this.gearOf(userId) };
  }

  private balance(userId: number): number {
    return (
      this.ctx.storage.sql.exec<{ balance: number }>(`SELECT balance FROM wallets WHERE user_id = ?`, userId).toArray()[0]?.balance ?? 0
    );
  }

  // The owner's /setlocation (see the Fishing DO's, which it mirrors). null goes back to the default.
  async setLocation(location: GeoLocation | null): Promise<void> {
    this.ctx.storage.sql.exec(`UPDATE store_settings SET lat = ?, lon = ? WHERE id = 1`, location?.lat ?? null, location?.lon ?? null);
  }

  // Today's fishing day at this chat's location (it turns over at sunrise; see fishingDay).
  private dayNumber(): number {
    const stored = this.ctx.storage.sql.exec<{ lat: number | null; lon: number | null }>(`SELECT lat, lon FROM store_settings WHERE id = 1`).one();
    return fishingDayNow(storedOrDefaultLocation(stored, this.env)).dayNumber;
  }

  // Whether today is a sale day in this chat: about 1 day in SALE_EVERY_DAYS, seeded from the secret like the tide,
  // so it's the same all day and can't be predicted from the source code. Without the secret, never.
  private saleOn(chatId: number): boolean {
    const roll = this.dailyRoll(chatId, "sale");
    return roll !== null && isSaleDay(roll);
  }

  // Today's species of the day in this chat (see DEMAND_SPECIES), seeded like the sale and the tide, so it's the same
  // all day and turns over at sunrise. Without the secret there isn't one.
  private demandOn(chatId: number): { species: string; emoji: string } | null {
    const roll = this.dailyRoll(chatId, "demand");
    return roll === null ? null : speciesOfTheDay(roll);
  }

  // A uniform roll in (0, 1) for this chat and today's fishing day, one per salt ("sale", "demand"): seeded from
  // TIDE_SECRET, so it's the same all day and can't be predicted from the source code. null without the secret.
  private dailyRoll(chatId: number, salt: string): number | null {
    const secret = this.env.TIDE_SECRET;
    return secret ? seededUniform(`${secret}:${salt}:${chatId}:${this.dayNumber()}`) : null;
  }

  private fishPrice(chatId: number): StoreFishPrice {
    const dayNumber = this.dayNumber();
    return {
      perLb: fishPricePerLb(this.fishPriceIndex(chatId, dayNumber)),
      yesterdayPerLb: fishPricePerLb(this.fishPriceIndex(chatId, dayNumber - 1)),
    };
  }

  // Nothing stored: a day's index is just PRICE_WINDOW_DAYS hashes, like the tide. Without the secret,
  // prices stay flat rather than becoming predictable from the source code.
  private fishPriceIndex(chatId: number, dayNumber: number): number {
    const secret = this.env.TIDE_SECRET;
    if (!secret) {
      return 1;
    }
    const normals: number[] = [];
    for (let day = dayNumber - STORE_CONFIG.PRICE_WINDOW_DAYS + 1; day <= dayNumber; day++) {
      normals.push(seededNormal(`${secret}:fish-price:${chatId}:${day}`));
    }
    return fishPriceIndex(normals);
  }
}
