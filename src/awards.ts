// Trophies (see docs/museum-plan.md and the Museum DO). Pure data and pure functions, no runtime imports, so
// scripts/test-museum.mjs can load it directly under Node.
//
// How a trophy gets earned:
//   1. Something happens (a cast, a sale, a feed...) and its code reports a MuseumEvent (see museum-events.ts).
//   2. statUpdates turns the event into counter updates for that person: add to a count, raise a maximum, or set a
//      value (a flag is just a set to 1). Counters are plain key/value rows in the Museum DO, so a new one needs no
//      migration, only a line here.
//   3. The Museum DO applies them and checks every AWARDS rule against that person's counters. A rule that's newly
//      true is a newly earned trophy.
//
// Backfill: most counters can be filled in from history the bot already has (catches, the store's ledger, the pets).
// Each such update names the summary that fills it (its BackfillSet). Until a chat's museum has run that summary, the
// update is skipped, so nothing is counted twice: the summary already includes whatever the event was about. Updates
// with no set are forward-only, counted from the day they ship. To add a backfilled counter later, put it in a new
// set (e.g. "fishing:2"), teach the source DO's awardSummary to fill it, and every chat backfills it the next time its
// museum is touched.
//
// Ids (trophy ids, counter keys, set names) are stored, so never rename one; retire it instead. After adding or
// changing a rule, bump AWARDS_VERSION: each chat's museum then re-checks everyone once, silently, so a new trophy over
// existing counters is granted retroactively.
import type { CatalogueEntry, Tide } from "./fishing-math.js";
import type { ArrestLineKey, OffenseId } from "./warden-math.js";

export const AWARDS_VERSION = 5;

export const BACKFILL_SETS = ["fishing:1", "bottles:1", "store:1", "pet:1"] as const;
export type BackfillSet = (typeof BACKFILL_SETS)[number];

// Every event says who it's about. firstName is kept current on the person's museum rows (plaques, titles).
// A cast's castNumber is its number in the angler's outing today (1 for the first; a license allows more). cleanDays:
// fishing days since the later of the angler's last bust and last offense, null if never busted (for Reformed).
//
// The lawless events (poach through evidence_fed) only ever come from the warden's side of the game, and every counter
// they move is forward-only. A poached cast reports BOTH the normal cast event (records are records: the catch counts for
// the legal trophies like any other) and a poach event, which moves only lawless counters, so nothing counts twice.
type Who = { userId: number; firstName: string };
type Cast = { kind: "cast"; daysWaited: number; castNumber: number; cleanDays?: number | null };
export type MuseumEvent = Who &
  (
    | (Cast & {
        outcome: "fish";
        species: string;
        weight: number;
        tide: Tide;
        lakeCasts: number; // casts the chat made today before this one
        chatRecord: boolean;
      })
    | (Cast & { outcome: "junk"; item: string })
    | (Cast & { outcome: "bottle"; distance: string })
    | { kind: "sale"; amount: number; random: boolean } // random: the /store card's Sell a fish
    // rod and boat: the tiers after. A license moves no counter.
    | { kind: "buy"; item: "rod" | "boat" | "license" | "cooler" | "worms" | "chart"; onSale: boolean; rod: number; boat: number }
    | { kind: "bottle_thrown" }
    | { kind: "fund"; amount: number }
    | { kind: "fund_top" } // the top donor toward a pet slot that just unlocked
    | { kind: "feed"; rotten?: boolean } // rotten: the fish made the pet sick
    | { kind: "adopt" }
    | { kind: "pet_crash" } // a pet died in a car crash while playing with this person
    | { kind: "poach"; species: string | null; weight: number | null } // a poached cast (reported after its cast event); species null for junk or a bottle
    | { kind: "fence"; amount: number; hot: boolean } // a visit to the fence; hot: while watched
    // trigger: what gave them away (or on_the_run). minutesSinceHot: since the latest offense opened the window, null if unknown.
    | { kind: "arrest"; offense: OffenseId; trigger: ArrestLineKey; minutesSinceHot: number | null }
    | { kind: "bust_choice"; choice: "pay" | "default" | "run_ok" | "run_fail" }
    | { kind: "trail_lost"; messages: number; fencedHot: boolean } // a hot window ended with no arrest
    | { kind: "fine_cleared" } // a bust where the wallet covered the whole fine
    | { kind: "tip_hit" } // a tip of theirs was on someone when they got busted
    | { kind: "false_report" } // a tip of theirs expired wrong and was fined
    | { kind: "evidence_fed" } // fed a poached fish to a pet
    | { kind: "cure"; was: "sick" | "poisoned" } // gave medicine that cured a pet
    | { kind: "poison_ended"; outcome: "died" | "survived" } // a pet this person poisoned died, or was cured (lawless)
    // The garden, all forward-only. count: pieces picked. holiday: a holiday plant (one with a window), for Deck the Halls.
    // fromOther: picked from a plant someone else planted. garden: which garden it was in.
    | { kind: "harvest"; plant: string; count: number; fromOther: boolean; garden: "community" | "personal" }
    | { kind: "plant_lost" } // a plant died of neglect (personal plots only)
    | { kind: "planted"; plant: string; holiday: boolean; garden: "community" | "personal" }
    | { kind: "garden_water"; tiles: number; others: number } // a watering: tiles watered, and how many were someone else's plants
    | { kind: "soil_built"; amount: number } // soil built by your own action (positive only)
  );

