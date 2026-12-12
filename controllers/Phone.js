// The player's phone: LINE-style chats with the people who gave him their contact, and dates.
//
//   phone/messages.yaml  append-only [{ id, with: <npc key>, mine: bool, kind: text|date|selfie, text, at (game ISO), time }]
//   phone/read.yaml      { <npc key>: ISO of the last message the player has seen }
//   phone/dates.yaml     [{ id, with, at (game ms), place, note, status: booked|started|missed|cancelled }]
//
// An NPC is a contact once profile.line is true (phone.add, after they agree in chat).
import { ONLY_THESE } from '../other/garments.js';
let MSGS = 'phone/messages.yaml';
let READ = 'phone/read.yaml';
let DATES = 'phone/dates.yaml';
let GALLERY = 'phone/gallery.yaml'; // pictures he kept without sending: [{ path, shows, at }]

export default class Phone {
  state = {
    ready: false,
    threads: [], // every contact: { key, name, portrait, last, time, unread }
    shownThreads: [],
    q: '',
    current: '',
    thread: null, // { key, name, portrait, status, messages: [{ id, mine, other, kind, text, time, read, dateLabel }] }
    draft: '',
    unread: 0,
    unreadBy: {},
    upcoming: [], // dates within the next 3 hours (or under way): { id, name, time, place, placeName, note }
    nextDateBy: {}, // npc key → "Fri 20:00"
    photo: null, // the photo modal: { prompt, caption, src, candidates: [{ i, src, chosen }], generating, error, generated }
  };

  msgs = [];
  read = {};
  dates = [];

  get life() {
    return globalThis.rawctrls?.life || null;
  }

  get m() {
    return this.life?.m;
  }

