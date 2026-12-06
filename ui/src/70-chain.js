/*
 * ChimeraFX Studio — the chain (UI.chain): the footer's stacked table of passes.
 *
 * ONE ROW PER PASS, top pass first like the pass panel (UI.passes, 72-passes.js), which is the
 * table's first column: each pass card sits beside its row. The other columns are the five
 * home stages (ChimeraFX.STAGES without Top), left -> right = the path of light; their names
 * head the columns once, chevrons between them. A cell is one stage of one pass: a well with
 * that pass's chips of that stage, a "+" (the tools the stage takes) and, while empty, a dashed
 * "+" hint ("+ drop a tool" in the active row). Chips: icon, name, one-line summary
 * (ChimeraFX.look.toolSummary), eye toggle and remove. Top, the look's one global group applied
 * after every pass at 100% (Strength doesn't fade it: a "100%" tag in its head), is ONE column
 * at the right end of the footer, outside the scrolling table, beside every row: its chips
 * stack top to bottom, then wrap into further columns (at most 34% of the footer; more scroll
 * inside it).
 *
 * The table scrolls both ways (.chain-scroll): the column heads stick to its top, the pass
 * column to its left. The active pass's card is raised with an ice edge and its row tinted; a
 * hidden pass dims its row's chips. A click on a row (not on a chip) makes its pass active; a
 * click on a chip selects it, which makes its pass active too.
 *
 * Drag & drop: chips are HTML5-draggable to reorder within a cell, move to another stage that
 * allows the tool (ChimeraFX.stageAllows; Top always does) or into another pass's row; with
 * Option (Alt on Windows) held at the drop a copy goes there instead (CH.isCopyDrag); library
 * tools can be dropped into any cell. While a tool is dragged, cells that don't take it are
 * dimmed. A saved look or a pass card being dragged (S.drag.kind 'look' / 'pass') dims nothing
 * and drops BETWEEN rows, anywhere on the table: UI.passes handles those drops and draws the
 * insertion line across the table. A saved look dropped on Top is stacked on top of the passes.
 *
 * Keyboard on a focused chip (and on a cell's "+" or hint): Enter/Space select · Left/Right the
 * previous / next chip or "+" of the row (past its end: Top) · Up/Down the same stage in the
 * row above / below (in Top: the previous / next Top chip) · Alt+Left/Right move the tool
 * (hopping to the next stage that allows it, Top included) · Alt+Up/Down move it to the pass
 * above / below (in Top: earlier / later) · Delete remove · E enable/disable. Only one row's
 * chips and "+" are in the Tab order: the row holding the keyboard, else the active pass's
 * (Top's are always). A chip, "+" or hint that takes the keyboard focus, and a selected chip,
 * is scrolled into view clear of the sticky heads (CH.revealChip); a pointer's focus scrolls
 * nothing, so a click lands on what it aimed at.
 *
 * Height: the footer's height is --chain-h on the root element. Automatic: every row, up to 30%
 * of the window below the toolbar in whole rows, then the table scrolls (CH.autoHeight). The
 * handle on the footer's top edge (a separator: drag, arrows, Home / End) sets a height of the
 * user's own, kept by 90-app through the state event 'chainHeight' { height } and given back
 * with CH.setHeight; double-click (or Enter) goes back to automatic. The chips in the table grow
 * with their rows (--chip-s on the table: up to 1.5×, as far as they still fit across; CH.chipScale).
 * The pass column's right edge is a handle too: its width (--passes-w on the footer) is kept
 * through the state event 'passesWidth' { width } and given back with CH.setPassesWidth.
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom, S = UI.state, h = D.h;
  var CH = UI.chain = {};
  var DRAG_MIME = 'application/x-chimerafx-tool';

  /**
   * Sizes in px, the same as the Chain CSS (tests/ui-passes.test.mjs checks both): the column
   * heads' row, a pass row, the gap between rows, the table's top and bottom padding, the room
   * under the table for a horizontal scrollbar and the footer's top border.
   */
  var SIZE = Object.freeze({ head: 22, row: 52, gap: 4, top: 6, bottom: 2, bar: 6, border: 1 });
  CH.SIZE = SIZE;
  /** A chip's height at scale 1 (styles.css .chip): a row less its cell's 3 px padding and 1 px border above and below. */
  var CHIP_H = 44;
  /** The most a chip in the table grows with a taller row (1.5: 66 px tall, in a row of 74 px or more). */
  var CHIP_SCALE_MAX = 1.5;
  /** The automatic height takes at most this share of the window below the toolbar (whole rows). */
  var AUTO_SHARE = 0.3;
  /** A height of the user's own leaves the viewer at least this tall. */
  var MIN_VIEWER = 220;

  var HOME = LS.STAGES.filter(function (st) { return !st.any; });
  var TOP = LS.STAGES.filter(function (st) { return st.any; })[0] || { id: 'top', label: 'Top', any: true, description: '' };
  /** Grid column of home stage i: 1 is the pass column, 2 a gap, then stages and chevrons alternate. */
  function colOf(i) { return 3 + 2 * i; }

  var root = null, scrollEl, tableEl, headBand, passesEl = null, handle, strengthWrap, strengthWidget = null, strengthCompact = false;
  var colHeads = Object.create(null); // stage id -> its column head
  var lanes = Object.create(null);   // pass id -> { id, bg, cells: { stage: cell }, sig, row, name }
  var laneOrder = '';                // the pass ids top first, as the rows are in the DOM
  var topCell = null;                // the Top column: { el, list, hint, add, count, indicator, stage }
  var topSig = null;
  var renderedPassId = null;         // the active pass when the rows were last synced
  var currentLane = null;            // the row whose chips and "+" are in the Tab order
  var lastLane = null;               // the row the keyboard was in last (Left from Top goes back to it)
  var summaryQueue = Object.create(null);
  var summaryRaf = null;
  var errorToolId = null;            // the tool that made the last render fail, until the next frame
  var userH = null;                  // the user's own height (px), null: automatic
  var appliedH = 0;                  // the height the footer has now
  var chipS = 1;                     // the table chips' scale now (--chip-s on the table)
  var fitKey = null;                 // what that scale was last fitted across the footer for (syncChipScale)
  var fitScale = 1;                  // the scale fitted then
  var passesW = null;                // the pass column's width the user dragged to (px), null: the usual one
  var pendingPassesW;                // a CH.setPassesWidth before init
  var passesHandle = null;
  var pendingH;                      // a CH.setHeight before init

  // ---------------------------------------------------------------------------
  // Chips
  // ---------------------------------------------------------------------------
  function summaryOf(tool) {
    try { return LS.look.toolSummary(tool) || ''; } catch (e) { return ''; }
  }

  function chip(tool) {
    var def = S.def(tool);
    var name = def ? def.name : tool.type;
    var off = tool.enabled === false;
    var eye = h('button', { type: 'button', class: 'chip-btn chip-eye', tabindex: '-1', title: off ? 'Enable (E)' : 'Disable (E)', 'aria-label': off ? 'Enable ' + name : 'Disable ' + name },
      D.icon(off ? 'eyeOff' : 'eye', 13));
    var x = h('button', { type: 'button', class: 'chip-btn chip-x', tabindex: '-1', title: 'Remove (Delete)', 'aria-label': 'Remove ' + name }, D.icon('close', 13));
    var el = h('div', {
      class: ['chip', tool.id === S.selectedId && 'is-selected', off && 'is-disabled', tool.id === errorToolId && 'is-error'],
      draggable: 'true', tabindex: '-1', role: 'button',
      'data-id': tool.id, 'aria-pressed': tool.id === S.selectedId ? 'true' : 'false',
      title: def && def.description ? name + ' — ' + def.description : name
    },
    h('span', { class: 'chip-icon' }, D.toolIcon(def && def.icon, 16)),
    h('span', { class: 'chip-text' },
      h('span', { class: 'chip-name' }, name),
      h('span', { class: 'chip-sum' }, summaryOf(tool) || ' ')),
    h('span', { class: 'chip-btns' }, eye, x));
    eye.addEventListener('click', function (e) { e.stopPropagation(); S.toggleTool(tool.id); });
    x.addEventListener('click', function (e) { e.stopPropagation(); S.removeTool(tool.id); });
    el.addEventListener('click', function () { S.select(tool.id); S.emit('showControls'); });
    el.addEventListener('keydown', onStopKey);
    el.addEventListener('dragstart', onChipDragStart);
    el.addEventListener('dragend', onDragEnd);
    return el;
  }

  function chipEl(id) { return id && root ? D.$('.chip[data-id="' + id + '"]', root) : null; }
  function focusChip(id) {
    var el = chipEl(id);
    if (el) el.focus();
  }

  // ---------------------------------------------------------------------------
  // Keyboard: the stops of a row (chips and "+", or an empty cell's hint) and of Top
  // ---------------------------------------------------------------------------
  function cellStops(cell) {
    if (cell.el.classList.contains('is-empty')) return [cell.hint];
    var chips = D.$$('.chip', cell.list);
    return cell.stage.any ? chips : chips.concat([cell.add]);
  }
  /** The keyboard stops of pass `passId`'s row, cell by cell (null: Top's chips, or its hint). */
  function stopsOf(passId) {
    if (!passId) return topCell ? cellStops(topCell) : [];
    var lane = lanes[passId];
    if (!lane) return [];
    var out = [];
    HOME.forEach(function (st) { out = out.concat(cellStops(lane.cells[st.id])); });
    return out;
  }
  /** The pass whose row holds `el` (null for Top or outside the rows). */
  function laneOf(el) {
    var cell = el && el.closest ? el.closest('.zone') : null;
    return cell ? cell.getAttribute('data-pass') || null : null;
  }
  function rowIds() { return passRows().map(function (p) { return p.id; }); }

  /** Where Left / Right / Up / Down go from stop `el` (null: nowhere). */
  function nextStop(el, key) {
    var passId = laneOf(el), stops = stopsOf(passId), i = stops.indexOf(el);
    if (i < 0) return null;
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      var dir = key === 'ArrowRight' ? 1 : -1;
      if (stops[i + dir]) return stops[i + dir];
      if (passId && dir > 0) return stopsOf(null)[0] || null;           // past the row's end: Top
      if (!passId && dir < 0) {                                         // before Top: back to the row
        var back = stopsOf(lanes[lastLane] ? lastLane : (S.pass() ? S.pass().id : null));
        return back[back.length - 1] || null;
      }
      return null;
    }
    var down = key === 'ArrowDown';
    if (!passId) return stops[i + (down ? 1 : -1)] || null;              // Top: previous / next
    // The same stage of the row above / below, at the same place among its stops.
    var cell = el.closest('.zone'), stage = cell.getAttribute('data-stage');
    var at = cellStops(lanes[passId].cells[stage]).indexOf(el);
    var ids = rowIds(), r = ids.indexOf(passId) + (down ? 1 : -1);
    if (r < 0 || r >= ids.length || !lanes[ids[r]]) return null;
    var there = cellStops(lanes[ids[r]].cells[stage]);
    return there[Math.min(Math.max(at, 0), there.length - 1)] || null;
  }

  /** Keys on a chip, a cell's "+" or an empty cell's hint. */
  function onStopKey(e) {
    var el = e.currentTarget, k = e.key;
    var isChip = el.classList.contains('chip');
    var id = isChip ? el.getAttribute('data-id') : null;
    var tool = id ? S.getTool(id) : null;
    if (isChip && !tool) return;
    if (isChip && (k === 'Enter' || k === ' ')) {
      e.preventDefault();
      S.select(id);
      S.emit('showControls');
    } else if (isChip && (k === 'Delete' || k === 'Backspace')) {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      var stops = stopsOf(laneOf(el)), i = stops.indexOf(el);
      var next = stops[i + 1] && stops[i + 1].classList.contains('chip') ? stops[i + 1] : (stops[i - 1] || null);
      var nextId = next && next.classList.contains('chip') ? next.getAttribute('data-id') : null;
      var cellEl = el.closest('.zone');
      S.removeTool(id);
      if (nextId) focusChip(nextId);
      else if (cellEl) {
        var c = cellOf(cellEl), s = c ? cellStops(c) : [];
        if (s[0]) s[0].focus();
      }
    } else if (isChip && (k === 'e' || k === 'E') && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      S.toggleTool(id);
      focusChip(id);
    } else if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'ArrowUp' || k === 'ArrowDown') {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      if (e.altKey) { if (tool) moveByKeyboard(tool, k); return; }
      var to = nextStop(el, k);
      if (to) focusStop(to, laneOf(el));
    }
  }

  /**
   * Moves the keyboard to stop `to` (coming from row `fromLane`, null for Top): its row takes the
   * Tab order and it is scrolled into view. (focusin does the same, but not every engine sends it
   * while the window itself has no focus.)
   */
  function focusStop(to, fromLane) {
    if (fromLane) lastLane = fromLane;
    to.focus();
    var lane = laneOf(to);
    if (lane) { lastLane = lane; if (lane !== currentLane) syncTabs(lane); }
    revealChip(to);
  }

  /** The cell record of a cell element. */
  function cellOf(cellEl) {
    if (!cellEl) return null;
    if (topCell && cellEl === topCell.el) return topCell;
    var lane = lanes[cellEl.getAttribute('data-pass')];
    return lane ? lane.cells[cellEl.getAttribute('data-stage')] || null : null;
  }

  /**
   * Alt+Arrow on a chip. Left / Right: move within the stage, or hop to the nearest neighbouring
   * stage that allows the tool (Top included). Up / Down: to the same stage of the pass above /
   * below (a selected tool stays selected: its new pass becomes active); in Top, earlier / later.
   */
  function moveByKeyboard(tool, key) {
    var def = S.def(tool);
    if (!def) return;
    var vertical = key === 'ArrowUp' || key === 'ArrowDown';
    var dir = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1;
    if (vertical && tool.stage !== 'top') {
      var ps = LS.look.passesOf(S.look), from = S.passOfTool(tool.id);
      var to = ps[ps.indexOf(from) + (key === 'ArrowUp' ? 1 : -1)]; // look.passes runs bottom -> top
      if (to && S.moveTool(tool.id, tool.stage, S.indexInStage(tool), to.id) && S.selectedId === tool.id) S.select(tool.id);
      focusChip(tool.id);
      return;
    }
    var same = S.stageTools(tool.stage, tool.stage === 'top' ? null : (S.passOfTool(tool.id) || {}).id);
    var i = same.indexOf(tool);
    if ((dir < 0 && i > 0) || (dir > 0 && i < same.length - 1)) {
      S.moveTool(tool.id, tool.stage, i + dir);
    } else if (!vertical) {
      var si = LS.STAGE_INDEX[tool.stage] + dir;
      while (si >= 0 && si < LS.STAGES.length) {
        var sid = LS.STAGES[si].id;
        if (LS.stageAllows(def, sid)) {
          S.moveTool(tool.id, sid, dir > 0 ? 0 : undefined);
          break;
        }
        si += dir;
      }
    }
    focusChip(tool.id);
  }

  /** Tab order: the stops of one row (the row holding the keyboard, else the active pass's) and Top's. */
  function syncTabs(passId) {
    if (!root) return;
    var a = document.activeElement;
    var focused = a && root.contains(a) ? laneOf(a) : null;
    currentLane = passId && lanes[passId] ? passId : (focused || (S.pass() ? S.pass().id : null));
    Object.keys(lanes).forEach(function (id) {
      var on = id === currentLane, lane = lanes[id];
      HOME.forEach(function (st) {
        var c = lane.cells[st.id];
        D.$$('.chip', c.list).forEach(function (el) { el.tabIndex = on ? 0 : -1; });
        c.add.tabIndex = on ? 0 : -1;
        c.hint.tabIndex = on ? 0 : -1;
      });
    });
    if (topCell) D.$$('.chip', topCell.list).forEach(function (el) { el.tabIndex = 0; });
  }

  // ---------------------------------------------------------------------------
  // Drag & drop
  // ---------------------------------------------------------------------------
  function onChipDragStart(e) {
    var id = e.currentTarget.getAttribute('data-id');
    var tool = S.getTool(id), def = tool && S.def(tool);
    if (!tool || !def) { e.preventDefault(); return; }
    try {
      e.dataTransfer.effectAllowed = 'copyMove'; // Option/Alt at the drop duplicates (CH.isCopyDrag)
      e.dataTransfer.setData('text/plain', 'chimerafx-tool:' + id);
      e.dataTransfer.setData(DRAG_MIME, id);
    } catch (err) { /* some engines restrict custom types */ }
    var el = e.currentTarget;
    setTimeout(function () { el.classList.add('is-drag-source'); }, 0);
    S.setDrag({ kind: 'move', id: id, type: tool.type, stages: LS.allowedStages(def), name: def.name });
  }

  function onDragEnd(e) {
    if (e && e.currentTarget && e.currentTarget.classList) e.currentTarget.classList.remove('is-drag-source');
    if (root) D.$$('.is-drag-source', root).forEach(function (el) { el.classList.remove('is-drag-source'); });
    S.setDrag(null);
  }
  CH.endDrag = onDragEnd;

  /** True if a cell of `stage` takes the tool being dragged. Saved looks and passes (kinds 'look', 'pass') don't drop on cells. */
  function allowed(stage) {
    var d = S.drag;
    if (!isToolDrag(d)) return false;
    var def = d.type ? LS.getTool(d.type) : null;
    if (def) return LS.stageAllows(def, stage);
    return !!d.stages && d.stages.indexOf(stage) >= 0;
  }
  function isLookDrag(d) { return !!d && d.kind === 'look'; }
  /** A tool from the library (kind 'new') or a chip (kind 'move'): the only drags cells light up for. */
  function isToolDrag(d) { return !!d && d.kind !== 'look' && d.kind !== 'pass'; }

  /**
   * True when a chip drag duplicates instead of moving: Option (Alt on Windows) is held, as
   * Option/Alt-drag duplicates a layer or an effect in Photoshop. Read on every dragover and at
   * the drop (the key can change mid-drag) and kept on S.drag.copy, so the drop slot counts the
   * original, which stays; the strip gets is-copy-drag (the original stays undimmed).
   */
  CH.isCopyDrag = function (e) {
    var d = S.drag, move = !!d && d.kind === 'move';
    var copy = move && !!(e && e.altKey);
    if (move) d.copy = copy;
    if (root) root.classList.toggle('is-copy-drag', copy);
    return copy;
  };

  function dragChips(z) {
    var d = S.drag;
    // A moved chip leaves its place, so it doesn't count; a duplicated one (Option/Alt) stays.
    return D.$$('.chip', z.list).filter(function (c) { return !(d && d.kind === 'move' && !d.copy && c.getAttribute('data-id') === d.id); });
  }

  /** A row's cell: the insertion index among its chips (excluding the one being dragged) + the indicator's x. */
  function dropSlot(z, clientX) {
    var chips = dragChips(z);
    var box = z.el.getBoundingClientRect();
    var idx = chips.length, x;
    for (var i = 0; i < chips.length; i++) {
      var r = chips[i].getBoundingClientRect();
      if (clientX < r.left + r.width / 2) { idx = i; break; }
    }
    if (!chips.length) x = z.list.getBoundingClientRect().left - box.left + 2;
    else if (idx < chips.length) x = chips[idx].getBoundingClientRect().left - box.left - 4;
    else x = chips[chips.length - 1].getBoundingClientRect().right - box.left + 3;
    return { index: idx, x: x, y: null };
  }

  /**
   * Top: its chips run down a column, then on in the next one. The insertion index (column by
   * column) + the indicator: a line above the chip the tool goes before, or below the one it
   * follows in its column.
   */
  function dropSlotTop(z, clientX, clientY) {
    var chips = dragChips(z);
    var box = z.el.getBoundingClientRect();
    var idx = chips.length, below = false;
    for (var i = 0; i < chips.length; i++) {
      var r = chips[i].getBoundingClientRect();
      if (clientX < r.left) { idx = i; below = i > 0; break; }             // a column further right
      if (clientX < r.right && clientY < r.top + r.height / 2) { idx = i; break; }
    }
    var ref, y, x, w;
    if (!chips.length) {
      ref = z.list.getBoundingClientRect();
      return { index: 0, x: ref.left - box.left + 4, y: ref.top - box.top + 3, w: Math.max(0, ref.width - 8) };
    }
    if (idx < chips.length && !below) { ref = chips[idx].getBoundingClientRect(); y = ref.top - box.top - 3; }
    else { ref = chips[idx - 1].getBoundingClientRect(); y = ref.bottom - box.top + 1; }
    x = ref.left - box.left;
    w = ref.width;
    return { index: idx, x: x, y: y, w: w };
  }

  function allCells() {
    var out = topCell ? [topCell] : [];
    Object.keys(lanes).forEach(function (id) { HOME.forEach(function (st) { out.push(lanes[id].cells[st.id]); }); });
    return out;
  }

  function clearIndicators() {
    allCells().forEach(function (c) {
      c.el.classList.remove('is-drop-target');
      c.indicator.style.display = 'none';
    });
  }

  function bindCellDnD(z) {
    var sid = z.stage.id;
    z.el.addEventListener('dragenter', function (e) {
      if (S.drag && allowed(sid)) e.preventDefault();
    });
    z.el.addEventListener('dragover', function (e) {
      // Saved looks and passes aren't tools: the table (UI.passes) or Top's own handler takes them.
      if (!isToolDrag(S.drag)) return;
      if (!allowed(sid)) {
        try { e.dataTransfer.dropEffect = 'none'; } catch (err) { /* ignore */ }
        return;
      }
      e.preventDefault();
      var copy = CH.isCopyDrag(e);
      try { e.dataTransfer.dropEffect = S.drag.kind === 'move' && !copy ? 'move' : 'copy'; } catch (err) { /* ignore */ }
      var slot = z.stage.any ? dropSlotTop(z, e.clientX, e.clientY) : dropSlot(z, e.clientX);
      if (!z.el.classList.contains('is-drop-target')) { clearIndicators(); z.el.classList.add('is-drop-target'); }
      z.indicator.style.display = 'block';
      if (slot.y === null) z.indicator.style.transform = 'translateX(' + Math.round(slot.x) + 'px)';
      else {
        z.indicator.style.width = Math.round(slot.w) + 'px';
        z.indicator.style.transform = 'translate(' + Math.round(slot.x) + 'px, ' + Math.round(slot.y) + 'px)';
      }
    });
    z.el.addEventListener('dragleave', function (e) {
      if (e.relatedTarget && z.el.contains(e.relatedTarget)) return;
      z.el.classList.remove('is-drop-target');
      z.indicator.style.display = 'none';
    });
    z.el.addEventListener('drop', function (e) {
      var d = S.drag;
      if (!d || !allowed(sid)) return;
      e.preventDefault();
      e.stopPropagation();
      var copy = CH.isCopyDrag(e); // before the slot: a copy's slot counts the original
      var slot = z.stage.any ? dropSlotTop(z, e.clientX, e.clientY) : dropSlot(z, e.clientX);
      var passId = z.passId; // null: Top
      clearIndicators();
      S.setDrag(null);
      if (d.kind === 'move' && copy) {
        var dup = S.duplicateToolTo(d.id, sid, slot.index, passId);
        if (dup) focusChip(dup.id);
      } else if (d.kind === 'move') {
        S.moveTool(d.id, sid, slot.index, passId);
        S.select(d.id);
        focusChip(d.id);
      } else if (d.kind === 'new') {
        S.addTool(d.type, sid, slot.index, d.params, passId); // params: e.g. a library LUT's { lut: ref }
        S.emit('showControls');
      }
    });
  }

  function onDragState(d) {
    if (!root) return;
    // Only tool drags light up / dim the cells; a saved look or a pass (kinds 'look', 'pass') dims nothing.
    var tool = isToolDrag(d);
    root.classList.toggle('is-dragging', tool);
    root.classList.toggle('is-look-drag', isLookDrag(d));
    allCells().forEach(function (z) {
      var ok = tool && allowed(z.stage.id);
      z.el.classList.toggle('drop-allowed', ok);
      z.el.classList.toggle('drop-disallowed', tool && !ok);
    });
    if (!d) { clearIndicators(); setTopTarget(false); root.classList.remove('is-copy-drag'); }
  }

  // A saved look (from My Looks) dropped on Top is stacked on top of the passes
  // (UI.passes.dropLook); the pass column previews where it lands. Between the rows, the table
  // itself takes it (UI.passes binds the table: see CH.init).
  function isLookOver(e) { return isLookDrag(S.drag) || (!S.drag && !!UI.passes && UI.passes.isLookDrag(e)); }
  function setTopTarget(on) {
    if (!topCell || topCell.el.classList.contains('is-look-target') === on) return;
    topCell.el.classList.toggle('is-look-target', on);
    if (UI.passes && UI.passes.previewDrop) UI.passes.previewDrop(on);
  }
  function bindTopLookDrop() {
    var el = topCell.el;
    function over(e) {
      if (!isLookOver(e)) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = UI.passes && UI.passes.lookDropEffect ? UI.passes.lookDropEffect(e) : 'copy'; } catch (err) { /* ignore */ }
      setTopTarget(true);
    }
    el.addEventListener('dragenter', over);
    el.addEventListener('dragover', over);
    el.addEventListener('dragleave', function (e) {
      if (e.relatedTarget && el.contains(e.relatedTarget)) return;
      setTopTarget(false);
    });
    el.addEventListener('drop', function (e) {
      if (!isLookOver(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setTopTarget(false);
      if (UI.passes && UI.passes.dropLook) UI.passes.dropLook(e, null);
      else S.setDrag(null);
    });
  }

  // ---------------------------------------------------------------------------
  // "+" menus
  // ---------------------------------------------------------------------------
  /** The tools stage `sid` takes, by group; a pick adds it to pass `passId` (null: Top). */
  function openAddMenu(sid, anchor, passId) {
    var tools = LS.toolsForStage(sid);
    var groups = [], byGroup = Object.create(null);
    tools.forEach(function (def) {
      var g = def.group || 'Other';
      if (!byGroup[g]) { byGroup[g] = []; groups.push(g); }
      byGroup[g].push(def);
    });
    var items = [];
    groups.forEach(function (g, gi) {
      if (gi) items.push({ separator: true });
      items.push({ header: g });
      byGroup[g].forEach(function (def) {
        items.push({
          label: def.name, icon: D.toolIconKey(def.icon), title: def.description || '',
          onSelect: function () { S.addTool(def.type, sid, undefined, undefined, passId || null); S.emit('showControls'); }
        });
      });
    });
    if (!items.length) items.push({ label: 'No tools available for this stage', disabled: true });
    D.menu(anchor, items, { className: 'menu-tools' });
  }

  // ---------------------------------------------------------------------------
  // Cells
  // ---------------------------------------------------------------------------
  /** A cell: stage `st` of pass `passId` (a well in the table), or, without a pass, the Top column. */
  function makeCell(st, passId) {
    var any = !!st.any;
    var add = h('button', { type: 'button', class: 'zone-add', tabindex: '-1' }, D.icon('plus', 13));
    var hint = h('button', { type: 'button', class: 'zone-hint', tabindex: '-1' },
      h('span', { class: 'zone-hint-plus', 'aria-hidden': 'true' }, '+'),
      h('span', { class: 'zone-hint-text', 'aria-hidden': 'true' }, any ? ' drop any tool' : ' drop a tool'));
    var list = h('div', { class: 'zone-list' });
    var indicator = h('div', { class: 'drop-indicator' });
    var el = h('div', { class: 'zone is-empty' + (any ? ' zone-any' : ''), 'data-stage': st.id, role: 'group' });
    var cell = { el: el, list: list, hint: hint, add: add, indicator: indicator, stage: st, passId: passId || null, count: null };
    if (any) {
      // Top runs after the strength blend: a tag in its head says it stays at 100% (the
      // explanation is also there for screen readers, not only in the tooltip).
      var tag = h('span', { class: 'zone-tag', title: 'Applied after Strength, at full strength' },
        '100%', h('span', { class: 'chain-vh' }, ', applied at full strength, after Strength'));
      cell.count = h('span', { class: 'zone-count' });
      add.tabIndex = 0;
      add.title = 'Add a tool to ' + st.label;
      add.setAttribute('aria-label', 'Add a tool to ' + st.label);
      hint.title = st.label + ' — drop any tool here';
      hint.setAttribute('aria-label', 'Add a tool to ' + st.label);
      hint.tabIndex = 0;
      el.setAttribute('aria-label', st.label + ': applied after every pass, at full strength');
      el.title = st.description || '';
      el.appendChild(h('div', { class: 'zone-head' },
        h('span', { class: 'zone-icon' }, D.icon(st.id, 14)),
        h('span', { class: 'zone-label' }, st.label), tag, cell.count, add));
      list.appendChild(hint);
    } else {
      list.appendChild(add);
      list.appendChild(hint);
      el.addEventListener('click', function (e) {
        if (e.target && e.target.closest && e.target.closest('.chip, button')) return;
        S.selectPass(passId);
      });
    }
    el.appendChild(list);
    el.appendChild(indicator);
    add.addEventListener('click', function (e) { e.stopPropagation(); openAddMenu(st.id, add, passId); });
    hint.addEventListener('click', function (e) { e.stopPropagation(); openAddMenu(st.id, any ? add : hint, passId); });
    if (!any) {
      add.addEventListener('keydown', onStopKey);
      hint.addEventListener('keydown', onStopKey);
    } else hint.addEventListener('keydown', onStopKey);
    bindCellDnD(cell);
    return cell;
  }

  /** A row's cells say which pass and stage they are (screen readers, tooltips). */
  function labelCell(c, name) {
    var st = c.stage;
    c.el.setAttribute('aria-label', st.label + ' · ' + name);
    c.el.title = st.label + ' · ' + name;
    c.add.title = 'Add a tool to ' + st.label;
    c.add.setAttribute('aria-label', 'Add a tool to ' + st.label + ' in ' + name);
    c.hint.title = st.label + ' — drop a tool here';
    c.hint.setAttribute('aria-label', 'Add a tool to ' + st.label + ' in ' + name);
  }

  /** Puts `items` (tools of the cell's stage) into cell `c` as chips. */
  function fillCell(c, items) {
    D.$$('.chip', c.list).forEach(D.remove);
    var before = c.stage.any ? c.hint : c.add;
    items.forEach(function (t) { c.list.insertBefore(chip(t), before); });
    c.el.classList.toggle('is-empty', !items.length);
    if (c.count) c.count.textContent = items.length ? String(items.length) : '';
  }

  /** The summaries of a cell's chips, for rows that keep their chips (an undo can change params). */
  function refreshSummaries(c) {
    D.$$('.chip', c.list).forEach(function (el) {
      var tool = S.getTool(el.getAttribute('data-id')), sum = el.querySelector('.chip-sum');
      var text = tool ? summaryOf(tool) || ' ' : ' ';
      if (sum && sum.textContent !== text) sum.textContent = text;
    });
  }

  function makeLane(pass) {
    var id = pass.id;
    var lane = { id: id, bg: h('div', { class: 'lane', 'data-pass': id, 'aria-hidden': 'true' }), cells: Object.create(null), sig: null, row: -1, name: null };
    lane.bg.addEventListener('click', function () { S.selectPass(id); });
    HOME.forEach(function (st, i) {
      var c = makeCell(st, id);
      c.el.setAttribute('data-pass', id);
      c.el.style.gridColumn = String(colOf(i));
      lane.cells[st.id] = c;
    });
    lanes[id] = lane;
    return lane;
  }
  function laneEls(lane) { return [lane.bg].concat(HOME.map(function (st) { return lane.cells[st.id].el; })); }
  function dropLane(id) {
    laneEls(lanes[id]).forEach(D.remove);
    delete lanes[id];
  }

  function toolSig(tools) {
    return tools.map(function (t) { return t.id + ':' + t.type + ':' + t.stage + (t.enabled === false ? ':0' : ':1'); }).join('|');
  }

  /** The look's passes as the rows show them: top pass first. */
  function passRows() { return S.look ? LS.look.passesOf(S.look).slice().reverse() : []; }

  /** The active row is tinted and shows its hints in full; a hidden pass dims its chips. */
  function syncLane(lane, p, activeId) {
    var on = p.id === activeId, hidden = p.enabled === false, name = p.name || 'Pass';
    lane.bg.classList.toggle('is-on', on);
    lane.bg.classList.toggle('is-muted', hidden);
    HOME.forEach(function (st) {
      var c = lane.cells[st.id];
      c.el.classList.toggle('is-active', on);
      c.el.classList.toggle('is-muted', hidden);
      if (lane.name !== name) labelCell(c, name);
    });
    lane.name = name;
  }
  function syncLanes() {
    var active = S.pass(), activeId = active ? active.id : null;
    passRows().forEach(function (p) { if (lanes[p.id]) syncLane(lanes[p.id], p, activeId); });
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------
  /**
   * Scrolls the table so `el` is fully visible, 8 px clear of the sticky pass column on the left
   * and 4 px under the sticky column heads (axis 'x', 'y', or both).
   */
  function revealIn(el, axis) {
    if (!scrollEl || !el || !scrollEl.contains(el)) return;
    var box = scrollEl.getBoundingClientRect(), r = el.getBoundingClientRect();
    if (!r.width && !r.height) return; // not laid out (hidden): nothing to show
    if (axis !== 'y') {
      var left = (passesEl ? Math.max(box.left, passesEl.getBoundingClientRect().right) : box.left) + 8;
      var right = box.right - 8, dx = 0;
      if (r.right > right) dx = r.right - right;
      if (r.left - dx < left) dx = r.left - left; // never past the left edge
      if (dx) scrollEl.scrollLeft += dx > 0 ? Math.ceil(dx) : Math.floor(dx);
    }
    if (axis !== 'x') {
      var top = (headBand ? Math.max(box.top, headBand.getBoundingClientRect().bottom) : box.top) + 4;
      var bottom = box.bottom - SIZE.bar - 2, dy = 0;
      if (r.bottom > bottom) dy = r.bottom - bottom;
      if (r.top - dy < top) dy = r.top - top;
      if (dy) scrollEl.scrollTop += dy > 0 ? Math.ceil(dy) : Math.floor(dy);
    }
  }
  /** Top's chips scroll inside its own list (its head is always in view). */
  function revealInTop(el) {
    var list = topCell.list;
    var br = list.getBoundingClientRect(), r = el.getBoundingClientRect();
    if (!r.width && !r.height) return;
    var left = br.left + 4, right = br.right - 4, d = 0;
    if (r.right > right) d = r.right - right;
    if (r.left - d < left) d = r.left - left;
    if (d) list.scrollLeft += d > 0 ? Math.ceil(d) : Math.floor(d);
  }
  /** Scrolls chip (or "+", hint) `el` and its focus ring fully into view: in the table, or in Top's list. */
  function revealChip(el) {
    if (!el || !root || !root.contains(el)) return;
    if (topCell && topCell.el.contains(el)) {
      if (topCell.list.contains(el)) revealInTop(el);
      return;
    }
    revealIn(el, 'both');
  }
  CH.revealChip = revealChip;
  /** Scrolls the table vertically so `el` (a pass card, a row) is in view under the column heads. */
  CH.revealRow = function (el) { revealIn(el, 'y'); };
  function revealSelected() {
    var sel = chipEl(S.selectedId);
    if (sel) revealChip(sel);
  }
  function revealActive() {
    var p = S.pass(), lane = p ? lanes[p.id] : null;
    if (lane) revealIn(lane.bg, 'y');
  }

  /**
   * Builds the rows (one per pass, top first) and Top. Rows are kept per pass: a row's chips are
   * rebuilt only when its tools changed. scroll: 'reset' (a loaded look: the table starts at its
   * top left), 'keep' (undo / redo: it stays); by default the active pass's row is scrolled into
   * view when the active pass changed. After a reset or keep, the selected chip is revealed.
   */
  function renderAll(scroll) {
    if (!tableEl || !S.look) return;
    var rows = passRows(), active = S.pass(), activeId = active ? active.id : null;
    var a = document.activeElement;
    var hadEl = a && root.contains(a) ? a : null;
    var hadChip = hadEl && hadEl.classList && hadEl.classList.contains('chip') ? hadEl.getAttribute('data-id') : null;
    tableEl.style.setProperty('--rows', String(Math.max(1, rows.length)));
    var keep = Object.create(null);
    rows.forEach(function (p) { keep[p.id] = true; });
    Object.keys(lanes).forEach(function (id) { if (!keep[id]) dropLane(id); });
    var order = rows.map(function (p) { return p.id; }).join(',');
    var reorder = order !== laneOrder;
    rows.forEach(function (p, r) {
      var lane = lanes[p.id] || makeLane(p);
      if (lane.row !== r) {
        lane.row = r;
        laneEls(lane).forEach(function (el) { el.style.gridRow = String(r + 2); });
      }
      // The rows stay in the DOM in their visual order (screen readers, Tab).
      if (reorder) laneEls(lane).forEach(function (el) { tableEl.appendChild(el); });
      var tools = LS.look.passTools(p), sig = toolSig(tools);
      if (sig !== lane.sig) {
        lane.sig = sig;
        HOME.forEach(function (st) { fillCell(lane.cells[st.id], tools.filter(function (t) { return t.stage === st.id; })); });
      } else HOME.forEach(function (st) { refreshSummaries(lane.cells[st.id]); });
      syncLane(lane, p, activeId);
    });
    laneOrder = order;
    // A stage no pass uses: on narrow windows its head is only its icon (the name in the tooltip).
    HOME.forEach(function (st) {
      var used = rows.some(function (p) { return !lanes[p.id].cells[st.id].el.classList.contains('is-empty'); });
      if (colHeads[st.id]) colHeads[st.id].classList.toggle('is-empty', !used);
    });
    var top = LS.look.topTools(S.look), tsig = toolSig(top);
    if (tsig !== topSig) { topSig = tsig; fillCell(topCell, top); syncTopGrid(); } else refreshSummaries(topCell);
    root.classList.toggle('is-empty-look', !LS.look.allTools(S.look).length);
    var prev = renderedPassId;
    renderedPassId = activeId;
    syncTabs(null);
    syncHeight();
    if (hadEl && document.activeElement !== hadEl) {
      if (hadChip) focusChip(hadChip);
      else if (root.contains(hadEl)) hadEl.focus();
    }
    if (scroll === 'reset') { scrollEl.scrollLeft = 0; scrollEl.scrollTop = 0; }
    if (scroll === 'reset' || (scroll !== 'keep' && renderedPassId !== prev)) revealActive();
    if (scroll === 'reset' || scroll === 'keep') revealSelected();
  }
  CH.render = renderAll;

  function updateSelection() {
    if (!root) return;
    D.$$('.chip', root).forEach(function (el) {
      var on = el.getAttribute('data-id') === S.selectedId;
      el.classList.toggle('is-selected', on);
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    revealSelected();
  }

  function flushSummaries() {
    summaryRaf = null;
    Object.keys(summaryQueue).forEach(function (id) {
      var el = D.$('.chip[data-id="' + id + '"] .chip-sum', root);
      var tool = S.getTool(id);
      if (el && tool) el.textContent = summaryOf(tool) || ' ';
    });
    summaryQueue = Object.create(null);
  }

  function onLook(e) {
    if (!e) return;
    if (e.kind === 'params') {
      if (e.toolId) {
        summaryQueue[e.toolId] = true;
        if (summaryRaf === null) summaryRaf = D.raf(flushSummaries);
      }
      return;
    }
    // Pass settings (name, opacity, blend…) don't change the chips; a hidden pass dims its row.
    if (e.kind === 'pass') { syncLanes(); return; }
    if (e.kind === 'strength' || e.kind === 'replace') syncStrength(e);
    if (e.kind === 'meta' || e.kind === 'strength') return;
    // A loaded look starts at the top left; undo / redo keep the place.
    renderAll(e.kind === 'replace' ? (e.source === 'history' ? 'keep' : 'reset') : undefined);
  }

  // The active pass changed: its row lights up, takes the Tab order and is scrolled into view.
  function onPass() {
    var p = S.pass(), id = p ? p.id : null;
    syncLanes();
    syncTabs(null);
    if (id !== renderedPassId) { renderedPassId = id; revealActive(); }
  }

  // ---------------------------------------------------------------------------
  // Height: automatic, or the user's own (the handle on the footer's top edge)
  // ---------------------------------------------------------------------------
  function viewH() { var v = window.innerHeight; return v > 0 ? v : 900; }
  function toolbarH(vh) { return vh <= 760 ? 46 : 52; } // --toolbar-h (46 px on windows 760 px tall or less)
  var BASE = SIZE.border + SIZE.top + SIZE.head + SIZE.bottom + SIZE.bar, PITCH = SIZE.gap + SIZE.row;

  /** The footer height (px) that shows `rows` pass rows in full. */
  CH.heightFor = function (rows) { return BASE + Math.max(1, rows | 0) * PITCH; };
  /**
   * The automatic footer height for `n` passes in a window `vh` px tall: every row, up to
   * AUTO_SHARE of the window below the toolbar in whole rows (at least one); more rows scroll.
   */
  CH.autoHeight = function (n, vh) {
    vh = vh > 0 ? vh : 900;
    var fit = Math.max(1, Math.floor(((vh - toolbarH(vh)) * AUTO_SHARE - BASE) / PITCH));
    return CH.heightFor(Math.min(Math.max(1, n | 0), fit));
  };
  /** The heights the user's own is kept between: one row … the window minus the toolbar and MIN_VIEWER. */
  CH.heightRange = function (vh) {
    vh = vh > 0 ? vh : 900;
    var min = CH.heightFor(1);
    return { min: min, max: Math.max(min, vh - toolbarH(vh) - MIN_VIEWER) };
  };

  /**
   * Top's grid: as many 44 px rows as its well holds at the footer's height (its well is the
   * footer minus the border, Top's 6 px top padding, its head, a gap and 8 px under it, minus the
   * well's own border and padding), and the columns its chips need. Set explicitly (--top-rows,
   * --top-cols): engines size a grid that fills by column before they know its height, and would
   * keep room for a column per chip.
   */
  function syncTopGrid() {
    if (!topCell) return;
    var well = appliedH - (SIZE.border + SIZE.top + SIZE.head + SIZE.gap + SIZE.bottom + SIZE.bar) - 8;
    var rows = Math.max(1, Math.floor((well + SIZE.gap) / (44 + SIZE.gap)));
    var n = D.$$('.chip', topCell.list).length;
    topCell.el.style.setProperty('--top-rows', String(rows));
    topCell.el.style.setProperty('--top-cols', String(Math.max(1, Math.ceil(n / rows))));
  }

  // ---------------------------------------------------------------------------
  // Chips grow with their row
  // ---------------------------------------------------------------------------
  /**
   * The scale a footer `footerH` px tall holding `n` pass rows gives the chips in the table: a
   * chip fills its row less the cell's padding and border (44 px in a row of 52), 1 while the rows
   * are at their minimum (or scroll), at most CHIP_SCALE_MAX. Rounded down to 1/1000, so a chip
   * never makes its row taller than its share of the footer.
   */
  CH.chipScale = function (footerH, n) {
    n = Math.max(1, n | 0);
    var row = (Number(footerH) - BASE - n * SIZE.gap) / n;
    if (!(row > SIZE.row)) return 1;
    var s = Math.min(CHIP_SCALE_MAX, (row - (SIZE.row - CHIP_H)) / CHIP_H);
    return Math.max(1, Math.floor(s * 1000) / 1000);
  };
  /** The table chips' scale now (1: their usual 44 px). */
  CH.chipScaleNow = function () { return chipS; };

  function writeChipScale(s) {
    var st = tableEl && tableEl.style;
    if (!st || !st.setProperty) return;
    if (s === 1) { if (st.removeProperty) st.removeProperty('--chip-s'); else st.setProperty('--chip-s', '1'); }
    else st.setProperty('--chip-s', String(s));
  }
  /**
   * A hidden copy of the table (.is-probe: every column at its narrowest) for measuring:
   * width(s) → its width (px) at chip scale s, past which the table scrolls sideways; remove()
   * when done. The table on screen is never laid out at that width and back (its scroll position
   * and what is drawn stay put), and the copy skips laying out what can't change its width.
   */
  function tableProbe() {
    var probe = tableEl.cloneNode(true);
    probe.classList.add('is-probe');
    probe.setAttribute('aria-hidden', 'true');
    D.$$('[id]', probe).forEach(function (el) { el.removeAttribute('id'); });
    scrollEl.appendChild(probe);
    return {
      width: function (s) { probe.style.setProperty('--chip-s', String(s)); return probe.offsetWidth; },
      remove: function () { if (probe.parentNode) probe.parentNode.removeChild(probe); }
    };
  }
  /** What the fitted scale depends on besides the scale the rows want: a render that changes none (a param's new value) keeps it. */
  function fitKeyNow(want) {
    var parts = [want, appliedH, root.clientWidth, window.innerWidth <= 1279 ? 'narrow' : 'wide', passesWidthNow(), passesEl ? passesEl.className : '', topSig, laneOrder];
    Object.keys(lanes).forEach(function (id) { parts.push(id + '=' + lanes[id].sig); });
    return parts.join('|');
  }
  /**
   * Sets --chip-s on the table: the scale the rows' height gives (CH.chipScale), taken down to
   * what still fits across the footer without scrolling sideways (as much as fits between 1 and
   * that: the table's narrowest width grows in step with the chips); a table that scrolls
   * sideways at 1 keeps 1. The room is measured with Top at its own width (the table's column
   * flexes from 0 for the measure), so it doesn't depend on the chips' scale. Measured again only
   * when something it depends on changed (fitKeyNow).
   */
  function syncChipScale() {
    if (!root || !tableEl || !scrollEl) return;
    var n = S.look ? LS.look.passesOf(S.look).length : 1;
    var want = CH.chipScale(appliedH, n), s = 1;
    if (want > 1 && scrollEl.clientWidth > 0 && scrollEl.style) {
      var key = fitKeyNow(want);
      if (key === fitKey) s = fitScale;
      else {
        var left = scrollEl.scrollLeft, top = scrollEl.scrollTop;
        scrollEl.style.flexBasis = '0px';
        var room = scrollEl.clientWidth;
        scrollEl.style.flexBasis = '';
        var probe = tableProbe();
        var wide = probe.width(want);
        if (wide <= room) s = want;
        else {
          var base = probe.width(1);
          if (base < room && wide > base) s = Math.max(1, Math.floor((1 + (want - 1) * (room - base) / (wide - base)) * 1000) / 1000);
        }
        probe.remove();
        fitKey = key;
        fitScale = s;
        if (scrollEl.scrollLeft !== left) scrollEl.scrollLeft = left;
        if (scrollEl.scrollTop !== top) scrollEl.scrollTop = top;
      }
    }
    if (s !== chipS) writeChipScale(s);
    chipS = s;
  }

  function syncHeight() {
    if (!root) return;
    var vh = viewH(), n = S.look ? LS.look.passesOf(S.look).length : 1, px;
    var rg = CH.heightRange(vh);
    if (userH !== null) px = D.clamp(Math.round(userH), rg.min, rg.max);
    else px = CH.autoHeight(n, vh);
    var moved = px !== appliedH;
    if (moved) {
      appliedH = px;
      var de = document.documentElement;
      if (de && de.style && de.style.setProperty) de.style.setProperty('--chain-h', px + 'px');
      syncTopGrid();
    }
    syncChipScale(); // the chips follow the rows' height (and the chips there are now)
    if (moved) revealActive(); // a shorter footer (window, handle) keeps the active row in view
    if (handle) {
      var rows = Math.max(1, Math.floor((px - BASE) / PITCH));
      handle.setAttribute('aria-valuemin', String(rg.min));
      handle.setAttribute('aria-valuemax', String(rg.max));
      handle.setAttribute('aria-valuenow', String(px));
      handle.setAttribute('aria-valuetext', (userH === null ? 'Automatic: ' : '') + rows + (rows === 1 ? ' row' : ' rows') + ' of passes');
    }
  }

  /** Sets the user's own height (px; null: automatic). `save`: the user did it (90-app keeps it). */
  function setUserHeight(px, save) {
    var v = px === null || px === undefined || !isFinite(Number(px)) ? null : Math.round(Number(px));
    var changed = v !== userH;
    userH = v;
    if (root) {
      root.classList.toggle('has-user-height', v !== null);
      syncHeight();
    }
    if (save && changed) S.emit('chainHeight', { height: userH });
  }
  /** Gives back a height the user set before (90-app, from the settings): px, or null for automatic. */
  CH.setHeight = function (px) {
    if (!root) { pendingH = px; return; }
    setUserHeight(px, false);
  };
  /** { height: the footer's height now (px), user: the user's own height or null (automatic) }. */
  CH.height = function () { return { height: appliedH, user: userH }; };

  function bindResize() {
    var drag = null;
    handle.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      drag = { y: e.clientY, h: appliedH, before: userH, moved: false };
      try { handle.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      root.classList.add('is-resizing');
    });
    handle.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var dy = drag.y - e.clientY;
      if (!drag.moved && Math.abs(dy) < 2) return;
      drag.moved = true;
      var rg = CH.heightRange(viewH());
      setUserHeight(D.clamp(drag.h + dy, rg.min, rg.max), false);
    });
    function end() {
      if (!drag) return;
      var d = drag;
      drag = null;
      root.classList.remove('is-resizing');
      if (d.moved && userH !== d.before) S.emit('chainHeight', { height: userH });
    }
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    handle.addEventListener('lostpointercapture', end);
    handle.addEventListener('dblclick', function (e) { e.preventDefault(); setUserHeight(null, true); });
    handle.addEventListener('keydown', function (e) {
      var k = e.key, rg = CH.heightRange(viewH()), next;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (k === 'ArrowUp' || k === 'ArrowRight') next = appliedH + PITCH;
      else if (k === 'ArrowDown' || k === 'ArrowLeft') next = appliedH - PITCH;
      else if (k === 'Home') next = rg.min;
      else if (k === 'End') next = rg.max;
      else if (k === 'Enter') { e.preventDefault(); setUserHeight(null, true); return; }
      else return;
      e.preventDefault();
      setUserHeight(D.clamp(next, rg.min, rg.max), true);
    });
  }

  // ---------------------------------------------------------------------------
  // The pass column's width: the handle on its right edge
  // ---------------------------------------------------------------------------
  /**
   * The widths (px) the pass column can be dragged to, without the 44 px the "Baked" tag adds.
   * Its usual width is the stylesheet's: 280 px, 264 at 1279 px and below.
   */
  var PASSES_W = Object.freeze({ min: 224, max: 480 });
  CH.PASSES_W = PASSES_W;
  function passesWidthNow() {
    if (passesW !== null) return passesW;
    var vw = window.innerWidth;
    return vw > 0 && vw <= 1279 ? 264 : 280;
  }
  /** Sets the pass column's width (px; null: the usual one) as --passes-w on the footer. */
  function setPassesWidth(px) {
    passesW = px === null || px === undefined || !isFinite(Number(px)) ? null : Math.round(D.clamp(Number(px), PASSES_W.min, PASSES_W.max));
    var st = root && root.style;
    if (st && st.setProperty) {
      if (passesW === null) { if (st.removeProperty) st.removeProperty('--passes-w'); }
      else st.setProperty('--passes-w', passesW + 'px');
    }
    if (passesHandle) passesHandle.sync();
    syncChipScale(); // the chips' room changed
  }
  /** Gives back a width the user set before (90-app, from the settings): px, or null for the usual one. */
  CH.setPassesWidth = function (px) {
    if (!root) { pendingPassesW = px; return; }
    setPassesWidth(px);
  };
  /** { width: the pass column's width now (px, without the "Baked" tag), user: the user's own or null }. */
  CH.passesWidth = function () { return { width: passesWidthNow(), user: passesW }; };

  function bindPassesResize() {
    var el = h('div', {
      class: 'passes-resize', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': 'Width of the passes column',
      title: 'Drag to resize · double-click: the usual width'
    });
    passesEl.appendChild(el); // 72-passes re-renders its list only: the handle stays
    passesHandle = D.resizer(el, {
      axis: 'x', sign: 1, step: 16,
      get: passesWidthNow,
      range: function () { return { min: PASSES_W.min, max: PASSES_W.max }; },
      set: function (px, final) {
        setPassesWidth(px);
        if (final) S.emit('passesWidth', { width: passesW }); // 90-app keeps it
      },
      onStart: function () { root.classList.add('is-resizing-passes'); },
      onEnd: function () { root.classList.remove('is-resizing-passes'); }
    });
  }

  // ---------------------------------------------------------------------------
  // Strength (in the pass column's head; a column of its own without the pass panel)
  // ---------------------------------------------------------------------------
  function syncStrength(e) {
    if (!strengthWidget || (e && e.source === 'chain')) return;
    try { strengthWidget.setValue(S.look.strength); } catch (err) { /* ignore */ }
  }

  function buildStrength() {
    var W = UI.widgets;
    var onInput = function (v, info) { S.setStrength(v, { final: !!(info && info.final), source: 'chain' }); };
    if (W && W.slider) {
      try {
        strengthWidget = W.slider({
          label: 'Strength', min: 0, max: 1, step: 0.01, value: S.look.strength, defaultValue: 1, compact: strengthCompact,
          display: 'percent', hint: 'Fades every pass together, like layer opacity in Photoshop. Top stays at 100%.',
          onInput: onInput
        });
      } catch (e) { strengthWidget = null; if (window.console) console.error(e); }
    }
    if (!strengthWidget || !strengthWidget.el) {
      var range = h('input', { type: 'range', min: 0, max: 1, step: 0.01, value: S.look.strength });
      var out = h('span', { class: 'fb-out' }, Math.round(S.look.strength * 100) + '%');
      range.addEventListener('input', function () { out.textContent = Math.round(range.value * 100) + '%'; onInput(+range.value, { final: false }); });
      range.addEventListener('change', function () { onInput(+range.value, { final: true }); });
      strengthWidget = {
        el: h('label', { class: 'fb fb-number' }, h('span', { class: 'fb-label' }, 'Strength'), range, out),
        setValue: function (v) { range.value = v; out.textContent = Math.round(v * 100) + '%'; },
        destroy: function () {}
      };
    }
    D.empty(strengthWrap).appendChild(strengthWidget.el);
  }

  // ---------------------------------------------------------------------------
  // Init
  // ---------------------------------------------------------------------------
  CH.init = function (container) {
    root = container;
    root.classList.add('chain');
    handle = h('div', {
      class: 'chain-resize', role: 'separator', tabindex: '0', 'aria-orientation': 'horizontal', 'aria-label': 'Height of the passes',
      title: 'Drag to resize the passes · double-click: automatic height'
    });
    scrollEl = h('div', { class: 'chain-scroll' });
    tableEl = h('div', { class: 'chain-table' });
    // The pass panel (72-passes.js) is the table's first column: its head holds Strength, its
    // cards line up with the rows. It takes the drops between rows on the whole table.
    passesEl = h('div', { class: 'chain-passes' });
    tableEl.appendChild(passesEl);
    headBand = h('div', { class: 'chain-headband', 'aria-hidden': 'true' });
    tableEl.appendChild(headBand);
    HOME.forEach(function (st, i) {
      if (i > 0) tableEl.appendChild(h('div', { class: 'zone-arrow', 'aria-hidden': 'true', style: { gridColumn: String(colOf(i) - 1) } }, D.icon('chevronRight', 12)));
      colHeads[st.id] = tableEl.appendChild(h('div', { class: 'col-head', 'data-stage': st.id, title: st.label + (st.description ? ' — ' + st.description : ''), style: { gridColumn: String(colOf(i)) } },
        h('span', { class: 'zone-icon' }, D.icon(st.id, 14)),
        h('span', { class: 'zone-label' }, st.label)));
    });
    scrollEl.appendChild(tableEl);
    root.appendChild(handle);
    root.appendChild(scrollEl);
    // Top is not the next step of the light path: a hairline, then its column beside every row.
    root.appendChild(h('div', { class: 'zone-sep', 'aria-hidden': 'true' }));
    topCell = makeCell(TOP, null);
    root.appendChild(topCell.el);
    var slot = null;
    if (UI.passes && typeof UI.passes.init === 'function') {
      try {
        slot = UI.passes.init(passesEl, { area: tableEl, scroller: scrollEl, reveal: CH.revealRow }) || null;
      } catch (e) { slot = null; if (window.console) console.error('[ChimeraFX] the pass panel failed to start:', e); }
    }
    if (!slot) { D.remove(passesEl); passesEl = null; }
    else bindPassesResize();
    if (pendingPassesW !== undefined) { var pw = pendingPassesW; pendingPassesW = undefined; setPassesWidth(pw); }
    // A chip, "+" or hint that takes the keyboard focus (Tab, arrows) is scrolled into view, and
    // its row takes the Tab order. Not on a pointer's focus: scrolling at pointerdown moves the
    // chip from under the pointer and the click misses it; the click selects the chip, and
    // selecting reveals it (updateSelection).
    var pointerFocus = false;
    root.addEventListener('pointerdown', function () {
      pointerFocus = true;
      setTimeout(function () { pointerFocus = false; }, 0);
    }, true);
    root.addEventListener('focusin', function (e) {
      var t = e.target;
      var c = t && t.closest ? t.closest('.chip, .zone-add, .zone-hint') : null;
      if (!c) return;
      var lane = laneOf(c);
      if (lane) { lastLane = lane; if (lane !== currentLane) syncTabs(lane); }
      if (!pointerFocus) revealChip(c);
    });
    // Shades under the sticky heads while the table is scrolled.
    var shade = D.rafThrottle(function () {
      root.classList.toggle('is-scrolled-x', scrollEl.scrollLeft > 0);
      root.classList.toggle('is-scrolled-y', scrollEl.scrollTop > 0);
    });
    scrollEl.addEventListener('scroll', shade);
    // Without the pass panel, Strength keeps a column of its own at the right.
    strengthCompact = !!slot;
    strengthWrap = slot || root.appendChild(h('div', { class: 'chain-strength' }));
    buildStrength();
    bindTopLookDrop();
    bindResize();
    // The chips' room changes with the footer's width (the window; in Photopea, its panels over
    // the Studio): fit their scale again. The footer's width doesn't depend on the chips.
    // The pass column's too: its "Baked" tag (72-passes) adds 44 px on a Strength, param or Apply
    // option change that doesn't render the table. --chip-s changes neither width (no loop).
    if (typeof window.ResizeObserver === 'function') {
      var footerW = -1, passesBoxW = -1;
      var ro = new window.ResizeObserver(function () {
        var w = root.clientWidth, pw = passesEl ? passesEl.offsetWidth : 0;
        if (w === footerW && pw === passesBoxW) return;
        footerW = w;
        passesBoxW = pw;
        syncChipScale();
      });
      ro.observe(root);
      if (passesEl) ro.observe(passesEl);
    }
    // The heads' type arriving late changes the table's narrowest width.
    if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function') {
      document.fonts.ready.then(function () { fitKey = null; syncChipScale(); }, function () {});
    }
    if (pendingH !== undefined) { userH = pendingH === null || !isFinite(Number(pendingH)) ? null : Math.round(Number(pendingH)); pendingH = undefined; }
    renderAll('reset');
    S.on('look', onLook);
    S.on('pass', onPass);
    S.on('select', updateSelection);
    S.on('drag', onDragState);
    // Flag the chip whose tool made the preview render fail; clear it on the next good frame.
    S.on('renderError', function (e) {
      errorToolId = e && e.toolId ? e.toolId : null;
      D.$$('.chip.is-error', root).forEach(function (c) { c.classList.remove('is-error'); });
      var bad = chipEl(errorToolId);
      if (bad) bad.classList.add('is-error');
    });
    S.on('frame', function () {
      errorToolId = null;
      D.$$('.chip.is-error', root).forEach(function (c) { c.classList.remove('is-error'); });
    });
    // A drag that ends outside any drop zone (or is cancelled) never fires 'drop'.
    document.addEventListener('dragend', function () { if (S.drag) S.setDrag(null); }, true);
    document.addEventListener('drop', function () { if (S.drag) setTimeout(function () { S.setDrag(null); }, 0); }, true);
    window.addEventListener('resize', D.debounce(syncHeight, 60));
  };
})(window.ChimeraFXUI, window.ChimeraFX);
