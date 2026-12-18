// Checks the museum's pure data and rules (Node 24+ runs the .ts imports directly): the catalogue in
// src/fishing-math.ts, the trophies in src/awards.ts, and the collections in src/collections.ts. Run after adding a
// species, junk, a trophy, or a collection: `npm run test:museum`. Exits non-zero if anything fails.
import { CATALOGUE, JUNK_CATALOGUE, PRODUCE_CATALOGUE, SPECIES_CATALOGUE, weightRangeLabel } from "../src/fishing-math.ts";
import { PLANTS } from "../src/garden-plants.ts";
import { AWARDS_VERSION, BACKFILL_SETS, MONTHLY_AWARDS, TITLES, awardsFor, honorDetail, monthLabel, monthName, monthlyAwardOf, statUpdates } from "../src/awards.ts";
import { COLLECTIONS, HOLDER_COLLECTIONS, MUSEUM_PERKS, collectionItems, collectionOf } from "../src/collections.ts";

const failures = [];
const check = (ok, label) => {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) failures.push(label);
};
const AWARDS = awardsFor(SPECIES_CATALOGUE);

console.log("Catalogue");
check(new Set(CATALOGUE.map((e) => e.id)).size === CATALOGUE.length, `every catalogue id is unique (${CATALOGUE.length} cases)`);
check(SPECIES_CATALOGUE.length === 28, `28 species today (${SPECIES_CATALOGUE.length})`);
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
const perkOf = (id) => COLLECTIONS.find((c) => c.id === id)?.perk;
check(perkOf("big_game") === "rare_boost", "Big Game's perk is rare_boost");
check(perkOf("rare_finds") === "holder_bonus", "Rare Finds' perk is holder_bonus");
check(perkOf("legends") === "legend_card", "the Hall of Legends keeps its stored perk key, legend_card");
check([...HOLDER_COLLECTIONS].sort().join(",") === "legends,rare_finds", `the holder collections are exactly rare_finds and legends (${HOLDER_COLLECTIONS.join(", ")})`);
const rewardOf = (id) => COLLECTIONS.find((c) => c.id === id)?.reward;
check(rewardOf("big_game") === "Rare fish turn up more often", "Big Game's reward text");
check(rewardOf("rare_finds") === "Case holders sell fish for 10% more", "Rare Finds' reward text");
check(rewardOf("legends") === "The holder collects 🫘25 a day, and the store gets their name", "the Hall of Legends' reward text");

console.log("\nTrophies");
check(new Set(AWARDS.map((a) => a.id)).size === AWARDS.length, `trophy ids are unique (${AWARDS.length})`);
check(AWARDS.every((a) => !a.id.includes(":")), "no registry id uses ':' (kept for ribbons and badges)");
check(AWARDS.filter((a) => a.honor).every((a) => a.honor.first), "every chat-first says which catch earned it");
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
check(AWARDS_VERSION >= 4, `version ${AWARDS_VERSION}: the lawless and spoilage trophies re-check everyone once`);
check(
  BACKFILL_SETS.join(",") === "fishing:1,bottles:1,store:1,pet:1",
  `the backfill sets are unchanged: ${BACKFILL_SETS.join(", ")} (lawless counters are forward-only)`
);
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
  castNumber: 1,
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
for (let day = 0; day < 6; day++) streaker.event({ kind: "cast", outcome: "junk", item: "a soggy sock", daysWaited: 1, castNumber: 1 });
check(!streaker.earned.has("on_a_roll") && streaker.stats.get("streak") === 6, "6 days in a row isn't On a Roll yet");
// A license's second cast the same day (daysWaited 0) neither resets the streak nor counts as another day.
streaker.event(fish("perch", 3, { daysWaited: 0, castNumber: 2 }));
check(streaker.stats.get("streak") === 6 && streaker.stats.get("best_streak") === 6, "a second cast the same day leaves the streak alone");
check(streaker.stats.get("junk_streak") === 0 && streaker.stats.get("fish") === 1, "...but it's still a catch, and it ends the junk streak");
streaker.event(fish("perch", 0.4, { daysWaited: 1 }));
check(streaker.earned.has("on_a_roll") && streaker.earned.has("crumb"), "the 7th day in a row is, and a 0.4 lb perch is a crumb");
check(streaker.earned.has("cursed") && streaker.stats.get("junk_streak") === 0, "6 junk in a row is Cursed, and a fish resets the junk streak");
streaker.event(fish("perch", 2, { daysWaited: 3 }));
check(streaker.stats.get("streak") === 1 && streaker.stats.get("best_streak") === 7, "a gap restarts the streak but keeps the best");

