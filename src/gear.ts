// What the General Store sells (see store.ts and the Store DO), and what each piece does to a cast (see
// CastGear in fishing-math.ts). Pure data, no runtime imports, so scripts/sim-fishing.mjs can load it.
//
// Four upgrade lines, bought one tier at a time and kept forever (the cooler is below), plus worms, which are used up:
//   🎣 Rod  - bigger fish: each catch's weight is rolled more than once and the biggest kept (see rollCatch).
//             Fiberglass rolls twice half the time, Carbon twice, Legendary three times. That's a big lift to
//             everyday catches (a Legendary rod's typical fish is about 1.85x) and a smaller one to trophies, so
//             the leaderboard stays about fishing more than shopping (the sim checks records don't run away).
//   🚣 Boat - fish away from the crowd: the lake counts only part of today's earlier casts against you.
//             It never makes the lake better than empty, so early casters aren't beaten, only matched.
//   📜 License - more legal casts a day (see castLegality in fishing-math.ts). Not cast gear: the cast gets it as its own
//             input (licenseCasts). A later legal cast fishes the same spot again, a little worse and mostly junk, so a
//             license is a modest raise, not a multiplier (the sim checks it). Bought only on the store page.
//   🪱 Worms - one per cast, used automatically on your next /fish: half the junk. A held good in the item registry
//             below (ITEMS.worms, bought on the store page's Goods), not a gear line.
// Tier 0 is what everyone starts with, free. Prices are in beans, set by how long they take a player to earn: about
// 25 beans a day selling everything they catch (the sim prints this). Rods: Fiberglass in about 2 days, Carbon about 2
// weeks, Legendary about 2 months. Boats cost more (Rowboat about 2 days, Bass boat about 3 weeks, Yacht about 3
// months), since a boat is the bigger help: late in a busy day, a yacht turns a fished-out lake back into a good one.
// Feeding the pet some of your fish stretches all of these. Tier names are stored as ledger labels, but tiers are
// stored by number, so names can change freely; never reorder them.
export type GearLine = "rod" | "boat" | "license" | "cooler";

export interface GearTier {
  name: string;
  price: number;
  effect: number; // rod: weight rolls per catch, keeping the biggest (see rollCatch); boat: lake relief (0-1); license: legal casts a day; cooler: the spoil rate (see spoilAgeDays)
  pitch?: string; // what this tier does, when it says more than the line's pitch (the license's casts)
}

export const GEAR_LINES: Record<GearLine, { emoji: string; pitch: string; tiers: GearTier[] }> = {
  rod: {
    emoji: "🎣",
    pitch: "bigger fish on every cast",
    tiers: [
      { name: "Basic rod", price: 0, effect: 1 },
      { name: "Fiberglass rod", price: 40, effect: 1.5 },
      { name: "Carbon rod", price: 350, effect: 2 },
      { name: "Legendary rod", price: 1500, effect: 3 },
    ],
  },
  boat: {
    emoji: "🚣",
    pitch: "fish away from the crowd when the lake's busy",
    tiers: [
      { name: "Inner tube", price: 0, effect: 0 },
      { name: "Rowboat", price: 60, effect: 0.25 },
      { name: "Bass boat", price: 600, effect: 0.5 },
      { name: "Yacht", price: 2500, effect: 0.75 },
    ],
  },
  license: {
    emoji: "📜",
    pitch: "more casts a day",
    tiers: [
      { name: "Basic license", price: 0, effect: 1, pitch: "1 cast a day" },
      { name: "Fishing license", price: 250, effect: 2, pitch: "2 casts a day" },
      { name: "Angler's license", price: 1000, effect: 3, pitch: "3 casts a day" },
      { name: "Master angler's license", price: 3000, effect: 4, pitch: "4 casts a day" },
    ],
  },
  cooler: {
    emoji: "🧊",
    pitch: "fish keep longer",
    tiers: [
      { name: "Bucket", price: 0, effect: 1, pitch: "fish spoil at the usual speed" },
      { name: "Cooler", price: 50, effect: 0.5, pitch: "fish spoil half as fast" },
      { name: "Ice chest", price: 200, effect: 0.25, pitch: "fish spoil a quarter as fast" },
      { name: "Deep freezer", price: 600, effect: 0, pitch: "fish never spoil" },
    ],
  },
};

// 🪱 Worms and the 🗺️ tide chart are goods now: see ITEMS.worms and ITEMS.chart below (price, cap, days per buy). Only what a
// worm does to a cast lives here: it multiplies the junk chance.
export const WORM_JUNK_MULTIPLIER = 0.5;

export interface AnglerGear {
  rod: number; // tier index into GEAR_LINES.rod.tiers
  boat: number;
  license: number;
  cooler: number;
  worms: number; // held worms: the Store DO's items row for "worms" (the gear table's worms column is retired), filled in by gearOf
}

export const STARTER_GEAR: AnglerGear = { rod: 0, boat: 0, license: 0, cooler: 0, worms: 0 };

// The cooler line's spoil rates by tier (see spoilAgeDays).
export const COOLER_RATES: readonly number[] = GEAR_LINES.cooler.tiers.map((t) => t.effect);

// The list prices of the tiers this gear owns, summed over every line (a Fishing license + Carbon rod + Rowboat + Cooler is
// 250 + 350 + 60 + 50): what the impound lot's release fee is a share of (see impoundFee in warden-math.ts).
export function ownedListPrice(owned: Pick<AnglerGear, GearLine>): number {
  return (Object.keys(GEAR_LINES) as GearLine[]).reduce((sum, line) => sum + (GEAR_LINES[line].tiers[owned[line]]?.price ?? 0), 0);
}

