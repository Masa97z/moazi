import { getJSON, num } from '../util.js';

const base = () => `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v21.0'}`;
let cache = null; // { pages: Map(key -> {id, token}), igIds: [{id, username}] }

async function loadMeta() {
  if (cache && Date.now() - cache.at < 30 * 60 * 1000) return cache;
  const token = process.env.META_ACCESS_TOKEN;
  if (!token) throw new Error('META_ACCESS_TOKEN غير موجود');
  const pages = new Map();
  const igIds = [];
  let firstErr = null;
  try {
    let url = `${base()}/me/accounts?fields=id,name,username,access_token,instagram_business_account{id,username}&limit=100&access_token=${token}`;
    while (url) {
      const r = await getJSON(url);
      for (const p of r.data || []) {
        const entry = { id: p.id, name: p.name, token: p.access_token };
        pages.set(p.id, entry);
        if (p.username) pages.set(p.username.toLowerCase(), entry);
        if (p.instagram_business_account) igIds.push({ ...p.instagram_business_account, token: p.access_token });
      }
      url = r.paging?.next || null;
    }
  } catch (e) {
    firstErr = e;
    // قد يكون التوكن توكن صفحة وليس توكن مستخدم
    try {
      const me = await getJSON(`${base()}/me?fields=id,name,username,instagram_business_account{id,username}&access_token=${token}`);
      const entry = { id: me.id, token };
      pages.set(me.id, entry);
      if (me.username) pages.set(me.username.toLowerCase(), entry);
      if (me.instagram_business_account) igIds.push({ ...me.instagram_business_account, token });
    } catch (e2) {
      throw new Error(`فشل الاتصال بـ Meta Graph: ${firstErr.message}`);
    }
  }
  cache = { at: Date.now(), pages, igIds };
  return cache;
}

// تشخيص توكن Meta: من صاحبه، ما الصلاحيات الممنوحة، ما الصفحات وحسابات انستغرام المربوطة
export async function metaStatus() {
  const token = process.env.META_ACCESS_TOKEN;
  if (!token) return { ok: false, error: 'توكن Meta غير مضاف' };
  const out = { ok: true };
  try {
    const me = await getJSON(`${base()}/me?fields=id,name&access_token=${token}`);
    out.owner = me.name; out.ownerId = me.id;
  } catch (e) { return { ok: false, error: e.message }; }
  try {
    const p = await getJSON(`${base()}/me/permissions?access_token=${token}`);
    out.granted = (p.data || []).filter((x) => x.status === 'granted').map((x) => x.permission);
    out.declined = (p.data || []).filter((x) => x.status !== 'granted').map((x) => x.permission);
    out.tokenType = 'user';
  } catch { out.tokenType = 'page'; }
  cache = null;
  try {
    const m = await loadMeta();
    out.pages = [...new Map([...m.pages.values()].map((p) => [p.id, p])).values()].map((p) => p.name || p.id);
    out.instagram = m.igIds.map((i) => i.username);
  } catch (e) { out.pages = []; out.instagram = []; out.loadError = e.message; }
  const need = ['pages_show_list', 'pages_read_engagement', 'instagram_basic'];
  out.missing = out.granted ? need.filter((n) => !out.granted.includes(n)) : [];
  return out;
}

export async function fetchFacebook(account, { limit = 25 } = {}) {
  const id = account.external_id || account.handle;
  if (!id) throw new Error('رابط فيسبوك غير مدعوم في Graph API (رابط مشاركة)، يحتاج رابط الصفحة الأصلي');
  const m = await loadMeta();
  const page = m.pages.get(String(id).toLowerCase()) || m.pages.get(String(id));
  const token = page?.token || process.env.META_ACCESS_TOKEN;
  const p = await getJSON(`${base()}/${encodeURIComponent(id)}?fields=id,name,username,fan_count,followers_count,picture.type(large){url}&access_token=${token}`);
  const r = await getJSON(`${base()}/${p.id}/posts?fields=id,message,story,created_time,permalink_url,full_picture,status_type,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)&limit=${limit}&access_token=${token}`);
  return {
    source: 'meta-graph',
    profile: {
      external_id: p.id, name: p.name, avatar_url: p.picture?.data?.url,
      followers: num(p.followers_count ?? p.fan_count), posts_count: null,
    },
    posts: (r.data || []).map((x) => ({
      external_id: x.id,
      url: x.permalink_url,
      text: x.message || x.story || '',
      media_type: x.status_type || 'post',
      thumbnail_url: x.full_picture,
      published_at: x.created_time,
      views: null,
      likes: num(x.reactions?.summary?.total_count),
      comments: num(x.comments?.summary?.total_count),
      shares: num(x.shares?.count),
    })),
  };
}