const later = person().event(fish("muskie", 60, { daysWaited: 0, castNumber: 2, lakeCasts: 0 })).event(fish("muskie", 45, { daysWaited: 0, castNumber: 3, lakeCasts: 12 }));
check(
  !later.stats.has("first_casts") && !later.stats.has("longest_wait") && !later.earned.has("bottom_feeder") && later.stats.get("fish") === 2,
  "an outing's later casts don't count toward the lake trophies or the longest wait"
);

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

console.log("\nLawless");
const LAWLESS = AWARDS.filter((a) => a.group === "lawless");
const byId = (id) => AWARDS.find((a) => a.id === id);
const EXPECTED_LAWLESS = [
  ["moonlighter", ""], ["lying_low", ""], ["ghost", ""], ["plain_sight", ""], ["contraband", ""], ["hot_goods", ""],
  ["destroy_evidence", ""], ["loose_lips", "secret"], ["couldnt_help_it", "secret"], ["clean_getaway", ""], ["fugitive", "secret"],
  ["paid_in_full", ""], ["usual_suspect", ""], ["rap_sheet", ""], ["reformed", ""], ["snitch", "private"], ["prank_caller", "private"],
  ["long_arm", ""], ["cold_blooded", ""], ["pulled_through", ""],
];
check(
  LAWLESS.map((a) => a.id).join(",") === EXPECTED_LAWLESS.map(([id]) => id).join(","),
  `the lawless group is the brief's ${EXPECTED_LAWLESS.length} trophies: ${LAWLESS.map((a) => a.id).join(", ")}`
);
const flagsOf = (a) => [a.secret && "secret", a.private && "private", a.honor && "honor"].filter(Boolean).join("+");
const wrongFlags = EXPECTED_LAWLESS.filter(([id, flags]) => !byId(id) || flagsOf(byId(id)) !== flags).map(([id]) => id);
check(wrongFlags.length === 0, `each lawless trophy has exactly its flags${wrongFlags.length ? `: not ${wrongFlags.join(", ")}` : ""}`);
check(AWARDS.filter((a) => a.private).every((a) => a.group === "lawless"), "private awards are lawless only");
check(AWARDS.filter((a) => a.private).every((a) => !a.honor && !a.secret), "no private award is an honor or secret");
const longArm = byId("long_arm");
check(longArm?.group === "lawless" && !longArm.honor && !longArm.secret && !longArm.private && longArm.emoji !== "🥇", "long_arm is an ordinary lawless trophy, not an honor");
check(
  AWARDS.filter((a) => a.honor).every((a) => "species" in a.honor.first || "minLb" in a.honor.first),
  "every chat-first is a catch, for the backfill"
);
const mostWanted = TITLES.find((t) => t.id === "title:most_wanted");
check(mostWanted?.emoji === "🦹" && mostWanted.name === "Most Wanted", "the 🦹 Most Wanted title");

const arrest = (trigger, minutesSinceHot = 60) => ({ kind: "arrest", offense: "poaching", trigger, minutesSinceHot });
const megalodonLine = byId("first_megalodon").honor.announce("Kyle", honorDetail({ userId: 1, firstName: "Kyle", ...fish("megalodon", 287.3) }));
check(
  megalodonLine === "🏛️ The chat's first megalodon: Kyle, 287.3 lb megalodon. The museum has commissioned a plaque.",
  `a catch honor still reads the same: ${megalodonLine}`
);
check(honorDetail({ userId: 1, firstName: "Kyle", kind: "feed" }) === null, "an event with nothing to say has no honor detail");

