// The museum's collection rewards, through the real Fishing, Store and Museum DOs: Big Game's rare boost (store_perks and the
// cast's factor), Rare Finds' +10% for the case holders (and the takeover post, silent before the collection is done), and the
// Hall of Legends (the card's name, 🫘25 a fishing day paid lazily, takeovers moving the next day's royalty), plus a retried sync.
export const name = "museum-rewards";

export async function run(w) {
  const { ANN, BOB, CAL, DAN, CHAT, call, check, log, balance, museumJson, storage, s, f, q, nowS, flushPosts, dayKick } = w;
  const donate = (u, fishId) => call(u, "POST", "/app/api/donate", { fishId }, "store");
  const stamp = () => new w.RealDate(nowS() * 1000).toISOString().replace("T", " ").slice(0, 19);
  // A held, fresh bucket fish for `u` (caught now, by the faked clock, so it isn't rotten).
  const fish = (u, species, weight) =>
    Number(
      f.db
        .prepare(`INSERT INTO catches (user_id, owner_id, species, emoji, weight, poached, laced, packed, status, caught_at) VALUES (?, ?, ?, '🐟', ?, 0, 0, 1, 'held', ?)`)
        .run(u.id, u.id, species, weight, stamp()).lastInsertRowid
    );
  for (const u of [ANN, BOB, CAL, DAN]) {
    f.db.prepare(`INSERT INTO anglers (user_id, first_name, last_cast_date) VALUES (?, ?, '2000-01-01')`).run(u.id, u.first_name);
  }
  const give = async (u, species, weight) => {
    flushPosts();
    const res = await donate(u, fish(u, species, weight));
    return { res, posts: flushPosts().filter((p) => p.op === "send").map((p) => p.text) };
  };
  const perks = () => q(s.db, `SELECT perk FROM store_perks ORDER BY perk`).map((r) => r.perk);
  const quoteOf = async (u, fishId) => (await call(u, "GET", "/app/api/state", undefined, "store")).json.bucket.find((b) => b.id === fishId)?.quote;
  const collection = async (id) => (await museumJson(ANN)).collections.find((c) => c.id === id);
  const legendRows = () => q(s.db, `SELECT COUNT(*) AS n FROM legend_log`)[0].n;
  const holderRows = () => q(s.db, `SELECT COUNT(*) AS n FROM case_holders`)[0].n;

  log("== 1. Big Game: finishing it turns on the rare boost ==");
  const museum = await museumJson(ANN);
  check(museum.legendRoyalty === 25 && museum.holderBonusPercent === 10, `the museum state carries the reward numbers: ${museum.legendRoyalty}, ${museum.holderBonusPercent}`);
  check((await storage.getCastPerks(CHAT)).rareWeight === 1, "no boost before Big Game is done");
  const big = (await collection("big_game")).cases.map((c) => c.item);
  check(big.length === 8, `Big Game has 8 cases (${big.length})`);
  let last;
  for (const item of big) {
    last = await give(ANN, item, 50);
    check(last.res.status === 200, `Ann donated a ${item}: ${last.res.status} ${last.res.json.error ?? ""}`);
  }
  check(last.res.json.completed === "Big Game", `the eighth finished Big Game: ${last.res.json.completed}`);
  check(perks().includes("rare_boost"), `store_perks has rare_boost: ${perks()}`);
  check((await storage.getCastPerks(CHAT)).rareWeight === 1.5, "the cast now gets a rare weight of 1.5");

  log("== 2. Rare Finds: no takeover post before it's done, then +10% for the holders ==");
  for (const item of ["goldfish", "blobfish", "electric eel", "alligator gar", "koi"]) {
    const r = await give(ANN, item, 5);
    check(r.res.status === 200, `Ann donated a ${item}: ${r.res.status} ${r.res.json.error ?? ""}`);
  }
  const early = await give(BOB, "koi", 9);
  check(early.res.status === 200 && early.posts.length === 0, `Bob's bigger koi over Ann's posts nothing yet: ${JSON.stringify(early.posts)}`);
  const done = await give(ANN, "coelacanth", 5);
  check(done.res.json.completed === "Rare Finds", `the sixth finished Rare Finds: ${done.res.json.completed}`);
  check(done.posts.length === 1 && /Rare Finds collection is complete/.test(done.posts[0]), `one plaque: ${JSON.stringify(done.posts)}`);
  check(perks().includes("holder_bonus"), "store_perks has holder_bonus");
  // The same fish in three buckets: Ann holds five cases, Bob holds the koi, Dan holds none.
  const sameFish = async (species, weight) => ({ ann: fish(ANN, species, weight), bob: fish(BOB, species, weight), cal: fish(CAL, species, weight), dan: fish(DAN, species, weight) });
  const a = await sameFish("carp", 8);
  const base = await quoteOf(DAN, a.dan);
  const bonus = Math.round(base * 1.1);
  check(base > 0 && bonus > base, `a non-holder's quote is the base: ${base}`);
  check((await quoteOf(ANN, a.ann)) === bonus, `Ann (holds five cases, once) gets +10%: ${await quoteOf(ANN, a.ann)} vs ${bonus}`);
  check((await quoteOf(BOB, a.bob)) === bonus, `Bob (holds the koi) gets +10%: ${await quoteOf(BOB, a.bob)} vs ${bonus}`);
  check((await quoteOf(CAL, a.cal)) === base, `Cal (holds nothing) gets the base: ${await quoteOf(CAL, a.cal)} vs ${base}`);

  log("== 3. a bigger koi takes the case, the bonus and posts the takeover ==");
  const took = await give(CAL, "koi", 12);
  check(took.res.status === 200, `Cal donated the bigger koi: ${took.res.status}`);
  check(took.posts.length === 1 && took.posts[0] === "✨ Cal's 12.0 lb koi just took Bob's spot in Rare Finds. Cal's fish sell for 10% more now.", `the takeover line: ${JSON.stringify(took.posts)}`);
  check((await quoteOf(CAL, a.cal)) === bonus, `Cal gets +10% now: ${await quoteOf(CAL, a.cal)} vs ${bonus}`);
  check((await quoteOf(BOB, a.bob)) === base, `Bob lost it (no other rare case): ${await quoteOf(BOB, a.bob)} vs ${base}`);
  check((await quoteOf(ANN, a.ann)) === bonus, "Ann keeps hers (other cases)");
  const own = await give(CAL, "koi", 13);
  check(own.res.status === 200 && own.posts.length === 0, `replacing your own fish posts nothing: ${JSON.stringify(own.posts)}`);

  log("== 4. Hall of Legends: Ann's megalodon names the store, and pays from the next sunrise ==");
  const cardTitle = async () => (await storage.getStoreCard(CHAT)).legendHolder;
  check((await cardTitle()) === null, "no name on the card before a megalodon");
  const mega = await give(ANN, "megalodon", 300);
  check(mega.res.json.completed === "Hall of Legends", `the first megalodon is a completion: ${mega.res.json.completed}`);
  check(mega.posts.length === 1 && !/took/.test(mega.posts[0]), `a plaque, no takeover line: ${JSON.stringify(mega.posts)}`);
  check((await cardTitle()) === "Ann", `the card is Ann's: ${await cardTitle()}`);
  const annStart = await balance(ANN);
  check((await balance(ANN)) === annStart, "nothing paid today");
  dayKick();
  check((await balance(ANN)) === annStart + 25, `after one sunrise, exactly 🫘25 (${(await balance(ANN)) - annStart})`);
  check((await balance(ANN)) === annStart + 25, "a second read the same day pays nothing more");
  dayKick();
  dayKick();
  dayKick();
  check((await balance(ANN)) === annStart + 25 + 75, `three quiet days paid exactly 🫘75 on the next touch (${(await balance(ANN)) - annStart - 25})`);
  const royalties = q(s.db, `SELECT COUNT(*) AS n, SUM(delta) AS total FROM ledger WHERE source = 'royalty'`)[0];
  check(royalties.n === 4 && royalties.total === 100, `four royalty rows, 100 beans: ${JSON.stringify(royalties)}`);

  log("== 5. Bob's bigger megalodon takes the store; today's royalty is still Ann's, tomorrow's is Bob's ==");
  const bobStart = await balance(BOB);
  const bigger = await give(BOB, "megalodon", 400);
  check(
    bigger.posts.length === 1 && bigger.posts[0] === "🦈 Bob's 400.0 lb megalodon just took Ann's spot in the Hall of Legends. The store is Bob's now, and so are the royalties.",
    `the takeover line: ${JSON.stringify(bigger.posts)}`
  );
  check((await cardTitle()) === "Bob", `the card is Bob's at once: ${await cardTitle()}`);
  check((await balance(ANN)) === annStart + 100 && (await balance(BOB)) === bobStart, "today's royalty was Ann's, already paid; Bob has none yet");
  dayKick();
  check((await balance(BOB)) === bobStart + 25, `Bob's first 🫘25 lands at the next sunrise (${(await balance(BOB)) - bobStart})`);
  check((await balance(ANN)) === annStart + 100, "Ann's royalty stopped");
  check((await balance(BOB)) === bobStart + 25, "a second read pays nothing more");

  log("== 6. a retried sync changes nothing ==");
  const snapshot = await storage.getMuseumStoreSnapshot(CHAT);
  const before = { legend: legendRows(), holders: holderRows(), bal: await balance(BOB) };
  await storage.syncStoreMuseum(CHAT, snapshot);
  await storage.syncStoreMuseum(CHAT, snapshot);
  check(legendRows() === before.legend, `legend_log rows unchanged: ${before.legend} -> ${legendRows()}`);
  check(holderRows() === before.holders, `case_holders rows unchanged: ${before.holders} -> ${holderRows()}`);
  check((await balance(BOB)) === before.bal, "no beans moved");
}
