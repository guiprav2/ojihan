/**
 * YAML-on-VFS helpers, ported from tehboxen's other/messaging.js.
 * Each call takes a short lock unless you pass { lease } from an outer withLock.
 */
import YAML from 'https://cdn.jsdelivr.net/npm/yaml@2.6.1/+esm';
import * as vfs from './vfs.js';

export { YAML };

let dump = data => YAML.stringify(data, { lineWidth: 0 });

async function readWithLease(path, fallback, lease) {
  let text = await vfs.read(path, { lease });
  if (text == null || !text.trim()) return fallback;
  return YAML.parse(text) ?? fallback;
}

export async function readYaml(path, fallback = null, opts = {}) {
  if (opts.lease) return readWithLease(path, fallback, opts.lease);
  return vfs.withLock(path, lease => readWithLease(path, fallback, lease), { mode: 'r', actor: opts.actor });
}

/** Full replace. Not read-modify-write safe on its own: use updateYaml for that. */
export async function writeYaml(path, data, opts = {}) {
  if (opts.lease) return vfs.write(path, dump(data), { lease: opts.lease });
  return vfs.withLock(path, lease => vfs.write(path, dump(data), { lease }), { mode: 'w', actor: opts.actor });
}

/** Exclusive lock → read → fn(current) → write the returned value (undefined skips the write). */
export async function updateYaml(path, fn, opts = {}) {
  return vfs.withLock(
    path,
    async lease => {
      let next = await fn(await readWithLease(path, opts.fallback ?? null, lease), lease);
      if (next !== undefined) await vfs.write(path, dump(next), { lease });
      return next;
    },
    { mode: 'w', actor: opts.actor },
  );
}

/**
 * Append one item to an append-only YAML list (chat logs, event logs) without
 * rewriting the file. Never create these files as `[]`: that breaks appends.
 */
export async function appendYamlItem(path, item, opts = {}) {
  let chunk = dump([item]);
  let run = async lease => {
    let cur = String((await vfs.read(path, { lease })) ?? '').trim();
    if (!cur || cur === '[]') await vfs.write(path, chunk, { lease });
    else await vfs.append(path, chunk, { lease });
  };
  if (opts.lease) return run(opts.lease);
  return vfs.withLock(path, run, { mode: 'w', actor: opts.actor });
}

export async function readList(path) {
  let data = await readYaml(path, []);
  return Array.isArray(data) ? data : [];
}

export async function ensureDir(dir, opts = {}) {
  if (await vfs.isDirectory(dir)) return;
  let keep = vfs.normalize(dir) + '/.keep';
  return vfs.withLock(keep, lease => vfs.write(keep, '', { lease }), { mode: 'w', actor: opts.actor });
}
