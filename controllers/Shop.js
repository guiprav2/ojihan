// What places sell, at prices that stay fixed: the Shop panel on the Here tab, and the price list the
// meta-NPC reads from when someone sells or serves the player something.
//
//   shop/<place id>.yaml  [{ id, name, price, kind: item|food|drink, note?, icon?, energy?, minutes?, added_at? }]
//
// food and drink are had on the spot (energy, a few minutes); items go in his bag. When he asks a clerk for
// something not on the list, the meta-NPC decides whether they find it; if they do, shop.stock adds it with
// a price, and from then on it is on the shelf at that price.
import { STORES } from '../other/garments.js';

let KINDS = ['item', 'food', 'drink'];
let ICONS = { item: 'nf-md-shopping', food: 'nf-md-food_variant', drink: 'nf-fa-mug_saucer' };

export default class Shop {
  state = {
    stores: [], // clothes shops here (other/garments.js), opened as the boutique: { key, name, icon }
    items: [], // the current place's: { id, name, priceLabel, price, kind, note, icon, afford }
    place: '',
    placeName: '',
    open: false,
  };

  lists = {}; // place id → items

  get life() {
    return globalThis.rawctrls?.life || null;
  }

  get m() {
    return this.life?.m;
  }

  path(place) {
    return `shop/${place}.yaml`;
  }

  actions = {
    init: async () => {
      await this.sync();
    },

    sync: async () => {
      await this.sync();
    },

    buy: async id => {
      let life = this.life;
      let place = life.state.place;
      let item = (this.lists[place] || []).find(x => x.id === id);
      if (!item) return;
      if (!life.isOpen(life.places[place] || {})) return life.notice(`${life.state.placeName} is closed right now.`);
      if ((globalThis.state?.wallet?.balance || 0) < item.price) return life.notice(`That's ${life.yen(item.price)}. Your purse is crying.`);
      await post('wallet.spend', { amount: item.price, reason: `${item.name} · ${life.state.placeName}` });
      if (item.kind === 'item') await post('closet.add', { name: item.name, qty: 1, note: item.note || '' });
      else {
        if (item.energy) await life.patchStats({ energy: Number(item.energy) }, false);
        await life.appendMessage('narrator', `You have the ${item.name.toLowerCase()}. ♡`, { move: 'buy:' + item.id });
        if (item.minutes) await life.advanceTime(Number(item.minutes));
        else await life.reload();
      }
      life.emit('shop', 'buy', { token: `buy|${place}|${item.id}|${Date.now()}`, place, item: { id: item.id, name: item.name, price: item.price, kind: item.kind }, context: life.context() });
    },

    // ---- harness ops ----

    // shop.list {place?}: a place's price list (default: where the player is); without any shop, [].
    list: async ({ place } = {}) => {
      place ||= this.life.state.place;
      return { place, items: this.lists[place] || [] };
    },

    // shop.price {name, place?}: the fixed price of something, looked up by name (any place, the given one first).
    price: async ({ name, place } = {}) => {
      if (!name) throw new Error('shop.price: name required');
      let q = String(name).toLowerCase();
      let order = [place || this.life.state.place, ...Object.keys(this.lists)];
      for (let p of order) {
        let hit = (this.lists[p] || []).find(x => x.name.toLowerCase() === q) || (this.lists[p] || []).find(x => x.name.toLowerCase().includes(q));
        if (hit) return { place: p, ...hit };
      }
      return null;
    },

    // shop.stock {place?, name, price, kind?: item|food|drink, note?, icon?, energy?, minutes?}: a clerk found
    // something that wasn't on the list; it stays on the shelf at that price. Asking again for the same name
    // returns the existing entry, price unchanged.
    stock: async ({ place, name, price, kind = 'item', note = '', icon, energy, minutes } = {}) => {
      place ||= this.life.state.place;
      if (!this.life.places[place]) throw new Error('shop.stock: unknown place ' + place);
      if (!name) throw new Error('shop.stock: name required');
      let n = Math.round(Number(price));
      if (!(n > 0)) throw new Error('shop.stock: price must be a positive number of yen');
      if (!KINDS.includes(kind)) throw new Error('shop.stock: kind must be ' + KINDS.join(', '));
      let same = (this.lists[place] || []).find(x => x.name.toLowerCase() === String(name).toLowerCase());
      if (same) return { ...same, existing: true };
      let base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'item';
      let entry;
      await this.m.yaml.updateYaml(this.path(place), list => {
        list = list || [];
        let id = list.some(x => x.id === base) ? base + '_' + Math.random().toString(36).slice(2, 5) : base;
        entry = { id, name: String(name), price: n, kind, ...(note ? { note: String(note) } : {}), ...(icon ? { icon } : {}), ...(energy ? { energy: Number(energy) } : {}), ...(minutes ? { minutes: Number(minutes) } : {}), added_at: this.m.clock.iso() };
        return [...list, entry];
      });
      await this.sync();
      return entry;
    },

    // shop.unstock {place?, id}: sold out for good, or never should have been there.
    unstock: async ({ place, id } = {}) => {
      place ||= this.life.state.place;
      await this.m.yaml.updateYaml(this.path(place), list => (list || []).filter(x => x.id !== id));
      await this.sync();
      return { ok: true };
    },
  };

  async sync() {
    let life = this.life;
    if (!this.m) return;
    let paths = (await this.m.vfs.list('shop')).filter(p => p.endsWith('.yaml'));
    let lists = {};
    for (let p of paths) lists[p.slice(5, -5)] = (await this.m.yaml.readList(p)).filter(x => x?.id && x.price > 0);
    this.lists = lists;
    this.refresh();
  }

  /** The current place's panel (called on every Life reload too). */
  refresh() {
    let life = this.life;
    if (!life) return;
    let s = this.state;
    let place = life.state.place;
    let balance = globalThis.state?.wallet?.balance || 0;
    s.place = place;
    s.placeName = life.state.placeName;
    s.open = life.isOpen(life.places[place] || {});
    s.stores = Object.entries(STORES).filter(([, x]) => x.place === place).map(([key, x]) => ({ key, name: x.name, icon: x.icon }));
    s.items = (this.lists[place] || []).map(x => ({ id: x.id, name: x.name, price: x.price, priceLabel: life.yen(x.price), kind: x.kind || 'item', note: x.note || '', icon: x.icon || ICONS[x.kind || 'item'], afford: balance >= x.price }));
    d.update();
  }
}
