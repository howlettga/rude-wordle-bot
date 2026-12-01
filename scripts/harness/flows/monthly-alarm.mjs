// The monthly awards on the Museum DO's own alarm: the museum's opening arms it for the 1st at 10:00 ET; a /fish after a month
// ends (an old chat, or a missed alarm) posts no champion and only schedules the alarm soon; the alarm posts 🎖️ Champion as a
// standalone message (no reply) in the fishing thread, grants 🦹 Public Enemy privately, and re-arms for next month; a second
// alarm grants nothing twice.
export const name = "monthly-alarm";

export async function run(w) {
  const { ANN, BOB, CHAT, RealDate, check, clock, log, m, q, sayFish2, storage } = w;
  const iso = (ms) => (ms === null ? "(none)" : new RealDate(ms).toISOString());
  const settings = () => q(m.db, `SELECT chat_id, champion_through FROM settings WHERE id = 1`)[0];
  const monthly = () => q(m.db, `SELECT user_id, award_id, detail FROM awards WHERE award_id LIKE 'champion:%' OR award_id LIKE 'enemy:%' ORDER BY award_id`);
  const sends = (out) => out.filter((p) => p.op === "send");
  const optsOf = (p) => JSON.parse(p.other);
  const THREAD = 77;
  const FISHING_THREAD = 55;

  log("== 1. The museum opens on Ann's first /fish (Oct 20): it learns its chat and arms for Nov 1, 10:00 ET ==");
  w.setRand(() => 0.5);
  let out = await sayFish2(ANN, THREAD);
  log(`  [${clock()}] museum settings ${JSON.stringify(settings())}, alarm ${iso(w.museumAlarmAt)}`);
  check(settings().chat_id === CHAT, "the opening stored the museum's chat_id");
  // Nov 1 2026 is the day DST ends: 10:00 ET is 15:00 UTC (EST), not 14:00.
  check(w.museumAlarmAt === RealDate.UTC(2026, 10, 1, 15, 0, 0), `the alarm is set for Nov 1, 10:00 ET (15:00 UTC, after DST ends): ${iso(w.museumAlarmAt)}`);

  log("\n== 2. Bob casts, then poaches a megalodon: October's champion and its public enemy ==");
  await sayFish2(BOB, THREAD);
  w.setRand(() => 0.9999);
  await sayFish2(BOB, THREAD);
  w.setRand(() => 0.5);
  w.flushPosts();
  await storage.setFishingThread(CHAT, FISHING_THREAD);

  log("\n== 3. Nov 1, 11:00 ET, an old chat (or a missed alarm): no chat_id, no alarm. Ann's /fish posts no champion ==");
  m.db.prepare(`UPDATE settings SET chat_id = NULL WHERE id = 1`).run();
  await w.museum.ctx.storage.deleteAlarm();
  w.setNow(RealDate.UTC(2026, 10, 1, 16, 0, 0));
  const castAt = w.now;
  out = await sayFish2(ANN, THREAD);
  for (const p of out) log(`  [telegram ${p.op}] ${p.text.split("\n")[0]}  opts ${p.other}`);
  check(out.length > 0 && !out.some((p) => /Champion|🎖️/.test(p.text)), "no champion line after the /fish reply (or anywhere in what it posted)");
  check(!out.some((p) => /Public Enemy|🦹/.test(p.text)), "and no Public Enemy");
  check(monthly().length === 0 && settings().champion_through === "2026-09", "October isn't decided inline: nothing granted, the pointer still at September");
  log(`  alarm now ${iso(w.museumAlarmAt)} (cast at ${iso(castAt)})`);
  check(settings().chat_id === CHAT, "the sync told the museum its chat again");
  check(
    w.museumAlarmAt !== null && w.museumAlarmAt >= castAt + 2 * 60 * 1000 && w.museumAlarmAt <= castAt + 61 * 60 * 1000,
    "the alarm is scheduled soon: within the next awake hour, at least a minute out"
  );

  log("\n== 4. The alarm fires: the champion, standalone, in the fishing thread; Public Enemy granted privately ==");
  w.setNow(w.museumAlarmAt);
  out = await w.museumAlarm();
  for (const p of out) log(`  [telegram ${p.op}] ${p.text}  opts ${p.other}`);
  const champ = sends(out).find((p) => p.text.includes("October 2026 Champion"));
  check(sends(out).length === 1 && !!champ && champ.text.includes("Bob") && champ.text.includes("megalodon"), "one send: 🎖️ October 2026 Champion, Bob, with the megalodon");
  const opts = champ ? optsOf(champ) : {};
  check(champ && !("reply_parameters" in opts) && !("reply_to_message_id" in opts), "a fresh message, not a reply (no reply_parameters)");
  check(opts.message_thread_id === FISHING_THREAD, `posted in the /setfishingthread topic (${opts.message_thread_id})`);
  check(!out.some((p) => /Public Enemy|🦹|enemy/i.test(p.text)), "no send mentions the Public Enemy");
  log(`  monthly awards ${JSON.stringify(monthly())}`);
  check(monthly().some((a) => a.award_id === "enemy:2026-10" && a.user_id === BOB.id), "🦹 enemy:2026-10 granted to Bob, privately");
  check(monthly().some((a) => a.award_id === "champion:2026-10" && a.user_id === BOB.id) && settings().champion_through === "2026-10", "champion:2026-10 to Bob; the pointer at October");
  check(w.museumAlarmAt === RealDate.UTC(2026, 11, 1, 15, 0, 0), `re-armed for Dec 1, 10:00 ET: ${iso(w.museumAlarmAt)}`);

  log("\n== 5. The alarm fires again: nothing twice ==");
  const before = JSON.stringify(monthly());
  out = await w.museumAlarm();
  check(out.length === 0, "nothing posted");
  check(JSON.stringify(monthly()) === before && settings().champion_through === "2026-10", "nothing granted twice; the pointer unchanged");
  check(w.museumAlarmAt === RealDate.UTC(2026, 11, 1, 15, 0, 0), "still armed for Dec 1, 10:00 ET");

  log("\n== 6. A /fish mid-month leaves the alarm alone; Dec 1's alarm decides November and arms for Jan 1 ==");
  w.setNow(RealDate.UTC(2026, 10, 15, 17, 0, 0));
  out = await sayFish2(ANN, THREAD);
  check(w.museumAlarmAt === RealDate.UTC(2026, 11, 1, 15, 0, 0), "a mid-month /fish keeps the Dec 1 alarm");
  w.setNow(w.museumAlarmAt);
  out = await w.museumAlarm();
  for (const p of out) log(`  [telegram ${p.op}] ${p.text}  opts ${p.other}`);
  const nov = sends(out).find((p) => p.text.includes("November 2026 Champion"));
  check(!!nov && nov.text.includes("Ann") && !("reply_parameters" in optsOf(nov)), "Dec 1, 10:00 ET: 🎖️ November 2026 Champion (Ann), standalone");
  check(settings().champion_through === "2026-11", "the pointer at November");
  check(w.museumAlarmAt === RealDate.UTC(2027, 0, 1, 15, 0, 0), `re-armed across the year for Jan 1 2027, 10:00 ET: ${iso(w.museumAlarmAt)}`);
}
