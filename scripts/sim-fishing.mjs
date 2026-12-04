// Simulates /fish with the real math in src/fishing-math.ts (Node 24+ runs the .ts import directly), prints
// the odds tables, and checks them against the tuning targets. Run after changing FISHING_CONFIG, the tide
// multipliers, the pet's fish food, the store's prices, gear, or bottles: `npm run sim:fishing`. Exits non-zero if a target is missed.
import { DEFAULT_LOCATION, FISHING_CONFIG, FLOUNDER_DAY, TIDE_CHART, isFlounderDay, speciesOfTheDay, seededUniform, fishingDay, nextFishingDayStart, sunriseUtc, bestCastDay, castFactors, castLegality, depthFactor, junkChance, lakeTier, outingRest, rollCatch, rollWeight, rotatingLine, speciesForWeight, speciesTier, spotRest, tideFor, tideForecast } from "../src/fishing-math.ts";
import { STORE_CONFIG, fishPriceIndex, fishPricePerLb, fishSalePrice, isSaleDay, salePrice } from "../src/store-math.ts";
import { GEAR_LINES, castGear } from "../src/gear.ts";
import { MUSEUM_PERKS } from "../src/collections.ts";
import { HIGH_TIDE_LINES, HINT_LINES, JUNK_LINES, LAKE_LINES } from "../src/fishing-lines.ts";
import { PET_CONFIG, foodForFish } from "../src/pet-config.ts";
import { BOTTLE_CONFIG, BOTTLE_DISTANCES, LITTER_LINES, cleanBottleText, washUpTime } from "../src/bottles.ts";

const pct = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(p * (sorted.length - 1))];
};
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
// Tides come in streaks in the real thing (see tideFor), but the split is the same.
const randomTide = () => {
  const r = Math.random();
  return r < 0.25 ? "low" : r < 0.75 ? "normal" : r < 0.95 ? "high" : "king";
};
const TOP_GEAR = castGear({ rod: GEAR_LINES.rod.tiers.length - 1, boat: GEAR_LINES.boat.tiers.length - 1, license: 0, worms: 1 }, true);
// castNumber: the cast's number in the angler's outing today (1 when left out, the lake's only cast). Every cast here is
// legal (poaching is scripts/sim-poaching.mjs's).
const cast = (daysWaited, tide, castsToday, gear, castNumber = 1) => {
  const factors = castFactors({ daysWaited, tide, castsToday, gear, castNumber, poached: false });
  return Math.random() < junkChance(factors, gear?.junk) ? null : rollCatch(factors.quality, gear?.rolls);
};

const failures = [];
const check = (ok, label) => {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) failures.push(label);
};

console.log("Per cast                         q     junk  median   1 in 10  1 in 100");
const rows = [
  ["daily, 1st cast", 1, "normal", 0],
  ["daily, 3rd cast", 1, "normal", 2],
  ["2 days, 3rd cast", 2, "normal", 2],
  ["4+ days, 3rd cast", 4, "normal", 2],
  ["4+ days, 1st cast", 4, "normal", 0],
  ["4+ days, 8th cast", 4, "normal", 7],
  ["4+ days, 8th cast, low tide", 4, "low", 7],
  ["daily, low tide, fished out", 1, "low", 12],
  ["4+ days, 1st cast, king tide", 4, "king", 0],
  ["4+ days, 3rd cast, top gear", 4, "normal", 2, TOP_GEAR],
  ["4+ days, 8th cast, top gear", 4, "normal", 7, TOP_GEAR],
];
const medians = {};
for (const [label, days, tide, n, gear] of rows) {
  const { quality } = castFactors({ daysWaited: days, tide, castsToday: n, gear });
  const weights = Array.from({ length: 100_000 }, () => rollCatch(quality, gear?.rolls));
  medians[label] = pct(weights, 0.5);
  console.log(
    `  ${label.padEnd(30)} ${quality.toFixed(2)}  ${(junkChance(quality, gear?.junk) * 100).toFixed(0).padStart(3)}%  ${pct(weights, 0.5).toFixed(1).padStart(6)}  ${pct(weights, 0.9).toFixed(1).padStart(8)}  ${pct(weights, 0.99).toFixed(1).padStart(8)}`
  );
}

// An outing's later casts: no lake and the outing's rest. A legal one (a license) fishes the same spot again, a little
// worse and mostly junk (LEGAL_DEPTH, LEGAL_JUNK); a poached one goes deeper (DEPTH). value: what the cast is worth on
// average at a typical price, junk included.
console.log("\nPer outing, 4+ days rest, normal tide  q     junk  median   1 in 10  1 in 100   value");
const outingCasts = { legal: {}, poached: {} };
for (const poached of [false, true]) {
  for (let castNumber = poached ? 2 : 1; castNumber <= FISHING_CONFIG.MAX_CASTS_PER_DAY; castNumber++) {
    const factors = castFactors({ daysWaited: 4, tide: "normal", castsToday: 2, castNumber, poached });
    const weights = Array.from({ length: 100_000 }, () => rollCatch(factors.quality));
    const junk = junkChance(factors);
    const value = (1 - junk) * mean(weights.slice(0, 20_000).map((w) => fishSalePrice(w, speciesTier(speciesForWeight(w).species), fishPricePerLb(1))));
    outingCasts[poached ? "poached" : "legal"][castNumber] = { ...factors, junk, value };
    console.log(
      `  cast ${castNumber}${castNumber === 1 ? " (3rd in the lake)" : poached ? ", poached" : ", legal"}`.padEnd(32) +
        ` ${factors.quality.toFixed(2)}  ${(junk * 100).toFixed(0).padStart(3)}%  ${pct(weights, 0.5).toFixed(1).padStart(6)}  ${pct(weights, 0.9).toFixed(1).padStart(8)}  ${pct(weights, 0.99).toFixed(1).padStart(8)}  ${value.toFixed(1).padStart(6)}`
    );
  }
}