// The detail a chat-first honor is announced and kept with, from the event that earned it: the catch for a fish
// ("287.3 lb megalodon"), nothing otherwise.
export function honorDetail(event: MuseumEvent): string | null {
  if (event.kind === "cast" && event.outcome === "fish") {
    return `${event.weight.toFixed(1)} lb ${event.species}`;
  }
  return null;
}

export type StatOp = "add" | "max" | "set";
export interface StatUpdate {
  key: string;
  op: StatOp;
  value: number;
  set?: BackfillSet;
}

// Couldn't Help It: arrested within this many minutes of poaching.
const QUICK_ARREST_MINUTES = 10;

// The counters an event moves. get reads the person's current value (0 if never set), for the streaks. month is the
// Eastern month the event happened in ("2026-11"), for counters kept per month.
export function statUpdates(event: MuseumEvent, get: (key: string) => number, month: string): StatUpdate[] {
  const updates: StatUpdate[] = [];
  const fishing = (key: string, op: StatOp, value = 1) => updates.push({ key, op, value, set: "fishing:1" });
  const forward = (key: string, op: StatOp, value = 1) => updates.push({ key, op, value });
  const from = (set: BackfillSet) => (key: string, op: StatOp, value = 1) => updates.push({ key, op, value, set });

  switch (event.kind) {
    case "cast": {
      // Only an outing's first cast is a new fishing day (the streak), a wait (longest_wait), or a turn at the lake
      // (first_casts, bottom_feeder): later casts the same day skip the lake, so they leave all of those alone.
      const first = event.castNumber === 1;
      if (first) {
        // On a Roll: consecutive fishing days with a cast (one day since the last), whatever came up.
        const streak = event.daysWaited === 1 ? get("streak") + 1 : 1;
        forward("streak", "set", streak);
        forward("best_streak", "max", streak);
      }
      if (event.outcome === "fish") {
        const { species, weight, tide, daysWaited, lakeCasts } = event;
        fishing("fish", "add");
        fishing("heaviest", "max", weight);
        fishing(`species:${species}`, "set");
        if (weight < 0.5) fishing("tiny", "set");
        if (tide === "king") fishing("king_tide", "set");
        if (tide === "low" && weight >= 40) fishing("low_tide_40", "set");
        if (first) {
          fishing("longest_wait", "max", daysWaited);
          if (lakeCasts === 0) fishing("first_casts", "add");
          if (lakeCasts >= 9 && weight >= 40) fishing("bottom_feeder", "set");
        }
        if (event.chatRecord) fishing("record", "set");
        forward("junk_streak", "set", 0);
      } else if (event.outcome === "junk") {
        const junkStreak = get("junk_streak") + 1;
        forward("junk", "add");
        forward(`junk:${event.item}`, "set");
        forward("junk_streak", "set", junkStreak);
        forward("best_junk_streak", "max", junkStreak);
      } else {
        const bottles = from("bottles:1");
        bottles("bottles_found", "add");
        if (event.distance === "sea") bottles("bottle_sea", "set");
        forward("junk_streak", "set", 0);
      }
      if (event.cleanDays !== undefined && event.cleanDays !== null) forward("clean_days", "max", event.cleanDays);
      break;
    }
    case "sale": {
      const store = from("store:1");
      store("sales", "add");
      store("earned", "add", event.amount);
      store("best_sale", "max", event.amount);
      if (event.random) forward("random_sells", "add");
      break;
    }
    case "buy": {
      const store = from("store:1");
      if ((event.item === "rod" || event.item === "boat") && event.onSale) store("bargain", "set");
      if (event.item === "chart") store("chart", "set");
      store("rod_tier", "max", event.rod);
      store("boat_tier", "max", event.boat);
      break;
    }
    case "bottle_thrown":
      from("store:1")("bottles_thrown", "add");
      break;
    case "fund":
      from("pet:1")("fund_total", "add", event.amount);
      break;
    case "fund_top":
      from("pet:1")("fund_top", "set");
      break;
    case "feed":
      from("pet:1")("feeds", "add");
      forward(`feeds:${month}`, "add");
      if (event.rotten) forward("rotten_fed", "add");
      break;
    case "adopt":
      from("pet:1")("adopted", "set");
      break;
    case "pet_crash":
      from("pet:1")("crashed", "set");
      break;

    // Lawless, all forward-only
    case "poach":
      forward("poached", "add");
      if (event.weight !== null) forward("heaviest_poached", "max", event.weight);
      break;
    case "fence":
      forward("fenced", "add");
      break;
    case "arrest":
      forward("arrests", "add");
      if (event.trigger === "loose_lips") forward("arrest_loose_lips", "set");
      if (event.trigger === "on_the_run") forward("fugitive", "set");
      if (event.minutesSinceHot !== null && event.minutesSinceHot <= QUICK_ARREST_MINUTES) forward("quick_arrest", "set");
      break;
    case "bust_choice":
      forward(event.choice === "run_ok" ? "getaways" : "busts", "add");
      break;
    case "trail_lost":
      forward("trails_lost", "add");
      if (event.messages === 0) forward("quiet_trails", "add");
      forward("best_hot_chatter", "max", event.messages);
      if (event.fencedHot) forward("hot_goods", "set");
      break;
    case "fine_cleared":
      forward("fine_cleared", "set");
      break;
    case "tip_hit":
      forward("tips_hit", "add");
      break;
    case "false_report":
      forward("false_reports", "add");
      break;
    case "cure":
      forward(event.was === "sick" ? "cured_sick" : "cured_poisoned", "add");
      break;
    case "poison_ended":
      forward(event.outcome === "died" ? "poison_deaths" : "poison_survived", "add");
      break;
    case "evidence_fed":
      forward("evidence_fed", "add");
      break;

    // The garden, all forward-only
    case "harvest":
      forward("harvests", "add", event.count);
      forward(`harvests:${month}`, "add", event.count);
      if (event.fromOther) forward(`harvests_others:${month}`, "add", event.count);
      break;
    case "plant_lost":
      forward("plants_lost", "add");
      break;
    case "planted":
      if (event.holiday) forward("holiday_planted", "add");
      break;
    case "garden_water":
      if (event.others > 0) forward("watered_others", "add", event.others);
      break;
    case "soil_built":
      if (event.amount > 0) forward("soil_built", "add", event.amount);
      break;
  }
  return updates;
}

