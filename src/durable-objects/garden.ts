import { DurableObject } from "cloudflare:workers";
import type { Env } from "../main.js";
import { storedOrDefaultLocation, type GeoLocation } from "../fishing-math.js";
import { fishingDayNow } from "../fishing-day.js";
import { nowSec } from "../util.js";
import { PLANT_BY_ID, type PlantType, type Season } from "../garden-plants.js";
import {
  GARDEN_CONFIG,
  advanceTile,
  canPlant,
  harvestTile,
  nextPlot,
  plantTile,
  plotSize,
  seasonAt,
  tileView,
  waterTile,
  type TileRow,
  type TileState,
} from "../garden-math.js";

export interface GardenTileView {
  idx: number;
  plant: string;
  name: string;
  emoji: string;
  state: TileState;
  stage: number;
  moisture: number;
  progress: number;
}

export interface GardenView {
  tier: number;
  size: number;
  tiles: GardenTileView[]; // planted tiles only; empty soil is any idx in [0, size*size) not listed
  seeds: { plant: string; count: number }[]; // count > 0 only
  produce: { id: number; plant: string; pickedAt: number }[]; // status 'held', oldest first
  season: Season;
  canShare: boolean;
  newlyDead: number; // tiles that died since last reported (then marked reported)
}

export type ProduceUse = "sold" | "eaten" | "donated";

type TileDbRow = {
  idx: number;
  plant: string;
  planted_at: number;
  growth: number;
  dry: number;
  harvests: number;
  dead: number;
  dead_reported: number;
  updated_at: number;
};

