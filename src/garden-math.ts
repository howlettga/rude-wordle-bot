// The garden's growth rules: seasons, thirst, wilting, harvest and the plot ladder. Pure, no runtime imports, so
// scripts/test-garden.mjs can load it. Like the pet's meters, a tile is brought up to date lazily from its stored timestamp on
// every read (advanceTile); nothing ticks in the background.
import type { HolidayWindow, PlantType, Season } from "./garden-plants.js";

export const GARDEN_CONFIG = {
  WILT_AFTER_DRY_DAYS: 3, // after thirstDays without water
  DEATH_AFTER_DRY_DAYS: 7, // after thirstDays without water
  WILT_SETBACK: 0.25, // share of growth lost when a wilted plant is watered
  // A watering adds this share of the bar (from empty, for a thirsty or wilted plant). The bar holds up to WATER_MAX; past full
  // (1) the plant is waterlogged: it banks no growth and takes no water until it drains back to full, at the usual rate.
  WATER_STEP: 0.5,
  WATER_MAX: 1.5,
  PLOTS: [
    // tier index -> side length and price; tier 0 is free
    { size: 3, price: 0 },
    { size: 4, price: 150 },
    { size: 5, price: 600 },
    { size: 6, price: 2000 },
  ],
  SEED_MAX_HELD: 20, // per plant
  SHARE_EVERY_DAYS: 1, // fishing days between shares per person
  // Our Community Garden: one shared plot per chat (see docs/garden-plan.md). Soil numbers are never shown to players; the page
  // gets a band and the card gets a mood. Tuned with the soil sim in scripts/test-garden.mjs.
  COMMUNITY: {
    START_SIZE: 6,
    MIN_SIZE: 4,
    MAX_SIZE: 8,
    GRACE_HOURS: 24, // after ripening, only the planter can harvest (not for garden-owned plants)
    SEED_AFTER_DAYS: 3, // ripe and unpicked this many days after the grace window: the crop goes to seed
    ESTABLISH_EXTRA_DAYS: 4, // established at max(MIN, growDays + EXTRA) days in the ground
    ESTABLISH_MIN_DAYS: 7,
    CAN_SIZE: 3, // the chat's shared can: each watering returns CAN_REFILL_MINUTES after use
    CAN_REFILL_MINUTES: 30,
    // Your own, non-garden-owned, living plants at once, by the land's size: each entry holds from its size up, so a bigger land
    // (MAX_SIZE raised later) only needs another entry. A shrink below an entry keeps what's planted; you just can't add more.
    PLANTS_BY_SIZE: [
      { fromSize: 0, plants: 3 },
      { fromSize: 8, plants: 4 },
    ],
    // Many hands, so the shared garden drinks faster than a personal plot and the can is worth sharing (see communityPace).
    THIRST: {
      CROP_DAYS: 2, // every harvestable plant
      DECOR_DIVISOR: 4, // a decorative plant's personal thirstDays / this, rounded, kept within MIN..MAX (14 -> 4, 21 -> 5, 28 -> 7)
      DECOR_MIN_DAYS: 4,
      DECOR_MAX_DAYS: 7,
      WILT_AFTER_DRY_DAYS: 1, // after thirstDays
      DEATH_AFTER_DRY_DAYS: 4, // after thirstDays: three days wilted, so a quiet weekend wilts but doesn't kill
    },
    JUDGE_WEEKDAY: 0, // Sunday; judged on the first touch after that day's sunrise
    GROW_ABOVE: 55, // the week's average soil above this grows the plot a size
    SHRINK_BELOW: 50, // below this shrinks it; anything from SHRINK_BELOW to GROW_ABOVE holds
    SEEDLINGS: 2, // a crop gone to seed self-sows this many seedlings into empty tiles around it (fewer if there's less room)
    SOIL: {
      START: 50,
      NEUTRAL: 50,
      DRIFT: 0.05, // daily, toward NEUTRAL
      LIVING: 0.5, // daily per tile
      PERENNIAL_OR_COVER: 1,
      MULCH: 0.2, // dead plants left in place: the earth heals itself under them
      BARE: 0, // bare land rests: neither builds nor wears
      DIVERSITY_SPECIES: 6, // daily bonus per planted tile when this many species grow at once
      DIVERSITY_BONUS: 0.25,
      CHOP_DROP: 8,
      GO_TO_SEED: 5,
      COMPOST: 6,
      TILL: -8,
      HARVEST_ONCE: -6,
      HARVEST_REGROW: -2,
      GROWTH_AT_100: 1.25, // growth scale, linear through 1 at 50
      GROWTH_AT_0: 0.8,
      YIELD_BONUS_AT: 80, // +1 harvest count at this soil or above
      YIELD_PENALTY_BELOW: 20, // -1 (never below 1) under this
    },
    VALUE_MULTIPLIER: 3, // community produce sells for this times the plant's value (personal-plot produce sells at value)
    BIG_CROP_VALUE: 120, // a pick worth this much (at the community price), picked from a neighbour, posts to the chat
    TROUBLE_SHARE: 1 / 3,
    POSTS_PER_DAY: 2,
  },
} as const;

