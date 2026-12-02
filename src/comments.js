import { db, kv } from './db.js';
import { friendly, isApifyQuota } from './errors.js';
import { youtubeComments } from './fetchers/youtube.js';
import { facebookComments, instagramComments } from './fetchers/meta.js';
import { apifyComments } from './fetchers/apify.js';

db.exec(`
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  author TEXT, avatar TEXT, text TEXT,
  likes INTEGER, replies INTEGER, published_at TEXT,
  UNIQUE(post_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id);
`);
for (const col of ['comments_fetched_at', 'comments_error', 'comments_source']) {
  if (!db.prepare('PRAGMA table_info(posts)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE posts ADD COLUMN ${col} TEXT`);
}

const CACHE_HOURS = () => +(process.env.COMMENTS_CACHE_HOURS ?? 6);
const running = new Map(); // منع جلب نفس المنشور مرتين في نفس الوقت

async function fetchFor(post, account) {
  const errors = [];
  const tryIt = async (name, fn) => { try { return { list: await fn(), source: name }; } catch (e) { errors.push(e.message); return null; } };
  let r = null;
  if (post.platform === 'youtube') r = await tryIt('youtube-api', () => youtubeComments(post));
  if (post.platform === 'facebook') r = await tryIt('meta-graph', () => facebookComments(post, account));
  if (post.platform === 'instagram') r = await tryIt('meta-graph', () => instagramComments(post, account));
  if (post.platform === 'telegram') errors.push('تعليقات تيليجرام غير متاحة (تكون في مجموعة النقاش المرتبطة بالقناة)');
  if (!r && ['tiktok', 'instagram', 'facebook'].includes(post.platform) && post.url) {
    const blocked = kv.get('apify_blocked_until');
    if (blocked && new Date(blocked) > new Date()) errors.push('monthly usage: Apify متوقف');
    else {
      r = await tryIt('apify', () => apifyComments(post, post.platform));
      if (!r && isApifyQuota(errors.at(-1))) kv.set('apify_blocked_until', new Date(Date.now() + 24 * 36e5).toISOString());
    }
  }
  if (!r) throw new Error(errors.join(' | ') || 'لا توجد طريقة لجلب التعليقات');
  return r;
}

export async function getComments(postId, { refresh = false } = {}) {
  const post = db.prepare('SELECT * FROM posts WHERE id=?').get(postId);
  if (!post) { const e = new Error('المنشور غير موجود'); e.status = 404; throw e; }
  const fresh = post.comments_fetched_at && (Date.now() - new Date(post.comments_fetched_at)) / 36e5 < CACHE_HOURS();
  let error = null;
  if (!fresh || refresh) {
    if (!running.has(postId)) {
      running.set(postId, (async () => {
        const account = db.prepare('SELECT * FROM accounts WHERE id=?').get(post.account_id);
        const now = new Date().toISOString();
        try {
          const { list, source } = await fetchFor(post, account);
          const up = db.prepare(`INSERT INTO comments(post_id,external_id,author,avatar,text,likes,replies,published_at) VALUES(?,?,?,?,?,?,?,?)
            ON CONFLICT(post_id,external_id) DO UPDATE SET author=excluded.author, avatar=COALESCE(excluded.avatar,comments.avatar), text=excluded.text,
            likes=excluded.likes, replies=excluded.replies, published_at=COALESCE(excluded.published_at,comments.published_at)`);
          db.exec('BEGIN');
          for (const c of list) up.run(postId, c.external_id, c.author, c.avatar, c.text, c.likes ?? null, c.replies ?? null, c.published_at ?? null);
          db.prepare('UPDATE posts SET comments_fetched_at=?, comments_error=NULL, comments_source=? WHERE id=?').run(now, source, postId);
          db.exec('COMMIT');
        } catch (e) {
          try { db.exec('ROLLBACK'); } catch {}
          const short = [...new Set(e.message.split(' | ').map(friendly))].join(' · ');
          db.prepare('UPDATE posts SET comments_fetched_at=?, comments_error=? WHERE id=?').run(now, short, postId);
        }
      })().finally(() => running.delete(postId)));
    }
    await running.get(postId);
  }
  const p2 = db.prepare('SELECT comments, comments_fetched_at, comments_error, comments_source FROM posts WHERE id=?').get(postId);
  error = p2.comments_error;
  const list = db.prepare('SELECT author, avatar, text, likes, replies, published_at FROM comments WHERE post_id=? ORDER BY COALESCE(likes,0) DESC, published_at DESC LIMIT 100').all(postId);
  return { total: p2.comments, fetched_at: p2.comments_fetched_at, source: p2.comments_source, error: list.length ? null : error, comments: list };
}
