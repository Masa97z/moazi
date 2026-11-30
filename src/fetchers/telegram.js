import { num } from '../util.js';

const decode = (s) => s
  .replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&').trim();

// قنوات تيليجرام العامة: صفحة المعاينة t.me/s/<channel> لا تحتاج توكن
export async function fetchTelegram(account) {
  const res = await fetch(`https://t.me/s/${account.handle}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MonitorBot/1.0)' }, signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Telegram HTTP ${res.status}`);
  const html = await res.text();
  const name = decode(html.match(/<div class="tgme_channel_info_header_title"[^>]*>([\s\S]*?)<\/div>/)?.[1] || account.handle);
  const avatar = html.match(/<i class="tgme_page_photo_image[^"]*"[^>]*>\s*<img src="([^"]+)"/)?.[1] || null;
  let followers = null;
  for (const m of html.matchAll(/<span class="counter_value">([^<]+)<\/span>\s*<span class="counter_type">([^<]+)<\/span>/g)) {
    if (/subscriber/.test(m[2])) followers = num(m[1]);
  }
  const posts = [];
  const blocks = html.split('<div class="tgme_widget_message_wrap').slice(1);
  for (const b of blocks) {
    const id = b.match(/data-post="([^"]+)"/)?.[1];
    if (!id) continue;
    const text = decode(b.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1] || '');
    const thumb = b.match(/background-image:url\('([^']+)'\)/)?.[1] || null;
    posts.push({
      external_id: id,
      url: `https://t.me/${id}`,
      text,
      media_type: /tgme_widget_message_video/.test(b) ? 'video' : thumb ? 'photo' : 'text',
      thumbnail_url: thumb,
      published_at: b.match(/<time datetime="([^"]+)"/)?.[1] || null,
      views: num(b.match(/<span class="tgme_widget_message_views">([^<]+)<\/span>/)?.[1]),
      likes: [...b.matchAll(/<span class="tgme_reaction"[\s\S]*?<\/i>([\d.KM]+)<\/span>/g)].reduce((s, m) => s + (num(m[1]) || 0), 0) || null,
      comments: null,
      shares: null,
    });
  }
  return { source: 'telegram-web', profile: { external_id: account.handle, name, avatar_url: avatar, followers, posts_count: null }, posts: posts.reverse() };
}
