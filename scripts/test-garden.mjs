// Checks the garden's catalog (src/garden-plants.ts), growth rules (src/garden-math.ts) and produce freshness (src/spoilage.ts).
// Node 24+ runs the .ts imports directly. Run after tuning a plant or GARDEN_CONFIG: `node scripts/test-garden.mjs`. Prints the
// economy table (beans per tile per day for each plant). Exits non-zero if anything fails.
import { PLANTS, PLANT_BY_ID, isDecorative, isPlantId } from "../src/garden-plants.ts";
import {
  GARDEN_CONFIG,
  advanceTile,
  canPlant,
  canState,
  communityPace,
  establishedAt,
  goesToSeedAt,
  graceEndsAt,
  harvestTile,
  isPerennialOrCover,
  judgeLand,
  judgementsBetween,
  landMood,
  mayHarvest,
  mayPlantOver,
  mayPull,
  soilAfter,
  soilBand,
  soilEvent,
  soilGrowthScale,
  soilYield,
  thirstiest,
  inSeason,
  nextPlot,
  plantTile,
  plotSize,
  seasonAt,
  tileView,
  waterTile,
  canWater,
  wouldWaterlog,
  plantsPerPerson,
} from "../src/garden-math.ts";
import * as L from "../src/garden-lines.ts";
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
check(near(revived.growth, wilt.growth * 0.75) && near(revived.dry, 3.5), "watering on day 12 revives it at a 25% setback, with half a bar");
check(tileView(revived, carrot, t0 + 12 * DAY, NORTH).state !== "wilted", "revived is no longer wilted");
const thirstyRow = stateAt(8).r;
check(near(waterTile(thirstyRow, carrot, t0 + 8 * DAY, NORTH).growth, thirstyRow.growth), "watering a merely thirsty plant costs nothing");
check(waterTile(stateAt(20).r, carrot, t0 + 20 * DAY, NORTH).dead, "watering can't revive the dead");
check(near(stateAt(7).r.growth, 3) && near(stateAt(10).r.growth, 3), "growth pauses once thirsty (caps at growDays 3 here)");
const tomato = { ...PLANT_BY_ID.get("watermelon"), seasons: "all" };
let wm = plantTile("watermelon", t0);
for (let d = 3.5; d <= 28; d += 3.5) {
  wm = advanceTile(wm, tomato, t0 + d * DAY, NORTH);
  wm = waterTile(wm, tomato, t0 + d * DAY, NORTH);
}
check(near(wm.growth, 14), `watering at half a bar never pauses growth (14 days of growth in 28: ${wm.growth})`);
check(!tileView(wm, tomato, t0 + 28 * DAY, NORTH).waterlogged, "and never waterlogs it");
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

