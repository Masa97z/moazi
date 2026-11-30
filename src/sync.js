import { db } from './db.js';
import { fetchYouTube } from './fetchers/youtube.js';
import { fetchFacebook, fetchInstagram } from './fetchers/meta.js';
import { fetchApify, apifyAvailable } from './fetchers/apify.js';
import { fetchTelegram } from './fetchers/telegram.js';

// لكل منصة: الطريقة الأساسية ثم الاحتياطية (Apify)
const PRIMARY = {
  youtube: fetchYouTube,
  facebook: fetchFacebook,
  instagram: fetchInstagram,
  telegram: fetchTelegram,
  tiktok: null,   // لا يوجد API رسمي عام: Apify مباشرة
};

export const state = { running: false, startedAt: null, progress: 0, total: 0, current: null, lastRun: null };

async function fetchAccount(acc) {
  const errors = [];
  const primary = PRIMARY[acc.platform];
  if (primary) {
    try { return await primary(acc); } catch (e) { errors.push(e.message); }
  }
  if (apifyAvailable(acc.platform)) {
    try { return await fetchApify(acc); } catch (e) { errors.push(e.message); }
  } else if (!primary || errors.length) {
    errors.push('APIFY_TOKEN غير مضاف في ملف .env');
  }
  throw new Error(errors.join(' | '));
}

const upsertPost = db.prepare(`INSERT INTO posts(account_id,platform,external_id,url,text,media_type,thumbnail_url,published_at,views,likes,comments,shares,fetched_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(platform, external_id) DO UPDATE SET
    url=excluded.url, text=excluded.text, media_type=excluded.media_type,
    thumbnail_url=COALESCE(excluded.thumbnail_url, posts.thumbnail_url),
    published_at=COALESCE(excluded.published_at, posts.published_at),
    views=COALESCE(excluded.views, posts.views), likes=COALESCE(excluded.likes, posts.likes),
    comments=COALESCE(excluded.comments, posts.comments), shares=COALESCE(excluded.shares, posts.shares),
    fetched_at=excluded.fetched_at`);

export async function syncAccount(acc) {
  const now = new Date().toISOString();
  try {
    const { profile, posts, source } = await fetchAccount(acc);
    const before = db.prepare('SELECT COUNT(*) n FROM posts WHERE account_id=?').get(acc.id).n;
    db.exec('BEGIN');
    try {
      for (const p of posts) {
        upsertPost.run(acc.id, acc.platform, p.external_id, p.url ?? null, p.text ?? '', p.media_type ?? null, p.thumbnail_url ?? null,
          p.published_at ?? null, p.views ?? null, p.likes ?? null, p.comments ?? null, p.shares ?? null, now);
      }
      db.prepare(`UPDATE accounts SET external_id=COALESCE(?,external_id), name=COALESCE(?,name), avatar_url=COALESCE(?,avatar_url),
        followers=COALESCE(?,followers), posts_count=COALESCE(?,posts_count), source=?, last_fetched_at=?, last_error=NULL WHERE id=?`)
        .run(profile.external_id ? String(profile.external_id) : null, profile.name ?? null, profile.avatar_url ?? null,
          profile.followers ?? null, profile.posts_count ?? null, source, now, acc.id);
      if (profile.followers != null) {
        db.prepare('INSERT OR REPLACE INTO follower_snapshots(account_id,day,followers) VALUES(?,?,?)').run(acc.id, now.slice(0, 10), profile.followers);
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    const after = db.prepare('SELECT COUNT(*) n FROM posts WHERE account_id=?').get(acc.id).n;
    return { ok: true, newPosts: after - before, source };
  } catch (e) {
    db.prepare('UPDATE accounts SET last_error=?, last_fetched_at=? WHERE id=?').run(e.message.slice(0, 1000), now, acc.id);
    return { ok: false, error: e.message };
  }
}

export async function syncAll({ accountId, platform } = {}) {
  if (state.running) return { alreadyRunning: true };
  let sql = 'SELECT * FROM accounts WHERE active=1';
  const args = [];
  if (accountId) { sql += ' AND id=?'; args.push(accountId); }
  if (platform) { sql += ' AND platform=?'; args.push(platform); }
  const accounts = db.prepare(sql).all(...args);
  Object.assign(state, { running: true, startedAt: new Date().toISOString(), progress: 0, total: accounts.length });
  let ok = 0, failed = 0, newPosts = 0;
  // تشغيل متوازي بحد 4 لتسريع الجلب
  const queue = [...accounts];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const acc = queue.shift();
      state.current = `${acc.platform}: ${acc.handle}`;
      const r = await syncAccount(acc);
      r.ok ? (ok++, newPosts += r.newPosts) : failed++;
      state.progress++;
      console.log(`[${r.ok ? 'OK ' : 'ERR'}] ${acc.platform.padEnd(9)} ${acc.handle} ${r.ok ? `+${r.newPosts} (${r.source})` : r.error}`);
    }
  }));
  const finished = new Date().toISOString();
  db.prepare('INSERT INTO fetch_runs(started_at,finished_at,ok,failed,new_posts) VALUES(?,?,?,?,?)').run(state.startedAt, finished, ok, failed, newPosts);
  Object.assign(state, { running: false, current: null, lastRun: { finished, ok, failed, newPosts } });
  return state.lastRun;
}
