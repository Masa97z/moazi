// ألوان هوية الفادي (من اللوكو): أخضر #0f6655 وذهبي #c09962
if (window.tailwind) tailwind.config = { theme: { extend: { colors: {
  brand: { 50:'#eef7f4',100:'#d5ece5',200:'#a9d8ca',300:'#73bca7',400:'#3f9b83',500:'#1d7f68',600:'#0f6655',700:'#0c5547',800:'#0b443a',900:'#09382f' },
  gold:  { 50:'#faf6ef',100:'#f3eadb',200:'#e6d3b5',300:'#d6b98b',400:'#c9a673',500:'#c09962',600:'#a67f4a',700:'#86653c',800:'#6b5132',900:'#58432a' },
} } } };

// أدوات مشتركة لكل الصفحات
const PLATFORMS = {
  youtube:   { name: 'يوتيوب',   color: 'bg-red-600',     ring: 'ring-red-200',    short: 'YT' },
  facebook:  { name: 'فيسبوك',   color: 'bg-blue-600',    ring: 'ring-blue-200',   short: 'FB' },
  instagram: { name: 'انستغرام', color: 'bg-gradient-to-tr from-yellow-400 via-pink-500 to-purple-600', ring: 'ring-pink-200', short: 'IG' },
  tiktok:    { name: 'تيك توك',  color: 'bg-black',       ring: 'ring-slate-300',  short: 'TT' },
  telegram:  { name: 'تيليجرام', color: 'bg-sky-500',     ring: 'ring-sky-200',    short: 'TG' },
  threads:   { name: 'ثريدز',    color: 'bg-neutral-800', ring: 'ring-slate-300',  short: '@' },
  x:         { name: 'إكس',      color: 'bg-neutral-900', ring: 'ring-slate-300',  short: 'X' },
  snapchat:  { name: 'سناب شات', color: 'bg-yellow-400',  ring: 'ring-yellow-200', short: 'SC' },
  whatsapp:  { name: 'واتساب',   color: 'bg-green-500',   ring: 'ring-green-200',  short: 'WA' },
  website:   { name: 'موقع',     color: 'bg-slate-500',   ring: 'ring-slate-200',  short: 'WEB' },
};
// منصات تُعرض كرابط فقط لأنه لا يمكن جلب بياناتها
const LINK_ONLY = ['threads', 'x', 'snapchat', 'whatsapp', 'website'];
const NO_DATA = 'لا يمكن جلب المعلومات';

const fmt = (n) => {
  if (n === null || n === undefined) return '—';
  n = Number(n);
  if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
  return n.toLocaleString('en-US');
};

