// Crime regression flow: poached trophies and the record wall, the blotter, the month rollover, Champion (public) and
// Public Enemy (private) ribbons, and pinning lawless awards. Runs the real Fishing, Store, Pet and Museum DOs.
export const name = "crime";

export async function run(w) {
  const { ANN, BOB, CAL, CHAT, DAN, RealDate, call, check, clock, dayKick, enemyLine, giveBeans, lastFish, log, m, f, museumJson, posts, flushPosts, q, sayFish2, storage, tapButton, tapReply } = w;
  log("== 1. A poached megalodon: the record wall, the chat-first, a public Megalodon Hunter ==");
  w.setRand(() => 0.5);
  let out = await sayFish2(ANN); // opens the museum, silently
  out = await sayFish2(BOB); // Bob's legal cast
  w.setRand(() => 0.9999);
  out = await sayFish2(BOB); // past the license: poached
  const bobReply = out.find((p) => p.op === "send");
  const bobMega = lastFish(BOB);
  log(`  Bob's second cast: poached=${bobMega.poached} ${bobMega.weight.toFixed(1)} lb ${bobMega.species}`);
  check(bobMega.poached === 1 && bobMega.species === "megalodon", "the cast was poached, and a megalodon");
  log(`  public reply trophy line: ${bobReply.text.split("\n").find((l) => l.startsWith("🏅"))}`);
  check(/🏅 6 new trophies: .*🦈/.test(bobReply.text), "the PUBLIC reply's trophy line counts the 6 legal trophies, 🦈 Megalodon Hunter among them, as a legal cast would");
  check(!/🌙|Moonlighter|Contraband|poach/i.test(bobReply.text) && !bobReply.text.includes("8 new"), "and no lawless trophy (🌙 Moonlighter, 🐟 Contraband) appears in it, or in the count");
  check(out.some((p) => p.text.includes("first megalodon")), "the chat's first megalodon honor was posted");
  const recs = await storage.getSpeciesRecords(CHAT);
  const megaRec = recs.find((r) => r.species === "megalodon");
  log(`  record wall megalodon: ${megaRec && `${megaRec.weight.toFixed(1)} lb by ${megaRec.firstName}`}`);
  check(megaRec?.userId === BOB.id, "the poached megalodon is on the record wall, for its catcher");
  const bobPage = await museumJson(BOB);
  const mine = bobPage.trophies.filter((t) => t.earned).map((t) => `${t.emoji}${t.name}[${t.group}]`);
  log(`  Bob's own page, earned: ${mine.join(", ")}`);
  check(bobPage.trophies.some((t) => t.id === "megalodon_hunter" && t.earned) && bobPage.trophies.some((t) => t.id === "moonlighter" && t.earned), "his page has the legal and the lawless trophies");

  log("\n== 2. The blotter after some poaches, a steal, an arrest and a tip ==");
  dayKick();
  w.setRand(() => 0.5);
  await sayFish2(DAN); // Dan on the board
  out = await sayFish2(ANN);
  const annSent = { text: out[0].text };
  await sayFish2(CAL); await sayFish2(CAL); // Cal: a legal cast, then a poach
  let r = await tapReply(CAL, "steal", ANN, annSent); // Cal steals Ann's fish: heat 4
  giveBeans(CAL, 200);
  log("  Ann tips Cal (the victim's tip is an arrest on the spot); Dan tips Bob (a plain tip)");
  let t = await call(ANN, "POST", "/app/api/tip", { userId: CAL.id }, "store");
  const arrestRow = q(f.db, `SELECT * FROM arrests ORDER BY id DESC LIMIT 1`)[0];
  const arrestPost = flushPosts();
  t = await call(DAN, "POST", "/app/api/tip", { userId: BOB.id }, "store");
  flushPosts();
  const lastSent = q(f.db, `SELECT message_id FROM arrests WHERE id = ?`, arrestRow.id)[0].message_id;
  await tapButton(CAL, `warden:${arrestRow.id}:pay`, { id: lastSent, text: arrestPost[0].text });
  const b1 = (await museumJson(ANN)).blotter;
  log(`  museum JSON blotter: ${JSON.stringify(b1)}`);
  check(b1.month.poached === 2 && b1.month.stolen === 1 && b1.month.arrests === 1 && b1.month.tips === 2 && b1.month.fines > 0, "this month: 2 poached (Bob's megalodon, Cal's catfish), 1 stolen, 1 arrest, 2 tips, fines collected");
  check(JSON.stringify(b1.allTime) === JSON.stringify(b1.month) && typeof b1.hottestTier === "string", `all time equals this month so far; hottest tier by name only: ${b1.hottestTier}`);
  check(b1.publicEnemy === null, "no Public Enemy yet (no finished month)");
  check(!JSON.stringify(b1).includes("Cal") && !JSON.stringify(b1).includes("Bob"), "no names anywhere in the blotter");
  log(`  crime_months: ${JSON.stringify(q(f.db, `SELECT month, user_id, crimes, poaches, steals, ROUND(heat_peak, 2) AS heat_peak FROM crime_months ORDER BY user_id`))}`);

  log("\n== 3. A more crimes: Cal commits two more steals across two more days ==");
  // Cal's bust suspended him, and a suspended person can't steal: lift it so he can carry on (the rest of this flow counts his steals).
  f.db.prepare(`UPDATE warden SET suspended_until_day = NULL WHERE user_id = ?`).run(CAL.id);
  for (let i = 0; i < 2; i++) {
    dayKick();
    out = await sayFish2(ANN);
    await tapReply(CAL, "steal", ANN, { text: out[0].text });
  }
  log(`  crime_months: ${JSON.stringify(q(f.db, `SELECT month, user_id, crimes, poaches, steals, ROUND(heat_peak, 2) AS heat_peak FROM crime_months ORDER BY crimes DESC`))}`);

  log("\n== 4. Month rollover: Champion (public), Public Enemy (private) ==");
  w.setNow(RealDate.UTC(2026, 10, 2, 16, 0, 0)); // Nov 2
  log(`  [${clock()}] Ann casts; October is left to the museum's alarm`);
  posts.length = 0;
  out = await sayFish2(ANN);
  for (const p of out) log(`  post: ${p.text.split("\n")[0]}`);
  check(!out.some((p) => p.text.includes("Champion")), "the cast posts no champion: the monthly awards are the museum alarm's");
  const cast = out;
  out = await w.museumAlarm();
  for (const p of out) log(`  alarm post: ${p.text.split("\n")[0]}`);
  const champ = out.find((p) => p.text.includes("October 2026 Champion"));
  check(!!champ && champ.text.includes("Bob"), "🎖️ October 2026 Champion announced in the chat by the alarm (Bob, the poached megalodon)");
  check(![...cast, ...out].some((p) => p.text.includes("Public Enemy") || p.text.includes("🦹")), "no Public Enemy post, anywhere in the chat");
  const awardsOf = (u) => q(m.db, `SELECT award_id, detail FROM awards WHERE user_id = ? AND (award_id LIKE 'champion:%' OR award_id LIKE 'enemy:%')`, u.id);
  log(`  Bob's ribbons: ${JSON.stringify(awardsOf(BOB))}  Cal's: ${JSON.stringify(awardsOf(CAL))}`);
  check(awardsOf(CAL).some((a) => a.award_id === "enemy:2026-10") && awardsOf(BOB).some((a) => a.award_id === "champion:2026-10"), "Cal holds enemy:2026-10, Bob champion:2026-10");
  const calOwn = (await museumJson(CAL)).trophies.find((t) => t.id === "enemy:2026-10");
  log(`  Cal's own page: ${JSON.stringify(calOwn)}`);
  check(calOwn?.earned && calOwn.emoji === "🦹" && calOwn.name === "October 2026 Public Enemy" && calOwn.group === "lawless", "only Cal sees 🦹 October 2026 Public Enemy, in the lawless group");
  const annView = (await museumJson(ANN)).trophies.map((t) => t.id);
  check(!annView.includes("enemy:2026-10"), "it's not on Ann's page");
  const pub = (await storage.getTrophies(CHAT, CAL.id)).trophies.filter((t) => t.earned).map((t) => `${t.emoji}${t.name}`);
  log(`  /trophies for Cal (public): ${pub.join(", ") || "(none)"}`);
  check(!pub.some((x) => x.includes("Public Enemy") || x.includes("🌙")), "not on Cal's /trophies either");
  const bobPub = (await storage.getTrophies(CHAT, BOB.id)).trophies.filter((t) => t.earned).map((t) => t.name);
  check(bobPub.some((x) => x.includes("Champion")), "but Bob's public Champion ribbon is");
  const b2 = (await museumJson(ANN)).blotter;
  log(`  blotter Public Enemy: ${JSON.stringify(b2.publicEnemy)}`);
  log(`  page line: "${enemyLine(b2.publicEnemy)}"`);
  check(b2.publicEnemy && b2.publicEnemy.month === "2026-10" && b2.publicEnemy.crimes === 4 && b2.publicEnemy.stolen === 3 && b2.publicEnemy.poached === 1 && !("userId" in b2.publicEnemy) && !("name" in b2.publicEnemy), "last month's Public Enemy: 4 crimes (1 poach + 3 steals), a breakdown and no name");
  log("  -- lawless awards pin now: Cal pins 🦹, and it is the one thing others see");
  let pin = await call(CAL, "POST", "/app/api/flair", { awardId: "enemy:2026-10" }, "store");
  log(`  pin -> ${pin.status} ${JSON.stringify(pin.json)}`);
  const board = (await museumJson(ANN)).leaderboard;
  const calRow = board.entries.find((e) => e.userId === CAL.id || e.name === "Cal");
  log(`  Ann's leaderboard row for Cal: ${JSON.stringify(calRow)}`);
  check(pin.status === 200 && JSON.stringify(board).includes("🦹"), "pinning a lawless ribbon works, and the emoji shows next to Cal on the board");
  log(`  Ann's page still lacks the trophy itself: ${!(await museumJson(ANN)).trophies.some((t) => t.id === "enemy:2026-10")}`);
  pin = await call(CAL, "POST", "/app/api/flair", { awardId: "moonlighter" }, "store");
  check(pin.status === 200, "a lawless registry trophy (🌙 Moonlighter) pins too");
  const decorated = q(m.db, `SELECT COUNT(*) AS n FROM awards WHERE user_id = ?`, CAL.id)[0].n;
  log(`  (Most Decorated never counts the lawless group: title holder is ${JSON.stringify((await museumJson(ANN)).trophies.filter((t) => t.title).map((t) => t.name))})`);

}
