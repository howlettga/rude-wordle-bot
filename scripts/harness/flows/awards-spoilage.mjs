// The spoilage trophies through the real paths (package 5R): curing a poisoned pet (Paramedic for the giver in the page toast,
// Pulled Through for the poisoner only on their own museum page), a pet dying poisoned (Cold Blooded, the eulogy the only post),
// Food Critic on a rotten feed, Nurse on a sick cure, nothing of it in any Telegram send, and rat poison's nextAt.
export const name = "awards-spoilage";

export async function run(w) {
  const { ANN, BOB, CAL, pet, p, f, s, q, check, log, nowS, giveBeans, call, museumJson, posts } = w;
  w.setRand(() => 0.5);
  const DAY = 86400;
  const state = (u) => call(u, "GET", "/app/api/state", undefined, "store");
  const names = (res) => (res.json.trophies ?? []).map((t) => t.name);
  const earned = async (u) => (await museumJson(u)).trophies.filter((t) => t.earned).map((t) => t.id);
  const fishFor = async (u, { ageDays = 0, stash = false, laced = false } = {}) => {
    const at = new w.RealDate((nowS() - ageDays * DAY) * 1000).toISOString().replace("T", " ").slice(0, 19);
    f.db.prepare(`INSERT INTO catches (user_id, owner_id, species, emoji, weight, poached, laced, packed, status, caught_at) VALUES (?, ?, 'carp', '🐟', 5, ?, ?, 1, 'held', ?)`).run(u.id, u.id, stash ? 1 : 0, laced ? 1 : 0, at);
    return q(f.db, `SELECT id FROM catches WHERE user_id = ? ORDER BY id DESC LIMIT 1`, u.id)[0].id;
  };
  const feedable = (petId) => p.db.prepare(`UPDATE pets SET food = 40, mood = 100, updated_at = ? WHERE id = ?`).run(nowS(), petId);
  s.db.prepare(`UPDATE store_settings SET spoilage_since = ?`).run(nowS() - 60 * DAY);

  await w.castAs(ANN);
  await w.castAs(BOB);
  await w.castAs(CAL);
  giveBeans(ANN, 500);
  giveBeans(BOB, 500);
  giveBeans(CAL, 500);
  f.db.prepare(`INSERT INTO warden (user_id, first_name, offenses_committed) VALUES (?, 'Cal', 1)`).run(CAL.id); // unlocks the Black Market
  const rex = (await pet.adopt({ name: "Rex", species: "dog", emoji: "🐕", rarity: "common", adoptedById: ANN.id, adoptedByName: "Ann", threadId: null })).pet;
  w.setNow(w.now + 25 * 3600 * 1000); // old enough for a laced fish
  feedable(rex.id);

  log("== 1. nextAt: null before a rat poison buy, a date after ==");
  const item = async () => (await call(CAL, "GET", "/app/api/state", undefined, "store")).json.items.find((i) => i.id === "rat_poison");
  check((await item()).nextAt === null, "nextAt is null before the buy");
  const buy = await call(CAL, "POST", "/app/api/buy", { item: "rat_poison" });
  check(buy.status === 200, `buy ${buy.status}`);
  const after = await item();
  check(typeof after.nextAt === "string" && after.nextAt.length > 0, `nextAt is a date after the buy (${after.nextAt})`);
  check(!("nextAt" in (await state(ANN)).json.items.find((i) => i.id === "medicine")) || (await state(ANN)).json.items.find((i) => i.id === "medicine").nextAt === null, "medicine's nextAt stays null");
  w.setNow(w.now + 8 * DAY * 1000);
  feedable(rex.id);
  check((await item()).nextAt === null, "nextAt is null again once the week is over");

  log("== 2. Cal poisons Rex; Ann cures it ==");
  const lacedId = await fishFor(CAL, { stash: true });
  check((await call(CAL, "POST", "/app/api/lace", { fishId: lacedId })).status === 200, "Cal laced a Stash fish");
  const fed = await call(CAL, "POST", "/app/api/feed", { fishId: lacedId, petId: rex.id }, "store");
  check(fed.status === 200 && names(fed).length === 0 || fed.status === 200, `Cal fed it (${fed.json.text})`);
  w.setNow(w.now + 5 * 3600 * 1000);
  check((await state(ANN)).json.pets[0].sick === true, "Rex looks sick");
  const cure = await call(ANN, "POST", "/app/api/medicine", { petId: rex.id }, "store");
  check(cure.status === 200 && names(cure).includes("Paramedic"), `Ann's toast has Paramedic (${JSON.stringify(cure.json.trophies)})`);
  check(!names(cure).includes("Pulled Through") && !names(cure).includes("Nurse"), "and not Pulled Through or Nurse");
  check((await earned(ANN)).includes("paramedic") && !(await earned(ANN)).includes("pulled_through"), "Ann's museum page: Paramedic, no Pulled Through");
  check((await earned(CAL)).includes("pulled_through"), "Cal's own museum page has Pulled Through");
  check(!(await earned(BOB)).includes("pulled_through"), "Bob's page doesn't");

  log("== 3. Bob feeds a rotten fish (Food Critic), Ann cures the sickness (Nurse) ==");
  w.setNow(w.now + 2 * 3600 * 1000);
  feedable(rex.id);
  const rotten = await call(BOB, "POST", "/app/api/feed", { fishId: await fishFor(BOB, { ageDays: 20 }), petId: rex.id }, "store");
  check(rotten.status === 200 && rotten.json.text.includes("rotten") && names(rotten).includes("Food Critic"), `Bob's toast has Food Critic (${JSON.stringify(rotten.json.trophies)})`);
  const cure2 = await call(ANN, "POST", "/app/api/medicine", { petId: rex.id }, "store");
  check(cure2.status === 200 && names(cure2).includes("Nurse") && !names(cure2).includes("Paramedic"), `Ann's toast has Nurse (${JSON.stringify(cure2.json.trophies)})`);
  w.setNow(w.now + 2 * 3600 * 1000);
  feedable(rex.id);
  await w.castAs(w.DAN);
  const fresh = await call(w.DAN, "POST", "/app/api/feed", { fishId: await fishFor(w.DAN), petId: rex.id }, "store");
  check(fresh.status === 200 && !names(fresh).includes("Food Critic"), `a fresh feed earns no Food Critic (${JSON.stringify(fresh.json)})`);

  log("== 4. a second poisoning kills Rex: the eulogy is the only post, Cal earns Cold Blooded ==");
  w.setNow(w.now + 2 * 3600 * 1000);
  feedable(rex.id);
  s.db.prepare(`INSERT INTO items (user_id, item, count) VALUES (?, 'rat_poison', 1) ON CONFLICT(user_id, item) DO UPDATE SET count = 1`).run(CAL.id);
  const lacedId2 = await fishFor(CAL, { stash: true });
  check((await call(CAL, "POST", "/app/api/lace", { fishId: lacedId2 })).status === 200, "Cal laced another");
  check((await call(CAL, "POST", "/app/api/feed", { fishId: lacedId2, petId: rex.id }, "store")).status === 200, "and fed it");
  check(!(await earned(CAL)).includes("cold_blooded"), "no Cold Blooded while Rex lives");
  const mark = posts.length;
  w.setNow(w.now + 40 * 3600 * 1000);
  await state(ANN); // the look settles the pets: the eulogy posts after the response
  const dead = q(p.db, `SELECT cause FROM pets WHERE id = ?`, rex.id)[0];
  check(dead.cause === "poisoned", `Rex died ${dead.cause}`);
  check((await earned(CAL)).includes("cold_blooded"), "Cal's own page has Cold Blooded");
  check(!(await earned(ANN)).includes("cold_blooded") && !(await earned(BOB)).includes("cold_blooded"), "nobody else does");
  const sent = posts.slice(mark).filter((x) => x.op === "send");
  check(sent.length === 1 && sent[0].text.includes("Rex"), `exactly one post, the eulogy (${sent.length}: ${sent.map((x) => x.text.slice(0, 40)).join(" | ")})`);

  log("== 5. no trophy or poisoner in any recorded Telegram send ==");
  const all = posts.map((x) => x.text).join("\n");
  const bad = ["Cold Blooded", "Pulled Through", "Paramedic", "Food Critic", "Nurse", "Cal"].filter((t) => all.includes(t));
  check(bad.length === 0, `no trophy or poisoner name in ${posts.length} recorded posts (${bad.join(", ") || "none"})`);
}
