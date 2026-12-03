// The garden's growth rules: seasons, thirst, wilting, harvest and the plot ladder. Pure, no runtime imports, so
// scripts/test-garden.mjs can load it. Like the pet's meters, a tile is brought up to date lazily from its stored timestamp on
// every read (advanceTile); nothing ticks in the background.
import type { HolidayWindow, PlantType, Season } from "./garden-plants.js";

export const GARDEN_CONFIG = {
  WILT_AFTER_DRY_DAYS: 3, // after thirstDays without water
  DEATH_AFTER_DRY_DAYS: 7, // after thirstDays without water
  WILT_SETBACK: 0.25, // share of growth lost when a wilted plant is watered
  PLOTS: [
    // tier index -> side length and price; tier 0 is free
    { size: 3, price: 0 },
    { size: 4, price: 150 },
    { size: 5, price: 600 },
    { size: 6, price: 2000 },
  ],
  SEED_MAX_HELD: 20, // per plant
  SHARE_EVERY_DAYS: 1, // fishing days between shares per person
} as const;

export type TileState = "growing" | "thirsty" | "wilted" | "dead" | "ripe" | "dormant";

// A planted tile as stored. All times epoch seconds; growth and dry are days.
export interface TileRow {
  plant: string;
  plantedAt: number;
  growth: number; // moist, in-season days banked
  dry: number; // in-season days since the last watering
  harvests: number;
  dead: boolean; // sticky once true
  updatedAt: number;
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

// A fresh row for a seed planted now: counted as watered (dry 0), no growth yet.
export function plantTile(plantId: string, nowSec: number): TileRow {
  return { plant: plantId, plantedAt: nowSec, growth: 0, dry: 0, harvests: 0, dead: false, updatedAt: nowSec };
}

// Brings a tile from row.updatedAt to nowSec: splits the span at season (and holiday window) boundaries so each piece is wholly
// in or out of season. In season, dry advances by the piece's days, and growth advances only for the part of the piece before dry
// reaches thirstDays; the row is dead once dry >= thirstDays + DEATH_AFTER_DRY_DAYS (sticky). Growth caps at growDays. Out of
// season nothing advances (dormant). Returns a new row (updatedAt = nowSec). Pure.
export function advanceTile(row: TileRow, plant: PlantType, nowSec: number, lat: number): TileRow {
  if (nowSec <= row.updatedAt) return row;
  const next: TileRow = { ...row, updatedAt: nowSec };
  if (row.dead) return next;
  const deathAt = plant.thirstDays + GARDEN_CONFIG.DEATH_AFTER_DRY_DAYS;
  const cuts = [row.updatedAt, ...boundaries(plant, row.updatedAt, nowSec), nowSec];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const from = cuts[i]!;
    const to = cuts[i + 1]!;
    if (!inSeason(plant, from, lat)) continue;
    const days = (to - from) / DAY;
    const moistDays = Math.max(0, Math.min(days, plant.thirstDays - next.dry));
    next.growth = Math.min(plant.growDays, next.growth + moistDays);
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
  moisture: number; // 1 just watered, falling to 0 at thirstDays; 0 after
  progress: number; // growth / growDays, 0..1
} {
  const progress = Math.min(1, Math.max(0, row.growth / plant.growDays));
  const mature = row.growth >= plant.growDays - EPSILON;
  const last = plant.stages.length - 1;
  const stage = mature ? last : Math.min(last - 1, Math.floor(progress * last));
  const moisture = Math.max(0, 1 - row.dry / plant.thirstDays);
  const live = inSeason(plant, nowSec, lat);
  let state: TileState;
  if (row.dead) state = "dead";
  else if (!live) state = "dormant";
  else if (row.dry >= plant.thirstDays + GARDEN_CONFIG.WILT_AFTER_DRY_DAYS - EPSILON) state = "wilted";
  else if (row.dry >= plant.thirstDays - EPSILON) state = "thirsty";
  else if (mature && plant.harvest !== null) state = "ripe";
  else state = "growing";
  const emoji = state === "dead" ? "🍂" : state === "wilted" ? "🥀" : plant.stages[stage]!;
  return { state, emoji, stage, moisture, progress };
}

// Watering an up-to-date row: dry = 0; a wilted (not dead) plant loses WILT_SETBACK of its growth. Dead stays dead. Wilting is
// judged on dry alone, so a plant that went dormant while wilted still pays the setback.
export function waterTile(row: TileRow, plant: PlantType, nowSec: number, lat: number): TileRow {
  void lat;
  if (row.dead) return row;
  const wilted = row.dry >= plant.thirstDays + GARDEN_CONFIG.WILT_AFTER_DRY_DAYS - EPSILON;
  const growth = wilted ? row.growth * (1 - GARDEN_CONFIG.WILT_SETBACK) : row.growth;
  return { ...row, growth, dry: 0, updatedAt: nowSec };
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
  return { count, row: { ...row, harvests, growth: plant.growDays - harvest.regrowDays } };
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
