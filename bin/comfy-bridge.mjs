#!/usr/bin/env node
/**
 * ComfyUI bridge for Ojihan.
 *
 * Tails .ojihan-dbg/events.ndjson for `gen/request` events (the same requests
 * bin/watch-gen.mjs prints) and fulfils them with the local ComfyUI server:
 *
 *   no refs  -> comfy-workflows/ojihan-base.json  (SDXL/Danbooru-tag t2i)
 *   refs     -> comfy-workflows/ojihan-edit.json  (Qwen full-sentence edit; 1-3 refs)
 *
 * The two workflows speak different prompt languages on purpose:
 *   base: mostly Danbooru tags, a little natural language (new-game / NPC / player portraits)
 *   edit: full natural-language sentences (phone, mirror, refinements, wardrobe base)
 * Route by refs, matching the game: the tag-style portrait jobs have no refs, and
 * the natural-language scene/edit jobs carry a reference image. Do not translate
 * one prompt style into the other here.
 *
 * It patches the workflow's positive prompt, width/height (about 1.5 MP at the
 * requested aspect), seed, and LoadImage nodes, submits to POST /prompt, waits
 * for /history, then posts each PNG/JPEG to the game's /gen/respond endpoint.
 *
 * Env:
 *   OJIHAN_DBG              default <project>/.ojihan-dbg
 *   OJIHAN_DBG_PORT         default 8783
 *   OJIHAN_COMFY_URL        default http://127.0.0.1:8188
 *   OJIHAN_COMFY_BASE       default comfy-workflows/ojihan-base.json
 *   OJIHAN_COMFY_EDIT       default comfy-workflows/ojihan-edit.json
 *   OJIHAN_COMFY_TIMEOUT_MS default 540000 (9 min; the game allows 10)
 *   OJIHAN_COMFY_STATE      default <dbg>/comfy-bridge-state.json
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

let ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let DBG = process.env.OJIHAN_DBG || path.join(ROOT, '.ojihan-dbg');
let EVENTS = path.join(DBG, 'events.ndjson');
let STATE_PATH = process.env.OJIHAN_COMFY_STATE || path.join(DBG, 'comfy-bridge-state.json');
let DBG_PORT = Number(process.env.OJIHAN_DBG_PORT || 8783);
let DBG_URL = `http://127.0.0.1:${DBG_PORT}`;
let COMFY = (process.env.OJIHAN_COMFY_URL || 'http://127.0.0.1:8188').replace(/\/$/, '');
let BASE_WF = process.env.OJIHAN_COMFY_BASE || path.join(ROOT, 'comfy-workflows', 'ojihan-base.json');
let EDIT_WF = process.env.OJIHAN_COMFY_EDIT || path.join(ROOT, 'comfy-workflows', 'ojihan-edit.json');
let JOB_TIMEOUT_MS = Number(process.env.OJIHAN_COMFY_TIMEOUT_MS || 540000);
let POLL_MS = Number(process.env.OJIHAN_COMFY_POLL_MS || 500);
let CLIENT_ID = randomUUID();

let state = { offset: 0, seen: {} };
let queue = [];
let queued = new Set();
let busy = false;

let log = (...a) => console.log('[comfy]', ...a);
let warn = (...a) => console.error('[comfy]', ...a);
let sleep = ms => new Promise(r => setTimeout(r, ms));

let COMFY_WS = `${COMFY.replace(/^http/, 'ws')}/ws?clientId=${encodeURIComponent(CLIENT_ID)}`;
let comfyWs = null;
let wsReady = null;
let active = null;
let LOADERS = new Set([
  'UNETLoader',
  'UNETLoaderGGUF',
  'CheckpointLoaderSimple',
  'CLIPLoader',
  'VAELoader',
  'LoraLoader',
  'LoraLoaderModelOnly',
  'DiffusionModelLoader',
]);

function modelLabel(node) {
  let i = node?.inputs || {};
  let name = i.ckpt_name || i.unet_name || i.clip_name || i.vae_name || i.lora_name || '';
  return String(name).replace(/\.(safetensors|ckpt|pt|pth|bin|gguf)$/i, '');
}

function connectComfy() {
  if (comfyWs && (comfyWs.readyState === 0 || comfyWs.readyState === 1)) return;
  let ws;
  try { ws = new WebSocket(COMFY_WS); } catch { return; }
  comfyWs = ws;
  wsReady = new Promise(resolve => {
    let done = false;
    let finish = () => { if (done) return; done = true; resolve(); };
    ws.once('open', finish);
    ws.once('error', finish);
    ws.once('close', finish);
    setTimeout(finish, 2500);
  });
  ws.on('message', (data, isBinary) => {
    try { onComfyMessage(data, isBinary); } catch (err) { warn('ComfyUI ws:', err.message || err); }
  });
  ws.on('close', () => {
    if (comfyWs === ws) comfyWs = null;
    setTimeout(connectComfy, 1000).unref?.();
  });
  ws.on('error', () => {});
}

async function ensureComfy() {
  connectComfy();
  if (comfyWs?.readyState === 1) return;
  await wsReady;
}

async function sendProgress(data) {
  if (!data?.id) return;
  try {
    await fetch(`${DBG_URL}/progress`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
  } catch {}
}

function onComfyMessage(data, isBinary) {
  if (!active) return;

  if (isBinary) {
    let buf = Buffer.from(data);
    if (buf.length < 8) return;
    let event = buf.readUInt32BE(0);
    let mime = 'image/jpeg';
    let image = null;
    if (event === 1) {
      // PREVIEW_IMAGE: [event][image type (1 JPEG, 2 PNG)][bytes]
      mime = buf.readUInt32BE(4) === 1 ? 'image/jpeg' : 'image/png';
      image = buf.subarray(8);
    } else if (event === 4) {
      // PREVIEW_IMAGE_WITH_METADATA: [event][metadata length][metadata JSON][bytes]
      let n = buf.readUInt32BE(4);
      let meta = {};
      try { meta = JSON.parse(buf.subarray(8, 8 + n).toString('utf8')); } catch {}
      if (meta.image_type) mime = meta.image_type;
      image = buf.subarray(8 + n);
    }
    if (image?.length) {
      sendProgress({
        id: active.job.id,
        kind: active.job.kind || active.kind,
        run: active.run,
        runs: active.runs,
        phase: 'sampling',
        value: active.value || 0,
        max: active.max || 0,
        preview: `data:${mime};base64,${image.toString('base64')}`,
      });
    }
    return;
  }

  let msg;
  try { msg = JSON.parse(String(data)); } catch { return; }
  let d = msg.data || {};
  if (d.prompt_id) {
    if (!active.promptId) active.promptId = d.prompt_id;
    if (d.prompt_id !== active.promptId) return;
  }
  let base = {
    id: active.job.id,
    kind: active.job.kind || active.kind,
    run: active.run,
    runs: active.runs,
  };

  if (msg.type === 'execution_start') return void sendProgress({ ...base, phase: 'starting' });
  if (msg.type === 'execution_cached') return void sendProgress({ ...base, phase: 'preparing' });

  if (msg.type === 'executing') {
    let node = active.workflow?.[d.node];
    if (!node) return;
    if (LOADERS.has(node.class_type)) return void sendProgress({ ...base, phase: 'loading', model: modelLabel(node), nodeType: node.class_type });
    if (node.class_type === 'KSampler') {
      active.max = Number(node.inputs?.steps) || active.max;
      return void sendProgress({ ...base, phase: 'sampling', value: 0, max: active.max });
    }
    if (/VAEDecode/i.test(node.class_type)) return void sendProgress({ ...base, phase: 'decoding' });
    if (/SaveImage/i.test(node.class_type)) return void sendProgress({ ...base, phase: 'saving' });
    return;
  }

  if (msg.type === 'progress') {
    active.value = Number(d.value) || 0;
    active.max = Number(d.max) || active.max;
    return void sendProgress({ ...base, phase: 'sampling', value: active.value, max: active.max, node: d.node });
  }

  if (msg.type === 'executed') {
    let node = active.workflow?.[d.node];
    if (node && /SaveImage/i.test(node.class_type)) sendProgress({ ...base, phase: 'saving' });
    return;
  }

  if (msg.type === 'execution_success') return void sendProgress({ ...base, phase: 'finalizing' });
  if (msg.type === 'execution_error' || msg.type === 'execution_interrupted') {
    sendProgress({ ...base, phase: 'error', error: msg.type === 'execution_interrupted' ? 'interrupted' : 'execution failed' });
  }
}

async function loadState() {
  try {
    let j = JSON.parse(await fsp.readFile(STATE_PATH, 'utf8'));
    state.offset = Number(j.offset) || 0;
    state.seen = j.seen && typeof j.seen === 'object' ? j.seen : {};
  } catch {
    // First run: only react to requests from now on; pending jobs are scanned separately.
    state.offset = (await fsp.stat(EVENTS).catch(() => null))?.size || 0;
  }
}

async function saveState() {
  let tmp = STATE_PATH + '.' + process.pid + '.' + randomUUID() + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2));
  await fsp.rename(tmp, STATE_PATH);
}

function remember(id) {
  if (state.seen[id]) return false;
  state.seen[id] = true;
  let keys = Object.keys(state.seen);
  if (keys.length > 2000) for (let k of keys.slice(0, keys.length - 1500)) delete state.seen[k];
  return true;
}

/** About 1.5 MP at the requested aspect, kept on multiples of 8 for the VAE. */
function dimensions(aspect) {
  let m = /^(\d+):(\d+)$/.exec(String(aspect || '2:3'));
  let aw = m ? Number(m[1]) : 2;
  let ah = m ? Number(m[2]) : 3;
  if (!aw || !ah) { aw = 2; ah = 3; }
  if (aw === 2 && ah === 3) return [1008, 1512];
  if (aw === 1 && ah === 1) return [1224, 1224];
  let target = 1500000;
  let k = Math.sqrt(target / (aw * ah));
  let round8 = x => Math.max(256, Math.round(x / 8) * 8);
  return [round8(aw * k), round8(ah * k)];
}

