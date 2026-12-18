// The garden, end to end through w.call against the real Store, Garden, Pet and Museum DOs: buying seeds (price, sale,
// CANT_AFFORD), seasons (summer seeds refused in October, the holiday tree only in December), growing and harvesting,
// neglect (a plant left 14 days dies, reported once), selling produce (fresh, then ripe at a lower price, with its ledger
// row), feeding a pet (a carrot, and a WONT_EAT onion), donating to the museum (then HAVE_ONE), the plot upgrade, sharing,
// PLOTS_CLOSED while the community garden is small (or the personal-plots switch is off), and GARDEN_OFF with the switch off.
// Personal plots open only at the community garden's biggest size, so the flow starts the garden at 8x8 and keeps its soil up
// across the long time jumps (a Sunday judgement would otherwise shrink it and close the plots).
export const name = "garden";

export async function run(w) {
  const { ANN, BOB, CHAT, call, check, log, giveBeans, balance, setRand, nowS, g, s, p, q, pet, store, env, flushPosts, gardenSize, gardenSoil, gardenSync } = w;
  const DAY = 86400000;
  const api = (u, method, path, body) => call(u, method, path, body, "store");
  const get = (u) => api(u, "GET", "/app/api/garden");
  const post = (u, route, body) => api(u, "POST", `/app/api/garden/${route}`, body);
  const shopRow = (garden, plant) => garden.shop.find((r) => r.plant === plant);
  const tileAt = (garden, idx) => garden.personal.tiles.find((t) => t.idx === idx);
  const start = w.now;
  giveBeans(ANN, 1000);
  await gardenSize(8);
  gardenSoil(100);
  // Moves the clock, in steps of at most 20 days with the community soil topped up between them, so the garden stays at 8x8.
  const setNow = async (ms) => {
    gardenSoil(100);
    while (ms - w.now > 20 * DAY) {
      w.setNow(w.now + 20 * DAY);
      await gardenSync();
      gardenSoil(100);
    }
    w.setNow(ms);
  };

  log("== 0. at 8x8 everyone may have 4 plants of their own ==");
  const big = await get(ANN);
  check(big.json.community.size === 8 && big.json.community.maxPlants === 4, `4 plants each at 8x8: ${big.json.community.maxPlants}`);

  log("== 1. the page sees a garden, and its shop prices ==");
  const st = await api(ANN, "GET", "/app/api/state");
  check(st.status === 200 && st.json.garden && typeof st.json.garden === "object", `the state carries garden: ${JSON.stringify(st.json.garden)}`);
  const first = await get(ANN);
  check(first.status === 200 && first.json.personal.size === 3 && first.json.personal.tier === 0 && first.json.personal.tiles.length === 0, "a 3x3 plot, nothing planted");
  check(first.json.season === "fall", `October in RDU is fall: ${first.json.season}`);
  check(first.json.shop.length > 20 && first.json.shop[0].plant === "lettuce", "the shop lists every plant in catalog order");
  check(shopRow(first.json, "carrot").price === 3 && shopRow(first.json, "carrot").inSeason, "a carrot seed is 🫘3 and in season");
  check(first.json.personal.nextPlot.size === 4 && first.json.personal.nextPlot.price === 150, `the next plot is 4x4 for 150: ${JSON.stringify(first.json.personal.nextPlot)}`);
  check(first.json.balance === 1000 && first.json.onSale === false, "balance 1000, no sale today");

  log("== 2. buying seeds, and CANT_AFFORD ==");
  const bought = await post(ANN, "buy", { plant: "carrot", count: 2 });
  check(bought.status === 200 && bought.json.garden.balance === 994, `two carrot seeds cost 6: ${bought.json.garden?.balance}`);
  check(bought.json.garden.seeds.some((x) => x.plant === "carrot" && x.count === 2), "two carrot seeds held");
  check(shopRow(bought.json.garden, "carrot").held === 2, "the shop row shows held 2");
  giveBeans(BOB, 1);
  const poor = await post(BOB, "buy", { plant: "rose", count: 1 });
  check(poor.status === 409 && poor.json.error === "CANT_AFFORD" && (await balance(BOB)) === 1, `Bob can't afford a rose: ${JSON.stringify(poor.json)}`);
  const bad = await post(ANN, "buy", { plant: "carrot", count: 9 });
  check(bad.status === 400 && bad.json.error === "BAD_REQUEST", "a count of 9 is a bad request");
  const many = await post(ANN, "buy", { plant: "lettuce", count: 5 });
  check(many.status === 200, "five lettuce seeds");
  for (let i = 0; i < 3; i++) await post(ANN, "buy", { plant: "lettuce", count: 5 });
  const before = await balance(ANN);
  const tooMany = await post(ANN, "buy", { plant: "lettuce", count: 5 });
  check(tooMany.status === 409 && tooMany.json.error === "TOO_MANY" && (await balance(ANN)) === before, "past 20 held seeds is refused and refunded");

  log("== 3. out of season: summer seeds in October, the holiday tree until December ==");
  const tomato = await post(ANN, "buy", { plant: "tomato", count: 1 });
  check(tomato.status === 409 && tomato.json.error === "OUT_OF_SEASON" && (await balance(ANN)) === before, `tomato seeds refused and refunded: ${JSON.stringify(tomato.json)}`);
  const tree = await post(ANN, "buy", { plant: "holiday_tree", count: 1 });
  check(tree.status === 409 && tree.json.error === "OUT_OF_SEASON" && (await balance(ANN)) === before, "holiday tree seeds refused in October");
  const row = shopRow((await get(ANN)).json, "holiday_tree");
  check(row.inSeason === false && row.holiday === "Dec 1–31", `the shop says out of season, ${row.holiday}`);
  check(q(s.db, `SELECT 1 FROM ledger WHERE reason = 'refund' AND source = 'seed'`).length >= 3, "each refusal wrote a refund row");

  log("== 4. planting, growing, harvesting ==");
  const occupied0 = await post(ANN, "plant", { idx: 0, plant: "carrot" });
  check(occupied0.status === 200 && tileAt(occupied0.json.garden, 0)?.plant === "carrot", "carrot planted on tile 0");
  const again = await post(ANN, "plant", { idx: 0, plant: "carrot" });
  check(again.status === 409 && again.json.error === "OCCUPIED", "the same tile again is OCCUPIED");
  await post(ANN, "plant", { idx: 1, plant: "carrot" });
  const noSeed = await post(ANN, "plant", { idx: 2, plant: "rose" });
  check(noSeed.status === 409 && noSeed.json.error === "NO_SEED", "no rose seed");
  const off = await post(ANN, "plant", { idx: 9, plant: "lettuce" });
  check(off.status === 409 && off.json.error === "OFF_PLOT", "tile 9 is off a 3x3 plot");
  const unripe = await post(ANN, "harvest", { idx: 0 });
  check(unripe.status === 409 && unripe.json.error === "NOT_RIPE", "a seedling isn't ripe");
  const empty = await post(ANN, "harvest", { idx: 5 });
  check(empty.status === 409 && empty.json.error === "EMPTY", "nothing on tile 5");
  // A day in, the bar is still near full, so a watering (half a bar) overflows it: waterlogged, the carrots stop growing until it
  // drains back (2.5 days at a 7-day thirst), then grow the last two days. Ripe at day 5.5 instead of 3.
  await setNow(start + 1 * DAY);
  const watered = await post(ANN, "water", { idxs: [0, 1, 5] });
  check(watered.status === 200 && /Watered 2/.test(watered.json.text), `only the two planted tiles count: ${watered.json.text}`);
  check(tileAt(watered.json.garden, 0)?.moisture > 1.3 && tileAt(watered.json.garden, 0)?.waterlogged === true, `watering a near-full bar overflows it: ${tileAt(watered.json.garden, 0)?.moisture}`);
  const soaked = await post(ANN, "water", { idxs: [0, 1] });
  check(soaked.status === 200 && /Nothing there could take more water/.test(soaked.json.text), `a waterlogged bar takes no more: ${soaked.json.text}`);
  await setNow(start + 3 * DAY + 1000);
  check(tileAt((await get(ANN)).json, 0)?.state === "growing", "waterlogged, it isn't ripe at three days");
  const pickedAt = start + 5.6 * DAY;
  await setNow(pickedAt);
  const ripe = await get(ANN);
  check(tileAt(ripe.json, 0)?.state === "ripe", `the carrot is ripe once it drained and grew: ${tileAt(ripe.json, 0)?.state}`);
  setRand(() => 0.99);
  const harvested = await post(ANN, "harvest", { idx: 0 });
  check(harvested.status === 200 && harvested.json.garden.pantry.length === 2, `two carrots picked: ${harvested.json.text}`);
  check(tileAt(harvested.json.garden, 0) === undefined, "the tile clears after a one-harvest plant");
  check(harvested.json.trophies.some((t) => /Green Thumb/.test(t.name)), `Green Thumb: ${JSON.stringify(harvested.json.trophies)}`);
  await post(ANN, "harvest", { idx: 1 });
  const pantry = (await get(ANN)).json.pantry;
  check(pantry.length === 4 && pantry.every((x) => x.plant === "carrot" && x.band === "fresh" && x.price === 4 && x.food === 10), `four fresh carrots worth 4 each: ${JSON.stringify(pantry[0])}`);
  const [c1, c2, c3, c4] = pantry.map((x) => x.id);

  log("== 5. selling: fresh now, ripe later at a lower price, and the ledger row ==");
  const b0 = await balance(ANN);
  const sold = await post(ANN, "sell", { produceId: c1 });
  check(sold.status === 200 && sold.json.garden.balance === b0 + 4, `a fresh carrot sells for 4: ${sold.json.text}`);
  const row1 = q(s.db, `SELECT delta, source, item_id FROM ledger WHERE reason = 'sale' AND source = 'produce' AND item_id = ?`, c1)[0];
  check(row1?.delta === 4, `the ledger has the produce sale row: ${JSON.stringify(row1)}`);
  const again2 = await post(ANN, "sell", { produceId: c1 });
  check(again2.status === 409 && again2.json.error === "GONE", "selling it twice is GONE");
  const theirs = await post(BOB, "sell", { produceId: c2 });
  check(theirs.status === 403 && theirs.json.error === "NOT_YOURS", "Bob can't sell Ann's carrot");
  const retry = await store.sellProduce({ userId: ANN.id, firstName: "Ann", produceId: c1, plant: "carrot", pickedAt: nowS() });
  check(retry.amount === 4 && (await balance(ANN)) === b0 + 4, "a retried sale pays nothing more");

  log("== 6. donating: the Harvest Basket case fills once, then HAVE_ONE ==");
  const don = await api(ANN, "POST", "/app/api/donate", { produceId: c2 });
  check(don.status === 200 && /Carrot/.test(don.json.label), `donated a carrot: ${JSON.stringify(don.json)}`);
  const have = await api(ANN, "POST", "/app/api/donate", { produceId: c3 });
  check(have.status === 409 && have.json.error === "HAVE_ONE", `a second carrot is HAVE_ONE: ${JSON.stringify(have.json)}`);
  check(q(g.db, `SELECT status FROM produce WHERE id = ?`, c3)[0].status === "held", "the refused carrot is back in the pantry");
  check(q(g.db, `SELECT status FROM produce WHERE id = ?`, c2)[0].status === "donated", "the donated one is marked donated");

  log("== 7. feeding: a carrot, and a WONT_EAT onion ==");
  const adopted = await pet.adopt({ name: "Rex", species: "dog", emoji: "🐕", rarity: "common", adoptedById: ANN.id, adoptedByName: "Ann", threadId: null });
  const rex = adopted.pet;
  p.db.prepare(`UPDATE pets SET food = 40, mood = 100, updated_at = ? WHERE id = ?`).run(nowS(), rex.id);
  const fed = await api(ANN, "POST", "/app/api/feed", { produceId: c3, petId: rex.id });
  check(fed.status === 200 && /Rex/.test(fed.json.text), `fed a carrot to Rex: ${JSON.stringify(fed.json.text)}`);
  check(q(g.db, `SELECT status FROM produce WHERE id = ?`, c3)[0].status === "eaten", "the carrot is eaten");
  const onion = Number(g.db.prepare(`INSERT INTO produce (user_id, plant, picked_at) VALUES (?, 'onion', ?)`).run(ANN.id, nowS()).lastInsertRowid);
  p.db.prepare(`UPDATE pets SET food = 40, updated_at = ? WHERE id = ?`).run(nowS(), rex.id);
  const wont = await api(ANN, "POST", "/app/api/feed", { produceId: onion, petId: rex.id });
  check(wont.status === 409 && wont.json.error === "WONT_EAT" && /Rex sniffs it and walks away/.test(wont.json.message), `onion: ${JSON.stringify(wont.json)}`);
  check(q(g.db, `SELECT status FROM produce WHERE id = ?`, onion)[0].status === "held", "the onion is back in the pantry");

  log("== 8. a lettuce left alone for 14 days dies, reported once ==");
  await post(ANN, "plant", { idx: 2, plant: "lettuce" });
  await setNow(pickedAt + 10 * DAY);
  const ripeSale = await get(ANN);
  const carrotNow = ripeSale.json.pantry.find((x) => x.id === c4);
  check(carrotNow?.band === "ripe" && carrotNow.price === 2, `the last carrot is ripe now, worth 2: ${JSON.stringify(carrotNow)}`);
  const b1 = await balance(ANN);
  const sold2 = await post(ANN, "sell", { produceId: c4 });
  check(sold2.status === 200 && sold2.json.garden.balance === b1 + 2, "the ripe carrot sells for less (2)");
  await setNow(pickedAt + 14 * DAY + 1000);
  const dead = await get(ANN);
  check(tileAt(dead.json, 2)?.state === "dead", `the lettuce is dead: ${tileAt(dead.json, 2)?.state}`);
  check((dead.json.trophies ?? []).some((t) => /Brown Thumb/.test(t.name)), `Brown Thumb on the first read: ${JSON.stringify(dead.json.trophies)}`);
  const deadAgain = await get(ANN);
  check(tileAt(deadAgain.json, 2)?.state === "dead" && !deadAgain.json.trophies, "still dead, and not reported a second time");
  const clr = await post(ANN, "clear", { idx: 2 });
  check(clr.status === 200 && tileAt(clr.json.garden, 2) === undefined, "the dead plant is cleared");
  const clrEmpty = await post(ANN, "clear", { idx: 2 });
  check(clrEmpty.status === 409 && clrEmpty.json.error === "EMPTY", "clearing an empty tile is EMPTY");

  log("== 9. the plot upgrade ==");
  // A daisy on the bottom-right of the 3x3 (row 2, col 2), so the upgrade has a tile below the first row to move.
  g.db.prepare(`INSERT OR IGNORE INTO tiles (user_id, idx, plant, planted_at, growth, dry, harvests, dead, updated_at) VALUES (?, 8, 'daisy', ?, 0, 0, 0, 0, ?)`).run(ANN.id, nowS(), nowS());
  const tilesBefore = q(g.db, `SELECT idx, plant FROM tiles WHERE user_id = ? ORDER BY idx`, ANN.id);
  const up = await post(ANN, "buy", { plot: true });
  const tilesAfter = q(g.db, `SELECT idx, plant FROM tiles WHERE user_id = ? ORDER BY idx`, ANN.id);
  const expected = tilesBefore.map((t) => ({ idx: Math.floor(t.idx / 3) * 4 + (t.idx % 3), plant: t.plant })).sort((x, y) => x.idx - y.idx);
  check(tilesBefore.some((t) => t.idx === 8) && JSON.stringify(tilesAfter) === JSON.stringify(expected), `every tile keeps its row and column (idx 8 on the 3x3 is idx 10 on the 4x4): ${JSON.stringify(tilesBefore)} -> ${JSON.stringify(tilesAfter)}`);
  check(up.status === 200 && up.json.garden.personal.size === 4 && up.json.garden.personal.nextPlot.size === 5 && up.json.garden.personal.nextPlot.price === 600, `a 4x4 plot: ${JSON.stringify(up.json.garden?.personal?.nextPlot)}`);
  check(q(s.db, `SELECT delta FROM ledger WHERE reason = 'buy' AND source = 'plot'`)[0]?.delta === -150, "the plot cost 150");
  const poorPlot = await post(BOB, "buy", { plot: true });
  check(poorPlot.status === 409 && poorPlot.json.error === "CANT_AFFORD", "Bob can't afford a plot");

  log("== 10. sharing ==");
  await post(ANN, "plant", { idx: 5, plant: "lettuce" });
  flushPosts();
  const share = await post(ANN, "share", {});
  check(share.status === 200, `shared: ${JSON.stringify(share.json)}`);
  const posted = flushPosts().filter((x) => x.op === "send").map((x) => x.text);
  const lines = (posted.find((t) => t.startsWith("🌻 Ann's garden")) ?? "").split("\n");
  check(lines[0] === "🌻 Ann's garden" && lines.length === 5, `the post is a header and four rows: ${JSON.stringify(lines)}`);
  check(lines[2]?.includes("🌱") && lines[1]?.startsWith("🟫"), `row 1 has the sprout, soil elsewhere: ${lines[2]}`);
  const soon = await post(ANN, "share", {});
  check(soon.status === 409 && soon.json.error === "TOO_SOON", "a second share the same day is TOO_SOON");

  log("== 11. December: the holiday tree ==");
  await setNow(Date.UTC(2026, 11, 5, 17, 0, 0));
  const dec = await post(ANN, "buy", { plant: "holiday_tree", count: 1 });
  check(dec.status === 200 && dec.json.garden.season === "winter", `holiday tree seeds allowed in December: ${dec.json.error ?? "ok"}`);
  const planted = await post(ANN, "plant", { idx: 6, plant: "holiday_tree" });
  check(planted.status === 200 && planted.json.trophies.some((t) => /Deck the Halls/.test(t.name)), `Deck the Halls: ${JSON.stringify(planted.json.trophies)}`);

  log("== 12. a sale day takes 25% off seeds and plots ==");
  env.TIDE_SECRET = "garden-flow-secret";
  for (let i = 0; i < 90 && !(await store.card(CHAT)).sale; i++) {
    w.dayKick();
    await gardenSync();
    gardenSoil(100);
  }
  check((await store.card(CHAT)).sale === true, "found a sale day");
  const sale = (await get(ANN)).json;
  check(sale.onSale === true && shopRow(sale, "rose").price === 9 && sale.personal.nextPlot.price === 450, `rose 9, the 5x5 plot 450: ${shopRow(sale, "rose").price}, ${sale.personal.nextPlot.price}`);
  const b2 = await balance(ANN);
  const roseBuy = await post(ANN, "buy", { plant: "rose", count: 1 });
  check(roseBuy.status === 200 && roseBuy.json.garden.balance === b2 - 9, `a rose seed charged 9: ${roseBuy.json.garden?.balance}`);
  check(roseBuy.json.garden.personal.nextPlot.price === 450, "and the sale shows on the plot price");

  log("== 13. PLOTS_CLOSED: the garden is smaller, or the switch is off ==");
  const openGet = await get(ANN);
  check(openGet.json.plotsOpen === true && openGet.json.personal !== null && openGet.json.community.size === 8, "at 8x8 the personal plot is there");
  g.db.prepare(`UPDATE community SET size = 7`).run();
  const smallGet = await get(ANN);
  check(smallGet.status === 200 && smallGet.json.personal === null && smallGet.json.plotsOpen === false && smallGet.json.community.size === 7, "at 7x7 personal is null and plotsOpen false");
  for (const [route, body] of [["plant", { idx: 0, plant: "lettuce" }], ["water", { idxs: [0] }], ["harvest", { idx: 0 }], ["clear", { idx: 0 }], ["share", {}], ["buy", { plot: true }]]) {
    const r = await post(ANN, route, body);
    check(r.status === 409 && r.json.error === "PLOTS_CLOSED", `${route} while closed: ${r.status} ${r.json.error}`);
  }
  const seedsClosed = await post(ANN, "buy", { plant: "carrot", count: 1 });
  check(seedsClosed.status === 200 && seedsClosed.json.garden.personal === null, "seeds still sell while the plots rest");
  g.db.prepare(`UPDATE community SET size = 8`).run();
  check((await get(ANN)).json.personal !== null, "back at 8x8 the plot is back");
  const flags = await env.CHAT_PAUSE.get().getFeatureOverrides();
  flags.push({ key: "garden_plots", enabled: false, changedAtEpochSec: 0 });
  const switched = await get(ANN);
  check(switched.status === 200 && switched.json.personal === null, "with garden_plots off personal is null");
  const switchedPlant = await post(ANN, "plant", { idx: 0, plant: "lettuce" });
  check(switchedPlant.status === 409 && switchedPlant.json.error === "PLOTS_CLOSED", "and a personal plant is PLOTS_CLOSED");
  flags.pop();

  log("== 14. GARDEN_OFF ==");
  const overrides = await env.CHAT_PAUSE.get().getFeatureOverrides();
  overrides.push({ key: "garden", enabled: false, changedAtEpochSec: 0 });
  const offGet = await get(ANN);
  check(offGet.status === 409 && offGet.json.error === "GARDEN_OFF" && offGet.json.message === "The garden is closed in this chat.", `GET: ${JSON.stringify(offGet.json)}`);
  for (const [route, body] of [["buy", { plant: "carrot", count: 1 }], ["plant", { idx: 0, plant: "carrot" }], ["water", { idxs: [0] }], ["harvest", { idx: 0 }], ["clear", { idx: 0 }], ["sell", { produceId: 1 }], ["share", {}]]) {
    const r = await post(ANN, route, body);
    check(r.status === 409 && r.json.error === "GARDEN_OFF", `${route}: ${r.status} ${r.json.error}`);
  }
  const offDonate = await api(ANN, "POST", "/app/api/donate", { produceId: 1 });
  check(offDonate.status === 409 && offDonate.json.error === "GARDEN_OFF", "donating produce is GARDEN_OFF");
  const offState = await api(ANN, "GET", "/app/api/state");
  check(offState.json.garden === null, "the state's garden is null");
}
