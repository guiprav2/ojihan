// The Ojihan engine: a day in the life of an 18-year-old femboy student (pages/game.html).
// Each saved game has its own VFS (?save=<id>, see other/saves.js), made in pages/newgame.html
// from a preset (presets/<id>/preset.yaml) and the player's brief.
//
// The NPC roster starts empty. Everyone the player meets is created on the spot by the meta-NPC
// (the LLM harness, see AGENTS.md → Ojihan), which plays all of them; their profiles and memories
// live in the VFS as YAML, so each person stays the same across sessions.
//
// VFS layout:
//   game/setup.yaml       preset, town, university, player defaults
//   game/brief.yaml       description, guidelines, applied, progress, notes (the meta-NPC obeys it)
//   game/state.yaml       chapter, calendar (other/clock.js), last_day
//   game/acts.yaml        what engine actions (sleep, attend, drink…) cost and give
//   player/profile.yaml   name, age, pronouns, major, year, appearance, location, ref, stats, daily, covers
//   chat/messages.yaml    append-only [{ id, from: me|narrator|<npc key>, kind?: money|fade, text, time, at, location, move? }]
//   events/events.yaml    banners the meta-NPC posts [{ id, kind, icon, title, text, place, until, action?, go? }]
//   meta/notes.yaml       the meta-NPC's own notes (free form)
//   places/<id>.yaml, templates/person.yaml, npcs/<key>/{profile,memories}.yaml, var/npc_events.yaml
//   phone/, wallet/, closet/, diary/ belong to controllers/{Phone,Wallet,Closet,Diary}.js
import { comfyMode, initMode } from '../other/mode.js';

let SETUP = 'game/setup.yaml';
let BRIEF = 'game/brief.yaml';
let STATE = 'game/state.yaml';
let ACTS = 'game/acts.yaml';
let PLAYER = 'player/profile.yaml';
let CHAT = 'chat/messages.yaml';
let EVENTS = 'events/events.yaml';
let PLANS = 'events/plans.yaml'; // promises to be somewhere: { id, title, at (ms), place, with?, note? }
let HIDDEN = ['home', 'sleeping', 'working_offsite']; // states in which an NPC is nowhere the player can be
let FOLLOW = ['with_player'];
let PERIODS = { 1: ['09:00', '10:30'], 2: ['10:40', '12:10'], 3: ['13:00', '14:30'], 4: ['14:40', '16:10'], 5: ['16:20', '17:50'] };
let KINDS = {
  classmate: { label: 'Classmate', cls: 'text-[#5aa9f0]', pill: 'bg-[#e6f3ff] text-[#5aa9f0]' },
  teacher: { label: 'Teacher', cls: 'text-[#8f73e6]', pill: 'bg-[#efe9ff] text-[#8f73e6]' },
  staff: { label: 'Uni staff', cls: 'text-[#3fb488]', pill: 'bg-[#e3f8ef] text-[#3fb488]' },
  ojisan: { label: 'Ojisan', cls: 'text-[#ff5fa8]', pill: 'bg-[#ffe3f1] text-[#ff5fa8]' },
  local: { label: 'Local', cls: 'text-[#a67a98]', pill: 'bg-[#f3eef2] text-[#a67a98]' },
};
let AREAS = {
  room: { icon: 'nf-fa-bed', cls: 'border-[#ffd6ea] bg-[#fff0f7]', iconCls: 'text-[#ff8cc6]', tagline: 'Home sweet home' },
  uni: { icon: 'nf-fa-school', cls: 'border-[#d6ebff] bg-[#f1f8ff]', iconCls: 'text-[#5aa9f0]', tagline: 'Lectures, gossip and professors' },
  town: { icon: 'nf-fa-city', cls: 'border-[#e2d6ff] bg-[#f6f2ff]', iconCls: 'text-[#8f73e6]', tagline: 'Bars, neon and lonely men' },
};
let SOCIAL = [
  { id: 'flirt', label: 'Flirt', icon: 'nf-fa-heart', tone: 'pink', text: '*catches his eye, smiles and twirls a strand of hair around a finger*' },
  { id: 'chat', label: 'Small talk', icon: 'nf-fa-comments', tone: 'blue', text: '*strikes up a little small talk*' },
  { id: 'name', label: 'Ask his name', icon: 'nf-fa-id_badge', tone: 'blue', text: "*tilts my head* I don't think we've met… what's your name?", strangers: true },
  { id: 'tease', label: 'Tease', icon: 'nf-md-emoticon_tongue', tone: 'pink', text: '*leans closer with a teasing little grin*' },
  { id: 'line', label: 'Ask for his LINE', icon: 'nf-md-qrcode', tone: 'blue', text: '*holds up my phone with a shy smile* …can I have your LINE?' },
  { id: 'allowance', label: 'Hint at an allowance', icon: 'nf-fa-yen_sign', tone: 'mint', text: "*sighs dramatically* Rent is due soon and I'm sooo broke…" },
  { id: 'private', label: 'Somewhere private?', icon: 'nf-md-door_closed_lock', tone: 'plum', text: '*whispers* Do you want to go somewhere more… private?' },
  { id: 'bye', label: 'Say goodbye', icon: 'nf-fa-hand', tone: 'grey', text: '*waves* I should get going~' },
];
let TONES = {
  pink: 'border-[#ffb3d6] bg-[#fff0f7] text-[#ff5fa8]',
  blue: 'border-[#bcdcff] bg-[#f1f8ff] text-[#5aa9f0]',
  mint: 'border-[#9fe5c6] bg-[#effcf6] text-[#3fb488]',
  plum: 'border-[#d9c7f5] bg-[#f6f2ff] text-[#8f73e6]',
  grey: 'border-[#eadbe4] bg-white text-[#a67a98]',
  act: 'border-[#ff8cc6] bg-white text-[#ff5fa8]',
};

export default class Life {
  state = {
    ready: false,
    linked: false,
    save: '',
    saveName: '',
    count: 0, // chat messages (for the bridge's session wake)
    chapter: '',
    setup: null,
    tab: 'here', // here | map | phone | purse | diary
    hereUnread: 0,
    me: { name: '', full_name: '', age: 18, pronouns: 'he/him', major: '', year: 1, portrait: 'media/silhouette.svg', energy: 0, charm: 0, grades: 0, rep: 0, outfit: '' },
    known: [], // people the player knows (not regulars): { key, name, portrait, kindLabel, kindClass, here, where, unread }
    regulars: [], // ojisan who keep coming back: { …, spentLabel, nextDate }
    place: '',
    placeName: '',
    area: 'room',
    areaName: '',
    roomMenu: false,
    nearby: [], // { id, name, icon, closed, people, current }
    talkTo: null, // who his lines go to when he names no one (Talk to them): { key, name, portrait }
    present: [], // NPCs in the player's place: { key, name, look, known, portrait, following }
    following: [],
    map: [], // [{ id, name, tagline, icon, cls, iconCls, places: [{ id, name, icon, blurb, hours, closed, current, adult, people }] }]
    mapOpenOnly: false,
    clock: '',
    weather: '',
    weatherIcon: '',
    temp: '',
    events: [], // banners: { id, kind, icon, title, text, action? }
    shown: [], // the chat where the player is: { id, kind: narrator|npc|me|money|fade, text, from, name, portrait, time, amountLabel }
    typing: [], // names
    moves: [], // quick actions: { id, label, icon, cls, hint }
    draft: '',
    profile: null, // the profile overlay
    fade: null, // the fade-to-black overlay: { text, with, where, paidLabel, ready }
    sleeping: null, // asleep, until the meta-NPC wakes him (player.wake): { since, defaultLabel, with }
    notice: '',
    setupBox: null, // { portrait, done, note, pct, steps: [{ label, done }] }
  };

  m = null;
  bridge = null;
  places = {}; // id → place yaml
  acts = {};
  npcs = []; // every profile (with key)
  cast = {}; // key → profile
  player = {};
  messages = [];
  urls = new Map(); // VFS path → object URL
  events = [];
  addressed = '';
  lastSpeaker = '';
  seen = 0;

