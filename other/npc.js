/**
 * NPCs on the game VFS: everyone the player meets (classmates, teachers, university staff,
 * ojisan, townsfolk). The roster starts empty; the meta-NPC (the LLM harness) creates each
 * person the first time they show up, and plays all of them.
 *
 *   npcs/<key>/profile.yaml   identity, personality (16PF), voice, likes, secrets, wallet, state_machine, runtime
 *   npcs/<key>/memories.yaml  append-only: what they remember of the player [{ at, day, text, kind }]
 *   templates/person.yaml     state machine and runtime merged into every NPC
 *
 * <key> is the NPC's folder name (tanaka, kenji…) and is what chat and RPC use;
 * profile.id is a UUID. profile.known is false until the player learns who they are.
 *
 * runtime.state is the live FSM state; runtime.location is a place id
 * (places/<id>.yaml). JS only loads, saves and applies the writes the harness
 * asks for: the harness reads each state's description/transitions and decides.
 */
import * as vfs from './vfs.js';
import { readYaml, writeYaml, updateYaml, ensureDir } from './yaml.js';

let RESERVED = new Set(['me', 'narrator', 'player', 'system', 'all', 'everyone', 'meta']);

export let memoriesPath = id => `npcs/${id}/memories.yaml`;

export let profilePath = id => `npcs/${id}/profile.yaml`;

