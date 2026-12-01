// Held goods in the Store DO (rat poison): the weekly limit, the debit, use / give back / seize, and no card line.
export const name = "items";

export async function run(w) {
  const { ANN, store, s, q, check, log, giveBeans, setNow } = w;
  const CHAT = w.CHAT;
  const buy = () => store.buyItem({ chatId: CHAT, userId: ANN.id, firstName: "Ann", item: "rat_poison" });
  const rows = () => q(s.db, `SELECT COUNT(*) AS n FROM store_activity`)[0].n;

  check(q(s.db, `SELECT MAX(id) AS v FROM _schema_migrations`)[0].v >= 13, "the Store DO is at migration 13 or later");
  log("== broke ==");
  giveBeans(ANN, 5);
  let r = await buy();
  check(!r.ok && r.reason === "CANT_AFFORD" && r.price === 20, `CANT_AFFORD: ${JSON.stringify(r)}`);
  check((await store.itemCount(ANN.id, "rat_poison")) === 0, "no dose from a failed buy");
  check((await store.useItem(ANN.id, "rat_poison")) === false, "useItem with no dose is false");

  log("== buy, then the limit ==");
  giveBeans(ANN, 100);
  const t0 = w.nowS();
  const before = await w.balance(ANN);
  r = await buy();
  check(r.ok && r.count === 1 && r.price === 20 && r.name === "Rat poison", `a buy: ${JSON.stringify(r)}`);
  check((await w.balance(ANN)) === before - 20, "20 beans debited");
  const led = q(s.db, `SELECT reason, source, delta FROM ledger WHERE user_id = ? ORDER BY id DESC LIMIT 1`, ANN.id)[0];
  check(led.reason === "buy" && led.source === "rat_poison" && led.delta === -20, `ledger row: ${JSON.stringify(led)}`);
  setNow(w.now + 6 * 86400 * 1000);
  r = await buy();
  check(!r.ok && r.reason === "LIMIT" && r.availableAt === t0 + 7 * 86400, `a second buy on day 6: ${JSON.stringify(r)}`);
  check((await store.itemCount(ANN.id, "rat_poison")) === 1, "still one dose");

  log("== day 8 ==");
  setNow(w.now + 2 * 86400 * 1000);
  r = await buy();
  check(r.ok && r.count === 2, `a buy on day 8: ${JSON.stringify(r)}`);

  log("== use, give back, seize ==");
  check((await store.useItem(ANN.id, "rat_poison")) === true && (await store.itemCount(ANN.id, "rat_poison")) === 1, "useItem takes a dose");
  await store.giveItemBack(ANN.id, "rat_poison");
  check((await store.itemCount(ANN.id, "rat_poison")) === 2, "giveItemBack restores the dose");
  check((await store.seizeItems(ANN.id, "rat_poison")) === 2, "seizeItems returns 2");
  check((await store.itemCount(ANN.id, "rat_poison")) === 0, "seized to zero");
  check((await store.seizeItems(ANN.id, "rat_poison")) === 0, "seizing nothing returns 0");
  check(rows() === 0, "no store_activity row written");
}
