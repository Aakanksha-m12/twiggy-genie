/**
 * Twiggy Genie — SQLite connection and schema (node:sqlite, zero setup).
 *
 * One synchronous connection shared by the process. Tables cover users/auth,
 * single-user carts and previews, orders, and shared-link group orders.
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

// ---------------------------------------------------------------------------
// Database (SQLite via node:sqlite — synchronous, zero setup)
// ---------------------------------------------------------------------------

const DB_FILE = process.env.DB_PATH ?? "twiggy.db";
if (DB_FILE !== ":memory:") {
  try {
    mkdirSync(dirname(DB_FILE), { recursive: true });
  } catch {
    /* cwd exists */
  }
}

export const db = new DatabaseSync(DB_FILE);
db.exec("PRAGMA foreign_keys = ON;");
if (DB_FILE !== ":memory:") {
  try {
    db.exec("PRAGMA journal_mode = WAL;");
  } catch {
    /* some ephemeral filesystems do not support WAL */
  }
}

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  diet TEXT NOT NULL,
  allergens TEXT NOT NULL DEFAULT '[]',
  city TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  budget INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tokens_user ON tokens(user_id);
CREATE TABLE IF NOT EXISTS carts (
  user_id TEXT NOT NULL,
  dish_id TEXT NOT NULL,
  qty INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, dish_id)
);
CREATE TABLE IF NOT EXISTS previews (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  cart_hash TEXT NOT NULL,
  total INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_previews_user ON previews(user_id);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  restaurant_id TEXT NOT NULL,
  items TEXT NOT NULL,
  total INTEGER NOT NULL,
  prep_minutes INTEGER NOT NULL,
  eta_minutes INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  cancelled INTEGER NOT NULL DEFAULT 0,
  cancelled_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at);
CREATE TABLE IF NOT EXISTS group_orders (
  id TEXT PRIMARY KEY,
  share_token_hash TEXT UNIQUE NOT NULL,
  host_user_id TEXT NOT NULL,
  restaurant_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  order_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  closed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_group_orders_host ON group_orders(host_user_id, created_at);
CREATE TABLE IF NOT EXISTS group_participants (
  group_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_group_participants_user ON group_participants(user_id, joined_at);
CREATE TABLE IF NOT EXISTS group_items (
  group_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  dish_id TEXT NOT NULL,
  qty INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id, dish_id)
);
CREATE TABLE IF NOT EXISTS group_previews (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  host_user_id TEXT NOT NULL,
  items_hash TEXT NOT NULL,
  total INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_group_previews_group ON group_previews(group_id);
`);

export function q<T = any>(sql: string, ...params: any[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}
export function q1<T = any>(sql: string, ...params: any[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}
export function run(sql: string, ...params: any[]): void {
  db.prepare(sql).run(...params);
}
