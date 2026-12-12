// What the player wears and carries.
//
//   closet/wardrobe.yaml [{ id, garment?, custom?, from?, at }] what he owns: a catalog garment (other/garments.js) or a
//                        one-off with its own spec (a gift); id is the garment id for catalog pieces
//   closet/wearing.yaml  { slots: { <slot>: <wardrobe id> } } what he has on, layer by layer
//   closet/looks.yaml    [{ id, name, slots }] saved outfits
//   closet/mirror.yaml   [{ id, path, shows, at }] mirror pictures (the phone can send them)
//   closet/bag.yaml      [{ id, name, qty, note?, from? }]
//   closet/offers.yaml   [{ id, item, name, to, at, status: open|accepted|declined }] gifts the player handed over
//   closet/outfits.yaml  the old one-piece outfits, migrated into the above on first load
import { SLOTS, SLOT, GROUPS, FREE_SLOTS, STORES, CATALOG, BY_ID, STARTER, STARTER_LOOKS, phrase, describe, rating, ONLY_THESE } from '../other/garments.js';

let OUTFITS = 'closet/outfits.yaml';
let WARDROBE = 'closet/wardrobe.yaml';
let LOOKS = 'closet/looks.yaml';
let MIRROR = 'closet/mirror.yaml';
let WEARING = 'closet/wearing.yaml';
let BAG = 'closet/bag.yaml';
let OFFERS = 'closet/offers.yaml';
let INSPECT = 'closet/inspect.yaml';
let CHANGING = /^room\.|^uni\.gym$|^town\.hotel$/; // where he can change clothes
let ORDER = SLOTS.map(x => x.key);
let BODY = ['dress', 'top', 'bottom'];
let slug = x => String(x).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'item';
let yen = n => '¥' + Number(n || 0).toLocaleString('en-US');

export default class Closet {
  state = {
    ready: false,
    wearingName: '', // the saved look he matches, or "Mixed outfit"
    wearingVibe: '', // what he has on, outer layers first (no underwear): the meta-NPC and the selfie prompt use it
    exposure: 0, // 0 bundled up … 100 barely there
    vibeTags: [],
    worn: [], // the dressing room's layer list: { slot, slotLabel, icon, id, name, swatch, free }
    looks: [], // { id, name, wearing, count }
    groups: GROUPS.map(x => ({ ...x, count: 0 })),
    group: 'all',
    wardrobe: [], // { id, name, slotLabel, icon, swatch, tags, wearing, from }
    saving: null, // { name }: the Save look box
    garment: null, // the detail card: { id, gid, name, type, slotLabel, store, priceLabel, fit, coverage, tags, sides: [{ label, rows, details }], owned, wearing, buyable }
    boutique: null, // { store, name, blurb, stores, group, groups, items, fitting: [{ slot, name }], fittingText, exposure }
    mirror: { generating: false, error: '', list: [] }, // list: { id, src, shows }
    bag: [], // { id, name, qty, note }
    inspecting: null, // the Inspect modal: { id, name, note, log: [{ id, mine, text }], draft, waiting }
    giving: null, // the Give modal: { id, name, note, people: [{ key, name, look, portrait }] }
  };

  owned = []; // wardrobe.yaml
  slots = {}; // slot -> wardrobe id
  savedLooks = [];
  mirrors = [];
  bag = [];
  offers = [];
  looks = []; // closet/inspect.yaml: { id, item, mine, text, at }
  fitting = {}; // boutique try-ons: slot -> garment id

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

    // ---- the dressing room ----

    setGroup: key => {
      this.state.group = key;
      this.build();
    },

    // Click a garment: on if it's off (bumping whatever was in its slot), off if it's on.
    toggleWear: async id => {
      let item = this.spec(id);
      if (!item) return;
      let on = this.slots[item.slot] === id;
      if (!this.mayChange(item.slot)) return this.refuse();
      let next = { ...this.slots };
      if (on) delete next[item.slot];
      else this.put(next, item.slot, id);
      await this.dress(next);
    },

    takeOff: async slot => {
      if (!this.slots[slot]) return;
      if (!this.mayChange(slot)) return this.refuse();
      let next = { ...this.slots };
      delete next[slot];
      await this.dress(next);
    },

