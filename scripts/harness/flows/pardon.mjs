// The owner's /pardon: a busted person's suspension, feed ban, heat, window and open arrest are cleared (priors and offense
// count stay); a non-owner's /pardon changes nothing. Real DOs, the real PardonComposer and settleArrest.
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

export const name = "pardon";

const SRC = fileURLToPath(new URL("../../../src", import.meta.url));

export async function run(w) {
  const { ANN, CAL, DAN, CHAT, OWNER, TOKEN, storage, fishing, f, q, check, log, nowS, call, castAs, wardenOf, flushPosts, posts } = w;
  w.setRand(() => 0.5);
  const { settleArrest, PardonComposer } = await import(pathToFileURL(`${SRC}/warden.ts`).href);
  const { Api, Context } = await import(pathToFileURL(createRequire(`${SRC}/warden.ts`).resolve("grammy")).href);
  const api = new Api(TOKEN);
  const state = (u) => call(u, "GET", "/app/api/state", undefined, "store");
  const bot = { id: 1, is_bot: true, first_name: "bot", username: "bot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false };
  let updateId = 5000;
  const pardonAs = async (from, replyTo) => {
    const message = {
      message_id: 900 + updateId, date: 0, chat: { id: CHAT, type: "supergroup" }, from, text: "/pardon", entities: [{ type: "bot_command", offset: 0, length: 7 }],
      ...(replyTo && { reply_to_message: { message_id: 1, date: 0, chat: { id: CHAT, type: "supergroup" }, from: replyTo, text: "hi" } }),
    };
    await new PardonComposer(storage, OWNER).middleware()(new Context({ update_id: updateId++, message }, new Api(TOKEN), bot), async () => {});
    return flushPosts();
  };
  const owner = { id: OWNER, is_bot: false, first_name: "Owner" };
  const openArrest = (u, messageId) => {
    const id = q(f.db, `INSERT INTO arrests (user_id, first_name, offense, line_key, created_at, hot_since, can_run, message_id) VALUES (?, ?, 'poisoning', 'message', ?, ?, 0, ?) RETURNING id`, u.id, u.first_name, nowS(), nowS(), messageId)[0].id;
    f.db.prepare(`UPDATE warden SET pending_arrest_id = ? WHERE user_id = ?`).run(id, u.id);
    return id;
  };

  await castAs(ANN);
  await castAs(CAL);
  await castAs(DAN);
  for (const u of [CAL, DAN]) f.db.prepare(`INSERT INTO warden (user_id, first_name, offenses_committed) VALUES (?, ?, 1) ON CONFLICT(user_id) DO NOTHING`).run(u.id, u.first_name);

  log("== 1. Cal is busted for poisoning: suspended, feed-banned, hot ==");
  const res = await fishing.resolveArrest({ arrestId: openArrest(CAL, null), userId: CAL.id, choice: "pay" });
  await settleArrest(api, storage, CHAT, res.resolution);
  flushPosts();
  const busted = wardenOf(CAL);
  check(busted.suspended_until_day !== null && busted.feed_banned_until !== null && busted.heat > 0, `Cal is in trouble (heat ${busted.heat}, priors ${busted.priors})`);
  check((await state(CAL)).json.status.length === 2, "two status lines");
  const refused = await castAs(CAL);
  check(!refused.ok || !refused.poached, "while suspended a second cast is not a poach");

  log("== 2. a non-owner's /pardon changes nothing ==");
  const before = JSON.stringify(wardenOf(CAL));
  const out1 = await pardonAs(ANN, CAL);
  check(out1.some((p) => p.text === "Nice try."), `Ann gets "Nice try." (${JSON.stringify(out1.map((p) => p.text))})`);
  check(JSON.stringify(wardenOf(CAL)) === before, "Cal's warden row is unchanged");

  log("== 3. the owner replies /pardon to Cal ==");
  const out2 = await pardonAs(owner, CAL);
  check(out2.some((p) => p.text === "🕊️ Cal is pardoned. Clean slate."), `the reply (${JSON.stringify(out2.map((p) => p.text))})`);
  const after = wardenOf(CAL);
  check(after.heat === 0 && after.suspended_until_day === null && after.feed_banned_until === null && after.hot_until === null && after.on_the_run_until === null && after.pending_arrest_id === null, "heat 0; suspension, ban, window, run, arrest all clear");
  check(after.priors === busted.priors && after.offenses_committed === busted.offenses_committed, "priors and offense count are kept");
  check(q(f.db, `SELECT id FROM warden_timers WHERE user_id = ? AND kind IN ('hot_end','run_end','arrest_default')`, CAL.id).length === 0, "no warden timers left");
  const cal = (await state(CAL)).json;
  check(cal.status.length === 0 && !JSON.stringify(cal).includes("🚫"), `no status lines (${JSON.stringify(cal.status)})`);
  const again = await castAs(CAL);
  check(again.ok && again.poached === 1 || again.ok && again.poached === true, "Cal can poach again (past the license, not suspended)");

  log("== 4. an open arrest is voided and its post edited ==");
  const arrestId = openArrest(DAN, 4242);
  const out3 = await pardonAs(owner, DAN);
  check(q(f.db, `SELECT status FROM arrests WHERE id = ?`, arrestId)[0].status === "void", "the arrest is void");
  check(out3.some((p) => p.op === "edit" && p.text.includes("let Dan go")), `its post was edited (${JSON.stringify(out3.map((p) => p.text))})`);
  check(wardenOf(DAN).pending_arrest_id === null, "pending_arrest_id cleared");

  log("== 5. bare /pardon pardons the owner; nobody with no row has nothing ==");
  const out4 = await pardonAs(owner, null);
  check(out4.some((p) => p.text === "Nothing to pardon."), "the owner has no warden row: Nothing to pardon.");
  const annRow = wardenOf(ANN);
  const out5 = await pardonAs(owner, ANN);
  check(out5.some((p) => p.text === (annRow ? "🕊️ Ann is pardoned. Clean slate." : "Nothing to pardon.")), `Ann (${annRow ? "has" : "no"} warden row): ${JSON.stringify(out5.map((p) => p.text))}`);
}
