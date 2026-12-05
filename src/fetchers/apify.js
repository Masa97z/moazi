import fs from 'node:fs';
import path from 'node:path';
import { getJSON, num, toISO } from '../util.js';
import { isApifyQuota } from '../errors.js';

const CFG_PATH = path.resolve(import.meta.dirname, '../../config/apify.json');

// يجلب أول قيمة موجودة من عدة مسارات محتملة (كل actor يسمي الحقول بشكل مختلف)
const pick = (o, ...paths) => {
  for (const p of paths) {
    const v = p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
};

function fill(tpl, vars) {
  return JSON.parse(JSON.stringify(tpl).replace(/\{(handle|url)\}/g, (_, k) => String(vars[k] ?? '').replace(/"/g, '')));
}

export function apifyAvailable(platform) {
  if (!process.env.APIFY_TOKEN) return false;
  const cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
  return !!cfg[platform];
}

async function runActor(cfg, vars, token, timeout = 280) {
  const input = fill(cfg.input, vars);
  const items = await getJSON(`https://api.apify.com/v2/acts/${cfg.actor}/run-sync-get-dataset-items?token=${token}&timeout=${timeout}&clean=true`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), timeout: (timeout + 20) * 1000,
  });
  if (!Array.isArray(items)) throw new Error('استجابة Apify غير متوقعة');
  if (items[0]?.error || items[0]?.errorDescription) throw new Error(`Apify: ${items[0].error || items[0].errorDescription}`);
  return items;
}

// معلومات الصفحة (المتابعون، الاسم، الصورة) من actor منفصل مثل facebook-pages-scraper
export function hasProfileActor(platform) {
  if (!process.env.APIFY_TOKEN) return false;
  return !!JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'))[`${platform}_profile`];
}
export async function fetchProfileExtra(account, token = process.env.APIFY_TOKEN) {
  const cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'))[`${account.platform}_profile`];
  if (!cfg) return null;
  const items = await runActor(cfg, { handle: account.handle, url: account.url.replace(/\/$/, '') }, token, 180);
  const it = items[0];
  if (!it) return null;
  return {
    name: pick(it, 'title', 'pageName', 'name'),
    avatar_url: pick(it, 'profilePictureUrl', 'profilePhoto', 'profilePicture', 'image'),
    followers: num(pick(it, 'followers', 'followersCount', 'followerCount', 'likes', 'likesCount')),
    external_id: pick(it, 'pageId', 'facebookId', 'id'),
  };
}

export async function fetchApify(account, { limit = 30 } = {}) {
  const token = process.env.APIFY_TOKEN;
  if (!token) throw new Error('APIFY_TOKEN غير موجود (مطلوب لهذه المنصة)');
  const cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'))[account.platform];
  if (!cfg) throw new Error(`لا يوجد إعداد Apify لمنصة ${account.platform}`);
  const input = fill(cfg.input, { handle: account.handle, url: account.url.replace(/\/$/, '') });
  const url = `https://api.apify.com/v2/acts/${cfg.actor}/run-sync-get-dataset-items?token=${token}&timeout=280&clean=true`;
  const items = await getJSON(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), timeout: 300000,
  });
  if (!Array.isArray(items)) throw new Error('استجابة Apify غير متوقعة');
  if (items[0]?.error || items[0]?.errorDescription) throw new Error(`Apify: ${items[0].error || items[0].errorDescription}`);

  let profile = { external_id: null, name: null, avatar_url: null, followers: null, posts_count: null };
  const posts = [];
  for (const it of items) {
    const author = it.authorMeta || it.author || it.channel || it.user || it.owner || {};
    profile.name ??= pick(it, 'ownerFullName', 'channelName', 'pageName', 'displayName') || pick(author, 'nickName', 'name', 'fullName', 'displayName');
    profile.avatar_url ??= pick(author, 'avatar', 'profilePicUrl', 'avatarUrl', 'profile_pic_url') || pick(it, 'avatarUrl', 'channelAvatarUrl', 'profilePicUrl', 'user.profilePic');
    profile.followers ??= num(pick(author, 'fans', 'followers', 'followerCount', 'followersCount', 'subscriberCount') ?? pick(it, 'followerCount', 'followersCount', 'numberOfSubscribers', 'channelSubscriberCount', 'pageFollowers', 'likes_count'));
    profile.posts_count ??= num(pick(author, 'video', 'videoCount', 'postsCount') ?? pick(it, 'postsCount', 'channelTotalVideos'));
    profile.external_id ??= pick(author, 'id') || pick(it, 'ownerId', 'channelId', 'pageId', 'userId');

    const id = pick(it, 'postId', 'id', 'shortCode', 'shortcode', 'videoId', 'post_id');
    const isProfileRow = it.type === 'profile' || it.rowType === 'profile' || (!pick(it, 'text', 'caption', 'title', 'message') && !pick(it, 'createTimeISO', 'timestamp', 'time', 'date', 'createTime'));
    if (!id || isProfileRow) continue;
    posts.push({
      external_id: String(id),
      url: pick(it, 'webVideoUrl', 'postUrl', 'url', 'link', 'permalink', 'topLevelUrl'),
      text: pick(it, 'text', 'caption', 'title', 'message', 'description') || '',
      media_type: String(pick(it, 'type', 'mediaType', 'productType') || 'post').toLowerCase(),
      thumbnail_url: pick(it, 'videoMeta.coverUrl', 'covers.0', 'displayUrl', 'thumbnailUrl', 'thumbnail', 'media.0.thumbnail', 'mediaUrls.0', 'full_picture', 'images.0'),
      published_at: toISO(pick(it, 'createTimeISO', 'timestamp', 'date', 'time', 'createTime', 'publishedAt', 'created_time', 'taken_at')),
      views: num(pick(it, 'playCount', 'viewCount', 'videoViewCount', 'videoPlayCount', 'views', 'viewsCount')),
      likes: num(pick(it, 'diggCount', 'likesCount', 'likeCount', 'likes', 'reactionsCount', 'reactions')),
      comments: num(pick(it, 'commentCount', 'commentsCount', 'replyCount', 'comments', 'numberOfComments')),
      shares: num(pick(it, 'shareCount', 'sharesCount', 'repostCount', 'shares', 'reshareCount')),
    });
  }
  // actor المنشورات لا يرجع عدد المتابعين لفيسبوك: نجلبه من actor الصفحات (الخطأ هنا لا يُفشل الجلب)
  try {
    const extra = await fetchProfileExtra(account, token);
    if (extra) for (const k of Object.keys(extra)) if (extra[k] != null && (k === 'followers' || profile[k] == null)) profile[k] = extra[k];
  } catch (e) {
    if (isApifyQuota(e.message)) throw e;
    console.warn(`[apify] معلومات الصفحة ${account.handle || account.url}: ${e.message}`);
  }
  return { source: `apify:${cfg.actor}`, profile, posts: posts.slice(0, limit) };
}