console.log("\nThe water bar (half a bar a watering, up to one and a half)");
const fresh = plantTile("carrot", t0);
const soaked = waterTile(fresh, carrot, t0, NORTH);
const soakedView = tileView(soaked, carrot, t0, NORTH);
check(near(soakedView.moisture, 1.5) && soakedView.waterlogged && soakedView.state === "growing", "watering a full plant takes it to one and a half: waterlogged, still growing");
check(!canWater(soaked, carrot) && near(waterTile(soaked, carrot, t0, NORTH).dry, soaked.dry), "a bar at one and a half takes no more");
check(!canWater(advanceTile(soaked, carrot, t0 + 3 * DAY, NORTH), carrot) && canWater(advanceTile(soaked, carrot, t0 + 3.5 * DAY, NORTH), carrot), "nor does any waterlogged bar, until it drains back to full");
check(canWater(fresh, carrot) && wouldWaterlog(fresh, carrot), "a full bar can take water, but it would waterlog");
const halfway = advanceTile(fresh, carrot, t0 + 3.5 * DAY, NORTH);
check(!wouldWaterlog(halfway, carrot) && near(tileView(waterTile(halfway, carrot, t0 + 3.5 * DAY, NORTH), carrot, t0 + 3.5 * DAY, NORTH).moisture, 1), "at half a bar a watering fills it exactly");
check(wouldWaterlog(advanceTile(fresh, carrot, t0 + 3 * DAY, NORTH), carrot), "a little above half, a watering would overflow");
const drained = advanceTile(soaked, carrot, t0 + 3.5 * DAY, NORTH);
check(near(drained.growth, 0) && near(drained.dry, 0) && !tileView(drained, carrot, t0 + 3.5 * DAY, NORTH).waterlogged, "waterlogged at one and a half: no growth for half the thirst, then back to full");
check(near(advanceTile(soaked, carrot, t0 + 5 * DAY, NORTH).growth, 1.5), "then it grows as usual");
const late = advanceTile(soaked, carrot, t0 + 10 * DAY, NORTH);
check(late.ripeAt === t0 + 6.5 * DAY, `ripening waits out the soggy start (ripeAt day ${((late.ripeAt - t0) / DAY).toFixed(2)})`);
const longDry = advanceTile(fresh, carrot, t0 + 9 * DAY, NORTH);
check(near(waterTile(longDry, carrot, t0 + 9 * DAY, NORTH).dry, 3.5), "a thirsty plant gets half a bar from empty, however long it went dry");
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
// Our Community Garden's pace: crops thirsty after 2 days, wilted at 3, dead at 6; decorative 4-7 days; the catalog untouched.
const cpace = (id) => communityPace(PLANT_BY_ID.get(id));
check(
  cpace("lettuce").thirstDays === 2 && cpace("apple").thirstDays === 2 && cpace("daisy").thirstDays === 4 && cpace("holiday_tree").thirstDays === 4 && cpace("tree").thirstDays === 5 && cpace("cactus").thirstDays === 7,
  "community pace: every crop 2 days, decorative 4 to 7"
);
check(PLANT_BY_ID.get("lettuce").thirstDays === 7 && PLANT_BY_ID.get("lettuce").wiltDays === undefined, "the catalog (personal plots) keeps its weekly pace");
const cCarrot = cpace("carrot");
const cAt = (days) => tileView(advanceTile(plantTile("carrot", decNorth), cCarrot, decNorth + days * DAY, NORTH), cCarrot, decNorth + days * DAY, NORTH).state;
check(cAt(1.9) === "growing" && cAt(2.1) === "thirsty" && cAt(3.1) === "wilted" && cAt(5.9) === "wilted" && cAt(6.1) === "dead", `a community carrot: thirsty at 2, wilted at 3, dead at 6 (${[1.9, 2.1, 3.1, 5.9, 6.1].map(cAt)})`);
const cMoist = advanceTile(plantTile("carrot", decNorth), cCarrot, decNorth + 5 * DAY, NORTH);
check(near(cMoist.growth, 2), `it only grows while moist: 2 days of growth in 5 unwatered (${cMoist.growth})`);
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

