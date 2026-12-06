import { DurableObject } from "cloudflare:workers";
import type { Env } from "../main.js";
import { FISHING_CONFIG, storedOrDefaultLocation, sunriseUtc, type GeoLocation } from "../fishing-math.js";
import { fishingDayNow } from "../fishing-day.js";
import { easternParts, easternToUtc } from "../eastern-time.js";
import { nowSec } from "../util.js";
import { PLANT_BY_ID, type PlantType, type Season } from "../garden-plants.js";
import {
  GARDEN_CONFIG,
  advanceTile,
  canPlant,
  canState,
  canWater,
  communityPace,
  establishedAt,
  graceEndsAt,
  goesToSeedAt,
  harvestTile,
  isPerennialOrCover,
  judgeLand,
  judgementsBetween,
  landMood,
  mayHarvest,
  mayPlantOver,
  mayPull,
  nextPlot,
  plantTile,
  plantsPerPerson,
  plotSize,
  seasonAt,
  soilAfter,
  soilBand,
  soilEvent,
  soilGrowthScale,
  soilYield,
  thirstiest,
  tileView,
  waterTile,
  wouldWaterlog,
  type LandMood,
  type SoilBand,
  type SoilEventKind,
  type TileRow,
  type TileState,
} from "../garden-math.js";
import { CREATE_CARDS_TABLE_SQL, latestCard, recordCard, type CardRef } from "./card-registry.js";

const CG = GARDEN_CONFIG.COMMUNITY;
const DAY = 86400;
const MAX_SIDE = CG.MAX_SIZE;
// Every plant at Our Community Garden's thirstier pace (communityPace). Community tiles always look their plant up here.
const COMMUNITY_PLANTS: Map<string, PlantType> = new Map([...PLANT_BY_ID].map(([id, plant]) => [id, communityPace(plant)]));
// A community plant can be picked while ripe, or ripe and thirsty: at the garden's pace a crop is often thirsty by the time it
// ripens, and needing the can before every pick would make the can a toll. A wilted plant can't be picked until it's watered.
function ripeToPick(row: TileRow, state: TileState): boolean {
  return state === "ripe" || (state === "thirsty" && row.ripeAt !== null && row.ripeAt !== undefined);
}

export interface CommunityTileView {
  row: number;
  col: number;
  plant: string | null;
  name: string | null;
  emoji: string; // the plant's stage, 🥀, 🍂, or the soil square when empty
  state: TileState | "empty";
  stage: number;
  moisture: number;
  progress: number;
  soil: SoilBand; // a band, never the number
  planterId: number | null;
  planterName: string | null;
  garden: boolean;
  graceEndsAt: number | null; // only while a planter's plant is ripe (garden-owned plants have none)
  establishedAt: number | null;
  canHarvest: boolean; // for the viewer
  canPull: boolean;
  canPlantOver: boolean; // chop-and-drop onto a living plant (empty and dead tiles can simply be planted)
}

export interface CommunityEvents {
  judged: ("grew" | "shrank" | "stayed")[];
  plotsOpened: boolean;
  plotsClosed: boolean;
  trouble: boolean;
  wentToSeed: { plant: string; planterName: string | null }[]; // plant is the plant id
}

export interface CommunityView {
  size: number;
  mood: LandMood;
  tiles: CommunityTileView[]; // every visible tile, row-major
  counts: { thirsty: number; ripe: number; wilting: number; dead: number };
  can: { available: number; nextAt: number | null };
  myPlants: number;
  maxPlants: number; // plantsPerPerson at this size
  plotsOpen: boolean;
  lastLine: string | null;
  events: CommunityEvents; // what settling did since the last view (reported once, then cleared)
}

type CommunityPlantResult =
  | { ok: true; choppedAndDropped: boolean }
  | { ok: false; reason: "OFF_PLOT" | "OCCUPIED" | "NOT_ESTABLISHED" | "IN_GRACE" | "NO_SEED" | "OUT_OF_SEASON" | "UNKNOWN"; until?: number }
  | { ok: false; reason: "TOO_MANY_PLANTS"; max: number };

type CommunityWaterResult =
  | { ok: true; watered: number; others: number; can: { available: number; nextAt: number | null } }
  | { ok: false; reason: "CAN_RESTING"; nextAt: number }
  | { ok: false; reason: "NOTHING_THIRSTY" | "FULL" };

type CommunityHarvestResult =
  | { ok: true; plant: string; count: number; produceIds: number[]; planterId: number | null; planterName: string | null; garden: boolean }
  | { ok: false; reason: "NOT_RIPE" | "EMPTY" | "NOTHING_RIPE" }
  | { ok: false; reason: "FIRST_DIBS"; planterName: string; until: number };

// A community tile in memory while a settle or an action works on it. row is null for an empty tile.
interface CTile {
  row: TileRow | null;
  planterId: number | null;
  planterName: string | null;
  garden: boolean;
  soil: number;
  origSig: string; // what is stored now, to write back only what changed
  origSoil: number | null; // null: no soil_tiles row yet
}

interface Settled {
  now: number;
  lat: number;
  size: number;
  tiles: Map<number, CTile>; // every tile that has a row or soil, keyed by tileKey (visible ones always present)
}

