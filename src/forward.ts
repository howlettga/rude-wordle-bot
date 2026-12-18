import { Composer, GrammyError, type MiddlewareFn } from "grammy";
import type { Message, MessageEntity } from "grammy/types";
import type { MyContext } from "./context.js";
import type { StorageService } from "./storage-service.js";
import type { DirectoryChat } from "./durable-objects/chat-directory.js";
import { escapeHtml } from "./util.js";

// Owner-only, invisible (not in the / menu — see the README's "Invisible commands"), and only in the owner's private
// chat with the bot:
//   /chats                              -> every group the bot has seen, and its forum topics, each as a tap-to-copy
//                                          "/forward <target>" line
//   /forward <chatId>[:<topicId>] text  -> the bot posts `text` there as itself. Formatting (bold, links, ...) carries
//                                          over. No topic means the chat's main thread (General, in a forum).
//   /forward <message link> text        -> the same, as a reply to that message. The link is Telegram's Copy Link on a
//                                          message (t.me/c/<chat>/[<topic>/]<message>, or t.me/<username>/...), and works
//                                          as the target in every form below too
//   the same, as a reply                -> the bot posts a copy of the replied-to message (a sticker, photo, voice note,
//                                          anything); text after the target replaces its caption, and is refused (with
//                                          a reply saying so) when it can't have one
//   the same, as a photo's caption      -> the photo (video, GIF, file, audio, voice) goes with the rest as its caption
// Anyone else gets no response, same as the other owner commands.

// The command, then the target as one token: <chatId>[:<topicId>] or a message link (see parseTarget).
const COMMAND_AND_TARGET = /^\/\w+(?:@\w+)?[ \t]+(\S+)(?:\s+|$)/;
const MAX_MESSAGE = 4000;
const USAGE =
  "Usage: /forward <chat>[:<topic>] text\nOr reply to anything with /forward <chat>[:<topic>], plus text to replace its caption.\nA message's link as the target replies to it.\n/chats lists them.";

// Every group message feeds the chat directory (see ChatDirectory): the chat's title, and in a forum topic the topic's
// id and, when the message reveals it, its name. Registered in bot.ts ahead of every gate, so a conversation's waitFor
// can't swallow a message before it's seen. Never throws, always calls next().
export function directoryHook(storage: StorageService): MiddlewareFn<MyContext> {
  return async (ctx, next) => {
    try {
      await observe(storage, ctx);
    } catch (err) {
      console.error("chat directory hook failed", ctx.chat?.id, err);
    }
    await next();
  };
}

async function observe(storage: StorageService, ctx: MyContext) {
  const msg = ctx.message;
  const chat = ctx.chat;
  if (!msg || !chat || (chat.type !== "group" && chat.type !== "supergroup")) {
    return;
  }
  if (msg.migrate_to_chat_id !== undefined) {
    await storage.forgetDirectoryChat(chat.id);
    return;
  }
  const entry = { chatId: chat.id, title: chat.title, type: chat.type === "supergroup" && chat.is_forum ? "forum" : chat.type };
  if (!msg.is_topic_message || msg.message_thread_id === undefined) {
    await storage.recordDirectoryChat(entry);
    return;
  }
  // In a topic, a message that isn't a real reply carries the topic's root message, whose forum_topic_created has the
  // name (see realReplyTo in context.ts).
  const root = msg.reply_to_message?.message_id === msg.message_thread_id ? msg.reply_to_message : undefined;
  const name = msg.forum_topic_created?.name ?? msg.forum_topic_edited?.name ?? root?.forum_topic_created?.name ?? null;
  await storage.recordDirectoryChat(entry, { threadId: msg.message_thread_id, name });
}

export class ForwardComposer extends Composer<MyContext> {
  constructor(
    private storage: StorageService,
    private ownerChatId: number | undefined
  ) {
    super();
    const ownerDm = this.chatType("private").filter((ctx) => this.ownerChatId !== undefined && ctx.from?.id === this.ownerChatId);
    ownerDm.command("chats", (ctx) => this.handleChats(ctx));
    ownerDm.command("forward", (ctx) => this.handleForward(ctx));
    // command() only reads a message's text, never a caption, so a photo sent with /forward as its caption needs its own.
    ownerDm.on("message:caption").filter((ctx) => /^\/forward(?:@\w+)?(?:\s|$)/.test(ctx.message.caption), (ctx) => this.handleForward(ctx));
  }

