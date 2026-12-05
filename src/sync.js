import crypto from 'node:crypto';
import { db, kv } from './db.js';
import { friendly, isApifyQuota } from './errors.js';
import { fetchYouTube } from './fetchers/youtube.js';
import { fetchFacebook, fetchInstagram } from './fetchers/meta.js';
import { fetchApify, apifyAvailable, hasProfileActor, fetchProfileExtra } from './fetchers/apify.js';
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

// حماية رصيد Apify:
//  - لا يُعاد جلب حساب عبر Apify قبل مرور APIFY_MIN_HOURS ساعة (افتراضياً 12) إلا عند التحديث اليدوي لحساب واحد
//  - عند نفاد الرصيد يتوقف استخدام Apify تلقائياً حتى APIFY_BLOCK_HOURS ساعة (افتراضياً 24)
const apifyMinHours = () => +(process.env.APIFY_MIN_HOURS ?? 12);
const tokenHash = () => crypto.createHash('sha1').update(process.env.APIFY_TOKEN || '').digest('hex').slice(0, 12);
export const apifyBlockedUntil = () => {
  const v = kv.get('apify_blocked_until');
  if (!v || new Date(v) <= new Date()) return null;
  // تغيير APIFY_TOKEN (حساب أو اشتراك جديد) يلغي الإيقاف تلقائياً
  if (kv.get('apify_blocked_token') !== tokenHash()) { kv.set('apify_blocked_until', null); return null; }
  return v;
};

class Skip extends Error {}

