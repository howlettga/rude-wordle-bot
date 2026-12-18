// The owner's /chats and /forward: group messages feed the chat directory (titles, forum topics and their names), /chats
// lists them as copyable /forward lines, and /forward posts as the bot with the formatting kept. Anyone else, or the owner
// in a group, gets nothing. Real ChatDirectory DO on node:sqlite, the real directoryHook and ForwardComposer.
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

export const name = "forward";

const SRC = fileURLToPath(new URL("../../../src", import.meta.url));

export async function run(w) {
  const { ANN, OWNER, TOKEN, env, check, flushPosts } = w;
  const { ChatDirectory } = await import(pathToFileURL(`${SRC}/durable-objects/chat-directory.ts`).href);
  const { buildStorage } = await import(pathToFileURL(`${SRC}/build-storage.ts`).href);
  const { ForwardComposer, directoryHook } = await import(pathToFileURL(`${SRC}/forward.ts`).href);
  const { Api, Context } = await import(pathToFileURL(createRequire(`${SRC}/forward.ts`).resolve("grammy")).href);

  const db = new DatabaseSync(":memory:");
  const sql = { exec(q, ...b) { const rows = db.prepare(q).all(...b); return { toArray: () => rows, one: () => rows[0] }; } };
  const directory = new ChatDirectory({ storage: { sql } }, env);
  const storage = buildStorage({ ...env, CHAT_DIRECTORY: { idFromName: (n) => n, get: () => directory } });

  const bot = { id: 1, is_bot: true, first_name: "bot", username: "bot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false };
  const hook = directoryHook(storage);
  const composer = new ForwardComposer(storage, OWNER);
  let updateId = 1;
  let messageId = 100;
  const deliver = async (message) => {
    const ctx = new Context({ update_id: updateId++, message: { message_id: messageId++, date: 0, ...message } }, new Api(TOKEN), bot);
    await hook(ctx, () => composer.middleware()(ctx, async () => {}));
    return flushPosts();
  };
  const owner = { id: OWNER, is_bot: false, first_name: "Owner" };
  const dm = (from, text) => deliver({ chat: { id: from.id, type: "private", first_name: from.first_name }, from, text, entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }] });

  const FORUM = { id: -1001, type: "supergroup", title: "The Boys & <Co>", is_forum: true };
  const PLAIN = { id: -2002, type: "group", title: "Family" };
  // General, a topic whose name arrives on an ordinary message (via its root), a topic never named, and a plain group.
  await deliver({ chat: FORUM, from: ANN, text: "hi" });
  await deliver({ chat: FORUM, from: ANN, text: "cast", message_thread_id: 42, is_topic_message: true,
    reply_to_message: { message_id: 42, date: 0, chat: FORUM, forum_topic_created: { name: "Fishing: 🎣 pond", icon_color: 0 } } });
  await deliver({ chat: FORUM, from: ANN, text: "?", message_thread_id: 77, is_topic_message: true,
    reply_to_message: { message_id: 50, date: 0, chat: FORUM, text: "a real reply" } });
  await deliver({ chat: PLAIN, from: ANN, text: "yo" });
  // A rename reaches the stored name.
  await deliver({ chat: FORUM, from: ANN, message_thread_id: 42, is_topic_message: true, forum_topic_edited: { name: "Lake" } });

  const list = await dm(owner, "/chats");
  const text = list.map((p) => p.text).join("\n");
  check(list.length === 1 && list[0].other.includes('"parse_mode":"HTML"'), "/chats answers the owner in one HTML message");
  check(text.includes("<b>Family</b>\n<code>/forward -2002</code>") && !text.includes("-2002</code> General"), "a plain group lists its one target, unlabelled");
  check(text.includes("<b>The Boys &amp; &lt;Co&gt;</b>"), "titles are escaped");
  check(text.includes("<code>/forward -1001</code> General"), "a forum's main thread is General");
  check(text.includes("<code>/forward -1001:42</code> Lake"), "a topic's name comes from its root message, and follows renames");
  check(text.includes("<code>/forward -1001:77</code> topic 77"), "a topic with no known name shows its id");

  const sent = await dm(owner, "/forward -1001:42 Hello\n<b>everyone</b>");
  check(sent[0]?.text === "Hello\n<b>everyone</b>" && sent[0].other.includes('"message_thread_id":42') && !sent[0].other.includes("parse_mode"), "/forward posts the text verbatim into the topic");
  check(sent[1]?.text === "Sent.", "the owner gets Sent.");

  const boldMsg = await deliver({ chat: { id: OWNER, type: "private", first_name: "Owner" }, from: owner, text: "/forward -2002 big news",
    entities: [{ type: "bot_command", offset: 0, length: 8 }, { type: "bold", offset: 15, length: 3 }] });
  check(boldMsg[0]?.text === "big news" && boldMsg[0].other.includes('"entities":[{"type":"bold","offset":0,"length":3}]') && !boldMsg[0].other.includes("message_thread_id"), "formatting carries over, shifted to the body; no topic means the main thread");

  check((await dm(owner, "/forward -1001"))[0]?.text.startsWith("Usage:"), "no text gets the usage line");
  check((await dm(owner, "/forward Family hi"))[0]?.text.startsWith("Usage:"), "a non-id target gets the usage line");

  const realSend = Api.prototype.sendMessage;
  const { GrammyError } = await import(pathToFileURL(createRequire(`${SRC}/forward.ts`).resolve("grammy")).href);
  Api.prototype.sendMessage = async function (chatId, t, other) {
    if (chatId === -999) throw new GrammyError("x", { ok: false, error_code: 400, description: "Bad Request: chat not found" }, "sendMessage", {});
    return realSend.call(this, chatId, t, other);
  };
  try {
    const failed = await dm(owner, "/forward -999 hi");
    check(failed.length === 1 && failed[0].text === "Didn't send: Bad Request: chat not found", "a refused send tells the owner why");
  } finally {
    Api.prototype.sendMessage = realSend;
  }

  check((await dm(ANN, "/forward -1001 hacked")).length === 0, "anyone else's /forward gets nothing");
  check((await dm(ANN, "/chats")).length === 0, "anyone else's /chats gets nothing");
  check((await deliver({ chat: FORUM, from: owner, text: "/chats", entities: [{ type: "bot_command", offset: 0, length: 6 }] })).length === 0, "the owner's /chats in a group gets nothing");

  // A group upgraded to a supergroup leaves the directory under its old id.
  await deliver({ chat: PLAIN, from: ANN, migrate_to_chat_id: -1003 });
  check(!(await dm(owner, "/chats")).map((p) => p.text).join("\n").includes("Family"), "a migrated group's old id is forgotten");
}
