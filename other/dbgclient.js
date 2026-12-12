/**
 * Browser side of the debug bridge (see bin/dbgserver.mjs).
 *
 * Connects to the local dbgserver, forwards game events (player chat, client
 * lifecycle) and runs RPC ops from the LLM harness by calling controller actions (life.*, phone.*, wallet.*, closet.*, diary.*).
 * Only starts on local hosts (localhost, 127.0.0.1, *.localhost), so a deployed
 * build never probes the player's loopback.
 *
 * Optional overrides: ?dbgHost= / ?dbgPort=, or localStorage ojihanDbgHost / Port.
 */

let DEFAULT_PORT = 8783;
let WS_PATH = '/ojihan';

let started = false;
let ws = null;
let authenticated = false;
let reconnectTimer = null;
let backoffMs = 1500;
let connecting = false;
let cfg = { host: '127.0.0.1', port: DEFAULT_PORT };
/** Events sent while offline, flushed on the next hello. */
let outbox = [];

function readConfig() {
  let host = '127.0.0.1';
  let port = DEFAULT_PORT;
  try {
    let q = new URLSearchParams(location.search || '');
    if (q.get('dbgHost')) host = q.get('dbgHost');
    if (q.get('dbgPort')) port = Number(q.get('dbgPort')) || port;
  } catch {}
  try {
    host = localStorage.getItem('ojihanDbgHost') || host;
    port = Number(localStorage.getItem('ojihanDbgPort')) || port;
  } catch {}
  return { host, port };
}

export function isLocalHost() {
  let h = location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.localhost');
}

function send(obj) {
  if (ws && authenticated && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
    return true;
  }
  return false;
}

/** Emit a game event to events.ndjson (queued while offline). */
export function emitEvent(eventType, op, extra = {}) {
  let msg = { type: 'event', eventType, op, extra };
  if (!send(msg) && started) {
    outbox.push(msg);
    if (outbox.length > 200) outbox.shift();
  }
}

/** RPC op → game controller action ("controller.action"). Args are passed through as one object. */
let OPS = {
  'state.get': 'life.snapshot',
  'game.set': 'life.setMeta',
  'game.reset': 'life.reset',
  'game.setup': 'life.getSetup',
  'game.brief': 'life.getBrief',
  'game.setupDone': 'life.setupDone',
  'game.setupProgress': 'life.setupProgress',
  'time.advance': 'life.advance',
  'player.set': 'life.setPlayer',
  'player.stats': 'life.stats',
  'player.wake': 'life.wake',
  'player.setRef': 'life.setPlayerRef',
  'player.setBody': 'life.setPlayerBody',
  'chat.say': 'life.say',
  'chat.typing': 'life.setTyping',
  'chat.replies': 'life.replies',
  'chat.clear': 'life.clearChat',
  'npc.create': 'life.create',
  'npc.meet': 'life.meet',
  'npc.learn': 'life.learn',
  'npc.remember': 'life.remember',
  'npc.feel': 'life.feel',
  'npc.setRef': 'life.setRef',
  'npc.card': 'life.card',
  'places.list': 'life.placesList',
  'events.post': 'life.postEvent',
  'events.clear': 'life.clearEvent',
  'plan.add': 'life.addPlan',
  'plan.done': 'life.donePlan',
  'plan.list': 'life.plansList',
  'scene.fade': 'life.fade',
  'money.state': 'wallet.snapshot',
  'money.pay': 'wallet.pay',
  'money.spend': 'wallet.spend',
  'money.ledger': 'wallet.history',
  'phone.add': 'phone.add',
  'phone.say': 'phone.say',
  'phone.typing': 'phone.typing',
  'phone.thread': 'phone.history',
  'phone.date': 'phone.book',
  'phone.cancelDate': 'phone.cancelDate',
  'phone.dates': 'phone.dates',
  'bag.add': 'closet.add',
  'bag.use': 'closet.use',
  'bag.answer': 'closet.answer',
  'bag.describe': 'closet.describe',
  'shop.list': 'shop.list',
  'shop.price': 'shop.price',
  'shop.stock': 'shop.stock',
  'shop.unstock': 'shop.unstock',
  'closet.addOutfit': 'closet.addOutfit',
  'closet.wear': 'closet.wearBy',
  'closet.catalog': 'closet.catalog',
  'closet.outfit': 'closet.outfit',
  'closet.gift': 'closet.gift',
  'diary.write': 'diary.write',
  'diary.goal': 'diary.goal',
};

/** Leases the harness holds, dropped when the bridge disconnects. */
let ACTOR = 'harness';

