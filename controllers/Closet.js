// What the player wears and carries.
//
//   closet/outfits.yaml  [{ id, name, icon, vibe, tags, from? }]
//   closet/wearing.yaml  { outfit: <id> }
//   closet/bag.yaml      [{ id, name, qty, note?, from? }]
//   closet/offers.yaml   [{ id, item, name, to, at, status: open|accepted|declined }] gifts the player handed over
let OUTFITS = 'closet/outfits.yaml';
let WEARING = 'closet/wearing.yaml';
let BAG = 'closet/bag.yaml';
let OFFERS = 'closet/offers.yaml';
let INSPECT = 'closet/inspect.yaml';
let CHANGING = /^room\.|^uni\.gym$|^town\.hotel$/; // where he can change clothes

export default class Closet {
  state = {
    ready: false,
    outfits: [], // { id, name, icon, vibe, tags, wearing }
    wearingName: '',
    wearingVibe: '',
    bag: [], // { id, name, qty, note }
    inspecting: null, // the Inspect modal: { id, name, note, log: [{ id, mine, text }], draft, waiting }
    giving: null, // the Give modal: { id, name, note, people: [{ key, name, look, portrait }] }
  };

  outfits = [];
  bag = [];
  offers = [];
  looks = []; // closet/inspect.yaml: { id, item, mine, text, at }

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

    wear: async id => {
      if (!this.outfits.some(o => o.id === id) || this.wearing === id) return;
      if (!CHANGING.test(this.life.state.place)) return this.life.notice('Change at home (or in a locker room) ♡');
      await this.m.yaml.writeYaml(WEARING, { outfit: id });
      await this.sync();
      this.life.notice(`Changed into: ${this.state.wearingName}`);
      post('life.refresh');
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

    // closet.addOutfit {name, vibe, tags?, icon?, from?}: new clothes (a daddy bought him a dress).
    addOutfit: async ({ name, vibe = '', tags = [], icon = 'nf-md-hanger', from } = {}) => {
      if (!name) throw new Error('closet.addOutfit: name required');
      let id = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') + '_' + Math.random().toString(36).slice(2, 5);
      await this.m.yaml.updateYaml(OUTFITS, list => [...(list || []), { id, name, icon, vibe, tags: [].concat(tags), ...(from ? { from } : {}) }]);
      await this.sync();
      this.life.notice(`New in the closet: ${name} ♡`);
      return { id };
    },

    // closet.wear {id}: the story changes his clothes (a costume at the club, a robe at the hotel).
    wearBy: async ({ id } = {}) => {
      if (!this.outfits.some(o => o.id === id)) throw new Error('closet.wear: no outfit ' + id);
      await this.m.yaml.writeYaml(WEARING, { outfit: id });
      await this.sync();
      return { wearing: this.state.wearingName };
    },
  };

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
    let w;
    [this.outfits, w, this.bag, this.offers, this.looks] = await Promise.all([yaml.readList(OUTFITS), yaml.readYaml(WEARING, {}), yaml.readList(BAG), yaml.readList(OFFERS), yaml.readList(INSPECT)]);
    this.wearing = w?.outfit || this.outfits[0]?.id || '';
    let s = this.state;
    s.outfits = this.outfits.map(o => ({ ...o, tags: [].concat(o.tags || []), wearing: o.id === this.wearing }));
    let cur = this.outfits.find(o => o.id === this.wearing);
    s.wearingName = cur?.name || '';
    s.wearingVibe = cur?.vibe || '';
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
