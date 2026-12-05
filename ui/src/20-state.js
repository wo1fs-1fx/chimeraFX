/*
 * ChimeraFX Studio — application state (UI.state).
 *
 * Holds the current look (ChimeraFX.look model, format v2: passes bottom -> top plus one
 * global Top group), the ACTIVE PASS (the pass the chain strip shows, where new tools go),
 * the selected tool (always in the active pass or in Top), view settings and an undo/redo
 * history of look snapshots. Every change goes through a command here, which records
 * history and emits an event:
 *
 *   'look'        { kind: 'params'|'toggle'|'structure'|'replace'|'strength'|'meta'|'pass', toolId, passId, key, keys, final, source, op }
 *                 kind 'structure' ops: 'add' 'remove' 'move' 'duplicate' (tools; passId = the
 *                 tool's pass, null in Top) and 'addPass' 'addLook' (+ passIds) 'removePass'
 *                 'movePass' (+ from, to) 'duplicatePass' (+ sourceId) (passes)
 *                 kind 'pass': a pass setting changed; keys from 'name' 'enabled' 'opacity'
 *                 'blend' 'source' (non-final while an opacity drag is in progress)
 *   'pass'        { id }                           the active pass changed (after the 'look' event)
 *   'select'      { id }
 *   'history'     { canUndo, canRedo, undoLabel, redoLabel }
 *   'view'        { mode, hold }                 Before / Split / After (+ "\" hold)
 *   'zoomRequest' 'fit' | 1 | 'in' | 'out' | number   (handled by the viewer)
 *   'zoom'        { zoom, fit, percent }           (reported by the viewer)
 *   'image'       { width, height, name, ... }     (emitted by the renderer)
 *   'frame'       rendered preview frame          (emitted by the renderer)
 *   'drag'        HTML5 drag payload or null      (library/chain drag & drop)
 *   'showControls' / 'showTools'                 right panel tab requests
 *
 * Continuous edits (slider drags, pass opacity drags) are coalesced into one undo step:
 * the first non-final edit snapshots the look, further edits of the same param merge
 * until a short pause after the final one. A step whose edits leave the look as it was
 * (a gesture that ends where it began, a toggle undone within the merge window, an edit
 * that sets what is already there) is dropped again. Snapshots also keep the selection and
 * the active pass, so undo/redo return to the pass that was being edited.
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom;
  var S = UI.state = {
    look: null,
    selectedId: null,
    activePassId: null,
    viewMode: 'after',
    holdBefore: false,
    zoomInfo: { zoom: 1, fit: true, percent: 100 },
    image: null,
    info: null,
    settings: {},
    drag: null
  };

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------
  var listeners = Object.create(null);
  S.on = function (ev, fn) {
    (listeners[ev] = listeners[ev] || []).push(fn);
    return function () { S.off(ev, fn); };
  };
  S.off = function (ev, fn) {
    var l = listeners[ev];
    if (!l) return;
    var i = l.indexOf(fn);
    if (i >= 0) l.splice(i, 1);
  };
  S.emit = function (ev, data) {
    var l = listeners[ev];
    if (!l) return;
    l.slice().forEach(function (fn) {
      try { fn(data); } catch (e) { if (window.console) console.error('[ChimeraFX] "' + ev + '" listener failed:', e); }
    });
  };

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------
  /** Structural deep clone of plain data; strings and typed arrays are shared (immutable by convention). */
  function clone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (ArrayBuffer.isView(v)) return v;
    var i;
    if (Array.isArray(v)) {
      var a = new Array(v.length);
      for (i = 0; i < v.length; i++) a[i] = clone(v[i]);
      return a;
    }
    var o = {};
    for (var k in v) if (Object.prototype.hasOwnProperty.call(v, k)) o[k] = clone(v[k]);
    return o;
  }
  S.clone = clone;

  /** A tool of the look by id: in any pass or in the Top group. */
  S.getTool = function (id) { return id && S.look ? LS.look.findTool(S.look, id) : null; };
  S.selectedTool = function () { return S.getTool(S.selectedId); };
  /** A pass of the look by id (null if unknown). */
  S.getPass = function (id) { return id && S.look ? LS.look.findPass(S.look, id) : null; };
  /** The active pass: the one the chain strip shows and new tools go to (falls back to the bottom pass). */
  S.pass = function () {
    if (!S.look) return null;
    return S.getPass(S.activePassId) || LS.look.passesOf(S.look)[0] || null;
  };
  /** The pass that holds tool `id` (null for a tool in the Top group or an unknown id). */
  S.passOfTool = function (id) { return id && S.look ? LS.look.passOfTool(S.look, id) : null; };
  S.def = function (toolOrType) {
    if (!toolOrType) return null;
    return LS.getTool(typeof toolOrType === 'string' ? toolOrType : toolOrType.type);
  };
  S.toolName = function (tool) { var d = S.def(tool); return d ? d.name : (tool && tool.type) || 'Tool'; };
  S.stageLabel = function (id) {
    var st = (LS.STAGES || []).filter(function (s) { return s.id === id; })[0];
    return st ? st.label : id;
  };
  /**
   * Tools of one stage, in chain order: the Top group's tools for 'top', otherwise that stage
   * of pass `passId` (default: the active pass).
   */
  S.stageTools = function (stage, passId) {
    if (!S.look) return [];
    if (stage === 'top') return LS.look.topTools(S.look);
    var pass = passId ? S.getPass(passId) : S.pass();
    return LS.look.passTools(pass).filter(function (t) { return t.stage === stage; });
  };
  /** Position of a tool among the tools of its stage, in its own pass (or the Top group). */
  S.indexInStage = function (tool) {
    if (!tool || !S.look) return -1;
    var p = tool.stage === 'top' ? null : S.passOfTool(tool.id);
    return S.stageTools(tool.stage, p ? p.id : null).indexOf(tool);
  };

  function findSpec(def, key) {
    for (var i = 0; i < def.params.length; i++) if (def.params[i].key === key) return def.params[i];
    return null;
  }
  S.findSpec = findSpec;

  /** Evaluates a param's showIf condition ({ key, equals | notEquals | in }) against params. */
  S.paramVisible = function (spec, params) {
    var c = spec && spec.showIf;
    if (!c || !c.key) return true;
    var v = params ? params[c.key] : undefined;
    if (Object.prototype.hasOwnProperty.call(c, 'equals')) return v === c.equals;
    if (Object.prototype.hasOwnProperty.call(c, 'notEquals')) return v !== c.notEquals;
    if (Array.isArray(c.in)) return c.in.indexOf(v) >= 0;
    return true;
  };

  /** Normalizes a single param value through the engine's schema rules. */
  function normalizeOne(spec, value) {
    var tmp = {};
    tmp[spec.key] = value;
    return LS.params.normalize({ params: [spec] }, tmp)[spec.key];
  }

  function cleanLook(input) {
    var res = LS.look.normalize(input);
    var src = typeof input === 'string' ? null : input;
    if (src && src.userLookId) res.look.userLookId = src.userLookId;
    return res;
  }
  S.cleanLook = cleanLook;

  // ---------------------------------------------------------------------------
  // Active pass bookkeeping
  // ---------------------------------------------------------------------------
  function validPassId(id) { return S.getPass(id) ? id : null; }
  function firstPassId() { var p = LS.look.passesOf(S.look)[0]; return p ? p.id : null; }
  function passIdOfTool(id) { var p = S.passOfTool(id); return p ? p.id : null; }
  /** True if tool `id` exists and sits in the active pass or in the Top group. */
  function inActive(id) {
    if (!S.getTool(id)) return false;
    var p = S.passOfTool(id);
    return !p || p.id === S.activePassId;
  }
  /**
   * Emits a look event after a command, with `passId` made active first (default: keep the
   * active pass if it still exists, else the bottom pass). A selected tool that is no longer
   * in the active pass (or in Top) is deselected. 'pass' and 'select' follow the 'look' event
   * when they changed.
   */
  function emitLook(evt, passId) {
    var prevPass = S.activePassId, prevSel = S.selectedId;
    S.activePassId = validPassId(passId) || validPassId(prevPass) || firstPassId();
    if (S.selectedId && !inActive(S.selectedId)) S.selectedId = null;
    S.emit('look', evt);
    if (S.activePassId !== prevPass) S.emit('pass', { id: S.activePassId });
    if (S.selectedId !== prevSel) S.emit('select', { id: S.selectedId });
  }
  function passLabel(p) { return '“' + ((p && p.name) || 'Pass') + '”'; }

  // ---------------------------------------------------------------------------
  // History
  // ---------------------------------------------------------------------------
  var MAX_STEPS = 150, MERGE_MS = 700;
  // made: what the last new step took ({ entry, redo, shifted }), so a step that turns out to
  // change nothing can be dropped with the undo and redo stacks left exactly as before it.
  var hist = { undo: [], redo: [], key: null, time: 0, open: false, made: null };

  function emitHistory() {
    S.emit('history', S.historyInfo());
  }
  S.historyInfo = function () {
    return {
      canUndo: hist.undo.length > 0,
      canRedo: hist.redo.length > 0,
      undoLabel: hist.undo.length ? hist.undo[hist.undo.length - 1].label : '',
      redoLabel: hist.redo.length ? hist.redo[hist.redo.length - 1].label : ''
    };
  };
  S.canUndo = function () { return hist.undo.length > 0; };
  S.canRedo = function () { return hist.redo.length > 0; };

  /**
   * Records the state BEFORE a change. Same-key edits merge while open or within MERGE_MS.
   * Returns true for a new step (false: merged). `quiet`: the caller emits 'history' itself
   * once the edit is applied (settle).
   */
  function checkpoint(label, key, quiet) {
    var now = Date.now();
    if (key && key === hist.key && hist.undo.length && (hist.open || now - hist.time < MERGE_MS)) {
      hist.time = now;
      return false;
    }
    var entry = snapshot(label || 'Edit');
    hist.undo.push(entry);
    hist.made = { entry: entry, redo: hist.redo, shifted: hist.undo.length > MAX_STEPS ? hist.undo.shift() : null };
    hist.redo = [];
    hist.key = key || null;
    hist.time = now;
    hist.open = false;
    if (!quiet) emitHistory();
    return true;
  }
  function breakMerge() { hist.key = null; hist.open = false; }

  /** Deep equality of plain look data; shared strings and typed arrays compare by reference first. */
  function same(a, b) {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object' || ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) return false;
    var i;
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
      for (i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
      return true;
    }
    var ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    for (i = 0; i < ka.length; i++) if (!Object.prototype.hasOwnProperty.call(b, ka[i]) || !same(a[ka[i]], b[ka[i]])) return false;
    return true;
  }

  /**
   * Ends a keyed edit (setParam / setParams / setStrength / setPass) once it is applied; `fresh`:
   * its checkpoint made a new step. If the look is back to the snapshot of the step it made or
   * merged into, that step changes nothing (an eyedropper drag cancelled half-way, a source
   * toggled twice within MERGE_MS, a LUT session that ends on its first LUT, an edit that sets
   * what is there): it is dropped, the redo steps and the oldest step its checkpoint took come
   * back, merging stops (the next edit starts a fresh step). 'history' is emitted when the
   * stacks changed.
   */
  function settle(fresh) {
    var made = hist.made, top = hist.undo[hist.undo.length - 1];
    if (made && top === made.entry && same(top.look, S.look)) {
      hist.undo.pop();
      if (made.shifted) hist.undo.unshift(made.shifted);
      hist.redo = made.redo;
      hist.made = null;
      breakMerge();
      if (!fresh) emitHistory(); // the step was announced when it was made
      return;
    }
    if (fresh) emitHistory();
  }

  function restore(entry, how) {
    breakMerge();
    hist.made = null;
    var prevPass = S.activePassId;
    S.look = entry.look;
    var sel = entry.sel && S.getTool(entry.sel) ? entry.sel : (S.getTool(S.selectedId) ? S.selectedId : null);
    // Back to the pass that was being edited (then the selected tool's pass, the current one, the bottom one).
    S.activePassId = validPassId(entry.pass) || passIdOfTool(sel) || validPassId(prevPass) || firstPassId();
    if (sel && !inActive(sel)) sel = null;
    S.selectedId = sel;
    S.emit('look', { kind: 'replace', source: 'history', how: how, label: entry.label });
    if (S.activePassId !== prevPass) S.emit('pass', { id: S.activePassId });
    S.emit('select', { id: sel });
    emitHistory();
  }

  function snapshot(label) { return { look: clone(S.look), sel: S.selectedId, pass: S.activePassId, label: label }; }

  S.undo = function () {
    if (!hist.undo.length) return false;
    var e = hist.undo.pop();
    hist.redo.push(snapshot(e.label));
    restore(e, 'undo');
    return true;
  };
  S.redo = function () {
    if (!hist.redo.length) return false;
    var e = hist.redo.pop();
    hist.undo.push(snapshot(e.label));
    restore(e, 'redo');
    return true;
  };
  S.clearHistory = function () {
    hist.undo.length = 0; hist.redo.length = 0; hist.made = null; breakMerge();
    emitHistory();
  };

  // ---------------------------------------------------------------------------
  // Commands
  // ---------------------------------------------------------------------------
  S.init = function (look) {
    S.look = look ? cleanLook(look).look : LS.look.create('Untitled Look');
    S.selectedId = null;
    S.activePassId = firstPassId();
    S.clearHistory();
  };

  /** The topmost pass that holds a tool, else the topmost pass: where a loaded look opens. */
  function topPassWithTools() {
    var ps = LS.look.passesOf(S.look);
    for (var i = ps.length - 1; i >= 0; i--) if (ps[i] && ps[i].tools && ps[i].tools.length) return ps[i].id;
    return ps.length ? ps[ps.length - 1].id : null;
  }

  /**
   * Replaces the whole look (loading a saved look, import, new, a restored session, Photoshop's
   * Re-edit / "Load last applied look"). Returns normalization warnings.
   * opts: { record (default true: one undo step), label, source, select (tool id), passId }.
   * The active pass becomes opts.passId, else the selected tool's pass, else the topmost pass
   * that holds a tool (so a stack never opens on an empty 'Base'), else the topmost pass.
   * (Undo / redo keep their own rule: back to the pass that was being edited.)
   */
  S.setLook = function (look, opts) {
    opts = opts || {};
    var res = cleanLook(look);
    if (opts.record !== false) checkpoint(opts.label || 'Load look', null);
    breakMerge();
    var prevPass = S.activePassId;
    S.look = res.look;
    S.selectedId = opts.select && S.getTool(opts.select) ? opts.select : null;
    S.activePassId = validPassId(opts.passId) || passIdOfTool(S.selectedId) || topPassWithTools();
    if (S.selectedId && !inActive(S.selectedId)) S.selectedId = null;
    S.emit('look', { kind: 'replace', source: opts.source || 'load' });
    if (S.activePassId !== prevPass) S.emit('pass', { id: S.activePassId });
    S.emit('select', { id: S.selectedId });
    return res.warnings;
  };

  /** Selects a tool (null: none). A tool in another pass makes that pass active first ('pass', then 'select'). */
  S.select = function (id) {
    if (id && !S.getTool(id)) id = null;
    var pass = id ? S.passOfTool(id) : null;
    var switchPass = !!pass && pass.id !== S.activePassId;
    if (id === S.selectedId && !switchPass) return;
    S.selectedId = id || null;
    if (switchPass) {
      S.activePassId = pass.id;
      S.emit('pass', { id: pass.id });
    }
    S.emit('select', { id: S.selectedId });
  };

  /**
   * Adds a tool (index = position within the stage, default end) and selects it. Stage 'top'
   * puts it in the look's Top group, any other stage in pass `passId` (default: the active
   * pass; the stacked chain drops into any pass's row); a stage the tool can't take falls back
   * to its default stage. Selecting it makes its pass active.
   */
  S.addTool = function (type, stage, index, params, passId) {
    var def = LS.getTool(type);
    if (!def || !S.look) return null;
    checkpoint('Add ' + def.name, null);
    var st = stage && LS.stageAllows(def, stage) ? stage : def.defaultStage;
    var pass = st === 'top' ? null : (S.getPass(passId) || S.pass());
    var tool = LS.look.addTool(S.look, type, st, params, index === null ? undefined : index, pass ? { passId: pass.id } : null);
    S.emit('look', { kind: 'structure', op: 'add', toolId: tool.id, passId: pass ? pass.id : null });
    S.select(tool.id);
    return tool;
  };

  S.removeTool = function (id) {
    var tool = S.getTool(id);
    if (!tool) return false;
    var pass = S.passOfTool(id);
    var same = S.stageTools(tool.stage, pass ? pass.id : null);
    var i = same.indexOf(tool);
    var neighbour = same[i + 1] || same[i - 1] || null;
    checkpoint('Remove ' + S.toolName(tool), null);
    LS.look.removeTool(S.look, id);
    S.emit('look', { kind: 'structure', op: 'remove', toolId: id, passId: pass ? pass.id : null });
    if (S.selectedId === id) S.select(neighbour ? neighbour.id : null);
    return true;
  };

  /**
   * Moves a tool to `stage` at `index` (position among the stage's other tools). Into 'top' it
   * moves to the Top group. To a home stage it goes to pass `passId` when given (the stacked
   * chain's rows: another pass), else it stays in its own pass (out of Top: the active pass).
   * Returns false if the tool can't go there or nothing would change.
   */
  S.moveTool = function (id, stage, index, passId) {
    var tool = S.getTool(id);
    if (!tool) return false;
    var def = S.def(tool);
    if (!def || !LS.stageAllows(def, stage)) return false;
    var from = S.passOfTool(id); // null: the tool is in Top
    var to = stage === 'top' ? null : (S.getPass(passId) || from || S.pass());
    var others = S.stageTools(stage, to ? to.id : null).filter(function (t) { return t !== tool; });
    var target = index === undefined || index === null ? others.length : D.clamp(index | 0, 0, others.length);
    if (tool.stage === stage && from === to && S.indexInStage(tool) === target) return false;
    checkpoint((tool.stage === stage && from === to ? 'Reorder ' : 'Move ') + def.name, null);
    LS.look.moveTool(S.look, id, stage, target, to ? { passId: to.id } : null);
    S.emit('look', { kind: 'structure', op: 'move', toolId: id, passId: to ? to.id : null });
    return true;
  };

  /** Duplicates a tool right after itself, in its own pass (or Top), and selects the copy. */
  S.duplicateTool = function (id) {
    var tool = S.getTool(id);
    if (!tool) return null;
    checkpoint('Duplicate ' + S.toolName(tool), null);
    var copy = LS.look.duplicateTool(S.look, id);
    if (!copy) return null;
    S.emit('look', { kind: 'structure', op: 'duplicate', toolId: copy.id, passId: passIdOfTool(copy.id) });
    S.select(copy.id);
    return copy;
  };

  /**
   * Option/Alt-drag of a chip: a copy of tool `id` goes to `stage`, at `index` among the tools
   * already there (the original included, since it stays; default: the end), in pass `passId`
   * (default: the tool's own pass; 'top' needs none). One undo step; selects the copy. Returns
   * it, or null when `stage` doesn't take the tool.
   */
  S.duplicateToolTo = function (id, stage, index, passId) {
    var tool = S.getTool(id);
    if (!tool) return null;
    var def = S.def(tool);
    if (!def || !LS.stageAllows(def, stage)) return null;
    var to = stage === 'top' ? null : (S.getPass(passId) || S.passOfTool(id) || S.pass());
    var there = S.stageTools(stage, to ? to.id : null);
    var target = index === undefined || index === null ? there.length : D.clamp(index | 0, 0, there.length);
    checkpoint('Duplicate ' + S.toolName(tool), null);
    var copy = LS.look.duplicateTool(S.look, id); // right after the original, for now
    if (!copy) return null;
    // Among the tools at the target, the copy excluded: the ones that were there before.
    LS.look.moveTool(S.look, copy.id, stage, target, to ? { passId: to.id } : null);
    S.emit('look', { kind: 'structure', op: 'duplicate', toolId: copy.id, passId: to ? to.id : null });
    S.select(copy.id);
    return copy;
  };

  S.toggleTool = function (id, enabled) {
    var tool = S.getTool(id);
    if (!tool) return;
    var on = enabled === undefined ? tool.enabled === false : !!enabled;
    if ((tool.enabled !== false) === on) return;
    checkpoint((on ? 'Enable ' : 'Disable ') + S.toolName(tool), null);
    tool.enabled = on;
    S.emit('look', { kind: 'toggle', toolId: id, final: true });
  };

  S.resetTool = function (id) {
    var tool = S.getTool(id), def = S.def(tool);
    if (!tool || !def) return;
    checkpoint('Reset ' + def.name, null);
    tool.params = LS.params.defaults(def);
    S.emit('look', { kind: 'params', toolId: id, key: null, final: true, source: 'reset' });
  };

  /** Sets one param. opts: { final, source }. Non-final edits coalesce into one undo step. */
  S.setParam = function (id, key, value, opts) {
    opts = opts || {};
    var tool = S.getTool(id);
    if (!tool) return;
    var def = S.def(tool), spec = def ? findSpec(def, key) : null;
    var mk = 'p:' + id + ':' + key;
    var nv = spec ? normalizeOne(spec, value) : value;
    var evt = { kind: 'params', toolId: id, key: key, final: !!opts.final, source: opts.source || null };
    if (!(hist.key === mk && hist.open) && LS.util.stableStringify(tool.params[key]) === LS.util.stableStringify(nv)) {
      S.emit('look', evt); // nothing changed: no undo step, but listeners still see the final flag
      return;
    }
    var fresh = checkpoint((def ? def.name : tool.type) + (spec ? ': ' + (spec.label || D.humanize(key)) : ''), mk, true);
    hist.open = !opts.final;
    tool.params[key] = nv;
    settle(fresh);
    S.emit('look', evt);
  };

  /** Sets several params of one tool as a single undo step. opts.newStep: never merge into the step before. */
  S.setParams = function (id, values, opts) {
    opts = opts || {};
    var tool = S.getTool(id);
    if (!tool) return;
    var def = S.def(tool);
    var keys = Object.keys(values);
    if (opts.newStep) breakMerge();
    // Named like a one-param step (setParam): the params' labels, as the controls show them.
    var labels = keys.map(function (k) { var spec = def ? findSpec(def, k) : null; return (spec && spec.label) || D.humanize(k); });
    var fresh = checkpoint((def ? def.name : tool.type) + ': ' + labels.join(', '), 'p:' + id + ':' + keys.join(','), true);
    hist.open = !opts.final;
    keys.forEach(function (k) {
      var spec = def ? findSpec(def, k) : null;
      tool.params[k] = spec ? normalizeOne(spec, values[k]) : values[k];
    });
    settle(fresh);
    S.emit('look', { kind: 'params', toolId: id, key: keys.length === 1 ? keys[0] : null, keys: keys, final: !!opts.final, source: opts.source || null });
  };

  S.setStrength = function (v, opts) {
    opts = opts || {};
    v = Number(v);
    v = isFinite(v) ? D.clamp(v, 0, 1) : 1;
    var fresh = checkpoint('Strength', 'strength', true);
    hist.open = !opts.final;
    S.look.strength = v;
    settle(fresh);
    S.emit('look', { kind: 'strength', final: !!opts.final, source: opts.source || null });
  };

  S.renameLook = function (name) {
    name = String(name || '').trim() || 'Untitled Look';
    if (name === S.look.name) return;
    checkpoint('Rename look', null);
    S.look.name = name;
    S.emit('look', { kind: 'meta', source: 'rename' });
  };

  // ---------------------------------------------------------------------------
  // Passes (bottom -> top; every command but selectPass is one undo step)
  // ---------------------------------------------------------------------------
  function passCount() { return LS.look.passesOf(S.look).length; }
  function aboveActive() { return LS.look.passIndex(S.look, S.pass().id) + 1; }

  /**
   * Makes pass `id` active: the chain strip shows its tools and new tools go there. A selected
   * tool in another pass is deselected (Top tools stay selected). No undo step. Emits 'pass'.
   * Returns false for an unknown id.
   */
  S.selectPass = function (id) {
    var p = S.getPass(id);
    if (!p) return false;
    if (p.id === S.activePassId) return true;
    S.activePassId = p.id;
    var deselect = !!S.selectedId && !inActive(S.selectedId);
    if (deselect) S.selectedId = null;
    S.emit('pass', { id: p.id });
    if (deselect) S.emit('select', { id: null });
    return true;
  };

  /**
   * Adds a pass and makes it active. Without arguments it is the '+' button: an empty
   * 'Pass N' at 50% Normal reading the composite of the passes below (source 'previous'),
   * directly above the active pass. props { name, enabled, opacity, blend, source, tools }
   * override those defaults (tools are normalized; Top tools among them are ignored); index
   * is its position (bottom = 0; default: above the active pass). Returns the pass, or null
   * when the look already has LS.look.MAX_PASSES passes.
   */
  S.addPass = function (props, index) {
    if (!S.look || passCount() >= LS.look.MAX_PASSES) return null;
    props = props || {};
    var spec = { name: LS.look.nextPassName(S.look), opacity: 0.5, blend: 'normal', source: 'previous' };
    ['name', 'enabled', 'opacity', 'blend', 'source'].forEach(function (k) { if (props[k] !== undefined) spec[k] = props[k]; });
    if (Array.isArray(props.tools)) spec.tools = LS.look.normalize({ passes: [{ tools: props.tools }] }).look.passes[0].tools;
    checkpoint('Add pass', null);
    var pass = LS.look.addPass(S.look, spec, index === undefined || index === null ? aboveActive() : index);
    emitLook({ kind: 'structure', op: 'addPass', passId: pass.id }, pass.id);
    return pass;
  };

  /**
   * Stacks a saved look (v1 or v2) as new passes (LS.look.passesFromLook): a copy with fresh
   * ids of the passes that change the image, re-weighted so the block adds half of the saved
   * look (its strength included); its Top tools join a single pass, or get a 'Top · <look>'
   * pass of their own above several. index: where (bottom = 0; default: on top of the stack).
   * The top new pass becomes active. All or nothing, one undo step: returns the new passes
   * (bottom -> top), or null with nothing changed when the saved look has nothing to stack or
   * its passes don't all fit under LS.look.MAX_PASSES.
   */
  S.addLookAsPass = function (saved, index) {
    if (!S.look || !saved) return null;
    var passes = LS.look.passesFromLook(saved);
    if (!passes.length || passCount() + passes.length > LS.look.MAX_PASSES) return null;
    var name = typeof saved === 'object' && saved.name ? String(saved.name) : 'look';
    checkpoint('Stack “' + name + '”', null);
    var added = LS.look.addPasses(S.look, passes, index === undefined || index === null ? passCount() : index);
    var top = added[added.length - 1];
    emitLook({ kind: 'structure', op: 'addLook', passId: top.id, passIds: added.map(function (p) { return p.id; }) }, top.id);
    return added;
  };

  /**
   * Deletes a pass (a look keeps at least one). If it was active, the pass below it (or the
   * new bottom pass) becomes active. Returns false if nothing was removed.
   */
  S.removePass = function (id) {
    var i = S.look ? LS.look.passIndex(S.look, id) : -1;
    if (i < 0 || passCount() <= 1) return false;
    var p = S.look.passes[i];
    checkpoint('Delete pass ' + passLabel(p), null);
    LS.look.removePass(S.look, id);
    var next = S.activePassId === id ? S.look.passes[Math.max(0, i - 1)].id : S.activePassId;
    emitLook({ kind: 'structure', op: 'removePass', passId: id }, next);
    return true;
  };

  /** Copies a pass (fresh ids, named '… copy') directly above itself and makes the copy active. Returns it, or null. */
  S.duplicatePass = function (id) {
    var p = S.getPass(id);
    if (!p || passCount() >= LS.look.MAX_PASSES) return null;
    checkpoint('Duplicate pass ' + passLabel(p), null);
    var copy = LS.look.duplicatePass(S.look, id);
    if (!copy) return null;
    emitLook({ kind: 'structure', op: 'duplicatePass', passId: copy.id, sourceId: id }, copy.id);
    return copy;
  };

  /**
   * Option/Alt-drag of a pass: a copy of pass `id` (fresh ids, named '… copy') inserted at
   * `index` among the passes (bottom = 0 … passes.length = on top), made active. One undo step.
   * Returns the copy, or null (no such pass, or the look already has LS.look.MAX_PASSES).
   */
  S.duplicatePassTo = function (id, index) {
    var p = S.getPass(id);
    if (!p || passCount() >= LS.look.MAX_PASSES) return null;
    var n = passCount();
    var to = LS.util.clamp(LS.util.finite(Number(index), n) | 0, 0, n);
    checkpoint('Duplicate pass ' + passLabel(p), null);
    var copy = LS.look.duplicatePass(S.look, id); // directly above the original, for now
    if (!copy) return null;
    if (LS.look.passIndex(S.look, copy.id) !== to) LS.look.movePass(S.look, copy.id, to);
    emitLook({ kind: 'structure', op: 'duplicatePass', passId: copy.id, sourceId: id }, copy.id);
    return copy;
  };

  /** Moves pass `id` so it ends up at `index` (bottom = 0). Returns false if it didn't move. */
  S.movePass = function (id, index) {
    var i = S.look ? LS.look.passIndex(S.look, id) : -1;
    if (i < 0) return false;
    var to = LS.util.clamp(LS.util.finite(Number(index), i) | 0, 0, passCount() - 1);
    if (to === i) return false;
    checkpoint('Move pass ' + passLabel(S.look.passes[i]), null);
    LS.look.movePass(S.look, id, to);
    S.emit('look', { kind: 'structure', op: 'movePass', passId: id, from: i, to: to });
    return true;
  };

  var PASS_KEYS = ['name', 'enabled', 'opacity', 'blend', 'source'];
  var PASS_KEY_LABELS = { name: 'Name', enabled: 'Visibility', opacity: 'Opacity', blend: 'Blend mode', source: 'Source' };

  /**
   * Changes pass settings: patch { name, enabled, opacity (0..1), blend (LS.look.BLENDS),
   * source ('original'|'previous') }, validated by LS.look.setPass (invalid values are ignored).
   * opts: { final, source }. Like setParam, non-final edits (an opacity drag) coalesce into one
   * undo step. Emits 'look' { kind: 'pass', passId, key, keys, final, source } — also when
   * nothing changed, so listeners see the final flag. Returns true if something changed.
   */
  S.setPass = function (id, patch, opts) {
    opts = opts || {};
    var p = S.getPass(id);
    if (!p || !patch || typeof patch !== 'object') return false;
    var keys = PASS_KEYS.filter(function (k) { return patch[k] !== undefined; });
    if (!keys.length) return false;
    // What LS.look.setPass would make of the patch, tried on a copy of the settings.
    var probe = { id: p.id, name: p.name, enabled: p.enabled, opacity: p.opacity, blend: p.blend, source: p.source, tools: [] };
    LS.look.setPass({ passes: [probe] }, id, patch);
    var changed = keys.some(function (k) { return probe[k] !== p[k]; });
    var mk = 'pass:' + id + ':' + keys.join(',');
    var evt = { kind: 'pass', passId: id, key: keys.length === 1 ? keys[0] : null, keys: keys, final: !!opts.final, source: opts.source || null };
    if (!changed && !(hist.key === mk && hist.open)) {
      S.emit('look', evt);
      return false;
    }
    var fresh = checkpoint(keys.length === 1 && keys[0] === 'name' ? 'Rename pass ' + passLabel(p)
      : 'Pass ' + passLabel(p) + ': ' + keys.map(function (k) { return PASS_KEY_LABELS[k]; }).join(', '), mk, true);
    hist.open = !opts.final;
    LS.look.setPass(S.look, id, patch);
    settle(fresh);
    S.emit('look', evt);
    return changed;
  };

  /** Shows / hides a pass (enabled: true, false, or undefined to toggle). Returns true if it changed. */
  S.togglePass = function (id, enabled) {
    var p = S.getPass(id);
    if (!p) return false;
    var on = enabled === undefined ? p.enabled === false : !!enabled;
    if ((p.enabled !== false) === on) return false;
    checkpoint((on ? 'Show pass ' : 'Hide pass ') + passLabel(p), null);
    p.enabled = on;
    S.emit('look', { kind: 'pass', passId: id, key: 'enabled', keys: ['enabled'], final: true, source: null });
    return true;
  };

  // ---------------------------------------------------------------------------
  // View state
  // ---------------------------------------------------------------------------
  S.setViewMode = function (mode) {
    if (mode !== 'before' && mode !== 'split' && mode !== 'after') return;
    if (S.viewMode === mode) return;
    S.viewMode = mode;
    S.emit('view', { mode: mode, hold: S.holdBefore });
  };
  S.setHoldBefore = function (on) {
    on = !!on;
    if (S.holdBefore === on) return;
    S.holdBefore = on;
    S.emit('view', { mode: S.viewMode, hold: on });
  };
  /** Effective mode drawn by the viewer. */
  S.displayMode = function () { return S.holdBefore ? 'before' : S.viewMode; };
  S.requestZoom = function (z) { S.emit('zoomRequest', z); };
  S.setZoomInfo = function (info) { S.zoomInfo = info; S.emit('zoom', info); };

  S.setDrag = function (payload) {
    S.drag = payload || null;
    S.emit('drag', S.drag);
  };

  // ---------------------------------------------------------------------------
  // Keyboard shortcuts
  // ---------------------------------------------------------------------------
  function onKeyDown(e) {
    if (e.defaultPrevented || D.modalOpen()) return;
    var k = e.key, mod = e.metaKey || e.ctrlKey;
    var typing = D.isTyping(e.target);
    // Native text undo inside text fields; a <select> (a pass's blend mode, a stage) has none.
    var textEntry = typing && !(e.target && e.target.tagName === 'SELECT');
    if (mod && !e.altKey && (k === 'z' || k === 'Z')) {
      if (textEntry) return;
      e.preventDefault();
      if (e.shiftKey) S.redo(); else S.undo();
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && (k === 'y' || k === 'Y')) {
      if (textEntry) return;
      e.preventDefault();
      S.redo();
      return;
    }
    if (typing) return;
    if (mod && !e.altKey && !e.shiftKey && (k === 'd' || k === 'D')) {
      e.preventDefault();
      if (S.selectedId) S.duplicateTool(S.selectedId);
      return;
    }
    // Alt+] / Alt+[ (Photoshop's layer keys): the pass above / below becomes active.
    var bracket = e.code === 'BracketRight' || (!e.code && k === ']') ? 1 : (e.code === 'BracketLeft' || (!e.code && k === '[') ? -1 : 0);
    if (e.altKey && !mod && !e.shiftKey && bracket) {
      e.preventDefault();
      var ps = LS.look.passesOf(S.look), next = ps[ps.indexOf(S.pass()) + bracket];
      if (next) S.selectPass(next.id);
      return;
    }
    if (mod || e.altKey) return;
    // Keys aimed at a focused control (slider track, curve editor, color wheel…) stay with it,
    // and the pass panel's Delete / E act on passes (72-passes), never on the selected tool.
    var t = e.target;
    var inWidget = !!(t && t.closest && t.closest('[role="slider"], .gx-w, .menu, .modal, .chain-passes'));
    if (inWidget && (k === 'Delete' || k === 'Backspace' || k === 'e' || k === 'E')) return;
    if (k === 'Delete' || k === 'Backspace') {
      if (!S.selectedId) return;
      e.preventDefault();
      if (!e.repeat) S.removeTool(S.selectedId);
      return;
    }
    if (k === '\\' || e.code === 'Backslash') { e.preventDefault(); S.setHoldBefore(true); return; }
    if (e.repeat) return;
    switch (k) {
      case 'e': case 'E':
        if (S.selectedId) { e.preventDefault(); S.toggleTool(S.selectedId); }
        break;
      case 'i': case 'I': // eyedropper for the selected tool's primary pick target (60-controls starts it)
        if (S.selectedId && LS.pick && LS.pick.targetsOf(S.def(S.selectedTool())).length) { e.preventDefault(); S.emit('pickRequest', { toolId: S.selectedId }); }
        break;
      case 'f': case 'F': e.preventDefault(); S.requestZoom('fit'); break;
      case '1': e.preventDefault(); S.requestZoom(1); break;
      case '+': case '=': e.preventDefault(); S.requestZoom('in'); break;
      case '-': case '_': e.preventDefault(); S.requestZoom('out'); break;
      default: break;
    }
  }
  function onKeyUp(e) {
    if (e.key === '\\' || e.code === 'Backslash') S.setHoldBefore(false);
  }

  var keysInstalled = false;
  S.installKeyboard = function () {
    if (keysInstalled) return;
    keysInstalled = true;
    document.addEventListener('keydown', onKeyDown, false);
    document.addEventListener('keyup', onKeyUp, false);
    window.addEventListener('blur', function () { S.setHoldBefore(false); });
  };
})(window.ChimeraFXUI, window.ChimeraFX);