  actions = {
    init: async () => {
      initMode();
      let save = new URLSearchParams(location.search).get('save');
      if (!save) return void history.pushState(null, '', this.base());
      // Controllers survive SPA navigations. A different ?save= must not reuse the old VFS/session.
      if (this.m) {
        if (this.state.save === save) return;
        location.reload();
        return;
      }
      let [vfs, yaml, npc, events, clock, saves] = await Promise.all([import('../other/vfs.js'), import('../other/yaml.js'), import('../other/npc.js'), import('../other/npc-events.js'), import('../other/clock.js'), import('../other/saves.js')]);
      vfs.useSave(save);
      this.m = { vfs, yaml, npc, events, clock };
      this.state.save = save;
      this.state.saveName = (await saves.getSave(save))?.name || save;
      saves.touchSave(save).catch(() => {});
      await this.seedIfEmpty();
      await this.loadStatic();
      await this.refreshTemplates();
      let state = await yaml.updateYaml(STATE, cur => (cur?.calendar?.real_at ? cur : { ...(cur || {}), calendar: clock.newAnchor(), last_day: '' }));
      clock.setAnchor(state.calendar);
      await this.resumeClock();
      for (let c of ['wallet', 'phone', 'closet', 'diary', 'shop']) await post(c + '.init').catch(err => console.warn('[life] ' + c + '.init', err));
      await this.reload();
      let timer = null;
      vfs.onChange(ev => {
        let p = String(ev?.path || '');
        let own = /^(phone|wallet|closet|diary|shop)\//.exec(p)?.[1];
        if (own) return void post(own + '.sync').catch(() => {});
        if (p === STATE) this.m.yaml.readYaml(STATE, {}).then(st => st?.calendar && this.m.clock.setAnchor(st.calendar)).catch(() => {}); // another tab jumped the clock
        clearTimeout(timer);
        timer = setTimeout(() => this.reload().catch(err => console.warn('[life] reload', err)), 60);
      });
      addEventListener('keydown', ev => {
        if (ev.key !== 'Escape') return;
        this.state.profile = null;
        this.state.roomMenu = false;
        d.update();
      });
      try {
        this.bridge = await import('../other/dbgclient.js');
        events.onNpcEvent(ev => this.bridge.emitEvent('npc', 'state_due', ev));
        this.bridge.startDbgClient();
      } catch (err) {
        console.warn('[life] dbgclient unavailable', err);
      }
      events.startNpcEvents(save);
      let brief = await yaml.readYaml(BRIEF, null);
      if (brief && !brief.applied) {
        this.setupOpen = !brief.progress?.dismissed;
        await this.reload();
        this.emit('game', 'setup', { token: 'setup|' + save + '|' + (brief.created_at || ''), save, name: this.state.saveName, setup: this.state.setup, brief, player: this.playerCard() });
      }
      // Wardrobe base (player/body): needed for mirror/phone gens. Wake the harness once per save if missing.
      if (this.player.ref && !this.player.body) {
        this.emit('player', 'body_needed', {
          token: 'body|' + save + '|' + (this.player.ref || ''),
          ref: this.player.ref,
          appearance: this.player.appearance || '',
          note: 'Generate a full-body wardrobe base from player/ref (black bra + black panties only, nothing else). Store with player.setBody {base64, mime}.',
        });
      }
      this.ticker = setInterval(() => this.tick().catch(err => console.warn('[life] tick', err)), 3000);
      this.tick();
    },

    toLauncher: () => history.pushState(null, '', this.base()),
    refresh: () => this.reload(),
    contextNow: () => this.context(),
    setLinked: on => { this.state.linked = !!on },

    tab: tab => {
      this.state.tab = tab;
      this.state.roomMenu = false;
      if (tab === 'here') {
        this.state.hereUnread = 0;
        this.seen = this.state.shown.length;
        this.scrollLog();
      }
      if (tab === 'phone') post('phone.opened');
    },

    openMe: () => this.actions.tab('purse'),

    toggleRoomMenu: () => { this.state.roomMenu = !this.state.roomMenu },
    // The places menu never runs past the bottom of the window: cap it at the room left below its top edge.
    fitMenu: el => {
      let fit = () => { if (!el.isConnected) return removeEventListener('resize', fit); el.style.maxHeight = Math.max(160, innerHeight - el.getBoundingClientRect().top - 12) + 'px'; };
      requestAnimationFrame(fit);
      addEventListener('resize', fit);
    },

    // The "Open now only" box: its change event can run before wf-checked writes the value back, so it passes the value along.
    refreshMap: checked => {
      if (typeof checked === 'boolean') this.state.mapOpenOnly = checked;
      this.buildMap();
    },

    go: async id => this.moveTo(id),

    // A chip in the location bar, a profile's "Call him over": talk to that person.
    mention: key => {
      let p = this.cast[key];
      if (!p) return;
      this.state.profile = null;
      this.state.tab = 'here';
      if (p.known) {
        let tag = '@' + p.name + ' ';
        if (!this.state.draft.includes(tag.trim())) this.state.draft = (tag + this.state.draft).trimStart();
      } else this.notice(`Talking to ${this.lookOf(p)}`);
      this.addressed = key;
      this.state.talkTo = { key, name: p.known ? p.name : this.lookOf(p), portrait: this.refUrl(p.ref) };
      setTimeout(() => document.querySelector('textarea[placeholder^="Say something"]')?.focus(), 30);
    },

    openProfile: async key => {
      let p = this.cast[key];
      if (p) this.state.profile = await this.profileCard(p);
    },
    closeProfile: () => { this.state.profile = null },
    stopTalking: () => { this.addressed = ''; this.state.talkTo = null },

    bindLog: el => {
      this.logEl = el;
      this.scrollLog();
    },

    send: async () => {
      let text = this.state.draft.trim();
      if (!text) return;
      this.state.draft = '';
      await this.sendChat(text);
    },

    // A quick action: act:<id> (the engine does it: sleep, attend class, buy a drink…) or say:<id> (a canned line).
    move: async id => {
      let [kind, name] = String(id).split(':');
      if (kind === 'act') return this.doAct(name);
      let s = SOCIAL.find(x => x.id === name);
      if (s) await this.sendChat(s.text, { move: s.id });
    },

    eventAction: async id => {
      let e = this.state.events.find(x => x.id === id);
      if (!e) return;
      if (e.act) return this.doAct(e.act);
      if (e.go && e.go !== this.state.place) await this.moveTo(e.go);
      if (e.emit !== false) this.emit('event', 'action', { token: `event|${id}|${Date.now()}`, event: { id: e.id, kind: e.kind, title: e.title, text: e.text }, context: this.context() });
      if (e.once) await this.actions.clearEvent({ id });
    },

    endFade: () => {
      let f = this.state.fade;
      if (!f?.ready) return;
      this.state.fade = null;
      this.emit('scene', 'fade_end', { token: `fadeend|${f.id}`, with: f.keys, context: this.context() });
    },

    closeSetup: async () => {
      this.setupOpen = false;
      this.state.setupBox = null;
      await this.m.yaml.updateYaml(BRIEF, cur => (cur ? { ...cur, progress: { ...(cur.progress || {}), dismissed: true } } : undefined));
    },

    // ---- harness ops (other/dbgclient.js) ----

    snapshot: () => ({ context: this.context(), me: this.state.me, chapter: this.state.chapter, known: this.state.known.map(p => p.key), regulars: this.state.regulars.map(p => p.key), events: this.state.events, fade: this.state.fade, tab: this.state.tab }),

    getSetup: () => this.state.setup,
    getBrief: () => this.m.yaml.readYaml(BRIEF, null),

    setMeta: async ({ chapter } = {}) => {
      await this.m.yaml.updateYaml(STATE, cur => ({ ...(cur || {}), ...(chapter != null ? { chapter: String(chapter) } : {}) }));
      await this.reload();
      return { chapter: this.state.chapter };
    },

    setupProgress: async ({ note } = {}) => {
      let next = await this.m.yaml.updateYaml(BRIEF, cur => {
        if (!cur) throw new Error('game.setupProgress: this save has no brief');
        return { ...cur, progress: { ...(cur.progress || {}), ...(note != null ? { note: String(note) } : {}) } };
      });
      await this.reload();
      return next.progress;
    },

    setupDone: async ({ notes } = {}) => {
      let next = await this.m.yaml.updateYaml(BRIEF, cur => ({ ...(cur || {}), applied: true, applied_at: new Date().toISOString(), ...(notes ? { notes: String(notes) } : {}) }));
      await this.reload();
      return next;
    },

    // game.reset: wipe this save and reseed it from its setup and brief (handed over again on the next boot).
    reset: async () => {
      let { yaml, vfs } = this.m;
      let [setup, brief, player] = await Promise.all([yaml.readYaml(SETUP, null), yaml.readYaml(BRIEF, null), yaml.readYaml(PLAYER, null)]);
      await vfs.clear();
      if (setup) await yaml.writeYaml(SETUP, setup);
      if (brief) await yaml.writeYaml(BRIEF, { ...brief, applied: false, progress: {} });
      for (let url of this.urls.values()) URL.revokeObjectURL(url);
      this.urls.clear();
      await this.seedIfEmpty();
      await this.loadStatic();
      await this.refreshTemplates();
      await this.loadCalendar(true);
      for (let c of ['wallet', 'phone', 'closet', 'diary']) await post(c + '.sync').catch(() => {});
      await this.reload();
      return true;
    },

    // time.advance {minutes}: jump game time forward (a long scene, a train ride).
    advance: async ({ minutes } = {}) => {
      await this.advanceTime(minutes);
      return { time: this.m.clock.label() };
    },

    // player.set {name?, full_name?, pronouns?, major?, year?, appearance?, location?, limits?}
    setPlayer: async (patch = {}) => {
      let { stats, ref, ...rest } = patch;
      let next = await this.m.yaml.updateYaml(PLAYER, cur => ({ ...(cur || {}), ...rest }));
      await this.reload();
      return next;
    },

    // player.stats {energy?, charm?, grades?, rumours?} as deltas, or {set: true, …} as values (0–100).
    stats: async (args = {}) => {
      let out = await this.patchStats(args, !!args.set);
      await this.reload();
      return out;
    },

    // player.setRef {base64, mime} | {path}: the player's portrait.
    // Only while he has none (the player picks his own in the new-game screen; it never changes after).
    setPlayerRef: async ({ base64, mime, path } = {}) => {
      if (this.player.ref) throw new Error('player.setRef: the player already has a portrait (it is fixed once the game starts)');
      let ref = path;
      if (base64) ref = (await this.storeBlob(`player/ref${this.ext(mime)}`, base64, mime)).path;
      if (!ref) throw new Error('player.setRef requires base64 + mime, or path');
      await this.m.yaml.updateYaml(PLAYER, cur => ({ ...(cur || {}), ref }));
      await this.reload();
      return { ref };
    },

    // player.setBody {base64, mime} | {path}: full-body wardrobe base (minimal underwear).
    // Used as the Imagine reference for mirror / phone outfit gens so clothes don't bleed from the face portrait.
    // May be replaced (unlike the face portrait).
    setPlayerBody: async ({ base64, mime, path } = {}) => {
      let body = path;
      if (base64) body = (await this.storeBlob(`player/body${this.ext(mime)}`, base64, mime)).path;
      if (!body) throw new Error('player.setBody requires base64 + mime, or path');
      await this.m.yaml.updateYaml(PLAYER, cur => ({ ...(cur || {}), body }));
      await this.reload();
      return { body };
    },

    // chat.say {from?: npc key | narrator, text, time?}: said where the speaker stands.
    say: async ({ from, text = '', time } = {}) => {
      if (!String(text).trim()) throw new Error('chat.say requires text');
      let key = from && from !== 'narrator' ? this.resolve(from)?.key : 'narrator';
      if (!key) throw new Error(`chat.say: unknown speaker ${from} (create them first with npc.create; known: ${Object.keys(this.cast).join(', ') || 'nobody yet'})`);
      this.typingKeys = (this.typingKeys || []).filter(x => x !== key);
      let where = key === 'narrator' ? this.state.place : this.cast[key]?.runtime?.location || this.state.place;
      if (key !== 'narrator') this.lastSpeaker = key;
      let msg = await this.appendMessage(key, String(text), { time, location: where });
      return { id: msg.id, location: where, heard: where === this.state.place };
    },

    setTyping: ({ on = true, from } = {}) => {
      let key = from && from !== 'narrator' ? this.resolve(from)?.key || String(from) : 'narrator';
      this.typingKeys = (this.typingKeys || []).filter(x => x !== key);
      if (on) this.typingKeys.push(key);
      this.renderTyping();
      return this.state.typing;
    },

    replies: ({ id } = {}) => {
      let i = this.messages.findIndex(m => m.id === id);
      if (i < 0) throw new Error('chat.replies: no message ' + id);
      return this.messages.slice(i + 1).map(({ id, from, text, time }) => ({ id, from, text, time }));
    },

    clearChat: async () => {
      await this.m.vfs.withLock(CHAT, lease => this.m.vfs.write(CHAT, '', { lease }));
      await this.reload();
      return true;
    },

    // npc.create {key, name, full_name?, age (18+), kind: classmate|teacher|staff|ojisan|local, role, look,
    //   appearance, known?, wallet?, here?: true (in the player's place), location?, state?, profile: {…}}
    create: async (a = {}) => {
      let { npc } = this.m;
      if (!KINDS[a.kind || 'local']) throw new Error('npc.create: kind must be one of ' + Object.keys(KINDS).join(', '));
      if (!a.look) throw new Error('npc.create: look required (how the player sees them before knowing their name: "a tired salaryman with a loosened tie")');
      let location = a.here ? this.state.place : (a.location ?? null);
      let made = await npc.provisionNpc({ ...a, location });
      let st = a.state || (location ? 'out' : 'start');
      await npc.setNpcState(made.key, st, { location });
      if (a.known) await npc.patchProfile(made.key, { met: this.metLabel(), met_at: this.m.clock.iso() });
      await this.reload();
      return { key: made.key, state: st, location };
    },

    // npc.meet {key, name?, full_name?}: the player now knows who they are (a name was given).
    meet: async ({ key, name, full_name } = {}) => {
      let p = this.mustNpc(key, 'npc.meet');
      if (p.known && !name && !full_name) return { key: p.key, known: true };
      await this.m.npc.patchProfile(p.key, { known: true, ...(name ? { name } : {}), ...(full_name ? { full_name } : {}), ...(p.known ? {} : { met: this.metLabel(), met_at: this.m.clock.iso() }) });
      if (!p.known) {
        await this.m.npc.remember(p.key, { day: this.m.clock.day(), kind: 'met', text: `Met ${this.player.name || 'him'} at ${this.state.placeName}.` });
        post('diary.auto', `Met ${name || p.name} at ${this.state.placeName}.`).catch(() => {});
      }
      await this.reload();
      return { key: p.key, known: true };
    },

    // npc.learn {key, fact}: something the player now knows about them (shows on their card).
    learn: async ({ key, fact } = {}) => {
      let p = this.mustNpc(key, 'npc.learn');
      if (!fact) throw new Error('npc.learn: fact required');
      await this.m.npc.patchProfile(p.key, { facts: [...new Set([...(p.facts || []), String(fact)])] });
      await this.reload();
      return { key: p.key, facts: this.cast[p.key]?.facts || [] };
    },

    // npc.remember {key, text, kind?}: a memory they keep of the player (shows as "Our moments").
    remember: async ({ key, text, kind = 'moment' } = {}) => {
      let p = this.mustNpc(key, 'npc.remember');
      if (!text) throw new Error('npc.remember: text required');
      await this.m.npc.remember(p.key, { day: this.m.clock.day(), when: this.m.clock.label(), kind, text: String(text) });
      if (this.state.profile?.key === p.key) this.actions.openProfile(p.key);
      return { ok: true };
    },

    // npc.feel {key, desire?, trust?}: deltas (−1…1) to how they feel about the player; {set: true} for values (0…1).
    feel: async ({ key, desire, trust, set = false } = {}) => {
      let p = this.mustNpc(key, 'npc.feel');
      let cur = p.runtime?.relations?.player || {};
      let f = (old, v) => (v == null ? old ?? 0 : Math.max(0, Math.min(1, set ? Number(v) : (Number(old) || 0) + Number(v))));
      let rel = { desire: f(cur.desire, desire), trust: f(cur.trust, trust) };
      await this.m.npc.patchRuntime(p.key, { relations: { player: rel } });
      await this.reload();
      return rel;
    },

    // npc.setRef {key, base64 + mime | path}: their portrait.
    setRef: async ({ key, base64, mime, path } = {}) => {
      let p = this.mustNpc(key, 'npc.setRef');
      let ref = path;
      if (base64) ref = (await this.storeBlob(`npcs/${p.key}/ref${this.ext(mime)}`, base64, mime)).path;
      if (!ref) throw new Error('npc.setRef requires base64 + mime, or path');
      await this.m.npc.patchProfile(p.key, { ref });
      await this.reload();
      return { key: p.key, ref };
    },

    // npc.card {key}: profile and memories in one call.
    card: async ({ key } = {}) => {
      let p = this.mustNpc(key, 'npc.card');
      return { ...p, memories: await this.m.npc.memories(p.key) };
    },

    placesList: () =>
      Object.entries(this.places).map(([id, p]) => ({ id, name: p.name, area: p.area, kind: p.kind, hours: p.hours, open: this.isOpen(p), adult: !!p.adult, people: this.peopleAt(id).map(x => x.key) })),

    // events.post {id?, kind: eyes|venue|news|date, icon?, title, text, place? (default: where the player is; '*' anywhere),
    //   minutes? (game minutes it lasts, default 30), action? (button label), go? (a place id the button walks to)}
    postEvent: async (e = {}) => {
      if (!e.title) throw new Error('events.post: title required');
      let id = e.id || 'ev-' + Math.random().toString(36).slice(2, 8);
      let item = { id, kind: e.kind || 'eyes', icon: e.icon || '', title: String(e.title), text: String(e.text || ''), place: e.place || this.state.place, until: this.m.clock.nowMs() + (Number(e.minutes) || 30) * 60000, ...(e.action ? { action: String(e.action) } : {}), ...(e.go ? { go: e.go } : {}), ...(e.once ? { once: true } : {}) };
      await this.m.yaml.updateYaml(EVENTS, list => [...(list || []).filter(x => x.id !== id), item]);
      await this.reload();
      return item;
    },

    // plan.add {title, at: "HH:MM" (today, or tomorrow if past) | "YYYY-MM-DD HH:MM", place, with?, note?, id?}:
    //   something Yuki agreed to that isn't a booked date ("two o'clock, out back"). Shown under Upcoming until an hour past.
    addPlan: async (p = {}) => {
      if (!p.title || !p.at || !p.place) throw new Error('plan.add: title, at and place required');
      if (!this.places[p.place]) throw new Error('plan.add: unknown place ' + p.place);
      let at = this.planTime(p.at);
      let id = p.id || 'plan-' + Math.random().toString(36).slice(2, 8);
      let item = { id, title: String(p.title), at, place: p.place, ...(p.with ? { with: String(p.with) } : {}), ...(p.note ? { note: String(p.note) } : {}) };
      await this.m.yaml.updateYaml(PLANS, list => [...(list || []).filter(x => x.id !== id), item]);
      await this.reload();
      return { ...item, when: this.m.clock.label(new Date(at)) };
    },

    // plan.done {id}: kept, cancelled or moot.
    donePlan: async ({ id } = {}) => {
      await this.m.yaml.updateYaml(PLANS, list => (list || []).filter(x => x.id !== id));
      await this.reload();
      return true;
    },

    plansList: () => (this.plans || []).map(p => ({ ...p, when: this.m.clock.label(new Date(p.at)) })),

    clearEvent: async ({ id } = {}) => {
      await this.m.yaml.updateYaml(EVENTS, list => (list || []).filter(x => x.id !== id));
      await this.reload();
      return true;
    },

    // player.wake {at?: "HH:MM" | minutes?, text?}: he wakes up (default: the usual time). The text is how: the
    // alarm, a phone call, someone next to him nudging him awake.
    wake: async ({ at, minutes, text } = {}) => {
      let { clock, yaml } = this.m;
      let z = this.player.sleeping;
      if (!z) throw new Error('player.wake: he is not asleep');
      let slept = Math.max(0, (clock.nowMs() - z.since_ms) / 60000);
      let m;
      if (at) {
        let [h, mm] = String(at).split(':').map(Number);
        if (!Number.isFinite(h)) throw new Error('player.wake: at must be HH:MM');
        let target = new Date(z.since_ms);
        target.setHours(h, mm || 0, 0, 0);
        if (target.getTime() <= z.since_ms) target.setDate(target.getDate() + 1);
        m = Math.max(0, (target.getTime() - clock.nowMs()) / 60000);
      } else m = minutes != null ? Math.max(0, Number(minutes) || 0) : Math.max(0, z.default_min - slept);
      clearTimeout(this.sleepTimer);
      await yaml.updateYaml(PLAYER, cur => {
        let { sleeping, ...rest } = cur || {};
        return rest;
      });
      this.player = await yaml.readYaml(PLAYER, {});
      await this.advanceTime(m, false);
      let hours = (slept + m) / 60;
      await this.patchStats({ energy: Math.min(100, Math.round((z.energy || 0) + hours * 12.5)) }, true);
      this.state.sleeping = null;
      await this.appendMessage('narrator', String(text || `You wake up at ${clock.hm()}.`), { move: 'wake' });
      await this.reload();
      return { time: clock.label(), slept_hours: Math.round(hours * 10) / 10 };
    },

    // scene.fade {with: [keys] (empty: alone), text, minutes? (default 90), paid?: {from, amount, reason}}: an intimate scene, faded to black.
    fade: async ({ with: withList = [], text = '', minutes = 90, paid } = {}) => {
      let keys = [].concat(withList).map(k => this.mustNpc(k, 'scene.fade').key);
      let names = keys.map(k => this.nameOf(this.cast[k])).join(' & ') || 'myself';
      let id = crypto.randomUUID();
      let where = this.state.placeName;
      let paidLabel = '';
      await this.appendMessage('narrator', String(text || ''), { kind: 'fade', id });
      for (let k of keys) await this.m.npc.remember(k, { day: this.m.clock.day(), when: this.m.clock.label(), kind: 'intimate', text: `A night with ${this.player.name || 'him'} at ${where}.${text ? ' ' + text : ''}` });
      if (paid?.amount) {
        let r = await post('wallet.pay', { from: paid.from || keys[0], amount: paid.amount, reason: paid.reason || 'for the night', key: paid.key || 'fade|' + id });
        paidLabel = '+' + this.yen(r.amount);
      }
      post('diary.auto', keys.length ? `A night with ${names} at ${where}${paidLabel ? ` (${paidLabel})` : ''}. ♡` : `Some me-time at ${where}. ♡`).catch(() => {});
      await this.advanceTime(minutes);
      this.state.fade = { id, keys, text: String(text || ''), with: names, where, paidLabel, ready: false };
      setTimeout(() => {
        if (this.state.fade?.id === id) this.state.fade.ready = true;
        d.update();
      }, 4500);
      await this.reload();
      return { id, time: this.m.clock.label() };
    },
  };

