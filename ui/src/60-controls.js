/*
 * ChimeraFX Studio — controls panel (UI.controls).
 *
 * Shows the selected tool: a header (icon, name, stage, description, enable,
 * reset, duplicate, delete) and one widget per param spec, built with the
 * UI.widgets factories (docs/UI.md):
 *   number -> slider (rainbow track for hue params) · bool -> toggle · choice -> choice
 *   color -> colorSwatch · wheel -> colorWheel (+ its '<key>Level' number as a slim slider below)
 *   curve -> curveEditor (histogram backdrop from the preview) · point -> pointField (+ viewer handle)
 *   lut -> lutField · text -> textField
 * `showIf` hides params, `advanced` params go into a collapsed "More" section.
 * Edits go through UI.state.setParam (live render; one undo step per gesture).
 *
 * Colour picking (docs/UI.md): what LS.pick.targetsOf(def) offers becomes accessories —
 *   color      -> the swatch's eyedropper (beside it and in its popover)
 *   hue        -> a chip that opens the hue popover + an eyedropper beside the hue slider
 *   hueOffset  -> the same beside the offset slider (the chip shows the shifted hue)
 *   wheel + neutralize (a wheel) -> an eyedropper menu in the wheel's head
 *   neutralize (tool level)      -> a "White balance" row above the params
 * Every pick goes through LS.pick.resolvePick and lands as one S.setParams; the I key
 * (UI.state 'pickRequest') starts the selected tool's primary target.
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom, S = UI.state, h = D.h;
  var C = UI.controls = {};
  var IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  var MOD = IS_MAC ? '⌘' : 'Ctrl+';

  var root = null;
  var cur = null;       // { toolId, type, widgets, rows, specs, curves, head }
  var moreOpen = false;
  var histTimer = null;

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------
  function isHue(spec) {
    return (spec.unit === '°' && spec.max === 360) || /hue/i.test(spec.key);
  }

  function hueGradient(spec) {
    var min = typeof spec.min === 'number' ? spec.min : 0;
    var max = typeof spec.max === 'number' ? spec.max : 360;
    var n = Math.max(2, Math.min(24, Math.ceil(Math.abs(max - min) / 15)));
    var stops = [];
    for (var i = 0; i <= n; i++) {
      var v = min + (max - min) * i / n;
      var c = LS.color.hsvToRgb(LS.util.wrapDeg(v), 0.72, 0.92);
      stops.push(LS.color.rgbToHex(c[0], c[1], c[2]) + ' ' + (i / n * 100).toFixed(2) + '%');
    }
    return 'linear-gradient(90deg, ' + stops.join(', ') + ')';
  }
  C.hueGradient = hueGradient;
  /** A number slider's track for a param's `gradient` (ParamSpec: colors spread evenly from min to max). */
  function stopsGradient(stops) {
    var list = Array.isArray(stops) ? stops.filter(function (c) { return typeof c === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(c); }) : [];
    if (list.length < 2) return undefined;
    return 'linear-gradient(90deg, ' + list.map(function (c, i) { return c + ' ' + (i / (list.length - 1) * 100).toFixed(2) + '%'; }).join(', ') + ')';
  }
  C.stopsGradient = stopsGradient;

  function stepOf(spec) {
    if (typeof spec.step === 'number' && spec.step > 0) return spec.step;
    var span = (typeof spec.max === 'number' ? spec.max : 1) - (typeof spec.min === 'number' ? spec.min : 0);
    return span > 20 ? 1 : (span > 2 ? 0.1 : 0.01);
  }

  function labelOf(spec) { return spec.label || D.humanize(spec.key); }

  var defaultsCache = Object.create(null);
  function defaultsOf(def) {
    return defaultsCache[def.type] || (defaultsCache[def.type] = LS.params.defaults(def));
  }

  function shortcutTitle(text, key) { return text + (key ? '  (' + key + ')' : ''); }

  // ---------------------------------------------------------------------------
  // Colour picking: LS.pick targets -> accessories and eyedroppers
  // ---------------------------------------------------------------------------
  var RECENT_KEY = 'chimerafx.recentColors';
  var MSG_GREY = 'Pick a more colorful spot';
  var activePick = null;   // { toolId, targetId, session }: a pick started from this panel (or the I key)

  function hasViewer() { return !!(UI.viewer && typeof UI.viewer.startEyedropper === 'function'); }
  function same(a, b) { return LS.util.stableStringify(a) === LS.util.stableStringify(b); }

  /**
   * What a tool's pick targets give the panel (pure; from LS.pick.targetsOf(def)):
   *  { primary (the I key's target), neutralize (tool level: the White balance row),
   *    swatches: { key: target }, hues: { key: target } (hue and hueOffset),
   *    wheels: { key: { neutralize, wheel } }, count }
   */
  function pickPlan(def) {
    var plan = { primary: null, neutralize: null, swatches: {}, hues: {}, wheels: {}, count: 0 };
    if (!def || !LS.pick) return plan;
    var list = LS.pick.targetsOf(def);
    plan.primary = list[0] || null;
    plan.count = list.length;
    list.forEach(function (t) {
      if (t.kind === 'neutralize' && !t.key) plan.neutralize = t;
      else if (t.kind === 'color') plan.swatches[t.key] = t;
      else if (t.kind === 'hue' || t.kind === 'hueOffset') plan.hues[t.key] = t;
      else if (t.kind === 'neutralize' || t.kind === 'wheel') {
        var w = plan.wheels[t.key] || (plan.wheels[t.key] = { neutralize: null, wheel: null });
        w[t.kind] = t;
      }
    });
    return plan;
  }
  C.pickPlan = pickPlan;

  /** A target of def: a targetsOf entry, its id ('shadows:wheel'), a param key, or null (the primary). */
  function findTarget(def, ref) {
    var list = LS.pick ? LS.pick.targetsOf(def) : [];
    if (ref === null || ref === undefined) return list[0] || null;
    var id = typeof ref === 'string' ? ref : ref.id, i;
    for (i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    for (i = 0; i < list.length; i++) if (list[i].key === id) return list[i];
    return null;
  }

  /** The eyedropper hint for a target (shown in the viewer while the pick runs). */
  function pickInstruction(t) {
    if (t.kind === 'neutralize') return t.key ? 'Click something that should be neutral gray' : 'Click something that should be white or gray';
    if (t.kind === 'hue' && t.spread) return 'Click or drag across the colors to select';
    if (t.kind === 'hueOffset') return 'Click the color to shift toward';
    if (t.kind === 'wheel') return 'Click a color to tint toward';
    return 'Click a color in the image';
  }
  C.pickInstruction = pickInstruction;
  function targetLabel(t) { return t.kind === 'neutralize' && !t.key ? 'White balance' : (t.label || D.humanize(t.key || '')); }
  function dropTitle(t, plan) {
    var text = t.kind === 'neutralize' ? pickInstruction(t) : 'Pick ' + targetLabel(t) + ' from the image';
    return shortcutTitle(text, plan && plan.primary && plan.primary.id === t.id ? 'I' : '');
  }

  /**
   * Resolves a picked colour for target `ref` of tool `toolId` (LS.pick.resolvePick) into the
   * patch to apply, always over the target's own keys (so a drag's edits merge into one undo
   * step). { target, patch, changed, note } — patch null when the colour gives nothing.
   */
  function resolvePick(toolId, ref, sample) {
    var tool = S.getTool(toolId), def = tool && S.def(tool);
    var t = def && LS.pick ? findTarget(def, ref) : null;
    var res = { target: t, patch: null, changed: false, note: null };
    if (!t || sample === null || sample === undefined) return res;
    var r = LS.pick.resolvePick(def, t, sample, tool.params);
    if (!r) return res;
    var keys = t.keys && t.keys.length ? t.keys : Object.keys(r.patch), patch = {};
    keys.forEach(function (k) { patch[k] = Object.prototype.hasOwnProperty.call(r.patch, k) ? r.patch[k] : S.clone(tool.params[k]); });
    Object.keys(r.patch).forEach(function (k) { if (!Object.prototype.hasOwnProperty.call(patch, k)) patch[k] = r.patch[k]; });
    res.patch = patch;
    res.changed = Object.keys(patch).some(function (k) { return !same(patch[k], tool.params[k]); });
    res.note = r.note || null;
    return res;
  }

  /**
   * Applies a picked colour (a renderer sample, '#rrggbb', or a drag's list of samples) to target
   * `ref` of tool `toolId`: one S.setParams (source 'pick'; final edits commit an undo step,
   * non-final ones coalesce). Nothing is written when nothing changes (opts.force: write anyway,
   * to close a drag's open undo step). Returns { ok, patch, changed, note, message } — message:
   * what to tell the user ('Pick a more colorful spot', the resolver's note), or null.
   */
  function applyPick(toolId, ref, sample, opts) {
    opts = opts || {};
    var final = opts.final !== false;
    var res = resolvePick(toolId, ref, sample);
    if (!res.patch) return { ok: false, patch: null, changed: false, note: null, message: final && res.target ? MSG_GREY : null };
    if (res.changed || opts.force) S.setParams(toolId, res.patch, { final: final, source: 'pick' });
    // "Already neutral" only when nothing changed at all (a drag's live edits, opts.force, did).
    var message = final ? (res.note || (!res.changed && !opts.force && res.target.kind === 'neutralize' ? 'Already neutral' : null)) : null;
    return { ok: true, patch: res.patch, changed: res.changed, note: res.note, message: message };
  }
  C.applyPick = applyPick;

  /**
   * Eyedropper callbacks for one target: non-final samples (a drag) apply live and merge into
   * one undo step, the final one commits it (and says what happened); a cancelled drag puts the
   * target's params back. { onSample(sample, { final }), onCancel() }
   */
  function pickHandlers(toolId, ref) {
    var before = null, live = false;
    function current(t) {
      var tool = S.getTool(toolId), out = {};
      (t.keys && t.keys.length ? t.keys : [t.key]).forEach(function (k) { out[k] = tool ? S.clone(tool.params[k]) : undefined; });
      return out;
    }
    return {
      onSample: function (sample, info) {
        var final = !info || info.final !== false;
        var tool = S.getTool(toolId), t = tool && findTarget(S.def(tool), ref);
        if (!t) return;
        if (!final) {
          if (!live) before = current(t);
          var lr = applyPick(toolId, t, sample, { final: false, force: live });
          if (lr.ok && lr.changed) live = true;
          return;
        }
        var res = applyPick(toolId, t, sample, { final: true, force: live }), message = res.message;
        if (!res.ok && live) { // a drag that ended on a grey: keep what it shows
          S.setParams(toolId, current(t), { final: true, source: 'pick' });
          message = null;
        }
        live = false;
        before = null;
        if (message) D.toast(message, { kind: res.ok ? 'info' : 'warn' });
        if (res.ok && t.kind === 'color' && UI.widgets && UI.widgets.recentColors) UI.widgets.recentColors.push(res.patch[t.key], RECENT_KEY);
      },
      onCancel: function () {
        var tool = S.getTool(toolId);
        // Put the drag's edits back, unless that already happened (an undo during the drag):
        // a write then would be a step that changes nothing, and it would clear the redo stack.
        if (live && before && tool && Object.keys(before).some(function (k) { return !same(before[k], tool.params[k]); })) {
          S.setParams(toolId, before, { final: true, source: 'pick' });
        }
        live = false;
        before = null;
      }
    };
  }
  C.pickHandlers = pickHandlers;

  /** UI.viewer.startEyedropper options for a target. */
  function pickOptions(toolId, def, t, plan) {
    var hooks = pickHandlers(toolId, t);
    return {
      title: def.name + ' · ' + targetLabel(t),
      label: pickInstruction(t),
      buttonTitle: dropTitle(t, plan),
      from: t.from,
      toolId: toolId,
      multi: t.kind === 'hue' && !!t.spread,
      onSample: hooks.onSample,
      onCancel: hooks.onCancel
    };
  }

  /** Starts the eyedropper for target `ref` (null: the primary) of tool `toolId`; again on the same target cancels it. */
  function startPick(toolId, ref) {
    if (!hasViewer()) return null;
    var tool = S.getTool(toolId), def = tool && S.def(tool);
    var t = def ? findTarget(def, ref) : null;
    if (!t) return null;
    if (activePick && activePick.toolId === toolId && activePick.targetId === t.id) { cancelPick(); return null; }
    var opts = pickOptions(toolId, def, t, pickPlan(def)), session = null;
    opts.onEnd = function () {
      if (activePick && activePick.session === session) { activePick = null; paintActivePick(); }
    };
    session = UI.viewer.startEyedropper(opts);
    if (session && (typeof session.active !== 'function' || session.active())) {
      activePick = { toolId: toolId, targetId: t.id, session: session };
      paintActivePick();
    }
    return session;
  }
  C.startPick = startPick;
  function cancelPick() {
    if (!activePick) return;
    var s = activePick.session;
    activePick = null;
    paintActivePick();
    try { s.cancel(); } catch (e) { /* ignore */ }
  }
  C.cancelPick = cancelPick;
  function paintActivePick() {
    if (!cur) return;
    cur.acc.forEach(function (a) {
      if (a.setActive) a.setActive(!!activePick && activePick.toolId === cur.toolId && a.ids.indexOf(activePick.targetId) >= 0);
    });
  }
  function registerAcc(a) { if (cur) cur.acc.push(a); return a; }
  function syncAccessories(tool) {
    if (!cur) return;
    cur.acc.forEach(function (a) { if (a.sync) { try { a.sync(tool); } catch (e) { if (window.console) console.error(e); } } });
  }

  /** Writes popover edits: live ones coalesce, the final one commits (skipped when nothing changed). */
  function patcher(toolId) {
    var live = false;
    return function (patch, final) {
      var tool = S.getTool(toolId);
      if (!tool || !patch) return;
      var changed = Object.keys(patch).some(function (k) { return !same(patch[k], tool.params[k]); });
      if (changed || (final && live)) S.setParams(toolId, patch, { final: !!final, source: 'pick' });
      live = final ? false : (live || changed);
    };
  }

  // Hue targets: the popover works in absolute hues; a hueOffset target shows base + offset.
  function baseHue(t, params) { return t.base ? (+params[t.base] || 0) : 0; }
  function hueValue(t, params) {
    if (t.kind === 'hueOffset') return { hue: baseHue(t, params) + (+params[t.key] || 0), amount: null };
    return { hue: +params[t.key] || 0, amount: t.amount ? +params[t.amount] : null };
  }
  function hueColor(t, params) {
    var v = hueValue(t, params), W = UI.widgets || {};
    if (W.hueChipColor) return W.hueChipColor(v.hue, v.amount);
    return LS.pick.hsvToHex(v.hue, v.amount === null || !isFinite(v.amount) ? 0.8 : Math.max(0.15, Math.min(1, v.amount)), 0.95);
  }
  /** The params a hue popover value ({ hue, amount }) writes. */
  function huePatch(def, t, v, params) {
    var spec = S.findSpec(def, t.key), out = {};
    if (t.kind === 'hueOffset') {
      out[t.key] = D.clamp(Math.round(LS.util.angleDiff(v.hue, baseHue(t, params))), spec.min, spec.max);
      return out;
    }
    var hue = Math.round(v.hue);
    if (spec.max - spec.min >= 360 && (hue < spec.min || hue > spec.max)) hue = LS.util.wrapDeg(hue - spec.min) + spec.min;
    out[t.key] = D.clamp(hue, spec.min, spec.max);
    if (t.amount && v.amount !== null && v.amount !== undefined && isFinite(v.amount)) out[t.amount] = D.clamp(Math.round(v.amount * 100) / 100, 0, 1);
    return out;
  }
  C.huePatch = huePatch;
  /** The hue track of an offset slider, drawn around the hue it shifts from. */
  function offsetGradient(t, params) {
    var b = baseHue(t, params);
    return hueGradient({ min: b + t.range[0], max: b + t.range[1] });
  }

  /** Hue accessory: a chip (opens the hue popover) and an eyedropper, beside the hue slider. */
  function hueAccessory(tool, def, t, plan) {
    var toolId = tool.id, W = UI.widgets;
    var a = { ids: [t.id], target: t, pop: null, slider: null, base: baseHue(t, tool.params) };
    a.chip = W.colorChip({ value: hueColor(t, tool.params), title: targetLabel(t) + ': choose a hue', onClick: function () { toggleHuePopover(a, toolId, def); } });
    a.drop = hasViewer() ? W.dropper({ title: dropTitle(t, plan), onClick: function () { startPick(toolId, t); } }) : null;
    a.els = [a.chip.el, a.drop && a.drop.el];
    a.sync = function (tl) {
      a.chip.setValue(hueColor(t, tl.params));
      if (a.pop) a.pop.sync(hueValue(t, tl.params));
      var b = baseHue(t, tl.params);
      if (t.kind === 'hueOffset' && b !== a.base && a.slider && a.slider.setGradient) { a.base = b; a.slider.setGradient(offsetGradient(t, tl.params)); }
    };
    a.setActive = function (on) { if (a.drop) a.drop.setActive(on); };
    a.destroy = function () { if (a.pop) a.pop.close(false); a.chip.destroy(); if (a.drop) a.drop.destroy(); };
    return a;
  }
  function toggleHuePopover(a, toolId, def) {
    if (a.pop) { a.pop.close(true); return; }
    var tool = S.getTool(toolId);
    if (!tool) return;
    var t = a.target, v = hueValue(t, tool.params), dflt = defaultsOf(def), put = patcher(toolId);
    var range = t.kind === 'hueOffset' ? [baseHue(t, tool.params) + t.range[0], baseHue(t, tool.params) + t.range[1]] : t.range;
    var defVal = t.kind === 'hueOffset' ? { hue: baseHue(t, tool.params) + (+dflt[t.key] || 0) } : { hue: dflt[t.key], amount: t.amount ? dflt[t.amount] : null };
    a.pop = UI.widgets.colorPopover({
      anchor: a.chip.el, title: targetLabel(t), mode: 'hue', hueRange: range, value: v, defaultValue: defVal,
      eyedropper: hasViewer() ? pickOptions(toolId, def, t, pickPlan(def)) : false, recentKey: RECENT_KEY,
      onInput: function (val, info) {
        var tl = S.getTool(toolId);
        if (tl) put(huePatch(def, t, val, tl.params), !!info.final);
      },
      onClose: function () { a.pop = null; a.chip.setExpanded(false); }
    });
    a.chip.setExpanded(true);
  }

  /** Wheel accessory: an eyedropper in the wheel's head with a menu: pick something neutral, pick a tint, choose a tint. */
  function wheelAccessory(tool, def, spec, wt, plan) {
    var toolId = tool.id, W = UI.widgets, name = labelOf(spec);
    var a = { ids: [wt.neutralize && wt.neutralize.id, wt.wheel && wt.wheel.id].filter(Boolean), pop: null };
    a.drop = W.dropper({
      title: name + ': neutralize or tint from a color' + (plan.primary && a.ids.indexOf(plan.primary.id) >= 0 ? '  (I: neutralize)' : ''),
      onClick: function () {
        if (activePick && activePick.toolId === toolId && a.ids.indexOf(activePick.targetId) >= 0) { cancelPick(); return; }
        var items = [{ header: name }];
        if (wt.neutralize && hasViewer()) {
          items.push({ label: 'Pick something neutral', title: pickInstruction(wt.neutralize), hint: plan.primary && plan.primary.id === wt.neutralize.id ? 'I' : null,
            onSelect: function () { startPick(toolId, wt.neutralize); } });
        }
        if (wt.wheel) {
          if (hasViewer()) items.push({ label: 'Pick a color to tint toward', title: pickInstruction(wt.wheel), onSelect: function () { startPick(toolId, wt.wheel); } });
          items.push({ label: 'Choose a tint color…', onSelect: function () { openWheelPopover(a, toolId, def, wt.wheel); } });
        }
        D.menu(a.drop.el, items);
      }
    });
    a.el = a.drop.el;
    a.setActive = function (on) { a.drop.setActive(on); };
    a.destroy = function () { if (a.pop) a.pop.close(false); a.drop.destroy(); };
    return a;
  }
  function openWheelPopover(a, toolId, def, t) {
    var tool = S.getTool(toolId);
    if (!tool || !LS.pick) return;
    var put = patcher(toolId);
    // The popover keeps the colour chosen; the wheel takes that colour's place on it (LS.pick.wheelFromColor).
    a.pop = UI.widgets.colorPopover({
      anchor: a.drop.el, title: targetLabel(t) + ' tint', mode: 'color', value: LS.pick.wheelColor(tool.params[t.key]),
      eyedropper: hasViewer() ? pickOptions(toolId, def, t, pickPlan(def)) : false, recentKey: RECENT_KEY,
      onInput: function (hex, info) { put(resolvePick(toolId, t, hex).patch, !!info.final); },
      onClose: function () { a.pop = null; }
    });
  }

  /** The White balance row (a tool-level neutralize target, e.g. Warm / Cool). */
  function neutralRow(tool, def, t, plan) {
    var a = { ids: [t.id] };
    a.drop = UI.widgets.dropper({ text: 'Pick', title: dropTitle(t, plan), onClick: function () { startPick(tool.id, t); } });
    // Its text is just "Pick": the accessible name says what it picks (the title only describes it).
    a.drop.el.setAttribute('aria-label', 'Pick white balance from the image' + (plan && plan.primary && plan.primary.id === t.id ? ' (I)' : ''));
    a.el = h('div', { class: 'gx-w ctl-pick' }, h('span', { class: 'ctl-pick-label', title: pickInstruction(t) }, 'White balance'), a.drop.el);
    a.setActive = function (on) { a.drop.setActive(on); };
    a.destroy = function () { a.drop.destroy(); };
    return a;
  }

  // ---------------------------------------------------------------------------
  // Fallback widgets (only used if UI.widgets lacks a factory)
  // ---------------------------------------------------------------------------
  function fallbackWidget(spec, label, value, onInput) {
    var el, setValue = function () {};
    var lab = h('span', { class: 'fb-label' }, label);
    switch (spec.type) {
      case 'number': {
        var min = typeof spec.min === 'number' ? spec.min : 0, max = typeof spec.max === 'number' ? spec.max : 1;
        var range = h('input', { type: 'range', min: min, max: max, step: stepOf(spec), value: value });
        var num = h('input', { type: 'number', class: 'field fb-num', min: min, max: max, step: stepOf(spec), value: value });
        range.addEventListener('input', function () { num.value = range.value; onInput(+range.value, { final: false }); });
        range.addEventListener('change', function () { onInput(+range.value, { final: true }); });
        num.addEventListener('change', function () { range.value = num.value; onInput(+num.value, { final: true }); });
        el = h('div', { class: 'fb fb-number' }, lab, range, num);
        setValue = function (v) { range.value = v; num.value = v; };
        break;
      }
      case 'bool': {
        var cb = h('input', { type: 'checkbox', checked: !!value });
        cb.addEventListener('change', function () { onInput(cb.checked, { final: true }); });
        el = h('label', { class: 'fb fb-bool' }, cb, lab);
        setValue = function (v) { cb.checked = !!v; };
        break;
      }
      case 'choice': {
        var sel = h('select', { class: 'field' }, (spec.options || []).map(function (o) { return h('option', { value: o.value }, o.label || o.value); }));
        sel.value = value;
        sel.addEventListener('change', function () { onInput(sel.value, { final: true }); });
        el = h('label', { class: 'fb fb-choice' }, lab, sel);
        setValue = function (v) { sel.value = v; };
        break;
      }
      case 'color': {
        var col = h('input', { type: 'color', value: value || '#808080' });
        col.addEventListener('input', function () { onInput(col.value, { final: false }); });
        col.addEventListener('change', function () { onInput(col.value, { final: true }); });
        el = h('label', { class: 'fb fb-color' }, lab, col);
        setValue = function (v) { col.value = v; };
        break;
      }
      case 'wheel':
      case 'point': {
        var ka = spec.type === 'wheel' ? 'angle' : 'x', kb = spec.type === 'wheel' ? 'amount' : 'y';
        var a = h('input', { type: 'number', class: 'field fb-num', step: spec.type === 'wheel' ? 1 : 0.01, value: value ? value[ka] : 0 });
        var b = h('input', { type: 'number', class: 'field fb-num', step: 0.01, value: value ? value[kb] : 0 });
        var send = function () { var o = {}; o[ka] = +a.value; o[kb] = +b.value; onInput(o, { final: true }); };
        a.addEventListener('change', send); b.addEventListener('change', send);
        el = h('div', { class: 'fb fb-pair' }, lab, h('span', { class: 'fb-k' }, ka), a, h('span', { class: 'fb-k' }, kb), b);
        setValue = function (v) { if (v) { a.value = v[ka]; b.value = v[kb]; } };
        break;
      }
      case 'lut': {
        var name = h('span', { class: 'fb-lutname' }, value ? (value.title || ('LUT ' + value.size)) : 'None');
        var load = h('button', { type: 'button', class: 'btn btn-sm' }, 'Load .cube…');
        var clear = h('button', { type: 'button', class: 'btn btn-sm' }, 'Clear');
        load.addEventListener('click', function () {
          UI.host.openFile({ accept: ['.cube'] }).then(function (f) {
            if (!f) return;
            try { onInput(LS.lut.packCube(LS.lut.parseCube(f.text)), { final: true }); }
            catch (e) { D.toast('Could not read ' + f.name + ': ' + e.message, { kind: 'error' }); }
          });
        });
        clear.addEventListener('click', function () { onInput(null, { final: true }); });
        el = h('div', { class: 'fb fb-lut' }, lab, name, load, clear);
        setValue = function (v) { name.textContent = v ? (v.title || ('LUT ' + v.size)) : 'None'; };
        break;
      }
      case 'curve':
        el = h('div', { class: 'fb fb-curve' }, lab, h('span', { class: 'muted' }, ' — curve editor unavailable'));
        break;
      default: {
        var t = h('input', { type: 'text', class: 'field', value: value === undefined ? '' : String(value) });
        t.addEventListener('change', function () { onInput(t.value, { final: true }); });
        el = h('label', { class: 'fb fb-text' }, lab, t);
        setValue = function (v) { t.value = v === undefined ? '' : String(v); };
      }
    }
    return { el: el, setValue: setValue, destroy: function () {}, fallback: true };
  }

  // ---------------------------------------------------------------------------
  // Widget factory
  // ---------------------------------------------------------------------------
  function makeWidget(tool, def, spec, opts) {
    opts = opts || {};
    var W = UI.widgets || {};
    var id = tool.id, key = spec.key;
    var label = opts.label || labelOf(spec);
    var value = tool.params[key];
    var dflt = defaultsOf(def)[key];
    function input(v, info) {
      S.setParam(id, key, v, { final: !!(info && info.final), source: 'controls' });
    }
    function change(v) {
      S.setParam(id, key, v, { final: true, source: 'controls' });
    }
    var w = null;
    var plan = cur && cur.plan;
    try {
      switch (spec.type) {
        case 'number':
          if (W.slider) {
            var ht = plan && !opts.compact && W.colorChip ? plan.hues[key] : null;
            var hacc = ht ? hueAccessory(tool, def, ht, plan) : null;
            w = W.slider({
              label: label,
              min: typeof spec.min === 'number' ? spec.min : 0,
              max: typeof spec.max === 'number' ? spec.max : Math.max(1, Math.abs(value) * 2),
              step: stepOf(spec), value: value, defaultValue: dflt, unit: spec.unit, display: spec.display,
              hint: spec.hint, gradient: ht && ht.kind === 'hueOffset' ? offsetGradient(ht, tool.params) : (isHue(spec) ? hueGradient(spec) : stopsGradient(spec.gradient)),
              compact: !!opts.compact, accessory: hacc ? hacc.els : null, onInput: input
            });
            if (hacc) { hacc.slider = w; registerAcc(hacc); }
          }
          break;
        case 'bool':
          if (W.toggle) w = W.toggle({ label: label, value: !!value, hint: spec.hint, onChange: function (b) { change(!!b); } });
          break;
        case 'choice':
          if (W.choice) w = W.choice({ label: label, options: spec.options || [], value: value, hint: spec.hint, onChange: change });
          break;
        case 'color':
          if (W.colorSwatch) {
            var ct = plan ? plan.swatches[key] : null;
            w = W.colorSwatch({
              label: label, value: value, hint: spec.hint, defaultValue: dflt, recentKey: RECENT_KEY,
              eyedropper: ct && hasViewer() ? pickOptions(id, def, ct, plan) : false, onInput: input
            });
            if (ct) {
              var sw = w;
              registerAcc({ ids: [ct.id], setActive: function (on) { if (sw.setDropActive) sw.setDropActive(on); } });
            }
          }
          break;
        case 'wheel':
          if (W.colorWheel) {
            var wt = plan && W.dropper ? plan.wheels[key] : null;
            var wacc = wt ? wheelAccessory(tool, def, spec, wt, plan) : null;
            w = W.colorWheel({ label: label, value: value, hint: spec.hint, size: opts.size || 120, actions: wacc ? wacc.el : null, onInput: input });
            if (wacc) registerAcc(wacc);
          }
          break;
        case 'curve':
          if (W.curveEditor) w = W.curveEditor({ label: label, value: value, onInput: input });
          break;
        case 'point':
          if (W.pointField) w = W.pointField({ label: label, value: value, hint: spec.hint, onInput: input });
          break;
        case 'lut':
          if (W.lutField) {
            w = W.lutField({
              label: label, value: value, hint: spec.hint, toolId: id,
              // Clear, Load .cube… and a dropped .cube (Browse… edits the tool through UI.luts).
              onInput: function (packed) {
                var t = S.getTool(id);
                if (!t) return;
                var nameSpec = S.findSpec(def, 'name'), vals = {};
                vals[key] = packed || null;
                // The chip label follows the LUT unless the user named it: an empty name or the
                // previous LUT's title is replaced.
                var prev = t.params[key], prevTitle = prev && typeof prev.title === 'string' ? prev.title : '';
                if (nameSpec && nameSpec.type === 'text' && (!t.params.name || t.params.name === prevTitle)) vals.name = packed && packed.title ? String(packed.title) : '';
                if (!Object.keys(vals).some(function (k) { return !same(vals[k], t.params[k]); })) return;
                // Always an undo step of its own: a click on Clear also closes an open LUT browser,
                // whose session must stay one step (one undo goes back to the LUT picked last).
                S.setParams(id, vals, { final: true, source: 'controls', newStep: true });
              }
            });
          }
          break;
        case 'text':
          if (W.textField) w = W.textField({ label: label, value: value === undefined ? '' : String(value), hint: spec.hint, onInput: input });
          break;
        default:
          break;
      }
    } catch (err) {
      if (window.console) console.error('[ChimeraFX] widget for ' + def.type + '.' + key + ' failed:', err);
      w = null;
    }
    if (!w || !w.el) w = fallbackWidget(spec, label, value, function (v, info) { S.setParam(id, key, v, { final: !!(info && info.final), source: 'controls' }); });
    // Factories show `hint` on their label; only the curve editor and native fallbacks need it on the root.
    if (spec.hint && w.el && !w.el.getAttribute('title') && (w.fallback || spec.type === 'curve')) w.el.setAttribute('title', spec.hint);
    return w;
  }

  // ---------------------------------------------------------------------------
  // Building
  // ---------------------------------------------------------------------------
  function register(key, spec, widget, rowEl) {
    cur.widgets[key] = widget;
    cur.rows[key] = rowEl;
    cur.specs[key] = spec;
    if (spec.type === 'curve') cur.curves.push(widget);
  }

  function paramRow(tool, def, spec) {
    var w = makeWidget(tool, def, spec);
    var el = h('div', { class: 'ctl-row ctl-' + spec.type, 'data-key': spec.key }, w.el);
    register(spec.key, spec, w, el);
    return el;
  }

  function wheelLayout(count) {
    // offsetWidth minus a fixed scrollbar allowance: the result must not change when the
    // pane's scrollbar appears after the content is added (that would flip the layout).
    var avail = (root && root.offsetWidth ? root.offsetWidth : 330) - 10 - 28;
    var cols = count >= 3 && avail >= 288 ? 3 : (count >= 2 && avail >= 196 ? 2 : 1);
    var size = Math.floor((avail - (cols - 1) * 10) / cols) - 4;
    return { cols: cols, size: D.clamp(size, 78, cols === 1 ? 176 : 132) };
  }

  function levelLabel(wheelSpec, levelSpec) {
    var wl = labelOf(wheelSpec), ll = labelOf(levelSpec);
    if (ll.toLowerCase().indexOf(wl.toLowerCase()) === 0 && ll.length > wl.length + 1) {
      ll = ll.slice(wl.length).trim();
      ll = ll.charAt(0).toUpperCase() + ll.slice(1);
    }
    return ll;
  }

  /** Signature of the wheel layouts the current panel width calls for ('' when there are no wheels). */
  function layoutSig() {
    if (!cur || !cur.wheelCounts.length) return '';
    return cur.wheelCounts.map(function (n) { var l = wheelLayout(n); return n + ':' + l.cols + 'x' + l.size; }).join('|');
  }

  function wheelGrid(tool, def, wheels) {
    var lay = wheelLayout(wheels.length);
    if (cur) cur.wheelCounts.push(wheels.length);
    var grid = h('div', { class: 'wheel-grid', style: { gridTemplateColumns: 'repeat(' + lay.cols + ', minmax(0, 1fr))' } });
    wheels.forEach(function (spec) {
      var w = makeWidget(tool, def, spec, { size: lay.size });
      var cell = h('div', { class: 'wheel-cell', 'data-key': spec.key }, w.el);
      register(spec.key, spec, w, cell);
      var lv = S.findSpec(def, spec.key + 'Level');
      if (lv && lv.type === 'number') {
        var lw = makeWidget(tool, def, lv, { label: levelLabel(spec, lv), compact: lay.cols === 1 });
        var lrow = h('div', { class: 'wheel-level', 'data-key': lv.key }, lw.el);
        register(lv.key, lv, lw, lrow);
        cell.appendChild(lrow);
      }
      grid.appendChild(cell);
    });
    return grid;
  }

  function moreSection(body) {
    var btn = h('button', { type: 'button', class: 'more-toggle', 'aria-expanded': moreOpen ? 'true' : 'false' },
      h('span', { class: 'more-chev' }, D.icon('chevronRight', 12)), h('span', null, 'More'));
    var wrap = h('div', { class: ['ctl-more', moreOpen && 'is-open'] }, btn, body);
    btn.addEventListener('click', function () {
      moreOpen = !moreOpen;
      wrap.classList.toggle('is-open', moreOpen);
      btn.setAttribute('aria-expanded', moreOpen ? 'true' : 'false');
    });
    return wrap;
  }

  function buildParams(tool, def) {
    var main = h('div', { class: 'ctl-params' });
    var adv = h('div', { class: 'ctl-more-body' });
    var consumed = Object.create(null);
    // A tool-level neutralize target (Warm / Cool): the White balance eyedropper comes first.
    if (cur && cur.plan && cur.plan.neutralize && hasViewer() && UI.widgets && UI.widgets.dropper) {
      main.appendChild(registerAcc(neutralRow(tool, def, cur.plan.neutralize, cur.plan)).el);
    }
    def.params.forEach(function (s) {
      if (s.type !== 'wheel') return;
      var lv = S.findSpec(def, s.key + 'Level');
      if (lv && lv.type === 'number') consumed[lv.key] = true;
    });
    var mainWheels = def.params.filter(function (s) { return s.type === 'wheel' && !s.advanced; });
    var advWheels = def.params.filter(function (s) { return s.type === 'wheel' && s.advanced; });
    var mainWheelsDone = false, advWheelsDone = false;
    def.params.forEach(function (spec) {
      if (consumed[spec.key]) return;
      if (spec.type === 'wheel') {
        if (!spec.advanced && !mainWheelsDone) { main.appendChild(wheelGrid(tool, def, mainWheels)); mainWheelsDone = true; }
        else if (spec.advanced && !advWheelsDone) { adv.appendChild(wheelGrid(tool, def, advWheels)); advWheelsDone = true; }
        return;
      }
      (spec.advanced ? adv : main).appendChild(paramRow(tool, def, spec));
    });
    var out = [main];
    if (adv.childNodes.length) out.push(moreSection(adv));
    if (!def.params.length) out.push(h('p', { class: 'ctl-note' }, 'This tool has no settings.'));
    return h('div', { class: 'ctl-body' }, out);
  }

  function iconButton(icon, title, onClick, extraClass) {
    var b = h('button', { type: 'button', class: ['icon-btn', extraClass], title: title, 'aria-label': title }, D.icon(icon, 16));
    b.addEventListener('click', onClick);
    return b;
  }

  function buildHeader(tool, def) {
    var id = tool.id;
    var eye = iconButton(tool.enabled === false ? 'eyeOff' : 'eye', shortcutTitle('Enable / disable', 'E'), function () { S.toggleTool(id); }, 'ctl-eye');
    var reset = iconButton('reset', 'Reset all settings', function () { S.resetTool(id); });
    var dup = iconButton('duplicate', shortcutTitle('Duplicate', MOD + 'D'), function () { S.duplicateTool(id); });
    var del = iconButton('trash', shortcutTitle('Remove', '⌫'), function () { S.removeTool(id); }, 'is-danger');
    var stageCtl;
    var stages = LS.allowedStages(def); // home stages, then Top
    if (stages.length > 1) {
      stageCtl = h('select', { class: 'stage-select', title: 'Move to another stage (Top: above everything, at full strength)', 'aria-label': 'Stage' },
        stages.map(function (sid) { return h('option', { value: sid }, S.stageLabel(sid)); }));
      stageCtl.value = tool.stage;
      stageCtl.addEventListener('change', function () {
        if (!S.moveTool(id, stageCtl.value)) stageCtl.value = (S.getTool(id) || tool).stage;
      });
    } else {
      stageCtl = h('span', { class: 'stage-label' }, S.stageLabel(tool.stage));
    }
    var note = h('div', { class: 'ctl-disabled-note' }, D.icon('eyeOff', 13), h('span', null, 'Disabled — this tool is skipped. Press E to enable.'));
    var head = h('div', { class: ['ctl-head', tool.enabled === false && 'is-disabled'] },
      h('div', { class: 'ctl-title-row' },
        h('span', { class: 'ctl-icon' }, D.toolIcon(def.icon, 18)),
        h('div', { class: 'ctl-titles' },
          h('div', { class: 'ctl-name', title: def.name }, def.name),
          h('div', { class: 'ctl-sub' }, h('span', { class: 'stage-dot stage-' + tool.stage }), stageCtl, h('span', { class: 'ctl-group' }, def.group || ''))),
        h('div', { class: 'ctl-actions' }, eye, reset, dup, del)),
      def.description ? h('p', { class: 'ctl-desc' }, def.description) : null,
      note);
    cur.head = { el: head, eye: eye, stage: stageCtl };
    return head;
  }

  function updateHeader(tool) {
    if (!cur || !cur.head) return;
    var off = tool.enabled === false;
    cur.head.el.classList.toggle('is-disabled', off);
    D.empty(cur.head.eye).appendChild(D.icon(off ? 'eyeOff' : 'eye', 16));
    cur.head.eye.setAttribute('aria-pressed', off ? 'false' : 'true');
    if (cur.head.stage && cur.head.stage.tagName === 'SELECT') cur.head.stage.value = tool.stage;
    var dot = D.$('.stage-dot', cur.head.el);
    if (dot) dot.className = 'stage-dot stage-' + tool.stage;
  }

  function emptyState() {
    // What the chain strip shows: the active pass and the Top group.
    var pass = S.pass();
    var n = (pass && pass.tools ? pass.tools.length : 0) + (S.look ? LS.look.topTools(S.look).length : 0);
    var total = S.look ? LS.look.allTools(S.look).length : 0;
    var browse = h('button', { type: 'button', class: 'btn btn-sm' }, D.icon('plus', 14), h('span', null, 'Browse tools'));
    browse.addEventListener('click', function () { S.emit('showTools'); });
    var title, text;
    if (n) {
      title = 'No tool selected';
      text = 'Click a tool in the chain below to adjust it.';
    } else if (total) {
      title = 'This pass is empty';
      text = 'Add tools from the library to stack them in “' + (pass ? pass.name : 'this pass') + '”: Subject → Matte → Lens → Camera → Post. Tools in Top apply to the whole look.';
    } else {
      title = 'Start building a look';
      text = 'Add tools from the library and stack them along the light path: Subject → Matte → Lens → Camera → Post, with Top for anything that should sit above it all at full strength. A look can also stack several passes, each blended in at its own opacity. Looks you save appear on the left.';
    }
    return h('div', { class: 'ctl-empty' },
      h('div', { class: 'ctl-empty-icon' }, D.icon('sliders', 28)),
      h('div', { class: 'ctl-empty-title' }, title),
      h('p', { class: 'ctl-empty-text' }, text),
      browse);
  }

  function destroyCurrent() {
    if (!cur) return;
    cur.acc.forEach(function (a) { if (a.destroy) { try { a.destroy(); } catch (e) { /* ignore */ } } });
    Object.keys(cur.widgets).forEach(function (k) {
      var w = cur.widgets[k];
      if (w && w.destroy) { try { w.destroy(); } catch (e) { /* ignore */ } }
    });
    cur = null;
  }

  function render() {
    if (!root) return;
    destroyCurrent();
    var scroll = root.scrollTop;
    D.empty(root);
    var tool = S.selectedTool();
    if (!tool) { root.appendChild(emptyState()); return; }
    var def = S.def(tool);
    if (!def) { root.appendChild(h('div', { class: 'ctl-empty' }, 'Unknown tool “' + tool.type + '”.')); return; }
    cur = { toolId: tool.id, type: tool.type, widgets: Object.create(null), rows: Object.create(null), specs: Object.create(null), curves: [], head: null, wheelCounts: [], layout: '',
      plan: pickPlan(def), acc: [] };
    root.appendChild(buildHeader(tool, def));
    root.appendChild(buildParams(tool, def));
    paintActivePick();
    cur.layout = layoutSig();
    syncVisibility(tool);
    feedHistogram();
    root.scrollTop = cur && C._lastTool === tool.id ? scroll : 0;
    C._lastTool = tool.id;
  }
  C.render = render;

  // ---------------------------------------------------------------------------
  // Sync with state
  // ---------------------------------------------------------------------------
  function syncValues(tool, keys) {
    Object.keys(cur.widgets).forEach(function (k) {
      if (keys && keys.indexOf(k) < 0) return;
      var w = cur.widgets[k];
      if (w && w.setValue) { try { w.setValue(tool.params[k]); } catch (e) { if (window.console) console.error(e); } }
    });
  }

  function syncVisibility(tool) {
    if (!cur) return;
    Object.keys(cur.rows).forEach(function (k) {
      var show = S.paramVisible(cur.specs[k], tool.params);
      cur.rows[k].style.display = show ? '' : 'none';
    });
    D.$$('.ctl-more', root).forEach(function (m) {
      var any = D.$$('.ctl-more-body > [data-key], .ctl-more-body .wheel-cell', m).some(function (r) { return r.style.display !== 'none'; });
      m.style.display = any ? '' : 'none';
    });
  }

  function onLook(e) {
    if (!e || !root) return;
    var tool = S.selectedTool();
    if (!cur) { render(); return; }
    if (!tool || tool.id !== cur.toolId || tool.type !== cur.type) { render(); return; }
    switch (e.kind) {
      case 'params':
        if (e.toolId !== tool.id) return;
        syncAccessories(tool);
        if (e.source === 'controls' && e.key) { syncVisibility(tool); return; }
        syncValues(tool, e.key ? [e.key] : (e.keys || null));
        syncVisibility(tool);
        return;
      case 'toggle':
        if (e.toolId === tool.id) updateHeader(tool);
        return;
      case 'structure':
        updateHeader(tool);
        return;
      case 'replace':
        syncValues(tool, null);
        syncVisibility(tool);
        updateHeader(tool);
        syncAccessories(tool);
        return;
      default:
        return;
    }
  }

  function feedHistogram() {
    if (!cur || !cur.curves.length || !UI.scopes || typeof UI.scopes.histogram !== 'function') return;
    var d = UI.renderer && UI.renderer.lastFrame;
    var data, w, hh;
    if (d && d.imageData) { data = d.imageData.data; w = d.width; hh = d.height; }
    else if (UI.renderer && UI.renderer.preview) { data = UI.renderer.preview.rgba; w = UI.renderer.preview.width; hh = UI.renderer.preview.height; }
    else return;
    var hist;
    try { hist = UI.scopes.histogram(data, w, hh); } catch (e) { return; }
    cur.curves.forEach(function (cw) { if (cw && cw.setHistogram) { try { cw.setHistogram(hist); } catch (e) { /* ignore */ } } });
  }

  function onFrame(f) {
    if (!cur || !cur.curves.length || !f || f.interactive || histTimer) return;
    histTimer = setTimeout(function () { histTimer = null; feedHistogram(); }, 140);
  }

  function onSelect() {
    var tool = S.selectedTool();
    // Undo/redo and look loads re-emit 'select' even when the same tool stays selected; its
    // widgets were already synced by the preceding 'look' event, so keep them (and the focus).
    if (cur && tool && tool.id === cur.toolId && tool.type === cur.type) return;
    render();
  }

  C.init = function (container) {
    root = container;
    S.on('select', onSelect);
    S.on('look', onLook);
    S.on('frame', onFrame);
    // Another pass became active: the empty state describes the pass the chain shows.
    S.on('pass', function () { if (!cur) render(); });
    // The I key (UI.state): the selected tool's primary pick target; again (or with any pick running) cancels.
    S.on('pickRequest', function (e) {
      if (UI.viewer && typeof UI.viewer.eyedropperActive === 'function' && UI.viewer.eyedropperActive()) { UI.viewer.cancelEyedropper(); return; }
      if (e && e.toolId) startPick(e.toolId, null);
    });
    render();
  };

  /** Re-lays out (wheel sizes) when the panel width calls for a different layout. Skipped while hidden. */
  C.relayout = D.debounce(function () {
    if (!cur || !root || !root.offsetWidth || !cur.wheelCounts.length) return;
    if (layoutSig() !== cur.layout) render();
  }, 150);
})(window.ChimeraFXUI, window.ChimeraFX);