  actions = {
    init: async () => {
      await this.sync();
      this.state.ready = true;
    },

    sync: () => this.sync(),

    opened: () => this.markRead(),

    filter: () => this.filter(),

    bindLog: el => {
      this.logEl = el;
      this.scroll();
    },

    open: async key => {
      this.state.current = key;
      this.build(); // the thread shows at once, even before any message (markRead only syncs when there is one)
      await this.markRead();
      this.scroll();
    },

    openWith: async key => {
      let p = this.life.cast[key];
      if (!p?.line) return this.life.notice("You don't have his LINE yet.");
      this.life.state.profile = null;
      this.life.state.tab = 'phone';
      await this.actions.open(key);
    },

    send: async () => {
      let key = this.state.current;
      let text = this.state.draft.trim();
      if (!key || !text) return;
      this.state.draft = '';
      globalThis.rawctrls?.audio?.sfx('send');
      let msg = await this.append({ with: key, mine: true, kind: 'text', text });
      this.wake('message', key, { id: msg.id, text });
    },

    // The camera button: a modal to upload pictures, generate some from a description (his portrait as reference),
    // refine up to two of them into new ones, resend old ones, and send any number at once.
    selfie: () => {
      if (!this.state.current) return;
      let closet = globalThis.state?.closet;
      let outfit = closet?.wearingVibe ? `, wearing ${closet.wearingVibe}` : '';
      this.state.photo = { prompt: `A cute mirror selfie in my bedroom${outfit}, playful smile, peace sign.${outfit ? ' ' + ONLY_THESE : ''}`, caption: '', candidates: [], gallery: this.gallery(), picks: [], selected: [], change: '', generating: 0, refining: false, error: '' };
    },

    closePhoto: () => { if (!this.state.photo?.generating) this.state.photo = null },

    pickFile: () => document.querySelector('#photo_upload')?.click(),

    uploadPhoto: async ev => {
      let box = this.state.photo;
      let files = [...(ev?.target?.files || [])];
      if (!box || !files.length) return;
      for (let file of files) {
        if (!/^image\//.test(file.type)) continue;
        let src = await new Promise((res, rej) => {
          let r = new FileReader();
          r.onload = () => res(r.result);
          r.onerror = rej;
          r.readAsDataURL(file);
        });
        let c = { id: 'c' + Math.random().toString(36).slice(2, 8), src, shows: '', upload: true };
        box.candidates = [c, ...box.candidates];
        box.picks.push(c.id);
      }
      ev.target.value = '';
      this.photoPicks();
    },

    // Generate n new pictures. refine: from the (up to two) selected pictures instead of his portrait, so each round
    // changes what is already there ("now sitting on the bed", "make the socks striped").
    generatePhoto: async (n, refine = false) => {
      let box = this.state.photo;
      if (!box || box.generating) return;
      let text = (refine ? box.change : box.prompt).trim();
      if (!text) return void (box.error = refine ? 'Say what to change first ♡' : 'Describe the photo first ♡');
      let from = refine ? box.selected.slice(0, 2) : [];
      if (refine && !from.length) return void (box.error = 'Select one or two pictures to start from.');
      box.error = '';
      box.generating = n;
      box.refining = refine;
      d.update();
      try {
        let pl = this.life.player;
        let genRef = this.life.genRef?.() || pl.body || pl.ref;
        let refs = refine ? await Promise.all(from.map(x => this.toDataUrl(x.src))) : genRef ? [await this.dataUrl(genRef)] : [];
        let prompt = refine ? text : `${text}${genRef === pl.body ? ` ${ONLY_THESE} Strip every garment from the reference and replace with only the outfit described.` : ''}`;
        let res = await fetch('http://127.0.0.1:8783/portrait', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ n, kind: refine ? 'phone_refine' : 'phone', aspect: '2:3', prompt, refs }) });
        let out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(out.error || 'HTTP ' + res.status);
        let shows = refine ? [from.map(x => x.shows).filter(Boolean).join(' / '), text].filter(Boolean).join(', then: ') : text;
        if (this.state.photo === box) box.candidates = [...out.images.map(src => ({ id: 'c' + Math.random().toString(36).slice(2, 8), src, shows, upload: false })), ...box.candidates].slice(0, 40);
      } catch (err) {
        box.error = /Failed to fetch|NetworkError/i.test(String(err?.message)) ? 'The harness bridge is offline (npm run dbgserver), so only uploads work right now.' : String(err?.message || err);
      }
      box.generating = 0;
      box.refining = false;
      this.photoPicks();
    },

    // Tap a picture (new or sent before) to select it; tap again to drop it.
    // Keep the selected new pictures in the gallery (the picker's "sent before" row) without sending them.
    savePhotos: async () => {
      let box = this.state.photo;
      let fresh = (box?.selected || []).filter(x => !x.path);
      if (!fresh.length) return;
      for (let x of fresh) {
        let blob = await (await fetch(x.src)).blob();
        let ext = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif' }[blob.type] || '.webp';
        let path = `phone/media/${crypto.randomUUID()}${ext}`;
        await this.m.vfs.withLock(path, lease => this.m.vfs.writeBlob(path, blob, { lease }));
        await this.life.blobUrl(path);
        await this.m.yaml.appendYamlItem(GALLERY, { path, shows: x.shows || '', at: this.m.clock.iso() });
        box.candidates = box.candidates.filter(c => c.src !== x.src); // it's in the gallery now
      }
      await this.sync();
      box.gallery = this.gallery();
      box.picks = [];
      this.photoPicks();
      this.life.notice(`Saved ${fresh.length} to your gallery ♡`);
    },

    togglePhoto: id => {
      let box = this.state.photo;
      if (!box) return;
      box.picks = box.picks.includes(id) ? box.picks.filter(x => x !== id) : [...box.picks, id];
      this.photoPicks();
    },

    sendPhoto: async () => {
      let box = this.state.photo;
      let key = this.state.current;
      if (!box?.selected.length || !key) return;
      let caption = box.caption.trim();
      let sent = [];
      for (let x of box.selected) {
        let path = x.path;
        if (!path) {
          let blob = await (await fetch(x.src)).blob();
          let ext = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif' }[blob.type] || '.webp';
          path = `phone/media/${crypto.randomUUID()}${ext}`;
          await this.m.vfs.withLock(path, lease => this.m.vfs.writeBlob(path, blob, { lease }));
          await this.life.blobUrl(path);
        }
        sent.push({ path, shows: x.shows });
      }
      this.state.photo = null;
      globalThis.rawctrls?.audio?.sfx('send');
      let ids = [];
      for (let [i, x] of sent.entries()) {
        let last = i === sent.length - 1;
        let msg = await this.append({ with: key, mine: true, kind: 'photo', path: x.path, text: last ? caption : '', ...(x.shows ? { shows: x.shows } : {}) });
        ids.push(msg.id);
      }
      let closet = globalThis.state?.closet;
      let photos = sent.map(x => ({ shows: x.shows || '(an uploaded photo: go by the caption and the conversation)' }));
      this.wake('selfie', key, { id: ids.at(-1), ids, caption, count: photos.length, photos, shows: photos.map(p => p.shows).join(' | '), outfit: closet?.wearingName || '', made_up: this.life.player.daily?.makeup === this.m.clock.day() });
    },

    proposeMeet: async () => {
      let key = this.state.current;
      if (!key) return;
      let msg = await this.append({ with: key, mine: true, kind: 'text', text: 'Are you free sometime? I want to see you 🥺' });
      this.wake('date_request', key, { id: msg.id });
    },

    // ---- harness ops ----

    // phone.add {key}: they gave the player their LINE (they must be known).
    add: async ({ key } = {}) => {
      let p = this.life.mustNpc(key, 'phone.add');
      if (!p.known) throw new Error('phone.add: the player must know them first (npc.meet)');
      await this.m.npc.patchProfile(p.key, { line: true });
      await post('life.refresh');
      await this.sync();
      return { key: p.key, line: true };
    },

    // phone.say {from, text}: a text from a contact (asleep or busy people answer later: phone_attention).
    say: async ({ from, text } = {}) => {
      let p = this.life.mustNpc(from, 'phone.say');
      if (!p.line) throw new Error(`phone.say: ${p.key} doesn't have the player's LINE (phone.add first)`);
      if (!String(text || '').trim()) throw new Error('phone.say: text required');
      this.typingKey = this.typingKey === p.key ? '' : this.typingKey;
      let msg = await this.append({ with: p.key, mine: false, kind: 'text', text: String(text) });
      if (this.state.current !== p.key || this.life.state.tab !== 'phone') this.life.notice(`${p.name}: ${String(text).slice(0, 60)}`);
      return { id: msg.id };
    },

    typing: ({ from, on = true } = {}) => {
      let p = this.life.mustNpc(from, 'phone.typing');
      this.typingKey = on ? p.key : '';
      this.build();
      return true;
    },

    history: ({ key, limit = 30 } = {}) => {
      let p = this.life.mustNpc(key, 'phone.thread');
      return this.msgs.filter(m => m.with === p.key).slice(-limit);
    },

    // phone.date {key, at: "HH:MM" (today, or tomorrow if past) | "YYYY-MM-DD HH:MM", place, note?}: they agreed to meet.
    book: async ({ key, at, place, note = '' } = {}) => {
      let p = this.life.mustNpc(key, 'phone.date');
      if (!this.life.places[place]) throw new Error('phone.date: unknown place ' + place + ' (places.list)');
      let ms = this.parseAt(at);
      if (!ms) throw new Error('phone.date: at must be "HH:MM" or "YYYY-MM-DD HH:MM"');
      let dt = { id: 'date-' + Math.random().toString(36).slice(2, 8), with: p.key, at: ms, place, note: String(note), status: 'booked' };
      await this.m.yaml.updateYaml(DATES, list => [...(list || []), dt]);
      await this.append({ with: p.key, mine: false, kind: 'date', text: `${this.when(ms)} · ${this.life.places[place].name}${note ? ' · ' + note : ''}` });
      return { ...dt, when: this.when(ms) };
    },

    cancelDate: async ({ id } = {}) => {
      await this.m.yaml.updateYaml(DATES, list => (list || []).map(x => (x.id === id ? { ...x, status: 'cancelled' } : x)));
      await this.sync();
      return true;
    },

    dates: () => this.dates.map(x => ({ ...x, when: this.when(x.at) })),

    // A date starts when the player is at its place around its time; one missed by an hour is missed.
    dateCheck: async () => {
      if (!this.m) return;
      let now = this.m.clock.nowMs();
      for (let dt of this.dates.filter(x => x.status === 'booked')) {
        let status = '';
        if (now > dt.at + 3600000) status = 'missed';
        else if (now >= dt.at - 900000 && this.life.state.place === dt.place) status = 'started';
        if (!status) continue;
        await this.m.yaml.updateYaml(DATES, list => (list || []).map(x => (x.id === dt.id ? { ...x, status } : x)));
        this.life.emit('date', status === 'started' ? 'start' : 'missed', { token: `date|${dt.id}|${status}`, date: { ...dt, when: this.when(dt.at), place_name: this.life.places[dt.place]?.name }, npc: this.life.brief(this.life.cast[dt.with]), context: this.life.context() });
      }
      this.buildDates();
    },
  };

  wake(kind, key, extra) {
    let p = this.life.cast[key];
    this.life.emit('phone', kind, { token: `phone|${kind}|${extra.id}`, to: key, npc: this.life.brief(p), state: p?.runtime?.state, phone_attention: this.m.npc.phoneAttention(p), ...extra, recent: this.msgs.filter(m => m.with === key).slice(-8).map(({ mine, text, time }) => ({ mine, text, time })), context: this.life.context() });
  }

  /** Selection bookkeeping for the photo modal: chosen flags, and the selected pictures in the order picked. */
  photoPicks() {
    let box = this.state.photo;
    if (!box) return;
    let all = [...box.candidates.map(c => ({ key: c.id, src: c.src, shows: c.shows, path: '' })), ...box.gallery.map(g => ({ key: g.path, src: g.src, shows: g.shows, path: g.path }))];
    box.picks = box.picks.filter(k => all.some(x => x.key === k));
    box.candidates = box.candidates.map(c => ({ ...c, chosen: box.picks.includes(c.id), n: box.picks.indexOf(c.id) + 1 }));
    box.gallery = box.gallery.map(g => ({ ...g, chosen: box.picks.includes(g.path), n: box.picks.indexOf(g.path) + 1 }));
    box.selected = box.picks.map(k => all.find(x => x.key === k));
  }

  /** Any image URL (data:, blob:) as a data URL. */
  async toDataUrl(src) {
    if (/^data:/.test(src)) return src;
    let blob = await (await fetch(src)).blob();
    return new Promise(res => {
      let r = new FileReader();
      r.onload = () => res(r.result);
      r.readAsDataURL(blob);
    });
  }

  /** Every photo he has sent, newest first, once each: { path, src, shows, chosen }. */
  gallery() {
    let seen = new Set();
    let out = [];
    for (let m of [...this.msgs].reverse()) {
      if (!m.mine || !m.path || seen.has(m.path)) continue;
      seen.add(m.path);
      let src = this.life.urls.get(m.path);
      if (src) out.push({ path: m.path, src, shows: m.shows || '', chosen: false });
    }
    for (let m of [...(this.saved || []), ...(globalThis.rawctrls?.closet?.mirrors || [])].sort((a, b) => String(b.at).localeCompare(String(a.at)))) {
      let src = this.life.urls.get(m.path);
      if (src && !seen.has(m.path)) seen.add(m.path), out.push({ path: m.path, src, shows: m.shows || '', chosen: false }); // mirror pictures from the dressing room
    }
    return out;
  }

  /** A VFS image as a data URL (for the generator's reference image). */
  async dataUrl(path) {
    let blob = await this.m.vfs.readBlob(path);
    if (!blob) return '';
    return new Promise(res => {
      let r = new FileReader();
      r.onload = () => res(r.result);
      r.readAsDataURL(blob);
    });
  }

  async append(m) {
    let { clock, yaml } = this.m;
    let msg = { id: crypto.randomUUID(), at: clock.iso(), time: clock.hm(), ...m };
    await yaml.appendYamlItem(MSGS, msg);
    await this.sync();
    if (m.mine || this.state.current === m.with) await this.markRead();
    this.scroll();
    return msg;
  }

  async markRead() {
    let key = this.state.current;
    if (!key || this.life?.state.tab !== 'phone') return;
    let last = this.msgs.filter(m => m.with === key).at(-1);
    if (!last || this.read[key] === last.at) return;
    this.read = { ...this.read, [key]: last.at };
    await this.m.yaml.writeYaml(READ, this.read);
  }

  parseAt(at) {
    let s = String(at || '').trim();
    let now = this.m.clock.now();
    let m = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})$/.exec(s);
    if (m) return new Date(`${m[1]}T${m[2].padStart(2, '0')}:${m[3]}:00`).getTime();
    m = /^(\d{1,2}):(\d{2})$/.exec(s);
    if (!m) return 0;
    let d = new Date(now);
    d.setHours(Number(m[1]), Number(m[2]), 0, 0);
    if (d.getTime() < now.getTime() - 900000) d.setDate(d.getDate() + 1);
    return d.getTime();
  }

  when(ms) {
    let d = new Date(ms);
    let today = this.m.clock.day();
    let day = this.m.clock.day(d);
    let hm = this.m.clock.hm(d);
    return day === today ? `Today ${hm}` : `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} ${hm}`;
  }

  async sync() {
    if (!this.m) return;
    let { yaml } = this.m;
    [this.msgs, this.read, this.dates, this.saved] = await Promise.all([yaml.readList(MSGS), yaml.readYaml(READ, {}), yaml.readList(DATES), yaml.readList(GALLERY)]);
    await Promise.all((this.saved || []).map(x => this.life?.blobUrl(x.path)));
    let theirs = this.msgs.filter(m => !m.mine).length;
    if (this.theirs != null && theirs > this.theirs) globalThis.rawctrls?.audio?.sfx('receive'); // a new LINE message from someone
    this.theirs = theirs;
    this.read ||= {};
    await Promise.all(this.msgs.filter(m => m.path).map(m => this.life?.blobUrl(m.path)));
    this.build();
    this.buildDates();
    post('life.refresh').catch(() => {});
  }

  build() {
    let s = this.state;
    let life = this.life;
    let contacts = (life?.npcs || []).filter(p => p.line);
    s.unreadBy = {};
    let threads = contacts.map(p => {
      let list = this.msgs.filter(m => m.with === p.key);
      let last = list.at(-1);
      let seen = this.read[p.key] || '';
      let unread = list.filter(m => !m.mine && m.at > seen).length;
      if (unread) s.unreadBy[p.key] = unread;
      let lastText = last?.path ? '📷 Photo' + (last.text ? ' · ' + last.text : '') : last?.text;
      return { key: p.key, name: p.name, portrait: life.refUrl(p.ref), last: last ? (last.mine ? 'You: ' : '') + lastText : 'Say hi ♡', time: last?.time || '', at: last?.at || p.met_at || '', unread };
    });
    threads.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    s.threads = threads;
    s.unread = threads.reduce((a, t) => a + t.unread, 0);
    this.filter();
    let p = life?.cast[s.current];
    if (!p?.line) {
      s.thread = null;
      if (s.current && !p) s.current = '';
    } else {
      let lastMine = this.msgs.filter(m => m.with === p.key && !m.mine).at(-1)?.at || '';
      let st = p.runtime?.state;
      s.thread = {
        key: p.key,
        name: p.full_name || p.name,
        portrait: life.refUrl(p.ref),
        status: this.typingKey === p.key ? 'typing…' : st === 'sleeping' ? 'Probably asleep' : this.m.npc.phoneAttention(p) ? 'Online' : 'Busy right now',
        messages: this.msgs
          .filter(m => m.with === p.key)
          .slice(-150)
          .map(m => ({ id: m.id, mine: !!m.mine && m.kind !== 'date' && !m.path, other: !m.mine && m.kind !== 'date' && !m.path, photo: m.path ? life.urls.get(m.path) || '' : '', photoMine: !!m.mine, kind: m.kind || 'text', text: m.text, time: m.time, read: m.mine && m.at <= lastMine, dateLabel: m.kind === 'date' ? m.text : '' })),
      };
    }
    d.update();
  }

  filter() {
    let q = this.state.q.trim().toLowerCase();
    this.state.shownThreads = q ? this.state.threads.filter(t => t.name.toLowerCase().includes(q)) : this.state.threads;
  }

  buildDates() {
    if (!this.m) return;
    let now = this.m.clock.nowMs();
    let life = this.life;
    let booked = this.dates.filter(x => x.status === 'booked' || x.status === 'started');
    this.state.nextDateBy = {};
    for (let x of booked.filter(x => x.at > now - 3600000).sort((a, b) => a.at - b.at)) this.state.nextDateBy[x.with] ||= this.when(x.at).replace('Today ', '');
    this.state.upcoming = booked
      .filter(x => x.at - now < 3 * 3600000 && now - x.at < 3600000)
      .map(x => ({ id: x.id, name: life?.cast[x.with]?.name || x.with, time: this.m.clock.hm(new Date(x.at)), place: x.place, placeName: life?.places[x.place]?.name || x.place, note: x.note }));
  }

  scroll() {
    requestAnimationFrame(() => {
      let el = this.logEl;
      if (el?.isConnected) el.scrollTop = el.scrollHeight;
    });
  }
}
