// The trophy list and collections bound to the real catalogue, for the Worker (the Museum DO, the store page's API, the
// museum commands). awards.ts and collections.ts stay pure so the test script can load them; this is the one place
// that ties them to fishing-math.ts's species and junk.
import { CATALOGUE, SPECIES_CATALOGUE, type CatalogueEntry } from "./fishing-math.js";
import { CHAMPION_EMOJI, CHAMPION_PREFIX, TITLES, awardsFor, monthLabel, type AwardDef } from "./awards.js";
import { BADGE_PREFIX, COLLECTIONS, collectionItems, type CollectionDef } from "./collections.js";

export const AWARDS: AwardDef[] = awardsFor(SPECIES_CATALOGUE);
const AWARD_BY_ID = new Map(AWARDS.map((award) => [award.id, award]));

export const CATALOGUE_BY_ID = new Map<string, CatalogueEntry>(CATALOGUE.map((entry) => [entry.id, entry]));

export const COLLECTION_ITEMS: { collection: CollectionDef; items: string[] }[] = COLLECTIONS.map((collection) => ({
  collection,
  items: collectionItems(collection, CATALOGUE),
}));

export function collectionById(id: string): CollectionDef | undefined {
  return COLLECTIONS.find((c) => c.id === id);
}

// How any award id shows up: a registry trophy, a title, a monthly champion ribbon, or a collection badge. null for an id
// nothing knows any more (a retired trophy), which is then simply not shown.
export function describeAward(id: string): { emoji: string; name: string; blurb: string } | null {
  const award = AWARD_BY_ID.get(id);
  if (award) {
    return { emoji: award.emoji, name: award.name, blurb: award.blurb };
  }
  const title = TITLES.find((t) => t.id === id);
  if (title) {
    return { emoji: title.emoji, name: title.name, blurb: title.blurb };
  }
  if (id.startsWith(CHAMPION_PREFIX)) {
    return { emoji: CHAMPION_EMOJI, name: `${monthLabel(id.slice(CHAMPION_PREFIX.length))} Champion`, blurb: "The month's biggest catch" };
  }
  if (id.startsWith(BADGE_PREFIX)) {
    const collection = collectionById(id.slice(BADGE_PREFIX.length));
    return collection
      ? { emoji: collection.emoji, name: `${collection.name} Donor`, blurb: `Donated to the finished ${collection.name} collection` }
      : null;
  }
  return null;
}

export function awardDef(id: string): AwardDef | undefined {
  return AWARD_BY_ID.get(id);
}
