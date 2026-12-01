// Spoilage in the Store DO: freshness in the one price function (both venues), the cooler and its log, spoilage_since.
// Goes through the Store DO directly (the Fishing DO's caughtAt and the wrappers are another package's). Aging is made by
// backdating spoilage_since in the world's Store sqlite and handing the DO fish with a caughtAt, as the Fishing DO will.
export const name = "spoilage";

export async function run(w) {
  const { ANN, BOB, CAL, DAN, CHAT, store, s, q, check, log, giveBeans, nowS } = w;
  const DAY = 86400;
  const sell = (u, id, caughtAt, venue, weight = W) =>
    store.sellFish({ chatId: CHAT, userId: u.id, firstName: u.first_name, fish: { id, species: "carp", emoji: "x", weight, caughtAt }, venue });
  const store_ = { kind: "store" };
  const fence = { kind: "fence", heat: 4 };
  const priceAt = async (u, caughtAt, venue, weight = W) => (await store.quoteFish(CHAT, u.id, { species: "carp", weight, caughtAt }, venue));

  log("== 0. migration 11: spoilage_since is written once ==");
  const since0 = q(s.db, `SELECT spoilage_since FROM store_settings WHERE id = 1`)[0].spoilage_since;
  check(since0 === nowS(), `spoilage_since was set by the migration to the deploy time (${since0})`);
  check(q(s.db, `SELECT MAX(id) AS v FROM _schema_migrations`)[0].v >= 11, "the Store DO is at migration 11 or later");
  check((await store.gear(ANN.id)).cooler === 0, "starter gear has cooler 0");
  w.dayKick(); // the clock moves on; a second look at the DO changes nothing
  await store.card(CHAT);
  check(q(s.db, `SELECT spoilage_since FROM store_settings WHERE id = 1`)[0].spoilage_since === since0, "spoilage_since doesn't change on later requests");

  log("== 1. a fish caught before spoilage_since is priced as fresh ==");
  // Find a weight whose fresh price is about 40.
  let W = 1;
  while ((await priceAt(ANN, nowS(), store_, W)) < 40 && W < 200) W += 0.5;
  const base = await priceAt(ANN, nowS(), store_, W);
  log(`  a ${W} lb carp, fresh: 🫘${base}`);
  const old = nowS() - 30 * DAY; // caught 30 days ago, long before spoilage_since (which is 1 day back, after dayKick)
  check((await priceAt(ANN, old, store_)) === base, "a fish caught before spoilage_since quotes at full price (it ages only from spoilage_since)");

  log("== 2. backdate spoilage_since; a 3-day-old fish at tier 0 ==");
  s.db.prepare(`UPDATE store_settings SET spoilage_since = ?`).run(nowS() - 20 * DAY);
  const t0 = nowS();
  const caught = t0 - 3 * DAY;
  const ripe0 = await priceAt(ANN, caught, store_);
  log(`  3 days old, tier 0: 🫘${ripe0} (fresh 🫘${base})`);
  check(ripe0 === Math.round(base * 0.8125), `3 days old pays about 81% of 🫘${base}: 🫘${ripe0}`);
  const fenceRipe = await priceAt(ANN, caught, fence);
  log(`  the same fish at the fence (heat 4): 🫘${fenceRipe}`);
  check(fenceRipe > ripe0, "the fence beats the store for a ripe fish (the heat factor)");
  const sold = await sell(ANN, 1, caught, store_);
  check(sold.amount === ripe0, `selling pays exactly the quote (🫘${sold.amount})`);

  log("== 3. a Cooler bought a day after the catch ==");
  giveBeans(BOB, 500);
  w.setNow(w.now - 2 * DAY * 1000); // two days back: one day after the catch
  const boughtAt = nowS();
  const buy = await store.buyGear({ chatId: CHAT, userId: BOB.id, firstName: "Bob", item: "cooler" });
  check(buy.kind === "BOUGHT" && buy.gear.cooler === 1, "Bob bought tier 1, a Cooler");
  const logRows = await store.coolerLog(BOB.id);
  check(logRows.length === 1 && logRows[0].tier === 1 && logRows[0].since === boughtAt, "cooler_log has one row, written with the purchase");
  check(q(s.db, `SELECT source, delta FROM ledger WHERE user_id = ? AND reason = 'buy'`, BOB.id).every((r) => r.source === "cooler"), "the ledger row is a plain 'buy', source 'cooler'");
  w.setNow(w.now + 2 * DAY * 1000);
  const cool = await priceAt(BOB, caught, store_);
  log(`  3 days old, Cooler since day 1: 🫘${cool} (tier 0: 🫘${ripe0})`);
  check(cool > ripe0 && cool <= base, `the Cooler fish is worth more than the plain one: 🫘${cool} vs 🫘${ripe0}`);
  check((await store.freshness(BOB.id, [caught]))[0].band !== "rotten", "freshness() agrees (not rotten)");

  log("== 4. a rotten fish: 🫘1 at both venues ==");
  const rotten = nowS() - 7 * DAY;
  check((await priceAt(CAL, rotten, store_)) === 1, "the store pays 🫘1 for a rotten fish");
  check((await priceAt(CAL, rotten, fence)) === 1, "the fence quotes exactly 🫘1 for it (heat and demand never lift it)");
  const r1 = await sell(CAL, 2, rotten, store_);
  const r2 = await sell(DAN, 3, rotten, { kind: "fence", heat: 8 });
  check(r1.amount === 1 && r2.amount === 1, `selling pays 🫘1 at the store and 🫘1 at the fence (${r1.amount}, ${r2.amount})`);
  check((await store.freshness(CAL.id, [rotten]))[0].band === "rotten", "freshness() says rotten");
  check((await priceAt(DAN, nowS(), fence)) > 1, "a fresh fish still fences for more");

  log("== 5. the Fishing DO's caughtAt reaches the page's quote ==");
  const { f, call, castAs, stampCatches, storage, GUS } = w;
  let cast = null;
  for (let n = 0; n < 40 && !(cast?.ok && cast.kind === "fish"); n++) {
    w.setNow(w.now + 3 * 3600 * 1000);
    cast = await castAs(GUS);
  }
  check(cast?.ok && cast.kind === "fish", "GUS caught a fish");
  stampCatches();
  const bucket0 = await storage.getFishBucket(CHAT, GUS.id, "legal");
  check(bucket0.length > 0 && Number.isInteger(bucket0[0].caughtAt) && Math.abs(bucket0[0].caughtAt - nowS()) < 60, `a bucket fish carries caughtAt (${bucket0[0]?.caughtAt})`);
  const stateQuote = async () => (await call(GUS, "GET", "/app/api/state", undefined, "store")).json.bucket.find((x) => x.id === bucket0[0].id).quote;
  s.db.prepare(`UPDATE store_settings SET spoilage_since = ?`).run(nowS() - 20 * DAY);
  const freshQuote = await stateQuote();
  const aged = new w.RealDate((nowS() - 5 * DAY) * 1000).toISOString().replace("T", " ").slice(0, 19);
  f.db.prepare(`UPDATE catches SET caught_at = ? WHERE id = ?`).run(aged, bucket0[0].id);
  const agedQuote = await stateQuote();
  log(`  state quote: fresh 🫘${freshQuote}, 5 days old 🫘${agedQuote}`);
  check(agedQuote < freshQuote, "the state quote for an aged fish is lower than a fresh one's");
}