export type TileState = "growing" | "thirsty" | "wilted" | "dead" | "ripe" | "dormant";

// A planted tile as stored. All times epoch seconds; growth and dry are days.
export interface TileRow {
  plant: string;
  plantedAt: number;
  growth: number; // moist, in-season days banked
  dry: number; // in-season days of water used up: thirstDays * (1 - the bar), so negative while waterlogged
  harvests: number;
  dead: boolean; // sticky once true
  updatedAt: number;
  ripeAt: number | null; // the moment growth reached growDays (harvestable plants only); null while growing and after a harvest
  soil: number; // 0..100, kept by the caller across plantings; personal plots leave it at 50 and ignore it
}

const DAY = 86400;
const EPSILON = 1e-9;

// The Eastern calendar helpers are local copies of the few in eastern-time.ts we need (that module is not importable from a pure
// module). They only use the global Intl, like it does.
const EASTERN_PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
  hourCycle: "h23",
});

function easternDate(epochSec: number): { year: number; month: number; day: number; wallAsUtcMs: number } {
  const p: Record<string, number> = {};
  for (const part of EASTERN_PARTS.formatToParts(new Date(epochSec * 1000))) p[part.type] = Number(part.value);
  return { year: p.year!, month: p.month!, day: p.day!, wallAsUtcMs: Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) };
}

// The epoch second of Eastern midnight at the start of a day. Out-of-range days roll over like Date.UTC, so day + 1 past the end
// of a month is fine. Midnight exists exactly once in Eastern time (DST shifts happen at 2am), so one correction is enough.
function easternMidnight(year: number, month: number, day: number): number {
  const wallMs = Date.UTC(year, month - 1, day);
  const offsetAt = (ms: number) => easternDate(Math.floor(ms / 1000)).wallAsUtcMs - Math.floor(ms / 1000) * 1000;
  const guess = wallMs - offsetAt(wallMs);
  return Math.floor((wallMs - offsetAt(guess)) / 1000);
}

const NORTH_SEASON_BY_MONTH: Season[] = [
  "winter", // Jan
  "winter", // Feb
  "spring", // Mar
  "spring",
  "spring",
  "summer", // Jun
  "summer",
  "summer",
  "fall", // Sep
  "fall",
  "fall",
  "winter", // Dec
];
const OPPOSITE: Record<Season, Season> = { spring: "fall", summer: "winter", fall: "spring", winter: "summer" };

// Season at an instant for a latitude (meteorological; flipped when lat < 0). Months by the Eastern calendar.
export function seasonAt(nowSec: number, lat: number): Season {
  const season = NORTH_SEASON_BY_MONTH[easternDate(nowSec).month - 1]!;
  return lat < 0 ? OPPOSITE[season] : season;
}

function inHoliday(window: HolidayWindow, nowSec: number): boolean {
  const { month, day } = easternDate(nowSec);
  return month === window.month && day >= window.fromDay && day <= window.toDay;
}

