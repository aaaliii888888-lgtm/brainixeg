# خادم البث الوسيط للعبة شطرنج المستر (YouTube RTMPS Relay)

هذا الخادم الصغير يستقبل بث اللعبة (`WebM` فيديو + صوت مدمج) من متصفح أو تطبيق **Master Chess** عبر `WebSocket` ويحوله فوراً عبر `FFmpeg` إلى بث **YouTube Live RTMPS**.

---

## 1. النشر المجاني خلال دقيقتين (Render.com أو Railway)

### الطريقة الأسهل عبر Render.com:
1. ارفع مجلد `yt-relay-server` إلى مستودع GitHub (أو داخل نفس مستودع `brainixeg` في مجلد فرعي `yt-relay-server`).
2. ادخل إلى [Render.com](https://render.com) ← **New +** ← **Web Service**.
3. اختر المستودع، وحدد:
   - **Root Directory**: `yt-relay-server`
   - **Runtime**: **Docker** (لأن ملف `Dockerfile` يثبت `FFmpeg` تلقائياً!)
   - **Plan**: Free
4. بعد النشر ستحصل على رابط مثل:
   `https://master-chess-yt-relay.onrender.com`
5. استبدل `https://` بـ `wss://` مع `/live` ليصبح رابط البث:
   `wss://master-chess-yt-relay.onrender.com/live`

---

## 2. تجهيز Google Cloud (YouTube Data API v3) مرة واحدة فقط

1. افتح [Google Cloud Console](https://console.cloud.google.com/).
2. اختر مشروعك (أو أنشئ مشروعاً جديداً باسم `Master Chess Live`).
3. من **APIs & Services → Library**: ابحث عن **`YouTube Data API v3`** واضغط **Enable**.
4. من **APIs & Services → OAuth consent screen**:
   - أضف Scopes: `https://www.googleapis.com/auth/youtube.force-ssl` و `https://www.googleapis.com/auth/userinfo.email` و `https://www.googleapis.com/auth/userinfo.profile`.
   - أضف إيميلك في **Test users** أثناء مرحلة التجربة (حتى تنشر التطبيق لاحقاً).
5. من **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - النوع: **Web application**
   - في **Authorized JavaScript origins** أضف:
     `https://aaaliii888888-lgtm.github.io`
     (وأضف `http://localhost:8080` إذا كنت تجرب محلياً).
6. انسخ الـ **Client ID** (ينتهي بـ `.apps.googleusercontent.com`) والصقه داخل إعدادات البث في اللعبة!

> **ملاحظة مهمة من يوتيوب:** يجب أن تكون ميزة **البث المباشر (Live Streaming)** مفعّلة في قناتك على YouTube Studio (يستغرق تفعيلها 24 ساعة لأول مرة فقط لقنوات يوتيوب الجديدة).
