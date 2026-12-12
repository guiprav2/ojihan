// SPDX-License-Identifier: ISC
// Copyright (c) 2025-2026 Vessel Software. Part of the Webfoundry runtime.
import BiMap from './bimap.js';
import Boo from 'https://cdn.jsdelivr.net/npm/@camilaprav/boo@1.0.6/+esm';
import d from './dominant.js';
import morphdom from 'https://cdn.jsdelivr.net/npm/morphdom@2.7.8/+esm';

// htmlsnap drops elements that left the document from the map. Undo puts them back by ID, so
// remember them: a re-attached element gets its old ID again, and get() still finds it meanwhile.
class RetainingBiMap extends BiMap {
  limbo = new Map();
  limboKeys = new Map();
  forget(key) {
    this.limboKeys.delete(this.limbo.get(key));
    this.limbo.delete(key);
  }
  set(key, value) {
    this.forget(key);
    this.forget(this.limboKeys.get(value));
    super.set(key, value);
  }
  get(key) { return super.get(key) ?? this.limbo.get(key) }
  getKey(value) { return super.getKey(value) ?? this.limboKeys.get(value) }
  delete(key) {
    let value = super.get(key);
    super.delete(key);
    if (!value) return;
    this.forget(key);
    this.limbo.set(key, value);
    this.limboKeys.set(value, key);
    if (this.limbo.size > 5000) this.forget(this.limbo.keys().next().value);
  }
}

// morphdom matches elements by their id attribute by default, and a page can repeat an id (e.g.
// right after copying an element): morphdom then keeps stale copies in the target, and the IDE
// saved those (issue duplicated-elements). Match by data-htmlsnap instead, and only where that ID is
// unique in both trees (a cloned element can carry its original's); the rest match by position.
function morphKeys(...roots) {
  let repeated = new Set();
  // The live page's IDs are only in the map (see absorbIds). Its <style>s stay keyless.
  let key = n => n.getAttribute?.('data-htmlsnap') || (n.nodeName !== 'STYLE' && state.map.getKey(n)) || null;
  for (let root of roots) {
    let seen = new Set();
    for (let el of [root, ...root.querySelectorAll('*')]) {
      let k = key(el);
      if (k) seen.has(k) ? repeated.add(k) : seen.add(k);
    }
  }
  return { getNodeKey: n => { let k = key(n); return k && !repeated.has(k) ? k : null } };
}

