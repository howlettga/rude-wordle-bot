// The impound lot: a bust after the first tows all of someone's gear (every line works as tier 0) until one release fee, set at the bust, is paid
// on the store page (or the owner pardons them). Also the fine's shares: poached and stolen fish fenced each count at half. Real DOs, the real
// settleArrest, WardenComposer and PardonComposer.
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

export const name = "impound";

const SRC = fileURLToPath(new URL("../../../src", import.meta.url));

export async function run(w) {
  const { ANN, BOB, CAL, DAN, HAL, CHAT, OWNER, TOKEN, storage, store, fishing, f, s, q, check, log, nowS, call, castAs, giveBeans, balance, flushPosts, tapButton } = w;
  w.setRand(() => 0.5);
  const { settleArrest, PardonComposer } = await import(pathToFileURL(`${SRC}/warden.ts`).href);
  const { Api, Context } = await import(pathToFileURL(createRequire(`${SRC}/warden.ts`).resolve("grammy")).href);
  const api = new Api(TOKEN);
  const state = async (u) => (await call(u, "GET", "/app/api/state", undefined, "store")).json;
  const lot = (u) => q(s.db, `SELECT * FROM impound WHERE user_id = ?`, u.id)[0] ?? null;
  const coolerRows = (u) => q(s.db, `SELECT tier FROM cooler_log WHERE user_id = ? ORDER BY since, id`, u.id).map((r) => r.tier);
  const setBalance = (u, n) => s.db.prepare(`INSERT INTO wallets (user_id, first_name, balance) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET balance = excluded.balance`).run(u.id, u.first_name, n);
  const buy = async (u, item) => store.buyGear({ chatId: CHAT, userId: u.id, firstName: u.first_name, item });
  let nextMessage = 5000; // a posted arrest message, so settleArrest edits it as it would for real
  const openArrest = (u, messageId = nextMessage++) => {
    const id = q(f.db, `INSERT INTO arrests (user_id, first_name, offense, line_key, created_at, hot_since, can_run, message_id) VALUES (?, ?, 'poaching', 'message', ?, ?, 0, ?) RETURNING id`, u.id, u.first_name, nowS(), nowS(), messageId)[0].id;
    f.db.prepare(`UPDATE warden SET pending_arrest_id = ? WHERE user_id = ?`).run(id, u.id);
    return id;
  };
  const bust = async (u) => {
    const res = await fishing.resolveArrest({ arrestId: openArrest(u), userId: u.id, choice: "pay" });
    const settled = await settleArrest(api, storage, CHAT, res.resolution);
    flushPosts();
    return { res: res.resolution, settled };
  };
  const owner = { id: OWNER, is_bot: false, first_name: "Owner" };
  const bot = { id: 1, is_bot: true, first_name: "bot", username: "bot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false };
  let updateId = 6000;
  const pardonAs = async (replyTo) => {
    const message = {
      message_id: 900 + updateId, date: 0, chat: { id: CHAT, type: "supergroup" }, from: owner, text: "/pardon", entities: [{ type: "bot_command", offset: 0, length: 7 }],
      reply_to_message: { message_id: 1, date: 0, chat: { id: CHAT, type: "supergroup" }, from: replyTo, text: "hi" },
    };
    await new PardonComposer(storage, OWNER).middleware()(new Context({ update_id: updateId++, message }, new Api(TOKEN), bot), async () => {});
    return flushPosts();
  };

  for (const u of [ANN, BOB, CAL, DAN, HAL]) {
    f.db.prepare(`INSERT INTO warden (user_id, first_name, offenses_committed) VALUES (?, ?, 1) ON CONFLICT(user_id) DO NOTHING`).run(u.id, u.first_name);
  }
  // A prior bust, as of now, for the ones whose first bust here should already be a repeat (Cal's fee, Bob's tier-0 gear).
  const givePrior = (u) => f.db.prepare(`UPDATE warden SET priors = 1, priors_at = ? WHERE user_id = ?`).run(nowS(), u.id);
  await castAs(ANN);

  log("== 1. Ann has a Fishing license, a Carbon rod and a Cooler (650 listed); her first bust tows nothing ==");
  giveBeans(ANN, 5000);
  for (const item of ["license", "rod", "rod", "cooler"]) {
    const r = await buy(ANN, item);
    check(r.kind === "BOUGHT", `Ann bought ${item}`);
  }
  setBalance(ANN, 1000);
  check(JSON.stringify(await storage.getGear(CHAT, ANN.id)).includes('"license":1') && (await storage.getGear(CHAT, ANN.id)).rod === 2, "Ann owns license 1, rod 2, cooler 1");
  check(coolerRows(ANN).join() === "1", `the cooler timeline starts at tier 1 (${coolerRows(ANN)})`);
  const first = await tapButton(ANN, `warden:${openArrest(ANN, 4141)}:pay`, { id: 4141, text: "The warden is here.\n\nPay up or run." });
  check(lot(ANN) === null && (await storage.getGear(CHAT, ANN.id)).rod === 2, `a first bust: nothing impounded, the gear still works (${JSON.stringify(lot(ANN))})`);
  check(!String(first.popup).includes("towed") && !first.posts.some((p) => p.text?.includes("towed")), `no towed pop-up or penalty line (${JSON.stringify(first.popup)})`);
  check(coolerRows(ANN).join() === "1", "no tier 0 row on the cooler timeline");

  log("== 1b. her second bust tows it all: 10% of 650 ==");
  const arrestId = openArrest(ANN, 4242);
  const tap = await tapButton(ANN, `warden:${arrestId}:pay`, { id: 4242, text: "The warden is here.\n\nPay up or run." });
  check(lot(ANN)?.fee === 65, `the fee is 10% of 650: 🫘65 (${JSON.stringify(lot(ANN))})`);
  check(tap.popup?.includes("🚚 Your gear got towed. Get it back at the store for 🫘65."), `the private pop-up says so (${JSON.stringify(tap.popup)})`);
  check(tap.posts.some((p) => p.op === "edit" && p.text.includes("🚚 Ann's gear got towed.")), "the arrest message's penalty line says the gear got towed");
  const g1 = await storage.getGear(CHAT, ANN.id);
  check(g1.rod === 0 && g1.boat === 0 && g1.license === 0 && g1.cooler === 0, "the effective gear is all tier 0");
  const stored = q(s.db, `SELECT rod, license, cooler FROM gear WHERE user_id = ?`, ANN.id)[0];
  check(stored.rod === 2 && stored.license === 1 && stored.cooler === 1, "the owned tiers stay stored");
  check(coolerRows(ANN).join() === "1,0", `a cooler_log row at tier 0 (${coolerRows(ANN)})`);
  const st1 = await state(ANN);
  check(st1.status.includes("🔒 Your gear is in the impound lot."), `the page has the status line (${JSON.stringify(st1.status)})`);
  check(st1.impound?.fee === 65 && st1.impound.title === "Impound lot" && st1.impound.sub === "All your gear works as basic until you pay" && st1.impound.emoji === "🚚", `and the impound row (${JSON.stringify(st1.impound)})`);
  check(st1.gear.every((g) => g.next === null && g.sub === "Impounded"), "every gear row is Impounded, with no upgrade");
  check(st1.gear.find((g) => g.line === "rod").current === "Carbon rod" && st1.gear.find((g) => g.line === "license").current === "Fishing license", "each row names its owned tier");
  check(st1.license.casts === 1, `legal casts are the effective 1 (${st1.license.casts})`);
  const refused = await call(ANN, "POST", "/app/api/buy", { item: "boat" }, "store");
  check(refused.status === 409 && refused.json.error === "IMPOUNDED", `a gear buy is refused IMPOUNDED (${refused.status} ${refused.json.error})`);
  const tapped = await store.tapGear({ chatId: CHAT, userId: ANN.id, firstName: "Ann", item: "rod" });
  check(tapped.kind === "IMPOUNDED", "the card's rod button is refused too");

  log("== 2. a third bust raises the fee to 15% of the same gear, not 65 + 98 ==");
  const third = await bust(ANN);
  check(third.res.priors === 2 && third.settled.impound?.fee === 98 && lot(ANN).fee === 98, `fee 15% of 650 = 98 (${JSON.stringify(lot(ANN))}, p ${third.res.priors})`);
  check(coolerRows(ANN).join() === "1,0", "no second tier 0 row on the cooler timeline");

  log("== 3. releasing with too few beans changes nothing ==");
  setBalance(ANN, 50);
  const broke = await call(ANN, "POST", "/app/api/impound", {}, "store");
  check(broke.status === 409 && broke.json.error === "CANT_AFFORD", `CANT_AFFORD (${broke.status} ${broke.json.error})`);
  check((await balance(ANN)) === 50 && lot(ANN)?.fee === 98 && (await storage.getGear(CHAT, ANN.id)).rod === 0, "no beans taken, still impounded");
  check(q(s.db, `SELECT 1 FROM ledger WHERE source = 'impound'`).length === 0, "no ledger row");

  log("== 4. releasing with enough beans ==");
  setBalance(ANN, 500);
  const freed = await call(ANN, "POST", "/app/api/impound", {}, "store");
  check(freed.status === 200 && freed.json.text === "🔓 Your gear is back." && freed.json.balance === 402, `200, 🫘98 charged (${JSON.stringify(freed.json)})`);
  const ledger = q(s.db, `SELECT delta, reason, source FROM ledger WHERE source = 'impound'`);
  check(ledger.length === 1 && ledger[0].delta === -98 && ledger[0].reason === "buy", `the ledger row (${JSON.stringify(ledger)})`);
  const g2 = await storage.getGear(CHAT, ANN.id);
  check(g2.rod === 2 && g2.license === 1 && g2.cooler === 1, "the gear is back at its owned tiers");
  check(coolerRows(ANN).join() === "1,0,1", `the cooler row is back at tier 1 (${coolerRows(ANN)})`);
  check(lot(ANN) === null, "the impound row is gone");
  const act = (await storage.getStoreCard(CHAT)).lastActivity;
  check(act?.kind === "impound" && act.firstName === "Ann", `the store activity line (${JSON.stringify(act)})`);
  const { renderStoreCard } = await import(pathToFileURL(`${SRC}/store.ts`).href);
  check(/🚚 Ann got their gear out of impound/.test(renderStoreCard(await storage.getStoreCard(CHAT), true).text), "and renders on the card");
  const st2 = await state(ANN);
  check(!st2.status.includes("🔒 Your gear is in the impound lot.") && st2.impound === null, "the status line and the row are gone");
  check(st2.status.some((l) => l.includes("suspended")), "(the suspension is separate, and stays)");
  const again = await call(ANN, "POST", "/app/api/impound", {}, "store");
  check(again.status === 409 && again.json.error === "NOT_IMPOUNDED", "releasing again is refused");
  check((await call(ANN, "POST", "/app/api/buy", { item: "boat" }, "store")).status === 200, "and Ann can buy gear again");

  log("== 5. settling the same arrest twice impounds once ==");
  giveBeans(CAL, 100);
  await buy(CAL, "rod"); // Fiberglass, 40 listed: with one prior, a fee of 4
  givePrior(CAL);
  const calRes = await fishing.resolveArrest({ arrestId: openArrest(CAL), userId: CAL.id, choice: "pay" });
  await settleArrest(api, storage, CHAT, calRes.resolution);
  await settleArrest(api, storage, CHAT, calRes.resolution);
  flushPosts();
  check(lot(CAL)?.fee === 4 && q(s.db, `SELECT * FROM impound_arrests WHERE arrest_id = ?`, calRes.resolution.arrestId).length === 1, `one impound, fee 4 (${JSON.stringify(lot(CAL))})`);
  const replay = await store.impound({ userId: CAL.id, arrestId: calRes.resolution.arrestId, priors: 3 });
  check(replay.fee === 4 && lot(CAL).fee === 4, "a replay with another p changes nothing");
  await store.pardonImpound(CAL.id);
  const late = await store.impound({ userId: CAL.id, arrestId: calRes.resolution.arrestId, priors: 3 });
  check(!late.impounded && lot(CAL) === null, "a retry after a release doesn't impound again");

  log("== 6. a player with only tier-0 gear isn't impounded, even on a repeat bust ==");
  givePrior(BOB);
  const bob = await bust(BOB);
  check(bob.settled.impound?.impounded === false && lot(BOB) === null, `Bob: nothing impounded (${JSON.stringify(bob.settled.impound)})`);
  const bobState = await state(BOB);
  check(bobState.impound === null && !bobState.status.some((l) => l.includes("impound")), "no status line, no row");
  const bobTap = await tapButton(BOB, `warden:${openArrest(BOB, 4343)}:pay`, { id: 4343, text: "The warden is here.\n\nPay up or run." });
  check(!String(bobTap.popup).includes("towed"), "and no towed pop-up");

  log("== 7. /pardon lets the gear out for free ==");
  const fresh = await bust(ANN);
  check(lot(ANN) !== null && fresh.settled.impound?.impounded === true, `Ann is impounded again (${JSON.stringify(lot(ANN))})`);
  const before = await balance(ANN);
  const out = await pardonAs(ANN);
  check(out.some((p) => p.text.includes("Ann is pardoned")), "pardoned");
  check(lot(ANN) === null && (await balance(ANN)) === before, "released, no beans taken");
  check(coolerRows(ANN).at(-1) === 1 && (await storage.getGear(CHAT, ANN.id)).rod === 2, "the cooler row and the gear are back");

  log("== 8. a bust takes half of what stolen fish fetched, and half of what poached fish fetched ==");
  giveBeans(HAL, 500);
  const fence = (id, delta, stolen) => s.db.prepare(`INSERT INTO ledger (user_id, first_name, delta, reason, source, item_id, label, stolen) VALUES (?, 'Hal', ?, 'fence', 'fish', ?, 'x', ?)`).run(HAL.id, delta, id, stolen);
  fence(901, 40, 1);
  fence(902, 30, 0);
  const halBust = await bust(HAL);
  check(halBust.settled.fine?.amount === 15 + 20 + 10, `fine = 15 + 20 + flat 10 (${halBust.settled.fine?.amount})`);
  // The fence records it: a fish sold with stolen: true gets a 1, any other fence sale a 0, a store sale NULL.
  const sale = (id, venue) =>
    store.sellFish({ chatId: CHAT, userId: DAN.id, firstName: "Dan", fish: { id, species: "bass", emoji: "🐟", weight: 2, caughtAt: nowS(), laced: false }, venue });
  await sale(911, { kind: "fence", heat: 0, stolen: true });
  await sale(912, { kind: "fence", heat: 0 });
  await sale(913, { kind: "store" });
  const rows = q(s.db, `SELECT item_id, stolen FROM ledger WHERE item_id IN (911, 912, 913) ORDER BY item_id`);
  check(JSON.stringify(rows.map((r) => r.stolen)) === "[1,0,null]", `stolen is recorded on the fence row (${JSON.stringify(rows)})`);
  check(q(s.db, `SELECT 1 FROM ledger WHERE reason IN ('sale','fence') AND source = 'fish' AND item_id = 911`).length === 1, "and the already-sold check still sees it");
}
