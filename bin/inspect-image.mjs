#!/usr/bin/env node
/**
 * Prepare an item-inspect picture job for the image harness (ComfyUI or similar; no OLTR).
 *
 *   node bin/inspect-image.mjs --item <bag id> --prompt "<what the picture shows>"
 *     [--text "<caption>"] [--ref <entry id>|none]
 *
 * Prints one JSON line:
 *   {ok, action:"imagine", item, prompt, aspect, refs:[abs paths or empty], apply:{...}}
 *
 * If a prior inspect picture exists, its bytes are written under .ojihan-dbg/inspect-refs/
 * and listed in refs for image_edit. Harness: generate, vfs.putBlob into closet/inspect/,
 * then bag.describe {item, text, path}.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

let ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let MODE_FILE = path.join(ROOT, '.ojihan-run', 'mode');
let comfyMode = () => {
  try { return fs.readFileSync(MODE_FILE, 'utf8').trim() === 'comfy'; } catch { return false; }
};
let port = Number(process.env.OJIHAN_DBG_PORT) || 8783;
let a = process.argv.slice(2);
let o = {};
for (let i = 0; i < a.length; i++) o[a[i].replace(/^--/, '')] = a[++i];
if (!o.item || !o.prompt) {
  console.error('usage: node bin/inspect-image.mjs --item <bag id> --prompt "<what the picture shows>" [--text "<caption>"] [--ref <entry id>|none]');
  process.exit(2);
}

let rpc = async (op, args = {}) => {
  let res = await fetch(`http://127.0.0.1:${port}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, args, timeoutMs: 60000 }) });
  let out = await res.json();
  if (!out.ok) throw new Error(`${op}: ${out.error}`);
  return out.result;
};

let bag = (await rpc('vfs.yaml.read', { path: 'closet/bag.yaml' })).data || [];
let item = bag.find(x => x.id === o.item);
if (!item) throw new Error('no item ' + o.item + ' in the bag');
let log = ((await rpc('vfs.yaml.read', { path: 'closet/inspect.yaml' })).data || []).filter(x => x.item === o.item && x.path);
let refEntry = o.ref === 'none' ? null : o.ref ? log.find(x => x.id === o.ref) : log.at(-1);
if (o.ref && o.ref !== 'none' && !refEntry) throw new Error('no picture ' + o.ref + ' in the log of ' + o.item);

let refs = [];
if (refEntry) {
  let b = await rpc('vfs.getBlob', { path: refEntry.path });
  let dir = path.join(ROOT, '.ojihan-dbg', 'inspect-refs');
  fs.mkdirSync(dir, { recursive: true });
  let refFile = path.join(dir, `${o.item}-${refEntry.id || randomUUID().slice(0, 8)}${path.extname(refEntry.path) || '.webp'}`);
  fs.writeFileSync(refFile, Buffer.from(b.base64, 'base64'));
  refs = [refFile];
}

let subject = [item.name, item.note].filter(Boolean).join(', ');
let t2iPrompt = [
  'masterpiece, best quality, highly detailed, realistic, photo, close-up, product photo',
  subject,
  o.prompt,
  'object focus, fills the frame, soft indoor lighting, neutral background, no humans',
].filter(Boolean).join(', ');
let editPrompt = [
  `A close-up photo of ${item.name}${item.note ? ` (${item.note})` : ''}.`,
  'The very same object as in the reference image: same wear, colours, text and details.',
  o.prompt,
  'Realistic smartphone photo, soft indoor light, the object fills the frame, no people.',
].filter(Boolean).join(' ');
let prompt;
if (comfyMode()) {
  prompt = refEntry ? editPrompt : t2iPrompt;
} else {
  prompt = [
    `A close-up photo of ${item.name}${item.note ? ` (${item.note})` : ''}.`,
    refEntry ? 'The very same object as in the reference image: same wear, colours, text and details.' : '',
    o.prompt,
    'Realistic smartphone photo, soft indoor light, the object fills the frame, no people.',
  ].filter(Boolean).join(' ');
}

let vpath = `closet/inspect/${randomUUID()}.png`;
console.log(JSON.stringify({
  ok: true,
  action: 'imagine',
  item: o.item,
  prompt,
  aspect: '1:1',
  refs,
  apply: {
    vfs_path: vpath,
    text: o.text || '',
    note: `After generation: POST /rpc vfs.putBlob {path:"${vpath}", base64, mime}, then bag.describe {item:"${o.item}", text:${JSON.stringify(o.text || '')}, path:"${vpath}"}`,
  },
}));
