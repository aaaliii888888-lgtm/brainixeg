const http = require('http');
const { spawn } = require('child_process');
const { URL } = require('url');
const { WebSocketServer } = require('ws');

const PORT = parseInt(process.env.PORT || '8080', 10);
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const YOUTUBE_RTMP_BASE = 'rtmps://a.rtmps.youtube.com/live2';

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
  if (req.url === '/' || req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, service: 'master-chess-yt-relay', uptime: process.uptime() }));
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

wss.on('connection', (ws, req) => {
  let streamKey = '';
  try {
    const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    streamKey = (parsed.searchParams.get('key') || '').trim();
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

  const rtmpUrl = `${YOUTUBE_RTMP_BASE}/${streamKey}`;
  const ffmpegArgs = [
    '-loglevel', 'warning',
    '-fflags', '+genpts',
    '-i', 'pipe:0',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-tune', 'zerolatency',
    '-pix_fmt', 'yuv420p',
    '-r', '25',
    '-g', '50',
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

  const cleanup = () => {
    if (closed) return;
    closed = true;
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

  safeJsonSend(ws, { type: 'ready' });

  ffmpeg.stdin.on('error', () => {
    cleanup();
  });

  ffmpeg.stderr.on('data', (chunk) => {
    const text = chunk.toString('utf8').trim();
    if (!text) return;
    console.warn('[ffmpeg]', text);
    if (/error|failed|invalid|refused|broken pipe/i.test(text)) {
      safeJsonSend(ws, { type: 'error', message: text.slice(0, 220) });
    }
  });

  ffmpeg.on('close', (code) => {
    safeJsonSend(ws, { type: 'closed', code });
    if (ws.readyState === ws.OPEN) {
      ws.close(1000, 'Stream ended');
    }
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
      ffmpeg.stdin.write(data);
    }
  });

  ws.on('close', () => cleanup());
  ws.on('error', () => cleanup());
});

// Keep-alive ping so cloud proxies don't drop idle WebSockets
setInterval(() => {
  wss.clients.forEach((client) => {
    if (client.readyState === client.OPEN) {
      try { client.ping(); } catch (_) {}
    }
  });
}, 25000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Master Chess YouTube Relay listening on 0.0.0.0:${PORT}`);
});
