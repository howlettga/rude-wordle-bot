// The museum's collections (see docs/museum-plan.md and the Museum DO). Pure data, no runtime imports, so
// scripts/test-museum.mjs can load it directly under Node; callers pass in the catalogue (CATALOGUE in fishing-math.ts).
//
// Every species, every piece of junk and every harvestable crop has one case in the museum. A collection is a rule over the catalogue rather
// than a list of names, so a species added to SPECIES_BANDS later joins the right one by itself. Completing a collection
// is permanent: its reward stays even if a new species joins it later (it just shows as wanting a new specimen), and
// every donor to it gets its badge, a pinnable award with the id "collection:<id>".
//
// Rewards are meant to be worth the fish. One of them touches the catch odds (Big Game makes rares turn up more often, and
// the sim checks it), and two belong to whoever holds the cases rather than the whole chat (Rare Finds and the Hall of
// Legends: a bigger fish takes the case, and its reward). The ones with a perk are written to the Store DO when the
// collection completes (see Store.syncMuseum), which applies them from then on. Ids are stored, so never rename one.
import type { CatalogueEntry } from "./fishing-math.js";

export type PerkKey = "pond_life" | "mid_water" | "legend_card" | "junk_buyer" | "rare_boost" | "holder_bonus" | "seed_discount";

// What each perk does, applied by the Store DO.
export const MUSEUM_PERKS = {
  WORM_DISCOUNT: 2, // pond_life: worms cost this many beans less
  CHART_DISCOUNT: 0.25, // mid_water: tide charts are this much off (before any sale)
  JUNK_PRICE: 5, // junk_buyer: what the store pays for a piece of junk
  RARE_WEIGHT: 1.5, // rare_boost: every rare species' pick weight is multiplied by this (about 1 rare in 10 -> 1 in 7)
  HOLDER_SALE_BONUS: 1.1, // holder_bonus: a Rare Finds case holder's store sales and quotes are multiplied by this
  LEGEND_ROYALTY: 25, // legend_card: beans a fishing day to the Hall of Legends case holder
  SEED_DISCOUNT: 1, // seed_discount: seeds cost this many beans less (never below 1)
} as const;

// The collections whose cases' holders get something (see CaseHolder). Stored ids.
export const HOLDER_COLLECTIONS = ["rare_finds", "legends"] as const;
export type HolderCollection = (typeof HOLDER_COLLECTIONS)[number];

// Who holds one case in a HOLDER_COLLECTIONS collection: the Museum's current donor of that case.
export interface CaseHolder {
  item: string; // the catalogue id, e.g. "koi", "megalodon"
  collection: HolderCollection;
  userId: number;
  firstName: string;
}

// Not a perk: what the store pays for each new piece of junk donated to the museum, before the Junk Drawer is done (junk
// only ever fills an empty case, so every junk donation is a new one). Paid as a bounty, once per piece (see the donate API).
export const JUNK_DONATION_BEANS = 1;

export interface CollectionDef {
  id: string; // stored; never rename
  emoji: string;
  name: string;
  members: (entry: CatalogueEntry) => boolean;
  reward: string; // shown on the collection and in its completion post
  perk?: PerkKey;
}

const common = (e: CatalogueEntry) => e.kind === "fish" && e.tier === "common";

export const COLLECTIONS: CollectionDef[] = [
  {
    id: "pond_life",
    emoji: "🐟",
    name: "Pond Life",
    members: (e) => common(e) && e.maxLb <= 5,
    reward: "Worms cost 🫘2 less",
    perk: "pond_life",
  },
  {
    id: "mid_water",
    emoji: "🎣",
    name: "Mid-Water",
    members: (e) => common(e) && e.minLb >= 5 && e.maxLb <= 40,
    reward: "Tide charts 25% off",
    perk: "mid_water",
  },
  {
    id: "big_game",
    emoji: "🐋",
    name: "Big Game",
    members: (e) => common(e) && e.minLb >= 40,
    reward: "Rare fish turn up more often",
    perk: "rare_boost",
  },
  {
    id: "rare_finds",
    emoji: "✨",
    name: "Rare Finds",
    members: (e) => e.tier === "rare",
    reward: "Case holders sell fish for 10% more",
    perk: "holder_bonus",
  },
  {
    id: "legends",
    emoji: "🦈",
    name: "Hall of Legends",
    members: (e) => e.tier === "legendary",
    reward: "The holder collects 🫘25 a day, and the store gets their name",
    perk: "legend_card",
  },
  {
    id: "junk_drawer",
    emoji: "🗑️",
    name: "Junk Drawer",
    members: (e) => e.kind === "junk",
    reward: "The store buys junk for 🫘5",
    perk: "junk_buyer",
  },
  {
    id: "harvest_basket",
    emoji: "🧺",
    name: "Harvest Basket",
    members: (e) => e.kind === "produce",
    reward: "Seeds cost 🫘1 less",
    perk: "seed_discount",
  },
];

// The case ids (catalogue ids) in a collection, in catalogue order (lightest band first, junk in TRASH order).
export function collectionItems(collection: CollectionDef, catalogue: CatalogueEntry[]): string[] {
  return catalogue.filter(collection.members).map((e) => e.id);
}

// Which collection a case belongs to, if any. Each case is in at most one: the rules don't overlap (the sim-style
// check in scripts/test-museum.mjs makes sure).
export function collectionOf(entry: CatalogueEntry): CollectionDef | undefined {
  return COLLECTIONS.find((c) => c.members(entry));
}

export const BADGE_PREFIX = "collection:";

export function badgeId(collectionId: string): string {
  return `${BADGE_PREFIX}${collectionId}`;
}

// A case's label: the species name, or the junk item or plant id with a capital letter ("An old boot", "Carrot").
export function caseLabel(entry: CatalogueEntry): string {
  return entry.kind !== "fish" ? entry.id.charAt(0).toUpperCase() + entry.id.slice(1) : entry.id;
}
