// The chat's most recent card of a kind (/store, /pet), remembered so a sale, an upgrade, a feed or a medicine made in
// the store page can edit it. One row (id = 1) per Durable Object, replaced by each new card; older cards are left as they
// are. thread_id is NULL outside forum topics. Shared by the Store and Pet DOs, which each own their own `cards` table.
// A DO that remembers more about its card (the Pet DO's pet_id) adds a column after creating the table, and sets it itself.
// Types only, so nothing here pulls in the Workers runtime.

export interface CardRef {
  messageId: number;
  threadId: number | null;
}

export const CREATE_CARDS_TABLE_SQL = `
  CREATE TABLE cards (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    message_id INTEGER NOT NULL,
    thread_id INTEGER,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`;

export function recordCard(sql: SqlStorage, card: CardRef): void {
  sql.exec(
    `INSERT INTO cards (id, message_id, thread_id) VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET message_id = excluded.message_id, thread_id = excluded.thread_id, updated_at = datetime('now')`,
    card.messageId,
    card.threadId
  );
}

export function latestCard(sql: SqlStorage): CardRef | null {
  const row = sql
    .exec<{ message_id: number; thread_id: number | null }>(`SELECT message_id, thread_id FROM cards WHERE id = 1`)
    .toArray()[0];
  return row ? { messageId: row.message_id, threadId: row.thread_id } : null;
}
