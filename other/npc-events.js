/**
 * Duration wakes for NPC state machines, after tehboxen's other/npc-events.js.
 *
 * Watches npcs/<id>/profile.yaml. When runtime.state names a state with
 * duration.{min_s,max_s} (or runtime.state_until is set), waits and then
 * appends a `state_due` event to var/npc_events.yaml and notifies listeners
 * (the debug bridge forwards them to the harness). `start` wakes at once so
 * the harness can fan out to the right life state for the time of day.
 *
 * A wake fires once per state entry. To stay in the same state and be woken
 * again, the harness re-enters it with setNpcState.
 *
 * Only one tab runs the timers (Web Locks), so wakes aren't duplicated.
 */
import * as vfs from './vfs.js';
import { appendYamlItem, ensureDir } from './yaml.js';
import { loadProfile, listNpcIds, stateDefFor } from './npc.js';

export let NPC_EVENTS_PATH = 'var/npc_events.yaml';

let pending = new Map(); // id → { timer, key }
let emitted = new Set(); // tokens already emitted by this tab
let listeners = new Set();
let started = false;

export function onNpcEvent(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function bounds(def) {
  let d = def?.duration;
  let min = Number(d?.min_s);
  let max = Number(d?.max_s);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  min = Math.max(0, min);
  return { min, max: Math.min(Math.max(max, min), 24 * 3600) };
}

function clear(id) {
  clearTimeout(pending.get(id)?.timer);
  pending.delete(id);
}

async function fire(ev) {
  if (emitted.has(ev.token)) return;
  emitted.add(ev.token);
  await ensureDir('var');
  await appendYamlItem(NPC_EVENTS_PATH, ev, { actor: 'npc-events' });
  for (let fn of listeners) {
    try {
      fn(ev);
    } catch (err) {
      console.warn('[npc-events] listener', err);
    }
  }
}

/** Re-read one NPC and (re)schedule its wake for the current state. */
export async function syncNpc(id) {
  let profile = await loadProfile(id);
  if (!profile || profile.is_player) return clear(id); // the player's own character runs on clicks, not timers
  let rt = profile.runtime || {};
  let state = rt.state || 'start';
  let entered = rt.state_entered_at || '';
  let def = stateDefFor(profile, state);
  let base = { type: 'state_due', npc: id, state, entered_at: entered, location: rt.location ?? null, phone_attention: def?.flags?.phone_attention !== false };

  if (state === 'start') {
    clear(id);
    return fire({ ...base, at: new Date().toISOString(), reason: 'start', token: `${id}|start|${entered}` });
  }

  let untilMs = rt.state_until ? Date.parse(rt.state_until) : NaN;
  let untilDelay = Number.isFinite(untilMs) ? Math.max(0, untilMs - Date.now()) : null;
  // Transient states (a cart just loaded, a shift just over): NPCs move on within seconds.
  let b = bounds(def) || (def?.transient ? { min: 3, max: 15 } : null);
  let delay = null;
  let reason = null;
  if (rt.state_hold && untilDelay != null) [delay, reason] = [untilDelay, 'until'];
  else {
    if (b) [delay, reason] = [Math.round((b.min + Math.random() * (b.max - b.min)) * 1000), 'duration'];
    if (untilDelay != null && (delay == null || untilDelay < delay)) [delay, reason] = [untilDelay, 'until'];
  }
  if (delay == null) return clear(id);

  // Same state entry and deadline already scheduled: leave the running timer alone.
  let key = `${state}|${entered}|${rt.state_until || ''}|${reason}`;
  if (pending.get(id)?.key === key) return;
  clear(id);
  let timer = setTimeout(async () => {
    pending.delete(id);
    // Only wake if the NPC is still in the state that scheduled this.
    let now = await loadProfile(id);
    if (now?.runtime?.state !== state || now?.runtime?.state_entered_at !== entered) return;
    fire({ ...base, at: new Date().toISOString(), reason, waited_ms: delay, token: `${id}|${state}|${entered}|${reason}` }).catch(err => console.warn('[npc-events]', err));
  }, delay);
  pending.set(id, { timer, key });
}

function run() {
  vfs.onChange(({ path }) => {
    let m = /^npcs\/([^/]+)\/profile\.yaml$/.exec(path);
    if (m) syncNpc(m[1]).catch(err => console.warn('[npc-events] sync', m[1], err));
  });
  return listNpcIds().then(ids => Promise.all(ids.map(id => syncNpc(id).catch(() => {}))));
}

/** Start the scheduler (idempotent). Resolves once this tab holds the scheduler lock, or immediately without Web Locks. */
export function startNpcEvents(save = 'default') {
  if (started) return;
  started = true;
  if (!navigator.locks) return run();
  // Held for the tab's lifetime; another tab on the same save takes over when this one closes.
  navigator.locks.request('ojihan-npc-events-' + save, () => run().then(() => new Promise(() => {})));
}