export function slugify(id) {
  return String(id || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
}

export function defaultRuntime() {
  let now = new Date().toISOString();
  return {
    state: 'start',
    state_entered_at: now,
    location: null,
    mood: { cheerful: 0.5, lonely: 0.3, horny: 0.2, irritable: 0.1, tired: 0.2 },
    energy: 0.7,
    relations: { player: { desire: 0, trust: 0 } },
    updated_at: now,
  };
}

function deepMerge(base, patch) {
  if (patch == null) return base;
  if (Array.isArray(base) || Array.isArray(patch) || typeof base !== 'object' || typeof patch !== 'object' || !base) return patch;
  let out = { ...base };
  for (let [k, v] of Object.entries(patch)) out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? deepMerge(base[k], v) : v;
  return out;
}

export async function loadProfile(id) {
  return readYaml(profilePath(id), null).catch(() => null);
}

export async function listNpcIds() {
  return (await vfs.readdir('npcs')).filter(x => x.kind === 'dir').map(x => x.name).sort();
}

export async function listNpcs() {
  let out = [];
  for (let key of await listNpcIds()) {
    let p = await loadProfile(key);
    if (p) out.push({ ...p, key });
  }
  return out;
}

/** Current state definition from profile.state_machine.states (an array of { name, … }). */
export function stateDefFor(profile, stateName) {
  let name = stateName || profile?.runtime?.state || 'start';
  let states = profile?.state_machine?.states;
  return (Array.isArray(states) && states.find(s => s?.name === name)) || null;
}

/** Whether the NPC answers texts in the current state (default true). */
export function phoneAttention(profile) {
  let f = stateDefFor(profile)?.flags;
  return f && 'phone_attention' in f ? !!f.phone_attention : true;
}

/**
 * Transition an NPC's FSM: runtime.state, state_entered_at, and optional
 * runtime.state_until (a wake deadline for npc-events) and location.
 *   opts.until     Date | ISO | null to clear (omitted clears too, unless keepUntil)
 *   opts.keepUntil keep the existing state_until (short substates)
 *   opts.hold      with until: wake only at until, skip duration reconsider wakes
 *   opts.location  where the NPC goes (default: the state's own location, if it has one)
 */
export async function setNpcState(id, stateName, opts = {}) {
  let next = String(stateName || '');
  if (!next) throw new Error('setNpcState: state required');
  let result;
  await updateYaml(profilePath(id), profile => {
    if (!profile) throw new Error('setNpcState: no profile for ' + id);
    let names = (profile.state_machine?.states || []).map(s => s?.name);
    if (names.length && !names.includes(next)) throw new Error(`setNpcState: ${id} has no state ${next} (has: ${names.join(', ')})`);
    let rt = (profile.runtime = deepMerge(defaultRuntime(), profile.runtime || {}));
    rt.state = next;
    rt.state_entered_at = rt.updated_at = new Date().toISOString();
    if (!opts.keepUntil) {
      if (opts.until == null || opts.until === '') delete rt.state_until;
      else {
        let d = new Date(opts.until);
        if (Number.isNaN(d.getTime())) throw new Error('setNpcState: invalid until');
        rt.state_until = d.toISOString();
      }
    }
    if (opts.hold === true) rt.state_hold = true;
    else if (opts.hold === false || !opts.keepUntil) delete rt.state_hold;
    // Each state may name a default location (e.g. sleeping → penthouse.bedroom).
    let loc = opts.location !== undefined ? opts.location : stateDefFor(profile, next)?.location;
    if (loc !== undefined) rt.location = loc;
    result = rt;
    return profile;
  });
  return result;
}

/** Deep-merge a patch into runtime (mood, drives, energy, relations, location…). */
export async function patchRuntime(id, patch = {}) {
  let result;
  await updateYaml(profilePath(id), profile => {
    if (!profile) throw new Error('patchRuntime: no profile for ' + id);
    profile.runtime = deepMerge(deepMerge(defaultRuntime(), profile.runtime || {}), patch);
    profile.runtime.updated_at = new Date().toISOString();
    result = profile.runtime;
    return profile;
  });
  return result;
}

/** Deep-merge a patch into the profile itself (name, about, look, kinks, limits…). Not runtime. */
export async function patchProfile(id, patch = {}) {
  let { runtime, ...rest } = patch;
  return updateYaml(profilePath(id), profile => {
    if (!profile) throw new Error('patchProfile: no profile for ' + id);
    return deepMerge(profile, rest);
  });
}

/**
 * Create an NPC the moment they show up in the story.
 *   { key, name, full_name?, age?, kind?, look?, appearance?, role?, template?: 'person', location?, known?, profile?: {…extra fields} }
 * The state machine comes from templates/<template>.yaml unless profile.state_machine is given.
 */
export async function provisionNpc(opts = {}) {
  let id = slugify(opts.key || opts.name);
  if (!id) throw new Error('provisionNpc: id or name required');
  if (RESERVED.has(id)) throw new Error('provisionNpc: reserved id ' + id);
  if (await vfs.exists(profilePath(id))) throw new Error('provisionNpc: NPC exists: ' + id);
  let template = opts.template === null ? null : await readYaml(`templates/${opts.template || 'person'}.yaml`, null);
  let profile = deepMerge(
    {
      id: crypto.randomUUID(),
      name: opts.name || id,
      full_name: opts.full_name || opts.name || id,
      age: Math.max(18, Number(opts.age) || 18),
      kind: opts.kind || 'local',
      role: opts.role || template?.role || '',
      look: opts.look || '',
      appearance: opts.appearance || '',
      known: !!opts.known,
      wallet: Math.max(0, Number(opts.wallet) || 0),
      created_at: new Date().toISOString(),
      state_machine: template?.state_machine || { states: [] },
    },
    opts.profile || {},
  );
  profile.runtime = deepMerge(defaultRuntime(), { ...(template?.runtime || {}), ...(opts.profile?.runtime || {}), location: opts.location ?? null });
  await writeYaml(profilePath(id), profile);
  return { ...profile, key: id };
}

/** Append one memory ({ text, kind?, at?, day? }) to what an NPC remembers. */
export async function remember(id, mem) {
  let { appendYamlItem } = await import('./yaml.js');
  await appendYamlItem(memoriesPath(id), { at: new Date().toISOString(), ...mem });
}

export async function memories(id) {
  let list = await readYaml(memoriesPath(id), []).catch(() => []);
  return Array.isArray(list) ? list : [];
}

export async function removeNpc(id) {
  for (let p of await vfs.list(`npcs/${id}`)) await vfs.withLock(p, lease => vfs.remove(p, { lease }));
}
