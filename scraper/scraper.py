"""
خدمة السحب المجانية (بطيئة) — تعمل بجانب الخدمة الرئيسية وتكتب في نفس قاعدة البيانات.

- انستغرام: الواجهة العامة لصفحة الحساب (web_profile_info) ثم instaloader كاحتياط. بدون توكن.
- فيسبوك: متصفح خفي (Playwright/Chromium) يفتح الصفحة العامة ويقرأ بيانات المنشورات التي يحمّلها فيسبوك.
          يعمل أفضل مع كوكيز حساب فيسبوك ثانوي (FB_COOKIES_FILE)، لأن فيسبوك يخفي أغلب المنشورات عن الزائر غير المسجل.
- تيك توك: yt-dlp (بدون توكن). yt-dlp ليس ليوتيوب فقط، يدعم تيك توك وغيره.

تعمل ببطء متعمد (انتظار عشوائي بين الحسابات) لتقليل احتمال الحظر.
"""
import os
import random
import sqlite3
import sys
import time
import traceback
import json
import re
import urllib.request
from datetime import datetime, timezone

DB_PATH = os.environ.get("SCRAPER_DB") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "monitor.db")
INTERVAL_HOURS = float(os.environ.get("SCRAPER_INTERVAL_HOURS", "6"))      # كل كم ساعة تبدأ دورة جديدة
MIN_DELAY = float(os.environ.get("SCRAPER_MIN_DELAY", "45"))               # أقل انتظار بين حسابين (ثانية)
MAX_DELAY = float(os.environ.get("SCRAPER_MAX_DELAY", "120"))              # أكثر انتظار بين حسابين (ثانية)
LIMIT = int(os.environ.get("SCRAPER_POSTS_LIMIT", "12"))                   # عدد المنشورات لكل حساب
PLATFORMS = [p.strip() for p in os.environ.get("SCRAPER_PLATFORMS", "facebook,instagram,tiktok").split(",") if p.strip()]
IG_USER = os.environ.get("IG_USERNAME", "").strip()
IG_PASS = os.environ.get("IG_PASSWORD", "").strip()
FB_COOKIES_FILE = os.environ.get("FB_COOKIES_FILE", "").strip()
FB_SCROLLS = int(os.environ.get("FB_SCROLLS", "6"))
SESSION_DIR = os.environ.get("SCRAPER_SESSION_DIR", os.path.join(os.path.dirname(os.path.abspath(__file__)), "session"))


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def to_iso(ts):
    if ts is None:
        return None
    if isinstance(ts, datetime):
        dt = ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)
    else:
        dt = datetime.fromtimestamp(int(ts), tz=timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.000Z")


def log(*a):
    print(datetime.now().strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)


# ---------------------------------------------------------------- DB
def connect():
    con = sqlite3.connect(DB_PATH, timeout=30)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA busy_timeout=30000")
    cols = [r["name"] for r in con.execute("PRAGMA table_info(accounts)")]
    for col in ("scraper_error", "scraper_at", "last_success_at"):
        if col not in cols:
            con.execute(f"ALTER TABLE accounts ADD COLUMN {col} TEXT")
    con.commit()
    return con


UPSERT = """INSERT INTO posts(account_id,platform,external_id,url,text,media_type,thumbnail_url,published_at,views,likes,comments,shares,fetched_at)
VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
ON CONFLICT(platform, external_id) DO UPDATE SET
  url=excluded.url, text=excluded.text, media_type=excluded.media_type,
  thumbnail_url=COALESCE(excluded.thumbnail_url, posts.thumbnail_url),
  published_at=COALESCE(excluded.published_at, posts.published_at),
  views=COALESCE(excluded.views, posts.views), likes=COALESCE(excluded.likes, posts.likes),
  comments=COALESCE(excluded.comments, posts.comments), shares=COALESCE(excluded.shares, posts.shares),
  fetched_at=excluded.fetched_at"""


def save(con, acc, profile, posts, source):
    ts = now_iso()
    before = con.execute("SELECT COUNT(*) FROM posts WHERE account_id=?", (acc["id"],)).fetchone()[0]
    with con:
        for p in posts:
            con.execute(UPSERT, (acc["id"], acc["platform"], str(p["external_id"]), p.get("url"), p.get("text") or "",
                                 p.get("media_type"), p.get("thumbnail_url"), p.get("published_at"), p.get("views"),
                                 p.get("likes"), p.get("comments"), p.get("shares"), ts))
        con.execute("""UPDATE accounts SET name=COALESCE(?,name), avatar_url=COALESCE(?,avatar_url), followers=COALESCE(?,followers),
            posts_count=COALESCE(?,posts_count), source=?, last_fetched_at=?, last_success_at=?, scraper_at=?, scraper_error=NULL,
            last_error=NULL, last_error_detail=NULL WHERE id=?""",
                    (profile.get("name"), profile.get("avatar_url"), profile.get("followers"), profile.get("posts_count"),
                     source, ts, ts, ts, acc["id"]))
        if profile.get("followers") is not None:
            con.execute("INSERT OR REPLACE INTO follower_snapshots(account_id,day,followers) VALUES(?,?,?)",
                        (acc["id"], ts[:10], profile["followers"]))
    after = con.execute("SELECT COUNT(*) FROM posts WHERE account_id=?", (acc["id"],)).fetchone()[0]
    return after - before


def save_error(con, acc, msg):
    with con:
        con.execute("UPDATE accounts SET scraper_error=?, scraper_at=? WHERE id=?", (msg[:500], now_iso(), acc["id"]))


# ---------------------------------------------------------------- TikTok (yt-dlp)
def fetch_tiktok(acc):
    import yt_dlp
    opts = {
        "quiet": True, "no_warnings": True, "skip_download": True, "ignoreerrors": True,
        "playlistend": LIMIT, "sleep_interval_requests": 2, "socket_timeout": 30,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(f"https://www.tiktok.com/@{acc['handle']}", download=False)
    if not info:
        raise RuntimeError("yt-dlp لم يُرجع بيانات (قد يكون الحساب محظوراً أو تيك توك منع الطلب)")
    posts, profile = [], {"name": info.get("uploader") or info.get("title"), "followers": None}
    for e in (info.get("entries") or [])[:LIMIT]:
        if not e:
            continue
        profile["name"] = profile["name"] or e.get("uploader") or e.get("channel")
        profile["followers"] = profile["followers"] or e.get("channel_follower_count")
        thumbs = e.get("thumbnails") or []
        posts.append({
            "external_id": e.get("id"),
            "url": e.get("webpage_url") or f"https://www.tiktok.com/@{acc['handle']}/video/{e.get('id')}",
            "text": e.get("description") or e.get("title") or "",
            "media_type": "video",
            "thumbnail_url": e.get("thumbnail") or (thumbs[-1]["url"] if thumbs else None),
            "published_at": to_iso(e.get("timestamp")),
            "views": e.get("view_count"), "likes": e.get("like_count"),
            "comments": e.get("comment_count"), "shares": e.get("repost_count"),
        })
    if not posts:
        raise RuntimeError("لم يتم العثور على فيديوهات (قد يكون تيك توك منع الطلب مؤقتاً)")
    return profile, posts, "scraper:yt-dlp"


# ---------------------------------------------------------------- Instagram (instaloader)
_ig = None


def ig_loader():
    global _ig
    if _ig:
        return _ig
    import instaloader
    L = instaloader.Instaloader(download_pictures=False, download_videos=False, download_video_thumbnails=False,
                                download_geotags=False, download_comments=False, save_metadata=False,
                                compress_json=False, quiet=True, max_connection_attempts=1, request_timeout=30)
    if IG_USER:
        os.makedirs(SESSION_DIR, exist_ok=True)
        sess = os.path.join(SESSION_DIR, f"session-{IG_USER}")
        try:
            L.load_session_from_file(IG_USER, sess)
            log("انستغرام: تم تحميل جلسة محفوظة")
        except Exception:
            if IG_PASS:
                L.login(IG_USER, IG_PASS)
                L.save_session_to_file(sess)
                log("انستغرام: تم تسجيل الدخول وحفظ الجلسة")
    _ig = L
    return L


UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"


def ig_web_profile(acc):
    """الواجهة العامة التي يستخدمها موقع انستغرام نفسه: تعطي المتابعين وآخر 12 منشوراً مع التفاعل"""
    req = urllib.request.Request(
        f"https://www.instagram.com/api/v1/users/web_profile_info/?username={acc['handle']}",
        headers={"User-Agent": UA, "x-ig-app-id": "936619743392459", "Accept": "application/json",
                 "Referer": f"https://www.instagram.com/{acc['handle']}/"})
    with urllib.request.urlopen(req, timeout=30) as r:
        data = json.loads(r.read().decode("utf-8"))
    u = (data.get("data") or {}).get("user")
    if not u:
        raise RuntimeError("not found")
    media = u.get("edge_owner_to_timeline_media") or {}
    profile = {"name": u.get("full_name") or u.get("username"), "avatar_url": u.get("profile_pic_url_hd") or u.get("profile_pic_url"),
               "followers": (u.get("edge_followed_by") or {}).get("count"), "posts_count": media.get("count")}
    posts = []
    for edge in (media.get("edges") or [])[:LIMIT]:
        n = edge.get("node") or {}
        cap = ((n.get("edge_media_to_caption") or {}).get("edges") or [{}])
        is_video = n.get("is_video")
        posts.append({
            "external_id": n.get("id"),
            "url": f"https://www.instagram.com/{'reel' if n.get('product_type') == 'clips' else 'p'}/{n.get('shortcode')}/",
            "text": (cap[0].get("node") or {}).get("text", "") if cap else "",
            "media_type": "reel" if n.get("product_type") == "clips" else ("video" if is_video else "image"),
            "thumbnail_url": n.get("thumbnail_src") or n.get("display_url"),
            "published_at": to_iso(n.get("taken_at_timestamp")),
            "views": n.get("video_view_count") if is_video else None,
            "likes": (n.get("edge_liked_by") or n.get("edge_media_preview_like") or {}).get("count"),
            "comments": (n.get("edge_media_to_comment") or {}).get("count"),
            "shares": None,
        })
    return profile, posts, "scraper:instagram-web"


def ig_instaloader(acc):
    import instaloader
    L = ig_loader()
    prof = instaloader.Profile.from_username(L.context, acc["handle"])
    profile = {"name": prof.full_name or prof.username, "avatar_url": prof.profile_pic_url,
               "followers": prof.followers, "posts_count": prof.mediacount}
    posts = []
    for i, p in enumerate(prof.get_posts()):
        if i >= LIMIT:
            break
        posts.append({
            "external_id": p.mediaid,
            "url": f"https://www.instagram.com/{'reel' if p.is_video else 'p'}/{p.shortcode}/",
            "text": p.caption or "",
            "media_type": "reel" if p.is_video else ("carousel" if p.typename == "GraphSidecar" else "image"),
            "thumbnail_url": p.url,
            "published_at": to_iso(p.date_utc),
            "views": p.video_view_count if p.is_video else None,
            "likes": p.likes, "comments": p.comments, "shares": None,
        })
        time.sleep(random.uniform(1.5, 4))
    return profile, posts, "scraper:instaloader"


def fetch_instagram(acc):
    try:
        return ig_web_profile(acc)
    except Exception as e:
        log(f"   انستغرام web_profile فشل ({str(e)[:80]})، تجربة instaloader...")
        time.sleep(random.uniform(5, 15))
        return ig_instaloader(acc)


# ---------------------------------------------------------------- Facebook (Playwright)
def _walk(o):
    if isinstance(o, dict):
        yield o
        for v in o.values():
            yield from _walk(v)
    elif isinstance(o, list):
        for v in o:
            yield from _walk(v)


def _find(o, pred):
    for d in _walk(o):
        try:
            r = pred(d)
        except Exception:
            r = None
        if r is not None:
            return r
    return None


def _count(v):
    if isinstance(v, dict):
        v = v.get("count", v.get("total_count"))
    if isinstance(v, (int, float)):
        return int(v)
    if isinstance(v, str):
        m = re.match(r"^\s*([\d.,]+)\s*([KkMm]|ألف|مليون)?", v)
        if m:
            n = float(m.group(1).replace(",", ""))
            mult = {"k": 1e3, "m": 1e6, "ألف": 1e3, "مليون": 1e6}.get((m.group(2) or "").lower(), 1)
            return int(n * mult)
    return None


def fb_extract_posts(blobs):
    """يبحث في بيانات JSON التي يحمّلها فيسبوك عن كائنات المنشورات (post_id) ويجمع النص والتاريخ والتفاعل"""
    out = {}
    for blob in blobs:
        for d in _walk(blob):
            pid = d.get("post_id")
            if not (isinstance(pid, str) and pid.isdigit()):
                continue
            p = out.setdefault(pid, {"external_id": pid, "media_type": "post"})
            p["published_at"] = p.get("published_at") or to_iso(_find(d, lambda x: x.get("creation_time") if isinstance(x.get("creation_time"), int) else None))
            txt = _find(d, lambda x: x["message"]["text"] if isinstance(x.get("message"), dict) and isinstance(x["message"].get("text"), str) else None)
            if txt and len(txt) > len(p.get("text") or ""):
                p["text"] = txt
            url = _find(d, lambda x: x.get("url") if isinstance(x.get("url"), str) and re.search(r"facebook\.com/.+/(posts|videos|reel|photos)/|story_fbid|permalink", x["url"]) else None)
            p["url"] = p.get("url") or url or f"https://www.facebook.com/{pid}"
            for key, names in (("likes", ("reaction_count", "reactors")), ("comments", ("total_comment_count",)),
                               ("shares", ("share_count",)), ("views", ("video_view_count", "play_count", "view_count"))):
                v = _find(d, lambda x: next((_count(x[n]) for n in names if n in x and _count(x[n]) is not None), None))
                if v is not None and (p.get(key) or 0) < v:
                    p[key] = v
            if p.get("comments") is None:
                c = _find(d, lambda x: _count(x["comments"]) if isinstance(x.get("comments"), dict) and "total_count" in x["comments"] else None)
                if c is not None:
                    p["comments"] = c
            thumb = _find(d, lambda x: x["uri"] if isinstance(x.get("uri"), str) and "scontent" in x["uri"] and x.get("height", 0) >= 200 else None)
            p["thumbnail_url"] = p.get("thumbnail_url") or thumb
            if _find(d, lambda x: True if x.get("__typename") == "Video" else None):
                p["media_type"] = "video"
    posts = [p for p in out.values() if p.get("published_at") or p.get("text")]
    posts.sort(key=lambda p: p.get("published_at") or "", reverse=True)
    return posts[:LIMIT]


def _load_cookies():
    if not FB_COOKIES_FILE or not os.path.exists(FB_COOKIES_FILE):
        return []
    raw = json.load(open(FB_COOKIES_FILE, encoding="utf-8"))
    raw = raw.get("cookies", raw) if isinstance(raw, dict) else raw
    out = []
    for c in raw:
        same = str(c.get("sameSite", "Lax")).capitalize()
        out.append({"name": c["name"], "value": c["value"], "domain": c.get("domain", ".facebook.com"), "path": c.get("path", "/"),
                    "secure": bool(c.get("secure", True)), "httpOnly": bool(c.get("httpOnly", False)),
                    "sameSite": same if same in ("Lax", "Strict", "None") else "Lax"})
    return out


def fetch_facebook(acc):
    from playwright.sync_api import sync_playwright
    blobs, html = [], ""

    def on_response(r):
        if "/api/graphql" in r.url:
            try:
                for line in r.text().splitlines():
                    line = line.strip()
                    if line.startswith("{"):
                        blobs.append(json.loads(line))
            except Exception:
                pass

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-dev-shm-usage"])
        ctx = browser.new_context(user_agent=UA, locale="ar-IQ", viewport={"width": 1280, "height": 900})
        cookies = _load_cookies()
        if cookies:
            ctx.add_cookies(cookies)
        page = ctx.new_page()
        page.on("response", on_response)
        page.goto(acc["url"], wait_until="domcontentloaded", timeout=60000)
        page.wait_for_timeout(random.randint(4000, 7000))
        for _ in range(FB_SCROLLS):
            for sel in ('[aria-label="Close"]', '[aria-label="إغلاق"]'):
                try:
                    if page.locator(sel).first.is_visible(timeout=500):
                        page.locator(sel).first.click(timeout=1000)
                except Exception:
                    pass
            page.mouse.wheel(0, random.randint(1500, 2600))
            page.wait_for_timeout(random.randint(2500, 5000))
        html = page.content()
        title = page.title()
        browser.close()

    # البيانات المضمنة داخل الصفحة نفسها (أول دفعة منشورات)
    for m in re.finditer(r'<script type="application/json"[^>]*>(.*?)</script>', html, re.S):
        try:
            blobs.append(json.loads(m.group(1)))
        except Exception:
            pass
    posts = fb_extract_posts(blobs)
    followers = None
    for pat in (r'"follower_count":(\d+)', r'([\d.,]+\s*[KkMm]?)\s*(?:followers|متابع)', r'"text":"([\d.,]+\s*[KkMm]?) (?:followers|متابع)'):
        m = re.search(pat, html)
        if m:
            followers = _count(m.group(1))
            if followers:
                break
    name = re.sub(r"\s*[|\-]\s*Facebook\s*$", "", title or "").strip() or None
    if not posts:
        if re.search(r"login_form|/login/", html[:200000]) and not cookies:
            raise RuntimeError("فيسبوك يطلب تسجيل دخول: أضف كوكيز حساب ثانوي (FB_COOKIES_FILE)")
        raise RuntimeError("لم يتم العثور على منشورات في الصفحة (فيسبوك أخفاها عن الزائر، جرّب إضافة كوكيز حساب ثانوي)")
    return {"name": name, "followers": followers}, posts, "scraper:facebook-browser"


FETCHERS = {"facebook": fetch_facebook, "instagram": fetch_instagram, "tiktok": fetch_tiktok}


def short_error(e):
    s = str(e)
    low = s.lower()
    if "401" in s or "please wait a few minutes" in low or "429" in s or "rate" in low:
        return "انستغرام/تيك توك أوقف الطلبات مؤقتاً (حد الطلبات)، سيُعاد المحاولة في الدورة القادمة"
    if "executable doesn't exist" in low or "playwright install" in low:
        return "متصفح Playwright غير مثبت (شغّل: playwright install chromium)"
    if "تسجيل دخول" in s or "لم يتم العثور" in s or "yt-dlp" in s:
        return s[:200]
    if "login" in low or "checkpoint" in low:
        return "يتطلب تسجيل دخول (أضف IG_USERNAME و IG_PASSWORD لحساب ثانوي)"
    if "does not exist" in low or "not found" in low or "404" in s:
        return "الحساب غير موجود، تأكد من الرابط"
    return s[:200]


def run_cycle():
    con = connect()
    qs = ",".join("?" * len(PLATFORMS))
    accounts = con.execute(f"SELECT * FROM accounts WHERE active=1 AND handle IS NOT NULL AND platform IN ({qs}) ORDER BY RANDOM()", PLATFORMS).fetchall()
    log(f"بدء دورة: {len(accounts)} حساب ({', '.join(PLATFORMS)})")
    ok = fail = 0
    ig_blocked = False
    for i, acc in enumerate(accounts):
        if acc["platform"] == "instagram" and ig_blocked:
            continue
        try:
            profile, posts, source = FETCHERS[acc["platform"]](acc)
            new = save(con, acc, profile, posts, source)
            ok += 1
            log(f"[OK ] {acc['platform']:9} {acc['handle']} +{new} ({len(posts)} منشور)")
        except Exception as e:
            fail += 1
            msg = short_error(e)
            save_error(con, acc, msg)
            log(f"[ERR] {acc['platform']:9} {acc['handle']} {msg}")
            if acc["platform"] == "instagram" and ("حد الطلبات" in msg or "تسجيل دخول" in msg):
                ig_blocked = True  # لا نكرر الطلبات على انستغرام في نفس الدورة حتى لا يطول الحظر
                log("انستغرام أوقف الطلبات، سيتم تخطي باقي حسابات انستغرام في هذه الدورة")
        if i < len(accounts) - 1:
            time.sleep(random.uniform(MIN_DELAY, MAX_DELAY))
    con.close()
    log(f"انتهت الدورة: نجح {ok} · فشل {fail}")


def main():
    log(f"خدمة السحب المجانية تعمل · قاعدة البيانات: {DB_PATH} · كل {INTERVAL_HOURS} ساعة")
    while not os.path.exists(DB_PATH):
        log("بانتظار إنشاء قاعدة البيانات من الخدمة الرئيسية...")
        time.sleep(15)
    once = "--once" in sys.argv
    while True:
        try:
            run_cycle()
        except Exception:
            traceback.print_exc()
        if once:
            break
        time.sleep(INTERVAL_HOURS * 3600)


if __name__ == "__main__":
    main()
