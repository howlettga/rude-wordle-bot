// Checks the garden's catalog (src/garden-plants.ts), growth rules (src/garden-math.ts) and produce freshness (src/spoilage.ts).
// Node 24+ runs the .ts imports directly. Run after tuning a plant or GARDEN_CONFIG: `node scripts/test-garden.mjs`. Prints the
// economy table (beans per tile per day for each plant). Exits non-zero if anything fails.
import { PLANTS, PLANT_BY_ID, isDecorative, isPlantId } from "../src/garden-plants.ts";
import {
  GARDEN_CONFIG,
  advanceTile,
  canPlant,
  harvestTile,
  inSeason,
  nextPlot,
  plantTile,
  plotSize,
  seasonAt,
  tileView,
  waterTile,
} from "../src/garden-math.ts";
import { SPOILAGE, freshFood, freshPrice, freshnessOf } from "../src/spoilage.ts";

const failures = [];
const check = (ok, label) => {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) failures.push(label);
};
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;
const DAY = 86400;
const NORTH = 35.8;
const SOUTH = -33.9;
// Noon UTC is the morning in Eastern time in every month, so a date stays that date there.
const at = (y, m, d) => Date.UTC(y, m - 1, d, 12) / 1000;

console.log("Catalog");
check(new Set(PLANTS.map((p) => p.id)).size === PLANTS.length, "ids are unique");
check(PLANTS.length === 25 && PLANT_BY_ID.size === 25, `25 plants (${PLANTS.length})`);
check(PLANTS.every((p) => p.stages.length >= 2), "every plant has at least 2 stages");
check(PLANTS.every((p) => p.seedPrice > 0 && p.growDays > 0 && p.thirstDays > 0), "positive prices and days");
const decor = PLANTS.filter(isDecorative);
const crops = PLANTS.filter((p) => !isDecorative(p));
check(decor.every((p) => p.harvest === null && p.value === 0 && p.keepDays[0] === 0 && p.petFood === 0), "decorative plants have no harvest or value");
check(decor.every((p) => p.thirstDays >= 14), "every decorative plant has thirstDays >= 14");
check(crops.every((p) => p.value > 0 && p.keepDays[0] < p.keepDays[1]), "harvestable plants have a value and keepDays[0] < keepDays[1]");
check(crops.every((p) => p.harvest.count[0] >= 1 && p.harvest.count[0] <= p.harvest.count[1]), "harvest counts are ordered");
check(crops.every((p) => (p.harvest.regrowDays === null) === (p.harvest.maxHarvests === null) && (p.harvest.regrowDays ?? 0) < p.growDays), "regrowers have regrowDays < growDays and a max");
check(isPlantId("carrot") && !isPlantId("eggplant") && !isPlantId(3), "isPlantId");
check(PLANTS.every((p) => !["🍆", "🍑"].includes(p.harvest?.produce)), "no 🍆 or 🍑");
check(PLANT_BY_ID.get("holiday_tree").seasons.length === 0 && PLANT_BY_ID.get("holiday_tree").holiday.month === 12, "holiday plants have no seasons, only a window");