// تعليقات منشور عبر Apify (احتياط، يستهلك الرصيد لذلك يُستدعى فقط عند طلب المستخدم)
export async function apifyComments(post, platform, limit = 50) {
  const token = process.env.APIFY_TOKEN;
  if (!token) throw new Error('APIFY_TOKEN غير موجود');
  const cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8')).comments?.[platform];
  if (!cfg) throw new Error(`لا يوجد إعداد Apify لتعليقات ${platform}`);
  const input = fill(cfg.input, { url: post.url, handle: '' });
  const items = await getJSON(`https://api.apify.com/v2/acts/${cfg.actor}/run-sync-get-dataset-items?token=${token}&timeout=200&clean=true`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), timeout: 220000,
  });
  if (!Array.isArray(items)) throw new Error('استجابة Apify غير متوقعة');
  if (items[0]?.error || items[0]?.errorDescription) throw new Error(`Apify: ${items[0].error || items[0].errorDescription}`);
  return items.slice(0, limit).map((c, i) => ({
    external_id: String(pick(c, 'id', 'cid', 'commentId', 'commentUrl') || `${post.external_id}-${i}`),
    author: pick(c, 'ownerUsername', 'uniqueId', 'profileName', 'username', 'user.nickname', 'user.uniqueId', 'author', 'authorName') || 'مستخدم',
    avatar: pick(c, 'ownerProfilePicUrl', 'avatarThumbnail', 'profilePicture', 'user.avatarThumbnail', 'profilePic'),
    text: pick(c, 'text', 'comment', 'message', 'content') || '',
    likes: num(pick(c, 'likesCount', 'diggCount', 'likes', 'likeCount')),
    replies: num(pick(c, 'repliesCount', 'replyCommentTotal', 'commentsCount', 'replyCount')),
    published_at: toISO(pick(c, 'timestamp', 'createTimeISO', 'createTime', 'date', 'created_time', 'publishedAt')),
  })).filter((c) => c.text);
}
