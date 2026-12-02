// Pet status in the Pet DO: a rotten feed makes the pet sick, a page feed writes the facts but not the card's line, a laced
// feed poisons (refused for a pet under 24 h), medicine, and a poisoned pet's death with its poisoners. Goes through the
// Pet DO directly (the Worker glue is another package's): the fish's freshness and laced mark are handed in as the glue will.
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

export const name = "pets";

const SRC = fileURLToPath(new URL("../../../src", import.meta.url));

export async function run(w) {
  const { ANN, BOB, CAL, DAN, FAY, GUS, HAL, IVY, pet, p, q, check, log, nowS } = w;
  const HOUR = 3600 * 1000;
  const fresh = { freshness: { band: "fresh", value: 1 }, laced: false };
  const rotten = { freshness: { band: "rotten", value: 0 }, laced: false };
  const laced = { freshness: { band: "fresh", value: 1 }, laced: true };
  const feed = (u, fish, card = "pet", feedAmount = 10) =>
    pet.interact({ petId: rex.id, action: "feed", userId: u.id, firstName: u.first_name, feedAmount, fish, card });
  const medicate = (u, card = "pet") => pet.medicate({ petId: rex.id, userId: u.id, firstName: u.first_name, card });
  const row = () => q(p.db, `SELECT * FROM pets WHERE id = ?`, rex.id)[0];
  const poisonings = () => q(p.db, `SELECT user_id, first_name, at, outcome FROM poisonings WHERE pet_id = ? ORDER BY id`, rex.id);
  const look = async () => (await pet.lookup()).pets[0];
  const at = (hours) => w.setNow(t0 + hours * HOUR);

  check(q(p.db, `SELECT MAX(id) AS v FROM _schema_migrations`)[0].v === 9, "the Pet DO is at migration 9");
  const t0 = w.now;
  const adopted = await pet.adopt({ name: "Rex", species: "dog", emoji: "🐕", rarity: "common", adoptedById: ANN.id, adoptedByName: "Ann", threadId: null });
  const rex = adopted.pet;
  check(adopted.ok && rex.status === "healthy", "Rex is adopted, healthy");

  log("== 1. a laced fish for a 5-hour-old pet is refused ==");
  at(5);
  const young = await feed(CAL, laced);
  check(young.result === "TOO_YOUNG", `a laced feed at 5 h old: ${young.result}`);
  check(poisonings().length === 0 && row().poison_at === null, "no poisoning, no poison_at");
  check(q(p.db, `SELECT * FROM caretakers WHERE user_id = ?`, CAL.id).length === 0, "no caretakers row: Cal isn't on cooldown");

  log("== 2. a rotten fish: sick for 12 h, no food ==");
  at(10);
  const before = (await look()).food;
  const sick = await feed(ANN, rotten);
  log(`  food ${before.toFixed(2)} -> ${sick.pet?.food.toFixed(2)}, sick_until ${row().sick_until} (now ${nowS()})`);
  check(sick.result === "OK" && sick.effect === "sick", `the rotten feed is OK with effect "sick" (${sick.result}, ${sick.effect})`);
  check(sick.pet.food === before, "food is unchanged");
  check(sick.pet.status === "sick" && row().sick_until === nowS() + 12 * 3600, "the pet is sick, sick_until 12 h from the feed");
  check(sick.pet.lastAction?.kind === "fed" && sick.pet.lastAction.by === "Ann", "a card feed is the card's last action");

  log("== 3. a page feed: the facts, not the card's line ==");
  const page = await feed(BOB, fresh, "store");
  check(page.result === "OK" && page.effect === "normal", `Bob's page feed is OK (${page.result}, ${page.effect})`);
  check(Math.abs(page.pet.food - (before + 10)) < 1e-9, "it added the food");
  check(page.pet.lastAction?.kind === "fed" && page.pet.lastAction.by === "Ann", "lastAction is still Ann's card feed");
  check(row().last_fed_by === "Bob" && row().last_fed_at === nowS(), "last_fed_by / last_fed_at are Bob, now");
  check(q(p.db, `SELECT feeds, last_fed_at FROM caretakers WHERE user_id = ?`, BOB.id)[0]?.feeds === 1, "Bob's caretakers row counts the feed");
  const again = await feed(BOB, fresh, "store");
  check(again.result === "COOLDOWN", `Bob feeding again: ${again.result}`);

  at(21.9);
  check((await look()).status === "sick", "still sick 11.9 h after the rotten feed");
  at(22.1);
  check((await look()).status === "healthy" && row().sick_until === null, "healthy 12.1 h after, and the settle cleared sick_until");
  const healthy = await medicate(DAN);
  check(healthy.result === "HEALTHY", `medicine for a healthy pet: ${healthy.result}`);

  log("== 4. a laced fish for an older pet: poisoned 1 to 4 h later ==");
  at(30);
  w.setRand(() => 0.5); // onset 2.5 h
  const poison = await feed(CAL, laced);
  const poisonAt = row().poison_at;
  log(`  poison_at ${poisonAt} = now + ${((poisonAt - nowS()) / 3600).toFixed(2)} h`);
  check(poison.result === "OK" && poison.effect === "poison", `the laced feed is OK with effect "poison" (${poison.result}, ${poison.effect})`);
  check(poison.pet.status === "healthy", "the pet still looks healthy right after");
  check(poisonAt >= nowS() + 3600 && poisonAt <= nowS() + 4 * 3600, "poison_at is 1 to 4 h after the feed");
  const open = poisonings();
  check(open.length === 1 && open[0].user_id === CAL.id && open[0].at === nowS() && open[0].outcome === null, "one open poisonings row for Cal");
  at(31);
  const pending = await medicate(DAN);
  check(pending.result === "HEALTHY" && row().poison_at === poisonAt, "medicine while the poison is taking hold: HEALTHY, poison_at kept");
  at(34.5);
  check((await look()).status === "poisoned", "poisoned 4.5 h after the feed");

  log("== 5. medicine cures the poison and names the poisoner ==");
  const lastBefore = row().last_action_by;
  const cured = await medicate(DAN, "store");
  check(cured.result === "CURED" && cured.was === "poisoned", `medicine: ${cured.result}, was ${cured.was}`);
  check(cured.poisoners?.length === 1 && cured.poisoners[0].userId === CAL.id && cured.poisoners[0].firstName === "Cal", "poisoners: [Cal]");
  check(row().poison_at === null && row().sick_until === null && cured.pet.status === "healthy", "both times cleared, healthy");
  check(poisonings()[0].outcome === "cured", "the poisoning is 'cured'");
  check(row().last_action_by === lastBefore && row().last_action !== "medicated", "a page medicine leaves the card's last action alone");

  log("== 6. an unfed poisoned pet dies about 22 h after it takes hold ==");
  at(40);
  p.db.prepare(`UPDATE pets SET food = 80, mood = 100, updated_at = ? WHERE id = ?`).run(nowS(), rex.id);
  const full = await feed(GUS, laced, "pet", 20);
  check(full.result === "OK" && full.effect === "poison" && full.pet.food === 100, "Gus feeds a laced fish to a full 100");
  const takesHold = row().poison_at;
  let eulogy = null;
  for (let h = 41; h < 80 && !eulogy; h++) {
    at(h);
    eulogy = (await pet.lookup()).eulogies[0] ?? null;
  }
  const hours = eulogy ? (eulogy.diedAt - takesHold) / 3600 : NaN;
  log(`  died ${hours.toFixed(2)} h after the poison took hold (${((takesHold - t0 / 1000) / 3600).toFixed(2)} h in)`);
  check(eulogy?.cause === "poisoned", `the cause is poisoned (${eulogy?.cause})`);
  check(hours > 20 && hours < 23, `it died about 22 h after the poison took hold (${hours.toFixed(2)} h)`);
  check(poisonings()[1]?.outcome === "died" && poisonings()[0].outcome === "cured", "Gus's poisoning is 'died'; Cal's stays 'cured'");
  check(eulogy?.poisonedBy?.length === 1 && eulogy.poisonedBy[0].userId === GUS.id, "eulogy.poisonedBy is [Gus]");

  log("== 7. revive clears the timeline; an overfed feed does nothing ==");
  const back = await pet.revive();
  check(back?.status === "healthy" && row().poison_at === null && row().sick_until === null, "revive: healthy, both times cleared");
  const threw = await feed(ANN, rotten);
  check(threw.result === "OVERFED" && threw.effect === "normal" && row().sick_until === null, "a rotten fish into a full pet: OVERFED, effect normal, not sick");
  const threw2 = await feed(BOB, laced);
  check(threw2.result === "OVERFED" && threw2.effect === "normal" && row().poison_at === null && poisonings().length === 2, "a laced fish into a full pet: OVERFED, no poison, no poisonings row");

  log("== 8. card medicine for a sick pet ==");
  w.setNow(w.now + 10 * HOUR);
  await feed(CAL, rotten);
  check((await look()).status === "sick", "Cal's rotten fish makes it sick");
  const card = await medicate(DAN);
  check(card.result === "CURED" && card.was === "sick" && card.poisoners.length === 0, `card medicine: ${card.result}, was ${card.was}, no poisoners`);
  check(card.pet.lastAction?.kind === "medicated" && card.pet.lastAction.by === "Dan" && row().sick_until === null, "the card's last action is Dan's medicine, sick_until cleared");

  // ---- The Worker glue, end to end: the real PetComposer buttons, feedPetFish and giveMedicine on the real DOs ----
  const { PetComposer, feedPetFish, giveMedicine, postPetEulogies } = await import(pathToFileURL(`${SRC}/pet.ts`).href);
  const { Api, Context } = await import(pathToFileURL(createRequire(`${SRC}/warden.ts`).resolve("grammy")).href).then((m) => m);
  const { CHAT, TOKEN, storage, s: storeSql } = w;
  const composer = new PetComposer(storage, w.OWNER);
  const DAY_MS = 24 * HOUR;
  const tap = async (user, data) => {
    const message = { message_id: 4242, date: 0, chat: { id: CHAT, type: "supergroup" }, text: "card" };
    const ctx = new Context({ update_id: 1, callback_query: { id: "cb", from: user, chat_instance: "x", data, message } }, new Api(TOKEN), {
      id: 1, is_bot: true, first_name: "bot", username: "bot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false,
    });
    w.popups.length = 0;
    if (data.startsWith("pet:med:")) await composer.handleMedicine(ctx);
    else await composer.handleButton(ctx);
    return { posts: w.flushPosts(), popup: w.popups[0]?.text ?? null };
  };
  const activity = () => q(storeSql.db, `SELECT kind, first_name, label FROM store_activity ORDER BY id`);
  const catchFish = async (u, ageDays) => {
    for (let i = 0; i < 20; i++) {
      w.setNow(w.now + 2 * HOUR);
      const r = await w.castAs(u);
      if (r.ok && r.kind === "fish") {
        const when = new Date(w.now - ageDays * DAY_MS).toISOString().replace("T", " ").slice(0, 19);
        w.f.db.prepare(`UPDATE catches SET caught_at = ? WHERE id = ?`).run(when, r.catchId);
        return r.catchId;
      }
    }
    throw new Error("no fish");
  };
  w.setRand(() => 0.5);
  // Rex is healthy and hungry; spoilage began 30 days back, so a fish 10 days old is rotten.
  p.db.prepare(`UPDATE pets SET food = 40, mood = 100, sick_until = NULL, poison_at = NULL, updated_at = ? WHERE id = ?`).run(nowS(), rex.id);
  storeSql.db.prepare(`UPDATE store_settings SET spoilage_since = ?`).run(nowS() - 30 * 86400);

  log("== 9. a card feed of a rotten fish ==");
  await catchFish(FAY, 10);
  const activityBefore = activity().length;
  const rottenFeed = await tap(FAY, `pet:feed:${rex.id}:m`);
  log(`  pop-up ${JSON.stringify(rottenFeed.popup)}`);
  check(/^🤢 You fed Rex a rotten [\w -]+\.$/.test(rottenFeed.popup.split("\n")[0]), `the rotten pop-up (${rottenFeed.popup})`);
  const edited = rottenFeed.posts.find((x) => x.op === "edit");
  check(!!edited && edited.text.includes("🤢 Sick") && !edited.text.toLowerCase().includes("poison"), "the card shows 🤢 Sick");
  check(rottenFeed.posts.every((x) => x.op === "edit"), "nothing is posted but the card edit");
  check(activity().length === activityBefore, "a card feed records no store activity");
  check(edited?.other.includes("pet:med:"), "the sick card offers 💊 Give medicine");

  log("== 10. a page feed records the store activity ==");
  const hold = await catchFish(HAL, 0);
  const fish = await storage.takeFish(CHAT, HAL.id, "oldest", `pet:${rex.id}`, "eaten", "legal");
  check(!!fish, "Hal has a fish to feed");
  const lastActionBefore = row().last_action_by;
  const pageFeed = await feedPetFish(storage, CHAT, { petId: rex.id, userId: HAL.id, firstName: "Hal", fish, card: "store" });
  check(pageFeed.result === "OK", `the page feed is OK (${pageFeed.result})`);
  check(activity().length === activityBefore + 1 && activity().at(-1).kind === "feed" && activity().at(-1).label === "Rex", "the store activity is { feed, Rex }");
  check(row().last_action_by === lastActionBefore && row().last_fed_by === "Hal", "the pet card's line is untouched, last_fed_by is Hal");
  void hold;

  log("== 11. card medicine charges, cures, posts and edits ==");
  w.giveBeans(DAN, 200);
  const bal0 = await w.balance(DAN);
  const med = await tap(DAN, `pet:med:${rex.id}`);
  const bal1 = await w.balance(DAN);
  log(`  pop-up ${JSON.stringify(med.popup)}; balance ${bal0} -> ${bal1}`);
  check(bal0 - bal1 === 50, `medicine charged 🫘50 (${bal0} -> ${bal1})`);
  check(med.popup.split("\n")[0] === "💊 Rex is feeling better.", `the cure pop-up (${med.popup})`);
  check(med.posts.some((x) => x.op === "send" && x.text === "💊 Dan gave Rex medicine."), "posted '💊 Dan gave Rex medicine.'");
  check(med.posts.filter((x) => x.op === "send").every((x) => !/sick|poison|rotten/i.test(x.text)), "the post says nothing of what was wrong");
  const cardAfter = med.posts.find((x) => x.op === "edit");
  check(!!cardAfter && !cardAfter.text.includes("Sick") && cardAfter.text.includes("💊 Dan gave Rex medicine."), "the card is edited: no longer sick, shows Dan's medicine");
  check(activity().length === activityBefore + 1, "a card medicine records no store activity");

  log("== 12. medicine for a healthy pet charges nothing ==");
  const again2 = await tap(DAN, `pet:med:${rex.id}`);
  check((await w.balance(DAN)) === bal1, "no charge");
  check(again2.popup === "Rex doesn't need it.", `the pop-up (${again2.popup})`);
  check(again2.posts.every((x) => x.op !== "send"), "nothing posted");
  const pageMed = await giveMedicine(new Api(TOKEN), storage, CHAT, { petId: rex.id, userId: DAN.id, firstName: "Dan", card: "store" });
  check(pageMed.kind === "HEALTHY" && (await w.balance(DAN)) === bal1, "a page medicine for a healthy pet: HEALTHY, refunded");
  w.giveBeans(BOB, 10);
  const poor = await tap(BOB, `pet:med:${rex.id}`);
  check(poor.popup === "Medicine costs 🫘50. You have 🫘10." || /^Medicine costs/.test(poor.popup ?? ""), `a short purse: ${poor.popup}`);

  log("== 13. a poisoned pet's eulogy names no feeder ==");
  p.db.prepare(`UPDATE pets SET food = 80, mood = 100, updated_at = ? WHERE id = ?`).run(nowS(), rex.id);
  const lacedFeed = await feed(IVY, laced);
  check(lacedFeed.result === "OK" && lacedFeed.effect === "poison", "Ivy feeds a laced fish");
  let dead = null;
  for (let h = 1; h < 80 && !dead; h++) {
    w.setNow(w.now + HOUR);
    dead = (await pet.lookup()).eulogies[0] ?? null;
  }
  check(dead?.cause === "poisoned", `Rex died poisoned (${dead?.cause})`);
  w.flushPosts();
  await postPetEulogies(new Api(TOKEN), storage, CHAT, [dead]);
  const eulogyPost = w.flushPosts().find((x) => x.op === "send");
  log(`  ${eulogyPost?.text.replace(/\n/g, " | ")}`);
  check(/died\. The vet found rat poison\./.test(eulogyPost?.text ?? ""), "the poisoned headline");
  check(!/Last fed|petted|Ivy|Gus|Cal|Hal/.test(eulogyPost?.text ?? ""), "no last-fed, petted or feeder line");
}
