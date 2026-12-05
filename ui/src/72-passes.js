/*
 * ChimeraFX Studio — the pass panel (UI.passes).
 *
 * The first column of the chain footer's table (70-chain.js): the look's passes as cards, TOP
 * PASS FIRST (the order of Photoshop's Layers panel; look.passes runs bottom -> top), each
 * beside its row of tools, and the global Strength in its head. The raised card is the active
 * pass (new tools go there; its row is tinted). A card is two lines, as tall as a row of
 * chips: eye (show / hide) · grip and name (drag to reorder, Option/Alt-drag to duplicate the
 * pass where it lands; double-click or F2 renames) ·
 * source (the original image or the passes below; not on the bottom pass, where both mean the
 * original) · "…" menu (Duplicate, Rename…, Move up, Move down, Delete); under them the
 * Opacity slider and the blend mode. A card is marked when its pass holds the tool that made
 * the preview fail. Clicking a card makes its pass active.
 *
 * A look of one pass at 100% Normal stays simple: one card whose second line is a dashed
 * "+ stack a pass" (a saved look dropped there goes on top). The mode is decided when the
 * passes change or the look is replaced, not while a pass's opacity is dragged (PS.simpleMode).
 * "+" adds an empty pass (above the active pass) or stacks a saved look from My Looks on top
 * (UI.presets.list / UI.presets.getLook, feature-detected). A saved look dragged from My Looks
 * (UI.state.drag.kind 'look') drops between the passes, over the cards or anywhere on their
 * rows of tools (the chain hands its table over as the drop area, PS.init's opts.area; the
 * insertion line spans it); Top takes it too (on top of the stack, see 70-chain.js). Every way
 * of stacking a saved look goes through PS.stackLook: all or nothing, one undo step, one toast.
 * The footer's height and scrolling are the chain's (the cards scroll with the rows).
 *
 * Keyboard on a focused row: Enter/Space make it active · Up/Down focus the row above /
 * below · Alt+Up/Down move the pass · F2 rename · E show / hide · Delete remove · Shift+F10
 * or the context-menu key open its menu; F2, E, Delete and Shift+F10 also from the row's eye,
 * source and "…" buttons, and the "…" menu gives the focus back to the row. The rename field
 * returns to the row on Enter / Escape; a click elsewhere commits and keeps that focus.
 * Alt+] / Alt+[ anywhere make the pass above / below active (UI.state's shortcuts).
 *
 * The mappings between rows, drop slots and look.passes indices, the menus and stacking a
 * saved look are plain functions of the state (PS.rowModel, PS.insertIndex, PS.moveIndex,
 * PS.addMenuItems, PS.passMenuItems, PS.stackSaved), so tests/ui-passes.test.mjs runs them
 * without a DOM. Nothing here touches the DOM before PS.init, except the toast of
 * PS.stackLook (UI.dom.toast).
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom, S = UI.state, h = D.h;
  var PS = UI.passes = {};
  var LOOK_MIME = 'application/x-chimerafx-look';
  var PASS_MIME = 'application/x-chimerafx-pass';

  function isMac() { return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || ''); }
  function altKey() { return isMac() ? '⌥' : 'Alt+'; }
  function passesOf() { return S.look ? LS.look.passesOf(S.look) : []; }
  function full() { return passesOf().length >= LS.look.MAX_PASSES; }
  function blendLabel(b) { return (LS.look.BLEND_LABELS || {})[b] || b; }
  function toolsText(n) { return n + (n === 1 ? ' tool' : ' tools'); }

  // ---------------------------------------------------------------------------
  // Model (no DOM)
  // ---------------------------------------------------------------------------
  /**
   * What the rows show, TOP ROW FIRST: [{ id, name, index (in look.passes, bottom = 0), row
   * (0 = top row), active, enabled, opacity, blend, blendLabel, source, sourceShown (false on
   * the bottom pass), tools, top, bottom }].
   */
  PS.rowModel = function (look, activeId) {
    var ps = LS.look.passesOf(look), n = ps.length;
    return ps.map(function (p, i) {
      var blend = LS.look.passBlend(p);
      return {
        id: p.id, name: p.name || 'Pass', index: i, row: n - 1 - i, active: p.id === activeId,
        enabled: p.enabled !== false, opacity: LS.look.passOpacity(p), blend: blend, blendLabel: blendLabel(blend),
        source: LS.look.passSource(p), sourceShown: i > 0, tools: LS.look.passTools(p).length,
        top: i === n - 1, bottom: i === 0
      };
    }).reverse();
  };
  /** look.passes index of row `row` (0 = the top row) when there are `n` passes, and back. */
  PS.indexOfRow = function (row, n) { return n - 1 - row; };
  PS.rowOfIndex = function (index, n) { return n - 1 - index; };
  /**
   * Drop slots run top-down like the rows: slot 0 is above the top row, slot k between rows
   * k-1 and k, slot n below the bottom row. insertIndex(slot, n): the look.passes index a pass
   * dropped there gets (the index of S.addLookAsPass / S.addPass).
   */
  PS.insertIndex = function (slot, n) { return n - D.clamp(slot | 0, 0, n); };
  /**
   * moveIndex(from, slot, n): the final look.passes index (S.movePass) of the pass at index
   * `from` dropped in slot `slot`. Both slots next to its own row give `from` back (no move).
   */
  PS.moveIndex = function (from, slot, n) {
    var row = n - 1 - from, s = D.clamp(slot | 0, 0, n);
    return (n - 1) - (s > row ? s - 1 : s);
  };
  /** The slot right above the active pass's row: where "+" › "Empty pass" puts a new pass. */
  PS.slotAboveActive = function (look, activeId) {
    var ps = LS.look.passesOf(look), i = LS.look.passIndex(look, activeId);
    return ps.length - 1 - (i < 0 ? ps.length - 1 : i);
  };
  /** True for a look of one pass at 100% Normal: the panel then shows one compact row. */
  PS.isSimple = function (look) {
    var ps = LS.look.passesOf(look || S.look);
    return ps.length === 1 && LS.look.passOpacity(ps[0]) >= 1 && LS.look.passBlend(ps[0]) === 'normal';
  };
  function idsOf(look) { return LS.look.passesOf(look).map(function (p) { return p.id; }).join(','); }
  /**
   * The panel's mode for `look` (true: simple) when its rows were last built for `built`
   * ({ ids: the pass ids bottom -> top joined with ',', simple }; null before the first build).
   * It follows PS.isSimple, but while the passes stay the same it changes only on `recheck` (a
   * new look, undo / redo): dragging the only pass's opacity to 100% keeps its stacked row (and
   * the slider under the pointer) instead of rebuilding it as the simple one mid-gesture.
   */
  PS.simpleMode = function (look, built, recheck) {
    if (built && !recheck && built.ids === idsOf(look)) return !!built.simple;
    return PS.isSimple(look);
  };

  /** My Looks when it can list and hand out saved looks (U1's UI.presets.list / getLook), else null. */
  function presets() {
    var P = UI.presets;
    return P && typeof P.getLook === 'function' && typeof P.list === 'function' ? P : null;
  }
  /** The saved looks the "+" menu offers ([{ id, name, text, … }], newest first); [] without My Looks. */
  PS.savedLooks = function () {
    var P = presets();
    if (!P) return [];
    var list;
    try { list = P.list(); } catch (e) { list = null; }
    return Array.isArray(list) ? list.filter(function (e) { return e && e.id; }) : [];
  };

  /**
   * Stacks saved look `lookId` from My Looks as new passes, all or nothing: UI.presets.getLook
   * hands out a copy (by value), S.addLookAsPass inserts its passes at look.passes index
   * `index` (default: on top of the stack) as one undo step and makes the top new pass active.
   * Returns { passes, name } or { error, name? }: 'unavailable' (no My Looks), 'missing' (no
   * such look), 'empty' (nothing in it changes the image), 'full' (+ needed: the passes it
   * takes, more than the look has free under LS.look.MAX_PASSES; nothing was added).
   */
  PS.stackSaved = function (lookId, index) {
    var P = UI.presets;
    if (!P || typeof P.getLook !== 'function' || !S.look) return { error: 'unavailable' };
    var look = null;
    try { look = lookId ? P.getLook(lookId) : null; } catch (e) { look = null; }
    if (!look || typeof look !== 'object') return { error: 'missing' };
    var name = look.name || '';
    var needed = LS.look.passesFromLook(look).length;
    if (!needed) return { error: 'empty', name: name };
    if (passesOf().length + needed > LS.look.MAX_PASSES) return { error: 'full', name: name, needed: needed };
    var added = S.addLookAsPass(look, index === undefined ? null : index);
    return added && added.length ? { passes: added, name: name } : { error: 'full', name: name, needed: needed };
  };

  /** What a PS.stackSaved result tells the user (one toast on every path). */
  function stackText(res) {
    var q = '“' + (res.name || 'That look') + '”';
    if (res.error === 'full') {
      return q + ' needs ' + res.needed + ' free pass' + (res.needed === 1 ? '' : 'es') + ' — a look holds at most ' + LS.look.MAX_PASSES + '.';
    }
    if (res.error === 'empty') return q + ' has no tools to stack.';
    if (res.error === 'missing') return 'That saved look is no longer in My Looks.';
    if (res.error) return 'Saved looks can’t be stacked here yet.';
    var n = res.passes.length;
    // Several passes come in re-weighted (3–25% each, say), so together they give the look at
    // half its own strength: no single "50%" to show.
    return n === 1 ? 'Stacked ' + q + ' as a pass at ' + Math.round(LS.look.passOpacity(res.passes[0]) * 100) + '%'
      : 'Stacked ' + q + ' as ' + n + ' passes, at half its strength';
  }
  /**
   * Stacks saved look `lookId` (PS.stackSaved; index: default on top of the stack) and says what
   * happened in one toast, the same on every path: the "+" menu, a drop on the panel or the
   * strip, and My Looks' "Stack on current look". Returns PS.stackSaved's result.
   */
  PS.stackLook = function (lookId, index) {
    var res = PS.stackSaved(lookId, index);
    notify(stackText(res), res.error ? 'warn' : 'ok');
    if (!res.error) afterAdd();
    return res;
  };

  function byName(a, b) {
    var c = String(a).localeCompare(String(b), undefined, { sensitivity: 'base', numeric: true });
    return c || (a < b ? -1 : (a > b ? 1 : 0));
  }
  /**
   * Saved looks (PS.savedLooks order: newest first) in My Looks' sections: [{ folder, looks }],
   * folders A-Z, then Unfiled (folder ''; the legacy 'My Looks' category counts as Unfiled).
   */
  function lookGroups(list) {
    var by = Object.create(null), unfiled = [];
    list.forEach(function (e) {
      var f = typeof e.category === 'string' ? e.category.trim() : '';
      if (f && f !== 'My Looks') (by[f] = by[f] || []).push(e); else unfiled.push(e);
    });
    var out = Object.keys(by).sort(byName).map(function (f) { return { folder: f, looks: by[f] }; });
    if (unfiled.length) out.push({ folder: '', looks: unfiled });
    return out;
  }

  /**
   * The "+" menu (UI.dom.menu items): "Empty pass" (S.addPass: 50%, reading the passes below
   * it, above the active pass), then the saved looks of My Looks, each one click away (it stacks
   * that look on top, PS.stackLook): under a "Saved look" header, or, once looks are filed in
   * folders, under one header per folder like My Looks' sections (A-Z, Unfiled last, newest
   * first inside each). Without saved looks: a disabled "No saved looks yet".
   */
  PS.addMenuItems = function () {
    var isFull = full();
    var items = [];
    if (isFull) items.push({ header: 'A look holds at most ' + LS.look.MAX_PASSES + ' passes' });
    items.push({
      label: 'Empty pass', icon: 'plus', disabled: isFull,
      title: 'A new pass at 50% above the active pass, working on the passes below it',
      onSelect: function () { if (S.addPass()) afterAdd(); }
    });
    items.push({ separator: true });
    var list = PS.savedLooks();
    if (!list.length) {
      items.push({ header: 'Saved look' });
      items.push({ label: 'No saved looks yet', disabled: true, title: 'Looks you save to My Looks can be stacked here as passes' });
      return items;
    }
    var groups = lookGroups(list), filed = groups.length > 1 || groups[0].folder !== '';
    groups.forEach(function (g) {
      items.push({ header: !filed ? 'Saved look' : (g.folder || 'Unfiled') });
      g.looks.forEach(function (e) {
        var name = e.name || 'Untitled Look';
        items.push({
          label: name, hint: e.text || '', disabled: isFull,
          title: 'Stack “' + name + '” on top, at half its strength',
          onSelect: function () { PS.stackLook(e.id); }
        });
      });
    });
    return items;
  };

  /** The "…" menu of pass `id` (UI.dom.menu items): Duplicate, Rename…, Move up, Move down, Delete. */
  PS.passMenuItems = function (id) {
    var ps = passesOf(), i = S.look ? LS.look.passIndex(S.look, id) : -1, n = ps.length;
    if (i < 0) return [];
    return [
      { label: 'Duplicate', icon: 'duplicate', disabled: n >= LS.look.MAX_PASSES, onSelect: function () { S.duplicatePass(id); } },
      { label: 'Rename…', icon: 'edit', hint: 'F2', onSelect: function () { startRename(id); } },
      { separator: true },
      { label: 'Move up', icon: 'chevronUp', hint: altKey() + '↑', disabled: i >= n - 1, onSelect: function () { move(id, 1); } },
      { label: 'Move down', icon: 'chevronDown', hint: altKey() + '↓', disabled: i <= 0, onSelect: function () { move(id, -1); } },
      { separator: true },
      {
        label: 'Delete', icon: 'trash', danger: true, disabled: n <= 1,
        title: n <= 1 ? 'A look keeps at least one pass' : '', onSelect: function () { S.removePass(id); }
      }
    ];
  };

  /** Moves pass `id` one place up (dir 1, towards the top) or down (-1). */
  function move(id, dir) {
    var i = LS.look.passIndex(S.look, id);
    if (i < 0) return false;
    var ok = S.movePass(id, i + dir);
    focusRow(id);
    return ok;
  }

  /**
   * True when Apply bakes the strength into the pixels although the host would make it the
   * layer opacity: in Photoshop (or Photopea) with "strength as opacity", a look with active
   * tools in Top below 100% strength (Top sits above the faded look; the plugin bakes it).
   * Never with Photoshop's "Passes as separate layers": the group's opacity is the strength
   * there, and Top gets a layer of its own above the group.
   */
  PS.strengthBaked = function () {
    var H = UI.host;
    if (!S.look || !H || (H.kind !== 'photoshop' && H.kind !== 'photopea')) return false;
    if (H.kind === 'photoshop' && H.passLayers && H.passLayers()) return false;
    if (H.settings && H.settings.strengthMode === 'bake') return false; // baked anyway
    return LS.util.clamp01(LS.util.finite(S.look.strength, 1)) < 1 && LS.look.hasActiveTop(S.look);
  };

  /** The id of the saved look a drop carries: S.drag first, then the drag data (another window). */
  function lookIdOf(e) {
    var d = S.drag;
    if (d && d.kind === 'look' && d.lookId) return String(d.lookId);
    var dt = e && e.dataTransfer;
    if (!dt) return null;
    var id = '';
    try { id = dt.getData(LOOK_MIME) || ''; } catch (err) { id = ''; }
    if (!id) {
      var t = '';
      try { t = dt.getData('text/plain') || ''; } catch (err) { t = ''; }
      if (t.indexOf('chimerafx-look:') === 0) id = t.slice('chimerafx-look:'.length);
    }
    return id || null;
  }
  /** True when a drag carries a saved look: S.drag, or the drag data types (dragover can't read the data). */
  PS.isLookDrag = function (e) {
    var d = S.drag;
    if (d) return d.kind === 'look';
    var types = e && e.dataTransfer && e.dataTransfer.types;
    if (!types) return false;
    for (var i = 0; i < types.length; i++) if (types[i] === LOOK_MIME) return true;
    return false;
  };
  /**
   * The drop effect for a saved look: 'copy', unless the card's drag allows only 'move' or
   * 'link' (a drop effect outside its effectAllowed makes the browser refuse the drop).
   */
  PS.lookDropEffect = function (e) {
    var a = '';
    try { a = String((e && e.dataTransfer && e.dataTransfer.effectAllowed) || ''); } catch (err) { a = ''; }
    if (!a || a === 'all' || a === 'uninitialized' || /copy/i.test(a)) return 'copy';
    return /move/i.test(a) ? 'move' : (/link/i.test(a) ? 'link' : 'copy');
  };
  /**
   * Handles a drop of a saved look (from My Looks): stacks it at look.passes index `index`
   * (null: on top of the stack) with PS.stackLook's toast. Returns PS.stackSaved's result.
   */
  PS.dropLook = function (e, index) {
    var id = lookIdOf(e);
    if (S.drag) S.setDrag(null);
    hideSlot();
    if (!id) return { error: 'missing' };
    return PS.stackLook(id, index);
  };

  // ---------------------------------------------------------------------------
  // DOM
  // ---------------------------------------------------------------------------
  var root = null, countEl, addBtn, listEl, dropEl, hintEl, strengthSlot, bakeEl, bakeDesc;
  var area = null, scroller = null, revealFn = null; // PS.init opts: the drop area, the scrolling box, its reveal
  var BAKE_TEXT = 'Apply bakes the strength into the pixels, because tools in Top sit above it: the new layer stays at 100% opacity.';
  var BAKE_DESC_ID = 'cfx-pass-bake-desc';
  var rows = Object.create(null);   // pass id -> { el, grab, nameEl, errEl, subEl, eye, src, more, slider, blend, editing }
  var built = null;                 // { ids, simple }: the passes (ids, order) and the mode the rows were built for
  var currentId = null;             // the row whose controls are in the Tab order
  var error = null;                 // { passId, toolName } of the last render error, until the next frame
  var dragId = null;                // the pass being dragged to reorder

  function notify(text, kind) { D.toast(text, { kind: kind || 'info' }); }

  function afterAdd() {
    var p = S.pass();
    if (p && rows[p.id]) scrollIntoView(rows[p.id].el);
  }

  function focusRow(id) {
    var r = id && rows[id];
    if (r && r.el && r.el.focus) { try { r.el.focus({ preventScroll: true }); } catch (e) { r.el.focus(); } scrollIntoView(r.el); }
  }

  /** Scrolls card `el` into view: through the chain's table (opts.reveal), else in the panel's own list. */
  function scrollIntoView(el) {
    if (!el) return;
    if (revealFn) { revealFn(el); return; }
    if (!listEl) return;
    var top = el.offsetTop, bottom = top + el.offsetHeight;
    if (top < listEl.scrollTop) listEl.scrollTop = Math.max(0, top - 2);
    else if (bottom > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = bottom - listEl.clientHeight + 2;
  }

  /** Only the current row's controls (the focused row, else the active one) are in the Tab order. */
  function syncTabs(id) {
    if (id && rows[id]) currentId = id;
    else {
      var a = document.activeElement;
      var f = a && listEl.contains(a) && a.closest ? a.closest('.pass-row') : null;
      currentId = f ? f.getAttribute('data-id') : (S.pass() ? S.pass().id : null);
    }
    Object.keys(rows).forEach(function (rid) {
      var r = rows[rid], on = rid === currentId;
      r.el.tabIndex = on ? 0 : -1;
      D.$$('button, select, input, [role="slider"]', r.el).forEach(function (c) {
        if (c.classList.contains('pass-name-input')) return;
        c.tabIndex = on ? 0 : -1;
      });
    });
  }

  function sourceIcon(prev) {
    if (!prev) return D.icon('image', 14);
    // The passes below: two layers under an arrow pointing up into this pass.
    return h('svg', {
      class: 'ic', viewBox: '0 0 24 24', width: 14, height: 14, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false'
    }, h('path', { d: 'M12 14V4.5M8 8.5l4-4 4 4' }), h('path', { d: 'M4.5 16.5l7.5 3.5 7.5-3.5' }), h('path', { d: 'M4.5 13l3 1.4M19.5 13l-3 1.4', opacity: '.55' }));
  }

  function destroyRows() {
    Object.keys(rows).forEach(function (id) {
      var r = rows[id];
      try { if (r.slider) r.slider.destroy(); } catch (e) { /* ignore */ }
      try { if (r.blend) r.blend.destroy(); } catch (e) { /* ignore */ }
    });
    rows = Object.create(null);
  }

  function buildRow(m, simple, multi) {
    var id = m.id;
    var eye = h('button', { type: 'button', class: 'icon-btn icon-btn-sm pass-eye' });
    var nameEl = h('span', { class: 'pass-name' }, m.name);
    var errEl = h('span', { class: 'pass-err', hidden: true }, D.icon('warn', 12));
    var subEl = simple ? h('span', { class: 'pass-sub' }) : null;
    var grab = h('span', { class: 'pass-grab', draggable: multi ? 'true' : null },
      multi ? h('span', { class: 'pass-grip', 'aria-hidden': 'true' }, D.icon('drag', 12)) : null, nameEl, errEl, subEl);
    var more = h('button', { type: 'button', class: 'icon-btn icon-btn-sm pass-more', title: 'More…', 'aria-haspopup': 'menu', 'aria-label': 'More actions for ' + m.name }, D.icon('more', 14));
    // Focusable from the start (syncTabs makes one row the Tab stop), so render can put the
    // keyboard back on a row right after rebuilding them. Two lines, as tall as a row of chips:
    // eye · name · source · "…", then Opacity and blend mode (simple: "+ stack a pass").
    var el = h('div', { class: ['pass-row', simple && 'is-simple'], role: 'listitem', tabindex: '-1', 'data-id': id }, eye, grab);
    var r = { id: id, el: el, grab: grab, nameEl: nameEl, errEl: errEl, subEl: subEl, eye: eye, more: more, src: null, slider: null, blend: null, editing: false };

    if (simple) {
      el.appendChild(more);
      el.appendChild(hintEl);
    } else {
      var W = UI.widgets;
      var opWrap = h('div', { class: 'pass-opacity', title: 'Opacity' });
      if (W && W.slider) {
        r.slider = W.slider({
          label: '', compact: true, display: 'percent', min: 0, max: 1, step: 0.01, value: m.opacity, defaultValue: 1,
          onInput: function (v, info) { S.setPass(id, { opacity: v }, { final: !!(info && info.final), source: 'passes' }); }
        });
        opWrap.appendChild(r.slider.el);
      }
      var blendWrap = h('div', { class: 'pass-blend', title: 'Blend mode' });
      if (W && W.choice) {
        r.blend = W.choice({
          label: '', segmented: false, value: m.blend,
          options: LS.look.BLENDS.map(function (b) { return { value: b, label: blendLabel(b) }; }),
          onChange: function (v) { S.setPass(id, { blend: v }, { final: true, source: 'passes' }); }
        });
        blendWrap.appendChild(r.blend.el);
      }
      r.src = h('button', { type: 'button', class: 'icon-btn icon-btn-sm pass-src' });
      r.src.addEventListener('click', function (e) {
        e.stopPropagation();
        var p = S.getPass(id);
        if (p) S.setPass(id, { source: LS.look.passSource(p) === 'previous' ? 'original' : 'previous' }, { final: true, source: 'passes' });
      });
      el.appendChild(r.src);
      el.appendChild(more);
      el.appendChild(h('div', { class: 'pass-ctl' }, opWrap, blendWrap));
    }

    eye.addEventListener('click', function (e) { e.stopPropagation(); S.togglePass(id); });
    more.addEventListener('click', function (e) { e.stopPropagation(); openPassMenu(id); });
    el.addEventListener('click', function (e) {
      if (isControl(e.target, el)) return;
      S.selectPass(id);
    });
    el.addEventListener('contextmenu', function (e) {
      if (isControl(e.target, el)) return; // fields keep their own menu (the name while renaming, too)
      e.preventDefault();
      openPassMenu(id, { x: e.clientX, y: e.clientY });
    });
    nameEl.addEventListener('dblclick', function (e) { e.preventDefault(); startRename(id); });
    el.addEventListener('keydown', onRowKey);
    el.addEventListener('focusin', function () { if (currentId !== id) syncTabs(id); });
    if (multi) {
      grab.addEventListener('dragstart', function (e) { onDragStart(e, id); });
      grab.addEventListener('dragend', onDragEnd);
    }
    rows[id] = r;
    return r;
  }

  /**
   * Opens the "…" menu of pass `id` (at `at` for a right-click, else under its "…" button). The
   * row takes the focus first, so the menu gives it back to the row when it closes: the row's
   * keys (Delete, E…) then act on the pass, never on the selected tool.
   */
  function openPassMenu(id, at) {
    var r = rows[id];
    if (!r) return;
    focusRow(id);
    if (at) D.menu(at, PS.passMenuItems(id));
    else D.menu(r.more, PS.passMenuItems(id), { align: 'right' });
  }

  /** True when `t` is (inside) one of the row's controls, which keep their clicks to themselves. */
  function isControl(t, row) {
    for (var n = t; n && n !== row; n = n.parentNode) {
      if (n.nodeType !== 1) continue;
      var tag = n.tagName;
      if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'INPUT') return true;
      if (n.classList && (n.classList.contains('gx-w') || n.classList.contains('pass-opacity') || n.classList.contains('pass-blend'))) return true;
    }
    return false;
  }

  function patchRow(r, m, n) {
    var hidden = !m.enabled;
    r.el.classList.toggle('is-on', m.active);
    r.el.classList.toggle('is-muted', hidden);
    r.el.setAttribute('aria-current', m.active ? 'true' : 'false');
    var where = n > 1 ? ' (' + (m.top ? 'top' : m.bottom ? 'bottom' : 'pass ' + (m.index + 1) + ' of ' + n) + ')' : '';
    r.el.setAttribute('aria-label', m.name + where + (n > 1 || m.opacity < 1 ? ', ' + Math.round(m.opacity * 100) + '% ' + m.blendLabel : '') + (hidden ? ', hidden' : ''));
    if (!r.editing && r.nameEl.textContent !== m.name) r.nameEl.textContent = m.name;
    var reads = m.sourceShown && m.source === 'previous' ? 'the passes below' : 'the original image';
    r.grab.title = m.name + ' — ' + toolsText(m.tools) + (n > 1 ? ' · ' + Math.round(m.opacity * 100) + '% ' + m.blendLabel + ' · reads ' + reads : '') +
      (hidden ? ' · hidden' : '') + '\n' + (m.active ? 'The chain shows its tools' : 'Click to show its tools in the chain') +
      (n > 1 ? ' · drag to reorder' : '') + ' · double-click to rename';
    if (r.subEl) r.subEl.textContent = toolsText(m.tools);
    if (r.eye.getAttribute('data-on') !== String(!hidden)) {
      r.eye.setAttribute('data-on', String(!hidden));
      D.empty(r.eye).appendChild(D.icon(hidden ? 'eyeOff' : 'eye', 14));
    }
    r.eye.title = hidden ? 'Show this pass (E)' : 'Hide this pass (E)';
    r.eye.setAttribute('aria-label', (hidden ? 'Show ' : 'Hide ') + m.name);
    r.eye.setAttribute('aria-pressed', hidden ? 'false' : 'true');
    r.more.setAttribute('aria-label', 'More actions for ' + m.name);
    if (r.slider) {
      r.slider.setValue(m.opacity);
      var track = D.$('[role="slider"]', r.slider.el), num = D.$('input', r.slider.el);
      if (track) track.setAttribute('aria-label', 'Opacity of ' + m.name);
      if (num) num.setAttribute('aria-label', 'Opacity of ' + m.name + ' (percent)');
    }
    if (r.blend) {
      r.blend.setValue(m.blend);
      var sel = D.$('select', r.blend.el);
      if (sel) sel.setAttribute('aria-label', 'Blend mode of ' + m.name);
    }
    if (r.src) {
      var prev = m.source === 'previous';
      r.src.classList.toggle('is-hidden', !m.sourceShown);
      r.src.disabled = !m.sourceShown;
      r.src.setAttribute('aria-pressed', prev ? 'true' : 'false');
      if (r.src.getAttribute('data-src') !== m.source) {
        r.src.setAttribute('data-src', m.source);
        D.empty(r.src).appendChild(sourceIcon(prev));
      }
      r.src.title = prev ? 'Reads the passes below — click to read the original image' : 'Reads the original image — click to read the passes below';
      r.src.setAttribute('aria-label', m.name + ' reads ' + (prev ? 'the passes below' : 'the original image'));
    }
    var bad = !!error && error.passId === m.id;
    r.el.classList.toggle('is-error', bad);
    r.errEl.hidden = !bad;
    r.errEl.title = bad ? '“' + (error.toolName || 'A tool') + '” in this pass could not render' : '';
  }

  /**
   * Builds the rows when the passes (or simple / stacked, PS.simpleMode) changed, else updates
   * them in place. `recheck`: the look was replaced (load, undo / redo), so the mode is decided again.
   */
  function render(recheck) {
    if (!listEl || !S.look) return;
    var model = PS.rowModel(S.look, S.pass() ? S.pass().id : null);
    var n = model.length, simple = PS.simpleMode(S.look, built, recheck === true);
    var ids = idsOf(S.look);
    if (!built || built.ids !== ids || built.simple !== simple) {
      var a = document.activeElement;
      var hadFocus = a && listEl.contains(a) && a.closest ? a.closest('.pass-row') : null;
      var focusId = hadFocus ? hadFocus.getAttribute('data-id') : null;
      destroyRows();
      D.empty(listEl);
      model.forEach(function (m) { listEl.appendChild(buildRow(m, simple, n > 1).el); });
      if (dropEl.parentNode !== (area || listEl)) (area || listEl).appendChild(dropEl);
      built = { ids: ids, simple: simple };
      root.classList.toggle('is-simple', simple);
      root.classList.toggle('is-stack', !simple);
      // Keep the keyboard in the list: on the same row, or the active one when that row went.
      if (hadFocus) focusRow(rows[focusId] ? focusId : (S.pass() ? S.pass().id : null));
    }
    model.forEach(function (m) { if (rows[m.id]) patchRow(rows[m.id], m, n); });
    countEl.textContent = n > 1 ? String(n) : '';
    countEl.title = n > 1 ? n + ' passes, the top one first' : '';
    addBtn.disabled = n >= LS.look.MAX_PASSES;
    addBtn.title = addBtn.disabled ? 'A look holds at most ' + LS.look.MAX_PASSES + ' passes' : 'Add a pass: an empty one or a saved look';
    syncTabs(null);
    syncBake();
  }
  PS.render = render;

  /**
   * Shows the "Baked" tag when PS.strengthBaked(). Its sentence also reaches keyboard and
   * screen-reader users: while baked, the Strength slider (track and number field) is described
   * by a visually hidden copy of it (no extra Tab stop).
   */
  function syncBake() {
    if (!bakeEl) return;
    var baked = PS.strengthBaked();
    bakeEl.hidden = !baked;
    bakeDesc.hidden = !baked; // read once (the visible tag is aria-hidden), and only while it shows
    root.classList.toggle('has-bake', baked); // the simple column makes room for the tag
    D.$$('[role="slider"], input', strengthSlot).forEach(function (el) {
      var ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(function (x) { return x && x !== BAKE_DESC_ID; });
      if (baked) ids.push(BAKE_DESC_ID);
      if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
      else el.removeAttribute('aria-describedby');
    });
  }

  function onPassChanged() {
    render();
    var p = S.pass();
    if (p && rows[p.id]) scrollIntoView(rows[p.id].el);
  }

  // ---------------------------------------------------------------------------
  // Rename
  // ---------------------------------------------------------------------------
  function startRename(id) {
    var r = rows[id], p = S.getPass(id);
    if (!r || !p || r.editing) return;
    var input = h('input', { type: 'text', class: 'field pass-name-input', value: p.name, maxlength: '60', spellcheck: 'false', 'aria-label': 'Pass name' });
    r.editing = true;
    r.grab.draggable = false;
    r.nameEl.hidden = true;
    r.grab.insertBefore(input, r.nameEl);
    input.focus();
    input.select();
    var done = false;
    // Enter / Escape put the keyboard back on the row; a blur (a click elsewhere) commits and
    // leaves the focus where it went, so the next keys never land on the row's shortcuts.
    function finish(commit, refocus) {
      if (done) return;
      done = true;
      var v = input.value.trim();
      D.remove(input);
      r.editing = false;
      r.nameEl.hidden = false;
      if (r.grab.querySelector('.pass-grip')) r.grab.draggable = true;
      if (commit && v && S.getPass(id) && v !== S.getPass(id).name) S.setPass(id, { name: v }, { final: true, source: 'passes' });
      if (refocus) focusRow(id);
    }
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); finish(true, true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false, true); }
      // The row's keys (F2, Delete, arrows) and the plain global shortcuts stay out; Cmd/Ctrl
      // shortcuts (Cmd+S…) go on to the app, which also stops the browser's own.
      if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
    });
    input.addEventListener('blur', function () { finish(true, false); });
    input.addEventListener('click', function (e) { e.stopPropagation(); });
    input.addEventListener('dblclick', function (e) { e.stopPropagation(); });
  }

  // ---------------------------------------------------------------------------
  // Keyboard on a focused row
  // ---------------------------------------------------------------------------
  /**
   * Keys on a row: the row itself, or one of its own buttons (eye, source, "…"), whose Enter /
   * Space stay theirs but whose E, Delete / Backspace, F2 and Shift+F10 act on the pass (not on
   * the selected tool, as the global shortcuts would). Keys in the slider, the blend mode and
   * the rename field stay with them.
   */
  function onRowKey(e) {
    var row = e.currentTarget, id = row.getAttribute('data-id'), r = rows[id];
    if (!S.getPass(id)) return;
    var onRow = e.target === row;
    if (!onRow && !(r && (e.target === r.eye || e.target === r.src || e.target === r.more))) return;
    var k = e.key, mod = e.metaKey || e.ctrlKey;
    var list = D.$$('.pass-row', listEl), i = list.indexOf(row);
    if (onRow && (k === 'Enter' || k === ' ')) {
      e.preventDefault();
      S.selectPass(id);
    } else if (onRow && (k === 'ArrowUp' || k === 'ArrowDown') && !mod) {
      e.preventDefault();
      if (e.altKey) { move(id, k === 'ArrowUp' ? 1 : -1); return; }
      var t = list[i + (k === 'ArrowUp' ? -1 : 1)];
      if (t) { t.focus(); scrollIntoView(t); }
    } else if (onRow && (k === 'Home' || k === 'End') && !mod && !e.altKey) {
      e.preventDefault();
      var f = k === 'Home' ? list[0] : list[list.length - 1];
      if (f) { f.focus(); scrollIntoView(f); }
    } else if (k === 'F2') {
      e.preventDefault();
      startRename(id);
    } else if ((k === 'e' || k === 'E') && !mod && !e.altKey) {
      e.preventDefault();
      e.stopPropagation(); // not the selected tool's E
      S.togglePass(id);
    } else if ((k === 'Delete' || k === 'Backspace') && !mod) {
      e.preventDefault();
      e.stopPropagation(); // not the selected tool's Delete
      if (e.repeat || passesOf().length <= 1) return;
      var next = list[i + 1] || list[i - 1];
      var nextId = next ? next.getAttribute('data-id') : null;
      S.removePass(id);
      focusRow(nextId);
    } else if (k === 'ContextMenu' || (e.shiftKey && k === 'F10')) {
      e.preventDefault();
      openPassMenu(id);
    }
  }

  // ---------------------------------------------------------------------------
  // Drag & drop: reordering rows, saved looks from My Looks
  // ---------------------------------------------------------------------------
  function onDragStart(e, id) {
    var r = rows[id];
    if (!r || r.editing) { e.preventDefault(); return; }
    try {
      e.dataTransfer.effectAllowed = 'copyMove'; // Option/Alt at the drop duplicates the pass
      e.dataTransfer.setData('text/plain', 'chimerafx-pass:' + id);
      e.dataTransfer.setData(PASS_MIME, id);
      if (e.dataTransfer.setDragImage) e.dataTransfer.setDragImage(r.el, 24, 13);
    } catch (err) { /* some engines restrict custom types */ }
    dragId = id;
    setTimeout(function () { if (dragId === id && rows[id]) rows[id].el.classList.add('is-dragging'); }, 0);
    var p = S.getPass(id);
    S.setDrag({ kind: 'pass', id: id, name: p ? p.name : '', stages: [] });
  }

  function onDragEnd() {
    dragId = null;
    D.$$('.pass-row.is-dragging', listEl).forEach(function (el) { el.classList.remove('is-dragging'); });
    hideSlot();
    setCopyDrag(false);
    if (S.drag && S.drag.kind === 'pass') S.setDrag(null);
  }

  /** While an Option/Alt-drag duplicates a pass, its card stays undimmed: the original stays (as a chip's does). */
  function setCopyDrag(on) { if (root) root.classList.toggle('is-copy-drag', !!on); }

  /**
   * The drop effect of a pass dragged over the panel: 'copy' with Option (Alt) held, else 'move'.
   * Option on a full look copies nothing (the drop says why), so no copy cursor, but the effect
   * must stay one the drag allows: while Option is down macOS lets a drag only copy (the
   * dragover's effectAllowed says 'copy'), and a drop effect outside it makes the browser refuse
   * the drop, toast and all.
   */
  function passDropEffect(e, alt, copy) {
    if (copy) return 'copy';
    var a = '';
    try { a = String((e.dataTransfer && e.dataTransfer.effectAllowed) || ''); } catch (err) { a = ''; }
    return !alt || !a || /move|all|uninitialized/i.test(a) ? 'move' : 'copy';
  }

  /** What is being dragged over the panel: 'pass' (reorder), 'look' (stack a saved look) or null. */
  function dragKind(e) {
    var d = S.drag;
    if (d && d.kind === 'pass' && S.getPass(d.id)) return 'pass';
    return PS.isLookDrag(e) ? 'look' : null;
  }

  /**
   * The drop slot under clientY (0 = above the top row … n = below the bottom row), over the
   * cards or their rows of tools alike; the heads above them mean the top. The simple panel
   * always stacks on top, as its hint says (below its one pass, at 100% Normal, a saved look
   * would be hidden).
   */
  function slotAt(e) {
    if (built && built.simple) return 0;
    var list = D.$$('.pass-row', listEl);
    for (var i = 0; i < list.length; i++) {
      var r = list[i].getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) return i;
    }
    return list.length;
  }

  /**
   * Shows the insertion line at `slot` (null hides it): in the gap above that card (below the
   * last one for n), across the whole drop area (the chain's table: cards and rows).
   */
  function showSlot(slot) {
    if (!dropEl) return;
    previewing = false;
    var list = D.$$('.pass-row', listEl);
    if (slot === null || slot === undefined || !list.length) { hideSlot(); return; }
    var host = dropEl.parentNode || listEl;
    // The table scrolls inside the chain's scroller (its box moves with the cards); the panel's
    // own list scrolls itself.
    var top = host.getBoundingClientRect().top - (host === listEl ? listEl.scrollTop : 0), y;
    if (slot < list.length) y = list[slot].getBoundingClientRect().top - top - 2;
    else y = list[list.length - 1].getBoundingClientRect().bottom - top + 2;
    dropEl.style.transform = 'translateY(' + Math.round(y) + 'px)';
    dropEl.hidden = false;
  }
  function hideSlot() { previewing = false; if (dropEl) dropEl.hidden = true; }
  var previewing = false;            // the line shows Top's drop (on top of the stack)
  var previewScroll = null;          // the scroller's scrollTop before that preview showed the top
  /**
   * Previews where a saved look dropped on Top lands (on top of the stack): the line above the
   * top row, scrolled to show it (a lower active pass may have scrolled the top away). false
   * hides that preview and gives the scroll back.
   */
  PS.previewDrop = function (on) {
    var box = scroller || listEl;
    if (!box) return;
    if (on) {
      if (!previewing) previewScroll = box.scrollTop;
      box.scrollTop = 0;
      showSlot(0);
      previewing = true;
    } else if (previewing) { // the panel's own line (the drag moved onto it) stays, and so does its scroll
      hideSlot();
      if (previewScroll !== null) box.scrollTop = previewScroll;
      previewScroll = null;
    }
  };

  function onPanelDragOver(e) {
    var kind = dragKind(e);
    if (!kind) return;
    e.preventDefault();
    // Option (Alt on Windows) duplicates a dragged pass instead of moving it, as in Photoshop.
    var alt = kind === 'pass' && !!e.altKey, copy = alt && !full();
    if (kind === 'pass') setCopyDrag(copy);
    try { e.dataTransfer.dropEffect = kind === 'pass' ? passDropEffect(e, alt, copy) : PS.lookDropEffect(e); } catch (err) { /* ignore */ }
    if (alt && !copy) { hideSlot(); return; } // a full look: nothing lands, the drop says why
    var slot = slotAt(e);
    if (kind === 'pass' && !copy) {
      var from = LS.look.passIndex(S.look, S.drag.id), n = passesOf().length;
      if (PS.moveIndex(from, slot, n) === from) { hideSlot(); return; }
    }
    showSlot(slot);
  }

  function onPanelDrop(e) {
    var kind = dragKind(e);
    if (!kind) return;
    e.preventDefault();
    e.stopPropagation();
    var slot = slotAt(e), n = passesOf().length;
    hideSlot();
    if (kind === 'pass' && e.altKey) {
      var src = S.drag.id;
      S.setDrag(null);
      var dup = S.duplicatePassTo(src, PS.insertIndex(slot, n));
      if (dup) focusRow(dup.id);
      else if (full()) D.toast('A look holds at most ' + LS.look.MAX_PASSES + ' passes.', { kind: 'info' });
      return;
    }
    if (kind === 'pass') {
      var id = S.drag.id, from = LS.look.passIndex(S.look, id);
      S.setDrag(null);
      var to = PS.moveIndex(from, slot, n);
      if (to !== from) S.movePass(id, to);
      focusRow(id);
      return;
    }
    PS.dropLook(e, PS.insertIndex(slot, n));
  }

  function onDragState(d) {
    if (!root) return;
    root.classList.toggle('is-look-drag', !!d && d.kind === 'look');
    if (!d) { hideSlot(); setCopyDrag(false); dragId = null; D.$$('.pass-row.is-dragging', listEl).forEach(function (el) { el.classList.remove('is-dragging'); }); }
  }

  // ---------------------------------------------------------------------------
  // Init
  // ---------------------------------------------------------------------------
  /**
   * Builds the panel into `container` (70-chain.js creates it as the first column of the
   * chain footer's table). opts (all optional): `area`, the element whose drags of saved looks
   * and passes the panel takes, slot by height (the chain's table; default the panel itself),
   * where the insertion line goes; `scroller`, the box that scrolls the cards (default the
   * panel's own list); `reveal(el)`, scrolls a card into view (default: in that box). Returns
   * the element the global Strength goes into (PS.strengthSlot()).
   */
  PS.init = function (container, opts) {
    opts = opts || {};
    root = container;
    area = opts.area || null;
    scroller = opts.scroller || null;
    revealFn = typeof opts.reveal === 'function' ? opts.reveal : null;
    root.classList.add('chain-passes');
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', 'Passes');
    countEl = h('span', { class: 'pass-num' });
    addBtn = h('button', {
      type: 'button', class: 'icon-btn icon-btn-sm pass-add', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      title: 'Add a pass: an empty one or a saved look', 'aria-label': 'Add a pass'
    }, D.icon('plus', 14));
    strengthSlot = h('div', { class: 'pass-strength' });
    bakeEl = h('span', { class: 'pass-bake', hidden: true, title: BAKE_TEXT, 'aria-hidden': 'true' }, 'Baked');
    bakeDesc = h('span', { class: 'chain-vh', id: BAKE_DESC_ID, hidden: true }, 'Baked: ' + BAKE_TEXT);
    listEl = h('div', { class: 'pass-list', role: 'list', 'aria-label': 'Passes, top first' });
    dropEl = h('div', { class: 'pass-drop', hidden: true, 'aria-hidden': 'true' });
    // The list holds list items only (the cards); the simple card carries the hint button on its
    // second line, and the insertion line, dropEl, sits in the drop area, aria-hidden.
    hintEl = h('button', { type: 'button', class: 'pass-hint', title: 'Stack another pass of effects on this one, at its own opacity' },
      h('span', { class: 'pass-hint-idle' }, '+ stack a pass'), h('span', { class: 'pass-hint-drop' }, 'Drop to stack it on top'));
    root.appendChild(h('div', { class: 'pass-head' },
      h('span', { class: 'pass-title' }, 'Passes'), countEl, addBtn, strengthSlot, bakeEl, bakeDesc));
    root.appendChild(listEl);
    (area || listEl).appendChild(dropEl);

    addBtn.addEventListener('click', function () { D.menu(addBtn, PS.addMenuItems()); });
    hintEl.addEventListener('click', function () { D.menu(hintEl, PS.addMenuItems()); });
    var target = area || root;
    target.addEventListener('dragenter', onPanelDragOver);
    target.addEventListener('dragover', onPanelDragOver);
    // Leaving the area hides its line, but not Top's preview (the drag moved onto Top, whose
    // dragenter comes first).
    target.addEventListener('dragleave', function (e) { if ((!e.relatedTarget || !target.contains(e.relatedTarget)) && !previewing) hideSlot(); });
    target.addEventListener('drop', onPanelDrop);

    render();
    S.on('look', function (e) {
      if (!e) return;
      if (e.kind === 'params') { if (e.final) syncBake(); return; }
      if (e.kind === 'meta') return;
      if (e.kind === 'strength') { syncBake(); return; }
      render(e.kind === 'replace');
    });
    S.on('pass', onPassChanged);
    S.on('drag', onDragState);
    S.on('image', syncBake);
    S.on('applyOptions', syncBake);
    S.on('renderError', function (e) {
      var p = e && e.toolId ? S.passOfTool(e.toolId) : null;
      error = p ? { passId: p.id, toolName: e.toolName || '' } : null;
      render();
    });
    S.on('frame', function () { if (error) { error = null; render(); } });
    return strengthSlot;
  };

  /** The element in the panel's head that holds the global Strength slider (null before init). */
  PS.strengthSlot = function () { return strengthSlot || null; };
})(window.ChimeraFXUI, window.ChimeraFX);