async function fetchAccount(acc, { force = false } = {}) {
  const errors = [];
  const primary = PRIMARY[acc.platform];
  if (primary) {
    try { return await primary(acc); } catch (e) { errors.push(e.message); }
  }
  // الصفحات التي تُجلب منشوراتها (بالسحب المجاني أو Apify) بدون عدد المتابعين:
  // نجلب معلومات الصفحة فقط عبر actor الصفحات (رخيص) مرة كل APIFY_MIN_HOURS
  if (acc.followers == null && hasProfileActor(acc.platform) && !apifyBlockedUntil()) {
    const key = `apify_profile_at:${acc.id}`, last = kv.get(key);
    if (force || !last || (Date.now() - new Date(last)) / 36e5 >= apifyMinHours()) {
      kv.set(key, new Date().toISOString());
      try {
        const extra = await fetchProfileExtra(acc);
        if (extra?.followers != null) return { profile: extra, posts: [], source: acc.source || 'apify:profile', profileOnly: true };
      } catch (e) {
        if (isApifyQuota(e.message)) {
          kv.set('apify_blocked_until', new Date(Date.now() + (+(process.env.APIFY_BLOCK_HOURS ?? 24)) * 36e5).toISOString());
          kv.set('apify_blocked_token', tokenHash());
        }
        console.warn(`[apify] معلومات الصفحة ${acc.handle || acc.id}: ${e.message}`);
      }
    }
  }
  // إذا جلبت خدمة السحب المجانية (scraper) هذا الحساب مؤخراً فلا داعي لاستهلاك Apify
  const fresh = +(process.env.SCRAPER_FRESH_HOURS ?? 24);
  if (!force && acc.source?.startsWith('scraper:') && acc.last_success_at && (Date.now() - new Date(acc.last_success_at)) / 36e5 < fresh) {
    throw new Skip('scraper');
  }
  if (!apifyAvailable(acc.platform)) {
    errors.push('APIFY_TOKEN غير مضاف في ملف .env');
    throw new Error(errors.join(' | '));
  }
  const blocked = apifyBlockedUntil();
  if (blocked) {
    errors.push(`monthly usage: Apify متوقف حتى ${blocked}`);
    throw new Error(errors.join(' | '));
  }
  if (!force && acc.last_apify_at && (Date.now() - new Date(acc.last_apify_at)) / 36e5 < apifyMinHours()) {
    throw new Skip('cooldown');
  }
  try {
    const r = await fetchApify(acc);
    r.viaApify = true;
    return r;
  } catch (e) {
    if (isApifyQuota(e.message)) {
      const until = new Date(Date.now() + (+(process.env.APIFY_BLOCK_HOURS ?? 24)) * 36e5).toISOString();
      kv.set('apify_blocked_until', until);
      kv.set('apify_blocked_token', tokenHash());
      console.warn(`⛔ رصيد Apify انتهى، تم إيقاف Apify حتى ${until}`);
    }
    errors.push(e.message);
    throw new Error(errors.join(' | '));
  }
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

export async function syncAccount(acc, opts = {}) {
  const now = new Date().toISOString();
  try {
    const { profile, posts, source, viaApify } = await fetchAccount(acc, opts);
    const before = db.prepare('SELECT COUNT(*) n FROM posts WHERE account_id=?').get(acc.id).n;
    db.exec('BEGIN');
    try {
      for (const p of posts) {
        upsertPost.run(acc.id, acc.platform, p.external_id, p.url ?? null, p.text ?? '', p.media_type ?? null, p.thumbnail_url ?? null,
          p.published_at ?? null, p.views ?? null, p.likes ?? null, p.comments ?? null, p.shares ?? null, now);
      }
      db.prepare(`UPDATE accounts SET external_id=COALESCE(?,external_id), name=COALESCE(name,?), avatar_url=COALESCE(?,avatar_url),
        followers=COALESCE(?,followers), posts_count=COALESCE(?,posts_count), source=?, last_fetched_at=?, last_success_at=?, last_error=NULL, last_error_detail=NULL,
        last_apify_at=CASE WHEN ? THEN ? ELSE last_apify_at END WHERE id=?`)
        .run(profile.external_id ? String(profile.external_id) : null, profile.name ?? null, profile.avatar_url ?? null,
          profile.followers ?? null, profile.posts_count ?? null, source, now, now, viaApify ? 1 : 0, now, acc.id);
      if (profile.followers != null) {
        db.prepare('INSERT OR REPLACE INTO follower_snapshots(account_id,day,followers) VALUES(?,?,?)').run(acc.id, now.slice(0, 10), profile.followers);
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    const after = db.prepare('SELECT COUNT(*) n FROM posts WHERE account_id=?').get(acc.id).n;
    return { ok: true, newPosts: after - before, source };
  } catch (e) {
    if (e instanceof Skip) return { ok: true, skipped: true, newPosts: 0, source: 'cache' };
    // رسالة مختصرة بالعربي لكل طريقة جُرّبت، والنص الكامل يُحفظ للتفاصيل
    const short = [...new Set(e.message.split(' | ').map(friendly))].join(' · ');
    db.prepare('UPDATE accounts SET last_error=?, last_error_detail=?, last_fetched_at=? WHERE id=?').run(short, e.message.slice(0, 2000), now, acc.id);
    return { ok: false, error: short };
  }
}

export async function syncAll({ accountId, platform } = {}) {
  if (state.running) return { alreadyRunning: true };
  // منصات الروابط فقط (ثريدز، إكس، سناب، المواقع) لا تُجلب
  let sql = `SELECT * FROM accounts WHERE active=1 AND platform IN ('youtube','facebook','instagram','tiktok','telegram')`;
  const args = [];
  if (accountId) { sql += ' AND id=?'; args.push(accountId); }
  if (platform) { sql += ' AND platform=?'; args.push(platform); }
  const accounts = db.prepare(sql).all(...args);
  Object.assign(state, { running: true, startedAt: new Date().toISOString(), progress: 0, total: accounts.length });
  let ok = 0, failed = 0, newPosts = 0, skipped = 0;
  // تشغيل متوازي بحد 4 لتسريع الجلب
  const queue = [...accounts];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const acc = queue.shift();
      state.current = `${acc.platform}: ${acc.handle}`;
      const r = await syncAccount(acc, { force: !!accountId });
      r.skipped ? skipped++ : r.ok ? (ok++, newPosts += r.newPosts) : failed++;
      state.progress++;
      console.log(`[${r.skipped ? 'SKP' : r.ok ? 'OK ' : 'ERR'}] ${acc.platform.padEnd(9)} ${acc.handle} ${r.ok ? `+${r.newPosts} (${r.source})` : r.error}`);
    }
  }));
  const finished = new Date().toISOString();
  db.prepare('INSERT INTO fetch_runs(started_at,finished_at,ok,failed,new_posts) VALUES(?,?,?,?,?)').run(state.startedAt, finished, ok, failed, newPosts);
  Object.assign(state, { running: false, current: null, lastRun: { finished, ok, failed, newPosts, skipped } });
  return state.lastRun;
}
