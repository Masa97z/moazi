import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { parseHandle } from './util.js';

const ROOT = path.resolve(import.meta.dirname, '..');
fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
export const db = new DatabaseSync(path.join(ROOT, 'data', 'monitor.db'));

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 30000;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  project TEXT,
  logo_url TEXT,
  sort INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  handle TEXT,
  url TEXT NOT NULL,
  note TEXT,
  external_id TEXT,
  name TEXT,
  avatar_url TEXT,
  followers INTEGER,
  posts_count INTEGER,
  source TEXT,
  last_fetched_at TEXT,
  last_error TEXT,
  active INTEGER DEFAULT 1,
  UNIQUE(platform, url)
);
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  external_id TEXT NOT NULL,
  url TEXT,
  text TEXT,
  media_type TEXT,
  thumbnail_url TEXT,
  published_at TEXT,
  views INTEGER,
  likes INTEGER,
  comments INTEGER,
  shares INTEGER,
  fetched_at TEXT,
  UNIQUE(platform, external_id)
);
CREATE INDEX IF NOT EXISTS idx_posts_published ON posts(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_account ON posts(account_id);
CREATE TABLE IF NOT EXISTS follower_snapshots (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  followers INTEGER,
  PRIMARY KEY(account_id, day)
);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS fetch_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT, finished_at TEXT, ok INTEGER, failed INTEGER, new_posts INTEGER
);
`);

// أعمدة أضيفت لاحقاً (ترقية قواعد البيانات القديمة)
for (const [col, type] of [['last_error_detail', 'TEXT'], ['last_success_at', 'TEXT'], ['last_apify_at', 'TEXT'], ['scraper_error', 'TEXT'], ['scraper_at', 'TEXT']]) {
  const cols = db.prepare('PRAGMA table_info(accounts)').all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE accounts ADD COLUMN ${col} ${type}`);
}
export const kv = {
  get: (k) => db.prepare('SELECT v FROM kv WHERE k=?').get(k)?.v ?? null,
  set: (k, v) => db.prepare('INSERT OR REPLACE INTO kv(k,v) VALUES(?,?)').run(k, v == null ? null : String(v)),
};

// تحميل ملف المجموعات (seed) إلى قاعدة البيانات
export function seed() {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'groups.json'), 'utf8'));
  const upG = db.prepare(`INSERT INTO groups(slug,name,project,logo_url,sort) VALUES(?,?,?,?,?)
    ON CONFLICT(slug) DO UPDATE SET name=excluded.name, project=excluded.project,
    logo_url=COALESCE(NULLIF(excluded.logo_url,''), groups.logo_url), sort=excluded.sort`);
  const getG = db.prepare('SELECT id FROM groups WHERE slug=?');
  const upA = db.prepare(`INSERT INTO accounts(group_id,platform,handle,url,note) VALUES(?,?,?,?,?)
    ON CONFLICT(platform,url) DO UPDATE SET group_id=excluded.group_id, handle=excluded.handle, note=excluded.note, active=1`);
  const seen = new Set();
  cfg.groups.forEach((g, i) => {
    upG.run(g.slug, g.name, cfg.projects?.[g.project] || g.project || '', g.logo_url || '', i);
    const gid = getG.get(g.slug).id;
    for (const a of g.accounts) {
      upA.run(gid, a.platform, parseHandle(a.platform, a.url), a.url, a.note || null);
      seen.add(`${a.platform}|${a.url}`);
    }
  });
  // تعطيل الحسابات المحذوفة من الملف
  for (const a of db.prepare('SELECT id, platform, url FROM accounts').all()) {
    if (!seen.has(`${a.platform}|${a.url}`)) db.prepare('UPDATE accounts SET active=0 WHERE id=?').run(a.id);
  }
  return cfg.groups.length;
}