// The museum's own counters, moved by the Museum DO itself (see Museum.donate), all forward-only.
export const MUSEUM_STATS = {
  DONATIONS: "donations", // every accepted donation
  CASES: "cases", // donations that filled a case or put a bigger fish in one
  KEYS: "keys", // top donor of a completed collection
} as const;

// lawless: the poaching trophies. The whole group is shown only to someone who's unlocked the black market.
export type AwardGroup = "fishing" | "store" | "bottles" | "pet" | "junk" | "museum" | "garden" | "lawless";

// What earned a chat-first: the chat's first catch of a species, or its first fish of at least minLb. It can be found in
// history, so the backfill finds it (see Fishing.firstCatches).
export type FirstCatch = { species: string } | { minLb: number };

export interface AwardDef {
  id: string; // stored; never rename
  emoji: string;
  name: string;
  blurb: string; // how to earn it
  group: AwardGroup;
  secret?: true; // shown as ??? until earned
  // Only its owner ever sees it: not on anyone else's /trophies, never posted, never counted toward 👑. For awards that
  // would give away something anonymous (who tipped). Lawless only, and never an honor or secret.
  private?: true;
  // A chat-first: only one person ever gets it, and it's announced to the chat. announce gets the winner's name and the
  // detail of what earned it (see honorDetail: "287.3 lb megalodon"). first says what earned it.
  honor?: { announce: (name: string, detail: string | null) => string; first: FirstCatch };
  rule: (s: (key: string) => number) => boolean;
}