// Undo history: each designer edit is recorded as the DOM mutations it made, then undone or
// redone by replaying them backward or forward. Cursor overlays and style/script churn
// (Tailwind's runtime rewrites <style> on every class change) aren't part of the page.
function historyRecorder() {
  let recs = new Map();
  let observer = null;
  let pending = [];
  let nextId = 0;
  let ignored = n => n.nodeType === 1 && (/^(STYLE|SCRIPT|LINK)$/.test(n.tagName) || n.classList.contains('wf-cursor'));
  let ignoredTarget = n => {
    for (let x = n; x; x = x.parentNode) if (ignored(x)) return true;
    return false;
  };
  let insert = (parent, nodes, prev, next) => {
    let ref = next?.parentNode === parent ? next : !prev ? parent.firstChild : prev.parentNode === parent ? prev.nextSibling : null;
    for (let n of nodes) parent.insertBefore(n, ref);
  };
  let setAttr = (node, name, ns, value) => {
    if (value == null) node.removeAttributeNS(ns, name);
    else node.setAttributeNS(ns, name, value);
  };
  return {
    start() {
      observer?.disconnect();
      pending = [];
      // Records are handed to the callback at the next microtask, so keep them: stop() arrives
      // in a later message and takeRecords() alone would only see what's still queued.
      observer = new MutationObserver(rs => pending.push(...rs));
      observer.observe(document, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true, characterDataOldValue: true });
    },
    // Returns the recording's id, or null when the edit changed nothing.
    stop() {
      if (!observer) return null;
      let records = [...pending, ...observer.takeRecords()];
      pending = [];
      observer.disconnect();
      observer = null;
      let ops = [];
      for (let r of records) {
        if (ignoredTarget(r.target)) continue;
        if (r.type === 'attributes' && r.attributeName === 'data-htmlsnap') continue; // Bookkeeping, not page content.
        if (r.type === 'attributes') ops.push({ t: 'attr', node: r.target, name: r.attributeName, ns: r.attributeNamespace, old: r.oldValue });
        else if (r.type === 'characterData') ops.push({ t: 'text', node: r.target, old: r.oldValue });
        else {
          let added = [...r.addedNodes].filter(n => !ignored(n));
          let removed = [...r.removedNodes].filter(n => !ignored(n));
          if (added.length || removed.length) ops.push({ t: 'list', parent: r.target, added, removed, prev: r.previousSibling, next: r.nextSibling });
        }
      }
      // A record only has the old value; the new one is whatever came after it.
      let attrs = new Map(), texts = new Map();
      for (let op of [...ops].reverse()) {
        if (op.t === 'attr') {
          let byNode = attrs.get(op.node) || attrs.set(op.node, new Map()).get(op.node);
          let k = `${op.ns || ''} ${op.name}`;
          op.new = byNode.has(k) ? byNode.get(k) : op.node.getAttributeNS(op.ns, op.name);
          byNode.set(k, op.old);
        } else if (op.t === 'text') {
          op.new = texts.has(op.node) ? texts.get(op.node) : op.node.data;
          texts.set(op.node, op.old);
        }
      }
      ops = ops.filter(op => op.t === 'list' || op.old !== op.new);
      if (!ops.length) return null;
      let id = `rec${++nextId}`;
      recs.set(id, ops);
      return id;
    },
    undo(id) {
      let ops = recs.get(id);
      if (!ops) return false;
      for (let op of [...ops].reverse()) {
        if (op.t === 'attr') setAttr(op.node, op.name, op.ns, op.old);
        else if (op.t === 'text') op.node.data = op.old;
        else {
          for (let n of op.added) n.parentNode === op.parent && n.remove();
          insert(op.parent, op.removed, op.prev, op.next);
        }
      }
      return true;
    },
    redo(id) {
      let ops = recs.get(id);
      if (!ops) return false;
      for (let op of ops) {
        if (op.t === 'attr') setAttr(op.node, op.name, op.ns, op.new);
        else if (op.t === 'text') op.node.data = op.new;
        else {
          for (let n of op.removed) n.parentNode === op.parent && n.remove();
          insert(op.parent, op.added, op.prev, op.next);
        }
      }
      return true;
    },
    drop(ids) { for (let id of ids) recs.delete(id) },
  };
}

let state = { map: new RetainingBiMap(), cursors: {}, overlays: {}, history: historyRecorder() };
window.state = state;
let wforigin = new URL(location.href).searchParams.get('isolate') || location.origin;
// ?isolate= names the editor trusted with eval and state, so any site framing a project origin could
// claim it. The root index.html, which loaded this page, decided whether to accept it.
if (new URL(location.href).searchParams.get('isolate') != null && window.wfEditorOrigin !== wforigin) throw new Error(`Bad isolation origin`);
let post = data => parent.postMessage({ path: null, ...data, path: location.pathname.slice(1).split('/').slice(3).join('/') }, wforigin);
let components = {};

// Platform variants. Each is a condition on the element itself (`&:is(html[…] *)`)
// so they stack (lin:mobile:hidden). :is() keeps specificity: OS > desktop|mobile > native > bare.
let PLATFORM_VARIANTS_CSS = [
  '@custom-variant native (&:is(html:where([wf-native-preview]) *));',
  '@custom-variant desktop (&:is(html[wf-desktop-preview] *));',
  '@custom-variant mobile (&:is(html[wf-mobile-preview] *));',
  '@custom-variant win (&:is(html[wf-win-preview] *));',
  '@custom-variant lin (&:is(html[wf-lin-preview] *));',
  '@custom-variant mac (&:is(html[wf-mac-preview] *));',
  '@custom-variant and (&:is(html[wf-android-preview] *));',
  '',
].join('\n');
let PLATFORM_OSES = ['win', 'lin', 'mac', 'android'];

