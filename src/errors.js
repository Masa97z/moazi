// تحويل رسائل الأخطاء الخام (إنجليزية وطويلة) إلى رسالة عربية قصيرة ومفهومة
const RULES = [
  [/monthly usage|Free plan|usage cycle|platform-feature-disabled|not enough usage/i, 'رصيد Apify لهذا الشهر انتهى'],
  [/apify.*(401|token|authentication)|User was not found or authentication token is not valid/i, 'توكن Apify غير صالح'],
  [/APIFY_TOKEN/i, 'توكن Apify غير مضاف'],
  [/Apify مؤجل|cooldown/i, null],
  [/Error validating access token|Session has expired|access token.*(expired|invalid)|code.?190/i, 'توكن Meta منتهي الصلاحية أو غير صالح'],
  [/business_discovery|غير مربوط بحساب انستغرام/i, 'انستغرام: التوكن غير مربوط بحساب انستغرام بزنس'],
  [/does not exist, cannot be loaded|Unsupported get request|\(#100\)|\(#803\)/i, 'Meta: لا يمكن قراءة هذه الصفحة (ليست ضمن الصفحات التي تديرها بهذا التوكن)'],
  [/\(#10\)|does not have permission|\(#200\)|permission/i, 'Meta: التطبيق لا يملك صلاحية قراءة هذا الحساب'],
  [/رابط مشاركة|share/i, 'فيسبوك: رابط مشاركة، يحتاج رابط الصفحة الأصلي'],
  [/quotaExceeded|dailyLimitExceeded|quota/i, 'يوتيوب: انتهت الحصة اليومية للمفتاح'],
  [/لم يتم العثور على القناة|not found|404/i, 'الحساب غير موجود، تأكد من الرابط'],
  [/rate limit|\(#4\)|\(#17\)|\(#32\)|429|too many/i, 'تم تجاوز حد الطلبات، سيُعاد المحاولة لاحقاً'],
  [/fetch failed|ENOTFOUND|ECONNRESET|ETIMEDOUT|timeout|aborted/i, 'تعذر الاتصال بالخادم'],
  [/META_ACCESS_TOKEN/i, 'توكن Meta غير مضاف'],
  [/YOUTUBE_API_KEY/i, 'مفتاح يوتيوب غير مضاف'],
];

export function friendly(msg) {
  const s = String(msg || '');
  for (const [re, text] of RULES) if (re.test(s)) return text;
  return s.length > 120 ? s.slice(0, 120) + '…' : s;
}

export const isApifyQuota = (msg) => RULES[0][0].test(String(msg || ''));