// Exactly what each lawless event moves, all forward-only.
const moves = (event, get = () => 0) => statUpdates({ userId: 1, firstName: "Kyle", ...event }, get, "2026-11");
const show = (updates) => updates.map((u) => `${u.key} ${u.op} ${u.value}${u.set ? ` [${u.set}]` : ""}`).join(", ");
const LAWLESS_EVENTS = [
  [{ kind: "poach", species: "tuna", weight: 141.6 }, "poached add 1, heaviest_poached max 141.6"],
  [{ kind: "poach", species: null, weight: null }, "poached add 1"],
  [{ kind: "fence", amount: 410, hot: true }, "fenced add 1"],
  [arrest("message"), "arrests add 1"],
  [arrest("loose_lips"), "arrests add 1, arrest_loose_lips set 1"],
  [arrest("on_the_run"), "arrests add 1, fugitive set 1"],
  [arrest("fence", 10), "arrests add 1, quick_arrest set 1"],
  [arrest("tip_on_the_run", null), "arrests add 1"],
  [arrest("message", 11), "arrests add 1"],
  [arrest("tip", null), "arrests add 1"],
  [{ kind: "bust_choice", choice: "pay" }, "busts add 1"],
  [{ kind: "bust_choice", choice: "default" }, "busts add 1"],
  [{ kind: "bust_choice", choice: "run_fail" }, "busts add 1"],
  [{ kind: "bust_choice", choice: "run_ok" }, "getaways add 1"],
  [{ kind: "trail_lost", messages: 0, fencedHot: false }, "trails_lost add 1, quiet_trails add 1, best_hot_chatter max 0"],
  [{ kind: "trail_lost", messages: 23, fencedHot: true }, "trails_lost add 1, best_hot_chatter max 23, hot_goods set 1"],
  [{ kind: "fine_cleared" }, "fine_cleared set 1"],
  [{ kind: "tip_hit" }, "tips_hit add 1"],
  [{ kind: "false_report" }, "false_reports add 1"],
  [{ kind: "evidence_fed" }, "evidence_fed add 1"],
  [{ kind: "poison_ended", outcome: "died" }, "poison_deaths add 1"],
  [{ kind: "poison_ended", outcome: "survived" }, "poison_survived add 1"],
];
for (const [event, expected] of LAWLESS_EVENTS) {
  const got = show(moves(event));
  check(got === expected, `${event.kind}${event.trigger ? ` (${event.trigger}, ${event.minutesSinceHot ?? "?"} min)` : ""}${event.choice ? ` (${event.choice})` : ""}: ${got}`);
}
check(
  LAWLESS_EVENTS.every(([event]) => moves(event).every((u) => u.set === undefined)),
  "every lawless counter is forward-only"
);
const LEGAL_KEYS = new Set(
  AWARDS.filter((a) => a.group !== "lawless").flatMap((a) => {
    const seen = [];
    a.rule((key) => (seen.push(key), 0));
    return seen;
  })
);
const legalMoved = LAWLESS_EVENTS.flatMap(([event]) => moves(event).map((u) => u.key)).filter((k) => LEGAL_KEYS.has(k) || k.includes("streak"));
check(legalMoved.length === 0, `no lawless event, a poach included, moves a legal counter or a streak${legalMoved.length ? `: ${legalMoved.join(", ")}` : ""}`);

// cleanDays on a cast: Reformed's counter, kept at its best, and only when there's been a bust.
check(show(moves(fish("perch", 3, { cleanDays: 12 }))).endsWith("clean_days max 12"), "a cast with cleanDays raises clean_days");
check(
  !moves(fish("perch", 3, { cleanDays: null })).some((u) => u.key === "clean_days") && !moves(fish("perch", 3)).some((u) => u.key === "clean_days"),
  "a cast with no bust behind it (null, or not given) leaves clean_days alone"
);
check(
  moves({ kind: "cast", outcome: "junk", item: "a soggy sock", daysWaited: 0, castNumber: 2, cleanDays: 31 }).some((u) => u.key === "clean_days" && u.op === "max" && !u.set),
  "...on any cast, junk and later casts included, forward-only"
);