let requireLease = (args, op) => {
  if (!args?.lease?.id) throw Object.assign(new Error(op + ' requires args.lease from vfs.lock (or use vfs.put / vfs.yaml.*)'), { code: 'ELOCK_REQUIRED' });
  return args.lease;
};

/** Ops run directly against the VFS / NPC modules. */
let DIRECT = {
  // Raw VFS, tehboxen-style: lock, then pass the lease to read/write/append/remove.
  'vfs.lock': async (a, { vfs }) => ({ lease: await vfs.lock(a.path, { mode: a.mode || 'w', timeoutMs: a.timeoutMs, ttlMs: a.ttlMs, actor: ACTOR }) }),
  'vfs.unlock': async (a, { vfs }) => ({ ok: await vfs.unlock(a.lease || a.id) }),
  'vfs.renew': async (a, { vfs }) => ({ lease: await vfs.renew(requireLease(a, 'vfs.renew'), { ttlMs: a.ttlMs }) }),
  'vfs.locks': async (a, { vfs }) => ({ locks: await vfs.listLocks() }),
  'vfs.read': async (a, { vfs }) => {
    let text = await vfs.read(a.path, { lease: a.lease });
    return { path: a.path, text, exists: text != null };
  },
  'vfs.write': async (a, { vfs }) => (await vfs.write(a.path, String(a.text ?? ''), { lease: requireLease(a, 'vfs.write') }), { ok: true }),
  'vfs.append': async (a, { vfs }) => (await vfs.append(a.path, String(a.text ?? ''), { lease: requireLease(a, 'vfs.append') }), { ok: true }),
  'vfs.remove': async (a, { vfs }) => (await vfs.remove(a.path, { lease: requireLease(a, 'vfs.remove') }), { ok: true }),
  // One-shot write under a short lock (whole-file replace).
  'vfs.put': async (a, { vfs }) => (await vfs.withLock(a.path, lease => vfs.write(a.path, String(a.text ?? ''), { lease }), { actor: ACTOR }), { ok: true }),
  // Binary files as base64 (chat photos/videos). The bridge's /vfs/upload and /vfs/download wrap these.
  'vfs.putBlob': async (a, { vfs }) => {
    let bytes = Uint8Array.from(atob(String(a.base64 || '')), c => c.charCodeAt(0));
    let blob = new Blob([bytes], { type: a.mime || 'application/octet-stream' });
    await vfs.withLock(a.path, lease => vfs.writeBlob(a.path, blob, { lease }), { actor: ACTOR });
    return { ok: true, path: a.path, size: blob.size, type: blob.type };
  },
  'vfs.getBlob': async (a, { vfs }) => {
    let blob = await vfs.readBlob(a.path);
    if (!blob) throw Object.assign(new Error('No such file: ' + a.path), { code: 'ENOENT' });
    let bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return { path: a.path, type: blob.type, size: blob.size, base64: btoa(bin) };
  },
  'vfs.list': async (a, { vfs }) => ({ paths: await vfs.list(a.path || a.prefix || '') }),
  'vfs.readdir': async (a, { vfs }) => ({ entries: await vfs.readdir(a.path || '') }),
  'vfs.exists': async (a, { vfs }) => ({ exists: await vfs.exists(a.path) }),
  'vfs.stat': async (a, { vfs }) => ({ stat: await vfs.getStat(a.path) }),
  // Parsed YAML, each under its own short lock.
  'vfs.yaml.read': async (a, { yaml }) => ({ data: await yaml.readYaml(a.path, a.fallback ?? null) }),
  'vfs.yaml.write': async (a, { yaml }) => (await yaml.writeYaml(a.path, a.data, { actor: ACTOR }), { ok: true }),
  'vfs.yaml.append': async (a, { yaml }) => (await yaml.appendYamlItem(a.path, a.item, { actor: ACTOR }), { ok: true }),

  // NPCs (npcs/<id>/profile.yaml, npcs/<id>/memories.yaml).
  'npc.list': async (a, { npc }) =>
    (await npc.listNpcs()).map(p => ({ key: p.key, name: p.name, full_name: p.full_name, kind: p.kind, role: p.role, known: !!p.known, look: p.look || '', state: p.runtime?.state, location: p.runtime?.location ?? null, wallet: p.wallet ?? 0 })),
  'npc.memories': async (a, { npc }) => (await npc.memories(a.key || a.id)).slice(-(Number(a.limit) || 50)),
  'npc.get': async (a, { npc }) => npc.loadProfile((a.key || a.id)),
  'npc.setState': async (a, { npc }) => {
    let r = await npc.setNpcState(a.key || a.id, a.state, a);
    await globalThis.post?.('life.refresh');
    return r;
  },
  'npc.move': async (a, { npc }) => {
    let r = await npc.patchRuntime(a.key || a.id, { location: a.location ?? null });
    await globalThis.post?.('life.refresh');
    return r;
  },
  'npc.patch': async (a, { npc }) => {
    if (a.profile) await npc.patchProfile((a.key || a.id), a.profile);
    return a.runtime ? npc.patchRuntime((a.key || a.id), a.runtime) : npc.loadProfile((a.key || a.id));
  },
  'npc.remove': async (a, { npc }) => (await npc.removeNpc((a.key || a.id)), { ok: true }),
  'npc.events': async (a, { yaml }) => (await yaml.readList('var/npc_events.yaml')).slice(-(Number(a.limit) || 20)),
};

