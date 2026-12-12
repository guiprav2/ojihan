#!/usr/bin/env node
/**
 * Ojihan debug bridge: HTTP + WebSocket for the browser client,
 * host-filesystem RPC + NDJSON event log for an external LLM harness.
 *
 * Layout (default: <project>/.ojihan-dbg/):
 *   meta.json          port, pid, clientConnected, startedAt
 *   events.ndjson      append-only event stream (player chat, client lifecycle, rpc, gen)
 *   gen/<id>/          pending image jobs (refs + meta.json)
 *   rpc/req-<id>.json  harness → server → browser
 *   rpc/res-<id>.json  browser → server → harness
 *
 * The harness can also skip the files and POST /rpc directly:
 *   curl -s localhost:8783/rpc -H 'content-type: application/json' \
 *     -d '{"op":"chat.say","args":{"from":"cindy","text":"Welcome home, Master."}}'
 *
 * Image generation (browser POST /portrait) is normally fulfilled by
 * bin/comfy-bridge.mjs and a local ComfyUI server:
 *   events.ndjson → {"type":"gen","op":"request",...} (bin/watch-gen.mjs → ACTION_REQUIRED)
 *   curl --data-binary @out.png -H 'content-type: image/png' 'localhost:8783/gen/respond?id=<id>'
 *   curl -X POST -H 'content-type: application/json' -d '{"images":["data:image/png;base64,..."]}' \
 *     'localhost:8783/gen/respond?id=<id>'
 *   curl -X POST 'localhost:8783/gen/fail?id=<id>&error=<short reason>'
 *
 * Usage:
 *   node bin/dbgserver.mjs [--port 8783] [--dir .ojihan-dbg] [--host 127.0.0.1]
 */
import { WebSocketServer } from 'ws';
import http from 'node:http';
import fs from 'node:fs/promises';
import fssync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

let __dirname = path.dirname(fileURLToPath(import.meta.url));
let PROJECT_ROOT = path.resolve(__dirname, '..');
let WS_PATH = '/ojihan';
let PROGRESS_WS_PATH = '/ojihan-progress';

