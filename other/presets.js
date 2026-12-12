/**
 * Presets (presets/<id>/preset.yaml): the defaults offered by pages/newgame.html.
 * A save's game/setup.yaml is its preset minus the prose (brief and guidelines go to game/brief.yaml).
 */
import { YAML } from './yaml.js';

let base = () => (globalThis.rootPrefix || '/').replace(/\/$/, '') + '/';

async function text(p) {
  let res = await fetch(base() + p, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${p}: HTTP ${res.status}`);
  return res.text();
}

export async function listPresets() {
  return JSON.parse(await text('presets/index.json'));
}

export async function loadPreset(id) {
  return YAML.parse(await text(`presets/${id}/preset.yaml`));
}

export function setupFrom(preset, extra = {}) {
  let { brief, guidelines, name, tagline, id, ...rest } = preset;
  return { ...rest, preset: id, preset_name: name, ...extra };
}