// Whether a plant grows at this instant: "all", its seasons, or inside its holiday window.
export function inSeason(plant: PlantType, nowSec: number, lat: number): boolean {
  if (plant.holiday) return inHoliday(plant.holiday, nowSec);
  if (plant.seasons === "all") return true;
  return plant.seasons.includes(seasonAt(nowSec, lat));
}

// Every instant strictly inside (from, to) where inSeason can change for this plant, ascending: Eastern month starts for a
// seasonal plant, the window's start and end for a holiday plant, none for a year-round one.
function boundaries(plant: PlantType, from: number, to: number): number[] {
  const out: number[] = [];
  const start = easternDate(from);
  const end = easternDate(to);
  if (plant.holiday) {
    const h = plant.holiday;
    for (let year = start.year; year <= end.year; year++) {
      out.push(easternMidnight(year, h.month, h.fromDay), easternMidnight(year, h.month, h.toDay + 1));
    }
  } else if (plant.seasons !== "all") {
    let year = start.year;
    let month = start.month;
    while (year < end.year || (year === end.year && month <= end.month)) {
      out.push(easternMidnight(year, month, 1));
      month++;
      if (month > 12) {
        month = 1;
        year++;
      }
    }
  }
  return out.filter((t) => t > from && t < to).sort((a, b) => a - b);
}

// Dry days past thirstDays before a plant wilts, and before it dies (its own pace, or the personal-plot defaults).
export function wiltAfter(plant: PlantType): number {
  return plant.wiltDays ?? GARDEN_CONFIG.WILT_AFTER_DRY_DAYS;
}
export function deathAfter(plant: PlantType): number {
  return plant.deathDays ?? GARDEN_CONFIG.DEATH_AFTER_DRY_DAYS;
}

// The plant as Our Community Garden grows it: same plant, thirstier (COMMUNITY.THIRST). Every community tile is advanced,
// viewed and watered with this; personal plots use the catalog plant as it is.
export function communityPace(plant: PlantType): PlantType {
  const T = GARDEN_CONFIG.COMMUNITY.THIRST;
  const thirstDays = plant.harvest
    ? T.CROP_DAYS
    : Math.min(T.DECOR_MAX_DAYS, Math.max(T.DECOR_MIN_DAYS, Math.round(plant.thirstDays / T.DECOR_DIVISOR)));
  return { ...plant, thirstDays, wiltDays: T.WILT_AFTER_DRY_DAYS, deathDays: T.DEATH_AFTER_DRY_DAYS };
}

// A fresh row for a seed planted now: counted as watered (dry 0), no growth yet.
// The tile's soil carries over from whatever was there (default neutral, which is all a personal plot uses).
export function plantTile(plantId: string, nowSec: number, soil: number = GARDEN_CONFIG.COMMUNITY.SOIL.NEUTRAL): TileRow {
  return { plant: plantId, plantedAt: nowSec, growth: 0, dry: 0, harvests: 0, dead: false, updatedAt: nowSec, ripeAt: null, soil };
}

// Brings a tile from row.updatedAt to nowSec: splits the span at season (and holiday window) boundaries so each piece is wholly
// in or out of season. In season, dry advances by the piece's days, and growth advances only for the part of the piece while dry
// is in [0, thirstDays) (below 0 it is waterlogged, from thirstDays it is thirsty); the row is dead once dry >= thirstDays +
// DEATH_AFTER_DRY_DAYS (sticky). Growth caps at growDays. Out of season nothing advances (dormant). Returns a new row
// (updatedAt = nowSec). Pure.
// growthScale (default 1) multiplies the growth a moist piece banks, so rich soil ripens a plant sooner; thirst is unaffected. When
// growth reaches growDays on a harvestable plant, ripeAt is the exact instant it did so. A caller advancing soil too passes the
// soil at the start of each piece (split at day boundaries; this never loops per hour).
export function advanceTile(row: TileRow, plant: PlantType, nowSec: number, lat: number, growthScale: number = 1): TileRow {
  if (nowSec <= row.updatedAt) return row;
  const next: TileRow = { ...row, ripeAt: row.ripeAt ?? null, updatedAt: nowSec };
  if (row.dead) return next;
  const deathAt = plant.thirstDays + deathAfter(plant);
  const cuts = [row.updatedAt, ...boundaries(plant, row.updatedAt, nowSec), nowSec];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const from = cuts[i]!;
    const to = cuts[i + 1]!;
    if (!inSeason(plant, from, lat)) continue;
    const days = (to - from) / DAY;
    const soggyDays = Math.min(days, Math.max(0, -next.dry)); // the start of the piece spent draining back to full
    const moistDays = Math.max(0, Math.min(next.dry + days, plant.thirstDays) - Math.max(next.dry, 0));
    const before = next.growth;
    next.growth = Math.min(plant.growDays, before + moistDays * growthScale);
    if (plant.harvest && next.ripeAt === null && before < plant.growDays - EPSILON && next.growth >= plant.growDays - EPSILON) {
      next.ripeAt = Math.min(to, Math.round(from + (soggyDays + (plant.growDays - before) / growthScale) * DAY));
    }
    next.dry += days;
    if (next.dry >= deathAt - EPSILON) {
      next.dry = deathAt;
      next.dead = true;
      break;
    }
  }
  return next;
}

