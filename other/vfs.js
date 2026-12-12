/**
 * Game VFS, ported from tehboxen's other/vfs.js.
 *
 * A flat path → text store in IndexedDB (localforage), with implicit
 * directories, per-path stats (kind, size, mtime), change events, and
 * tehboxen's lease locks: writes need a lease from lock()/withLock(), reads
 * may pass one. Leases live in the store, so several tabs share them.
 *
 * Files are text (YAML, see other/yaml.js) or Blobs (chat photos and videos,
 * via writeBlob/readBlob). Dropped from tehboxen: users/groups/permissions,
 * inodes and hardlinks, symlinks, boxes.
 */
import localforage from 'https://cdn.jsdelivr.net/npm/localforage@1.10.0/+esm';

let STAT_PREFIX = '__ojihan_stat__/';
let LOCKS_KEY = '__ojihan_locks__';
export let DEFAULT_LOCK_TIMEOUT_MS = 5000;
export let DEFAULT_LOCK_TTL_MS = 30000;

// Every saved game has its own IndexedDB database (see other/saves.js): `ojihan-save-<id>`.
export let dbName = id => 'ojihan-save-' + id;

let saveId = null;
let store = null;
let listeners = new Set();
let ready = null;
let lockChain = Promise.resolve();
let channel = null;

/**
 * Point the VFS at one saved game. Call before any other VFS call (the game pages
 * do it first thing in life.init, from ?save=<id>). Switching again later
 * drops listeners' assumptions, so pages switch saves with a full page load.
 */
export function useSave(id) {
  id = String(id || '').trim();
  if (!id) throw new Error('vfs.useSave: save id required');
  if (id === saveId) return;
  saveId = id;
  store = localforage.createInstance({ name: dbName(id), storeName: 'files' });
  ready = null;
  channel?.close();
  channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('ojihan-vfs-' + id) : null;
  if (channel) channel.onmessage = ev => notify(ev.data.type, ev.data.path, false);
}

export let currentSave = () => saveId;

/** Delete a save's whole database. */
export async function dropSave(id) {
  await localforage.dropInstance({ name: dbName(id) });
}

