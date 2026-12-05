/*
 * ChimeraFX for Photoshop — small persistent key/value store in the plugin's data
 * folder, plus user-picked file open/save for the Studio (the Studio WebView is
 * a file: document where localStorage is disabled, so it asks the plugin).
 */
'use strict';

const uxp = require('uxp');
const lfs = uxp.storage.localFileSystem;
const formats = uxp.storage.formats;

// FROZEN — persisted since 0.1.0, do not rename. The store lives in the plugin's data
// folder (UXP keys that folder on the manifest id, which is frozen too) under these
// names and holds the user's settings, recent looks and My Looks; a new name would
// start every user over with an empty store.
const STORE_FILE = 'gfxr-store.json';
const STORE_TMP = 'gfxr-store.tmp.json';
const DAMAGED_PREFIX = 'gfxr-store.damaged-'; // + <ms>.json: a damaged store set aside
let cache = null;   // what get() answers: the store file plus the set() calls still being written
// What the store file holds (the last write that went through, or the file as loaded), as the
// JSON text of each key's value: text, so a value its caller changes in place afterwards (the
// panel's settings object, say) isn't changed here too and reaches the file only through set().
let saved = null;
let damaged = null; // name of the copy kept of a store file that couldn't be read
let writeChain = Promise.resolve();
const latest = new Map(); // key -> its newest set() still being written (that one decides the key)

async function folder() { return lfs.getDataFolder(); }

/** key -> the JSON text of its value, for every key of `obj` that JSON.stringify writes. */
function textsOf(obj) {
  const out = Object.create(null);
  for (const k of Object.keys(obj)) { const t = JSON.stringify(obj[k]); if (t !== undefined) out[k] = t; }
  return out;
}
/** The store file for `texts` (key -> JSON text): the same text as JSON.stringify of those values. */
function fileText(texts) {
  return '{' + Object.keys(texts).map((k) => JSON.stringify(k) + ':' + texts[k]).join(',') + '}';
}

let loading = null; // the first read of the store file, shared by every call made while it runs
/**
 * Loads the store once. A missing file is an empty store. A file that exists but
 * can't be read or parsed (say, cut short by a crash) is moved aside rather than
 * overwritten by the next write, and takeDamagedNotice() reports it once.
 */
function load() {
  if (cache) return Promise.resolve(cache);
  // One read: a second read finishing later would replace the cache (and `saved`) and drop a
  // value set() between the two.
  if (!loading) loading = readStore().then((c) => { loading = null; return c; }, (e) => { loading = null; throw e; });
  return loading;
}
async function readStore() {
  const dir = await folder();
  let entry = null;
  try { entry = await dir.getEntry(STORE_FILE); } catch (e) { entry = null; }
  if (!entry) { cache = {}; saved = Object.create(null); return cache; }
  try {
    const parsed = JSON.parse(await entry.read({ format: formats.utf8 }));
    cache = parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    cache = {};
    const name = DAMAGED_PREFIX + Date.now() + '.json';
    try { await entry.moveTo(dir, { newName: name, overwrite: true }); damaged = name; } catch (e2) { damaged = STORE_FILE; }
    console.warn('[ChimeraFX] the store file could not be read; kept as ' + damaged, e);
  }
  saved = textsOf(cache);
  return cache;
}

/** The name of a damaged store file that was set aside, once; otherwise null. */
function takeDamagedNotice() { const d = damaged; damaged = null; return d; }

/**
 * Writes the store file as last written with `key` set to `value` (as it is when this write's
 * turn comes; removed when null or undefined). Other set() calls still being written are not
 * part of it: a value reaches the file only through its own write, so one whose write fails is
 * never stored by another.
 * To a temporary file first, then renamed over the store, so an interrupted write never
 * leaves a cut-short store behind. Resolves when written; rejects if the write failed.
 */
