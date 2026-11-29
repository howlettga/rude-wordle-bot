// The museum's collections (see docs/museum-plan.md and the Museum DO). Pure data, no runtime imports, so
// scripts/test-museum.mjs can load it directly under Node; callers pass in the catalogue (CATALOGUE in fishing-math.ts).
//
// Every species and every piece of junk has one case in the museum. A collection is a rule over the catalogue rather
// than a list of names, so a species added to SPECIES_BANDS later joins the right one by itself. Completing a collection
// is permanent: its reward stays even if a new species joins it later (it just shows as wanting a new specimen), and
// every donor to it gets its badge, a pinnable award with the id "collection:<id>".
//
// Rewards are deliberately small, and none of them touch the catch odds, so the sim doesn't need to know about them.
// The ones with a perk are written to the Store DO when the collection completes (see Store.setPerks), which applies
// them from then on. Ids are stored, so never rename one.
import type { CatalogueEntry } from "./fishing-math.js";

export type PerkKey = "pond_life" | "mid_water" | "legend_card" | "junk_buyer";

// What each perk does, applied by the Store DO.
export const MUSEUM_PERKS = {
  WORM_DISCOUNT: 2, // pond_life: worms cost this many beans less
  CHART_DISCOUNT: 0.25, // mid_water: tide charts are this much off (before any sale)
  JUNK_PRICE: 1, // junk_buyer: what the store pays for a piece of junk
} as const;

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
  { id: "big_game", emoji: "🐋", name: "Big Game", members: (e) => common(e) && e.minLb >= 40, reward: "Donors get a 🐋 badge to pin" },
  { id: "rare_finds", emoji: "✨", name: "Rare Finds", members: (e) => e.tier === "rare", reward: "Donors get a ✨ badge to pin" },
  {
    id: "legends",
    emoji: "🦈",
    name: "Hall of Legends",
    members: (e) => e.tier === "legendary",
    reward: "A 🦈 on the store card, for good",
    perk: "legend_card",
  },
  {
    id: "junk_drawer",
    emoji: "🗑️",
    name: "Junk Drawer",
    members: (e) => e.kind === "junk",
    reward: "The store buys junk for 🫘1",
    perk: "junk_buyer",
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

// A case's label: the species name, or the junk item with a capital letter ("An old boot").
export function caseLabel(entry: CatalogueEntry): string {
  return entry.kind === "junk" ? entry.id.charAt(0).toUpperCase() + entry.id.slice(1) : entry.id;
}
