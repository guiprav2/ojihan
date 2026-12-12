#!/usr/bin/env node
/**
 * Prepare a portrait / wardrobe-base job for the Grok Imagine harness (no OLTR).
 *
 *   node bin/portrait.mjs --key <npc key> [--prompt "<extra>"]
 *   node bin/portrait.mjs --player [--prompt "<extra>"]
 *   node bin/portrait.mjs --player-body [--prompt "<extra>"]
 *
 * Prints one JSON line with the Imagine prompt and how to apply the result:
 *   {ok, action:"imagine", key, prompt, aspect, refs:[], apply:{op, ...}}
 *
 * --player-body: full-body wardrobe base (black bra + black panties only) from
 * player/ref → apply with player.setBody. Prefer image_edit with the face ref.
 *
 * Harness: generate with image_gen (or image_edit if refs), then RPC apply
 * with base64+mime. Do not run this as a blocking subprocess of the same agent
 * that must fulfill /gen/respond.
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

let ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let port = Number(process.env.OJIHAN_DBG_PORT || 8783);
let a = process.argv.slice(2);
let o = {};
for (let i = 0; i < a.length; i++) {
  if (a[i] === '--player') o.player = true;
  else if (a[i] === '--player-body') o.playerBody = true;
  else o[a[i].replace(/^--/, '')] = a[++i];
}
if (!o.key && !o.player && !o.playerBody) {
  console.error('usage: node bin/portrait.mjs (--key <npc key> | --player | --player-body) [--prompt "<extra>"]');
  process.exit(2);
}

let rpc = async (op, args = {}) => {
  let res = await fetch(`http://127.0.0.1:${port}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, args, timeoutMs: 60000 }) });
  let out = await res.json();
  if (!out.ok) throw new Error(`${op}: ${out.error}`);
  return out.result;
};

let BACKGROUNDS = {
  player: 'Background: a pastel bedroom with fairy lights and plushies, soft pink light.',
  classmate: 'Background: a university campus courtyard, daylight.',
  teacher: 'Background: a university lecture hall, soft daylight.',
  staff: 'Background: a university office, soft daylight.',
  ojisan: 'Background: a dim, warm bar with bottles behind the counter, evening light.',
  local: 'Background: a Japanese town street at dusk, soft light.',
};

let p;
if (o.player || o.playerBody) {
  let s = await rpc('vfs.yaml.read', { path: 'player/profile.yaml' });
  p = { ...(s.data || {}), kind: 'player', role: 'university student' };
} else {
  p = await rpc('npc.get', { key: o.key });
  if (!p) throw new Error('no NPC ' + o.key);
}
if (!p.appearance) throw new Error(`write ${o.player || o.playerBody ? "the player's" : o.key + "'s"} appearance first`);

let refs = [];
if (o.playerBody) {
  if (!p.ref) throw new Error('player needs a face portrait (player/ref) before the wardrobe base');
  let b = await rpc('vfs.getBlob', { path: p.ref });
  let dir = path.join(ROOT, '.ojihan-dbg', 'body-refs');
  fs.mkdirSync(dir, { recursive: true });
  let ext = path.extname(p.ref) || '.jpg';
  let refFile = path.join(dir, 'player-ref' + ext);
  fs.writeFileSync(refFile, Buffer.from(b.base64, 'base64'));
  refs = [refFile];
  let prompt = [
    `Same young adult as the reference — same face, hair, eyes, beauty marks, slim androgynous proportions.`,
    `Full-body standing portrait facing the viewer on a soft neutral studio backdrop.`,
    `He wears only a simple black bra and matching black panties — nothing else: no stockings, shoes, jewellery, outer clothes; bare arms and bare legs.`,
    p.appearance,
    'Japanese TV anime still, 2010s broadcast cel look, clear linework.',
    o.prompt || '',
  ].filter(Boolean).join(' ');
  console.log(JSON.stringify({
    ok: true,
    action: 'imagine',
    key: 'player',
    kind: 'body',
    prompt,
    aspect: '2:3',
    refs,
    apply: { op: 'player.setBody', note: 'POST /rpc {op:"player.setBody", args:{base64, mime}}' },
  }));
  process.exit(0);
}

let man = /he\/|him/i.test(p.pronouns || '') || o.player || !/she\/|her/i.test(p.pronouns || '');
let who = o.player ? '1boy, solo, androgynous pretty adult man, femboy' : man ? '1boy, solo, adult man' : '1girl, solo, adult woman';
let prompt = [
  `${who}, aged ${Math.max(18, Number(p.age) || 30)} (adult), head and shoulders portrait, looking at viewer${p.role ? ', ' + p.role : ''}.`,
  p.appearance,
  BACKGROUNDS[p.kind] || BACKGROUNDS.local,
  'Highly detailed, soft anime-inspired illustration.',
  o.prompt || '',
].filter(Boolean).join(' ');

console.log(JSON.stringify({
  ok: true,
  action: 'imagine',
  key: o.key || 'player',
  prompt,
  aspect: '2:3',
  refs,
  apply: o.player
    ? { op: 'player.setRef', note: 'POST /rpc {op:"player.setRef", args:{base64, mime}}' }
    : { op: 'npc.setRef', key: o.key, note: 'POST /rpc {op:"npc.setRef", args:{key, base64, mime}}' },
}));