// Every lawless trophy is earnable from its events.
const LAWLESS_RUNS = {
  moonlighter: [{ kind: "poach", species: null, weight: null }],
  lying_low: [{ kind: "trail_lost", messages: 0, fencedHot: false }],
  ghost: Array(10).fill({ kind: "trail_lost", messages: 4, fencedHot: false }),
  plain_sight: [{ kind: "trail_lost", messages: 20, fencedHot: false }],
  contraband: [{ kind: "poach", species: "tuna", weight: 100 }],
  hot_goods: [{ kind: "trail_lost", messages: 2, fencedHot: true }],
  destroy_evidence: [{ kind: "evidence_fed" }],
  loose_lips: [arrest("loose_lips")],
  couldnt_help_it: [arrest("message", 4)],
  clean_getaway: [{ kind: "bust_choice", choice: "run_ok" }],
  fugitive: [arrest("on_the_run")],
  paid_in_full: [{ kind: "fine_cleared" }],
  usual_suspect: Array(3).fill({ kind: "bust_choice", choice: "pay" }),
  rap_sheet: Array(10).fill({ kind: "bust_choice", choice: "default" }),
  reformed: [fish("perch", 3, { cleanDays: 30 })],
  snitch: [{ kind: "tip_hit" }],
  prank_caller: Array(3).fill({ kind: "false_report" }),
  long_arm: [{ kind: "bust_choice", choice: "pay" }],
  cold_blooded: [{ kind: "poison_ended", outcome: "died" }],
  pulled_through: [{ kind: "poison_ended", outcome: "survived" }],
};
check(LAWLESS.every((a) => LAWLESS_RUNS[a.id]), "every lawless trophy has a run below");
for (const award of LAWLESS) {
  const run = LAWLESS_RUNS[award.id] ?? [];
  const p = person();
  for (const event of run.slice(0, -1)) p.event(event);
  const before = p.earned.has(award.id);
  p.event(run[run.length - 1] ?? { kind: "feed" });
  check(!before && p.earned.has(award.id), `${award.emoji} ${award.id} is earned ${run.length > 1 ? `after ${run.length} events` : "by its event"}, not before`);
}
const nearly = person()
  .event({ kind: "trail_lost", messages: 19, fencedHot: false })
  .event({ kind: "poach", species: "tuna", weight: 99.9 })
  .event(arrest("message", 10.5))
  .event(fish("perch", 3, { cleanDays: 29 }));
const nearMisses = ["lying_low", "plain_sight", "contraband", "couldnt_help_it", "reformed", "hot_goods", "loose_lips", "fugitive"].filter((id) =>
  nearly.earned.has(id)
);
check(nearMisses.length === 0, `just short earns nothing: 19 messages, 99.9 lb, 10.5 minutes, 29 clean days${nearMisses.length ? `: ${nearMisses.join(", ")}` : ""}`);
const firstBust = (event) => person().event(arrest("message")).event(event).earned.has("long_arm");
check(!person().event(arrest("message")).earned.has("long_arm"), "an arrest alone doesn't earn The Long Arm of the Law");
check(!firstBust({ kind: "bust_choice", choice: "run_ok" }), "running and getting away doesn't earn it");
check(
  ["pay", "default", "run_fail"].every((choice) => firstBust({ kind: "bust_choice", choice })),
  "the first bust earns it: pay, default and run_fail"
);
// Records are records: a poached cast reports the normal cast event AND a poach event.
const poachEvent = { kind: "poach", species: "megalodon", weight: 287.3 };
const poachAlone = person().event(poachEvent);
check(
  [...poachAlone.earned].every((id) => byId(id).group === "lawless") && !poachAlone.stats.has("heaviest") && !poachAlone.stats.has("species:megalodon"),
  `the poach event alone earns only lawless trophies, no legal trophy or record (${[...poachAlone.earned].join(", ")})`
);
const megaCast = fish("megalodon", 287.3, { chatRecord: true });
const poacher = person().event(megaCast).event(poachEvent);
const legalTwin = person().event(megaCast);
check(
  poacher.earned.has("moonlighter") && poacher.earned.has("contraband") && poacher.stats.get("species:megalodon") === 1 && poacher.stats.get("heaviest") === 287.3,
  `a poached megalodon (cast + poach) counts for the legal trophies and earns the lawless ones (${[...poacher.earned].join(", ")})`
);
check(
  [...legalTwin.earned].every((id) => poacher.earned.has(id)) && poacher.earned.has("record_breaker") === legalTwin.earned.has("record_breaker"),
  "everything a legal megalodon earns, the poached one earns too"
);
const castKeys = moves(megaCast).map((u) => u.key);
const poachKeys = moves(poachEvent).map((u) => u.key);
check(castKeys.every((k) => !poachKeys.includes(k)) && new Set(poachKeys).size === poachKeys.length, "the cast and poach events move disjoint counters: nothing counts twice");
check(poacher.stats.get("fish") === 1 && poacher.stats.get("poached") === 1, "one poached fish is one fish and one poach");