function mimeFor(file) {
  let ext = path.extname(file).toLowerCase();
  return ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
}

async function uploadBytes(buf, ext = '.png', mime = 'image/png') {
  let name = `ojihan_${Date.now()}_${randomUUID().slice(0, 8)}${ext}`;
  let form = new FormData();
  form.append('image', new Blob([buf], { type: mime }), name);
  form.append('overwrite', 'true');
  let res = await fetch(`${COMFY}/upload/image`, { method: 'POST', body: form });
  if (!res.ok) throw new Error(`ComfyUI upload failed: HTTP ${res.status}`);
  let j = await res.json();
  if (!j?.name) throw new Error('ComfyUI upload returned no name');
  return j.subfolder ? `${j.subfolder}/${j.name}` : j.name;
}

async function uploadRef(file) {
  return uploadBytes(await fsp.readFile(file), path.extname(file) || '.png', mimeFor(file));
}

async function uploadRefs(refs, fromVfs = false) {
  let out = [];
  for (let ref of refs) {
    if (fromVfs) {
      let f = await fetchVfs(ref);
      out.push(await uploadBytes(f.buffer, path.extname(ref) || '.png', f.mime));
    } else {
      out.push(await uploadRef(ref));
    }
  }
  return out;
}

async function fetchVfs(vfsPath) {
  let res = await fetch(`${DBG_URL}/vfs/download?path=${encodeURIComponent(vfsPath)}`);
  if (!res.ok) throw new Error(`VFS download failed for ${vfsPath}: HTTP ${res.status}`);
  return { buffer: Buffer.from(await res.arrayBuffer()), mime: res.headers.get('content-type') || 'image/png' };
}

