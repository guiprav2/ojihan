/**
 * The saved-games registry. Each save is one record here plus its own IndexedDB
 * database (other/vfs.js → dbName(id)), so games never share state.
 *
 *   { id, name, player_name, created_at, played_at }
 */
import localforage from 'https://cdn.jsdelivr.net/npm/localforage@1.10.0/+esm';
import { dropSave } from './vfs.js';

let registry = localforage.createInstance({ name: 'ojihan-saves', storeName: 'saves' });
let KEY = 'index';

async function readAll() {
  return (await registry.getItem(KEY)) || [];
}

async function writeAll(list) {
  await registry.setItem(KEY, list);
}

/** Every save, most recently played first. */
export async function listSaves() {
  let list = await readAll();
  return list.sort((a, b) => String(b.played_at || b.created_at).localeCompare(String(a.played_at || a.created_at)));
}

export async function getSave(id) {
  return (await readAll()).find(x => x.id === id) || null;
}

export async function addSave(rec) {
  let list = await readAll();
  list.push(rec);
  await writeAll(list);
  return rec;
}

export async function updateSave(id, patch) {
  let list = await readAll();
  let s = list.find(x => x.id === id);
  if (!s) return;
  Object.assign(s, patch);
  await writeAll(list);
}

export async function touchSave(id) {
  await updateSave(id, { played_at: new Date().toISOString() });
}

export async function deleteSave(id) {
  await writeAll((await readAll()).filter(x => x.id !== id));
  await dropSave(id);
}

export function newSaveId() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}
