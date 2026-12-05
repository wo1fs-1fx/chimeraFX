/*
 * ChimeraFX Studio — the built-in LUTs in the Studio (UI.luts).
 *
 * The LUT browser: a popover over the LUT field ("Browse…" in UI.widgets.lutField) with
 * category pills, search and a grid of tiles, one per built-in (ChimeraFX.lutLibrary), each
 * previewed ON THE CURRENT IMAGE. Thumbnails are a one-tool look (the lut tool in Subject
 * for camera log conversions, in Post for creative LUTs) rendered lazily in idle time on the
 * renderer's thumbnail proxy (like My Looks), cached per image + id@v; the LUT field and the
 * tool library's LUTs group paint the same thumbnails. A typed search looks through every
 * category (the pills show no selection until it is cleared) and lists name matches first.
 *
 * Clicking a tile applies it to the tool as a non-final edit ({ lut: ref, name: '' }: the
 * chip then shows the built-in's name; a name the user typed stays), so however many LUTs
 * are tried in one session it is ONE undo step, made final when the browser closes. Esc, a
 * click outside or the close button closes it and keeps the last pick. Arrow keys move
 * between tiles, Enter or Space applies. A camera log conversion shows a hint with "Move to
 * start of Subject" while its tool is not the first tool in Subject.
 *
 * Look files: portableLook() gives every built-in reference a baked 33³ copy for exported
 * .cfxlook files (they render in builds without that built-in); compactLook() strips such
 * copies again on import, so XMP, My Looks, the session and the undo history keep ~50-byte
 * references.
 *
 * No DOM work at load time: everything is built when the browser opens.
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom, S = UI.state, h = D.h;
  var LU = UI.luts = {};
  var ALL = 'All';
  var POP_W = 340, POP_H = 460;
  var hasOwn = Object.prototype.hasOwnProperty;

  function lib() { return LS && LS.lutLibrary ? LS.lutLibrary : null; }
  function connected(node) {
    if (!node) return false;
    if (typeof node.isConnected === 'boolean') return node.isConnected;
    return !!(document.body && document.body.contains(node));
  }

  // ---------------------------------------------------------------------------
  // Entries
  // ---------------------------------------------------------------------------
  /** True if `entry` matches every word of the search `q` (name, category, description). */
  LU.matches = function (entry, q) {
    q = String(q || '').trim().toLowerCase();
    if (!q) return true;
    var hay = (entry.name + ' ' + entry.category + ' ' + entry.description + (entry.kind === 'camera' ? ' camera log' : '')).toLowerCase();
    return q.split(/\s+/).every(function (w) { return hay.indexOf(w) >= 0; });
  };

  function words(s) { return String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean); }
  /**
   * How well `entry` answers the search `q`: 2 = a name match (it matches, and every word of the
   * query starts a word of the name: 'golden' → Golden Hour, 's-log3' → S-Log3 / …), 1 = a match
   * in the category or description only, 0 = no match. An empty query is 1 for everything.
   */
  LU.rank = function (entry, q) {
    if (!String(q || '').trim()) return 1;
    if (!LU.matches(entry, q)) return 0;
    var name = words(entry.name), qw = words(q);
    var inName = qw.length > 0 && qw.every(function (w) {
      return name.some(function (n) { return n.indexOf(w) === 0; });
    });
    return inName ? 2 : 1;
  };

  /**
   * Built-ins (latest versions, in category order), filtered: { category, query }. With a query,
   * name matches come first (LU.rank), then the rest; each keeps the library order.
   */
  LU.list = function (o) {
    o = o || {};
    var L = lib();
    if (!L) return [];
    var all = L.list(o.category && o.category !== ALL ? { category: o.category } : null);
    if (!String(o.query || '').trim()) return all;
    return all.map(function (e, i) { return { e: e, i: i, r: LU.rank(e, o.query) }; })
      .filter(function (x) { return x.r > 0; })
      .sort(function (a, b) { return b.r - a.r || a.i - b.i; })
      .map(function (x) { return x.e; });
  };

  /** 'All', then the categories that hold built-ins. */
  LU.categories = function () {
    var L = lib();
    return [ALL].concat(L ? L.categories() : []);
  };

  /** The built-in a `lut` value renders with (a reference, an id or an entry), or null. */
  LU.entryOf = function (value) {
    var L = lib();
    if (!L || !value) return null;
    if (typeof value === 'object' && !L.isRef(value) && typeof value.id === 'string') value = L.ref(value);
    var d = L.describe(typeof value === 'string' ? L.ref(value) : value);
    return d.entry || null;
  };

  /** Where a built-in's thumbnail (and a library add) puts the lut tool. */
  LU.stageFor = function (entry) { return entry && entry.kind === 'camera' ? 'subject' : 'post'; };

  // ---------------------------------------------------------------------------
  // Thumbnails
  // ---------------------------------------------------------------------------
  var looks = Object.create(null);    // id@v -> one-tool look
  var cache = Object.create(null);    // imageId|id@v -> { width, height, data } | { error }
  var cacheKeys = [];
  var CACHE_MAX = 64;
  var slots = [];                     // { canvas, key, entry }: canvases showing (or waiting for) a thumbnail
  var queue = [], queued = Object.create(null);
  var pumpId = null, waitTimer = null, pruneTimer = null, warned = false;

  /** The look a built-in's thumbnail renders: one lut tool (Subject for camera entries, else Post). */
  LU.thumbLook = function (entry) {
    var k = entry.id + '@' + entry.v;
    if (!looks[k]) {
      var look = LS.look.create(entry.name);
      LS.look.addTool(look, 'lut', LU.stageFor(entry), { lut: lib().ref(entry.id, entry.v) });
      looks[k] = look;
    }
    return looks[k];
  };

  /** Cache key of a built-in's thumbnail on an image (default: the current one), or null without an image. */
  LU.thumbKey = function (entry, imageId) {
    var img = imageId === undefined ? (UI.renderer && UI.renderer.imageId) : imageId;
    return img && entry ? img + '|' + entry.id + '@' + entry.v : null;
  };

  /** The cached thumbnail of a built-in on the current image ({ width, height, data }), or null. */
  LU.thumb = function (entry) {
    var k = LU.thumbKey(entry);
    return k && hasOwn.call(cache, k) ? cache[k] : null;
  };

  function cacheSet(k, v) {
    if (!hasOwn.call(cache, k)) cacheKeys.push(k);
    cache[k] = v;
    while (cacheKeys.length > CACHE_MAX) delete cache[cacheKeys.shift()];
  }

  /** Renders (or returns the cached) thumbnail of a built-in on the current image. Null without an image. */
  LU.renderThumb = function (entry) {
    var R = UI.renderer, k = LU.thumbKey(entry);
    if (!k || !R || !R.thumb) return null;
    if (hasOwn.call(cache, k)) return cache[k];
    var res;
    try {
      res = R.renderThumb(LU.thumbLook(entry));
    } catch (err) {
      if (!warned && window.console) console.warn('[ChimeraFX] LUT thumbnail for "' + entry.name + '" failed:', err);
      warned = true;
      res = { error: err };
    }
    if (res) cacheSet(k, res);
    return res;
  };

  function paintPixels(canvas, res) {
    var R = UI.renderer;
    if (canvas.width !== res.width || canvas.height !== res.height) { canvas.width = res.width; canvas.height = res.height; }
    var id = R.makeImageData(res.width, res.height);
    id.data.set(res.data);
    var ctx = canvas.getContext('2d');
    if (ctx) ctx.putImageData(id, 0, 0);
  }
  function paintSlot(slot, res) {
    var box = slot.canvas.parentNode;
    if (res && !res.error && res.data) paintPixels(slot.canvas, res);
    if (box && box.classList) { box.classList.remove('is-pending'); box.classList.toggle('is-error', !!(res && res.error)); }
  }
  function paintPending(slot) {
    var R = UI.renderer, o = R && R.thumbOriginal ? R.thumbOriginal() : null;
    if (o) paintPixels(slot.canvas, o);
    var box = slot.canvas.parentNode;
    if (box && box.classList) { box.classList.add('is-pending'); box.classList.remove('is-error'); }
  }

  function wanted(key) {
    for (var i = 0; i < slots.length; i++) if (slots[i].key === key && connected(slots[i].canvas)) return true;
    return false;
  }
  function prune() { slots = slots.filter(function (s) { return connected(s.canvas); }); }
  /**
   * Forgets canvases that left the page, once the current task is over: callers build a tile,
   * paint it, then attach it, so a canvas that is not in the page yet must survive until
   * then. Runs for cached thumbnails too (the library and the browser rebuild their rows on
   * every search), so old canvases and their pixels don't pile up.
   */
  function prunePending() {
    if (pruneTimer !== null) return;
    pruneTimer = setTimeout(function () { pruneTimer = null; prune(); }, 0);
  }

  function schedule() {
    if (pumpId !== null || waitTimer !== null || !queue.length) return;
    pumpId = D.idle(pump, 300);
  }

  function pump(deadline) {
    pumpId = null;
    var R = UI.renderer;
    if (!R || !R.thumb) return;
    // Not while the user drags a control or the preview is rendering.
    if (R.isBusy()) {
      waitTimer = setTimeout(function () { waitTimer = null; schedule(); }, 220);
      return;
    }
    var start = D.now();
    while (queue.length) {
      var key = queue.shift(), entry = queued[key];
      delete queued[key];
      if (!entry || key !== LU.thumbKey(entry) || !wanted(key)) continue;
      var res = LU.renderThumb(entry);
      slots.forEach(function (s) { if (s.key === key) paintSlot(s, res); });
      var left = deadline && deadline.timeRemaining ? deadline.timeRemaining() : 0;
      if (D.now() - start > 14 || (deadline && !deadline.didTimeout && left < 4)) break;
    }
    prune();
    if (queue.length) schedule();
  }

  /**
   * Shows built-in `entry` on the current image in `canvas` (whose parent gets 'is-pending'
   * until it is ready): from the cache, or the original image now and the thumbnail once
   * it has rendered in idle time. A canvas shows one entry; calling again switches it.
   */
  LU.thumbInto = function (canvas, entry) {
    if (!canvas || !entry || !lib()) return;
    var slot = null;
    for (var i = 0; i < slots.length; i++) if (slots[i].canvas === canvas) { slot = slots[i]; break; }
    if (!slot) {
      slot = { canvas: canvas };
      slots.push(slot);
      if (slots.length > 48) prunePending();
    }
    var key = LU.thumbKey(entry);
    slot.key = key;
    slot.entry = entry;
    var res = key && hasOwn.call(cache, key) ? cache[key] : null;
    if (res) { paintSlot(slot, res); return; }
    paintPending(slot);
    if (key && !queued[key]) { queued[key] = entry; queue.push(key); }
    schedule();
  };

  /** How many canvases the thumbnails keep track of (diagnostics and tests). */
  LU.trackedCanvases = function () { return slots.length; };

  // A new image: thumbnails of the old one are useless; repaint whatever is on screen.
  S.on('image', function () {
    cache = Object.create(null);
    cacheKeys = [];
    queue = [];
    queued = Object.create(null);
    prune();
    slots.slice().forEach(function (s) { LU.thumbInto(s.canvas, s.entry); });
  });

  // ---------------------------------------------------------------------------
  // Applying built-ins to a tool
  // ---------------------------------------------------------------------------
  function refOf(v) {
    var L = lib();
    if (v === null || v === undefined || v === '') return null;
    if (L.isRef(v)) return L.compact(v);
    return L.ref(v); // an id or an entry
  }

  /**
   * True if the `name` of tool `tool` only echoes its LUT (empty, or the current LUT's title as
   * filled in when a .cube was loaded), so a new LUT should clear it; false for a name the
   * user typed (or a tool without a name).
   */
  function autoName(tool) {
    var def = S.def(tool), spec = def ? S.findSpec(def, 'name') : null;
    if (!spec || spec.type !== 'text') return false;
    var name = tool.params.name, cur = tool.params.lut;
    return !name || (!!cur && typeof cur.title === 'string' && name === cur.title);
  }

  /**
   * A browsing session on tool `toolId`. pick(idOrRefOrNull) sets the tool's `lut` as a
   * non-final edit (and clears its `name` unless the user typed one, so the chip shows the
   * built-in's name): every pick of one session merges into ONE undo step of its own (never
   * into an edit just before it, such as a Clear or the previous session). finish() makes it
   * final — unless something else changed the look since the last pick (another edit,
   * undo/redo), which already closed that undo step. Returns null for an unknown tool.
   */
  LU.pickSession = function (toolId) {
    var start = S.getTool(toolId);
    if (!start) return null;
    var picked = false, merging = false, own = false, last = null, done = false;
    var clearName = autoName(start); // decided once: every pick of a session sets the same keys (one undo step)
    var off = S.on('look', function () { if (!own) merging = false; });
    function apply(ref, final) {
      var values = { lut: ref };
      if (clearName) values.name = '';
      own = true;
      try { S.setParams(toolId, values, { final: final, source: 'luts', newStep: !merging }); } finally { own = false; }
    }
    return {
      /** Applies a built-in (id, entry or reference) or null. False if the tool is gone or the id unknown. */
      pick: function (v) {
        var tool = S.getTool(toolId);
        if (done || !tool) return false;
        var ref = refOf(v);
        if (v !== null && v !== undefined && !ref) return false;
        last = ref;
        if (LS.util.stableStringify(tool.params.lut) === LS.util.stableStringify(ref) && !(clearName && tool.params.name)) return true;
        apply(ref, false);
        picked = true;
        merging = true;
        return true;
      },
      finish: function () {
        if (done) return;
        done = true;
        off();
        if (picked && merging && S.getTool(toolId)) apply(last, true);
      },
      picked: function () { return picked; },
      value: function () { return last; }
    };
  };

  /** True if tool `toolId` holds a camera log conversion but is not the first tool in Subject. */
  LU.needsMove = function (toolId) {
    var tool = S.getTool(toolId);
    if (!tool) return false;
    var entry = LU.entryOf(tool.params && tool.params.lut);
    if (!entry || entry.kind !== 'camera') return false;
    return !(tool.stage === 'subject' && S.indexInStage(tool) === 0);
  };

  /** Moves tool `toolId` to the start of Subject (one undo step). False if it can't move. */
  LU.moveToStart = function (toolId) { return S.moveTool(toolId, 'subject', 0); };

  /**
   * The camera-log hint for tool `toolId`: "…first in Subject" with a Move button, shown
   * only while LU.needsMove(toolId). Follows the look by itself. o.onMoved() runs after a
   * move (the button hides, so the caller puts the focus somewhere useful).
   * -> { el, update(), destroy() }
   */
  LU.cameraHint = function (o) {
    o = o || {};
    var toolId = o.toolId;
    var btn = h('button', { type: 'button', class: 'btn btn-sm lut-hint-btn' }, 'Move to start of Subject');
    var el = h('div', { class: 'lut-hint', hidden: true },
      h('div', { class: 'lut-hint-text' }, D.icon('info', 14),
        h('span', null, 'Camera log conversions work best as the first tool in Subject.')),
      btn);
    function update() { el.hidden = !LU.needsMove(toolId); }
    btn.addEventListener('click', function () {
      var moved = LU.moveToStart(toolId);
      update();
      if (moved && typeof o.onMoved === 'function') o.onMoved();
    });
    var off = S.on('look', function (e) {
      if (e && (e.kind === 'structure' || e.kind === 'replace' || (e.kind === 'params' && e.toolId === toolId))) update();
    });
    update();
    return { el: el, update: update, destroy: function () { off(); D.remove(el); } };
  };

  // ---------------------------------------------------------------------------
  // The browser popover
  // ---------------------------------------------------------------------------
  var current = null;        // the open browser
  var lastCategory = ALL;    // remembered while the Studio is open

  LU.isOpen = function () { return !!current; };
  LU.close = function () { if (current) current.close(false); };

  /**
   * Opens the LUT browser next to `anchor`.
   *   o.value     the `lut` value to highlight (read from the tool when o.toolId is given)
   *   o.toolId    the lut tool to edit: picks go to UI.state (one undo step per session)
   *   o.onPick(refOrNull, { final, applied })  after every pick (final: false) and once on close
   *               when something was picked (final: true; with a tool, the value it holds then,
   *               which an undo while browsing may have changed); applied: the tool was edited already
   *   o.onClose({ picked, value })
   * A second open() for the same anchor closes it (the anchor toggles). Returns the
   * browser { el, close(returnFocus) } or null.
   */
  LU.open = function (o) {
    o = o || {};
    var L = lib();
    if (!L || !D.overlayRoot) return null;
    if (current) {
      var same = !!o.anchor && current.anchor === o.anchor;
      current.close(false);
      if (same) return null;
    }
    D.closeMenus();
    if (UI.widgets && typeof UI.widgets.closePopovers === 'function') { try { UI.widgets.closePopovers(); } catch (e) { /* ignore */ } }

    var anchor = o.anchor || null;
    var toolId = o.toolId && S.getTool(o.toolId) ? o.toolId : null;
    var session = toolId ? LU.pickSession(toolId) : null;
    var value = toolId ? S.getTool(toolId).params.lut : (o.value || null);
    var category = LU.categories().indexOf(lastCategory) >= 0 ? lastCategory : ALL;
    // The current LUT stays in view: a remembered category that doesn't hold it opens as All.
    var openEntry = LU.entryOf(value);
    if (openEntry && category !== ALL && openEntry.category !== category) category = ALL;
    var query = '';
    var picked = false, lastPick = null, closed = false;
    var tiles = [];            // { el, entry, canvas, seen }
    var curId = null;
    var observer = null, offs = [];

    // --- markup -----------------------------------------------------------------
    // Photoshop's dialog may take Esc itself and close the whole Studio without applying (not
    // yet checked in 0.2: README, Limits), so the copy there doesn't send people to Esc.
    var escCopy = !(UI.host && UI.host.kind === 'photoshop');
    var searchEl = h('input', { type: 'search', class: 'field search-field', placeholder: 'Search LUTs', 'aria-label': 'Search LUTs', spellcheck: 'false', autocomplete: 'off' });
    var clearBtn = h('button', { type: 'button', class: 'search-clear', title: 'Clear search', 'aria-label': 'Clear search' }, D.icon('close', 12));
    var closeBtn = h('button', { type: 'button', class: 'icon-btn icon-btn-sm', title: escCopy ? 'Close (Esc)' : 'Close', 'aria-label': 'Close the LUT browser' }, D.icon('close', 14));
    var head = h('div', { class: 'lut-pop-head' },
      h('label', { class: 'search' }, h('span', { class: 'search-icon' }, D.icon('search', 14)), searchEl, clearBtn), closeBtn);
    var pills = h('div', { class: 'lut-pills', role: 'radiogroup', 'aria-label': 'Category' });
    var body = h('div', { class: 'lut-scroll', role: 'listbox', 'aria-label': 'Built-in LUTs' });
    var detail = h('div', { class: 'lut-detail', 'aria-live': 'polite' });
    var hint = toolId ? LU.cameraHint({ toolId: toolId, onMoved: function () { focusCurrent(); } }) : null;
    var pop = h('div', { class: 'lut-pop', role: 'dialog', 'aria-label': 'Built-in LUTs', tabindex: '-1' }, head, pills, body, detail);

    LU.categories().forEach(function (c) {
      var b = h('button', { type: 'button', class: 'lut-pill', role: 'radio', 'data-cat': c }, c);
      b.addEventListener('click', function () { setCategory(c); });
      pills.appendChild(b);
    });

    // --- state ------------------------------------------------------------------
    function idOf(v) { var e = LU.entryOf(v); return e ? e.id : null; }
    /** A typed query searches every category; `category` keeps the pill to go back to. */
    function searching() { return !!query.trim(); }

    function paintPills() {
      var s = searching();
      D.$$('.lut-pill', pills).forEach(function (b) {
        var mine = b.getAttribute('data-cat') === category, on = mine && !s;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.tabIndex = mine ? 0 : -1;
      });
    }

    /** Shows category `c`; a pill picked while searching clears the search. */
    function setCategory(c) {
      var s = searching();
      if (c === category && !s) return;
      category = c;
      lastCategory = c;
      if (s) {
        update.cancel();
        searchEl.value = '';
        query = '';
        head.classList.remove('has-query');
      }
      paintPills();
      render();
      body.scrollTop = 0;
    }

    function syncDetail() {
      D.empty(detail);
      var d = L.describe(value);
      if (d.entry) {
        detail.appendChild(h('div', { class: 'lut-detail-title' },
          h('span', { class: 'lut-detail-name', title: d.entry.name }, d.entry.name + (d.state === 'newer' ? ' (needs update)' : '')),
          h('span', { class: 'lut-tag' }, d.entry.category)));
        detail.appendChild(h('p', { class: 'lut-detail-text' }, d.entry.description));
      } else if (d.state === 'custom') {
        detail.appendChild(h('p', { class: 'lut-detail-text' }, 'Now using a loaded .cube' + (d.title ? ' (' + d.title + ')' : '') + '. Click a LUT to use it instead.'));
      } else {
        detail.appendChild(h('p', { class: 'lut-detail-text' }, 'Click a LUT to apply it. Trying several still makes one undo step.' + (escCopy ? ' Esc closes.' : '')));
      }
      if (hint) { detail.appendChild(hint.el); hint.update(); }
    }

    function roving() {
      var on = null;
      tiles.forEach(function (t) { if (!on && t.entry.id === curId) on = t; });
      on = on || tiles[0];
      tiles.forEach(function (t) { t.el.tabIndex = t === on ? 0 : -1; });
    }

    function syncCurrent(v) {
      value = v || null;
      curId = idOf(value);
      tiles.forEach(function (t) {
        var on = t.entry.id === curId;
        t.el.classList.toggle('is-on', on);
        t.el.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      var ae = document.activeElement;
      if (!(ae && pop.contains(ae) && ae.classList && ae.classList.contains('lut-tile'))) roving();
      syncDetail();
      position(true); // the footer may have grown (the camera hint)
    }

    function pick(entry) {
      var ref = L.ref(entry.id, entry.v);
      picked = true;
      lastPick = ref;
      // With a tool, the state's 'look' event brings the new value back (see below).
      if (session) session.pick(ref);
      else syncCurrent(ref);
      if (o.onPick) o.onPick(ref, { final: false, applied: !!session });
    }

    // --- tiles ------------------------------------------------------------------
    function tile(entry) {
      var canvas = h('canvas', { width: 16, height: 9 });
      var camera = entry.kind === 'camera';
      var el = h('button', {
        type: 'button', class: ['lut-tile', camera && 'is-wide', entry.id === curId && 'is-on'],
        role: 'option', 'aria-selected': entry.id === curId ? 'true' : 'false', tabindex: '-1',
        'data-id': entry.id, title: entry.name + '\n' + entry.description
      },
      h('span', { class: 'lut-preview' }, canvas),
      h('span', { class: 'lut-text' },
        h('span', { class: 'lut-name' }, entry.name),
        camera ? h('span', { class: 'lut-tag' }, 'Camera') : null));
      var t = { el: el, entry: entry, canvas: canvas, seen: false };
      el.addEventListener('click', function () { pick(entry); });
      el.addEventListener('focus', function () { tiles.forEach(function (x) { x.el.tabIndex = x === t ? 0 : -1; }); });
      tiles.push(t);
      return el;
    }

    function showThumb(t) {
      if (t.seen) return;
      t.seen = true;
      LU.thumbInto(t.canvas, t.entry);
    }

    function render() {
      if (observer) observer.disconnect();
      tiles = [];
      D.empty(body);
      var q = query.trim();
      // A search looks through every category; the results come ranked (names first), in one grid.
      var list = LU.list({ category: q ? ALL : category, query: q });
      if (!list.length) {
        body.appendChild(h('div', { class: 'panel-empty lut-empty' }, q ? 'No LUTs match “' + q + '”.' : 'No LUTs here.'));
      } else if (q) {
        body.appendChild(h('div', { class: 'lut-cat' },
          h('div', { class: 'lut-grid', role: 'group', 'aria-label': 'Search results' }, list.map(tile))));
      } else {
        var groups = [];
        list.forEach(function (e) {
          var g = groups[groups.length - 1];
          if (!g || g.category !== e.category) groups.push(g = { category: e.category, entries: [] });
          g.entries.push(e);
        });
        groups.forEach(function (g) {
          body.appendChild(h('div', { class: 'lut-cat' },
            category === ALL ? h('div', { class: 'lut-cat-head' }, g.category) : null,
            h('div', { class: 'lut-grid', role: 'group', 'aria-label': g.category }, g.entries.map(tile))));
        });
      }
      roving();
      if (window.IntersectionObserver) {
        observer = observer || new IntersectionObserver(function (list2) {
          list2.forEach(function (en) {
            if (!en.isIntersecting) return;
            for (var i = 0; i < tiles.length; i++) if (tiles[i].el === en.target) { showThumb(tiles[i]); break; }
          });
        }, { root: body, rootMargin: '120px 0px' });
        tiles.forEach(function (t) { observer.observe(t.el); });
      } else {
        tiles.forEach(showThumb);
      }
      position(true);
    }

    function focusTile(el) {
      if (!el) return;
      tiles.forEach(function (t) { t.el.tabIndex = t.el === el ? 0 : -1; });
      el.focus();
    }
    /** The current LUT's tile (else the first), or the search when nothing is listed. */
    function focusCurrent() {
      var on = null;
      tiles.forEach(function (t) { if (!on && t.entry.id === curId) on = t; });
      if (on || tiles.length) focusTile((on || tiles[0]).el);
      else searchEl.focus();
    }

    /** Arrow keys: left/right in reading order, up/down to the nearest tile in the next row. */
    function neighbour(from, key) {
      var list = tiles.map(function (t) { return t.el; }), i = list.indexOf(from);
      if (key === 'ArrowLeft') return list[i - 1] || null;
      if (key === 'ArrowRight') return list[i + 1] || null;
      if (key === 'Home') return list[0];
      if (key === 'End') return list[list.length - 1];
      var r = from.getBoundingClientRect(), cx = r.left + r.width / 2, down = key === 'ArrowDown';
      var row = null, best = null, bestDx = Infinity;
      list.forEach(function (t) {
        var q = t.getBoundingClientRect();
        if (down ? q.top < r.bottom - 1 : q.bottom > r.top + 1) return;
        if (row === null || (down ? q.top < row - 1 : q.top > row + 1)) { row = q.top; best = null; bestDx = Infinity; }
        if (Math.abs(q.top - row) > 1) return;
        var dx = Math.abs(q.left + q.width / 2 - cx);
        if (dx < bestDx) { bestDx = dx; best = t; }
      });
      return best;
    }

    body.addEventListener('keydown', function (e) {
      var t = e.target;
      if (!t || !t.classList || !t.classList.contains('lut-tile')) return;
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].indexOf(e.key) < 0) return;
      e.preventDefault();
      var to = neighbour(t, e.key);
      if (to) focusTile(to);
      else if (e.key === 'ArrowUp') searchEl.focus();
    });

    // --- search -----------------------------------------------------------------
    // While a query is typed the pills show no selection; clearing it goes back to the pill.
    var update = D.debounce(function () {
      var was = query.trim();
      query = searchEl.value;
      head.classList.toggle('has-query', !!query);
      paintPills();
      render();
      if (query.trim() !== was) body.scrollTop = 0;
    }, 80);
    searchEl.addEventListener('input', update);
    searchEl.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        update.flush();
        if (tiles.length) focusCurrent();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        update.flush();
        if (tiles.length) pick(tiles[0].entry);
      } else if (e.key === 'Escape' && searchEl.value) {
        e.preventDefault();
        e.stopPropagation();
        clearBtn.click();
      }
    });
    clearBtn.addEventListener('click', function () {
      update.cancel();
      searchEl.value = '';
      query = '';
      head.classList.remove('has-query');
      paintPills();
      render();
      searchEl.focus();
    });

    pills.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      var btns = D.$$('.lut-pill', pills), i = btns.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      var j = (i + (e.key === 'ArrowRight' ? 1 : -1) + btns.length) % btns.length;
      setCategory(btns[j].getAttribute('data-cat'));
      btns[j].focus();
    });

    closeBtn.addEventListener('click', function () { close(true); });

    // Keys pressed in the browser stay in it (Delete, E, F, 1… are app shortcuts); ⌘/Ctrl
    // shortcuts (undo, redo) still reach the app.
    pop.addEventListener('keydown', function (e) {
      if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
    });

    // --- placement --------------------------------------------------------------
    /**
     * Below the anchor if it fits, else above it; when neither side has room (short windows)
     * it keeps its full height and moves up over the anchor. Clamped to the window.
     * keep: the list changed (search, category): the edge next to the anchor stays put, so
     * the browser doesn't jump while typing.
     */
    var place = null;
    function position(keep) {
      if (closed) return;
      if (anchor && !connected(anchor)) { close(false); return; }
      var vw = window.innerWidth, vh = window.innerHeight, m = 8, gap = 6;
      var r = anchor ? anchor.getBoundingClientRect() : { left: (vw - POP_W) / 2, right: (vw + POP_W) / 2, top: vh / 2, bottom: vh / 2 };
      var pw = Math.min(POP_W, vw - 2 * m);
      var natural = Math.min(POP_H, vh - 2 * m);
      pop.style.width = pw + 'px';
      pop.style.maxHeight = natural + 'px';
      var ph = pop.offsetHeight, top;
      if (keep === true && place) top = place.over ? place.bottom - ph : place.top;
      else {
        var below = vh - m - (r.bottom + gap), above = r.top - gap - m;
        place = { over: below < natural && above >= natural };
        top = place.over ? r.top - gap - ph : r.bottom + gap;
      }
      top = D.clamp(top, m, Math.max(m, vh - m - ph));
      place.top = top;
      place.bottom = top + ph;
      var left = D.clamp(r.left, m, Math.max(m, vw - m - pw));
      pop.style.left = Math.round(left) + 'px';
      pop.style.top = Math.round(top) + 'px';
    }

    // --- dismissal and state ----------------------------------------------------
    function close(returnFocus) {
      if (closed) return;
      closed = true;
      update.cancel();
      if (observer) observer.disconnect();
      offs.forEach(function (f) { f(); });
      if (hint) hint.destroy();
      if (session) session.finish();
      D.remove(pop);
      if (anchor && anchor.setAttribute) { anchor.setAttribute('aria-expanded', 'false'); anchor.classList.remove('is-open'); }
      if (current === api) current = null;
      // With a tool, report what it holds now: an undo while browsing may have taken the last pick back.
      var tool = session ? S.getTool(toolId) : null;
      if (picked && o.onPick) o.onPick(tool ? (tool.params.lut || null) : lastPick, { final: true, applied: !!session });
      if (returnFocus && anchor && connected(anchor)) { try { anchor.focus(); } catch (e) { /* ignore */ } }
      if (o.onClose) o.onClose({ picked: picked, value: lastPick });
    }

    offs.push(D.on(document, 'pointerdown', function (e) {
      if (!pop.contains(e.target) && !(anchor && anchor.contains(e.target))) close(false);
    }, true));
    // Esc closes it wherever the focus is (also when a hidden button took the focus away),
    // except while it clears the search or belongs to a menu or dialog.
    offs.push(D.on(document, 'keydown', function (e) {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      var t = e.target;
      if (t === searchEl && searchEl.value) return;
      if (t && t.closest && t.closest('.menu, .modal')) return;
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }, true));
    offs.push(D.on(pop, 'focusout', function (e) {
      var t = e.relatedTarget;
      if (t && !pop.contains(t) && !(anchor && anchor.contains(t))) close(false);
    }));
    offs.push(D.on(window, 'resize', position));
    offs.push(D.on(document, 'scroll', function (e) { if (!pop.contains(e.target)) position(); }, true));
    if (toolId) {
      offs.push(S.on('look', function () {
        var tool = S.getTool(toolId);
        if (!tool) { close(false); return; }
        if (tool.params.lut !== value) syncCurrent(tool.params.lut);
      }));
      offs.push(S.on('select', function () { if (S.selectedId !== toolId) close(false); }));
    }

    var api = { el: pop, anchor: anchor, close: close };
    current = api;
    curId = idOf(value);
    paintPills();
    D.overlayRoot().appendChild(pop);
    if (anchor && anchor.setAttribute) { anchor.setAttribute('aria-expanded', 'true'); anchor.classList.add('is-open'); }
    render();
    syncDetail();
    position();
    // The current LUT in view, the search focused (type to filter, ↓ to the tiles).
    for (var i = 0; i < tiles.length; i++) {
      if (tiles[i].entry.id === curId) {
        var el = tiles[i].el;
        body.scrollTop = Math.max(0, el.offsetTop - (body.clientHeight - el.offsetHeight) / 2);
        break;
      }
    }
    try { searchEl.focus({ preventScroll: true }); } catch (e) { searchEl.focus(); }
    return api;
  };

  // ---------------------------------------------------------------------------
  // Look files
  // ---------------------------------------------------------------------------
  var lutKeyCache = Object.create(null);
  function lutKeys(type) {
    if (!hasOwn.call(lutKeyCache, type)) {
      var def = typeof type === 'string' ? LS.getTool(type) : null;
      lutKeyCache[type] = def ? def.params.filter(function (p) { return p.type === 'lut'; }).map(function (p) { return p.key; }) : [];
    }
    return lutKeyCache[type];
  }

  /**
   * A copy of `look` (v2, a v1 { tools } chain or raw imported JSON) with fn(value) applied
   * to every `lut`-type param of every tool: each pass, the Top group and v1 tools.
   */
  LU.mapLuts = function (look, fn) {
    if (!look || typeof look !== 'object') return look;
    var out = S.clone(look);
    function each(list) {
      if (!Array.isArray(list)) return;
      list.forEach(function (t) {
        if (!t || typeof t !== 'object' || !t.params || typeof t.params !== 'object') return;
        lutKeys(t.type).forEach(function (k) { if (hasOwn.call(t.params, k)) t.params[k] = fn(t.params[k]); });
      });
    }
    each(out.tools);
    if (Array.isArray(out.passes)) out.passes.forEach(function (p) { if (p && typeof p === 'object') each(p.tools); });
    if (out.top) each(Array.isArray(out.top) ? out.top : out.top.tools);
    return out;
  };

  /** For exported look files: every built-in reference carries a baked copy (LS.lutLibrary.portable). */
  LU.portableLook = function (look, size) {
    var L = lib();
    return L ? LU.mapLuts(look, function (v) { return L.portable(v, size || L.DEFAULT_CUBE_SIZE); }) : look;
  };

  /** For imported looks: built-ins this build has go back to bare references (LS.lutLibrary.compact). */
  LU.compactLook = function (look) {
    var L = lib();
    return L ? LU.mapLuts(look, function (v) { return L.compact(v); }) : look;
  };
})(window.ChimeraFXUI, window.ChimeraFX);