/** Ensure Tailwind sees the platform variants even if the project's head.js is stale. */
function ensurePlatformVariantStyles() {
  let style = document.querySelector('style.wf-platform-variants');
  if (style?.textContent === PLATFORM_VARIANTS_CSS) return;
  if (!style) {
    style = document.createElement('style');
    style.type = 'text/tailwindcss';
    style.className = 'wf-platform-variants';
    document.head.append(style);
  }
  style.textContent = PLATFORM_VARIANTS_CSS;
}

/**
 * Gate platform variants via html preview attributes. `mode` is the form factor
 * (off | desktop | mobile); `os` is web | win | lin | mac | android. Any form factor
 * turns on native:; an OS adds its own attribute. Parent posts (isolate is cross-origin).
 */
function applyPlatformPreview(mode, os = 'web') {
  ensurePlatformVariantStyles();
  let root = document.documentElement;
  let on = new Set(mode === 'off' ? [] : ['native', mode, ...(PLATFORM_OSES.includes(os) ? [os] : [])]);
  // Only touch attributes that change: this runs on every state message, and each mutation
  // here would make the page snapshot itself again (see snap).
  for (let x of ['desktop', 'mobile', 'native', ...PLATFORM_OSES]) {
    let attr = `wf-${x}-preview`;
    if (on.has(x) !== root.hasAttribute(attr)) on.has(x) ? root.setAttribute(attr, '') : root.removeAttribute(attr);
  }
}

// Legacy values: true (old native preview) and win/lin/mac (OS-as-mode) imply desktop.
function normalizePlatformPreview(value) {
  if (value === 'desktop' || value === 'mobile') return value;
  if (value === true || value === 'true' || value === 'nux' || PLATFORM_OSES.includes(value)) return 'desktop';
  return 'off';
}

function normalizePlatformOs(value, legacyMode) {
  if (value === 'nux' || legacyMode === 'nux') return 'lin'; // Linux was `nux`
  if (PLATFORM_OSES.includes(value)) return value;
  if (PLATFORM_OSES.includes(legacyMode)) return legacyMode;
  return 'web';
}

// Like el.scrollIntoView(), but only scrolls containers inside this document (ending at this
// frame's own viewport). scrollIntoView() also scrolls every ancestor window, which yanks the
// editor and any page embedding it (e.g. the landing page demo).
// Walks every scroll container between el and the viewport, innermost first, and moves each one
// only when el isn't fully visible within it (keeping `margin` px clear): centered when el fits,
// else aligned to its start. Only axes the user can scroll move: overflow: hidden (or clip) clips
// without a scrollbar, so the page's own layout decides what shows there, not the editor.
function scrollWithinFrame(el, { margin = 20 } = {}) {
  let root = document.scrollingElement || document.documentElement;
  let scrollable = overflow => /^(auto|scroll|overlay)$/.test(overflow);
  // body's overflow propagates to the viewport unless <html> sets its own, so it only scrolls itself in that case.
  let html = getComputedStyle(document.documentElement);
  let bodyIsOwnScroller = html.overflow !== 'visible';
  let viewportStyle = bodyIsOwnScroller ? html : getComputedStyle(document.body);
  let scrollers = [];
  for (let x = el.parentElement; x && x !== root; x = x.parentElement) {
    if (x === document.body && !bodyIsOwnScroller) continue;
    let cs = getComputedStyle(x);
    let y = scrollable(cs.overflowY) && x.scrollHeight > x.clientHeight;
    let xAxis = scrollable(cs.overflowX) && x.scrollWidth > x.clientWidth;
    if (y || xAxis) scrollers.push({ sc: x, y, x: xAxis });
  }
  // The viewport scrolls unless its overflow is hidden or clipped (visible behaves as auto there).
  let viewportAxis = overflow => overflow !== 'hidden' && overflow !== 'clip';
  scrollers.push({ sc: root, y: viewportAxis(viewportStyle.overflowY), x: viewportAxis(viewportStyle.overflowX) });
  let delta = (start, end, viewStart, viewEnd) => {
    let m = Math.min(margin, Math.max(0, (viewEnd - viewStart - (end - start)) / 2));
    if (start >= viewStart + m && end <= viewEnd - m) return 0;
    if (end - start <= viewEnd - viewStart) return (start + end) / 2 - (viewStart + viewEnd) / 2;
    return start - viewStart;
  };
  for (let { sc, x, y } of scrollers) {
    let r = el.getBoundingClientRect();
    let view;
    if (sc === root) view = { top: 0, left: 0, bottom: root.clientHeight || innerHeight, right: root.clientWidth || innerWidth };
    else {
      let b = sc.getBoundingClientRect();
      let top = b.top + sc.clientTop, left = b.left + sc.clientLeft;
      view = { top, left, bottom: top + sc.clientHeight, right: left + sc.clientWidth };
    }
    let dy = delta(r.top, r.bottom, view.top, view.bottom);
    let dx = delta(r.left, r.right, view.left, view.right);
    if (dy && y) sc.scrollTop += dy;
    if (dx && x) sc.scrollLeft += dx;
  }
}

