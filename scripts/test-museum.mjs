// Checks the museum's pure data and rules (Node 24+ runs the .ts imports directly): the catalogue in
// src/fishing-math.ts, the trophies in src/awards.ts, and the collections in src/collections.ts. Run after adding a
// species, junk, a trophy, or a collection: `npm run test:museum`. Exits non-zero if anything fails.
import { CATALOGUE, JUNK_CATALOGUE, SPECIES_CATALOGUE, weightRangeLabel } from "../src/fishing-math.ts";
import { AWARDS_VERSION, BACKFILL_SETS, awardsFor, monthLabel, statUpdates } from "../src/awards.ts";
import { COLLECTIONS, collectionItems, collectionOf } from "../src/collections.ts";

const failures = [];
const check = (ok, label) => {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) failures.push(label);
};
const AWARDS = awardsFor(SPECIES_CATALOGUE);

console.log("Catalogue");
check(new Set(CATALOGUE.map((e) => e.id)).size === CATALOGUE.length, `every catalogue id is unique (${CATALOGUE.length} cases)`);
check(SPECIES_CATALOGUE.length === 27, `27 species today (${SPECIES_CATALOGUE.length})`);
check(JUNK_CATALOGUE.length === 15, `15 pieces of junk today (${JUNK_CATALOGUE.length})`);
const goldfish = SPECIES_CATALOGUE.find((e) => e.id === "goldfish");
const megalodon = SPECIES_CATALOGUE.find((e) => e.id === "megalodon");
check(goldfish && weightRangeLabel(goldfish) === "under 5 lb", `the goldfish spans its two bands: ${goldfish && weightRangeLabel(goldfish)}`);
check(megalodon && weightRangeLabel(megalodon) === "40+ lb", `the megalodon spans its three: ${megalodon && weightRangeLabel(megalodon)}`);
const pike = SPECIES_CATALOGUE.find((e) => e.id === "pike");
check(pike && weightRangeLabel(pike) === "15-40 lb", `a one-band species: ${pike && weightRangeLabel(pike)}`);

console.log("\nCollections");
check(new Set(COLLECTIONS.map((c) => c.id)).size === COLLECTIONS.length, "collection ids are unique");
for (const collection of COLLECTIONS) {
  const items = collectionItems(collection, CATALOGUE);
  check(items.length > 0, `${collection.name} has cases (${items.length})`);
}
const homeless = CATALOGUE.filter((e) => COLLECTIONS.filter((c) => c.members(e)).length !== 1);
check(homeless.length === 0, `every case is in exactly one collection${homeless.length ? `: not ${homeless.map((e) => e.id).join(", ")}` : ""}`);
check(collectionOf(SPECIES_CATALOGUE.find((e) => e.id === "minnow"))?.id === "pond_life", "the minnow is Pond Life");
check(collectionOf(SPECIES_CATALOGUE.find((e) => e.id === "koi"))?.id === "rare_finds", "the koi is a Rare Find");
check(collectionOf(megalodon)?.id === "legends", "the megalodon is a Legend");

console.log("\nTrophies");
check(new Set(AWARDS.map((a) => a.id)).size === AWARDS.length, `trophy ids are unique (${AWARDS.length})`);
check(AWARDS.every((a) => !a.id.includes(":")), "no registry id uses ':' (kept for ribbons and badges)");
check(AWARDS.filter((a) => a.honor).every((a) => a.honor.first), "every chat-first says which catch earned it, for the backfill");
const speciesKeys = AWARDS.flatMap((a) => {
  const seen = [];
  a.rule((key) => {
    seen.push(key);
    return 0;
  });
  return seen;
});
const unknownSpecies = speciesKeys.filter((k) => k.startsWith("species:") && !SPECIES_CATALOGUE.some((e) => `species:${e.id}` === k));
check(unknownSpecies.length === 0, `trophies only name real species${unknownSpecies.length ? `: not ${unknownSpecies.join(", ")}` : ""}`);
const unknownJunk = speciesKeys.filter((k) => k.startsWith("junk:") && !JUNK_CATALOGUE.some((e) => `junk:${e.id}` === k));
check(unknownJunk.length === 0, `trophies only name real junk${unknownJunk.length ? `: not ${unknownJunk.join(", ")}` : ""}`);
check(AWARDS_VERSION >= 1 && BACKFILL_SETS.length === 4, `version ${AWARDS_VERSION}, ${BACKFILL_SETS.length} backfill sets`);
check(monthLabel("2026-11") === "November 2026", `month labels: ${monthLabel("2026-11")}`);

