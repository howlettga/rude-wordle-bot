import { DurableObject } from "cloudflare:workers";
import type { Env } from "../main.js";
import {
  FLOUNDER_DAY,
  isFlounderDay,
  seededNormal,
  seededUniform,
  speciesOfTheDay,
  speciesTier,
  storedOrDefaultLocation,
  type GeoLocation,
} from "../fishing-math.js";
import { fishingDayNow } from "../fishing-day.js";
import { nowSec } from "../util.js";
import { STORE_CONFIG, fishPriceIndex, fishPricePerLb, fishSalePrice, saleBonus, isSaleDay, salePrice } from "../store-math.js";
import { COOLER_RATES, GEAR_LINES, ITEMS, STARTER_GEAR, ownedListPrice, type AnglerGear, type GearLine, type ItemId } from "../gear.js";
import { SPOILAGE, freshFood, freshPrice, freshnessOf, spoilAgeDays, type CoolerStep, type FishFreshness } from "../spoilage.js";
import { PLANTS, PLANT_BY_ID } from "../garden-plants.js";
import { GARDEN_CONFIG } from "../garden-math.js";
import { MUSEUM_PERKS, type CaseHolder, type PerkKey } from "../collections.js";
import { chargeFine, fenceDemandFactor, fencePrice, impoundFee, type FineBase } from "../warden-math.js";
import { CREATE_CARDS_TABLE_SQL, latestCard, recordCard, type CardRef } from "./card-registry.js";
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
  | { kind: "fund"; firstName: string; amount: number }
  | { kind: "feed"; firstName: string; pet: string } // label = the pet's name
  | { kind: "donate"; firstName: string; label: string } // label e.g. "32.1 lb pike"
  | { kind: "medicine"; firstName: string; pet: string } // label = the pet's name
  | { kind: "impound"; firstName: string }; // someone paid the release fee and got their gear out of the impound lot

// One public store-page action for the store_activity log (see recordStoreActivity).
export type StoreActivityInput = {
  kind: StoreActivity["kind"];
  userId: number;
  firstName: string;
  label?: string | null;
  amount?: number | null;
  ref?: string | null;
};

export interface StoreCard {
  fish: StoreFishPrice;
  lastActivity: StoreActivity | null;
  sale: boolean; // today is a store sale day (see saleOn)
  demand: { species: string; emoji: string } | null; // today's species of the day (see demandOn), shown on the card
  legendHolder: string | null; // the first name of whoever holds the Hall of Legends case: the card is named after them (see collections.ts)
}

// Today's prices for what the museum's perks change (before any sale): every good's price after its perks (Pond Life takes
// off worms, Mid-Water off the tide chart; see itemPrice), and what the store pays for junk (null until the Junk Drawer
// collection is done).
export interface StorePerkPrices {
  items: Record<ItemId, number>;
  junk: number | null;
}

// Today's garden prices for a chat, after the museum's seed discount and today's sale (what a buy charges).
export interface GardenPrices {
  seeds: Record<string, number>; // what a seed costs now: the list price less the museum's discount, then the sale
  plots: number[]; // by tier; tier 0 is free
  listSeeds: Record<string, number>; // the same before the sale, for the page's strikethrough
  listPlots: number[];
  onSale: boolean;
}

// One piece of produce's worth right now: its freshness, the store's price, and the food a pet gets from it.
export interface ProduceQuote {
  freshness: FishFreshness;
  price: number;
  food: number;
}

export type ProduceSaleResult = { ok: true; amount: number; balance: number };

export type JunkSaleResult =
  | { ok: true; amount: number; balance: number }
  | { ok: false; reason: "NOT_BUYING" };

// Beans the store mints as a reward (see payBounty). source and itemId together are what it's for, paid at most once.
export interface BountyInput {
  userId: number;
  firstName: string;
  source: "tip" | "junk_donation" | "royalty"; // stored; never rename
  itemId: number; // the tip id, or the junk id
  amount: number;
  label: string; // the ledger row's label, e.g. "Tip reward 🫘50"
}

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

// The held goods (ITEMS entries with delivery "inventory"), kept in the items table: the personal inventory. The mustache's
// count lives in the Fishing DO's warden row (an effect), so it isn't stocked here.
export type StockItemId = Extract<ItemId, "worms" | "medicine" | "rat_poison">;
// What buyItem sells: every held good, and the tide chart (delivery "pass": days on the gear row's chart_until).
export type BuyableItemId = StockItemId | "chart";
export type BuyItemResult =
  // count: how many are held now (0 for a pass); until: when the pass runs out now (epoch s), null for a held good. price:
  // what was taken (after perks and any sale); onSale: today's sale applied.
  | { ok: true; item: BuyableItemId; name: string; price: number; balance: number; count: number; until: number | null; onSale: boolean }
  | { ok: false; reason: "CANT_AFFORD"; price: number; balance: number }
  | { ok: false; reason: "LIMIT"; availableAt: number } // epoch s: last_bought_at + everyDays x 86400
  | { ok: false; reason: "FULL"; count: number; maxHeld: number }; // holding maxHeld already

// One row of the personal inventory (see inventory): what's held, and when it was last bought (epoch s, or null).
export type InventoryRow = { count: number; lastBoughtAt: number | null };

// A tap on one of the card's gear buttons. For a rod or boat, the first tap only quotes (CONFIRM), and a
// second tap on the same button within BUY_CONFIRM_SECONDS buys (BOUGHT), so nobody spends hundreds of
// beans by accident and no confirmation message is ever posted. Worms are cheap: one tap buys one.
export type StoreTapResult =
  | { kind: "CONFIRM"; item: StoreItem; name: string; price: number; balance: number }
  | { kind: "BOUGHT"; item: StoreItem; name: string; price: number; balance: number; gear: AnglerGear; onSale: boolean }
  | { kind: "CANT_AFFORD"; item: StoreItem; name: string; price: number; balance: number }
  | { kind: "MAXED"; item: StoreItem; name: string } // already has the top tier, or a full worm can
  | { kind: "FULL"; item: "worms"; worms: number }
  | { kind: "IMPOUNDED"; item: StoreItem; fee: number }; // gear is in the impound lot: nothing is bought or upgraded until it's out

// A buy from the store page (see buyGear), which has its own confirm step, so it never asks for a second tap.
export type StoreBuyResult = Exclude<StoreTapResult, { kind: "CONFIRM" }>;

export const BUY_CONFIRM_SECONDS = 15;