  // ---- seeding ----

  base() {
    return (globalThis.rootPrefix || '/').replace(/\/$/, '') + '/';
  }

  async fetchText(p) {
    let res = await fetch(this.base() + p, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${p}: HTTP ${res.status}`);
    return res.text();
  }

  /** A fresh save: the seed (places, template, acts, closet, purse, goals) plus the player from setup. */
  async seedIfEmpty() {
    let { vfs, yaml } = this.m;
    if (!(await vfs.exists(STATE))) {
      let index = JSON.parse(await this.fetchText('seed/index.json'));
      for (let p of index) {
        let text = await this.fetchText('seed/' + p);
        await vfs.withLock(p, lease => vfs.write(p, text, { lease }), { actor: 'seed' });
      }
      await yaml.ensureDir('chat');
    }
    // Always ensure the player profile is complete from setup (NewGame may have written only {ref},
    // and a raced second init used to bail after STATE existed and leave a thin profile).
    await this.ensurePlayerFromSetup();
  }

  /** Fill missing player fields from game/setup.yaml; keep ref/body/stats when already set. */
  async ensurePlayerFromSetup() {
    let { yaml } = this.m;
    let setup = await yaml.readYaml(SETUP, null);
    if (!setup) {
      let presets = await import('../other/presets.js');
      await yaml.writeYaml(SETUP, (setup = presets.setupFrom(await presets.loadPreset('ojihan'))));
    }
    let pl = setup.player || {};
    let cur = (await yaml.readYaml(PLAYER, null)) || {};
    if (cur.name && cur.appearance !== undefined && cur.personality !== undefined && cur.stats) return;
    await yaml.writeYaml(PLAYER, {
      name: cur.name || pl.name || 'Yuki',
      full_name: cur.full_name || pl.full_name || pl.name || cur.name || 'Yuki',
      age: Math.max(18, Number(cur.age || pl.age) || 18),
      gender: cur.gender || pl.gender || 'man (femboy)',
      pronouns: cur.pronouns || pl.pronouns || 'he/him',
      major: cur.major || pl.major || 'Undeclared',
      year: cur.year || pl.year || 1,
      appearance: cur.appearance || pl.appearance || '',
      ...(comfyMode() ? { appearance_tags: cur.appearance_tags || pl.appearance_tags || '' } : {}),
      personality: cur.personality || pl.personality || '',
      limits: [].concat(cur.limits || pl.limits || []),
      location: cur.location || 'room.bedroom',
      ...(cur.ref || pl.ref ? { ref: cur.ref || pl.ref } : {}),
      ...(cur.body ? { body: cur.body } : {}),
      stats: cur.stats || { energy: 80, charm: 40, grades: 60, rumours: 5 },
      ...(cur.stats_at ? { stats_at: cur.stats_at } : {}),
      daily: cur.daily || {},
      covers: cur.covers || {},
    });
  }

  async loadStatic() {
    let { vfs, yaml } = this.m;
    this.places = {};
    for (let f of await vfs.readdir('places')) {
      let id = f.name.replace(/\.yaml$/, '');
      this.places[id] = (await yaml.readYaml(`places/${f.name}`, {})) || {};
    }
    let acts = (await yaml.readYaml(ACTS, {})) || {};
    this.acts = acts.acts || acts; // game/acts.yaml keeps them under an acts: key
    this.state.setup = (await yaml.readYaml(SETUP, {})) || {};
  }

  /** The template is engine code: every boot copies it into the save and refreshes every NPC's machine. */
  async refreshTemplates() {
    let { yaml, npc } = this.m;
    let tpl = yaml.YAML.parse(await this.fetchText('seed/templates/person.yaml'));
    await yaml.writeYaml('templates/person.yaml', tpl);
    let names = tpl.state_machine.states.map(x => x.name);
    for (let p of await npc.listNpcs()) {
      if (p.custom_machine || JSON.stringify(p.state_machine) === JSON.stringify(tpl.state_machine)) continue;
      await yaml.updateYaml(npc.profilePath(p.key), cur => {
        cur.state_machine = tpl.state_machine;
        if (cur.runtime && !names.includes(cur.runtime.state)) cur.runtime.state = 'start';
        return cur;
      });
    }
  }

  /**
   * Game time stands still while the game is closed: every tick notes when the game was last seen
   * running (localStorage, per save), and on load the clock picks up from that moment.
   */
  async resumeClock() {
    let { yaml, clock } = this.m;
    let key = 'ojihan-seen-' + this.state.save;
    let seen = Number(localStorage.getItem(key)) || 0;
    let a = clock.getAnchor();
    if (seen && a && Date.now() - seen > 15000 && seen > a.real_at) {
      let game_at = a.game_at + (seen - a.real_at) * (a.rate || clock.RATE);
      let st = await yaml.updateYaml(STATE, cur => ({ ...(cur || {}), calendar: { ...a, real_at: Date.now(), game_at } }));
      clock.setAnchor(st.calendar);
    }
    localStorage.setItem(key, String(Date.now()));
  }

  async loadCalendar(fresh = false) {
    let { yaml, clock } = this.m;
    let st = await yaml.updateYaml(STATE, cur => (!fresh && cur?.calendar?.real_at ? cur : { ...(cur || {}), calendar: clock.newAnchor(), last_day: '' }));
    clock.setAnchor(st.calendar);
  }

  /** Jump game time forward. Awake time costs energy (drain), sleep doesn't. */
  async advanceTime(minutes, drain = true) {
    let { yaml, clock } = this.m;
    let m = Math.max(0, Number(minutes) || 0);
    if (!m) return;
    if (drain) await this.drain(0); // settle the energy owed up to now, so the jump is counted once
    let st = await yaml.updateYaml(STATE, cur => ({ ...(cur || {}), calendar: clock.advanced(m) }));
    clock.setAnchor(st.calendar);
    if (drain) await this.drain(m);
    else await yaml.updateYaml(PLAYER, cur => ({ ...(cur || {}), stats_at: clock.nowMs() }));
    this.player = await yaml.readYaml(PLAYER, {});
    await this.tick();
  }

  // ---- the model ----

  async reload() {
    let { yaml, npc } = this.m;
    let [game, player, messages, npcs, brief, events, plans] = await Promise.all([yaml.readYaml(STATE, {}), yaml.readYaml(PLAYER, {}), yaml.readList(CHAT), npc.listNpcs(), yaml.readYaml(BRIEF, null), yaml.readList(EVENTS), yaml.readList(PLANS)]);
    this.player = player || {};
    this.npcs = npcs;
    this.cast = Object.fromEntries(npcs.map(p => [p.key, p]));
    this.events = events;
    this.plans = plans;
    await Promise.all([player?.ref, ...npcs.map(p => p.ref)].filter(r => r && !this.isUrl(r)).map(r => this.blobUrl(r)));
    let s = this.state;
    s.chapter = game?.chapter || '';
    s.place = player?.location || 'room.bedroom';
    if (s.place !== this.musicPlace) {
      this.musicPlace = s.place;
      let at = s.place;
      post('audio.init', at).then(() => post('audio.place', at)).catch(err => console.warn('[life] audio', err));
    }
    let pl = this.places[s.place] || {};
    s.placeName = pl.name || s.place;
    s.area = pl.area || 'room';
    s.areaName = this.areaName(s.area);
    let st = player?.stats || {};
    let outfit = globalThis.state?.closet?.wearingName || '';
    s.me = { name: player?.name || '', full_name: player?.full_name || '', age: player?.age || 18, pronouns: player?.pronouns || 'he/him', major: player?.major || '', year: player?.year || 1, portrait: this.refUrl(player?.ref), energy: st.energy ?? 80, charm: st.charm ?? 40, grades: st.grades ?? 60, rep: st.rumours ?? 0, outfit };
    let people = npcs.map(p => this.personCard(p));
    let regular = p => p.kind === 'ojisan' && (p.regular || (globalThis.state?.wallet?.paidCount?.[p.key] || 0) >= 2);
    s.regulars = people.filter(x => x.known && regular(this.cast[x.key]));
    s.known = people.filter(x => x.known && !regular(this.cast[x.key])).sort((a, b) => String(this.cast[b.key].met_at || '').localeCompare(String(this.cast[a.key].met_at || '')));
    s.present = people.filter(x => x.here);
    if (s.talkTo && !s.present.some(x => x.key === s.talkTo.key)) (this.addressed = ''), (s.talkTo = null); // they walked off
    globalThis.rawctrls?.shop?.refresh?.();
    if (!!this.player.sleeping !== !!s.sleeping) this.showSleep();
    s.following = people.filter(x => x.following);
    this.messages = messages;
    s.count = messages.length;
    // Each place keeps its own conversation: the chat shows what was said here (and every payment).
    let heard = messages.filter(m => m.from !== 'me' && m.from !== 'narrator' && m.kind !== 'money' && (!m.location || m.location === s.place)).length; // someone spoke here: a soft chime
    if (this.heard != null && this.heardAt === s.place && heard > this.heard) globalThis.rawctrls?.audio?.sfx('receive');
    this.heard = heard;
    this.heardAt = s.place;
    let shown = messages.filter(m => !m.location || m.location === s.place || m.kind === 'money').slice(-200).map(m => this.messageCard(m));
    let grew = shown.length > s.shown.length;
    s.shown = shown;
    if (s.tab === 'here') this.seen = shown.length;
    else s.hereUnread = Math.max(0, shown.length - (this.seen ?? shown.length));
    s.setupBox = this.setupOpen && brief ? this.setupBoxFor(brief) : null;
    if (s.profile) s.profile = this.cast[s.profile.key] ? await this.profileCard(this.cast[s.profile.key]) : null;
    this.renderTyping();
    globalThis.rawctrls?.phone?.build?.(); // contacts come from the cast, which is only known now
    this.buildPlaces();
    this.updateClock();
    s.ready = true;
    d.update();
    if (grew) this.scrollLog();
  }

  personCard(p) {
    let k = KINDS[p.kind] || KINDS.local;
    let loc = p.runtime?.location || null;
    let withMe = !!loc && loc === this.state.place;
    let hidden = HIDDEN.includes(p.runtime?.state) && !withMe; // asleep in the same room still counts as here
    let here = !hidden && withMe;
    let wallet = globalThis.state?.wallet;
    let phone = globalThis.state?.phone;
    let date = phone?.nextDateBy?.[p.key];
    return {
      key: p.key,
      name: p.known ? p.name : this.lookOf(p),
      look: this.lookOf(p),
      known: !!p.known,
      portrait: this.refUrl(p.ref),
      kindLabel: p.known ? k.label : '???',
      kindClass: k.cls,
      here,
      following: FOLLOW.includes(p.runtime?.state),
      where: hidden ? (p.runtime?.state === 'sleeping' ? 'Asleep' : 'Not around') : this.places[loc]?.name || 'Somewhere',
      unread: phone?.unreadBy?.[p.key] || 0,
      spentLabel: this.yen(wallet?.spentBy?.[p.key] || 0),
      nextDate: date ? 'Date ' + date : '',
    };
  }

  async profileCard(p) {
    let k = KINDS[p.kind] || KINDS.local;
    let rel = p.runtime?.relations?.player || {};
    let mems = await this.m.npc.memories(p.key);
    let close = (rel.trust || 0) >= 0.25 || p.regular;
    return {
      key: p.key,
      name: p.known ? p.full_name || p.name : 'Someone new',
      age: p.known ? p.age : '?',
      role: p.known ? p.role || k.label : this.lookOf(p),
      portrait: this.refUrl(p.ref),
      kindLabel: p.known ? k.label : 'Stranger',
      kindClass: k.pill,
      met: p.met || '',
      firstImpression: p.first_impression || p.look || '',
      desire: Math.round((rel.desire || 0) * 100),
      trust: Math.round((rel.trust || 0) * 100),
      spentLabel: this.yen(globalThis.state?.wallet?.spentBy?.[p.key] || 0),
      facts: p.facts || [],
      likes: close ? [].concat(p.likes || []).slice(0, 8) : [],
      dislikes: close ? [].concat(p.dislikes || []).slice(0, 6) : [],
      moments: mems.filter(x => x.kind !== 'note').slice(-8).reverse().map(x => ({ when: x.when || x.day || '', text: x.text })),
      hasLine: !!p.line,
      here: this.state.present.some(x => x.key === p.key), // standing next to him: the card offers Talk to
    };
  }

  messageCard(m) {
    let base = { id: m.id, text: m.text, time: m.time };
    if (m.kind === 'money') return { ...base, kind: 'money', amountLabel: (m.amount > 0 ? '+' : '−') + this.yen(Math.abs(m.amount)) };
    if (m.kind === 'fade') return { ...base, kind: 'fade' };
    if (m.from === 'me') { let t = m.to && this.cast[m.to]; return { ...base, kind: 'me', toName: t ? (t.known ? t.name : this.lookOf(t)) : '' }; }
    if (m.from === 'narrator' || !this.cast[m.from]) return { ...base, kind: 'narrator' };
    let p = this.cast[m.from];
    return { ...base, kind: 'npc', from: p.key, name: p.known ? p.name : this.cap(this.lookOf(p)), portrait: this.refUrl(p.ref) };
  }

  renderTyping() {
    this.state.typing = (this.typingKeys || []).map(k => (k === 'narrator' ? 'Something' : this.nameOf(this.cast[k]) || k));
  }

  /** The nearby menu, the map and the quick actions. */
  buildPlaces() {
    let s = this.state;
    let here = this.places[s.place] || {};
    let ids = Object.keys(this.places).filter(id => this.places[id].area === s.area);
    for (let x of here.exits || []) if (!ids.includes(x) && this.places[x]) ids.push(x);
    s.nearby = ids.map(id => this.placeCard(id));
    this.buildMap();
    this.buildMoves();
  }

  buildMap() {
    let s = this.state;
    s.map = Object.entries(AREAS).map(([id, a]) => ({
      id,
      name: this.areaName(id),
      ...a,
      places: Object.keys(this.places)
        .filter(pid => this.places[pid].area === id)
        .map(pid => this.placeCard(pid))
        .filter(p => !s.mapOpenOnly || !p.closed || p.current),
    }));
  }

  placeCard(id) {
    let p = this.places[id] || {};
    let people = this.peopleAt(id).length;
    return { id, name: p.name || id, icon: p.icon || 'nf-fa-location_dot', blurb: p.blurb || '', hours: p.hours === 'always' ? 'Open 24h' : p.hours || '', closed: !this.isOpen(p), closedLabel: this.isOpen(p) ? '' : this.opensLabel(p), current: id === this.state.place, adult: !!p.adult, people };
  }

  buildMoves() {
    let s = this.state;
    let here = this.places[s.place] || {};
    let out = [];
    for (let id of here.acts || []) {
      let a = this.acts[id];
      if (!a) continue;
      if (a.class && !this.classNow(here)) continue;
      let price = a.cost || (a.price && here.price?.[a.price]) || 0;
      out.push({ id: 'act:' + id, label: a.label + (price ? ` · ${this.yen(this.happyHour(here) && a.price === 'drink' ? Math.round(price / 2) : price)}` : ''), icon: a.icon || 'nf-fa-star', cls: TONES.act, hint: a.minutes ? `Takes ${a.minutes} min` : '' });
    }
    if (s.present.length) {
      let strangers = s.present.some(x => !x.known);
      for (let m of SOCIAL) if (!m.strangers || strangers) out.push({ id: 'say:' + m.id, label: m.label, icon: m.icon, cls: TONES[m.tone], hint: m.text });
    }
    s.moves = out;
  }

  // ---- clock, weather, events ----

  updateClock() {
    let { clock } = this.m;
    let now = clock.now();
    let s = this.state;
    s.clock = clock.label(now);
    let w = this.weatherFor(now);
    s.weather = w.label;
    s.weatherIcon = w.icon;
    s.temp = w.temp + '°C';
    s.events = this.computeEvents(now);
  }

  weatherFor(d) {
    let day = Math.floor(d.getTime() / 86400000);
    let r = ((day * 9301 + 49297) % 233280) / 233280;
    let month = d.getMonth();
    let base = [6, 7, 10, 15, 20, 23, 27, 29, 25, 19, 13, 8][month];
    let night = d.getHours() < 6 || d.getHours() >= 19;
    let temp = Math.round(base + (r - 0.5) * 6 - (night ? 4 : 0));
    let [label, icon] = r < 0.45 ? ['Clear', night ? 'nf-weather-night_clear' : 'nf-weather-day_sunny'] : r < 0.75 ? ['Cloudy', 'nf-weather-cloudy'] : base < 4 && r > 0.92 ? ['Snow', 'nf-weather-snow'] : ['Rain', 'nf-weather-rain'];
    return { label, icon, temp };
  }

  computeEvents(now) {
    let s = this.state;
    let here = this.places[s.place] || {};
    let out = [];
    let cls = this.classNow(here, now);
    if (cls) out.push({ id: 'class', kind: 'class', icon: 'nf-fa-chalkboard_user', title: `${cls.course} is in session`, text: `Period ${cls.period} · ${cls.start}–${cls.end}`, action: 'Take a seat', act: 'attend' });
    let next = this.classNext(here, now);
    if (!cls && next) out.push({ id: 'class-next', kind: 'class', icon: 'nf-fa-clock', title: `${next.course} starts at ${next.start}`, text: here.name });
    if (this.happyHour(here, now)) out.push({ id: 'happy', kind: 'venue', icon: 'nf-md-glass_cocktail', title: 'Happy hour!', text: `Drinks half price until ${here.happy_hour.split('-')[1]}` });
    out.push(...this.upcoming(now));
    let t = now.getTime();
    for (let e of this.events) if (e.until > t && (e.place === s.place || e.place === '*')) out.push({ id: e.id, kind: e.kind, icon: e.icon || (e.kind === 'eyes' ? 'nf-fa-eye' : e.kind === 'news' ? 'nf-fa-bullhorn' : 'nf-fa-star'), title: e.title, text: e.text, ...(e.action ? { action: e.action } : {}), ...(e.go ? { go: e.go } : {}), ...(e.once ? { once: true } : {}) });
    return out;
  }

  /** Every few seconds: the clock, a new day, energy, bills, dates. */
  async tick() {
    if (!this.m) return;
    let { clock, yaml } = this.m;
    localStorage.setItem('ojihan-seen-' + this.state.save, String(Date.now()));
    let today = clock.day();
    let game = await yaml.readYaml(STATE, {});
    if (game.last_day !== today) {
      await yaml.updateYaml(STATE, cur => ({ ...(cur || {}), last_day: today }));
      if (game.last_day) this.emit('day', 'start', { token: 'day|' + this.state.save + '|' + today, day: today, label: clock.label(), yesterday: game.last_day, context: this.context() });
    }
    let last = Number(this.player.stats_at) || 0;
    if (!last || clock.nowMs() - last >= 1800000) await this.drain();
    await post('wallet.dueCheck').catch(() => {});
    await post('phone.dateCheck').catch(() => {});
    this.updateClock();
    this.buildMoves();
    d.update();
  }

  /**
   * Awake time costs energy: 3 an hour. minutes: an explicit jump (time.advance); otherwise the
   * time since stats_at (the game clock ticking on its own).
   */
  async drain(minutes = null) {
    let { yaml, clock } = this.m;
    await yaml.updateYaml(PLAYER, cur => {
      let now = clock.nowMs();
      let since = Number(cur?.stats_at) || now;
      let m = minutes ? Number(minutes) : Math.max(0, (now - since) / 60000);
      let st = { energy: 80, ...(cur?.stats || {}) };
      st.energy = Math.max(0, Math.round((st.energy - (m / 60) * 3) * 10) / 10);
      return { ...(cur || {}), stats: st, stats_at: now };
    });
    this.player = await yaml.readYaml(PLAYER, {});
  }

  async patchStats(delta = {}, set = false) {
    let out;
    await this.m.yaml.updateYaml(PLAYER, cur => {
      let st = { energy: 80, charm: 40, grades: 60, rumours: 0, ...(cur?.stats || {}) };
      for (let k of ['energy', 'charm', 'grades', 'rumours']) if (delta[k] != null) st[k] = Math.max(0, Math.min(100, Math.round(set ? Number(delta[k]) : st[k] + Number(delta[k]))));
      out = st;
      return { ...(cur || {}), stats: st };
    });
    return out;
  }

  // ---- doing things ----

  async moveTo(id) {
    let s = this.state;
    s.roomMenu = false;
    let from = s.place;
    let p = this.places[id];
    if (!p || id === from) return false;
    if (!this.isOpen(p)) return globalThis.rawctrls?.audio?.sfx('prohibited'), this.notice(`${p.name} is closed right now (${p.hours}).`), false;
    let cover = p.price?.cover || 0;
    let day = this.m.clock.day();
    if (cover && this.player.covers?.[id] !== day) {
      if ((globalThis.state?.wallet?.balance || 0) < cover) return this.notice(`The cover at ${p.name} is ${this.yen(cover)}. Your purse says no.`), globalThis.rawctrls?.audio?.sfx('prohibited'), false;
      await post('wallet.spend', { amount: cover, reason: `Cover charge · ${p.name}`, key: `cover|${id}|${day}` });
    }
    globalThis.rawctrls?.audio?.sfx('steps');
    let travel = this.places[from]?.area === p.area ? 2 : 15;
    await this.m.yaml.updateYaml(PLAYER, cur => ({ ...(cur || {}), location: id, covers: cover ? { ...(cur?.covers || {}), [id]: day } : cur?.covers || {} }));
    let followers = this.state.following.map(x => x.key);
    for (let k of followers) await this.m.npc.patchRuntime(k, { location: id });
    this.addressed = '';
    this.state.talkTo = null;
    await this.advanceTime(travel);
    await this.reload();
    this.state.tab = 'here';
    this.emit('player', 'move', { token: `move|${Date.now()}`, from, to: id, place: this.placeInfo(id), followers, present: this.state.present.map(x => this.brief(this.cast[x.key])), ...(this.crowd(id) ? { crowd: this.crowd(id) } : {}), context: this.context() });
    return true;
  }

  async doAct(id) {
    let a = this.acts[id];
    let here = this.places[this.state.place] || {};
    if (!a || !(here.acts || []).includes(id)) return;
    let { clock } = this.m;
    let st = this.player.stats || {};
    if (id === 'sleep') return this.startSleep(a, here);
    if (a.daily && this.player.daily?.[id] === clock.day()) return this.notice('Already did that today ♡');
    if ((a.energy || 0) < 0 && (st.energy ?? 80) < 8) return this.notice('Too tired… a nap first?');
    let minutes = Number(a.minutes) || 0;
    let cls = null;
    if (a.class) {
      cls = this.classNow(here);
      if (!cls) return this.notice('No class in here right now.');
      minutes = Math.max(10, this.toMin(cls.end) - clock.minutes());
    }
    if (a.until) {
      // Until the next morning, but never more than ten hours (a nap at 08:00 isn't a 23-hour sleep).
      minutes = Math.min(600, (this.toMin(a.until) - clock.minutes() + 1440) % 1440 || 600);
    }
    let price = a.cost || (a.price && here.price?.[a.price]) || 0;
    if (price && a.price === 'drink' && this.happyHour(here)) price = Math.round(price / 2);
    if (price) {
      if ((globalThis.state?.wallet?.balance || 0) < price) return this.notice(`That's ${this.yen(price)}. Your purse is crying.`);
      await post('wallet.spend', { amount: price, reason: `${a.label} · ${here.name}` });
    }
    let before = clock.label();
    await this.advanceTime(minutes, !a.until);
    let delta = {};
    for (let k of ['energy', 'charm', 'grades']) if (a[k]) delta[k] = a[k];
    await this.patchStats(delta, false);
    if (a.until) await this.patchStats({ energy: a.energy ?? 100 }, true);
    if (a.daily) await this.m.yaml.updateYaml(PLAYER, cur => ({ ...(cur || {}), daily: { ...(cur?.daily || {}), [id]: clock.day() } }));
    let line = { sleep: `You curl up with your plushies and sleep until ${clock.hm()}. ♡`, attend: `You sit through ${cls?.course || 'class'} until ${clock.hm()}.` }[id] || `${a.label}. ♡`;
    await this.appendMessage('narrator', line, { move: 'act:' + id });
    this.emit('player', 'act', { token: `act|${id}|${Date.now()}`, act: id, label: a.label, minutes, from_time: before, ...(cls ? { class: cls } : {}), ...(price ? { paid: price } : {}), place: this.placeInfo(this.state.place), present: this.state.present.map(x => this.brief(this.cast[x.key])), context: this.context() });
  }

