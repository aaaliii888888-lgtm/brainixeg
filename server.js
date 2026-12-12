const http = require('http');
const { spawn } = require('child_process');
const { URL } = require('url');
const { WebSocketServer } = require('ws');

const PORT = parseInt(process.env.PORT || '8080', 10);
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const DEFAULT_YT_RTMP_BASE = 'rtmp://a.rtmp.youtube.com/live2';

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
  if (req.url === '/' || req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, service: 'master-chess-yt-relay', version: '1.1.0', uptime: process.uptime() }));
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

  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(streamKey)) {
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
  console.log(`Master Chess YouTube Relay v1.1.0 listening on 0.0.0.0:${PORT}`);
});
