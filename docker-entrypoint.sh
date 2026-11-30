#!/bin/sh
set -e
# أول تشغيل فقط: إذا كان مجلد البيانات فارغاً انسخ البيانات المرفوعة مع المشروع
if [ -z "$(ls -A /app/data 2>/dev/null)" ]; then
  echo "[init] /app/data فارغ، يتم نسخ البيانات الأولية..."
  cp -a /app/data-seed/. /app/data/
fi
exec "$@"