// A tiny stand-in for the Museum DO: apply every update (as if every backfill had run) and grant what's true.
function person() {
  const stats = new Map();
  const earned = new Set();
  return {
    stats,
    earned,
    event(event) {
      const get = (key) => stats.get(key) ?? 0;
      for (const u of statUpdates({ userId: 1, firstName: "Kyle", ...event }, get, "2026-11")) {
        const current = get(u.key);
        stats.set(u.key, u.op === "add" ? current + u.value : u.op === "max" ? Math.max(current, u.value) : u.value);
      }
      for (const award of AWARDS) {
        if (award.rule(get)) earned.add(award.id);
      }
      return this;
    },
  };
}
const fish = (species, weight, extra = {}) => ({
  kind: "cast",
  outcome: "fish",
  species,
  weight,
  tide: "normal",
  daysWaited: 4,
  lakeCasts: 3,
  chatRecord: false,
  ...extra,
});

console.log("\nEarning");
const kyle = person().event(fish("megalodon", 287.3, { tide: "king", chatRecord: true }));
for (const id of ["wet_line", "megalodon_hunter", "first_megalodon", "heavyweight", "two_hundred", "king_tide", "record_breaker"]) {
  check(kyle.earned.has(id), `a king-tide record megalodon earns ${id}`);
}
check(!kyle.earned.has("full_spread") && !kyle.earned.has("field_guide"), "one fish doesn't finish the rare or full set");
const collector = person();
for (const entry of SPECIES_CATALOGUE) collector.event(fish(entry.id, 10));
check(collector.earned.has("field_guide") && collector.earned.has("full_spread"), "one of every species earns Field Guide and Full Spread");
check(!collector.earned.has("crumb") && !collector.earned.has("patience"), "...and not the trophies it didn't do");

const streaker = person();
for (let day = 0; day < 6; day++) streaker.event({ kind: "cast", outcome: "junk", item: "a soggy sock", daysWaited: 1 });
check(!streaker.earned.has("on_a_roll") && streaker.stats.get("streak") === 6, "6 days in a row isn't On a Roll yet");
streaker.event(fish("perch", 0.4, { daysWaited: 1 }));
check(streaker.earned.has("on_a_roll") && streaker.earned.has("crumb"), "the 7th day in a row is, and a 0.4 lb perch is a crumb");
check(streaker.earned.has("cursed") && streaker.stats.get("junk_streak") === 0, "6 junk in a row is Cursed, and a fish resets the junk streak");
streaker.event(fish("perch", 2, { daysWaited: 3 }));
check(streaker.stats.get("streak") === 1 && streaker.stats.get("best_streak") === 7, "a gap restarts the streak but keeps the best");

const saver = person().event({ kind: "sale", amount: 300, random: true }).event({ kind: "sale", amount: 800, random: false });
check(saver.earned.has("big_score") && saver.earned.has("bean_counter") && !saver.earned.has("gambler"), "sales: Big Score and Bean Counter, not yet Gambler");
const buyer = person().event({ kind: "buy", item: "rod", onSale: true, rod: 3, boat: 3 });
check(buyer.earned.has("bargain_hunter") && buyer.earned.has("fully_loaded"), "a sale-day buy to top gear: Bargain Hunter and Fully Loaded");

const updates = statUpdates({ userId: 1, firstName: "Kyle", ...fish("koi", 9) }, () => 0, "2026-11");
check(
  updates.filter((u) => u.key.startsWith("species:") || u.key === "fish").every((u) => u.set === "fishing:1"),
  "catch counters wait for the fishing backfill"
);
check(updates.filter((u) => u.key.includes("streak")).every((u) => u.set === undefined), "streaks are forward-only");
const feed = statUpdates({ userId: 1, firstName: "Kyle", kind: "feed" }, () => 0, "2026-11");
check(feed.some((u) => u.key === "feeds:2026-11" && !u.set) && feed.some((u) => u.key === "feeds" && u.set === "pet:1"), "feeds count all-time and per month");

if (failures.length > 0) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nAll museum checks passed.");