async function rpc(op, args = {}) {
  let res = await fetch(`${DBG_URL}/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ op, args, timeoutMs: 60000 }),
  });
  let out = await res.json().catch(() => ({}));
  if (!res.ok || !out.ok) throw new Error(`${op}: ${out.error || 'HTTP ' + res.status}`);
  return out.result;
}

function bodyPrompt(appearance) {
  return [
    `Same young adult as the reference — same face, hair, eyes, beauty marks, slim androgynous proportions.`,
    `Full-body standing portrait facing the viewer on a soft neutral studio backdrop.`,
    `He wears only a simple black bra and matching black panties — nothing else: no stockings, shoes, jewellery, outer clothes; bare arms and bare legs.`,
    String(appearance || '').trim(),
    'Japanese TV anime still, 2010s broadcast cel look, clear linework.',
  ].filter(Boolean).join(' ');
}

/** Patch prompt, size, seed, and reference images by node class, not by hardcoded node ids. */
function patchWorkflow(wf, { prompt, width, height, seed, refs = [] }) {
  let entries = Object.entries(wf);
  let sampler = entries.find(([, v]) => v?.class_type === 'KSampler')?.[1];
  let latent = entries.find(([, v]) => v?.class_type === 'EmptyLatentImage' || v?.class_type === 'EmptySD3LatentImage')?.[1];
  if (!sampler) throw new Error('workflow has no KSampler');
  if (!latent) throw new Error('workflow has no EmptyLatentImage');

  let posId = sampler.inputs?.positive?.[0];
  let pos = posId != null ? wf[posId] : null;
  if (!pos) throw new Error('workflow has no positive conditioning');

  let isQwenEdit = pos.class_type === 'TextEncodeQwenImageEditPlus' || pos.class_type === 'TextEncodeQwenImageEdit';
  if (isQwenEdit) {
    pos.inputs.prompt = prompt;
    let slots = [];
    for (let i = 1; i <= 3; i++) {
      let ref = pos.inputs?.['image' + i];
      if (Array.isArray(ref) && ref[0] != null && wf[ref[0]]) slots.push({ key: 'image' + i, id: String(ref[0]) });
    }
    if (pos.inputs?.image && Array.isArray(pos.inputs.image) && wf[pos.inputs.image[0]]) {
      slots.push({ key: 'image', id: String(pos.inputs.image[0]) });
    }
    if (refs.length > slots.length) throw new Error(`workflow has ${slots.length} image inputs but ${refs.length} refs`);
    for (let i = 0; i < slots.length; i++) {
      if (i < refs.length) {
        let node = wf[slots[i].id];
        if (!node || node.class_type !== 'LoadImage') throw new Error(`image input ${slots[i].key} is not a LoadImage node`);
        node.inputs.image = refs[i];
      } else {
        delete pos.inputs[slots[i].key];
      }
    }
  } else {
    pos.inputs.text = prompt;
  }

  // Drop LoadImage nodes that are no longer referenced.
  let referenced = new Set();
  for (let v of Object.values(wf)) {
    for (let val of Object.values(v.inputs || {})) {
      if (Array.isArray(val) && val.length === 2 && typeof val[0] === 'string') referenced.add(val[0]);
    }
  }
  for (let [id, v] of Object.entries(wf)) {
    if (v.class_type === 'LoadImage' && !referenced.has(id)) delete wf[id];
  }

  latent.inputs.width = width;
  latent.inputs.height = height;
  latent.inputs.batch_size = 1;
  sampler.inputs.seed = seed;
}

async function submit(wf) {
  let res = await fetch(`${COMFY}/prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: wf, client_id: CLIENT_ID }),
  });
  let text = await res.text();
  let j;
  try { j = JSON.parse(text); } catch { throw new Error(`ComfyUI /prompt returned ${res.status}: ${text.slice(0, 300)}`); }
  if (!res.ok || j?.error) throw new Error(`ComfyUI /prompt failed: ${(j?.error?.message || text).slice(0, 400)}`);
  if (j.node_errors && Object.keys(j.node_errors).length) throw new Error(`ComfyUI node error: ${JSON.stringify(j.node_errors).slice(0, 600)}`);
  if (!j.prompt_id) throw new Error('ComfyUI /prompt returned no prompt_id');
  return j.prompt_id;
}