// One angler on a fixed rhythm for a year, in a lake where ~5 others cast a day, in random order.
console.log("\nOne angler for a year (5 others a day)   fish   typical best of year");
const yearlyBest = {};
for (const every of [1, 2, 3, 4, 5, 7, 14]) {
  const bests = [];
  const counts = [];
  for (let run = 0; run < 2000; run++) {
    let best = 0;
    let count = 0;
    for (let day = 0; day < 365; day += every) {
      const weight = cast(day === 0 ? FISHING_CONFIG.FIRST_CAST_WAIT_DAYS : every, randomTide(), Math.floor(Math.random() * 6));
      if (weight !== null) {
        count++;
        best = Math.max(best, weight);
      }
    }
    bests.push(best);
    counts.push(count);
  }
  yearlyBest[every] = pct(bests, 0.5);
  console.log(`  every ${String(every).padStart(2)} days                          ${String(pct(counts, 0.5)).padStart(4)}   ${pct(bests, 0.5).toFixed(1)} lb`);
}

// A chat like ours: five anglers casting every 1, 1, 2, 3, and 5 days (~3 casts a day), against the
// leaderboard as it stood when this math shipped (best: 37 lb).
const OLD_RECORD = 37;
const rhythms = [1, 1, 2, 3, 5];
const daysToBeat = [];
const record30 = [];
const record365 = [];
const fishPerDay = [];
const foods = [];
for (let run = 0; run < 2000; run++) {
  let record = OLD_RECORD;
  let beatOn = null;
  let fish = 0;
  const offsets = rhythms.map((r) => Math.floor(Math.random() * r));
  for (let day = 0; day < 365; day++) {
    const tide = randomTide();
    const casters = rhythms
      .filter((r, i) => day >= offsets[i] && (day - offsets[i]) % r === 0)
      .sort(() => Math.random() - 0.5);
    casters.forEach((every, n) => {
      const weight = cast(every, tide, n);
      if (weight === null) return;
      fish++;
      if (run < 200) foods.push(foodForFish(weight));
      if (weight > record) {
        record = weight;
        beatOn ??= day + 1;
      }
    });
    if (day === 29) record30.push(record);
  }
  daysToBeat.push(beatOn ?? 999);
  record365.push(record);
  fishPerDay.push(fish / 365);
}
const meanFood = foods.reduce((a, b) => a + b, 0) / foods.length;
const foodPerDay = (100 / PET_CONFIG.HOURS_TO_STARVE) * 24;
console.log(`\nOur chat (~3 casts a day)`);
console.log(`  the ${OLD_RECORD} lb record falls on day ${pct(daysToBeat, 0.5)} (90% of chats by day ${pct(daysToBeat, 0.9)})`);
console.log(`  chat record after 30 days: ${pct(record30, 0.5).toFixed(0)} lb, after a year: ${pct(record365, 0.5).toFixed(0)} lb`);
console.log(`  ${pct(fishPerDay, 0.5).toFixed(2)} fish a day; a fish averages ${meanFood.toFixed(1)} food, the pet burns ${foodPerDay.toFixed(1)} a day`);
console.log(`  -> the pet needs ${(foodPerDay / meanFood).toFixed(2)} fish a day`);

// The store: species rarity, the daily fish price, and what fish sell for.
const normal = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
const window = Array.from({ length: STORE_CONFIG.PRICE_WINDOW_DAYS }, normal);
const indexes = [];
const prices = [];
const moves = [];
for (let day = 0; day < 200_000; day++) {
  window.shift();
  window.push(normal());
  const index = fishPriceIndex(window);
  indexes.push(index);
  const perLb = fishPricePerLb(index);
  if (prices.length > 0) moves.push(Math.abs(perLb / prices[prices.length - 1] - 1));
  prices.push(perLb);
}
console.log(`\nStore: fish price per lb (base ${STORE_CONFIG.FISH_BASE_PER_LB})`);
console.log(`  5% / median / 95%: ${pct(prices, 0.05)} / ${pct(prices, 0.5)} / ${pct(prices, 0.95)}; typical day-to-day move ${(pct(moves, 0.5) * 100).toFixed(0)}%`);

// Fish from the chat-like rhythm above (one cast each, at the median lake position), at a typical price, with a
// random species of the day (like the real one) tripling the price of matching fish.
const tiers = { common: 0, rare: 0, legendary: 0 };
const bySpecies = {};
const sales = [];
for (let n = 0; n < 1_000_000; n++) {
  const weight = cast([1, 1, 2, 3, 5][n % 5], randomTide(), n % 3);
  if (weight === null) continue;
  const { species } = speciesForWeight(weight);
  const tier = speciesTier(species);
  tiers[tier]++;
  bySpecies[species] = (bySpecies[species] ?? 0) + 1;
  const demand = speciesOfTheDay(Math.random());
  sales.push(fishSalePrice(weight, tier, fishPricePerLb(1), species === demand.species));
}
const fishCount = tiers.common + tiers.rare + tiers.legendary;
const oneIn = (count) => (count ? `1 in ${Math.round(fishCount / count).toLocaleString("en-US")}` : "never");
const meanSale = sales.reduce((a, b) => a + b, 0) / sales.length;
const specials = Object.keys(bySpecies)
  .filter((name) => speciesTier(name) !== "common")
  .sort((a, b) => bySpecies[b] - bySpecies[a]);
