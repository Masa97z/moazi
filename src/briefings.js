// الإحاطة اليدوية: فترة زمنية + كروت (العنوان، المؤيدون، المعارضون، رأي مركز الدراسات، أبرز الناشرين)
import { db } from './db.js';

db.exec(`
CREATE TABLE IF NOT EXISTS briefings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL,
  cards TEXT NOT NULL DEFAULT '[]',
  created_by TEXT,
  created_at TEXT,
  updated_by TEXT,
  updated_at TEXT
);
`);

const bad = (msg, status = 400) => { const e = new Error(msg); e.status = status; throw e; };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const list = (v) => (Array.isArray(v) ? v : String(v ?? '').split('\n')).map((x) => str(x, 1000)).filter(Boolean).slice(0, 100);

function clean(body) {
  const date_from = str(body.date_from, 10), date_to = str(body.date_to, 10) || date_from;
  if (!DATE.test(date_from) || !DATE.test(date_to)) bad('حدد الفترة الزمنية (من - إلى)');
  if (date_to < date_from) bad('تاريخ النهاية قبل تاريخ البداية');
  const cards = (Array.isArray(body.cards) ? body.cards : []).slice(0, 50).map((c) => ({
    title: str(c?.title, 300),
    supporters: list(c?.supporters),
    opponents: list(c?.opponents),
    opinion: str(c?.opinion, 5000),
    publishers: list(c?.publishers),
  })).filter((c) => c.title || c.supporters.length || c.opponents.length || c.opinion || c.publishers.length);
  if (!cards.length) bad('أضف كارداً واحداً على الأقل');
  return { date_from, date_to, cards };
}
const out = (r) => r && { ...r, cards: JSON.parse(r.cards || '[]') };

export const briefingApi = {
  'GET /api/briefings': () => db.prepare('SELECT id, date_from, date_to, cards, updated_at, updated_by FROM briefings ORDER BY date_to DESC, date_from DESC, id DESC').all()
    .map((r) => { const cards = JSON.parse(r.cards || '[]'); return { ...r, cards: undefined, count: cards.length, titles: cards.map((c) => c.title).filter(Boolean).slice(0, 5) }; }),
  'GET /api/briefings/:id': (q, { params }) => out(db.prepare('SELECT * FROM briefings WHERE id=?').get(params.id)) || bad('الإحاطة غير موجودة', 404),
  'POST /api/briefings': (q, { body, user }) => {
    const b = clean(body), now = new Date().toISOString();
    if (db.prepare('SELECT id FROM briefings WHERE date_from=? AND date_to=?').get(b.date_from, b.date_to)) bad('توجد إحاطة لهذه الفترة، اخترها من الإحاطات المحفوظة لتعديلها');
    const r = db.prepare('INSERT INTO briefings(date_from,date_to,cards,created_by,created_at,updated_by,updated_at) VALUES(?,?,?,?,?,?,?)')
      .run(b.date_from, b.date_to, JSON.stringify(b.cards), user.username, now, user.username, now);
    return { id: Number(r.lastInsertRowid) };
  },
  'PUT /api/briefings/:id': (q, { body, params, user }) => {
    if (!db.prepare('SELECT id FROM briefings WHERE id=?').get(params.id)) bad('الإحاطة غير موجودة', 404);
    const b = clean(body);
    if (db.prepare('SELECT id FROM briefings WHERE date_from=? AND date_to=? AND id<>?').get(b.date_from, b.date_to, params.id)) bad('توجد إحاطة أخرى لهذه الفترة');
    db.prepare('UPDATE briefings SET date_from=?, date_to=?, cards=?, updated_by=?, updated_at=? WHERE id=?')
      .run(b.date_from, b.date_to, JSON.stringify(b.cards), user.username, new Date().toISOString(), params.id);
    return { id: params.id };
  },
  'DELETE /api/briefings/:id': (q, { params }) => { db.prepare('DELETE FROM briefings WHERE id=?').run(params.id); return { ok: true }; },
};
export const BRIEFING_PAGES = {
  'GET /api/briefings': ['accounts', 'briefing_edit'], 'GET /api/briefings/:id': ['accounts', 'briefing_edit'],
  'POST /api/briefings': ['briefing_edit'], 'PUT /api/briefings/:id': ['briefing_edit'], 'DELETE /api/briefings/:id': ['briefing_edit'],
};