console.log("\nNeglect timeline (carrot, thirst 7)");
const carrot = PLANT_BY_ID.get("carrot");
const t0 = at(2026, 6, 1);
const stateAt = (days, row = plantTile("carrot", t0)) => {
  const r = advanceTile(row, carrot, t0 + days * DAY, NORTH);
  return { r, v: tileView(r, carrot, t0 + days * DAY, NORTH) };
};
check(stateAt(6.9).v.state === "growing" || stateAt(6.9).v.state === "ripe", "day 6.9 is not thirsty");
check(stateAt(7).v.state === "thirsty", "day 7 is thirsty");
check(stateAt(9.9).v.state === "thirsty", "day 9.9 is still thirsty");
check(stateAt(10).v.state === "wilted" && stateAt(10).v.emoji === "🥀", "day 10 is wilted 🥀");
check(stateAt(13.9).v.state === "wilted", "day 13.9 is still wilted");
check(stateAt(14).v.state === "dead" && stateAt(14).v.emoji === "🍂", "day 14 is dead 🍂");
check(stateAt(100).r.dead && advanceTile(stateAt(100).r, carrot, t0 + 200 * DAY, NORTH).dead, "dead is sticky");
const wilt = stateAt(12).r;
const revived = waterTile(wilt, carrot, t0 + 12 * DAY, NORTH);
check(near(revived.growth, wilt.growth * 0.75) && revived.dry === 0, "watering on day 12 revives it at a 25% setback");
check(tileView(revived, carrot, t0 + 12 * DAY, NORTH).state !== "wilted", "revived is no longer wilted");
const thirstyRow = stateAt(8).r;
check(near(waterTile(thirstyRow, carrot, t0 + 8 * DAY, NORTH).growth, thirstyRow.growth), "watering a merely thirsty plant costs nothing");
check(waterTile(stateAt(20).r, carrot, t0 + 20 * DAY, NORTH).dead, "watering can't revive the dead");
check(near(stateAt(7).r.growth, 3) && near(stateAt(10).r.growth, 3), "growth pauses once thirsty (caps at growDays 3 here)");
const tomato = { ...PLANT_BY_ID.get("watermelon"), seasons: "all" };
let wm = plantTile("watermelon", t0);
for (let d = 7; d <= 28; d += 7) {
  wm = advanceTile(wm, tomato, t0 + d * DAY, NORTH);
  wm = waterTile(wm, tomato, t0 + d * DAY, NORTH);
}
check(near(wm.growth, 14), `weekly watering never pauses growth (14 days of growth in 28: ${wm.growth})`);
let lazy = plantTile("watermelon", t0);
lazy = advanceTile(lazy, tomato, t0 + 7 * DAY, NORTH);
lazy = advanceTile(lazy, tomato, t0 + 10 * DAY, NORTH);
check(near(lazy.growth, 7), "a thirsty stretch adds no growth");
let skip = plantTile("watermelon", t0);
skip = advanceTile(skip, tomato, t0 + 13 * DAY, NORTH);
skip = waterTile(skip, tomato, t0 + 13 * DAY, NORTH);
check(!skip.dead && near(skip.growth, 7 * 0.75), "watered on day 0 then day 13 survives (wilted, with the setback)");
check(near(advanceTile(plantTile("carrot", t0), carrot, t0 + 1.5 * DAY, NORTH).growth, 1.5), "a piece before the thirst point grows by its length");
const crossing = advanceTile({ ...plantTile("watermelon", t0), dry: 6 }, tomato, t0 + 3 * DAY, NORTH);
check(near(crossing.growth, 1) && near(crossing.dry, 9), "a piece crossing the thirst point grows only up to it");
check(plantTile("carrot", t0).dry === 0 && plantTile("carrot", t0).growth === 0, "planting counts as watered");
const cactus = PLANT_BY_ID.get("cactus");
const cWet = advanceTile(plantTile("cactus", t0), cactus, t0 + 20 * DAY, NORTH);
check(tileView(cWet, cactus, t0 + 20 * DAY, NORTH).state === "growing", "a cactus is fine at 20 days (thirst 28)");

console.log("\nPlots");
check(plotSize(0) === 3 && plotSize(3) === 6 && plotSize(9) === 6 && plotSize(-1) === 3, "plotSize clamps");
check(nextPlot(0).size === 4 && nextPlot(0).price === 150 && nextPlot(2).price === 2000 && nextPlot(3) === null, "nextPlot ladder 150 / 600 / 2000, then none");
check(GARDEN_CONFIG.PLOTS.map((p) => p.price).join() === "0,150,600,2000", "plot prices");