console.log("\nEconomy (watered at half a bar, harvest the moment it's ripe, one-harvest plants replanted)");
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
    if (now - lastWater >= open.thirstDays * GARDEN_CONFIG.WATER_STEP * DAY) {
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

// ---------------------------------------------------------------------------------------------------------------------------
console.log("\nOur Community Garden: soil");
const C = GARDEN_CONFIG.COMMUNITY;
const S = C.SOIL;
check(near(soilAfter(50, 10, "bare", false), 50) && soilAfter(30, 10, "bare", false) > 30, "bare soil rests: neutral stays neutral, and worn soil heals toward it");
check(soilAfter(50, 1, "living", false) > 50 && soilAfter(50, 1, "perennial_or_cover", false) > soilAfter(50, 1, "living", false), "living roots build soil, perennials faster");
check(soilAfter(50, 1, "mulch", false) > 50 && soilAfter(50, 1, "mulch", false) < soilAfter(50, 1, "living", false), "mulch builds a little");
check(soilAfter(50, 5, "living", true) > soilAfter(50, 5, "living", false), "diversity adds a bonus on a planted tile");
check(near(soilAfter(50, 5, "bare", true), soilAfter(50, 5, "bare", false)), "diversity does nothing for a bare tile");
check(near(soilAfter(70, 1000, "mulch", false), S.NEUTRAL + S.MULCH / S.DRIFT, 0.01), "a mulched tile settles at NEUTRAL + MULCH / DRIFT");
check(near(soilAfter(100, 1000, "perennial_or_cover", true), Math.min(100, S.NEUTRAL + (S.PERENNIAL_OR_COVER + S.DIVERSITY_BONUS) / S.DRIFT), 0.01) && near(soilAfter(0, 1000, "bare", false), S.NEUTRAL + S.BARE / S.DRIFT, 0.01) && soilAfter(0, 1, "bare", false) >= 0, "clamped to 0..100, and bare soil settles at NEUTRAL + BARE / DRIFT");
check(near(soilAfter(soilAfter(40, 1.3, "living", false), 2.7, "living", false), soilAfter(40, 4, "living", false), 1e-9), "pieces compose exactly");
check(near(soilAfter(60, 1, "bare", false), 60 + S.BARE + (S.NEUTRAL - 60) * S.DRIFT), "one day: cover rate, then drift toward neutral");
check(soilAfter(90, 1, "bare", false) - 90 < soilAfter(60, 1, "bare", false) - 60, "drift pulls a rich tile back harder");
check(near(soilEvent(50, "chop_drop"), 58) && near(soilEvent(50, "go_to_seed"), 55) && near(soilEvent(50, "compost"), 56), "chop-drop +8, seed +5, compost +6");
check(near(soilEvent(50, "till"), 42) && near(soilEvent(50, "harvest_once"), 44) && near(soilEvent(50, "harvest_regrow"), 48), "till -8, harvest once -6, regrow -2");
check(soilEvent(97, "chop_drop") === 100 && soilEvent(3, "till") === 0, "events clamp");
check([100, 75, 74.9, 58, 57.9, 42, 41.9, 25, 24.9, 0].map(soilBand).join() === "rich,rich,good,good,neutral,neutral,tired,tired,depleted,depleted", "soil bands");
check([100, 62, 61.9, 50, 49.9, 38, 37.9, 0].map(landMood).join() === "thriving,thriving,healthy,healthy,needs_love,needs_love,struggling,struggling", "land moods");
check(near(soilGrowthScale(100), 1.25) && near(soilGrowthScale(50), 1) && near(soilGrowthScale(0), 0.8) && near(soilGrowthScale(75), 1.125) && near(soilGrowthScale(25), 0.9), "growth scale is linear through 1 at 50");
check(soilYield(2, 80) === 3 && soilYield(2, 79.9) === 2 && soilYield(2, 19.9) === 1 && soilYield(1, 5) === 1 && soilYield(2, 20) === 2, "yield +1 rich, -1 worn out, never below 1");
const rich = advanceTile(plantTile("carrot", 0), carrot, 2 * DAY, NORTH, soilGrowthScale(100));
check(near(rich.growth, 2.5) && advanceTile(plantTile("carrot", 0), carrot, 2 * DAY, NORTH).growth === 2, "growthScale multiplies growth (default 1)");
check(near(advanceTile(plantTile("carrot", 0), carrot, 20 * DAY, NORTH, 1.25).dry, 14), "scale never changes thirst");
check(isPerennialOrCover(PLANT_BY_ID.get("herbs")) && isPerennialOrCover(PLANT_BY_ID.get("daisy")) && isPerennialOrCover(PLANT_BY_ID.get("tree")) && !isPerennialOrCover(carrot) && !isPerennialOrCover(PLANT_BY_ID.get("pumpkin")), "perennial or cover: regrowers and decorative");

console.log("\nEstablishment (days in the ground before anyone may plant over a plant, and it becomes the garden's)");
for (const p of PLANTS) console.log(`       ${p.id.padEnd(15)} grows ${String(p.growDays).padStart(2)}d  established after ${(establishedAt(0, p) / DAY).toString().padStart(2)}d`);
const est = (id) => establishedAt(0, PLANT_BY_ID.get(id)) / DAY;
check(est("lettuce") === 7 && est("carrot") === 7 && est("garlic") === 12 && est("pumpkin") === 18 && est("rose") === 14 && est("tree") === 25, "lettuce 7, carrot 7, garlic 12, pumpkin 18, rose 14, tree 25");
check(PLANTS.every((p) => est(p.id) >= C.ESTABLISH_MIN_DAYS), "never under the minimum");

console.log("\nGrace, going to seed, and the truth tables");
const ripened = { ...plantTile("carrot", t0), growth: 3, ripeAt: t0 + 3 * DAY };
check(graceEndsAt(ripened) === t0 + 4 * DAY && graceEndsAt(plantTile("carrot", t0)) === null, "grace ends 24 hours after ripening; none before");
check(goesToSeedAt(ripened, false) === t0 + 3 * DAY + DAY + 3 * DAY, "a planter's crop goes to seed 3 days after its grace window");
check(goesToSeedAt(ripened, true) === t0 + 3 * DAY + 3 * DAY, "a garden-owned crop has no grace, so 3 days after ripening");
check(goesToSeedAt(plantTile("carrot", t0), false) === null, "an unripe crop never goes to seed");
// mayHarvest(row, planterId, garden, userId, now): ann = 1, bob = 2
const ripeT = t0 + 3 * DAY;
const mh = (planter, garden, user, now) => mayHarvest(ripened, planter, garden, user, now);
check(!mh(1, false, 1, ripeT - 1), "not before it ripens, even the planter");
check(mh(1, false, 1, ripeT), "the planter, the moment it ripens");
check(!mh(1, false, 2, ripeT) && !mh(1, false, 2, ripeT + DAY - 1), "a neighbour waits out the grace window");
check(mh(1, false, 2, ripeT + DAY), "a neighbour once it ends");
check(mh(1, true, 2, ripeT) && mh(null, false, 2, ripeT) && mh(null, true, 2, ripeT), "garden-owned and planter-less plants: anyone at once");
check(!mayHarvest({ ...ripened, dead: true }, 1, false, 1, ripeT + DAY) && !mayHarvest(plantTile("carrot", t0), 1, false, 1, ripeT + DAY), "dead or unripe is never harvestable");
check(mayPull("growing", 1, 1) && mayPull("thirsty", 1, 1) && mayPull("ripe", 1, 1), "you can always pull your own");
check(!mayPull("growing", 1, 2) && !mayPull("thirsty", 1, 2) && !mayPull("ripe", 1, 2) && !mayPull("dormant", 1, 2), "never a neighbour's healthy plant (thirsty is not wilted)");
check(mayPull("wilted", 1, 2) && mayPull("dead", 1, 2) && mayPull("wilted", null, 2) && mayPull("dead", null, 2) && !mayPull("growing", null, 2), "anyone's wilted or dead, garden-owned included");
const carrotRow = plantTile("carrot", t0);
const estT = t0 + 7 * DAY;
check(mayPlantOver(null, null, null, t0), "an empty tile is open");
check(mayPlantOver(carrotRow, "dead", carrot, t0), "a dead plant is cleared and planted over");
check(!mayPlantOver(carrotRow, "growing", carrot, estT - 1) && mayPlantOver(carrotRow, "growing", carrot, estT), "a living plant only once established");
const inGraceRow = { ...carrotRow, growth: 3, ripeAt: estT - DAY / 2 };
check(!mayPlantOver(inGraceRow, "ripe", carrot, estT) && mayPlantOver(inGraceRow, "ripe", carrot, estT + DAY), "not inside the grace window");
check(mayPlantOver(inGraceRow, "ripe", carrot, estT, true), "a garden-owned plant has no grace window");
check(!mayPlantOver(carrotRow, "wilted", carrot, estT - 1) && mayPlantOver(carrotRow, "wilted", carrot, estT), "wilted is not dead: established first");

console.log("\nThe Sunday judgement");
check(judgeLand(6, 55.1, 1).size === 7 && judgeLand(6, 55.1, 1).results.join() === "grew", "above 55 grows");
check(judgeLand(6, 49.9, 1).size === 5 && [50, 52, 55].every((avg) => judgeLand(6, avg, 1).size === 6 && judgeLand(6, avg, 1).results.join() === "stayed"), "below 50 shrinks, 50 to 55 holds");
check([4, 5, 6, 7].every((n) => plantsPerPerson(n) === 3) && plantsPerPerson(8) === 4 && plantsPerPerson(12) === 4, "3 plants each, 4 from 8x8 (and on up until another entry)");
check(judgeLand(8, 90, 3).size === 8 && judgeLand(8, 90, 3).results.join() === "stayed,stayed,stayed", "clamped at 8");
check(judgeLand(4, 10, 2).size === 4 && judgeLand(4, 10, 2).results.join() === "stayed,stayed", "clamped at 4");
check(judgeLand(6, 60, 3).size === 8 && judgeLand(6, 60, 3).results.join() === "grew,grew,stayed", "several judgements in a row, in order");
check(judgeLand(6, 60, 0).size === 6 && judgeLand(6, 60, 0).results.length === 0, "none to make");
// 2026-12-06 is a Sunday. The sunrise is injected: 7am Eastern-ish (12:00 UTC) on the day.
const sunrise = (dayStart) => dayStart + 7 * 3600 + 1800;
const sun = (y, m, d) => easternMidnightOf(y, m, d);
function easternMidnightOf(y, m, d) {
  // Winter Eastern midnight is 05:00 UTC (Dec to Feb); good enough for the dates used here.
  return Date.UTC(y, m - 1, d, 5) / 1000;
}
const js = judgementsBetween(sun(2026, 12, 1), sun(2026, 12, 26), sunrise);
check(js.length === 3 && js[0] === sunrise(sun(2026, 12, 6)) && js[1] === sunrise(sun(2026, 12, 13)) && js[2] === sunrise(sun(2026, 12, 20)), "three Sundays in Dec 1 to Dec 26 (6, 13, 20), ascending");
check(judgementsBetween(sunrise(sun(2026, 12, 6)), sunrise(sun(2026, 12, 13)), sunrise).length === 1, "(from, to]: excludes the start, includes the end");
check(judgementsBetween(sunrise(sun(2026, 12, 6)) - 1, sunrise(sun(2026, 12, 6)), sunrise).length === 1 && judgementsBetween(sunrise(sun(2026, 12, 6)), sunrise(sun(2026, 12, 6)) + 100, sunrise).length === 0, "a judgement lands exactly at sunrise");
check(judgementsBetween(sun(2026, 12, 7), sun(2026, 12, 12), sunrise).length === 0 && judgementsBetween(5, 5, sunrise).length === 0 && judgementsBetween(10, 5, sunrise).length === 0, "no Sunday in range, or an empty range");
check(judgementsBetween(sun(2026, 12, 1), sun(2027, 1, 1), sunrise).length === 4, "Dec 1 to Jan 1 holds four (6, 13, 20, 27)");
// A late sunrise (a day later than its Eastern midnight, like a far-north chat) is still found.
check(judgementsBetween(sun(2026, 12, 6) + 86400 - 100, sun(2026, 12, 6) + 86400 + 100, (d) => d + 86400).length === 1, "a sunrise after the next midnight is still found");

console.log("\nThe shared can and the thirstiest");
const T0 = 1_000_000;
check(canState([], T0).available === 3 && canState([], T0).nextAt === null, "a new can is full");
check(canState([T0], T0).available === 2 && canState([T0], T0).nextAt === T0 + 1800, "one use: 2 left, the next back in 30 minutes");
check(canState([T0 - 10, T0 - 5, T0], T0).available === 0 && canState([T0 - 10, T0 - 5, T0], T0).nextAt === T0 - 10 + 1800, "empty, with the earliest watering coming back first");
check(canState([T0 - 10, T0 - 5, T0], T0 + 1790).available === 1 && canState([T0 - 10, T0 - 5, T0], T0 + 1790).nextAt === T0 - 5 + 1800, "the oldest use refills first");
check(canState([T0 - 10, T0 - 5, T0], T0 + 1800).available === 3 || canState([T0 - 10, T0 - 5, T0], T0 + 1805).available === 3, "all back after 30 minutes");
check(canState([T0 - 10000, T0 - 9000, T0 - 8000, T0], T0).available === 2, "old uses beyond the last three don't matter");
const mk = (id, dry, dead = false) => ({ id, plant: carrot, row: { ...plantTile("carrot", 0), dry, dead } });
const order = thirstiest([mk("a", 3), mk("b", 12), mk("c", 8), mk("d", 8), mk("dead", 20, true), mk("e", 9)], 4).map((t) => t.id).join();
check(order === "b,e,c,d", `most overdue first, ties in order, dead left out (${order})`);
check(thirstiest([mk("a", 1)], 3).length === 1 && thirstiest([mk("a", 1)], 0).length === 0, "n larger or zero");

console.log("\nGarden lines");
const rnd = (v) => () => v;
const allLines = [
  L.CARD_TITLE, ...["thriving", "healthy", "needs_love", "struggling"].map(L.landLine), ...["thriving", "healthy", "needs_love", "struggling"].map(L.moodNote),
  ...["rich", "good", "neutral", "tired", "depleted"].map(L.soilWords),
  L.statusLine({ thirsty: 4, ripe: 2, wilting: 1, can: 2 }), L.statusLine({ thirsty: 0, ripe: 0, wilting: 0, can: 3 }),
  ...[0, 0.5, 0.99].flatMap((r) => [L.activityWatered("Ann", rnd(r)), L.activityHarvested("Ann", 2, "🥕", rnd(r)), L.watered(1, rnd(r)), L.watered(3, rnd(r)), L.harvested(2, "🥕", rnd(r))]),
  L.activityPlanted("Ann", "Carrot"), L.activityChopped("Ann", "Lettuce"), L.activityPulled("Ann", "Carrot"), L.activityComposted("Ann"), L.activityWentToSeed("🥕", "Carrot"),
  L.canResting(12), L.canResting(0.2), L.nothingThirsty, L.nothingToHarvest, L.firstDibs("Ann", "3:00pm"), L.planted, L.choppedAndDropped("Carrot"), L.pulled, L.composted,
  L.tooManyPlants(3), L.occupied, L.notEstablished("Dec 9"), L.inGrace("Ann", "3:00pm"), L.noSeed, L.outOfSeason, L.offPlot, L.notAllowedToPull("Ann"), L.notRotten,
  L.weekly("grew", 7), L.weekly("shrank", 5), L.weekly("stayed", 6), L.plotsOpened, L.plotsClosed, L.trouble, L.bigCrop("Bob", "Ann", "🍉", "Watermelon"), L.wentToSeed("🥕", "Carrot"),
];
check(allLines.every((l) => typeof l === "string" && l.length > 0 && l.length <= 200), "every line is non-empty and fits in 200 characters");
check(allLines.every((l) => !/\{\w+\}/.test(l)), "no unfilled placeholder");
check(allLines.every((l) => !/\bsoil \d|\d+\s*(soil|health)/i.test(l)), "no soil or health number in any line");
check(L.statusLine({ thirsty: 4, ripe: 2, wilting: 1 }) === "💧 4 thirsty · ✨ 2 ripe · 🥀 1 wilting", "status line matches the card example");
check(L.barrelLine(2) === "🌧️ Rain barrel: 2 waterings ready" && L.barrelLine(1) === "🌧️ Rain barrel: 1 watering ready", "the rain barrel's line");
check(L.statusLine({ thirsty: 0, ripe: 1, wilting: 0, can: 0 }) === "✨ 1 ripe" && L.statusLine({ thirsty: 0, ripe: 0, wilting: 0, can: 3 }) === "🌼 All is well", "zero counts are left out; nothing to do is all well");
check(L.canResting(12) === "The rain barrel is empty. The next watering is ready in 12 minutes. 💧" && L.canResting(0.2).includes("1 minute."), "canResting rounds up");
check(L.weekly("grew", 7) === "🌳 Our garden grew to 7×7 this week! Thank you, everyone." && L.weekly("shrank", 5).startsWith("🌱 Our garden is resting at 5×5"), "weekly posts");
check(L.soilWords("rich") === "rich soil" && L.soilWords("depleted") === "worn-out soil" && L.soilWords("neutral") === "ordinary soil", "soil in words");
check(L.watered(1, rnd(0)) !== L.watered(1, rnd(0.99)) && L.activityHarvested("A", 1, "x", rnd(0)) !== L.activityHarvested("A", 1, "x", rnd(0.99)), "variants rotate with the injected random");
check(L.fillLine("{a} {zzz}", { a: "x" }) === "x {zzz}", "fillLine leaves an unknown placeholder");

// ---------------------------------------------------------------------------------------------------------------------------
console.log("\nSoil sim (6x6, four people, weekly average soil of the visible tiles; above 55 grows, below 50 shrinks, between holds)");
// A deliberately plain model of the Garden DO's settling: soil by cover (with the diversity check), growth scaled by soil, thirst,
// establishment, going to seed, and the same events. People act once a day. June, northern, so summer crops are in season.
// The sim grows every plant at Our Community Garden's pace.
const COMMUNITY = new Map(PLANTS.map((p) => [p.id, communityPace(p)]));
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function simulate({ weeks, policyFor, seedBase = 1, size = 6 }) {
  const random = rng(seedBase);
  const START = at(2026, 6, 1);
  const people = [1, 2, 3, 4];
  const tiles = [];
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) tiles.push({ r, c, row: null, soil: S.START, planter: null, garden: false });
  const neighbours = (t) => tiles.filter((o) => Math.abs(o.r - t.r) + Math.abs(o.c - t.c) === 1);
  const species = () => new Set(tiles.filter((t) => t.row && !t.row.dead).map((t) => t.row.plant)).size;
  const ownCount = (u) => tiles.filter((t) => t.row && !t.row.dead && !t.garden && t.planter === u).length;
  const weekly = [];
  const world = { tiles, people, random, size, ownCount, neighbours, now: START, START };
  const plantOn = (t, id, user) => {
    t.row = plantTile(id, world.now, t.soil);
    t.planter = user;
    t.garden = user === null;
  };
  world.plantOn = plantOn;
  world.harvest = (t, user) => {
    const plant = COMMUNITY.get(t.row.plant);
    const h = harvestTile(t.row, plant, random);
    const oneShot = h.row === null;
    t.soil = soilEvent(t.soil, oneShot ? "harvest_once" : "harvest_regrow");
    t.row = oneShot ? null : h.row;
    if (oneShot) t.planter = null;
    void user;
  };
  for (let day = 0; day < weeks * 7; day++) {
    const prev = world.now;
    world.now = START + (day + 1) * DAY;
    world.day = day;
    const diverse = species() >= S.DIVERSITY_SPECIES;
    for (const t of tiles) {
      const plant = t.row ? COMMUNITY.get(t.row.plant) : null;
      const cover = !t.row ? "bare" : t.row.dead ? "mulch" : isPerennialOrCover(plant) ? "perennial_or_cover" : "living";
      const scale = soilGrowthScale(t.soil);
      t.soil = soilAfter(t.soil, 1, cover, diverse);
      if (t.row) {
        t.row = advanceTile(t.row, plant, world.now, NORTH, scale);
        if (!t.garden && world.now >= establishedAt(t.row.plantedAt, plant)) t.garden = true; // the planter stays recorded
      }
    }
    // Going to seed.
    for (const t of tiles) {
      if (!t.row || t.row.dead) continue;
      const plant = COMMUNITY.get(t.row.plant);
      const seedAt = goesToSeedAt(t.row, t.garden);
      const view = tileView(t.row, plant, world.now, NORTH);
      if (seedAt !== null && world.now >= seedAt && view.state !== "wilted") {
        t.soil = soilEvent(t.soil, "go_to_seed");
        const empty = neighbours(t).filter((o) => !o.row);
        for (let n = 0; n < C.SEEDLINGS && empty.length; n++) plantOn(empty.splice(Math.floor(random() * empty.length), 1)[0], t.row.plant, null);
        const h = harvestTile(t.row, plant, () => 0);
        if (h.row) t.row = h.row;
        else t.row = { ...t.row, dead: true };
      }
    }
    policyFor(world);
    void prev;
    if ((day + 1) % 7 === 0) weekly.push(tiles.reduce((a, t) => a + t.soil, 0) / tiles.length);
  }
  return weekly;
}
// "Water the thirstiest": plants at half a bar or less (a watering can't waterlog them), thirstiest first, up to the day's budget.
// A watering is half a bar, so a crop at the garden's 2-day pace takes about one a day.
const waterThirsty = (w, budget) => {
  const thirsty = w.tiles
    .filter((t) => t.row && canWater(t.row, COMMUNITY.get(t.row.plant)) && !wouldWaterlog(t.row, COMMUNITY.get(t.row.plant)))
    .filter((t) => tileView(t.row, COMMUNITY.get(t.row.plant), w.now, NORTH).state !== "dormant")
    .map((t) => ({ t, row: t.row, plant: COMMUNITY.get(t.row.plant) }));
  for (const x of thirstiest(thirsty, budget)) x.t.row = waterTile(x.t.row, x.plant, w.now, NORTH);
};
const MIX = ["herbs", "carrot", "rose", "tomato", "daisy", "potato", "strawberry", "garlic", "tulip", "tree", "pepper", "sunflower", "lettuce", "corn"];
const MIX_OK = MIX.filter((id) => ["all", ...[]].includes(COMMUNITY.get(id).seasons) || COMMUNITY.get(id).seasons.includes("summer") || COMMUNITY.get(id).seasons === "all");
const mixed = (w) => {
  waterThirsty(w, 12);
  for (const u of w.people) {
    // Harvest some of what is ripe and pickable; the rest is left to go to seed.
    const ripe = w.tiles.filter((t) => t.row && mayHarvest(t.row, t.planter, t.garden, u, w.now) && tileView(t.row, COMMUNITY.get(t.row.plant), w.now, NORTH).state === "ripe");
    if (ripe.length && w.random() < 0.4) w.harvest(ripe[Math.floor(w.random() * ripe.length)], u);
    // Plant: an empty or dead tile, a mix of plants, up to your own three.
    while (w.ownCount(u) < plantsPerPerson(w.size)) {
      const open = w.tiles.filter((t) => !t.row || t.row.dead);
      if (!open.length) break;
      const t = open[Math.floor(w.random() * open.length)];
      t.row = null;
      w.plantOn(t, MIX_OK[Math.floor(w.random() * MIX_OK.length)], u);
    }
    // Chop and drop now and then over an established plant.
    if (w.random() < 0.05 && w.ownCount(u) < plantsPerPerson(w.size)) {
      const over = w.tiles.filter((t) => t.row && !t.row.dead && mayPlantOver(t.row, tileView(t.row, COMMUNITY.get(t.row.plant), w.now, NORTH).state, COMMUNITY.get(t.row.plant), w.now, t.garden));
      if (over.length) {
        const t = over[Math.floor(w.random() * over.length)];
        t.soil = soilEvent(t.soil, "chop_drop");
        t.row = null;
        w.plantOn(t, MIX_OK[Math.floor(w.random() * MIX_OK.length)], u);
      }
    }
  }
};
// Fast annuals replanted and picked the moment they ripen: the commercial way to farm it. Each person keeps their three going.
const stripMine = (w) => {
  waterThirsty(w, 12);
  for (const u of w.people) {
    for (const t of w.tiles) {
      if (t.row && t.planter === u && tileView(t.row, COMMUNITY.get(t.row.plant), w.now, NORTH).state === "ripe") {
        w.harvest(t, u);
      }
    }
    while (w.ownCount(u) < plantsPerPerson(w.size)) {
      const open = w.tiles.filter((t) => !t.row || t.row.dead);
      if (!open.length) break;
      const t = open[Math.floor(w.random() * open.length)];
      t.row = null;
      w.plantOn(t, w.random() < 0.5 ? "lettuce" : "carrot", u);
    }
  }
};
// A week of mixed care, then everyone leaves (nobody waters, plants or picks).
const careThenLeave = (leaveDay) => (w) => {
  if (w.day < leaveDay) mixed(w);
};
const fmt = (a) => a.map((v) => v.toFixed(1).padStart(5)).join(" ");
const range = (a, b) => a.every((v) => v >= b[0] && v <= b[1]);
const SEEDS = [1, 2, 3, 4, 5];
const run = (label, args) => {
  const runs = SEEDS.map((s) => simulate({ ...args, seedBase: s }));
  const mean = runs[0].map((_, i) => runs.reduce((a, r) => a + r[i], 0) / runs.length);
  console.log(`  ${label.padEnd(30)} ${fmt(mean)}   (range of final week ${Math.min(...runs.map((r) => r.at(-1))).toFixed(1)} to ${Math.max(...runs.map((r) => r.at(-1))).toFixed(1)})`);
  return { mean, runs };
};
console.log(`  ${"weekly average, weeks 1..8".padEnd(30)} ${[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `w${n}`.padStart(5)).join(" ")}`);
const mixedRun = run("mixed, caring play", { weeks: 8, policyFor: mixed });
const stripRun = run("strip mining fast annuals", { weeks: 8, policyFor: stripMine });
const leaveRun = run("mixed 1 week, then left alone", { weeks: 8, policyFor: careThenLeave(7) });
const noneRun = run("nobody ever plays", { weeks: 8, policyFor: () => {} });
check(mixedRun.mean.every((v) => v > 50) && mixedRun.runs.every((r) => r.slice(1).every((v) => v > 50)), "mixed care: every week above 50 (mean of five seeds, and every seed after week 1)");
check(mixedRun.mean.at(-1) > 55 && mixedRun.mean.at(-1) < 90, `mixed care ends well above 50 but below the ceiling (${mixedRun.mean.at(-1).toFixed(1)})`);
check(stripRun.runs.every((r) => r.slice(1).every((v) => v < 50)) && stripRun.mean.every((v) => v < 50), "strip mining: every week below 50");
check(stripRun.mean.at(-1) < mixedRun.mean.at(-1) - 10, "stripping ends well under caring play");
check(leaveRun.mean.every((v) => v > S.NEUTRAL) && leaveRun.mean.at(-1) < mixedRun.mean.at(-1) - 5, `left alone after planting: the earth heals itself, every week above 50, but well under caring play (${leaveRun.mean.at(-1).toFixed(1)})`);
check(leaveRun.mean.every((v) => v < C.GROW_ABOVE) && mixedRun.mean.at(-1) > C.GROW_ABOVE, `so a left-alone garden holds its size and only real care grows it (${leaveRun.mean.at(-1).toFixed(1)} vs ${mixedRun.mean.at(-1).toFixed(1)})`);
check(noneRun.mean.every((v) => near(v, S.NEUTRAL)), `a garden nobody ever plants holds at exactly 50, so it stays its size (${noneRun.mean.at(-1).toFixed(1)})`);
void range;

if (failures.length) {
  console.log(`\n${failures.length} FAILED`);
  process.exit(1);
}
console.log("\nAll good");
