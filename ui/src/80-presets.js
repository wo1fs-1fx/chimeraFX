/*
 * ChimeraFX Studio — My Looks, the saved-looks sidebar (UI.presets).
 *
 * The left panel lists only the user's own looks (the product ships none). Top bar: search
 * (name, folder, notes and the names of the tools in every pass and Top) with a "…" menu
 * (Import looks…, Export all looks…), then a folder select (only once a folder exists) and
 * Save look. Below, the saved looks as cards: a thumbnail rendered on the current image
 * (lazily, in idle time, on the renderer's ~180 px proxy; cached per image + look), the
 * name (up to two lines) and, for a stacked look, "3 passes" (the tool count is in the
 * tooltip). With "All looks" and folders the grid is split into sticky folder sections
 * (Unfiled last). Footer: "N saved looks".
 *
 * A card: click / Enter loads the look (undoable; a double-click loads it once), and so does
 * dropping it on the image (90-app) · right-click, "…" or Shift+F10 opens the menu: Load,
 * Stack on current look, Rename… (F2), Update with current look, Duplicate, Move to folder…,
 * Export look…, Delete… (Delete / Backspace) · arrows move between cards · it is draggable:
 * S.drag = { kind: 'look', lookId, name, stages: [] } plus the dataTransfer types
 * 'application/x-chimerafx-look' (the id) and 'text/plain' ('chimerafx-look:' + id), so the
 * passes can stack it by value (UI.presets.getLook).
 *
 * Storage: one list under UI.host.KEYS.userLooks (a frozen key) in UI.host.storage, in
 * display order (newest first; Update keeps a look's place). A record is a normalized
 * version 2 look + { userLookId, savedAt, createdAt }; its folder is look.category ('' =
 * Unfiled; the 'My Looks' category older builds wrote reads as Unfiled). Records are
 * replaced, never edited in place. Nothing the user saved is ever lost by a write:
 *  - the list is only written after it was read (in Photoshop the read waits for the image
 *    handshake), so a failed read never overwrites what is stored;
 *  - a stored value that is not a list of looks is first copied to 'chimerafx.userLooksBackup'
 *    ('chimerafx.userLooksBackup.<ms>' when that one holds another backup; a key that already
 *    holds the same text is used again); if the copy fails, saving stays off;
 *  - entries this build can't fully read (not an object, an unknown format, a newer version,
 *    an unknown tool type, more than LS.look.MAX_PASSES passes) are kept verbatim, never shown;
 *  - a write that fails (storage full) puts the list back to what is stored;
 *  - when the browser refuses storage on this page (blocked third-party data in Photopea's
 *    frame, all cookies blocked), My Looks works for the session only and never writes;
 *  - another window's change (a 'storage' event, browser and Photopea) is read again.
 * Look packs (.cfxlooks): { format: 'chimerafx.lookpack', version: 1, exportedAt, looks: [...] }.
 *
 * API: init(container) · saveCurrent() · load(id) · getLook(id) · list() · isPack(data) ·
 * importText(text, name) · reload() · render(). UI.presets.internal is the DOM-free data
 * layer, exposed for tests/ui-looks.test.mjs: it is not a contract for other modules.
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom, S = UI.state, h = D.h;
  var P = UI.presets = {};
  var I = P.internal = {};
  var STORE_KEY = UI.host.KEYS.userLooks;
  var LEGACY_FOLDER = 'My Looks';            // the category older builds wrote on every saved look
  var PACK_FORMAT = 'chimerafx.lookpack', PACK_VERSION = 1, PACK_EXT = '.cfxlooks';
  var PACK_NAME = 'ChimeraFX Looks' + PACK_EXT;
  var PACK_LUT_SIZE = 33;                    // cube size of the baked copy a built-in LUT travels with
  var DRAG_MIME = 'application/x-chimerafx-look';
  var IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  var SAVE_KEY = IS_MAC ? '⌘S' : 'Ctrl+S';
  var DEL_KEY = IS_MAC ? '⌫' : 'Del';
  var ALL = 'all', UNFILED = 'unfiled', FOLDER = 'f:'; // folder select values ('f:' + name)

  I.LEGACY_FOLDER = LEGACY_FOLDER;
  I.PACK_FORMAT = PACK_FORMAT;
  I.PACK_VERSION = PACK_VERSION;
  I.PACK_EXT = PACK_EXT;
  I.PACK_NAME = PACK_NAME;
  I.DRAG_MIME = DRAG_MIME;

  // ===========================================================================
  // Data — no DOM in here (the UI below wraps it with dialogs and toasts)
  // ===========================================================================
  var BACKUP_KEY = 'chimerafx.userLooksBackup'; // + '.<ms>' when it already holds a backup
  var userLooks = [];        // records, in display order (newest first); a change makes a new array
  var storedList = [];       // the records as last read or written: a failed write goes back to them
  var unreadable = [];       // stored entries this build can't read or show: written back untouched
  var loadState = 'pending'; // 'pending' | 'ok' | 'failed'
  var sessionOnly = false;   // the browser refuses storage here: looks live in memory, nothing is written
  var loaded = Promise.resolve();
  var readSeq = 0;
  var notes = [];            // what reading found for the user: { kind: 'backup', key } | { kind: 'newer', count }
  var newerNoted = false;    // looks made with a newer ChimeraFX were mentioned (once a session)
  var backedUp = null;       // { raw, key }: the unreadable text already copied this session

  I.BACKUP_KEY = BACKUP_KEY;

  function now() { return Date.now(); }
  function newId() { return 'u_' + LS.util.uid('l'); }
  function lower(s) { return String(s === undefined || s === null ? '' : s).toLowerCase(); }
  /** Trimmed, single-spaced text. */
  function cleanName(s) { return String(s === undefined || s === null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function folderOf(rec) { return rec && typeof rec.category === 'string' ? rec.category : ''; }
  /** A stored or imported category as a folder name: trimmed; the legacy 'My Looks' is Unfiled (''). */
  function migrateFolder(cat) { var c = cleanName(cat); return c === LEGACY_FOLDER ? '' : c; }
  function errText(err) { return err && err.message ? err.message : String(err); }

  function find(id) {
    for (var i = 0; i < userLooks.length; i++) if (userLooks[i].userLookId === id) return userLooks[i];
    return null;
  }
  function gone() { return new Error('That look is no longer in My Looks.'); }
  function notReady() {
    return new Error(loadState === 'failed'
      ? 'Your saved looks couldn’t be loaded, so saving is off. Use Try again in My Looks.'
      : 'Your saved looks are still loading. Try again in a moment.');
  }

  /** True when the look uses a tool type this build doesn't have: in a pass (v1: its tools) or in Top. */
  function hasUnknownTool(raw) {
    function bad(list) {
      return Array.isArray(list) && list.some(function (t) { return !!t && typeof t === 'object' && !!t.type && !LS.getTool(t.type); });
    }
    // The passes normalize reads: `passes` when it has any, else a version 1 `tools` chain.
    var passes = Array.isArray(raw.passes) && raw.passes.length ? raw.passes : null;
    if (passes ? passes.some(function (p) { return !!p && typeof p === 'object' && bad(p.tools); }) : bad(raw.tools)) return true;
    var top = raw.top;
    return !!top && typeof top === 'object' && bad(Array.isArray(top) ? top : top.tools);
  }

  /**
   * Why a stored entry is kept as it is instead of listed ('' when this build reads it fully):
   * 'not a look' (not a plain object: kept silently), 'format' (a format this build doesn't
   * know), 'version' (a newer look format), 'tools' (a tool type this build doesn't have) or
   * 'passes' (more than LS.look.MAX_PASSES). Normalizing such a look would lose what this build
   * doesn't understand, so it is never shown and is written back unchanged on every save.
   */
  function keptWhy(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'not a look';
    if (!LS.look.isKnownFormat(raw.format)) return 'format';
    var v = Number(raw.version);
    if (isFinite(v) && v > LS.look.VERSION) return 'version';
    if (Array.isArray(raw.passes) && raw.passes.length > LS.look.MAX_PASSES) return 'passes';
    if (hasUnknownTool(raw)) return 'tools';
    return '';
  }
  I.keptWhy = keptWhy;

  /**
   * A stored entry -> a record (a normalized v2 look + userLookId, savedAt, createdAt), or null
   * for something that is not an object. Throws when the look can't be read.
   */
  function fromStored(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var rec = LS.look.normalize(raw).look;
    rec.category = migrateFolder(rec.category);
    rec.userLookId = typeof raw.userLookId === 'string' && raw.userLookId ? raw.userLookId : newId();
    rec.savedAt = typeof raw.savedAt === 'number' && isFinite(raw.savedAt) ? raw.savedAt : 0;
    rec.createdAt = typeof raw.createdAt === 'number' && isFinite(raw.createdAt) ? raw.createdAt : rec.savedAt;
    return rec;
  }
  I.fromStored = fromStored;

  // Built-in LUTs: bare references in My Looks, a baked copy in files. The Studio's one mapping
  // is UI.luts.compactLook / portableLook (the Look menu's import and export use it too); the
  // helpers below only stand in when UI.luts is not loaded.
  /** Maps every 'lut' param of every tool (each pass and Top) through fn, in place. */
  function mapLuts(look, fn) {
    LS.look.allTools(look).forEach(function (t) {
      var def = t && t.params ? LS.getTool(t.type) : null;
      if (!def) return;
      def.params.forEach(function (spec) {
        if (spec.type === 'lut' && t.params[spec.key]) t.params[spec.key] = fn(t.params[spec.key]);
      });
    });
    return look;
  }
  function compactLut(v) { return LS.lutLibrary ? LS.lutLibrary.compact(v) : v; }
  function portableLut(v) { return LS.lutLibrary ? LS.lutLibrary.portable(v, PACK_LUT_SIZE) : v; }
  /** `look` (or a copy of it) with each built-in LUT as a bare reference (LS.lutLibrary.compact). */
  function compactLook(look) {
    return UI.luts && typeof UI.luts.compactLook === 'function' ? UI.luts.compactLook(look) : mapLuts(look, compactLut);
  }
  /** `look` (or a copy of it) with each built-in LUT carrying a baked 33³ copy (LS.lutLibrary.portable). */
  function portableLook(look) {
    return UI.luts && typeof UI.luts.portableLook === 'function' ? UI.luts.portableLook(look, PACK_LUT_SIZE) : mapLuts(look, portableLut);
  }

  /** A look as it is kept in My Looks: a normalized copy, built-in LUTs as bare references. */
  function storable(look) { return compactLook(LS.look.normalize(S.clone(look)).look); }
  /**
   * A record as it goes into a file: a copy without the My Looks fields (the folder stays),
   * each built-in LUT with a baked copy of its cube (LS.lutLibrary.portable), so a build that
   * doesn't have it still renders it.
   */
  function exportable(rec) {
    var look = S.clone(rec);
    delete look.userLookId; delete look.savedAt; delete look.createdAt;
    return portableLook(look);
  }
  I.storable = storable;
  I.exportable = exportable;

  // Everything that changes a thumbnail: strength, every pass (settings + tools) and Top.
  // Memoized per record: records are replaced, not edited, when their content changes.
  var hashMemo = typeof WeakMap === 'function' ? new WeakMap() : null;
  function lookHash(rec) {
    var k = hashMemo ? hashMemo.get(rec) : null;
    if (!k) {
      k = LS.util.hashString(LS.util.stableStringify({ p: rec.passes, t: rec.top, s: rec.strength, c: rec.tools })).toString(36);
      if (hashMemo) hashMemo.set(rec, k);
    }
    return k;
  }

  // --- Folders -----------------------------------------------------------------
  function byName(a, b) {
    var c = String(a).localeCompare(String(b), undefined, { sensitivity: 'base', numeric: true });
    return c || (a < b ? -1 : (a > b ? 1 : 0));
  }
  /** The distinct folder names of `list` (records), A-Z. */
  function foldersOf(list) {
    var seen = Object.create(null), out = [];
    (list || []).forEach(function (r) { var f = folderOf(r); if (f && !seen[f]) { seen[f] = true; out.push(f); } });
    return out.sort(byName);
  }
  /** Records by folder for the sections view: [{ folder, looks }] with folders A-Z, then Unfiled (folder ''). */
  function groupsOf(list) {
    var by = Object.create(null), unfiled = [];
    (list || []).forEach(function (r) {
      var f = folderOf(r);
      if (f) (by[f] = by[f] || []).push(r); else unfiled.push(r);
    });
    var out = Object.keys(by).sort(byName).map(function (f) { return { folder: f, looks: by[f] }; });
    if (unfiled.length) out.push({ folder: '', looks: unfiled });
    return out;
  }
  /** The spelling of an existing folder that matches `name` case-insensitively, else `name` itself. */
  function canonicalFolder(name, folders) {
    var n = cleanName(name);
    if (!n) return '';
    var list = folders || foldersOf(userLooks);
    for (var i = 0; i < list.length; i++) if (lower(list[i]) === lower(n)) return list[i];
    return n;
  }
  I.foldersOf = foldersOf;
  I.groupsOf = groupsOf;
  I.folderOf = folderOf;

  // --- Search ------------------------------------------------------------------
  /** The names the app gives passes by itself ('Base', 'Pass 3'): they say nothing about a look (every look has a 'Base'). */
  var DEFAULT_PASS_NAME = /^(?:Base|Pass(?: \d+)?)$/;
  /** What a search looks through: name, folder, notes, the passes' own names, the name of every tool (each pass and Top), LUT titles. */
  function haystack(rec) {
    var parts = [rec.name, folderOf(rec), rec.notes || ''];
    LS.look.passesOf(rec).forEach(function (p) {
      var n = p && p.name ? String(p.name) : '';
      if (n && !DEFAULT_PASS_NAME.test(n)) parts.push(n);
    });
    LS.look.allTools(rec).forEach(function (t) {
      parts.push(S.toolName(t));
      var p = t.params || {};
      if (t.type === 'lut') {
        if (p.name) parts.push(String(p.name));
        if (p.lut && typeof p.lut.title === 'string') parts.push(p.lut.title);
      }
    });
    return parts.join('\n').toLowerCase();
  }
  /** True when every word of `q` occurs in the look's name, folder, notes, pass or tool names (case-insensitive). */
  function matches(rec, q) {
    var words = lower(q).split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    var hay = haystack(rec);
    return words.every(function (w) { return hay.indexOf(w) >= 0; });
  }
  I.matches = matches;

  // --- Names -------------------------------------------------------------------
  /** Lower-case names of every saved look except `exceptId`, as a set. */
  function namesTaken(exceptId) {
    var t = Object.create(null);
    userLooks.forEach(function (r) { if (r.userLookId !== exceptId) t[lower(r.name)] = true; });
    return t;
  }
  /**
   * Why `name` can't be the name of look `exceptId` ('' when it can): names are unique,
   * case-insensitively. The message names the other look as it is spelled.
   */
  function nameError(name, exceptId) {
    var n = cleanName(name);
    if (!n) return 'Give the look a name.';
    for (var i = 0; i < userLooks.length; i++) {
      var r = userLooks[i];
      if (r.userLookId !== exceptId && lower(r.name) === lower(n)) return 'A saved look is already called “' + r.name + '”.';
    }
    return '';
  }
  // A look name is cut at NAME_MAX characters whenever a look is read (LS.look.normalize, and the
  // name dialogs' maxlength), so a name made here keeps its suffix inside that limit: cut by a
  // reload, "Name copy" or "Name (2)" of a long name would turn back into "Name".
  var NAME_MAX = 120;
  /** `base` + `suffix` in at most NAME_MAX characters: `base` is shortened, never inside a surrogate pair. */
  function withSuffix(base, suffix) {
    var room = NAME_MAX - suffix.length;
    if (base.length > room) base = base.slice(0, /[\ud800-\udbff]/.test(base.charAt(room - 1)) ? room - 1 : room).replace(/\s+$/, '');
    return base + suffix;
  }
  /** `name`, or "Name (2)", "Name (3)"… — the first one `used` (a set of lower-case names) doesn't hold. */
  function numberedName(name, used) {
    if (!used[lower(name)]) return name;
    var base = name.replace(/ \(\d+\)$/, ''), n = 2;
    while (used[lower(withSuffix(base, ' (' + n + ')'))]) n++;
    return withSuffix(base, ' (' + n + ')');
  }
  /** "Name copy", then "Name copy 2", "Name copy 3"… (a copy of a copy counts on). */
  function copyName(name, used) {
    var m = /^(.*) copy(?: \d+)?$/.exec(name);
    var stem = m && m[1] ? m[1] : name;
    var first = withSuffix(stem, ' copy');
    if (!used[lower(first)]) return first;
    var n = 2;
    while (used[lower(withSuffix(stem, ' copy ' + n))]) n++;
    return withSuffix(stem, ' copy ' + n);
  }
  I.nameError = nameError;
  I.numberedName = numberedName;
  I.copyName = copyName;

  // --- Loading and saving the list ---------------------------------------------
  /**
   * Stores the list as it is now, with the entries kept unread. Resolves true when it was
   * stored, false when it is kept for this session only (the browser refuses storage here: from
   * then on nothing is written, so no later write can replace what is stored). Rejects after
   * putting the list back to what is stored, unless a later change is already on its way (its
   * own write settles that).
   */
  function persist() {
    if (loadState !== 'ok') return Promise.reject(notReady());
    if (sessionOnly) return Promise.resolve(false);
    var list = userLooks;
    return UI.host.storage.set(STORE_KEY, list.concat(unreadable)).then(function (stored) {
      if (stored === false) { sessionOnly = true; return false; }
      storedList = list;
      return true;
    }, function (err) {
      if (userLooks === list) userLooks = storedList;
      throw err;
    });
  }
  function whenReady() {
    return loaded.then(function () { if (loadState !== 'ok') throw notReady(); });
  }

  /**
   * Copies an unreadable stored value (its text) to BACKUP_KEY, or to BACKUP_KEY + '.<ms>' when
   * that one already holds something, so no backup is ever overwritten. A key that already holds
   * this very text (an earlier visit kept it and nothing was saved since) is used as it is, so
   * reopening the Studio doesn't copy the same data again and again until storage is full.
   * Resolves the key used (null: this text was copied earlier this session); rejects when the
   * copy didn't reach storage.
   */
  function keepBackup(res) {
    var text = typeof res.raw === 'string' ? res.raw : JSON.stringify(res.value);
    if (backedUp && backedUp.raw === text) return Promise.resolve(null);
    var st = UI.host.storage, stamp = now();
    function free(key, n) {
      return st.read(key).then(function (r) {
        if (r.state === 'ok' && r.value === text) return { key: key, kept: true };
        if (r.state === 'absent' || (r.state === 'ok' && r.value === null)) return { key: key, kept: false };
        if (n > 50) throw new Error('No free backup key.');
        return free(BACKUP_KEY + '.' + (stamp + n), n + 1);
      });
    }
    return free(BACKUP_KEY, 0).then(function (slot) {
      if (slot.kept) { backedUp = { raw: text, key: slot.key }; return slot.key; }
      return st.set(slot.key, text).then(function (stored) {
        if (stored === false) throw new Error('The backup of the unreadable looks could not be stored.');
        backedUp = { raw: text, key: slot.key };
        return slot.key;
      });
    });
  }

  /** Takes in the entries of a stored list: looks this build reads fully become records, the rest is kept. */
  function readEntries(list) {
    var stored = [], keep = [], seen = Object.create(null), newer = 0;
    list.forEach(function (raw) {
      var why = keptWhy(raw), rec = null;
      if (!why) {
        try { rec = fromStored(raw); } catch (e) {
          if (window.console) console.warn('[ChimeraFX] a saved look could not be read; it is kept as it is:', e && e.message);
        }
      }
      if (!rec) {
        keep.push(raw);
        if (why && why !== 'not a look') newer++;
        return;
      }
      if (seen[rec.userLookId]) rec.userLookId = newId();
      seen[rec.userLookId] = true;
      stored.push(rec);
    });
    userLooks = storedList = stored;
    unreadable = keep;
    if (newer && !newerNoted) { newerNoted = true; notes.push({ kind: 'newer', count: newer }); }
  }

  /** Takes in what a read found (seq: the read's number; a newer read wins). May return a promise. */
  function took(res, seq) {
    var state = res && res.state;
    if (state === 'blocked') {
      // The browser refuses storage on this page (Photopea's frame with blocked third-party
      // data, all cookies blocked): looks work for this session and nothing is ever written.
      sessionOnly = true;
      userLooks = storedList = [];
      unreadable = [];
      loadState = 'ok';
      return null;
    }
    var value = state === 'ok' ? res.value : null;
    if (state === 'unreadable' || (value !== null && value !== undefined && !Array.isArray(value))) {
      // Not a list of looks (cut short by a crash, written by something else): it is copied to a
      // backup key before anything can be written over it. If the copy fails, saving stays off.
      return keepBackup(res).then(function (key) {
        if (seq !== readSeq) return;
        userLooks = storedList = [];
        unreadable = [];
        loadState = 'ok';
        if (key) notes.push({ kind: 'backup', key: key });
      });
    }
    readEntries(Array.isArray(value) ? value : []);
    loadState = 'ok';
    return null;
  }

  /**
   * Reads the list (again). Resolves when the read settled; loadState says how it went.
   * quiet: another window changed the list while it is shown, so no "Loading" state in between.
   * In session-only mode nothing is read again: the list in memory is all there is.
   */
  function readList(quiet) {
    if (sessionOnly) { loaded = Promise.resolve(); return loaded; }
    var seq = ++readSeq;
    if (!quiet) { loadState = 'pending'; render(); }
    loaded = UI.host.storage.read(STORE_KEY).then(function (res) {
      return seq === readSeq ? took(res, seq) : null;
    }).then(null, function (err) {
      if (seq !== readSeq) return;
      // What is stored is unknown now: show nothing, write nothing.
      userLooks = storedList = [];
      unreadable = [];
      loadState = 'failed';
      if (window.console) console.warn('[ChimeraFX] My Looks could not be loaded:', err && err.message);
    });
    return loaded;
  }

  I.state = function () { return loadState; };
  /** True when the browser refuses storage here: the looks last until the page closes. */
  I.sessionOnly = function () { return sessionOnly; };
  /** The records themselves, in display order (tests; anything else should use list / getLook). */
  I.records = function () { return userLooks; };
  I.find = find;
  /** The notes the last reads left for the user (and forgets them): [{ kind: 'backup', key } | { kind: 'newer', count }]. */
  I.takeNotes = function () { var n = notes; notes = []; return n; };

  /** The list with record `old` replaced by `rec`, as a new array. */
  function replaced(old, rec) { return userLooks.map(function (r) { return r === old ? rec : r; }); }
  /** A copy of record `rec` with `patch` applied: records are replaced, never edited. */
  function patched(rec, patch) {
    var out = {}, k, own = Object.prototype.hasOwnProperty;
    for (k in rec) if (own.call(rec, k)) out[k] = rec[k];
    for (k in patch) if (own.call(patch, k)) out[k] = patch[k];
    return out;
  }

  /**
   * Saves `look` as a new record at the top, or over opts.replaceId (keeping its place, folder,
   * id and creation time). opts.folder: the folder of a new record. Resolves with the record.
   */
  I.save = function (look, name, opts) {
    opts = opts || {};
    if (loadState !== 'ok') return Promise.reject(notReady());
    var old = opts.replaceId ? find(opts.replaceId) : null;
    var rec = storable(look), t = now();
    rec.name = cleanName(name) || 'Untitled Look';
    rec.category = old ? folderOf(old) : canonicalFolder(migrateFolder(opts.folder));
    rec.userLookId = old ? old.userLookId : newId();
    rec.savedAt = t;
    rec.createdAt = old ? (old.createdAt || old.savedAt || t) : t;
    userLooks = old ? replaced(old, rec) : [rec].concat(userLooks);
    return persist().then(function () { return rec; });
  };

  /** Renames a saved look; rejects a name another saved look has (case-insensitively). Resolves the new record. */
  I.rename = function (id, name) {
    var rec = find(id);
    if (!rec) return Promise.reject(gone());
    if (loadState !== 'ok') return Promise.reject(notReady());
    var why = nameError(name, id);
    if (why) return Promise.reject(new Error(why));
    var next = patched(rec, { name: cleanName(name) });
    userLooks = replaced(rec, next);
    return persist().then(function () { return next; });
  };

  /** Replaces a saved look with `look` (every pass, Top, strength); keeps its name, folder, id and place. */
  I.update = function (id, look) {
    var old = find(id);
    if (!old) return Promise.reject(gone());
    if (loadState !== 'ok') return Promise.reject(notReady());
    var rec = storable(look);
    rec.name = old.name;
    rec.category = folderOf(old);
    rec.notes = rec.notes || old.notes || '';
    rec.userLookId = old.userLookId;
    rec.savedAt = now();
    rec.createdAt = old.createdAt || old.savedAt || rec.savedAt;
    userLooks = replaced(old, rec);
    return persist().then(function () { return rec; });
  };

  /** Copies a saved look as "<name> copy" (a unique name) at the top, in the same folder. */
  I.duplicate = function (id) {
    var old = find(id);
    if (!old) return Promise.reject(gone());
    if (loadState !== 'ok') return Promise.reject(notReady());
    var rec = S.clone(old);
    rec.name = copyName(old.name, namesTaken(null));
    rec.userLookId = newId();
    rec.savedAt = rec.createdAt = now();
    userLooks = [rec].concat(userLooks);
    return persist().then(function () { return rec; });
  };

  /** Moves a saved look into `folder` ('' = out of any folder). An existing folder's spelling wins. Resolves the new record. */
  I.move = function (id, folder) {
    var rec = find(id);
    if (!rec) return Promise.reject(gone());
    if (loadState !== 'ok') return Promise.reject(notReady());
    var next = patched(rec, { category: canonicalFolder(migrateFolder(folder)) });
    userLooks = replaced(rec, next);
    return persist().then(function () { return next; });
  };

  /** Deletes a saved look. */
  I.remove = function (id) {
    var rec = find(id);
    if (!rec) return Promise.reject(gone());
    if (loadState !== 'ok') return Promise.reject(notReady());
    userLooks = userLooks.filter(function (r) { return r !== rec; });
    return persist().then(function () { return true; });
  };

  // --- Files -------------------------------------------------------------------
  /** A look pack of `list` (default: every saved look). */
  function packOf(list) {
    return { format: PACK_FORMAT, version: PACK_VERSION, exportedAt: new Date().toISOString(), looks: (list || userLooks).map(exportable) };
  }
  I.packOf = packOf;
  I.packText = function (list) { return JSON.stringify(packOf(list), null, 2); };

  function isLookData(x) {
    return !!x && typeof x === 'object' && !Array.isArray(x) && (Array.isArray(x.passes) || Array.isArray(x.tools)) && LS.look.isKnownFormat(x.format);
  }
  /** The look format version of `x` (a look in a format this build knows) when it is newer than this build's, else 0. */
  function newerFormat(x) {
    if (!x || typeof x !== 'object' || Array.isArray(x) || !LS.look.isKnownFormat(x.format)) return 0;
    var v = Number(x.version);
    return isFinite(v) && v > LS.look.VERSION ? v : 0;
  }
  /** True for parsed JSON that holds several looks: a look pack or a plain list (what the storage key holds). */
  function isPack(data) {
    return Array.isArray(data) || (!!data && typeof data === 'object' && data.format === PACK_FORMAT);
  }
  function fileLabel(name) { return name ? '“' + name + '”' : 'The file'; }
  I.newerFormat = newerFormat;

  /**
   * The looks in a file's text: a look pack, one look (version 1 or 2, in any format this
   * build reads) or a plain list of looks. Returns { looks: normalized looks (folders kept),
   * skipped: [{ name, reason: 'not a look' | 'unreadable' | 'newer' }], warnings: [text],
   * newer: how many of the looks were made with a newer ChimeraFX (read as far as this build
   * can), newerFormat: the newest such format }. Throws an Error with a message for the user
   * when the text holds none of these.
   */
  function readImport(text, fileName) {
    var data;
    try { data = JSON.parse(String(text)); } catch (e) { throw new Error(fileLabel(fileName) + ' is not a look or a look pack.'); }
    var list, warnings = [];
    if (data && typeof data === 'object' && !Array.isArray(data) && data.format === PACK_FORMAT) {
      var pv = Number(data.version), newerPack = isFinite(pv) && pv > PACK_VERSION;
      if (!Array.isArray(data.looks)) {
        throw new Error(fileLabel(fileName) + (newerPack ? ' was made with a newer ChimeraFX (look pack format ' + pv + '): this version can’t read it.' : ' is a look pack without looks.'));
      }
      if (newerPack) warnings.push('the look pack was made with a newer ChimeraFX (format ' + pv + '): some looks or settings may be missing');
      list = data.looks;
    } else if (Array.isArray(data)) list = data;
    else if (isLookData(data)) list = [data];
    else if (newerFormat(data)) throw new Error(fileLabel(fileName) + ' was made with a newer ChimeraFX (format ' + newerFormat(data) + '): this version can’t read it.');
    else throw new Error(fileLabel(fileName) + ' is not a ChimeraFX look or look pack.');
    var out = { looks: [], skipped: [], warnings: warnings, newer: 0, newerFormat: 0 };
    list.forEach(function (raw, i) {
      var label = raw && typeof raw.name === 'string' && cleanName(raw.name) ? cleanName(raw.name) : 'Look ' + (i + 1);
      var nv = newerFormat(raw);
      if (!isLookData(raw)) { out.skipped.push({ name: label, reason: nv ? 'newer' : 'not a look' }); return; }
      try {
        var res = LS.look.normalize(raw);
        res.warnings.forEach(function (w) { if (out.warnings.indexOf(w) < 0) out.warnings.push(w); });
        out.looks.push(res.look);
        if (nv) { out.newer++; out.newerFormat = Math.max(out.newerFormat, nv); }
      } catch (e) {
        out.skipped.push({ name: label, reason: 'unreadable' });
      }
    });
    return out;
  }
  I.readImport = readImport;

  /**
   * Adds the looks of a file's text to My Looks (without loading any): each gets a new id, a
   * name no other saved look has ("Name (2)"…), its folder ('My Looks' = Unfiled) and built-in
   * LUTs as bare references. Imported looks go to the top, in the file's order. Resolves
   * { added: records, skipped, warnings, renamed, newer, newerFormat }; rejects with an Error
   * for the user (and a failed write leaves My Looks as it was).
   */
  I.importText = function (text, fileName) {
    return whenReady().then(function () {
      var res = readImport(text, fileName);
      var used = namesTaken(null), folders = foldersOf(userLooks), t = now(), added = [], renamed = 0;
      res.looks.forEach(function (normalized) {
        var look = compactLook(normalized);
        var name = cleanName(look.name) || 'Untitled Look';
        look.name = numberedName(name, used);
        if (look.name !== name) renamed++;
        used[lower(look.name)] = true;
        look.category = canonicalFolder(migrateFolder(look.category), folders);
        if (look.category && folders.indexOf(look.category) < 0) folders.push(look.category);
        look.userLookId = newId();
        look.savedAt = t;
        look.createdAt = t;
        added.push(look);
      });
      var result = { added: added, skipped: res.skipped, warnings: res.warnings, renamed: renamed, newer: res.newer, newerFormat: res.newerFormat };
      if (!added.length) return result;
      userLooks = added.concat(userLooks);
      return persist().then(function () { return result; });
    });
  };

  // --- What other modules use ----------------------------------------------------
  /**
   * The saved look `id` BY VALUE: a normalized version 2 look (a fresh copy, without
   * userLookId / savedAt / createdAt), or null. Changing it never changes the saved look.
   */
  P.getLook = function (id) {
    var rec = find(id);
    return rec ? LS.look.normalize(S.clone(rec)).look : null;
  };

  /** The saved looks in display order (newest first): [{ id, name, category, savedAt, text }]. */
  P.list = function () {
    return userLooks.map(function (r) {
      return { id: r.userLookId, name: r.name, category: folderOf(r), savedAt: r.savedAt, text: LS.look.describe(r).text };
    });
  };

  /** True for parsed JSON that holds several looks (a look pack or a plain list of looks): importText adds them to My Looks. */
  P.isPack = isPack;

  /** Reads the list again (the "Try again" button). */
  P.reload = function () { return readList().then(function () { render(); flushNotes(); }); };

  /** The drag payload of a saved look's card, as S.drag holds it. */
  function dragPayload(rec) { return { kind: 'look', lookId: rec.userLookId, name: rec.name, stages: [] }; }
  /** dragstart of a card: the dataTransfer types and S.drag. Returns the payload. */
  function startDrag(rec, ev) {
    var dt = ev && ev.dataTransfer;
    if (dt) {
      try {
        dt.effectAllowed = 'copy';
        dt.setData('text/plain', 'chimerafx-look:' + rec.userLookId);
        dt.setData(DRAG_MIME, rec.userLookId);
      } catch (err) { /* some engines restrict custom types */ }
    }
    var payload = dragPayload(rec);
    S.setDrag(payload);
    return payload;
  }
  function endDrag() { if (S.drag && S.drag.kind === 'look') S.setDrag(null); }
  /**
   * dragover / drop (capture, on the document): a card dropped on a text field (the search
   * above the cards, say) would type its 'text/plain' payload into it, so text fields refuse it.
   */
  function refuseLookDrop(ev) {
    if (!S.drag || S.drag.kind !== 'look' || !D.isTyping(ev.target)) return;
    ev.preventDefault();
    if (ev.type === 'dragover' && ev.dataTransfer) { try { ev.dataTransfer.dropEffect = 'none'; } catch (err) { /* ignore */ } }
  }
  I.dragPayload = dragPayload;
  I.startDrag = startDrag;
  I.endDrag = endDrag;
  I.refuseLookDrop = refuseLookDrop;

  // ===========================================================================
  // Thumbnails
  // ===========================================================================
  var root, searchEl, folderSel, saveBtn, menuBtn, scrollEl, gridEl, countEl, noticeEl = null, emptySaveBtn = null;
  var query = '';
  var filter = ALL;
  var wantFocus = null;              // card to focus after the next render (a deleted one's neighbour, a new look)
  var items = Object.create(null);   // card key -> { key, hash, el, canvas, thumb, entry, visible }
  var queue = [];
  var cache = Object.create(null);   // imageId|look hash -> { width, height, data } | { error }
  var cacheKeys = [];
  var CACHE_MAX = 400;
  var observer = null;
  var pumpId = null, waitTimer = null;

  function cacheGet(k) { return cache[k]; }
  function cacheSet(k, v) {
    if (!(k in cache)) cacheKeys.push(k);
    cache[k] = v;
    while (cacheKeys.length > CACHE_MAX) delete cache[cacheKeys.shift()];
  }

  function paint(it, res) {
    var R = UI.renderer;
    if (!res || res.error || !res.data) {
      it.thumb.classList.remove('is-pending');
      it.thumb.classList.add('is-error');
      it.thumb.setAttribute('title', 'Preview failed' + (res && res.error && res.error.message ? ': ' + res.error.message : ''));
      return;
    }
    var c = it.canvas;
    if (c.width !== res.width || c.height !== res.height) { c.width = res.width; c.height = res.height; }
    var id = R.makeImageData(res.width, res.height);
    id.data.set(res.data);
    c.getContext('2d').putImageData(id, 0, 0);
    it.thumb.classList.remove('is-pending');
    it.thumb.classList.remove('is-error');
  }

  function paintOriginal(it) {
    var o = UI.renderer.thumbOriginal();
    if (!o) return;
    paint(it, o);
    it.thumb.classList.add('is-pending');
  }

  function renderThumb(it) {
    var R = UI.renderer;
    var k = R.imageId + '|' + it.hash;
    var res = cacheGet(k);
    if (!res) {
      try {
        res = R.renderThumb(it.entry.look);
      } catch (err) {
        if (window.console) console.warn('[ChimeraFX] thumbnail for "' + it.entry.name + '" failed:', err);
        res = { error: err };
      }
      if (res) cacheSet(k, res);
    }
    paint(it, res);
  }

  function want(key) {
    if (queue.indexOf(key) < 0) queue.push(key);
    schedule();
  }

  function schedule() {
    if (pumpId !== null || waitTimer !== null || !queue.length) return;
    pumpId = D.idle(pump, 300);
  }

  function pump(deadline) {
    pumpId = null;
    var R = UI.renderer;
    if (!R || !R.thumb) return;
    if (R.isBusy()) {
      waitTimer = setTimeout(function () { waitTimer = null; schedule(); }, 220);
      return;
    }
    var start = D.now();
    while (queue.length) {
      var key = queue.shift();
      var it = items[key];
      if (!it || !document.body.contains(it.el)) continue;
      if (!it.visible && observer) continue;
      renderThumb(it);
      var left = deadline && deadline.timeRemaining ? deadline.timeRemaining() : 0;
      if (D.now() - start > 14 || (deadline && !deadline.didTimeout && left < 4)) break;
    }
    if (queue.length) schedule();
  }

  function onIntersect(list) {
    list.forEach(function (en) {
      var key = en.target.getAttribute('data-key');
      var it = items[key];
      if (!it) return;
      it.visible = en.isIntersecting;
      if (en.isIntersecting && it.thumb.classList.contains('is-pending')) want(key);
    });
  }

  // ===========================================================================
  // Actions (the UI around the data layer)
  // ===========================================================================
  function isCurrent(id) { return !!(S.look && S.look.userLookId && S.look.userLookId === id); }

  /** "Couldn’t save “X”: browser storage is full. …" — what didn't happen and why. */
  function failText(verb, name, err) {
    var what = 'Couldn’t ' + verb + (name ? ' “' + name + '”' : '');
    if (err && err.quota) return what + ': browser storage is full. Looks with a loaded .cube LUT are large — keep them as files with Export look….';
    return what + ': ' + errText(err);
  }
  I.failText = failText;
  /** The rejection handler of a My Looks change: the list is back to what is stored (persist); show it and say why. */
  function failed(verb, name) {
    return function (err) {
      render();
      D.toast(failText(verb, name, err), { kind: 'error' });
    };
  }
  /** A change's toast: in session-only mode it says the look is kept for this session only. */
  function kept(text) {
    if (sessionOnly) D.toast(text + ' for this session', { kind: 'warn' });
    else D.toast(text, { kind: 'ok' });
  }

  /** Loads a saved look into the editor (one undo step). */
  function loadLook(id) {
    var rec = find(id);
    if (!rec) return false;
    var look = S.clone(rec);
    delete look.savedAt; delete look.createdAt;
    var warnings = S.setLook(look, { label: 'Load “' + rec.name + '”' }); // keeps userLookId
    if (warnings && warnings.length) D.toast(warnings.join(' · '), { kind: 'warn' });
    markCurrent();
    return true;
  }
  /** Loads saved look `id` into the editor, as a click on its card does (one undo step). Returns false when it is gone. */
  P.load = loadLook;

  function markCurrent() {
    Object.keys(items).forEach(function (k) {
      var it = items[k];
      var on = isCurrent(it.entry.id);
      it.el.classList.toggle('is-current', on);
      it.el.setAttribute('aria-current', on ? 'true' : 'false');
    });
  }

  /**
   * Stacks a saved look on top of the current look's passes, by value: UI.passes.stackLook (all
   * or nothing, one undo step, the same toast as the pass panel's "+" menu and drops).
   */
  function stack(id) {
    if (UI.passes && typeof UI.passes.stackLook === 'function') UI.passes.stackLook(id);
  }

  /** A name dialog that keeps itself open while `validate(name)` returns a message. Resolves the name or null. */
  function askName(o) {
    var input = h('input', { class: 'field', type: 'text', value: o.value || '', placeholder: o.placeholder || '', spellcheck: 'false', maxlength: '120' });
    var err = h('p', { class: 'presets-name-error', role: 'alert', hidden: true });
    function check() {
      var v = cleanName(input.value);
      var msg = !v ? '' : (o.validate ? o.validate(v) : '');
      if (!v || msg) {
        err.textContent = msg;
        err.hidden = !msg;
        input.focus();
        if (msg) input.select();
        return undefined;
      }
      return v;
    }
    var m = D.modal({
      title: o.title,
      body: [h('label', { class: 'modal-field' }, h('span', { class: 'modal-label' }, o.label || 'Name'), input), err],
      buttons: [{ label: 'Cancel', value: null }, { label: o.okLabel || 'OK', primary: true, value: check }]
    });
    input.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      var v = check();
      if (v !== undefined) m.close(v);
    });
    input.addEventListener('input', function () { err.hidden = true; });
    // Right away (the dialog focuses its field after a short delay): F2 then typing goes into the field.
    input.focus();
    input.select();
    return m.promise;
  }

  function renameUser(id) {
    var rec = find(id);
    if (!rec) return;
    askName({ title: 'Rename look', label: 'Name', value: rec.name, okLabel: 'Rename', validate: function (v) { return nameError(v, id); } }).then(function (name) {
      if (!name || name === rec.name) return;
      I.rename(id, name).then(function (r) {
        if (isCurrent(id)) S.renameLook(r.name);
        render();
      }, failed('rename', rec.name));
    });
  }

  /**
   * Replaces saved look `id` with the current look, after a confirm. Like Save, never with an
   * empty look: refused (Save's toast) before the question and again after it, since the look
   * can change while the question is open. The card menu item is off then too (openMenu).
   */
  function updateUser(id) {
    var rec = find(id);
    if (!rec || refuseEmpty()) return;
    D.confirm({ title: 'Update “' + rec.name + '”?', text: 'Replace this saved look with the current look: every pass, the Top group and the strength.', okLabel: 'Update' }).then(function (ok) {
      if (!ok || refuseEmpty()) return;
      I.update(id, S.look).then(function (r) {
        // Like Save: the current look is that saved look now (its name, its card).
        if (S.look.name !== r.name) S.renameLook(r.name);
        S.look.userLookId = r.userLookId;
        render();
        reveal(r.userLookId, true);
        kept('Updated “' + r.name + '”');
      }, failed('update', rec.name));
    });
  }

  function duplicateUser(id) {
    var rec = find(id);
    if (!rec) return;
    I.duplicate(id).then(function (r) {
      render();
      reveal(r.userLookId, true);
      kept('Duplicated as “' + r.name + '”');
    }, failed('duplicate', rec.name));
  }

  function moveTo(id, folder) {
    var rec = find(id);
    if (!rec) return;
    I.move(id, folder).then(function (r) {
      render();
      reveal(r.userLookId, true);
      D.toast(r.category ? 'Moved “' + r.name + '” to “' + r.category + '”' : 'Removed “' + r.name + '” from its folder', { kind: 'ok' });
    }, failed('move', rec.name));
  }

  function newFolder(id) {
    askName({
      title: 'Move to a new folder', label: 'Folder name', okLabel: 'Move',
      validate: function (v) { return lower(v) === lower(LEGACY_FOLDER) ? '“' + LEGACY_FOLDER + '” is the name of the whole panel. Pick another name.' : ''; }
    }).then(function (name) { if (name) moveTo(id, name); });
  }

  /** The "Move to folder…" choices: every folder (one of many: radio items, the look's own checked), New folder…, Remove from folder. */
  function folderMenuItems(id) {
    var rec = find(id);
    if (!rec) return null;
    var cur = folderOf(rec);
    var items = [{ header: 'Move “' + rec.name + '” to' }];
    foldersOf(userLooks).forEach(function (f) {
      items.push({ label: f, radio: true, checked: f === cur, onSelect: function () { if (f !== cur) moveTo(id, f); } });
    });
    if (items.length > 1) items.push({ separator: true });
    items.push({ label: 'New folder…', icon: 'plus', onSelect: function () { newFolder(id); } });
    items.push({ label: 'Remove from folder', icon: 'close', disabled: !cur, onSelect: function () { moveTo(id, ''); } });
    return items;
  }
  I.folderMenuItems = folderMenuItems;
  function folderMenu(id, anchor) {
    var items = folderMenuItems(id);
    if (items) D.menu(anchor, items);
  }

  function exportUser(id) {
    var rec = find(id);
    if (!rec) return;
    var text;
    try { text = LS.look.stringify(exportable(rec)); } catch (err) { D.toast('Export failed: ' + errText(err), { kind: 'error' }); return; }
    UI.host.saveFile({ name: D.slug(rec.name, 'look') + LS.look.FILE_EXT, text: text, mime: 'application/json' })
      .then(function (ok) { if (ok) D.toast('Exported “' + rec.name + '”', { kind: 'ok' }); },
        function (err) { D.toast('Export failed: ' + errText(err), { kind: 'error' }); });
  }

  function deleteUser(id) {
    var rec = find(id);
    if (!rec) return;
    var next = neighbourId(id);
    D.confirm({ title: 'Delete “' + rec.name + '”?', text: 'This removes the look from My Looks. It can’t be undone.', okLabel: 'Delete', danger: true }).then(function (ok) {
      if (!ok) return;
      I.remove(id).then(function () {
        if (S.look && S.look.userLookId === id) delete S.look.userLookId;
        wantFocus = next;
        render();
      }, failed('delete', rec.name));
    });
  }

  function openMenu(id, anchor) {
    var rec = find(id);
    if (!rec) return;
    D.menu(anchor, [
      { label: 'Load', icon: 'check', onSelect: function () { loadLook(id); } },
      typeof S.addLookAsPass === 'function'
        ? { label: 'Stack on current look', icon: 'top', title: 'Add it on top of the current look’s passes, at half its strength', onSelect: function () { stack(id); } }
        : null,
      { separator: true },
      { label: 'Rename…', icon: 'edit', hint: 'F2', onSelect: function () { renameUser(id); } },
      { label: 'Update with current look', icon: 'save', disabled: !hasTools(), title: hasTools() ? null : 'Add a tool first', onSelect: function () { updateUser(id); } },
      { label: 'Duplicate', icon: 'duplicate', onSelect: function () { duplicateUser(id); } },
      { label: 'Move to folder…', icon: 'folder', onSelect: function () { folderMenu(id, anchor); } },
      { label: 'Export look…', icon: 'export', onSelect: function () { exportUser(id); } },
      { separator: true },
      { label: 'Delete…', icon: 'trash', hint: DEL_KEY, danger: true, onSelect: function () { deleteUser(id); } }
    ]);
  }

  /** The folder a new saved look goes to: the one being shown ('' for All looks and Unfiled). */
  function shownFolder() { return filter.indexOf(FOLDER) === 0 ? filter.slice(FOLDER.length) : ''; }
  function inFilter(rec) {
    if (filter === ALL) return true;
    if (filter === UNFILED) return !folderOf(rec);
    return folderOf(rec) === shownFolder();
  }
  /** Shows "All looks" and drops the search when either would hide `ids`. */
  function showAll(ids) {
    var hidden = ids.some(function (id) { var r = find(id); return r && (!inFilter(r) || !matches(r, query)); });
    if (!hidden) return;
    filter = ALL;
    if (query) setQuery('');
  }

  /**
   * Saves the current look into My Looks (asks for a name). Resolves the record, or null. An
   * empty look is not saved, whichever way this is reached (Save look, ⌘S, the Look menu): the
   * same rule that turns the buttons off (saveState).
   */
  P.saveCurrent = function () {
    if (loadState === 'failed') {
      D.toast(notReady().message, { kind: 'error' });
      return Promise.resolve(null);
    }
    if (refuseEmpty()) return Promise.resolve(null);
    return D.prompt({ title: 'Save to My Looks', label: 'Name', value: S.look.name, okLabel: 'Save' }).then(function (name) {
      if (!name) return null;
      return loaded.then(function () { return cleanName(name); });
    }).then(function (name) {
      if (!name) return null;
      if (loadState !== 'ok') { D.toast(notReady().message, { kind: 'error' }); return null; }
      var existing = userLooks.filter(function (u) { return lower(u.name) === lower(name); })[0];
      var ask = existing
        ? D.confirm({ title: 'Replace “' + existing.name + '”?', text: 'A look with this name already exists in My Looks.', okLabel: 'Replace' })
        : Promise.resolve(true);
      return ask.then(function (ok) {
        if (!ok) return null;
        var name0 = existing ? existing.name : name;
        return I.save(S.look, name, { replaceId: existing ? existing.userLookId : null, folder: shownFolder() }).then(function (rec) {
          if (S.look.name !== rec.name) S.renameLook(rec.name);
          S.look.userLookId = rec.userLookId;
          showAll([rec.userLookId]);
          wantFocus = rec.userLookId;
          render();
          reveal(rec.userLookId, true);
          if (sessionOnly) D.toast('Saved “' + rec.name + '” for this session', { kind: 'warn' });
          else D.toast('Saved “' + rec.name + '” to My Looks', { kind: 'ok' });
          return rec;
        }, function (err) { failed('save', name0)(err); return null; });
      });
    });
  };

  /** Imports the looks of a file's text into My Looks (toasts the outcome). Resolves the import result, or null. */
  P.importText = function (text, fileName) {
    return I.importText(text, fileName).then(function (res) {
      var ids = res.added.map(function (r) { return r.userLookId; });
      if (ids.length) { showAll(ids); wantFocus = ids[0]; }
      render();
      ids.forEach(function (id, i) { reveal(id, true, i > 0); });
      var clean = res.added.length && !res.skipped.length && !res.warnings.length && !res.newer;
      var msg = importMessage(res) + (sessionOnly && res.added.length ? ' · kept for this session' : '');
      D.toast(msg, { kind: clean && !sessionOnly ? 'ok' : 'warn' });
      return res;
    }, function (err) {
      render();
      D.toast(err && err.quota ? failText('import', fileName, err) : errText(err), { kind: 'error' });
      return null;
    });
  };

  var REASONS = { 'not a look': ['not a look', 'not looks'], unreadable: ['unreadable', 'unreadable'], newer: ['made with a newer ChimeraFX', 'made with a newer ChimeraFX'] };
  /** "Imported 3 looks · 1 made with a newer ChimeraFX: … · 1 renamed · 2 skipped (not looks)" */
  function importMessage(res) {
    var n = res.added.length, parts = [];
    parts.push(n === 1 ? 'Imported “' + res.added[0].name + '”' : (n ? 'Imported ' + n + ' looks' : 'No looks imported'));
    if (res.newer) {
      parts.push(n === 1 ? 'made with a newer ChimeraFX (format ' + res.newerFormat + '): some settings may be missing'
        : res.newer + ' made with a newer ChimeraFX: some settings may be missing');
    }
    if (res.renamed) parts.push(res.renamed + ' renamed (the name was taken)');
    if (res.skipped.length) {
      var why = {};
      res.skipped.forEach(function (s) { why[s.reason] = (why[s.reason] || 0) + 1; });
      var kinds = Object.keys(why);
      parts.push(res.skipped.length + ' skipped (' + kinds.map(function (r) {
        var words = REASONS[r] || [r, r];
        return (kinds.length > 1 ? why[r] + ' ' : '') + words[why[r] > 1 ? 1 : 0];
      }).join(', ') + ')');
    }
    if (res.warnings.length) parts.push(res.warnings.slice(0, 2).join('; ') + (res.warnings.length > 2 ? '…' : ''));
    return parts.join(' · ');
  }
  I.importMessage = importMessage;

  function importLooks() {
    // Synchronously inside the click, so the browser's file chooser keeps the user gesture.
    UI.host.openFile({ accept: [PACK_EXT, LS.look.FILE_EXT].concat(LS.look.LEGACY_FILE_EXTS, ['.json']) }).then(function (f) {
      if (f) P.importText(f.text || '', f.name);
    }, function (err) { D.toast('Could not open the file: ' + errText(err), { kind: 'error' }); });
  }

  function exportAll() {
    var n = userLooks.length;
    if (!n) return;
    var text;
    try { text = I.packText(); } catch (err) { D.toast('Export failed: ' + errText(err), { kind: 'error' }); return; }
    UI.host.saveFile({ name: PACK_NAME, text: text, mime: 'application/json' }).then(function (ok) {
      if (ok) D.toast('Exported ' + n + (n === 1 ? ' look' : ' looks') + ' as “' + PACK_NAME + '”', { kind: 'ok' });
    }, function (err) { D.toast('Export failed: ' + errText(err), { kind: 'error' }); });
  }

  function openPanelMenu() {
    var ok = loadState === 'ok';
    D.menu(menuBtn, [
      { label: 'Import looks…', icon: 'import', disabled: !ok, title: 'Add the looks of a look pack (' + PACK_EXT + ') or a look file to My Looks', onSelect: importLooks },
      { label: 'Export all looks…', icon: 'export', disabled: !ok || !userLooks.length, title: 'Save every look in My Looks as one look pack (' + PACK_EXT + ')', onSelect: exportAll }
    ], { align: 'right' });
  }

  // ===========================================================================
  // Rendering
  // ===========================================================================
  function entry(rec) {
    var hash = lookHash(rec);
    return { key: 'u:' + rec.userLookId + ':' + hash, hash: hash, id: rec.userLookId, name: rec.name, notes: rec.notes || '', look: rec };
  }

  function cards() { return gridEl ? D.$$('.preset', gridEl) : []; }
  function cardEl(id) {
    var all = cards();
    for (var i = 0; i < all.length; i++) if (all[i].getAttribute('data-id') === id) return all[i];
    return null;
  }
  function neighbourId(id) {
    var all = cards(), el = cardEl(id), i = all.indexOf(el);
    var n = i < 0 ? null : (all[i + 1] || all[i - 1] || null);
    return n ? n.getAttribute('data-id') : null;
  }

  /** Scrolls a card into view (clear of the sticky folder heads); flash: the "just saved" glow. */
  function reveal(id, flash, noScroll) {
    var el = cardEl(id);
    if (!el) return;
    if (!noScroll && scrollEl) {
      var sr = scrollEl.getBoundingClientRect(), r = el.getBoundingClientRect();
      var head = D.$('.preset-section-head', scrollEl), top = sr.top + (head ? head.offsetHeight : 0) + 6;
      if (r.top < top) scrollEl.scrollTop -= Math.ceil(top - r.top);
      else if (r.bottom > sr.bottom - 6) scrollEl.scrollTop += Math.ceil(r.bottom - sr.bottom + 6);
    }
    if (flash) {
      el.classList.remove('is-new');
      void el.offsetWidth; // restart the animation
      el.classList.add('is-new');
      setTimeout(function () { el.classList.remove('is-new'); }, 1600);
    }
  }

  /** Arrow keys between cards: left/right in reading order, up/down to the nearest card of the next row. */
  function moveFocus(el, key) {
    var all = cards(), i = all.indexOf(el), t = null;
    if (i < 0) return;
    if (key === 'ArrowRight') t = all[i + 1];
    else if (key === 'ArrowLeft') t = all[i - 1];
    else if (key === 'Home') t = all[0];
    else if (key === 'End') t = all[all.length - 1];
    else {
      var down = key === 'ArrowDown', r = el.getBoundingClientRect(), cx = r.left + r.width / 2, bestTop = 0, bestDx = 0;
      all.forEach(function (c) {
        var cr = c.getBoundingClientRect();
        if (down ? cr.top <= r.top + 2 : cr.top >= r.top - 2) return;
        var dx = Math.abs(cr.left + cr.width / 2 - cx);
        if (!t || (down ? cr.top < bestTop - 2 : cr.top > bestTop + 2) || (Math.abs(cr.top - bestTop) <= 2 && dx < bestDx)) {
          t = c; bestTop = cr.top; bestDx = dx;
        }
      });
      if (!t && !down && searchEl) { searchEl.focus(); return; }
    }
    if (t) { t.focus(); reveal(t.getAttribute('data-id')); }
  }

  /** A card's meta line: "3 passes" for a stacked look ('' for one pass; the tools are counted in cardTitle). */
  function cardMeta(rec) {
    var n = LS.look.passesOf(rec).length;
    return n > 1 ? n + ' passes' : '';
  }
  /** A card's tooltip: name · "3 passes · 7 tools", the notes, what a click, a drop and a right-click do. */
  function cardTitle(rec) {
    return rec.name + ' · ' + LS.look.describe(rec).text + (rec.notes ? '\n' + rec.notes : '') +
      '\nClick (or drop on the image) to load · drag onto the passes to stack it · right-click for more';
  }
  /** A click on a card: loads it, except the second click of a double-click (one load, one undo step). */
  function cardClick(id, ev) {
    if (ev && ev.detail > 1) return false;
    return loadLook(id);
  }
  I.cardMeta = cardMeta;
  I.cardTitle = cardTitle;
  I.cardClick = cardClick;

  function itemEl(e) {
    var size = UI.renderer && UI.renderer.thumbSize();
    var canvas = h('canvas', { class: 'thumb-canvas', width: size ? size.width : 16, height: size ? size.height : 9 });
    var thumb = h('div', { class: ['preset-thumb', 'is-pending', !size && 'no-image'] }, canvas);
    var more = h('button', { type: 'button', class: 'preset-more', title: 'More', 'aria-label': 'More actions for ' + e.name, 'aria-haspopup': 'menu', tabindex: '-1' }, D.icon('more', 14));
    var meta = cardMeta(e.look);
    var current = isCurrent(e.id);
    var el = h('div', {
      class: ['preset', 'is-user', current && 'is-current'],
      role: 'button', tabindex: '0', draggable: 'true', 'data-key': e.key, 'data-id': e.id, 'aria-current': current ? 'true' : 'false',
      title: cardTitle(e.look)
    }, thumb, h('div', { class: 'preset-name' }, e.name), meta ? h('div', { class: 'preset-meta' }, meta) : null, more);
    var it = { key: e.key, hash: e.hash, el: el, canvas: canvas, thumb: thumb, entry: e, visible: !observer };
    items[e.key] = it;
    el.addEventListener('click', function (ev) {
      if (more.contains(ev.target)) return;
      cardClick(e.id, ev);
    });
    el.addEventListener('contextmenu', function (ev) { ev.preventDefault(); openMenu(e.id, { x: ev.clientX, y: ev.clientY }); });
    el.addEventListener('keydown', function (ev) {
      // The card's keys also work while its "…" button has focus (a click leaves it there),
      // except Enter / Space, which press that button.
      var onMore = ev.target === more;
      if ((ev.target !== el && !onMore) || ev.altKey || ev.ctrlKey || D.modalOpen()) return;
      var k = ev.key;
      if (k === 'Enter' || k === ' ') { if (onMore) return; ev.preventDefault(); if (!ev.repeat) loadLook(e.id); }
      else if (k === 'ContextMenu' || (ev.shiftKey && k === 'F10')) { ev.preventDefault(); openMenu(e.id, el); }
      else if (k === 'F2') { ev.preventDefault(); renameUser(e.id); }
      else if (k === 'Delete' || k === 'Backspace') {
        // Not the chain's Delete: that one removes the selected tool.
        ev.preventDefault();
        ev.stopPropagation();
        if (!ev.repeat) deleteUser(e.id);
      } else if (k === 'ArrowRight' || k === 'ArrowLeft' || k === 'ArrowDown' || k === 'ArrowUp' || k === 'Home' || k === 'End') {
        ev.preventDefault();
        moveFocus(el, k);
      }
    });
    el.addEventListener('dragstart', function (ev) {
      var rec = find(e.id);
      if (!rec) { ev.preventDefault(); return; }
      startDrag(rec, ev);
      // After the browser has captured the drag image, so the ghost isn't drawn faded.
      setTimeout(function () { if (S.drag && S.drag.kind === 'look') el.classList.add('is-drag-source'); }, 0);
    });
    el.addEventListener('dragend', function () {
      el.classList.remove('is-drag-source');
      endDrag();
    });
    more.addEventListener('click', function (ev) {
      ev.stopPropagation();
      // The menu gives focus back to the card, so Delete or F2 afterwards act on this look.
      el.focus({ preventScroll: true });
      openMenu(e.id, more);
    });
    if (size) {
      var cached = cacheGet(UI.renderer.imageId + '|' + e.hash);
      if (cached) paint(it, cached); else paintOriginal(it);
    }
    return el;
  }

  function gridOf(list) { return h('div', { class: 'preset-grid' }, list.map(function (r) { return itemEl(entry(r)); })); }

  function sectionEl(g) {
    var title = g.folder || 'Unfiled';
    return h('section', { class: ['preset-section', !g.folder && 'is-unfiled'], 'aria-label': title },
      h('div', { class: 'preset-section-head' },
        h('span', { class: 'preset-section-name' }, title),
        h('span', { class: 'preset-section-count' }, String(g.looks.length))),
      gridOf(g.looks));
  }

  function loadingEl() {
    return h('div', { class: 'presets-state', role: 'status' },
      h('span', { class: 'presets-state-icon is-spinning' }, D.icon('spinner', 16)),
      h('p', null, 'Loading your saved looks…'));
  }

  function failedEl() {
    var retry = h('button', { type: 'button', class: 'btn btn-sm presets-retry' }, D.icon('reset', 14), h('span', null, 'Try again'));
    retry.addEventListener('click', function () {
      retry.disabled = true;
      P.reload().then(function () {
        var again = D.$('.presets-retry', gridEl);
        if (again) again.focus(); else if (searchEl) searchEl.focus();
      });
    });
    return h('div', { class: 'presets-state is-failed', role: 'alert' },
      h('span', { class: 'presets-state-icon' }, D.icon('warn', 16)),
      h('p', null, 'Your saved looks couldn’t be loaded. Saving is off so nothing gets overwritten.'),
      retry);
  }

  /** True when the current look has a tool in some pass or in Top (an empty look is not saved). */
  function hasTools() { return !!(S.look && LS.look.allTools(S.look).length); }
  /**
   * Save and Update (and the Look menu's Export look… and Export .cube, UI.app): says why an
   * empty look isn't saved or exported and returns true; false when it has a tool.
   */
  function refuseEmpty() {
    if (hasTools()) return false;
    D.toast('Add a tool first: the current look is empty.', { kind: 'info' });
    return true;
  }
  P.refuseEmpty = refuseEmpty;
  /**
   * The state of Save look (top) and of the first-run card's "Save current look", one rule for
   * both: off while the list is loading or couldn't be loaded, and while the look has no tools
   * (in any pass or in Top). { disabled, title }.
   */
  function saveState() {
    if (loadState === 'failed') return { disabled: true, title: 'Saving is off: your saved looks couldn’t be loaded' };
    if (loadState === 'pending') return { disabled: true, title: 'Your saved looks are still loading…' };
    if (!hasTools()) return { disabled: true, title: 'Add a tool first' };
    return { disabled: false, title: 'Save the current look to My Looks (' + SAVE_KEY + ')' };
  }
  I.saveState = saveState;
  function refreshSave() {
    var st = saveState();
    [saveBtn, emptySaveBtn].forEach(function (b) {
      if (!b) return;
      b.disabled = st.disabled;
      b.title = st.title;
    });
  }

  /** The first-run card: how to save a look, what saved looks do. */
  function emptyEl() {
    emptySaveBtn = h('button', { type: 'button', class: 'btn btn-sm' }, D.icon('save', 14), h('span', null, 'Save current look'));
    var importBtn = h('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, D.icon('import', 14), h('span', null, 'Import looks…'));
    emptySaveBtn.addEventListener('click', function () { P.saveCurrent(); });
    importBtn.addEventListener('click', importLooks);
    return h('div', { class: 'presets-empty' },
      h('span', { class: 'presets-empty-mark', html: D.markSvg({ dim: true, className: 'presets-empty-svg' }) }),
      h('div', { class: 'presets-empty-title' }, 'No saved looks yet'),
      h('ol', { class: 'presets-steps' },
        h('li', null, 'Add tools from the Tools panel.'),
        h('li', null, 'Tune them in Controls.'),
        h('li', null, 'Click Save look or press ' + SAVE_KEY + '.')),
      h('p', { class: 'presets-tip' }, 'Saved looks preview on your image. Click one to load it, or drag it onto the passes to stack it.'),
      h('div', { class: 'presets-empty-actions' }, emptySaveBtn, importBtn));
  }

  function noHitsEl(q) {
    var clear = h('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, 'Clear search');
    clear.addEventListener('click', function () { setQuery(''); render(); if (searchEl) searchEl.focus(); });
    var where = filter === ALL ? '' : (filter === UNFILED ? ' in Unfiled' : ' in “' + shownFolder() + '”');
    return h('div', { class: 'panel-empty presets-nohits' }, h('p', null, 'No saved looks' + where + ' match “' + q + '”.'), clear);
  }

  /** The folder select: shown once a folder exists ("All looks (N)", folders A-Z, "Unfiled (n)"). */
  function fillFolders() {
    var folders = foldersOf(userLooks);
    if (filter !== ALL && !userLooks.some(inFilter)) filter = ALL; // the folder being shown is gone
    root.classList.toggle('has-folders', folders.length > 0);
    folderSel.hidden = !folders.length;
    D.empty(folderSel);
    if (!folders.length) return;
    var counts = Object.create(null), unfiled = 0;
    userLooks.forEach(function (r) { var f = folderOf(r); if (f) counts[f] = (counts[f] || 0) + 1; else unfiled++; });
    folderSel.appendChild(h('option', { value: ALL }, 'All looks (' + userLooks.length + ')'));
    folders.forEach(function (f) { folderSel.appendChild(h('option', { value: FOLDER + f }, f + ' (' + counts[f] + ')')); });
    if (unfiled) folderSel.appendChild(h('option', { value: UNFILED }, 'Unfiled (' + unfiled + ')'));
    folderSel.value = filter;
  }

  function countText(shown, total) {
    if (loadState !== 'ok' || !total) return '';
    var noun = total === 1 ? ' saved look' : ' saved looks';
    return shown === total ? total + noun : shown + ' of ' + total + noun;
  }

  function render() {
    if (!root) return;
    var act = document.activeElement;
    var inList = !!(act && act !== document.body && act.classList && gridEl.contains(act));
    var focusId = inList && act.classList.contains('preset') ? act.getAttribute('data-id') : null;
    if (observer) observer.disconnect();
    items = Object.create(null);
    queue = [];
    emptySaveBtn = null;
    D.empty(gridEl);
    fillFolders();
    var total = userLooks.length, q = query.trim();
    var shown = userLooks.filter(function (r) { return inFilter(r) && matches(r, q); });
    if (loadState === 'pending' && !total) gridEl.appendChild(loadingEl());
    else if (loadState === 'failed') gridEl.appendChild(failedEl());
    else if (!total) gridEl.appendChild(emptyEl());
    else if (!shown.length) gridEl.appendChild(noHitsEl(q));
    else if (filter === ALL && foldersOf(userLooks).length) groupsOf(shown).forEach(function (g) { gridEl.appendChild(sectionEl(g)); });
    else gridEl.appendChild(gridOf(shown));
    root.classList.toggle('is-empty', loadState === 'ok' && !total);
    noticeEl.hidden = !sessionOnly;
    refreshSave();
    countEl.textContent = countText(shown.length, total);
    // Keyboard focus stays on the same look; it moves to the neighbour of a deleted one, or to
    // the look just saved or imported when the button that had it (the first-run card's) is gone.
    var keep = (focusId ? cardEl(focusId) : null) || (inList && wantFocus ? cardEl(wantFocus) : null);
    wantFocus = null;
    if (keep) keep.focus({ preventScroll: true });
    // Thumbnails for whatever is (or becomes) visible.
    Object.keys(items).forEach(function (k) {
      var it = items[k];
      if (observer) observer.observe(it.el);
      else if (it.thumb.classList.contains('is-pending')) want(k);
    });
  }
  P.render = render;

  function setQuery(v) {
    query = v;
    if (searchEl && searchEl.value !== v) searchEl.value = v;
    if (root) root.classList.toggle('has-query', !!v);
  }

  /** Tells the user what reading the list found (each once): a backup of unreadable data, looks from a newer build. */
  function flushNotes() {
    I.takeNotes().forEach(function (n) {
      var text = n.kind === 'backup'
        ? 'Your saved looks couldn’t be read, so My Looks starts empty. The old data was kept as a backup (' + n.key + ').'
        : (n.count === 1
          ? '1 saved look was made with a newer ChimeraFX. It’s kept, but this version can’t show it.'
          : n.count + ' saved looks were made with a newer ChimeraFX. They’re kept, but this version can’t show them.');
      // A toast that can't be shown (no page yet) must not make reading the list fail.
      try { D.toast(text, n.kind === 'backup' ? { kind: 'warn', sticky: true } : { kind: 'info', timeout: 9000 }); } catch (e) {
        if (window.console) console.warn('[ChimeraFX] ' + text);
      }
    });
  }

  /**
   * 'storage' event: another window of this origin (a second tab, Photopea open twice) changed
   * the list, so it is read again, quietly: the folder, the search, the scroll position and the
   * current look's highlight stay. Not in session-only mode (nothing is read again) or Photoshop.
   */
  function onStorage(e) {
    if (!e || (e.key !== STORE_KEY && e.key !== null) || sessionOnly || UI.host.kind === 'photoshop' || loadState === 'pending') return null;
    var top = scrollEl ? scrollEl.scrollTop : 0;
    return readList(true).then(function () {
      render();
      if (scrollEl) scrollEl.scrollTop = top;
      flushNotes();
    });
  }
  I.onStorage = onStorage;

  var SESSION_NOTICE = 'This browser doesn’t let ChimeraFX keep data here, so saved looks last until you close it. Use … › Export all looks… to keep them.';
  I.SESSION_NOTICE = SESSION_NOTICE;

  P.init = function (container) {
    root = container;
    searchEl = h('input', { type: 'search', class: 'field search-field', placeholder: 'Search my looks', 'aria-label': 'Search my looks', spellcheck: 'false', autocomplete: 'off' });
    var clear = h('button', { type: 'button', class: 'search-clear', title: 'Clear search', 'aria-label': 'Clear search' }, D.icon('close', 12));
    menuBtn = h('button', { type: 'button', class: 'icon-btn presets-menu-btn', title: 'Import or export looks', 'aria-label': 'More My Looks actions', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, D.icon('more', 16));
    folderSel = h('select', { class: 'field cat-select presets-folder', 'aria-label': 'Show folder', title: 'Show one folder', hidden: true });
    saveBtn = h('button', { type: 'button', class: 'btn btn-sm presets-save', title: 'Save the current look to My Looks (' + SAVE_KEY + ')' }, D.icon('save', 14), h('span', null, 'Save look'));
    countEl = h('span', { class: 'presets-count' });
    gridEl = h('div', { class: 'presets-list' });
    scrollEl = h('div', { class: 'presets-scroll' }, gridEl);
    // Session-only mode (the browser refuses storage here): a standing notice under the top bar.
    noticeEl = h('div', { class: 'presets-notice', role: 'status', hidden: true },
      h('span', { class: 'presets-notice-icon' }, D.icon('warn', 14)),
      h('p', null, SESSION_NOTICE));
    root.appendChild(h('div', { class: 'presets-top' },
      h('div', { class: 'presets-row' },
        h('label', { class: 'search' }, h('span', { class: 'search-icon' }, D.icon('search', 14)), searchEl, clear),
        menuBtn),
      h('div', { class: 'presets-row' }, folderSel, saveBtn)));
    root.appendChild(noticeEl);
    root.appendChild(scrollEl);
    root.appendChild(h('div', { class: 'presets-foot' }, countEl));

    if (window.IntersectionObserver) observer = new IntersectionObserver(onIntersect, { root: scrollEl, rootMargin: '160px 0px' });

    var update = D.debounce(function () { setQuery(searchEl.value); render(); }, 100);
    searchEl.addEventListener('input', update);
    searchEl.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && searchEl.value) { e.preventDefault(); e.stopPropagation(); clear.click(); }
      else if (e.key === 'ArrowDown' || e.key === 'Enter') {
        update.flush();
        var f = cards()[0];
        if (f) { e.preventDefault(); if (e.key === 'Enter') f.click(); else f.focus(); }
      }
    });
    clear.addEventListener('click', function () { update.cancel(); setQuery(''); render(); searchEl.focus(); });
    folderSel.addEventListener('change', function () { filter = folderSel.value; render(); scrollEl.scrollTop = 0; });
    saveBtn.addEventListener('click', function () { P.saveCurrent(); });
    menuBtn.addEventListener('click', openPanelMenu);

    S.on('image', function () { render(); });
    S.on('look', function (e) {
      if (!e) return;
      if (e.kind === 'replace' || e.kind === 'meta') markCurrent();
      if (e.kind === 'replace' || e.kind === 'structure') refreshSave();
    });
    document.addEventListener('dragover', refuseLookDrop, true);
    document.addEventListener('drop', refuseLookDrop, true);
    window.addEventListener('storage', onStorage);

    render(); // "Loading your saved looks…" until the list arrives
    return readList().then(function () { render(); flushNotes(); });
  };
})(window.ChimeraFXUI, window.ChimeraFX);