  /**
   * Sleep: the meta-NPC decides when and how he wakes (an alarm, a phone call, the man next to him),
   * with player.wake. If nobody answers within a minute and a half, he wakes on his own at the usual time.
   */
  async startSleep(a, here) {
    let { clock, yaml } = this.m;
    let minutes = Math.min(600, (this.toMin(a.until || '07:00') - clock.minutes() + 1440) % 1440 || 600);
    let defaultAt = new Date(clock.nowMs() + minutes * 60000);
    let sleeping = { since: clock.iso(), since_ms: clock.nowMs(), default_min: minutes, energy: this.player.stats?.energy ?? 50 };
    await yaml.updateYaml(PLAYER, cur => ({ ...(cur || {}), sleeping }));
    this.player = await yaml.readYaml(PLAYER, {});
    await this.appendMessage('narrator', `You curl up and drift off… 💤`, { move: 'act:sleep' });
    this.showSleep();
    this.emit('player', 'sleep', { token: `sleep|${sleeping.since}`, since: clock.label(), default_wake: clock.hm(defaultAt), place: this.placeInfo(this.state.place), present: this.state.present.map(x => this.brief(this.cast[x.key])), context: this.context() });
  }

  showSleep() {
    let z = this.player.sleeping;
    if (!z) return void (this.state.sleeping = null);
    let { clock } = this.m;
    this.state.sleeping = { since: clock.hm(new Date(z.since_ms)), defaultLabel: clock.hm(new Date(z.since_ms + z.default_min * 60000)), with: this.state.present.map(x => x.name).join(' & ') };
    clearTimeout(this.sleepTimer);
    this.sleepTimer = setTimeout(() => this.player.sleeping?.since === z.since && this.actions.wake({ text: 'Your alarm chirps. You slept straight through.' }).catch(() => {}), 90000);
  }

