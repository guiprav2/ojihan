#!/usr/bin/env node
// Reference portraits for image-to-image generation, in batches of at most 6.
//
//   node bin/refs.mjs nyx vivienne            # keys, names or UUIDs
//   node bin/refs.mjs --max 6 a b c d e f g   # 7 people → two batches (6 + 1)
//
// Prints JSON: { batches: [[{ key, name, ref, appearance }]], ... }. `ref` is an
// absolute path to their portrait: the save's VFS portrait, downloaded through the bridge
// to .ojihan-dbg/refs/.
// Every picture of known people goes through an image *edit* that takes these files as
// input images, one generated picture per batch (see AGENTS.md → Ojihan).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let port = Number(process.env.OJIHAN_DBG_PORT || 8783);
let argv = process.argv.slice(2);
let max = 6;
let wanted = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--max') max = Math.max(1, Number(argv[++i]) || 6);
  else wanted.push(...argv[i].split(',').filter(Boolean));
}
if (!wanted.length) {
  console.error('usage: node bin/refs.mjs [--max 6] <npc> [<npc> ...]');
  process.exit(2);
}

let rpc = async (op, args = {}) => {
  let res = await fetch(`http://127.0.0.1:${port}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, args }) });
  let out = await res.json();
  if (!out.ok) throw new Error(`${op}: ${out.error || res.status}`);
  return out.result;
};

// Whoever the running game knows (every character and portrait lives in the save).
let live = [];
try {
  live = await rpc('npc.list');
} catch {}

let find = q => {
  let l = q.toLowerCase();
  let all = live;
  return all.find(g => g.key === l || g.id === q || g.name?.toLowerCase() === l || g.full_name?.toLowerCase() === l);
};

let people = [];
let missing = [];
for (let q of wanted) {
  let g = find(q);
  if (!g) {
    missing.push(q);
    continue;
  }
  if (people.some(x => x.key === g.key)) continue;
  // Their portrait (if any) lives in the VFS.
  let p = await rpc('npc.get', { key: g.key });
  let ref = null;
  if (p?.ref && !/^(https?|data|blob):/.test(p.ref)) {
    let res = await fetch(`http://127.0.0.1:${port}/vfs/download?path=${encodeURIComponent(p.ref)}`);
    if (res.ok) {
      let dir = path.join(root, '.ojihan-dbg', 'refs');
      fs.mkdirSync(dir, { recursive: true });
      ref = path.join(dir, g.key + path.extname(p.ref));
      fs.writeFileSync(ref, Buffer.from(await res.arrayBuffer()));
    }
  } else if (p?.ref) ref = p.ref;
  people.push({ key: g.key, name: p?.name || g.name, ref, appearance: p?.appearance || '', ...(ref ? {} : { note: 'no portrait yet: generate one from the appearance (text-to-image), then npc.setRef' }) });
}

let batches = [];
for (let i = 0; i < people.length; i += max) batches.push(people.slice(i, i + max));
console.log(JSON.stringify({ count: people.length, max_per_image: max, images: batches.length, batches, ...(missing.length ? { missing } : {}) }, null, 2));
if (missing.length) process.exitCode = 1;
