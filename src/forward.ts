import { Composer, GrammyError, type MiddlewareFn } from "grammy";
import type { MessageEntity } from "grammy/types";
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
// Anyone else gets no response, same as the other owner commands.

const TARGET = /^\/\w+(?:@\w+)?[ \t]+(-?\d+)(?::(\d+))?(?:\s+|$)/;
const MAX_MESSAGE = 4000;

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
    const text = msg?.text ?? "";
    const target = TARGET.exec(text);
    const body = target ? text.slice(target[0].length) : "";
    if (!msg || !target || body.trim() === "") {
      await ctx.reply("Usage: /forward <chat>[:<topic>] text\n/chats lists them.");
      return;
    }

    const chatId = Number(target[1]);
    const threadId = target[2] !== undefined ? Number(target[2]) : undefined;
    const entities = shiftEntities(msg.entities ?? [], target[0].length);
    try {
      await ctx.api.sendMessage(chatId, body, {
        ...(threadId !== undefined && { message_thread_id: threadId }),
        ...(entities.length > 0 && { entities }),
        link_preview_options: { is_disabled: true },
      });
    } catch (err) {
      await ctx.reply(`Didn't send: ${err instanceof GrammyError ? err.description : String(err)}`);
      return;
    }
    await ctx.reply("Sent.");
  }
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
