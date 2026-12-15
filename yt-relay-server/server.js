const http = require('http');
const https = require('https');
const { spawn } = require('child_process');
const { URL } = require('url');
const { WebSocketServer } = require('ws');

const PORT = parseInt(process.env.PORT || '8080', 10);
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const DEFAULT_YT_RTMP_BASE = 'rtmp://a.rtmp.youtube.com/live2';

const YT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function fetchHttps(targetUrl, method = 'GET', body = null, extraHeaders = {}, depth = 0) {
  return new Promise((resolve, reject) => {
    if (depth > 5) return reject(new Error('Too many redirects'));
    const u = new URL(targetUrl);
    const req = https.request({
      hostname: u.hostname,
      path: u.pathname + u.search,
      method,
      timeout: 12000,
      headers: {
        'User-Agent': YT_UA,
        'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8',
        ...extraHeaders
      }
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, targetUrl).toString();
        return fetchHttps(nextUrl, method, body, extraHeaders, depth + 1).then(resolve, reject);
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        finalUrl: targetUrl,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('timeout', () => {
      req.destroy(new Error('YouTube request timed out'));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function resolveYouTubeWatchUrl(rawTarget) {
  const s = String(rawTarget || '').trim();
  if (!s) return '';
  const vidPatterns = [
    /[?&]v=([a-zA-Z0-9_-]{11})/,
    /youtu\.be\/([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/live\/([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/,
    /^([a-zA-Z0-9_-]{11})$/
  ];
  for (const re of vidPatterns) {
    const m = s.match(re);
    if (m && m[1]) return 'https://www.youtube.com/watch?v=' + m[1];
  }
  const ucMatch = s.match(/(UC[a-zA-Z0-9_-]{20,})/);
  if (ucMatch && ucMatch[1]) {
    return 'https://www.youtube.com/channel/' + ucMatch[1] + '/live';
  }
  const handleMatch = s.match(/(?:youtube\.com\/)?(@[a-zA-Z0-9._-]{2,60})/);
  if (handleMatch && handleMatch[1]) {
    return 'https://www.youtube.com/' + handleMatch[1] + '/live';
  }
  if (/^https?:\/\/(www\.)?youtube\.com\//i.test(s)) {
    return s;
  }
  return '';
}

function extractChatMessagesFromContinuation(json) {
  const liveCont = json?.continuationContents?.liveChatContinuation;
  if (!liveCont) return { messages: [], nextContinuation: '', timeoutMs: 5000 };

  const actions = Array.isArray(liveCont.actions) ? liveCont.actions : [];
  const messages = [];
  for (const act of actions) {
    const item = act?.addChatItemAction?.item;
    if (!item) continue;
    const renderer = item.liveChatTextMessageRenderer || item.liveChatPaidMessageRenderer;
    if (!renderer) continue;

    const runs = renderer.message?.runs || [];
    const text = runs.map((r) => r.text || r.emoji?.shortcuts?.[0] || '').join('').trim();
    if (!text) continue;

    const badges = Array.isArray(renderer.authorBadges) ? renderer.authorBadges : [];
    let isOwner = false;
    let isMod = false;
    for (const b of badges) {
      const bType = b?.liveChatAuthorBadgeRenderer?.icon?.iconType || '';
      if (bType === 'OWNER') isOwner = true;
      if (bType === 'MODERATOR') isMod = true;
    }

    const thumbs = renderer.authorPhoto?.thumbnails || [];
    const avatar = thumbs.length ? (thumbs[thumbs.length - 1].url || thumbs[0].url || '') : '';
    messages.push({
      id: renderer.id || '',
      author: renderer.authorName?.simpleText || 'Viewer',
      avatar,
      text,
      isOwner,
      isMod
    });
  }

  let nextContinuation = '';
  let timeoutMs = 5000;
  const conts = Array.isArray(liveCont.continuations) ? liveCont.continuations : [];
  for (const c of conts) {
    const data = c.invalidationContinuationData || c.timedContinuationData || c.reloadContinuationData;
    if (data && data.continuation) {
      nextContinuation = data.continuation;
      if (data.timeoutMs) timeoutMs = Math.max(2500, Math.min(15000, Number(data.timeoutMs)));
      break;
    }
  }
  return { messages, nextContinuation, timeoutMs };
}

async function handleZeroQuotaYtChat(parsedUrl) {
  const target = (parsedUrl.searchParams.get('target') || '').trim();
  let continuation = (parsedUrl.searchParams.get('continuation') || '').trim();
  let apiKey = (parsedUrl.searchParams.get('apiKey') || '').trim();
  let clientVer = (parsedUrl.searchParams.get('clientVer') || '').trim() || '2.20260101.00.00';
  let videoId = (parsedUrl.searchParams.get('videoId') || '').trim();

  if (!continuation || !apiKey) {
    const watchUrl = resolveYouTubeWatchUrl(target);
    if (!watchUrl) {
      return { ok: false, error: 'Missing valid YouTube video/channel target' };
    }
    const page = await fetchHttps(watchUrl);
    if (page.status !== 200) {
      return { ok: false, error: 'YouTube returned HTTP ' + page.status };
    }
    const foundKey = (page.body.match(/"INNERTUBE_API_KEY":"([^"]+)"/) || [])[1] || '';
    const foundVer = (page.body.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || [])[1] || clientVer;
    const foundVid = (page.body.match(/"videoId":"([a-zA-Z0-9_-]{11})"/) || [])[1] || '';
    const contMatch = page.body.match(/"liveChatRenderer"[\s\S]{0,2000}?"continuation":"([^"]{20,})"/);

    if (!foundKey || !contMatch || !contMatch[1]) {
      return { ok: false, error: 'No active live chat found on this stream yet', videoId: foundVid };
    }
    apiKey = foundKey;
    clientVer = foundVer;
    continuation = contMatch[1];
    if (foundVid) videoId = foundVid;
  }

  const chatRes = await fetchHttps(
    'https://www.youtube.com/youtubei/v1/live_chat/get_live_chat?key=' + encodeURIComponent(apiKey),
    'POST',
    JSON.stringify({
      context: { client: { clientName: 'WEB', clientVersion: clientVer } },
      continuation
    }),
    { 'Content-Type': 'application/json' }
  );
  if (chatRes.status !== 200) {
    return { ok: false, error: 'live_chat HTTP ' + chatRes.status };
  }
  const chatJson = JSON.parse(chatRes.body);
  const parsed = extractChatMessagesFromContinuation(chatJson);
  return {
    ok: true,
    videoId,
    apiKey,
    clientVer,
    nextContinuation: parsed.nextContinuation,
    timeoutMs: parsed.timeoutMs,
    messages: parsed.messages
  };
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid URL' }));
    return;
  }

  if (parsedUrl.pathname === '/' || parsedUrl.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      ok: true,
      service: 'master-chess-yt-relay',
      version: '1.2.0',
      features: ['rtmp-relay', 'yt-chat-zero-quota'],
      uptime: process.uptime()
    }));
    return;
  }

  if (parsedUrl.pathname === '/yt-chat') {
    try {
      const result = await handleZeroQuotaYtChat(parsedUrl);
      res.writeHead(result.ok ? 200 : 404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err?.message || 'Chat proxy error' }));
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

const wss = new WebSocketServer({ server, path: '/live' });

function safeJsonSend(ws, obj) {
  if (ws.readyState === ws.OPEN) {
    try {
      ws.send(JSON.stringify(obj));
    } catch (_) {}
  }
}

function sanitizeIngestBase(raw) {
  if (!raw) return DEFAULT_YT_RTMP_BASE;
  const trimmed = String(raw).trim().replace(/\/+$/, '');
  if (/^rtmps?:\/\/[a-z0-9.-]+\.youtube\.com\/live2$/i.test(trimmed)) {
    return trimmed;
  }
  return DEFAULT_YT_RTMP_BASE;
}

wss.on('connection', (ws, req) => {
  let streamKey = '';
  let ingestBase = DEFAULT_YT_RTMP_BASE;
  try {
    const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    streamKey = (parsed.searchParams.get('key') || '').trim();
    ingestBase = sanitizeIngestBase(parsed.searchParams.get('ingest'));
  } catch (_) {
    safeJsonSend(ws, { type: 'error', message: 'Invalid request URL' });
    ws.close(1008, 'Invalid URL');
    return;
  }

  if (!/^[a-zA-Z0-9_.-]{6,140}$/.test(streamKey)) {
    safeJsonSend(ws, { type: 'error', message: 'Invalid YouTube stream key format' });
    ws.close(1008, 'Invalid key');
    return;
  }

  const rtmpUrl = `${ingestBase}/${streamKey}`;
  console.log('[relay] New session ->', ingestBase);

  const ffmpegArgs = [
    '-loglevel', 'warning',
    '-fflags', '+genpts+discardcorrupt',
    '-use_wallclock_as_timestamps', '1',
    '-thread_queue_size', '512',
    '-f', 'webm',
    '-i', 'pipe:0',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-tune', 'zerolatency',
    '-pix_fmt', 'yuv420p',
    '-r', '25',
    '-g', '50',
    '-keyint_min', '25',
    '-b:v', '2200k',
    '-maxrate', '2500k',
    '-bufsize', '4400k',
    '-c:a', 'aac',
    '-b:a', '128k',
    '-ar', '44100',
    '-ac', '2',
    '-f', 'flv',
    rtmpUrl
  ];

  const ffmpeg = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe', 'ignore', 'pipe'] });
  let closed = false;
  let totalBytes = 0;

  const statsTimer = setInterval(() => {
    if (!closed && ws.readyState === ws.OPEN) {
      safeJsonSend(ws, { type: 'stats', kbSent: Math.round(totalBytes / 1024) });
    }
  }, 2000);

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(statsTimer);
    try {
      if (ffmpeg.stdin && !ffmpeg.stdin.destroyed) {
        ffmpeg.stdin.end();
      }
    } catch (_) {}
    setTimeout(() => {
      try {
        if (!ffmpeg.killed) ffmpeg.kill('SIGKILL');
      } catch (_) {}
    }, 1500);
  };

  safeJsonSend(ws, { type: 'ready', ingestBase });

  ffmpeg.stdin.on('error', (err) => {
    console.warn('[ffmpeg stdin error]', err.message);
    cleanup();
  });

  ffmpeg.stderr.on('data', (chunk) => {
    const text = chunk.toString('utf8').trim();
    if (!text) return;
    console.warn('[ffmpeg]', text);
    if (/error|failed|invalid|refused|broken pipe|timed out|protocol|certificate/i.test(text)) {
      safeJsonSend(ws, { type: 'error', message: text.slice(0, 240) });
    }
  });

  ffmpeg.on('close', (code) => {
    console.log('[relay] ffmpeg exited with code', code, 'after', Math.round(totalBytes / 1024), 'KB');
    safeJsonSend(ws, { type: 'closed', code, kbSent: Math.round(totalBytes / 1024) });
    if (ws.readyState === ws.OPEN) {
      ws.close(1000, 'Stream ended');
    }
    cleanup();
  });

  ws.on('message', (data, isBinary) => {
    if (closed) return;
    if (!isBinary) {
      try {
        const msg = JSON.parse(data.toString('utf8'));
        if (msg && msg.type === 'stop') {
          cleanup();
        }
      } catch (_) {}
      return;
    }
    if (ffmpeg.stdin && ffmpeg.stdin.writable) {
      totalBytes += data.length || 0;
      ffmpeg.stdin.write(data);
    }
  });

  ws.on('close', () => cleanup());
  ws.on('error', () => cleanup());
});

setInterval(() => {
  wss.clients.forEach((client) => {
    if (client.readyState === client.OPEN) {
      try { client.ping(); } catch (_) {}
    }
  });
}, 25000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Master Chess YouTube Relay v1.2.0 listening on 0.0.0.0:${PORT}`);
});