// Filled in by museum.ts's caller (see awardsFor): the species list the "every species" trophies count against. Kept
// as a parameter so this file has no runtime imports.
export function awardsFor(species: CatalogueEntry[]): AwardDef[] {
  const has = (s: (key: string) => number, name: string) => s(`species:${name}`) > 0;
  const rares = species.filter((e) => e.tier === "rare").map((e) => e.id);
  const all = species.map((e) => e.id);
  const fish = (id: string, emoji: string, name: string, speciesName: string): AwardDef => ({
    id,
    emoji,
    name,
    blurb: `Catch ${article(speciesName)} ${speciesName}`,
    group: "fishing",
    rule: (s) => has(s, speciesName),
  });
  const honorLine = (what: string) => (name: string, detail: string | null) =>
    `🏛️ The chat's first ${what}: ${name}${detail ? `, ${detail}` : ""}. The museum has commissioned a plaque.`;
  const lawless = (
    id: string,
    emoji: string,
    name: string,
    blurb: string,
    rule: AwardDef["rule"],
    flag?: "secret" | "private"
  ): AwardDef => ({
    id,
    emoji,
    name,
    blurb,
    group: "lawless",
    ...(flag === "secret" ? { secret: true } : flag === "private" ? { private: true } : {}),
    rule,
  });

  return [
    // Fishing
    { id: "wet_line", emoji: "🎣", name: "Wet Line", blurb: "Catch your first fish", group: "fishing", rule: (s) => s("fish") >= 1 },
    { id: "bucket_list", emoji: "🪣", name: "Bucket List", blurb: "Catch 25 fish", group: "fishing", rule: (s) => s("fish") >= 25 },
    { id: "centurion", emoji: "💯", name: "Centurion", blurb: "Catch 100 fish", group: "fishing", rule: (s) => s("fish") >= 100 },
    { id: "commercial", emoji: "🏭", name: "Commercial Operation", blurb: "Catch 365 fish", group: "fishing", rule: (s) => s("fish") >= 365 },
    { id: "record_breaker", emoji: "🏆", name: "Record Breaker", blurb: "Set the chat record", group: "fishing", rule: (s) => s("record") > 0 },
    { id: "heavyweight", emoji: "🐋", name: "Heavyweight", blurb: "Land a fish of 100 lb or more", group: "fishing", rule: (s) => s("heaviest") >= 100 },
    { id: "two_hundred", emoji: "🐳", name: "Two Hundred Club", blurb: "Land a fish of 200 lb or more", group: "fishing", rule: (s) => s("heaviest") >= 200 },
    { id: "crumb", emoji: "🤏", name: "Is That a Crumb", blurb: "Catch a fish under half a pound", group: "fishing", rule: (s) => s("tiny") > 0 },
    { id: "king_tide", emoji: "🔱", name: "Long Live the King", blurb: "Catch a fish on a king tide", group: "fishing", rule: (s) => s("king_tide") > 0 },
    { id: "low_tide", emoji: "🌊", name: "Low Tide Miracle", blurb: "Catch a 40 lb fish on a low tide", group: "fishing", rule: (s) => s("low_tide_40") > 0 },
    { id: "patience", emoji: "🧘", name: "Patience", blurb: "Catch a fish after 14 days away", group: "fishing", rule: (s) => s("longest_wait") >= 14 },
    { id: "back_from_dead", emoji: "👻", name: "Back From the Dead", blurb: "Catch a fish after 60 days away", group: "fishing", rule: (s) => s("longest_wait") >= 60 },
    { id: "early_bird", emoji: "🐓", name: "Early Bird", blurb: "Land the chat's first catch of the day 10 times", group: "fishing", rule: (s) => s("first_casts") >= 10 },
    { id: "bottom_feeder", emoji: "🥫", name: "Bottom Feeder", blurb: "Catch a 40 lb fish on a fished-out lake", group: "fishing", rule: (s) => s("bottom_feeder") > 0 },
    fish("ugly_duckling", "🫠", "Ugly Duckling", "blobfish"),
    fish("flushed", "🐠", "Flushed", "goldfish"),
    fish("koi_pond", "🎏", "Koi Pond", "koi"),
    fish("shocking", "⚡", "Shocking", "electric eel"),
    fish("prehistoric", "🐊", "Prehistoric", "alligator gar"),
    fish("living_fossil", "🦴", "Living Fossil", "coelacanth"),
    fish("megalodon_hunter", "🦈", "Megalodon Hunter", "megalodon"),
    { id: "full_spread", emoji: "🌈", name: "Full Spread", blurb: "Catch every rare species", group: "fishing", rule: (s) => rares.every((r) => has(s, r)) },
    { id: "field_guide", emoji: "📖", name: "Field Guide", blurb: "Catch every species in the lake", group: "fishing", rule: (s) => all.every((r) => has(s, r)) },

    // Chat-firsts
    {
      id: "first_megalodon",
      emoji: "🥇",
      name: "First Megalodon",
      blurb: "Land the chat's first megalodon",
      group: "fishing",
      honor: { announce: honorLine("megalodon"), first: { species: "megalodon" } },
      rule: (s) => has(s, "megalodon"),
    },
    {
      id: "first_coelacanth",
      emoji: "🥇",
      name: "First Coelacanth",
      blurb: "Land the chat's first coelacanth",
      group: "fishing",
      honor: { announce: honorLine("coelacanth"), first: { species: "coelacanth" } },
      rule: (s) => has(s, "coelacanth"),
    },
    {
      id: "first_two_hundred",
      emoji: "🥇",
      name: "First Two Hundred",
      blurb: "Land the chat's first 200 lb fish",
      group: "fishing",
      honor: { announce: honorLine("200 lb fish"), first: { minLb: 200 } },
      rule: (s) => s("heaviest") >= 200,
    },

    // The store
    { id: "open_for_business", emoji: "💵", name: "Open for Business", blurb: "Sell your first fish", group: "store", rule: (s) => s("sales") >= 1 },
    { id: "bean_counter", emoji: "🫘", name: "Bean Counter", blurb: "Earn 🫘1,000 selling fish", group: "store", rule: (s) => s("earned") >= 1000 },
    { id: "bean_baron", emoji: "🏦", name: "Bean Baron", blurb: "Earn 🫘10,000 selling fish", group: "store", rule: (s) => s("earned") >= 10000 },
    { id: "big_score", emoji: "💎", name: "Big Score", blurb: "Sell one fish for 🫘250 or more", group: "store", rule: (s) => s("best_sale") >= 250 },
    { id: "fully_loaded", emoji: "⚓", name: "Fully Loaded", blurb: "Own the Legendary rod and the Yacht", group: "store", rule: (s) => s("rod_tier") >= 3 && s("boat_tier") >= 3 },
    { id: "bargain_hunter", emoji: "🏷️", name: "Bargain Hunter", blurb: "Buy a rod or boat on sale", group: "store", rule: (s) => s("bargain") > 0 },
    { id: "cartographer", emoji: "🗺️", name: "Cartographer", blurb: "Buy a tide chart", group: "store", rule: (s) => s("chart") > 0 },
    { id: "gambler", emoji: "🎲", name: "Gambler", blurb: "Use the card's Sell a fish 10 times", group: "store", rule: (s) => s("random_sells") >= 10 },

    // Bottles
    { id: "message_sent", emoji: "🍾", name: "Message Sent", blurb: "Throw a message in a bottle", group: "bottles", rule: (s) => s("bottles_thrown") >= 1 },
    { id: "message_received", emoji: "📬", name: "Message Received", blurb: "Reel in someone's bottle", group: "bottles", rule: (s) => s("bottles_found") >= 1 },
    { id: "long_distance", emoji: "🌊", name: "Long Distance", blurb: "Reel in a bottle thrown out to sea", group: "bottles", rule: (s) => s("bottle_sea") > 0 },

    // Pets
    { id: "adopter", emoji: "🍼", name: "Adopter", blurb: "Adopt a pet", group: "pet", rule: (s) => s("adopted") > 0 },
    { id: "pet_chef", emoji: "🍽️", name: "Pet Chef", blurb: "Feed the pets 50 times", group: "pet", rule: (s) => s("feeds") >= 50 },
    { id: "patron", emoji: "💝", name: "Patron", blurb: "Chip in 🫘500 to the pet fund", group: "pet", rule: (s) => s("fund_total") >= 500 },
    { id: "founding_donor", emoji: "🎗️", name: "Founding Donor", blurb: "Be the top donor toward a new pet slot", group: "pet", rule: (s) => s("fund_top") > 0 },
    {
      id: "designated_driver",
      emoji: "🚗",
      name: "Designated Driver",
      blurb: "Be playing with a pet when it crashes the car",
      group: "pet",
      secret: true,
      rule: (s) => s("crashed") > 0,
    },

    { id: "nurse", emoji: "💊", name: "Nurse", blurb: "Cure a sick pet", group: "pet", rule: (s) => s("cured_sick") >= 1 },
    { id: "paramedic", emoji: "🚑", name: "Paramedic", blurb: "Cure a poisoned pet", group: "pet", rule: (s) => s("cured_poisoned") >= 1 },
    {
      id: "food_critic",
      emoji: "🤢",
      name: "Food Critic",
      blurb: "Feed a pet a rotten fish",
      group: "pet",
      secret: true,
      rule: (s) => s("rotten_fed") >= 1,
    },

    // Junk and habits (forward-only: none of this was recorded before the museum)
    { id: "trash_panda", emoji: "🗑️", name: "Trash Panda", blurb: "Reel in 10 pieces of junk", group: "junk", rule: (s) => s("junk") >= 10 },
    { id: "cold_one", emoji: "🍺", name: "Cold One", blurb: "Reel in an unopened Natty Light", group: "junk", rule: (s) => s("junk:an unopened can of Natty Light") > 0 },
    { id: "be_kind_rewind", emoji: "📼", name: "Be Kind, Rewind", blurb: "Reel in a Blockbuster card", group: "junk", rule: (s) => s("junk:a Blockbuster membership card") > 0 },
    {
      id: "self_incriminating",
      emoji: "🎫",
      name: "Self-Incriminating",
      blurb: "Reel in a parking ticket with your name on it",
      group: "junk",
      secret: true,
      rule: (s) => s("junk:a parking ticket with your name on it") > 0,
    },
    { id: "cursed", emoji: "😬", name: "Cursed", blurb: "Reel in junk 3 casts in a row", group: "junk", rule: (s) => s("best_junk_streak") >= 3 },
    { id: "on_a_roll", emoji: "🔥", name: "On a Roll", blurb: "Cast 7 fishing days in a row", group: "fishing", rule: (s) => s("best_streak") >= 7 },

    // The museum
    { id: "patron_of_the_arts", emoji: "🎟️", name: "Patron of the Arts", blurb: "Donate to the museum", group: "museum", rule: (s) => s(MUSEUM_STATS.DONATIONS) >= 1 },
    { id: "curator", emoji: "🖼️", name: "Curator", blurb: "Fill or upgrade 10 museum cases", group: "museum", rule: (s) => s(MUSEUM_STATS.CASES) >= 10 },
    { id: "keys_to_the_museum", emoji: "🔑", name: "Keys to the Museum", blurb: "Be the top donor to a finished collection", group: "museum", rule: (s) => s(MUSEUM_STATS.KEYS) > 0 },

    // The garden (forward-only: nothing was grown before it)
    { id: "green_thumb", emoji: "🌱", name: "Green Thumb", blurb: "Harvest your first crop", group: "garden", rule: (s) => s("harvests") >= 1 },
    { id: "bumper_crop", emoji: "🧺", name: "Bumper Crop", blurb: "Harvest 100 crops", group: "garden", rule: (s) => s("harvests") >= 100 },
    { id: "brown_thumb", emoji: "🍂", name: "Brown Thumb", blurb: "Lose a plant on your own plot", group: "garden", rule: (s) => s("plants_lost") >= 1 },
    { id: "deck_the_halls", emoji: "🎄", name: "Deck the Halls", blurb: "Plant a holiday plant", group: "garden", rule: (s) => s("holiday_planted") >= 1 },
    { id: "good_neighbor", emoji: "🤝", name: "Good Neighbor", blurb: "Water 50 thirsty plants your neighbours planted", group: "garden", rule: (s) => s("watered_others") >= 50 },
    { id: "steward", emoji: "🌳", name: "Steward", blurb: "Build up Our Community Garden's soil", group: "garden", rule: (s) => s("soil_built") >= 100 },

    // Lawless (forward-only: nothing was poached before the warden)
    lawless("moonlighter", "🌙", "Moonlighter", "Fish past your license", (s) => s("poached") >= 1),
    lawless("lying_low", "🤫", "Lying Low", "Poach and stay quiet until the warden loses your trail", (s) => s("quiet_trails") >= 1),
    lawless("ghost", "🫥", "Ghost", "Lose the warden's trail 10 times", (s) => s("trails_lost") >= 10),
    lawless("plain_sight", "🕶️", "Hiding in Plain Sight", "Send 20 messages while hot and never get caught", (s) => s("best_hot_chatter") >= 20),
    lawless("contraband", "🐟", "Contraband", "Poach a fish of 100 lb or more", (s) => s("heaviest_poached") >= 100),
    lawless("hot_goods", "🧥", "Hot Goods", "Fence a fish while hot and get away with it", (s) => s("hot_goods") > 0),
    lawless("destroy_evidence", "🍽️", "Destroy the Evidence", "Feed a poached fish to a pet", (s) => s("evidence_fed") >= 1),
    lawless("loose_lips", "🗣️", "Loose Lips", "Get arrested for talking about fish", (s) => s("arrest_loose_lips") > 0, "secret"),
    lawless("couldnt_help_it", "💬", "Couldn't Help It", "Get arrested within 10 minutes of poaching", (s) => s("quick_arrest") > 0, "secret"),
    lawless("clean_getaway", "🏃", "Clean Getaway", "Run from the warden and make it", (s) => s("getaways") >= 1),
    lawless("fugitive", "🚨", "Fugitive", "Get caught again while on the run", (s) => s("fugitive") > 0, "secret"),
    lawless("paid_in_full", "🧾", "Paid in Full", "Pay a fine in full", (s) => s("fine_cleared") > 0),
    lawless("usual_suspect", "🚔", "Usual Suspect", "Get busted 3 times", (s) => s("busts") >= 3),
    lawless("rap_sheet", "📇", "Rap Sheet", "Get busted 10 times", (s) => s("busts") >= 10),
    lawless("reformed", "😇", "Reformed", "Go 30 fishing days clean after a bust", (s) => s("clean_days") >= 30),
    lawless("snitch", "🐀", "Snitch", "A tip of yours led to an arrest", (s) => s("tips_hit") >= 1, "private"),
    lawless("prank_caller", "📟", "Prank Caller", "File 3 false reports", (s) => s("false_reports") >= 3, "private"),
    lawless("long_arm", "⚖️", "The Long Arm of the Law", "Get busted for the first time", (s) => s("busts") >= 1),
    lawless("cold_blooded", "☠️", "Cold Blooded", "A pet you poisoned died", (s) => s("poison_deaths") >= 1),
    lawless("pulled_through", "🩺", "Pulled Through", "A pet you poisoned survived", (s) => s("poison_survived") >= 1),
  ];
}

