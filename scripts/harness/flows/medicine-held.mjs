// Held medicine: giveMedicine spends a held dose first (nothing charged), buys-and-uses at 🫘50 with none held, spends nothing on a
// healthy pet, and gives the dose back when the cure is refused (a STALE pet). Through POST /app/api/medicine and the card's button.
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

export const name = "medicine-held";

const SRC = fileURLToPath(new URL("../../../src", import.meta.url));

export async function run(w) {
  const { ANN, BOB, CAL, CHAT, TOKEN, storage, pet, p, check, log, nowS, giveBeans, balance, call } = w;
  const { PetComposer } = await import(pathToFileURL(`${SRC}/pet.ts`).href);
  const { Api, Context } = await import(pathToFileURL(createRequire(`${SRC}/warden.ts`).resolve("grammy")).href);
  const composer = new PetComposer(storage, w.OWNER);
  const tap = async (user, data) => {
    const message = { message_id: 4242, date: 0, chat: { id: CHAT, type: "supergroup" }, text: "card" };
    const ctx = new Context({ update_id: 1, callback_query: { id: "cb", from: user, chat_instance: "x", data, message } }, new Api(TOKEN), {
      id: 1, is_bot: true, first_name: "bot", username: "bot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false,
    });
    w.popups.length = 0;
    await composer.handleMedicine(ctx);
    return { posts: w.flushPosts(), popup: w.popups[0]?.text ?? null };
  };
  const adopted = await pet.adopt({ name: "Rex", species: "dog", emoji: "🐕", rarity: "common", adoptedById: ANN.id, adoptedByName: "Ann", threadId: null });
  const rex = adopted.pet;
  const sicken = () => p.db.prepare(`UPDATE pets SET food = 80, mood = 100, sick_until = ?, poison_at = NULL, updated_at = ? WHERE id = ?`).run(nowS() + 12 * 3600, nowS(), rex.id);
  const doses = (u) => storage.getItemCount(CHAT, u.id, "medicine");
  const medicine = (u, petId = rex.id) => call(u, "POST", "/app/api/medicine", { petId }, "store");
  giveBeans(ANN, 500);
  giveBeans(BOB, 500);
  giveBeans(CAL, 500);

  log("== 1. a held dose, through the page ==");
  await storage.buyStoreItem(CHAT, { userId: ANN.id, firstName: "Ann", item: "medicine" });
  await storage.buyStoreItem(CHAT, { userId: ANN.id, firstName: "Ann", item: "medicine" });
  check((await doses(ANN)) === 2, "Ann holds 2 doses");
  sicken();
  const b0 = await balance(ANN);
  const cure = await medicine(ANN);
  log(`  ${JSON.stringify(cure.json)}`);
  check(cure.status === 200 && cure.json.text === "💊 Rex is feeling better." && cure.json.held === 1 && cure.json.heldLine === "1 held", "200, text, held 1, heldLine");
  check(!("balance" in cure.json) && (await balance(ANN)) === b0, "nothing charged, no balance in the answer");
  check((await doses(ANN)) === 1, "one dose spent");

  log("== 2. a healthy pet spends nothing ==");
  const healthy = await medicine(ANN);
  check(healthy.status === 409 && healthy.json.error === "HEALTHY" && (await doses(ANN)) === 1 && (await balance(ANN)) === b0, "409 HEALTHY, dose and beans untouched");
  const healthyCard = await tap(ANN, `pet:med:${rex.id}`);
  check(healthyCard.popup === "Rex doesn't need it." && (await doses(ANN)) === 1, `card: ${healthyCard.popup}, dose untouched`);

  log("== 3. none held: charges 🫘50 ==");
  sicken();
  check((await doses(BOB)) === 0, "Bob holds none");
  const bb0 = await balance(BOB);
  const buyUse = await medicine(BOB);
  check(buyUse.status === 200 && buyUse.json.balance === bb0 - 50 && buyUse.json.held === 0 && buyUse.json.heldLine === null, `charged: ${JSON.stringify(buyUse.json)}`);
  check((await balance(BOB)) === bb0 - 50 && (await doses(BOB)) === 0, "beans down 50, still no doses");

  log("== 4. the card button with a held dose ==");
  sicken();
  const card = await tap(ANN, `pet:med:${rex.id}`);
  log(`  pop-up ${JSON.stringify(card.popup)}`);
  check(card.popup.split("\n")[0] === "💊 Rex is feeling better. (0 left)", `pop-up notes the held count (${card.popup})`);
  check((await doses(ANN)) === 0 && (await balance(ANN)) === b0, "dose spent, nothing charged");
  check(card.posts.some((x) => x.op === "send" && x.text === "💊 Ann gave Rex medicine."), "the cure is posted");
  sicken();
  const cb0 = await balance(CAL);
  const cardPaid = await tap(CAL, `pet:med:${rex.id}`);
  check(cardPaid.popup.split("\n")[0] === "💊 Rex is feeling better." && (await balance(CAL)) === cb0 - 50, `card with none held charges 50 (${cardPaid.popup})`);

  log("== 5. a refused cure (a STALE pet) gives the dose back ==");
  await storage.buyStoreItem(CHAT, { userId: ANN.id, firstName: "Ann", item: "medicine" });
  const a0 = await balance(ANN);
  const stale = await medicine(ANN, 99999);
  check(stale.status === 409 && stale.json.error === "STALE" && (await doses(ANN)) === 1 && (await balance(ANN)) === a0, `STALE: ${stale.status} ${stale.json.error}, dose back, no charge`);
  const staleCard = await tap(ANN, "pet:med:99999");
  check(staleCard.popup === "That pet is no longer with us." && (await doses(ANN)) === 1, "the card's STALE gives the dose back too");
}
