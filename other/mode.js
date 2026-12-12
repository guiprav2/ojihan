/**
 * Opt-in OpenCode + ComfyUI mode.
 *
 * By default the game keeps its original prompts and harness behavior.
 * `run-opencode-comfyui.sh` opens the game with ?mode=comfy, which sets this
 * tab's sessionStorage; the
 * flag survives navigation inside the tab and disappears when the tab closes.
 * A manually opened tab stays on the original behavior unless it explicitly asks
 * for ?mode=comfy.
 */
export function initMode() {
  try {
    let mode = new URLSearchParams(location.search).get('mode');
    if (mode === 'comfy' || mode === 'default') sessionStorage.setItem('ojihanMode', mode);
  } catch {}
  return comfyMode();
}

export function comfyMode() {
  try {
    return sessionStorage.getItem('ojihanMode') === 'comfy';
  } catch {
    return false;
  }
}