// One garden per chat: every player's plot, tiles, held seeds and pantry of picked produce. It holds what the garden
// produces; the Store DO prices and pays (the same split as Fishing's fish). Tiles are brought up to date lazily from their
// stored timestamps on every read, using garden-math (nothing here decides growth). Callers pass the player's first name
// because a DO doesn't know it, and so the harvest log can name them without asking anyone.
export class Garden extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.migrate();
  }

  // Same _schema_migrations approach as the Store and Museum DOs.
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
      // settings: the chat's location (null falls back to the default), for the seasons and the fishing day shares use.
      // plots.tier: an index into GARDEN_CONFIG.PLOTS. tiles: one row per planted tile (idx runs row by row), kept up to date
      // lazily; dead_reported is for the one-time "you lost a plant" note. produce.status: held, sold, eaten or donated.
      // harvest_log: one row per harvest, for the monthly award and the title. shares.day: the fishing day of the last share.
      sql.exec(`
        CREATE TABLE settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          lat REAL,
          lon REAL
        )
      `);
      sql.exec(`INSERT INTO settings (id) VALUES (1)`);
      sql.exec(`CREATE TABLE people (user_id INTEGER PRIMARY KEY, first_name TEXT NOT NULL)`);
      sql.exec(`CREATE TABLE plots (user_id INTEGER PRIMARY KEY, tier INTEGER NOT NULL DEFAULT 0)`);
      sql.exec(`
        CREATE TABLE tiles (
          user_id INTEGER NOT NULL,
          idx INTEGER NOT NULL,
          plant TEXT NOT NULL,
          planted_at INTEGER NOT NULL,
          growth REAL NOT NULL,
          dry REAL NOT NULL,
          harvests INTEGER NOT NULL DEFAULT 0,
          dead INTEGER NOT NULL DEFAULT 0,
          dead_reported INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, idx)
        )
      `);
      sql.exec(`
        CREATE TABLE seeds (
          user_id INTEGER NOT NULL,
          plant TEXT NOT NULL,
          count INTEGER NOT NULL,
          PRIMARY KEY (user_id, plant)
        )
      `);
      sql.exec(`
        CREATE TABLE produce (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          plant TEXT NOT NULL,
          picked_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'held'
        )
      `);
      sql.exec(`CREATE INDEX idx_produce_user ON produce(user_id, status)`);
      sql.exec(`
        CREATE TABLE harvest_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          first_name TEXT NOT NULL,
          plant TEXT NOT NULL,
          count INTEGER NOT NULL,
          at INTEGER NOT NULL
        )
      `);
      sql.exec(`CREATE INDEX idx_harvest_log_at ON harvest_log(at)`);
      sql.exec(`CREATE TABLE shares (user_id INTEGER PRIMARY KEY, day INTEGER NOT NULL)`);
      sql.exec(`INSERT INTO _schema_migrations (id) VALUES (1)`);
    }
  }

  // The owner's /setlocation (see the Store DO's, which it mirrors). null goes back to the default.
  async setLocation(location: GeoLocation | null): Promise<void> {
    this.ctx.storage.sql.exec(`UPDATE settings SET lat = ?, lon = ? WHERE id = 1`, location?.lat ?? null, location?.lon ?? null);
  }

  private location(): GeoLocation {
    const stored = this.ctx.storage.sql.exec<{ lat: number | null; lon: number | null }>(`SELECT lat, lon FROM settings WHERE id = 1`).one();
    return storedOrDefaultLocation(stored, this.env);
  }

  // Today's fishing day at this chat's location (it turns over at sunrise; see fishingDay).
  private dayNumber(): number {
    return fishingDayNow(this.location()).dayNumber;
  }

  private remember(userId: number, firstName: string): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO people (user_id, first_name) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET first_name = excluded.first_name`,
      userId,
      firstName
    );
  }

  private tierOf(userId: number): number {
    return this.ctx.storage.sql.exec<{ tier: number }>(`SELECT tier FROM plots WHERE user_id = ?`, userId).toArray()[0]?.tier ?? 0;
  }

  private rowOf(r: TileDbRow): TileRow {
    return { plant: r.plant, plantedAt: r.planted_at, growth: r.growth, dry: r.dry, harvests: r.harvests, dead: r.dead === 1, updatedAt: r.updated_at };
  }

  private writeTile(userId: number, idx: number, row: TileRow): void {
    this.ctx.storage.sql.exec(
      `UPDATE tiles SET growth = ?, dry = ?, harvests = ?, dead = ?, updated_at = ? WHERE user_id = ? AND idx = ?`,
      row.growth,
      row.dry,
      row.harvests,
      row.dead ? 1 : 0,
      row.updatedAt,
      userId,
      idx
    );
  }

  // Every planted tile of one player, brought up to date to now and written back. A row whose plant id is no longer in the
  // catalog is left alone and skipped (ids are never removed, so this is only a guard).
  private currentTiles(userId: number, now: number, lat: number): { idx: number; row: TileRow; plant: PlantType; reported: boolean }[] {
    const rows = this.ctx.storage.sql.exec<TileDbRow>(`SELECT * FROM tiles WHERE user_id = ? ORDER BY idx`, userId).toArray();
    const out: { idx: number; row: TileRow; plant: PlantType; reported: boolean }[] = [];
    for (const r of rows) {
      const plant = PLANT_BY_ID.get(r.plant);
      if (!plant) continue;
      const row = advanceTile(this.rowOf(r), plant, now, lat);
      if (row.updatedAt !== r.updated_at || row.dead !== (r.dead === 1)) this.writeTile(userId, r.idx, row);
      out.push({ idx: r.idx, row, plant, reported: r.dead_reported === 1 });
    }
    return out;
  }

  // The caller's whole garden, every tile up to date. newlyDead counts tiles that are dead and not yet reported, then marks
  // them reported, so the Brown Thumb trophy is told about each loss once.
  async view(userId: number, firstName: string): Promise<GardenView> {
    return this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      const now = nowSec();
      const { lat } = this.location();
      this.remember(userId, firstName);
      const tier = this.tierOf(userId);
      const planted = this.currentTiles(userId, now, lat);
      const tiles: GardenTileView[] = planted.map(({ idx, row, plant }) => ({ idx, plant: plant.id, name: plant.name, ...tileView(row, plant, now, lat) }));
      const unreported = planted.filter((t) => t.row.dead && !t.reported);
      if (unreported.length > 0) sql.exec(`UPDATE tiles SET dead_reported = 1 WHERE user_id = ? AND dead = 1 AND dead_reported = 0`, userId);
      const seeds = sql
        .exec<{ plant: string; count: number }>(`SELECT plant, count FROM seeds WHERE user_id = ? AND count > 0 ORDER BY plant`, userId)
        .toArray();
      const produce = sql
        .exec<{ id: number; plant: string; picked_at: number }>(
          `SELECT id, plant, picked_at FROM produce WHERE user_id = ? AND status = 'held' ORDER BY picked_at ASC, id ASC`,
          userId
        )
        .toArray()
        .map((p) => ({ id: p.id, plant: p.plant, pickedAt: p.picked_at }));
      return {
        tier,
        size: plotSize(tier),
        tiles,
        seeds,
        produce,
        season: seasonAt(now, lat),
        canShare: this.canShareOn(userId),
        newlyDead: unreported.length,
      };
    });
  }

  private canShareOn(userId: number): boolean {
    const last = this.ctx.storage.sql.exec<{ day: number }>(`SELECT day FROM shares WHERE user_id = ?`, userId).toArray()[0]?.day;
    return last === undefined || this.dayNumber() - last >= GARDEN_CONFIG.SHARE_EVERY_DAYS;
  }

  // Seeds held per plant, capped at SEED_MAX_HELD. A plant you can't plant right now can't be bought either.
  async addSeeds(input: {
    userId: number;
    firstName: string;
    plant: string;
    count: number;
  }): Promise<{ ok: true } | { ok: false; reason: "TOO_MANY" | "OUT_OF_SEASON" | "UNKNOWN" }> {
    return this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      const plant = PLANT_BY_ID.get(input.plant);
      if (!plant || !Number.isInteger(input.count) || input.count < 1) return { ok: false, reason: "UNKNOWN" } as const;
      if (!canPlant(plant, nowSec(), this.location().lat)) return { ok: false, reason: "OUT_OF_SEASON" } as const;
      const held = sql.exec<{ count: number }>(`SELECT count FROM seeds WHERE user_id = ? AND plant = ?`, input.userId, plant.id).toArray()[0]?.count ?? 0;
      if (held + input.count > GARDEN_CONFIG.SEED_MAX_HELD) return { ok: false, reason: "TOO_MANY" } as const;
      this.remember(input.userId, input.firstName);
      sql.exec(
        `INSERT INTO seeds (user_id, plant, count) VALUES (?, ?, ?) ON CONFLICT(user_id, plant) DO UPDATE SET count = count + excluded.count`,
        input.userId,
        plant.id,
        input.count
      );
      return { ok: true } as const;
    });
  }

  // Only the next tier (the Store DO has already charged for it).
  async upgradePlot(input: { userId: number; toTier: number }): Promise<{ ok: true; tier: number } | { ok: false; reason: "NOT_NEXT" }> {
    return this.ctx.storage.transactionSync(() => {
      const tier = this.tierOf(input.userId);
      const next = nextPlot(tier);
      if (!next || input.toTier !== next.tier) return { ok: false, reason: "NOT_NEXT" } as const;
      // Tiles are numbered row by row, so a wider plot moves every tile below the first row to keep its row and column
      // (on a 3x3, idx 3 is row 1 col 0; on a 4x4 that's idx 4). Highest first, so no tile lands on one not yet moved.
      const oldSize = plotSize(tier);
      const rows = this.ctx.storage.sql
        .exec<{ idx: number }>(`SELECT idx FROM tiles WHERE user_id = ? ORDER BY idx DESC`, input.userId)
        .toArray();
      for (const { idx } of rows) {
        const moved = Math.floor(idx / oldSize) * next.size + (idx % oldSize);
        if (moved !== idx) {
          this.ctx.storage.sql.exec(`UPDATE tiles SET idx = ? WHERE user_id = ? AND idx = ?`, moved, input.userId, idx);
        }
      }
      this.ctx.storage.sql.exec(
        `INSERT INTO plots (user_id, tier) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET tier = excluded.tier`,
        input.userId,
        next.tier
      );
      return { ok: true, tier: next.tier } as const;
    });
  }

  async plant(input: {
    userId: number;
    firstName: string;
    idx: number;
    plant: string;
  }): Promise<{ ok: true } | { ok: false; reason: "OCCUPIED" | "NO_SEED" | "OUT_OF_SEASON" | "OFF_PLOT" | "UNKNOWN" }> {
    return this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      const plant = PLANT_BY_ID.get(input.plant);
      if (!plant) return { ok: false, reason: "UNKNOWN" } as const;
      const size = plotSize(this.tierOf(input.userId));
      if (!Number.isInteger(input.idx) || input.idx < 0 || input.idx >= size * size) return { ok: false, reason: "OFF_PLOT" } as const;
      // A dead plant still occupies its tile until it's cleared.
      if (sql.exec(`SELECT 1 FROM tiles WHERE user_id = ? AND idx = ?`, input.userId, input.idx).toArray().length > 0) {
        return { ok: false, reason: "OCCUPIED" } as const;
      }
      const now = nowSec();
      if (!canPlant(plant, now, this.location().lat)) return { ok: false, reason: "OUT_OF_SEASON" } as const;
      const held = sql.exec<{ count: number }>(`SELECT count FROM seeds WHERE user_id = ? AND plant = ?`, input.userId, plant.id).toArray()[0]?.count ?? 0;
      if (held < 1) return { ok: false, reason: "NO_SEED" } as const;
      this.remember(input.userId, input.firstName);
      sql.exec(`UPDATE seeds SET count = count - 1 WHERE user_id = ? AND plant = ?`, input.userId, plant.id);
      const row = plantTile(plant.id, now);
      sql.exec(
        `INSERT INTO tiles (user_id, idx, plant, planted_at, growth, dry, harvests, dead, dead_reported, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`,
        input.userId,
        input.idx,
        plant.id,
        row.plantedAt,
        row.growth,
        row.dry,
        row.harvests,
        row.updatedAt
      );
      return { ok: true } as const;
    });
  }

  // Waters the living planted tiles among idxs (each counted once). Dead tiles and empty soil don't count.
  async water(input: { userId: number; idxs: number[] }): Promise<{ watered: number }> {
    return this.ctx.storage.transactionSync(() => {
      const now = nowSec();
      const { lat } = this.location();
      const want = new Set(input.idxs);
      let watered = 0;
      for (const tile of this.currentTiles(input.userId, now, lat)) {
        if (!want.has(tile.idx) || tile.row.dead) continue;
        this.writeTile(input.userId, tile.idx, waterTile(tile.row, tile.plant, now, lat));
        watered++;
      }
      return { watered };
    });
  }

  // Picks a ripe plant: one produce row per piece and one harvest_log row. The count is rolled with Math.random. A decorative
  // plant never ripens, so it's NOT_RIPE.
  async harvest(input: {
    userId: number;
    firstName: string;
    idx: number;
  }): Promise<{ ok: true; plant: string; count: number; produceIds: number[] } | { ok: false; reason: "NOT_RIPE" | "EMPTY" }> {
    return this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      const now = nowSec();
      const { lat } = this.location();
      const tile = this.currentTiles(input.userId, now, lat).find((t) => t.idx === input.idx);
      if (!tile) return { ok: false, reason: "EMPTY" } as const;
      if (tileView(tile.row, tile.plant, now, lat).state !== "ripe") return { ok: false, reason: "NOT_RIPE" } as const;
      const { count, row } = harvestTile(tile.row, tile.plant, Math.random);
      if (row) this.writeTile(input.userId, tile.idx, { ...row, updatedAt: now });
      else sql.exec(`DELETE FROM tiles WHERE user_id = ? AND idx = ?`, input.userId, tile.idx);
      this.remember(input.userId, input.firstName);
      const produceIds: number[] = [];
      for (let i = 0; i < count; i++) {
        const id = sql
          .exec<{ id: number }>(`INSERT INTO produce (user_id, plant, picked_at) VALUES (?, ?, ?) RETURNING id`, input.userId, tile.plant.id, now)
          .one().id;
        produceIds.push(id);
      }
      sql.exec(`INSERT INTO harvest_log (user_id, first_name, plant, count, at) VALUES (?, ?, ?, ?, ?)`, input.userId, input.firstName, tile.plant.id, count, now);
      return { ok: true, plant: tile.plant.id, count, produceIds } as const;
    });
  }

  // Pulls up whatever is on the tile (a living plant, a dead one, a spent one).
  async clear(input: { userId: number; idx: number }): Promise<{ ok: true; plant: string } | { ok: false; reason: "EMPTY" }> {
    return this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      const found = sql.exec<{ plant: string }>(`SELECT plant FROM tiles WHERE user_id = ? AND idx = ?`, input.userId, input.idx).toArray()[0];
      if (!found) return { ok: false, reason: "EMPTY" } as const;
      sql.exec(`DELETE FROM tiles WHERE user_id = ? AND idx = ?`, input.userId, input.idx);
      return { ok: true, plant: found.plant } as const;
    });
  }

  // Takes one held piece of produce out of the pantry to be sold, eaten or donated (the caller gives it back with
  // returnProduce if what came next failed). GONE: it was already used.
  async takeProduce(input: {
    userId: number;
    produceId: number;
    use: ProduceUse;
  }): Promise<{ ok: true; produce: { id: number; plant: string; pickedAt: number } } | { ok: false; reason: "NOT_YOURS" | "GONE" }> {
    return this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      const found = sql
        .exec<{ id: number; user_id: number; plant: string; picked_at: number; status: string }>(`SELECT * FROM produce WHERE id = ?`, input.produceId)
        .toArray()[0];
      if (!found || found.user_id !== input.userId) return { ok: false, reason: "NOT_YOURS" } as const;
      if (found.status !== "held") return { ok: false, reason: "GONE" } as const;
      sql.exec(`UPDATE produce SET status = ? WHERE id = ?`, input.use, input.produceId);
      return { ok: true, produce: { id: found.id, plant: found.plant, pickedAt: found.picked_at } } as const;
    });
  }

  // Back to 'held' from sold, eaten or donated.
  async returnProduce(produceId: number): Promise<void> {
    this.ctx.storage.sql.exec(`UPDATE produce SET status = 'held' WHERE id = ? AND status <> 'held'`, produceId);
  }

  // Records a share for today's fishing day, at most once per SHARE_EVERY_DAYS fishing days per person.
  async markShared(userId: number): Promise<{ ok: true } | { ok: false; reason: "TOO_SOON" }> {
    return this.ctx.storage.transactionSync(() => {
      if (!this.canShareOn(userId)) return { ok: false, reason: "TOO_SOON" } as const;
      this.ctx.storage.sql.exec(
        `INSERT INTO shares (user_id, day) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET day = excluded.day`,
        userId,
        this.dayNumber()
      );
      return { ok: true } as const;
    });
  }

  // The most harvested in a span of epoch seconds [from, to): SUM(count) per person in harvest_log. A tie goes to whoever
  // reached the total first, which is the time of their latest harvest in the span (their last pick is what got them there),
  // then the lower user id so the answer never flips. The name is the one on their latest harvest.
  async topGardener(fromSec: number, toSec: number): Promise<{ userId: number; firstName: string; harvests: number } | null> {
    const row = this.ctx.storage.sql
      .exec<{ user_id: number; first_name: string; harvests: number }>(
        `SELECT user_id, first_name, SUM(count) AS harvests, MAX(at) AS last_at FROM harvest_log WHERE at >= ? AND at < ?
         GROUP BY user_id ORDER BY harvests DESC, last_at ASC, user_id ASC LIMIT 1`,
        fromSec,
        toSec
      )
      .toArray()[0];
    return row ? { userId: row.user_id, firstName: row.first_name, harvests: row.harvests } : null;
  }
}