async function waitForImages(promptId, deadline) {
  while (Date.now() < deadline) {
    let res = await fetch(`${COMFY}/history/${encodeURIComponent(promptId)}`);
    if (res.ok) {
      let all = await res.json();
      let h = all?.[promptId];
      if (h) {
        let st = h.status || {};
        if (st.status_str === 'error') throw new Error(`ComfyUI error: ${JSON.stringify(st.messages || st).slice(0, 600)}`);
        let images = [];
        for (let out of Object.values(h.outputs || {})) for (let im of out?.images || []) images.push(im);
        if (images.length) return images;
        if (st.completed || st.status_str === 'success') throw new Error('ComfyUI completed with no images');
      }
    }
    await sleep(POLL_MS);
  }
  throw new Error('ComfyUI generation timed out');
}

async function fetchImages(images) {
  let out = [];
  for (let im of images) {
    let q = new URLSearchParams({ filename: im.filename, subfolder: im.subfolder || '', type: im.type || 'output' });
    let res = await fetch(`${COMFY}/view?${q}`);
    if (!res.ok) throw new Error(`ComfyUI /view failed: HTTP ${res.status}`);
    let mime = res.headers.get('content-type') || 'image/png';
    out.push({ buffer: Buffer.from(await res.arrayBuffer()), mime: mime.startsWith('image/') ? mime : 'image/png' });
  }
  return out;
}

