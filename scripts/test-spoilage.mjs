// Checks the spoilage rules (src/spoilage.ts) and the cooler line and item registry (src/gear.ts). Node 24+ runs the .ts
// imports directly. Run after tuning SPOILAGE, a cooler tier, or an item: `node scripts/test-spoilage.mjs`. Exits non-zero if
// anything fails.
import { SPOILAGE, freshFood, freshPrice, freshnessOf, spoilAgeDays } from "../src/spoilage.ts";
import { COOLER_RATES, GEAR_LINES, ITEMS, STARTER_GEAR, itemsAt } from "../src/gear.ts";

const failures = [];
const check = (ok, label) => {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) failures.push(label);
};
const near = (a, b) => Math.abs(a - b) < 1e-9;
const DAY = 86400;

console.log("Bands");
check(freshnessOf(1.99).band === "fresh" && freshnessOf(1.99).value === 1, "1.99 days is fresh at full value");
check(freshnessOf(2).band === "ripe" && near(freshnessOf(2).value, 1), "2 days is ripe at value 1");
check(near(freshnessOf(4).value, 0.625), `4 days is worth 0.625 (${freshnessOf(4).value})`);
check(freshnessOf(5.99).band === "ripe" && freshnessOf(5.99).value > SPOILAGE.RIPE_FLOOR, "5.99 days is ripe, just above the floor");
check(freshnessOf(6).band === "rotten" && freshnessOf(6).value === 0, "6 days is rotten, value 0");
check(freshnessOf(0).band === "fresh", "a new fish is fresh");

console.log("\nPrice and food");
check(freshPrice(100, freshnessOf(1)) === 100, "fresh pays full price");
check(freshPrice(100, freshnessOf(4)) === 63, `ripe rounds (${freshPrice(100, freshnessOf(4))})`);
check(freshPrice(1, freshnessOf(5.9)) === 1, "never below 1");
check(freshPrice(3, freshnessOf(5.9)) >= 1, "a cheap ripe fish stays at least 1");
check(freshPrice(500, freshnessOf(7)) === SPOILAGE.ROTTEN_PRICE && SPOILAGE.ROTTEN_PRICE === 1, "rotten pays 1 whatever it was");
check(freshFood(40, freshnessOf(1)) === 40, "fresh feeds in full");
check(near(freshFood(40, freshnessOf(4)), 25), "ripe feeds by its value");
check(freshFood(40, freshnessOf(8)) === 0, "rotten feeds nothing");

console.log("\nSpoil age");
const rates = COOLER_RATES;
const t0 = 1_000_000;
check(spoilAgeDays(t0, t0 + 3 * DAY, t0, [], rates) === 3, "no cooler: age is time held");
check(spoilAgeDays(t0, t0, t0, [], rates) === 0, "a fish at its catch moment is 0");
check(spoilAgeDays(t0, t0 + DAY, t0 + 5 * DAY, [], rates) === 0, "before spoilingSince is 0");
check(near(spoilAgeDays(t0 - 10 * DAY, t0 + DAY, t0, [], rates), 1), "a fish caught before spoilingSince counts from it");
check(near(spoilAgeDays(t0, t0 + 4 * DAY, t0, [{ tier: 1, since: t0 - DAY }], rates), 2), "a cooler owned from before halves the clock");
const mid = [{ tier: 1, since: t0 + 2 * DAY }];
check(near(spoilAgeDays(t0, t0 + 2 * DAY, t0, mid, rates), 2), "a cooler bought later doesn't refresh what has aged");
check(near(spoilAgeDays(t0, t0 + 6 * DAY, t0, mid, rates), 4), "after the purchase the clock runs at half (2 + 4 x 0.5)");
check(spoilAgeDays(t0, t0 + 50 * DAY, t0, [{ tier: 3, since: t0 }], rates) === 0, "tier 3 never ages");
check(near(spoilAgeDays(t0, t0 + 2 * DAY, t0, [{ tier: 9, since: t0 }], rates), 2), "an unknown tier counts as rate 1");
const two = [
  { tier: 1, since: t0 + 2 * DAY },
  { tier: 2, since: t0 + 4 * DAY },
];
check(near(spoilAgeDays(t0, t0 + 8 * DAY, t0, two, rates), 2 + 1 + 1), "two cooler steps: 2 + 2 x 0.5 + 4 x 0.25");
check(near(spoilAgeDays(t0, t0 + 3 * DAY, t0, two, rates), 2.5), "between the steps only the first applies");

console.log("\nCooler line");
const tiers = GEAR_LINES.cooler.tiers;
check(tiers.map((t) => t.price).join() === "0,50,200,600", `prices ${tiers.map((t) => t.price).join()}`);
check(COOLER_RATES.join() === "1,0.5,0.25,0", `rates ${COOLER_RATES.join()}`);
check(STARTER_GEAR.cooler === 0, "starter gear has the bucket");

console.log("\nItems");
const all = Object.values(ITEMS);
const store = itemsAt("store");
const market = itemsAt("black_market");
check(store.length + market.length === all.length, "itemsAt partitions the registry");
check(all.every((i) => i.place === "store" || i.place === "black_market"), "every item has a place");
check(all.every((i) => ITEMS[i.id] === i), "every item's id is its key");
check(market.every((i) => !i.onSale), "black-market items are never on sale");
check(ITEMS.rat_poison.everyDays === 7 && ITEMS.rat_poison.delivery === "inventory", "rat poison is one buy a week, held");
check(ITEMS.medicine.delivery === "inventory" && ITEMS.medicine.place === "store" && ITEMS.medicine.onSale, "medicine is bought at the store and held");
check(ITEMS.worms.delivery === "inventory" && ITEMS.worms.place === "store" && ITEMS.worms.maxHeld === 5 && ITEMS.worms.price === 5 && ITEMS.worms.ledgerSource === "bait", "worms are a held good, 5 at most, on the 'bait' ledger source");
check(ITEMS.chart.delivery === "pass" && ITEMS.chart.perBuy === 7 && ITEMS.chart.price === 40, "the tide chart is a 7 day pass");
check(all.every((i) => i.maxHeld === undefined || i.delivery === "inventory"), "only held goods have a cap");
check(ITEMS.mustache.delivery === "effect" && ITEMS.mustache.perBuy === 5, "the mustache is a 5 message effect");

if (failures.length) {
  console.log(`\n${failures.length} FAILED`);
  process.exit(1);
}
console.log("\nAll good");
