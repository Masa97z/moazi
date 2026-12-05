import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = import.meta.dirname;
try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { console.warn('⚠️  لم يتم العثور على ملف .env (انسخ .env.example إلى .env)'); }

const { db, seed, kv } = await import('./src/db.js');
const { briefingApi, BRIEFING_PAGES } = await import('./src/briefings.js');
const { syncAll, state, apifyBlockedUntil } = await import('./src/sync.js');
const { metaStatus } = await import('./src/fetchers/meta.js');
const { friendly } = await import('./src/errors.js');
const auth = await import('./src/auth.js');
const { parseHandle, LINK_ONLY } = await import('./src/util.js');
const { getComments } = await import('./src/comments.js');

seed();
auth.ensureAdmin();

const PLATFORMS = ['youtube', 'facebook', 'instagram', 'tiktok', 'telegram'];
const ENG = 'COALESCE(p.likes,0)+COALESCE(p.comments,0)+COALESCE(p.shares,0)';

function monthRange(m) {
  const [y, mo] = m.split('-').map(Number);
  const start = new Date(Date.UTC(y, mo - 1, 1)).toISOString();
  const end = new Date(Date.UTC(y, mo, 1)).toISOString();
  return { start, end };
}
// فلتر الفترة الزمنية على تاريخ النشر (from شامل، to غير شامل)
function periodFilter(q) {
  const parts = [], args = [];
  const from = q.from && !isNaN(new Date(q.from)) ? new Date(q.from).toISOString() : null;
  const to = q.to && !isNaN(new Date(q.to)) ? new Date(q.to).toISOString() : null;
  if (from) { parts.push('p.published_at>=?'); args.push(from); }
  if (to) { parts.push('p.published_at<?'); args.push(to); }
  return { sql: parts.length ? 'AND ' + parts.join(' AND ') : '', args, from, to };
}
const prevMonth = (m) => { const [y, mo] = m.split('-').map(Number); const d = new Date(Date.UTC(y, mo - 2, 1)); return d.toISOString().slice(0, 7); };