console.log(`  rare ${((tiers.rare / fishCount) * 100).toFixed(1)}% of fish; ${specials.map((name) => `${name} ${oneIn(bySpecies[name])}`).join(", ")}`);
const megalodonYears = fishCount / (bySpecies.megalodon ?? 0) / pct(fishPerDay, 0.5) / 365;
console.log(`  our chat lands a megalodon about every ${megalodonYears.toFixed(1)} years`);
console.log(`  a fish sells for (on a typical day): median ${pct(sales, 0.5)}, 1 in 10 ${pct(sales, 0.9)}, 1 in 100 ${pct(sales, 0.99)}, mean ${meanSale.toFixed(1)}`);
// A player's share of our chat's daily catch: one of its anglers (see rhythms).
const beansPerPersonDay = (meanSale * pct(fishPerDay, 0.5)) / rhythms.length;
console.log(`  a player earns about ${beansPerPersonDay.toFixed(0)} beans a day if they sell everything (about ${(beansPerPersonDay / 2).toFixed(0)} feeding the pet half)`);
console.log(`  biggest sales (1 in 1,000 fish): ${pct(sales, 0.999)} beans`);

// Big Game done: the museum's rare boost (MUSEUM_PERKS.RARE_WEIGHT) changes the species roll only. The same casts as above,
// rolled again with the boost, so the rare share and the value of a fish are comparable to the normal run.
const boosted = { rare: 0, total: 0 };
const boostedSales = [];
for (let n = 0; n < 1_000_000; n++) {
  const weight = cast([1, 1, 2, 3, 5][n % 5], randomTide(), n % 3);
  if (weight === null) continue;
  const { species } = speciesForWeight(weight, Math.random, MUSEUM_PERKS.RARE_WEIGHT);
  const tier = speciesTier(species);
  boosted.total++;
  if (tier === "rare") boosted.rare++;
  const demand = speciesOfTheDay(Math.random());
  boostedSales.push(fishSalePrice(weight, tier, fishPricePerLb(1), species === demand.species));
}
const boostedRareShare = boosted.rare / boosted.total;
const meanBoostedSale = mean(boostedSales);
console.log(`\nBig Game done (rare weights x${MUSEUM_PERKS.RARE_WEIGHT})`);
console.log(`  rare ${(boostedRareShare * 100).toFixed(1)}% of fish (normal ${((tiers.rare / fishCount) * 100).toFixed(1)}%), about 1 in ${Math.round(1 / boostedRareShare)}`);
console.log(`  a fish averages ${meanBoostedSale.toFixed(1)} beans (normal ${meanSale.toFixed(1)}), ${((meanBoostedSale / meanSale - 1) * 100).toFixed(1)}% more`);

// Licenses: one angler going out every `every` days for `casts` legal casts, for a year, selling everything at a typical
// price (with a random species of the day). Cast 1 lands at a random spot in a lake where ~5 others cast a day; the rest
// go deeper. Each outing's rest carries the debt from the one before (outingRest).
const outingStrategies = [
  ["1 cast every day", 1, 1],
  ["2 legal casts every day", 1, 2],
  ["3 legal casts every day", 1, 3],
  ["4 legal casts every day", 1, 4],
  ["4 legal casts every 3 days", 3, 4],
];
const beansADay = {};
console.log(`\nLicenses: one angler for a year, selling everything        beans/day   fish/day`);
for (const [label, every, casts] of outingStrategies) {
  const beans = [];
  const fishes = [];
  for (let run = 0; run < 400; run++) {
    let total = 0;
    let fish = 0;
    let lastCasts = 1;
    for (let day = 0; day < 365; day += every) {
      const rest = day === 0 ? FISHING_CONFIG.FIRST_CAST_WAIT_DAYS : outingRest(every, lastCasts);
      const tide = randomTide();
      const lake = Math.floor(Math.random() * 6);
      for (let castNumber = 1; castNumber <= casts; castNumber++) {
        const weight = cast(rest, tide, lake, undefined, castNumber);
        if (weight === null) continue;
        const { species } = speciesForWeight(weight);
        fish++;
        total += fishSalePrice(weight, speciesTier(species), fishPricePerLb(1), species === speciesOfTheDay(Math.random()).species);
      }
      lastCasts = casts;
    }
    beans.push(total / 365);
    fishes.push(fish / 365);
  }
  beansADay[label] = pct(beans, 0.5);
  console.log(`  ${label.padEnd(56)} ${pct(beans, 0.5).toFixed(1).padStart(8)}   ${pct(fishes, 0.5).toFixed(2).padStart(8)}`);
}
for (const [line, { tiers }] of Object.entries(GEAR_LINES)) {
  console.log(`  ${line}: ${tiers.slice(1).map((t) => `${t.name} ${t.price} (~${Math.round(t.price / meanSale)} fish)`).join(", ")}`);
}
// Each license against what it earns: its price in days of a daily caster's beans, and how many days of daily casting
// its extra casts take to pay it back.
const dailyBeans = beansADay["1 cast every day"];
for (const tier of GEAR_LINES.license.tiers.slice(1)) {
  const extra = beansADay[`${tier.effect} legal casts every day`] - dailyBeans;
  console.log(
    `  ${tier.name} (${tier.effect} casts) ${tier.price}: ${(tier.price / dailyBeans).toFixed(0)} days of a daily caster's beans, ` +
      `+${extra.toFixed(1)} a day fished daily, paid back in ${(tier.price / extra).toFixed(0)} days`
  );
}

// Coolers: each tier's price in days of a daily caster's beans, like the license. A Cooler should cost under about two
// days of a daily caster's beans, and the tiers must climb in price while the spoil rate falls.
const coolerTiers = GEAR_LINES.cooler.tiers;
console.log(`\nCoolers (against ${dailyBeans.toFixed(1)} beans a day for a daily caster)   price   days of beans   spoil rate`);
for (const tier of coolerTiers.slice(1)) {
  console.log(`  ${tier.name.padEnd(36)} ${String(tier.price).padStart(8)}   ${(tier.price / dailyBeans).toFixed(1).padStart(12)}   ${String(tier.effect).padStart(9)}`);
}

