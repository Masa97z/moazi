export const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : null;
  const s = String(v).trim().replace(/,/g, '');
  const m = s.match(/^([\d.]+)\s*([KkMmBb])?$/);
  if (!m) return null;
  const mult = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] || '').toLowerCase()] || 1;
  return Math.round(parseFloat(m[1]) * mult);
};

export const toISO = (v) => {
  if (!v) return null;
  if (typeof v === 'number') return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  const d = new Date(v);
  return isNaN(d) ? null : d.toISOString();
};

export async function getJSON(url, opts = {}) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(opts.timeout || 60000) });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok || data?.error) {
    const msg = data?.error?.message || data?.error || text.slice(0, 300);
    const err = new Error(`HTTP ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// استخراج المعرّف من الرابط
// منصات تُعرض كروابط فقط (لا يمكن جلب بياناتها)
export const FETCHABLE = ['youtube', 'facebook', 'instagram', 'tiktok', 'telegram'];
export const LINK_ONLY = ['threads', 'x', 'snapchat', 'whatsapp', 'website'];

export function parseHandle(platform, url) {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean);
    if (platform === 'facebook') {
      if (u.pathname.startsWith('/profile.php')) return u.searchParams.get('id');
      if (parts[0] === 'share') return null;
      return parts[0] || null;
    }
    if (platform === 'telegram') return parts[0] === 's' ? parts[1] : parts[0];
    if (platform === 'website') return null;
    if (platform === 'youtube' && parts[0] === 'channel') return parts[1] || null;
    if (platform === 'whatsapp') return parts[0] === 'channel' ? parts[1] || null : parts[0] || null;
    if (platform === 'snapchat') return parts[0] === 'add' ? parts[1] || null : parts[0] || null;
    const p = parts[0] || '';
    return p.replace(/^@/, '') || null;
  } catch { return null; }
}
