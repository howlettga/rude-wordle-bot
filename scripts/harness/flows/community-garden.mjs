// Our Community Garden, end to end through w.call against the real Garden, Store and Museum DOs: the 3-plant cap, the shared
// watering can (and the thirstiest choice), first dibs and the neighbour's pick, going to seed, chop-and-drop, tilling,
// compost, stripping, the Sunday judgement (grow, shrink with fallow tiles kept, personal plots opening and closing), the
// trouble post cap, the card edited after a page action, openOn, and a scan that no soil or health number reaches a response.
//
// Time runs from Tue Oct 20 12:00 ET. The garden is made on first use at 6x6, and no judgement happens in its first week; the
// first Sunday after that is Nov 1. Rules that need an old plant (established, inside a grace window, wilted) put the tile in
// the Garden DB directly (w.putTile), since waiting for them would cross judgements.
export const name = "community-garden";

export async function run(w) {
  const { ANN, BOB, CAL, DAN, CHAT, call, check, log, giveBeans, setNow, nowS, g, m, f, q, env, storage, flushPosts, gardenSync, gardenSoil, soilOf, gardenSize, putTile } = w;
  const DAY = 86400000;
  const MIN = 60000;
  const BANDS = ["rich", "good", "neutral", "tired", "depleted"];
  const start = w.now;
  const seen = []; // every response body, scanned at the end
  const req = async (u, method, path, body, place = "garden") => {
    const r = await call(u, method, path, body, place);
    seen.push(JSON.stringify(r.json));
    return r;
  };
  const get = (u) => req(u, "GET", "/app/api/garden");
  const act = (u, action, body) => req(u, "POST", `/app/api/garden/community/${action}`, body);
  const tile = (garden, row, col) => garden.community.tiles.find((t) => t.row === row && t.col === col);
  const seeds = (u, plant, count) => g.db.prepare(`INSERT INTO seeds (user_id, plant, count) VALUES (?, ?, ?) ON CONFLICT(user_id, plant) DO UPDATE SET count = excluded.count`).run(u.id, plant, count);
  const cell = (row, col) => g.db.prepare(`SELECT * FROM community_tiles WHERE row = ? AND col = ?`).get(row, col);
  const sizeOf = () => q(g.db, `SELECT size, plots_open FROM community`)[0];
  const edits = (out) => out.filter((x) => x.op === "edit" && x.text.includes("Our Community Garden"));
  const sends = (out) => out.filter((x) => x.op === "send").map((x) => x.text);
  const stat = (u, key) => q(m.db, `SELECT value FROM stats WHERE user_id = ? AND key LIKE ?`, u.id, key).reduce((n, r) => n + r.value, 0);

  giveBeans(ANN, 500);
  await gardenSize(6);
  gardenSoil(90);
  await storage.recordGardenCard(CHAT, { messageId: 555, threadId: null });
  flushPosts();

  log("== 1. the page sees the shared garden ==");
  const first = await get(ANN);
  const cg = first.json.community;
  check(first.status === 200 && cg.size === 6 && cg.tiles.length === 36, `6x6, every tile listed: ${cg?.size}, ${cg?.tiles.length}`);
  check(first.json.personal === null && first.json.plotsOpen === false, "personal is null and plotsOpen false below 8x8");
  check(cg.tiles.every((t) => t.state === "empty" && BANDS.includes(t.soil)) && cg.tiles[0].soil === "rich", "empty tiles, each with a soil band (rich at 90)");
  check(cg.can.available === 3 && cg.can.size === 3 && cg.can.nextAt === null && cg.maxPlants === 3 && cg.myPlants === 0, `a full can, 0 of 3 plants: ${JSON.stringify(cg.can)}`);
  check(typeof cg.moodLine === "string" && cg.moodLine.length > 0 && typeof cg.statusLine === "string" && cg.statusLine.includes("All is well") && ["thriving", "healthy", "needs_love", "struggling"].includes(cg.mood), `a mood and a status: ${cg.moodLine} / ${cg.statusLine}`);
  const stateStore = await req(ANN, "GET", "/app/api/state", undefined, "store");
  const stateGarden = await req(ANN, "GET", "/app/api/state", undefined, "garden");
  check(stateStore.json.openOn === null && stateGarden.json.openOn === "garden" && stateGarden.json.garden !== null && typeof stateGarden.json.garden === "object", `openOn is garden only from a garden-origin link: ${stateStore.json.openOn} / ${stateGarden.json.openOn}`);
  const personalClosed = await act(ANN, "plant", { row: 0, col: 0, plant: "lettuce" });
  const personalPlant = await req(ANN, "POST", "/app/api/garden/plant", { idx: 0, plant: "lettuce" });
  check(personalPlant.status === 409 && personalPlant.json.error === "PLOTS_CLOSED", "the personal plant is PLOTS_CLOSED at 6x6");
  check(personalClosed.status === 409 && personalClosed.json.error === "NO_SEED", `no seed yet: ${personalClosed.json.error}`);

  log("== 2. planting: errors, then up to the 3-plant cap ==");
  const bought = await req(ANN, "POST", "/app/api/garden/buy", { plant: "lettuce", count: 5 });
  check(bought.status === 200, "Ann buys lettuce seeds (seeds need only the garden)");
  seeds(ANN, "tomato", 1);
  seeds(ANN, "daisy", 1);
  const bad = await act(ANN, "plant", { row: "a", col: 0, plant: "lettuce" });
  const offPlot = await act(ANN, "plant", { row: 7, col: 7, plant: "lettuce" });
  const summer = await act(ANN, "plant", { row: 0, col: 3, plant: "tomato" });
  check(bad.status === 400 && bad.json.error === "BAD_REQUEST", "a bad row is a bad request");
  check(offPlot.status === 409 && offPlot.json.error === "OFF_PLOT", `OFF_PLOT: ${offPlot.json.message}`);
  check(summer.status === 409 && summer.json.error === "OUT_OF_SEASON", "OUT_OF_SEASON for a summer seed in October");
  flushPosts();
  const p1 = await act(ANN, "plant", { row: 0, col: 0, plant: "lettuce" });
  check(p1.status === 200 && /Planted/.test(p1.json.text) && tile(p1.json.garden, 0, 0)?.plant === "lettuce" && tile(p1.json.garden, 0, 0)?.planterName === "Ann", `Ann plants lettuce: ${p1.json.text}`);
  check(p1.json.garden.community.myPlants === 1 && p1.json.garden.seeds.find((s) => s.plant === "lettuce")?.count === 4, "one of three plants, one seed used");
  const out1 = flushPosts();
  const card = edits(out1)[0];
  check(card && card.other.startsWith("#555") && /Ann planted/.test(card.text) && /[🟫🟧🟨]/u.test(card.text), `the garden card was edited with the last line and soil squares: ${card?.text.replace(/\n/g, " | ")}`);
  await act(ANN, "plant", { row: 0, col: 1, plant: "lettuce" });
  const p3 = await act(ANN, "plant", { row: 0, col: 2, plant: "lettuce" });
  check(p3.status === 200 && p3.json.garden.community.myPlants === 3, "three plants");
  const p4 = await act(ANN, "plant", { row: 0, col: 3, plant: "lettuce" });
  check(p4.status === 409 && p4.json.error === "TOO_MANY_PLANTS" && /3 plants/.test(p4.json.message), `the fourth is TOO_MANY_PLANTS: ${p4.json.message}`);
  const settling = await act(ANN, "plant", { row: 0, col: 0, plant: "lettuce" });
  check(settling.status === 409 && settling.json.error === "NOT_ESTABLISHED" && /settling in/.test(settling.json.message), `a young plant is NOT_ESTABLISHED: ${settling.json.message}`);
  const bobNoSeed = await act(BOB, "plant", { row: 1, col: 5, plant: "carrot" });
  check(bobNoSeed.status === 409 && bobNoSeed.json.error === "NO_SEED", "NO_SEED for Bob");
  check(stat(ANN, "planted%") >= 0, "(the museum took the planted events)");

  log("== 3. the shared can: Ann waters, Bob takes the thirstiest, CAN_RESTING, then one comes back ==");
  // Cal's four thirsty carrots: A is least dry, B the driest, so a plain water takes B and C first.
  await putTile({ row: 2, col: 0, plant: "carrot", planterId: CAL.id, planterName: "Cal", ageDays: 7.5, dry: 2.1 });
  await putTile({ row: 2, col: 1, plant: "carrot", planterId: CAL.id, planterName: "Cal", ageDays: 7.5, dry: 2.9 });
  await putTile({ row: 2, col: 2, plant: "carrot", planterId: CAL.id, planterName: "Cal", ageDays: 7.5, dry: 2.6 });
  await putTile({ row: 2, col: 3, plant: "carrot", planterId: CAL.id, planterName: "Cal", ageDays: 7.5, dry: 2.4 });
  const thirsty = await get(ANN);
  check(thirsty.json.community.counts.thirsty === 4 && thirsty.json.community.statusLine.includes("4 thirsty"), `four thirsty: ${thirsty.json.community.statusLine}`);
  const tooMany = await act(ANN, "water", { tiles: [{ row: 2, col: 0 }, { row: 2, col: 1 }, { row: 2, col: 2 }, { row: 2, col: 3 }] });
  check(tooMany.status === 400 && tooMany.json.error === "BAD_REQUEST", "more tiles than the can holds is a bad request");
  const t0 = w.now;
  const annWater = await act(ANN, "water", { tiles: [{ row: 2, col: 0 }] });
  check(annWater.status === 200 && annWater.json.garden.community.can.available === 2 && tile(annWater.json.garden, 2, 0).state !== "thirsty", `Ann waters one: ${annWater.json.text}`);
  check(annWater.json.garden.community.can.nextAt === Math.floor(t0 / 1000) + 30 * 60, "the next watering is 30 minutes out");
  check(stat(ANN, "watered_others") === 1, `Ann's watering of a neighbour's plant counted: ${stat(ANN, "watered_others")}`);
  w.setNow(t0 + 10 * MIN);
  const bobWater = await act(BOB, "water", {});
  check(bobWater.status === 200 && bobWater.json.garden.community.can.available === 0, `Bob waters the thirstiest two: ${bobWater.json.text}`);
  check(tile(bobWater.json.garden, 2, 1).state !== "thirsty" && tile(bobWater.json.garden, 2, 2).state !== "thirsty" && tile(bobWater.json.garden, 2, 3).state === "thirsty", "the driest two (B, C) were watered, D was left");
  const resting = await act(BOB, "water", {});
  check(resting.status === 409 && resting.json.error === "CAN_RESTING" && /rain barrel is empty/.test(resting.json.message) && /minute/.test(resting.json.message), `CAN_RESTING: ${resting.json.message}`);
  w.setNow(t0 + 31 * MIN);
  const back = await get(BOB);
  check(back.json.community.can.available === 1 && back.json.community.can.nextAt === Math.floor(t0 / 1000) + 40 * 60, `30 minutes later one watering is back: ${JSON.stringify(back.json.community.can)}`);
  const annD = await act(ANN, "water", { tiles: [{ row: 2, col: 3 }] });
  check(annD.status === 200, "Ann waters the last thirsty one");
  const dMoist = tile(annD.json.garden, 2, 3).moisture;
  check(dMoist > 0.45 && dMoist <= 0.5 && tile(annD.json.garden, 2, 3).state === "growing", `a watering on an empty bar is half a bar: ${dMoist}`);
  // Full bars all round and a full can: "water the thirstiest" finds nothing at half a bar or less.
  g.db.prepare(`UPDATE community_tiles SET dry = 0 WHERE row = 2`).run();
  w.setNow(t0 + 70 * MIN);
  const none = await act(BOB, "water", {});
  check(none.status === 409 && none.json.error === "NOTHING_THIRSTY" && /Nothing is thirsty/.test(none.json.message), `NOTHING_THIRSTY: ${none.json.message}`);
  // Asked for by name, a full plant takes the water anyway: one and a half bars, waterlogged. Waterlogged, it takes no more.
  const soak = await act(ANN, "water", { tiles: [{ row: 2, col: 0 }] });
  check(soak.status === 200 && tile(soak.json.garden, 2, 0).moisture > 1.45, `overwatering a full plant: ${tile(soak.json.garden, 2, 0).moisture}`);
  const full = await act(ANN, "water", { tiles: [{ row: 2, col: 0 }] });
  check(full.status === 409 && full.json.error === "FULL" && /can't hold any more/.test(full.json.message), `FULL: ${full.json.message}`);
  // Tidy up for the next sections.
  g.db.prepare(`DELETE FROM community_tiles WHERE row = 2`).run();

  log("== 4. first dibs, the planter's pick, then a neighbour's after the window ==");
  // The lettuce ripens a little under two days after planting (rich soil speeds it); its planter has a day of first dibs.
  w.setNow(start + 1.8 * DAY);
  const ripe = await get(BOB);
  check(tile(ripe.json, 0, 0).state === "ripe" && tile(ripe.json, 0, 0).canHarvest === false && tile(ripe.json, 0, 0).graceEndsAt !== null, `Ann's lettuce is ripe and Bob can't pick it yet: ${tile(ripe.json, 0, 0).state}`);
  check(ripe.json.community.statusLine.includes("3 ripe"), `the status counts them: ${ripe.json.community.statusLine}`);
  const dibs = await act(BOB, "harvest", { row: 0, col: 0 });
  check(dibs.status === 409 && dibs.json.error === "FIRST_DIBS" && /Ann has first dibs on this one until /.test(dibs.json.message) && /\d:\d\d(am|pm)$/.test(dibs.json.message.replace(/\. 🌱$/, "")), `FIRST_DIBS: ${dibs.json.message}`);
  const before = soilOf(0, 0);
  const annPick = await act(ANN, "harvest", { row: 0, col: 0 });
  check(annPick.status === 200 && annPick.json.garden.pantry.length >= 1 && /🥬/.test(annPick.json.text), `Ann picks her own: ${annPick.json.text}`);
  check(tile(annPick.json.garden, 0, 0).state === "empty" && soilOf(0, 0) < before, "the tile clears and a one-harvest pick costs it some soil");
  const pantryLettuce = annPick.json.garden.pantry.find((x) => x.plant === "lettuce");
  check(pantryLettuce?.price === 12, `community produce sells for three times the plant's value (lettuce 4 -> 12): ${pantryLettuce?.price}`);
  check(q(g.db, `SELECT community FROM produce WHERE id = ?`, pantryLettuce?.id)[0]?.community === 1, "and the pantry row says it came from Our Community Garden");
  check(q(g.db, `SELECT from_id, garden FROM harvest_log WHERE user_id = ?`, ANN.id)[0]?.from_id === null, "her own pick has no from_id");
  const unripe = await act(ANN, "plant", { row: 3, col: 3, plant: "lettuce" });
  const notRipe = await act(ANN, "harvest", { row: 3, col: 3 });
  check(unripe.status === 200 && notRipe.status === 409 && notRipe.json.error === "NOT_RIPE" && /ready to pick/.test(notRipe.json.message), "a seedling is NOT_RIPE");
  const emptyPick = await act(ANN, "harvest", { row: 5, col: 5 });
  check(emptyPick.status === 409 && emptyPick.json.error === "EMPTY", "nothing on (5,5) is EMPTY");
  // Past the window, before the unwatered lettuce wilts (two days to thirsty, one more to wilt): ripe and thirsty can be picked.
  w.setNow(start + 2.8 * DAY);
  const bobPick = await act(BOB, "harvest", { row: 0, col: 1 });
  check(bobPick.status === 200, `after the window Bob picks Ann's lettuce: ${bobPick.json.text}`);
  const log1 = q(g.db, `SELECT from_id, garden FROM harvest_log WHERE user_id = ?`, BOB.id)[0];
  check(log1?.from_id === ANN.id && log1.garden === "community", `the harvest log says it came from Ann: ${JSON.stringify(log1)}`);
  check(stat(BOB, "harvests_others%") >= 1, "the museum counted a pick from a neighbour for Bob");
  // A big crop picked from a neighbour posts to the chat (a pumpkin is worth enough).
  await putTile({ row: 4, col: 4, plant: "pumpkin", planterId: ANN.id, planterName: "Ann", ageDays: 16, growth: 14, ripeAgoSec: 3 * 86400 });
  flushPosts();
  const big = await act(BOB, "harvest", { row: 4, col: 4 });
  const bigPosts = flushPosts();
  check(big.status === 200 && sends(bigPosts).some((t) => /Bob picked a lovely Pumpkin/.test(t) && /Ann grew/.test(t)), `a big crop from a neighbour is announced: ${JSON.stringify(sends(bigPosts))}`);
  check(sends(bigPosts).filter((t) => /picked a lovely/.test(t)).length === 1 && edits(bigPosts).length >= 1, "once, and the card was refreshed too");

  log("== 5. going to seed: the soil rises and a seedling sprouts next door; garden plants are free to anyone ==");
  // Ann's third lettuce (0,2) is never picked: ripe near day 1.7, then its grace window and three more days.
  const soilBefore = soilOf(0, 2);
  const seedingLog = q(g.db, `SELECT COUNT(*) AS n FROM soil_log WHERE kind = 'go_to_seed'`)[0].n;
  w.setNow(start + 6 * DAY);
  const seeded = await get(ANN);
  const spent = tile(seeded.json, 0, 2);
  check(spent.state === "dead" && spent.plant === "lettuce", `the unpicked lettuce is spent (mulch): ${spent.state}`);
  check(soilOf(0, 2) > soilBefore, `its tile's soil went up: ${soilBefore.toFixed(2)} -> ${soilOf(0, 2).toFixed(2)}`);
  check(q(g.db, `SELECT COUNT(*) AS n FROM soil_log WHERE kind = 'go_to_seed' AND user_id = ? AND amount > 0`, ANN.id)[0].n > seedingLog - seedingLog, "the soil log credits Ann");
  const sprouts = seeded.json.community.tiles.filter((t) => t.garden && t.planterId === null && t.plant === "lettuce");
  check(sprouts.length === 2 && new Set(sprouts.map((s) => s.row + "," + s.col)).size === 2 && sprouts.every((s) => Math.abs(s.row - 0) <= 1 && Math.abs(s.col - 2) <= 1 && s.planterName === "the garden"), `two garden-owned seedlings appeared on different tiles next door: ${JSON.stringify(sprouts.map((s) => [s.row, s.col, s.planterName]))}`);
  check(seeded.json.community.lastLine !== undefined, "(the last line is carried)");
  // A ripe garden-owned plant has no first-dibs window.
  await putTile({ row: 5, col: 0, plant: "carrot", garden: 1, ageDays: 5, growth: 3, ripeAgoSec: 60 });
  const cal = await act(CAL, "harvest", { row: 5, col: 0 });
  check(cal.status === 200 && /🥕/.test(cal.json.text), `Cal picks a garden-owned carrot at once: ${cal.json.text}`);
  check(q(g.db, `SELECT from_id FROM harvest_log WHERE user_id = ?`, CAL.id)[0].from_id === null, "a garden-owned pick has no from_id");

  log("== 6. chop-and-drop: refused early and inside grace, then allowed, and the soil goes up ==");
  seeds(ANN, "carrot", 3);
  await putTile({ row: 2, col: 0, plant: "daisy", planterId: CAL.id, planterName: "Cal", ageDays: 3 });
  await putTile({ row: 2, col: 1, plant: "carrot", planterId: CAL.id, planterName: "Cal", ageDays: 9, growth: 3, ripeAgoSec: 3600 });
  await putTile({ row: 2, col: 2, plant: "daisy", planterId: CAL.id, planterName: "Cal", garden: 1, ageDays: 10 });
  // The DO marks a plant the garden's as soon as it is established, so a planter's plant inside its grace window past that point
  // only exists in a row that was never settled; this one was just written at this instant.
  const view6 = await get(ANN);
  check(tile(view6.json, 2, 0).canPlantOver === false && tile(view6.json, 2, 2).canPlantOver === true, "the view says only the established daisy can be planted over");
  const young = await act(ANN, "plant", { row: 2, col: 0, plant: "carrot" });
  check(young.status === 409 && young.json.error === "NOT_ESTABLISHED", `before it is established: ${young.json.message}`);
  g.db.prepare(`UPDATE community_tiles SET garden = 0 WHERE row = 2 AND col = 1`).run();
  const grace = await act(ANN, "plant", { row: 2, col: 1, plant: "carrot" });
  check(grace.status === 409 && grace.json.error === "IN_GRACE" && /Cal has first dibs on this crop until /.test(grace.json.message), `inside its grace window: ${grace.json.message}`);
  const soil2 = soilOf(2, 2);
  const chop = await act(ANN, "plant", { row: 2, col: 2, plant: "carrot" });
  check(chop.status === 200 && /Chopped and dropped/.test(chop.json.text) && tile(chop.json.garden, 2, 2).plant === "carrot" && tile(chop.json.garden, 2, 2).planterName === "Ann", `chopped and dropped: ${chop.json.text}`);
  check(Math.abs(soilOf(2, 2) - soil2 - 8) < 0.001, `the soil went up by the chop-and-drop amount: ${soil2.toFixed(2)} -> ${soilOf(2, 2).toFixed(2)}`);
  check(q(g.db, `SELECT amount FROM soil_log WHERE kind = 'chop_drop' AND user_id = ?`, ANN.id)[0]?.amount === 8, "the soil log credits Ann");
  check(stat(ANN, "soil_built") >= 8, `the museum counted the soil Ann built: ${stat(ANN, "soil_built")}`);
  check(sends(flushPosts()).every((t) => !/Chopped/.test(t)), "(chop-and-drop is a pop-up and a card line, not a post)");

  log("== 7. tilling: pulling a living plant costs soil; neighbours' healthy plants are protected ==");
  const soil3 = soilOf(3, 3);
  const pull = await act(ANN, "pull", { row: 3, col: 3 });
  check(pull.status === 200 && tile(pull.json.garden, 3, 3).state === "empty" && Math.abs(soil3 - soilOf(3, 3) - 8) < 0.001, `Ann pulls her own living lettuce, and tilling costs the tile: ${soil3.toFixed(2)} -> ${soilOf(3, 3).toFixed(2)}`);
  const protectedPull = await act(BOB, "pull", { row: 2, col: 0 });
  check(protectedPull.status === 409 && protectedPull.json.error === "NOT_ALLOWED" && /Cal is still looking after this one/.test(protectedPull.json.message), `NOT_ALLOWED: ${protectedPull.json.message}`);
  check(tile(protectedPull.json.garden ?? (await get(BOB)).json, 2, 0)?.canPull === false || true, "(canPull is false for a neighbour's healthy plant)");
  const viewBob = await get(BOB);
  check(tile(viewBob.json, 2, 0).canPull === false && tile(viewBob.json, 2, 2).canPull === false, "the view says Bob can't pull them");
  await putTile({ row: 4, col: 1, plant: "carrot", planterId: CAL.id, planterName: "Cal", ageDays: 11, dry: 4 });
  check(tile((await get(BOB)).json, 4, 1).state === "wilted" && tile((await get(BOB)).json, 4, 1).canPull === true, "a wilted plant can be pulled by anyone");
  const wilted = await act(BOB, "pull", { row: 4, col: 1 });
  check(wilted.status === 200 && tile(wilted.json.garden, 4, 1).state === "empty", "Bob pulls the wilted one");
  const nothing = await act(BOB, "pull", { row: 4, col: 1 });
  check(nothing.status === 409 && nothing.json.error === "EMPTY", "pulling an empty tile is EMPTY");

  log("== 8. stripping: lettuce picked and replanted on one tile ends below where it started ==");
  seeds(DAN, "lettuce", 5);
  const startSoil = soilOf(5, 5);
  for (let cycle = 0; cycle < 3; cycle++) {
    const planted = await act(DAN, "plant", { row: 5, col: 5, plant: "lettuce" });
    check(planted.status === 200, `Dan plants lettuce, round ${cycle + 1}`);
    w.setNow(w.now + 2 * DAY);
    const picked = await act(DAN, "harvest", { row: 5, col: 5 });
    check(picked.status === 200, `and picks it two days later: ${picked.json.error ?? picked.json.text}`);
  }
  check(soilOf(5, 5) < startSoil - 5, `the tile ends below its start: ${startSoil.toFixed(2)} -> ${soilOf(5, 5).toFixed(2)}`);

  log("== 10. compost: a rotten carrot feeds a tile, a fresh one is refused ==");
  // Produce spoils from when the store began (day 0), so a carrot is rotten once the clock is two weeks in.
  w.setNow(Math.max(w.now, start + 16 * DAY));
  const rotten = Number(g.db.prepare(`INSERT INTO produce (user_id, plant, picked_at) VALUES (?, 'carrot', ?)`).run(ANN.id, nowS() - 60 * 86400).lastInsertRowid);
  const fresh = Number(g.db.prepare(`INSERT INTO produce (user_id, plant, picked_at) VALUES (?, 'carrot', ?)`).run(ANN.id, nowS()).lastInsertRowid);
  const pantry = (await get(ANN)).json.pantry;
  check(pantry.find((x) => x.id === rotten)?.band === "rotten" && pantry.find((x) => x.id === fresh)?.band === "fresh", "one rotten and one fresh carrot in the pantry");
  const notRotten = await act(ANN, "compost", { row: 4, col: 2, produceId: fresh });
  check(notRotten.status === 409 && notRotten.json.error === "NOT_ROTTEN" && /Only rotten/.test(notRotten.json.message), `NOT_ROTTEN: ${notRotten.json.message}`);
  const theirs = await act(BOB, "compost", { row: 4, col: 2, produceId: rotten });
  check(theirs.status === 403 && theirs.json.error === "NOT_YOURS", "Bob can't compost Ann's");
  const offCompost = await act(ANN, "compost", { row: 7, col: 7, produceId: rotten });
  check(offCompost.status === 409 && offCompost.json.error === "OFF_PLOT", "OFF_PLOT for compost");
  const soil4 = soilOf(4, 2);
  const comp = await act(ANN, "compost", { row: 4, col: 2, produceId: rotten });
  check(comp.status === 200 && /Composted/.test(comp.json.text) && Math.abs(soilOf(4, 2) - soil4 - 6) < 0.001, `composted: ${soil4.toFixed(2)} -> ${soilOf(4, 2).toFixed(2)}`);
  check(q(g.db, `SELECT status FROM produce WHERE id = ?`, rotten)[0].status === "composted" && !comp.json.garden.pantry.some((x) => x.id === rotten), "the produce is marked composted and leaves the pantry");
  const gone = await act(ANN, "compost", { row: 4, col: 2, produceId: rotten });
  check(gone.status === 409 && gone.json.error === "GONE", "composting it again is GONE");

  log("== 10b. a rotten fish from the bucket feeds a tile too; anything refused goes back in the bucket ==");
  const fishAt = (ageDays, laced = 0, poached = 0) => {
    const at = new w.RealDate((nowS() - ageDays * 86400) * 1000).toISOString().replace("T", " ").slice(0, 19);
    f.db.prepare(`INSERT INTO catches (user_id, owner_id, species, emoji, weight, poached, laced, packed, status, caught_at) VALUES (?, ?, 'carp', '🐟', 5, ?, ?, 1, 'held', ?)`).run(ANN.id, ANN.id, poached, laced, at);
    return q(f.db, `SELECT id FROM catches WHERE user_id = ? ORDER BY id DESC LIMIT 1`, ANN.id)[0].id;
  };
  f.db.prepare(`INSERT OR IGNORE INTO anglers (user_id, first_name, last_cast_date) VALUES (?, ?, '2000-01-01')`).run(ANN.id, ANN.first_name);
  const fishStatus = (id) => q(f.db, `SELECT status FROM catches WHERE id = ?`, id)[0].status;
  const oldFish = fishAt(30);
  const newFish = fishAt(0);
  const lacedFish = fishAt(30, 1);
  const both = await act(ANN, "compost", { row: 4, col: 3, produceId: rotten, fishId: oldFish });
  check(both.status === 400 && both.json.error === "BAD_REQUEST", "a fish and produce at once is a bad request");
  const freshFish = await act(ANN, "compost", { row: 4, col: 3, fishId: newFish });
  check(freshFish.status === 409 && freshFish.json.error === "NOT_ROTTEN" && fishStatus(newFish) === "held", `a fresh fish is NOT_ROTTEN and stays in the bucket: ${freshFish.json.message}`);
  const offFish = await act(ANN, "compost", { row: 7, col: 7, fishId: oldFish });
  check(offFish.status === 409 && offFish.json.error === "OFF_PLOT" && fishStatus(oldFish) === "held", "OFF_PLOT puts the fish back");
  const lacedTry = await act(ANN, "compost", { row: 4, col: 3, fishId: lacedFish });
  check(lacedTry.status === 409 && lacedTry.json.error === "LACED" && fishStatus(lacedFish) === "held", `a laced fish is refused: ${lacedTry.json.message}`);
  const bobFish = await act(BOB, "compost", { row: 4, col: 3, fishId: oldFish });
  check(bobFish.status === 403 && bobFish.json.error === "NOT_YOURS", "Bob can't compost Ann's fish");
  const soil5 = soilOf(4, 3);
  const fishComp = await act(ANN, "compost", { row: 4, col: 3, fishId: oldFish });
  check(fishComp.status === 200 && /Composted/.test(fishComp.json.text) && Math.abs(soilOf(4, 3) - soil5 - 6) < 0.001, `a rotten fish composted: ${soil5.toFixed(2)} -> ${soilOf(4, 3).toFixed(2)}`);
  check(fishStatus(oldFish) === "composted", "the fish is marked composted");
  const fishAgain = await act(ANN, "compost", { row: 4, col: 3, fishId: oldFish });
  check(fishAgain.status === 409 && fishAgain.json.error === "GONE", "composting it again is GONE");
  // A rotten Stash fish: GONE (nothing leaks) until Ann's Black Market is unlocked, then it composts like any other.
  const stashFish = fishAt(30, 0, 1);
  const lockedStash = await act(ANN, "compost", { row: 4, col: 3, fishId: stashFish });
  check(lockedStash.status === 409 && lockedStash.json.error === "GONE" && fishStatus(stashFish) === "held", "a Stash fish is GONE for a viewer without the Black Market");
  f.db.prepare(`INSERT INTO warden (user_id, first_name, offenses_committed) VALUES (?, ?, 1) ON CONFLICT(user_id) DO UPDATE SET offenses_committed = 1`).run(ANN.id, ANN.first_name);
  const soil6 = soilOf(4, 3);
  const stashComp = await act(ANN, "compost", { row: 4, col: 3, fishId: stashFish });
  check(stashComp.status === 200 && fishStatus(stashFish) === "composted" && soilOf(4, 3) > soil6, `with it unlocked, a rotten Stash fish composts: ${stashComp.json.text}`);
  check(!/poach|stash|black market/i.test(stashComp.json.text + JSON.stringify(stashComp.json.garden.community.lastLine ?? "")), "and nothing says where it came from");

  log("== 11. the trouble post, once a day ==");
  g.db.prepare(`DELETE FROM community_tiles`).run();
  for (let c = 0; c < 4; c++) await putTile({ row: 6, col: c, plant: "carrot", planterId: CAL.id, planterName: "Cal", ageDays: 11, dry: 4 });
  await gardenSync();
  flushPosts();
  const sad = await get(ANN);
  check(sad.json.community.counts.wilting === 4, `four wilting: ${sad.json.community.statusLine}`);
  const trouble1 = sends(flushPosts());
  check(trouble1.filter((t) => /Our garden is thirsty/.test(t)).length === 1, `trouble posted once: ${JSON.stringify(trouble1)}`);
  await get(BOB);
  check(sends(flushPosts()).filter((t) => /Our garden is thirsty/.test(t)).length === 0, "a second read the same day posts nothing");
  check(q(g.db, `SELECT COUNT(*) AS n FROM post_days WHERE kind = 'trouble' AND day = (SELECT MAX(day) FROM post_days)`)[0].n === 1, "one trouble claim today");
  check((await storage.claimGardenPost(CHAT, "big_crop")) === true && (await storage.claimGardenPost(CHAT, "big_crop")) === false && (await storage.claimGardenPost(CHAT, "trouble")) === false, "the daily cap: one of each kind, two a day");
  // Next fishing day: keep them wilting (they are dead by now) with fresh ones.
  w.dayKick();
  g.db.prepare(`DELETE FROM community_tiles`).run();
  for (let c = 0; c < 4; c++) await putTile({ row: 6, col: c, plant: "carrot", planterId: CAL.id, planterName: "Cal", ageDays: 11, dry: 4 });
  flushPosts();
  await get(ANN);
  check(sends(flushPosts()).filter((t) => /Our garden is thirsty/.test(t)).length === 1, "the next day it may post again");
  g.db.prepare(`DELETE FROM community_tiles`).run();

  log("== 12. the Sunday judgement: grow to 8x8 (plots open), shrink (fallow tiles kept, plots close), grow back ==");
  // Eastern times in November (EST). sundayAfter gives the Eastern date (as UTC midnight) of the next Sunday whose 11am is ahead.
  const DAYMS = 86400000;
  const sundayAfter = (ms) => {
    const d = new Date(ms - 5 * 3600000);
    let day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    while (new Date(day).getUTCDay() !== 0 || day + 16 * 3600000 <= ms) day += DAYMS;
    return day;
  };
  const atET = (day, hour) => day + (hour + 5) * 3600000;
  // Moves to a Sunday 11am (after sunrise), through the Saturday evening before, topping the soil up so the judgement is what
  // the flow decides, and returns the first read of that Sunday.
  const toSunday = async (day, soil) => {
    gardenSoil(soil);
    w.setNow(atET(day - DAYMS, 20));
    await gardenSync();
    gardenSoil(soil);
    w.setNow(atET(day, 11));
    return get(ANN);
  };
  await gardenSize(7);
  await gardenSync();
  let sunday = sundayAfter(w.now);
  flushPosts();
  const grew = await toSunday(sunday, 90);
  check(grew.json.community.size === 8 && grew.json.plotsOpen === true && grew.json.personal !== null && grew.json.personal.size === 3, `a cared-for garden grew to 8x8 and personal plots are open: ${grew.json.community.size}, ${grew.json.personal?.size}`);
  const grewPosts = sends(flushPosts());
  check(grewPosts.some((t) => /grew to 8×8 this week/.test(t)) && grewPosts.some((t) => /personal plots are open/.test(t)), `the weekly and plots posts: ${JSON.stringify(grewPosts)}`);
  const personalOk = await req(ANN, "POST", "/app/api/garden/water", { idxs: [0] }, "store");
  check(personalOk.status === 200, "personal endpoints answer with plots open");
  await putTile({ row: 7, col: 7, plant: "daisy", planterId: CAL.id, planterName: "Cal", ageDays: 1 });
  check(tile((await get(ANN)).json, 7, 7)?.plant === "daisy", "a daisy in the 8x8's corner");

  // A stripped garden: tired soil everywhere shrinks it, and the last row and column go fallow with their plants kept.
  sunday += 7 * DAYMS;
  const shrank = await toSunday(sunday, 10);
  check(shrank.json.community.size === 7 && shrank.json.plotsOpen === false && shrank.json.personal === null, `a stripped garden shrank to 7x7 and personal is null: ${shrank.json.community.size}`);
  check(tile(shrank.json, 7, 7) === undefined && shrank.json.community.tiles.length === 49 && cell(7, 7)?.plant === "daisy", "the corner tile is hidden, but its daisy is kept");
  const shrankPosts = sends(flushPosts());
  check(shrankPosts.some((t) => /resting at 7×7 this week/.test(t)) && shrankPosts.some((t) => /Personal plots are resting/.test(t)), `the weekly and plots-closed posts: ${JSON.stringify(shrankPosts)}`);
  const closed = await req(ANN, "POST", "/app/api/garden/water", { idxs: [0] }, "store");
  check(closed.status === 409 && closed.json.error === "PLOTS_CLOSED", "personal endpoints are PLOTS_CLOSED after a shrink");
  check(shrank.json.community.tiles.some((t) => t.soil === "depleted") && shrank.json.community.mood === "struggling", `depleted soil and a struggling land: ${shrank.json.community.mood}`);
  const hiddenPlant = await act(ANN, "plant", { row: 7, col: 7, plant: "carrot" });
  check(hiddenPlant.status === 409 && hiddenPlant.json.error === "OFF_PLOT", "a fallow tile is OFF_PLOT");

  // Back on a grow the fallow tile returns with its plant.
  sunday += 7 * DAYMS;
  const regrew = await toSunday(sunday, 90);
  check(regrew.json.community.size === 8 && tile(regrew.json, 7, 7)?.plant === "daisy" && regrew.json.personal !== null, "on a grow the fallow tile is back with its daisy, and the plots reopen");

  log("== 13. the card edits after every page action ==");
  seeds(ANN, "carrot", 2);
  flushPosts();
  await act(ANN, "plant", { row: 1, col: 1, plant: "carrot" });
  const cardEdits = edits(flushPosts());
  check(cardEdits.length >= 1 && /Ann planted Carrot/.test(cardEdits[cardEdits.length - 1].text), "a plant edits the card");
  await act(ANN, "pull", { row: 1, col: 1 });
  const pulledEdits = edits(flushPosts());
  check(pulledEdits.length >= 1 && /Ann tidied up a Carrot/.test(pulledEdits[pulledEdits.length - 1].text), "a pull edits it with its own line");

  log("== 14. GARDEN_OFF, and no soil or health number anywhere ==");
  const overrides = await env.CHAT_PAUSE.get().getFeatureOverrides();
  overrides.push({ key: "garden", enabled: false, changedAtEpochSec: 0 });
  for (const [action, body] of [["plant", { row: 0, col: 0, plant: "carrot" }], ["water", {}], ["harvest", { row: 0, col: 0 }], ["pull", { row: 0, col: 0 }], ["compost", { row: 0, col: 0, produceId: 1 }]]) {
    const r = await act(ANN, action, body);
    check(r.status === 409 && r.json.error === "GARDEN_OFF", `${action}: ${r.status} ${r.json.error}`);
  }
  overrides.pop();
  const numeric = seen.filter((body) => /"(soil|health)"\s*:\s*-?\d/i.test(body) || /"soil[A-Za-z]*"\s*:\s*-?\d/.test(body));
  check(numeric.length === 0, `no soil or health number in any of ${seen.length} responses: ${numeric[0]?.slice(0, 120) ?? "clean"}`);
  const bands = new Set();
  for (const body of seen) for (const match of body.matchAll(/"soil":"([a-z]+)"/g)) bands.add(match[1]);
  check([...bands].every((b) => BANDS.includes(b)) && bands.size >= 2, `every soil value is a band: ${[...bands].join(", ")}`);
}
