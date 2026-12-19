import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { realpath, stat, readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { RULES } from './rules.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const defaultDB = fileURLToPath(new URL('./data/arena.sqlite', import.meta.url));
const formats = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
};
const encode = promisify(gzip);
const packed = new Map();
function acceptsGzip(req) {
  return (req.headers['accept-encoding'] || '').split(',').some((entry) => {
    const [name, q = 'q=1'] = entry
      .trim()
      .toLowerCase()
      .split(/\s*;\s*/);
    return name === 'gzip' && Number(q.replace(/^q=/, '')) > 0;
  });
}

// Cache one compressed representation of each small, immutable-at-build
// script or stylesheet. Source edits automatically invalidate it in dev.
async function compressed(file, tag) {
  const hit = packed.get(file);
  if (hit?.tag === tag) return hit.bytes;
  const bytes = readFile(file).then((body) => encode(body, { level: 6 }));
  packed.set(file, { tag, bytes });
  try {
    return await bytes;
  } catch (error) {
    if (packed.get(file)?.bytes === bytes) packed.delete(file);
    throw error;
  }
}

function end(res, status, text = '') {
  res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

async function serve(req, res, ready) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (!['GET', 'HEAD'].includes(req.method)) return end(res, 405);
  let path;
  try {
    path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    return end(res, 400);
  }
  if (path === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ status: 'ok', version: 40, arena: ready }));
  }
  if (path === '/arena') return end(res, 426, 'Use WebSocket');
  if (path === '/') path = '/index.html';
  if (path.length > 1024 || !/^\/(?:[a-zA-Z0-9_-][\w.@-]*\/)*[a-zA-Z0-9_-][\w.@-]*$/.test(path)) {
    return end(res, 404);
  }
  const mime = formats[extname(path).toLowerCase()];
  if (!mime) return end(res, 404);
  try {
    const file = await realpath(join(publicDir, path));
    if (!file.startsWith(publicDir)) return end(res, 404);
    const info = await stat(file);
    if (!info.isFile()) return end(res, 404);
    const tag = 'W/"' + info.size + '-' + info.mtimeMs + '"';
    res.setHeader('ETag', tag);
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Content-Type', mime);
    const canPack =
      info.size >= 1024 &&
      info.size <= 524288 &&
      /^(text\/|application\/(json|manifest)|image\/svg)/.test(mime);
    if (canPack) res.setHeader('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === tag) {
      res.writeHead(304);
      return res.end();
    }
    if (canPack && acceptsGzip(req)) {
      const bytes = await compressed(file, tag);
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', bytes.length);
      return res.end(req.method === 'HEAD' ? undefined : bytes);
    }
    res.setHeader('Content-Length', info.size);
    if (req.method === 'HEAD') return res.end();
    pipeline(createReadStream(file), res, () => {});
  } catch {
    return end(res, 404);
  }
}

function allowedOrigin(req, env) {
  const origin = req.headers.origin;
  // Native clients may omit Origin. Browsers must come from this service.
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return (
      ['http:', 'https:'].includes(parsed.protocol) &&
      (parsed.host === req.headers.host ||
        (env.RENDER_EXTERNAL_HOSTNAME && parsed.host === env.RENDER_EXTERNAL_HOSTNAME))
    );
  } catch {
    return false;
  }
}

function int(value, fallback, min, max) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback;
}

function rulesFor(env) {
  if (env.NODE_ENV !== 'test') return RULES;
  const overrides = {};
  for (const k of ['duration', 'countdown', 'grace', 'overtime', 'warning', 'spacing']) {
    overrides[k] = int(env['ARENA_' + k.toUpperCase() + '_MS'], RULES[k], k === 'countdown' ? 0 : 1, 600000);
  }
  return { ...RULES, ...overrides };
}

