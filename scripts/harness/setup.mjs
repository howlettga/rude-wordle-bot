// Shared setup for the flow harness: the real Fishing, Store, Pet, Museum and Garden Durable Objects on in-memory node:sqlite,
// Telegram stubbed on grammy's Api.prototype (every send and edit is recorded), a fake clock, and a signed store-page
// session helper for calling the /app/api endpoints.
//
// HOW TO WRITE A FLOW
//   Add scripts/harness/flows/<name>.mjs. It exports `name` and `async run(w)`; run.mjs gives each flow its own fresh
//   world (new DOs, clock reset, random reset), so flows never see each other's state.
//     export const name = "my-flow";
//     export async function run(w) {
//       const { ANN, check, sayFish2, giveBeans, call, tapReply, dayKick, log } = w;
//       w.setRand(() => 0.5);              // Math.random is w.rand(); default 0.99
//       const out = await sayFish2(ANN);   // a /fish message, returns the recorded Telegram posts
//       check(out.length > 0, "Ann got a reply");
//     }
//   Helpers on `w`: sayFish / sayFish2 (/fish; sayFish2 also stamps the catch with the fake time), tapButton / tapReply
//   (inline buttons), call (a signed store-page API call: `call(user, "POST", "/app/api/tip", body, place)`), castAs,
//   giveBeans, balance, alarm (fires Fishing.alarm), museumAlarm (fires Museum.alarm; w.museumAlarmAt is when it's set), dayKick, storage, env, the raw DOs (fishing, store, pet, museum, garden)
//   and their sqlite handles (f, s, p, m, g with `.db`), q(db, sql, ...args), and the users ANN BOB CAL DAN FAY GUS HAL IVY.
//   `check(ok, label)` prints an ok / FAIL line and counts failures. `log(...)` prints only with FLOW_VERBOSE=1.
//
// THE FAKED CLOCK
//   Date is replaced by a class pinned to w.now (default Tue 2026-10-20 12:00 ET). It never advances by itself: move it
//   with w.setNow(ms) or w.dayKick() (next day, 11:00 ET, inside the awake window). Two things are NOT faked: node:sqlite's
//   datetime('now') uses the real clock (so sayFish2 re-stamps new catches), and setTimeout/performance are real.
//   Durable Object alarms never fire on their own: call w.alarm() (or w.museumAlarm()) after moving the clock.
import { DatabaseSync } from "node:sqlite";
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC = fileURLToPath(new URL("../../src", import.meta.url));
const srcUrl = (p) => pathToFileURL(`${SRC}/${p}`).href;
const RealDate = Date;
const START = RealDate.UTC(2026, 9, 20, 16, 0, 0); // Tue Oct 20 2026, 12:00 ET
const state = { now: START, rand: () => 0.99 };
globalThis.Date = class extends RealDate {
  constructor(...a) { if (a.length === 0) super(state.now); else super(...a); }
  static now() { return state.now; }
};
Math.random = () => state.rand();

const require = createRequire(SRC + "/warden.ts");
const { Api } = require("grammy");
const posts = [];
const popups = [];
let verbose = !!process.env.FLOW_VERBOSE;
const log = (...a) => { if (verbose) console.log(...a); };
let nextMsgId = 7000;
Api.prototype.sendMessage = async function (chatId, text, other = {}) {
  posts.push({ op: "send", text, other: JSON.stringify(other) });
  return { message_id: nextMsgId++, chat: { id: chatId }, date: 0, text };
};
Api.prototype.editMessageText = async function (chatId, messageId, text, other = {}) { posts.push({ op: "edit", text, other: `#${messageId} ${JSON.stringify(other)}` }); return true; };
Api.prototype.answerCallbackQuery = async function (id, other) { popups.push(other); return true; };
Api.prototype.editMessageReplyMarkup = async function (chatId, messageId) { posts.push({ op: "edit-markup", text: "(buttons removed)", other: `#${messageId}` }); return true; };
Api.prototype.getChatMember = async () => ({ status: "member" });
const flushPosts = () => {
  const out = posts.splice(0);
  for (const p of out) log(`    [telegram ${p.op}] ${p.text.replace(/\n/g, "\n      ")}\n      opts ${p.other}`);
  if (out.length === 0) log(`    [telegram] nothing posted`);
  return out;
};

const sqlOn = () => {
  const db = new DatabaseSync(":memory:");
  return { db, sql: { exec(q, ...b) { const rows = db.prepare(q).all(...b); return { toArray: () => rows, one: () => { if (rows.length !== 1) throw new Error(`one(): ${rows.length} rows for ${q}`); return rows[0]; }, [Symbol.iterator]: () => rows[Symbol.iterator]() }; } } };
};

