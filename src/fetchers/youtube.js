import { getJSON, num } from '../util.js';
const API = 'https://www.googleapis.com/youtube/v3';

export async function fetchYouTube(account, { limit = 30 } = {}) {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) throw new Error('YOUTUBE_API_KEY غير موجود');
  const q = account.external_id ? `id=${account.external_id}` : /^UC[\w-]{22}$/.test(account.handle || '') ? `id=${account.handle}` : `forHandle=@${encodeURIComponent(account.handle)}`;
  const ch = await getJSON(`${API}/channels?part=snippet,statistics,contentDetails&${q}&key=${key}`);
  const c = ch.items?.[0];
  if (!c) throw new Error(`لم يتم العثور على القناة @${account.handle}`);
  const uploads = c.contentDetails.relatedPlaylists.uploads;
  const pl = await getJSON(`${API}/playlistItems?part=contentDetails&maxResults=${Math.min(limit, 50)}&playlistId=${uploads}&key=${key}`);
  const ids = (pl.items || []).map((i) => i.contentDetails.videoId);
  let posts = [];
  if (ids.length) {
    const v = await getJSON(`${API}/videos?part=snippet,statistics,contentDetails&id=${ids.join(',')}&key=${key}`);
    posts = (v.items || []).map((x) => ({
      external_id: x.id,
      url: `https://www.youtube.com/watch?v=${x.id}`,
      text: x.snippet.title + (x.snippet.description ? '\n' + x.snippet.description.slice(0, 500) : ''),
      media_type: /^PT(\d+S|[0-2]M\d*S?|1M)$/.test(x.contentDetails?.duration || '') ? 'short' : 'video',
      thumbnail_url: x.snippet.thumbnails?.high?.url || x.snippet.thumbnails?.medium?.url || x.snippet.thumbnails?.default?.url,
      published_at: x.snippet.publishedAt,
      views: num(x.statistics.viewCount),
      likes: num(x.statistics.likeCount),
      comments: num(x.statistics.commentCount),
      shares: null,
    }));
  }
  return {
    source: 'youtube-api',
    profile: {
      external_id: c.id,
      name: c.snippet.title,
      avatar_url: c.snippet.thumbnails?.high?.url || c.snippet.thumbnails?.default?.url,
      followers: num(c.statistics.subscriberCount),
      posts_count: num(c.statistics.videoCount),
    },
    posts,
  };
}

export async function youtubeComments(post, limit = 50) {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) throw new Error('YOUTUBE_API_KEY غير موجود');
  const r = await getJSON(`${API}/commentThreads?part=snippet&videoId=${encodeURIComponent(post.external_id)}&maxResults=${Math.min(limit, 100)}&order=relevance&textFormat=plainText&key=${key}`);
  return (r.items || []).map((t) => {
    const c = t.snippet.topLevelComment.snippet;
    return { external_id: t.id, author: c.authorDisplayName, avatar: c.authorProfileImageUrl, text: c.textDisplay || c.textOriginal || '',
      likes: num(c.likeCount), replies: num(t.snippet.totalReplyCount), published_at: c.publishedAt };
  });
}