export async function fetchInstagram(account, { limit = 25 } = {}) {
  const m = await loadMeta();
  if (!m.igIds.length) throw new Error('التوكن غير مربوط بحساب انستغرام بزنس، لا يمكن استخدام business_discovery');
  const handle = account.handle.toLowerCase();
  const own = m.igIds.find((i) => i.username?.toLowerCase() === handle);
  const mediaFields = `id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count`;
  let u;
  if (own) {
    u = await getJSON(`${base()}/${own.id}?fields=id,username,name,profile_picture_url,followers_count,media_count,media.limit(${limit}){${mediaFields},insights.metric(views)}&access_token=${own.token}`)
      .catch(() => getJSON(`${base()}/${own.id}?fields=id,username,name,profile_picture_url,followers_count,media_count,media.limit(${limit}){${mediaFields}}&access_token=${own.token}`));
  } else {
    const via = m.igIds[0];
    const r = await getJSON(`${base()}/${via.id}?fields=business_discovery.username(${encodeURIComponent(account.handle)}){id,username,name,profile_picture_url,followers_count,media_count,media.limit(${limit}){${mediaFields}}}&access_token=${via.token}`);
    u = r.business_discovery;
  }
  return {
    source: 'meta-graph',
    profile: { external_id: u.id, name: u.name || u.username, avatar_url: u.profile_picture_url, followers: num(u.followers_count), posts_count: num(u.media_count) },
    posts: (u.media?.data || []).map((x) => ({
      external_id: x.id,
      url: x.permalink,
      text: x.caption || '',
      media_type: (x.media_product_type === 'REELS' ? 'reel' : (x.media_type || '')).toLowerCase(),
      thumbnail_url: x.thumbnail_url || (x.media_type !== 'VIDEO' ? x.media_url : null),
      published_at: x.timestamp,
      views: num(x.insights?.data?.[0]?.values?.[0]?.value),
      likes: num(x.like_count),
      comments: num(x.comments_count),
      shares: null,
    })),
  };
}

// ===== التعليقات =====
export async function facebookComments(post, account, limit = 50) {
  const m = await loadMeta();
  const page = m.pages.get(String(account.external_id)) || m.pages.get(String(account.handle || '').toLowerCase());
  const token = page?.token || process.env.META_ACCESS_TOKEN;
  const r = await getJSON(`${base()}/${post.external_id}/comments?fields=id,message,created_time,like_count,comment_count,from{name,picture}&order=reverse_chronological&limit=${limit}&access_token=${token}`);
  return (r.data || []).map((c) => ({
    external_id: c.id, author: c.from?.name || 'مستخدم فيسبوك', avatar: c.from?.picture?.data?.url || null,
    text: c.message || '', likes: num(c.like_count), replies: num(c.comment_count), published_at: c.created_time,
  }));
}

export async function instagramComments(post, account, limit = 50) {
  const m = await loadMeta();
  const own = m.igIds.find((i) => i.username?.toLowerCase() === String(account.handle || '').toLowerCase());
  if (!own) throw new Error('(#10) permission: Meta تسمح بقراءة تعليقات انستغرام لحساباتك المربوطة فقط');
  const r = await getJSON(`${base()}/${post.external_id}/comments?fields=id,text,timestamp,like_count,username,replies.limit(0).summary(true)&limit=${limit}&access_token=${own.token}`);
  return (r.data || []).map((c) => ({
    external_id: c.id, author: c.username || 'مستخدم انستغرام', avatar: null,
    text: c.text || '', likes: num(c.like_count), replies: num(c.replies?.summary?.total_count), published_at: c.timestamp,
  }));
}