  async sendChat(text, { move } = {}) {
    globalThis.rawctrls?.audio?.sfx('send');
    let mentions = this.mentionsIn(text);
    let target = mentions[0] || (this.cast[this.addressed]?.runtime?.location === this.state.place ? this.addressed : '');
    let msg = await this.appendMessage('me', text, { ...(move ? { move } : {}), ...(target ? { to: target } : {}) });
    let wake;
    let mode;
    if (mentions.length) {
      mode = 'mentioned';
      wake = mentions.map(k => this.brief(this.cast[k]));
    } else {
      mode = 'room';
      let score = p => {
        let pf = p.personality?.['16pf'] || {};
        return (Number(pf.warmth) || 5) + (Number(pf.liveliness) || 5) + (Number(pf.social_boldness) || 5) + Math.random() * 6 + (p.key === target ? 50 : 0) + (p.key === this.lastSpeaker ? 8 : 0);
      };
      wake = this.state.present.map(x => this.cast[x.key]).sort((a, b) => score(b) - score(a)).map(p => this.brief(p));
    }
    this.emit('chat', 'player', { id: msg.id, text, time: msg.time, ...(move ? { move } : {}), mode, wake, ...(target ? { addressing: target } : {}), context: this.context() });
  }

  async appendMessage(from, text, { time, location, kind, id = crypto.randomUUID(), move, amount, to } = {}) {
    let msg = { id, from, text, time: time || this.m.clock.hm(), at: this.m.clock.iso(), location: location ?? this.state.place, ...(kind ? { kind } : {}), ...(move ? { move } : {}), ...(amount != null ? { amount } : {}), ...(to ? { to } : {}) };
    await this.m.yaml.appendYamlItem(CHAT, msg);
    await this.reload();
    return msg;
  }