let handledFollowToken = null;
addEventListener('message', async ev => {
  let { type, ...rest } = ev.data;
  if (type !== 'state' || ev.origin !== wforigin) return;
  // The first message after a (re)load is also what sets state.collab.
  let uid = rest.collab?.uid ?? state.collab?.uid;
  let changed = k => rest.cursors?.[k]?.length && JSON.stringify(state.cursors[k]) !== JSON.stringify(rest.cursors[k]);
  // Follow our own selection; while we have none, follow whichever agent just changed its selection.
  // followCursor: the IDE just brought this page up for an agent; scroll to it once per document.
  let hint = rest.followCursor;
  let hinted = hint?.token && hint.token !== handledFollowToken && hint.cur;
  delete rest.followCursor;
  let follow = uid && (JSON.stringify(state.cursors[uid]) !== JSON.stringify(rest.cursors?.[uid]) ? uid
    : rest.followAgents && !rest.cursors?.[uid]?.length && (hinted || Object.keys(rest.cursors || {}).filter(k => /(^|\/)agent:/.test(k) && changed(k)).at(-1)));
  if (follow) {
    // A page the IDE just brought up may not be mapped or laid out yet (its iframe is still being
    // shown), and scrolling a hidden frame does nothing, so retry for a few seconds.
    let scroll = (tries = 40) => {
      let first = state.map.get(rest.cursors[follow]?.at?.(-1));
      let laidOut = first?.isConnected && innerHeight > 0 && first.getClientRects().length;
      if (!laidOut) return tries > 0 && setTimeout(() => scroll(tries - 1), 100);
      scrollWithinFrame(first);
      if (follow === hinted) handledFollowToken = hint.token;
    };
    uid === 'master' ? scroll() : setTimeout(scroll, 500);
  }
  if ('platformPreview' in rest) applyPlatformPreview(normalizePlatformPreview(rest.platformPreview), normalizePlatformOs(rest.platformOs, rest.platformPreview));
  else if ('nativePreview' in rest) applyPlatformPreview(rest.nativePreview ? 'desktop' : 'off');
  Object.assign(state, rest);
  d.update();
});
addEventListener('message', async ev => {
  if (ev.data.type !== 'platformPreview' || ev.origin !== wforigin) return;
  applyPlatformPreview(normalizePlatformPreview(ev.data.mode), normalizePlatformOs(ev.data.os, ev.data.mode));
});
addEventListener('message', async ev => {
  if (ev.data.type !== 'nativePreview' || ev.origin !== wforigin) return;
  applyPlatformPreview(ev.data.enabled ? 'desktop' : 'off');
});
addEventListener('message', async ev => {
  if (ev.data.type !== 'update' || ev.origin !== wforigin) return;
  let doc = new DOMParser().parseFromString(ev.data.html, 'text/html')
  // Snapshots carry empty <style>s (see snap); this page's runtime builds its own, so keep them.
  let style = n => n.nodeName === 'STYLE';
  morphdom(document.head, doc.head, {
    ...morphKeys(document.head, doc.head),
    onBeforeElUpdated: from => !style(from),
    onBeforeNodeDiscarded: n => !style(n),
    onBeforeNodeAdded: n => !style(n) && n,
  });
  morphdom(document.body.firstElementChild, doc.body.firstElementChild, morphKeys(document.body.firstElementChild, doc.body.firstElementChild));
  absorbIds();
});
addEventListener('message', async ev => {
  if (ev.data.type !== 'eval' || ev.origin !== wforigin) return;
  try {
    let AsyncFunction = (async () => {}).constructor;
    let fn = new AsyncFunction('state', 'args', ev.data.fn);
    post({ type: 'eval:res', rpcid: ev.data.rpcid, result: await fn(state, ev.data.args) });
  } catch (err) {
    console.error(err);
    post({ type: 'eval:res', rpcid: ev.data.rpcid, error: err.toString() });
  }
});
addEventListener('message', async ev => {
  if (ev.data.type !== 'templates' || ev.origin !== wforigin) return;
  components = {};
  for (let x of Object.values(ev.data.templates)) {
    let doc = new DOMParser().parseFromString(x, 'text/html');
    for (let y of doc.querySelectorAll('[id]')) {
      if (y.parentElement.closest('[id]')) continue;
      components[y.id] = y;
    }
  }
  expandComponents();
});
function expandComponents() {
  for (let x of document.querySelectorAll('[wf-component]')) {
    let k = x.getAttribute('wf-component');
    let c = components[k]?.cloneNode?.(true);
    if (!c) continue;
    c.setAttribute('wf-component', k);
    x.getAttribute('wf-props') && c.setAttribute('wf-props', x.getAttribute('wf-props'));
    if (x.outerHTML === c.outerHTML) continue;
    x.replaceWith(c);
    // FIXME: state.map.set(state.map.getKey(x), c);
  }
}
addEventListener('click', ev => ev.preventDefault());
addEventListener('mousedown', async ev => {
  if (ev.button !== 0) return;
  document.activeElement.blur();
  ev.preventDefault();
  let { target } = ev;
  let croot = target.closest('[wf-component]');
  if (croot) target = croot;
  if (!ev.shiftKey) post({ type: 'action', key: 'changeSelection', cur: state.collab.uid, s: [state.map.getKey(target)] });
  else post({ type: 'action', key: 'changeSelection', cur: state.collab.uid, s: [...new Set([...state.cursors[state.collab.uid] || [], state.map.getKey(target)])] });
});
addEventListener('keydown', ev => {
  post({ type: 'keydown', key: ev.key, ctrlKey: ev.ctrlKey, shiftKey: ev.shiftKey });
});
async function trackCursors() {
  requestAnimationFrame(async () => await trackCursors());
  if (!document.body) return; // document.open
  for (let k of Object.keys(state.overlays)) {
    if (state.cursors[k]) continue;
    for (let x of state.overlays[k]) x.disable();
    delete state.overlays[k];
  }
  for (let [k, ids] of Object.entries(state.cursors)) {
    let ovs = (state.overlays[k] ??= []);
    while (ids.length > ovs.length) {
      let i = ovs.length;
      let color = () => state.cursorColors?.[k] ?? '';
      // The border is a child so its fade doesn't compete with Boo's transition class on the overlay.
      let o = d.el('div', { class: 'wf-cursor hidden z-1000 pointer-events-none' }, d.el('div', {
        class: ['absolute inset-0 transition-opacity', () => color() ? 'border' : 'border border-blue-400', () => state.fadedCursors?.includes(k) ? 'opacity-0' : ''],
        style: { borderColor: color },
      }));
      ovs.push(new Boo(o, () => state.map.get(state.cursors[k][i]), { transitionClass: 'transition-[left,right,top,bottom]' }));
    }
    while (ovs.length > ids.length) ovs.pop().disable();
    for (let x of ovs) !x.ov.parentElement && document.body.append(x.ov);
  }
}
await trackCursors();
// What htmlsnap(root, { idtrack: true, map }) did, but returning the clone instead of its HTML, so
// snap can drop what the editor doesn't need before anything is serialized: each cloned element
// carries its original's data-htmlsnap ID (the map's, else a new one), and
// `map` ends up holding exactly the elements still under `root`.
function snapshotTree(root, map) {
  let clone = root.cloneNode(true);
  let walk = (a, t) => {
    if (a.nodeType !== Node.ELEMENT_NODE) return;
    let id = map.getKey(a) || crypto.randomUUID().split('-').at(-1);
    t.setAttribute('data-htmlsnap', id);
    map.set(id, a);
    // Live form values become attributes; data: and very long srcs are dropped (as htmlsnap did).
    if (t.value || t.value === '') t.setAttribute('value', t.value);
    if (t.src && (t.src.startsWith('data:') || t.src.length > 512)) t.removeAttribute('src');
    for (let i = 0; i < a.childNodes.length; i++) walk(a.childNodes[i], t.childNodes[i]);
  };
  walk(root, clone);
  for (let [k, el] of map.forward) if (!root.contains(el)) map.delete(k);
  return clone;
}

