// The poisoning glue (package 4W): feedPetFish's ban check and poisoning crime, the card's FEED_BAN_LINE, settleArrest's seizeItems,
// and the Worker wrappers. Real DOs, the real PetComposer and settleArrest.
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

export const name = "poison-glue";

const SRC = fileURLToPath(new URL("../../../src", import.meta.url));

export async function run(w) {
  const { ANN, BOB, CAL, DAN, CHAT, TOKEN, storage, fishing, pet, p, f, s, q, check, log, nowS, giveBeans, wardenOf, castAs } = w;
  w.setRand(() => 0.5);
  const DAY = 86400;
  const { PetComposer, feedPetFish } = await import(pathToFileURL(`${SRC}/pet.ts`).href);
  const { settleArrest } = await import(pathToFileURL(`${SRC}/warden.ts`).href);
  const { Api, Context } = await import(pathToFileURL(createRequire(`${SRC}/warden.ts`).resolve("grammy")).href);
  const api = new Api(TOKEN);
  const doses = (u) => storage.getItemCount(CHAT, u.id, "rat_poison");
  const stashFish = (u) => {
    f.db.prepare(`INSERT INTO catches (user_id, owner_id, species, emoji, weight, poached, laced, packed, status) VALUES (?, ?, 'carp', 'x', 5, 1, 0, 1, 'held')`).run(u.id, u.id);
    return q(f.db, `SELECT id FROM catches WHERE user_id = ? ORDER BY id DESC LIMIT 1`, u.id)[0].id;
  };
  const arrestFor = (u, offense) => {
    const id = q(f.db, `INSERT INTO arrests (user_id, first_name, offense, line_key, created_at, hot_since, can_run) VALUES (?, ?, ?, 'message', ?, ?, 0) RETURNING id`, u.id, u.first_name, offense, nowS(), nowS())[0].id;
    f.db.prepare(`UPDATE warden SET pending_arrest_id = ? WHERE user_id = ?`).run(id, u.id);
    return id;
  };
  const settle = async (u, offense) => {
    const res = await fishing.resolveArrest({ arrestId: arrestFor(u, offense), userId: u.id, choice: "pay" });
    if (!res.ok) throw new Error(`resolveArrest ${res.reason}`);
    return settleArrest(api, storage, CHAT, res.resolution);
  };
  const fishRow = (id) => q(f.db, `SELECT status, laced FROM catches WHERE id = ?`, id)[0];

  const adopted = await pet.adopt({ name: "Rex", species: "dog", emoji: "🐕", rarity: "common", adoptedById: ANN.id, adoptedByName: "Ann", threadId: null });
  const rex = adopted.pet;
  w.setNow(w.now + 25 * 3600 * 1000); // older than 24 h, so a laced fish is allowed
  p.db.prepare(`UPDATE pets SET food = 40, mood = 100, updated_at = ? WHERE id = ?`).run(nowS(), rex.id);

  log("== 1. wrappers: buy, count, use, give back ==");
  await castAs(CAL); // Cal's angler row
  giveBeans(CAL, 500);
  const bought = await storage.buyStoreItem(CHAT, { userId: CAL.id, firstName: "Cal", item: "rat_poison" });
  check(bought.ok === true, "buyStoreItem buys rat poison");
  const n0 = await doses(CAL);
  check(n0 >= 1, `getItemCount sees the doses (${n0})`);
  check((await storage.useStoreItem(CHAT, CAL.id, "rat_poison")) === true && (await doses(CAL)) === n0 - 1, "useStoreItem spends one");
  await storage.giveBackStoreItem(CHAT, CAL.id, "rat_poison");
  check((await doses(CAL)) === n0, "giveBackStoreItem restores it");

  log("== 2. a laced feed on an older pet commits the poisoning crime once ==");
  const lacedId = stashFish(CAL);
  check((await storage.laceFish(CHAT, CAL.id, lacedId)).ok === true && fishRow(lacedId).laced === 1, "laceFish laces the Stash fish");
  const taken = await storage.takeFishById(CHAT, CAL.id, lacedId, `pet:${rex.id}`, "eaten", "poached");
  check(taken.ok && taken.fish.laced === true, "the taken fish is laced");
  const fed = await feedPetFish(storage, CHAT, { petId: rex.id, userId: CAL.id, firstName: "Cal", fish: taken.fish, card: "store" });
  log(`  result ${fed.result} effect ${fed.effect}`);
  check(fed.result === "OK" && fed.effect === "poison", "the pet ate it, effect poison");
  const cal = wardenOf(CAL);
  check(cal.offenses_committed === 1 && cal.last_offense === "poisoning" && cal.heat > 5.9 && cal.hot_until !== null, `Cal is hot with one poisoning (heat ${cal.heat})`);
  const view = await storage.getWardenView(CHAT, CAL.id);
  check(view.watched && view.unlocked, "and wanted");
  check(q(f.db, `SELECT poisons FROM crime_months WHERE user_id = ?`, CAL.id)[0].poisons === 1, "crime_months.poisons is 1: committed once");
  check(q(s.db, `SELECT kind, label FROM store_activity ORDER BY id DESC LIMIT 1`)[0]?.kind === "feed", "a page feed's store activity reads as a plain feed");

  log("== 3. a poisoning bust seizes the Stash and the doses; Cal is feed-banned ==");
  const stashId = stashFish(CAL);
  const dosesBefore = await doses(CAL);
  check(dosesBefore >= 1, "Cal still holds a dose");
  const settled = await settleArrest(api, storage, CHAT, (await (async () => {
    const r = await fishing.resolveArrest({ arrestId: arrestFor(CAL, "poisoning"), userId: CAL.id, choice: "pay" });
    return r.resolution;
  })()));
  check(settled.outcome !== "ran", "the arrest settled with a bust");
  check(fishRow(stashId).status === "seized", "the Stash fish was seized");
  check((await doses(CAL)) === 0, "the doses were seized through seizeItems");
  const calView = await storage.getWardenView(CHAT, CAL.id);
  check(calView.feedBannedUntil !== null && Math.abs(calView.feedBannedUntil - (nowS() + 7 * DAY)) <= 2, "feedBannedUntil is 7 days out");

  log("== 4. a banned feeder's card feed is refused with FEED_BAN_LINE; the fish stays in the bucket ==");
  const legalId = (() => {
    f.db.prepare(`INSERT INTO catches (user_id, owner_id, species, emoji, weight, poached, laced, packed, status) VALUES (?, ?, 'carp', 'x', 5, 0, 0, 1, 'held')`).run(CAL.id, CAL.id);
    return q(f.db, `SELECT id FROM catches WHERE user_id = ? ORDER BY id DESC LIMIT 1`, CAL.id)[0].id;
  })();
  const composer = new PetComposer(storage, w.OWNER);
  const message = { message_id: 4242, date: 0, chat: { id: CHAT, type: "supergroup" }, text: "card" };
  const ctx = new Context({ update_id: 1, callback_query: { id: "cb", from: CAL, chat_instance: "x", data: `pet:feed:${rex.id}:m`, message } }, api, {
    id: 1, is_bot: true, first_name: "bot", username: "bot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false,
  });
  w.popups.length = 0;
  await composer.handleButton(ctx);
  const popup = w.popups[0]?.text ?? null;
  log(`  pop-up: ${popup}`);
  check(/^The warden says no feeding pets until [A-Z][a-z]{2} \d+\.$/.test(popup ?? ""), "the pop-up is FEED_BAN_LINE with the day");
  check(fishRow(legalId).status === "held", "the fish is still in Cal's bucket");
  check(!/poison/i.test(popup ?? ""), "and it doesn't mention poison");
  w.flushPosts();

  log("== 5. a poaching bust doesn't seize doses ==");
  giveBeans(DAN, 500);
  await castAs(DAN);
  await castAs(DAN); // past the license: poached, so Dan has a warden row
  await storage.buyStoreItem(CHAT, { userId: DAN.id, firstName: "Dan", item: "rat_poison" });
  const danDoses = await doses(DAN);
  await settle(DAN, "poaching");
  check(danDoses >= 1 && (await doses(DAN)) === danDoses, `Dan's ${danDoses} dose(s) survive a poaching bust`);
  check((await storage.getWardenView(CHAT, DAN.id)).feedBannedUntil === null, "and there is no feed ban");
  void BOB;
}
