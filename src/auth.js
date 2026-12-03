import crypto from 'node:crypto';
import { db } from './db.js';

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  must_change INTEGER DEFAULT 0,
  created_at TEXT,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
`);

// صلاحيات الصفحات لكل مستخدم (الأدمن يرى كل شيء)
export const PAGE_KEYS = ['posts', 'stats', 'groups', 'accounts', 'briefing_edit'];
const DEFAULT_PAGES = ['posts', 'stats', 'groups', 'accounts']; // صلاحية إدخال الإحاطة يمنحها الأدمن صراحة
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'pages')) db.exec('ALTER TABLE users ADD COLUMN pages TEXT');
export function userPages(row) {
  if (row.role === 'admin') return [...PAGE_KEYS];
  if (!row.pages) return [...DEFAULT_PAGES]; // المستخدمون القدامى: كل صفحات العرض
  try { return JSON.parse(row.pages).filter((k) => PAGE_KEYS.includes(k)); } catch { return [...DEFAULT_PAGES]; }
}

const SESSION_DAYS = 30;

// تشفير كلمة المرور: scrypt مع salt عشوائي
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
export function verifyPassword(pw, stored) {
  const [, saltHex, hashHex] = String(stored).split('$');
  if (!saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(String(pw), Buffer.from(saltHex, 'hex'), 64);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

export const validUsername = (u) => /^[A-Za-z0-9._\-؀-ۿ]{3,32}$/.test(String(u || ''));
export const validPassword = (p) => typeof p === 'string' && p.length >= 6 && p.length <= 128;

// إنشاء حساب الأدمن تلقائياً عند أول تشغيل
export function ensureAdmin() {
  const n = db.prepare('SELECT COUNT(*) n FROM users').get().n;
  if (n) return null;
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD || 'admin123';
  db.prepare(`INSERT INTO users(username,password_hash,role,must_change,created_at) VALUES(?,?, 'admin', 1, ?)`)
    .run(username, hashPassword(password), new Date().toISOString());
  console.log(`👤 تم إنشاء حساب الأدمن: ${username} (كلمة المرور من ADMIN_PASSWORD أو الافتراضية admin123). غيّرها بعد أول دخول.`);
  return username;
}

export function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  db.prepare('INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,?)').run(token, userId, expires);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date().toISOString());
  return { token, expires };
}

export function destroySession(token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token=?').run(token);
}

export function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function userFromRequest(req) {
  const token = parseCookies(req).alfadi_sid;
  if (!token) return null;
  const row = db.prepare(`SELECT u.id, u.username, u.role, u.must_change, u.pages, s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?`).get(token);
  if (!row || new Date(row.expires_at) < new Date()) return null;
  return { id: row.id, username: row.username, role: row.role, must_change: !!row.must_change, pages: userPages(row), token };
}

export function sessionCookie(req, token, expires) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
  const base = `alfadi_sid=${token ? encodeURIComponent(token) : ''}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
  return token ? `${base}; Expires=${new Date(expires).toUTCString()}` : `${base}; Max-Age=0`;
}

// حد بسيط لمحاولات الدخول: 10 محاولات فاشلة لكل IP خلال 15 دقيقة
const attempts = new Map();
export function loginAllowed(ip) {
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter((t) => now - t < 15 * 60e3);
  attempts.set(ip, list);
  return list.length < 10;
}
export const loginFailed = (ip) => attempts.set(ip, [...(attempts.get(ip) || []), Date.now()]);
