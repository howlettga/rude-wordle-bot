// The store activity log: what changes /store's card().lastActivity (a store sale, a rod or boat, and everything the Worker
// writes through recordStoreActivity) and what doesn't (a fence sale, a license, a cooler, worms), plus the migration's seed.
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
export const name = "store-activity";

export async function run(w) {
  const { ANN, BOB, CHAT, store, s, q, check, log, giveBeans } = w;
  const last = async () => (await store.card(CHAT)).lastActivity;
  const rows = () => q(s.db, `SELECT COUNT(*) AS n FROM store_activity`)[0].n;
  const fish = (id) => ({ id, species: "carp", emoji: "x", weight: 5, caughtAt: w.nowS() });

  log("== 1. a fresh chat's first card ==");
  check((await last()) === null, "no activity yet: lastActivity is null");
  check(q(s.db, `SELECT MAX(id) AS v FROM _schema_migrations`)[0].v >= 12, "the Store DO is at migration 12 or later");
  giveBeans(ANN, 100000);
  giveBeans(BOB, 100000);

  log("== 2. what changes the line ==");
  await store.sellFish({ chatId: CHAT, userId: ANN.id, firstName: "Ann", fish: fish(1), venue: { kind: "store" } });
  let a = await last();
  check(a?.kind === "sale" && a.firstName === "Ann" && /lb carp/.test(a.label) && a.amount > 0, `a store sale: ${JSON.stringify(a)}`);
  await store.sellFish({ chatId: CHAT, userId: ANN.id, firstName: "Ann", fish: fish(1), venue: { kind: "store" } });
  check(rows() === 1, "a retried sale writes no second row");
  await store.buyGear({ chatId: CHAT, userId: BOB.id, firstName: "Bob", item: "rod" });
  a = await last();
  check(a?.kind === "upgrade" && a.line === "rod" && a.firstName === "Bob", `a rod upgrade: ${JSON.stringify(a)}`);
  await store.buyGear({ chatId: CHAT, userId: BOB.id, firstName: "Bob", item: "boat" });
  a = await last();
  check(a?.kind === "upgrade" && a.line === "boat", `a boat upgrade: ${JSON.stringify(a)}`);
  const rec = (kind, extra) => store.recordStoreActivity(CHAT, { kind, userId: ANN.id, firstName: "Ann", ...extra });
  const via = (kind, extra) => w.storage.recordStoreActivity(CHAT, { kind, userId: ANN.id, firstName: "Ann", ...extra });
  await via("bottle");
  a = await last();
  check(a?.kind === "bottle" && !("firstName" in a), "a bottle (anonymous, no name on the card)");
  check(q(s.db, `SELECT first_name FROM store_activity ORDER BY id DESC LIMIT 1`)[0].first_name === "", "the bottle row stores first_name ''");
  await via("fund", { amount: 25 });
  a = await last();
  check(a?.kind === "fund" && a.amount === 25 && a.firstName === "Ann", `a fund donation: ${JSON.stringify(a)}`);
  await via("feed", { label: "Gilly" });
  a = await last();
  check(a?.kind === "feed" && a.pet === "Gilly", `a feed: ${JSON.stringify(a)}`);
  await via("donate", { label: "32.1 lb pike" });
  a = await last();
  check(a?.kind === "donate" && a.label === "32.1 lb pike", `a museum donation: ${JSON.stringify(a)}`);
  await via("medicine", { label: "Gilly" });
  a = await last();
  check(a?.kind === "medicine" && a.pet === "Gilly", `medicine: ${JSON.stringify(a)}`);

  log("== 3. what doesn't ==");
  const before = JSON.stringify(await last());
  const n0 = rows();
  await store.sellFish({ chatId: CHAT, userId: ANN.id, firstName: "Ann", fish: fish(2), venue: { kind: "fence", heat: 2 } });
  check(q(s.db, `SELECT 1 FROM ledger WHERE reason = 'fence'`).length === 1, "the fence sale paid (ledger row)");
  const lic = await store.buyGear({ chatId: CHAT, userId: BOB.id, firstName: "Bob", item: "license" });
  const cool = await store.buyGear({ chatId: CHAT, userId: BOB.id, firstName: "Bob", item: "cooler" });
  const worm = await store.buyGear({ chatId: CHAT, userId: BOB.id, firstName: "Bob", item: "worms" });
  check(lic.kind === "BOUGHT" && cool.kind === "BOUGHT" && worm.kind === "BOUGHT", "the license, cooler and worms were bought");
  check(JSON.stringify(await last()) === before && rows() === n0, "a fence sale, a license, a cooler and worms leave the card and the log alone");

  log("== 4. the card text ==");
  const { renderStoreCard } = await import(pathToFileURL(fileURLToPath(new URL("../../../src/store.ts", import.meta.url))).href);
  if (typeof renderStoreCard === "function") {
    const card = await store.card(CHAT);
    for (const [act, re] of [
      [{ kind: "feed", firstName: "Ann", pet: "Gilly" }, /🍽️ Ann fed Gilly\./],
      [{ kind: "donate", firstName: "Ann", label: "32.1 lb pike" }, /🏛️ Ann donated a 32\.1 lb pike\./],
      [{ kind: "medicine", firstName: "Ann", pet: "Gilly" }, /💊 Ann gave Gilly medicine\./],
    ]) {
      let text;
      try { text = renderStoreCard({ ...card, lastActivity: act }, true); } catch (e) { text = String(e); }
      check(re.test(String(text?.text ?? text)), `renders ${act.kind}: ${re}`);
    }
  }

  log("== 5. a migrated chat keeps its earlier activity (the seed) ==");
  // Rewind the world's Store DB to before migration 12 (history in the ledger only), then start a new DO on it.
  const { Store } = await import(pathToFileURL(fileURLToPath(new URL("../../../src/durable-objects/store.ts", import.meta.url))).href);
  s.db.exec(`DROP TABLE store_activity; DROP TABLE items; DROP TABLE impound; DROP TABLE impound_arrests; ALTER TABLE ledger DROP COLUMN stolen; DROP TABLE case_holders; DROP TABLE legend_log; ALTER TABLE store_settings DROP COLUMN royalty_paid_through; DELETE FROM _schema_migrations WHERE id >= 12; DELETE FROM ledger;`); // migration 15's and 16's tables and columns too: the rewound DB re-runs it
  const ins = s.db.prepare(`INSERT INTO ledger (user_id, first_name, delta, reason, source, item_id, label) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  ins.run(1, "Old", 40, "sale", "fish", 9, "8.0 lb bass");
  ins.run(2, "Gone", -50, "buy", "fund", null, null); // refunded below
  const fundId = q(s.db, `SELECT id FROM ledger WHERE source = 'fund'`)[0].id;
  ins.run(2, "Gone", 50, "refund", "fund", fundId, null);
  const dbWrap = { exec(qs, ...b) { const r = s.db.prepare(qs).all(...b); return { toArray: () => r, one: () => { if (r.length !== 1) throw new Error("one()"); return r[0]; }, [Symbol.iterator]: () => r[Symbol.iterator]() }; } };
  const migrated = new Store({ storage: { sql: dbWrap, transactionSync: (fn) => fn() } }, w.env);
  const ma = (await migrated.card(CHAT)).lastActivity;
  check(ma?.kind === "sale" && ma.firstName === "Old" && ma.label === "8.0 lb bass" && ma.amount === 40, `the seed is the last un-refunded activity (the refunded fund is skipped): ${JSON.stringify(ma)}`);
  check(q(s.db, `SELECT COUNT(*) AS n FROM store_activity`)[0].n === 1, "the seed is exactly one row");
  const again = new Store({ storage: { sql: dbWrap, transactionSync: (fn) => fn() } }, w.env);
  await again.card(CHAT);
  check(q(s.db, `SELECT COUNT(*) AS n FROM store_activity`)[0].n === 1, "the seed runs once (a later boot adds nothing)");
}
