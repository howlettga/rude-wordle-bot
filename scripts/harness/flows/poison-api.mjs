// The store page's rat poison endpoints (package 4A): the locked 404s, the buy and its weekly LIMIT, lace (and the dock refusal),
// the Stash row's laced mark and a refused fence, a page feed of a laced fish (an ordinary feed on the /store card, a hot poisoner,
// a pet that shows sick only after onset), and no "laced" / "poisoned" for another viewer.
export const name = "poison-api";

export async function run(w) {
  const { ANN, BOB, CAL, pet, p, f, s, q, check, log, nowS, giveBeans, call, wardenOf } = w;
  w.setRand(() => 0.5);
  const DAY = 86400;
  const state = (u) => call(u, "GET", "/app/api/state", undefined, "store");
  const stashFish = (u, { packed = 1, caughtAgo = 0 } = {}) => {
    const at = new w.RealDate((nowS() - caughtAgo) * 1000).toISOString().replace("T", " ").slice(0, 19);
    const dock = packed === 0 ? nowS() + 3600 : null;
    f.db.prepare(`INSERT INTO catches (user_id, owner_id, species, emoji, weight, poached, laced, packed, status, caught_at, dock_until) VALUES (?, ?, 'carp', '🐟', 5, 1, 0, ?, 'held', ?, ?)`).run(u.id, u.id, packed, at, dock);
    return q(f.db, `SELECT id FROM catches WHERE user_id = ? ORDER BY id DESC LIMIT 1`, u.id)[0].id;
  };
  const leaks = (res, label) => check(!/laced|poisoned/i.test(JSON.stringify(res.json)), `no "laced" or "poisoned" in the JSON: ${label}`);

  await w.castAs(ANN); // the angler rows
  await w.castAs(BOB);
  await w.castAs(CAL);
  giveBeans(ANN, 500);
  giveBeans(CAL, 500);

  log("== 1. a locked viewer: no Black Market, and lace and the buy answer the unknown route's 404 ==");
  const unknown = await call(ANN, "POST", "/app/api/nope", {}, "store");
  const st = await state(ANN);
  check(st.json.blackMarket === null && !st.json.items.some((i) => i.place === "black_market"), "blackMarket null, no Black Market items");
  const lockedLace = await call(ANN, "POST", "/app/api/lace", { fishId: 1 }, "store");
  const lockedBuy = await call(ANN, "POST", "/app/api/buy", { item: "rat_poison" }, "store");
  check(lockedLace.status === 404 && JSON.stringify(lockedLace.json) === JSON.stringify(unknown.json), `lace: ${lockedLace.status}, same as an unknown route`);
  check(lockedBuy.status === 404 && JSON.stringify(lockedBuy.json) === JSON.stringify(unknown.json), `buy: ${lockedBuy.status}, same as an unknown route`);
  leaks(st, "a locked viewer's state");

  log("== 2. an unlocked viewer buys a dose; a second buy is LIMIT ==");
  f.db.prepare(`INSERT INTO warden (user_id, first_name, offenses_committed) VALUES (?, 'Cal', 1)`).run(CAL.id);
  const cal0 = await state(CAL);
  const item0 = cal0.json.items.find((i) => i.id === "rat_poison");
  check(item0 && item0.place === "black_market" && item0.delivery === "inventory" && item0.held === 0 && item0.price === 20, `rat poison is listed (${JSON.stringify(item0)})`);
  const b0 = await w.balance(CAL);
  const buy = await call(CAL, "POST", "/app/api/buy", { item: "rat_poison" });
  check(buy.status === 200 && buy.json.doses === 1 && buy.json.price === 20 && buy.json.balance === b0 - 20 && buy.json.name === "Rat poison" && buy.json.trophies.length === 0, `buy: ${JSON.stringify(buy.json)}`);
  check((await state(CAL)).json.items.find((i) => i.id === "rat_poison").held === 1, "state.items shows held 1");
  const again = await call(CAL, "POST", "/app/api/buy", { item: "rat_poison" });
  check(again.status === 409 && again.json.error === "LIMIT" && again.json.message.includes("Until "), `second buy: ${again.status} ${again.json.error} "${again.json.message}"`);
  check(q(s.db, `SELECT COUNT(*) AS n FROM store_activity`)[0].n === 0, "the buy wrote no store activity");
  const poor = await call(BOB, "POST", "/app/api/buy", { item: "rat_poison" });
  check(poor.status === 404, "a locked Bob can't buy");

  log("== 3. lace: a dock fish is DOCK and keeps the dose; a Stash fish is laced ==");
  const dockId = stashFish(CAL, { packed: 0 });
  const dock = await call(CAL, "POST", "/app/api/lace", { fishId: dockId });
  check(dock.status === 409 && dock.json.error === "DOCK", `dock: ${dock.status} ${dock.json.error}`);
  check((await state(CAL)).json.items.find((i) => i.id === "rat_poison").held === 1, "the dose came back");
  const fishId = stashFish(CAL, { caughtAgo: 0 });
  const bobs = stashFish(BOB);
  const notYours = await call(CAL, "POST", "/app/api/lace", { fishId: bobs });
  check(notYours.status === 409 && notYours.json.error === "NOT_YOURS", `not yours: ${notYours.json.error}`);
  const gone = await call(CAL, "POST", "/app/api/lace", { fishId: 99999 });
  check(gone.status === 409 && (gone.json.error === "GONE" || gone.json.error === "NOT_YOURS"), `missing fish: ${gone.json.error}`);
  check((await state(CAL)).json.items.find((i) => i.id === "rat_poison").held === 1, "and its dose came back");
  const laced = await call(CAL, "POST", "/app/api/lace", { fishId });
  check(laced.status === 200 && laced.json.text === "☠️ Laced. It can only be fed now." && laced.json.doses === 0, `lace: ${JSON.stringify(laced.json)}`);
  const none = await call(CAL, "POST", "/app/api/lace", { fishId });
  check(none.status === 409 && none.json.error === "NO_POISON", `no dose: ${none.json.error}`);
  check(q(s.db, `SELECT COUNT(*) AS n FROM store_activity`)[0].n === 0, "lacing wrote no store activity");

  log("== 4. the Stash row shows laced, and a fence attempt is refused ==");
  const row = (await state(CAL)).json.blackMarket.stash.find((x) => x.id === fishId);
  check(row && row.laced === true && row.quote === 0 && row.held === false && row.wanted === false && row.fresh === "fresh", `row: ${JSON.stringify(row)}`);
  const other = (await state(CAL)).json.blackMarket.stash.find((x) => x.id === dockId);
  check(other && other.laced === false, "an unlaced Stash row says laced: false");
  const fenceTry = await call(CAL, "POST", "/app/api/fence", { fishId });
  check(fenceTry.status === 409 && fenceTry.json.error === "LACED", `fence: ${fenceTry.status} ${fenceTry.json.error}`);
  const donateTry = await call(CAL, "POST", "/app/api/donate", { fishId }, "store");
  check(donateTry.status === 409 && donateTry.json.error === "GONE", `donate: ${donateTry.status} ${donateTry.json.error}`);
  leaks(await state(ANN), "another viewer's state");

  log("== 5. feeding it from the page: a too-young pet, then an older one ==");
  const adopted = await pet.adopt({ name: "Rex", species: "dog", emoji: "🐕", rarity: "common", adoptedById: ANN.id, adoptedByName: "Ann", threadId: null });
  const rex = adopted.pet;
  p.db.prepare(`UPDATE pets SET food = 40, mood = 100, updated_at = ? WHERE id = ?`).run(nowS(), rex.id);
  const young = await call(CAL, "POST", "/app/api/feed", { fishId, petId: rex.id });
  check(young.status === 409 && young.json.error === "TOO_YOUNG" && young.json.message.includes("Rex"), `young: ${young.status} ${young.json.error}`);
  check(q(f.db, `SELECT status, laced FROM catches WHERE id = ?`, fishId)[0].laced === 1 && q(f.db, `SELECT status FROM catches WHERE id = ?`, fishId)[0].status === "held", "the fish is back, still laced");
  w.setNow(w.now + 25 * 3600 * 1000);
  p.db.prepare(`UPDATE pets SET food = 40, mood = 100, updated_at = ? WHERE id = ?`).run(nowS(), rex.id);
  const fed = await call(CAL, "POST", "/app/api/feed", { fishId, petId: rex.id });
  check(fed.status === 200 && /Rex/.test(fed.json.text), `feed: ${fed.status} ${fed.json.text}`);
  leaks(fed, "the feed answer");
  const act = q(s.db, `SELECT kind, first_name, label FROM store_activity ORDER BY id DESC LIMIT 1`)[0];
  check(act?.kind === "feed" && act.first_name === "Cal" && act.label === "Rex", `the /store card says an ordinary feed (${JSON.stringify(act)})`);
  const cal = wardenOf(CAL);
  check(cal.last_offense === "poisoning" && cal.hot_until !== null, `the poisoner is hot (${cal.last_offense})`);
  check((await state(CAL)).json.blackMarket.stash.every((x) => x.id !== fishId), "the fed fish is out of the Stash");

  log("== 6. the pet shows sick only after onset ==");
  const poisonAt = q(p.db, `SELECT poison_at FROM pets WHERE id = ?`, rex.id)[0].poison_at;
  check(poisonAt > nowS(), `poison_at is ${((poisonAt - nowS()) / 3600).toFixed(2)} h out`);
  const before = await state(ANN);
  check(before.json.pets[0].sick === false, "not sick before onset");
  leaks(before, "Ann's state before onset");
  w.setNow(w.now + 5 * 3600 * 1000);
  const after = await state(ANN);
  check(after.json.pets[0].sick === true, "sick after onset");
  leaks(after, "Ann's state after onset");
  const museum = await call(ANN, "GET", "/app/api/museum", undefined, "store");
  check(museum.status === 200 || museum.status === 404, `museum answers ${museum.status}`);
  if (museum.status === 200 && museum.json.blotter) {
    check(typeof museum.json.blotter.month.poisoned === "number" && museum.json.blotter.allTime.poisoned >= 1, `the blotter carries poisoned (${museum.json.blotter.allTime.poisoned})`);
  }
}
