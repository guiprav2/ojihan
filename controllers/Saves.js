// The launcher (pages/index.html): start a new game, or open one of the saved games.
// Each save has its own VFS database; see other/saves.js.
import { initMode } from '../other/mode.js';

let WHEN = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

export default class Saves {
  state = {
    ready: false,
    saves: [], // [{ id, name, player_name, when }]
    confirm: '', // the save id waiting for a second click on Delete
    error: '',
  };

  actions = {
    // The title and new-game screens' heart pattern drifts up and to the left, one tile (180px) every 20 s: a slow, gentle drift.
    panBackground: el => {
      if (!el?.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      el.animate([{ backgroundPosition: '0px 0px' }, { backgroundPosition: '-180px -180px' }], { duration: 20000, iterations: Infinity, easing: 'linear' });
    },

    init: async () => {
      initMode();
      post('audio.init').catch(() => {}); // so the title screen's buttons click, and the music is fetched early
      try {
        this.m = await import('../other/saves.js');
        await this.load();
      } catch (err) {
        this.state.error = String(err?.message || err);
      }
      this.state.ready = true;
    },

    // Clean paths (no .html): `serve` 301s foo.html?save=… to /foo and drops the query.
    newGame: () => history.pushState(null, '', this.base() + 'newgame'),

    // Full load when opening a save: Life/VFS are singletons and keep the previous save across SPA pushState.
    open: id => location.assign(`${this.base()}game?save=${encodeURIComponent(id)}`),

    // Two clicks: the first arms the button, the second deletes the save and its database.
    remove: async id => {
      if (this.state.confirm !== id) {
        this.state.confirm = id;
        return;
      }
      this.state.confirm = '';
      await this.m.deleteSave(id);
      await this.load();
    },
  };

  base() {
    return (globalThis.rootPrefix || '/').replace(/\/$/, '') + '/';
  }

  async load() {
    let list = await this.m.listSaves();
    this.state.saves = list.map(s => ({ ...s, when: this.when(s.played_at || s.created_at) }));
  }

  when(iso) {
    let t = Date.parse(iso || '');
    if (!Number.isFinite(t)) return '';
    let mins = Math.round((t - Date.now()) / 60000);
    if (Math.abs(mins) < 60) return WHEN.format(mins, 'minute');
    if (Math.abs(mins) < 60 * 24) return WHEN.format(Math.round(mins / 60), 'hour');
    return WHEN.format(Math.round(mins / 1440), 'day');
  }
}
