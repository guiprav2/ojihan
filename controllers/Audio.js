// Background music: one looping song per place (media/bgm/<song>.mp3).
// All songs are fetched up front, up to 4 at a time, the current place's song first, so music starts before the rest arrive.
// Changing songs fades the old one out over 1 s, waits 1 s more, then starts the new one at full volume.

let SONGS = {
  home: ['room.entrance', 'room.kitchenette'],
  bedroom: ['room.bedroom'],
  bathroom: ['room.bathroom'],
  campus: ['uni.gate', 'uni.courtyard', 'uni.rooftop'],
  classroom: ['uni.lecture_a', 'uni.seminar'],
  library: ['uni.library'],
  office: ['uni.office', 'uni.admin', 'uni.nurse'],
  cafeteria: ['uni.cafeteria'],
  gym: ['uni.gym'],
  clubroom: ['uni.clubroom'],
  town: ['town.station', 'town.shopping', 'town.park'],
  konbini: ['town.konbini'],
  cafe: ['town.cafe'],
  izakaya: ['town.izakaya', 'town.pub'],
  lounge: ['town.bar'],
  karaoke: ['town.karaoke'],
  club: ['town.club'],
  strip: ['town.strip'],
  momoiro: ['town.momoiro'],
  kaede: ['town.kaede'],
  hotel: ['town.hotel'],
};
let PLACE_SONG = Object.fromEntries(Object.entries(SONGS).flatMap(([song, places]) => places.map(p => [p, song])));
// Sound effects (media/sfx/<name>.mp3, from media/sfx/sfx.sin.json) and how loud each plays.
let SFX = { send: 0.55, receive: 0.6, steps: 0.5, tab: 0.35, confirm: 0.45, cancel: 0.45, prohibited: 0.5, item: 0.7 };
// What a click on an action sounds like. Anything not listed sounds like confirm; 'none' stays quiet
// (those actions make their own sound: sending plays send, moving plays steps).
let CLICK = {
  'life.tab': 'tab', 'phone.filter': 'tab', 'life.toggleRoomMenu': 'tab', 'diary.open': 'tab', 'phone.open': 'tab',
  'closet.closeGarment': 'cancel', 'closet.closeBoutique': 'cancel', 'closet.cancelSave': 'cancel', 'closet.takeOff': 'cancel', 'closet.deleteLook': 'cancel',
  'closet.setGroup': 'tab', 'closet.boutiqueGroup': 'tab', 'closet.boutiqueStore': 'tab', 'closet.buyGarment': 'none', 'closet.bindLook': 'none',
  'life.stopTalking': 'cancel', 'newGame.back': 'cancel', 'saves.remove': 'cancel',
  'life.closeProfile': 'cancel', 'phone.closePhoto': 'cancel', 'closet.closeInspect': 'cancel', 'closet.cancelGive': 'cancel', 'life.closeSetup': 'cancel', 'life.toLauncher': 'cancel',
  'life.send': 'none', 'phone.send': 'none', 'phone.sendPhoto': 'none', 'closet.inspectSend': 'none', 'life.go': 'none', 'life.move': 'none',
  'life.init': 'none', 'life.bindLog': 'none', 'phone.bindLog': 'none', 'closet.bindLook': 'none', 'phone.uploadPhoto': 'none', 'phone.savePhotos': 'confirm', 'audio.stop': 'none', 'life.fitMenu': 'none', 'saves.panBackground': 'none',
};
let FADE = 1, GAP = 1, PARALLEL = 4;
let sleep = s => new Promise(res => setTimeout(res, s * 1000));

export default class Audio {
  state = { song: '', loaded: [], volume: 0.6, sfxVolume: 0.8, muted: false };

  ctx = null;
  master = null;
  buffers = {}; // song -> AudioBuffer
  loading = {}; // song -> Promise<AudioBuffer>
  queue = [];
  active = 0;
  current = null; // { song, src, gain }
  token = 0;

  actions = {
    // Starts prefetching every song, the one for `place` first. Safe to call more than once.
    init: async (place = '') => {
      this.setup();
      this.hookClicks();
      let first = PLACE_SONG[place];
      // The place's song first, then the (small) effects, then every other song.
      this.queue = [...new Set([first, ...Object.keys(SFX).map(x => 'sfx:' + x), ...Object.keys(SONGS)].filter(Boolean))].filter(s => !this.loading[s] && !this.buffers[s]);
      this.pump();
    },

    // The player is now at `place`: play its song, or fade out if it has none.
    place: async place => {
      let song = PLACE_SONG[place];
      return song ? this.actions.play(song) : this.actions.stop();
    },

    play: async song => {
      if (!SONGS[song]) throw new Error('audio.play: unknown song ' + song);
      this.setup();
      if (this.current?.song === song || this.next === song) return;
      let token = ++this.token;
      this.next = song;
      this.state.song = song;
      let buf = this.load(song, true);
      if (this.current) {
        this.fadeOut(this.current);
        this.current = null;
        await sleep(FADE + GAP);
      }
      buf = await buf;
      if (token !== this.token) return;
      this.next = null;
      this.start(song, buf);
    },

    stop: async () => {
      ++this.token;
      this.next = null;
      this.state.song = '';
      if (!this.current) return;
      this.fadeOut(this.current);
      this.current = null;
    },

    sfx: name => this.sfx(name),

    toggleMute: () => {
      this.state.muted = !this.state.muted;
      this.setup();
      this.master.gain.setTargetAtTime(this.state.muted ? 0 : this.state.volume, this.ctx.currentTime, 0.05);
    },
  };