const tileKey = (row: number, col: number): number => row * MAX_SIDE + col;
const squareFor = (band: SoilBand): string => (band === "tired" ? "🟧" : band === "depleted" ? "🟨" : "🟫");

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
  produce: { id: number; plant: string; pickedAt: number; community: boolean }[]; // status 'held', oldest first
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

    if (version < 2) {
      // Our Community Garden. community: one row per chat, made on first use. size is the visible side length; judged_at is the
      // instant the plot was last brought up to date (it starts at created_at, and no judgement happens before created_at plus
      // a week); plots_open is size = MAX_SIZE; last_line is the card's last line; events holds what settling did that no
      // caller has been told yet (cleared by the next view). community_tiles: one row per planted tile (an empty tile has no
      // row), the same fields as a personal tile plus who planted it and whether it now belongs to the garden. soil_tiles: a
      // tile's soil, one row per tile that was ever on the plot, so it survives plantings and shrinking. can_uses: the shared
      // watering can (the last CAN_SIZE rows matter). soil_log: soil built or spent by a person's own action, for the soil
      // trophies and awards. post_days: the garden's posts per fishing day, for the cap.
      sql.exec(`
        CREATE TABLE community (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          size INTEGER NOT NULL,
          judged_at INTEGER NOT NULL,
          last_line TEXT,
          plots_open INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          events TEXT
        )
      `);
      sql.exec(`
        CREATE TABLE community_tiles (
          row INTEGER NOT NULL,
          col INTEGER NOT NULL,
          plant TEXT,
          planter_id INTEGER,
          planter_name TEXT,
          garden INTEGER NOT NULL DEFAULT 0,
          planted_at INTEGER,
          growth REAL,
          dry REAL,
          harvests INTEGER,
          dead INTEGER,
          ripe_at INTEGER,
          updated_at INTEGER,
          PRIMARY KEY (row, col)
        )
      `);
      sql.exec(`
        CREATE TABLE soil_tiles (
          row INTEGER NOT NULL,
          col INTEGER NOT NULL,
          soil REAL NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (row, col)
        )
      `);
      sql.exec(`CREATE TABLE can_uses (id INTEGER PRIMARY KEY AUTOINCREMENT, used_at INTEGER NOT NULL, user_id INTEGER)`);
      sql.exec(`
        CREATE TABLE soil_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          first_name TEXT NOT NULL,
          kind TEXT NOT NULL,
          amount REAL NOT NULL,
          at INTEGER NOT NULL
        )
      `);
      sql.exec(`CREATE INDEX idx_soil_log_at ON soil_log(at)`);
      // from_id: the planter when someone else's plant was picked (NULL otherwise). garden: 'community' or 'personal'.
      sql.exec(`ALTER TABLE harvest_log ADD COLUMN from_id INTEGER`);
      sql.exec(`ALTER TABLE harvest_log ADD COLUMN garden TEXT NOT NULL DEFAULT 'personal'`);
      sql.exec(`CREATE TABLE post_days (day INTEGER NOT NULL, kind TEXT NOT NULL, PRIMARY KEY (day, kind))`);
      sql.exec(CREATE_CARDS_TABLE_SQL);
      sql.exec(`INSERT INTO _schema_migrations (id) VALUES (2)`);
    }

    if (version < 3) {
      // produce.community: 1 for a piece picked in Our Community Garden, which sells for COMMUNITY.VALUE_MULTIPLIER times the
      // plant's value. Everything picked before this came from a personal plot.
      sql.exec(`ALTER TABLE produce ADD COLUMN community INTEGER NOT NULL DEFAULT 0`);
      sql.exec(`INSERT INTO _schema_migrations (id) VALUES (3)`);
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
    return { plant: r.plant, plantedAt: r.planted_at, growth: r.growth, dry: r.dry, harvests: r.harvests, dead: r.dead === 1, updatedAt: r.updated_at, ripeAt: null, soil: GARDEN_CONFIG.COMMUNITY.SOIL.NEUTRAL };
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
        .exec<{ id: number; plant: string; picked_at: number; community: number }>(
          `SELECT id, plant, picked_at, community FROM produce WHERE user_id = ? AND status = 'held' ORDER BY picked_at ASC, id ASC`,
          userId
        )
        .toArray()
        .map((p) => ({ id: p.id, plant: p.plant, pickedAt: p.picked_at, community: p.community === 1 }));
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

  // Waters the living planted tiles among idxs (each counted once). Dead tiles, empty soil, resting plants and waterlogged ones
  // don't count.
  async water(input: { userId: number; idxs: number[] }): Promise<{ watered: number }> {
    return this.ctx.storage.transactionSync(() => {
      const now = nowSec();
      const { lat } = this.location();
      const want = new Set(input.idxs);
      let watered = 0;
      for (const tile of this.currentTiles(input.userId, now, lat)) {
        if (!want.has(tile.idx) || !canWater(tile.row, tile.plant) || tileView(tile.row, tile.plant, now, lat).state === "dormant") continue;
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
  }): Promise<{ ok: true; produce: { id: number; plant: string; pickedAt: number; community: boolean } } | { ok: false; reason: "NOT_YOURS" | "GONE" }> {
    return this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      const found = sql
        .exec<{ id: number; user_id: number; plant: string; picked_at: number; status: string; community: number }>(`SELECT * FROM produce WHERE id = ?`, input.produceId)
        .toArray()[0];
      if (!found || found.user_id !== input.userId) return { ok: false, reason: "NOT_YOURS" } as const;
      if (found.status !== "held") return { ok: false, reason: "GONE" } as const;
      sql.exec(`UPDATE produce SET status = ? WHERE id = ?`, input.use, input.produceId);
      return { ok: true, produce: { id: found.id, plant: found.plant, pickedAt: found.picked_at, community: found.community === 1 } } as const;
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

  // -------------------------------------------------------------------------------------------------------------------------
  // Our Community Garden. Every method below settles first: it brings every visible tile up to now (soil, growth, thirst,
  // establishment, going to seed) and runs any Sunday judgements that came due, all through garden-math. The visible tiles
  // are always settled to the same instant, community.judged_at, so each piece of time is advanced for all of them together
  // (the diversity bonus needs the whole garden at once). Fallow tiles (outside the visible size) are not touched.

  // The chat's sunrise on an Eastern calendar day, as the fishing day uses it (the fallback hour where the sun doesn't rise).
  private sunriseFor(location: GeoLocation): (dayStartSec: number) => number {
    return (dayStartSec) => {
      const p = easternParts(new Date(dayStartSec * 1000));
      return (
        sunriseUtc(p.year, p.month, p.day, location) ??
        Math.floor(easternToUtc(p.year, p.month, p.day, FISHING_CONFIG.DAY_STARTS_HOUR_ET).getTime() / 1000)
      );
    };
  }

  private ensureCommunity(now: number): void {
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO community (id, size, judged_at, plots_open, created_at) VALUES (1, ?, ?, 0, ?)`,
      CG.START_SIZE,
      now,
      now
    );
  }

  private sigOf(t: { row: TileRow | null; planterId: number | null; planterName: string | null; garden: boolean }): string {
    return JSON.stringify([t.row ? { ...t.row, updatedAt: 0, soil: 0 } : null, t.planterId, t.planterName, t.garden]);
  }

  private newTile(soil: number, known: boolean): CTile {
    const t: CTile = { row: null, planterId: null, planterName: null, garden: false, soil, origSig: "", origSoil: known ? soil : null };
    t.origSig = this.sigOf(t);
    return t;
  }

  private logSoil(userId: number, firstName: string, kind: string, amount: number, at: number): void {
    if (amount === 0) return;
    this.ctx.storage.sql.exec(`INSERT INTO soil_log (user_id, first_name, kind, amount, at) VALUES (?, ?, ?, ?, ?)`, userId, firstName, kind, amount, at);
  }

  // Applies a one-off soil event to a tile and returns the change it actually made (the clamp can shrink it).
  private applySoilEvent(t: CTile, event: SoilEventKind): number {
    const before = t.soil;
    t.soil = soilEvent(before, event);
    return t.soil - before;
  }

  private settle(now: number): Settled {
    const sql = this.ctx.storage.sql;
    this.ensureCommunity(now);
    const c = sql
      .exec<{ size: number; judged_at: number; plots_open: number; created_at: number; events: string | null }>(`SELECT * FROM community WHERE id = 1`)
      .one();
    const location = this.location();
    const lat = location.lat;
    let size = c.size;
    const from = c.judged_at;

    const tiles = new Map<number, CTile>();
    for (const r of sql.exec<{ row: number; col: number; soil: number }>(`SELECT row, col, soil FROM soil_tiles`).toArray()) {
      tiles.set(tileKey(r.row, r.col), this.newTile(r.soil, true));
    }
    for (const r of sql
      .exec<{
        row: number;
        col: number;
        plant: string | null;
        planter_id: number | null;
        planter_name: string | null;
        garden: number;
        planted_at: number;
        growth: number;
        dry: number;
        harvests: number;
        dead: number;
        ripe_at: number | null;
        updated_at: number;
      }>(`SELECT * FROM community_tiles WHERE plant IS NOT NULL`)
      .toArray()) {
      const key = tileKey(r.row, r.col);
      const t = tiles.get(key) ?? this.newTile(CG.SOIL.START, false);
      t.row = {
        plant: r.plant!,
        plantedAt: r.planted_at,
        growth: r.growth,
        dry: r.dry,
        harvests: r.harvests,
        dead: r.dead === 1,
        updatedAt: r.updated_at,
        ripeAt: r.ripe_at,
        soil: t.soil,
      };
      t.planterId = r.planter_id;
      t.planterName = r.planter_name;
      t.garden = r.garden === 1;
      t.origSig = this.sigOf(t);
      tiles.set(key, t);
    }
    const reveal = (atSec: number) => {
      for (let row = 0; row < size; row++) {
        for (let col = 0; col < size; col++) {
          const key = tileKey(row, col);
          const t = tiles.get(key) ?? this.newTile(CG.SOIL.START, false);
          tiles.set(key, t);
          if (t.row) t.row = { ...t.row, updatedAt: atSec };
        }
      }
    };
    reveal(from);

    const visible = (): CTile[] => {
      const out: CTile[] = [];
      for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) out.push(tiles.get(tileKey(row, col))!);
      return out;
    };

    const events: Omit<CommunityEvents, "trouble"> = { judged: [], plotsOpened: false, plotsClosed: false, wentToSeed: [] };

    // Goes to seed: the tile's soil rises, a garden-owned seedling takes an empty neighbouring tile, and the crop is spent (a
    // one-harvest plant, left as mulch) or dropped (a regrowing plant starts its next round). No produce, no HARVEST soil.
    const goToSeed = (row: number, col: number, t: CTile, plant: PlantType, at: number) => {
      const gained = this.applySoilEvent(t, "go_to_seed");
      if (t.planterId !== null) this.logSoil(t.planterId, t.planterName ?? "", "go_to_seed", gained, at);
      events.wentToSeed.push({ plant: plant.id, planterName: t.planterId === null ? null : t.planterName });
      const open: number[] = [];
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const nr = row + dr;
          const nc = col + dc;
          if ((dr === 0 && dc === 0) || nr < 0 || nc < 0 || nr >= size || nc >= size) continue;
          if (!tiles.get(tileKey(nr, nc))!.row) open.push(tileKey(nr, nc));
        }
      }
      // Up to SEEDLINGS different empty neighbours, picked at random, each get a garden-owned seedling.
      for (let n = 0; n < CG.SEEDLINGS && open.length > 0; n++) {
        const [key] = open.splice(Math.floor(Math.random() * open.length), 1);
        const spot = tiles.get(key!)!;
        spot.row = plantTile(plant.id, at, spot.soil);
        spot.planterId = null;
        spot.planterName = "the garden";
        spot.garden = true;
      }
      const after = harvestTile(t.row!, plant, () => 0).row;
      t.row = after ? { ...after, updatedAt: at } : { ...t.row!, dead: true, ripeAt: null, updatedAt: at };
    };

    // Brings every visible tile from one instant to another in pieces of about a day (at most 40), so a long quiet spell is a
    // handful of closed-form steps, never a loop per hour. Soil effects on growth use the soil at the start of each piece.
    const advance = (start: number, end: number) => {
      const span = end - start;
      if (span <= 0) return;
      const pieces = Math.min(40, Math.max(1, Math.ceil(span / DAY)));
      for (let i = 0; i < pieces; i++) {
        const a = Math.round(start + (span * i) / pieces);
        const b = i === pieces - 1 ? end : Math.round(start + (span * (i + 1)) / pieces);
        if (b <= a) continue;
        const days = (b - a) / DAY;
        const species = new Set<string>();
        const grid = visible();
        for (const t of grid) if (t.row && !t.row.dead) species.add(t.row.plant);
        const diverse = species.size >= CG.SOIL.DIVERSITY_SPECIES;
        for (const t of grid) {
          const plant = t.row ? COMMUNITY_PLANTS.get(t.row.plant) : undefined;
          if (!t.row || !plant) {
            t.soil = soilAfter(t.soil, days, "bare", false);
            continue;
          }
          const cover = t.row.dead ? "mulch" : isPerennialOrCover(plant) ? "perennial_or_cover" : "living";
          // A plant due to go to seed inside this piece stops there, so going to seed is judged at its own moment and a thirsty
          // plant that would die later in the same piece still seeds first (see the seeding pass below).
          const seedAt = t.row.dead ? null : goesToSeedAt(t.row, t.garden);
          const until = seedAt !== null && seedAt < b ? Math.max(a, seedAt) : b;
          t.row = advanceTile({ ...t.row, updatedAt: a }, plant, until, lat, soilGrowthScale(t.soil));
          t.soil = soilAfter(t.soil, days, cover, diverse);
          // Established plants become the garden's, but never while their planter's first-dibs window is open: a plant that
          // ripened late keeps its grace (and its planter's chop-and-drop protection) until the window closes.
          if (!t.garden && b >= establishedAt(t.row.plantedAt, plant)) {
            const grace = graceEndsAt(t.row);
            if (grace === null || b >= grace) t.garden = true;
          }
        }
        for (let row = 0; row < size; row++) {
          for (let col = 0; col < size; col++) {
            const t = tiles.get(tileKey(row, col))!;
            const plant = t.row ? COMMUNITY_PLANTS.get(t.row.plant) : undefined;
            if (!t.row || !plant || t.row.dead) continue;
            const seedAt = goesToSeedAt(t.row, t.garden);
            if (seedAt === null || b < seedAt) continue;
            goToSeed(row, col, t, plant, Math.min(b, Math.max(a, seedAt)));
            // A regrowing plant lives on: bring it the rest of the way through the piece.
            if (t.row && !t.row.dead && t.row.updatedAt < b) t.row = advanceTile(t.row, plant, b, lat, soilGrowthScale(t.soil));
          }
        }
      }
    };

    let cursor = from;
    if (now > from) {
      // The first judgement is never in a garden's first week.
      const firstAllowed = c.created_at + 7 * DAY;
      const moments = judgementsBetween(from, now, this.sunriseFor(location)).filter((m) => m >= firstAllowed);
      for (const moment of moments) {
        advance(cursor, moment);
        cursor = moment;
        const grid = visible();
        const average = grid.reduce((sum, t) => sum + t.soil, 0) / grid.length;
        const judged = judgeLand(size, average, 1);
        events.judged.push(judged.results[0]!);
        if (judged.size !== size) {
          size = judged.size;
          // Tiles that were fallow come back from this moment, with the soil they kept; brand new ones start neutral.
          reveal(moment);
        }
      }
      advance(cursor, now);
    }
    const plotsOpen = size === CG.MAX_SIZE;
    if (events.judged.length > 0) {
      events.plotsOpened = plotsOpen && c.plots_open === 0;
      events.plotsClosed = !plotsOpen && c.plots_open === 1;
    }

    const pending = c.events ? (JSON.parse(c.events) as Omit<CommunityEvents, "trouble">) : null;
    const merged: Omit<CommunityEvents, "trouble"> | null =
      pending || events.judged.length > 0 || events.wentToSeed.length > 0
        ? {
            judged: [...(pending?.judged ?? []), ...events.judged],
            plotsOpened: (pending?.plotsOpened ?? false) || events.plotsOpened,
            plotsClosed: (pending?.plotsClosed ?? false) || events.plotsClosed,
            wentToSeed: [...(pending?.wentToSeed ?? []), ...events.wentToSeed],
          }
        : null;
    // A grow then a shrink (or the reverse) before anyone looked cancels out, so a stale "opened" never outlives its close.
    if (merged && merged.plotsOpened && merged.plotsClosed) {
      merged.plotsOpened = false;
      merged.plotsClosed = false;
    }
    if (now > from || size !== c.size || merged !== null || (plotsOpen ? 1 : 0) !== c.plots_open) {
      sql.exec(
        `UPDATE community SET size = ?, judged_at = ?, plots_open = ?, events = ? WHERE id = 1`,
        size,
        Math.max(now, from),
        plotsOpen ? 1 : 0,
        merged ? JSON.stringify(merged) : null
      );
    }
    return { now: Math.max(now, from), lat, size, tiles };
  }

  // Writes back only what changed since the settle loaded it.
  private persist(s: Settled): void {
    const sql = this.ctx.storage.sql;
    for (const [key, t] of s.tiles) {
      const row = Math.floor(key / MAX_SIDE);
      const col = key % MAX_SIDE;
      if (t.origSoil === null || t.soil !== t.origSoil) {
        sql.exec(
          `INSERT INTO soil_tiles (row, col, soil, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(row, col) DO UPDATE SET soil = excluded.soil, updated_at = excluded.updated_at`,
          row,
          col,
          t.soil,
          s.now
        );
        t.origSoil = t.soil;
      }
      const sig = this.sigOf(t);
      if (sig === t.origSig) continue;
      if (!t.row) {
        sql.exec(`DELETE FROM community_tiles WHERE row = ? AND col = ?`, row, col);
      } else {
        sql.exec(
          `INSERT INTO community_tiles (row, col, plant, planter_id, planter_name, garden, planted_at, growth, dry, harvests, dead, ripe_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(row, col) DO UPDATE SET plant = excluded.plant, planter_id = excluded.planter_id, planter_name = excluded.planter_name,
             garden = excluded.garden, planted_at = excluded.planted_at, growth = excluded.growth, dry = excluded.dry,
             harvests = excluded.harvests, dead = excluded.dead, ripe_at = excluded.ripe_at, updated_at = excluded.updated_at`,
          row,
          col,
          t.row.plant,
          t.planterId,
          t.planterName,
          t.garden ? 1 : 0,
          t.row.plantedAt,
          t.row.growth,
          t.row.dry,
          t.row.harvests,
          t.row.dead ? 1 : 0,
          t.row.ripeAt,
          s.now
        );
      }
      t.origSig = sig;
    }
  }

  // Settle, run the action on the in-memory tiles, write back, all in one transaction.
  private communityRun<T>(fn: (s: Settled) => T): T {
    return this.ctx.storage.transactionSync(() => {
      const s = this.settle(nowSec());
      const result = fn(s);
      this.persist(s);
      return result;
    });
  }

  private canUses(): number[] {
    return this.ctx.storage.sql.exec<{ used_at: number }>(`SELECT used_at FROM can_uses ORDER BY id DESC LIMIT ?`, CG.CAN_SIZE).toArray().map((r) => r.used_at);
  }

  // A tile's derived state (null when empty or its plant is unknown).
  private stateOf(s: Settled, t: CTile): { plant: PlantType; view: ReturnType<typeof tileView> } | null {
    const plant = t.row ? COMMUNITY_PLANTS.get(t.row.plant) : undefined;
    return t.row && plant ? { plant, view: tileView(t.row, plant, s.now, s.lat) } : null;
  }

  private visibleTiles(s: Settled): { row: number; col: number; t: CTile }[] {
    const out: { row: number; col: number; t: CTile }[] = [];
    for (let row = 0; row < s.size; row++) for (let col = 0; col < s.size; col++) out.push({ row, col, t: s.tiles.get(tileKey(row, col))! });
    return out;
  }

  private tileAt(s: Settled, row: unknown, col: unknown): CTile | null {
    if (!Number.isInteger(row) || !Number.isInteger(col)) return null;
    const r = row as number;
    const c = col as number;
    return r < 0 || c < 0 || r >= s.size || c >= s.size ? null : s.tiles.get(tileKey(r, c))!;
  }

  // The whole visible garden for one viewer. Also hands over the events settling has built up since the last view.
  async community(userId: number, firstName: string): Promise<CommunityView> {
    void firstName;
    return this.communityRun((s) => {
      const sql = this.ctx.storage.sql;
      const counts = { thirsty: 0, ripe: 0, wilting: 0, dead: 0 };
      let soilSum = 0;
      let myPlants = 0;
      let living = 0;
      const tiles: CommunityTileView[] = [];
      for (const { row, col, t } of this.visibleTiles(s)) {
        soilSum += t.soil;
        const band = soilBand(t.soil);
        const info = this.stateOf(s, t);
        if (!info || !t.row) {
          tiles.push({
            row,
            col,
            plant: null,
            name: null,
            emoji: squareFor(band),
            state: "empty",
            stage: 0,
            moisture: 0,
            progress: 0,
            soil: band,
            planterId: null,
            planterName: null,
            garden: false,
            graceEndsAt: null,
            establishedAt: null,
            canHarvest: false,
            canPull: false,
            canPlantOver: false,
          });
          continue;
        }
        const { plant, view } = info;
        if (view.state === "dead") counts.dead++;
        else living++;
        if (view.state === "thirsty") counts.thirsty++;
        if (ripeToPick(t.row, view.state)) counts.ripe++;
        if (view.state === "wilted") counts.wilting++;
        if (t.planterId === userId && !t.garden && !t.row.dead) myPlants++;
        tiles.push({
          row,
          col,
          plant: plant.id,
          name: plant.name,
          emoji: view.emoji,
          state: view.state,
          stage: view.stage,
          moisture: view.moisture,
          progress: view.progress,
          soil: band,
          planterId: t.planterId,
          planterName: t.planterName,
          garden: t.garden,
          graceEndsAt: t.garden ? null : graceEndsAt(t.row),
          establishedAt: establishedAt(t.row.plantedAt, plant),
          canHarvest: ripeToPick(t.row, view.state) && mayHarvest(t.row, t.planterId, t.garden, userId, s.now),
          canPull: mayPull(view.state, t.planterId, userId),
          canPlantOver: view.state !== "dead" && mayPlantOver(t.row, view.state, plant, s.now, t.garden),
        });
      }
      const c = sql.exec<{ plots_open: number; last_line: string | null; events: string | null }>(`SELECT plots_open, last_line, events FROM community WHERE id = 1`).one();
      const pending = c.events ? (JSON.parse(c.events) as Omit<CommunityEvents, "trouble">) : null;
      if (c.events) sql.exec(`UPDATE community SET events = NULL WHERE id = 1`);
      // Trouble: a third or more of the living plants are wilting (and at least three plants, so one dry plant isn't news).
      const trouble = living >= 3 && counts.wilting / living >= CG.TROUBLE_SHARE;
      return {
        size: s.size,
        mood: landMood(soilSum / (s.size * s.size)),
        tiles,
        counts,
        can: canState(this.canUses(), s.now),
        myPlants,
        maxPlants: plantsPerPerson(s.size),
        plotsOpen: c.plots_open === 1,
        lastLine: c.last_line,
        events: {
          judged: pending?.judged ?? [],
          plotsOpened: pending?.plotsOpened ?? false,
          plotsClosed: pending?.plotsClosed ?? false,
          trouble,
          wentToSeed: pending?.wentToSeed ?? [],
        },
      };
    });
  }

  // Empty: plant. Dead: clear it as mulch, plant. Established and outside its grace window: chop-and-drop (the old plant feeds
  // the soil), plant. A perennial or cover plant also earns its planter a nominal share of soil built.
  async communityPlant(input: { userId: number; firstName: string; row: number; col: number; plant: string }): Promise<CommunityPlantResult> {
    return this.communityRun((s): CommunityPlantResult => {
      const sql = this.ctx.storage.sql;
      const plant = PLANT_BY_ID.get(input.plant);
      if (!plant) return { ok: false, reason: "UNKNOWN" };
      const t = this.tileAt(s, input.row, input.col);
      if (!t) return { ok: false, reason: "OFF_PLOT" };
      const old = this.stateOf(s, t);
      let chopped = false;
      if (t.row && old && old.view.state !== "dead") {
        if (!mayPlantOver(t.row, old.view.state, old.plant, s.now, t.garden)) {
          const est = establishedAt(t.row.plantedAt, old.plant);
          if (s.now < est) return { ok: false, reason: "NOT_ESTABLISHED", until: est };
          const grace = graceEndsAt(t.row);
          if (grace !== null && s.now < grace) return { ok: false, reason: "IN_GRACE", until: grace };
          return { ok: false, reason: "OCCUPIED" };
        }
        chopped = true;
      }
      if (!canPlant(plant, s.now, s.lat)) return { ok: false, reason: "OUT_OF_SEASON" };
      const held = sql.exec<{ count: number }>(`SELECT count FROM seeds WHERE user_id = ? AND plant = ?`, input.userId, plant.id).toArray()[0]?.count ?? 0;
      if (held < 1) return { ok: false, reason: "NO_SEED" };
      // The cap counts the person's own, living, not-yet-garden plants, not the one this planting replaces.
      let mine = 0;
      for (const v of this.visibleTiles(s)) {
        if (v.t === t || !v.t.row || v.t.row.dead || v.t.garden || v.t.planterId !== input.userId) continue;
        mine++;
      }
      const max = plantsPerPerson(s.size);
      if (mine >= max) return { ok: false, reason: "TOO_MANY_PLANTS", max };
      sql.exec(`UPDATE seeds SET count = count - 1 WHERE user_id = ? AND plant = ?`, input.userId, plant.id);
      if (chopped) this.logSoil(input.userId, input.firstName, "chop_drop", this.applySoilEvent(t, "chop_drop"), s.now);
      t.row = plantTile(plant.id, s.now, t.soil);
      t.planterId = input.userId;
      t.planterName = input.firstName;
      t.garden = false;
      if (isPerennialOrCover(plant)) this.logSoil(input.userId, input.firstName, "planted_perennial", CG.SOIL.PERENNIAL_OR_COVER, s.now);
      return { ok: true, choppedAndDropped: chopped };
    });
  }

  // Waters living, in-season tiles from the shared can. Asked-for tiles may be any that can take more (past full is the asker's
  // lookout); with none asked for, the thirstiest of those a watering wouldn't waterlog. Each uses a watering.
  async communityWater(input: { userId: number; firstName: string; tiles?: { row: number; col: number }[] }): Promise<CommunityWaterResult> {
    return this.communityRun((s): CommunityWaterResult => {
      const sql = this.ctx.storage.sql;
      let candidates: { row: TileRow; at: { row: number; col: number }; t: CTile; plant: PlantType }[] = [];
      for (const { row, col, t } of this.visibleTiles(s)) {
        const info = this.stateOf(s, t);
        if (!info || !t.row || info.view.state === "dormant" || !canWater(t.row, info.plant)) continue;
        if (!input.tiles && wouldWaterlog(t.row, info.plant)) continue;
        candidates.push({ row: t.row, at: { row, col }, t, plant: info.plant });
      }
      if (input.tiles) {
        const want = new Set(input.tiles.map((x) => tileKey(x.row, x.col)));
        candidates = candidates.filter((x) => want.has(tileKey(x.at.row, x.at.col)));
        if (candidates.length === 0) return { ok: false, reason: "FULL" };
      }
      if (candidates.length === 0) return { ok: false, reason: "NOTHING_THIRSTY" };
      const can = canState(this.canUses(), s.now);
      if (can.available < 1) return { ok: false, reason: "CAN_RESTING", nextAt: can.nextAt ?? s.now };
      // Asked-for tiles keep the caller's order; with none asked for, the thirstiest go first.
      const chosen = (input.tiles ? candidates : thirstiest(candidates, can.available)).slice(0, can.available);
      let others = 0;
      for (const x of chosen) {
        x.t.row = waterTile(x.row, x.plant, s.now, s.lat);
        if (x.t.planterId !== null && x.t.planterId !== input.userId) others++;
        sql.exec(`INSERT INTO can_uses (used_at, user_id) VALUES (?, ?)`, s.now, input.userId);
      }
      sql.exec(`DELETE FROM can_uses WHERE id NOT IN (SELECT id FROM can_uses ORDER BY id DESC LIMIT ?)`, CG.CAN_SIZE);
      return { ok: true, watered: chosen.length, others, can: canState(this.canUses(), s.now) };
    });
  }

  // Picks a ripe plant the person may pick. With no tile: their own first, then garden-owned ones, then anyone's past grace,
  // oldest ripe first within each. The count is rolled with Math.random and adjusted by the tile's soil.
  async communityHarvest(input: { userId: number; firstName: string; row?: number; col?: number }): Promise<CommunityHarvestResult> {
    return this.communityRun((s): CommunityHarvestResult => {
      const sql = this.ctx.storage.sql;
      let target: { row: number; col: number; t: CTile; plant: PlantType } | null = null;
      if (input.row !== undefined && input.col !== undefined) {
        const t = this.tileAt(s, input.row, input.col);
        const info = t ? this.stateOf(s, t) : null;
        if (!t || !t.row || !info) return { ok: false, reason: "EMPTY" };
        if (!ripeToPick(t.row, info.view.state)) return { ok: false, reason: "NOT_RIPE" };
        if (!mayHarvest(t.row, t.planterId, t.garden, input.userId, s.now)) {
          return { ok: false, reason: "FIRST_DIBS", planterName: t.planterName ?? "the garden", until: graceEndsAt(t.row) ?? s.now };
        }
        target = { row: input.row, col: input.col, t, plant: info.plant };
      } else {
        const ranked: { row: number; col: number; t: CTile; plant: PlantType; rank: number; ripeAt: number }[] = [];
        for (const { row, col, t } of this.visibleTiles(s)) {
          const info = this.stateOf(s, t);
          if (!info || !t.row || !ripeToPick(t.row, info.view.state) || !mayHarvest(t.row, t.planterId, t.garden, input.userId, s.now)) continue;
          ranked.push({ row, col, t, plant: info.plant, rank: t.planterId === input.userId ? 0 : t.garden ? 1 : 2, ripeAt: t.row.ripeAt ?? 0 });
        }
        ranked.sort((a, b) => a.rank - b.rank || a.ripeAt - b.ripeAt);
        target = ranked[0] ?? null;
        if (!target) return { ok: false, reason: "NOTHING_RIPE" };
      }
      const { t, plant } = target;
      const picked = harvestTile(t.row!, plant, Math.random);
      const count = soilYield(picked.count, t.soil);
      const planterId = t.planterId;
      const planterName = t.planterName;
      const garden = t.garden;
      const once = picked.row === null;
      this.logSoil(input.userId, input.firstName, once ? "harvest_once" : "harvest_regrow", this.applySoilEvent(t, once ? "harvest_once" : "harvest_regrow"), s.now);
      if (picked.row) t.row = { ...picked.row, updatedAt: s.now };
      else {
        t.row = null;
        t.planterId = null;
        t.planterName = null;
        t.garden = false;
      }
      const produceIds: number[] = [];
      for (let i = 0; i < count; i++) {
        produceIds.push(
          sql.exec<{ id: number }>(`INSERT INTO produce (user_id, plant, picked_at, community) VALUES (?, ?, ?, 1) RETURNING id`, input.userId, plant.id, s.now).one().id
        );
      }
      const fromId = !garden && planterId !== null && planterId !== input.userId ? planterId : null;
      sql.exec(
        `INSERT INTO harvest_log (user_id, first_name, plant, count, at, from_id, garden) VALUES (?, ?, ?, ?, ?, ?, 'community')`,
        input.userId,
        input.firstName,
        plant.id,
        count,
        s.now,
        fromId
      );
      return { ok: true, plant: plant.id, count, produceIds, planterId, planterName, garden };
    });
  }

  // Pulls a plant: your own any time, anyone's when wilted or dead. A living plant is tilled (the soil pays); a dead one is
  // just cleared.
  async communityPull(input: { userId: number; firstName: string; row: number; col: number }): Promise<
    { ok: true; plant: string; tilled: boolean } | { ok: false; reason: "EMPTY" | "NOT_ALLOWED"; planterName?: string }
  > {
    return this.communityRun((s) => {
      const t = this.tileAt(s, input.row, input.col);
      const info = t ? this.stateOf(s, t) : null;
      if (!t || !t.row || !info) return { ok: false, reason: "EMPTY" } as const;
      if (!mayPull(info.view.state, t.planterId, input.userId)) {
        return { ok: false, reason: "NOT_ALLOWED", planterName: t.planterName ?? "the garden" } as const;
      }
      const tilled = info.view.state !== "dead";
      if (tilled) this.logSoil(input.userId, input.firstName, "till", this.applySoilEvent(t, "till"), s.now);
      t.row = null;
      t.planterId = null;
      t.planterName = null;
      t.garden = false;
      return { ok: true, plant: info.plant.id, tilled } as const;
    });
  }

  // Puts a piece of rotten produce onto a tile as compost. The caller says whether it is rotten (it has the Store's quote;
  // this DO can't price). Any visible tile will do: soil belongs to the tile, planted or not.
  async communityCompost(input: {
    userId: number;
    firstName: string;
    row: number;
    col: number;
    produceId: number | null; // null: something rotten from outside the garden (a fish), already taken and checked by the caller
    rotten: boolean;
  }): Promise<{ ok: true } | { ok: false; reason: "OFF_PLOT" | "NOT_YOURS" | "GONE" | "NOT_ROTTEN" }> {
    return this.communityRun((s) => {
      const sql = this.ctx.storage.sql;
      const t = this.tileAt(s, input.row, input.col);
      if (!t) return { ok: false, reason: "OFF_PLOT" } as const;
      if (input.produceId !== null) {
        const found = sql.exec<{ user_id: number; status: string }>(`SELECT user_id, status FROM produce WHERE id = ?`, input.produceId).toArray()[0];
        if (!found || found.user_id !== input.userId) return { ok: false, reason: "NOT_YOURS" } as const;
        if (found.status !== "held") return { ok: false, reason: "GONE" } as const;
      }
      if (!input.rotten) return { ok: false, reason: "NOT_ROTTEN" } as const;
      if (input.produceId !== null) sql.exec(`UPDATE produce SET status = 'composted' WHERE id = ?`, input.produceId);
      this.logSoil(input.userId, input.firstName, "compost", this.applySoilEvent(t, "compost"), s.now);
      return { ok: true } as const;
    });
  }

  // The card's last line ("Ann watered the garden. Thank you!"), kept so any later edit of the card can show it.
  async setCommunityLine(line: string): Promise<void> {
    this.ensureCommunity(nowSec());
    this.ctx.storage.sql.exec(`UPDATE community SET last_line = ? WHERE id = 1`, line);
  }

  // The garden's own posts are capped: POSTS_PER_DAY a fishing day, and one of each kind. Weekly and plots posts aren't claimed.
  async claimPost(kind: "trouble" | "big_crop"): Promise<boolean> {
    return this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      const day = this.dayNumber();
      const rows = sql.exec<{ kind: string }>(`SELECT kind FROM post_days WHERE day = ?`, day).toArray();
      if (rows.length >= CG.POSTS_PER_DAY || rows.some((r) => r.kind === kind)) return false;
      sql.exec(`INSERT INTO post_days (day, kind) VALUES (?, ?)`, day, kind);
      return true;
    });
  }

  // Who built the most soil in a span [from, to) through their own actions (positive soil_log rows only). A tie goes to whoever
  // got there first (their latest row is earlier), then the lower user id. The name is from their latest row.
  async topSoilBuilders(fromSec: number, toSec: number, n: number): Promise<{ userId: number; firstName: string; amount: number }[]> {
    return this.ctx.storage.sql
      .exec<{ user_id: number; first_name: string; amount: number }>(
        `SELECT user_id, first_name, SUM(amount) AS amount, MAX(at) AS last_at FROM soil_log WHERE at >= ? AND at < ? AND amount > 0
         GROUP BY user_id ORDER BY amount DESC, last_at ASC, user_id ASC LIMIT ?`,
        fromSec,
        toSec,
        Math.max(0, n)
      )
      .toArray()
      .map((r) => ({ userId: r.user_id, firstName: r.first_name, amount: r.amount }));
  }

  async topSoilBuilder(fromSec: number, toSec: number): Promise<{ userId: number; firstName: string; amount: number } | null> {
    return (await this.topSoilBuilders(fromSec, toSec, 1))[0] ?? null;
  }

  // Whether personal plots are open: the community garden is at its biggest size (after any judgement that came due).
  async personalOpen(): Promise<boolean> {
    return this.communityRun(() => this.ctx.storage.sql.exec<{ plots_open: number }>(`SELECT plots_open FROM community WHERE id = 1`).one().plots_open === 1);
  }

  async recordGardenCard(card: CardRef): Promise<void> {
    recordCard(this.ctx.storage.sql, card);
  }

  async latestGardenCard(): Promise<CardRef | null> {
    return latestCard(this.ctx.storage.sql);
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