// What a bust's impound did (see impound): whether this person's gear is in the lot now (a bust with no gear above tier 0 impounds
// nothing) and the release fee. A retry of the same arrest reports the lot as it stands.
export interface StoreImpoundResult {
  impounded: boolean;
  fee: number;
}

// Paying the release fee on the store page (see releaseImpound). CANT_AFFORD takes nothing: no partial payment.
export type StoreReleaseResult =
  | { ok: true; fee: number; balance: number }
  | { ok: false; reason: "NOT_IMPOUNDED" }
  | { ok: false; reason: "CANT_AFFORD"; fee: number; balance: number };

// A purchase that isn't gear (a message in a bottle, a pet fund donation), from charge.
// amount is what was actually taken (after any sale discount), so a refund gives back exactly that.
export type StoreChargeResult = { ok: true; balance: number; amount: number } | { ok: false; balance: number; amount: number };

export interface StoreSaleResult {
  amount: number; // everything the sale earned, bonus included
  balance: number;
  bonus: number; // the part of amount a sale bonus added (0 for a plain sale)
}

// Where a fish is sold: the General Store (legal fish), or the black market's fence (poached fish), which pays the store's
// price times a heat factor (heat: the seller's, decayed to now, from the Fishing DO's wardenView) and today's demand.
// Every quote and sale says which: there's no default.
// stolen (fence only): the fish was taken from another angler, which the ledger row keeps for a bust's fine (fencedSinceBust).
export type SaleVenue = { kind: "store" } | { kind: "fence"; heat: number; stolen?: boolean };

// What sell takes: one fish at one venue. A visit to the fence is one fish.
type SellInput = { chatId: number; userId: number; firstName: string; fish: HeldFish & PricedFish; bonus?: number; venue: SaleVenue };

