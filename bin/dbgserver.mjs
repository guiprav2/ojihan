#!/usr/bin/env node
/**
 * Ojihan debug bridge: HTTP + WebSocket for the browser client,
 * host-filesystem RPC + NDJSON event log for an external LLM harness.
 *
 * Layout (default: <project>/.ojihan-dbg/):
 *   meta.json          port, pid, clientConnected, startedAt
 *   events.ndjson      append-only event stream (player chat, client lifecycle, rpc)
 *   rpc/req-<id>.json  harness → server → browser
 *   rpc/res-<id>.json  browser → server → harness
 *
 * The harness can also skip the files and POST /rpc directly:
 *   curl -s localhost:8783/rpc -H 'content-type: application/json' \
 *     -d '{"op":"chat.say","args":{"from":"cindy","text":"Welcome home, Master."}}'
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
import { spawn } from 'node:child_process';
import os from 'node:os';

let __dirname = path.dirname(fileURLToPath(import.meta.url));
let PROJECT_ROOT = path.resolve(__dirname, '..');
let WS_PATH = '/ojihan';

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
Browser:     ws://<host>:<port>${WS_PATH}
  Auth is bind-to-loopback + Origin allowlist (localhost / *.localhost / 127.0.0.1).
`);
}

let writeJsonAtomic = async (file, obj) => {
  let tmp = file + '.tmp.' + process.pid + '.' + crypto.randomUUID();
  await fs.writeFile(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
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
  /** @type {Map<string, { resolve: Function, reject: Function, timer: NodeJS.Timeout }>} */
  let pending = new Map();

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
      // Picture candidates (the new-game portrait, phone photos): POST /portrait {prompt, n: 1|2|4, refs?: [data URL] (up to 2; ref: one)} → {images: [data URLs]}.
      // With ref (the player's portrait) it is an image edit, so the photo shows the same person.
      // Runs the OLTR image generator on the host (OJIHAN_IMAGE_EDIT), so the API key never reaches the page.
      if (url.pathname === '/portrait' && req.method === 'POST') {
        if (!allowedOrigin(req.headers.origin)) return json(401, { error: 'unauthorized' });
        let body = JSON.parse((await readBody(req)) || '{}');
        let n = [1, 2, 4].includes(Number(body.n)) ? Number(body.n) : 1;
        let prompt = String(body.prompt || '').slice(0, 4000);
        if (!prompt.trim()) return json(400, { error: 'prompt required' });
        let gen = process.env.OJIHAN_IMAGE_EDIT || path.join(os.homedir(), '.claude/skills/image-edit/edit.mjs');
        let out = await fs.mkdtemp(path.join(os.tmpdir(), 'ojihan-pick-'));
        let refArgs = [];
        for (let [i, ref] of [...[].concat(body.refs || []), ...(body.ref ? [body.ref] : [])].slice(0, 2).entries()) {
          let m = /^data:image\/(png|jpe?g|webp);base64,(.+)$/s.exec(String(ref || ''));
          if (!m) continue;
          let refFile = path.join(out, `ref${i}.` + m[1].replace('jpeg', 'jpg'));
          await fs.writeFile(refFile, Buffer.from(m[2], 'base64'));
          refArgs.push('--ref', refFile);
        }
        let child = spawn('node', [gen, '--prompt', prompt, '--n', String(n), ...refArgs, '--upsample', '--set', 'steps=12', '--set', 'width=576', '--set', 'height=768', '--out', path.join(out, 'gen'), '--retries', '3'], { stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', b => (stdout += b));
        child.stderr.on('data', b => (stderr += b));
        let code = await new Promise(r => child.on('close', r));
        let files = [];
        try {
          files = JSON.parse(stdout.trim().split('\n').at(-1)).files || [];
        } catch {}
        await emit('portrait', { op: 'generate', n, refs: refArgs.length / 2, prompt, ok: code === 0 && files.length > 0 });
        if (code !== 0 || !files.length) return json(502, { error: 'generation failed: ' + stderr.trim().split('\n').at(-1) });
        let mime = f => ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' })[path.extname(f).toLowerCase()] || 'image/webp';
        let images = await Promise.all(files.map(async f => `data:${mime(f)};base64,${(await fs.readFile(f)).toString('base64')}`));
        await fs.copyFile(path.join(out, 'gen', 'last-response.json'), path.join(dbgDir, 'oltr-last-response.json')).catch(() => {}); // what OLTR actually ran, for debugging
        await fs.rm(out, { recursive: true, force: true }).catch(() => {});
        return json(200, { images });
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
  let wss = new WebSocketServer({ server, path: WS_PATH, maxPayload: 512 * 1024 * 1024 });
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

  await emit('server', { op: 'start', port: opts.port, pid: process.pid });
  console.log(`[dbgserver] listening on http://${opts.host}:${opts.port}`);
  console.log(`[dbgserver] ws://${opts.host}:${opts.port}${WS_PATH}`);
  console.log(`[dbgserver] dbg dir: ${dbgDir}`);

  let shutdown = async () => {
    await emit('server', { op: 'stop' }).catch(() => {});
    wss.close();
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
