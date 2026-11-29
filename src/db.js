import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { config } from './config.js';

// Instalações antigas (quando o projeto se chamava Assist) continuam usando o banco que já têm.
const legacyDb = path.join(config.dataDir, 'assist.db');
const dbFile = fs.existsSync(legacyDb) ? legacyDb : path.join(config.dataDir, 'reflex.db');
const db = new DatabaseSync(dbFile);

db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS users (
    chat_id    TEXT PRIMARY KEY,
    name       TEXT,
    summary    TEXT DEFAULT '',
    created_at INTEGER NOT NULL,
    last_seen  INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    role    TEXT NOT NULL CHECK (role IN ('user','model')),
    content TEXT NOT NULL,
    ts      INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, id);
  CREATE TABLE IF NOT EXISTS memories (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    fact    TEXT NOT NULL,
    ts      INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_memories_chat ON memories(chat_id);
  CREATE TABLE IF NOT EXISTS reminders (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    text    TEXT NOT NULL,
    due_at  INTEGER NOT NULL,
    status  TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','cancelled','failed')),
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(status, due_at);
`);

// Migração: colunas de embedding nas memórias (bancos criados antes da busca por relevância).
{
  const cols = db.prepare('PRAGMA table_info(memories)').all().map((c) => c.name);
  if (!cols.includes('embedding')) db.exec('ALTER TABLE memories ADD COLUMN embedding BLOB');
  if (!cols.includes('emb_model')) db.exec('ALTER TABLE memories ADD COLUMN emb_model TEXT');
}

const q = {
  upsertUser: db.prepare(`
    INSERT INTO users (chat_id, name, created_at, last_seen) VALUES (?, ?, ?, ?)
    ON CONFLICT(chat_id) DO UPDATE SET name = COALESCE(excluded.name, users.name), last_seen = excluded.last_seen`),
  getUser: db.prepare('SELECT * FROM users WHERE chat_id = ?'),
  setSummary: db.prepare('UPDATE users SET summary = ? WHERE chat_id = ?'),

  addMessage: db.prepare('INSERT INTO messages (chat_id, role, content, ts) VALUES (?, ?, ?, ?)'),
  history: db.prepare('SELECT id, role, content, ts FROM messages WHERE chat_id = ? ORDER BY id ASC'),
  countMessages: db.prepare('SELECT COUNT(*) AS n FROM messages WHERE chat_id = ?'),
  deleteUpTo: db.prepare('DELETE FROM messages WHERE chat_id = ? AND id <= ?'),
  clearMessages: db.prepare('DELETE FROM messages WHERE chat_id = ?'),

  addMemory: db.prepare('INSERT INTO memories (chat_id, fact, ts) VALUES (?, ?, ?)'),
  memories: db.prepare('SELECT id, fact FROM memories WHERE chat_id = ? ORDER BY id ASC'),
  memoriesFull: db.prepare('SELECT id, fact, ts, embedding, emb_model FROM memories WHERE chat_id = ? ORDER BY id ASC'),
  countMemories: db.prepare('SELECT COUNT(*) AS n FROM memories WHERE chat_id = ?'),
  setEmbedding: db.prepare('UPDATE memories SET embedding = ?, emb_model = ? WHERE id = ?'),
  deleteMemory: db.prepare('DELETE FROM memories WHERE chat_id = ? AND id = ?'),
  clearMemories: db.prepare('DELETE FROM memories WHERE chat_id = ?'),

  addReminder: db.prepare('INSERT INTO reminders (chat_id, text, due_at, created_at) VALUES (?, ?, ?, ?)'),
  pendingReminders: db.prepare(`SELECT id, text, due_at FROM reminders WHERE chat_id = ? AND status = 'pending' ORDER BY due_at ASC`),
  dueReminders: db.prepare(`SELECT * FROM reminders WHERE status = 'pending' AND due_at <= ? ORDER BY due_at ASC LIMIT 20`),
  setReminderStatus: db.prepare('UPDATE reminders SET status = ? WHERE id = ?'),
  cancelReminder: db.prepare(`UPDATE reminders SET status = 'cancelled' WHERE chat_id = ? AND id = ? AND status = 'pending'`),
};

export const store = {
  touchUser(chatId, name) {
    const now = Date.now();
    q.upsertUser.run(chatId, name || null, now, now);
    return q.getUser.get(chatId);
  },
  getUser: (chatId) => q.getUser.get(chatId),
  setSummary: (chatId, summary) => q.setSummary.run(summary, chatId),

  addMessage: (chatId, role, content) => q.addMessage.run(chatId, role, content, Date.now()),
  history: (chatId) => q.history.all(chatId),
  countMessages: (chatId) => q.countMessages.get(chatId).n,
  deleteMessagesUpTo: (chatId, id) => q.deleteUpTo.run(chatId, id),

  addMemory: (chatId, fact) => Number(q.addMemory.run(chatId, fact, Date.now()).lastInsertRowid),
  memories: (chatId) => q.memories.all(chatId),
  memoriesFull: (chatId) => q.memoriesFull.all(chatId),
  countMemories: (chatId) => q.countMemories.get(chatId).n,
  setMemoryEmbedding: (id, embedding, model) => q.setEmbedding.run(embedding, model, id),
  deleteMemory: (chatId, id) => q.deleteMemory.run(chatId, id).changes > 0,

  addReminder: (chatId, text, dueAt) => Number(q.addReminder.run(chatId, text, dueAt, Date.now()).lastInsertRowid),
  pendingReminders: (chatId) => q.pendingReminders.all(chatId),
  dueReminders: (now) => q.dueReminders.all(now),
  setReminderStatus: (id, status) => q.setReminderStatus.run(status, id),
  cancelReminder: (chatId, id) => q.cancelReminder.run(chatId, id).changes > 0,

  resetChat(chatId, { memories = false } = {}) {
    q.clearMessages.run(chatId);
    q.setSummary.run('', chatId);
    if (memories) q.clearMemories.run(chatId);
  },
};
