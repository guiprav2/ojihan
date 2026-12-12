// Image-generation progress for the game UI. Fed by other/gen-progress.js from
// the dbgserver's read-only progress WebSocket.
import { comfyMode, initMode } from '../other/mode.js';
import { startGenProgress } from '../other/gen-progress.js';

let KIND_LABEL = {
  newgame: 'Drawing portrait',
  phone: 'Drawing photo',
  phone_refine: 'Refining photo',
  mirror: 'Drawing mirror selfie',
  body: 'Drawing wardrobe base',
  inspect: 'Drawing item',
};

let PHASE_LABEL = {
  queued: 'Waiting for ComfyUI…',
  starting: 'Starting…',
  preparing: 'Preparing…',
  loading: 'Loading model…',
  sampling: 'Sampling',
  decoding: 'Decoding…',
  saving: 'Saving…',
  finalizing: 'Finishing…',
  done: 'Done',
  error: 'Failed',
};

export default class Gen {
  state = {
    active: false,
    id: '',
    kind: '',
    phase: '',
    value: 0,
    max: 0,
    run: 0,
    runs: 0,
    model: '',
    preview: '',
    error: '',
    label: '',
    phaseLabel: '',
    detail: '',
    pct: 0,
    timer: null,
  };

  actions = {
    init: () => {
      initMode();
      if (comfyMode()) startGenProgress();
    },

    progress: ev => {
      let s = this.state;
      if (!ev || typeof ev !== 'object') return;

      if (ev.phase === 'done') {
        clearTimeout(s.timer);
        s.active = true;
        s.phase = 'done';
        s.phaseLabel = PHASE_LABEL.done;
        s.detail = 'Done';
        s.pct = 100;
        s.label = KIND_LABEL[s.kind] || s.label || 'Image';
        s.timer = setTimeout(() => {
          s.active = false;
          s.preview = '';
          s.phase = '';
          globalThis.d?.update();
        }, 1600);
        return;
      }

      if (ev.phase === 'error') {
        clearTimeout(s.timer);
        s.active = true;
        s.phase = 'error';
        s.phaseLabel = PHASE_LABEL.error;
        s.error = String(ev.error || 'image generation failed');
        s.detail = s.error;
        s.label = KIND_LABEL[s.kind] || s.label || 'Image';
        s.timer = setTimeout(() => {
          s.active = false;
          s.error = '';
          s.phase = '';
          globalThis.d?.update();
        }, 5000);
        return;
      }

      if (ev.id && ev.id !== s.id) {
        s.id = ev.id;
        s.preview = '';
        s.run = 0;
        s.runs = 0;
        s.label = '';
        s.error = '';
      }
      if (ev.kind) s.kind = ev.kind;
      if (!s.label) s.label = KIND_LABEL[s.kind] || 'Image';
      if (ev.n && !s.runs) s.runs = Number(ev.n) || 0;

      clearTimeout(s.timer);
      s.active = true;
      s.phase = ev.phase || s.phase || 'queued';
      s.phaseLabel = PHASE_LABEL[s.phase] || s.phase;
      if (ev.value != null) s.value = Number(ev.value) || 0;
      if (ev.max != null) s.max = Number(ev.max) || 0;
      if (ev.run != null) s.run = Number(ev.run) || 0;
      if (ev.runs != null) s.runs = Number(ev.runs) || 0;
      if (ev.model) s.model = String(ev.model);
      if (ev.preview) s.preview = String(ev.preview);
      s.pct = s.max > 0 ? Math.max(0, Math.min(100, Math.round((s.value / s.max) * 100))) : 0;

      let candidate = s.runs > 1 && s.run > 0 ? `Candidate ${s.run}/${s.runs} · ` : '';
      if (s.phase === 'loading') s.detail = s.model ? `Loading ${s.model}…` : 'Loading model…';
      else if (s.phase === 'sampling') s.detail = s.max > 0 ? `${candidate}${s.value}/${s.max} steps` : `${candidate}Sampling…`;
      else if (s.phase === 'decoding') s.detail = `${candidate}Decoding image…`;
      else if (s.phase === 'saving') s.detail = `${candidate}Saving image…`;
      else if (s.phase === 'finalizing') s.detail = `${candidate}Finishing…`;
      else if (s.phase === 'queued') s.detail = 'Waiting for ComfyUI…';
      else s.detail = `${candidate}${s.phaseLabel || ''}`;
    },

    hide: () => {
      let s = this.state;
      clearTimeout(s.timer);
      s.active = false;
      s.preview = '';
      s.phase = '';
    },
  };
}
