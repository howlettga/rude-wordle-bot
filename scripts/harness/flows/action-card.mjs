// Which card shows what's done in the store page. A pet card's Pick a fish link has origin "pet": a feed or medicine made in
// the page then goes on that pet card (its last-action line), and the latest pet card is edited live. From the /store card
// (origin "store") it goes on the store card's activity line, and the pet card's own line is left alone. The pet card's Feed
// takes the oldest legal fish and names it; an old :s button still feeds; /pet and every card edit record the latest pet card.
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

export const name = "action-card";

const SRC = fileURLToPath(new URL("../../../src", import.meta.url));

export async function run(w) {
  const { ANN, BOB, CAL, DAN, FAY, HAL, CHAT, TOKEN, OWNER, env, storage, pet, p, f, s, q, check, log, nowS, call, giveBeans } = w;
  const HOUR = 3600;
  const DAY = 86400;
  env.BOT_INFO = JSON.stringify({ username: "rude_test_bot" });
  const { PetComposer } = await import(pathToFileURL(`${SRC}/pet.ts`).href);
  const { buildStoreLinks } = await import(pathToFileURL(`${SRC}/store.ts`).href);
  const { verifyStoreLink } = await import(pathToFileURL(`${SRC}/webapp/store-link.ts`).href);
  const { Api, Context } = await import(pathToFileURL(createRequire(`${SRC}/warden.ts`).resolve("grammy")).href);
  const links = buildStoreLinks({ token: TOKEN, botUsername: "rude_test_bot", publicUrl: undefined });
  const composer = new PetComposer(storage, OWNER, links);
  const bot = { id: 1, is_bot: true, first_name: "bot", username: "bot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false };
  let updateId = 1;

  const adopted = await pet.adopt({ name: "Rex", species: "dog", emoji: "🐕", rarity: "common", adoptedById: ANN.id, adoptedByName: "Ann", threadId: null });
  const rex = adopted.pet;
  const row = () => q(p.db, `SELECT * FROM pets WHERE id = ?`, rex.id)[0];
  // The pet is hungry and well, and its 3-hour feed cooldown is long over.
  const rested = () => {
    w.setNow(w.now + 4 * HOUR * 1000);
    p.db.prepare(`UPDATE pets SET food = 30, mood = 100, sick_until = NULL, poison_at = NULL, updated_at = ? WHERE id = ?`).run(nowS(), rex.id);
  };
  const sicken = () => p.db.prepare(`UPDATE pets SET sick_until = ? WHERE id = ?`).run(nowS() + 12 * HOUR, rex.id);
  const casters = new Set();
  const bucketFish = async (u, ageDays, species) => {
    if (!casters.has(u.id)) { casters.add(u.id); await w.castAs(u); } // makes the angler row
    const at = new w.RealDate((nowS() - ageDays * DAY) * 1000).toISOString().replace("T", " ").slice(0, 19);
    f.db.prepare(`INSERT INTO catches (user_id, owner_id, species, emoji, weight, poached, laced, packed, status, caught_at) VALUES (?, ?, ?, '🐟', 5, 0, 0, 1, 'held', ?)`).run(u.id, u.id, species, at);
    return q(f.db, `SELECT id FROM catches WHERE user_id = ? ORDER BY id DESC LIMIT 1`, u.id)[0].id;
  };
  const storeActivity = () => q(s.db, `SELECT kind, first_name, label FROM store_activity ORDER BY id`);
  const edits = (posts, id) => posts.filter((x) => x.op === "edit" && x.other.startsWith(`#${id} `));

  const sendPet = async (user, text) => {
    const message = { message_id: 3000, date: 0, chat: { id: CHAT, type: "supergroup" }, from: user, text, entities: [{ type: "bot_command", offset: 0, length: text.length }] };
    // The handlers are called directly: the composer's middleware needs the conversations plugin, which the harness doesn't install.
    await composer.sendCard(new Context({ update_id: updateId++, message }, new Api(TOKEN), bot));
    return w.flushPosts();
  };
  const tap = async (user, data, messageId) => {
    const message = { message_id: messageId, date: 0, chat: { id: CHAT, type: "supergroup" }, text: "card" };
    w.popups.length = 0;
    const ctx = new Context({ update_id: updateId++, callback_query: { id: String(updateId), from: user, chat_instance: "x", data, message } }, new Api(TOKEN), bot);
    await composer.handleButton(ctx);
    return { posts: w.flushPosts(), popup: w.popups[0]?.text ?? null };
  };
  const page = (user, path, body, origin) => call(user, "POST", path, body, origin);

  log("== 1. /pet records the latest pet card, with its Pick a fish button ==");
  check((await storage.getLatestPetCard(CHAT)) === null, "no pet card is remembered yet");
  const sent = (await sendPet(ANN, "/pet")).find((x) => x.op === "send");
  const card = await storage.getLatestPetCard(CHAT);
  check(!!card && card.messageId >= 7000 && card.threadId === null && card.petId === rex.id, `the card /pet posted is remembered: ${JSON.stringify(card)}`);
  const keyboard = JSON.parse(sent.other).reply_markup.inline_keyboard;
  const labels = keyboard.flat().map((b) => b.text);
  check(JSON.stringify(labels) === JSON.stringify(["🐟 Feed", "🛒 Pick a fish", "🤚 Pet", "🎾 Play"]), `fishing and store on: ${labels.join(" | ")}`);
  const pick = keyboard.flat().find((b) => b.text === "🛒 Pick a fish");
  const startapp = new URL(pick.url).searchParams.get("startapp");
  const verified = await verifyStoreLink(startapp, TOKEN, nowS());
  check(verified.ok && verified.chatId === CHAT && verified.origin === "pet", `the link verifies as origin pet for this chat: ${JSON.stringify(verified)}`);

  log("== 2. the card's Feed takes the oldest legal fish and names it ==");
  // Ann's older fish is the later row, and the heaviest ones are the newer: only caught_at decides.
  await bucketFish(BOB, 3, "pike");
  const oldFish = await bucketFish(BOB, 5, "perch");
  await bucketFish(BOB, 0, "trout");
  rested();
  const fed = await tap(BOB, `pet:feed:${rex.id}`, 8001);
  check(fed.popup === "🍽️ You fed Rex your 5-day-old perch.", `the pop-up names the oldest fish: ${fed.popup}`);
  check(q(f.db, `SELECT status, used_for FROM catches WHERE id = ?`, oldFish)[0].status === "eaten", "the 5-day-old perch was eaten");
  check(row().last_action_by === "Bob" && row().last_fed_by === "Bob", "the pet card's line is Bob's feed");
  const mine = await storage.getLatestPetCard(CHAT);
  check(mine.messageId === 8001 && mine.petId === rex.id, `the card that was tapped is now the latest: ${JSON.stringify(mine)}`);
  check(edits(fed.posts, 8001).length === 1, "the tapped card was edited");

  log("== 3. a fish caught today reads as caught today; an old :s button still feeds ==");
  rested();
  const sizeButton = await tap(BOB, `pet:feed:${rex.id}:s`, 8002);
  check(sizeButton.popup === "🍽️ You fed Rex your 3-day-old pike.", `the :s button feeds the oldest left: ${sizeButton.popup}`);
  rested();
  const todays = await tap(BOB, `pet:feed:${rex.id}:l`, 8003);
  check(todays.popup === "🍽️ You fed Rex your trout, caught today.", `the :l button, caught today: ${todays.popup}`);
  rested();
  const empty = await tap(HAL, `pet:feed:${rex.id}`, 8003); // Hal has caught nothing
  check(/don't have any fish/.test(empty.popup ?? ""), `an empty bucket gets the no-fish pop-up: ${empty.popup}`);

  log("== 4. a page feed opened from the pet card shows on the pet card ==");
  await storage.recordStoreCard(CHAT, 5555, null); // the /store card, so we can see it left alone
  const activity0 = storeActivity().length;
  await tap(ANN, `pet:pet:${rex.id}`, 8100); // the card Ann is looking at
  rested();
  w.flushPosts();
  const fishA = await bucketFish(CAL, 0, "carp");
  const feedPet = await page(CAL, "/app/api/feed", { fishId: fishA, petId: rex.id }, "pet");
  const postsA = w.flushPosts();
  check(feedPet.status === 200, `the page feed worked (${feedPet.status})`);
  check(row().last_action_by === "Cal" && row().last_action === "fed", "the pet's last action shows Cal");
  check(storeActivity().length === activity0, "nothing new in the store activity");
  const petEdit = edits(postsA, 8100);
  check(petEdit.length === 1 && petEdit[0].text.includes("Cal"), `the latest pet card (8100) was edited with the new line (${petEdit.length} edit)`);
  check(edits(postsA, 5555).length === 0, "the store card was not edited");
  check(petEdit[0]?.other.includes("rude_test_bot"), "the edited card carries a fresh Pick a fish link");

  log("== 5. a page feed opened from the store card shows on the store card ==");
  rested();
  const lastBy = row().last_action_by;
  const lastAction = row().last_action;
  const fishB = await bucketFish(DAN, 0, "carp");
  const feedStore = await page(DAN, "/app/api/feed", { fishId: fishB, petId: rex.id }, "store");
  const postsB = w.flushPosts();
  check(feedStore.status === 200, `the page feed worked (${feedStore.status})`);
  const act = storeActivity();
  check(act.length === activity0 + 1 && act.at(-1).kind === "feed" && act.at(-1).first_name === "Dan" && act.at(-1).label === "Rex", "store activity gains Dan's feed");
  check(row().last_action_by === lastBy && row().last_action === lastAction, "the pet's last-action display is unchanged");
  check(row().last_fed_by === "Dan" && row().food > 30, `its facts are updated (last_fed_by ${row().last_fed_by}, food ${row().food})`);
  check(edits(postsB, 5555).length === 1 && edits(postsB, 8100).length === 0, "the store card was edited, the pet card was not");

  log("== 6. medicine, from each origin ==");
  giveBeans(FAY, 1000);
  giveBeans(HAL, 1000);
  rested();
  sicken();
  const activity1 = storeActivity().length;
  const medPet = await page(FAY, "/app/api/medicine", { petId: rex.id }, "pet");
  const postsC = w.flushPosts();
  check(medPet.status === 200, `medicine from the pet card's page worked (${medPet.status})`);
  check(row().last_action === "medicated" && row().last_action_by === "Fay", "the pet's last action shows Fay's medicine");
  check(storeActivity().length === activity1, "no store activity for it");
  const medEdit = edits(postsC, 8100);
  check(medEdit.length === 1 && medEdit[0].text.includes("Fay"), "the latest pet card was edited with Fay's medicine");
  check(edits(postsC, 5555).length === 0, "the store card was not edited");

  sicken();
  const byBefore = row().last_action_by;
  const medStore = await page(HAL, "/app/api/medicine", { petId: rex.id }, "store");
  const postsD = w.flushPosts();
  check(medStore.status === 200, `medicine from the store card's page worked (${medStore.status})`);
  check(storeActivity().length === activity1 + 1 && storeActivity().at(-1).kind === "medicine" && storeActivity().at(-1).first_name === "Hal", "store activity gains Hal's medicine");
  check(row().last_action_by === byBefore && row().sick_until === null, "the pet's display is unchanged and it is cured");
  check(edits(postsD, 5555).length === 1 && edits(postsD, 8100).length === 0, "the store card was edited, the pet card was not");

  log("== 7. the page knows its origin ==");
  const st = await call(ANN, "GET", "/app/api/state", undefined, "pet");
  const st2 = await call(ANN, "GET", "/app/api/state", undefined, "store");
  check(st.json.origin === "pet" && st2.json.origin === "store", `state.origin: ${st.json.origin}, ${st2.json.origin}`);
}
