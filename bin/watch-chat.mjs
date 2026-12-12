#!/usr/bin/env node
/**
 * Host-side monitor for the meta-NPC (the LLM harness that plays everyone in Ojihan).
 *
 * Tails `.ojihan-dbg/events.ndjson` and prints one `ACTION_REQUIRED: {json}` line per wake:
 *
 *   session_start / session_resume {messages, save, save_name, unanswered?}: a game page connected.
 *     Re-read game/brief.yaml and meta/notes.yaml when the save changes. `unanswered` lists the
 *     player's lines nobody answered (chat, and phone threads by contact): answer them first.
 *   game_setup {save, brief, setup, player}: a new game. Read the brief; if no player.ref, draw the face
 *     portrait (generate → player.setRef). Always ensure a wardrobe base: full-body in black bra + black
 *     panties only (generate from player/ref → player.setBody). Write notes, then game.setupDone.
 *   player_body_needed {ref, appearance, note}: save has a face portrait but no player.body. Generate the
 *     wardrobe base (black bra + panties only) and player.setBody {base64, mime}.
 *   chat {id, text, move?, mode, wake, addressing?, context}: the player said or did something where he is.
 *   player_move {from, to, place, followers, present, crowd?, context}: he walked somewhere; decide who is there.
 *     crowd {min, max, here, add, note}: a club, bar, brothel… where men gather. Fill it: create at least `add` new people
 *     (npc.create here:true) so min-max are around, varied in age and type, and narrate the room in one or two lines.
 *   player_act {act, label, minutes, class?, paid?, place, present, context}: he slept, went to class, bought a drink…
 *   event_action {event, context}: he pressed a banner's button.
 *   fade_end {with, context}: he closed the fade-to-black screen; play the afterwards.
 *   phone_message / phone_selfie / phone_date_request {to, npc, state, phone_attention, text?, recent, context}
 *   date_start / date_missed {date, npc, context}
 *   Clothes: context.player.outfit_vibe is what people can see (exposure 0-100); closet.outfit has every layer's spec.
 *     closet_change {before, now, exposure, present}: he changed in front of people; react if they'd notice.
 *     shop_buy with item.kind "garment": he bought clothes at a boutique (item.looks describes it).
 *     closet.catalog {store?, slot?} lists what boutiques sell; closet.gift {garment | custom, from} when someone buys or
 *     gives him clothes; closet.wear {items, remove?, replace?} or {look} when the story changes what he has on.
 *   Plans: whenever Yuki agrees to be somewhere at a time that isn't a phone.date ("two o'clock, out back"),
 *     record it with plan.add {title, at: "HH:MM"|"YYYY-MM-DD HH:MM", place, with?, note?} so it shows under the
 *     game's Upcoming list with a Go there button; plan.done {id} once kept or cancelled; plan.list to review.
 *   player_sleep {since, default_wake, place, present, context}: he went to sleep; decide when and how he wakes
 *     (alarm, a call, the man next to him) and call player.wake {at: "HH:MM" | minutes, text}. Without an answer
 *     he wakes by himself at default_wake after 90 real seconds.
 *   shop_buy {place, item, context}: he bought something off a shop's list (already paid and handed over).
 *     Prices are fixed: shop.price {name} before anyone names a price in chat; when he asks a clerk for
 *     something not stocked, decide whether they find it, then shop.stock {name, price, kind, note}.
 *   bag_offer {offer, to, npc, item, context}: he holds out a gift; bag.answer.
 *   bag_inspect {item, text, recent, context}: he looks at / reads / uses something he carries ("next page",
 *     "check the expiry date"); answer with bag.describe {item, text}, terse, continuing from recent. To show it
 *     ("look closely", "flip it over"): node bin/inspect-image.mjs --item <id> --prompt "<what the picture shows>"
 *     [--text "<caption>"] [--ref <entry id> | --ref none] prints an image prompt + apply steps (no OLTR).
 *   wallet_overdue {bill, balance, short, context}: a bill he couldn't pay.
 *   day_start {day, label, yesterday, context}: a new game day; plan it, write yesterday's diary.
 *
 * Usage:  node bin/watch-chat.mjs
 * Env:    OJIHAN_DBG (default: <project>/.ojihan-dbg), WATCH_CHAT_STATE
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

let ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let DBG = process.env.OJIHAN_DBG || path.join(ROOT, '.ojihan-dbg');
let EVENTS = path.join(DBG, 'events.ndjson');
let STATE_PATH = process.env.WATCH_CHAT_STATE || path.join(DBG, 'watch-chat-state.json');

/** @type {{ offset: number, answered: Record<string, true> }} */
let state = { offset: 0, answered: {} };

