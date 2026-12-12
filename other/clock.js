// The game calendar: game time runs RATE times faster than the wall clock (one game hour every
// 10 real minutes), anchored in game/state.yaml → calendar: { real_at, game_at, rate } (ms), set once
// per save. It stands still while the game is closed (Life.resumeClock re-anchors on load). Sleeping, classes and fade-to-black
// scenes jump it forward (advance). Everything the story sees runs on game time.
export let RATE = 6;

let anchor = null; // { real_at, game_at, rate }

export function setAnchor(a) {
  anchor = a && Number.isFinite(a.real_at) && Number.isFinite(a.game_at) ? { rate: RATE, ...a } : null;
}

export function getAnchor() {
  return anchor;
}

/** A fresh anchor: the game starts at `start` (a Date or ms; default: 07:30 today on the wall clock). */
export function newAnchor(start) {
  let now = Date.now();
  let d = start ? new Date(start) : new Date();
  if (!start) d.setHours(7, 30, 0, 0);
  return { real_at: now, game_at: d.getTime(), rate: RATE };
}

/** The anchor moved forward by `minutes` of game time (a jump: sleep, a class, a scene). */
export function advanced(minutes) {
  let a = anchor || newAnchor();
  let now = Date.now();
  return { real_at: now, game_at: nowMs() + Math.max(0, Number(minutes) || 0) * 60000, rate: a.rate || RATE };
}

/** Game time in ms. */
export function nowMs() {
  if (!anchor) return Date.now();
  return anchor.game_at + (Date.now() - anchor.real_at) * (anchor.rate || RATE);
}

export function now() {
  return new Date(nowMs());
}

export function iso() {
  return now().toISOString();
}

/** Game ms → the real ms when it happens (for timers). */
export function realAt(gameMs) {
  if (!anchor) return gameMs;
  return anchor.real_at + (gameMs - anchor.game_at) / (anchor.rate || RATE);
}

/** "Sat 5 Dec · 16:40" */
export function label(d = now()) {
  return `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} · ${hm(d)}`;
}

/** "16:40" */
export function hm(d = now()) {
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

/** "2026-12-11" (local game day) */
export function day(d = now()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Minutes since midnight. */
export function minutes(d = now()) {
  return d.getHours() * 60 + d.getMinutes();
}
