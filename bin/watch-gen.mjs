#!/usr/bin/env node
/**
 * Persistent monitor for Ojihan image generation requests.
 *
 * The game's image jobs are normally answered automatically by bin/comfy-bridge.mjs
 * (ComfyUI). This monitor is kept for debugging and for manual harness setups.
 *
 * Tails `.ojihan-dbg/events.ndjson` and prints one line per wake:
 *
 *   ACTION_REQUIRED: {"type":"gen_request","id","kind","n","aspect","prompt","refs","at"}
 *     Generate with the image backend (text-to-image when refs is empty; image edit when refs has paths).
 *     Then answer (repeat raw POSTs until n images, or one JSON with all):
 *       curl --data-binary @out.png -H 'content-type: image/png' \
 *         'http://127.0.0.1:8783/gen/respond?id=<id>'
 *       curl -X POST -H 'content-type: application/json' \
 *         -d '{"images":["data:image/png;base64,..."]}' \
 *         'http://127.0.0.1:8783/gen/respond?id=<id>'
 *     Or report failure:
 *       curl -X POST 'http://127.0.0.1:8783/gen/fail?id=<id>&error=<short reason>'
 *
 * Usage:  node bin/watch-gen.mjs
 * Env:    OJIHAN_DBG, WATCH_GEN_STATE, OJIHAN_DBG_PORT
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

let ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let DBG = process.env.OJIHAN_DBG || path.join(ROOT, '.ojihan-dbg');
let EVENTS = path.join(DBG, 'events.ndjson');
let STATE_PATH = process.env.WATCH_GEN_STATE || path.join(DBG, 'watch-gen-state.json');
let PORT = Number(process.env.OJIHAN_DBG_PORT || 8783);

/** @type {{ offset: number, answered: Record<string, true> }} */
let state = { offset: 0, answered: {} };

let wake = obj => console.log('ACTION_REQUIRED: ' + JSON.stringify(obj));

async function loadState() {
  try {
    let j = JSON.parse(await fsp.readFile(STATE_PATH, 'utf8'));
    state.offset = Number(j.offset) || 0;
    state.answered = j.answered && typeof j.answered === 'object' ? j.answered : {};
  } catch {
    state.offset = (await fsp.stat(EVENTS).catch(() => null))?.size || 0;
  }
}

async function saveState() {
  let tmp = STATE_PATH + '.' + process.pid + '.' + randomUUID() + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2));
  await fsp.rename(tmp, STATE_PATH);
}

function once(key) {
  if (state.answered[key]) return false;
  state.answered[key] = true;
  let keys = Object.keys(state.answered);
  if (keys.length > 2000) for (let k of keys.slice(0, keys.length - 1500)) delete state.answered[k];
  return true;
}

function onEvent(ev) {
  if (ev.type === 'gen' && ev.op === 'request') {
    if (!ev.id || !once('gen|' + ev.id)) return;
    wake({
      type: 'gen_request',
      id: ev.id,
      kind: ev.kind || 'portrait',
      n: ev.n || 1,
      aspect: ev.aspect || '2:3',
      prompt: ev.prompt || '',
      refs: ev.refs || [],
      at: ev.at || new Date(ev.ts).toISOString(),
      respond: `http://127.0.0.1:${PORT}/gen/respond?id=${ev.id}`,
      fail: `http://127.0.0.1:${PORT}/gen/fail?id=${ev.id}`,
    });
  }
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
        onEvent(JSON.parse(line));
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
console.error('[watch-gen] watching', EVENTS);
setInterval(() => readNewEvents().catch(err => console.error('[watch-gen]', err.message || err)), 250);