console.log("\nSpoilage trophies");
const SPOIL_RUNS = {
  nurse: [{ kind: "cure", was: "sick" }],
  paramedic: [{ kind: "cure", was: "poisoned" }],
  food_critic: [{ kind: "feed", rotten: true }],
};
for (const [id, run] of Object.entries(SPOIL_RUNS)) {
  const p = person();
  for (const event of run) p.event(event);
  check(byId(id) && p.earned.has(id) && byId(id).group === "pet" && !byId(id).honor && !byId(id).private, `${byId(id)?.emoji} ${id} is a pet trophy earned by its event`);
}
check(!byId("nurse").secret && !byId("paramedic").secret && byId("food_critic").secret === true, "Nurse and Paramedic are not secret; Food Critic is");
check(
  ["cold_blooded", "pulled_through"].every((id) => byId(id).group === "lawless" && !byId(id).honor && !byId(id).secret && !byId(id).private),
  "Cold Blooded and Pulled Through are lawless and not honors"
);
check(
  !person().event({ kind: "cure", was: "sick" }).earned.has("paramedic") && !person().event({ kind: "cure", was: "poisoned" }).earned.has("nurse"),
  "each cure earns only its own trophy"
);
const NEW_KEYS = ["rotten_fed", "cured_sick", "cured_poisoned", "poison_deaths", "poison_survived"];
const spoilMoves = [
  [{ kind: "feed" }, "feeds add 1, feeds:2026-11 add 1"],
  [{ kind: "feed", rotten: false }, "feeds add 1, feeds:2026-11 add 1"],
  [{ kind: "feed", rotten: true }, "feeds add 1, feeds:2026-11 add 1, rotten_fed add 1"],
  [{ kind: "cure", was: "sick" }, "cured_sick add 1"],
  [{ kind: "cure", was: "poisoned" }, "cured_poisoned add 1"],
];
for (const [event, expected] of spoilMoves) {
  const got = show(moves(event)).replace(/ \[[^\]]*\]/g, "");
  check(got === expected, `${event.kind}${event.rotten !== undefined ? ` (rotten ${event.rotten})` : ""}${event.was ? ` (${event.was})` : ""}: ${got}`);
}
check(
  [{ kind: "feed" }, { kind: "cure", was: "sick" }, { kind: "poison_ended", outcome: "died" }].every((e) => !moves(e).some((u) => u.key === "rotten_fed")),
  "a plain feed, a cure and a poison end move no rotten counter"
);
check(
  [{ kind: "feed", rotten: true }, { kind: "cure", was: "sick" }, { kind: "cure", was: "poisoned" }, { kind: "poison_ended", outcome: "died" }, { kind: "poison_ended", outcome: "survived" }]
    .flatMap((e) => moves(e)).filter((u) => NEW_KEYS.includes(u.key)).every((u) => u.set === undefined),
  "every new counter is forward-only (none is backfilled)"
);
check(NEW_KEYS.every((k) => !BACKFILL_SETS.includes(k)), "no new counter names a backfill set");