  // ---- helpers ----

  emit(type, op, extra) {
    this.bridge?.emitEvent(type, op, extra);
  }

  context() {
    let s = this.state;
    let pl = this.places[s.place] || {};
    let now = this.m?.clock?.now() || new Date();
    let wallet = globalThis.state?.wallet;
    let closet = globalThis.state?.closet;
    return {
      save: s.save,
      time: this.m?.clock?.label(now) || '',
      weekday: now.toLocaleDateString('en-GB', { weekday: 'long' }),
      place: s.place,
      place_name: s.placeName,
      area: s.area,
      open: this.isOpen(pl, now),
      weather: `${s.weather}, ${s.temp}`,
      present: s.present.map(x => this.brief(this.cast[x.key])),
      ...(s.following.length ? { following: s.following.map(x => x.key) } : {}),
      ...(s.events.length ? { banners: s.events.map(e => e.title) } : {}),
      player: {
        name: this.player.name || '',
        age: this.player.age || 18,
        pronouns: this.player.pronouns || 'he/him',
        outfit: closet?.wearingName || '',
        outfit_vibe: closet?.wearingVibe || '', // what anyone can see, outer layers first (closet.outfit has every layer's spec)
        exposure: closet?.exposure ?? null, // 0 bundled up … 100 barely there
        made_up: this.player.daily?.makeup === this.m?.clock?.day(),
        ...(this.player.stats || {}),
        money: wallet?.balance ?? null,
      },
    };
  }

