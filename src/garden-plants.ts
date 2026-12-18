// The garden's plant catalog: pure data with no runtime imports, so the sim and tests can load it (like GEAR_LINES and ITEMS in
// gear.ts). Plant ids are stored with every tile, seed and produce row, so they are never renamed or reused. The numbers
// are tuned with scripts/test-garden.mjs, which prints beans per tile per day for each plant.
export type PlantKind = "vegetable" | "fruit" | "flower" | "herb" | "tree";
export type Season = "spring" | "summer" | "fall" | "winter";

// A holiday window on the calendar (Eastern date), the same every year and in both hemispheres.
export interface HolidayWindow {
  month: number; // 1-12
  fromDay: number; // inclusive
  toDay: number; // inclusive
}

export interface PlantType {
  id: string; // stored, never renamed
  name: string;
  kind: PlantKind;
  stages: string[]; // emoji per stage; the last is mature
  seedPrice: number; // list price, beans
  growDays: number; // moist, in-season days to ripe (or to mature, for a decorative plant)
  seasons: Season[] | "all";
  holiday?: HolidayWindow; // a holiday plant: plantable and "in season" only inside the window
  thirstDays: number; // days one watering lasts
  wiltDays?: number; // dry days past thirstDays before it wilts (default GARDEN_CONFIG.WILT_AFTER_DRY_DAYS)
  deathDays?: number; // dry days past thirstDays before it dies (default GARDEN_CONFIG.DEATH_AFTER_DRY_DAYS)
  harvest: {
    produce: string; // emoji
    count: [number, number]; // inclusive
    regrowDays: number | null;
    maxHarvests: number | null; // with regrowDays: harvests before the plant is spent and the tile clears
  } | null; // null: always decorative
  value: number; // beans per fresh produce (0 for decorative)
  keepDays: [fresh: number, rotten: number]; // produce spoilage ([0, 0] for decorative)
  petFood: number; // food per produce; 0 = pets won't eat it
}

// One-harvest crop, always in season unless given seasons.
function crop(
  id: string,
  name: string,
  kind: PlantKind,
  stages: string[],
  seedPrice: number,
  growDays: number,
  seasons: Season[] | "all",
  produce: string,
  count: [number, number],
  value: number,
  keepDays: [number, number],
  petFood: number,
  regrow: { regrowDays: number; maxHarvests: number } | null = null,
): PlantType {
  return {
    id,
    name,
    kind,
    stages,
    seedPrice,
    growDays,
    seasons,
    thirstDays: 7,
    harvest: { produce, count, regrowDays: regrow ? regrow.regrowDays : null, maxHarvests: regrow ? regrow.maxHarvests : null },
    value,
    keepDays,
    petFood,
  };
}

// Always decorative: no harvest, no value, and hardier than a crop (14-28 days between waterings).
function decor(
  id: string,
  name: string,
  kind: PlantKind,
  stages: string[],
  seedPrice: number,
  growDays: number,
  seasons: Season[] | "all",
  thirstDays: number,
  holiday?: HolidayWindow,
): PlantType {
  return { id, name, kind, stages, seedPrice, growDays, seasons, ...(holiday ? { holiday } : {}), thirstDays, harvest: null, value: 0, keepDays: [0, 0], petFood: 0 };
}

