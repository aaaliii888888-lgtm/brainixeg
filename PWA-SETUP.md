# دليل تحويل شطرنج المستر (Master Chess) إلى PWA وتطبيق TWA لمتجر Google Play

## 1. الملفات الجاهزة للرفع في مستودع GitHub (`brainixeg`)
ارفع محتويات مجلد `brainixeg-pwa` كما هي إلى الجذر الرئيسي (Root) لمستودع `brainixeg`:
- `index.html` (أحدث نسخة مع دعم 11 لغة وإصلاحات التطبيق وبلوجر وتسجيل PWA)
- `manifest.json` (مهيأ لمسار `/brainixeg/`)
- `sw.js` (Service Worker لا يعترض طلبات Supabase أو Google/Facebook OAuth)
- `.nojekyll` (لضمان عدم تجاهل GitHub Pages لمجلد `.well-known` عند إضافة `assetlinks.json`)
- `icons/icon-192.png`
- `icons/icon-512.png`
- `icons/icon-maskable-512.png`

---

## 2. التحقق من Supabase URL Configuration
في لوحة تحكم Supabase تحت **Authentication → URL Configuration**:
- **Site URL:** `https://aaaliii888888-lgtm.github.io/brainixeg/`
- **Redirect URLs:** أضف:
  - `https://aaaliii888888-lgtm.github.io/brainixeg/`
  - `https://aaaliii888888-lgtm.github.io/brainixeg/**`

---

## 3. تحويل الموقع إلى تطبيق أندرويد (TWA) عبر PWABuilder
1. بعد رفع الملفات على GitHub وانتظار دقيقة لتحديث GitHub Pages، افتح موقع **[PWABuilder.com](https://www.pwabuilder.com/)**.
2. أدخل رابط لعبتك: `https://aaaliii888888-lgtm.github.io/brainixeg/` واضغط **Start**.
3. اضغط **Package for Stores** → اختر **Android (Google Play)**.
4. أنشئ الحزمة (`.aab` لمتجر Google Play و`.apk` للتجربة) واحتفظ بملف التوقيع (`signing.keystore`) وبملف **`assetlinks.json`** الذي يولّده PWABuilder.
5. أنشئ مجلداً باسم `.well-known` داخل مستودع `brainixeg` وارفع بداخله ملف `assetlinks.json` (ليصبح متاحاً على الرابط `https://aaaliii888888-lgtm.github.io/brainixeg/.well-known/assetlinks.json`).
   - **ملاحظة:** وجود ملف `assetlinks.json` في هذا المسار هو الذي يُخفي شريط المتصفح العلوي داخل تطبيق الـ TWA ويجعله يعمل بملء الشاشة مع عمل **Google / Facebook OAuth** والكاميرا 100%.