const api = {
  'GET /api/posts': (q) => {
    const where = ['a.active=1'];
    const args = [];
    if (q.platform) { where.push('p.platform=?'); args.push(q.platform); }
    if (q.group) { where.push('g.slug=?'); args.push(q.group); }
    if (q.account) { where.push('a.id=?'); args.push(+q.account); }
    if (q.q) { where.push('p.text LIKE ?'); args.push(`%${q.q}%`); }
    if (q.from && !isNaN(new Date(q.from))) { where.push('p.published_at>=?'); args.push(new Date(q.from).toISOString()); }
    if (q.to && !isNaN(new Date(q.to))) { where.push('p.published_at<?'); args.push(new Date(q.to).toISOString()); }
    if (q.month) { const r = monthRange(q.month); where.push('p.published_at>=? AND p.published_at<?'); args.push(r.start, r.end); }
    const order = { views: 'COALESCE(p.views,0) DESC', engagement: `${ENG} DESC` }[q.sort] || 'p.published_at DESC';
    const limit = Math.min(+q.limit || 30, 100), offset = +q.offset || 0;
    const rows = db.prepare(`SELECT p.*, ${ENG} AS engagement, a.handle, a.name AS account_name, a.avatar_url, a.url AS account_url,
        g.slug AS group_slug, g.name AS group_name
      FROM posts p JOIN accounts a ON a.id=p.account_id JOIN groups g ON g.id=a.group_id
      WHERE ${where.join(' AND ')} ORDER BY ${order}, p.id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
    const total = db.prepare(`SELECT COUNT(*) n FROM posts p JOIN accounts a ON a.id=p.account_id JOIN groups g ON g.id=a.group_id WHERE ${where.join(' AND ')}`).get(...args).n;
    return { total, rows };
  },

  'GET /api/posts/:id/comments': (q, { params }) => getComments(params.id, { refresh: q.refresh === '1' }),

  'GET /api/summary': (q) => {
    const f = periodFilter(q);
    const byPlatform = db.prepare(`SELECT p.platform, COUNT(*) posts, SUM(COALESCE(views,0)) views, SUM(${ENG}) engagement
      FROM posts p JOIN accounts a ON a.id=p.account_id WHERE a.active=1 ${f.sql} GROUP BY p.platform`).all(...f.args);
    const totals = db.prepare(`SELECT COUNT(*) posts, SUM(COALESCE(views,0)) views, SUM(COALESCE(likes,0)) likes,
      SUM(COALESCE(comments,0)) comments, SUM(COALESCE(shares,0)) shares FROM posts p JOIN accounts a ON a.id=p.account_id WHERE a.active=1 ${f.sql}`).get(...f.args);
    const followers = db.prepare('SELECT SUM(COALESCE(followers,0)) n FROM accounts WHERE active=1').get().n;
    return { totals: { ...totals, followers }, byPlatform };
  },

  // إحصائيات مفصلة لكل الحسابات ضمن فترة: ?from=ISO&to=ISO&group=&platform=&granularity=day|month&tz=180
  'GET /api/stats': (q) => {
    const f = periodFilter(q);
    const tz = Number.isFinite(+q.tz) ? Math.max(-840, Math.min(840, Math.round(+q.tz))) : 180;
    const len = q.granularity === 'month' ? 7 : 10;
    const bucket = `substr(datetime(p.published_at, '${tz >= 0 ? '+' : ''}${tz} minutes'),1,${len})`;
    const accWhere = [`a.active=1 AND a.platform IN (${PLATFORMS.map((p) => `'${p}'`).join(',')})`];
    const accArgs = [];
    if (q.group) { accWhere.push('g.slug=?'); accArgs.push(q.group); }
    if (PLATFORMS.includes(q.platform)) { accWhere.push('a.platform=?'); accArgs.push(q.platform); }
    const W = accWhere.join(' AND ');
    const accounts = db.prepare(`SELECT a.id, a.platform, a.handle, a.name, a.url, a.avatar_url, a.followers,
        g.slug group_slug, g.name group_name,
        COUNT(p.id) posts, SUM(COALESCE(p.views,0)) views, SUM(COALESCE(p.likes,0)) likes,
        SUM(COALESCE(p.comments,0)) comments, SUM(COALESCE(p.shares,0)) shares, SUM(CASE WHEN p.id IS NULL THEN 0 ELSE ${ENG} END) engagement,
        MAX(p.published_at) last_post
      FROM accounts a JOIN groups g ON g.id=a.group_id
      LEFT JOIN posts p ON p.account_id=a.id ${f.sql}
      WHERE ${W} GROUP BY a.id ORDER BY posts DESC, g.sort`).all(...f.args, ...accArgs);
    const series = db.prepare(`SELECT ${bucket} b, a.id account_id, a.platform, COUNT(*) posts, SUM(COALESCE(p.views,0)) views, SUM(${ENG}) engagement
      FROM posts p JOIN accounts a ON a.id=p.account_id JOIN groups g ON g.id=a.group_id
      WHERE ${W} AND p.published_at IS NOT NULL ${f.sql} GROUP BY b, a.id ORDER BY b`).all(...accArgs, ...f.args);
    const totals = accounts.reduce((t, a) => {
      for (const k of ['posts', 'views', 'likes', 'comments', 'shares', 'engagement', 'followers']) t[k] += a[k] || 0;
      return t;
    }, { posts: 0, views: 0, likes: 0, comments: 0, shares: 0, engagement: 0, followers: 0 });
    return { from: f.from, to: f.to, granularity: len === 7 ? 'month' : 'day', totals, accounts, series };
  },

  'GET /api/months': () => db.prepare(`SELECT DISTINCT substr(published_at,1,7) m FROM posts WHERE published_at IS NOT NULL ORDER BY m DESC`).all().map((r) => r.m),

  'GET /api/groups': (q) => {
    const month = /^\d{4}-\d{2}$/.test(q.month || '') ? q.month : new Date().toISOString().slice(0, 7);
    let cur = monthRange(month), prev = monthRange(prevMonth(month));
    // فترة مخصصة (?from=&to=) مع مقارنة بالفترة السابقة بنفس الطول
    const pf = periodFilter(q);
    if (pf.from && pf.to) {
      const len = new Date(pf.to) - new Date(pf.from);
      cur = { start: pf.from, end: pf.to };
      prev = { start: new Date(new Date(pf.from) - len).toISOString(), end: pf.from };
    }
    const groups = db.prepare('SELECT * FROM groups ORDER BY sort').all();
    const accs = db.prepare(`SELECT id, group_id, platform, handle, url, name, avatar_url, followers, last_fetched_at, source
      FROM accounts WHERE active=1 ORDER BY id`).all();
    const statSql = db.prepare(`SELECT a.platform, COUNT(p.id) posts, SUM(COALESCE(p.views,0)) views, SUM(COALESCE(p.likes,0)) likes,
        SUM(COALESCE(p.comments,0)) comments, SUM(COALESCE(p.shares,0)) shares
      FROM posts p JOIN accounts a ON a.id=p.account_id
      WHERE a.group_id=? AND a.active=1 AND p.published_at>=? AND p.published_at<? GROUP BY a.platform`);
    // المتابعون في نهاية الشهر (آخر لقطة ضمن الشهر أو قبله)
    const followersAt = db.prepare(`SELECT followers FROM follower_snapshots WHERE account_id=? AND day<? ORDER BY day DESC LIMIT 1`);
    const sum = (rows) => rows.reduce((t, r) => ({ posts: t.posts + r.posts, views: t.views + r.views, likes: t.likes + r.likes, comments: t.comments + r.comments, shares: t.shares + r.shares }),
      { posts: 0, views: 0, likes: 0, comments: 0, shares: 0 });
    return {
      month, from: cur.start, to: cur.end,
      groups: groups.map((g) => {
        const accounts = accs.filter((a) => a.group_id === g.id).map((a) => ({
          ...a,
          followers_month_end: pf.from ? null : followersAt.get(a.id, cur.end.slice(0, 10))?.followers ?? null,
          followers_prev_end: followersAt.get(a.id, prev.end.slice(0, 10))?.followers ?? null,
        }));
        const byPlatform = statSql.all(g.id, cur.start, cur.end);
        const current = sum(byPlatform), previous = sum(statSql.all(g.id, prev.start, prev.end));
        const followers = accounts.reduce((s, a) => s + (a.followers_month_end ?? a.followers ?? 0), 0);
        const followersPrev = accounts.reduce((s, a) => s + (a.followers_prev_end ?? 0), 0);
        const logo = g.logo_url || accounts.find((a) => a.platform === 'youtube' && a.avatar_url)?.avatar_url || accounts.find((a) => a.avatar_url)?.avatar_url || null;
        return {
          ...g, logo, accounts, platforms: [...new Set(accounts.map((a) => a.platform))],
          stats: { ...current, engagement: current.likes + current.comments + current.shares, followers, byPlatform },
          previous: { ...previous, engagement: previous.likes + previous.comments + previous.shares, followers: followersPrev },
        };
      }),
    };
  },

  'GET /api/accounts': () => db.prepare(`SELECT a.id, a.platform, a.handle, a.url, a.name, a.avatar_url, a.followers, a.last_success_at, g.name group_name,
      (SELECT COUNT(*) FROM posts WHERE account_id=a.id) stored_posts
    FROM accounts a JOIN groups g ON g.id=a.group_id WHERE a.active=1 ORDER BY g.sort, a.platform`).all(),

  'GET /api/status': () => ({
    ...state,
    keys: { meta: !!process.env.META_ACCESS_TOKEN, youtube: !!process.env.YOUTUBE_API_KEY, apify: !!process.env.APIFY_TOKEN },
    apifyBlockedUntil: apifyBlockedUntil(),
    apifyMinHours: +(process.env.APIFY_MIN_HOURS ?? 12),
    lastRuns: db.prepare('SELECT * FROM fetch_runs ORDER BY id DESC LIMIT 5').all(),
  }),

  'POST /api/refresh': (q) => {
    if (state.running) return { started: false, message: 'التحديث يعمل حالياً' };
    syncAll({ accountId: q.account ? +q.account : undefined, platform: PLATFORMS.includes(q.platform) ? q.platform : undefined });
    return { started: true };
  },
};

// ======================== الإدارة (للأدمن فقط) ========================
const slugify = (t) => (String(t).toLowerCase().replace(/[^a-z0-9؀-ۿ]+/g, '-').replace(/^-+|-+$/g, '') || 'group') + '-' + Date.now().toString(36);
const bad = (msg, status = 400) => { const e = new Error(msg); e.status = status; throw e; };
const detectPlatform = (url) => {
  const h = (() => { try { return new URL(url).hostname.replace(/^www\.|^m\./, ''); } catch { return ''; } })();
  return { 'youtube.com': 'youtube', 'youtu.be': 'youtube', 'facebook.com': 'facebook', 'fb.com': 'facebook', 'instagram.com': 'instagram',
    'tiktok.com': 'tiktok', 't.me': 'telegram', 'telegram.me': 'telegram', 'threads.net': 'threads', 'threads.com': 'threads',
    'x.com': 'x', 'twitter.com': 'x', 'snapchat.com': 'snapchat', 'whatsapp.com': 'whatsapp', 'wa.me': 'whatsapp' }[h] || (h.includes('.') ? 'website' : null);
};
const cleanUrl = (url) => { const u = new URL(url); if (!u.pathname.startsWith('/profile.php')) u.search = ''; u.hash = ''; return u.toString().replace(/\/$/, ''); };

const ADMIN = {
  'GET /api/admin/overview': async () => ({
    status: api['GET /api/status'](),
    accounts: db.prepare(`SELECT a.*, g.name group_name, (SELECT COUNT(*) FROM posts WHERE account_id=a.id) stored_posts
      FROM accounts a JOIN groups g ON g.id=a.group_id ORDER BY a.active DESC, g.sort, a.platform`).all()
      .map((a) => (a.last_error && !a.last_error_detail ? { ...a, last_error_detail: a.last_error, last_error: [...new Set(a.last_error.split(' | ').map(friendly))].join(' · ') } : a)),
  }),
  'GET /api/admin/meta-check': async () => { try { return await metaStatus(); } catch (e) { return { ok: false, error: e.message }; } },
  'POST /api/admin/apify-unblock': () => { kv.set('apify_blocked_until', null); return { ok: true }; },
  'POST /api/admin/refresh': (q) => api['POST /api/refresh'](q),

  // المجموعات
  'GET /api/admin/groups': () => {
    const groups = db.prepare('SELECT * FROM groups ORDER BY sort, id').all();
    const accs = db.prepare('SELECT id, group_id, platform, handle, url, name, active, note, last_error, followers FROM accounts ORDER BY id').all();
    return groups.map((g) => ({ ...g, accounts: accs.filter((a) => a.group_id === g.id) }));
  },
  'POST /api/admin/groups': (q, { body }) => {
    const name = String(body.name || '').trim();
    if (!name) bad('اسم المجموعة مطلوب');
    const sort = (db.prepare('SELECT MAX(sort) m FROM groups').get().m ?? 0) + 1;
    const r = db.prepare('INSERT INTO groups(slug,name,project,logo_url,sort) VALUES(?,?,?,?,?)').run(slugify(name), name, String(body.project || '').trim(), String(body.logo_url || '').trim(), sort);
    return { id: Number(r.lastInsertRowid) };
  },
  'PUT /api/admin/groups/:id': (q, { body, params }) => {
    const g = db.prepare('SELECT * FROM groups WHERE id=?').get(params.id) || bad('المجموعة غير موجودة', 404);
    db.prepare('UPDATE groups SET name=?, project=?, logo_url=? WHERE id=?').run(String(body.name ?? g.name).trim() || g.name, String(body.project ?? g.project ?? '').trim(), String(body.logo_url ?? g.logo_url ?? '').trim(), g.id);
    return { ok: true };
  },
  'DELETE /api/admin/groups/:id': (q, { params }) => {
    db.prepare('DELETE FROM groups WHERE id=?').run(params.id); // يحذف حساباتها ومنشوراتها (cascade)
    return { ok: true };
  },

  // الحسابات (الصفحات)
  'POST /api/admin/accounts': (q, { body }) => {
    const url = String(body.url || '').trim();
    if (!/^https?:\/\//i.test(url)) bad('الرابط يجب أن يبدأ بـ https://');
    const platform = body.platform || detectPlatform(url) || bad('لم أتعرف على المنصة من الرابط');
    if (!PLATFORMS.includes(platform) && !LINK_ONLY.includes(platform)) bad('منصة غير مدعومة');
    const clean = cleanUrl(url);
    const handle = parseHandle(platform, clean);
    // صفحة مستقلة: تُنشأ لها مجموعة خاصة باسمها
    if (body.group_id === 'standalone' || body.standalone) {
      const name = String(body.name || '').trim() || (handle ? '@' + handle : clean);
      const sort = (db.prepare('SELECT MAX(sort) m FROM groups').get().m ?? 0) + 1;
      body.group_id = Number(db.prepare('INSERT INTO groups(slug,name,project,logo_url,sort) VALUES(?,?,?,?,?)').run(slugify(name), name, 'صفحات مستقلة', '', sort).lastInsertRowid);
    }
    if (!db.prepare('SELECT id FROM groups WHERE id=?').get(body.group_id)) bad('اختر مجموعة أو "صفحة مستقلة"');
    const exists = db.prepare('SELECT id FROM accounts WHERE platform=? AND url=?').get(platform, clean);
    if (exists) { db.prepare('UPDATE accounts SET group_id=?, active=1 WHERE id=?').run(body.group_id, exists.id); return { id: exists.id, existed: true }; }
    const r = db.prepare('INSERT INTO accounts(group_id,platform,handle,url,note) VALUES(?,?,?,?,?)').run(body.group_id, platform, handle, clean, String(body.note || '').trim() || null);
    const id = Number(r.lastInsertRowid);
    if (!state.running) syncAll({ accountId: id });
    return { id };
  },
  'PUT /api/admin/accounts/:id': (q, { body, params }) => {
    const a = db.prepare('SELECT * FROM accounts WHERE id=?').get(params.id) || bad('الحساب غير موجود', 404);
    db.prepare('UPDATE accounts SET active=?, group_id=?, note=? WHERE id=?').run(body.active === undefined ? a.active : (body.active ? 1 : 0), body.group_id ?? a.group_id, body.note ?? a.note, a.id);
    return { ok: true };
  },
  'DELETE /api/admin/accounts/:id': (q, { params }) => { db.prepare('DELETE FROM accounts WHERE id=?').run(params.id); return { ok: true }; },

  // المستخدمون
  'GET /api/admin/users': () => db.prepare('SELECT id, username, role, must_change, created_at, last_login_at, pages FROM users ORDER BY id').all().map((u) => ({ ...u, pages: auth.userPages(u) })),
  'POST /api/admin/users': (q, { body }) => {
    if (!auth.validUsername(body.username)) bad('اسم المستخدم: 3 إلى 32 حرفاً (حروف وأرقام و . _ -)');
    if (!auth.validPassword(body.password)) bad('كلمة المرور 6 أحرف على الأقل');
    if (db.prepare('SELECT id FROM users WHERE username=?').get(body.username)) bad('اسم المستخدم موجود مسبقاً');
    const role = body.role === 'admin' ? 'admin' : 'user';
    const pages = JSON.stringify(Array.isArray(body.pages) ? body.pages.filter((k) => auth.PAGE_KEYS.includes(k)) : auth.PAGE_KEYS);
    const r = db.prepare('INSERT INTO users(username,password_hash,role,must_change,created_at,pages) VALUES(?,?,?,?,?,?)').run(body.username, auth.hashPassword(body.password), role, 1, new Date().toISOString(), pages);
    return { id: Number(r.lastInsertRowid) };
  },
  'PUT /api/admin/users/:id': (q, { body, params, user }) => {
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(params.id) || bad('المستخدم غير موجود', 404);
    if (body.role && body.role !== u.role) {
      if (u.id === user.id) bad('لا يمكنك تغيير صلاحيتك بنفسك');
      db.prepare('UPDATE users SET role=? WHERE id=?').run(body.role === 'admin' ? 'admin' : 'user', u.id);
    }
    if (Array.isArray(body.pages)) {
      db.prepare('UPDATE users SET pages=? WHERE id=?').run(JSON.stringify(body.pages.filter((k) => auth.PAGE_KEYS.includes(k))), u.id);
    }
    if (body.password) {
      if (!auth.validPassword(body.password)) bad('كلمة المرور 6 أحرف على الأقل');
      db.prepare('UPDATE users SET password_hash=?, must_change=1 WHERE id=?').run(auth.hashPassword(body.password), u.id);
      db.prepare('DELETE FROM sessions WHERE user_id=? AND token<>?').run(u.id, user.token);
    }
    return { ok: true };
  },
  'DELETE /api/admin/users/:id': (q, { params, user }) => {
    if (+params.id === user.id) bad('لا يمكنك حذف حسابك');
    const admins = db.prepare("SELECT COUNT(*) n FROM users WHERE role='admin' AND id<>?").get(params.id).n;
    if (!admins) bad('يجب أن يبقى أدمن واحد على الأقل');
    db.prepare('DELETE FROM users WHERE id=?').run(params.id);
    return { ok: true };
  },
};

// ======================== تسجيل الدخول ========================
const AUTH = {
  'POST /api/auth/login': (q, { body, req, res }) => {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    if (!auth.loginAllowed(ip)) bad('محاولات كثيرة، حاول بعد 15 دقيقة', 429);
    const u = db.prepare('SELECT * FROM users WHERE username=?').get(String(body.username || '').trim());
    if (!u || !auth.verifyPassword(body.password || '', u.password_hash)) { auth.loginFailed(ip); bad('اسم المستخدم أو كلمة المرور غير صحيحة', 401); }
    const { token, expires } = auth.createSession(u.id);
    db.prepare('UPDATE users SET last_login_at=? WHERE id=?').run(new Date().toISOString(), u.id);
    res.setHeader('Set-Cookie', auth.sessionCookie(req, token, expires));
    return { ok: true, username: u.username, role: u.role, must_change: !!u.must_change, pages: auth.userPages(u) };
  },
  'POST /api/auth/logout': (q, { req, res, user }) => {
    auth.destroySession(user?.token);
    res.setHeader('Set-Cookie', auth.sessionCookie(req, null));
    return { ok: true };
  },
  'GET /api/auth/me': (q, { user }) => (user ? { username: user.username, role: user.role, must_change: user.must_change, pages: user.pages } : null),
  'POST /api/auth/password': (q, { body, user }) => {
    if (!user) bad('يجب تسجيل الدخول', 401);
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(user.id);
    if (!auth.verifyPassword(body.current || '', u.password_hash)) bad('كلمة المرور الحالية غير صحيحة');
    if (!auth.validPassword(body.password)) bad('كلمة المرور الجديدة 6 أحرف على الأقل');
    if (body.password === body.current) bad('اختر كلمة مرور مختلفة عن الحالية');
    db.prepare('UPDATE users SET password_hash=?, must_change=0 WHERE id=?').run(auth.hashPassword(body.password), u.id);
    db.prepare('DELETE FROM sessions WHERE user_id=? AND token<>?').run(u.id, user.token);
    return { ok: true };
  },
};

// جدول المسارات: [method, regex, keys, role, handler]
const ROUTES = [];
const add = (table, role) => {
  for (const [k, fn] of Object.entries(table)) {
    const [method, pattern] = k.split(' ');
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, n) => { keys.push(n); return '(\\d+)'; }) + '$');
    ROUTES.push([method, re, keys, role, fn, k]);
  }
};
add(AUTH, 'public');
add(ADMIN, 'admin');
add(api, 'user');
add(briefingApi, 'user');
// تحديث كل الحسابات متاح للمستخدم، أما تحديث حساب واحد فللأدمن
const ADMIN_ONLY_QUERY = (route, q) => route === 'POST /api/refresh' && q.account;
// كل API عادي يحتاج صلاحية صفحة واحدة على الأقل من القائمة
const API_PAGES = {
  'GET /api/posts': ['posts', 'accounts', 'stats'], 'GET /api/posts/:id/comments': ['posts', 'accounts', 'stats'], 'GET /api/summary': ['posts', 'accounts'], 'GET /api/months': ['posts', 'groups', 'stats'],
  'GET /api/stats': ['stats'], 'GET /api/groups': ['groups', 'posts', 'stats', 'accounts'], 'GET /api/accounts': ['accounts'],
  ...BRIEFING_PAGES,
};
const FILE_PAGE = { '/index.html': 'posts', '/stats.html': 'stats', '/groups.html': 'groups', '/accounts.html': 'accounts', '/briefing-edit.html': 'briefing_edit' };
const PAGE_URL = { posts: './', stats: './stats', groups: './groups', accounts: './briefing', briefing_edit: './briefing-edit' };

async function readBody(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return {};
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 1e6) bad('الطلب كبير جداً', 413); chunks.push(c); }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  if (!String(req.headers['content-type'] || '').includes('application/json')) bad('Content-Type يجب أن يكون JSON', 415);
  try { return JSON.parse(raw); } catch { bad('JSON غير صالح'); }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const PUBLIC_FILES = new Set(['/login.html', '/app.js', '/logo.png', '/favicon.png']);
const PAGES = { '/': '/index.html', '/groups': '/groups.html', '/accounts': '/accounts.html', '/briefing': '/accounts.html', '/briefing-edit': '/briefing-edit.html', '/stats': '/stats.html', '/admin': '/admin.html', '/login': '/login.html' };

const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const user = auth.userFromRequest(req);

  if (url.pathname.startsWith('/api/')) {
    const route = ROUTES.find(([m, re]) => m === req.method && re.test(url.pathname));
    if (!route) return json(res, 404, { error: 'Not found' });
    const [method, re, keys, role, fn, pattern] = route;
    const q = Object.fromEntries(url.searchParams);
    const routeKey = `${method} ${url.pathname}`;
    if (role !== 'public' && !user) return json(res, 401, { error: 'يجب تسجيل الدخول' });
    if ((role === 'admin' || ADMIN_ONLY_QUERY(routeKey, q)) && user.role !== 'admin') return json(res, 403, { error: 'هذه الصفحة للأدمن فقط' });
    if (role === 'user' && API_PAGES[pattern] && !API_PAGES[pattern].some((k) => user.pages.includes(k))) return json(res, 403, { error: 'ليست لديك صلاحية لهذه الصفحة' });
    try {
      const m = url.pathname.match(re);
      const params = Object.fromEntries(keys.map((k, i) => [k, +m[i + 1]]));
      const body = await readBody(req);
      const data = await fn(q, { user, body, params, req, res });
      return json(res, 200, data);
    } catch (e) {
      if (!e.status) console.error(e);
      return json(res, e.status || 500, { error: e.message });
    }
  }

  let file = PAGES[url.pathname] || url.pathname;
  // الصفحات تحتاج تسجيل دخول، وصفحة الإدارة للأدمن فقط (التوجيه نسبي ليعمل خلف /analysis/)
  if (file.endsWith('.html') && !PUBLIC_FILES.has(file)) {
    if (!user) { res.writeHead(302, { Location: url.pathname === '/' ? 'login' : './login' }); return res.end(); }
    if (file === '/admin.html' && user.role !== 'admin') { res.writeHead(302, { Location: './' }); return res.end(); }
    const need = FILE_PAGE[file];
    if (need && !user.pages.includes(need)) {
      const first = user.pages[0];
      if (first) { res.writeHead(302, { Location: url.pathname === '/' ? PAGE_URL[first].replace('./', '') || './' : PAGE_URL[first] }); return res.end(); }
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!DOCTYPE html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;text-align:center;padding:60px 20px;background:#eef5ff;color:#0f6655"><h2>لا توجد صفحات مسموحة لحسابك</h2><p>تواصل مع الأدمن لمنحك الصلاحيات.</p><p><a href="./login" onclick="fetch(\'./api/auth/logout\',{method:\'POST\',headers:{\'Content-Type\':\'application/json\'},body:\'{}\'})">تسجيل الخروج</a></p></body></html>');
    }
  }
  const full = path.join(ROOT, 'public', path.normalize(file).replace(/^(\.\.[/\\])+/, ''));
  if (!full.startsWith(path.join(ROOT, 'public')) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404); res.end('Not found'); return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', ...(/\.(html|js)$/.test(full) ? { 'Cache-Control': 'no-cache' } : {}) });
  fs.createReadStream(full).pipe(res);
});

const PORT = +process.env.PORT || 5806;
server.listen(PORT, () => {
  console.log(`✅ المنصة تعمل على http://localhost:${PORT}`);
  const mins = +(process.env.FETCH_INTERVAL_MINUTES ?? 60);
  if (mins > 0) {
    setTimeout(() => syncAll(), 2000);
    setInterval(() => syncAll(), mins * 60 * 1000);
    console.log(`🔄 التحديث التلقائي كل ${mins} دقيقة`);
  }
});