console.log("\nMonthly awards");
check(MONTHLY_AWARDS.map((a) => a.prefix).join(" ") === "champion: enemy: gardener:", "the registry: champion, public enemy and gardener");
const champion = MONTHLY_AWARDS.find((a) => a.prefix === "champion:");
const enemy = MONTHLY_AWARDS.find((a) => a.prefix === "enemy:");
check(champion.emoji === "🎖️" && champion.group === "champion" && champion.announced && champion.source === "biggest_catch", "🎖️ Champion: the biggest catch, announced");
check(enemy.emoji === "🦹" && enemy.title === "Public Enemy" && enemy.group === "lawless" && !enemy.announced && enemy.source === "most_crimes", "🦹 Public Enemy: lawless, never announced, most crimes");
check(monthlyAwardOf("enemy:2026-10")?.def === enemy && monthlyAwardOf("enemy:2026-10").month === "2026-10", "an enemy id is a Public Enemy and its month");
check(monthlyAwardOf("champion:2026-11")?.def === champion && monthlyAwardOf("moonlighter") === null && monthlyAwardOf("title:most_wanted") === null, "a champion id is a Champion; trophy and title ids are not monthly");
check(`${monthLabel("2026-10")} ${enemy.title}` === "October 2026 Public Enemy" && monthName("2026-10") === "October", "the name is {Month Year} Public Enemy");
check(AWARDS.every((a) => MONTHLY_AWARDS.every((m) => !a.id.startsWith(m.prefix))), "no registry trophy id starts like a monthly award");
check(new Set(MONTHLY_AWARDS.map((a) => a.prefix)).size === MONTHLY_AWARDS.length && MONTHLY_AWARDS.every((a) => a.prefix.endsWith(":")), "monthly prefixes are unique and end in ':'");

console.log("\nGarden");
const harvestable = PLANTS.filter((p) => p.harvest);
check(
  PRODUCE_CATALOGUE.map((e) => `${e.id}${e.emoji}`).join(",") === harvestable.map((p) => `${p.id}${p.harvest.produce}`).join(","),
  `the produce catalogue is every harvestable plant, in order (${PRODUCE_CATALOGUE.length})`
);
check(PRODUCE_CATALOGUE.every((e) => e.kind === "produce" && e.tier === "produce" && e.minLb === 0 && e.maxLb === 0), "produce entries are kind and tier produce, weightless");
check(CATALOGUE.slice(-PRODUCE_CATALOGUE.length).every((e) => e.kind === "produce"), "produce comes after the junk in CATALOGUE");
check(!SPECIES_CATALOGUE.some((e) => e.kind === "produce") && SPECIES_CATALOGUE.length === 28, "produce is not in SPECIES_CATALOGUE (the field guide, record wall and every-species trophies read it)");
const basket = COLLECTIONS.find((c) => c.id === "harvest_basket");
check(basket?.emoji === "🧺" && basket.perk === "seed_discount" && basket.reward === "Seeds cost 🫘1 less", "Harvest Basket: reward and perk");
check(collectionItems(basket, CATALOGUE).join(",") === PRODUCE_CATALOGUE.map((e) => e.id).join(","), "Harvest Basket holds exactly the produce");
check(collectionOf(PRODUCE_CATALOGUE[0])?.id === "harvest_basket" && !HOLDER_COLLECTIONS.includes("harvest_basket"), "a carrot-like case is Harvest Basket, which pays no case holder");
check(MUSEUM_PERKS.SEED_DISCOUNT === 1, "the seed discount is 1 bean");
const GARDEN_TROPHIES = [["green_thumb", "🌱"], ["bumper_crop", "🧺"], ["brown_thumb", "🍂"], ["deck_the_halls", "🎄"]];
check(GARDEN_TROPHIES.every(([id, emoji]) => byId(id)?.group === "garden" && byId(id).emoji === emoji && !byId(id).honor && !byId(id).secret), "the four garden trophies, in group garden");
const harvest = (count, fromOther = false) => ({ kind: "harvest", plant: "carrot", count, fromOther, garden: "community" });
check(show(moves(harvest(3))) === "harvests add 3, harvests:2026-11 add 3", `harvest: ${show(moves(harvest(3)))}`);
check(show(moves({ kind: "plant_lost" })) === "plants_lost add 1", "plant_lost moves plants_lost");
check(show(moves({ kind: "planted", plant: "holiday_tree", holiday: true })) === "holiday_planted add 1" && moves({ kind: "planted", plant: "carrot", holiday: false }).length === 0, "planted moves a counter only for a holiday plant");
check([harvest(2), { kind: "plant_lost" }, { kind: "planted", plant: "shamrock", holiday: true, garden: "community" }, { kind: "garden_water", tiles: 3, others: 2 }, { kind: "soil_built", amount: 5 }].every((e) => moves(e).every((u) => u.set === undefined)), "every garden counter is forward-only");
check(person().event(harvest(1)).earned.has("green_thumb") && !person().event(harvest(1)).earned.has("bumper_crop"), "one crop is Green Thumb, not Bumper Crop");
const farmer = person().event(harvest(60)).event(harvest(39));
check(!farmer.earned.has("bumper_crop"), "99 crops is not Bumper Crop");
check(farmer.event(harvest(1)).earned.has("bumper_crop"), "the 100th is");
check(person().event({ kind: "plant_lost" }).earned.has("brown_thumb"), "a lost plant is Brown Thumb");
check(
  person().event({ kind: "planted", plant: "holiday_tree", holiday: true, garden: "community" }).earned.has("deck_the_halls") && !person().event({ kind: "planted", plant: "carrot", holiday: false, garden: "personal" }).earned.has("deck_the_halls"),
  "a holiday planting is Deck the Halls; an ordinary one is not"
);
const gardenerTitle = TITLES.find((t) => t.id === "title:top_gardener");
check(gardenerTitle?.emoji === "🧑‍🌾" && gardenerTitle.name === "Top Gardener" && gardenerTitle.public === true, "the 🧑‍🌾 Top Gardener title is public");
const gardener = MONTHLY_AWARDS.find((a) => a.prefix === "gardener:");
check(gardener.emoji === "🧑‍🌾" && gardener.title === "Gardener of the Month" && gardener.group === "champion" && gardener.announced && gardener.source === "most_soil" && gardener.blurb === "Built the most soil in Our Community Garden in a month", "🧑‍🌾 Gardener of the Month: most soil, announced");
check(`${monthLabel("2026-10")} ${gardener.title}` === "October 2026 Gardener of the Month" && monthlyAwardOf("gardener:2026-10")?.def === gardener, "the name is {Month Year} Gardener of the Month");