    wearLook: async id => {
      let look = this.savedLooks.find(x => x.id === id);
      if (!look) return;
      if (!this.mayChange('top')) return this.refuse();
      let next = Object.fromEntries(Object.entries(look.slots || {}).filter(([, v]) => this.spec(v)));
      await this.dress(next, look.name);
    },

    // The old outfit buttons (and anything else that still calls closet.wear): a look id, or a garment.
    wear: async id => (this.savedLooks.some(x => x.id === id) ? this.actions.wearLook(id) : this.actions.toggleWear(id)),

    startSave: () => { this.state.saving = { name: '' } },
    cancelSave: () => { this.state.saving = null },
    saveLook: async () => {
      let name = String(this.state.saving?.name || '').trim();
      if (!name || !Object.keys(this.slots).length) return;
      let id = slug(name) + '_' + Math.random().toString(36).slice(2, 5);
      await this.m.yaml.updateYaml(LOOKS, list => [...(list || []).filter(x => x.name !== name), { id, name, slots: { ...this.slots } }]);
      this.state.saving = null;
      await this.sync();
      this.life.notice(`Saved look: ${name} ♡`);
    },
    deleteLook: async id => {
      await this.m.yaml.updateYaml(LOOKS, list => (list || []).filter(x => x.id !== id));
      await this.sync();
    },

    // The detail card: everything about a garment, front and back.
    showGarment: id => {
      let item = this.spec(id) || BY_ID[id];
      if (item) this.state.garment = this.card(item, id);
    },
    closeGarment: () => { this.state.garment = null },

