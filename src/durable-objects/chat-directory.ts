import { DurableObject } from "cloudflare:workers";
import type { Env } from "../main.js";

export type DirectoryChat = {
  chatId: number;
  title: string;
  type: string;
  topics: { threadId: number; name: string | null }[];
};

// A single global instance (always addressed via idFromName("global")), same pattern as PetRegistry: the groups the bot
// has seen a message in, and their forum topics, so the owner's /chats can list what /forward can target. The Bot API
// can't list a bot's chats or a forum's topics, so this is the only record of them. Fed by directoryHook (forward.ts) on
// every group message; the upserts only write when a title or topic name actually changed.
export class ChatDirectory extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS chats (
        chat_id INTEGER PRIMARY KEY,
        title TEXT NOT NULL,
        type TEXT NOT NULL
      )
    `);
    // name is null until a message reveals it (the topic's creation, a rename, or any message in it that carries the
    // topic's root message).
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS topics (
        chat_id INTEGER NOT NULL,
        thread_id INTEGER NOT NULL,
        name TEXT,
        PRIMARY KEY (chat_id, thread_id)
      )
    `);
  }

  async record(chat: { chatId: number; title: string; type: string }, topic?: { threadId: number; name: string | null }): Promise<void> {
    this.ctx.storage.sql.exec(
      `INSERT INTO chats (chat_id, title, type) VALUES (?, ?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET title = excluded.title, type = excluded.type
       WHERE title IS NOT excluded.title OR type IS NOT excluded.type`,
      chat.chatId,
      chat.title,
      chat.type
    );
    if (topic) {
      this.ctx.storage.sql.exec(
        `INSERT INTO topics (chat_id, thread_id, name) VALUES (?, ?, ?)
         ON CONFLICT(chat_id, thread_id) DO UPDATE SET name = excluded.name
         WHERE excluded.name IS NOT NULL AND name IS NOT excluded.name`,
        chat.chatId,
        topic.threadId,
        topic.name
      );
    }
  }

  // A group upgraded to a supergroup gets a new id; the old one can't be posted to anymore.
  async forget(chatId: number): Promise<void> {
    this.ctx.storage.sql.exec(`DELETE FROM topics WHERE chat_id = ?`, chatId);
    this.ctx.storage.sql.exec(`DELETE FROM chats WHERE chat_id = ?`, chatId);
  }

  async list(): Promise<DirectoryChat[]> {
    const chats = this.ctx.storage.sql
      .exec<{ chat_id: number; title: string; type: string }>(`SELECT chat_id, title, type FROM chats ORDER BY title COLLATE NOCASE`)
      .toArray();
    const topics = this.ctx.storage.sql
      .exec<{ chat_id: number; thread_id: number; name: string | null }>(
        `SELECT chat_id, thread_id, name FROM topics ORDER BY name IS NULL, name COLLATE NOCASE, thread_id`
      )
      .toArray();
    return chats.map((c) => ({
      chatId: c.chat_id,
      title: c.title,
      type: c.type,
      topics: topics.filter((t) => t.chat_id === c.chat_id).map((t) => ({ threadId: t.thread_id, name: t.name })),
    }));
  }
}