// What a quote needs to know about a fish: what it is, and when it was caught (epoch seconds), for its freshness.
export type PricedFish = { species: string; weight: number; caughtAt: number };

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
      // Gear (see gear.ts): rod and boat tiers by number, and how many worms are left (worms is retired since migration 14:
      // the count is the items table's). No row means starter gear. pending_buys holds a first tap on a gear button until the confirming second tap.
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
      this.ctx.storage.sql.exec(CREATE_CARDS_TABLE_SQL);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (3)`);
    }

    if (version < 4) {
      // The tide chart (see ITEMS.chart in gear.ts): epoch seconds it's good until, NULL if never bought. Kept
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
      // The tip line's rewards (see payBounty; a museum junk donation's reward uses it too): one 'bounty' ledger row per tip (source 'tip', item_id the tip id), so a
      // retried reward can't pay twice.
      this.ctx.storage.sql.exec(`CREATE UNIQUE INDEX idx_ledger_one_bounty ON ledger(source, item_id) WHERE reason = 'bounty'`);
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (10)`);
    }

    if (version < 11) {
      // Coolers (see GEAR_LINES.cooler): the tier on the gear row, and cooler_log, one row per purchase, so a fish's spoil age
      // can weight each stretch by the cooler in force then (see spoilAgeDays). spoilage_since is when spoilage began in this
      // chat: written here once (the settings row exists from migration 5, so a new chat gets it too) and never changed, so
      // fish held at deploy start fresh.
      this.ctx.storage.sql.exec(`ALTER TABLE gear ADD COLUMN cooler INTEGER NOT NULL DEFAULT 0`);
      this.ctx.storage.sql.exec(
        `CREATE TABLE cooler_log (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, tier INTEGER NOT NULL, since INTEGER NOT NULL)`
      );
      this.ctx.storage.sql.exec(`CREATE INDEX idx_cooler_log_user ON cooler_log(user_id, since)`);
      this.ctx.storage.sql.exec(`ALTER TABLE store_settings ADD COLUMN spoilage_since INTEGER`);
      this.ctx.storage.sql.exec(`UPDATE store_settings SET spoilage_since = ?`, nowSec());
      this.ctx.storage.sql.exec(`INSERT INTO _schema_migrations (id) VALUES (11)`);
    }

    if (version < 12) {
      // The /store card's display line: one row per public store-page action (the ledger stays the money fact). Seeded once with
      // the one row the old card() ledger query would have shown, so a chat's card doesn't go blank at deploy.
      const sql = this.ctx.storage.sql;
      sql.exec(
        `CREATE TABLE store_activity (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, user_id INTEGER NOT NULL, first_name TEXT NOT NULL, label TEXT, amount INTEGER, ref TEXT, at INTEGER NOT NULL)`
      );
      const old = sql
        .exec<{ user_id: number; first_name: string; label: string; delta: number; reason: string; source: string }>(
          `SELECT user_id, first_name, label, delta, reason, source FROM ledger l
           WHERE (reason = 'sale' AND source = 'fish')
              OR (reason = 'buy' AND source IN ('rod', 'boat'))
              OR (reason = 'buy' AND source IN ('bottle', 'fund')
                  AND NOT EXISTS (SELECT 1 FROM ledger r WHERE r.reason = 'refund' AND r.item_id = l.id))
           ORDER BY id DESC LIMIT 1`
        )
        .toArray()[0];
      if (old) {
        const kind = old.reason === "sale" ? "sale" : old.source === "bottle" ? "bottle" : old.source === "fund" ? "fund" : "upgrade";
        sql.exec(
          `INSERT INTO store_activity (kind, user_id, first_name, label, amount, ref, at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          kind,
          old.user_id,
          kind === "bottle" ? "" : old.first_name,
          kind === "sale" || kind === "upgrade" ? old.label : null,
          kind === "sale" ? old.delta : kind === "fund" ? -old.delta : null, // a buy's delta is negative
          kind === "upgrade" ? old.source : null,
          nowSec()
        );
      }
      sql.exec(`INSERT INTO _schema_migrations (id) VALUES (12)`);
    }

    if (version < 13) {
      // Held goods (rat poison now; the future personal inventory): one row per person per item.
      const sql = this.ctx.storage.sql;
      sql.exec(
        `CREATE TABLE items (user_id INTEGER NOT NULL, item TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, last_bought_at INTEGER, PRIMARY KEY (user_id, item))`
      );
      sql.exec(`INSERT INTO _schema_migrations (id) VALUES (13)`);
    }

    if (version < 14) {
      // Worms become a held good (ITEMS.worms): each gear.worms > 0 is copied into items, which is the only worm count from now
      // on (see gearOf). gear.worms is retired: left in place and never read or written again, so no data is edited.
      const sql = this.ctx.storage.sql;
      sql.exec(`INSERT INTO items (user_id, item, count) SELECT user_id, 'worms', worms FROM gear WHERE worms > 0`);
      sql.exec(`INSERT INTO _schema_migrations (id) VALUES (14)`);
    }

    if (version < 15) {
      // The impound lot (see impound): one row per person while their gear is towed (fee, since when, the last bust that set it);
      // the gear table keeps the owned tiers, and gearOf shows tier 0 on every line while a row exists. impound_arrests is every
      // arrest id already applied, so a retried settle can't impound again after a release. ledger.stolen is the fence's note of
      // whether the fish was stolen from another angler (NULL on every other row and on fence rows from before), so a bust's
      // fine can count stolen fish at WARDEN.FINE_STOLEN_SHARE (see fencedSinceBust). Existing rows and indexes are untouched.
      const sql = this.ctx.storage.sql;
      sql.exec(`ALTER TABLE ledger ADD COLUMN stolen INTEGER`);
      sql.exec(`CREATE TABLE impound (user_id INTEGER PRIMARY KEY, fee INTEGER NOT NULL, since INTEGER NOT NULL, arrest_id INTEGER NOT NULL)`);
      sql.exec(`CREATE TABLE impound_arrests (arrest_id INTEGER PRIMARY KEY)`);
      sql.exec(`INSERT INTO _schema_migrations (id) VALUES (15)`);
    }

    if (version < 16) {
      // Museum rewards that follow a case's holder (see syncMuseum). case_holders is the store's copy of who holds each Rare
      // Finds and Hall of Legends case (the Museum DO is the source of truth). legend_log is who gets the Hall of Legends royalty
      // from each fishing day on, so a takeover mid-week pays every day to the right person (see settleRoyalties).
      // royalty_paid_through is the last fishing day whose royalty has been paid. Existing rows and indexes are untouched.
      const sql = this.ctx.storage.sql;
      sql.exec(`CREATE TABLE case_holders (item TEXT PRIMARY KEY, collection TEXT NOT NULL, user_id INTEGER NOT NULL, first_name TEXT NOT NULL)`);
      sql.exec(`CREATE TABLE legend_log (from_day INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, first_name TEXT NOT NULL)`);
      sql.exec(`ALTER TABLE store_settings ADD COLUMN royalty_paid_through INTEGER`);
      sql.exec(`INSERT INTO _schema_migrations (id) VALUES (16)`);
    }
  }

  // Every perk the chat's museum has earned so far (the Museum DO is the source of truth; this is the store's copy).
  async setPerks(perks: PerkKey[]): Promise<void> {
    this.insertPerks(perks);
  }

  private insertPerks(perks: PerkKey[]): void {
    const now = nowSec();
    for (const perk of perks) {
      this.ctx.storage.sql.exec(`INSERT INTO store_perks (perk, granted_at) VALUES (?, ?) ON CONFLICT(perk) DO NOTHING`, perk, now);
    }
  }

  // The museum's snapshot: its perks and who holds each case that pays its holder. Idempotent, so the Worker can push it after
  // every donation and whenever the museum opens. The Hall of Legends holder is logged from tomorrow (a takeover today counts
  // from the next sunrise, and the last takeover of a day wins), and only when it's a different person from the latest log row.
  async syncMuseum(input: { perks: PerkKey[]; holders: CaseHolder[] }): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      this.insertPerks(input.perks);
      sql.exec(`DELETE FROM case_holders`);
      for (const holder of input.holders) {
        sql.exec(
          `INSERT INTO case_holders (item, collection, user_id, first_name) VALUES (?, ?, ?, ?)`,
          holder.item,
          holder.collection,
          holder.userId,
          holder.firstName
        );
      }
      const legend = input.holders.find((h) => h.collection === "legends");
      if (!legend) {
        return;
      }
      const latest = sql.exec<{ user_id: number }>(`SELECT user_id FROM legend_log ORDER BY from_day DESC LIMIT 1`).toArray()[0];
      if (latest?.user_id !== legend.userId) {
        sql.exec(
          `INSERT INTO legend_log (from_day, user_id, first_name) VALUES (?, ?, ?)
           ON CONFLICT(from_day) DO UPDATE SET user_id = excluded.user_id, first_name = excluded.first_name`,
          this.dayNumber() + 1,
          legend.userId,
          legend.firstName
        );
      }
    });
  }

  // Pays the Hall of Legends royalty for every fishing day since the last time, lazily: there's no alarm, so the first touch of
  // the store on a new day (any way to see or spend beans calls this first) pays each finished day to whoever held the case from
  // that day on (legend_log). Each day is a 'royalty' bounty whose item id is the day number, so the unique index makes a repeat
  // pay nothing. A quiet chat catches up exactly when someone next touches the store.
  private settleRoyalties(): void {
    this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      const first = sql.exec<{ first: number | null }>(`SELECT MIN(from_day) AS first FROM legend_log`).one().first;
      if (first === null) {
        return;
      }
      const paid = sql.exec<{ through: number | null }>(`SELECT royalty_paid_through AS through FROM store_settings WHERE id = 1`).one().through;
      const today = this.dayNumber();
      for (let day = Math.max((paid ?? first - 1) + 1, first); day <= today; day++) {
        const holder = sql
          .exec<{ user_id: number; first_name: string }>(
            `SELECT user_id, first_name FROM legend_log WHERE from_day <= ? ORDER BY from_day DESC LIMIT 1`,
            day
          )
          .one();
        this.payBountyNow({
          userId: holder.user_id,
          firstName: holder.first_name,
          source: "royalty",
          itemId: day,
          amount: MUSEUM_PERKS.LEGEND_ROYALTY,
          label: "Hall of Legends royalty",
        });
      }
      sql.exec(`UPDATE store_settings SET royalty_paid_through = ? WHERE id = 1`, today);
    });
  }

  // What a cast gets from the museum's perks: Big Game's rare boost (see speciesForWeight), else 1.
  async castPerks(): Promise<{ rareWeight: number }> {
    return { rareWeight: this.hasPerk("rare_boost") ? MUSEUM_PERKS.RARE_WEIGHT : 1 };
  }

  private hasPerk(perk: PerkKey): boolean {
    return this.ctx.storage.sql.exec(`SELECT 1 FROM store_perks WHERE perk = ?`, perk).toArray().length > 0;
  }

  async perkPrices(): Promise<StorePerkPrices> {
    return this.perkPricesNow();
  }

  private perkPricesNow(): StorePerkPrices {
    const items = Object.fromEntries(Object.values(ITEMS).map((def) => [def.id, this.perkedPrice(def.id)])) as Record<ItemId, number>;
    return { items, junk: this.hasPerk("junk_buyer") ? MUSEUM_PERKS.JUNK_PRICE : null };
  }

  // A good's price after the museum's perks, before any sale: the one place perks touch an item's price (Pond Life takes
  // WORM_DISCOUNT off worms, Mid-Water CHART_DISCOUNT off the tide chart).
  private perkedPrice(item: ItemId): number {
    const { price } = ITEMS[item];
    if (item === "worms" && this.hasPerk("pond_life")) {
      return Math.max(1, price - MUSEUM_PERKS.WORM_DISCOUNT);
    }
    if (item === "chart" && this.hasPerk("mid_water")) {
      return Math.max(1, Math.round(price * (1 - MUSEUM_PERKS.CHART_DISCOUNT)));
    }
    return price;
  }

  // What one buy of a good costs right now: its perked price, less today's sale when the good goes on sale. buyItem charges this.
  private itemPrice(chatId: number, item: ItemId): { price: number; onSale: boolean } {
    const onSale = ITEMS[item].onSale && this.saleOn(chatId);
    return { price: salePrice(this.perkedPrice(item), onSale), onSale };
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

  // What seeds and plot tiers cost right now. A seed is its list price less the Harvest Basket's SEED_DISCOUNT (never below 1),
  // then today's sale; a plot tier is its price with the sale. The Store DO prices and charges, so the Garden DO never sees beans.
  async gardenPrices(chatId: number): Promise<GardenPrices> {
    const onSale = this.saleOn(chatId);
    const discount = this.hasPerk("seed_discount") ? MUSEUM_PERKS.SEED_DISCOUNT : 0;
    const listSeeds = Object.fromEntries(PLANTS.map((plant) => [plant.id, Math.max(1, plant.seedPrice - discount)]));
    const listPlots = GARDEN_CONFIG.PLOTS.map((tier) => tier.price);
    const seeds = Object.fromEntries(Object.entries(listSeeds).map(([id, price]) => [id, salePrice(price, onSale)]));
    return { seeds, plots: listPlots.map((price) => salePrice(price, onSale)), listSeeds, listPlots, onSale };
  }

  // What each piece of produce is worth now, for the pantry and for feeding. Spoil age is the same as a fish's (the owner's
  // cooler counts), run through the plant's own keep days. An unknown plant id quotes as rotten and worthless to feed.
  // Community produce sells for COMMUNITY.VALUE_MULTIPLIER times the plant's value; the pet food is the same either way.
  async produceQuotes(userId: number, items: { plant: string; pickedAt: number; community: boolean }[]): Promise<ProduceQuote[]> {
    return this.quoteProduce(userId, items);
  }

  private quoteProduce(userId: number, items: { plant: string; pickedAt: number; community: boolean }[]): ProduceQuote[] {
    const history = items.length > 0 ? this.coolerLogOf(userId) : [];
    const since = items.length > 0 ? this.spoilingSince() : 0;
    const now = nowSec();
    return items.map((item) => {
      const plant = PLANT_BY_ID.get(item.plant);
      const age = spoilAgeDays(item.pickedAt, now, since, history, COOLER_RATES);
      const freshness = freshnessOf(age, plant ? { freshDays: plant.keepDays[0], rottenDays: plant.keepDays[1] } : undefined);
      return {
        freshness,
        price: plant ? freshPrice(plant.value * (item.community ? GARDEN_CONFIG.COMMUNITY.VALUE_MULTIPLIER : 1), freshness) : SPOILAGE.ROTTEN_PRICE,
        food: plant ? freshFood(plant.petFood, freshness) : 0,
      };
    });
  }

  // Pays for a piece of produce the Garden DO has already marked sold: a ledger 'sale' row with source 'produce' and the produce id
  // as item_id, and the payout, in one transaction. A retry of the same piece pays nothing more and reports the first amount.
  async sellProduce(input: { userId: number; firstName: string; produceId: number; plant: string; pickedAt: number; community: boolean }): Promise<ProduceSaleResult> {
    this.settleRoyalties();
    return this.ctx.storage.transactionSync(() => {
      const previous = this.ctx.storage.sql
        .exec<{ delta: number }>(`SELECT delta FROM ledger WHERE reason = 'sale' AND source = 'produce' AND item_id = ?`, input.produceId)
        .toArray()[0];
      if (previous) {
        return { ok: true as const, amount: previous.delta, balance: this.balance(input.userId) };
      }
      const [quote] = this.quoteProduce(input.userId, [{ plant: input.plant, pickedAt: input.pickedAt, community: input.community }]);
      const amount = quote!.price;
      this.ctx.storage.sql.exec(
        `INSERT INTO ledger (user_id, first_name, delta, reason, source, item_id, label) VALUES (?, ?, ?, 'sale', 'produce', ?, ?)`,
        input.userId,
        input.firstName,
        amount,
        input.produceId,
        PLANT_BY_ID.get(input.plant)?.name ?? input.plant
      );
      return { ok: true as const, amount, balance: this.payOut({ userId: input.userId, firstName: input.firstName, amount }) };
    });
  }

  // Whether these produce ids already have their sale row, for a caller whose sellProduce threw (the sale may have committed
  // anyway) to tell what's paid for and what is safe to give back. Read-only.
  async paidForProduce(produceIds: number[]): Promise<number[]> {
    const sql = this.ctx.storage.sql;
    return produceIds.filter((id) => sql.exec(`SELECT 1 FROM ledger WHERE reason = 'sale' AND source = 'produce' AND item_id = ?`, id).toArray().length > 0);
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
    const { fenced, fencedStolen } = reason === "bust" ? this.fencedSinceBust(userId) : { fenced: 0, fencedStolen: 0 };
    const fine = chargeFine({ base: input.base, fenced, fencedStolen, balance });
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

  // Minted beans, not taken from anyone: a correct tip's reward (source 'tip', itemId the tip id) or a new piece of junk
  // for the museum (source 'junk_donation', itemId the junk id). A 'bounty' ledger row and the wallet credited, in one
  // synchronous step. The unique index on (source, item_id) means a retry for the same thing pays nothing more
  // (paid: false). Returns the balance.
  async payBounty(input: BountyInput): Promise<{ paid: boolean; balance: number }> {
    return this.ctx.storage.transactionSync(() => this.payBountyNow(input));
  }

  // payBounty's body, inside its transaction: the ledger row and the wallet credit land together or not at all.
  private payBountyNow(input: BountyInput): { paid: boolean; balance: number } {
    const { userId, amount } = input;
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new Error(`bounty must be a positive integer, got ${amount}`);
    }
    const sql = this.ctx.storage.sql;
    if (sql.exec(`SELECT 1 FROM ledger WHERE reason = 'bounty' AND source = ? AND item_id = ?`, input.source, input.itemId).toArray().length > 0) {
      return { paid: false, balance: this.balance(userId) };
    }
    sql.exec(
      `INSERT INTO ledger (user_id, first_name, delta, reason, source, item_id, label) VALUES (?, ?, ?, 'bounty', ?, ?, ?)`,
      userId,
      input.firstName,
      amount,
      input.source,
      input.itemId,
      input.label
    );
    return { paid: true, balance: this.payOut({ userId, firstName: input.firstName, amount }) };
  }

  // The beans this person got from the fence (each 'fence' row's gross) since their last bust's 'fine' row, or ever: fenced is
  // the poached fish's, which a bust takes back in full, and fencedStolen the stolen fish's, which it takes back at a share
  // (chargeFine). A fence row with a NULL stolen (from before the column) counts as poached.
  private fencedSinceBust(userId: number): { fenced: number; fencedStolen: number } {
    return this.ctx.storage.sql
      .exec<{ fenced: number; fencedStolen: number }>(
        `SELECT COALESCE(SUM(CASE WHEN stolen = 1 THEN 0 ELSE delta END), 0) AS fenced,
                COALESCE(SUM(CASE WHEN stolen = 1 THEN delta ELSE 0 END), 0) AS fencedStolen FROM ledger
         WHERE user_id = ? AND reason = 'fence'
           AND id > COALESCE((SELECT MAX(id) FROM ledger WHERE user_id = ? AND reason = 'fine' AND source = 'bust'), 0)`,
        userId,
        userId
      )
      .one();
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

  // The card's activity line is the latest row of store_activity (written by sellNow, purchase and recordStoreActivity).
  async card(chatId: number): Promise<StoreCard> {
    this.settleRoyalties();
    const row = this.ctx.storage.sql
      .exec<{ kind: StoreActivity["kind"]; first_name: string; label: string | null; amount: number | null; ref: string | null }>(
        `SELECT kind, first_name, label, amount, ref FROM store_activity ORDER BY id DESC LIMIT 1`
      )
      .toArray()[0];
    let lastActivity: StoreActivity | null = null;
    if (row) {
      const firstName = row.first_name;
      const label = row.label ?? "";
      switch (row.kind) {
        case "sale":
          lastActivity = { kind: "sale", firstName, label, amount: row.amount ?? 0 };
          break;
        case "upgrade":
          lastActivity = { kind: "upgrade", firstName, label, line: row.ref as GearLine };
          break;
        case "bottle":
          lastActivity = { kind: "bottle" };
          break;
        case "fund":
          lastActivity = { kind: "fund", firstName, amount: row.amount ?? 0 };
          break;
        case "donate":
          lastActivity = { kind: "donate", firstName, label };
          break;
        case "feed":
        case "medicine":
          lastActivity = { kind: row.kind, firstName, pet: label };
          break;
        case "impound":
          lastActivity = { kind: "impound", firstName };
          break;
      }
    }
    return {
      fish: this.fishPrice(chatId),
      lastActivity,
      sale: this.saleOn(chatId),
      demand: this.demandOn(chatId),
      legendHolder:
        this.ctx.storage.sql
          .exec<{ first_name: string }>(`SELECT first_name FROM case_holders WHERE collection = 'legends' LIMIT 1`)
          .toArray()[0]?.first_name ?? null,
    };
  }

  // The one writer of the card's activity line. The Worker calls it after a bottle, fund donation, page feed, museum donation or
  // medicine succeeded; sellNow and purchase write through insertActivity in the same step as the money.
  async recordStoreActivity(input: StoreActivityInput): Promise<void> {
    this.insertActivity(input);
  }

  private insertActivity(input: StoreActivityInput): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO store_activity (kind, user_id, first_name, label, amount, ref, at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      input.kind,
      input.userId,
      input.kind === "bottle" ? "" : input.firstName,
      input.label ?? null,
      input.amount ?? null,
      input.ref ?? null,
      nowSec()
    );
  }

  // Remembers a newly posted /store card, replacing the last one (older cards are left as they are).
  async recordCard(messageId: number, threadId: number | null): Promise<void> {
    recordCard(this.ctx.storage.sql, { messageId, threadId });
  }

  // The chat's most recent /store card, or null if none has been posted since cards were recorded.
  async latestCard(): Promise<CardRef | null> {
    return latestCard(this.ctx.storage.sql);
  }

  async gear(userId: number): Promise<AnglerGear> {
    this.settleRoyalties();
    return this.gearOf(userId);
  }

  // The gear that works: every line at tier 0 while the person's gear is in the impound lot, else what they own (ownedGearOf).
  // castGear, licenseCasts, the boat, the page's rows and the card's pop-ups all read this, so the lot needs no special case
  // downstream. worms are held goods, not towed.
  private gearOf(userId: number): AnglerGear {
    const owned = this.ownedGearOf(userId);
    return this.impoundOf(userId) ? { ...STARTER_GEAR, worms: owned.worms } : owned;
  }

  // The tiers this person owns, whatever the lot holds. worms is the inventory's count (items), never the retired gear.worms
  // column, so castGear and /fish read held worms.
  private ownedGearOf(userId: number): AnglerGear {
    const row = this.ctx.storage.sql
      .exec<{ rod: number; boat: number; license: number; cooler: number }>(`SELECT rod, boat, license, cooler FROM gear WHERE user_id = ?`, userId)
      .toArray()[0];
    const worms = this.itemCountOf(userId, "worms");
    return row ? { rod: row.rod, boat: row.boat, license: row.license, cooler: row.cooler, worms } : { ...STARTER_GEAR, worms };
  }

  // This person's impound row, or null when their gear is out.
  private impoundOf(userId: number): { fee: number; since: number } | null {
    return (
      this.ctx.storage.sql.exec<{ fee: number; since: number }>(`SELECT fee, since FROM impound WHERE user_id = ?`, userId).toArray()[0] ?? null
    );
  }

  // The impound lot as the page shows it: the release fee, or null when nothing is towed. Read-only. ownedGear is what the
  // lot holds (the tiers they get back), for the gear rows' names.
  async impoundView(userId: number): Promise<{ fee: number; since: number; owned: AnglerGear } | null> {
    const row = this.impoundOf(userId);
    return row ? { ...row, owned: this.ownedGearOf(userId) } : null;
  }

  // A bust impounds all of this person's gear (see WARDEN.IMPOUND and impoundFee): it works as tier 0 until one release fee
  // is paid, the owned tiers staying stored. priors: the bust's p (what the fine and suspension used). Nothing above tier 0:
  // nothing is impounded. Already impounded: the fee becomes the larger of the old and the new, never stacked. The cooler's
  // timeline gets a tier 0 row now (and an owned-tier row at release), so spoilAgeDays needs no special case. Idempotent by
  // arrest id (impound_arrests), like collectFine. One synchronous step.
  async impound(input: { userId: number; arrestId: number; priors: number }): Promise<StoreImpoundResult> {
    return this.ctx.storage.transactionSync(() => this.impoundNow(input));
  }

  private impoundNow(input: { userId: number; arrestId: number; priors: number }): StoreImpoundResult {
    const { userId, arrestId } = input;
    const sql = this.ctx.storage.sql;
    const existing = this.impoundOf(userId);
    if (sql.exec(`SELECT 1 FROM impound_arrests WHERE arrest_id = ?`, arrestId).toArray().length > 0) {
      return { impounded: existing !== null, fee: existing?.fee ?? 0 };
    }
    sql.exec(`INSERT INTO impound_arrests (arrest_id) VALUES (?)`, arrestId);
    const owned = this.ownedGearOf(userId);
    const fee = impoundFee(input.priors, ownedListPrice(owned));
    if (fee <= 0) {
      return { impounded: existing !== null, fee: existing?.fee ?? 0 };
    }
    sql.exec(`DELETE FROM pending_buys WHERE user_id = ?`, userId);
    if (existing) {
      const larger = Math.max(existing.fee, fee);
      sql.exec(`UPDATE impound SET fee = ?, arrest_id = ? WHERE user_id = ?`, larger, arrestId, userId);
      return { impounded: true, fee: larger };
    }
    const now = nowSec();
    sql.exec(`INSERT INTO impound (user_id, fee, since, arrest_id) VALUES (?, ?, ?, ?)`, userId, fee, now, arrestId);
    if (owned.cooler > 0) {
      sql.exec(`INSERT INTO cooler_log (user_id, tier, since) VALUES (?, 0, ?)`, userId, now);
    }
    return { impounded: true, fee };
  }

  // Pays the release fee and gets the gear back: the page's Impound lot row. The ledger row (a 'buy', source 'impound') and the
  // wallet debit, the impound row gone and the cooler's owned tier back on its timeline, all in one step. Short of the fee:
  // CANT_AFFORD and nothing changes.
  async releaseImpound(input: { userId: number; firstName: string }): Promise<StoreReleaseResult> {
    return this.ctx.storage.transactionSync(() => {
      const { userId } = input;
      const row = this.impoundOf(userId);
      if (!row) {
        return { ok: false, reason: "NOT_IMPOUNDED" } as const;
      }
      const charged = this.debit({ userId, firstName: input.firstName, amount: row.fee, source: "impound", label: "Impound lot" });
      if (!charged.ok) {
        return { ok: false, reason: "CANT_AFFORD", fee: row.fee, balance: charged.balance } as const;
      }
      this.clearImpound(userId);
      return { ok: true, fee: row.fee, balance: charged.balance } as const;
    });
  }

  // The owner's /pardon lets the gear out for free. Whether anything was released.
  async pardonImpound(userId: number): Promise<boolean> {
    return this.ctx.storage.transactionSync(() => {
      if (!this.impoundOf(userId)) {
        return false;
      }
      this.clearImpound(userId);
      return true;
    });
  }

  // The gear is out: the row gone, and the cooler's owned tier back on its timeline (if they own one).
  private clearImpound(userId: number): void {
    const sql = this.ctx.storage.sql;
    sql.exec(`DELETE FROM impound WHERE user_id = ?`, userId);
    const { cooler } = this.ownedGearOf(userId);
    if (cooler > 0) {
      sql.exec(`INSERT INTO cooler_log (user_id, tier, since) VALUES (?, ?, ?)`, userId, cooler, nowSec());
    }
  }

  // A tap on a gear button (see StoreTapResult). No await in here, so a double tap can't buy twice or
  // spend beans it doesn't have. A rod or boat tap that isn't confirming a recent first tap only quotes;
  // everything else goes to purchase, which checks the price and balance again, still with no await between.
  async tapGear(input: { chatId: number; userId: number; firstName: string; item: StoreItem }): Promise<StoreTapResult> {
    const now = nowSec();
    const { userId, item } = input;

    if (item !== "worms") {
      const lot = this.impoundOf(userId);
      if (lot) {
        return { kind: "IMPOUNDED", item, fee: lot.fee };
      }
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
    this.settleRoyalties();
    return this.purchase(input);
  }

  // What the next tier of a gear line costs this angler, or MAXED at the top tier.
  private offer(gear: AnglerGear, item: GearLine, onSale: boolean): { kind: "OFFER"; name: string; price: number } | Extract<StoreTapResult, { kind: "MAXED" }> {
    const tiers = GEAR_LINES[item].tiers;
    const next = tiers[gear[item] + 1];
    return next
      ? { kind: "OFFER", name: next.name, price: salePrice(next.price, onSale) }
      : { kind: "MAXED", item, name: tiers[gear[item]]!.name };
  }

  // Buys item now, for tapGear (once confirmed) and buyGear. Synchronous, so nothing can run between reading
  // the gear and balance and writing the purchase. Any half-finished tap on the card is cleared either way. A worm (the old
  // card's Worms button) is a held good: it goes through buyItemNow, the one buy path for goods.
  private purchase(input: { chatId: number; userId: number; firstName: string; item: StoreItem }): StoreBuyResult {
    const { userId, item } = input;
    if (item === "worms") {
      this.ctx.storage.sql.exec(`DELETE FROM pending_buys WHERE user_id = ?`, userId);
      const bought = this.buyItemNow({ ...input, item });
      if (bought.ok) {
        const { name, price, balance, onSale } = bought;
        return { kind: "BOUGHT", item, name, price, balance, gear: this.gearOf(userId), onSale };
      }
      switch (bought.reason) {
        case "FULL":
          return { kind: "FULL", item, worms: bought.count };
        case "CANT_AFFORD":
          return { kind: "CANT_AFFORD", item, name: "Worm", price: bought.price, balance: bought.balance };
        case "LIMIT":
          throw new Error("worms have no buy limit");
      }
    }
    const lot = this.impoundOf(userId);
    if (lot) {
      this.ctx.storage.sql.exec(`DELETE FROM pending_buys WHERE user_id = ?`, userId);
      return { kind: "IMPOUNDED", item, fee: lot.fee };
    }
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
      item,
      name
    );
    const updated: AnglerGear = { ...gear, [item]: gear[item] + 1 };
    this.ctx.storage.sql.exec(
      `INSERT INTO gear (user_id, rod, boat, license, cooler) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET rod = excluded.rod, boat = excluded.boat, license = excluded.license,
         cooler = excluded.cooler`,
      userId,
      updated.rod,
      updated.boat,
      updated.license,
      updated.cooler
    );
    if (item === "rod" || item === "boat") {
      this.insertActivity({ kind: "upgrade", userId, firstName: input.firstName, label: name, ref: item });
    }
    if (item === "cooler") {
      // The cooler's start is the purchase time: it never refreshes a fish already aging (see spoilAgeDays).
      this.ctx.storage.sql.exec(`INSERT INTO cooler_log (user_id, tier, since) VALUES (?, ?, ?)`, userId, updated.cooler, nowSec());
    }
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
    this.settleRoyalties();
    const amount = salePrice(input.amount, input.onSale === true && this.saleOn(input.chatId));
    return this.debit({ ...input, amount });
  }

  // The one buy path for every good the Store DO delivers (see BuyableItemId): a held good ("inventory": the everyDays limit,
  // the maxHeld cap, then count += perBuy and last_bought_at) or the tide chart ("pass": chart_until pushed out by perBuy days
  // from now or from when the current one runs out, whichever is later). The price is itemPrice's (perks, then the sale), the
  // debit is a ledger 'buy' (source: the item's ledgerSource, else its id), and all of it lands in one synchronous step, so
  // a double tap can't pay once and get twice. No store_activity row: goods are on no card.
  async buyItem(input: { chatId: number; userId: number; firstName: string; item: BuyableItemId }): Promise<BuyItemResult> {
    this.settleRoyalties();
    return this.ctx.storage.transactionSync(() => this.buyItemNow(input));
  }

  private buyItemNow(input: { chatId: number; userId: number; firstName: string; item: BuyableItemId }): BuyItemResult {
    const { userId, item } = input;
    const def = ITEMS[item];
    const sql = this.ctx.storage.sql;
    const now = nowSec();
    const { price, onSale } = this.itemPrice(input.chatId, item);
    const debit = () => this.debit({ userId, firstName: input.firstName, amount: price, source: def.ledgerSource ?? item, label: def.name });

    if (def.delivery === "pass") {
      const charged = debit();
      if (!charged.ok) {
        return { ok: false, reason: "CANT_AFFORD", price, balance: charged.balance };
      }
      const until = Math.max(now, this.chartUntilOf(userId) ?? 0) + def.perBuy * 24 * 60 * 60;
      sql.exec(`INSERT INTO gear (user_id, chart_until) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET chart_until = excluded.chart_until`, userId, until);
      return { ok: true, item, name: def.name, price, balance: charged.balance, count: 0, until, onSale };
    }

    const row = this.inventoryRowOf(userId, item as StockItemId); // every BuyableItemId that isn't a pass is a held good
    if (def.everyDays !== null && row.lastBoughtAt !== null) {
      const availableAt = row.lastBoughtAt + def.everyDays * 24 * 60 * 60;
      if (now < availableAt) {
        return { ok: false, reason: "LIMIT", availableAt };
      }
    }
    if (def.maxHeld !== undefined && row.count + def.perBuy > def.maxHeld) {
      return { ok: false, reason: "FULL", count: row.count, maxHeld: def.maxHeld };
    }
    const charged = debit();
    if (!charged.ok) {
      return { ok: false, reason: "CANT_AFFORD", price, balance: charged.balance };
    }
    const count = sql
      .exec<{ count: number }>(
        `INSERT INTO items (user_id, item, count, last_bought_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, item) DO UPDATE SET count = count + excluded.count, last_bought_at = excluded.last_bought_at
         RETURNING count`,
        userId,
        item,
        def.perBuy,
        now
      )
      .one().count;
    return { ok: true, item, name: def.name, price, balance: charged.balance, count, until: null, onSale };
  }

  // This person's whole inventory, one look: every held good with a row (count may be 0), for the page's goods rows. Read-only.
  async inventory(userId: number): Promise<Partial<Record<StockItemId, InventoryRow>>> {
    const rows = this.ctx.storage.sql
      .exec<{ item: StockItemId; count: number; last_bought_at: number | null }>(`SELECT item, count, last_bought_at FROM items WHERE user_id = ?`, userId)
      .toArray();
    return Object.fromEntries(rows.map((r) => [r.item, { count: r.count, lastBoughtAt: r.last_bought_at }]));
  }

  private inventoryRowOf(userId: number, item: StockItemId): InventoryRow {
    const row = this.ctx.storage.sql
      .exec<{ count: number; last_bought_at: number | null }>(`SELECT count, last_bought_at FROM items WHERE user_id = ? AND item = ?`, userId, item)
      .toArray()[0];
    return { count: row?.count ?? 0, lastBoughtAt: row?.last_bought_at ?? null };
  }

  private itemCountOf(userId: number, item: StockItemId): number {
    return this.inventoryRowOf(userId, item).count;
  }

  // How many of a held good this person has.
  async itemCount(userId: number, item: StockItemId): Promise<number> {
    return this.itemCountOf(userId, item);
  }

  // When this person last bought a held good (epoch seconds), or null if they never have. Read-only: for the page's next-buy date.
  async itemLastBought(userId: number, item: StockItemId): Promise<number | null> {
    return this.inventoryRowOf(userId, item).lastBoughtAt;
  }

  // Spends one of a held good (a dose to lace with, a worm on a cast that went through, a medicine dose); false if there is none.
  async useItem(userId: number, item: StockItemId): Promise<boolean> {
    return (
      this.ctx.storage.sql
        .exec(`UPDATE items SET count = count - 1 WHERE user_id = ? AND item = ? AND count > 0 RETURNING count`, userId, item)
        .toArray().length > 0
    );
  }

  // Undoes useItem (a lace or a medicine that failed): gives the one back.
  async giveItemBack(userId: number, item: StockItemId): Promise<void> {
    this.ctx.storage.sql.exec(`UPDATE items SET count = count + 1 WHERE user_id = ? AND item = ?`, userId, item);
  }

  // A bust takes the lot: count = 0 (last_bought_at stays, so the weekly limit still holds). Returns how many were taken.
  async seizeItems(userId: number, item: StockItemId): Promise<number> {
    const taken = this.ctx.storage.sql
      .exec<{ count: number }>(`SELECT count FROM items WHERE user_id = ? AND item = ?`, userId, item)
      .toArray()[0]?.count;
    if (!taken) return 0;
    this.ctx.storage.sql.exec(`UPDATE items SET count = 0 WHERE user_id = ? AND item = ?`, userId, item);
    return taken;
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

  // charge's body, synchronous so buyItem can debit and write in the same step.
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

  // What this fish would sell for right now at the venue (the label on a /fish reply's Sell button, a Stash row), for
  // userId's cooler: freshness is part of the price (see priceOf).
  async quoteFish(chatId: number, userId: number, fish: PricedFish, venue: SaleVenue): Promise<number> {
    this.settleRoyalties();
    return this.priceOf(chatId, userId, venue, fish);
  }

  // quoteFish for a whole bucket or Stash (the page), in the same order, from one look at today's market. Each fish is
  // quoted on its own: at the fence that's a visit at today's demand, and every fish sold steps the demand down (see sell),
  // so fencing several can come to less than the sum of their quotes.
  async quoteFishes(chatId: number, userId: number, fish: PricedFish[], venue: SaleVenue): Promise<number[]> {
    this.settleRoyalties();
    return fish.map((f) => this.priceOf(chatId, userId, venue, f));
  }

  // How fresh each of these catches (by caughtAt, epoch seconds) is for userId's cooler right now, for the page's marks,
  // feeding and donating. The same computation as priceOf's. Read-only.
  async freshness(userId: number, caughtAts: number[]): Promise<FishFreshness[]> {
    return caughtAts.map((caughtAt) => this.freshnessNow(userId, caughtAt));
  }

  // This angler's cooler purchases, oldest first (read-only, for the sim and tests).
  async coolerLog(userId: number): Promise<CoolerStep[]> {
    return this.coolerLogOf(userId);
  }

  private coolerLogOf(userId: number): CoolerStep[] {
    return this.ctx.storage.sql
      .exec<{ tier: number; since: number }>(`SELECT tier, since FROM cooler_log WHERE user_id = ? ORDER BY since, id`, userId)
      .toArray()
      .map((r) => ({ tier: r.tier, since: r.since }));
  }

  // When spoilage began in this chat (epoch seconds): the stored spoilage_since, written once by migration 11. The dev-only
  // SPOILAGE_SINCE_OVERRIDE replaces it when set and numeric (never written), so aging can be tested without waiting days.
  private spoilingSince(): number {
    const override = this.env.SPOILAGE_SINCE_OVERRIDE;
    if (override !== undefined && override.trim() !== "" && Number.isFinite(Number(override))) {
      return Number(override);
    }
    return this.ctx.storage.sql.exec<{ spoilage_since: number | null }>(`SELECT spoilage_since FROM store_settings WHERE id = 1`).one().spoilage_since ?? 0;
  }

  private freshnessNow(userId: number, caughtAt: number): FishFreshness {
    return freshnessOf(spoilAgeDays(caughtAt, nowSec(), this.spoilingSince(), this.coolerLogOf(userId), COOLER_RATES));
  }

  // One fish's price at the venue right now, with its freshness: the one place freshness is applied, for the quoter and
  // sellNow alike. The store's price is scaled by freshness; at the fence that goes through fencePrice (heat and today's
  // demand), except a rotten fish, which pays SPOILAGE.ROTTEN_PRICE flat. The sale bonus is the caller's, on top.
  private priceOf(chatId: number, userId: number, venue: SaleVenue, fish: PricedFish): number {
    const f = this.freshnessNow(userId, fish.caughtAt);
    const price = freshPrice(this.pricer(chatId)(fish), f);
    if (venue.kind === "store") {
      return this.hasPerk("holder_bonus") && this.holdsRareCase(userId) ? Math.round(price * MUSEUM_PERKS.HOLDER_SALE_BONUS) : price;
    }
    return f.band === "rotten" ? SPOILAGE.ROTTEN_PRICE : fencePrice(price, venue.heat, this.fencedToday());
  }

  // Whether this person holds any Rare Finds case (holding more than one doesn't stack).
  private holdsRareCase(userId: number): boolean {
    return (
      this.ctx.storage.sql.exec(`SELECT 1 FROM case_holders WHERE collection = 'rare_finds' AND user_id = ?`, userId).toArray().length > 0
    );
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
    fish: HeldFish & PricedFish;
    bonus?: number;
    venue: SaleVenue;
  }): Promise<StoreSaleResult> {
    this.settleRoyalties();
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

    const price = this.priceOf(input.chatId, input.userId, venue, fish);
    if (venue.kind === "fence") {
      const fencedToday = this.fencedToday();
      sql.exec(
        `INSERT INTO fence_days (day_number, fenced) VALUES (?, ?) ON CONFLICT(day_number) DO UPDATE SET fenced = excluded.fenced`,
        this.dayNumber(),
        fencedToday + 1
      );
    }
    const bonus = saleBonus(price, input.bonus ?? 0);
    const amount = price + bonus;
    sql.exec(
      `INSERT INTO ledger (user_id, first_name, delta, reason, source, item_id, label, stolen) VALUES (?, ?, ?, ?, 'fish', ?, ?, ?)`,
      input.userId,
      input.firstName,
      amount,
      reason,
      fish.id,
      `${fish.weight.toFixed(1)} lb ${fish.species}`,
      venue.kind === "fence" ? (venue.stolen === true ? 1 : 0) : null
    );
    if (venue.kind === "store") {
      this.insertActivity({ kind: "sale", userId: input.userId, firstName: input.firstName, label: `${fish.weight.toFixed(1)} lb ${fish.species}`, amount });
    }
    return { amount, bonus, balance: this.payOut({ userId: input.userId, firstName: input.firstName, amount }) };
  }

  // A wallet's balance and gear, for the private Wallet pop-up.
  async wallet(userId: number): Promise<{ balance: number; gear: AnglerGear }> {
    this.settleRoyalties();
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
  // all day and turns over at sunrise. Without the secret there isn't one, except on Flounder Day (see FLOUNDER_DAY),
  // when it's always flounder.
  private demandOn(chatId: number): { species: string; emoji: string } | null {
    if (isFlounderDay(this.dayNumber())) {
      return { species: FLOUNDER_DAY.SPECIES, emoji: FLOUNDER_DAY.EMOJI };
    }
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