// The same chat a year in, if everyone owns the top rod and boat and always has a worm.
const geared365 = [];
for (let run = 0; run < 1000; run++) {
  let record = OLD_RECORD;
  const offsets = rhythms.map((r) => Math.floor(Math.random() * r));
  for (let day = 0; day < 365; day++) {
    const tide = randomTide();
    rhythms
      .filter((r, i) => day >= offsets[i] && (day - offsets[i]) % r === 0)
      .forEach((every, n) => {
        const weight = cast(every, tide, n, TOP_GEAR);
        if (weight !== null) record = Math.max(record, weight);
      });
  }
  geared365.push(record);
}
console.log(`  with everyone on top gear, the chat record after a year: ${pct(geared365, 0.5).toFixed(0)} lb`);

// Sunrise (the fishing day turns over then): RDU against published times, in Eastern minutes after midnight.
const etMinutes = (sec) => {
  const [h, m] = new Date(sec * 1000).toLocaleTimeString("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit" }).split(":");
  return Number(h) * 60 + Number(m);
};
const sunriseChecks = [
  ["Jun 21", 2026, 6, 21, 5 * 60 + 59],
  ["Dec 21", 2026, 12, 21, 7 * 60 + 20],
  ["Mar 20", 2026, 3, 20, 7 * 60 + 17],
];
const sunriseErrors = sunriseChecks.map(([, y, m, d, expected]) => Math.abs(etMinutes(sunriseUtc(y, m, d, DEFAULT_LOCATION)) - expected));
const rduRise = sunriseUtc(2026, 12, 21, DEFAULT_LOCATION);
const dayAt = (sec) => fishingDay({ year: 2026, month: 12, day: 21, hour: 7 }, sec, DEFAULT_LOCATION).dayNumber;
console.log(`\nSunrise at RDU: ${sunriseChecks.map(([label, y, m, d]) => `${label} ${new Date(sunriseUtc(y, m, d, DEFAULT_LOCATION) * 1000).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" })}`).join(", ")}`);

// Store sales: about 1 day in SALE_EVERY_DAYS per chat, seeded like the real thing.
let saleDays = 0;
const saleTrials = 200 * 365;
for (let chat = 0; chat < 200; chat++) for (let day = 0; day < 365; day++) if (isSaleDay(seededUniform(`sim-secret:sale:${chat}:${day}`))) saleDays++;
const saleRate = saleDays / saleTrials;
console.log(`\nStore sales: ${(saleRate * 100).toFixed(1)}% of days; 25% off: 🫘40 -> ${salePrice(40, true)}, 🫘15 -> ${salePrice(15, true)}, 🫘5 -> ${salePrice(5, true)}, 🫘2 -> ${salePrice(2, true)}`);

console.log("\nTargets");
check(medians["daily, 1st cast"] >= 8, `a daily caster's typical fish is at least 8 lb (${medians["daily, 1st cast"]})`);
check(medians["daily, low tide, fished out"] >= 3, `the worst possible cast still has a typical fish of 3+ lb (${medians["daily, low tide, fished out"]})`);
check(
  junkChance(FISHING_CONFIG.Q_FLOOR) <= 0.3 && junkChance(castFactors({ daysWaited: 1, tide: "low", castsToday: 12, castNumber: 4, poached: true })) <= 0.3,
  `junk never tops 30% on a first or poached cast (${(junkChance(FISHING_CONFIG.Q_FLOOR) * 100).toFixed(0)}%; later legal casts have LEGAL_JUNK)`
);
const bestRhythm = Object.entries(yearlyBest).sort((a, b) => b[1] - a[1])[0][0];
check(["3", "4", "5"].includes(bestRhythm), `the best yearly trophy comes from a 3-5 day rhythm (${bestRhythm} days)`);
check(yearlyBest[1] < yearlyBest[4], `casting daily isn't the best trophy strategy (${yearlyBest[1]} vs ${yearlyBest[4]} lb)`);
check(pct(daysToBeat, 0.5) <= 10, `the old ${OLD_RECORD} lb record usually falls within 10 days (day ${pct(daysToBeat, 0.5)})`);
check(pct(record365, 0.5) <= 185, `records don't run away: a year in, the record is at most 185 lb (${pct(record365, 0.5).toFixed(0)})`);
check(pct(geared365, 0.5) <= 1.45 * pct(record365, 0.5), `gear helps but doesn't take over: top-gear records stay within 45% of ungeared (${pct(geared365, 0.5).toFixed(0)} vs ${pct(record365, 0.5).toFixed(0)} lb)`);
check(
  coolerTiers.every((t, i) => i === 0 || (t.price > coolerTiers[i - 1].price && t.effect < coolerTiers[i - 1].effect)),
  `cooler tiers climb strictly in price and fall strictly in spoil rate (${coolerTiers.map((t) => `${t.price}/${t.effect}`).join(", ")})`
);
check(
  coolerTiers[1].price < 2 * dailyBeans,
  `a ${coolerTiers[1].name} costs under about two days of a daily caster's beans (${(coolerTiers[1].price / dailyBeans).toFixed(1)} days, ${coolerTiers[1].price} vs ${dailyBeans.toFixed(1)} a day)`
);
check(pct(fishPerDay, 0.5) >= 1.5 *(foodPerDay / meanFood), `the chat catches at least 1.5x the fish the pet needs`);
const rareShare = tiers.rare / fishCount;
check(rareShare >= 0.08 && rareShare <= 0.12, `about 1 fish in 10 is rare (${(rareShare * 100).toFixed(1)}%)`);
check(boostedRareShare >= 0.12 && boostedRareShare <= 0.16, `with Big Game done, about 1 fish in 7 is rare (${(boostedRareShare * 100).toFixed(1)}%)`);
check(specials[specials.length - 1] === "megalodon", `the megalodon is the rarest rare-or-legendary fish (${specials[specials.length - 1]})`);
check(megalodonYears <= 3, `our chat still lands a megalodon within 3 years (${megalodonYears.toFixed(1)})`);
// Flounder Day (FLOUNDER_DAY): every December 4 and no other day, and in the 1-5 lb band the flounder bites BITE times as often.
const flounderDays = Array.from({ length: 3 * 365 }, (_, i) => 20_000 + i).filter(isFlounderDay);
check(
  flounderDays.length === 3 && flounderDays.every((d) => new Date(d * 86_400_000).toISOString().slice(5, 10) === "12-04") && isFlounderDay(Date.UTC(2026, 11, 4) / 86_400_000),
  `Flounder Day is December 4 each year (${flounderDays.length} in 3 years)`
);
const flounderShare = (flounderDay) => {
  let n = 0;
  for (let i = 0; i < 100_000; i++) if (speciesForWeight(3, Math.random, 1, flounderDay).species === "flounder") n++;
  return n / 100_000;
};
const [flounderNormal, flounderOnDay] = [flounderShare(false), flounderShare(true)];
check(
  flounderOnDay / flounderNormal > FLOUNDER_DAY.BITE * 0.6 && flounderOnDay > 0.4,
  `on Flounder Day, flounder bite more in the 1-5 lb band (${(flounderNormal * 100).toFixed(0)}% -> ${(flounderOnDay * 100).toFixed(0)}%)`
);
check(beansPerPersonDay >= 20 && beansPerPersonDay <= 30, `a player earns about 25 beans a day selling everything (${beansPerPersonDay.toFixed(0)})`);
check(pct(indexes, 0.05) >= 0.3 && pct(indexes, 0.95) <= 3, `fish prices stay between 0.3x and 3x base 90% of the time (${pct(indexes, 0.05).toFixed(2)}x-${pct(indexes, 0.95).toFixed(2)}x)`);
check(pct(moves, 0.5) >= 0.2 && pct(moves, 0.5) <= 0.5, `the market is lively: the typical day-to-day move is 20-50% (${(pct(moves, 0.5) * 100).toFixed(0)}%)`);
check(pct(moves, 0.9) >= 0.75, `about 1 day in 10 is a boom or crash: the 90th-percentile move is 75%+ (${(pct(moves, 0.9) * 100).toFixed(0)}%)`);

// Flavor-line rotation (fishing-lines.ts): over a busy day, the lake line never repeats until the day has
// been through every tier's whole set, and the order changes from day to day.
const allSets = { ...Object.fromEntries(Object.entries(LAKE_LINES).map(([k, v]) => [`lake:${k}`, v])), ...Object.fromEntries(Object.entries(HINT_LINES).map(([k, v]) => [`hint:${k}`, v])), tide: HIGH_TIDE_LINES, junk: JUNK_LINES };
let permutationsOk = true;
let ordersVary = false;
for (const [set, lines] of Object.entries(allSets)) {
  for (let day = 0; day < 50; day++) {
    const picked = lines.map((_, step) => rotatingLine(lines, `-100:day${day}:${set}`, step));
    if (new Set(picked).size !== lines.length) permutationsOk = false;
    if (day > 0 && picked[0] !== rotatingLine(lines, `-100:day0:${set}`, 0)) ordersVary = true;
  }
}
check(permutationsOk, `every line set rotates through all its lines before repeating`);
check(ordersVary, `the rotation order changes from day to day`);
let lakeRepeats = 0;
for (let day = 0; day < 200; day++) {
  const seen = new Set();
  for (let n = 0; n < 9 + LAKE_LINES.fished_out.length; n++) {
    const tier = lakeTier(n);
    const line = rotatingLine(LAKE_LINES[tier], `-100:day${day}:lake:${tier}`, n);
    if (seen.has(line)) lakeRepeats++;
    seen.add(line);
  }
}
check(lakeRepeats === 0, `no lake line repeats within a day, even ${9 + LAKE_LINES.fished_out.length} casts in (${lakeRepeats} repeats)`);

// Message in a bottle (bottles.ts), in the same chat as above: once a bottle washes up, how long it bobs around
// before someone's /fish reels it in. Each angler casts at a random time on their days, and one of them wrote it,
// so their casts can't find it. One bottle at a time; more out at once would each wait a bit longer.
const bottleWaits = [];
for (let run = 0; run < 20_000; run++) {
  const offsets = rhythms.map((r) => Math.floor(Math.random() * r));
  const author = Math.floor(Math.random() * rhythms.length);
  const washUp = 24 * (100 + Math.random() * 30); // hours, any time of day
  let wait = Infinity;
  for (let day = Math.floor(washUp / 24); wait === Infinity && day < washUp / 24 + 365; day++) {
    const casts = rhythms
      .map((every, i) => ({ i, every, at: (day + Math.random()) * 24 }))
      .filter(({ i, every, at }) => i !== author && (day - offsets[i]) % every === 0 && at >= washUp)
      .sort((a, b) => a.at - b.at);
    const catcher = casts.find(() => Math.random() < BOTTLE_CONFIG.CATCH_CHANCE);
    if (catcher) wait = catcher.at - washUp;
  }
  bottleWaits.push(wait);
}
console.log(`\nMessage in a bottle (${(BOTTLE_CONFIG.CATCH_CHANCE * 100).toFixed(0)}% a cast, our chat)`);
console.log(`  a washed-up bottle is found in: median ${pct(bottleWaits, 0.5).toFixed(0)} h, 90% within ${pct(bottleWaits, 0.9).toFixed(0)} h`);
for (const [distance, { minHours, maxHours }] of Object.entries(BOTTLE_DISTANCES)) {
  const total = Array.from({ length: 2000 }, () => (washUpTime(distance, 0) + 3600 * pct(bottleWaits, Math.random())) / 3600);
  console.log(`  ${distance.padEnd(5)} (${minHours}-${maxHours} h out): read about ${(pct(total, 0.5) / 24).toFixed(1)} days after it's thrown`);
}

check(pct(bottleWaits, 0.5) <= 24, `a washed-up bottle is usually found within a day (median ${pct(bottleWaits, 0.5).toFixed(0)} h)`);
let washUpsOk = true;
for (const [distance, { minHours, maxHours }] of Object.entries(BOTTLE_DISTANCES)) {
  const thrownAt = 1_700_000_000;
  const draws = [() => 0, () => 0.999_999_999_999, ...Array.from({ length: 100_000 }, () => Math.random)];
  for (const random of draws) {
    const at = washUpTime(distance, thrownAt, random);
    if (!Number.isInteger(at) || at < thrownAt + minHours * 3600 || at > thrownAt + maxHours * 3600) washUpsOk = false;
  }
}
check(washUpsOk, `washUpTime always lands inside its distance's range, on a whole second`);
const cleaned = (raw) => {
  const result = cleanBottleText(raw);
  return result.ok ? result.text : result.reason;
};
check(
  cleaned("  hi\r\nthere\u0007  ") === "hi\nthere" &&
    cleaned("a\n\n\n\n\nb") === "a\n\nb" &&
    cleaned(" \n\t ") === "EMPTY" &&
    cleaned("x".repeat(BOTTLE_CONFIG.MAX_CHARS)) === "x".repeat(BOTTLE_CONFIG.MAX_CHARS) &&
    cleaned("x".repeat(BOTTLE_CONFIG.MAX_CHARS + 1)) === "TOO_LONG" &&
    cleaned("1\n2\n3") === "1\n2\n3" &&
    cleaned("1\n2\n3\n4") === "TOO_MANY_LINES",
  `cleanBottleText trims, normalizes, and enforces ${BOTTLE_CONFIG.MAX_CHARS} characters and ${BOTTLE_CONFIG.MAX_LINES} lines`
);
check(Math.max(...sunriseErrors) <= 5, `RDU sunrise is within 5 minutes of published times (worst ${Math.max(...sunriseErrors)} min)`);
check(dayAt(rduRise - 60) === dayAt(rduRise) - 1, `the fishing day turns over at sunrise, not before`);
check(sunriseUtc(2026, 12, 21, { lat: 69.65, lon: 18.96 }) === null, `no sunrise in polar winter (falls back to DAY_STARTS_HOUR_ET)`);
// The store page's "new day at" line (nextFishingDayStart): over a year of random moments at RDU, the next day start is
// in the future, at most about a day away, and is exactly when fishingDay's day number goes up.
{
  const etFormat = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23" });
  const et = (sec) => Object.fromEntries(etFormat.formatToParts(new Date(sec * 1000)).filter((p) => p.type !== "literal").map((p) => [p.type, Number(p.value)]));
  const day = (sec) => fishingDay(et(sec), sec, DEFAULT_LOCATION).dayNumber;
  const fallback = (y, m, d) => Date.UTC(y, m - 1, d, FISHING_CONFIG.DAY_STARTS_HOUR_ET + 5) / 1000;
  let bad = 0;
  const start2026 = Date.UTC(2026, 0, 1) / 1000;
  for (let i = 0; i < 3000; i++) {
    const now = start2026 + Math.floor(Math.random() * 365 * 86_400);
    const next = nextFishingDayStart(et(now), now, DEFAULT_LOCATION, fallback);
    if (!(next > now && next - now <= 26 * 3600 && day(next - 1) === day(now) && day(next) === day(now) + 1)) bad++;
  }
  check(bad === 0, `the next fishing day starts exactly when the day turns over, always within a day (${bad} misses in 3,000)`);
}
check(Math.abs(saleRate - 1 / STORE_CONFIG.SALE_EVERY_DAYS) <= 0.01, `about 1 day in ${STORE_CONFIG.SALE_EVERY_DAYS} is a sale day (${(saleRate * 100).toFixed(1)}%)`);
check(salePrice(40, true) === 30 && salePrice(2, true) === 1 && salePrice(1, true) === 1 && salePrice(40, false) === 40, `sale prices round down, never below 1, and only on sale days`);
check(LITTER_LINES.length >= 4, `at least 4 littering quips (${LITTER_LINES.length})`);

// The tide chart (tideForecast): the first EXACT_DAYS are the real tides, and later days are right about as often as
// PREDICTED_ACCURACY says, missing by one step otherwise. Over 300 chats x 200 viewing days: 60,000 forecasts per day.
const CHART_SECRET = "sim-tide-secret";
const TIDE_ORDER = ["low", "normal", "high", "king"];
const chartHits = TIDE_CHART.PREDICTED_ACCURACY.map(() => 0);
let chartViews = 0;
let exactOk = true;
let missesAdjacent = true;
let stable = true;
let bestOk = true;
for (let chat = 0; chat < 300; chat++) {
  const chatId = -1_000_000_000_000 - chat * 7919;
  for (let today = 20_000; today < 20_200; today++) {
    const forecast = tideForecast(CHART_SECRET, chatId, today);
    chartViews++;
    forecast.forEach((day, i) => {
      const truth = tideFor(CHART_SECRET, chatId, today + i);
      if (day.dayNumber !== today + i) exactOk = false;
      if (i < TIDE_CHART.EXACT_DAYS) {
        if (!day.exact || day.tide !== truth) exactOk = false;
        return;
      }
      if (day.exact) exactOk = false;
      if (day.tide === truth) chartHits[i - TIDE_CHART.EXACT_DAYS]++;
      else if (Math.abs(TIDE_ORDER.indexOf(day.tide) - TIDE_ORDER.indexOf(truth)) !== 1) missesAdjacent = false;
    });
    if (forecast.length !== TIDE_CHART.DAYS) exactOk = false;
    if (chat < 30 && JSON.stringify(tideForecast(CHART_SECRET, chatId, today)) !== JSON.stringify(forecast)) stable = false;
    if (bestCastDay(forecast, 0) === 0) bestOk = false;
  }
}
const noSecret = tideForecast(undefined, -42, 20_000);
const hitRates = chartHits.map((hits) => hits / chartViews);
console.log(`\nTide chart (${chartViews.toLocaleString("en-US")} forecasts)`);
console.log(`  predicted days 4-7 right: ${hitRates.map((rate) => `${(rate * 100).toFixed(1)}%`).join(" / ")}`);
check(
  exactOk && noSecret.every((day) => day.tide === "normal" && day.exact),
  `the chart's first ${TIDE_CHART.EXACT_DAYS} days always equal tideFor (and every day is normal without a secret)`
);
check(
  missesAdjacent && hitRates.every((rate, i) => Math.abs(rate - TIDE_CHART.PREDICTED_ACCURACY[i]) <= 0.03),
  `predicted days are right within 3 points of ${TIDE_CHART.PREDICTED_ACCURACY.map((a) => `${a * 100}%`).join(" / ")}, and miss by one step`
);
check(stable, `the forecast for a day is the same on every call that viewing day`);
check(
  bestOk && bestCastDay([{ dayNumber: 0, tide: "king", exact: true }], 0) === null,
  `bestCastDay never picks today after a cast today`
);

// Licenses and outings (castLegality, depthFactor, outingRest, and the later casts of an outing in castFactors).
console.log("\nLicenses and outings");
const { MAX_CASTS_PER_DAY, DEPTH, LEGAL_DEPTH, LEGAL_JUNK, REST_DEBT_PER_CAST, REST_DEBT_FREE_CASTS } = FISHING_CONFIG;
let legalityOk = true;
for (let license = 1; license <= 4; license++) {
  for (let castNumber = 1; castNumber <= MAX_CASTS_PER_DAY + 1; castNumber++) {
    for (const crime of [true, false]) {
      for (const suspended of [false, true]) {
        const legal = suspended ? 1 : license;
        const expected = castNumber > MAX_CASTS_PER_DAY ? "refused" : castNumber <= legal ? "legal" : crime && !suspended ? "poached" : "refused";
        if (castLegality(castNumber, license, crime, suspended) !== expected) legalityOk = false;
      }
    }
  }
}
check(
  legalityOk &&
    castLegality(1, 1, false, false) === "legal" &&
    castLegality(2, 1, true, false) === "poached" &&
    castLegality(2, 1, false, false) === "refused" &&
    castLegality(4, 4, true, false) === "legal" &&
    castLegality(1, 4, true, true) === "legal" &&
    castLegality(2, 4, true, true) === "refused" &&
    castLegality(MAX_CASTS_PER_DAY + 1, 4, true, false) === "refused",
  `castLegality: legal up to the license, then poached (refused with poaching off); suspended, 1 legal cast and no poaching; the ${MAX_CASTS_PER_DAY + 1}th cast refused for everyone`
);
const tableOk = (got, table) =>
  got[0] === 1 && got.slice(1, table.length + 1).every((d, i) => d === table[i]) && got.slice(table.length + 1).every((d) => d === table[table.length - 1]);
const poachedDepths = Array.from({ length: 8 }, (_, i) => depthFactor(i + 1, true));
const legalDepths = Array.from({ length: 8 }, (_, i) => depthFactor(i + 1, false));
check(
  tableOk(poachedDepths, DEPTH) && tableOk(legalDepths, LEGAL_DEPTH),
  `depthFactor for casts 1-8: 1, then DEPTH poached (${poachedDepths.join(" / ")}) or LEGAL_DEPTH legal (${legalDepths.join(" / ")}), the last value repeating`
);
check(
  outingRest(3, 1) === 3 &&
    outingRest(3, REST_DEBT_FREE_CASTS) === 3 &&
    outingRest(3, REST_DEBT_FREE_CASTS + 1) === 3 - REST_DEBT_PER_CAST &&
    outingRest(1, REST_DEBT_FREE_CASTS + 4) === 1 - 4 * REST_DEBT_PER_CAST,
  `outingRest takes ${REST_DEBT_PER_CAST} days for each cast past the ${REST_DEBT_FREE_CASTS}nd (4 casts yesterday: ${outingRest(1, 4)}, 4 casts 3 days ago: ${outingRest(3, 4)})`
);
let laterCastsOk = true;
for (let castNumber = 2; castNumber <= MAX_CASTS_PER_DAY; castNumber++) {
  for (const tide of ["low", "normal", "king"]) {
    for (const poached of [false, true]) {
      const plain = castFactors({ daysWaited: 2, tide, castsToday: 0, castNumber, poached });
      const crowded = castFactors({ daysWaited: 2, tide, castsToday: 12, gear: TOP_GEAR, castNumber, poached });
      if (plain.lake !== 1 || crowded.lake !== 1 || plain.quality !== crowded.quality || plain.depth !== depthFactor(castNumber, poached)) laterCastsOk = false;
      if (plain.junkFloor !== (poached ? 0 : LEGAL_JUNK[Math.min(LEGAL_JUNK.length, castNumber - 1) - 1])) laterCastsOk = false;
    }
  }
}
const first = castFactors({ daysWaited: 2, tide: "normal", castsToday: 3 });
const firstPoached = castFactors({ daysWaited: 2, tide: "normal", castsToday: 3, poached: true });
check(
  laterCastsOk && first.depth === 1 && first.lake < 1.35 && first.junkFloor === 0 && firstPoached.quality === first.quality && firstPoached.junkFloor === 0,
  `casts 2+ ignore the lake (castsToday and the boat), legal ones carry LEGAL_JUNK, and cast 1 is the old formula, poached or not`
);
check(
  junkChance({ quality: 2, junkFloor: 0.8 }) === 0.8 && junkChance({ quality: 2, junkFloor: 0.8 }, 0.5) === 0.4 && junkChance({ quality: 2, junkFloor: 0 }) === junkChance(2),
  `junkChance: a junkFloor lifts the chance past JUNK_MAX, worms still halve it, and no floor is the quality curve`
);
const LATER = Array.from({ length: MAX_CASTS_PER_DAY - 1 }, (_, i) => i + 2); // the casts after the first, up to the cap
const { legal: legalCasts, poached: poachedCasts } = outingCasts;
const rampOk = LATER.every(
  (k) => poachedCasts[k].quality === Math.max(FISHING_CONFIG.Q_FLOOR, depthFactor(k, true)) && (k === 2 || poachedCasts[k].quality >= poachedCasts[k - 1].quality)
);
check(rampOk, `at 4+ days rest, poached casts 2-${MAX_CASTS_PER_DAY} go deeper, at the depth ramp (q ${LATER.map((k) => poachedCasts[k].quality.toFixed(2)).join(" / ")})`);
const legalOk = LATER.every(
  // value is sampled, so a repeated table value may come out a hair higher than the cast before
  (k) => legalCasts[k].quality < legalCasts[1].quality && legalCasts[k].quality <= legalCasts[k - 1].quality && legalCasts[k].value <= 1.05 * legalCasts[k - 1].value
);
// The first cast here has the early lake's bonus (3rd in the lake, x1.15), which later casts never get.
check(
  legalOk && legalCasts[2].quality >= 0.75 * legalCasts[1].quality && legalCasts[2].value <= 0.3 * legalCasts[1].value,
  `legal casts 2-${MAX_CASTS_PER_DAY} are each a little worse than the first, not deeper (q ${[1, ...LATER].map((k) => legalCasts[k].quality.toFixed(2)).join(" / ")}), ` +
    `and worth less each time with the junk (${[1, ...LATER].map((k) => legalCasts[k].value.toFixed(0)).join(" / ")} beans a cast)`
);
check(
  LATER.every((k) => poachedCasts[k].value > legalCasts[k].value) && poachedCasts[2].value >= 0.8 * legalCasts[1].value,
  `a poached cast is worth more than the legal one it replaces, and about a first cast's worth or more (${LATER.map((k) => poachedCasts[k].value.toFixed(0)).join(" / ")} beans)`
);
check(
  [0, 1, 2, 3, 4, 9].every((d) => spotRest(d) === ["fished_out", "overfished", "recovering", "almost", "rested", "rested"][Math.min(5, d)]) &&
    spotRest(-1) === "fished_out" &&
    spotRest(1.5) === "overfished" &&
    spotRest(null) === "rested",
  `spotRest takes whole days or an outing's fractional, negative rest`
);
const ebbing = [
  { dayNumber: 0, tide: "high", exact: true },
  { dayNumber: 1, tide: "normal", exact: true },
  { dayNumber: 2, tide: "low", exact: true },
];
check(
  bestCastDay(ebbing, -1) === 1 && bestCastDay(ebbing, 0, false) === 0 && bestCastDay(ebbing, 0.5, true) === 1 && bestCastDay(ebbing, 1) === 0,
  `bestCastDay: a big outing's negative rest still allows tomorrow, and today is out only after a cast today`
);
const daily = beansADay["1 cast every day"];
const licensed = [2, 3, 4].map((n) => beansADay[`${n} legal casts every day`]);
check(
  licensed.every((b, i) => b > (i === 0 ? daily : licensed[i - 1])),
  `every extra legal cast earns more (${[daily, ...licensed].map((b) => b.toFixed(0)).join(" / ")} beans a day)`
);
// Legal extra casts must not multiply income (every fish pays the dock fee, so the junk does the work), but a license is
// still worth buying: a Fishing license pays for itself within LICENSE_PAYBACK_DAYS of daily casting.
const LICENSE_PAYBACK_DAYS = 40;
const fishingLicense = GEAR_LINES.license.tiers[1].price;
check(licensed[0] <= 1.3 * daily, `a Fishing license fished daily is at most about 1.3x a daily caster's beans (${(licensed[0] / daily).toFixed(2)}x)`);
check(licensed[2] <= 1.6 * daily, `a Master angler's license fished daily is at most about 1.6x (${(licensed[2] / daily).toFixed(2)}x)`);
check(
  fishingLicense / (licensed[0] - daily) <= LICENSE_PAYBACK_DAYS,
  `a Fishing license (🫘${fishingLicense}) pays for itself in ${(fishingLicense / (licensed[0] - daily)).toFixed(0)} days of daily casting (at most ${LICENSE_PAYBACK_DAYS})`
);

if (failures.length > 0) {
  console.log(`\n${failures.length} target(s) missed.`);
  process.exit(1);
}
