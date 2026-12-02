// The personal inventory (Store DO items): worms and the tide chart as goods, medicine held, through the real API and /fish.
// Migration 14 copying legacy gear.worms into items, the worm cap, a /fish spending a worm with the junk halved, the chart pass
// stacking, a held medicine dose, the goods rows' heldLine / full, Gear without worms or the chart, and the museum's perk prices.
import { pathToFileURL, fileURLToPath } from "node:url";
export const name = "inventory";

export async function run(w) {
  const { ANN, BOB, CAL, DAN, CHAT, store, storage, s, q, check, log, giveBeans, call, nowS } = w;
  const DAY = 86400;
  const state = async (u) => (await call(u, "GET", "/app/api/state", undefined, "store")).json;
  const buy = (u, item) => call(u, "POST", "/app/api/buy", { item }, "store");
  const good = (st, id) => st.items.find((i) => i.id === id);
  const held = (u, item) => q(s.db, `SELECT count FROM items WHERE user_id = ? AND item = ?`, u.id, item)[0]?.count ?? 0;

  log("== 1. migration 14: legacy gear.worms moves into items ==");
  // Rewind the world's Store DB to before migration 14 with Ann holding 3 worms the old way (and Bob none), then boot a new DO.
  s.db.exec(`DELETE FROM items; DROP TABLE impound; DROP TABLE impound_arrests; ALTER TABLE ledger DROP COLUMN stolen; DROP TABLE case_holders; DROP TABLE legend_log; ALTER TABLE store_settings DROP COLUMN royalty_paid_through; DELETE FROM _schema_migrations WHERE id >= 14;`); // 15's and 16's tables and columns too: the rewound DB re-runs it
  s.db.prepare(`INSERT INTO gear (user_id, rod, boat, worms) VALUES (?, 0, 0, 3)`).run(ANN.id);
  s.db.prepare(`INSERT INTO gear (user_id, rod, boat, worms) VALUES (?, 1, 0, 0)`).run(BOB.id);
  const { Store } = await import(pathToFileURL(fileURLToPath(new URL("../../../src/durable-objects/store.ts", import.meta.url))).href);
  const dbWrap = { exec(qs, ...b) { const r = s.db.prepare(qs).all(...b); return { toArray: () => r, one: () => { if (r.length !== 1) throw new Error("one()"); return r[0]; }, [Symbol.iterator]: () => r[Symbol.iterator]() }; } };
  new Store({ storage: { sql: dbWrap, transactionSync: (fn) => fn() } }, w.env);
  check(q(s.db, `SELECT MAX(id) AS v FROM _schema_migrations`)[0].v >= 14, "the Store DO is at migration 14 or later");
  check(held(ANN, "worms") === 3, `Ann's 3 legacy worms are in items (${held(ANN, "worms")})`);
  check(q(s.db, `SELECT COUNT(*) AS n FROM items WHERE user_id = ?`, BOB.id)[0].n === 0, "Bob, with 0 legacy worms, got no row");
  check(q(s.db, `SELECT worms FROM gear WHERE user_id = ?`, ANN.id)[0].worms === 3, "gear.worms is left in place (retired, unread)");
  check((await storage.getGear(CHAT, ANN.id)).worms === 3, "gearOf reports the items count");
  new Store({ storage: { sql: dbWrap, transactionSync: (fn) => fn() } }, w.env);
  check(held(ANN, "worms") === 3, "a later boot copies nothing again");
  s.db.prepare(`UPDATE gear SET worms = 99 WHERE user_id = ?`).run(ANN.id);
  check((await storage.getGear(CHAT, ANN.id)).worms === 3, "the retired column is never read (set to 99, still 3)");

  log("== 2. the goods rows, and Gear without worms or the chart ==");
  giveBeans(ANN, 1000);
  giveBeans(BOB, 1000);
  giveBeans(CAL, 1000);
  giveBeans(DAN, 1000);
  let st = await state(ANN);
  const worms = good(st, "worms");
  check(
    worms && worms.place === "store" && worms.delivery === "inventory" && worms.price === 5 && worms.held === 3 && worms.heldLine === "3 held" && worms.full === false,
    `worms row: ${JSON.stringify(worms)}`
  );
  const chart0 = good(st, "chart");
  check(chart0 && chart0.place === "store" && chart0.delivery === "pass" && chart0.price === 40 && chart0.held === null && chart0.heldLine === null && !("full" in chart0), `chart row: ${JSON.stringify(chart0)}`);
  const med0 = good(st, "medicine");
  check(med0 && med0.place === "store" && med0.delivery === "inventory" && med0.held === 0 && med0.heldLine === null, `medicine row: ${JSON.stringify(med0)}`);
  check(st.gear.map((g) => g.line).join() === "rod,boat,license,cooler", `state.gear is ${st.gear.map((g) => g.line).join()}`);
  check(!("worms" in st), "state has no separate worms block");
  check(
    st.items.filter((i) => i.place === "store").map((i) => i.id).join() === "worms,chart,medicine",
    `the General Store's goods: ${st.items.filter((i) => i.place === "store").map((i) => i.id).join()}`
  );
  const keys = Object.keys(worms).sort().join();
  check(keys === "blurb,delivery,emoji,full,held,heldLine,id,name,nextAt,place,price", `row keys: ${keys}`);

  log("== 3. buying worms up to the cap of 5 ==");
  const b0 = await w.balance(ANN);
  const w4 = await buy(ANN, "worms");
  check(w4.status === 200 && w4.json.held === 4 && w4.json.heldLine === "4 held" && w4.json.worms === 4 && w4.json.price === 5 && w4.json.balance === b0 - 5, `4th worm: ${JSON.stringify(w4.json)}`);
  const w5 = await buy(ANN, "worms");
  check(w5.status === 200 && w5.json.heldLine === "5 held · full", `5th worm: ${w5.json.heldLine}`);
  const w6 = await buy(ANN, "worms");
  check(w6.status === 409 && w6.json.error === "FULL" && /full \(5\)/.test(w6.json.message), `6th worm refused: ${w6.status} ${w6.json.error} "${w6.json.message}"`);
  check((await w.balance(ANN)) === b0 - 10 && held(ANN, "worms") === 5, "the refused buy took nothing and added nothing");
  st = await state(ANN);
  check(good(st, "worms").full === true && good(st, "worms").heldLine === "5 held · full", `the row is full: ${JSON.stringify(good(st, "worms"))}`);
  check(q(s.db, `SELECT COUNT(*) AS n FROM ledger WHERE reason = 'buy' AND source = 'bait'`)[0].n === 2, "worm buys keep the 'bait' ledger source");
  check(q(s.db, `SELECT COUNT(*) AS n FROM store_activity`)[0].n === 0, "worm buys write no store activity");

  log("== 4. a /fish with worms spends one, with the junk halved ==");
  const casts = [];
  const cast = storage.castFishing.bind(storage);
  storage.castFishing = (chatId, input) => { casts.push({ userId: input.userId, junk: input.gear?.junk }); return cast(chatId, input); };
  await w.sayFish2(ANN);
  await w.sayFish2(CAL);
  storage.castFishing = cast;
  const annCast = casts.find((c) => c.userId === ANN.id);
  const calCast = casts.find((c) => c.userId === CAL.id);
  check(annCast?.junk === 0.5, `Ann's cast had the junk halved (${annCast?.junk})`);
  check(held(ANN, "worms") === 4, `and spent a worm (${held(ANN, "worms")} left)`);
  check(calCast?.junk === 1 && held(CAL, "worms") === 0, `Cal, with no worms, cast with the full junk (${calCast?.junk})`);
  check(good(await state(ANN), "worms").heldLine === "4 held", "the row says 4 held");

  log("== 5. the legacy /store card's worm button still buys into the inventory ==");
  const tap = await store.tapGear({ chatId: CHAT, userId: DAN.id, firstName: "Dan", item: "worms" });
  check(tap.kind === "BOUGHT" && tap.gear.worms === 1 && held(DAN, "worms") === 1, `the card's worm tap: ${tap.kind}, ${tap.gear?.worms} held`);

  log("== 6. the tide chart, bought twice, runs 14 days ==");
  const c1 = await buy(BOB, "chart");
  check(c1.status === 200 && c1.json.daysLeft === 7 && c1.json.heldLine === "7 days left" && c1.json.until === nowS() + 7 * DAY, `first chart: ${JSON.stringify(c1.json)}`);
  const c2 = await call(BOB, "POST", "/app/api/chart", undefined, "store"); // the old endpoint: the same buy
  check(c2.status === 200 && c2.json.until === nowS() + 14 * DAY && c2.json.heldLine === "14 days left", `second chart (via /chart): ${JSON.stringify(c2.json)}`);
  st = await state(BOB);
  check(good(st, "chart").held === 14 && good(st, "chart").heldLine === "14 days left", `Bob's chart row: ${good(st, "chart").heldLine}`);
  check(st.tideChart?.active === true && st.tideChart.daysLeft === 14, "the tideChart block is running");
  check(q(s.db, `SELECT COUNT(*) AS n FROM ledger WHERE reason = 'buy' AND source = 'chart'`)[0].n === 2, "two 'chart' ledger rows");
  w.setNow(w.now + 13.5 * DAY * 1000);
  check(good(await state(BOB), "chart").heldLine === "1 day left", "half a day left says 1 day left");
  w.setNow(w.now + 1 * DAY * 1000);
  check(good(await state(BOB), "chart").heldLine === null && good(await state(BOB), "chart").held === null, "a run-out chart has no heldLine");

  log("== 7. medicine is held ==");
  const m0 = await w.balance(ANN);
  const med = await buy(ANN, "medicine");
  check(med.status === 200 && med.json.heldLine === "1 held" && med.json.held === 1 && med.json.price === 50 && med.json.balance === m0 - 50, `medicine buy: ${JSON.stringify(med.json)}`);
  st = await state(ANN);
  check(good(st, "medicine").held === 1 && good(st, "medicine").heldLine === "1 held", `the medicine row: ${good(st, "medicine").heldLine}`);
  check((await storage.getItemCount(CHAT, ANN.id, "medicine")) === 1, "getItemCount sees the dose");
  check((await storage.useStoreItem(CHAT, ANN.id, "medicine")) === true && (await storage.getItemCount(CHAT, ANN.id, "medicine")) === 0, "useStoreItem spends it");
  await storage.giveBackStoreItem(CHAT, ANN.id, "medicine");
  check((await storage.getItemCount(CHAT, ANN.id, "medicine")) === 1, "giveBackStoreItem gives it back");
  check(q(s.db, `SELECT COUNT(*) AS n FROM ledger WHERE reason = 'buy' AND source = 'medicine'`)[0].n === 1, "one 'medicine' ledger row");

  log("== 8. the museum's perks still lower worms and the chart ==");
  await store.setPerks(["pond_life", "mid_water"]);
  st = await state(CAL);
  check(good(st, "worms").price === 3 && good(st, "chart").price === 30, `perked prices: worms ${good(st, "worms").price}, chart ${good(st, "chart").price}`);
  check(st.tideChart?.price === 30, "the tideChart block has the perked price too");
  check(good(st, "medicine").price === 50, "medicine has no perk");
  const p0 = await w.balance(CAL);
  const pw = await buy(CAL, "worms");
  const pc = await buy(CAL, "chart");
  check(pw.json.price === 3 && pc.json.price === 30 && (await w.balance(CAL)) === p0 - 33, `the buys charged the perked prices (${pw.json.price} + ${pc.json.price})`);

  log("== 9. refusals ==");
  const poor = await buy(w.HAL, "worms");
  check(poor.status === 409 && poor.json.error === "CANT_AFFORD" && poor.json.message.startsWith("A worm costs 🫘3."), `broke: ${poor.json.message}`);
  const bad = await buy(ANN, "nope");
  check(bad.status === 400, "an unknown item is a 400");
  const locked = await buy(ANN, "rat_poison");
  check(locked.status === 404, "a Black Market good is still 404 for a locked viewer");
}
