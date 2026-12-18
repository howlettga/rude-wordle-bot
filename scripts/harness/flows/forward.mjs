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
  const { ForwardComposer, directoryHook, parseTarget } = await import(pathToFileURL(`${SRC}/forward.ts`).href);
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

  // Replies and captions. copyMessage and the media sends are stubbed here (the shared setup only stubs sendMessage).
  const calls = [];
  const stubbed = ["copyMessage", "sendPhoto", "sendAnimation", "sendVideo", "sendAudio", "sendVoice", "sendDocument"];
  const saved = Object.fromEntries(stubbed.map((m) => [m, Api.prototype[m]]));
  for (const m of stubbed) Api.prototype[m] = async function (...args) { calls.push({ m, args }); return { message_id: 1 }; };
  const DM = { id: OWNER, type: "private", first_name: "Owner" };
  const inDm = (message) => deliver({ chat: DM, from: owner, ...message });
  const cmd = (text) => ({ text, entities: [{ type: "bot_command", offset: 0, length: 8 }] });
  const sticker = { message_id: 300, date: 0, chat: DM, from: owner, sticker: { file_id: "STK", file_unique_id: "s", type: "regular", width: 1, height: 1, is_animated: false, is_video: false } };
  const photo = { message_id: 301, date: 0, chat: DM, from: owner, photo: [{ file_id: "small", file_unique_id: "a", width: 1, height: 1 }, { file_id: "BIG", file_unique_id: "b", width: 9, height: 9 }], caption: "old" };
  try {
    calls.length = 0;
    let out = await inDm({ ...cmd("/forward -1001:42"), reply_to_message: sticker });
    check(calls.length === 1 && calls[0].m === "copyMessage" && calls[0].args[0] === -1001 && calls[0].args[1] === OWNER && calls[0].args[2] === 300
      && calls[0].args[3].message_thread_id === 42 && !("caption" in calls[0].args[3]) && out[0]?.text === "Sent.", "a reply copies the sticker into the topic");

    calls.length = 0;
    out = await inDm({ ...cmd("/forward -1001 lol"), reply_to_message: sticker });
    check(calls.length === 0 && out[0]?.text === "A sticker can't take a caption. Nothing sent.", "text on a sticker reply is refused, and says so");

    calls.length = 0;
    out = await inDm({ ...cmd("/forward -1001 hey"), reply_to_message: { message_id: 302, date: 0, chat: DM, from: owner, text: "pre-written" } });
    check(calls.length === 0 && out[0]?.text === "A text message can't take a caption. Nothing sent.", "text on a text reply is refused too");

    calls.length = 0;
    out = await inDm({ text: "/forward -1001 new cap", entities: [{ type: "bot_command", offset: 0, length: 8 }, { type: "italic", offset: 19, length: 3 }], reply_to_message: photo });
    check(calls[0]?.m === "copyMessage" && calls[0].args[3].caption === "new cap" && JSON.stringify(calls[0].args[3].caption_entities) === '[{"type":"italic","offset":4,"length":3}]' && out[0]?.text === "Sent.", "text on a photo reply replaces its caption, formatting kept");

    calls.length = 0;
    await inDm({ ...cmd("/forward -1001"), reply_to_message: photo });
    check(calls[0]?.m === "copyMessage" && !("caption" in calls[0].args[3]), "a bare photo reply keeps its own caption");

    calls.length = 0;
    out = await inDm({ photo: photo.photo, caption: "/forward -1001:42 look", caption_entities: [{ type: "bot_command", offset: 0, length: 8 }], has_media_spoiler: true });
    check(calls[0]?.m === "sendPhoto" && calls[0].args[1] === "BIG" && calls[0].args[2].caption === "look" && calls[0].args[2].message_thread_id === 42 && calls[0].args[2].has_spoiler === true && out[0]?.text === "Sent.", "a /forward caption sends the photo (largest size, spoiler kept) with the rest as its caption");

    calls.length = 0;
    await inDm({ animation: { file_id: "GIF", file_unique_id: "g", width: 1, height: 1, duration: 1 }, document: { file_id: "GIF", file_unique_id: "g" }, caption: "/forward -2002", caption_entities: [{ type: "bot_command", offset: 0, length: 8 }] });
    check(calls[0]?.m === "sendAnimation" && !("caption" in calls[0].args[2]), "a GIF goes as a GIF, and a bare /forward caption leaves no caption at all");

    calls.length = 0;
    out = await inDm({ ...cmd("/forward -1001"), reply_to_message: undefined });
    check(calls.length === 0 && out[0]?.text.startsWith("Usage:"), "a bare /forward that isn't a reply gets the usage line");

    calls.length = 0;
    out = await deliver({ chat: { id: ANN.id, type: "private", first_name: "Ann" }, from: ANN, ...cmd("/forward -1001"), reply_to_message: sticker });
    check(calls.length === 0 && out.length === 0, "anyone else's reply /forward gets nothing");
    // Message links: Telegram's Copy Link names the chat, the topic and the message to reply to.
    const parsed = (t) => JSON.stringify(parseTarget(t));
    check(parsed("https://t.me/c/1234567890/42/5678") === '{"chatId":-1001234567890,"replyTo":5678,"threadId":42}', "a topic link gives the chat, topic and message");
    check(parsed("https://t.me/c/1234567890/5678") === '{"chatId":-1001234567890,"replyTo":5678}', "a link without a topic replies in the main thread");
    check(parsed("t.me/c/1234567890/5678?thread=42") === '{"chatId":-1001234567890,"replyTo":5678,"threadId":42}', "the older ?thread= form, and no https://");
    check(parsed("https://t.me/c/1234567890/1/5678") === '{"chatId":-1001234567890,"replyTo":5678}', "topic 1 (General) takes no thread id");
    check(parsed("https://t.me/somegroup/5678?single") === '{"chatId":"@somegroup","replyTo":5678}', "a public group's link posts to its @username");
    check(parsed("-1001:42") === '{"chatId":-1001,"threadId":42}' && parsed("-1001") === '{"chatId":-1001}', "plain ids still work");
    check(["https://t.me/c/123", "https://t.me/somegroup", "https://example.com/c/1/2", "https://t.me/c/1/2/3/4", "t.me/c/x/5"].every((t) => parseTarget(t) === null), "links that don't name a message are refused");

    out = await dm(owner, "/forward https://t.me/c/1001/42/555 no u");
    check(out[0]?.text === "no u" && out[0].other.includes('"message_thread_id":42') && out[0].other.includes('"reply_parameters":{"message_id":555}') && !out[0].other.includes("entities") && out[1]?.text === "Sent.", "a link target posts as a reply to that message, the link's own entity dropped");

    calls.length = 0;
    out = await inDm({ ...cmd("/forward https://t.me/c/1001/556"), reply_to_message: sticker });
    check(calls[0]?.m === "copyMessage" && calls[0].args[0] === -1001001 && calls[0].args[3].reply_parameters?.message_id === 556 && !("message_thread_id" in calls[0].args[3]), "a reply-to-send copy can reply to a linked message");

    calls.length = 0;
    out = await inDm({ photo: photo.photo, caption: "/forward https://t.me/c/1001/7/557 look", caption_entities: [{ type: "bot_command", offset: 0, length: 8 }, { type: "url", offset: 9, length: 26 }] });
    check(calls[0]?.m === "sendPhoto" && calls[0].args[2].caption === "look" && calls[0].args[2].reply_parameters?.message_id === 557 && calls[0].args[2].message_thread_id === 7, "a /forward caption can reply to a linked message");

    out = await dm(owner, "/forward https://t.me/c/1001 hi");
    check(out[0]?.text.startsWith("Usage:"), "a link with no message gets the usage line");
  } finally {
    Object.assign(Api.prototype, saved);
  }

  check((await dm(ANN, "/forward -1001 hacked")).length === 0, "anyone else's /forward gets nothing");
  check((await dm(ANN, "/chats")).length === 0, "anyone else's /chats gets nothing");
  check((await deliver({ chat: FORUM, from: owner, text: "/chats", entities: [{ type: "bot_command", offset: 0, length: 6 }] })).length === 0, "the owner's /chats in a group gets nothing");

  // A group upgraded to a supergroup leaves the directory under its old id.
  await deliver({ chat: PLAIN, from: ANN, migrate_to_chat_id: -1003 });
  check(!(await dm(owner, "/chats")).map((p) => p.text).join("\n").includes("Family"), "a migrated group's old id is forgotten");
}