  private async handleChats(ctx: MyContext) {
    const chats = await this.storage.listDirectoryChats();
    if (chats.length === 0) {
      await ctx.reply("No chats yet. I learn them as people talk.");
      return;
    }
    for (const text of pack(chats.map(chatBlock))) {
      await ctx.reply(text, { parse_mode: "HTML" });
    }
  }

  private async handleForward(ctx: MyContext) {
    const msg = ctx.message;
    if (!msg) {
      return;
    }
    // The command is the text, or the caption of a photo (video, file, ...) sent with it.
    const inCaption = msg.text === undefined;
    const raw = msg.text ?? msg.caption ?? "";
    const command = COMMAND_AND_TARGET.exec(raw);
    const target = command ? parseTarget(command[1]!) : null;
    if (!command || !target) {
      await ctx.reply(USAGE);
      return;
    }
    const { chatId } = target;
    const thread = {
      ...(target.threadId !== undefined && { message_thread_id: target.threadId }),
      ...(target.replyTo !== undefined && { reply_parameters: { message_id: target.replyTo } }),
    };
    const body = raw.slice(command[0].length);
    const entities = shiftEntities((inCaption ? msg.caption_entities : msg.entities) ?? [], command[0].length);
    const text = body.trim() !== "" ? { body, entities } : null;
    const reply = msg.reply_to_message;

    let send: () => Promise<unknown>;
    if (inCaption) {
      // Sent again by file id rather than copied, so the /forward caption can never come along: copyMessage keeps the
      // original caption unless it's given a new one.
      const resend = resendMedia(ctx, chatId, msg, { ...thread, ...captionOf(text) });
      if (!resend) {
        await ctx.reply("I can't send that kind of message. Nothing sent.");
        return;
      }
      send = resend;
    } else if (reply) {
      if (text && !takesCaption(reply)) {
        await ctx.reply(`${kindOf(reply)} can't take a caption. Nothing sent.`);
        return;
      }
      send = () => ctx.api.copyMessage(chatId, msg.chat.id, reply.message_id, { ...thread, ...captionOf(text) });
    } else if (text) {
      send = () =>
        ctx.api.sendMessage(chatId, text.body, {
          ...thread,
          ...(text.entities.length > 0 && { entities: text.entities }),
          link_preview_options: { is_disabled: true },
        });
    } else {
      await ctx.reply(USAGE);
      return;
    }

    try {
      await send();
    } catch (err) {
      await ctx.reply(`Didn't send: ${err instanceof GrammyError ? err.description : String(err)}`);
      return;
    }
    await ctx.reply("Sent.");
  }
}

type Target = { chatId: number | string; threadId?: number; replyTo?: number };

// A target token: "-1001234:42" (chat, optional topic), or a message's link from Telegram's Copy Link, which also names
// the message to reply to. A private supergroup's link is t.me/c/<chat>/<message>, where <chat> is the id without its
// -100, and t.me/c/<chat>/<topic>/<message> in a topic (older clients: ?thread=<topic>). A public one has the username
// in place of c/<chat>, and the bot can post to "@username" directly. Topic 1 is General, which takes no thread id.
export function parseTarget(token: string): Target | null {
  const id = /^(-?\d+)(?::(\d+))?$/.exec(token);
  if (id) {
    return { chatId: Number(id[1]), ...(id[2] !== undefined && { threadId: Number(id[2]) }) };
  }
  if (!/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\//i.test(token)) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(/^https?:/i.test(token) ? token : `https://${token}`);
  } catch {
    return null;
  }
  const parts = url.pathname.split("/").filter(Boolean);
  let chatId: number | string;
  if (parts[0] === "c" && /^\d+$/.test(parts[1] ?? "")) {
    chatId = Number(`-100${parts[1]}`);
    parts.splice(0, 2);
  } else if (/^[A-Za-z]\w{3,}$/.test(parts[0] ?? "")) {
    chatId = `@${parts[0]}`;
    parts.splice(0, 1);
  } else {
    return null;
  }
  if ((parts.length !== 1 && parts.length !== 2) || !parts.every((p) => /^\d+$/.test(p))) {
    return null;
  }
  const replyTo = Number(parts.at(-1));
  const thread = parts.length === 2 ? Number(parts[0]) : Number(url.searchParams.get("thread") ?? NaN);
  return { chatId, replyTo, ...(Number.isInteger(thread) && thread > 1 && { threadId: thread }) };
}