  setup() {
    if (this.ctx) return;
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.state.muted ? 0 : this.state.volume;
    this.master.connect(this.ctx.destination);
    // Browsers keep audio suspended until the first click or key press.
    let resume = () => this.ctx.state === 'suspended' && this.ctx.resume().catch(() => {});
    for (let ev of ['pointerdown', 'keydown', 'touchstart']) addEventListener(ev, resume, { capture: true });
    resume();
  }

  url(song) {
    let [dir, name] = song.startsWith('sfx:') ? ['sfx', song.slice(4)] : ['bgm', song];
    return (globalThis.rootPrefix || '/').replace(/\/$/, '') + `/media/${dir}/${name}.mp3`;
  }

  // Plays an effect (send, receive, steps, tab, confirm, cancel, prohibited, item). Not yet loaded: skipped.
  sfx(name) {
    if (!(name in SFX) || !this.ctx || this.state.muted) return;
    let buf = this.buffers['sfx:' + name];
    if (!buf) return void this.load('sfx:' + name).catch(() => {});
    let now = this.ctx.currentTime;
    if (now - (this.lastSfx[name] || -1) < 0.06) return; // the same effect twice at once: once
    this.lastSfx[name] = now;
    let src = this.ctx.createBufferSource();
    let gain = this.ctx.createGain();
    src.buffer = buf;
    gain.gain.value = SFX[name] * this.state.sfxVolume;
    src.connect(gain).connect(this.ctx.destination);
    src.start();
  }
  lastSfx = {};

  // Clicks make a sound: post() from a click handler plays the action's CLICK sound (confirm by default),
  // and a click on a disabled button plays prohibited.
  hookClicks() {
    if (this.hooked || typeof window.post !== 'function') return;
    this.hooked = true;
    let post = window.post;
    window.post = (action, ...args) => {
      let ev = window.event;
      if (ev && (ev.type === 'click' || (ev.type === 'keydown' && ev.key === 'Enter')) && !ev.__sfx) {
        ev.__sfx = true;
        let kind = CLICK[action] || 'confirm';
        if (kind !== 'none') this.sfx(kind);
      }
      return post(action, ...args);
    };
    addEventListener('pointerdown', ev => {
      let el = ev.target?.closest?.('button, [role=button], input, select');
      if (el?.disabled || el?.getAttribute?.('aria-disabled') === 'true') this.sfx('prohibited');
    }, { capture: true });
  }

  // A song's decoded audio. urgent: jump the download queue.
  load(song, urgent = false) {
    if (this.buffers[song]) return Promise.resolve(this.buffers[song]);
    if (this.loading[song]) return this.loading[song];
    if (urgent) this.queue = [song, ...this.queue.filter(s => s !== song)];
    else if (!this.queue.includes(song)) this.queue.push(song);
    let p = new Promise((res, rej) => (this.waiters[song] ||= []).push({ res, rej }));
    this.pump();
    return p;
  }
  waiters = {};

  pump() {
    while (this.active < PARALLEL && this.queue.length) {
      let song = this.queue.shift();
      if (this.buffers[song] || this.loading[song]) continue;
      this.active++;
      this.loading[song] = (async () => {
        let res = await fetch(this.url(song));
        if (!res.ok) throw new Error(`audio: ${song}.mp3 HTTP ${res.status}`);
        return await this.ctx.decodeAudioData(await res.arrayBuffer());
      })();
      this.loading[song].then(
        buf => {
          this.buffers[song] = buf;
          this.state.loaded = [...this.state.loaded, song];
          for (let w of this.waiters[song] || []) w.res(buf);
        },
        err => {
          console.warn('[audio]', err);
          for (let w of this.waiters[song] || []) w.rej(err);
        },
      ).finally(() => {
        delete this.waiters[song];
        delete this.loading[song];
        this.active--;
        this.pump();
      });
    }
  }

  start(song, buf) {
    let src = this.ctx.createBufferSource();
    let gain = this.ctx.createGain();
    src.buffer = buf;
    src.loop = true;
    gain.gain.value = 1;
    src.connect(gain).connect(this.master);
    src.start();
    this.current = { song, src, gain };
  }

  fadeOut({ src, gain }) {
    let t = this.ctx.currentTime;
    gain.gain.cancelScheduledValues(t);
    gain.gain.setValueAtTime(gain.gain.value, t);
    gain.gain.linearRampToValueAtTime(0, t + FADE);
    src.stop(t + FADE + 0.05);
  }
}
