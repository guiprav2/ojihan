#!/usr/bin/env node
// A picture for an item the player is inspecting ("look closely", "flip it over"): generates it, stores it in
// the save under closet/inspect/, and adds it to the item's inspect log (bag.describe {item, text, path}).
// The reference image keeps the item looking the same from picture to picture: by default the item's latest
// picture; --ref <entry id> picks another one from its log, --ref none generates from text alone.
// Prints one JSON line: {ok, item, path, ref, file}.
//   node bin/inspect-image.mjs --item <bag id> --prompt "<what the picture shows>" [--text "<caption>"] [--ref <id>|none]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

let port = Number(process.env.OJIHAN_DBG_PORT) || 8783;
let gen = process.env.OJIHAN_IMAGE_EDIT || path.join(os.homedir(), '.claude/skills/image-edit/edit.mjs');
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

let tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ojihan-inspect-'));
let refArgs = [];
if (refEntry) {
  let b = await rpc('vfs.getBlob', { path: refEntry.path });
  let refFile = path.join(tmp, 'ref' + path.extname(refEntry.path));
  fs.writeFileSync(refFile, Buffer.from(b.base64, 'base64'));
  refArgs = ['--ref', refFile];
}
let prompt = [
  `A close-up photo of ${item.name}${item.note ? ` (${item.note})` : ''}.`,
  refEntry ? 'The very same object as in the reference image: same wear, colours, text and details.' : '',
  o.prompt,
  'Realistic smartphone photo, soft indoor light, the object fills the frame, no people.',
].filter(Boolean).join(' ');

let child = spawn('node', [gen, '--prompt', prompt, ...refArgs, '--set', 'width=768', '--set', 'height=768', '--out', path.join(tmp, 'out'), '--retries', '3'], { stdio: ['ignore', 'pipe', 'inherit'] });
let stdout = '';
child.stdout.on('data', b => (stdout += b));
let code = await new Promise(r => child.on('close', r));
let files = [];
try {
  files = JSON.parse(stdout.trim().split('\n').at(-1)).files || [];
} catch {}
if (code !== 0 || !files.length) {
  console.log(JSON.stringify({ ok: false, item: o.item, error: 'generation failed', code }));
  process.exit(1);
}
let file = files[0];
let ext = path.extname(file).slice(1).toLowerCase();
let vpath = `closet/inspect/${crypto.randomUUID()}.${ext}`;
await rpc('vfs.putBlob', { path: vpath, base64: fs.readFileSync(file).toString('base64'), mime: ext === 'jpg' ? 'image/jpeg' : 'image/' + ext });
await rpc('bag.describe', { item: o.item, text: o.text || '', path: vpath });
fs.rmSync(tmp, { recursive: true, force: true });
console.log(JSON.stringify({ ok: true, item: o.item, path: vpath, ref: refEntry?.id || null, file }));