// "a koi", "an electric eel", "an alligator gar".
function article(word: string): string {
  return /^[aeiou]/i.test(word) ? "an" : "a";
}

// Titles: held by one person at a time and worked out whenever they're shown, never stored. Unlike trophies, they move:
// whoever holds one can pin its emoji (👑 is only ever the most decorated's), and the flair disappears if they lose it
// and comes back if they win it back. A public title is always on show in your own case, held or not, with who holds it
// now, so you can see what's worth winning; an anonymous one (🦹 Most Wanted, a crime title) shows too, but only ever says
// "Someone" holds it, never who. Nobody else's case ever shows a title they don't hold. Ids start with "title:" so they never collide with a trophy's.
export const TITLE_PREFIX = "title:";
export interface TitleDef {
  id: string;
  emoji: string;
  name: string;
  blurb: string;
  public?: true; // shown in your own case even when you don't hold it; leave it off for a title that's only for its holder
  anonymous?: true; // public, but whoever holds it is never named: "Someone" holds it, or it's unclaimed
}
export const TITLES: TitleDef[] = [
  { id: "title:most_decorated", emoji: "👑", name: "Most Decorated", blurb: "Have more trophies than anyone in the chat. Yours only while you lead", public: true },
  { id: "title:head_curator", emoji: "🏛️", name: "Head Curator", blurb: "Have the most museum cases credited to you. Yours only while you lead", public: true },
  { id: "title:pets_favorite", emoji: "🐾", name: "Pet's Favorite", blurb: "Feed the pets the most this month. Yours only while you lead", public: true },
  { id: "title:top_gardener", emoji: "🧑‍🌾", name: "Top Gardener", blurb: "Harvest the most this month. Yours only while you lead", public: true },
  { id: "title:garden_raccoon", emoji: "🦝", name: "Garden Raccoon", blurb: "Pick the most from your neighbours' plants this month. Yours only while you lead", public: true },
  // Held by whoever the Fishing DO says has the highest heat (a live title: see Museum.state's view.live). Everyone can
  // see it's out there, never whose it is: a crime title doesn't name names.
  { id: "title:most_wanted", emoji: "🦹", name: "Most Wanted", blurb: "Have the highest heat in the chat. Yours only while it lasts", public: true, anonymous: true },
];

