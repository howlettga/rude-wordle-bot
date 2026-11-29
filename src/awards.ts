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

export const AWARDS_VERSION = 1;

export const BACKFILL_SETS = ["fishing:1", "bottles:1", "store:1", "pet:1"] as const;
export type BackfillSet = (typeof BACKFILL_SETS)[number];

// Every event says who it's about. firstName is kept current on the person's museum rows (plaques, titles).
type Who = { userId: number; firstName: string };
export type MuseumEvent = Who &
  (
    | {
        kind: "cast";
        outcome: "fish";
        species: string;
        weight: number;
        tide: Tide;
        daysWaited: number;
        lakeCasts: number; // casts the chat made today before this one
        chatRecord: boolean;
      }
    | { kind: "cast"; outcome: "junk"; item: string; daysWaited: number }
    | { kind: "cast"; outcome: "bottle"; distance: string; daysWaited: number }
    | { kind: "sale"; amount: number; random: boolean } // random: the /store card's Sell a fish
    | { kind: "buy"; item: "rod" | "boat" | "worms" | "chart"; onSale: boolean; rod: number; boat: number } // tiers after
    | { kind: "bottle_thrown" }
    | { kind: "fund"; amount: number }
    | { kind: "fund_top" } // the top donor toward a pet slot that just unlocked
    | { kind: "feed" }
    | { kind: "adopt" }
    | { kind: "pet_crash" } // a pet died in a car crash while playing with this person
  );

export type StatOp = "add" | "max" | "set";
export interface StatUpdate {
  key: string;
  op: StatOp;
  value: number;
  set?: BackfillSet;
}

// The counters an event moves. get reads the person's current value (0 if never set), for the streaks. month is the
// Eastern month the event happened in ("2026-11"), for counters kept per month.
export function statUpdates(event: MuseumEvent, get: (key: string) => number, month: string): StatUpdate[] {
  const updates: StatUpdate[] = [];
  const fishing = (key: string, op: StatOp, value = 1) => updates.push({ key, op, value, set: "fishing:1" });
  const forward = (key: string, op: StatOp, value = 1) => updates.push({ key, op, value });
  const from = (set: BackfillSet) => (key: string, op: StatOp, value = 1) => updates.push({ key, op, value, set });

  switch (event.kind) {
    case "cast": {
      // On a Roll: consecutive fishing days with a cast (one day since the last), whatever came up.
      const streak = event.daysWaited === 1 ? get("streak") + 1 : 1;
      forward("streak", "set", streak);
      forward("best_streak", "max", streak);
      if (event.outcome === "fish") {
        const { species, weight, tide, daysWaited, lakeCasts } = event;
        fishing("fish", "add");
        fishing("heaviest", "max", weight);
        fishing(`species:${species}`, "set");
        if (weight < 0.5) fishing("tiny", "set");
        if (tide === "king") fishing("king_tide", "set");
        if (tide === "low" && weight >= 40) fishing("low_tide_40", "set");
        fishing("longest_wait", "max", daysWaited);
        if (lakeCasts === 0) fishing("first_casts", "add");
        if (lakeCasts >= 9 && weight >= 40) fishing("bottom_feeder", "set");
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
      break;
    case "adopt":
      from("pet:1")("adopted", "set");
      break;
    case "pet_crash":
      from("pet:1")("crashed", "set");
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

export type AwardGroup = "fishing" | "store" | "bottles" | "pet" | "junk" | "museum";

export type FirstCatch = { species: string } | { minLb: number };

export interface AwardDef {
  id: string; // stored; never rename
  emoji: string;
  name: string;
  blurb: string; // how to earn it
  group: AwardGroup;
  secret?: true; // shown as ??? until earned
  // A chat-first: only one person ever gets it, and it's announced to the chat. announce gets the winner's name and,
  // for one earned by a catch, the catch ("287.3 lb megalodon"). first says which catch in history earned it, for the
  // backfill (see Fishing.firstCatches): the chat's first of a species, or its first fish of at least minLb.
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
  ];
}

// "a koi", "an electric eel", "an alligator gar".
function article(word: string): string {
  return /^[aeiou]/i.test(word) ? "an" : "a";
}

// Titles: held by one person at a time and worked out whenever they're shown, never stored. Unlike trophies, they move:
// whoever holds one can pin its emoji (👑 is only ever the most decorated's), and the flair disappears if they lose it
// and comes back if they win it back. A title is a mystery until you hold it: nobody is shown one they don't have.
// Ids start with "title:" so they never collide with a trophy's.
export const TITLE_PREFIX = "title:";
export interface TitleDef {
  id: string;
  emoji: string;
  name: string;
  blurb: string;
}
export const TITLES: TitleDef[] = [
  { id: "title:most_decorated", emoji: "👑", name: "Most Decorated", blurb: "Have more trophies than anyone in the chat. Yours only while you lead" },
  { id: "title:head_curator", emoji: "🏛️", name: "Head Curator", blurb: "Have the most museum cases credited to you. Yours only while you lead" },
  { id: "title:pets_favorite", emoji: "🐾", name: "Pet's Favorite", blurb: "Feed the pets the most this month. Yours only while you lead" },
];

// Monthly champion ribbons (see Museum.grantChampion) are awards rows too, with ids like "champion:2026-11", so they
// need no table of their own. They aren't in AWARDS: there's a new one every month.
export const CHAMPION_PREFIX = "champion:";
export const CHAMPION_EMOJI = "🎖️";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// "2026-11" -> "November 2026".
export function monthLabel(month: string): string {
  const [year, m] = month.split("-");
  return `${MONTHS[Number(m) - 1] ?? month} ${year}`;
}
