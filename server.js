import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = import.meta.dirname;
try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { console.warn('⚠️  لم يتم العثور على ملف .env (انسخ .env.example إلى .env)'); }

const { db, seed, kv } = await import('./src/db.js');
const { syncAll, state, apifyBlockedUntil } = await import('./src/sync.js');
const { metaStatus } = await import('./src/fetchers/meta.js');
const { friendly } = await import('./src/errors.js');

seed();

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
    const accWhere = ['a.active=1'];
    const accArgs = [];
    if (q.group) { accWhere.push('g.slug=?'); accArgs.push(q.group); }
    if (PLATFORMS.includes(q.platform)) { accWhere.push('a.platform=?'); accArgs.push(q.platform); }
    const W = accWhere.join(' AND ');
    const accounts = db.prepare(`SELECT a.id, a.platform, a.handle, a.name, a.url, a.avatar_url, a.followers, a.last_error,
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
    const cur = monthRange(month), prev = monthRange(prevMonth(month));
    const groups = db.prepare('SELECT * FROM groups ORDER BY sort').all();
    const accs = db.prepare(`SELECT id, group_id, platform, handle, url, name, avatar_url, followers, last_fetched_at, last_error, source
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
      month,
      groups: groups.map((g) => {
        const accounts = accs.filter((a) => a.group_id === g.id).map((a) => ({
          ...a,
          followers_month_end: followersAt.get(a.id, cur.end.slice(0, 10))?.followers ?? null,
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

  'GET /api/accounts': () => db.prepare(`SELECT a.*, g.name group_name, (SELECT COUNT(*) FROM posts WHERE account_id=a.id) stored_posts
    FROM accounts a JOIN groups g ON g.id=a.group_id WHERE a.active=1 ORDER BY g.sort, a.platform`).all()
    .map((a) => (a.last_error && !a.last_error_detail ? { ...a, last_error_detail: a.last_error, last_error: [...new Set(a.last_error.split(' | ').map(friendly))].join(' · ') } : a)),

  'GET /api/status': () => ({
    ...state,
    keys: { meta: !!process.env.META_ACCESS_TOKEN, youtube: !!process.env.YOUTUBE_API_KEY, apify: !!process.env.APIFY_TOKEN },
    apifyBlockedUntil: apifyBlockedUntil(),
    apifyMinHours: +(process.env.APIFY_MIN_HOURS ?? 12),
    lastRuns: db.prepare('SELECT * FROM fetch_runs ORDER BY id DESC LIMIT 5').all(),
  }),

  'GET /api/meta-check': async () => { try { return await metaStatus(); } catch (e) { return { ok: false, error: e.message }; } },

  'POST /api/apify-unblock': () => { kv.set('apify_blocked_until', null); return { ok: true }; },

  'POST /api/refresh': (q) => {
    if (state.running) return { started: false, message: 'التحديث يعمل حالياً' };
    syncAll({ accountId: q.account ? +q.account : undefined, platform: PLATFORMS.includes(q.platform) ? q.platform : undefined });
    return { started: true };
  },
};

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const handler = api[`${req.method} ${url.pathname}`];
  if (handler) {
    try {
      const data = await handler(Object.fromEntries(url.searchParams));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    } catch (e) {
      console.error(e);
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }
  let file = url.pathname === '/' ? '/index.html' : url.pathname;
  if (file === '/groups') file = '/groups.html';
  if (file === '/accounts') file = '/accounts.html';
  if (file === '/stats') file = '/stats.html';
  const full = path.join(ROOT, 'public', path.normalize(file).replace(/^(\.\.[/\\])+/, ''));
  if (!full.startsWith(path.join(ROOT, 'public')) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404); res.end('Not found'); return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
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