// Monthly awards: granted lazily by the Museum DO once a month is over (see Museum.grantMonthly), all through one
// catch-up, and kept as awards rows with ids like "champion:2026-11", so they need no table of their own. They aren't in
// AWARDS: there's a new one every month. Each entry says how its id starts, how it looks, which group it's in (a lawless
// one is private to its holder and can't be pinned, like any lawless trophy), whether the chat is told, and which source
// picks the winner (the museum-events.ts adapter for it asks the Fishing DO).
//   biggest_catch: the month's biggest catch (poached ones count).
//   most_crimes:   the most crimes (poaches and thefts); ties go to the higher peak heat, then to whoever got there first.
//   most_soil:     the most soil built in the month (the Garden DO's soil log); ties go to whoever got there first.
export type MonthlySource = "biggest_catch" | "most_crimes" | "most_soil";
export interface MonthlyAwardDef {
  prefix: string; // the id is prefix + "2026-11"
  emoji: string;
  title: string; // "{Month Year} {title}"
  blurb: string;
  group: "champion" | "lawless";
  announced: boolean; // posted to the chat when granted
  source: MonthlySource;
}
export const MONTHLY_AWARDS: MonthlyAwardDef[] = [
  { prefix: "champion:", emoji: "🎖️", title: "Champion", blurb: "The month's biggest catch", group: "champion", announced: true, source: "biggest_catch" },
  {
    prefix: "enemy:",
    emoji: "🦹",
    title: "Public Enemy",
    blurb: "Committed the most crimes in a month",
    group: "lawless",
    announced: false,
    source: "most_crimes",
  },
  { prefix: "gardener:", emoji: "🧑‍🌾", title: "Gardener of the Month", blurb: "Built the most soil in Our Community Garden in a month", group: "champion", announced: true, source: "most_soil" },
];

// The monthly award an id is, and its month ("enemy:2026-10" -> Public Enemy, "2026-10"), or null for any other id.
export function monthlyAwardOf(id: string): { def: MonthlyAwardDef; month: string } | null {
  const def = MONTHLY_AWARDS.find((award) => id.startsWith(award.prefix));
  return def ? { def, month: id.slice(def.prefix.length) } : null;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// "2026-11" -> "November 2026".
export function monthLabel(month: string): string {
  const [year, m] = month.split("-");
  return `${MONTHS[Number(m) - 1] ?? month} ${year}`;
}

// "2026-11" -> "November".
export function monthName(month: string): string {
  const m = month.split("-")[1];
  return MONTHS[Number(m) - 1] ?? month;
}
