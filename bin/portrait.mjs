#!/usr/bin/env node
// Make a portrait from someone's `appearance` and hand it to the page.
//
//   node bin/portrait.mjs --key <npc key> [--prompt "<extra>"]    an NPC (npc.setRef)
//   node bin/portrait.mjs --player [--prompt "<extra>"]           the player (player.setRef; the setup box shows it)
//
// Text-to-image (there is no picture of them yet). Prints one JSON line: {ok, key, ref, file}.
// Generator: OJIHAN_IMAGE_EDIT (default ~/.claude/skills/image-edit/edit.mjs).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let port = Number(process.env.OJIHAN_DBG_PORT || 8783);
let gen = process.env.OJIHAN_IMAGE_EDIT || path.join(os.homedir(), '.claude/skills/image-edit/edit.mjs');
let a = process.argv.slice(2);
let o = {};
for (let i = 0; i < a.length; i++) {
  if (a[i] === '--player') o.player = true;
  else o[a[i].replace(/^--/, '')] = a[++i];
}
if (!o.key && !o.player) {
  console.error('usage: node bin/portrait.mjs (--key <npc key> | --player) [--prompt "<extra>"]');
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
if (o.player) {
  let s = await rpc('vfs.yaml.read', { path: 'player/profile.yaml' });
  p = { ...(s.data || {}), kind: 'player', role: 'university student' };
} else {
  p = await rpc('npc.get', { key: o.key });
  if (!p) throw new Error('no NPC ' + o.key);
}
if (!p.appearance) throw new Error(`write ${o.player ? "the player's" : o.key + "'s"} appearance first`);
let man = /he\/|him/i.test(p.pronouns || '') || o.player || !/she\/|her/i.test(p.pronouns || '');
let who = o.player ? '1boy, solo, androgynous pretty adult man, femboy' : man ? '1boy, solo, adult man' : '1girl, solo, adult woman';
let prompt = [
  `${who}, aged ${Math.max(18, Number(p.age) || 30)} (adult), head and shoulders portrait, looking at viewer${p.role ? ', ' + p.role : ''}.`,
  p.appearance,
  BACKGROUNDS[p.kind] || BACKGROUNDS.local,
  'Highly detailed, soft anime-inspired illustration.',
  o.prompt || '',
].filter(Boolean).join(' ');

let out = fs.mkdtempSync(path.join(os.tmpdir(), 'ojihan-portrait-'));
let child = spawn('node', [gen, '--prompt', prompt, '--set', 'width=576', '--set', 'height=768', '--out', out, '--retries', '5'], { stdio: ['ignore', 'pipe', 'inherit'] });
let stdout = '';
child.stdout.on('data', b => (stdout += b));
let code = await new Promise(r => child.on('close', r));
let files = [];
try {
  files = JSON.parse(stdout.trim().split('\n').at(-1)).files || [];
} catch {}
if (code !== 0 || !files.length) {
  console.log(JSON.stringify({ ok: false, key: o.key || 'player', error: 'generation failed', code }));
  process.exit(1);
}
let file = files[0];
let ext = path.extname(file).slice(1).toLowerCase();
let args = { base64: fs.readFileSync(file).toString('base64'), mime: ext === 'jpg' ? 'image/jpeg' : 'image/' + ext };
let r = o.player ? await rpc('player.setRef', args) : await rpc('npc.setRef', { key: o.key, ...args });
console.log(JSON.stringify({ ok: true, key: o.key || 'player', ...r, file }));