const timeAgo = (iso) => {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return 'الآن';
  if (s < 3600) return `قبل ${Math.floor(s / 60)} دقيقة`;
  if (s < 86400) return `قبل ${Math.floor(s / 3600)} ساعة`;
  if (s < 86400 * 30) return `قبل ${Math.floor(s / 86400)} يوم`;
  return new Date(iso).toLocaleDateString('ar-IQ', { year: 'numeric', month: 'short', day: 'numeric' });
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const badge = (p, size = 'w-6 h-6 text-[10px]') => {
  const c = PLATFORMS[p] || { color: 'bg-slate-400', short: '?', name: p };
  return `<span title="${c.name}" class="${c.color} ${size} inline-flex items-center justify-center rounded-full text-white font-bold shrink-0">${c.short}</span>`;
};

const api = async (path, opts) => {
  const r = await fetch(path, opts);
  if (r.status === 401 && !location.pathname.endsWith('/login')) { location.href = './login'; throw new Error('يجب تسجيل الدخول'); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.json();
};
const send = (path, method, body) => api(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
let ME = null;
// اسم العرض للحساب: @المعرف، أو الاسم (لروابط المشاركة التي لا تحتوي معرفاً)
const accLabel = (a) => (a.handle && !/^\d{8,}$/.test(a.handle) ? '@' + a.handle : a.name || (a.handle ? 'id ' + a.handle : 'صفحة (رابط مشاركة)'));

const monthName = (m) => new Date(m + '-01T00:00:00Z').toLocaleDateString('ar-IQ', { year: 'numeric', month: 'long', timeZone: 'UTC' });

async function renderNav(active) {
  ME = await api('./api/auth/me').catch(() => null);
  if (!ME) { location.href = './login'; return; }
  const isAdmin = ME.role === 'admin';
  const ALL = [['groups', './groups', 'المنصات', '🗂️'], ['stats', './stats', 'الإحصائيات', '📊'], ['posts', './', 'المنشورات', '📰'], ['accounts', './briefing', 'الإحاطة', '📋'], ['briefing_edit', './briefing-edit', 'إدخال الإحاطة', '✍️']];
  const links = [...ALL.filter(([k]) => (ME.pages || []).includes(k)).map(([, h, t, i]) => [h, t, i]), ...(isAdmin ? [['./admin', 'الإدارة', '⚙️']] : [])];
  document.getElementById('nav').innerHTML = `
  <header class="bg-white/95 backdrop-blur border-b-2 border-gold-400 sticky top-0 z-30">
    <div class="max-w-7xl mx-auto px-3 sm:px-4 h-16 flex items-center justify-between gap-2">
      <a href="./" class="flex items-center gap-2 font-extrabold text-lg text-brand-700 whitespace-nowrap min-w-0"><img src="./logo.png" alt="الفادي" class="w-9 h-9 shrink-0"><span class="truncate">الفادي</span></a>
      <nav class="hidden md:flex gap-1.5 text-base font-medium">
        ${links.map(([h, t]) => `<a href="${h}" class="px-4 py-2 rounded-xl whitespace-nowrap ${active === h ? 'bg-brand-600 text-white' : 'text-slate-600 hover:bg-brand-50 hover:text-brand-700'}">${t}</a>`).join('')}
      </nav>
      <div class="flex items-center gap-1.5 shrink-0">
        <button id="refreshBtn" class="inline-flex items-center gap-1 text-sm px-3 py-1.5 rounded-lg border border-gold-400 text-gold-700 hover:bg-gold-50" aria-label="تحديث"><span>تحديث</span></button>
        <button id="logoutTop" class="inline-flex items-center gap-1 text-sm px-2.5 py-1.5 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50" aria-label="تسجيل الخروج" title="تسجيل الخروج">خروج</button>
        <div class="relative">
          <button id="userBtn" class="inline-flex items-center gap-1 text-sm px-2.5 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50" aria-label="الحساب">👤 <span class="hidden lg:inline max-w-[110px] truncate">${esc(ME.username)}</span></button>
          <div id="userMenu" class="hidden absolute left-0 mt-1 w-48 bg-white border border-slate-200 rounded-xl shadow-lg py-1 text-sm z-50">
            <div class="px-3 py-2 text-xs text-slate-500 border-b">${esc(ME.username)} · ${isAdmin ? 'أدمن' : 'مستخدم'}</div>
            ${isAdmin ? '<a href="./admin" class="block px-3 py-2 hover:bg-brand-50">⚙️ الإدارة</a>' : ''}
            <button id="pwBtn" class="block w-full text-start px-3 py-2 hover:bg-brand-50">🔑 تغيير كلمة المرور</button>
            <button id="logoutBtn" class="block w-full text-start px-3 py-2 hover:bg-rose-50 text-rose-700">🚪 تسجيل الخروج</button>
          </div>
        </div>
      </div>
    </div>
    <nav class="md:hidden grid border-t border-slate-100 bg-white" style="grid-template-columns:repeat(${links.length},minmax(0,1fr))">
      ${links.map(([h, t, i]) => `<a href="${h}" class="flex flex-col items-center justify-center gap-1 py-2.5 text-[13px] border-b-[3px] ${active === h ? 'text-brand-700 font-bold border-brand-600' : 'text-slate-500 border-transparent'}">
        <span class="text-2xl leading-none ${active === h ? '' : 'grayscale opacity-70'}">${i}</span>${t}</a>`).join('')}
    </nav>
    <div id="syncBar" class="hidden h-1 bg-gold-100"><div class="h-1 bg-gold-500 transition-all" style="width:0"></div></div>
  </header>
`;
  document.getElementById('refreshBtn').onclick = () => startRefresh();
  const menu = document.getElementById('userMenu');
  document.getElementById('userBtn').onclick = (e) => { e.stopPropagation(); menu.classList.toggle('hidden'); };
  document.addEventListener('click', () => menu.classList.add('hidden'));
  const logout = async () => { await send('./api/auth/logout', 'POST').catch(() => {}); location.href = './login'; };
  document.getElementById('logoutBtn').onclick = logout;
  document.getElementById('logoutTop').onclick = logout;
  document.getElementById('pwBtn').onclick = () => openPasswordModal(false);
  if (ME.must_change) openPasswordModal(true);
  pollStatus();
}

// نافذة تغيير كلمة المرور (إجبارية عند أول دخول)
function openPasswordModal(forced) {
  document.getElementById('pwModal')?.remove();
  document.body.insertAdjacentHTML('beforeend', `
  <div id="pwModal" class="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-3">
    <form id="pwForm" class="bg-white rounded-2xl w-full max-w-sm p-5 space-y-3 shadow-2xl border-t-4 border-brand-600">
      <h2 class="font-extrabold text-lg">🔑 تغيير كلمة المرور</h2>
      ${forced ? '<p class="text-sm text-amber-700 bg-amber-50 rounded-lg p-2">لأمان حسابك، غيّر كلمة المرور الافتراضية قبل المتابعة.</p>' : ''}
      <input name="current" type="password" required placeholder="كلمة المرور الحالية" autocomplete="current-password" class="w-full border border-slate-300 rounded-lg px-3 py-2">
      <input name="password" type="password" required minlength="6" placeholder="كلمة المرور الجديدة (6 أحرف على الأقل)" autocomplete="new-password" class="w-full border border-slate-300 rounded-lg px-3 py-2">
      <input name="confirm" type="password" required minlength="6" placeholder="تأكيد كلمة المرور الجديدة" autocomplete="new-password" class="w-full border border-slate-300 rounded-lg px-3 py-2">
      <p id="pwMsg" class="text-sm text-rose-600 hidden"></p>
      <div class="flex gap-2">
        <button class="flex-1 bg-brand-600 hover:bg-brand-700 text-white rounded-lg py-2 font-bold">حفظ</button>
        ${forced ? '' : '<button type="button" id="pwCancel" class="px-4 rounded-lg border border-slate-300">إلغاء</button>'}
      </div>
    </form>
  </div>`);
  const f = document.getElementById('pwForm'), msg = document.getElementById('pwMsg');
  document.getElementById('pwCancel')?.addEventListener('click', () => document.getElementById('pwModal').remove());
  f.onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(f));
    if (d.password !== d.confirm) { msg.textContent = 'كلمتا المرور غير متطابقتين'; msg.classList.remove('hidden'); return; }
    try {
      await send('./api/auth/password', 'POST', { current: d.current, password: d.password });
      document.getElementById('pwModal').remove();
      if (ME) ME.must_change = false;
      toast('تم تغيير كلمة المرور ✅');
    } catch (err) { msg.textContent = err.message; msg.classList.remove('hidden'); }
  };
}

function toast(text) {
  const t = document.createElement('div');
  t.className = 'fixed bottom-6 inset-x-0 mx-auto w-fit z-[70] bg-brand-700 text-white text-sm px-4 py-2 rounded-xl shadow-lg';
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3000);
}