type Body = { body: string; entities: MessageEntity[] };

function captionOf(text: Body | null) {
  if (!text) {
    return {};
  }
  return { caption: text.body, ...(text.entities.length > 0 && { caption_entities: text.entities }) };
}

function takesCaption(msg: Message): boolean {
  return !!(msg.photo || msg.video || msg.animation || msg.document || msg.audio || msg.voice);
}

// For the "can't take a caption" reply.
function kindOf(msg: Message): string {
  if (msg.sticker) return "A sticker";
  if (msg.video_note) return "A video message";
  if (msg.poll) return "A poll";
  if (msg.dice) return "A dice roll";
  if (msg.venue) return "A venue";
  if (msg.location) return "A location";
  if (msg.contact) return "A contact";
  if (msg.text !== undefined) return "A text message";
  return "That";
}

// The media of a message whose caption held the /forward, sent again by file id with only the given caption. Null for a
// message with no media this can send. The spoiler blur comes along.
function resendMedia(
  ctx: MyContext,
  chatId: number | string,
  msg: Message,
  opts: { message_thread_id?: number; reply_parameters?: { message_id: number }; caption?: string; caption_entities?: MessageEntity[] }
): (() => Promise<unknown>) | null {
  const spoiler = msg.has_media_spoiler ? { has_spoiler: true } : {};
  if (msg.photo) return () => ctx.api.sendPhoto(chatId, msg.photo!.at(-1)!.file_id, { ...opts, ...spoiler });
  // An animation's message also carries it as a document, so it's checked first.
  if (msg.animation) return () => ctx.api.sendAnimation(chatId, msg.animation!.file_id, { ...opts, ...spoiler });
  if (msg.video) return () => ctx.api.sendVideo(chatId, msg.video!.file_id, { ...opts, ...spoiler });
  if (msg.audio) return () => ctx.api.sendAudio(chatId, msg.audio!.file_id, opts);
  if (msg.voice) return () => ctx.api.sendVoice(chatId, msg.voice!.file_id, opts);
  if (msg.document) return () => ctx.api.sendDocument(chatId, msg.document!.file_id, opts);
  return null;
}

// The command's own entities, moved to start at the body. An entity that starts before the body (the /forward itself,
// or one that straddles the target) is dropped.
function shiftEntities(entities: MessageEntity[], start: number): MessageEntity[] {
  return entities.filter((e) => e.offset >= start).map((e) => ({ ...e, offset: e.offset - start }));
}

function chatBlock(chat: DirectoryChat): string {
  const line = (target: string, label: string) => `<code>/forward ${target}</code> ${escapeHtml(label)}`.trimEnd();
  const lines = [`<b>${escapeHtml(chat.title)}</b>`, line(String(chat.chatId), chat.type === "forum" ? "General" : "")];
  for (const topic of chat.topics) {
    lines.push(line(`${chat.chatId}:${topic.threadId}`, topic.name ?? `topic ${topic.threadId}`));
  }
  return lines.join("\n");
}

// Chat blocks joined into as few messages as fit under Telegram's limit.
function pack(blocks: string[]): string[] {
  const out: string[] = [];
  let current = "";
  for (const block of blocks) {
    if (current && current.length + 2 + block.length > MAX_MESSAGE) {
      out.push(current);
      current = "";
    }
    current = current ? `${current}\n\n${block}` : block;
  }
  if (current) {
    out.push(current);
  }
  return out;
}
