// The new-game screen (pages/newgame.html): who the player is, how the game should go (the brief
// and guidelines the meta-NPC obeys), and the save's name. The NPC roster always starts empty.
import { comfyMode, initMode } from '../other/mode.js';

export default class NewGame {
  state = {
    ready: false,
    name: '',
    fullName: '',
    age: 18,
    pronouns: 'he/him',
    major: '',
    appearance: '',
    personality: '',
    brief: '',
    guidelines: '',
    saveName: '',
    portrait: '', // the chosen portrait (a data URL): uploaded, or picked from the generated ones
    candidates: [], // generated portraits: [{ i, src, chosen }]
    generating: 0, // how many are being generated right now
    genError: '',
    busy: false,
    error: '',
  };

  actions = {
    init: async () => {
      initMode();
      try {
        let presets = await import('../other/presets.js');
        this.preset = await presets.loadPreset('ojihan');
        let p = this.preset.player || {};
        Object.assign(this.state, { name: p.name || '', fullName: p.full_name || '', age: p.age || 18, pronouns: p.pronouns || 'he/him', major: p.major || '', appearance: String(p.appearance || '').trim(), personality: String(p.personality || '').trim(), brief: String(this.preset.brief || '').trim(), guidelines: String(this.preset.guidelines || '').trim() });
      } catch (err) {
        this.state.error = String(err?.message || err);
      }
      this.state.ready = true;
    },

    back: () => history.pushState(null, '', this.base()),

    // <input type=file> change: use their own picture.
    upload: async ev => {
      let file = ev?.target?.files?.[0];
      if (!file) return;
      if (!/^image\//.test(file.type)) return void (this.state.genError = 'That is not an image.');
      this.state.portrait = await new Promise((res, rej) => {
        let r = new FileReader();
        r.onload = () => res(r.result);
        r.onerror = rej;
        r.readAsDataURL(file);
      });
      this.state.candidates = this.state.candidates.map(c => ({ ...c, chosen: false }));
      ev.target.value = '';
    },

    pickFile: () => document.querySelector('#portrait_upload')?.click(),

    // Generate 1, 2 or 4 portraits from the typed appearance via the bridge (harness → Grok Imagine).
    // Each batch replaces the last one; keep going until one feels like him.
    generate: async n => {
      let s = this.state;
      if (s.generating) return;
      if (!s.appearance.trim()) return void (s.genError = 'Describe how he looks first ♡');
      s.genError = '';
      s.generating = n;
      d.update();
      try {
        let res = await fetch('http://127.0.0.1:8783/portrait', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ n, kind: 'newgame', aspect: '2:3', prompt: this.prompt() }) });
        let out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(out.error || 'HTTP ' + res.status);
        s.candidates = out.images.map((src, i) => ({ i, src, chosen: false }));
      } catch (err) {
        s.genError = /Failed to fetch|NetworkError/i.test(String(err?.message)) ? 'The harness bridge is offline: run npm run dbgserver to generate portraits (or upload one).' : String(err?.message || err);
      }
      s.generating = 0;
    },

    choose: i => {
      let c = this.state.candidates.find(x => x.i === i);
      if (!c) return;
      this.state.portrait = c.src;
      this.state.candidates = this.state.candidates.map(x => ({ ...x, chosen: x.i === i }));
    },

    clearPortrait: () => {
      this.state.portrait = '';
      this.state.candidates = this.state.candidates.map(x => ({ ...x, chosen: false }));
    },

    start: async () => {
      let s = this.state;
      if (s.busy) return;
      s.error = '';
      let age = Math.round(Number(s.age));
      if (!s.name.trim()) return void (s.error = 'Give him a name ♡');
      if (!(age >= 18)) return void (s.error = 'He has to be at least 18.');
      s.busy = true;
      try {
        let [saves, vfs, yaml, presets] = await Promise.all([import('../other/saves.js'), import('../other/vfs.js'), import('../other/yaml.js'), import('../other/presets.js')]);
        let id = saves.newSaveId();
        vfs.useSave(id);
        let player = { ...(this.preset.player || {}), name: s.name.trim(), full_name: s.fullName.trim() || s.name.trim(), age, pronouns: s.pronouns.trim() || 'he/him', major: s.major.trim(), appearance: s.appearance.trim(), personality: s.personality.trim() };
        if (!comfyMode()) delete player.appearance_tags; // tags only exist for the OpenCode+ComfyUI portrait workflow
        if (s.portrait) {
          let blob = await (await fetch(s.portrait)).blob();
          let ext = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif' }[blob.type] || '.webp';
          let path = 'player/ref' + ext;
          await vfs.withLock(path, lease => vfs.writeBlob(path, blob, { lease }));
          await yaml.writeYaml('player/profile.yaml', { ref: path }); // Life keeps it when it seeds the player
          player.ref = path;
        }
        await yaml.writeYaml('game/setup.yaml', presets.setupFrom(this.preset, { player }));
        await yaml.writeYaml('game/brief.yaml', { description: s.brief.trim(), guidelines: s.guidelines.trim(), applied: false, progress: {}, notes: '', created_at: new Date().toISOString() });
        let name = s.saveName.trim() || `${player.name}'s secret life`;
        await saves.addSave({ id, name, player_name: player.name, created_at: new Date().toISOString(), played_at: new Date().toISOString() });
        // Full load: Life is a singleton; pushState into game would keep the previous save's this.m.
        location.assign(`${this.base()}game?save=${encodeURIComponent(id)}`);
      } catch (err) {
        s.error = String(err?.message || err);
        s.busy = false;
      }
    },
  };

  /** The portrait prompt. The OpenCode+ComfyUI tab uses SDXL/Danbooru tags; the default tab keeps prose. */
  prompt() {
    let s = this.state;
    let age = Math.max(18, Math.round(Number(s.age)) || 18);
    if (!comfyMode()) {
      return [
        `1boy, solo, androgynous pretty adult man, femboy, aged ${age} (adult), university student, head and shoulders portrait, looking at viewer.`,
        s.appearance.trim(),
        'Background: a pastel bedroom with fairy lights and plushies, soft pink light.',
        'Highly detailed, soft anime-inspired illustration.',
      ].join(' ');
    }
    let presetAppearance = String(this.preset?.player?.appearance || '').trim();
    let presetTags = String(this.preset?.player?.appearance_tags || '').trim();
    // Use the preset's tags while the prose "How he looks" field is untouched; if the player
    // rewrites it, send their text instead (SDXL accepts either, tags work best).
    let appearance = presetTags && s.appearance.trim() === presetAppearance ? presetTags : s.appearance.trim();
    // The avatar is a nude portrait: drop clothing tags from the appearance list.
    appearance = String(appearance || '').split(',').map(x => x.trim()).filter(x => x && !/^thighhighs?$/i.test(x)).join(', ');
    return [
      'masterpiece, best quality, highly detailed, highres',
      `1boy, solo, femboy, androgynous, pretty face, adult, ${age} years old, university student`,
      'head and shoulders portrait, looking at viewer, soft smile, upper body, nude, no clothes, bare shoulders, bare chest, topless, collarbone',
      appearance,
      'pastel bedroom, fairy lights, plushies, soft pink lighting, indoors, window',
      'anime style, soft anime-inspired illustration, clean linework, pastel colors',
    ].filter(Boolean).join(', ');
  }

  base() {
    return (globalThis.rootPrefix || '/').replace(/\/$/, '') + '/';
  }
}