  playerCard() {
    let { stats, daily, covers, stats_at, ...rest } = this.player;
    return { ...rest, stats };
  }

  brief(p) {
    if (!p) return null;
    return { key: p.key, name: p.name, known: !!p.known, look: this.lookOf(p), kind: p.kind, state: p.runtime?.state, location: p.runtime?.location ?? null };
  }

  /** A place where men gather (places/*.yaml crowd: 'min-max'), when open: how many should be about, and how many to add. */
  crowd(id) {
    let p = this.places[id] || {};
    let m = /^(\d+)\s*-\s*(\d+)$/.exec(String(p.crowd || ''));
    if (!m || !this.isOpen(p)) return null;
    let [min, max] = [Number(m[1]), Number(m[2])];
    let here = this.state.present.filter(x => this.cast[x.key]?.kind !== 'staff').length;
    return { min, max, here, add: Math.max(0, min - here), note: `A gathering place: ${min}-${max} people should be around (mostly men, a mix of new faces and regulars). ${here} are here. Create at least ${Math.max(0, min - here)} more with npc.create here:true, varied in age, type and wallet, then narrate the room.` };
  }

  placeInfo(id) {
    let p = this.places[id] || {};
    return { id, name: p.name, area: p.area, kind: p.kind, description: p.description, hours: p.hours, open: this.isOpen(p), adult: !!p.adult, ...(this.classNow(p) ? { class_now: this.classNow(p) } : {}), ...(this.happyHour(p) ? { happy_hour: true } : {}) };
  }

  setupBoxFor(brief) {
    let done = !!brief.applied;
    let steps = [
      { label: 'Unpacking at Sunny Heights', done: true },
      { label: this.player.ref ? 'Your portrait ♡' : 'Drawing your portrait', done: !!this.player.ref },
      { label: this.player.body ? 'Wardrobe base ♡' : 'Drawing your wardrobe base', done: !!this.player.body },
      { label: 'The town wakes up (the meta-NPC reads your brief)', done },
    ];
    return { portrait: this.player.ref ? this.refUrl(this.player.ref) : '', done, note: done ? 'Everything is ready. Go get them, cutie.' : brief.progress?.note || (this.state.linked ? 'The meta-NPC is reading your brief…' : 'Waiting for the harness to connect…'), pct: Math.round((steps.filter(x => x.done).length / steps.length) * 100), steps };
  }

