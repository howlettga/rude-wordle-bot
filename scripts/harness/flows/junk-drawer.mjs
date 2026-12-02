// The museum's Junk Drawer: each new piece of junk donated pays its donor 🫘1 (a bounty, once per junk id), a piece the
// museum already has is refused and pays nothing, the store won't buy junk until the drawer is done, and then it pays 🫘5.
// All through w.call, against the real Fishing, Store and Museum DOs.
export const name = "junk-drawer";

export async function run(w) {
  const { ANN, CHAT, call, check, log, balance, museumJson, sayFish2, f, s, q, storage, nowS } = w;
  const donate = (body) => call(ANN, "POST", "/app/api/donate", body, "store");
  const sell = (junkId) => call(ANN, "POST", "/app/api/junk", { junkId }, "store");
  const status = (id) => q(f.db, `SELECT status FROM junk WHERE id = ?`, id)[0]?.status;

  log("== 1. Ann holds one of every piece of junk, plus a spare boot and a spare sock ==");
  await sayFish2(ANN); // touches the Fishing DO, so its tables exist
  const drawer = (await museumJson(ANN)).collections.find((c) => c.id === "junk_drawer");
  const items = drawer.cases.map((c) => c.item);
  check(items.length === 15, `the Junk Drawer has 15 cases (${items.length})`);
  check(/🫘5/.test(drawer.reward ?? ""), `its reward says 🫘5: ${drawer.reward}`);
  const addJunk = (item) =>
    Number(f.db.prepare(`INSERT INTO junk (user_id, item, emoji, caught_at) VALUES (?, ?, '🗑️', ?)`).run(ANN.id, item, nowS()).lastInsertRowid);
  const ids = items.map(addJunk);
  const spareBoot = addJunk(items[0]);
  const spareSock = addJunk(items[1]);
  const museum = await museumJson(ANN);
  check(museum.junkReward === 1, `the museum state says a new piece pays 1: ${museum.junkReward}`);

  log("== 2. the store won't buy junk yet ==");
  const early = await sell(spareSock);
  check(early.status === 409 && early.json.error === "NOT_BUYING", `selling junk before the drawer is done is refused: ${JSON.stringify(early)}`);
  check(status(spareSock) === "held", "the sock is back in the drawer");

  log("== 3. the first piece pays 🫘1 ==");
  const before = await balance(ANN);
  const first = await donate({ junkId: ids[0] });
  check(first.status === 200 && first.json.beans === 1, `donated and paid 🫘1: ${JSON.stringify(first.json)}`);
  check(first.json.balance === before + 1 && (await balance(ANN)) === before + 1, `the wallet went up by 1 (${before} -> ${await balance(ANN)})`);

  log("== 4. a second boot is refused and pays nothing ==");
  const dupe = await donate({ junkId: spareBoot });
  check(dupe.status === 409 && dupe.json.error === "HAVE_ONE", `the spare boot is refused: ${JSON.stringify(dupe)}`);
  check(status(spareBoot) === "held", "the spare boot is back in the drawer");
  check((await balance(ANN)) === before + 1, "no beans for it");

  log("== 5. a retried bounty for the same piece pays nothing more ==");
  const retry = await storage.payBounty(CHAT, { userId: ANN.id, firstName: ANN.first_name, source: "junk_donation", itemId: ids[0], amount: 1, label: "retry" });
  check(retry.paid === false && retry.balance === before + 1, `a retry is paid: false: ${JSON.stringify(retry)}`);

  log("== 6. the other 14 pay 🫘1 each, and the last finishes the drawer ==");
  let last;
  for (const id of ids.slice(1)) {
    last = await donate({ junkId: id });
    check(last.status === 200 && last.json.beans === 1, `donated #${id}: ${last.status} beans=${last.json.beans}`);
  }
  check(last.json.completed === "Junk Drawer", `the last one finished the Junk Drawer: ${last.json.completed}`);
  check((await balance(ANN)) === before + 15, `15 pieces, 🫘15 (${(await balance(ANN)) - before})`);
  const bounties = q(s.db, `SELECT COUNT(*) AS n, SUM(delta) AS total FROM ledger WHERE reason = 'bounty' AND source = 'junk_donation'`)[0];
  check(bounties.n === 15 && bounties.total === 15, `15 bounty rows totalling 15: ${JSON.stringify(bounties)}`);

  log("== 7. now the store buys junk for 🫘5 ==");
  const sold = await sell(spareSock);
  check(sold.status === 200 && sold.json.amount === 5, `the spare sock sells for 🫘5: ${JSON.stringify(sold.json)}`);
  check((await balance(ANN)) === before + 20, "the wallet went up by 5 more");

  log("== 8. a fish donation pays nothing ==");
  const fish = q(f.db, `SELECT id FROM catches WHERE owner_id = ? AND status = 'held' ORDER BY id LIMIT 1`, ANN.id)[0];
  if (fish) {
    const gave = await donate({ fishId: fish.id });
    check(gave.status === 200 && gave.json.beans === null, `a fish donation has beans: null: ${JSON.stringify(gave.json)}`);
  } else {
    check(true, "(Ann's cast was junk, so no fish to donate)");
  }
}
