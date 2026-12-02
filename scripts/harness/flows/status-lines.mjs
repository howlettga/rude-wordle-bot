// The store page's private status lines (state.status): a suspended license and a feed ban show only in the busted viewer's own
// state; another viewer's state carries neither. A poisoning bust gives both (suspension and the feed ban).
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

export const name = "status-lines";

const SRC = fileURLToPath(new URL("../../../src", import.meta.url));

export async function run(w) {
  const { ANN, CAL, CHAT, TOKEN, storage, fishing, f, q, check, log, nowS, call, castAs } = w;
  w.setRand(() => 0.5);
  const { settleArrest } = await import(pathToFileURL(`${SRC}/warden.ts`).href);
  const { Api } = await import(pathToFileURL(createRequire(`${SRC}/warden.ts`).resolve("grammy")).href);
  const api = new Api(TOKEN);
  const state = (u) => call(u, "GET", "/app/api/state", undefined, "store");

  await castAs(ANN);
  await castAs(CAL);
  f.db.prepare(`INSERT INTO warden (user_id, first_name, offenses_committed) VALUES (?, 'Cal', 1) ON CONFLICT(user_id) DO NOTHING`).run(CAL.id);

  log("== 1. nobody is busted: no status lines ==");
  const before = await state(CAL);
  check(Array.isArray(before.json.status) && before.json.status.length === 0, `Cal's status is empty (${JSON.stringify(before.json.status)})`);

  log("== 2. a poisoning bust suspends Cal and bans feeding ==");
  const id = q(f.db, `INSERT INTO arrests (user_id, first_name, offense, line_key, created_at, hot_since, can_run) VALUES (?, ?, 'poisoning', 'message', ?, ?, 0) RETURNING id`, CAL.id, CAL.first_name, nowS(), nowS())[0].id;
  f.db.prepare(`UPDATE warden SET pending_arrest_id = ? WHERE user_id = ?`).run(id, CAL.id);
  const res = await fishing.resolveArrest({ arrestId: id, userId: CAL.id, choice: "pay" });
  check(res.ok === true, "the arrest resolved");
  await settleArrest(api, storage, CHAT, res.resolution);
  const cal = (await state(CAL)).json;
  const day = cal.license.suspendedUntil;
  check(typeof day === "string" && day.length > 0, `the license row says Suspended until ${day}`);
  check(cal.status.includes(`🚫 License suspended until ${day}.`), `suspension line matches the license row (${JSON.stringify(cal.status)})`);
  check(cal.status.some((t) => /^🚫 No feeding pets until [A-Z][a-z]{2} \d{1,2}\.$/.test(t)), "the feed-ban line has an Eastern date");
  check(cal.status.length === 2, "exactly those two lines");

  log("== 3. another viewer carries neither ==");
  const ann = (await state(ANN)).json;
  check(ann.status.length === 0, `Ann's status is empty (${JSON.stringify(ann.status)})`);
  check(!JSON.stringify(ann).includes("🚫"), "no suspension or ban text anywhere in Ann's state");

  log("== 4. an expired feed ban is gone ==");
  f.db.prepare(`UPDATE warden SET feed_banned_until = ? WHERE user_id = ?`).run(nowS() - 5, CAL.id);
  const later = (await state(CAL)).json;
  check(later.status.length === 1 && later.status[0].includes("suspended"), `only the suspension is left (${JSON.stringify(later.status)})`);
}