export const PLANTS: PlantType[] = [
  // Year-round
  crop("lettuce", "Lettuce", "vegetable", ["🌱", "🥬"], 2, 2, "all", "🥬", [1, 1], 4, [2, 5], 6),
  crop("carrot", "Carrot", "vegetable", ["🌱", "🌿", "🥕"], 3, 3, "all", "🥕", [1, 2], 4, [5, 14], 10),
  crop("potato", "Potato", "vegetable", ["🌱", "🌿", "🥔"], 4, 5, "all", "🥔", [2, 3], 3, [7, 21], 12),
  crop("onion", "Onion", "vegetable", ["🌱", "🌿", "🧅"], 4, 6, "all", "🧅", [1, 2], 5, [7, 21], 0),
  crop("garlic", "Garlic", "vegetable", ["🌱", "🌿", "🧄"], 5, 8, "all", "🧄", [2, 4], 4, [7, 21], 0),
  crop("herbs", "Herbs", "herb", ["🌱", "🌿"], 8, 4, "all", "🌿", [1, 1], 3, [2, 5], 4, { regrowDays: 3, maxHarvests: 10 }),
  crop("tulip", "Tulip", "flower", ["🌱", "🌿", "🌷"], 4, 5, "all", "🌷", [1, 1], 8, [3, 7], 0),
  crop("rose", "Rose", "flower", ["🌱", "🌿", "🌹"], 12, 10, "all", "🌹", [1, 1], 8, [3, 7], 0, { regrowDays: 5, maxHarvests: 8 }),
  decor("daisy", "Daisy", "flower", ["🌱", "🌿", "🌼"], 2, 4, "all", 14),
  decor("cactus", "Cactus", "tree", ["🌱", "🌵"], 10, 14, "all", 28),
  decor("tree", "Tree", "tree", ["🌱", "🌿", "🌳"], 20, 21, "all", 21),
  // Winter
  crop("broccoli", "Broccoli", "vegetable", ["🌱", "🌿", "🥦"], 5, 6, ["winter"], "🥦", [1, 1], 9, [4, 10], 10),
  decor("evergreen", "Evergreen", "tree", ["🌱", "🌿", "🌲"], 15, 14, ["winter"], 21),
  // Spring
  crop("strawberry", "Strawberry", "fruit", ["🌱", "🌿", "🍓"], 15, 8, ["spring"], "🍓", [2, 3], 3, [2, 5], 6, { regrowDays: 4, maxHarvests: 8 }),
  crop("peas", "Peas", "vegetable", ["🌱", "🌿", "🫛"], 10, 6, ["spring"], "🫛", [2, 2], 3, [3, 7], 6, { regrowDays: 3, maxHarvests: 6 }),
  decor("cherry_blossom", "Cherry blossom", "tree", ["🌱", "🌿", "🌸"], 20, 21, ["spring"], 21),
  // Summer
  crop("tomato", "Tomato", "fruit", ["🌱", "🌿", "🍅"], 15, 8, ["summer"], "🍅", [2, 2], 4, [3, 8], 8, { regrowDays: 4, maxHarvests: 8 }),
  crop("corn", "Corn", "vegetable", ["🌱", "🌿", "🌽"], 6, 9, ["summer"], "🌽", [1, 2], 8, [4, 10], 12),
  crop("pepper", "Pepper", "vegetable", ["🌱", "🌿", "🌶️"], 12, 8, ["summer"], "🌶️", [1, 2], 5, [5, 12], 0, { regrowDays: 4, maxHarvests: 8 }),
  crop("watermelon", "Watermelon", "fruit", ["🌱", "🌿", "🍉"], 25, 14, ["summer"], "🍉", [1, 1], 50, [7, 21], 25),
  crop("sunflower", "Sunflower", "flower", ["🌱", "🌿", "🌻"], 6, 10, ["summer"], "🌻", [1, 1], 15, [4, 10], 0),
  // Fall
  crop("pumpkin", "Pumpkin", "vegetable", ["🌱", "🌿", "🎃"], 20, 14, ["fall"], "🎃", [1, 1], 45, [14, 45], 25),
  crop("apple", "Apple tree", "fruit", ["🌱", "🌿", "🌳", "🍎"], 40, 21, ["fall"], "🍎", [3, 5], 4, [7, 21], 10, { regrowDays: 7, maxHarvests: 10 }),
  // Holidays: no seasons, only a window. Out of it they rest, keeping their stage.
  decor("holiday_tree", "Holiday tree", "tree", ["🌱", "🎄"], 15, 7, [], 14, { month: 12, fromDay: 1, toDay: 31 }),
  decor("shamrock", "Shamrock", "flower", ["🌱", "☘️"], 5, 3, [], 14, { month: 3, fromDay: 1, toDay: 17 }),
];

export const PLANT_BY_ID: Map<string, PlantType> = new Map(PLANTS.map((p) => [p.id, p]));

export function isPlantId(value: unknown): value is string {
  return typeof value === "string" && PLANT_BY_ID.has(value);
}

export function isDecorative(plant: PlantType): boolean {
  return plant.harvest === null;
}
