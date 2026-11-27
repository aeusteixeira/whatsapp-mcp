import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

mkdirSync(dirname(config.dbPath), { recursive: true });

export const db = new DatabaseSync(config.dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    chat_jid TEXT NOT NULL,
    sender_jid TEXT,
    sender_name TEXT,
    from_me INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL,
    type TEXT NOT NULL,
    ts INTEGER NOT NULL,
    quoted_id TEXT,
    mentions_me INTEGER NOT NULL DEFAULT 0,
    reply_to_me INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS messages_chat_ts ON messages (chat_jid, ts);
  CREATE INDEX IF NOT EXISTS messages_ts ON messages (ts);

  -- Conversas vistas: nome de quem fala no privado, telefone quando o WhatsApp manda LID,
  -- e até quando ela foi dada como resolvida sem resposta.
  CREATE TABLE IF NOT EXISTS chats (
    jid TEXT PRIMARY KEY,
    name TEXT,
    phone TEXT,
    is_group INTEGER NOT NULL,
    resolved_until INTEGER NOT NULL DEFAULT 0
  );
`);

export type StoredMessage = {
  id: string;
  chat_jid: string;
  sender_jid: string | null;
  sender_name: string | null;
  from_me: number;
  text: string;
  type: string;
  ts: number;
  quoted_id: string | null;
  mentions_me: number;
  reply_to_me: number;
};

export type Chat = {
  jid: string;
  name: string | null;
  phone: string | null;
  is_group: number;
  resolved_until: number;
};

const insertMessage = db.prepare(`
  INSERT OR IGNORE INTO messages
    (id, chat_jid, sender_jid, sender_name, from_me, text, type, ts, quoted_id, mentions_me, reply_to_me)
  VALUES
    (:id, :chat_jid, :sender_jid, :sender_name, :from_me, :text, :type, :ts, :quoted_id, :mentions_me, :reply_to_me)
`);

export function saveMessage(message: StoredMessage): void {
  insertMessage.run(message);
}

/** Cria a conversa ou atualiza nome/telefone (só sobrescreve com valor novo, nunca com vazio). */
export function upsertChat(jid: string, isGroup: boolean, name: string | null, phone: string | null): void {
  db.prepare(
    `INSERT INTO chats (jid, name, phone, is_group) VALUES (?, ?, ?, ?)
     ON CONFLICT (jid) DO UPDATE SET
       name = COALESCE(excluded.name, chats.name),
       phone = COALESCE(excluded.phone, chats.phone)`,
  ).run(jid, name, phone, isGroup ? 1 : 0);
}

export function getChat(jid: string): Chat | undefined {
  return db.prepare('SELECT * FROM chats WHERE jid = ?').get(jid) as Chat | undefined;
}

export function privateChats(): Chat[] {
  return db.prepare('SELECT * FROM chats WHERE is_group = 0').all() as Chat[];
}

/** Grupos que já mandaram mensagem (liberados ou não; dos não liberados só fica o JID e o nome). */
export function seenGroups(): Chat[] {
  return db.prepare('SELECT * FROM chats WHERE is_group = 1 ORDER BY name').all() as Chat[];
}

export function setChatName(jid: string, name: string): void {
  db.prepare('UPDATE chats SET name = ? WHERE jid = ?').run(name, jid);
}

export function markResolved(jid: string, ts: number): void {
  db.prepare('UPDATE chats SET resolved_until = ? WHERE jid = ?').run(ts, jid);
}

export function isMyMessage(id: string): boolean {
  return db.prepare('SELECT 1 FROM messages WHERE id = ? AND from_me = 1').get(id) !== undefined;
}

export function getMessage(id: string): StoredMessage | undefined {
  return db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as StoredMessage | undefined;
}

export function recentMessages(chatJid: string, sinceTs: number, limit: number): StoredMessage[] {
  const rows = db
    .prepare('SELECT * FROM messages WHERE chat_jid = ? AND ts >= ? ORDER BY ts DESC LIMIT ?')
    .all(chatJid, sinceTs, limit) as StoredMessage[];
  return rows.reverse();
}

export function searchMessages(term: string, chatJids: string[], sinceTs: number, limit: number): StoredMessage[] {
  const placeholders = chatJids.map(() => '?').join(',');
  return db
    .prepare(
      `SELECT * FROM messages
       WHERE chat_jid IN (${placeholders}) AND ts >= ? AND text LIKE ? ESCAPE '\\'
       ORDER BY ts DESC LIMIT ?`,
    )
    .all(...chatJids, sinceTs, `%${term.replace(/[\\%_]/g, '\\$&')}%`, limit) as StoredMessage[];
}

/**
 * Mensagens que esperam resposta sua: no privado, tudo que chegou depois da sua última mensagem;
 * em grupo, só menção ou resposta a você. Some quando você fala na conversa ou ela é dada como resolvida.
 */
export function awaitingReply(chatJids: string[], sinceTs: number): StoredMessage[] {
  const placeholders = chatJids.map(() => '?').join(',');
  return db
    .prepare(
      `SELECT m.* FROM messages m
       JOIN chats c ON c.jid = m.chat_jid
       WHERE m.chat_jid IN (${placeholders}) AND m.ts >= ? AND m.from_me = 0
         AND m.ts > c.resolved_until
         AND (c.is_group = 0 OR m.mentions_me = 1 OR m.reply_to_me = 1)
         AND NOT EXISTS (
           SELECT 1 FROM messages mine
           WHERE mine.chat_jid = m.chat_jid AND mine.from_me = 1
             AND (mine.ts > m.ts OR (mine.ts = m.ts AND mine.rowid > m.rowid))
         )
       ORDER BY m.ts ASC`,
    )
    .all(...chatJids, sinceTs) as StoredMessage[];
}

export function chatStats(chatJid: string, sinceTs: number): { total: number; last_ts: number | null } {
  return db
    .prepare('SELECT COUNT(*) AS total, MAX(ts) AS last_ts FROM messages WHERE chat_jid = ? AND ts >= ?')
    .get(chatJid, sinceTs) as { total: number; last_ts: number | null };
}

/** Conversas com movimento desde sinceTs, da mais recente pra mais antiga. */
export function activeChatJids(sinceTs: number): string[] {
  return (
    db
      .prepare('SELECT chat_jid FROM messages WHERE ts >= ? GROUP BY chat_jid ORDER BY MAX(ts) DESC')
      .all(sinceTs) as Array<{ chat_jid: string }>
  ).map((row) => row.chat_jid);
}

/** Quem falou na conversa (pra transformar "@Fulano" em menção). */
export function participants(chatJid: string): Array<{ sender_jid: string; sender_name: string | null }> {
  return db
    .prepare(
      `SELECT sender_jid, sender_name FROM messages
       WHERE chat_jid = ? AND sender_jid IS NOT NULL
       GROUP BY sender_jid ORDER BY MAX(ts) DESC`,
    )
    .all(chatJid) as Array<{ sender_jid: string; sender_name: string | null }>;
}

export function pruneOldMessages(): void {
  const limit = Math.floor(Date.now() / 1000) - config.retentionDays * 86400;
  db.prepare('DELETE FROM messages WHERE ts < ?').run(limit);
}
