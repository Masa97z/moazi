FROM python:3.12-slim
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY requirements.txt ./
# libatomic1 مطلوبة لتشغيل Playwright على python:slim (وإلا: libatomic.so.1 not found)
# yt-dlp + instaloader + Playwright مع متصفح Chromium (لفيسبوك)
RUN apt-get update && apt-get install -y --no-install-recommends libatomic1 \
 && pip install --no-cache-dir -r requirements.txt \
 && playwright install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/*
COPY scraper.py ./
RUN useradd -m scraper && mkdir -p /data && chown -R scraper /app /ms-playwright
USER scraper
CMD ["python", "scraper.py"]