async function startRefresh(params = '') {
  await api('./api/refresh' + params, { method: 'POST' });
  pollStatus(true);
}

let pollTimer;
async function pollStatus(force) {
  clearTimeout(pollTimer);
  const s = await api('./api/status').catch(() => null);
  if (!s) return;
  const bar = document.getElementById('syncBar');
  const btn = document.getElementById('refreshBtn');
  if (s.running) {
    bar.classList.remove('hidden');
    bar.firstElementChild.style.width = `${s.total ? (s.progress / s.total) * 100 : 5}%`;
    btn.querySelector('span').textContent = `${s.progress}/${s.total}`;
    btn.disabled = true;
    pollTimer = setTimeout(() => pollStatus(true), 2500);
  } else {
    bar.classList.add('hidden');
    btn.querySelector('span').textContent = 'تحديث';
    btn.disabled = false;
    if (force && typeof window.onSyncDone === 'function') window.onSyncDone();
  }
}

// ===== تشغيل الفيديو داخل المنصة =====
function embedUrl(p) {
  const url = p.url || '';
  const t = (p.media_type || '').toLowerCase();
  const isVideo = /video|reel|short|clip/.test(t) || /\/(videos|reel|reels|watch)\b/.test(url);
  switch (p.platform) {
    case 'youtube': return `https://www.youtube.com/embed/${encodeURIComponent(p.external_id)}?autoplay=1&rel=0`;
    case 'tiktok': {
      const id = url.match(/\/video\/(\d+)/)?.[1] || (/^\d+$/.test(p.external_id) ? p.external_id : null);
      return id ? `https://www.tiktok.com/embed/v2/${id}` : null;
    }
    case 'instagram': {
      const m = url.match(/instagram\.com\/(p|reel|reels|tv)\/([^/?#]+)/);
      return m ? `https://www.instagram.com/${m[1] === 'reels' ? 'reel' : m[1]}/${m[2]}/embed` : null;
    }
    case 'facebook':
      if (!url) return null;
      return isVideo
        ? `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(url)}&show_text=false&autoplay=true`
        : `https://www.facebook.com/plugins/post.php?href=${encodeURIComponent(url)}&show_text=true`;
    case 'telegram': return url ? `${url}?embed=1&mode=tme` : null;
  }
  return null;
}
const isVertical = (p) => p.platform === 'tiktok' || p.platform === 'instagram' || p.platform === 'telegram' || /short|reel/.test(p.media_type || '');

function openPlayer(p) {
  const src = embedUrl(p);
  if (!src) { window.open(p.url, '_blank', 'noopener'); return; }
  let m = document.getElementById('playerModal');
  if (!m) {
    document.body.insertAdjacentHTML('beforeend', `
    <div id="playerModal" class="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-2 sm:p-6">
      <div class="bg-white rounded-2xl overflow-hidden w-full flex flex-col max-h-full shadow-2xl">
        <div class="flex items-start gap-3 px-3 py-2.5 border-b-2 border-gold-400">
          <div class="flex-1 min-w-0 space-y-1.5">
            <div class="flex items-center gap-2 min-w-0"><span id="pmBadge"></span><div id="pmTitle" class="font-bold text-sm truncate flex-1"></div></div>
            <div class="flex flex-wrap items-center gap-2">
              <button id="pmComments" class="text-sm px-3 py-1 rounded-lg bg-brand-50 text-brand-700 font-bold whitespace-nowrap hover:bg-brand-100">💬 التعليقات</button>
              <a id="pmOpen" target="_blank" rel="noopener" class="text-sm px-3 py-1 rounded-lg border border-brand-200 text-brand-700 font-bold whitespace-nowrap hover:bg-brand-50">الذهاب إلى المنشور</a>
            </div>
          </div>
          <button id="pmClose" class="shrink-0 text-sm px-3 py-1 rounded-lg border border-slate-300 font-bold hover:bg-slate-100">إغلاق</button>
        </div>
        <div id="pmBody" class="bg-black flex-1 overflow-auto"></div>
      </div>
    </div>`);
    m = document.getElementById('playerModal');
    const close = () => { m.classList.add('hidden'); document.getElementById('pmBody').innerHTML = ''; document.body.style.overflow = ''; };
    m.addEventListener('click', (e) => { if (e.target === m) close(); });
    document.getElementById('pmClose').onclick = close;
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  }
  const vertical = isVertical(p);
  m.firstElementChild.style.maxWidth = vertical ? '420px' : '960px';
  document.getElementById('pmBadge').innerHTML = badge(p.platform);
  document.getElementById('pmTitle').textContent = (p.text || '').split('\n')[0] || p.account_name || '';
  document.getElementById('pmOpen').href = p.url;
  document.getElementById('pmComments').classList.toggle('hidden', p.platform === 'telegram' || !p.id);
  document.getElementById('pmComments').onclick = () => openComments(p);
  document.getElementById('pmBody').innerHTML = `<div class="relative w-full" style="${vertical ? 'height:min(78vh,740px)' : 'aspect-ratio:16/9'}">
    <iframe src="${esc(src)}" class="absolute inset-0 w-full h-full bg-white" allow="autoplay; encrypted-media; picture-in-picture; fullscreen; clipboard-write" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>`;
  m.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

// ===== الفترات الزمنية (بتوقيت المتصفح) =====
const PERIODS = [['all', 'الكل'], ['today', 'اليوم'], ['yesterday', 'أمس'], ['7d', 'آخر 7 أيام'], ['30d', 'آخر 30 يوم']];
// فترات صفحة الإحصائيات (الكاملة)
const FULL_PERIODS = [
  ['all', 'الكل'], ['today', 'اليوم'], ['yesterday', 'أمس'], ['7d', 'آخر 7 أيام'], ['30d', 'آخر 30 يوم'],
  ['month', 'هذا الشهر'], ['lastmonth', 'الشهر الماضي'], ['year', 'هذه السنة'], ['custom', 'مخصص'],
];
const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// يرجع {from, to} كـ Date (to غير شامل) أو null للكل
function periodRange(key, customFrom, customTo) {
  const today = dayStart(new Date());
  switch (key) {
    case 'today': return { from: today, to: addDays(today, 1) };
    case 'yesterday': return { from: addDays(today, -1), to: today };
    case '7d': return { from: addDays(today, -6), to: addDays(today, 1) };
    case '30d': return { from: addDays(today, -29), to: addDays(today, 1) };
    case 'month': return { from: new Date(today.getFullYear(), today.getMonth(), 1), to: addDays(today, 1) };
    case 'lastmonth': return { from: new Date(today.getFullYear(), today.getMonth() - 1, 1), to: new Date(today.getFullYear(), today.getMonth(), 1) };
    case 'year': return { from: new Date(today.getFullYear(), 0, 1), to: addDays(today, 1) };
    case 'custom': {
      const f = customFrom ? new Date(customFrom + 'T00:00:00') : null;
      const t = customTo ? addDays(new Date(customTo + 'T00:00:00'), 1) : null;
      return f || t ? { from: f, to: t } : null;
    }
  }
  return null;
}
const periodParams = (r) => { const o = {}; if (r?.from) o.from = r.from.toISOString(); if (r?.to) o.to = r.to.toISOString(); return o; };

// شريط اختيار الفترة (جبس): يحفظ الاختيار في localStorage ويستدعي onChange(range)
const validPeriod = (k, def = 'all') => (PERIODS.some(([x]) => x === k) ? k : def);
function renderPeriodPicker(el, onChange, storeKey = 'period', def = 'all', list = PERIODS) {
  let saved = {};
  try { const v = JSON.parse(localStorage.getItem(storeKey) || '{}'); saved = typeof v === 'object' && v ? v : { key: v }; } catch { saved = { key: localStorage.getItem(storeKey) }; }
  const st = { key: list.some(([x]) => x === saved.key) ? saved.key : def, from: saved.from || '', to: saved.to || '' };
  const box = document.createElement('div'), dates = document.createElement('div');
  el.innerHTML = ''; el.append(box, dates);
  const save = () => { localStorage.setItem(storeKey, JSON.stringify(st)); onChange(periodRange(st.key, st.from, st.to), st); };
  const drawDates = () => {
    dates.className = st.key === 'custom' ? 'grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 mt-2 text-sm' : 'hidden';
    dates.innerHTML = `<label class="flex items-center gap-1 min-w-0">من <input type="date" data-f="from" value="${st.from}" class="min-w-0 w-full border border-slate-300 rounded-lg px-2 py-1.5"></label>
      <label class="flex items-center gap-1 min-w-0">إلى <input type="date" data-f="to" value="${st.to}" class="min-w-0 w-full border border-slate-300 rounded-lg px-2 py-1.5"></label>`;
    dates.querySelectorAll('input').forEach((i) => i.onchange = () => { st[i.dataset.f] = i.value; save(); });
  };
  renderChips(box, list, st.key, (k) => {
    st.key = k;
    if (k === 'custom' && !st.from) { st.from = ymd(addDays(new Date(), -29)); st.to = ymd(new Date()); }
    drawDates(); save();
  });
  drawDates();
  return { range: () => periodRange(st.key, st.from, st.to), state: st };
}
// شريط الفترة الكلاسيكي لصفحة الإحصائيات (كما كان قبل تحديثات الواجهة): يحفظ الاختيار في localStorage ويستدعي onChange(range)
function renderPeriodPickerClassic(el, onChange, storeKey = 'period') {
  let saved = {};
  try { const v = JSON.parse(localStorage.getItem(storeKey) || '{}'); if (v && typeof v === 'object') saved = v; } catch {}
  if (!FULL_PERIODS.some(([k]) => k === saved.key)) saved.key = 'all';
  const st = { key: saved.key || 'all', from: saved.from || '', to: saved.to || '' };
  const draw = () => {
    el.innerHTML = `
      <select data-sel class="sm:hidden w-full border border-slate-300 rounded-lg px-2 py-2 text-sm bg-white">
        ${FULL_PERIODS.map(([k, n]) => `<option value="${k}" ${st.key === k ? 'selected' : ''}>📅 ${n}</option>`).join('')}
      </select>
      <div class="hidden sm:flex flex-wrap gap-1.5 text-xs sm:text-sm">
        ${FULL_PERIODS.map(([k, n]) => `<button data-k="${k}" class="px-2.5 sm:px-3 py-1.5 rounded-full border whitespace-nowrap ${st.key === k ? 'bg-brand-600 text-white border-brand-600' : 'bg-white border-slate-300 hover:border-gold-400'}">${n}</button>`).join('')}
      </div>
      <div class="${st.key === 'custom' ? 'grid' : 'hidden'} grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 mt-2 text-sm">
        <label class="flex items-center gap-1 min-w-0">من <input type="date" data-f="from" value="${st.from}" class="min-w-0 w-full border border-slate-300 rounded-lg px-2 py-1.5"></label>
        <label class="flex items-center gap-1 min-w-0">إلى <input type="date" data-f="to" value="${st.to}" class="min-w-0 w-full border border-slate-300 rounded-lg px-2 py-1.5"></label>
      </div>`;
    const pick = (k) => {
      st.key = k;
      if (st.key === 'custom' && !st.from) { st.from = ymd(addDays(new Date(), -29)); st.to = ymd(new Date()); }
      save(); draw();
    };
    el.querySelector('select[data-sel]').onchange = (e) => pick(e.target.value);
    el.querySelectorAll('button[data-k]').forEach((b) => b.onclick = () => {
      st.key = b.dataset.k;
      if (st.key === 'custom' && !st.from) { st.from = ymd(addDays(new Date(), -29)); st.to = ymd(new Date()); }
      save(); draw();
    });
    el.querySelectorAll('input[data-f]').forEach((i) => i.onchange = () => { st[i.dataset.f] = i.value; save(); });
  };
  const save = () => { localStorage.setItem(storeKey, JSON.stringify(st)); onChange(periodRange(st.key, st.from, st.to), st); };
  draw();
  return { range: () => periodRange(st.key, st.from, st.to), state: st };
}

const SHORT_PERIODS = PERIODS;
function renderChips(el, items, current, onPick) {
  const draw = () => {
    el.innerHTML = `<div class="flex sm:flex-wrap gap-1.5 overflow-x-auto no-scrollbar -mx-1 px-1 pb-0.5">${items.map(([k, n]) => `<button data-k="${k}" class="px-3.5 py-1.5 rounded-full border text-sm sm:text-base whitespace-nowrap shrink-0 ${current === k ? 'bg-brand-600 text-white border-brand-600 font-bold' : 'bg-white border-slate-300 text-slate-600 hover:border-gold-400'}">${n}</button>`).join('')}</div>`;
    el.querySelectorAll('button').forEach((b) => b.onclick = () => { current = b.dataset.k; draw(); onPick(current); });
    el.querySelector('.bg-brand-600')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  draw();
}

// شريط أيقونات للاختيار (المجموعات والمنصات): items = [{v, label, icon(html)}]
function renderIconBar(el, items, current, onPick) {
  const draw = () => {
    el.innerHTML = `<div class="flex sm:flex-wrap gap-3 sm:gap-4 overflow-x-auto no-scrollbar -mx-1 px-1 pt-1.5 pb-1">${items.map((it) => `
      <button type="button" data-v="${esc(it.v)}" class="shrink-0 w-[76px] sm:w-[88px] flex flex-col items-center gap-1.5 group">
        <span class="w-14 h-14 sm:w-16 sm:h-16 rounded-full flex items-center justify-center overflow-hidden ring-[3px] transition ${current === it.v ? 'ring-brand-600 scale-105' : 'ring-transparent opacity-80 group-hover:opacity-100'}">${it.icon}</span>
        <span class="text-sm sm:text-[15px] leading-tight text-center line-clamp-2 ${current === it.v ? 'font-extrabold text-brand-700' : 'text-slate-600'}">${esc(it.label)}</span>
      </button>`).join('')}</div>`;
    el.querySelectorAll('button[data-v]').forEach((b) => b.onclick = () => { current = b.dataset.v; draw(); onPick(current); });
    el.querySelector('.ring-brand-600')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  };
  draw();
  return { set: (v) => { current = v; draw(); } };
}
const groupIcon = (g) => g.logo
  ? `<img src="${esc(g.logo)}" class="w-full h-full object-cover bg-brand-50" referrerpolicy="no-referrer" onerror="this.outerHTML='<span class=&quot;w-full h-full bg-brand-50 text-brand-700 text-xl font-extrabold flex items-center justify-center&quot;>${esc(g.name.trim()[0] || '?')}</span>'">`
  : `<span class="w-full h-full bg-brand-50 text-brand-700 text-xl font-extrabold flex items-center justify-center">${esc(g.name.trim()[0] || '?')}</span>`;

// بطاقة منشور مشتركة (المنشورات والإحصائيات)
const POSTS = {};
function postCard(p) {
  POSTS[p.id] = p;
  const stat = (i, v, t) => v === null || v === undefined ? '' : `<span title="${t}" class="flex items-center gap-1">${i} ${fmt(v)}</span>`;
  return `
  <article class="bg-white rounded-2xl border border-slate-200 overflow-hidden flex flex-col hover:shadow-md transition">
    <header class="flex items-center gap-2 p-3">
      ${p.avatar_url ? `<img src="${esc(p.avatar_url)}" class="w-9 h-9 rounded-full object-cover bg-slate-100" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'">` : ''}
      <div class="min-w-0 flex-1">
        <div class="font-bold text-sm truncate">${esc(p.account_name || p.handle)}</div>
        <div class="text-xs text-slate-500 truncate">${esc(p.group_name)} · ${timeAgo(p.published_at)}</div>
      </div>
      ${badge(p.platform)}
    </header>
    ${p.thumbnail_url || (embedUrl(p) && ['youtube','tiktok','instagram'].includes(p.platform)) ? `<button type="button" onclick="openPlayer(POSTS[${p.id}])" class="group relative block w-full bg-slate-900 aspect-video">
      ${p.thumbnail_url ? `<img src="${esc(p.thumbnail_url)}" class="w-full h-full object-cover" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'">` : ''}
      ${embedUrl(p) ? `<span class="absolute inset-0 flex items-center justify-center"><span class="w-14 h-14 rounded-full bg-brand-600/90 group-hover:bg-gold-500 text-white text-2xl flex items-center justify-center shadow-lg transition">▶</span></span>` : ''}
    </button>` : ''}
    <a href="${esc(p.url)}" target="_blank" rel="noopener" class="px-3 pt-2 text-sm leading-6 line-clamp-3 whitespace-pre-line flex-1">${esc(p.text) || '<span class="text-slate-400">بدون نص</span>'}</a>
    <footer class="flex flex-wrap gap-x-3 gap-y-1 px-3 py-2.5 mt-2 border-t border-slate-100 text-xs text-slate-600">
      ${stat('👁️', p.views, 'مشاهدات')}${stat('❤️', p.likes, 'إعجابات')}${p.platform !== 'telegram' ? `<button type="button" onclick="openComments(POSTS[${p.id}])" title="قراءة التعليقات" class="flex items-center gap-1 px-2 -my-0.5 py-0.5 rounded-full bg-brand-50 text-brand-700 hover:bg-brand-100 font-bold">💬 ${fmt(p.comments ?? 0)}</button>` : stat('💬', p.comments, 'تعليقات')}${stat('🔁', p.shares, 'مشاركات')}
      <span class="ms-auto font-bold text-brand-700" title="مجموع التفاعل">⚡ ${fmt(p.engagement)}</span>
    </footer>
  </article>`;
}

// تحويل القوائم المنسدلة إلى جبس على الهاتف: <select data-chips> (أو data-chips="always" لكل الشاشات)
const SELECT_VALUE = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
function chipify(sel) {
  if (sel._chips) return;
  const always = sel.dataset.chips === 'always';
  const row = document.createElement('div');
  row.className = `${always ? 'flex' : 'flex sm:hidden'} gap-1.5 overflow-x-auto no-scrollbar w-full basis-full col-span-full -mx-1 px-1 pb-0.5 text-sm`;
  sel.classList.add(...(always ? ['hidden'] : ['max-sm:hidden']));
  sel.after(row);
  sel._chips = row;
  const draw = () => {
    row.innerHTML = [...sel.options].map((o) => `<button type="button" data-v="${esc(o.value)}" class="px-3 py-1.5 rounded-full border whitespace-nowrap shrink-0 ${o.value === SELECT_VALUE.get.call(sel) ? 'bg-brand-600 text-white border-brand-600 font-bold' : 'bg-white border-slate-300 text-slate-600'}">${esc(o.textContent.trim())}</button>`).join('');
    row.querySelector('.bg-brand-600')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  };
  row.onclick = (e) => {
    const b = e.target.closest('button[data-v]'); if (!b) return;
    SELECT_VALUE.set.call(sel, b.dataset.v); draw(); sel.dispatchEvent(new Event('change'));
  };
  Object.defineProperty(sel, 'value', { get: () => SELECT_VALUE.get.call(sel), set: (v) => { SELECT_VALUE.set.call(sel, v); draw(); } });
  sel.addEventListener('change', draw);
  new MutationObserver(draw).observe(sel, { childList: true, subtree: true });
  draw();
}
document.addEventListener('DOMContentLoaded', () => {
  document.head.insertAdjacentHTML('beforeend', '<style>.no-scrollbar{scrollbar-width:none}.no-scrollbar::-webkit-scrollbar{display:none}</style>');
  document.querySelectorAll('select[data-chips]').forEach(chipify);
});

// ===== الإحاطة: نفس العرض لصفحة الإحاطة ومعاينة صفحة الإدخال =====
const AR_DATE = (d) => new Date(d + 'T00:00:00').toLocaleDateString('ar-IQ', { day: 'numeric', month: 'long', year: 'numeric' });
const briefingPeriod = (b) => (b.date_from === b.date_to ? AR_DATE(b.date_from) : `${AR_DATE(b.date_from)} — ${AR_DATE(b.date_to)}`);
function briefingCardHTML(c, i) {
  const pts = (arr, dot) => arr.length ? `<ul class="space-y-1">${arr.map((x) => `<li class="flex gap-2 leading-7"><span class="mt-2.5 w-1.5 h-1.5 rounded-full ${dot} shrink-0"></span><span class="min-w-0 break-words">${esc(x)}</span></li>`).join('')}</ul>` : '<span class="text-slate-400">—</span>';
  const row = (arr, box, dot) => arr.length ? `<div class="rounded-xl border-s-4 px-3 sm:px-4 py-2 text-[17px] ${box}">${pts(arr, dot)}</div>` : '';
  const pubs = c.publishers || [];
  return `
  <article class="bg-white rounded-2xl border-2 border-brand-100 shadow-sm p-4 sm:p-5 space-y-4">
    <div class="flex flex-col sm:flex-row sm:items-start gap-3 sm:gap-5">
      <div class="flex-1 min-w-0 space-y-3">
        <h2 class="flex items-start gap-2 font-extrabold text-xl sm:text-2xl text-brand-800 leading-snug min-w-0">
          <span class="mt-0.5 w-7 h-7 rounded-full bg-gold-500 text-white text-sm flex items-center justify-center shrink-0">${i + 1}</span>
          <span class="min-w-0 break-words">${esc(c.title) || 'بدون عنوان'}</span>
        </h2>
        ${row(c.supporters || [], 'bg-emerald-50 border-emerald-600 text-emerald-950', 'bg-emerald-600')}
        ${row(c.opponents || [], 'bg-rose-50 border-rose-600 text-rose-950', 'bg-rose-600')}
      </div>
      ${pubs.length ? `<aside class="sm:w-[30%] sm:min-w-[180px] shrink-0 rounded-xl bg-slate-50 border border-slate-200 px-3 py-2">
        <div class="text-sm font-bold text-slate-500 mb-1">📣 أبرز الناشرين</div>
        <ol class="space-y-1">${pubs.map((x, n) => `<li class="flex gap-2 text-base font-bold text-slate-800 leading-7"><span class="text-gold-600 shrink-0">${n + 1}.</span><span class="min-w-0 break-words">${esc(x)}</span></li>`).join('')}</ol>
      </aside>` : ''}
    </div>
    <div class="border-t border-dashed border-gold-300 pt-3">
      <div class="flex flex-col sm:flex-row gap-1.5 sm:gap-3">
        <span class="self-start shrink-0 sm:w-28 h-fit inline-flex items-center justify-center px-3 py-1 rounded-full text-sm font-extrabold bg-gold-500 text-white">✦ رأي المركز</span>
        <p class="flex-1 min-w-0 leading-8 text-[17px] whitespace-pre-line break-words text-slate-800">${esc(c.opinion) || '<span class="text-slate-400">—</span>'}</p>
      </div>
    </div>
  </article>`;
}

// ===== التعليقات =====
async function openComments(p, refresh = false) {
  let m = document.getElementById('cmModal');
  if (!m) {
    document.body.insertAdjacentHTML('beforeend', `
    <div id="cmModal" class="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center sm:p-6">
      <div class="bg-white w-full sm:max-w-xl rounded-t-2xl sm:rounded-2xl flex flex-col max-h-[85vh] shadow-2xl">
        <div class="flex items-center gap-2 px-4 py-3 border-b-2 border-gold-400">
          <span id="cmBadge"></span>
          <div class="min-w-0 flex-1"><div class="font-bold">💬 التعليقات</div><div id="cmTitle" class="text-xs text-slate-500 truncate"></div></div>
          <button id="cmRefresh" class="text-xs px-2 py-1 rounded-lg border border-slate-300" title="جلب التعليقات من جديد">🔄</button>
          <button id="cmClose" class="w-8 h-8 rounded-full hover:bg-slate-100 text-xl leading-none" aria-label="إغلاق">×</button>
        </div>
        <div id="cmBody" class="overflow-y-auto p-3 space-y-2"></div>
      </div>
    </div>`);
    m = document.getElementById('cmModal');
    const close = () => { m.classList.add('hidden'); document.body.style.overflow = ''; };
    m.addEventListener('click', (e) => { if (e.target === m) close(); });
    document.getElementById('cmClose').onclick = close;
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  }
  document.getElementById('cmBadge').innerHTML = badge(p.platform);
  document.getElementById('cmTitle').textContent = (p.text || '').split('\n')[0] || p.account_name || '';
  document.getElementById('cmRefresh').onclick = () => openComments(p, true);
  const body = document.getElementById('cmBody');
  body.innerHTML = '<div class="text-center text-slate-500 py-10">⏳ جارٍ جلب التعليقات…</div>';
  m.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  try {
    const r = await api(`./api/posts/${p.id}/comments${refresh ? '?refresh=1' : ''}`);
    if (!r.comments.length) {
      body.innerHTML = `<div class="text-center py-10 text-sm ${r.error ? 'text-amber-700' : 'text-slate-500'}">${r.error ? '⚠️ تعذر جلب التعليقات: ' + esc(r.error) : 'لا توجد تعليقات'}</div>
        <div class="text-center"><a href="${esc(p.url)}" target="_blank" rel="noopener" class="text-sm text-brand-700 underline">فتح المنشور في المنصة الأصلية ↗</a></div>`;
      return;
    }
    body.innerHTML = `<div class="text-xs text-slate-500 px-1">${r.total > r.comments.length ? 'أهم ' + r.comments.length + ' من ' + fmt(r.total) : r.comments.length} تعليق · آخر تحديث ${timeAgo(r.fetched_at)}</div>` +
      r.comments.map((c) => `
      <div class="flex gap-2.5 p-2 rounded-xl hover:bg-slate-50">
        ${c.avatar ? `<img src="${esc(c.avatar)}" class="w-8 h-8 rounded-full object-cover bg-slate-100 shrink-0" referrerpolicy="no-referrer" loading="lazy" onerror="this.style.visibility='hidden'">`
          : `<span class="w-8 h-8 rounded-full bg-gold-100 text-gold-700 flex items-center justify-center text-sm font-bold shrink-0">${esc((c.author || '?').trim()[0] || '?')}</span>`}
        <div class="min-w-0 flex-1">
          <div class="flex items-baseline gap-2"><span class="font-bold text-sm truncate">${esc(c.author)}</span><span class="text-[11px] text-slate-400 whitespace-nowrap">${timeAgo(c.published_at)}</span></div>
          <div class="text-sm leading-6 whitespace-pre-line break-words">${esc(c.text)}</div>
          <div class="text-[11px] text-slate-500 mt-0.5">${c.likes ? '❤️ ' + fmt(c.likes) : ''}${c.replies ? ' · ↩️ ' + fmt(c.replies) + ' رد' : ''}</div>
        </div>
      </div>`).join('');
  } catch (e) {
    body.innerHTML = `<div class="text-center text-rose-600 py-10 text-sm">⚠️ ${esc(e.message)}</div>`;
  }
}