  /** Face portrait for UI; body (wardrobe base) preferred for outfit image gens. */
  genRef() {
    return this.player.body || this.player.ref || '';
  }

  peopleAt(id) {
    return this.npcs.filter(p => p.runtime?.location === id && !HIDDEN.includes(p.runtime?.state));
  }

  isOpen(p, now = this.m?.clock?.now() || new Date()) {
    if (!p?.hours || p.hours === 'always') return true;
    let [a, b] = p.hours.split('-').map(x => this.toMin(x));
    let t = now.getHours() * 60 + now.getMinutes();
    return a <= b ? t >= a && t < b : t >= a || t < b;
  }

  /** A closed place's "Opens 10:00" (or "Opens in 25m" when it's close). */
  opensLabel(p, now = this.m?.clock?.now() || new Date()) {
    if (!p?.hours || p.hours === 'always') return '';
    let start = p.hours.split('-')[0].trim();
    let wait = (this.toMin(start) - (now.getHours() * 60 + now.getMinutes()) + 1440) % 1440;
    return wait <= 60 ? `Opens in ${wait}m` : `Opens ${start}`;
  }

  happyHour(p, now = this.m?.clock?.now() || new Date()) {
    return !!p?.happy_hour && this.isOpen({ hours: p.happy_hour }, now);
  }

  classNow(p, now = this.m?.clock?.now() || new Date()) {
    let t = now.getHours() * 60 + now.getMinutes();
    for (let c of p?.classes || []) {
      let [a, b] = PERIODS[c.period] || [];
      if (a && (c.days || []).includes(now.getDay()) && t >= this.toMin(a) && t < this.toMin(b)) return { course: c.course, period: c.period, start: a, end: b, ...(c.teacher ? { teacher: c.teacher } : {}) };
    }
    return null;
  }

  /** Upcoming: today's dates and plans, and the next class anywhere on campus, soonest first, each with a way there. */
  upcoming(now) {
    let s = this.state;
    let t = now.getTime();
    let hm = ms => this.m.clock.hm(new Date(ms));
    let soon = ms => { let m = Math.round((ms - t) / 60000); return m <= 0 ? 'now' : m < 60 ? `in ${m} min` : `in ${Math.floor(m / 60)}h${m % 60 ? ' ' + String(m % 60).padStart(2, '0') : ''}`; };
    let endOfDay = new Date(now); endOfDay.setHours(23, 59, 59, 999);
    let horizon = Math.max(endOfDay.getTime(), t + 6 * 3600000); // the rest of today, or the next six hours after dark
    let items = [];
    let go = place => (place && place !== s.place ? { action: 'Go there', go: place, emit: false } : {});
    let placeName = id => this.places[id]?.name || id;
    for (let dt of globalThis.rawctrls?.phone?.dates || []) {
      if (!['booked', 'started'].includes(dt.status) || dt.at > horizon || t - dt.at > 3600000) continue;
      let who = this.cast[dt.with] ? this.nameOf(this.cast[dt.with]) : dt.with;
      items.push({ at: dt.at, id: 'date-' + dt.id, kind: 'eyes', icon: 'nf-fa-calendar_heart', title: `Date with ${who} · ${hm(dt.at)}`, text: `${placeName(dt.place)} · ${soon(dt.at)}${dt.note ? ' · ' + dt.note : ''}`, ...go(dt.place) });
    }
    for (let p of this.plans || []) {
      if (p.at > horizon || t - p.at > 3600000) continue;
      let who = p.with && this.cast[p.with] ? ' · ' + this.nameOf(this.cast[p.with]) : '';
      items.push({ at: p.at, id: 'plan-' + p.id, kind: 'eyes', icon: 'nf-fa-location_dot', title: `${p.title} · ${hm(p.at)}`, text: `${placeName(p.place)}${who} · ${soon(p.at)}${p.note ? ' · ' + p.note : ''}`, ...go(p.place) });
    }
    let cls = this.nextClassAnywhere(now);
    if (cls && cls.place !== s.place) items.push({ at: cls.at, id: 'class-up', kind: 'class', icon: 'nf-fa-chalkboard_user', title: `${cls.course} · ${cls.start}`, text: `${placeName(cls.place)} · ${soon(cls.at)}`, ...go(cls.place) });
    return items.sort((a, b) => a.at - b.at).map(({ at, ...x }) => x);
  }

  /** The soonest class starting within 90 minutes (or under way for under 15), on any campus room. */
  nextClassAnywhere(now) {
    let t = now.getHours() * 60 + now.getMinutes();
    let best = null;
    for (let [id, p] of Object.entries(this.places)) {
      for (let c of p.classes || []) {
        let [a] = PERIODS[c.period] || [];
        if (!a || !(c.days || []).includes(now.getDay())) continue;
        let d = this.toMin(a) - t;
        if (d > 90 || d < -15) continue;
        if (!best || d < best.d) best = { d, place: id, course: c.course, start: a, at: now.getTime() + d * 60000 };
      }
    }
    return best;
  }

  planTime(at) {
    let str = String(at).trim();
    let now = this.m.clock.now();
    let m = str.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})$/);
    if (m) { let d = new Date(m[1] + 'T00:00:00'); d.setHours(+m[2], +m[3], 0, 0); return d.getTime(); }
    m = str.match(/^(\d{1,2}):(\d{2})$/);
    if (!m) throw new Error('plan.add: at must be "HH:MM" or "YYYY-MM-DD HH:MM"');
    let d = new Date(now); d.setHours(+m[1], +m[2], 0, 0);
    if (d.getTime() < now.getTime() - 3600000) d.setDate(d.getDate() + 1);
    return d.getTime();
  }

  classNext(p, now = this.m?.clock?.now() || new Date()) {
    let t = now.getHours() * 60 + now.getMinutes();
    for (let c of p?.classes || []) {
      let [a, b] = PERIODS[c.period] || [];
      if (a && (c.days || []).includes(now.getDay()) && this.toMin(a) > t && this.toMin(a) - t <= 30) return { course: c.course, period: c.period, start: a, end: b };
    }
    return null;
  }

  toMin(hm) {
    let [h, m] = String(hm).split(':').map(Number);
    return h * 60 + (m || 0);
  }

  areaName(id) {
    let s = this.state.setup || {};
    return id === 'room' ? 'Sunny Heights' : id === 'uni' ? s.university || 'Seiran University' : s.town || 'Sakuragaoka';
  }

  metLabel() {
    return `${this.m.clock.now().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} at ${this.state.placeName}`;
  }

  mustNpc(key, op) {
    let p = this.resolve(key);
    if (!p) throw new Error(`${op}: unknown NPC ${key}`);
    return p;
  }

  resolve(x) {
    let q = String(x || '').trim().toLowerCase();
    if (!q) return null;
    return this.cast[q] || this.npcs.find(p => p.id === x || String(p.name || '').toLowerCase() === q || String(p.full_name || '').toLowerCase() === q) || null;
  }

  mentionsIn(text) {
    let out = [];
    for (let [, word] of String(text).matchAll(/(?:^|\s)@([^\s@]+)/g)) {
      let w = word.replace(/[.,!?;:)'"…~]+$/, '').toLowerCase();
      let p = this.npcs.find(p => p.known && (p.key === w || String(p.name || '').toLowerCase() === w));
      if (p && !out.includes(p.key)) out.push(p.key);
    }
    return out;
  }

  lookOf(p) {
    return p?.look || 'someone';
  }

  nameOf(p) {
    return p ? (p.known ? p.name : this.lookOf(p)) : '';
  }

  cap(s) {
    return String(s || '').replace(/^./, c => c.toUpperCase());
  }

  yen(n) {
    return '¥' + Math.round(Number(n) || 0).toLocaleString('en-US');
  }

  notice(text) {
    this.state.notice = String(text || '');
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.state.notice = '';
      d.update();
    }, 3500);
    d.update();
  }

  scrollLog() {
    requestAnimationFrame(() => {
      let el = this.logEl;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }

  isUrl(ref) {
    return /^(media|ref)\//.test(ref) || /^(https?|data|blob):/.test(ref);
  }

  refUrl(ref) {
    if (!ref) return 'media/silhouette.svg';
    if (this.isUrl(ref)) return ref;
    return this.urls.get(ref) || 'media/silhouette.svg';
  }

  async blobUrl(path) {
    if (this.urls.has(path)) return this.urls.get(path);
    let blob = await this.m.vfs.readBlob(path).catch(() => null);
    if (!blob) return null;
    let url = URL.createObjectURL(blob);
    this.urls.set(path, url);
    return url;
  }

  ext(mime) {
    return { 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' }[mime] || '.jpg';
  }

  async storeBlob(path, base64, mime) {
    let blob = new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], { type: mime || 'image/jpeg' });
    await this.m.vfs.withLock(path, lease => this.m.vfs.writeBlob(path, blob, { lease }));
    let old = this.urls.get(path);
    if (old) URL.revokeObjectURL(old);
    this.urls.delete(path);
    return { path };
  }
}
