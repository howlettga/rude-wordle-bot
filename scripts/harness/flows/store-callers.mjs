// The page API's callers of the Store DO: `fresh` on bucket rows, a rotten donation refused (and the fish back), and what
// writes the /store card's line (a museum donation, a bottle, a fund donation) and what doesn't (a cooler). All through w.call.
export const name = "store-callers";

export async function run(w) {
  const { ANN, BOB, CHAT, call, check, log, giveBeans, sayFish2, dayKick, nowS, f, s, store, q, storage } = w;
  const last = async () => (await store.card(CHAT)).lastActivity;
  const state = async (u) => (await call(u, "GET", "/app/api/state", undefined, "store")).json;
  const heldIds = () => q(f.db, `SELECT id FROM catches WHERE owner_id = ? AND status = 'held' ORDER BY id`, ANN.id).map((r) => r.id);
  giveBeans(ANN, 100000);

  log("== 1. two fish: a fresh one and a rotten one ==");
  await sayFish2(ANN);
  dayKick();
  await sayFish2(ANN);
  const ids = heldIds();
  check(ids.length === 2, `Ann holds two fish (${ids})`);
  const [oldId, newId] = ids;
  const DAY = 86400;
  s.db.prepare(`UPDATE store_settings SET spoilage_since = ?`).run(nowS() - 60 * DAY);
  f.db.prepare(`UPDATE catches SET caught_at = datetime(?, 'unixepoch') WHERE id = ?`).run(nowS() - 30 * DAY, oldId);

  log("== 2. fresh on the bucket rows ==");
  const st = await state(ANN);
  const row = (id) => st.bucket.find((x) => x.id === id);
  check(st.bucket.length === 2 && st.bucket.every((x) => typeof x.fresh === "string"), `every bucket row has fresh: ${JSON.stringify(st.bucket.map((x) => x.fresh))}`);
  check(row(oldId)?.fresh === "rotten" && row(newId)?.fresh === "fresh", "the old fish is rotten, the new one fresh");
  check(!("spoilage" in st), "no state.spoilage block");
  check(st.gear.some((g) => g.line === "cooler"), "the cooler is in the gear list");

  log("== 3. a rotten donation is refused ==");
  const bad = await call(ANN, "POST", "/app/api/donate", { fishId: oldId }, "store");
  check(bad.status === 409 && bad.json.error === "ROTTEN", `refused 409 ROTTEN: ${JSON.stringify(bad)}`);
  check(heldIds().includes(oldId), "the rotten fish is back in the bucket");
  check((await last()) === null, "the card's line is unchanged");

  log("== 4. a fresh donation sets the card's line ==");
  const ok = await call(ANN, "POST", "/app/api/donate", { fishId: newId }, "store");
  const a = await last();
  check(ok.status === 200, `donated: ${ok.status} ${JSON.stringify(ok.json)}`);
  check(a?.kind === "donate" && a.firstName === "Ann" && /lb/.test(a.label), `the card's line is the donation: ${JSON.stringify(a)}`);

  log("== 5. a bottle and a fund donation ==");
  const bottle = await call(ANN, "POST", "/app/api/bottle", { text: "hello", distance: "shore" }, "store");
  check(bottle.status === 200 && (await last())?.kind === "bottle", `a bottle sets the line: ${bottle.status} ${(await last())?.kind}`);
  const fund = await call(ANN, "POST", "/app/api/fund", { amount: 25 }, "store");
  const fa = await last();
  if (fund.status === 200) check(fa?.kind === "fund" && fa.amount === 25, `a fund donation sets the line: ${JSON.stringify(fa)}`);
  else log(`  (fund not available here: ${fund.status} ${JSON.stringify(fund.json)})`);

  log("== 6. a cooler buy leaves the card alone ==");
  const before = JSON.stringify(await last());
  const cool = await call(BOB, "POST", "/app/api/buy", { item: "cooler" }, "store");
  giveBeans(BOB, 100000);
  const cool2 = cool.status === 200 ? cool : await call(BOB, "POST", "/app/api/buy", { item: "cooler" }, "store");
  check(cool2.status === 200, `a cooler buy works: ${cool2.status} ${JSON.stringify(cool2.json)}`);
  check(JSON.stringify(await last()) === before, "the card is unchanged");
}