const { Fishing } = await import(srcUrl("durable-objects/fishing.ts"));
const { Store } = await import(srcUrl("durable-objects/store.ts"));
const { Pet } = await import(srcUrl("durable-objects/pet.ts"));
const { Museum } = await import(srcUrl("durable-objects/museum.ts"));
const { Garden } = await import(srcUrl("durable-objects/garden.ts"));
const { buildStorage } = await import(srcUrl("build-storage.ts"));
const { handleStoreApi } = await import(srcUrl("webapp/api.ts"));
const { signStoreLink } = await import(srcUrl("webapp/store-link.ts"));
const { WardenComposer } = await import(srcUrl("warden.ts"));
const { FishingComposer } = await import(srcUrl("fishing.ts"));
const { Context } = await import(pathToFileURL(createRequire(SRC + "/warden.ts").resolve("grammy")).href);

const TOKEN = "123456789:AAFakeTokenForTestsOnly_abcdefghijk";
const CHAT = -100123;
const OWNER = 999;
const U = (id, name) => ({ id, first_name: name, is_bot: false });
const ns = (obj) => ({ idFromName: (n) => n, get: () => obj });
const monthName = (m) => ["January","February","March","April","May","June","July","August","September","October","November","December"][Number(m.split("-")[1]) - 1];