async function respond(id, image) {
  let res = await fetch(`${DBG_URL}/gen/respond?id=${encodeURIComponent(id)}`, {
    method: 'POST',
    headers: { 'content-type': image.mime },
    body: image.buffer,
  });
  let text = await res.text();
  if (!res.ok) throw new Error(`/gen/respond failed: HTTP ${res.status} ${text.slice(0, 200)}`);
  return text;
}

async function fail(id, error) {
  let msg = String(error || 'image generation failed').slice(0, 300);
  try {
    await fetch(`${DBG_URL}/gen/fail?id=${encodeURIComponent(id)}&error=${encodeURIComponent(msg)}`, { method: 'POST' });
  } catch {}
}

async function processJob(job) {
  let id = job.id;
  let isBody = job.apply === 'body';
  let n = isBody ? 1 : [1, 2, 4].includes(Number(job.n)) ? Number(job.n) : 1;
  let have = isBody ? 0 : Math.max(0, Number(job.have) || 0);
  let need = Math.max(0, n - have);
  if (!need) return;

  let refs = Array.isArray(job.refs) ? job.refs.filter(Boolean) : [];
  let edit = refs.length > 0;
  let kind = String(job.kind || (isBody ? 'body' : ''));
  // Text-to-image is reserved for portrait-style, tag-prompt jobs. Phone/mirror
  // jobs are edits and must not silently fall back to natural-language t2i.
  if (!edit && ['phone', 'phone_refine', 'mirror'].includes(kind)) {
    throw new Error('this picture needs a player portrait or wardrobe-base reference; upload or generate one first');
  }
  let template = await fsp.readFile(edit ? EDIT_WF : BASE_WF, 'utf8');
  let [width, height] = dimensions(job.aspect);
  let uploaded = edit ? await uploadRefs(refs, isBody) : [];
  let deadline = Date.now() + JOB_TIMEOUT_MS;
  let buffers = [];

  if (isBody) sendProgress({ id, kind, phase: 'queued', value: 0, max: 0, run: 0, runs: need });

  for (let i = 0; i < need; i++) {
    if (Date.now() > deadline) throw new Error('image generation deadline reached');
    let wf = JSON.parse(template);
    patchWorkflow(wf, {
      prompt: String(job.prompt || ''),
      width,
      height,
      seed: randomInt(0, 2147483647),
      refs: uploaded,
    });
    active = { job, kind, workflow: wf, promptId: null, value: 0, max: 0, run: i + 1, runs: need };
    await ensureComfy();
    let promptId = await submit(wf);
    if (!active.promptId) active.promptId = promptId;
    log(`${id}: queued ${edit ? 'edit' : 'base'} ${width}x${height}${uploaded.length ? ` refs=${uploaded.length}` : ''} (${promptId})`);
    let images = await waitForImages(promptId, deadline);
    let got = await fetchImages(images);
    if (!got.length) throw new Error('ComfyUI produced no images');
    buffers.push(...got);
    log(`${id}: ${edit ? 'edit' : 'base'} ${width}x${height} ${i + 1}/${need} (${promptId})`);
  }

  if (isBody) {
    let image = buffers[0];
    if (!image) throw new Error('no body image produced');
    await rpc('player.setBody', { base64: image.buffer.toString('base64'), mime: image.mime });
    await rpc('game.set', {}).catch(() => {}); // reload so player.body and the setup panel pick it up
    sendProgress({ id, kind: 'body', phase: 'done', value: 1, max: 1, run: need, runs: need });
    log(`${id}: player body updated`);
    active = null;
    return;
  }

  for (let image of buffers) await respond(id, image);
  sendProgress({ id, kind, phase: 'done', value: buffers.length, max: n, run: need, runs: need });
  log(`${id}: posted ${buffers.length} image(s) for n=${n} have=${have}`);
  active = null;
}