export function normalize(path) {
  let parts = [];
  for (let part of String(path || '').replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

let isReserved = key => key === LOCKS_KEY || key.startsWith(STAT_PREFIX);

export function ensureReady() {
  if (!store) throw new Error('vfs: no save selected (vfs.useSave)');
  ready ||= store.ready();
  return ready;
}

function emit(type, path) {
  notify(type, path, true);
}

function notify(type, path, local) {
  if (local) channel?.postMessage({ type, path });
  for (let fn of listeners) {
    try {
      fn({ type, path, local });
    } catch (err) {
      console.warn('[vfs] listener', err);
    }
  }
}

/** Subscribe to { type: 'write' | 'append' | 'remove', path, local }. local is false for changes made in another tab. */
export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/* ---------------- locks (tehboxen semantics, path keyed) ---------------- */

export class LockTimeoutError extends Error {
  constructor(path, mode) {
    super(`LockTimeout: could not acquire ${mode === 'w' ? 'exclusive' : 'shared'} lock on /${path}`);
    this.code = 'ELOCK_TIMEOUT';
  }
}
export class LockRequiredError extends Error {
  constructor(path, op) {
    super(`LockRequired: ${op} /${path} needs a lease (use vfs.lock / withLock)`);
    this.code = 'ELOCK_REQUIRED';
  }
}
export class LockExpiredError extends Error {
  constructor(path, op) {
    super(`LockExpired: lease for /${path} is missing or expired during ${op}; re-lock and re-read before writing`);
    this.code = 'ELOCK_EXPIRED';
  }
}

let live = (holders, now = Date.now()) => (holders || []).filter(h => h.expiresAt > now);

async function runLockOp(fn) {
  let prev = lockChain;
  let release;
  lockChain = new Promise(r => (release = r));
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
  }
}

/** Acquire a shared ('r') or exclusive ('w') lease. Waits up to timeoutMs. */
export async function lock(path, opts = {}) {
  await ensureReady();
  let key = normalize(path);
  if (!key) throw new Error('lock: empty path');
  let mode = String(opts.mode || 'w').startsWith('r') ? 'r' : 'w';
  let ttlMs = Number(opts.ttlMs ?? DEFAULT_LOCK_TTL_MS);
  let deadline = Date.now() + Number(opts.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS);
  let actor = String(opts.actor || 'anonymous');
  while (true) {
    let lease = await runLockOp(async () => {
      let table = (await store.getItem(LOCKS_KEY)) || {};
      let holders = live(table[key]);
      let ok = !holders.length || (mode === 'r' && holders.every(h => h.mode === 'r'));
      if (!ok) return null;
      let holder = { id: 'l-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10), path: key, mode, actor, expiresAt: Date.now() + ttlMs };
      table[key] = [...holders, holder];
      await store.setItem(LOCKS_KEY, table);
      return holder;
    });
    if (lease) return lease;
    if (Date.now() >= deadline) throw new LockTimeoutError(key, mode);
    await new Promise(r => setTimeout(r, 25));
  }
}

export async function renew(lease, opts = {}) {
  await ensureReady();
  return runLockOp(async () => {
    let table = (await store.getItem(LOCKS_KEY)) || {};
    let h = live(table[lease?.path]).find(x => x.id === lease?.id);
    if (!h) throw new LockExpiredError(lease?.path, 'renew');
    h.expiresAt = Date.now() + Number(opts.ttlMs ?? DEFAULT_LOCK_TTL_MS);
    table[lease.path] = live(table[lease.path]).map(x => (x.id === h.id ? h : x));
    await store.setItem(LOCKS_KEY, table);
    return { ...h };
  });
}

export async function unlock(leaseOrId) {
  await ensureReady();
  let id = typeof leaseOrId === 'string' ? leaseOrId : leaseOrId?.id;
  return runLockOp(async () => {
    let table = (await store.getItem(LOCKS_KEY)) || {};
    let hit = false;
    for (let [k, holders] of Object.entries(table)) {
      let next = live(holders).filter(h => h.id !== id);
      if (next.length !== (holders || []).length) hit = true;
      if (next.length) table[k] = next;
      else delete table[k];
    }
    await store.setItem(LOCKS_KEY, table);
    return hit;
  });
}

/** Drop every lease held by actor (e.g. a disconnected harness). */
export async function unlockAll(actor) {
  await ensureReady();
  return runLockOp(async () => {
    let table = (await store.getItem(LOCKS_KEY)) || {};
    let n = 0;
    for (let [k, holders] of Object.entries(table)) {
      let next = live(holders).filter(h => h.actor !== actor);
      n += (holders || []).length - next.length;
      if (next.length) table[k] = next;
      else delete table[k];
    }
    await store.setItem(LOCKS_KEY, table);
    return n;
  });
}

export async function listLocks() {
  await ensureReady();
  let table = (await store.getItem(LOCKS_KEY)) || {};
  return Object.values(table).flatMap(h => live(h));
}

async function assertLease(path, lease, need, op) {
  await ensureReady();
  if (!lease) throw new LockRequiredError(path, op);
  let table = (await store.getItem(LOCKS_KEY)) || {};
  let h = live(table[path]).find(x => x.id === lease.id);
  if (!h || (need === 'w' && h.mode !== 'w')) throw new LockExpiredError(path, op);
}

/** Run fn(lease) holding a lease on path, then release it. */
export async function withLock(path, fn, opts = {}) {
  let lease = await lock(path, opts);
  try {
    return await fn(lease);
  } finally {
    await unlock(lease).catch(() => {});
  }
}

/* ---------------- files ---------------- */

async function saveStat(path, stat) {
  if (stat === null) await store.removeItem(STAT_PREFIX + path);
  else await store.setItem(STAT_PREFIX + path, stat);
}

/** Every file path, sorted. */
export async function list(prefix = '') {
  await ensureReady();
  let p = normalize(prefix);
  let keys = (await store.keys()).filter(k => !isReserved(k));
  if (p) keys = keys.filter(k => k === p || k.startsWith(p + '/'));
  return keys.sort();
}

/** Immediate children of a directory: [{ name, kind }]. */
export async function readdir(dir) {
  let p = normalize(dir);
  let out = new Map();
  for (let k of await list(p)) {
    let rest = p ? k.slice(p.length + 1) : k;
    if (!rest) continue;
    let [name, ...more] = rest.split('/');
    out.set(name, more.length ? 'dir' : out.get(name) || 'file');
  }
  return [...out].map(([name, kind]) => ({ name, kind }));
}

export async function read(path, opts = {}) {
  await ensureReady();
  let key = normalize(path);
  if (opts.lease) await assertLease(key, opts.lease, 'r', 'read');
  let v = await store.getItem(key);
  if (v instanceof Blob) throw Object.assign(new Error(`read: /${key} is binary (use readBlob)`), { code: 'EBINARY' });
  return v == null ? null : String(v);
}

/** Store binary data (a Blob or File). Needs a write lease, like write(). */
export async function writeBlob(path, blob, opts = {}) {
  await ensureReady();
  let key = normalize(path);
  await assertLease(key, opts.lease, 'w', 'writeBlob');
  let type = opts.type || blob.type || 'application/octet-stream';
  let body = blob.type === type ? blob : new Blob([blob], { type });
  await store.setItem(key, body);
  await saveStat(key, { kind: 'file', binary: true, type, size: body.size, mtime: new Date().toISOString() });
  emit('write', key);
}

/** A Blob for binary files, or a text/plain Blob for text files; null when missing. */
export async function readBlob(path, opts = {}) {
  await ensureReady();
  let key = normalize(path);
  if (opts.lease) await assertLease(key, opts.lease, 'r', 'readBlob');
  let v = await store.getItem(key);
  if (v == null) return null;
  return v instanceof Blob ? v : new Blob([String(v)], { type: 'text/plain' });
}

export async function write(path, text, opts = {}) {
  await ensureReady();
  let key = normalize(path);
  await assertLease(key, opts.lease, 'w', 'write');
  let body = String(text ?? '');
  await store.setItem(key, body);
  await saveStat(key, { kind: 'file', size: body.length, mtime: new Date().toISOString() });
  emit('write', key);
}

export async function append(path, text, opts = {}) {
  await ensureReady();
  let key = normalize(path);
  await assertLease(key, opts.lease, 'w', 'append');
  let body = ((await store.getItem(key)) || '') + String(text ?? '');
  await store.setItem(key, body);
  await saveStat(key, { kind: 'file', size: body.length, mtime: new Date().toISOString() });
  emit('append', key);
}

export async function remove(path, opts = {}) {
  await ensureReady();
  let key = normalize(path);
  await assertLease(key, opts.lease, 'w', 'remove');
  await store.removeItem(key);
  await saveStat(key, null);
  emit('remove', key);
}

export async function exists(path) {
  await ensureReady();
  let key = normalize(path);
  return (await store.getItem(key)) != null || (await isDirectory(key));
}

export async function isDirectory(path) {
  let key = normalize(path);
  return !key || (await list(key)).some(k => k !== key);
}

export async function getStat(path) {
  await ensureReady();
  let key = normalize(path);
  let st = await store.getItem(STAT_PREFIX + key);
  if (st) return { path: key, ...st };
  if (await isDirectory(key)) return { path: key, kind: 'dir' };
  return null;
}

/** Wipe everything (files, stats, locks). */
export async function clear() {
  await ensureReady();
  let keys = await list();
  await store.clear();
  for (let k of keys) emit('remove', k);
}