    // Mirror: a picture of him in what he has on (his portrait as the reference), kept for the phone.
    //   fitting: in the boutique's fitting room, wearing what he's trying on instead.
    mirror: async (fitting = false) => {
      let box = this.state.mirror;
      if (box.generating) return;
      box.generating = true;
      box.error = '';
      d.update();
      try {
        let pl = this.life.player;
        let phone = globalThis.rawctrls?.phone;
        let genRef = this.life.genRef?.() || pl.body || pl.ref;
        let refs = genRef && phone ? [await phone.dataUrl(genRef)] : [];
        let shows;
        if (fitting && this.state.boutique) {
          let fit = this.fittingTryOn();
          if (!Object.keys(fit).length) {
            box.error = 'Try something on first ♡';
            box.generating = false;
            return;
          }
          shows = `Full-body mirror selfie in a boutique fitting room, wearing ${describe(fit, { underwear: !fit.top && !fit.dress })}`;
        } else shows = `Full-body mirror selfie in my bedroom, wearing ${describe(this.worn(), { underwear: !this.worn().top && !this.worn().dress })}`;
        let res = await fetch('http://127.0.0.1:8783/portrait', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ n: 1, kind: 'mirror', aspect: '2:3', prompt: `${shows}. ${ONLY_THESE} Strip every garment from the reference and replace with only the outfit described.`, refs }) });
        let out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(out.error || 'HTTP ' + res.status);
        let blob = await (await fetch(out.images[0])).blob();
        let path = `closet/mirror/${crypto.randomUUID()}.webp`;
        await this.m.vfs.withLock(path, lease => this.m.vfs.writeBlob(path, blob, { lease }));
        await this.life.blobUrl(path);
        await this.m.yaml.updateYaml(MIRROR, list => [...(list || []), { id: crypto.randomUUID(), path, shows, at: this.m.clock.iso() }].slice(-24));
        await this.sync();
      } catch (err) {
        box.error = /Failed to fetch|NetworkError/i.test(String(err?.message)) ? 'The harness bridge is offline (npm run dbgserver).' : String(err?.message || err);
      }
      box.generating = false;
      d.update();
    },

    // ---- boutiques ----

    openBoutique: store => {
      let place = this.life.state.place;
      let here = Object.keys(STORES).filter(k => STORES[k].place === place);
      store = here.includes(store) ? store : here[0];
      if (!store) return;
      if (!this.life.isOpen(this.life.places[place] || {})) return this.life.notice(`${this.life.state.placeName} is closed right now.`);
      this.fitting = {};
      this.state.boutique = { store, stores: here.map(k => ({ key: k, name: STORES[k].name, icon: STORES[k].icon })), group: 'all' };
      this.build();
    },
    closeBoutique: () => {
      this.state.boutique = null;
      this.fitting = {};
    },
    boutiqueStore: key => {
      if (!this.state.boutique || !STORES[key]) return;
      Object.assign(this.state.boutique, { store: key, group: 'all' });
      this.build();
    },
    boutiqueGroup: key => {
      if (!this.state.boutique) return;
      this.state.boutique.group = key;
      this.build();
    },

    // Try on: in the fitting room, over what he has on; again to take it off.
    tryOn: gid => {
      let item = BY_ID[gid];
      if (!item || !this.state.boutique) return;
      if (this.fitting[item.slot] === gid) delete this.fitting[item.slot];
      else {
        this.fitting[item.slot] = gid;
        if (item.slot === 'dress') for (let k of ['top', 'bottom']) delete this.fitting[k];
        if (['top', 'bottom'].includes(item.slot)) delete this.fitting.dress;
      }
      this.build();
    },

    buyGarment: async (gid, wear = false) => {
      let item = BY_ID[gid];
      let life = this.life;
      if (!item?.store || STORES[item.store].place !== life.state.place) return;
      if (this.owned.some(x => x.id === gid)) return wear ? this.wearNow(gid) : life.notice('Already in your closet ♡');
      if ((globalThis.state?.wallet?.balance || 0) < item.price) return life.notice(`That's ${yen(item.price)}. Your purse is crying.`), globalThis.rawctrls?.audio?.sfx('prohibited');
      await post('wallet.spend', { amount: item.price, reason: `${item.name} · ${STORES[item.store].name}` });
      await this.m.yaml.updateYaml(WARDROBE, list => [...(list || []), { id: gid, garment: gid, at: this.m.clock.iso() }]);
      globalThis.rawctrls?.audio?.sfx('item');
      await this.sync();
      life.notice(`New in the closet: ${item.name} ♡`);
      life.emit('shop', 'buy', { token: `buy|${life.state.place}|${gid}|${Date.now()}`, place: life.state.place, store: STORES[item.store].name, item: { id: gid, name: item.name, price: item.price, kind: 'garment', looks: phrase(item) }, context: life.context() });
      if (wear) await this.wearNow(gid);
    },

    // Give: hand an item to whoever the player is talking to (or the only person here).
    // The Inspect button: a little chat with the item ("next page", "check the expiry date"), answered by the meta-NPC.
    inspect: id => {
      let item = this.bag.find(x => x.id === id);
      if (!item) return;
      this.state.inspecting = { id: item.id, name: item.name, note: item.note || '', log: [], draft: '', waiting: false };
      this.buildLook();
    },

    closeInspect: () => { this.state.inspecting = null },

    bindLook: el => {
      this.lookEl = el;
      requestAnimationFrame(() => el && (el.scrollTop = el.scrollHeight));
    },

    inspectSend: async text => {
      let box = this.state.inspecting;
      text = String(text ?? box?.draft ?? '').trim();
      if (!box || !text) return;
      let item = this.bag.find(x => x.id === box.id);
      if (!item) return;
      globalThis.rawctrls?.audio?.sfx('send');
      box.draft = '';
      box.waiting = true;
      let entry = { id: crypto.randomUUID(), item: item.id, mine: true, text, at: this.m.clock.iso() };
      await this.m.yaml.updateYaml(INSPECT, list => [...(list || []), entry]);
      await this.sync();
      let recent = this.looks.filter(x => x.item === item.id).slice(-12).map(x => ({ mine: !!x.mine, text: x.text }));
      let life = this.life;
      life.emit('bag', 'inspect', { token: 'inspect|' + entry.id, id: entry.id, item: { id: item.id, name: item.name, note: item.note || '', ...(item.from ? { from: item.from } : {}) }, text, recent, context: life.context() });
    },

    // bag.describe {item, text?, path?}: what he sees/reads when inspecting an item he carries; path is a picture of it
    // already in the VFS (bin/inspect-image.mjs uploads one under closet/inspect/).
    describe: async ({ item, text = '', path } = {}) => {
      if (!item || (!text && !path)) throw new Error('bag.describe: item and text or path required');
      if (!this.bag.some(x => x.id === item)) throw new Error('bag.describe: no item ' + item + ' in the bag');
      if (path && !(await this.m.vfs.exists(path))) throw new Error('bag.describe: no such file ' + path);
      let entry = { id: crypto.randomUUID(), item, mine: false, text: String(text), ...(path ? { path } : {}), at: this.m.clock.iso() };
      await this.m.yaml.updateYaml(INSPECT, list => [...(list || []), entry]);
      await this.sync();
      return { id: entry.id };
    },

    // The Give button: a modal that asks who it's for (people here), or cancel.
    give: id => {
      let item = this.bag.find(x => x.id === id);
      if (!item) return;
      let life = this.life;
      let people = life.state.present.map(p => ({ key: p.key, name: life.nameOf(life.cast[p.key]) || p.name, look: p.look || '', portrait: p.portrait || '' }));
      this.state.giving = { id: item.id, name: item.name, note: item.note || '', people };
    },

    cancelGive: () => { this.state.giving = null },

    giveTo: async to => {
      let box = this.state.giving;
      this.state.giving = null;
      let item = box && this.bag.find(x => x.id === box.id);
      let life = this.life;
      if (!item || !life.cast[to]) return;
      let offer = { id: 'offer-' + Math.random().toString(36).slice(2, 8), item: item.id, name: item.name, to, at: this.m.clock.iso(), status: 'open' };
      await this.m.yaml.updateYaml(OFFERS, list => [...(list || []), offer]);
      life.notice(`You hold out the ${item.name.toLowerCase()} to ${life.nameOf(life.cast[to])}…`);
      life.emit('bag', 'offer', { token: 'offer|' + offer.id, offer: offer.id, to, npc: life.brief(life.cast[to]), item: { id: item.id, name: item.name, note: item.note || '' }, context: life.context() });
    },

    // ---- harness ops ----

    // bag.add {name, qty?, note?, from?: <npc key>}: something the player now carries (a gift, a purchase).
    add: async ({ name, qty = 1, note = '', from } = {}) => {
      if (!name) throw new Error('bag.add: name required');
      globalThis.rawctrls?.audio?.sfx('item');
      let n = Math.max(1, Math.round(Number(qty) || 1));
      let id = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'item';
      await this.m.yaml.updateYaml(BAG, list => {
        list = list || [];
        let same = list.find(x => x.name === name && (x.note || '') === note);
        if (same) same.qty = (same.qty || 1) + n;
        else list.push({ id: list.some(x => x.id === id) ? id + '_' + Math.random().toString(36).slice(2, 5) : id, name: String(name), qty: n, ...(note ? { note } : {}), ...(from ? { from } : {}) });
        return list;
      });
      await this.sync();
      this.life.notice(`+ ${name}${n > 1 ? ' ×' + n : ''}`);
      return this.bag;
    },

    // bag.use {id | name, qty?}: eaten, used up, lost.
    use: async ({ id, name, qty = 1 } = {}) => {
      let hit = this.bag.find(x => x.id === id || x.name === name);
      if (!hit) throw new Error('bag.use: the player has no ' + (id || name));
      await this.take(hit.id, Math.max(1, Number(qty) || 1));
      return this.bag;
    },

    // bag.answer {offer, accept}: the recipient takes the gift (it leaves the bag) or declines it.
    answer: async ({ offer, accept } = {}) => {
      let o = this.offers.find(x => x.id === offer && x.status === 'open');
      if (!o) throw new Error('bag.answer: no open offer ' + offer);
      if (accept) {
        await this.take(o.item, 1);
        let p = this.life.cast[o.to];
        if (p) await this.m.npc.patchProfile(p.key, { has: [...(p.has || []), `${o.name} (from ${this.life.player.name || 'him'})`] });
      }
      await this.m.yaml.updateYaml(OFFERS, list => (list || []).map(x => (x.id === offer ? { ...x, status: accept ? 'accepted' : 'declined' } : x)));
      await this.sync();
      return { offer, accepted: !!accept };
    },

    // closet.catalog {store?, slot?}: what's for sale (or everything), with prices and one-line looks.
    catalog: ({ store, slot } = {}) =>
      CATALOG.filter(x => x.store && (!store || x.store === store) && (!slot || x.slot === slot)).map(x => ({ id: x.id, name: x.name, slot: x.slot, price: x.price, store: STORES[x.store].name, looks: phrase(x), tags: x.tags })),

    // closet.outfit: what he has on, layer by layer, with full specs.
    outfit: () => ({ name: this.state.wearingName, description: describe(this.worn()), exposure: this.state.exposure, layers: ORDER.filter(k => this.slots[k]).map(k => ({ slot: k, id: this.slots[k], ...this.export(this.spec(this.slots[k])) })) }),

    // closet.gift {garment: <catalog id>} or {custom: {name, slot, type, fit?, coverage?, tags?, front: {fabric, color, ...}, back?}},
    //   from?: <npc key>: clothes someone bought or gave him. Returns the wardrobe id (closet.wear it to put it on him).
    gift: async ({ garment, custom, from } = {}) => {
      let entry;
      if (garment) {
        if (!BY_ID[garment]) throw new Error('closet.gift: no garment ' + garment + ' (closet.catalog lists them)');
        if (this.owned.some(x => x.id === garment)) return { id: garment, existing: true };
        entry = { id: garment, garment, ...(from ? { from } : {}), at: this.m.clock.iso() };
      } else {
        if (!custom?.name || !SLOT[custom.slot]) throw new Error('closet.gift: custom needs name and slot (' + ORDER.join(', ') + ')');
        let front = { fabric: 'cotton', color: 'white', ...(custom.front || {}) };
        entry = { id: 'custom_' + slug(custom.name) + '_' + Math.random().toString(36).slice(2, 5), custom: { type: custom.type || custom.slot, fit: 'fitted', coverage: 'moderate', tags: [], ...custom, front, back: { ...front, details: [], ...(custom.back || {}) } }, ...(from ? { from } : {}), at: this.m.clock.iso() };
      }
      await this.m.yaml.updateYaml(WARDROBE, list => [...(list || []), entry]);
      globalThis.rawctrls?.audio?.sfx('item');
      await this.sync();
      this.life.notice(`New in the closet: ${this.spec(entry.id).name} ♡`);
      return { id: entry.id };
    },

    // closet.addOutfit {name, vibe, tags?, from?}: the old one-piece outfit; becomes a custom dress.
    addOutfit: async ({ name, vibe = '', tags = [], from } = {}) => {
      if (!name) throw new Error('closet.addOutfit: name required');
      return this.actions.gift({ custom: { name, slot: 'dress', type: 'outfit', tags: [].concat(tags), front: { fabric: 'mixed', color: 'assorted', details: vibe ? [vibe] : [] } }, from });
    },

    // closet.wear {look} | {items: [wardrobe ids], remove?: [slots], replace?: bool}: the story changes his clothes
    //   (a robe at the hotel, a costume at the club, stripped to his socks). Ignores where he is.
    wearBy: async ({ id, look, items = [], remove = [], replace = false } = {}) => {
      look ||= this.savedLooks.some(x => x.id === id) ? id : '';
      if (id && !look) items = [id, ...items];
      let next;
      if (look) {
        let l = this.savedLooks.find(x => x.id === look);
        if (!l) throw new Error('closet.wear: no look ' + look);
        next = { ...l.slots };
      } else {
        next = replace ? {} : { ...this.slots };
        for (let k of [].concat(remove)) delete next[k];
        for (let w of [].concat(items)) {
          let item = this.spec(w);
          if (!item) throw new Error('closet.wear: he owns no ' + w + ' (closet.gift it first)');
          this.put(next, item.slot, w);
        }
      }
      await this.dress(next, '', { silent: true });
      return this.actions.outfit();
    },
  };

  // ---- the wardrobe model ----

  /** A wardrobe id (or catalog id he owns) to its full spec. */
  spec(id) {
    let own = this.owned.find(x => x.id === id);
    if (!own) return null;
    return own.custom ? { icon: SLOT[own.custom.slot]?.icon || 'nf-md-hanger', swatch: ['#ffd1e8', '#ffffff'], ...own.custom, id } : BY_ID[own.garment] ? { ...BY_ID[own.garment], id } : null;
  }

  worn(slots = this.slots) {
    let out = {};
    for (let [k, v] of Object.entries(slots)) {
      let x = this.spec(v) || BY_ID[v];
      if (x) out[k] = x;
    }
    return out;
  }

  /** What he'd have on in the fitting room: his clothes, with the try-ons swapped in. */
  fittingWorn() {
    let fit = { ...this.worn() };
    for (let [k, v] of Object.entries(this.fitting)) {
      fit[k] = BY_ID[v];
      if (k === 'dress') delete fit.top, delete fit.bottom;
      if (k === 'top' || k === 'bottom') delete fit.dress;
    }
    return fit;
  }

  /** Only the boutique try-ons (no street clothes). Used for fitting-room mirror / caption. */
  fittingTryOn() {
    let fit = {};
    for (let [k, v] of Object.entries(this.fitting)) {
      if (BY_ID[v]) fit[k] = BY_ID[v];
    }
    return fit;
  }

  put(next, slot, id) {
    next[slot] = id;
    if (slot === 'dress') for (let k of ['top', 'bottom']) delete next[k];
    if (slot === 'top' || slot === 'bottom') delete next.dress;
  }

  mayChange(slot) {
    let place = this.life.state.place;
    let fittingRoom = !!this.state.boutique && Object.values(STORES).some(s => s.place === place);
    return CHANGING.test(place) || FREE_SLOTS.includes(slot) || fittingRoom;
  }

  refuse() {
    globalThis.rawctrls?.audio?.sfx('prohibited');
    this.life.notice('Change at home, in a locker room, or a fitting room ♡');
  }

  async wearNow(id) {
    let item = this.spec(id);
    if (!item) return;
    let next = { ...this.slots };
    this.put(next, item.slot, id);
    await this.dress(next);
  }

  /** Put him in these clothes; tell whoever is watching. */
  async dress(next, lookName = '', { silent = false } = {}) {
    let before = describe(this.worn());
    await this.m.yaml.writeYaml(WEARING, { slots: next });
    await this.sync();
    post('life.refresh');
    if (silent) return;
    let life = this.life;
    life.notice(lookName ? `Changed into: ${lookName}` : `Now wearing: ${this.state.wearingVibe || 'nothing at all'}`);
    if (!life.state.present.length) return;
    clearTimeout(this.changeTimer);
    this.changeFrom ??= before;
    this.changeTimer = setTimeout(() => {
      let from = this.changeFrom;
      this.changeFrom = null;
      life.emit('closet', 'change', { token: 'change|' + Date.now(), before: from, now: describe(this.worn()), exposure: this.state.exposure, present: life.state.present.map(x => life.brief(life.cast[x.key])), context: life.context() });
    }, 4000);
  }

  export(x) {
    if (!x) return null;
    let side = s => Object.fromEntries(Object.entries(s || {}).filter(([, v]) => (Array.isArray(v) ? v.length : v)));
    return { name: x.name, type: x.type, fit: x.fit, coverage: x.coverage, tags: x.tags, front: side(x.front), back: side(x.back) };
  }

  card(x, id) {
    let rows = s => [['Fabric', s.fabric], ['Colour', [s.color, s.secondary_color].filter(Boolean).join(' & ')], ['Pattern', s.pattern], ['Sheen', s.sheen], ['Opacity', s.opacity], ['Texture', s.texture]].filter(([, v]) => v).map(([k, v]) => ({ k, v }));
    let owned = this.owned.some(o => o.id === (id || x.id));
    let here = x.store && STORES[x.store].place === this.life.state.place;
    return {
      id: id || x.id, gid: x.id, name: x.name, type: x.type, slotLabel: SLOT[x.slot]?.label || x.slot, icon: x.icon, swatch: `from-[${x.swatch[0]}] to-[${x.swatch[1]}]`,
      store: x.store ? STORES[x.store].name : 'In your closet', priceLabel: x.price ? yen(x.price) : '', fit: x.fit, coverage: x.coverage, tags: x.tags || [],
      sides: [{ label: 'Front', rows: rows(x.front || {}), details: x.front?.details || [] }, { label: 'Back', rows: rows(x.back || {}), details: x.back?.details || [] }],
      looks: phrase(x), owned, wearing: this.slots[x.slot] === (id || x.id), buyable: !!here && !owned && !!this.state.boutique,
    };
  }

  /** Old saves: one-piece outfits become garments and looks. */
  async migrate() {
    let { yaml } = this.m;
    if (await yaml.readYaml(WARDROBE, null)) return;
    let [old, w] = await Promise.all([yaml.readList(OUTFITS), yaml.readYaml(WEARING, {})]);
    let starter = new Set(STARTER_LOOKS.map(x => x.id));
    let extra = old.filter(o => !starter.has(o.id)).map(o => ({ id: 'custom_' + slug(o.name) + '_' + Math.random().toString(36).slice(2, 5), custom: { name: o.name, slot: 'dress', type: 'outfit', fit: 'fitted', coverage: 'moderate', tags: [].concat(o.tags || []), icon: o.icon || 'nf-md-hanger', front: { fabric: 'mixed', color: 'assorted', details: o.vibe ? [o.vibe] : [] }, back: { fabric: 'mixed', color: 'assorted', details: [] } }, ...(o.from ? { from: o.from } : {}), old: o.id }));
    await yaml.writeYaml(WARDROBE, [...STARTER.map(id => ({ id, garment: id })), ...extra.map(({ old, ...x }) => x)]);
    await yaml.writeYaml(LOOKS, STARTER_LOOKS);
    let was = w?.outfit;
    let look = STARTER_LOOKS.find(x => x.id === was);
    let custom = extra.find(x => x.old === was);
    let slots = look ? { ...look.slots } : custom ? { panties: 'briefs_cotton_white', dress: custom.id } : { ...STARTER_LOOKS[0].slots };
    if (!w?.slots) await yaml.writeYaml(WEARING, { slots });
  }

  /** The view: dressing room, wardrobe grid, boutique. */
  build() {
    let s = this.state;
    let worn = this.worn();
    let r = rating(worn);
    let matched = this.savedLooks.find(l => {
      let a = Object.entries(l.slots || {}).filter(([, v]) => this.spec(v));
      return a.length === Object.keys(this.slots).length && a.every(([k, v]) => this.slots[k] === v);
    });
    s.wearingName = matched?.name || (Object.keys(this.slots).length ? 'Mixed outfit' : 'Nothing');
    s.wearingVibe = describe(worn, { underwear: !worn.top && !worn.dress && !worn.outer });
    s.exposure = r.exposure;
    s.vibeTags = r.tags;
    let sw = x => `from-[${x.swatch?.[0] || '#ffd1e8'}] to-[${x.swatch?.[1] || '#ffffff'}]`;
    s.worn = ORDER.filter(k => worn[k]).map(k => ({ slot: k, slotLabel: SLOT[k].label, icon: worn[k].icon, id: this.slots[k], name: worn[k].name, swatch: sw(worn[k]), free: FREE_SLOTS.includes(k) }));
    s.looks = this.savedLooks.map(l => ({ id: l.id, name: l.name, wearing: l === matched, count: Object.keys(l.slots || {}).length }));
    let items = this.owned.map(o => this.spec(o.id)).filter(Boolean);
    let groupOf = x => SLOT[x.slot]?.group;
    s.groups = GROUPS.map(g => ({ ...g, count: g.key === 'all' ? items.length : items.filter(x => groupOf(x) === g.key).length }));
    let life = this.life;
    s.wardrobe = items
      .filter(x => s.group === 'all' || groupOf(x) === s.group)
      .sort((a, b) => ORDER.indexOf(a.slot) - ORDER.indexOf(b.slot))
      .map(x => ({ id: x.id, name: x.name, slotLabel: SLOT[x.slot]?.label || x.slot, icon: x.icon, swatch: sw(x), tags: (x.tags || []).slice(0, 2), wearing: this.slots[x.slot] === x.id, from: x.from && life?.cast[x.from] ? 'from ' + life.nameOf(life.cast[x.from]) : '' }));
    s.mirror.list = this.mirrors.slice().reverse().map(m => ({ id: m.id, src: life?.urls.get(m.path) || '', shows: m.shows, fitting: /fitting room/.test(m.shows || '') })).filter(m => m.src);
    s.mirror.fittingSrc = s.mirror.list.find(m => m.fitting)?.src || '';
    let b = s.boutique;
    if (b) {
      let st = STORES[b.store];
      let stock = CATALOG.filter(x => x.store === b.store);
      let balance = globalThis.state?.wallet?.balance || 0;
      b.name = st.name;
      b.blurb = st.blurb;
      b.groups = GROUPS.map(g => ({ ...g, count: g.key === 'all' ? stock.length : stock.filter(x => groupOf(x) === g.key).length })).filter(g => g.count);
      b.items = stock
        .filter(x => b.group === 'all' || groupOf(x) === b.group)
        .map(x => ({ gid: x.id, name: x.name, slotLabel: SLOT[x.slot].label, icon: x.icon, swatch: sw(x), priceLabel: yen(x.price), afford: balance >= x.price, owned: this.owned.some(o => o.id === x.id), trying: this.fitting[x.slot] === x.id, looks: phrase(x, { details: false }), tags: (x.tags || []).slice(0, 2) }));
      let fit = this.fittingTryOn();
      b.fitting = Object.entries(this.fitting).map(([k, v]) => ({ slot: k, gid: v, name: BY_ID[v].name, priceLabel: yen(BY_ID[v].price), owned: this.owned.some(o => o.id === v) }));
      b.fittingText = Object.keys(fit).length ? describe(fit, { underwear: !fit.top && !fit.dress }) : 'Nothing tried on yet';
      b.exposure = Object.keys(fit).length ? rating(fit).exposure : rating({}).exposure;
      b.total = yen(b.fitting.filter(x => !x.owned).reduce((a, x) => a + BY_ID[x.gid].price, 0));
    }
    if (s.garment) {
      let item = this.spec(s.garment.id) || BY_ID[s.garment.gid];
      if (item) s.garment = this.card(item, s.garment.id);
    }
  }
  async take(id, qty) {
    await this.m.yaml.updateYaml(BAG, list =>
      (list || [])
        .map(x => (x.id === id ? { ...x, qty: (x.qty || 1) - qty } : x))
        .filter(x => x.qty > 0),
    );
    await this.sync();
  }

  async sync() {
    if (!this.m) return;
    let { yaml } = this.m;
    await this.migrate();
    let w;
    [this.owned, w, this.savedLooks, this.mirrors, this.bag, this.offers, this.looks] = await Promise.all([yaml.readList(WARDROBE), yaml.readYaml(WEARING, {}), yaml.readList(LOOKS), yaml.readList(MIRROR), yaml.readList(BAG), yaml.readList(OFFERS), yaml.readList(INSPECT)]);
    this.slots = Object.fromEntries(Object.entries(w?.slots || {}).filter(([k, v]) => SLOT[k] && this.owned.some(o => o.id === v)));
    await Promise.all(this.mirrors.map(m => this.life?.blobUrl(m.path)));
    let s = this.state;
    this.build();
    let held = new Set(this.offers.filter(o => o.status === 'open').map(o => o.item));
    s.bag = this.bag.map(x => ({ id: x.id, name: x.name, qty: x.qty || 1, note: x.note || '', offered: held.has(x.id) }));
    await Promise.all((this.looks || []).filter(x => x.path).map(x => this.life?.blobUrl(x.path)));
    this.buildLook();
    d.update();
  }

  buildLook() {
    let box = this.state.inspecting;
    if (!box) return;
    let log = (this.looks || []).filter(x => x.item === box.id);
    let urls = this.life?.urls;
    box.log = log.slice(-60).map(x => ({ id: x.id, mine: !!x.mine, other: !x.mine && !!x.text, text: x.text, image: (!x.mine && x.path && urls?.get(x.path)) || '' }));
    box.waiting = !!log.length && !!log.at(-1).mine;
    requestAnimationFrame(() => this.lookEl && (this.lookEl.scrollTop = this.lookEl.scrollHeight));
  }
}
