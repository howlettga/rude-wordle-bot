// Patrols, and the steal's roll on the spot: a watched person gets a patrol roll every awake hour (so silence isn't safe), set when
// the window opens, re-armed on a miss, and gone when watching ends; a steal rolls red_handed at once and a suspended person can't
// steal. Real DOs, the real alarm, the real WardenComposer. Randomness is forced with w.setRand (0.99 misses, 0 hits).
export const name = "patrol";

export async function run(w) {
  const { ANN, BOB, CAL, DAN, FAY, GUS, f, q, check, log, nowS, castAs, wardenOf, alarm, fishing, sayFish2, tapReply, replyOf, dayKick, timers } = w;
  const MISS = () => 0.99;
  const HIT = () => 0;
  const patrolTimer = (u) => timers("patrol").filter((t) => t.user_id === u.id);
  // A poach that opens a hot window: the person's first offense is free (no window), so seed one prior offense, then fish past the license.
  const poach = async (u) => {
    f.db.prepare(`INSERT INTO warden (user_id, first_name, offenses_committed) VALUES (?, ?, 1) ON CONFLICT(user_id) DO NOTHING`).run(u.id, u.first_name);
    w.setRand(() => 0.5);
    await castAs(u);
    w.setRand(() => 0.9999);
    const r = await castAs(u);
    w.setRand(MISS);
    return r;
  };

  log("== 1. a poach that opens a window sets a patrol one awake hour out ==");
  const t0 = nowS();
  const r = await poach(CAL);
  check(r.ok && r.poached, "Cal poached");
  const hot = wardenOf(CAL);
  check(hot.hot_until > t0, "Cal is hot");
  const timer = patrolTimer(CAL);
  check(timer.length === 1 && timer[0].ref_id === 0 && Math.abs(timer[0].due_at - (t0 + 3600)) <= 2, `one patrol timer, an hour out (${JSON.stringify(timer)})`);

  log("== 2. a forced miss re-arms it ==");
  w.setNow(timer[0].due_at * 1000);
  w.setRand(MISS);
  let out = await alarm();
  const again = patrolTimer(CAL);
  check(out.length === 0 && q(f.db, `SELECT id FROM arrests WHERE user_id = ?`, CAL.id).length === 0, "a miss posts nothing and opens no arrest");
  check(again.length === 1 && Math.abs(again[0].due_at - (timer[0].due_at + 3600)) <= 2, `the patrol is re-armed an hour later (${JSON.stringify(again)})`);

  log("== 3. a forced hit opens a patrol arrest, posted fresh ==");
  w.setNow(again[0].due_at * 1000);
  w.setRand(HIT);
  out = await alarm();
  const arrest = q(f.db, `SELECT * FROM arrests WHERE user_id = ?`, CAL.id)[0];
  check(arrest?.line_key === "patrol" && arrest.offense === "poaching" && arrest.status === "pending", `an arrest with line key patrol (${arrest?.line_key})`);
  const post = out.find((p) => p.op === "send" && p.text.includes("🚔"));
  check(!!post && !post.other.includes("reply_parameters") && post.text.includes("Cal"), "posted fresh (no reply), naming Cal");
  check(patrolTimer(CAL).length === 0, "no patrol is re-armed while the arrest is open");
  w.setRand(MISS);

  log("== 4. a bust clears the patrol timer ==");
  const bobCast = await poach(BOB);
  check(bobCast.ok && patrolTimer(BOB).length === 1, "Bob is hot with a patrol timer");
  w.setNow((nowS() + 400) * 1000); // past the grace after the offense
  const heard = await fishing.wardenHears({ chatId: w.CHAT, userId: BOB.id, firstName: "Bob", trigger: "message", replyTo: null }, HIT);
  check(heard.kind === "arrest" && patrolTimer(BOB).length === 1, "an arrest is open and the patrol timer is still there");
  await fishing.resolveArrest({ arrestId: heard.notice.arrestId, userId: BOB.id, choice: "pay" });
  check(patrolTimer(BOB).length === 0, "paying the bust clears the patrol timer");
  w.setRand(MISS);

  log("== 5. the trail lost clears it ==");
  await poach(DAN);
  const until = wardenOf(DAN).hot_until;
  check(patrolTimer(DAN).length === 1, "Dan is hot with a patrol timer");
  w.setNow((until + 5) * 1000);
  await alarm(); // the patrol (a miss) re-arms, then hot_end finds the window over
  check(wardenOf(DAN).hot_until === null && patrolTimer(DAN).length === 0, "the window ended and the patrol is gone");

  log("== 6. /pardon clears it ==");
  await poach(FAY);
  check(patrolTimer(FAY).length === 1, "Fay is hot with a patrol timer");
  await fishing.pardon(FAY.id);
  check(patrolTimer(FAY).length === 0, "pardon clears the patrol timer");

  log("== 7. a first steal with a forced hit: caught red-handed, replying to the dock message ==");
  dayKick();
  w.setRand(() => 0.5);
  out = await sayFish2(ANN);
  const sent = out.find((p) => p.op === "send");
  w.setRand(HIT);
  const tap = await tapReply(GUS, "steal", ANN, sent);
  const rh = q(f.db, `SELECT * FROM arrests WHERE user_id = ?`, GUS.id)[0];
  check(rh?.line_key === "red_handed" && rh.offense === "theft", `a red_handed arrest for theft (${rh?.line_key}/${rh?.offense})`);
  const rhPost = tap.posts.find((p) => p.op === "send" && p.text.includes("🚔"));
  check(!!rhPost && JSON.parse(rhPost.other).reply_parameters?.message_id === replyOf(ANN).id, "the arrest replies to Ann's /fish message");
  check(tap.popup.startsWith("🚔 The warden saw that.") && tap.popup.includes("shopkeeper"), `the thief's pop-up (${JSON.stringify(tap.popup)})`);
  check(q(f.db, `SELECT owner_id FROM catches WHERE id = ?`, replyOf(ANN).catchId)[0].owner_id === GUS.id, "the fish is in Gus's Stash until the bust");
  // Gus has a bust behind him, so this one suspends him past today (a first bust is only the rest of today) and step 9 can test it.
  f.db.prepare(`UPDATE warden SET priors = 1, priors_at = ? WHERE user_id = ?`).run(nowS(), GUS.id);
  await fishing.resolveArrest({ arrestId: rh.id, userId: GUS.id, choice: "pay" });
  const back = q(f.db, `SELECT owner_id, stolen FROM catches WHERE id = ?`, replyOf(ANN).catchId)[0];
  check(back.owner_id === ANN.id && back.stolen === 0, "on Pay, the fish goes back to Ann");

  log("== 8. a forced miss leaves the theft as before ==");
  dayKick();
  w.setRand(() => 0.5);
  out = await sayFish2(ANN);
  const sent2 = out.find((p) => p.op === "send");
  w.setRand(MISS);
  const tap2 = await tapReply(FAY, "steal", ANN, sent2);
  check(q(f.db, `SELECT id FROM arrests WHERE user_id = ?`, FAY.id).length === 0, "no arrest");
  check(tap2.popup.startsWith("🫳 It's in your Stash"), `the usual pop-up (${JSON.stringify(tap2.popup)})`);
  check(q(f.db, `SELECT owner_id FROM catches WHERE id = ?`, replyOf(ANN).catchId)[0].owner_id === FAY.id && wardenOf(FAY).heat >= 4 && patrolTimer(FAY).length === 1, "the fish is Fay's, she's hot, a patrol is set");

  log("== 9. a suspended person's steal is refused, nothing changes ==");
  const suspended = wardenOf(GUS);
  check(suspended.suspended_until_day !== null, "Gus is suspended after his bust");
  // The same day as step 8 (a second bust's suspension runs two more days), with Bob's fish on the dock: Ann's was just stolen.
  w.setRand(() => 0.5);
  out = await sayFish2(BOB);
  const sent3 = out.find((p) => p.op === "send");
  const before = JSON.stringify(wardenOf(GUS));
  w.setRand(HIT);
  const tap3 = await tapReply(GUS, "steal", BOB, sent3);
  check(tap3.popup === "You're suspended. Keep your hands where the warden can see them.", `the SUSPENDED pop-up (${JSON.stringify(tap3.popup)})`);
  check(q(f.db, `SELECT owner_id FROM catches WHERE id = ?`, replyOf(BOB).catchId)[0].owner_id === BOB.id, "the fish is still Bob's, on the dock");
  check(JSON.stringify(wardenOf(GUS)) === before && tap3.posts.length === 0, "no heat, no arrest, no post");
}