let mods = null;
let loadMods = async () =>
  (mods ||= Object.fromEntries(await Promise.all([['vfs', './vfs.js'], ['yaml', './yaml.js'], ['npc', './npc.js']].map(async ([k, p]) => [k, await import(p)]))));

async function runOp(op, args) {
  if (op === 'ping') return { pong: true, ts: Date.now() };
  if (op === 'ops') return ['ping', 'ops', 'eval', ...Object.keys(OPS), ...Object.keys(DIRECT)];
  if (op === 'eval') {
    let AsyncFn = Object.getPrototypeOf(async function () {}).constructor;
    let m = await loadMods();
    let fn = new AsyncFn('args', 'state', 'post', 'vfs', 'yaml', 'npc', String(args.body || args.code || ''));
    let value = await fn(args.args || {}, globalThis.state, globalThis.post, m.vfs, m.yaml, m.npc);
    globalThis.d?.update?.();
    return { value };
  }
  if (DIRECT[op]) return DIRECT[op](args, await loadMods());
  let action = OPS[op];
  if (!action) throw Object.assign(new Error('unknown_op: ' + op), { code: 'unknown_op' });
  return await globalThis.post(action, args);
}

async function handleRpc(msg) {
  try {
    let result = await runOp(msg.op, msg.args || {});
    // Results go over JSON; drop reactive proxies and undefined.
    send({ type: 'rpc_result', id: msg.id, result: result === undefined ? null : JSON.parse(JSON.stringify(result)) });
  } catch (err) {
    send({ type: 'rpc_error', id: msg.id, error: (typeof err?.code === 'string' && err.code) || err?.message || String(err) });
  }
}

function setLinked(on) {
  globalThis.post?.('life.setLinked', on).catch?.(() => {});
}

function scheduleReconnect() {
  if (!started || reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, backoffMs);
  backoffMs = Math.min(backoffMs * 1.5, 15000);
}

async function probe() {
  try {
    let res = await fetch(`http://${cfg.host}:${cfg.port}/health`, { cache: 'no-store', mode: 'cors' });
    return res.ok && (await res.json())?.ok;
  } catch {
    return false;
  }
}

async function connect() {
  if (!started || connecting) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  connecting = true;
  try {
    cfg = readConfig();
    if (!(await probe())) return scheduleReconnect();
    let socket = new WebSocket(`ws://${cfg.host}:${cfg.port}${WS_PATH}`);
    ws = socket;
    socket.addEventListener('message', ev => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.type === 'hello') {
        authenticated = true;
        backoffMs = 1500;
        console.info('[dbgclient] connected to dbgserver', cfg.host + ':' + cfg.port);
        let f = globalThis.state?.life || {};
        send({ type: 'event', eventType: 'client', op: 'ready', extra: { messages: f.count || 0, save: f.save || '', save_name: f.saveName || '' } });
        for (let m of outbox.splice(0)) send(m);
        setLinked(true);
        return;
      }
      if (msg.type === 'rpc') handleRpc(msg);
    });
    socket.addEventListener('close', () => {
      if (ws === socket) ws = null;
      let was = authenticated;
      authenticated = false;
      // A crashed harness must not leave the VFS locked.
      loadMods().then(m => m.vfs.unlockAll(ACTOR)).catch(() => {});
      if (was) setLinked(false);
      scheduleReconnect();
    });
  } catch {
    scheduleReconnect();
  } finally {
    connecting = false;
  }
}

/** Start the bridge. Safe to call more than once; a no-op off local hosts. */
export function startDbgClient() {
  if (started || !isLocalHost()) return false;
  started = true;
  connect();
  return true;
}

export function isDbgConnected() {
  return !!(authenticated && ws && ws.readyState === WebSocket.OPEN);
}