function parseArgs(argv) {
  let out = { port: 8783, dir: path.join(PROJECT_ROOT, '.ojihan-dbg'), host: '127.0.0.1' };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    if (a === '--port' || a === '-p') out.port = Number(argv[++i]) || out.port;
    else if (a === '--dir' || a === '-d') out.dir = path.resolve(argv[++i]);
    else if (a === '--host') out.host = argv[++i] || out.host;
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

function usage() {
  console.log(`Ojihan dbgserver

  node bin/dbgserver.mjs [--port 8783] [--dir .ojihan-dbg] [--host 127.0.0.1]

Harness RPC: write rpc/req-<id>.json, wait for rpc/res-<id>.json
             or POST /rpc {op, args, timeoutMs}
Events:      append-only events.ndjson (GET /events?since=<ms>)
Gen:         POST /portrait → queue; answer with /gen/respond or /gen/fail
Browser:     ws://<host>:<port>${WS_PATH}
  Auth is bind-to-loopback + Origin allowlist (localhost / *.localhost / 127.0.0.1).
`);
}

let writeJsonAtomic = async (file, obj) => {
  let tmp = file + '.tmp.' + process.pid + '.' + crypto.randomUUID();
  await fs.writeFile(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
};

let sniffMime = buf => {
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  if (buf.slice(0, 3).toString() === 'GIF') return 'image/gif';
  return 'application/octet-stream';
};

let isLoopback = addr => addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';

function allowedOrigin(origin) {
  if (!origin) return true; // non-browser callers (curl, harness)
  try {
    let host = new URL(origin).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost');
  } catch {
    return false;
  }
}

async function main() {
  let opts = parseArgs(process.argv.slice(2));
  if (opts.help) return usage();

  let dbgDir = opts.dir;
  let rpcDir = path.join(dbgDir, 'rpc');
  let metaPath = path.join(dbgDir, 'meta.json');
  let eventsPath = path.join(dbgDir, 'events.ndjson');
  await fs.mkdir(rpcDir, { recursive: true });

  // Clear stale in-flight RPC files from a previous run.
  for (let name of await fs.readdir(rpcDir)) {
    if (/^(req|res)-.*\.json$/.test(name)) await fs.unlink(path.join(rpcDir, name)).catch(() => {});
  }
  if (!fssync.existsSync(eventsPath)) await fs.writeFile(eventsPath, '', 'utf8');

  let meta = {
    port: opts.port,
    host: opts.host,
    pid: process.pid,
    clientConnected: false,
    clientCount: 0,
    startedAt: new Date().toISOString(),
    wsPath: WS_PATH,
    dbgDir,
  };
  await writeJsonAtomic(metaPath, meta);

  let emit = async (type, fields = {}) => {
    let ev = { ts: Date.now(), ...fields, type }; // the event type wins over a payload's own `type`
    await fs.appendFile(eventsPath, JSON.stringify(ev) + '\n', 'utf8');
    return ev;
  };

  /** @type {Set<import('ws').WebSocket>} */
  let clients = new Set();
  /** Most recently connected open socket: the RPC target. */
  let primary = null;
  /** Browser tabs that only receive image-generation progress. */
  let progressClients = new Set();
  /** Last progress event, replayed to a tab that connects mid-generation. */
  let latestProgress = null;
  let broadcastProgress = data => {
    latestProgress = { ...data, ts: Date.now() };
    let msg = JSON.stringify({ type: 'gen_progress', ...latestProgress });
    for (let ws of progressClients) {
      if (ws.readyState !== 1) { progressClients.delete(ws); continue; }
      try { ws.send(msg); } catch {}
    }
  };
  /** @type {Map<string, { resolve: Function, reject: Function, timer: NodeJS.Timeout }>} */
  let pending = new Map();
  /** Image jobs waiting on the image bridge (ComfyUI). key = id */
  let genDir = path.join(dbgDir, 'gen');
  await fs.mkdir(genDir, { recursive: true });
  /** @type {Map<string, { id: string, n: number, kind: string, prompt: string, refs: string[], aspect: string, images: string[], resolve: Function, reject: Function, timer: NodeJS.Timeout, dir: string, at: string }>} */
  let genJobs = new Map();
  let GEN_TIMEOUT_MS = Number(process.env.OJIHAN_GEN_TIMEOUT_MS) || 600000;

  let settleGen = (id, fn) => {
    let job = genJobs.get(id);
    if (!job) return false;
    clearTimeout(job.timer);
    genJobs.delete(id);
    fn(job);
    fs.rm(job.dir, { recursive: true, force: true }).catch(() => {});
    return true;
  };

  let listPendingGen = () =>
    [...genJobs.values()].map(({ id, n, kind, prompt, refs, aspect, images, at }) => ({
      id,
      n,
      kind,
      prompt,
      refs,
      aspect,
      have: images.length,
      at,
    }));

  function refreshClients() {
    for (let c of [...clients]) if (c.readyState !== 1) clients.delete(c);
    if (primary && primary.readyState !== 1) primary = null;
    if (!primary) primary = [...clients].at(-1) || null;
    meta.clientConnected = clients.size > 0;
    meta.clientCount = clients.size;
    writeJsonAtomic(metaPath, meta).catch(() => {});
  }

  /** Send one RPC to the browser and wait for its result. */
  function callClient({ id = crypto.randomUUID(), op, args = {}, timeoutMs = 15000 }) {
    let ms = Math.min(Math.max(Number(timeoutMs) || 15000, 1000), 120000);
    return new Promise((resolve, reject) => {
      refreshClients();
      if (!primary) return reject(Object.assign(new Error('no_client'), { code: 'no_client' }));
      let timer = setTimeout(() => {
        pending.delete(id);
        reject(Object.assign(new Error('timeout'), { code: 'timeout' }));
      }, ms);
      pending.set(id, { resolve, reject, timer });
      primary.send(JSON.stringify({ type: 'rpc', id, op, args }));
    });
  }

  async function runRpc(req) {
    let id = req.id || crypto.randomUUID();
    let op = req.op || req.method || 'ping';
    await emit('rpc', { op: 'request', id, method: op });
    try {
      let result = await callClient({ id, op, args: req.args || {}, timeoutMs: req.timeoutMs });
      await emit('rpc', { op: 'done', id, ok: true });
      return { id, ok: true, result, error: null, ts: Date.now() };
    } catch (err) {
      let error = err.code || err.message || String(err);
      await emit('rpc', { op: 'done', id, ok: false, error });
      return { id, ok: false, result: null, error, ts: Date.now() };
    }
  }

  // ---- file RPC: rpc/req-<id>.json → rpc/res-<id>.json ----
  let seen = new Set();
  async function handleReqFile(name) {
    let m = /^req-(.+)\.json$/.exec(name);
    if (!m || seen.has(name)) return;
    seen.add(name);
    let id = m[1];
    let reqPath = path.join(rpcDir, name);
    let resPath = path.join(rpcDir, `res-${id}.json`);
    let req;
    try {
      req = JSON.parse(await fs.readFile(reqPath, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return seen.delete(name);
      await writeJsonAtomic(resPath, { id, ok: false, result: null, error: 'invalid_json: ' + err.message, ts: Date.now() });
      return;
    }
    let res = await runRpc({ ...req, id });
    await writeJsonAtomic(resPath, res);
    await fs.unlink(reqPath).catch(() => {});
    seen.delete(name);
  }
  let scanRpcDir = async () => {
    for (let name of await fs.readdir(rpcDir).catch(() => [])) {
      handleReqFile(name).catch(err => console.error('[dbgserver] rpc error', err));
    }
  };
  // fs.watch catches most writes immediately; the interval covers missed ones.
  fssync.watch(rpcDir, () => scanRpcDir());
  setInterval(scanRpcDir, 250).unref();

  // ---- HTTP ----
  let readBytes = req =>
    new Promise((resolve, reject) => {
      let chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  let readBody = async req => (await readBytes(req)).toString('utf8');

  let server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    let json = (code, obj) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(obj));
    if (!isLoopback(req.socket.remoteAddress || '')) return json(401, { error: 'unauthorized' });
    let url = new URL(req.url, 'http://x');
    try {
      if (url.pathname === '/health') {
        refreshClients();
        return json(200, { ok: true, clientConnected: clients.size > 0, clientCount: clients.size, port: opts.port, pid: process.pid, wsUrl: `ws://${opts.host}:${opts.port}${WS_PATH}` });
      }
      if (url.pathname === '/beacon') {
        await emit('beacon', { stage: url.searchParams.get('stage') || 'boot', origin: req.headers.origin || '' });
        return json(200, { ok: true });
      }
      if (url.pathname === '/meta') {
        refreshClients();
        return json(200, meta);
      }
      if (url.pathname === '/events') {
        let since = Number(url.searchParams.get('since')) || 0;
        let text = await fs.readFile(eventsPath, 'utf8');
        let events = [];
        for (let line of text.split('\n')) {
          if (!line) continue;
          try {
            let ev = JSON.parse(line);
            if (!since || ev.ts >= since) events.push(ev);
          } catch {}
        }
        return json(200, { events });
      }
      // scp-like file transfer for chat media (the bytes ride the WebSocket as base64):
      //   curl --data-binary @pic.jpg -H 'content-type: image/jpeg' 'localhost:8783/vfs/upload?path=chat/media/pic.jpg'
      //   curl -o pic.jpg 'localhost:8783/vfs/download?path=chat/media/pic.jpg'
      if (url.pathname === '/vfs/upload' && (req.method === 'POST' || req.method === 'PUT')) {
        if (!allowedOrigin(req.headers.origin)) return json(401, { error: 'unauthorized' });
        let vfsPath = url.searchParams.get('path');
        if (!vfsPath) return json(400, { error: 'path required' });
        let body = await readBytes(req);
        let mime = url.searchParams.get('mime') || req.headers['content-type'] || 'application/octet-stream';
        let out = await runRpc({ op: 'vfs.putBlob', args: { path: vfsPath, mime, base64: body.toString('base64') }, timeoutMs: 120000 });
        await emit('xfer', { op: 'upload', path: vfsPath, size: body.length, ok: out.ok });
        return json(out.ok ? 200 : out.error === 'no_client' ? 503 : 500, out);
      }
      if (url.pathname === '/vfs/download') {
        let vfsPath = url.searchParams.get('path');
        if (!vfsPath) return json(400, { error: 'path required' });
        let out = await runRpc({ op: 'vfs.getBlob', args: { path: vfsPath }, timeoutMs: 120000 });
        if (!out.ok) return json(out.error === 'no_client' ? 503 : out.error === 'ENOENT' ? 404 : 500, out);
        let bytes = Buffer.from(out.result.base64, 'base64');
        await emit('xfer', { op: 'download', path: vfsPath, size: bytes.length });
        res.writeHead(200, { 'Content-Type': out.result.type || 'application/octet-stream', 'Content-Length': bytes.length, 'Content-Disposition': `attachment; filename="${path.basename(vfsPath).replace(/"/g, '')}"` });
        return res.end(bytes);
      }
      // Picture candidates (new-game portrait, phone photos, mirror): queue for the image bridge.
      // POST /portrait {prompt, n: 1|2|4, kind?, aspect?, refs?: [data URL], ref?: data URL} → {images: [data URLs]}
      // With refs (the player's portrait) the harness should image_edit so the photo shows the same person.
      if (url.pathname === '/portrait' && req.method === 'POST') {
        if (!allowedOrigin(req.headers.origin)) return json(401, { error: 'unauthorized' });
        let body = JSON.parse((await readBody(req)) || '{}');
        let n = [1, 2, 4].includes(Number(body.n)) ? Number(body.n) : 1;
        let prompt = String(body.prompt || '').slice(0, 4000);
        if (!prompt.trim()) return json(400, { error: 'prompt required' });
        let kind = String(body.kind || 'portrait').slice(0, 40);
        let aspect = String(body.aspect || (kind === 'inspect' ? '1:1' : '2:3')).slice(0, 10);
        let id = crypto.randomUUID();
        let jobDir = path.join(genDir, id);
        await fs.mkdir(jobDir, { recursive: true });
        let refs = [];
        for (let [i, ref] of [...[].concat(body.refs || []), ...(body.ref ? [body.ref] : [])].slice(0, 2).entries()) {
          let m = /^data:image\/(png|jpe?g|webp);base64,(.+)$/s.exec(String(ref || ''));
          if (!m) continue;
          let refFile = path.join(jobDir, `ref${i}.` + m[1].replace('jpeg', 'jpg'));
          await fs.writeFile(refFile, Buffer.from(m[2], 'base64'));
          refs.push(refFile);
        }
        let at = new Date().toISOString();
        await writeJsonAtomic(path.join(jobDir, 'meta.json'), { id, n, kind, aspect, prompt, refs, at });
        broadcastProgress({ id, kind, n, aspect, phase: 'queued', value: 0, max: 0, run: 0, runs: n });
        let images;
        try {
          images = await new Promise((resolve, reject) => {
            let timer = setTimeout(() => {
              settleGen(id, job => job.reject(Object.assign(new Error('timeout'), { code: 'timeout' })));
            }, GEN_TIMEOUT_MS);
            genJobs.set(id, { id, n, kind, prompt, refs, aspect, images: [], resolve, reject, timer, dir: jobDir, at });
            emit('gen', { op: 'request', id, kind, n, aspect, prompt, refs, at }).catch(() => {});
          });
        } catch (err) {
          let error = err.code || err.message || String(err);
          await emit('gen', { op: 'done', id, kind, ok: false, error });
          broadcastProgress({ id, kind, n, phase: 'error', value: 0, max: 0, error });
          let code = err.code === 'timeout' ? 504 : 502;
          return json(code, { error: String(err.message || err), id });
        }
        await emit('gen', { op: 'done', id, kind, n: images.length, ok: true });
        return json(200, { images, id });
      }
      // Answer a queued image job. Raw image body appends one result; JSON {images:[data URLs]} settles all at once.
      //   curl --data-binary @out.png -H 'content-type: image/png' 'localhost:8783/gen/respond?id=<id>'
      //   curl -X POST -H 'content-type: application/json' -d '{"images":["data:..."]}' 'localhost:8783/gen/respond?id=<id>'
      if (url.pathname === '/gen/respond' && req.method === 'POST') {
        if (!allowedOrigin(req.headers.origin)) return json(401, { error: 'unauthorized' });
        let id = url.searchParams.get('id');
        if (!id) return json(400, { error: 'id required' });
        let job = genJobs.get(id);
        if (!job) return json(404, { error: 'unknown_request', id });
        let body = await readBytes(req);
        if (!body.length) return json(400, { error: 'empty body' });
        let ctype = String(req.headers['content-type'] || '').split(';')[0].trim();
        let add = [];
        if (ctype === 'application/json' || body[0] === 0x7b /* { */) {
          let parsed;
          try {
            parsed = JSON.parse(body.toString('utf8'));
          } catch {
            return json(400, { error: 'invalid_json' });
          }
          let list = [].concat(parsed.images || parsed.image || []);
          for (let img of list) {
            if (!/^data:image\/[\w.+-]+;base64,/.test(String(img || ''))) return json(400, { error: 'image must be a data:image/...;base64 URI' });
            add.push(String(img));
          }
          if (!add.length) return json(400, { error: 'images required' });
        } else {
          let mime = url.searchParams.get('mime') || (ctype.startsWith('image/') ? ctype : sniffMime(body));
          if (!mime.startsWith('image/')) return json(400, { error: 'body must be an image (got ' + mime + ')' });
          add.push(`data:${mime};base64,${body.toString('base64')}`);
        }
        job.images.push(...add);
        if (job.images.length < job.n) {
          await emit('gen', { op: 'partial', id, have: job.images.length, n: job.n });
          return json(200, { ok: true, id, have: job.images.length, n: job.n, done: false });
        }
        let images = job.images.slice(0, job.n);
        settleGen(id, j => j.resolve(images));
        broadcastProgress({ id, kind: job.kind, n: job.n, phase: 'done', value: images.length, max: job.n });
        return json(200, { ok: true, id, have: images.length, n: job.n, done: true });
      }
      if (url.pathname === '/gen/fail' && req.method === 'POST') {
        if (!allowedOrigin(req.headers.origin)) return json(401, { error: 'unauthorized' });
        let id = url.searchParams.get('id');
        if (!id) return json(400, { error: 'id required' });
        let error = url.searchParams.get('error') || 'generation_failed';
        let job = genJobs.get(id);
        if (!settleGen(id, j => j.reject(Object.assign(new Error(error), { code: 'generation_failed' })))) {
          return json(404, { error: 'unknown_request', id });
        }
        await emit('gen', { op: 'done', id, ok: false, error });
        broadcastProgress({ id, kind: job?.kind, n: job?.n, phase: 'error', value: 0, max: 0, error });
        return json(200, { ok: true, id, error });
      }
      if (url.pathname === '/gen/pending' && req.method === 'GET') {
        return json(200, { pending: listPendingGen() });
      }
      // Host image bridge → browser progress stream.
      if (url.pathname === '/progress' && req.method === 'POST') {
        if (!isLoopback(req.socket.remoteAddress || '')) return json(401, { error: 'unauthorized' });
        let body;
        try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return json(400, { error: 'invalid_json' }); }
        if (!body.id) return json(400, { error: 'id required' });
        broadcastProgress(body);
        return json(200, { ok: true });
      }
      if (url.pathname === '/rpc' && req.method === 'POST') {
        if (!allowedOrigin(req.headers.origin)) return json(401, { error: 'unauthorized' });
        let body = JSON.parse((await readBody(req)) || '{}');
        let out = await runRpc(body);
        return json(out.ok ? 200 : out.error === 'timeout' ? 504 : out.error === 'no_client' ? 503 : 500, out);
      }
      json(404, { error: 'not found' });
    } catch (err) {
      json(500, { error: String(err.message || err) });
    }
  });

  server.on('error', err => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[dbgserver] port ${opts.port} is already in use on ${opts.host}; another dbgserver is probably running.`);
      console.error(`  curl -s http://127.0.0.1:${opts.port}/health   # or: npm run dbgserver:restart`);
    } else console.error('[dbgserver] server error', err);
    process.exit(1);
  });
  await new Promise(resolve => server.listen(opts.port, opts.host, resolve));

  // ---- WebSocket (browser client) ----
  let wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 * 1024 });
  wss.on('connection', (ws, req) => {
    if (!isLoopback(req.socket.remoteAddress || '') || !allowedOrigin(req.headers.origin)) {
      ws.close(4001, 'unauthorized');
      return;
    }
    // Keep every client; the newest one answers RPCs.
    clients.add(ws);
    primary = ws;
    refreshClients();
    emit('client', { op: 'connect', clientCount: clients.size }).catch(() => {});
    ws.send(JSON.stringify({ type: 'hello', ts: Date.now() }));

    ws.on('message', async data => {
      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (msg.type === 'event') {
        await emit(msg.eventType || 'event', { op: msg.op, ...(msg.extra || {}) });
        return;
      }
      if (msg.type === 'rpc_result' || msg.type === 'rpc_error') {
        let entry = pending.get(msg.id);
        if (!entry) return;
        clearTimeout(entry.timer);
        pending.delete(msg.id);
        if (msg.type === 'rpc_error') entry.reject(Object.assign(new Error(msg.error || 'rpc_error'), { code: msg.error || 'rpc_error' }));
        else entry.resolve(msg.result);
      }
    });

    ws.on('close', () => {
      clients.delete(ws);
      if (primary === ws) primary = null;
      refreshClients();
      emit('client', { op: 'disconnect', clientCount: clients.size }).catch(() => {});
      if (clients.size === 0) {
        for (let [id, entry] of pending) {
          clearTimeout(entry.timer);
          entry.reject(Object.assign(new Error('client_gone'), { code: 'client_gone' }));
          pending.delete(id);
        }
      }
    });
    ws.on('error', () => {});
  });

  // Read-only progress stream for the game/new-game tabs. Kept separate from the
  // RPC socket so a second connection never becomes the RPC target.
  let progressWss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
  progressWss.on('connection', (ws, req) => {
    if (!isLoopback(req.socket.remoteAddress || '') || !allowedOrigin(req.headers.origin)) {
      ws.close(4001, 'unauthorized');
      return;
    }
    progressClients.add(ws);
    if (latestProgress) ws.send(JSON.stringify({ type: 'gen_progress', ...latestProgress }));
    ws.on('message', () => {});
    ws.on('close', () => progressClients.delete(ws));
    ws.on('error', () => progressClients.delete(ws));
  });

  // One upgrade dispatcher for both paths; two path-bound WebSocketServers on
  // the same HTTP server would make the first one abort the other path with 400.
  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try { pathname = new URL(req.url, 'http://x').pathname; } catch { pathname = req.url || ''; }
    if (pathname === WS_PATH) {
      wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
    } else if (pathname === PROGRESS_WS_PATH) {
      progressWss.handleUpgrade(req, socket, head, ws => progressWss.emit('connection', ws, req));
    } else {
      socket.destroy();
    }
  });

  await emit('server', { op: 'start', port: opts.port, pid: process.pid });
  console.log(`[dbgserver] listening on http://${opts.host}:${opts.port}`);
  console.log(`[dbgserver] ws://${opts.host}:${opts.port}${WS_PATH}`);
  console.log(`[dbgserver] progress ws://${opts.host}:${opts.port}${PROGRESS_WS_PATH}`);
  console.log(`[dbgserver] dbg dir: ${dbgDir}`);

  let shutdown = async () => {
    await emit('server', { op: 'stop' }).catch(() => {});
    wss.close();
    progressWss.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch(err => {
  console.error('[dbgserver] fatal', err);
  process.exit(1);
});
