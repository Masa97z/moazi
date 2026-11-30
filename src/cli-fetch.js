// تشغيل الجلب يدوياً من الطرفية: npm run fetch  [platform]
try { process.loadEnvFile(new URL("../.env", import.meta.url).pathname); } catch { console.warn("لم يتم العثور على ملف .env"); }
const { seed } = await import('./db.js');
const { syncAll } = await import('./sync.js');
seed();
console.log(await syncAll({ platform: process.argv[2] }));