// The community garden
check(show(moves(harvest(3, true))) === "harvests add 3, harvests:2026-11 add 3, harvests_others:2026-11 add 3", `harvest from others: ${show(moves(harvest(3, true)))}`);
check(show(moves({ kind: "garden_water", tiles: 4, others: 3 })) === "watered_others add 3" && moves({ kind: "garden_water", tiles: 4, others: 0 }).length === 0, "watering counts only other people's plants");
check(show(moves({ kind: "soil_built", amount: 7 })) === "soil_built add 7" && moves({ kind: "soil_built", amount: 0 }).length === 0, "soil built adds positive amounts only");
check(person().event({ kind: "garden_water", tiles: 50, others: 49 }).earned.has("good_neighbor") === false && person().event({ kind: "garden_water", tiles: 50, others: 50 }).earned.has("good_neighbor"), "Good Neighbor at 50 watered plants of others");
check(byId("good_neighbor")?.emoji === "🤝" && byId("steward")?.emoji === "🌳" && byId("good_neighbor").group === "garden" && byId("steward").group === "garden", "Good Neighbor and Steward are garden trophies");
check(!person().event({ kind: "soil_built", amount: 99 }).earned.has("steward") && person().event({ kind: "soil_built", amount: 99 }).event({ kind: "soil_built", amount: 1 }).earned.has("steward"), "Steward at 100 soil");
check(byId("brown_thumb").blurb === "Lose a plant on your own plot", "Brown Thumb's blurb says own plot");
const raccoonTitle = TITLES.find((t) => t.id === "title:garden_raccoon");
check(raccoonTitle?.emoji === "🦝" && raccoonTitle.name === "Garden Raccoon" && raccoonTitle.public === true, "the 🦝 Garden Raccoon title is public");

if (failures.length > 0) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nAll museum checks passed.");