export async function createService(env = process.env) {
  const maxPeers = int(env.ARENA_MAX_CLIENTS, 200, 2, 5000);
  // Repeated board colors compress well. Bound per-client memory and never
  // share a compression dictionary between messages or authentication frames.
  const ws = new WebSocketServer({
    noServer: true,
    maxPayload: 32768,
    perMessageDeflate: {
      serverNoContextTakeover: true,
      clientNoContextTakeover: true,
      serverMaxWindowBits: 11,
      concurrencyLimit: 4,
      threshold: 900,
      zlibDeflateOptions: { level: 3, memLevel: 5 },
    },
  });
  const server = createServer((req, res) => {
    serve(req, res, Boolean(arena)).catch(() => {
      if (!res.headersSent) end(res, 500);
      else res.destroy();
    });
  });
  let arena,
    db,
    closing = false;
  function unavailable(error) {
    // SQLite errors (disk full, inaccessible) must not stop solo modes.
    console.error('Arena disabled:', error.code || error.message);
    arena = null;
    for (const client of ws.clients) client.close(1011);
  }
  try {
    const path = env.ARENA_DB || defaultDB;
    if (path !== ':memory:' && resolve(path).startsWith(publicDir))
      throw new Error('ARENA_DB must be outside public');
    const { Ladder } = await import('./ladder.js');
    const { Arena } = await import('./hub.js');
    db = new Ladder(path, env.ARENA_SIGNING_KEY);
    arena = new Arena(db, rulesFor(env));
  } catch (error) {
    unavailable(error);
  }

  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/arena' || !allowedOrigin(req, env)) {
      return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    }
    if (closing || !arena || ws.clients.size >= maxPeers) {
      return socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
    }
    ws.handleUpgrade(req, socket, head, (client) => ws.emit('connection', client));
  });

  ws.on('connection', (socket) => {
    const peer = {
      send(msg) {
        if (socket.readyState !== WebSocket.OPEN) return;
        if (socket.bufferedAmount > 128 * 1024) return socket.terminate();
        socket.send(JSON.stringify(msg), { compress: msg.type !== 'hello' });
      },
      close(code) {
        socket.close(code);
      },
    };
    socket.alive = true;
    socket.on('pong', () => {
      socket.alive = true;
    });
    socket.on('error', () => socket.terminate());
    const helloTimer = setTimeout(() => {
      if (!peer.key) socket.close(4000);
    }, 10000);
    let last = Date.now(),
      budget = 24;
    socket.on('message', (data, binary) => {
      if (closing || !arena || socket.readyState !== WebSocket.OPEN) return;
      if (binary || (peer.key && data.length > 2048)) return socket.close(1009);
      const now = Date.now();
      budget = Math.min(24, budget + Math.max(0, now - last) / 65) - 1;
      last = now;
      if (budget < 0) return socket.close(1008);
      let cmd;
      try {
        cmd = JSON.parse(data);
      } catch {
        return peer.send({ type: 'error', code: 'invalid' });
      }
      try {
        arena.receive(peer, cmd, now);
        if (peer.key) clearTimeout(helloTimer);
      } catch (error) {
        unavailable(error);
      }
    });
    socket.on('close', () => {
      clearTimeout(helloTimer);
      if (!closing && arena) {
        try {
          arena.disconnect(peer);
        } catch (error) {
          unavailable(error);
        }
      }
    });
  });

  const heartbeat = setInterval(() => {
    for (const client of ws.clients) {
      if (!client.alive) {
        client.terminate();
        continue;
      }
      client.alive = false;
      if (client.readyState === WebSocket.OPEN) client.ping();
    }
  }, 10000);
  const tick = setInterval(() => {
    try {
      arena?.tick();
    } catch (error) {
      unavailable(error);
    }
  }, 100);
  function stop() {
    if (closing) return;
    closing = true;
    clearInterval(heartbeat);
    clearInterval(tick);
    for (const client of ws.clients) client.terminate();
    ws.close();
    db?.close();
    return new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
  return { server, stop };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = int(process.env.PORT, 3000, 1, 65535);
  const { server, stop } = await createService();
  server.listen(port, '0.0.0.0', () => console.log('Block Evolution V40 listening on port ' + port));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