console.log("\nSeasons");
check(seasonAt(at(2026, 12, 15), NORTH) === "winter" && seasonAt(at(2026, 12, 15), SOUTH) === "summer", "December: winter north, summer south");
check(seasonAt(at(2026, 3, 1), NORTH) === "spring" && seasonAt(at(2026, 6, 1), NORTH) === "summer", "Mar 1 spring, Jun 1 summer");
check(seasonAt(at(2026, 9, 1), NORTH) === "fall" && seasonAt(at(2026, 2, 28), NORTH) === "winter", "Sep 1 fall, Feb 28 winter");
check(seasonAt(at(2026, 6, 15), SOUTH) === "winter" && seasonAt(at(2026, 4, 15), SOUTH) === "fall", "south flips");
// 11:30pm Eastern on Nov 30 is Dec 1 in UTC but still fall in Eastern.
check(seasonAt(Date.UTC(2026, 11, 1, 4, 30) / 1000, NORTH) === "fall", "the Eastern calendar decides (Nov 30 11:30pm is still fall)");
const tom = PLANT_BY_ID.get("tomato");
const decNorth = at(2026, 12, 5);
const dormant = advanceTile(plantTile("tomato", decNorth), tom, decNorth + 30 * DAY, NORTH);
check(tileView(dormant, tom, decNorth + 30 * DAY, NORTH).state === "dormant" && dormant.dry === 0 && dormant.growth === 0, "a summer plant is dormant in a northern December and nothing advances");
const grow = advanceTile(plantTile("tomato", decNorth), tom, decNorth + 5 * DAY, SOUTH);
check(near(grow.growth, 5) && tileView(grow, tom, decNorth + 5 * DAY, SOUTH).state === "growing", "the same plant grows in a southern December");
check(!canPlant(tom, decNorth, NORTH) && canPlant(tom, decNorth, SOUTH), "canPlant follows the season");
// Dormant for a year then awake: summer plant planted Jun 20 (north), left over winter, wakes next June.
const planted = at(2026, 6, 20);
const later = advanceTile(plantTile("tomato", planted), tom, at(2027, 6, 10), NORTH);
check(later.dead && near(later.dry, 7 + GARDEN_CONFIG.DEATH_AFTER_DRY_DAYS), `an unwatered plant dies in season, then stays dead (${later.dry})`);
const lateSummer = at(2026, 8, 25);
const overWinter = advanceTile(plantTile("tomato", lateSummer), tom, at(2027, 5, 31), NORTH);
check(near(overWinter.dry, 6.67, 0.02) && !overWinter.dead, `a summer plant rests through fall and winter: dry stops at Sep 1 (${overWinter.dry.toFixed(2)})`);
const ht = PLANT_BY_ID.get("holiday_tree");
check(inSeason(ht, at(2026, 12, 15), NORTH) && inSeason(ht, at(2026, 12, 15), SOUTH), "holiday tree is in season Dec 15, in both hemispheres");
check(!inSeason(ht, at(2027, 1, 2), NORTH) && !inSeason(ht, at(2026, 11, 30), NORTH), "holiday tree is dormant Jan 2 and Nov 30");
check(canPlant(ht, at(2026, 12, 1), NORTH) && canPlant(ht, at(2026, 12, 31), NORTH) && !canPlant(ht, at(2026, 10, 15), NORTH), "holiday tree plantable only in December");
const dec20 = at(2026, 12, 20);
const htNow = advanceTile(plantTile("holiday_tree", dec20), ht, at(2027, 3, 1), NORTH);
const htView = tileView(htNow, ht, at(2027, 3, 1), NORTH);
check(!htNow.dead && htView.state === "dormant" && near(htNow.dry, 11.7, 0.1), `holiday tree never dies in January (dry ${htNow.dry.toFixed(2)}, ${htView.state})`);
check(htNow.growth >= 7 - 1e-6 && htView.stage === 1, "it matured by then and keeps its stage");
const sham = PLANT_BY_ID.get("shamrock");
check(inSeason(sham, at(2027, 3, 17), NORTH) && !inSeason(sham, at(2027, 3, 18), NORTH) && inSeason(sham, at(2027, 3, 1), NORTH), "shamrock Mar 1 to 17");
const shNow = advanceTile(plantTile("shamrock", at(2027, 3, 10)), sham, at(2028, 2, 20), NORTH);
check(!shNow.dead && near(shNow.dry, 7.7, 0.1), "shamrock rests all year outside its window");

console.log("\nHarvest");
const lo = () => 0;
const hi = () => 0.999999;
const car = harvestTile({ ...plantTile("carrot", t0), growth: 3 }, carrot, lo);
check(car.count === 1 && car.row === null, "a one-harvest plant clears its tile");
check(harvestTile(plantTile("carrot", t0), carrot, hi).count === 2, "count tops out at the max");
const ranges = PLANTS.filter((p) => p.harvest).every((p) => {
  for (const r of [0, 0.25, 0.5, 0.75, 0.999999]) {
    const c = harvestTile(plantTile(p.id, t0), p, () => r).count;
    if (c < p.harvest.count[0] || c > p.harvest.count[1]) return false;
  }
  return true;
});
check(ranges, "every count stays within its range");
const rose = PLANT_BY_ID.get("rose");
let rrow = { ...plantTile("rose", t0), growth: 10 };
let rounds = 0;
let dropped = true;
for (;;) {
  const h = harvestTile(rrow, rose, lo);
  rounds++;
  if (!h.row) break;
  dropped = dropped && near(h.row.growth, rose.growDays - rose.harvest.regrowDays) && h.row.harvests === rounds;
  rrow = { ...h.row, growth: rose.growDays };
}
check(dropped && rounds === rose.harvest.maxHarvests, `a regrowing plant drops to growDays - regrowDays and clears after maxHarvests (${rounds})`);
const ripeView = tileView({ ...plantTile("carrot", t0), growth: 3 }, carrot, t0, NORTH);
check(ripeView.state === "ripe" && ripeView.stage === 2 && ripeView.progress === 1, "a ripe carrot shows its last stage");
const midView = tileView({ ...plantTile("carrot", t0), growth: 1.5 }, carrot, t0, NORTH);
check(midView.state === "growing" && midView.stage === 1 && near(midView.progress, 0.5), "a half-grown carrot is stage 1");
const daisy = PLANT_BY_ID.get("daisy");
const dv = tileView({ ...plantTile("daisy", t0), growth: 4 }, daisy, t0, NORTH);
check(dv.state === "growing" && dv.stage === 2, "a mature decorative plant reaches its last stage but never ripens");
check(tileView(plantTile("carrot", t0), carrot, t0, NORTH).moisture === 1 && near(tileView(advanceTile(plantTile("carrot", t0), carrot, t0 + 3.5 * DAY, NORTH), carrot, t0 + 3.5 * DAY, NORTH).moisture, 0.5), "moisture 1 when watered, falls to 0.5 at half the thirst");

