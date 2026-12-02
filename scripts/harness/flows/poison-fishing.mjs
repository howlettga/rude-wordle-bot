// Rat poison in the Fishing DO (package 4F), called directly: the laced mark, the take rule, lace's dock rule, the poisoning offense,
// the bust's feed ban and seize, a stolen laced fish going home, and the blotter's count.
export const name = "poison-fishing";

export async function run(w) {
  const { ANN, BOB, CAL, DAN, fishing, f, q, check, log, castAs, nowS, wardenOf } = w;
  w.setRand(() => 0.5);
  const DAY = 86400;
  const fishOf = (id) => q(f.db, `SELECT id, owner_id, status, poached, stolen, laced, packed FROM catches WHERE id = ?`, id)[0];
  const arrestFor = (u, offense) => {
    const id = q(f.db, `INSERT INTO arrests (user_id, first_name, offense, line_key, created_at, hot_since, can_run) VALUES (?, ?, ?, 'message', ?, ?, 0) RETURNING id`, u.id, u.first_name, offense, nowS(), nowS())[0].id;
    f.db.prepare(`UPDATE warden SET pending_arrest_id = ? WHERE user_id = ?`).run(id, u.id);
    return id;
  };

  log("== 1. lace: only Stash fish, off the dock ==");
  const legal = await castAs(ANN); // within the license: legal, on the dock
  const poached = await castAs(ANN); // past it: poached, on the dock
  check(fishOf(legal.catchId).poached === 0 && fishOf(poached.catchId).poached === 1, "Ann has a legal and a poached fish");
  check((await fishing.lace(ANN.id, legal.catchId)).reason === "LEGAL", "lace on a legal fish answers LEGAL");
  check((await fishing.lace(BOB.id, poached.catchId)).reason === "NOT_YOURS", "lace on someone else's fish answers NOT_YOURS");
  check((await fishing.lace(ANN.id, 9999)).reason === "NOT_YOURS", "lace on a missing fish answers NOT_YOURS");
  check((await fishing.lace(ANN.id, poached.catchId)).reason === "DOCK", "lace on a poached fish still on the dock answers DOCK (Pack up first)");
  check(fishOf(poached.catchId).laced === 0, "and nothing was laced");
  await fishing.packUp({ catchId: poached.catchId, userId: ANN.id });
  check((await fishing.lace(ANN.id, poached.catchId)).ok === true, "after packing up, lace works");
  check(fishOf(poached.catchId).laced === 1, "the fish is laced");
  check((await fishing.lace(ANN.id, poached.catchId)).reason === "LACED", "lacing it twice answers LACED");

  log("== 2. a laced fish can't be fenced, sold, donated or stolen; it isn't in the legal bucket ==");
  for (const [use, filter, fence, label] of [["sold", "poached", true, "fenced"], ["sold", "poached", false, "sold (stash)"], ["donated", "poached", false, "donated (stash)"], ["sold", "legal", false, "sold (legal)"], ["donated", "legal", false, "donated (legal)"]]) {
    const r = await fishing.takeFishById(ANN.id, poached.catchId, "t", use, filter, fence);
    check(!r.ok && r.reason === "LACED", `takeFishById ${label} answers LACED`);
  }
  check((await fishing.takeFish(ANN.id, "random", "t", "sold", "poached")) === null, "takeFish for a sale skips the laced fish (nothing else in the Stash)");
  check((await fishing.takeFish(ANN.id, "oldest", "t", "donated", "poached")) === null, "takeFish for a donation skips it too");
  check(fishOf(poached.catchId).status === "held", "it's still held");
  const legalBucket = await fishing.bucket(ANN.id, "legal");
  check(!legalBucket.some((x) => x.id === poached.catchId) && legalBucket.every((x) => x.laced === false), "it isn't in the legal bucket");
  const stash = await fishing.bucket(ANN.id, "poached");
  check(stash.length === 1 && stash[0].id === poached.catchId && stash[0].laced === true, "the Stash lists it, laced: true");
  const stolen = await fishing.steal({ catchId: poached.catchId, userId: BOB.id, firstName: "Bob" });
  check(!stolen.ok && fishOf(poached.catchId).owner_id === ANN.id, `it can't be stolen (${stolen.reason})`);

  log("== 3. it's taken with eaten ==");
  const eaten = await fishing.takeFishById(ANN.id, poached.catchId, "pet:1", "eaten", "poached");
  check(eaten.ok && eaten.fish.laced === true && fishOf(poached.catchId).status === "eaten", "takeFishById with eaten takes it, laced: true");
  await fishing.returnFish(poached.catchId);
  check(fishOf(poached.catchId).status === "held" && fishOf(poached.catchId).laced === 1, "returnFish puts it back, still laced");
  const taken = await fishing.takeFish(ANN.id, "random", "pet:1", "eaten", "poached");
  check(taken?.id === poached.catchId && taken.laced === true, "takeFish with eaten finds it, laced: true");
  await fishing.returnFish(poached.catchId);

  log("== 4. a first poisoning is not free ==");
  await fishing.poison({ userId: CAL.id, firstName: "Cal" }); // Cal's first ever offense is the poisoning
  const cal = wardenOf(CAL);
  const view = await fishing.wardenView(CAL.id);
  log(`  Cal: heat=${cal.heat} offenses=${cal.offenses_committed} hot_until=${cal.hot_until}`);
  check(cal.offenses_committed === 1 && cal.last_offense === "poisoning", "the offense counted, as poisoning");
  check(Math.abs(cal.heat - 6) < 1e-6 && cal.hot_until !== null, "a first poisoning is not free: heat 6 and a hot window");
  check(view.unlocked && view.watched && view.heat > 5.9 && view.feedBannedUntil === null, "Cal is unlocked and wanted, with no feed ban yet");
  check(q(f.db, `SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND kind = 'intro'`, CAL.id)[0].n === 0, "and there's no free-first-offense intro notice");

  log("== 5. the blotter counts it ==");
  const blotter = await fishing.crimeBlotter("2026-10");
  log(`  blotter: ${JSON.stringify(blotter.month)}`);
  check(blotter.month.poisoned === 1 && blotter.allTime.poisoned === 1, "poisoned: 1 this month and all time");
  check(q(f.db, `SELECT poisons FROM crime_months WHERE user_id = ?`, CAL.id)[0].poisons === 1, "crime_months.poisons is 1 for Cal");
  check(!JSON.stringify(blotter).includes("Cal"), "no name in the blotter");

  log("== 6. a poisoning bust seizes the laced fish and bans feeding 7 days out; a poaching bust sets no ban ==");
  await castAs(CAL); // Cal's angler row, then a laced Stash fish of his
  f.db.prepare(`INSERT INTO catches (user_id, owner_id, species, emoji, weight, poached, laced, packed, status) VALUES (?, ?, 'carp', 'x', 5, 1, 1, 1, 'held')`).run(CAL.id, CAL.id);
  const calLaced = q(f.db, `SELECT id FROM catches WHERE user_id = ? ORDER BY id DESC LIMIT 1`, CAL.id)[0].id;
  const arrestId = arrestFor(CAL, "poisoning");
  const t0 = nowS();
  const res = await fishing.resolveArrest({ arrestId, userId: CAL.id, choice: "pay" });
  check(res.ok && res.resolution.outcome !== "ran", "the arrest settled with a bust");
  check(fishOf(calLaced).status === "seized", "the laced fish was seized");
  const calView = await fishing.wardenView(CAL.id);
  log(`  feedBannedUntil=${calView.feedBannedUntil} (t0=${t0})`);
  check(calView.feedBannedUntil !== null && Math.abs(calView.feedBannedUntil - (t0 + 7 * DAY)) <= 2, "feedBannedUntil is 7 days out");
  const annArrest = arrestFor(ANN, "poaching");
  const annRes = await fishing.resolveArrest({ arrestId: annArrest, userId: ANN.id, choice: "pay" });
  check(annRes.ok && fishOf(poached.catchId).status === "seized", "a poaching bust seizes Ann's laced fish as well (the Stash predicate)");
  check((await fishing.wardenView(ANN.id)).feedBannedUntil === null && wardenOf(ANN).feed_banned_until === null, "but a poaching bust sets no feed ban");

  log("== 7. a stolen laced fish going home is unlaced ==");
  w.dayKick();
  const bobCast = await castAs(BOB);
  const theft = await fishing.steal({ catchId: bobCast.catchId, userId: DAN.id, firstName: "Dan" });
  check(theft.ok && fishOf(bobCast.catchId).owner_id === DAN.id && fishOf(bobCast.catchId).stolen === 1, "Dan stole Bob's fish");
  check(theft.intro === true && wardenOf(DAN).intro_popup_shown === 1, "a first steal hears the shopkeeper, on the show-once flag");
  check((await fishing.lace(DAN.id, bobCast.catchId)).ok === true && fishOf(bobCast.catchId).laced === 1, "Dan laced it (a stolen fish is off the dock)");
  const danArrest = arrestFor(DAN, "theft");
  const danRes = await fishing.resolveArrest({ arrestId: danArrest, userId: DAN.id, choice: "pay" });
  const home = fishOf(bobCast.catchId);
  check(danRes.ok && home.owner_id === BOB.id && home.stolen === 0 && home.laced === 0 && home.status === "held", "it went home to Bob unlaced, still held");
  check((await fishing.wardenView(DAN.id)).feedBannedUntil === null, "a theft bust sets no feed ban");
}