let wake = obj => console.log('ACTION_REQUIRED: ' + JSON.stringify(obj));

async function loadState() {
  try {
    let j = JSON.parse(await fsp.readFile(STATE_PATH, 'utf8'));
    state.offset = Number(j.offset) || 0;
    state.answered = j.answered && typeof j.answered === 'object' ? j.answered : {};
  } catch {
    // First run: only react to what happens from now on.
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

let PORT = Number(process.env.OJIHAN_DBG_PORT || 8783);
async function readYaml(path) {
  try {
    let res = await fetch(`http://127.0.0.1:${PORT}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'vfs.yaml.read', args: { path, fallback: [] }, timeoutMs: 5000 }), signal: AbortSignal.timeout(6000) });
    let out = await res.json();
    return out.ok ? out.result?.data || [] : [];
  } catch {
    return [];
  }
}

/** The player's lines nobody answered: trailing `me` lines of the chat, and of each phone thread. */
async function unanswered() {
  let [chat, phone] = await Promise.all([readYaml('chat/messages.yaml'), readYaml('phone/messages.yaml')]);
  let out = {};
  let tail = [];
  for (let i = chat.length - 1; i >= 0 && chat[i].from === 'me'; i--) tail.unshift(chat[i]);
  if (tail.length) out.chat = tail.map(m => ({ id: m.id, text: m.text, time: m.time, location: m.location }));
  let threads = {};
  for (let m of phone) (threads[m.with] ||= []).push(m);
  for (let [k, list] of Object.entries(threads)) {
    let t = [];
    for (let i = list.length - 1; i >= 0 && list[i].mine; i--) t.unshift(list[i]);
    if (t.length) (out.phone ||= {})[k] = t.map(m => ({ id: m.id, kind: m.kind, text: m.text, time: m.time }));
  }
  return out;
}

let NAMES = { 'chat|player': 'chat', 'player|move': 'player_move', 'player|act': 'player_act', 'player|body_needed': 'player_body_needed', 'player|sleep': 'player_sleep', 'event|action': 'event_action', 'scene|fade_end': 'fade_end', 'game|setup': 'game_setup', 'day|start': 'day_start' };

async function onEvent(ev) {
  if (ev.type === 'client' && ev.op === 'ready') {
    if (!once('session|' + ev.ts)) return;
    let pending = ev.messages ? await unanswered() : {};
    wake({ type: ev.messages ? 'session_resume' : 'session_start', messages: ev.messages || 0, save: ev.save || '', save_name: ev.save_name || '', ...(Object.keys(pending).length ? { unanswered: pending } : {}) });
    return;
  }
  if (ev.type === 'chat' && ev.op === 'player') {
    if (!once('chat|' + ev.id)) return;
    let { type, op, ts, ...rest } = ev;
    wake({ type: 'chat', ...rest });
    return;
  }
  if (!['player', 'event', 'scene', 'phone', 'date', 'bag', 'wallet', 'day', 'game', 'shop'].includes(ev.type) || !ev.token) return;
  if (!once(ev.token)) return; // every open tab reports the same thing
  let { type, op, ts, token, ...rest } = ev;
  wake({ type: NAMES[type + '|' + op] || type + '_' + op, ...rest });
}

async function readNewEvents() {
  let fh = await fsp.open(EVENTS, 'r').catch(() => null);
  if (!fh) return;
  try {
    let { size } = await fh.stat();
    if (size < state.offset) state.offset = 0; // log was truncated
    if (size === state.offset) return;
    let buf = Buffer.alloc(size - state.offset);
    await fh.read(buf, 0, buf.length, state.offset);
    // Only consume complete lines; a partial trailing line waits for the next tick.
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
console.error('[watch-chat] watching', EVENTS);
// One pass at a time: overlapping passes would read the same bytes and advance the offset twice, skipping events.
let reading = false;
setInterval(() => {
  if (reading) return;
  reading = true;
  readNewEvents()
    .catch(err => console.error('[watch-chat]', err.message || err))
    .finally(() => (reading = false));
}, 250);
