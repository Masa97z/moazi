import crypto from 'node:crypto';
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
// ملف groups.json:
//  - أول تشغيل: يملأ قاعدة البيانات بالكامل
//  - بعد ذلك: عند تعديل الملف تُضاف المجموعات والصفحات الجديدة فقط، ولا يُغيَّر أو يُحذف ما عدّله الأدمن
//  - RESEED_FROM_CONFIG=1 يفرض المزامنة الكاملة من الملف
export function seed() {
  const raw = fs.readFileSync(path.join(ROOT, 'config', 'groups.json'), 'utf8');
  const hash = crypto.createHash('sha1').update(raw).digest('hex');
  const first = kv.get('seeded') !== '1';
  const force = process.env.RESEED_FROM_CONFIG === '1';
  if (!first && !force && kv.get('config_hash') === hash) return 0;
  const cfg = JSON.parse(raw);
  const full = first || force;
  const upG = db.prepare(full
    ? `INSERT INTO groups(slug,name,project,logo_url,sort) VALUES(?,?,?,?,?)
       ON CONFLICT(slug) DO UPDATE SET name=excluded.name, project=excluded.project,
       logo_url=COALESCE(NULLIF(excluded.logo_url,''), groups.logo_url), sort=excluded.sort`
    : `INSERT INTO groups(slug,name,project,logo_url,sort) VALUES(?,?,?,?,?) ON CONFLICT(slug) DO NOTHING`);
  const getG = db.prepare('SELECT id FROM groups WHERE slug=?');
  const upA = db.prepare(full
    ? `INSERT INTO accounts(group_id,platform,handle,url,note,name) VALUES(?,?,?,?,?,?)
       ON CONFLICT(platform,url) DO UPDATE SET group_id=excluded.group_id, handle=excluded.handle, note=excluded.note, name=COALESCE(accounts.name, excluded.name), active=1`
    : `INSERT INTO accounts(group_id,platform,handle,url,note,name) VALUES(?,?,?,?,?,?) ON CONFLICT(platform,url) DO NOTHING`);
  const maxSort = db.prepare('SELECT COALESCE(MAX(sort),0) m FROM groups').get().m;
  // في وضع الدمج: مجموعة جديدة في الملف تأخذ حساباتها حتى لو كانت موجودة سابقاً في مجموعة أخرى،
  // ونقل مجموعة بين مشاريع الملف يُطبَّق ما لم يضعها المدير في مشروع خاص به
  const cfgProjects = new Set(Object.values(cfg.projects || {}));
  const moveA = db.prepare('UPDATE accounts SET group_id=? WHERE platform=? AND url=?');
  const setProj = db.prepare('UPDATE groups SET project=? WHERE slug=? AND project<>?');
  let added = 0;
  cfg.groups.forEach((g, i) => {
    const proj = cfg.projects?.[g.project] || g.project || '';
    const isNew = !getG.get(g.slug);
    upG.run(g.slug, g.name, proj, g.logo_url || '', full ? i : maxSort + i + 1);
    const gid = getG.get(g.slug).id;
    if (!full && !isNew) {
      const cur = db.prepare('SELECT project FROM groups WHERE id=?').get(gid).project;
      if (cfgProjects.has(cur)) setProj.run(proj, g.slug, proj);
    }
    for (const a of g.accounts) {
      const ch = Number(upA.run(gid, a.platform, parseHandle(a.platform, a.url), a.url, a.note || null, a.name || null).changes);
      added += ch;
      if (!full && isNew && !ch) moveA.run(gid, a.platform, a.url);
    }
  });
  kv.set('seeded', '1');
  kv.set('config_hash', hash);
  if (!full && added) console.log(`📥 أُضيفت ${added} صفحة جديدة من config/groups.json`);
  return added;
}
