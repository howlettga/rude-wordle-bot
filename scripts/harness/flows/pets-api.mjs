// The store page's pet and goods endpoints (package 3A): state.items, pets[].sick, a page feed (fresh and rotten), page
// medicine and the /store card's line, the mustache buy on ITEMS.mustache, and no "poisoned" anywhere in the JSON.
export const name = "pets-api";

export async function run(w) {
  const { ANN, BOB, pet, p, f, s, q, check, log, nowS, giveBeans, balance, call } = w;
  const DAY = 86400;
  const adopted = await pet.adopt({ name: "Rex", species: "dog", emoji: "🐕", rarity: "common", adoptedById: ANN.id, adoptedByName: "Ann", threadId: null });
  const rex = adopted.pet;
  p.db.prepare(`UPDATE pets SET food = 40, mood = 100, updated_at = ? WHERE id = ?`).run(nowS(), rex.id);
  const casters = new Set();
  const bucketFish = async (u, ageDays) => {
    if (!casters.has(u.id)) { casters.add(u.id); await w.castAs(u); } // makes the angler row
    const at = new w.RealDate((nowS() - ageDays * DAY) * 1000).toISOString().replace("T", " ").slice(0, 19);
    f.db.prepare(`INSERT INTO catches (user_id, owner_id, species, emoji, weight, poached, laced, packed, status, caught_at) VALUES (?, ?, 'carp', '🐟', 5, 0, 0, 1, 'held', ?)`).run(u.id, u.id, at);
    return q(f.db, `SELECT id FROM catches WHERE user_id = ? ORDER BY id DESC LIMIT 1`, u.id)[0].id;
  };
  const state = (u) => call(u, "GET", "/app/api/state", undefined, "store");
  const lastActivity = () => q(s.db, `SELECT kind, first_name, label FROM store_activity ORDER BY id DESC LIMIT 1`)[0];
  const noPoison = (res, label) => check(!/poisoned/i.test(JSON.stringify(res.json)), `no "poisoned" in the JSON: ${label}`);
  s.db.prepare(`UPDATE store_settings SET spoilage_since = ?`).run(nowS() - 60 * DAY); // so an old catch really has rotted
  giveBeans(ANN, 500);
  giveBeans(BOB, 500);

  log("== 1. state.items and pets[].sick ==");
  const st = await state(ANN);
  const med = st.json.items.find((i) => i.id === "medicine");
  check(st.status === 200 && med && med.place === "store" && med.delivery === "inventory" && med.price === 50 && med.held === 0 && med.heldLine === null && med.nextAt === null, "state.items has medicine");
  check(!st.json.items.some((i) => i.id === "mustache" || i.id === "rat_poison"), "a locked viewer sees no Black Market goods");
  check(st.json.pets.length === 1 && st.json.pets[0].sick === false && !("status" in st.json.pets[0]), "the pet is not sick, and no real status is sent");
  noPoison(st, "state");

  log("== 2. a page feed: fresh, then rotten ==");
  const fed = await call(ANN, "POST", "/app/api/feed", { fishId: await bucketFish(ANN, 0), petId: rex.id }, "store");
  check(fed.status === 200 && fed.json.text.includes("Rex") && !fed.json.text.includes("rotten"), `fresh feed: ${fed.json.text}`);
  check(lastActivity()?.kind === "feed" && lastActivity()?.first_name === "Ann", "the /store card line is Ann's feed");
  const bad = await call(BOB, "POST", "/app/api/feed", { fishId: await bucketFish(BOB, 20), petId: rex.id }, "store");
  check(bad.status === 200 && bad.json.text === "🤢 Rex ate it. It was rotten.", `rotten feed: ${bad.json.text}`);
  noPoison(bad, "rotten feed");

  log("== 3. the pet is sick; page medicine cures it ==");
  const sick = await state(ANN);
  check(sick.json.pets[0].sick === true, "pets[0].sick is true");
  noPoison(sick, "sick state");
  const before = await balance(ANN);
  const cure = await call(ANN, "POST", "/app/api/medicine", { petId: rex.id }, "store");
  check(cure.status === 200 && cure.json.text === "💊 Rex is feeling better." && cure.json.balance === before - 50, `medicine: ${JSON.stringify(cure.json)}`);
  check(lastActivity()?.kind === "medicine" && lastActivity()?.label === "Rex" && lastActivity()?.first_name === "Ann", "the /store card line is Ann's medicine");
  noPoison(cure, "medicine");
  check((await state(ANN)).json.pets[0].sick === false, "the pet is healthy again");
  const again = await call(ANN, "POST", "/app/api/medicine", { petId: rex.id }, "store");
  check(again.status === 409 && again.json.error === "HEALTHY" && (await balance(ANN)) === before - 50, `medicine on a healthy pet: ${again.status} ${again.json.error}, nothing charged`);
  noPoison(again, "healthy refusal");
  const bad2 = await call(ANN, "POST", "/app/api/medicine", { petId: "x" }, "store");
  check(bad2.status === 400, "a bad petId is a 400");

  log("== 4. the mustache buy, on ITEMS.mustache ==");
  const locked = await call(ANN, "POST", "/app/api/buy", { item: "mustache" });
  check(locked.status === 404, "a locked viewer gets the 404");
  f.db.prepare(`INSERT INTO warden (user_id, first_name, offenses_committed) VALUES (?, 'Bob', 1)`).run(BOB.id);
  const bst = await state(BOB);
  const must = bst.json.items.find((i) => i.id === "mustache");
  check(must && must.place === "black_market" && must.delivery === "effect" && must.price === 15 && must.held === 0 && must.fullPrice === undefined, `unlocked Bob sees the mustache (${JSON.stringify(must)})`);
  check(bst.json.blackMarket && !("mustache" in bst.json.blackMarket), "blackMarket.mustache is gone");
  const b0 = await balance(BOB);
  const buy = await call(BOB, "POST", "/app/api/buy", { item: "mustache" });
  check(buy.status === 200 && buy.json.mustache === 5 && buy.json.balance === b0 - 15, `mustache buy: ${JSON.stringify(buy.json)}`);
  check((await state(BOB)).json.items.find((i) => i.id === "mustache").held === 5, "held shows 5 messages left");
  noPoison(await state(BOB), "Bob's state");
}
