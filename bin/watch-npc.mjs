#!/usr/bin/env node
/**
 * Host-side NPC monitor for the meta-NPC (Ojihan), after tehboxen's bin/watch-npc.mjs.
 *
 * Tails `.ojihan-dbg/events.ndjson` for state machine wakes forwarded by the
 * page (other/npc-events.js → dbgclient) and prints one line per wake:
 *
 *   ACTION_REQUIRED: {"type":"npc_state_due","npc","state","reason","location","phone_attention","at","token","wallet","has?","known","kind"}
 *
 * wallet (yen) and has (their things) come from their profile.
 *
 * reason is `start` (cold start: fan out to the state that fits the time of
 * day), `duration` (the state's duration elapsed: reconsider) or `until` (a
 * deadline set with npc.setState until). Read the NPC's profile (npc.get), pick
 * a transition from the current state's `transitions`, and apply it with
 * npc.setState; re-enter the same state to stay and be woken again. Chat only
 * when the new state gives a reason to (texting him, turning up where he is…).
 *
 * Usage: node bin/watch-npc.mjs
 * Env:   OJIHAN_DBG (default <project>/.ojihan-dbg), WATCH_NPC_STATE
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

let ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let DBG = process.env.OJIHAN_DBG || path.join(ROOT, '.ojihan-dbg');
let EVENTS = path.join(DBG, 'events.ndjson');
let STATE_PATH = process.env.WATCH_NPC_STATE || path.join(DBG, 'watch-npc-state.json');

let state = { offset: 0, seen: {} };

async function loadState() {
  try {
    let j = JSON.parse(await fsp.readFile(STATE_PATH, 'utf8'));
    state.offset = Number(j.offset) || 0;
    state.seen = j.seen && typeof j.seen === 'object' ? j.seen : {};
  } catch {
    state.offset = (await fsp.stat(EVENTS).catch(() => null))?.size || 0;
  }
}

async function saveState() {
  let tmp = STATE_PATH + '.' + process.pid + '.' + randomUUID() + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2));
  await fsp.rename(tmp, STATE_PATH);
}

let PORT = Number(process.env.OJIHAN_DBG_PORT || 8783);
async function rpc(op, args) {
  try {
    let res = await fetch(`http://127.0.0.1:${PORT}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, args, timeoutMs: 4000 }), signal: AbortSignal.timeout(5000) });
    let out = await res.json();
    return out.ok ? out.result : null;
  } catch {
    return null;
  }
}

/** Their wallet (yen) and what they carry, so the meta-NPC can decide how generous they can be. */
async function belongings(npc) {
  let p = await rpc('npc.get', { key: npc });
  if (!p) return {};
  return { wallet: p.wallet ?? 0, ...(p.has?.length ? { has: p.has } : {}), known: !!p.known, kind: p.kind };
}

async function onEvent(ev) {
  if (ev.op !== 'state_due' || (ev.type !== 'npc' && ev.type !== 'state_due') || !ev.token) return;
  if (state.seen[ev.token]) return; // several tabs, or a replay
  state.seen[ev.token] = true;
  let keys = Object.keys(state.seen);
  if (keys.length > 2000) for (let k of keys.slice(0, keys.length - 1500)) delete state.seen[k];
  let { npc, state: st, reason, location, phone_attention, at, token } = ev;
  let extra = await belongings(npc);
  console.log('ACTION_REQUIRED: ' + JSON.stringify({ type: 'npc_state_due', npc, state: st, reason, location, phone_attention, at, token, ...extra }));
}

async function readNewEvents() {
  let fh = await fsp.open(EVENTS, 'r').catch(() => null);
  if (!fh) return;
  try {
    let { size } = await fh.stat();
    if (size < state.offset) state.offset = 0;
    if (size === state.offset) return;
    let buf = Buffer.alloc(size - state.offset);
    await fh.read(buf, 0, buf.length, state.offset);
    let text = buf.toString('utf8');
    let end = text.lastIndexOf('\n');
    if (end < 0) return;
    state.offset += Buffer.byteLength(text.slice(0, end + 1));
    for (let line of text.slice(0, end).split('\n')) {
      if (!line.trim()) continue;
      try {
        await onEvent(JSON.parse(line));
      } catch {}
    }
    await saveState();
  } finally {
    await fh.close();
  }
}

await fsp.mkdir(DBG, { recursive: true });
if (!fs.existsSync(EVENTS)) await fsp.writeFile(EVENTS, '', 'utf8');
await loadState();
await saveState();
console.error('[watch-npc] watching', EVENTS);
// One pass at a time: overlapping passes would read the same bytes and advance the offset twice, skipping events.
let reading = false;
setInterval(() => {
  if (reading) return;
  reading = true;
  readNewEvents()
    .catch(err => console.error('[watch-npc]', err.message || err))
    .finally(() => (reading = false));
}, 250);