// The derived view of an up-to-date row.
export function tileView(
  row: TileRow,
  plant: PlantType,
  nowSec: number,
  lat: number,
): {
  state: TileState; // dead > dormant > wilted > thirsty > ripe > growing (first match wins)
  emoji: string; // 🍂 when dead, 🥀 when wilted, else the stage emoji
  stage: number; // 0..stages-1; the last only when ripe/mature
  moisture: number; // the bar: 1 full, up to WATER_MAX when waterlogged, falling to 0 at thirstDays; 0 after
  waterlogged: boolean; // the bar is past full (a living plant only)
  progress: number; // growth / growDays, 0..1
} {
  const progress = Math.min(1, Math.max(0, row.growth / plant.growDays));
  const mature = row.growth >= plant.growDays - EPSILON;
  const last = plant.stages.length - 1;
  const stage = mature ? last : Math.min(last - 1, Math.floor(progress * last));
  const moisture = Math.min(GARDEN_CONFIG.WATER_MAX, Math.max(0, 1 - row.dry / plant.thirstDays));
  const waterlogged = !row.dead && row.dry < -EPSILON;
  const live = inSeason(plant, nowSec, lat);
  let state: TileState;
  if (row.dead) state = "dead";
  else if (!live) state = "dormant";
  else if (row.dry >= plant.thirstDays + wiltAfter(plant) - EPSILON) state = "wilted";
  else if (row.dry >= plant.thirstDays - EPSILON) state = "thirsty";
  else if (mature && plant.harvest !== null) state = "ripe";
  else state = "growing";
  const emoji = state === "dead" ? "🍂" : state === "wilted" ? "🥀" : plant.stages[stage]!;
  return { state, emoji, stage, moisture, waterlogged, progress };
}

// Whether an up-to-date row can take more water: living, and not waterlogged (a waterlogged plant takes none until it drains back
// to full, so one watering past full, to at most WATER_MAX, is all the harm a single can can do).
export function canWater(row: TileRow, plant: PlantType): boolean {
  void plant;
  return !row.dead && row.dry >= -EPSILON;
}

// Whether a watering now would leave the bar past full (the "water the thirstiest" picks never do this).
export function wouldWaterlog(row: TileRow, plant: PlantType): boolean {
  return Math.min(row.dry, plant.thirstDays) - GARDEN_CONFIG.WATER_STEP * plant.thirstDays < -EPSILON;
}

// Watering an up-to-date row adds WATER_STEP of the bar, counted from empty for a thirsty or wilted plant, and never past
// WATER_MAX. A wilted (not dead) plant loses WILT_SETBACK of its growth. Dead stays dead. Wilting is judged on dry alone, so a
// plant that went dormant while wilted still pays the setback.
export function waterTile(row: TileRow, plant: PlantType, nowSec: number, lat: number): TileRow {
  void lat;
  if (row.dead) return row;
  const wilted = row.dry >= plant.thirstDays + wiltAfter(plant) - EPSILON;
  const growth = wilted ? row.growth * (1 - GARDEN_CONFIG.WILT_SETBACK) : row.growth;
  // A wilted plant that loses growth is no longer ripe; it ripens again when it regrows.
  const ripeAt = growth >= plant.growDays - EPSILON ? (row.ripeAt ?? null) : null;
  const floor = -(GARDEN_CONFIG.WATER_MAX - 1) * plant.thirstDays;
  const dry = Math.max(floor, Math.min(row.dry, plant.thirstDays) - GARDEN_CONFIG.WATER_STEP * plant.thirstDays);
  return { ...row, growth, dry, updatedAt: nowSec, ripeAt };
}