function enqueue(job, force = false) {
  if (!job?.id) return;
  if (queued.has(job.id)) return;
  if (!force && !remember(job.id)) return;
  if (force) remember(job.id);
  queued.add(job.id);
  queue.push(job);
  pump();
}

async function pump() {
  if (busy) return;
  let job = queue.shift();
  if (!job) return;
  busy = true;
  try {
    await processJob(job);
  } catch (err) {
    warn(`job ${job.id} failed: ${err.message || err}`);
    await sendProgress({
      id: job.id,
      kind: job.kind || (job.apply === 'body' ? 'body' : ''),
      phase: 'error',
      error: err.message || String(err),
      run: active?.run,
      runs: active?.runs,
    });
    if (job.apply === 'body') {
      // A later page load re-emits the same body token; allow it to retry.
      delete state.seen[job.id];
      await saveState().catch(() => {});
    } else {
      await fail(job.id, err.message || String(err));
    }
  } finally {
    active = null;
    queued.delete(job.id);
    busy = false;
    if (queue.length) setImmediate(pump);
  }
}

async function scanPending() {
  let res = await fetch(`${DBG_URL}/gen/pending`);
  if (!res.ok) throw new Error(`/gen/pending HTTP ${res.status}`);
  let j = await res.json();
  let pending = Array.isArray(j?.pending) ? j.pending : [];
  if (pending.length) log(`found ${pending.length} pending image job(s)`);
  for (let p of pending) enqueue({ ...p, have: Number(p.have) || 0 }, true);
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
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === 'gen' && ev.op === 'request' && ev.id) enqueue({ ...ev, have: 0 });
      if (ev.type === 'player' && ev.op === 'body_needed' && ev.token && ev.ref) {
        enqueue({
          id: 'body:' + ev.token,
          apply: 'body',
          refs: [ev.ref],
          prompt: bodyPrompt(ev.appearance),
          aspect: '2:3',
          n: 1,
          have: 0,
        });
      }
    }
    await saveState();
  } finally {
    await fh.close();
  }
}

let MODE_FILE = path.join(ROOT, '.ojihan-run', 'mode');
let mode = '';
try { mode = (await fsp.readFile(MODE_FILE, 'utf8')).trim(); } catch {}
if (mode !== 'comfy') {
  warn('not in OpenCode+ComfyUI mode; start with ./run-opencode-comfyui.sh (or write comfy to .ojihan-run/mode)');
  process.exit(1);
}

await fsp.mkdir(DBG, { recursive: true });
if (!fs.existsSync(EVENTS)) await fsp.writeFile(EVENTS, '', 'utf8');
await loadState();
await saveState();

warn(`watching ${EVENTS}`);
warn(`ComfyUI ${COMFY}; workflows ${path.basename(BASE_WF)} / ${path.basename(EDIT_WF)}`);
connectComfy();

scanPending().catch(err => {
  warn(`initial /gen/pending failed (${err.message || err}); will retry`);
  let retry = async () => {
    try { await scanPending(); }
    catch { setTimeout(retry, 3000); }
  };
  setTimeout(retry, 3000);
});

let reading = false;
setInterval(() => {
  if (reading) return;
  reading = true;
  readNewEvents()
    .catch(err => warn('read', err.message || err))
    .finally(() => (reading = false));
}, 250);

let shutdown = async () => {
  await saveState().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