// The license's legal casts a day (see castLegality). Suspension is the Fishing DO's business, not the gear's.
export function licenseCasts(gear: AnglerGear): number {
  return GEAR_LINES.license.tiers[gear.license]?.effect ?? 1;
}

// What this gear does to a cast. useWorm: whether this cast gets one of the angler's worms.
// rareWeight is Big Game's perk, which the Store DO answers (see Store.castPerks); 1 without it.
export function castGear(
  gear: AnglerGear,
  useWorm: boolean,
  rareWeight = 1
): { rolls: number; lakeRelief: number; junk: number; rareWeight: number } {
  return {
    rolls: GEAR_LINES.rod.tiers[gear.rod]?.effect ?? 1,
    lakeRelief: GEAR_LINES.boat.tiers[gear.boat]?.effect ?? 0,
    junk: useWorm ? WORM_JUNK_MULTIPLIER : 1,
    rareWeight,
  };
}

// ---- The one item registry: what each place sells (the General Store and the Black Market render goods from this list) ----
// Ids are stored (items rows, ledger sources, museum events): append-only, never renamed.
export type ItemId = "worms" | "chart" | "medicine" | "mustache" | "rat_poison";
export type ItemPlace = "store" | "black_market";

export interface ItemDef {
  id: ItemId;
  emoji: string;
  name: string;
  oneName?: string; // one buy in a sentence ("A worm costs 🫘5"), when it isn't name
  blurb: string; // one line for the goods row
  price: number; // the list price; the Store DO's item pricing takes off the museum's perks and the sale (see Store.itemPrice)
  place: ItemPlace; // which page sells it: "black_market" is for an unlocked viewer only
  needs?: "fishing" | "pet"; // the chat feature a General Store good needs to be listed and bought
  onSale: boolean; // the store's sale days take SALE_DISCOUNT off
  // Where a purchase goes:
  //   "inventory": a held good, counted in the Store DO's items table, spent later (worms, medicine, rat poison)
  //   "pass":      a timed pass on the buyer's gear row, perBuy days added from the later of now and when it runs out (the chart)
  //   "effect":    a charge another system consumes; the Worker hands it over after the debit (the mustache)
  delivery: "inventory" | "pass" | "effect";
  perBuy: number; // what one purchase gives: 1 worm, 7 days, 5 messages, 1 dose
  everyDays: number | null; // at most one buy per person per this many days (inventory items only)
  maxHeld?: number; // the most a person can hold (inventory items only): a buy that would go past it is refused
  unit?: { one: string; many: string }; // what held counts ("2 doses held", "5 days left"); none: "3 held"
  ledgerSource?: string; // the ledger's source for a buy when it isn't the id (worms were 'bait' before the registry)
}

export const ITEMS: Record<ItemId, ItemDef> = {
  worms: {
    id: "worms",
    emoji: "🪱",
    name: "Worms",
    oneName: "A worm",
    blurb: "Half the junk on your next cast",
    price: 5,
    place: "store",
    needs: "fishing",
    onSale: true,
    delivery: "inventory",
    perBuy: 1,
    everyDays: null,
    maxHeld: 5,
    ledgerSource: "bait",
  },
  // Bought on the store page only: this week's tides (see tideForecast in fishing-math.ts), how rested the owner's spot is, and
  // how busy the lake is, for perBuy days. Private to its owner, so it never shows on the card's activity line.
  chart: {
    id: "chart",
    emoji: "🗺️",
    name: "Tide chart",
    oneName: "A tide chart",
    blurb: "This week's tides, your spot, and the lake",
    price: 40,
    place: "store",
    needs: "fishing",
    onSale: true,
    delivery: "pass",
    perBuy: 7,
    everyDays: null,
    unit: { one: "day", many: "days" },
  },
  medicine: {
    id: "medicine",
    emoji: "💊",
    name: "Medicine",
    blurb: "Cures a sick pet",
    price: 50,
    place: "store",
    needs: "pet",
    onSale: true,
    delivery: "inventory",
    perBuy: 1,
    everyDays: null,
  },
  mustache: {
    id: "mustache",
    emoji: "🥸",
    name: "Fake mustache",
    blurb: "Your next 5 messages go unnoticed",
    price: 15,
    place: "black_market",
    onSale: false,
    delivery: "effect",
    perBuy: 5,
    everyDays: null,
    unit: { one: "message", many: "messages" },
  },
  rat_poison: {
    id: "rat_poison",
    emoji: "☠️",
    name: "Rat poison",
    blurb: "Lace a fish from your Stash",
    price: 20,
    place: "black_market",
    onSale: false,
    delivery: "inventory",
    perBuy: 1,
    everyDays: 7,
    unit: { one: "dose", many: "doses" },
  },
};

export function itemsAt(place: ItemPlace): ItemDef[] {
  return Object.values(ITEMS).filter((item) => item.place === place);
}

export function isItemId(value: unknown): value is ItemId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(ITEMS, value);
}

// The goods row's held line, from what's held (an inventory count, a pass's days left, an effect's charges left), or null when
// nothing is: "3 held", "5 held · full", "2 doses held", "5 days left", "1 message left".
export function heldLine(item: ItemDef, held: number | null): string | null {
  if (held === null || held <= 0) {
    return null;
  }
  const unit = item.unit ? ` ${held === 1 ? item.unit.one : item.unit.many}` : "";
  if (item.delivery === "inventory") {
    const full = item.maxHeld !== undefined && held >= item.maxHeld ? " · full" : "";
    return `${held.toLocaleString("en-US")}${unit} held${full}`;
  }
  return `${held.toLocaleString("en-US")}${unit} left`;
}