// Harvest an up-to-date ripe row: the count rolled from random() in [0,1), and the row after (null when the tile clears:
// a one-harvest plant, or the last of maxHarvests). A regrowing plant drops back to growDays - regrowDays.
export function harvestTile(row: TileRow, plant: PlantType, random: () => number): { count: number; row: TileRow | null } {
  const harvest = plant.harvest;
  if (!harvest) return { count: 0, row };
  const [min, max] = harvest.count;
  const count = Math.min(max, min + Math.floor(random() * (max - min + 1)));
  const harvests = row.harvests + 1;
  if (harvest.regrowDays === null || (harvest.maxHarvests !== null && harvests >= harvest.maxHarvests)) return { count, row: null };
  return { count, row: { ...row, harvests, growth: plant.growDays - harvest.regrowDays, ripeAt: null } };
}

export function canPlant(plant: PlantType, nowSec: number, lat: number): boolean {
  return inSeason(plant, nowSec, lat);
}

export function plotSize(tier: number): number {
  const plots = GARDEN_CONFIG.PLOTS;
  return plots[Math.max(0, Math.min(plots.length - 1, Math.floor(tier)))]!.size;
}

export function nextPlot(tier: number): { tier: number; size: number; price: number } | null {
  const next = GARDEN_CONFIG.PLOTS[tier + 1];
  return next ? { tier: tier + 1, size: next.size, price: next.price } : null;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Our Community Garden: soil, ownership, the shared can and the Sunday judgement. All pure; the Garden DO supplies the clock, the
// sunrise and the storage.

const SOIL = GARDEN_CONFIG.COMMUNITY.SOIL;
const CG = GARDEN_CONFIG.COMMUNITY;

export type SoilBand = "rich" | "good" | "neutral" | "tired" | "depleted";
export type LandMood = "thriving" | "healthy" | "needs_love" | "struggling";
export type SoilCover = "living" | "perennial_or_cover" | "mulch" | "bare";
export type SoilEventKind = "chop_drop" | "go_to_seed" | "compost" | "till" | "harvest_once" | "harvest_regrow";

const clampSoil = (soil: number): number => Math.max(0, Math.min(100, soil));

// The band the page colours a tile by. The only form soil takes outside the Garden DO.
export function soilBand(soil: number): SoilBand {
  if (soil >= 75) return "rich";
  if (soil >= 58) return "good";
  if (soil >= 42) return "neutral";
  if (soil >= 25) return "tired";
  return "depleted";
}

// The land's mood from the average soil of the visible tiles.
export function landMood(averageSoil: number): LandMood {
  if (averageSoil >= 62) return "thriving";
  if (averageSoil >= 50) return "healthy";
  if (averageSoil >= 38) return "needs_love";
  return "struggling";
}

// Growth multiplier: GROWTH_AT_0 at soil 0, 1 at 50, GROWTH_AT_100 at 100, linear between.
export function soilGrowthScale(soil: number): number {
  const s = clampSoil(soil);
  return s >= SOIL.NEUTRAL
    ? 1 + ((s - SOIL.NEUTRAL) / (100 - SOIL.NEUTRAL)) * (SOIL.GROWTH_AT_100 - 1)
    : 1 - ((SOIL.NEUTRAL - s) / SOIL.NEUTRAL) * (1 - SOIL.GROWTH_AT_0);
}

// A harvest count after the soil: +1 in rich soil, -1 (never below 1) in worn-out soil.
export function soilYield(count: number, soil: number): number {
  if (soil >= SOIL.YIELD_BONUS_AT) return count + 1;
  if (soil < SOIL.YIELD_PENALTY_BELOW) return Math.max(1, count - 1);
  return count;
}

// A tile's soil after `days` (fractional) with the given cover. Each day adds the cover's rate (plus the diversity bonus on a
// planted tile), then drifts DRIFT of the way back to NEUTRAL, which has a closed form: the soil moves toward the fixed point
// NEUTRAL + rate / DRIFT by (1 - DRIFT) per day. Pieces compose exactly, so the caller can split at day boundaries freely.
export function soilAfter(soil: number, days: number, cover: SoilCover, diverse: boolean): number {
  if (days <= 0) return clampSoil(soil);
  const base = cover === "living" ? SOIL.LIVING : cover === "perennial_or_cover" ? SOIL.PERENNIAL_OR_COVER : cover === "mulch" ? SOIL.MULCH : SOIL.BARE;
  const rate = base + (diverse && cover !== "bare" ? SOIL.DIVERSITY_BONUS : 0);
  const fixed = SOIL.NEUTRAL + rate / SOIL.DRIFT;
  return clampSoil(fixed + (soil - fixed) * Math.pow(1 - SOIL.DRIFT, days));
}

// A one-off change to a tile's soil.
export function soilEvent(soil: number, event: SoilEventKind): number {
  const delta = {
    chop_drop: SOIL.CHOP_DROP,
    go_to_seed: SOIL.GO_TO_SEED,
    compost: SOIL.COMPOST,
    till: SOIL.TILL,
    harvest_once: SOIL.HARVEST_ONCE,
    harvest_regrow: SOIL.HARVEST_REGROW,
  }[event];
  return clampSoil(soil + delta);
}

// Regrowing plants and decorative ones keep living roots and cover on the tile, so they build soil faster.
export function isPerennialOrCover(plant: PlantType): boolean {
  return plant.harvest === null || plant.harvest.regrowDays !== null;
}

// Epoch seconds when a plant counts as established: max(ESTABLISH_MIN_DAYS, growDays + ESTABLISH_EXTRA_DAYS) days in the ground.
export function establishedAt(plantedAt: number, plant: PlantType): number {
  return plantedAt + Math.max(CG.ESTABLISH_MIN_DAYS, plant.growDays + CG.ESTABLISH_EXTRA_DAYS) * DAY;
}

// When the planter's first-dibs window ends, or null if the plant hasn't ripened. Garden-owned plants ignore it (see mayHarvest).
export function graceEndsAt(row: TileRow): number | null {
  return row.ripeAt === null || row.ripeAt === undefined ? null : row.ripeAt + CG.GRACE_HOURS * 3600;
}

// Whether this person may pick a plant right now: it must have ripened (ripeAt set, not dead), then its planter always may, and
// anyone may once it is garden-owned, has no planter, or its grace window is over. The caller checks the tile's state (a thirsty
// ripe plant is not pickable) and the soil.
export function mayHarvest(row: TileRow, planterId: number | null, garden: boolean, userId: number, nowSec: number): boolean {
  if (row.dead || row.ripeAt === null || row.ripeAt === undefined || nowSec < row.ripeAt) return false;
  if (garden || planterId === null || planterId === userId) return true;
  return nowSec >= (graceEndsAt(row) ?? 0);
}

// When a ripe, unpicked crop goes to seed: ripeAt, plus the grace window for a planter's plant, plus SEED_AFTER_DAYS. Null if
// it hasn't ripened.
export function goesToSeedAt(row: TileRow, garden: boolean): number | null {
  if (row.ripeAt === null || row.ripeAt === undefined) return null;
  return row.ripeAt + (garden ? 0 : CG.GRACE_HOURS * 3600) + CG.SEED_AFTER_DAYS * DAY;
}

// Pulling: your own plant any time, anyone's when it is wilted or dead.
export function mayPull(state: TileState, planterId: number | null, userId: number): boolean {
  if (planterId !== null && planterId === userId) return true;
  return state === "wilted" || state === "dead";
}

// Planting on a tile: always when it is empty or dead, otherwise only over an established plant that is not inside its grace
// window. A garden-owned plant has no grace window, so the caller passes garden = true to skip that check.
export function mayPlantOver(row: TileRow | null, state: TileState | null, plant: PlantType | null, nowSec: number, garden: boolean = false): boolean {
  if (row === null || state === null || plant === null || state === "dead") return true;
  if (nowSec < establishedAt(row.plantedAt, plant)) return false;
  if (garden) return true;
  const grace = graceEndsAt(row);
  return grace === null || nowSec >= grace;
}

// How many plants of your own you may have growing at once on a land this size (PLANTS_BY_SIZE).
export function plantsPerPerson(size: number): number {
  let plants: number = CG.PLANTS_BY_SIZE[0].plants;
  for (const step of CG.PLANTS_BY_SIZE) if (size >= step.fromSize) plants = step.plants;
  return plants;
}

// The land after `judgements` Sunday judgements in a row, each deciding on the same average (the caller re-averages between them
// if it settles soil in between): above GROW_ABOVE grows a size, below SHRINK_BELOW shrinks, in between holds, always within
// MIN..MAX. The hold band is wide on purpose: the earth keeps a left-alone garden a little above neutral, and only real care
// grows it.
export function judgeLand(size: number, averageSoil: number, judgements: number): { size: number; results: ("grew" | "shrank" | "stayed")[] } {
  const results: ("grew" | "shrank" | "stayed")[] = [];
  let now = size;
  for (let i = 0; i < judgements; i++) {
    if (averageSoil > CG.GROW_ABOVE && now < CG.MAX_SIZE) {
      now++;
      results.push("grew");
    } else if (averageSoil < CG.SHRINK_BELOW && now > CG.MIN_SIZE) {
      now--;
      results.push("shrank");
    } else {
      results.push("stayed");
    }
  }
  return { size: now, results };
}

// The Sunday-at-sunrise moments in (fromSec, toSec], ascending. sunriseOf takes the epoch second of an Eastern midnight and
// returns that day's sunrise (the DO passes the chat's fishing-day sunrise, which keeps this module free of imports). Days and
// the weekday are Eastern, like the seasons.
export function judgementsBetween(fromSec: number, toSec: number, sunriseOf: (dayStartSec: number) => number): number[] {
  const out: number[] = [];
  if (toSec <= fromSec) return out;
  const first = easternDate(fromSec - DAY);
  const last = easternDate(toSec);
  const lastKey = Date.UTC(last.year, last.month - 1, last.day);
  for (let offset = 0; ; offset++) {
    const ms = Date.UTC(first.year, first.month - 1, first.day + offset);
    if (ms > lastKey) break;
    const d = new Date(ms);
    if (d.getUTCDay() !== CG.JUDGE_WEEKDAY) continue;
    const sunrise = sunriseOf(easternMidnight(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()));
    if (sunrise > fromSec && sunrise <= toSec) out.push(sunrise);
  }
  return out;
}

// The n plants most overdue for water, most overdue first (dry as a share of thirstDays; ties keep the caller's order). Dead
// plants are left out. The caller filters to thirsty or wilted ones first when it only wants those.
export function thirstiest<T extends { row: TileRow; plant: PlantType }>(tiles: T[], n: number): T[] {
  return tiles
    .map((tile, index) => ({ tile, index, overdue: tile.row.dry / tile.plant.thirstDays }))
    .filter(({ tile }) => !tile.row.dead)
    .sort((a, b) => b.overdue - a.overdue || a.index - b.index)
    .slice(0, Math.max(0, n))
    .map(({ tile }) => tile);
}

// The shared can: of the last CAN_SIZE uses, each still out until CAN_REFILL_MINUTES after it was used. nextAt is when the
// soonest one comes back (null when the can is full).
export function canState(usedAt: number[], nowSec: number): { available: number; nextAt: number | null } {
  const back = CG.CAN_REFILL_MINUTES * 60;
  const out = [...usedAt]
    .sort((a, b) => b - a)
    .slice(0, CG.CAN_SIZE)
    .filter((t) => t + back > nowSec)
    .map((t) => t + back);
  return { available: CG.CAN_SIZE - out.length, nextAt: out.length ? Math.min(...out) : null };
}