/** A fresh world: new in-memory DOs, the clock back at its start, random back to 0.99. */
export async function createWorld({ verbose: v } = {}) {
  if (v !== undefined) verbose = v;
  state.now = START;
  state.rand = () => 0.99;
  posts.length = 0;
  popups.length = 0;

  const overrides = [{ key: "crime", enabled: true, changedAtEpochSec: 0 }];
  const env = { BOT_TOKEN: TOKEN, BOT_INFO: JSON.stringify({ username: "bot" }) };
  let alarmAt = null;
  const f = sqlOn();
  const fishing = new Fishing({ storage: { sql: f.sql, setAlarm: async (ms) => { alarmAt = ms; }, deleteAlarm: async () => { alarmAt = null; } } }, env);
  const s = sqlOn();
  const store = new Store({ storage: { sql: s.sql, transactionSync: (fn) => { s.db.exec("BEGIN"); try { const r = fn(); s.db.exec("COMMIT"); return r; } catch (e) { s.db.exec("ROLLBACK"); throw e; } } } }, env);
  const p = sqlOn();
  const pet = new Pet({ storage: { sql: p.sql, setAlarm: async () => {}, deleteAlarm: async () => {} } }, env);
  const m = sqlOn();
  let museumAlarmAt = null;
  const museum = new Museum({ storage: { sql: m.sql, getAlarm: async () => museumAlarmAt, setAlarm: async (ms) => { museumAlarmAt = ms; }, deleteAlarm: async () => { museumAlarmAt = null; } } }, env);
  const g = sqlOn();
  const garden = new Garden({ storage: { sql: g.sql, transactionSync: (fn) => { g.db.exec("BEGIN"); try { const r = fn(); g.db.exec("COMMIT"); return r; } catch (e) { g.db.exec("ROLLBACK"); throw e; } } } }, env);
  Object.assign(env, { FISHING: ns(fishing), STORE: ns(store), PET: ns(pet), MUSEUM: ns(museum), GARDEN: ns(garden), CHAT_PAUSE: ns({ getFeatureOverrides: async () => overrides }) });
  const storage = buildStorage(env);

  const ANN = U(2, "Ann"), BOB = U(5, "Bob"), CAL = U(3, "Cal"), DAN = U(1, "Dan"), FAY = U(6, "Fay"), GUS = U(4, "Gus"), HAL = U(7, "Hal"), IVY = U(8, "Ivy");
  let fails = 0;
  let checks = 0;
  const results = [];
  const check = (ok, label) => { checks++; if (!ok) fails++; results.push({ ok: !!ok, label }); };
  const q = (db, sql, ...a) => db.prepare(sql).all(...a);
  const clock = () => new RealDate(state.now - 5 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 16) + " ET";
  const nowS = () => Math.floor(state.now / 1000);
  const timers = (kind) => f.db.prepare(`SELECT kind, user_id, ref_id, due_at FROM warden_timers WHERE kind = ? ORDER BY id`).all(kind);
  const alarm = async () => { log(`  [${clock()}] Fishing.alarm()`); await fishing.alarm(); return flushPosts(); };
  // As a real alarm does, clears the pending alarm before running Museum.alarm (which sets the next one).
  const museumAlarm = async () => { log(`  [${clock()}] Museum.alarm()`); museumAlarmAt = null; await museum.alarm(); return flushPosts(); };
  const giveBeans = (u, n) => s.db.prepare(`INSERT INTO wallets (user_id, first_name, balance) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET balance = balance + excluded.balance`).run(u.id, u.first_name, n);
  const balance = async (u) => (await storage.getWallet(CHAT, u.id)).balance;
  const wardenOf = (u) => q(f.db, `SELECT * FROM warden WHERE user_id = ?`, u.id)[0];
  const features = async () => storage.getChatFeatures(CHAT);
  const setPoaching = (on) => { overrides[0].enabled = on; };
  const dayKick = () => { state.now = (Math.floor(state.now / 86400000) + 1) * 86400000 + 16 * 3600 * 1000; }; // next day, 11:00 ET (inside the awake window)

  let updateId = 1;
  const ctxOf = (update) => new Context({ update_id: updateId++, ...update }, new Api(TOKEN), { id: 1, is_bot: true, first_name: "bot", username: "bot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false });
  const run = async (composer, ctx) => { await composer.middleware()(ctx, async () => {}); };
  const fishing_ = new FishingComposer(storage, OWNER, async () => features());
  const warden_ = new WardenComposer(storage, OWNER);
  let msgId = 100;
  const sayFish = async (user, thread = null) => {
    const message = { message_id: msgId++, date: 0, chat: { id: CHAT, type: "supergroup" }, from: user, text: "/fish", entities: [{ type: "bot_command", offset: 0, length: 5 }], ...(thread !== null && { message_thread_id: thread, is_topic_message: true }) };
    popups.length = 0;
    await run(fishing_, ctxOf({ message }));
    return flushPosts();
  };
  const tapButton = async (user, data, fromMsg) => {
    popups.length = 0;
    const message = { message_id: fromMsg.id, date: 0, chat: { id: CHAT, type: "supergroup" }, text: fromMsg.text ?? "", ...(fromMsg.entities && { entities: fromMsg.entities }), ...(fromMsg.thread != null && { message_thread_id: fromMsg.thread, is_topic_message: true }) };
    await run(warden_, ctxOf({ callback_query: { id: String(updateId), from: user, chat_instance: "x", data, message } }));
    const out = flushPosts();
    log(`    [pop-up to ${user.first_name}] ${JSON.stringify(popups[0]?.text ?? null)}`);
    return { posts: out, popup: popups[0]?.text ?? null };
  };
  const lastFish = (u) => q(f.db, `SELECT * FROM catches WHERE user_id = ? ORDER BY id DESC LIMIT 1`, u.id)[0];
  const sentIdOf = (out) => out.find((x) => x.op === "send");
  // message ids the stub hands out start at 7000; the /fish reply id is recorded on the catch.
  const replyOf = (u) => { const c = lastFish(u); return { id: c.reply_message_id, thread: c.reply_thread_id, catchId: c.id }; };
  const tapReply = (user, kind, u, sent) => tapButton(user, `fish:${kind}:${replyOf(u).catchId}`, { id: replyOf(u).id, text: sent.text, entities: sent.entities });

  // A signed store-page session: initData HMAC-signed with the bot token, start_param a signed store link for `place`.
  const initData = (user, link) => {
    const fields = { user: JSON.stringify(user), chat_type: "supergroup", start_param: link, auth_date: String(nowS()) };
    const secret = createHmac("sha256", "WebAppData").update(TOKEN).digest();
    const hash = createHmac("sha256", secret).update(Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n")).digest("hex");
    return new URLSearchParams({ ...fields, hash }).toString();
  };
  const call = async (user, method, path, body, place = "black_market") => {
    const link = await signStoreLink(CHAT, nowS(), TOKEN, place);
    const pending = [];
    const res = await handleStoreApi(
      new Request(`https://bot.example${path}`, { method, headers: { Authorization: `tma ${initData(user, link)}`, "Content-Type": "application/json" }, ...(body !== undefined && { body: JSON.stringify(body) }) }),
      env,
      { waitUntil: (pr) => pending.push(pr), passThroughOnException() {} }
    );
    const json = await res.json();
    await Promise.all(pending);
    return { status: res.status, json };
  };
  // Community garden helpers. They touch the Garden DO's tables directly, so each settles the garden at the faked "now" first
  // (storage.community with user 0) and, as that read spends any stored settling events, a flow that asserts on events must
  // not call them between moving the clock and its own read.
  const gardenSync = () => storage.community(CHAT, 0, "");
  // Every tile on the biggest plot gets this much soil (0..100), so a flow decides what a Sunday judgement will say.
  const gardenSoil = (value) => { const st = g.db.prepare(`INSERT OR REPLACE INTO soil_tiles (row, col, soil, updated_at) VALUES (?, ?, ?, ?)`); for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) st.run(r, c, value, nowS()); };
  const soilOf = (row, col) => g.db.prepare(`SELECT soil FROM soil_tiles WHERE row = ? AND col = ?`).get(row, col)?.soil ?? 50;
  // Starts the garden at this size (creates the row on first use; settling sets plots_open from it, silently).
  const gardenSize = async (n) => { await gardenSync(); g.db.prepare(`UPDATE community SET size = ?`).run(n); };
  // Puts a plant on a community tile as of now: ageDays in the ground, dry days, and ripeAgoSec (seconds since it ripened; null: not ripe).
  const putTile = async ({ row, col, plant, planterId = null, planterName = null, garden = 0, ageDays = 0, growth = 0, dry = 0, harvests = 0, dead = 0, ripeAgoSec = null }) => {
    await gardenSync();
    g.db.prepare(`INSERT OR REPLACE INTO community_tiles (row, col, plant, planter_id, planter_name, garden, planted_at, growth, dry, harvests, dead, ripe_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(row, col, plant, planterId, planterName, garden, nowS() - Math.round(ageDays * 86400), growth, dry, harvests, dead, ripeAgoSec === null ? null : nowS() - ripeAgoSec, nowS());
  };
  const lbf = (x) => `${x.weight.toFixed(1)} lb ${x.species}`;
  const castAs = async (u) => {
    const r = await storage.castFishing(CHAT, { userId: u.id, firstName: u.first_name, license: 1, crime: true });
    log(`  [${clock()}] ${u.first_name} /fish -> ${r.ok ? (r.kind === "fish" ? `${lbf(r.catch)} (#${r.catchId})${r.poached ? " (poached)" : ""}` : r.kind) : r.type}`);
    return r;
  };
  const wsum = (u) => { const w = wardenOf(u); return w ? `heat=${w.heat.toFixed(2)} offenses=${w.offenses_committed} last=${w.last_offense} hot_until=${w.hot_until ?? "-"} suspended_until_day=${w.suspended_until_day ?? "-"}` : "(no warden row)"; };
  const catchRows = (...ids) => q(f.db, `SELECT id, user_id AS catcher, owner_id, species, weight, status, poached, stolen, packed FROM catches WHERE id IN (${ids.join(",")}) ORDER BY id`);
  const stashJson = async (u) => (await call(u, "GET", "/app/api/state")).json.blackMarket.stash.map((x) => `${x.id}:${x.species}${x.held ? " HELD" : ""}`).join(", ");

  // node:sqlite's datetime('now') is the real clock, not the faked one: stamp each new catch with the faked time.
  const stampCatches = () => { const t = new RealDate(state.now).toISOString().replace("T", " ").slice(0, 19); return f.db.prepare(`UPDATE catches SET caught_at = ? WHERE caught_at > ?`).run(t, t); };
  const sayFish2 = async (...a) => { const r = await sayFish(...a); stampCatches(); return r; };
  const museumJson = async (u) => (await call(u, "GET", "/app/api/museum", undefined, "store")).json;
  const enemyLine = (e) => {
    const parts = [];
    if (e.poached > 0) parts.push(`${e.poached} fish poached`);
    if (e.stolen > 0) parts.push(`${e.stolen} stolen`);
    if (e.arrests > 0) parts.push(`${e.arrests} arrest${e.arrests === 1 ? "" : "s"}`);
    return `${monthName(e.month)}'s Public Enemy: ${parts.join(", ")}. You know who you are.`;
  };

  return {
    CHAT, OWNER, TOKEN, RealDate, env, storage, fishing, store, pet, museum, garden, f, s, p, m, g,
    ANN, BOB, CAL, DAN, FAY, GUS, HAL, IVY,
    posts, popups, flushPosts, log, check, q, timers, alarm, museumAlarm, giveBeans, balance, wardenOf, features, setPoaching, dayKick,
    sayFish, sayFish2, tapButton, tapReply, lastFish, sentIdOf, replyOf, call, castAs, wsum, catchRows, stashJson, stampCatches,
    museumJson, enemyLine, clock, nowS, lbf, gardenSync, gardenSoil, soilOf, gardenSize, putTile,
    get now() { return state.now; },
    setNow: (ms) => { state.now = ms; },
    get rand() { return state.rand; },
    setRand: (fn) => { state.rand = fn; },
    get alarmAt() { return alarmAt; },
    get museumAlarmAt() { return museumAlarmAt; },
    results,
    get fails() { return fails; },
  };
}