function persist(key, value) {
  // Serialise writes so rapid set() calls can't interleave; a failed write doesn't block later ones.
  const job = writeChain.then(async () => {
    const next = Object.assign(Object.create(null), saved);
    const own = value === null || value === undefined ? undefined : JSON.stringify(value);
    if (own === undefined) delete next[key]; else next[key] = own;
    const dir = await folder();
    const text = fileText(next);
    const tmp = await dir.createFile(STORE_TMP, { overwrite: true });
    await tmp.write(text, { format: formats.utf8 });
    try {
      await tmp.moveTo(dir, { newName: STORE_FILE, overwrite: true });
    } catch (e) {
      // No rename support: write in place (the old behaviour).
      const f = await dir.createFile(STORE_FILE, { overwrite: true });
      await f.write(text, { format: formats.utf8 });
    }
    saved = next;
  });
  writeChain = job.catch((e) => console.warn('[ChimeraFX] store write failed:', e));
  return job;
}

async function get(key) {
  const c = await load();
  return Object.prototype.hasOwnProperty.call(c, key) ? c[key] : null;
}

/**
 * Stores `value` under `key` (null or undefined removes it). get() answers it right away.
 * Resolves true once the store file holds it. If the write fails it rejects, and the key is
 * put back as the store file has it (a copy of the previous value, or no value): get() doesn't
 * answer the value that failed and the next write of any key doesn't store it, even when the
 * caller keeps changing that same object. A newer set() of the same key, still being written,
 * decides the key instead.
 */
async function set(key, value) {
  const c = await load();
  const mine = {};
  latest.set(key, mine);
  if (value === null || value === undefined) delete c[key]; else c[key] = value;
  try {
    await persist(key, value);
  } catch (e) {
    if (latest.get(key) === mine) {
      if (Object.prototype.hasOwnProperty.call(saved, key)) c[key] = JSON.parse(saved[key]); else delete c[key];
    }
    throw e;
  } finally {
    if (latest.get(key) === mine) latest.delete(key);
  }
  return true;
}

// --- base64 helpers (no TextEncoder in UXP) -----------------------------------
// btoa() over chunks whose length is a multiple of 3 concatenates into one valid
// base64 stream (no padding in the middle).
function bytesToBase64Exact(bytes) {
  const CH = 3 * 10923; // 32769 bytes, a multiple of 3
  let out = '';
  for (let i = 0; i < bytes.length; i += CH) {
    out += btoa(String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + CH))));
  }
  return out;
}
function base64ToBytes(b64) {
  const bin = atob(String(b64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function extOf(name) { const m = /\.([A-Za-z0-9]+)$/.exec(String(name || '')); return m ? m[1].toLowerCase() : ''; }

/** Shows an open dialog. accept: ['.cube', '.json'] ; returns { name, text } | { name, base64 } | null. */
async function openFile(params) {
  params = params || {};
  const types = (params.accept || []).map((a) => String(a).replace(/^\./, '')).filter(Boolean);
  const file = await lfs.getFileForOpening(types.length ? { types } : {});
  if (!file) return null;
  if (params.binary) {
    const buf = await file.read({ format: formats.binary });
    return { name: file.name, base64: bytesToBase64Exact(new Uint8Array(buf)) };
  }
  return { name: file.name, text: await file.read({ format: formats.utf8 }) };
}

/** Shows a save dialog and writes text or base64 bytes. Returns { saved: true } or null if cancelled. */
async function saveFile(params) {
  params = params || {};
  const name = params.name || 'untitled.txt';
  const ext = extOf(name);
  const file = await lfs.getFileForSaving(name, ext ? { types: [ext] } : {});
  if (!file) return null;
  if (params.base64 !== undefined && params.base64 !== null) {
    await file.write(base64ToBytes(params.base64).buffer, { format: formats.binary });
  } else {
    await file.write(String(params.text || ''), { format: formats.utf8 });
  }
  return { saved: true, name: file.name };
}

module.exports = { get, set, openFile, saveFile, takeDamagedNotice, bytesToBase64: bytesToBase64Exact, base64ToBytes };