console.log("\nEconomy (weekly watering, harvest the moment it's ripe, one-harvest plants replanted)");
// Each plant is simulated as year-round (the season only decides when you can start). Beans per tile per day, net of the seed.
function economy(plant) {
  const open = { ...plant, seasons: "all" };
  let row = plantTile(plant.id, 0);
  let now = 0;
  let earned = 0;
  let lastWater = 0;
  const avgCount = (plant.harvest.count[0] + plant.harvest.count[1]) / 2;
  const startCost = plant.seedPrice;
  const horizon = 400 * DAY;
  let cost = 0;
  let cycles = 0;
  let spanDays = 0;
  const step = DAY / 4;
  let begin = 0;
  while (now < horizon) {
    now += step;
    row = advanceTile(row, open, now, NORTH);
    if (now - lastWater >= 7 * DAY) {
      row = waterTile(row, open, now, NORTH);
      lastWater = now;
    }
    if (row.dead) return NaN;
    if (tileView(row, open, now, NORTH).state === "ripe") {
      earned += avgCount * plant.value;
      const h = harvestTile(row, open, () => 0.5);
      if (h.row) row = h.row;
      else {
        cost += startCost;
        cycles++;
        spanDays += (now - begin) / DAY;
        begin = now;
        row = plantTile(plant.id, now);
        lastWater = now;
        if (plant.harvest.regrowDays !== null) break; // a regrower lives one lifespan; the next plant starts fresh
      }
    }
  }
  void cycles;
  return (earned - cost) / (spanDays || now / DAY);
}
let econOk = true;
for (const p of crops) {
  const rate = economy(p);
  const ok = rate >= 0.4 && rate <= 2.0;
  if (!ok) econOk = false;
  const regrow = p.harvest.regrowDays !== null ? ` regrows ${p.harvest.regrowDays}d x${p.harvest.maxHarvests}` : "";
  console.log(`  ${ok ? "ok  " : "FAIL"} ${p.id.padEnd(15)} ${rate.toFixed(2).padStart(5)} beans/tile/day  (seed ${p.seedPrice}, grow ${p.growDays}d${regrow})`);
  if (!ok) failures.push(`${p.id} economy ${rate.toFixed(2)}`);
}
check(econOk, "every harvestable plant lands within 0.4 to 2.0 beans per tile per day");
const carrotRate = economy(PLANT_BY_ID.get("carrot"));
check(carrotRate * 9 >= 5 && carrotRate * 9 <= 10, `a 3x3 of carrots harvested every 3 days earns 5 to 10 a day (${(carrotRate * 9).toFixed(1)})`);

console.log("\nProduce freshness");
check(freshnessOf(1).band === "fresh" && freshnessOf(2).band === "ripe" && freshnessOf(6).band === "rotten", "no keep: the fish bands");
check(SPOILAGE.FRESH_DAYS === 2 && SPOILAGE.ROTTEN_DAYS === 6, "fish constants unchanged");
check(near(freshnessOf(4).value, 0.625), "no keep: 4 days is worth 0.625");
const pumpkinKeep = { freshDays: 14, rottenDays: 45 };
check(freshnessOf(13, pumpkinKeep).band === "fresh" && freshnessOf(14, pumpkinKeep).band === "ripe" && freshnessOf(45, pumpkinKeep).band === "rotten", "a pumpkin is fresh 14 days, rotten at 45");
check(near(freshnessOf(14, pumpkinKeep).value, 1) && near(freshnessOf(29.5, pumpkinKeep).value, 1 - (0.75 * 15.5) / 31), "ripe slopes linearly over the produce's own days");
check(freshnessOf(44.99, pumpkinKeep).value > SPOILAGE.RIPE_FLOOR, "just under rotten stays above the floor");
check(freshPrice(45, freshnessOf(1, pumpkinKeep)) === 45 && freshPrice(45, freshnessOf(50, pumpkinKeep)) === 1, "fresh pays full, rotten pays 1");
check(freshFood(25, freshnessOf(50, pumpkinKeep)) === 0, "rotten produce feeds nothing");

if (failures.length) {
  console.log(`\n${failures.length} FAILED`);
  process.exit(1);
}
console.log("\nAll good");