// The live page never keeps data-htmlsnap attributes: they come in with markup that carries them
// (collab updates, HTML an agent copied from a snapshot, files saved with them), and their IDs move
// to the map. An ID another element in the page already has stays with that one.
function absorbIds() {
  for (let el of document.querySelectorAll('[data-htmlsnap]')) {
    let k = el.getAttribute('data-htmlsnap');
    el.removeAttribute('data-htmlsnap');
    let owner = state.map.get(k);
    if (k && owner !== el && !owner?.isConnected) state.map.set(k, el);
  }
}

let snap = () => {
  absorbIds();
  let clone = snapshotTree(document.documentElement, state.map);
  // Head <style>s are all runtime-generated (theme utilities, platform variants, gfont rules,
  // Tailwind's output): saves rebuild the head, and collab peers' runtimes generate their own.
  // The theme utilities alone are ~1.6MB, and serializing, posting and mirroring that on every
  // mutation made selecting crawl. Body <style>s are authored content that saves write back.
  for (let x of clone.querySelectorAll(':scope > head style')) x.textContent = '';
  let doc = document.implementation.createHTMLDocument('');
  doc.replaceChild(doc.adoptNode(clone), doc.documentElement);
  doc.querySelectorAll('.wf-cursor').forEach(x => x.remove());
  // Runtime-only platform preview chrome — never persist into the authored page.
  doc.documentElement.removeAttribute('wf-desktop-preview');
  doc.documentElement.removeAttribute('wf-mobile-preview');
  doc.documentElement.removeAttribute('wf-native-preview');
  doc.querySelectorAll('style.wf-platform-variants, style.wf-native-variant').forEach(x => x.remove());
  for (let x of doc.querySelectorAll('[wf-component]')) {
    let props = x.getAttribute('wf-props') || '';
    if (props) props = ` wf-props="${props.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}"`;
    x.outerHTML = `<${x.tagName.toLowerCase()} data-htmlsnap="${x.getAttribute('data-htmlsnap')}" wf-component="${x.getAttribute('wf-component')}"${props}></${x.tagName.toLowerCase()}>`;
  }
  let snap = doc.documentElement.outerHTML;
  if (snap === state.snap) return;
  state.snap = snap;
  post({ type: 'htmlsnap', snap });
};
let mutobs = new MutationObserver(() => { expandComponents(); snap() });
mutobs.observe(document, { attributes: true, subtree: true, childList: true, characterData: true });
snap();
post({ type: 'ready', status: 200 });
