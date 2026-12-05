/*
 * ChimeraFX Studio — widgets (UI.widgets).
 *
 * Generic controls that the controls panel builds from tool param specs:
 *   slider · toggle · choice · colorSwatch · colorWheel · curveEditor ·
 *   pointField · lutField · textField   (+ numberField, gradients helpers)
 *
 * Contract (docs/UI.md → "Module contracts"):
 *   - every factory returns { el, setValue(v), destroy() } (extras are listed in
 *     the API block at the end of this file);
 *   - value widgets call onInput(value, { final }) while the user interacts;
 *     final === true exactly once at the end of each gesture (pointer release,
 *     key release, Enter / blur in a field, reset, popover close). Use the
 *     non-final calls for live preview and the final one to commit an undo step;
 *   - toggle and choice call onChange(value) (one call per user change);
 *   - setValue(v) never calls back; destroy() removes every listener (including
 *     document-level ones) and detaches el.
 *
 * Only standard DOM APIs are used here (no dependency on UI.dom). Styles ship in
 * ui/widgets.css and are ALSO injected as <style id="gx-widgets-css"> on the first
 * factory call (nothing touches the DOM at load time) unless that stylesheet is
 * already applied, so the widgets render correctly in every host (the build only
 * copies ui/styles.css). All classes are prefixed gx-.
 */
(function (UI, LS) {
  'use strict';
  UI = UI || (window.ChimeraFXUI = window.ChimeraFXUI || {});

  var doc = window.document;
  var MINUS = '−';
  var SVGNS = 'http://www.w3.org/2000/svg';
  var TAU = Math.PI * 2;
  var hasOwn = Object.prototype.hasOwnProperty;
  var seq = 0;
  function noop() {}

  // ---------------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------------
  function engine() { return LS || window.ChimeraFX || null; }
  function uid(prefix) { seq += 1; return 'gx-' + prefix + '-' + seq; }
  function clamp(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }
  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function round4(x) { return Math.round(x * 10000) / 10000; }
  function wrap360(d) { d = d % 360; return d < 0 ? d + 360 : d; }
  function pixelRatio() { var r = window.devicePixelRatio || 1; return r < 1 ? 1 : (r > 3 ? 3 : r); }
  function raf(fn) { return window.requestAnimationFrame ? window.requestAnimationFrame(fn) : setTimeout(fn, 16); }
  function focusQuiet(node) {
    try { node.focus({ preventScroll: true }); } catch (e) { try { node.focus(); } catch (e2) { /* ignore */ } }
  }

  function el(tag, attrs, children) {
    var node = doc.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (!hasOwn.call(attrs, k)) continue;
        var v = attrs[k];
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = String(v);
        else node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    if (children !== undefined && children !== null) appendAll(node, children);
    return node;
  }
  function appendAll(node, kids) {
    if (!Array.isArray(kids)) kids = [kids];
    for (var i = 0; i < kids.length; i++) {
      var c = kids[i];
      if (c === null || c === undefined || c === false) continue;
      node.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
    }
  }
  function detach(node) { if (node && node.parentNode) node.parentNode.removeChild(node); }
  function svgEl(tag, attrs) {
    var n = doc.createElementNS(SVGNS, tag);
    if (attrs) for (var k in attrs) if (hasOwn.call(attrs, k)) n.setAttribute(k, String(attrs[k]));
    return n;
  }

  // Icons: 24-unit grid, 1.5px non-scaling stroke (same style as the app icon set).
  var ICONS = {
    close: 'M7 7l10 10M17 7L7 17',
    eyedropper: 'M13.6 8.1l-7.9 7.9-.95 3.25 3.25-.95 7.9-7.9M12 6.5l5.5 5.5M14.2 8.7l3.45-3.45a1.95 1.95 0 0 1 2.75 2.75L16.95 11.45',
    screen: 'M4.75 5.25h14.5a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4.75a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zM9 19.75h6M12 16.25v3.5M12 8.25v4.5M9.75 10.5h4.5',
    chevronDown: 'M7.5 10l4.5 4.5 4.5-4.5',
    reset: 'M5.42 14.89A7 7 0 1 0 7.05 7.55M7.05 3.8v3.75h3.75',
    folder: 'M3.75 6.9a1.65 1.65 0 0 1 1.65-1.65h3.9l2.25 2.4h7.05a1.65 1.65 0 0 1 1.65 1.65v8.4a1.65 1.65 0 0 1-1.65 1.65H5.4a1.65 1.65 0 0 1-1.65-1.65z'
  };
  function icon(name, size) {
    size = size || 16;
    var svg = svgEl('svg', {
      viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false', class: 'gx-icon'
    });
    svg.appendChild(svgEl('path', { d: ICONS[name] || '', 'vector-effect': 'non-scaling-stroke' }));
    return svg;
  }

  /** Listener bag: every widget registers through one so destroy() can undo it all. */
  function Bag() { this.offs = []; }
  Bag.prototype.on = function (target, type, fn, capture) {
    capture = !!capture;
    target.addEventListener(type, fn, capture);
    this.offs.push(function () { target.removeEventListener(type, fn, capture); });
    return fn;
  };
  Bag.prototype.add = function (off) { this.offs.push(off); };
  Bag.prototype.clear = function () {
    var offs = this.offs;
    this.offs = [];
    for (var i = offs.length - 1; i >= 0; i--) { try { offs[i](); } catch (e) { /* ignore */ } }
  };

  /**
   * Pointer drag with pointer capture. h.start(e) -> false to ignore the press;
   * h.move(e); h.end(e|null, cancelled). Primary button / touch / pen only.
   */
  function pointerDrag(target, bag, h) {
    var active = null;
    function finish(e, cancelled) {
      var id = active;
      active = null;
      try { if (target.hasPointerCapture && target.hasPointerCapture(id)) target.releasePointerCapture(id); } catch (err) { /* ignore */ }
      if (h.end) h.end(e, cancelled);
    }
    bag.on(target, 'pointerdown', function (e) {
      if (active !== null) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (h.start(e) === false) return;
      active = e.pointerId;
      try { target.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    bag.on(target, 'pointermove', function (e) { if (active !== null && e.pointerId === active && h.move) h.move(e); });
    bag.on(target, 'pointerup', function (e) { if (active !== null && e.pointerId === active) finish(e, false); });
    bag.on(target, 'pointercancel', function (e) { if (active !== null && e.pointerId === active) finish(e, true); });
    bag.on(target, 'lostpointercapture', function (e) { if (active !== null && e.pointerId === active) finish(e, false); });
    return {
      active: function () { return active !== null; },
      cancel: function () { if (active !== null) finish(null, true); }
    };
  }

  /** Calls cb when target's box changes size (ResizeObserver, or window resize + polling fallback). */
  function observeSize(target, cb) {
    if (typeof window.ResizeObserver === 'function') {
      var ro = new window.ResizeObserver(function () { cb(); });
      ro.observe(target);
      return function () { ro.disconnect(); };
    }
    var stopped = false, tries = 0;
    var onResize = function () { cb(); };
    window.addEventListener('resize', onResize);
    (function poll() {
      if (stopped) return;
      if (target.clientWidth > 0) cb();
      else if (tries++ < 240) raf(poll);
    })();
    return function () { stopped = true; window.removeEventListener('resize', onResize); };
  }

  function setDisabled(root, d) {
    d = !!d;
    root.classList.toggle('gx-disabled', d);
    root.setAttribute('aria-disabled', d ? 'true' : 'false');
    if ('inert' in root) root.inert = d;
  }

  // ---------------------------------------------------------------------------
  // Number formatting / parsing
  // ---------------------------------------------------------------------------
  /** Number of decimals needed to show multiples of `step` exactly (0..6). */
  function decimalsOf(step) {
    if (!(step > 0)) return 2;
    for (var d = 0; d < 6; d++) {
      var m = step * Math.pow(10, d);
      if (Math.abs(m - Math.round(m)) < 1e-7 * Math.max(1, m)) return d;
    }
    return 6;
  }
  function niceStep(range) { return Math.pow(10, Math.floor(Math.log(Math.max(1e-9, range) / 100) / Math.LN10)); }
  /** Fixed decimals, typographic minus, optional + for positives, never "-0". */
  function fmt(v, dec, plus) {
    if (!isNum(v)) return '';
    var s = v.toFixed(dec);
    if (+s === 0) return (0).toFixed(dec);
    if (s.charAt(0) === '-') return MINUS + s.slice(1);
    return plus ? '+' + s : s;
  }
  /** Lenient parse: "−1.5", "+2", "50 %", "0,25", "1e-3". NaN when nothing numeric leads. */
  function parseNum(str) {
    if (typeof str === 'number') return str;
    var s = String(str === undefined || str === null ? '' : str).trim().replace(/[−‒–]/g, '-').replace(/\s+/g, '');
    if (s.indexOf(',') >= 0 && s.indexOf('.') < 0) s = s.replace(',', '.');
    var m = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?/i.exec(s);
    return m ? parseFloat(m[0]) : NaN;
  }
  function unitText(u) {
    if (!u) return '';
    if (u === 'x') return '×';
    if (u === 'deg') return '°';
    return String(u);
  }
  function isWordUnit(u) { return /[a-z]{2,}/i.test(u); }

  // ---------------------------------------------------------------------------
  // Color helpers (display-space hex / HSV)
  // ---------------------------------------------------------------------------
  function normHex(v) {
    var s = String(v === undefined || v === null ? '' : v).trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(s)) s = s.charAt(0) + s.charAt(0) + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2);
    return /^[0-9a-f]{6}$/i.test(s) ? '#' + s.toLowerCase() : null;
  }
  function hsvInto(h, s, v, out) {
    h = wrap360(h) / 60;
    var i = Math.floor(h), f = h - i, p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
    switch (i % 6) {
      case 0: out[0] = v; out[1] = t; out[2] = p; break;
      case 1: out[0] = q; out[1] = v; out[2] = p; break;
      case 2: out[0] = p; out[1] = v; out[2] = t; break;
      case 3: out[0] = p; out[1] = q; out[2] = v; break;
      case 4: out[0] = t; out[1] = p; out[2] = v; break;
      default: out[0] = v; out[1] = p; out[2] = q;
    }
    return out;
  }
  function hexToHsv(hex) {
    var n = parseInt(hex.slice(1), 16);
    var r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, h = 0;
    if (d > 0) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    return [h, max > 0 ? d / max : 0, max];
  }
  function to255(x) { return Math.round(clamp(x, 0, 1) * 255); }
  function rgbHex(r, g, b) { return '#' + ((1 << 24) | (to255(r) << 16) | (to255(g) << 8) | to255(b)).toString(16).slice(1); }
  function hsvToHex(h, s, v) { var c = hsvInto(h, s, v, [0, 0, 0]); return rgbHex(c[0], c[1], c[2]); }
  function cssRgb(c) { return 'rgb(' + to255(c[0]) + ',' + to255(c[1]) + ',' + to255(c[2]) + ')'; }

  /** CSS gradient over a range of HSV hues (for hue sliders), e.g. hueGradient(0, 360). */
  function hueGradient(from, to) {
    from = isNum(from) ? from : 0;
    to = isNum(to) ? to : 360;
    var n = Math.max(2, Math.ceil(Math.abs(to - from) / 30) + 1), stops = [], c = [0, 0, 0];
    for (var i = 0; i < n; i++) {
      var t = i / (n - 1);
      stops.push(cssRgb(hsvInto(from + (to - from) * t, 0.85, 0.95, c)) + ' ' + (t * 100).toFixed(1) + '%');
    }
    return 'linear-gradient(90deg, ' + stops.join(', ') + ')';
  }
  var GRADIENTS = {
    hue: hueGradient,
    temperature: 'linear-gradient(90deg, #4b84f0 0%, #b9c7dc 50%, #f3a24c 100%)',
    tint: 'linear-gradient(90deg, #4cbf6a 0%, #c9cdc9 50%, #d25ec4 100%)',
    saturation: 'linear-gradient(90deg, #808080 0%, #d8564a 100%)',
    luminance: 'linear-gradient(90deg, #000 0%, #fff 100%)'
  };

  // ---------------------------------------------------------------------------
  // Styles
  // ---------------------------------------------------------------------------
  var stylesDone = false;
  /** Injects the widget CSS once, unless ui/widgets.css is already applied. */
  function ensureStyles() {
    if (stylesDone || !doc) return;
    stylesDone = true;
    if (doc.getElementById('gx-widgets-css')) return;
    try {
      var marker = window.getComputedStyle(doc.documentElement).getPropertyValue('--gx-widgets-css');
      if (marker && String(marker).trim()) return;
    } catch (e) { /* ignore */ }
    var st = doc.createElement('style');
    st.id = 'gx-widgets-css';
    st.textContent = CSS;
    var head = doc.head || doc.getElementsByTagName('head')[0] || doc.documentElement;
    // Prepended so the app's own stylesheets win on equal specificity.
    head.insertBefore(st, head.firstChild);
  }

  // ---------------------------------------------------------------------------
  // numberField — compact editable number (also used inside slider / wheel / point)
  //   { value, min, max, step, scale, decimals, plus, unit, wrap, ariaLabel, scrub, onChange(v, { final }) }
  //   scale: display multiplier (100 for percent). wrap: modulus (360 for angles).
  //   scrub: optional element that scrubs the value when dragged horizontally.
  // ---------------------------------------------------------------------------
  function numberField(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var min = isNum(o.min) ? o.min : -Infinity, max = isNum(o.max) ? o.max : Infinity;
    var step = o.step > 0 ? o.step : 0.01;
    var sdec = decimalsOf(step);
    var scale = isNum(o.scale) && o.scale !== 0 ? o.scale : 1;
    var dec = isNum(o.decimals) ? o.decimals : Math.min(4, decimalsOf(step * scale));
    var plus = !!o.plus;
    var mod = isNum(o.wrap) && o.wrap > 0 ? o.wrap : 0;
    var onChange = typeof o.onChange === 'function' ? o.onChange : noop;
    var unit = unitText(o.unit);
    var value = normalize(isNum(o.value) ? o.value : (isFinite(min) ? min : 0));
    var editing = false, keyPending = false, scrubPending = false, selectOnUp = false, invalidTimer = 0;

    var input = el('input', {
      class: 'gx-num', type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
      autocorrect: 'off', autocapitalize: 'off', 'aria-label': o.ariaLabel || null
    });
    var unitEl = unit ? el('span', { class: 'gx-unit' + (isWordUnit(unit) ? ' is-word' : ''), text: unit, 'aria-hidden': 'true' }) : null;
    var root = el('span', { class: 'gx-numwrap' }, [input, unitEl]);

    function normalize(v) {
      if (mod) v = ((v % mod) + mod) % mod;
      v = Math.round(v / step) * step;
      if (mod && v >= mod) v -= mod;
      v = clamp(v, min, max);
      return +v.toFixed(sdec);
    }
    function textOf(v) { return fmt(v * scale, dec, plus); }
    function show() { input.value = textOf(value); }
    function fitWidth() {
      var a = textOf(isFinite(min) ? min : -999), b = textOf(isFinite(max) ? max : 9999);
      var chars = Math.max(a.length, b.length, 2);
      input.style.width = 'calc(' + chars + 'ch + 8px)';
    }
    function flashInvalid() {
      input.classList.add('is-invalid');
      clearTimeout(invalidTimer);
      invalidTimer = setTimeout(function () { input.classList.remove('is-invalid'); }, 900);
    }
    function commit() {
      var raw = parseNum(input.value);
      editing = false;
      if (!isFinite(raw)) { flashInvalid(); show(); return; }
      var v = normalize(raw / scale);
      var changed = v !== value;
      value = v;
      show();
      if (changed) onChange(value, { final: true });
    }
    function nudge(dir, big) {
      if (editing) commit();
      var v = normalize(value + dir * step * (big ? 10 : 1));
      if (v !== value) { value = v; show(); keyPending = true; onChange(value, { final: false }); }
      input.select();
    }

    bag.on(input, 'focus', function () { editing = false; show(); input.select(); });
    bag.on(input, 'input', function () { editing = true; input.classList.remove('is-invalid'); });
    bag.on(input, 'blur', function () {
      if (editing) commit();
      if (keyPending) { keyPending = false; onChange(value, { final: true }); }
    });
    bag.on(input, 'keydown', function (e) {
      var k = e.key;
      if (k === 'Enter') { e.preventDefault(); commit(); if (keyPending) { keyPending = false; onChange(value, { final: true }); } input.select(); }
      else if (k === 'Escape') { e.preventDefault(); if (editing) { editing = false; show(); input.select(); } else input.blur(); }
      else if (k === 'ArrowUp' || k === 'ArrowDown') { e.preventDefault(); nudge(k === 'ArrowUp' ? 1 : -1, e.shiftKey); }
      else if (k === 'Tab') return;
      // Keep plain typing away from global shortcuts (Delete, E, \ ...).
      if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
    });
    bag.on(input, 'keyup', function (e) {
      if (keyPending && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { keyPending = false; onChange(value, { final: true }); }
    });
    // Select-all on click-to-focus without the mouseup undoing the selection.
    bag.on(input, 'pointerdown', function () { if (doc.activeElement !== input) selectOnUp = true; });
    bag.on(input, 'mouseup', function (e) { if (selectOnUp) { selectOnUp = false; e.preventDefault(); input.select(); } });

    if (o.scrub && o.scrub.nodeType === 1) {
      var sd = null, scrubEl = o.scrub;
      scrubEl.classList.add('gx-scrub');
      if (!scrubEl.title) scrubEl.title = 'Drag to adjust (Shift = fine)';
      pointerDrag(scrubEl, bag, {
        start: function (e) {
          if (editing) commit();
          e.preventDefault();
          sd = { x: e.clientX, v: value, fine: !!e.shiftKey };
          return true;
        },
        move: function (e) {
          if (!sd) return;
          var fine = !!e.shiftKey;
          if (fine !== sd.fine) { sd.x = e.clientX; sd.v = value; sd.fine = fine; }
          var span = (isFinite(min) && isFinite(max)) ? (max - min) : step * 250;
          var perPx = Math.max(step * 0.5, span / 250) * (fine ? 0.1 : 1);
          var v = normalize(sd.v + (e.clientX - sd.x) * perPx);
          if (v !== value) { value = v; show(); scrubPending = true; onChange(value, { final: false }); }
        },
        end: function () {
          sd = null;
          if (scrubPending) { scrubPending = false; onChange(value, { final: true }); }
        }
      });
    }

    fitWidth();
    show();
    return {
      el: root,
      input: input,
      setValue: function (v) {
        if (!isNum(v)) return;
        value = normalize(v);
        if (!(editing && doc.activeElement === input)) show();
      },
      getValue: function () { return value; },
      /** Formatted value with unit, e.g. "+1.25 stops", "35°" (for aria-valuetext). */
      text: function (v) { return textOf(normalize(v === undefined ? value : v)) + (unit ? (isWordUnit(unit) ? ' ' : '') + unit : ''); },
      setMuted: function (m) { root.classList.toggle('is-muted', !!m); },
      destroy: function () { clearTimeout(invalidTimer); bag.clear(); detach(root); }
    };
  }

  // ---------------------------------------------------------------------------
  // slider({ label, min, max, step, value, defaultValue, unit, display, hint, gradient,
  //          compact, accessory, onInput(v, { final }) })
  //   accessory: element(s) shown between the label and the value (e.g. a hue chip + an
  //   eyedropper button); setGradient(css) changes the track's gradient.
  // ---------------------------------------------------------------------------
  function slider(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var min = isNum(o.min) ? o.min : 0, max = isNum(o.max) ? o.max : 1;
    if (max < min) { var tmp = min; min = max; max = tmp; }
    var range = (max - min) || 1;
    var step = o.step > 0 ? o.step : niceStep(range);
    var sdec = decimalsOf(step);
    var pct = o.display === 'percent';
    var hasDef = isNum(o.defaultValue);
    var def = hasDef ? clamp(o.defaultValue, min, max) : null;
    var origin = (min < 0 && max > 0) ? 0 : min;
    var onInput = typeof o.onInput === 'function' ? o.onInput : noop;
    var value = quant(isNum(o.value) ? o.value : (hasDef ? def : min));
    var pending = false, keyPending = false, drag = null, destroyed = false;
    var id = uid('sl');

    function quant(v) { v = clamp(Math.round(v / step) * step, min, max); return +v.toFixed(sdec); }

    var acc = o.accessory && !o.compact ? el('span', { class: 'gx-acc' }, o.accessory) : null;
    var root = el('div', { class: 'gx-w gx-slider' + (o.compact ? ' gx-compact' : '') + (o.gradient ? ' gx-has-gradient' : '') + (acc ? ' gx-has-acc' : '') });
    var label = el('span', { class: 'gx-label', id: id + '-label', text: o.label || '' });
    var tip = [];
    if (o.hint) tip.push(o.hint);
    if (hasDef) tip.push('Double-click to reset');
    if (tip.length) label.title = tip.join('\n');
    var field = numberField({
      value: value, min: min, max: max, step: step, scale: pct ? 100 : 1, unit: pct ? '%' : o.unit,
      plus: min < 0 || o.unit === 'stops', ariaLabel: (o.label || 'Value') + (pct ? ' (percent)' : ''),
      onChange: function (v, info) { change(v, info.final); }
    });
    var rail = el('div', { class: 'gx-rail' });
    if (o.gradient) rail.style.background = String(o.gradient);
    var fill = el('div', { class: 'gx-fill' });
    var tick = el('div', { class: 'gx-tick' });
    var thumb = el('div', { class: 'gx-thumb' });
    var inner = el('div', { class: 'gx-track-inner' }, [fill, tick, thumb]);
    var track = el('div', {
      class: 'gx-track', role: 'slider', tabindex: '0', 'aria-valuemin': String(min), 'aria-valuemax': String(max),
      'aria-orientation': 'horizontal'
    }, [rail, inner]);
    if (o.label) track.setAttribute('aria-labelledby', id + '-label'); else track.setAttribute('aria-label', 'Value');
    if (o.hint) track.setAttribute('aria-description', String(o.hint));
    appendAll(root, [label, acc, field.el, track]);

    if (hasDef) {
      var td = (def - min) / range;
      if (td > 0.002 && td < 0.998) tick.style.left = (td * 100) + '%';
      else tick.style.display = 'none';
    } else tick.style.display = 'none';

    function paint() {
      var t = clamp((value - min) / range, 0, 1), to = clamp((origin - min) / range, 0, 1);
      thumb.style.left = (t * 100) + '%';
      fill.style.left = (Math.min(t, to) * 100) + '%';
      fill.style.width = (Math.abs(t - to) * 100) + '%';
      track.setAttribute('aria-valuenow', String(value));
      track.setAttribute('aria-valuetext', field.text(value));
      root.classList.toggle('gx-modified', hasDef && Math.abs(value - def) > step * 1e-3);
      field.setValue(value);
    }
    function emit(final) {
      pending = !final;
      onInput(value, { final: !!final });
    }
    /** The single entry point for user changes: quantize, repaint, call back. */
    function change(v, final) {
      if (!isNum(v)) return;
      var q = quant(v);
      if (q !== value) { value = q; paint(); emit(final); }
      else if (final && pending) emit(true);
    }

    var gesture = pointerDrag(track, bag, {
      start: function (e) {
        var r = inner.getBoundingClientRect();
        if (!(r.width > 0)) return false;
        if (doc.activeElement !== track) focusQuiet(track);
        var tr = thumb.getBoundingClientRect();
        var onThumb = e.clientX >= tr.left - 2 && e.clientX <= tr.right + 2;
        drag = { w: r.width, x0: e.clientX, v0: value, fine: !!e.shiftKey, raw: value };
        track.classList.add('is-dragging');
        root.classList.add('is-active');
        if (!onThumb && !e.shiftKey) {
          // Click-to-jump; the drag then continues absolutely from the pointer.
          var v = min + clamp((e.clientX - r.left) / r.width, 0, 1) * range;
          drag.v0 = drag.raw = v;
          change(v, false);
        }
        return true;
      },
      move: function (e) {
        var d = drag;
        if (!d) return;
        var fine = !!e.shiftKey;
        if (fine !== d.fine) { d.v0 = d.raw; d.x0 = e.clientX; d.fine = fine; } // re-anchor: no jump when toggling Shift
        var raw = d.v0 + (e.clientX - d.x0) * (range / d.w) * (fine ? 0.1 : 1);
        d.raw = clamp(raw, min, max);
        change(raw, false);
      },
      end: function () {
        drag = null;
        track.classList.remove('is-dragging');
        root.classList.remove('is-active');
        if (pending && !destroyed) emit(true);
      }
    });

    var NAV = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: 1, ArrowDown: 1, PageUp: 1, PageDown: 1, Home: 1, End: 1 };
    bag.on(track, 'keydown', function (e) {
      var k = e.key, big = e.shiftKey ? 10 : 1, nv;
      if (k === 'ArrowRight' || k === 'ArrowUp') nv = value + step * big;
      else if (k === 'ArrowLeft' || k === 'ArrowDown') nv = value - step * big;
      else if (k === 'PageUp') nv = value + Math.max(step, range / 10);
      else if (k === 'PageDown') nv = value - Math.max(step, range / 10);
      else if (k === 'Home') nv = min;
      else if (k === 'End') nv = max;
      else if (k === 'Delete' || k === 'Backspace') {
        // Reset instead of letting the app's "remove tool" shortcut fire while a value is focused.
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) reset();
        return;
      }
      else return;
      e.preventDefault();
      e.stopPropagation();
      keyPending = true;
      change(nv, false);
    });
    bag.on(track, 'keyup', function (e) {
      if (keyPending && NAV[e.key]) { keyPending = false; if (pending) emit(true); }
    });
    bag.on(track, 'blur', function () { if (keyPending) { keyPending = false; if (pending) emit(true); } });

    function reset() {
      if (!hasDef) return;
      change(def, true);
      thumb.classList.remove('gx-pulse');
      void thumb.offsetWidth; // restart the animation
      thumb.classList.add('gx-pulse');
    }
    bag.on(label, 'dblclick', function (e) { e.preventDefault(); reset(); });
    bag.on(thumb, 'animationend', function () { thumb.classList.remove('gx-pulse'); });

    paint();
    return {
      el: root,
      setValue: function (v) {
        if (drag || !isNum(v)) return;
        value = quant(v);
        paint();
      },
      getValue: function () { return value; },
      reset: reset,
      focus: function () { focusQuiet(track); },
      setGradient: function (css) {
        if (!o.gradient || !css) return; // only a slider made with a gradient has the gradient track
        rail.style.background = String(css);
      },
      setDisabled: function (d) { setDisabled(root, d); },
      destroy: function () {
        destroyed = true;
        onInput = noop;
        gesture.cancel();
        bag.clear();
        field.destroy();
        detach(root);
      }
    };
  }

  // ---------------------------------------------------------------------------
  // toggle({ label, value, hint, onChange(bool) })
  // ---------------------------------------------------------------------------
  function changeCallback(o) {
    if (typeof o.onChange === 'function') return function (v) { o.onChange(v); };
    if (typeof o.onInput === 'function') return function (v) { o.onInput(v, { final: true }); };
    return noop;
  }

  function toggle(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var onChange = changeCallback(o);
    var value = !!o.value;
    var id = uid('tg');
    var label = el('span', { class: 'gx-label', id: id + '-label', text: o.label || '', title: o.hint || null });
    var btn = el('button', { type: 'button', class: 'gx-switch', role: 'switch', 'aria-checked': 'false' }, [el('span', { class: 'gx-switch-knob' })]);
    if (o.label) btn.setAttribute('aria-labelledby', id + '-label'); else btn.setAttribute('aria-label', 'Toggle');
    if (o.hint) btn.title = o.hint;
    var root = el('div', { class: 'gx-w gx-toggle' }, [label, btn]);

    function paint() {
      btn.setAttribute('aria-checked', value ? 'true' : 'false');
      root.classList.toggle('is-on', value);
    }
    function flip() { value = !value; paint(); onChange(value); }
    bag.on(btn, 'click', flip);
    bag.on(label, 'click', function () { flip(); focusQuiet(btn); });

    paint();
    return {
      el: root,
      setValue: function (v) { value = !!v; paint(); },
      getValue: function () { return value; },
      setDisabled: function (d) { setDisabled(root, d); },
      destroy: function () { bag.clear(); detach(root); }
    };
  }

  // ---------------------------------------------------------------------------
  // choice({ label, options: [{ value, label }], value, hint, segmented?, onChange(v) })
  // Segmented control for <= 4 short options, otherwise a styled <select>.
  // ---------------------------------------------------------------------------
  function choice(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var onChange = changeCallback(o);
    var opts = (o.options || []).map(function (op) {
      if (op !== null && typeof op === 'object') return { value: op.value, label: op.label !== undefined && op.label !== null ? String(op.label) : String(op.value), hint: op.hint };
      return { value: op, label: String(op) };
    });
    var value = o.value !== undefined ? o.value : (opts.length ? opts[0].value : null);
    var total = 0, longest = 0;
    opts.forEach(function (op) { total += op.label.length; longest = Math.max(longest, op.label.length); });
    var seg = o.segmented !== undefined ? !!o.segmented : (opts.length >= 2 && opts.length <= 4 && longest <= 11 && total <= 30);
    var id = uid('ch');
    var root = el('div', { class: 'gx-w gx-choice ' + (seg ? 'is-seg' : 'is-select') });
    var label = el('span', { class: 'gx-label', id: id + '-label', text: o.label || '', title: o.hint || null });
    root.appendChild(label);
    var buttons = [], select = null;

    function indexOf(v) {
      var i;
      for (i = 0; i < opts.length; i++) if (opts[i].value === v) return i;
      for (i = 0; i < opts.length; i++) if (String(opts[i].value) === String(v)) return i;
      return -1;
    }
    function pick(i) {
      if (i < 0 || i >= opts.length) return;
      var v = opts[i].value;
      if (v === value) return;
      value = v;
      paint();
      onChange(v);
    }

    if (seg) {
      var group = el('div', { class: 'gx-seg', role: 'radiogroup' });
      if (o.label) group.setAttribute('aria-labelledby', id + '-label');
      opts.forEach(function (op, i) {
        var b = el('button', { type: 'button', class: 'gx-seg-btn', role: 'radio', 'aria-checked': 'false', tabindex: '-1', title: op.hint || op.label, text: op.label });
        bag.on(b, 'click', function () { pick(i); });
        buttons.push(b);
        group.appendChild(b);
      });
      bag.on(group, 'keydown', function (e) {
        var k = e.key, n = opts.length, i = Math.max(0, indexOf(value));
        if (k === 'ArrowRight' || k === 'ArrowDown') i = (i + 1) % n;
        else if (k === 'ArrowLeft' || k === 'ArrowUp') i = (i - 1 + n) % n;
        else if (k === 'Home') i = 0;
        else if (k === 'End') i = n - 1;
        else return;
        e.preventDefault();
        e.stopPropagation();
        pick(i);
        focusQuiet(buttons[i]);
      });
      root.appendChild(group);
    } else {
      select = el('select', { class: 'gx-select' });
      if (o.label) select.setAttribute('aria-labelledby', id + '-label');
      if (o.hint) select.title = o.hint;
      opts.forEach(function (op, i) { select.appendChild(el('option', { value: String(i), text: op.label })); });
      bag.on(select, 'change', function () { pick(+select.value); });
      bag.on(select, 'keydown', function (e) { if (!e.metaKey && !e.ctrlKey && e.key !== 'Tab') e.stopPropagation(); });
      root.appendChild(el('div', { class: 'gx-select-wrap' }, [select, icon('chevronDown', 14)]));
    }

    function paint() {
      var i = indexOf(value);
      if (seg) {
        for (var j = 0; j < buttons.length; j++) {
          var on = j === i;
          buttons[j].setAttribute('aria-checked', on ? 'true' : 'false');
          buttons[j].classList.toggle('is-on', on);
          buttons[j].tabIndex = (on || (i < 0 && j === 0)) ? 0 : -1;
        }
      } else if (select) {
        select.selectedIndex = i;
      }
    }

    paint();
    return {
      el: root,
      setValue: function (v) { value = v; paint(); },
      getValue: function () { return value; },
      setDisabled: function (d) { setDisabled(root, d); },
      destroy: function () { bag.clear(); detach(root); }
    };
  }

  // ---------------------------------------------------------------------------
  // Colour picking: colorPopover · colorSwatch · dropper · colorChip · recent colours
  //
  // colorPopover is the picker colorSwatch opens (the controls also open it from a hue chip):
  // fixed in document.body, right-aligned to its anchor (flips above, clamps to the viewport,
  // scrolls when the window is short). One open at a time; it closes on an outside pointer-down,
  // Esc (focus returns to the anchor), Enter in the hex field, or when focus leaves it. Its
  // eyedropper button runs UI.viewer.startEyedropper (looked up at call time; hidden when there
  // is no viewer, e.g. the dev gallery); while that runs the popover stays open and opaque, its
  // content dimmed and the button lit (clicking it again stops the pick); a press anywhere else
  // on the popover only stops the pick and is swallowed, so nothing under it gets the click and
  // image pixels under it can't be picked. "Sample screen" uses
  // window.EyeDropper where it exists (Chromium; not in Photoshop's macOS WebView).
  // ---------------------------------------------------------------------------
  var openPopover = null;
  function closePopovers() { if (openPopover) openPopover.close(false); }

  function sizeCanvas(cv, cssW, cssH) {
    var r = pixelRatio();
    var W = Math.max(1, Math.round(cssW * r)), H = Math.max(1, Math.round(cssH * r));
    if (cv.width !== W) cv.width = W;
    if (cv.height !== H) cv.height = H;
    return cv.getContext('2d');
  }

  function hexToRgb255(hex) {
    var n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgb255Hex(c) { return rgbHex(c[0] / 255, c[1] / 255, c[2] / 255); }
  function angleDiff(a, b) { var d = wrap360(a - b); return d > 180 ? d - 360 : d; }
  /** The colour a hue chip shows: the hue at the amount's saturation (at least 15%), 80% without one. */
  function hueChipHex(hue, amount) {
    return hsvToHex(isNum(hue) ? hue : 0, isNum(amount) ? Math.max(0.15, clamp(amount, 0, 1)) : 0.8, 0.95);
  }
  /** { min, max, full } of a hue range [min, max] in degrees (default the whole circle). */
  function hueRangeOf(r) {
    var lo = Array.isArray(r) && isNum(r[0]) ? r[0] : 0, hi = Array.isArray(r) && isNum(r[1]) ? r[1] : 360;
    if (hi < lo) { var t = lo; lo = hi; hi = t; }
    if (hi - lo < 1) hi = lo + 1;
    if (hi - lo > 360) hi = lo + 360;
    return { min: lo, max: hi, full: hi - lo >= 360 };
  }
  /** Hue h into the range: unchanged inside, else a turn-equivalent inside, else the circularly nearer end. */
  function hueInto(h, R) {
    if (!isNum(h)) return R.min;
    for (var k = 0; k <= 2; k++) {
      if (h + 360 * k >= R.min && h + 360 * k <= R.max) return h + 360 * k;
      if (h - 360 * k >= R.min && h - 360 * k <= R.max) return h - 360 * k;
    }
    return Math.abs(angleDiff(h, R.min)) <= Math.abs(angleDiff(h, R.max)) ? R.min : R.max;
  }
  function hueValueOf(v) {
    if (isNum(v)) return { hue: v, amount: null };
    if (v && typeof v === 'object') return { hue: isNum(v.hue) ? v.hue : null, amount: isNum(v.amount) ? v.amount : null };
    return { hue: null, amount: null };
  }
  /** '#rrggbb' of a picked sample: a hex, a display triplet, a renderer sample, or (a drag) a list's last one. */
  function sampleHex(s) {
    if (Array.isArray(s) && s.length && typeof s[0] !== 'number') s = s[s.length - 1];
    if (typeof s === 'string') return normHex(s);
    if (Array.isArray(s)) return s.length >= 3 && isNum(s[0]) && isNum(s[1]) && isNum(s[2]) ? rgbHex(s[0], s[1], s[2]) : null;
    if (s && typeof s === 'object') return typeof s.hex === 'string' ? normHex(s.hex) : (s.display ? sampleHex(s.display) : null);
    return null;
  }
  function isSampleList(s) { return Array.isArray(s) && s.length > 0 && typeof s[0] !== 'number'; }
  /** { hue, amount } of a colour (LS.pick.hueAmountOf: amount = HSV saturation), null for greys. */
  function hueOfHex(hex) {
    var E = engine();
    return hex && E && E.pick && typeof E.pick.hueAmountOf === 'function' ? E.pick.hueAmountOf(hex) : null;
  }

  // --- recent colours ---------------------------------------------------------
  // The last RECENT_MAX committed colours, shared by every popover, newest first, kept in host
  // storage (UI.host.storage: localStorage in a browser, the plugin's store in Photoshop) and
  // loaded on first use. Without UI.host.storage (the dev gallery) they live in memory.
  var RECENT_KEY = 'chimerafx.recentColors', RECENT_MAX = 12;
  var recentStore = Object.create(null);
  function recentEntry(key) {
    return recentStore[key] || (recentStore[key] = { list: [], state: 'idle', promise: null, failed: false, subs: [] });
  }
  function hostStorage() {
    var H = UI.host, st = H && H.storage;
    return st && typeof st.get === 'function' && typeof st.set === 'function' ? st : null;
  }
  function recentClean(list) {
    var out = [];
    if (Array.isArray(list)) {
      for (var i = 0; i < list.length && out.length < RECENT_MAX; i++) {
        var hx = normHex(list[i]);
        if (hx && out.indexOf(hx) < 0) out.push(hx);
      }
    }
    return out;
  }
  function recentNotify(r) {
    r.subs.slice().forEach(function (fn) { try { fn(r.list.slice()); } catch (e) { /* ignore */ } });
  }
  function recentSave(key) {
    var r = recentEntry(key), st = hostStorage();
    if (!st || r.failed) return; // never overwrite a list that could not be read
    try { Promise.resolve(st.set(key, r.list.slice())).then(null, noop); } catch (e) { /* ignore */ }
  }
  /** Loads the list once (later calls reuse it). Resolves with a copy of the list. */
  function recentLoad(key) {
    key = key || RECENT_KEY;
    var r = recentEntry(key);
    if (r.state === 'ready') return Promise.resolve(r.list.slice());
    if (r.promise) return r.promise;
    var st = hostStorage();
    if (!st) { r.state = 'ready'; return Promise.resolve(r.list.slice()); }
    r.state = 'loading';
    r.promise = new Promise(function (resolve) { resolve(st.get(key)); }).then(function (v) { return { v: v }; }, function () { return null; }).then(function (res) {
      var pushed = r.list; // colours committed while it loaded come first
      r.failed = !res;
      r.list = recentClean(pushed.concat(recentClean(res && res.v)));
      r.state = 'ready';
      r.promise = null;
      if (pushed.length) recentSave(key);
      recentNotify(r);
      return r.list.slice();
    });
    return r.promise;
  }
  /** Puts `hex` first (once; at most RECENT_MAX kept) and stores the list. Returns a copy of it. */
  function recentPush(key, hex) {
    key = key || RECENT_KEY;
    var r = recentEntry(key), hx = normHex(hex);
    if (!hx) return r.list.slice();
    var next = [hx].concat(r.list.filter(function (c) { return c !== hx; })).slice(0, RECENT_MAX);
    if (next.length === r.list.length && next.every(function (c, i) { return c === r.list[i]; })) return r.list.slice();
    r.list = next;
    if (r.state === 'ready') recentSave(key);
    else if (r.state === 'idle') recentLoad(key); // merges with what is stored, then saves
    recentNotify(r);
    return r.list.slice();
  }
  function recentSubscribe(key, fn) {
    var r = recentEntry(key);
    r.subs.push(fn);
    return function () { var i = r.subs.indexOf(fn); if (i >= 0) r.subs.splice(i, 1); };
  }
  function recentKeyOf(v) { return v === false || v === null ? null : (typeof v === 'string' && v ? v : RECENT_KEY); }

  // --- eyedropper plumbing ----------------------------------------------------
  function viewerApi() {
    var V = UI.viewer;
    return V && typeof V.startEyedropper === 'function' ? V : null;
  }
  /**
   * Starts the viewer's eyedropper with the caller's options (an `eyedropper` option: { title,
   * label, from, toolId, multi, radius, onSample, onCancel, onEnd }) plus the widget's hooks:
   * take(sample, info) receives every sample, ended() runs when it ends. Returns the session or null.
   */
  function startEyedrop(eo, take, ended) {
    var V = viewerApi();
    if (!V) return null;
    eo = eo && typeof eo === 'object' ? eo : {};
    var opts = {};
    for (var k in eo) if (hasOwn.call(eo, k)) opts[k] = eo[k];
    opts.onSample = function (s, info) { take(s, info || { final: true }); };
    opts.onCancel = function () { if (typeof eo.onCancel === 'function') eo.onCancel(); };
    opts.onEnd = function () { if (ended) ended(); if (typeof eo.onEnd === 'function') eo.onEnd(); };
    var sess = V.startEyedropper(opts);
    return sess && (typeof sess.active !== 'function' || sess.active()) ? sess : null;
  }

  // ---------------------------------------------------------------------------
  // dropper({ title, text, onClick }) — an eyedropper button; setActive(on) while its pick runs.
  // With `text` it is a small labelled button ("Pick"), else a 20 px icon button.
  // ---------------------------------------------------------------------------
  function dropper(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var title = o.title || 'Pick a color from the image';
    var btn = el('button', {
      type: 'button', class: 'gx-dropper' + (o.text ? ' has-text' : ''), title: title,
      'aria-label': o.text ? null : title, 'aria-pressed': 'false'
    }, [icon('eyedropper', 14), o.text ? el('span', { class: 'gx-dropper-text', text: o.text }) : null]);
    bag.on(btn, 'click', function (e) { if (typeof o.onClick === 'function') o.onClick(e); });
    function setActive(on) {
      on = !!on;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    return {
      el: btn,
      setValue: setActive,
      setActive: setActive,
      isActive: function () { return btn.classList.contains('is-active'); },
      setDisabled: function (d) { btn.disabled = !!d; },
      destroy: function () { bag.clear(); detach(btn); }
    };
  }

  // ---------------------------------------------------------------------------
  // colorChip({ value: '#rrggbb', title, onClick(el) }) — a small swatch button (e.g. the colour
  // of a hue param) that opens something, usually a colorPopover anchored on it.
  // ---------------------------------------------------------------------------
  function colorChip(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var value = normHex(o.value) || '#808080';
    var btn = el('button', { type: 'button', class: 'gx-chipbtn', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' });
    function paint() {
      var t = (o.title || 'Color') + ' (' + value.toUpperCase() + ')';
      btn.style.background = value;
      btn.title = t;
      btn.setAttribute('aria-label', t);
    }
    bag.on(btn, 'click', function () { if (typeof o.onClick === 'function') o.onClick(btn); });
    paint();
    return {
      el: btn,
      setValue: function (v) { var hx = normHex(v); if (hx && hx !== value) { value = hx; paint(); } },
      getValue: function () { return value; },
      setExpanded: function (on) { btn.setAttribute('aria-expanded', on ? 'true' : 'false'); },
      setDisabled: function (d) { btn.disabled = !!d; },
      destroy: function () { bag.clear(); detach(btn); }
    };
  }

  // ---------------------------------------------------------------------------
  // colorPopover({ anchor, value, title, mode: 'color' | 'hue', hueRange: [min, max], amount,
  //                defaultValue, eyedropper, recentKey, onInput(v, { final }), onClose })
  //   -> { el, sync(v), getValue(), close(returnFocus), isOpen() }
  //  color mode: value '#rrggbb'; saturation/brightness square, hue strip, old/new chip, hex,
  //              R G B (0–255) and H S B fields, a default swatch, recent colours.
  //  hue mode:   value hue° or { hue, amount }; a hue strip over hueRange only, an amount strip
  //              when there is an amount (a number in `amount` or value.amount), H (and A) fields;
  //              onInput gets { hue, amount } (amount null without one). Recent colours set the
  //              hue (and amount) of the colour; greys have none.
  //  eyedropper: false hides the button; an object is passed to UI.viewer.startEyedropper
  //              ({ title, label, from, toolId, multi, onSample, onCancel }); with onSample the
  //              caller applies picks (e.g. through LS.pick.resolvePick) and syncs the popover,
  //              without it a picked colour becomes the value.
  //  recentKey:  host-storage key of the recent colours ('chimerafx.recentColors'); false: none.
  // ---------------------------------------------------------------------------
  function colorPopover(o) {
    ensureStyles();
    o = o || {};
    closePopovers();
    var bag = new Bag();
    var anchor = o.anchor && o.anchor.nodeType === 1 ? o.anchor : null;
    var hueMode = o.mode === 'hue';
    var onInput = typeof o.onInput === 'function' ? o.onInput : noop;
    var onClose = typeof o.onClose === 'function' ? o.onClose : noop;
    var title = o.title ? String(o.title) : (hueMode ? 'Hue' : 'Color');
    var recentKey = recentKeyOf(o.recentKey);
    var eo = o.eyedropper === false || o.eyedropper === null ? false : (o.eyedropper && typeof o.eyedropper === 'object' ? o.eyedropper : {});
    var R = hueRangeOf(o.hueRange);
    var pending = false, closed = false, dropping = null, screening = false, hexEditing = false, keyPending = false;
    var fields = [], drawnHue = null, unsubscribe = null;

    // State. Color mode: hex + h/s/v (h is kept while the colour is grey). Hue mode: h (inside R) + amt.
    var hex = '#808080', h = 0, s = 0, v = 0, amt = null, hasAmt = false, def = null;
    if (hueMode) {
      var hv = hueValueOf(o.value);
      hasAmt = isNum(o.amount) || isNum(hv.amount);
      h = Math.round(hueInto(isNum(hv.hue) ? hv.hue : R.min, R));
      amt = hasAmt ? Math.round(clamp(isNum(hv.amount) ? hv.amount : o.amount, 0, 1) * 100) / 100 : null;
      var dv = hueValueOf(o.defaultValue);
      if (isNum(dv.hue)) def = { hue: Math.round(hueInto(dv.hue, R)), amount: hasAmt && isNum(dv.amount) ? clamp(dv.amount, 0, 1) : null };
    } else {
      hex = normHex(o.value) || '#808080';
      var t0 = hexToHsv(hex);
      h = (t0[1] > 0 && t0[2] > 0) || !isNum(o.hue) ? t0[0] : wrap360(o.hue);
      s = t0[1];
      v = t0[2];
      def = normHex(o.defaultValue);
    }
    var openHex = hex;
    // Hue mode H field: the hue itself for a range inside 0..360, else the hue wrapped to 0..360.
    var plainHue = !R.full && R.min >= 0 && R.max <= 360;

    // ---- elements ----
    var dropBtn = null, screenBtn = null;
    var tools = el('span', { class: 'gx-pop-tools' });
    if (eo !== false && viewerApi()) {
      dropBtn = el('button', { type: 'button', class: 'gx-icon-btn gx-pop-drop', title: 'Pick from the image', 'aria-label': 'Pick a color from the image', 'aria-pressed': 'false' }, [icon('eyedropper', 15)]);
      tools.appendChild(dropBtn);
    }
    if (typeof window.EyeDropper === 'function') {
      screenBtn = el('button', { type: 'button', class: 'gx-icon-btn gx-pop-screen', title: 'Sample screen: pick a color anywhere on the screen', 'aria-label': 'Sample screen' }, [icon('screen', 15)]);
      tools.appendChild(screenBtn);
    }
    var head = el('div', { class: 'gx-pop-head' }, [el('span', { class: 'gx-pop-title', text: title }), tools]);

    var sv = null, svCanvas = null, svCursor = null;
    if (!hueMode) {
      svCanvas = el('canvas', { 'aria-hidden': 'true' });
      svCursor = el('div', { class: 'gx-sv-cursor' });
      sv = el('div', { class: 'gx-sv', tabindex: '0', role: 'slider', 'aria-label': 'Saturation and brightness' }, [svCanvas, svCursor]);
    }
    var hueCanvas = el('canvas', { 'aria-hidden': 'true' });
    var hueCursor = el('div', { class: 'gx-hue-cursor' });
    var hueEl = el('div', {
      class: 'gx-hue' + (hueMode ? ' is-big' : ''), tabindex: '0', role: 'slider', 'aria-label': 'Hue',
      'aria-valuemin': String(Math.round(R.min)), 'aria-valuemax': String(Math.round(R.max))
    }, [hueCanvas, hueCursor]);
    var amtEl = null, amtCanvas = null, amtCursor = null;
    if (hueMode && hasAmt) {
      amtCanvas = el('canvas', { 'aria-hidden': 'true' });
      amtCursor = el('div', { class: 'gx-hue-cursor' });
      amtEl = el('div', { class: 'gx-hue gx-amt', tabindex: '0', role: 'slider', 'aria-label': 'Amount', 'aria-valuemin': '0', 'aria-valuemax': '100' }, [amtCanvas, amtCursor]);
    }

    var defBtn = null;
    if (def) {
      var defHex = hueMode ? hueChipHex(def.hue, def.amount) : def;
      var defText = hueMode ? Math.round(wrap360(def.hue)) + '°' + (isNum(def.amount) ? ', ' + Math.round(def.amount * 100) + '%' : '') : def.toUpperCase();
      defBtn = el('button', { type: 'button', class: 'gx-default', title: 'Default ' + defText + ' (click to reset)', 'aria-label': 'Reset to the default, ' + defText }, [icon('reset', 12)]);
      defBtn.style.background = defHex;
    }

    var row, fieldsEl = null, oldBtn = null, newChip = null, hexIn = null, prevChip = null;
    var rgbF = [], hsbF = [], hueF = null, amtF = null;
    function field(opts, letter, title) {
      var lab = el('span', { class: 'gx-axis', text: letter, title: title + ' (drag to adjust, Shift = fine)' });
      opts.scrub = lab;
      var f = numberField(opts);
      fields.push(f);
      return { f: f, el: el('span', { class: 'gx-pf' }, [lab, f.el]) };
    }
    if (!hueMode) {
      oldBtn = el('button', { type: 'button', class: 'gx-cmp-old', title: 'Original ' + openHex.toUpperCase() + ' (click to restore)', 'aria-label': 'Restore original color' });
      oldBtn.style.background = openHex;
      newChip = el('span', { class: 'gx-cmp-new', 'aria-hidden': 'true' });
      hexIn = el('input', { class: 'gx-hexin', type: 'text', maxlength: '7', spellcheck: 'false', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', 'aria-label': 'Hex color' });
      row = el('div', { class: 'gx-pop-row' }, [el('div', { class: 'gx-cmp' }, [oldBtn, newChip]), el('div', { class: 'gx-hexin-wrap' }, [hexIn]), defBtn]);
      var rows = [];
      ['Red', 'Green', 'Blue'].forEach(function (name, i) {
        var x = field({ value: 0, min: 0, max: 255, step: 1, ariaLabel: name, onChange: function (val, info) { onRgb(i, val, info.final); } }, name.charAt(0), name);
        rgbF.push(x.f);
        rows.push(x.el);
      });
      [['Hue', 'H', { min: 0, max: 360, step: 1, wrap: 360, unit: '°' }], ['Saturation', 'S', { min: 0, max: 1, step: 0.01, scale: 100, decimals: 0, unit: '%' }],
        ['Brightness', 'B', { min: 0, max: 1, step: 0.01, scale: 100, decimals: 0, unit: '%' }]].forEach(function (spec, i) {
        var opts = spec[2];
        opts.value = 0;
        opts.ariaLabel = spec[0];
        opts.onChange = function (val, info) { onHsb(i, val, info.final); };
        var x = field(opts, spec[1], spec[0]);
        hsbF.push(x.f);
        rows.push(x.el);
      });
      fieldsEl = el('div', { class: 'gx-pop-fields' }, rows);
    } else {
      prevChip = el('span', { class: 'gx-pop-prev', 'aria-hidden': 'true' });
      var hx1 = field({
        value: plainHue ? h : wrap360(h), min: plainHue ? R.min : 0, max: plainHue ? R.max : 360, step: 1, wrap: plainHue ? 0 : 360, unit: '°', ariaLabel: 'Hue',
        onChange: function (val, info) { setHue(val, amt, info.final, 'hueField'); }
      }, 'H', 'Hue');
      hueF = hx1.f;
      var kids = [hx1.el];
      if (hasAmt) {
        var ax = field({ value: amt, min: 0, max: 1, step: 0.01, scale: 100, decimals: 0, unit: '%', ariaLabel: 'Amount', onChange: function (val, info) { setHue(h, val, info.final, 'amtField'); } }, 'A', 'Amount');
        amtF = ax.f;
        kids.push(ax.el);
      }
      row = el('div', { class: 'gx-pop-row' }, [prevChip, el('div', { class: 'gx-pop-hfields' }, kids), defBtn]);
    }

    var recentGrid = null, recentWrap = null;
    if (recentKey) {
      recentGrid = el('div', { class: 'gx-swatches', role: 'group', 'aria-label': 'Recent colors' });
      recentWrap = el('div', { class: 'gx-pop-recent' }, [el('div', { class: 'gx-pop-label', text: 'Recent' }), recentGrid]);
    }

    var popEl = el('div', { class: 'gx-w gx-pop' + (hueMode ? ' is-hue' : ''), role: 'dialog', 'aria-label': title + ' picker' },
      [head, sv, hueEl, amtEl, row, fieldsEl, recentWrap]);
    doc.body.appendChild(popEl);

    // ---- drawing ----
    function drawSV() {
      if (!sv) return;
      var ctx = sizeCanvas(svCanvas, sv.clientWidth || 206, sv.clientHeight || 132);
      if (!ctx) return;
      drawnHue = h;
      var W = svCanvas.width, H = svCanvas.height;
      ctx.fillStyle = cssRgb(hsvInto(h, 1, 1, [0, 0, 0]));
      ctx.fillRect(0, 0, W, H);
      var g1 = ctx.createLinearGradient(0, 0, W, 0);
      g1.addColorStop(0, 'rgba(255,255,255,1)');
      g1.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g1;
      ctx.fillRect(0, 0, W, H);
      var g2 = ctx.createLinearGradient(0, 0, 0, H);
      g2.addColorStop(0, 'rgba(0,0,0,0)');
      g2.addColorStop(1, 'rgba(0,0,0,1)');
      ctx.fillStyle = g2;
      ctx.fillRect(0, 0, W, H);
    }
    function drawStrip(canvas, box, from, to, sat, val) {
      var ctx = sizeCanvas(canvas, box.clientWidth || 206, box.clientHeight || 12);
      if (!ctx) return;
      var W = canvas.width, H = canvas.height, g = ctx.createLinearGradient(0, 0, W, 0), c = [0, 0, 0];
      var n = Math.max(2, Math.ceil(Math.abs(to - from) / 15) + 1);
      for (var i = 0; i < n; i++) g.addColorStop(i / (n - 1), cssRgb(hsvInto(from + (to - from) * i / (n - 1), sat, val, c)));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }
    function drawAmt() {
      if (!amtEl) return;
      var ctx = sizeCanvas(amtCanvas, amtEl.clientWidth || 206, amtEl.clientHeight || 12);
      if (!ctx) return;
      var W = amtCanvas.width, H = amtCanvas.height, g = ctx.createLinearGradient(0, 0, W, 0), c = [0, 0, 0];
      g.addColorStop(0, cssRgb(hsvInto(h, 0, 0.62, c)));
      g.addColorStop(1, cssRgb(hsvInto(h, 1, 0.95, c)));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }
    /** Repaints everything but the control that made the change (`from`). */
    function paint(from) {
      var hueCss = cssRgb(hsvInto(h, 1, 1, [0, 0, 0]));
      if (hueMode) {
        hueCursor.style.left = (clamp((h - R.min) / (R.max - R.min), 0, 1) * 100) + '%';
        hueCursor.style.background = hueCss;
        hueEl.setAttribute('aria-valuenow', String(Math.round(h)));
        hueEl.setAttribute('aria-valuetext', Math.round(wrap360(h)) + ' degrees');
        if (amtEl) {
          drawAmt();
          amtCursor.style.left = (amt * 100) + '%';
          amtCursor.style.background = hueChipHex(h, amt);
          amtEl.setAttribute('aria-valuenow', String(Math.round(amt * 100)));
          amtEl.setAttribute('aria-valuetext', Math.round(amt * 100) + '%');
        }
        prevChip.style.background = hueChipHex(h, amt);
        if (from !== 'hueField') hueF.setValue(plainHue ? h : wrap360(h));
        if (amtF && from !== 'amtField') amtF.setValue(amt);
      } else {
        if (drawnHue !== h) drawSV();
        svCursor.style.left = (s * 100) + '%';
        svCursor.style.top = ((1 - v) * 100) + '%';
        svCursor.style.background = hex;
        hueCursor.style.left = (h / 360 * 100) + '%';
        hueCursor.style.background = hueCss;
        newChip.style.background = hex;
        sv.setAttribute('aria-valuetext', 'Saturation ' + Math.round(s * 100) + '%, brightness ' + Math.round(v * 100) + '%');
        hueEl.setAttribute('aria-valuenow', String(Math.round(h)));
        if (from !== 'hex' && !(hexEditing && doc.activeElement === hexIn)) hexIn.value = hex.slice(1).toUpperCase();
        if (from !== 'rgb') { var c = hexToRgb255(hex); for (var i = 0; i < 3; i++) rgbF[i].setValue(c[i]); }
        if (from !== 'hsb') { hsbF[0].setValue(h); hsbF[1].setValue(s); hsbF[2].setValue(v); }
        markRecent();
      }
    }

    // ---- changes ----
    function out() { return hueMode ? { hue: h, amount: hasAmt ? amt : null } : hex; }
    function emit(final) {
      pending = !final;
      onInput(out(), { final: !!final });
    }
    /** Shows a colour without calling back (setValue / a pick the caller applies). */
    function showHex(hx) {
      if (hx === hex) return;
      hex = hx;
      var t = hexToHsv(hex);
      if (t[1] > 0 && t[2] > 0) h = t[0];
      s = t[1];
      v = t[2];
      paint(null);
    }
    function setHex(hx, final, from) {
      hx = normHex(hx);
      if (!hx) return;
      if (hx !== hex) {
        hex = hx;
        if (from !== 'hsb') {
          var t = hexToHsv(hex);
          if (t[1] > 0 && t[2] > 0) h = t[0];
          s = t[1];
          v = t[2];
        }
        paint(from);
        emit(final);
      } else if (final && pending) emit(true);
    }
    /** From the square / hue strip / H S B fields: h, s, v are set, the hex follows. */
    function applyHSV(final, from) {
      var hx = hsvToHex(h, s, v);
      if (hx !== hex) { hex = hx; paint(from); emit(final); }
      else { paint(from); if (final && pending) emit(true); }
    }
    function setHue(nh, na, final, from) {
      nh = Math.round(hueInto(isNum(nh) ? nh : h, R));
      if (nh > R.max) nh = Math.floor(R.max);
      if (nh < R.min) nh = Math.ceil(R.min);
      var nAmt = hasAmt ? Math.round(clamp(isNum(na) ? na : amt, 0, 1) * 100) / 100 : null;
      if (nh !== h || nAmt !== amt) { h = nh; amt = nAmt; paint(from); emit(final); }
      else {
        if (from === 'hueField' || from === 'amtField') paint(null); // show the clamped value
        if (final && pending) emit(true);
      }
    }
    function onRgb(i, val, final) {
      var c = hexToRgb255(hex);
      c[i] = Math.round(clamp(val, 0, 255));
      setHex(rgb255Hex(c), final, 'rgb');
    }
    function onHsb(i, val, final) {
      if (i === 0) h = wrap360(val); else if (i === 1) s = clamp(val, 0, 1); else v = clamp(val, 0, 1);
      applyHSV(final, 'hsb');
    }

    // ---- pointer + keyboard on the square and strips ----
    var rect = null;
    if (sv) {
      pointerDrag(sv, bag, {
        start: function (e) { rect = sv.getBoundingClientRect(); focusQuiet(sv); svAt(e); return true; },
        move: function (e) { svAt(e); },
        end: function () { if (pending) emit(true); }
      });
    }
    function svAt(e) {
      if (!rect || !(rect.width > 0)) return;
      s = clamp((e.clientX - rect.left) / rect.width, 0, 1);
      v = 1 - clamp((e.clientY - rect.top) / rect.height, 0, 1);
      applyHSV(false, 'sv');
    }
    pointerDrag(hueEl, bag, {
      start: function (e) { rect = hueEl.getBoundingClientRect(); focusQuiet(hueEl); hueAt(e); return true; },
      move: function (e) { hueAt(e); },
      end: function () { if (pending) emit(true); }
    });
    function hueAt(e) {
      if (!rect || !(rect.width > 0)) return;
      var t = clamp((e.clientX - rect.left) / rect.width, 0, 1);
      if (hueMode) setHue(R.min + t * (R.max - R.min), amt, false, 'hue');
      else { h = t * 360; applyHSV(false, 'hue'); }
    }
    if (amtEl) {
      pointerDrag(amtEl, bag, {
        start: function (e) { rect = amtEl.getBoundingClientRect(); focusQuiet(amtEl); amtAt(e); return true; },
        move: function (e) { amtAt(e); },
        end: function () { if (pending) emit(true); }
      });
    }
    function amtAt(e) {
      if (!rect || !(rect.width > 0)) return;
      setHue(h, clamp((e.clientX - rect.left) / rect.width, 0, 1), false, 'amt');
    }
    function arrowKey(e, apply) {
      var k = e.key, big = e.shiftKey;
      if (!/^Arrow/.test(k)) return;
      e.preventDefault();
      e.stopPropagation();
      keyPending = true;
      apply(k, big);
    }
    if (sv) {
      bag.on(sv, 'keydown', function (e) {
        arrowKey(e, function (k, big) {
          var d = big ? 0.1 : 0.01;
          if (k === 'ArrowLeft') s = clamp(s - d, 0, 1);
          else if (k === 'ArrowRight') s = clamp(s + d, 0, 1);
          else if (k === 'ArrowUp') v = clamp(v + d, 0, 1);
          else v = clamp(v - d, 0, 1);
          applyHSV(false, 'sv');
        });
      });
    }
    bag.on(hueEl, 'keydown', function (e) {
      arrowKey(e, function (k, big) {
        var d = (k === 'ArrowLeft' || k === 'ArrowDown' ? -1 : 1) * (big ? 10 : 1);
        if (hueMode) setHue(clamp(h + d, R.min, R.max), amt, false, 'hue');
        else { h = clamp(h + d, 0, 360); applyHSV(false, 'hue'); }
      });
    });
    if (amtEl) {
      bag.on(amtEl, 'keydown', function (e) {
        arrowKey(e, function (k, big) {
          setHue(h, amt + (k === 'ArrowLeft' || k === 'ArrowDown' ? -1 : 1) * (big ? 0.1 : 0.01), false, 'amt');
        });
      });
    }
    function keyUp(e) {
      if (keyPending && /^Arrow/.test(e.key)) { keyPending = false; if (pending) emit(true); }
    }
    [sv, hueEl, amtEl].forEach(function (n) { if (n) { bag.on(n, 'keyup', keyUp); bag.on(n, 'blur', function () { if (keyPending) { keyPending = false; if (pending) emit(true); } }); } });

    // ---- hex field: live while 6 digits are typed, commit on Enter (which also closes) / blur ----
    function commitHex() {
      var hx = normHex(hexIn.value);
      hexEditing = false;
      if (!hx) {
        hexIn.classList.add('is-invalid');
        setTimeout(function () { hexIn.classList.remove('is-invalid'); }, 900);
        hexIn.value = hex.slice(1).toUpperCase();
        if (pending) emit(true);
        return;
      }
      hexIn.classList.remove('is-invalid');
      setHex(hx, true, 'hex');
      hexIn.value = hex.slice(1).toUpperCase();
    }
    if (hexIn) {
      bag.on(hexIn, 'focus', function () { hexIn.select(); });
      bag.on(hexIn, 'input', function () {
        hexEditing = true;
        var raw = hexIn.value.replace(/^#/, '');
        var hx = raw.length === 6 ? normHex(raw) : null;
        hexIn.classList.toggle('is-invalid', raw.length >= 6 && !hx);
        if (hx) setHex(hx, false, 'hex');
      });
      bag.on(hexIn, 'blur', function () { if (hexEditing) commitHex(); });
      bag.on(hexIn, 'keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); commitHex(); close(true); return; }
        if (e.key === 'Escape' || e.key === 'Tab') return;
        if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
      });
      bag.on(oldBtn, 'click', function () { setHex(openHex, true, null); });
    }
    if (defBtn) {
      bag.on(defBtn, 'click', function () {
        if (hueMode) setHue(def.hue, isNum(def.amount) ? def.amount : amt, true, null);
        else setHex(def, true, null);
      });
    }

    // ---- recent colours ----
    function paintRecents(list) {
      if (!recentGrid || closed) return;
      // A colour used again moves to the front: keep the keyboard focus on it.
      var focused = recentGrid.contains(doc.activeElement) ? doc.activeElement._gxHex : null, keep = null;
      while (recentGrid.firstChild) recentGrid.removeChild(recentGrid.firstChild);
      var tabbable = false;
      list.forEach(function (c) {
        var noHue = hueMode && !hueOfHex(c);
        // One tab stop for the row (arrow keys move inside it).
        var b = el('button', { type: 'button', class: 'gx-swatch', title: c.toUpperCase() + (noHue ? ' (no hue)' : ''), 'aria-label': c.toUpperCase(), tabindex: !noHue && !tabbable ? '0' : '-1', disabled: noHue });
        if (!noHue) tabbable = true;
        if (!noHue && c === focused) keep = b;
        b.style.background = c;
        b._gxHex = c;
        recentGrid.appendChild(b);
      });
      if (keep) {
        Array.prototype.forEach.call(recentGrid.childNodes, function (b) { b.tabIndex = b === keep ? 0 : -1; });
        focusQuiet(keep);
      }
      recentWrap.style.display = list.length ? '' : 'none';
      markRecent();
      if (api) position(); // the popover may have grown
    }
    function markRecent() {
      if (!recentGrid) return;
      for (var i = 0; i < recentGrid.childNodes.length; i++) {
        var b = recentGrid.childNodes[i];
        b.classList.toggle('is-on', !hueMode && b._gxHex === hex);
      }
    }
    if (recentGrid) {
      bag.on(recentGrid, 'click', function (e) {
        var hx = e.target && e.target._gxHex;
        if (!hx) return;
        if (hueMode) takeSample(hx, { final: true }); else setHex(hx, true, null);
      });
      bag.on(recentGrid, 'keydown', function (e) {
        var list = Array.prototype.filter.call(recentGrid.childNodes, function (b) { return !b.disabled; });
        var i = list.indexOf(doc.activeElement), k = e.key, j = -1;
        if (i < 0) return;
        if (k === 'ArrowRight') j = Math.min(list.length - 1, i + 1);
        else if (k === 'ArrowLeft') j = Math.max(0, i - 1);
        else if (k === 'ArrowDown') j = Math.min(list.length - 1, i + 8);
        else if (k === 'ArrowUp') j = Math.max(0, i - 8);
        else if (k === 'Home') j = 0;
        else if (k === 'End') j = list.length - 1;
        else return;
        e.preventDefault();
        e.stopPropagation();
        list.forEach(function (b, n) { b.tabIndex = n === j ? 0 : -1; });
        focusQuiet(list[j]);
      });
      paintRecents(recentEntry(recentKey).list);
      unsubscribe = recentSubscribe(recentKey, paintRecents);
      recentLoad(recentKey);
    }

    // ---- picks: the eyedropper, Sample screen, recent colours in hue mode ----
    function takeSample(sample, info) {
      if (closed) return;
      var final = !info || info.final !== false;
      var single = !isSampleList(sample), hx = sampleHex(sample);
      if (eo && typeof eo.onSample === 'function') {
        eo.onSample(sample, { final: final });
        if (!hueMode && single && hx) showHex(hx); // the caller applies it; show what was picked
      } else if (hueMode) {
        var ha = hueOfHex(hx);
        if (ha) setHue(ha.hue, hasAmt ? ha.amount : amt, final, null);
        else if (final && pending) emit(true);
      } else if (hx) setHex(hx, final, null);
      if (final && single && hx && recentKey && (!hueMode || hueOfHex(hx))) recentPush(recentKey, hx);
    }
    function setDropping(sess) {
      dropping = sess || null;
      popEl.classList.toggle('is-dropping', !!dropping);
      if (dropBtn) {
        dropBtn.classList.toggle('is-active', !!dropping);
        dropBtn.setAttribute('aria-pressed', dropping ? 'true' : 'false');
      }
    }
    if (dropBtn) {
      bag.on(dropBtn, 'click', function () {
        if (dropping) { dropping.cancel(); return; }
        var sess = null;
        sess = startEyedrop(eo, takeSample, function () { if (dropping && dropping === sess) setDropping(null); });
        if (sess) setDropping(sess);
      });
    }
    // While its eyedropper runs the popover looks inert (.is-dropping) but keeps its pointer
    // events: a press anywhere on it except the lit eyedropper only stops the pick. That press
    // and the click after it are swallowed here, in the capture phase, so neither a control of
    // the popover nor anything under it acts on them.
    var swallowClick = false;
    bag.on(popEl, 'pointerdown', function (e) {
      swallowClick = false;
      if (!dropping || (dropBtn && dropBtn.contains(e.target))) return;
      swallowClick = true;
      e.preventDefault();
      e.stopPropagation();
      dropping.cancel(); // its onEnd clears .is-dropping
    }, true);
    bag.on(popEl, 'mousedown', function (e) { if (swallowClick) { e.preventDefault(); e.stopPropagation(); } }, true);
    bag.on(popEl, 'click', function (e) {
      if (!swallowClick) return;
      swallowClick = false;
      e.preventDefault();
      e.stopPropagation();
    }, true);
    bag.on(popEl, 'keydown', function () { swallowClick = false; }, true);
    if (screenBtn) {
      bag.on(screenBtn, 'click', function () {
        var ED = window.EyeDropper, ed;
        if (typeof ED !== 'function') return;
        try { ed = new ED(); } catch (e) { return; }
        screening = true;
        Promise.resolve(ed.open()).then(function (r) {
          screening = false;
          var hx = r && normHex(r.sRGBHex);
          if (hx) takeSample(hx, { final: true });
        }, function () { screening = false; });
      });
    }

    // ---- dismissal + position ----
    // Not while any eyedropper runs (this one's, or the app's for the same colour: its I key):
    // a click on the image is a pick, and the popover shows the picked colour.
    function picking() {
      var V = viewerApi();
      return !!(dropping || screening || (V && typeof V.eyedropperActive === 'function' && V.eyedropperActive()));
    }
    bag.on(doc, 'pointerdown', function (e) {
      if (picking()) return;
      if (!popEl.contains(e.target) && !(anchor && anchor.contains(e.target))) close(false);
    }, true);
    bag.on(doc, 'keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    }, true);
    bag.on(popEl, 'focusout', function (e) {
      if (picking()) return;
      var t = e.relatedTarget;
      if (t && !popEl.contains(t) && !(anchor && anchor.contains(t))) close(false);
    });
    function position() {
      if (closed) return;
      var vw = window.innerWidth || doc.documentElement.clientWidth, vh = window.innerHeight || doc.documentElement.clientHeight;
      var r = anchor ? anchor.getBoundingClientRect() : { left: vw / 2, right: vw / 2, top: vh / 3, bottom: vh / 3 };
      var pw = popEl.offsetWidth, ph = popEl.offsetHeight, m = 8, gap = 6;
      var left = clamp(r.right - pw, m, Math.max(m, vw - pw - m));
      var top = r.bottom + gap, above = false;
      if (top + ph > vh - m && r.top - gap - ph >= m) { top = r.top - gap - ph; above = true; }
      top = clamp(top, m, Math.max(m, vh - ph - m));
      popEl.style.left = Math.round(left) + 'px';
      popEl.style.top = Math.round(top) + 'px';
      popEl.classList.toggle('is-above', above);
    }
    bag.on(window, 'resize', position);
    bag.on(doc, 'scroll', function (e) { if (!popEl.contains(e.target)) position(); }, true);

    function close(returnFocus) {
      if (closed) return;
      if (dropping) dropping.cancel(); // its onCancel runs while the popover is still there
      closed = true;
      if (pending) emit(true);
      if (!hueMode && recentKey && hex !== openHex) recentPush(recentKey, hex);
      if (unsubscribe) unsubscribe();
      bag.clear();
      fields.forEach(function (f) { f.destroy(); });
      detach(popEl);
      if (openPopover === api) openPopover = null;
      try { onClose(); } catch (e) { if (window.console) console.error(e); }
      if (returnFocus && anchor) focusQuiet(anchor);
    }

    var api = {
      el: popEl,
      /** Shows a new value without calling back ('#rrggbb', or in hue mode hue° / { hue, amount }). */
      sync: function (val) {
        if (closed) return;
        if (!hueMode) { var hx = normHex(val); if (hx) showHex(hx); return; }
        var hv2 = hueValueOf(val);
        var nh = isNum(hv2.hue) ? Math.round(hueInto(hv2.hue, R)) : h;
        var na = hasAmt && isNum(hv2.amount) ? Math.round(clamp(hv2.amount, 0, 1) * 100) / 100 : amt;
        if (nh !== h || na !== amt) { h = nh; amt = na; paint(null); }
      },
      getValue: out,
      close: function (returnFocus) { close(!!returnFocus); },
      isOpen: function () { return !closed; }
    };
    openPopover = api;
    drawStrip(hueCanvas, hueEl, hueMode ? R.min : 0, hueMode ? R.max : 360, 1, 1);
    drawSV();
    paint(null);
    position();
    focusQuiet(hueMode ? hueEl : sv);
    raf(function () { if (!closed) popEl.classList.add('is-open'); });
    return api;
  }

  // ---------------------------------------------------------------------------
  // colorSwatch({ label, value: '#rrggbb', hint, defaultValue, recentKey, eyedropper,
  //               onInput(hex, { final }) })
  // A swatch button that opens colorPopover. defaultValue: double-click the label resets.
  // eyedropper (as colorPopover's): also adds an eyedropper button beside the swatch, so a colour
  // can be picked from the image without opening the popover (hidden when there is no viewer).
  // ---------------------------------------------------------------------------
  function colorSwatch(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var onInput = typeof o.onInput === 'function' ? o.onInput : noop;
    var value = normHex(o.value) || '#808080';
    var def = normHex(o.defaultValue);
    var recentKey = recentKeyOf(o.recentKey);
    var eo = o.eyedropper === false || o.eyedropper === null ? false : (o.eyedropper && typeof o.eyedropper === 'object' ? o.eyedropper : {});
    var lastHue = hexToHsv(value)[0];
    var pending = false, pop = null, session = null, dropShown = false;
    var id = uid('co');

    var tip = [];
    if (o.hint) tip.push(o.hint);
    if (def) tip.push('Double-click to reset');
    var label = el('span', { class: 'gx-label', id: id + '-label', text: o.label || '', title: tip.length ? tip.join('\n') : null });
    var chip = el('span', { class: 'gx-chip', 'aria-hidden': 'true' });
    var hexText = el('span', { class: 'gx-hex', 'aria-hidden': 'true' });
    var btn = el('button', { type: 'button', class: 'gx-swatch-btn', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, [chip, hexText]);
    if (o.hint) btn.title = o.hint;
    var drop = eo !== false && viewerApi() ? dropper({ title: eo.buttonTitle || 'Pick a color from the image', onClick: toggleDrop }) : null;
    var root = el('div', { class: 'gx-w gx-color' }, [label, el('span', { class: 'gx-color-tools' }, [drop && drop.el, btn])]);

    function paintButton() {
      chip.style.background = value;
      hexText.textContent = value.toUpperCase();
      btn.setAttribute('aria-label', (o.label ? o.label + ': ' : 'Color: ') + value.toUpperCase());
    }
    function emit(final) {
      pending = !final;
      onInput(value, { final: !!final });
    }
    function set(hx, final) {
      hx = normHex(hx);
      if (!hx) return;
      if (hx !== value) {
        value = hx;
        var t = hexToHsv(value);
        if (t[1] > 0 && t[2] > 0) lastHue = t[0];
        paintButton();
        emit(final);
      } else if (final && pending) emit(true);
    }
    function paintDrop() { if (drop) drop.setActive(!!session || dropShown); }
    /** A sample from the swatch's own eyedropper button. */
    function take(sample, info) {
      var final = !info || info.final !== false, hx = sampleHex(sample);
      if (typeof eo.onSample === 'function') eo.onSample(sample, { final: final });
      else if (hx) set(hx, final);
      if (final && hx && recentKey && !isSampleList(sample)) recentPush(recentKey, hx);
    }
    function toggleDrop() {
      var V = viewerApi();
      if (session) { session.cancel(); return; }
      if (dropShown && V && typeof V.cancelEyedropper === 'function') { V.cancelEyedropper(); return; } // lit by the app (its I key)
      var sess = null;
      sess = startEyedrop(eo, take, function () { if (session && session === sess) { session = null; paintDrop(); } });
      if (sess) { session = sess; paintDrop(); }
    }

    function open() {
      if (pop) return;
      pop = colorPopover({
        anchor: btn, value: value, hue: lastHue, title: o.label || 'Color', defaultValue: def, eyedropper: eo, recentKey: recentKey,
        onInput: function (hx, info) { set(hx, !!info.final); },
        onClose: function () {
          pop = null;
          btn.setAttribute('aria-expanded', 'false');
          if (pending) emit(true);
        }
      });
      btn.setAttribute('aria-expanded', 'true');
    }
    function close(returnFocus) { if (pop) pop.close(returnFocus); }

    bag.on(btn, 'click', function () { if (pop) close(true); else open(); });
    bag.on(btn, 'keydown', function (e) {
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !pop) { e.preventDefault(); open(); }
    });
    bag.on(label, 'dblclick', function (e) {
      if (!def) return;
      e.preventDefault();
      set(def, true);
      if (pop) pop.sync(value);
    });

    paintButton();
    return {
      el: root,
      setValue: function (v) {
        var hx = normHex(v);
        if (!hx || hx === value) return;
        value = hx;
        paintButton();
        if (pop) pop.sync(hx);
      },
      getValue: function () { return value; },
      open: open,
      close: function () { close(false); },
      /** Lights the eyedropper button while the app runs a pick for this colour (e.g. its I key). */
      setDropActive: function (on) { dropShown = !!on; paintDrop(); },
      setDisabled: function (d) {
        if (d) { close(false); if (session) session.cancel(); }
        setDisabled(root, d);
      },
      destroy: function () {
        onInput = noop;
        if (session) session.cancel();
        close(false);
        bag.clear();
        if (drop) drop.destroy();
        detach(root);
      }
    };
  }

  // ---------------------------------------------------------------------------
  // colorWheel({ label, value: { angle, amount }, size, actions, onInput(v, { final }) })
  // Vectorscope-style wheel: a hue sits at ChimeraFX.color.vectorscopeAngle(hue),
  // saturation grows outward. Dragging anywhere moves the puck relatively (1:1,
  // Shift = 10x finer); amount = distance / radius (<= 1); double-click resets.
  // actions: element(s) at the left of the head, opposite the reset button (e.g. an
  // eyedropper button); LS.pick.wheelColor(v) is the colour drawn under the puck.
  // ---------------------------------------------------------------------------
  var VS = null;
  /** Angle -> HSV hue lookup built from the engine's vectorscopeAngle (monotonic in hue). */
  function vsTable() {
    if (VS) return VS;
    var E = engine(), M = 2048, hue = new Float32Array(M), a0 = 0, m;
    if (E && E.color && typeof E.color.vectorscopeAngle === 'function') {
      var N = 1440, ang = new Float64Array(N + 1), prev = E.color.vectorscopeAngle(0);
      ang[0] = a0 = prev;
      for (var k = 1; k <= N; k++) {
        var a = E.color.vectorscopeAngle(k * 360 / N);
        while (a < prev - Math.PI) a += TAU;
        while (a > prev + Math.PI) a -= TAU;
        ang[k] = a;
        prev = a;
      }
      var j = 0;
      for (m = 0; m < M; m++) {
        var target = a0 + m * TAU / M;
        while (j < N - 1 && ang[j + 1] < target) j++;
        var span = ang[j + 1] - ang[j];
        hue[m] = (j + clamp(span > 0 ? (target - ang[j]) / span : 0, 0, 1)) * 360 / N;
      }
    } else {
      for (m = 0; m < M; m++) hue[m] = m * 360 / M; // plain HSV wheel if the engine is missing
    }
    VS = { a0: a0, M: M, hue: hue };
    return VS;
  }
  function hueAtAngle(T, rad) {
    var t = (rad - T.a0) / TAU;
    t -= Math.floor(t);
    var f = t * T.M, i = f | 0, fr = f - i;
    if (i >= T.M) { i = 0; fr = 0; }
    var h0 = T.hue[i], h1 = i + 1 < T.M ? T.hue[i + 1] : T.hue[0] + 360;
    var hh = h0 + (h1 - h0) * fr;
    return hh >= 360 ? hh - 360 : hh;
  }
  function vsAngle(hueDeg) {
    var E = engine();
    if (E && E.color && typeof E.color.vectorscopeAngle === 'function') return E.color.vectorscopeAngle(hueDeg);
    return hueDeg * Math.PI / 180;
  }
  function hueFromVs(rad) {
    var E = engine();
    if (E && E.color && typeof E.color.hueFromVectorscopeAngle === 'function') return E.color.hueFromVectorscopeAngle(rad);
    return wrap360(rad * 180 / Math.PI);
  }

  var WHEEL_INSET = 2;     // css px between the canvas edge and the colored disc
  var wheelCache = {};
  /** Static wheel bitmap (device pixels), shared by all wheels of the same size. */
  function wheelBitmap(sizeCss, ratio) {
    var px = Math.max(16, Math.round(sizeCss * ratio)), key = px + '@' + ratio;
    if (wheelCache[key]) return wheelCache[key];
    var T = vsTable();
    var cv = doc.createElement('canvas');
    cv.width = px;
    cv.height = px;
    var ctx = cv.getContext('2d');
    if (!ctx) return cv;
    var img = ctx.createImageData(px, px), d = img.data;
    var c = px / 2, R = c - WHEEL_INSET * ratio, rim = 2 * ratio, rgb = [0, 0, 0];
    for (var y = 0; y < px; y++) {
      var dy = c - (y + 0.5);
      for (var x = 0; x < px; x++) {
        var dx = x + 0.5 - c, rr = Math.sqrt(dx * dx + dy * dy);
        if (rr > R + 1) continue; // stays transparent
        var t = rr < R ? rr / R : 1, hh = hueAtAngle(T, Math.atan2(dy, dx)), sat, val;
        if (rr > R - rim) { sat = 0.9; val = 0.9; }                      // vivid hue rim
        else { sat = 0.84 * Math.pow(t, 1.3); val = 0.28 + 0.44 * Math.pow(t, 0.85); }
        hsvInto(hh, sat, val, rgb);
        var o = (y * px + x) * 4;
        d[o] = rgb[0] * 255;
        d[o + 1] = rgb[1] * 255;
        d[o + 2] = rgb[2] * 255;
        d[o + 3] = 255 * clamp(R + 0.5 - rr, 0, 1);
      }
    }
    ctx.putImageData(img, 0, 0);
    // Graticule: rings at 25/50/75 %, axes, a dark line inside the rim, outer edge.
    ctx.lineWidth = Math.max(1, ratio * 0.75);
    ctx.strokeStyle = 'rgba(0,0,0,0.17)';
    for (var q = 1; q <= 3; q++) { ctx.beginPath(); ctx.arc(c, c, (R - rim) * q / 4, 0, TAU); ctx.stroke(); }
    ctx.beginPath();
    ctx.moveTo(c - R + rim, c); ctx.lineTo(c + R - rim, c);
    ctx.moveTo(c, c - R + rim); ctx.lineTo(c, c + R - rim);
    ctx.strokeStyle = 'rgba(0,0,0,0.14)';
    ctx.stroke();
    ctx.lineWidth = ratio;
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    ctx.beginPath(); ctx.arc(c, c, R - rim, 0, TAU); ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.beginPath(); ctx.arc(c, c, R + 0.5 * ratio, 0, TAU); ctx.stroke();
    wheelCache[key] = cv;
    return cv;
  }

  function normWheel(v) {
    v = v || {};
    return { angle: Math.round(wrap360(isNum(v.angle) ? v.angle : 0) * 10) / 10 % 360, amount: Math.round(clamp(isNum(v.amount) ? v.amount : 0, 0, 1) * 1000) / 1000 };
  }

  function colorWheel(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var onInput = typeof o.onInput === 'function' ? o.onInput : noop;
    var size = clamp(Math.round(isNum(o.size) ? o.size : 120), 60, 480);
    var c = size / 2, R = c - WHEEL_INSET;
    var value = normWheel(o.value);
    var pending = false, keyPending = false, drag = null, drawnRatio = 0, destroyed = false;
    var id = uid('wh');

    var root = el('div', { class: 'gx-w gx-wheel' });
    root.style.setProperty('--gx-wheel-size', size + 'px');
    var label = el('span', { class: 'gx-label', id: id + '-label', text: o.label || '', title: o.hint || null });
    var resetBtn = el('button', { type: 'button', class: 'gx-icon-btn gx-wheel-reset', title: 'Reset (or double-click the wheel)', 'aria-label': 'Reset ' + (o.label || 'wheel') }, [icon('reset', 14)]);
    var actions = o.actions ? el('span', { class: 'gx-wheel-actions' }, o.actions) : null;
    var head = el('div', { class: 'gx-wheel-head' }, [actions, label, resetBtn]);
    var canvas = el('canvas', { 'aria-hidden': 'true' });
    var svg = svgEl('svg', { viewBox: '0 0 ' + size + ' ' + size, 'aria-hidden': 'true', focusable: 'false' });
    var cc = c + 0.5;
    svg.appendChild(svgEl('path', { d: 'M' + (cc - 5) + ' ' + cc + 'h10M' + cc + ' ' + (cc - 5) + 'v10', stroke: 'rgba(255,255,255,0.42)', 'stroke-width': 1, fill: 'none' }));
    var vec = svgEl('line', { x1: c, y1: c, x2: c, y2: c, stroke: 'rgba(255,255,255,0.6)', 'stroke-width': 1, 'stroke-linecap': 'round' });
    svg.appendChild(vec);
    var puck = svgEl('g', {});
    puck.appendChild(svgEl('circle', { r: 6.5, fill: 'none', stroke: 'rgba(0,0,0,0.55)', 'stroke-width': 3 }));
    puck.appendChild(svgEl('circle', { r: 6.5, fill: 'rgba(255,255,255,0.08)', stroke: '#fff', 'stroke-width': 1.5 }));
    puck.appendChild(svgEl('path', { d: 'M-2.5 0h5M0 -2.5v5', stroke: '#fff', 'stroke-width': 1, 'stroke-linecap': 'round' }));
    svg.appendChild(puck);
    var pad = el('div', { class: 'gx-wheel-pad', tabindex: '0', role: 'slider', 'aria-roledescription': 'color wheel' }, [canvas, svg]);
    if (o.label) pad.setAttribute('aria-labelledby', id + '-label'); else pad.setAttribute('aria-label', 'Color wheel');

    var hueLab = el('span', { class: 'gx-axis', text: 'H', title: 'Hue angle (drag to adjust, Shift = fine)' });
    var amtLab = el('span', { class: 'gx-axis', text: 'A', title: 'Amount (drag to adjust, Shift = fine)' });
    var hueField = numberField({
      value: value.angle, min: 0, max: 360, step: 1, wrap: 360, unit: '°', ariaLabel: (o.label || 'Wheel') + ' hue', scrub: hueLab,
      onChange: function (v, info) { change({ angle: v, amount: value.amount }, info.final); }
    });
    var amtField = numberField({
      value: value.amount, min: 0, max: 1, step: 0.01, scale: 100, decimals: 0, unit: '%', ariaLabel: (o.label || 'Wheel') + ' amount', scrub: amtLab,
      onChange: function (v, info) { change({ angle: value.angle, amount: v }, info.final); }
    });
    var readout = el('div', { class: 'gx-wheel-readout' }, [
      el('span', { class: 'gx-pf' }, [hueLab, hueField.el]),
      el('span', { class: 'gx-pf' }, [amtLab, amtField.el])
    ]);
    var foot = el('div', { class: 'gx-wheel-foot' });
    appendAll(root, [head, pad, readout, foot]);

    function drawWheel() {
      var r = pixelRatio();
      if (r === drawnRatio) return;
      drawnRatio = r;
      var ctx = sizeCanvas(canvas, size, size);
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(wheelBitmap(size, r), 0, 0, canvas.width, canvas.height);
    }
    function posOf(v) {
      var a = vsAngle(v.angle);
      return { x: Math.cos(a) * v.amount, y: Math.sin(a) * v.amount };
    }
    function fromPos(x, y) {
      var m = Math.sqrt(x * x + y * y);
      var amt = Math.round(Math.min(1, m) * 1000) / 1000;
      var ang = amt > 0 ? Math.round(hueFromVs(Math.atan2(y, x)) * 10) / 10 % 360 : value.angle;
      return { angle: ang, amount: amt };
    }
    function paint() {
      drawWheel();
      var p = posOf(value), px = c + p.x * R, py = c - p.y * R;
      puck.setAttribute('transform', 'translate(' + px.toFixed(2) + ' ' + py.toFixed(2) + ')');
      vec.setAttribute('x2', px.toFixed(2));
      vec.setAttribute('y2', py.toFixed(2));
      vec.style.opacity = value.amount > 0.004 ? '1' : '0';
      hueField.setValue(value.angle);
      amtField.setValue(value.amount);
      hueField.setMuted(!(value.amount > 0));
      var modified = value.amount > 0;
      root.classList.toggle('gx-modified', modified);
      resetBtn.disabled = !modified && value.angle === 0;
      pad.setAttribute('aria-valuetext', 'Hue ' + Math.round(value.angle) + ' degrees, amount ' + Math.round(value.amount * 100) + ' percent');
    }
    function emit(final) {
      pending = !final;
      onInput({ angle: value.angle, amount: value.amount }, { final: !!final });
    }
    function change(nv, final) {
      nv = normWheel(nv);
      if (nv.angle !== value.angle || nv.amount !== value.amount) { value = nv; paint(); emit(final); }
      else if (final && pending) emit(true);
    }
    function reset() { change({ angle: 0, amount: 0 }, true); }

    var gesture = pointerDrag(pad, bag, {
      start: function (e) {
        var rect = pad.getBoundingClientRect();
        if (!(rect.width > 0)) return false;
        if (doc.activeElement !== pad) focusQuiet(pad);
        drag = { R: R * rect.width / size, x0: e.clientX, y0: e.clientY, p0: posOf(value), cur: null, fine: !!e.shiftKey };
        root.classList.add('is-dragging');
        return true;
      },
      move: function (e) {
        var d = drag;
        if (!d) return;
        var fine = !!e.shiftKey;
        if (fine !== d.fine) { d.p0 = d.cur || d.p0; d.x0 = e.clientX; d.y0 = e.clientY; d.fine = fine; }
        var k = (fine ? 0.1 : 1) / d.R;
        var x = d.p0.x + (e.clientX - d.x0) * k, y = d.p0.y - (e.clientY - d.y0) * k;
        var m = Math.sqrt(x * x + y * y);
        if (m > 1) { x /= m; y /= m; }
        d.cur = { x: x, y: y };
        change(fromPos(x, y), false);
      },
      end: function () {
        drag = null;
        root.classList.remove('is-dragging');
        if (pending && !destroyed) emit(true);
      }
    });
    bag.on(pad, 'dblclick', function (e) { e.preventDefault(); reset(); });
    bag.on(resetBtn, 'click', reset);
    bag.on(pad, 'keydown', function (e) {
      var st = e.shiftKey ? 0.1 : 0.01, dx = 0, dy = 0, k = e.key;
      if (k === 'ArrowLeft') dx = -st;
      else if (k === 'ArrowRight') dx = st;
      else if (k === 'ArrowUp') dy = st;
      else if (k === 'ArrowDown') dy = -st;
      else if (k === 'Home' || k === 'Delete' || k === 'Backspace') {
        // Reset; also keeps the app's "remove tool" shortcut from firing while the wheel is focused.
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) reset();
        return;
      }
      else return;
      e.preventDefault();
      e.stopPropagation();
      var p = posOf(value), x = p.x + dx, y = p.y + dy, m = Math.sqrt(x * x + y * y);
      if (m > 1) { x /= m; y /= m; }
      keyPending = true;
      change(fromPos(x, y), false);
    });
    bag.on(pad, 'keyup', function (e) {
      if (keyPending && /^Arrow/.test(e.key)) { keyPending = false; if (pending) emit(true); }
    });
    bag.on(pad, 'blur', function () { if (keyPending) { keyPending = false; if (pending) emit(true); } });
    bag.on(window, 'resize', function () { if (pixelRatio() !== drawnRatio) paint(); });

    paint();
    return {
      el: root,
      /** Empty slot under the readout, e.g. for a compact "level" slider. */
      footer: foot,
      setValue: function (v) {
        if (drag) return;
        value = normWheel(v);
        paint();
      },
      getValue: function () { return { angle: value.angle, amount: value.amount }; },
      reset: reset,
      setDisabled: function (d) { setDisabled(root, d); },
      destroy: function () {
        destroyed = true;
        onInput = noop;
        gesture.cancel();
        bag.clear();
        hueField.destroy();
        amtField.destroy();
        detach(root);
      }
    };
  }

  // ---------------------------------------------------------------------------
  // curveEditor({ value: { master, r, g, b }, label?, onInput(v, { final }) }) + setHistogram(hist)
  // ---------------------------------------------------------------------------
  var CURVE_CH = ['master', 'r', 'g', 'b'];
  var CURVE_LABEL = { master: 'RGB', r: 'R', g: 'G', b: 'B' };
  var CURVE_COLOR = { master: '#ececec', r: '#ff5f57', g: '#43d17d', b: '#4f8dff' };
  var CURVE_GAP = 0.01; // minimum x distance between neighbouring points

  function sanitizePts(pts) {
    var E = engine();
    if (E && E.curves && typeof E.curves.sanitize === 'function') {
      return E.curves.sanitize(pts).map(function (p) { return [p[0], p[1]]; });
    }
    var out = [];
    (Array.isArray(pts) ? pts : []).forEach(function (p) {
      var x = p && (Array.isArray(p) ? p[0] : p.x), y = p && (Array.isArray(p) ? p[1] : p.y);
      if (isNum(x) && isNum(y)) out.push([clamp(x, 0, 1), clamp(y, -0.5, 1.5)]);
    });
    out.sort(function (a, b) { return a[0] - b[0]; });
    var dedup = [];
    out.forEach(function (p) {
      if (dedup.length && Math.abs(dedup[dedup.length - 1][0] - p[0]) < 1e-4) dedup[dedup.length - 1] = p;
      else dedup.push(p);
    });
    if (dedup.length === 0) return [[0, 0], [1, 1]];
    if (dedup.length === 1) return [[0, dedup[0][1]], [1, dedup[0][1]]];
    return dedup;
  }
  function curveFn(pts) {
    var E = engine();
    if (E && E.curves && typeof E.curves.build === 'function') {
      var sp = E.curves.build(pts);
      return function (x) { return E.curves.evaluate(sp, x); };
    }
    return function (x) { // linear fallback (engine missing)
      if (x <= pts[0][0]) return pts[0][1];
      for (var i = 1; i < pts.length; i++) {
        if (x <= pts[i][0]) { var t = (x - pts[i - 1][0]) / ((pts[i][0] - pts[i - 1][0]) || 1); return pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t; }
      }
      return pts[pts.length - 1][1];
    };
  }
  function isIdentityPts(pts) {
    for (var i = 0; i < pts.length; i++) if (Math.abs(pts[i][0] - pts[i][1]) > 1e-4) return false;
    return true;
  }
  function normCurve(v) {
    var out = {};
    CURVE_CH.forEach(function (ch) {
      out[ch] = (v && Array.isArray(v[ch])) ? sanitizePts(v[ch]) : [[0, 0], [1, 1]];
    });
    return out;
  }

  function curveEditor(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var onInput = typeof o.onInput === 'function' ? o.onInput : noop;
    var model = normCurve(o.value);
    var active = 'master', sel = -1, hover = -1, hist = null;
    var pending = false, keyPending = false, drag = null, destroyed = false;
    var W = 0, H = 0, ratio = 1, PAD = 8, fnCache = {};

    // --- DOM -----------------------------------------------------------------
    var root = el('div', { class: 'gx-w gx-curve' });
    var tabs = el('div', { class: 'gx-seg gx-curve-tabs', role: 'tablist', 'aria-label': 'Curve channel' });
    var tabBtn = {};
    CURVE_CH.forEach(function (ch) {
      var b = el('button', {
        type: 'button', class: 'gx-seg-btn gx-curve-tab', role: 'tab', 'aria-selected': 'false', tabindex: '-1',
        title: ch === 'master' ? 'Master curve (all channels)' : CURVE_LABEL[ch] + ' channel'
      });
      if (ch !== 'master') {
        var dot = el('span', { class: 'gx-dot', 'aria-hidden': 'true' });
        dot.style.background = CURVE_COLOR[ch];
        b.appendChild(dot);
      }
      b.appendChild(doc.createTextNode(CURVE_LABEL[ch]));
      bag.on(b, 'click', function () { setChannel(ch); });
      tabBtn[ch] = b;
      tabs.appendChild(b);
    });
    var resetBtn = el('button', { type: 'button', class: 'gx-icon-btn', title: 'Reset this channel (Alt-click: all channels)', 'aria-label': 'Reset curve channel' }, [icon('reset', 14)]);
    var canvas = el('canvas', { 'aria-hidden': 'true' });
    var box = el('div', {
      class: 'gx-curve-box', tabindex: '0', role: 'application', 'aria-roledescription': 'curve editor',
      'aria-label': (o.label || 'Curve') + '. Click to add a point, drag to move, drag off or double-click to remove. Arrow keys nudge the selected point, [ and ] select points, Delete removes.'
    }, [canvas]);
    var readout = el('span', { class: 'gx-curve-readout' });
    var hintEl = el('span', { class: 'gx-curve-hint', text: 'Click to add · drag off to remove' });
    appendAll(root, [
      el('div', { class: 'gx-curve-head' }, [tabs, resetBtn]),
      box,
      el('div', { class: 'gx-curve-foot' }, [readout, hintEl])
    ]);

    // --- geometry ------------------------------------------------------------
    function X(x) { return PAD + x * (W - 2 * PAD); }
    function Y(y) { return PAD + (1 - y) * (H - 2 * PAD); }
    function invX(px) { return (px - PAD) / Math.max(1, W - 2 * PAD); }
    function invY(py) { return 1 - (py - PAD) / Math.max(1, H - 2 * PAD); }
    function local(e) {
      var r = canvas.getBoundingClientRect();
      return { x: (e.clientX - r.left) * (W / (r.width || 1)), y: (e.clientY - r.top) * (H / (r.height || 1)) };
    }
    function measure() {
      var w = canvas.clientWidth, h = canvas.clientHeight, r = pixelRatio();
      if (w === W && h === H && r === ratio) return false;
      W = w; H = h; ratio = r;
      canvas.width = Math.max(1, Math.round(w * r));
      canvas.height = Math.max(1, Math.round(h * r));
      return true;
    }
    function pts() { return model[active]; }
    function removedIdx(ch) { return (drag && drag.removed && ch === active) ? drag.idx : -1; }
    function effective(ch) {
      var p = model[ch], skip = removedIdx(ch);
      if (skip < 0) return p;
      return p.filter(function (q, i) { return i !== skip; });
    }
    function fnFor(ch) {
      var e = effective(ch), key = JSON.stringify(e);
      if (!fnCache[ch] || fnCache[ch].key !== key) fnCache[ch] = { key: key, f: curveFn(e) };
      return fnCache[ch].f;
    }
    function hitTest(p) {
      var list = pts(), best = -1, bestD = 9.5 * 9.5;
      for (var i = 0; i < list.length; i++) {
        if (i === removedIdx(active)) continue;
        var dx = X(list[i][0]) - p.x, dy = Y(clamp(list[i][1], -0.02, 1.02)) - p.y, dd = dx * dx + dy * dy;
        if (dd <= bestD) { bestD = dd; best = i; }
      }
      return best;
    }

    // --- drawing -------------------------------------------------------------
    function draw() {
      measure();
      if (!(W > 0 && H > 0)) return;
      var ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, W, H);
      var pw = W - 2 * PAD, ph = H - 2 * PAD, odd = (Math.round(ratio) % 2) ? 0.5 / ratio : 0, i, q;
      function crisp(v) { return Math.round(v * ratio) / ratio + odd; }
      ctx.fillStyle = '#0c0d0f';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#111216';
      ctx.fillRect(PAD, PAD, pw, ph);
      if (hist) drawHistogram(ctx);
      // grid (quarters) + frame
      ctx.lineWidth = 1 / ratio;
      ctx.strokeStyle = 'rgba(255,255,255,0.065)';
      ctx.beginPath();
      for (q = 1; q < 4; q++) {
        var gx = crisp(X(q / 4)), gy = crisp(Y(q / 4));
        ctx.moveTo(gx, PAD); ctx.lineTo(gx, PAD + ph);
        ctx.moveTo(PAD, gy); ctx.lineTo(PAD + pw, gy);
      }
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.11)';
      ctx.strokeRect(crisp(PAD), crisp(PAD), Math.round(pw * ratio) / ratio, Math.round(ph * ratio) / ratio);
      // identity diagonal
      ctx.save();
      ctx.setLineDash([3, 4]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.beginPath(); ctx.moveTo(X(0), Y(0)); ctx.lineTo(X(1), Y(1)); ctx.stroke();
      ctx.restore();
      // other channels, faint
      for (i = 0; i < CURVE_CH.length; i++) {
        var ch = CURVE_CH[i];
        if (ch === active || isIdentityPts(model[ch])) continue;
        strokeCurve(ctx, ch, 0.36, 1);
      }
      // active channel
      strokeCurve(ctx, active, 1, 1.6);
      drawPoints(ctx);
    }
    function strokeCurve(ctx, ch, alpha, width) {
      var f = fnFor(ch), n = Math.max(48, Math.round((W - 2 * PAD) / 1.5));
      ctx.save();
      ctx.beginPath();
      for (var i = 0; i <= n; i++) {
        var x = i / n, px = X(x), py = Y(clamp(f(x), -0.03, 1.03));
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = CURVE_COLOR[ch];
      ctx.lineWidth = width;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    }
    function drawPoints(ctx) {
      var list = pts(), col = CURVE_COLOR[active], skip = removedIdx(active);
      for (var i = 0; i < list.length; i++) {
        if (i === skip) continue;
        var px = X(list[i][0]), py = Y(clamp(list[i][1], -0.02, 1.02)), big = (i === sel || i === hover);
        ctx.beginPath();
        ctx.arc(px, py, big ? 4.6 : 3.6, 0, TAU);
        ctx.fillStyle = i === sel ? col : '#111216';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = col;
        ctx.stroke();
      }
      if (drag && drag.removed && drag.ghost) {
        var gxp = clamp(drag.ghost.x, 6, W - 6), gyp = clamp(drag.ghost.y, 6, H - 6);
        ctx.beginPath();
        ctx.moveTo(gxp - 4, gyp - 4); ctx.lineTo(gxp + 4, gyp + 4);
        ctx.moveTo(gxp + 4, gyp - 4); ctx.lineTo(gxp - 4, gyp + 4);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = 'rgba(255,92,92,0.95)';
        ctx.stroke();
      }
    }
    function drawHistogram(ctx) {
      var n = hist.length, m = 0, i;
      for (i = 1; i < n - 1; i++) { var sm = (hist[i - 1] + 2 * hist[i] + hist[i + 1]) / 4; if (sm > m) m = sm; }
      if (!(m > 0)) for (i = 0; i < n; i++) m = Math.max(m, hist[i]);
      if (!(m > 0)) return;
      ctx.beginPath();
      ctx.moveTo(X(0), Y(0));
      for (i = 0; i < n; i++) ctx.lineTo(X(i / (n - 1)), Y(Math.min(1, hist[i] / m) * 0.9));
      ctx.lineTo(X(1), Y(0));
      ctx.closePath();
      ctx.fillStyle = 'rgba(255,255,255,0.075)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.stroke();
    }

    // --- state helpers -------------------------------------------------------
    function snapshot() {
      var out = {};
      CURVE_CH.forEach(function (ch) {
        out[ch] = effective(ch).map(function (p) { return [p[0], p[1]]; });
      });
      return out;
    }
    function emit(final) {
      pending = !final;
      paintTabs();
      onInput(snapshot(), { final: !!final });
    }
    function paintTabs() {
      CURVE_CH.forEach(function (ch) {
        var b = tabBtn[ch], on = ch === active;
        b.setAttribute('aria-selected', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
        b.classList.toggle('is-on', on);
        b.classList.toggle('is-modified', !isIdentityPts(model[ch]));
      });
      var cur = model[active];
      resetBtn.disabled = isIdentityPts(cur) && cur.length === 2 && CURVE_CH.every(function (ch) { return isIdentityPts(model[ch]); });
    }
    function showReadout(pt) {
      readout.textContent = pt ? 'In ' + Math.round(clamp(pt[0], 0, 1) * 255) + '  →  Out ' + Math.round(pt[1] * 255) : '';
      hintEl.style.visibility = pt ? 'hidden' : '';
    }
    function setChannel(ch) {
      if (CURVE_CH.indexOf(ch) < 0 || ch === active || drag) return;
      active = ch;
      sel = -1;
      hover = -1;
      showReadout(null);
      paintTabs();
      draw();
    }
    function insertPoint(pt) {
      var list = pts(), i = 0;
      while (i < list.length && list[i][0] < pt[0]) i++;
      list.splice(i, 0, pt);
      return i;
    }

    // --- pointer -------------------------------------------------------------
    var gesture = pointerDrag(box, bag, {
      start: function (e) {
        measure();
        if (!(W > 0)) return false;
        focusQuiet(box);
        var p = local(e), list = pts(), hit = hitTest(p), added = false;
        if (hit < 0) {
          var x = clamp(invX(p.x), 0, 1), y = clamp(invY(p.y), 0, 1);
          if (x <= list[0][0] || x >= list[list.length - 1][0]) return false; // outside the end points
          for (var i = 0; i < list.length; i++) if (Math.abs(list[i][0] - x) < CURVE_GAP) { hit = i; break; }
          if (hit < 0) {
            var yc = fnFor(active)(x);
            if (Math.abs(Y(yc) - p.y) <= 12) y = clamp(yc, 0, 1); // on the curve: no visual jump
            hit = insertPoint([round4(x), round4(y)]);
            added = true;
          }
        }
        sel = hit;
        drag = { idx: hit, offX: p.x - X(list[hit][0]), offY: p.y - Y(list[hit][1]), removed: false, ghost: null };
        if (added) { drag.offX = 0; emit(false); }
        showReadout(list[hit]);
        draw();
        return true;
      },
      move: function (e) {
        var d = drag;
        if (!d) return;
        var p = local(e), list = pts(), i = d.idx, n = list.length;
        var interior = i > 0 && i < n - 1, far = Math.max(26, W * 0.12);
        var outside = p.x < -far || p.x > W + far || p.y < -far || p.y > H + far;
        if (outside && interior && n > 2) {
          d.ghost = p;
          if (!d.removed) { d.removed = true; box.classList.add('is-removing'); showReadout(null); emit(false); }
          draw();
          return;
        }
        var restored = false;
        if (d.removed) { d.removed = false; d.ghost = null; restored = true; box.classList.remove('is-removing'); }
        var nx = list[i][0], ny = round4(clamp(invY(p.y - d.offY), 0, 1));
        if (interior) nx = round4(clamp(invX(p.x - d.offX), list[i - 1][0] + CURVE_GAP, list[i + 1][0] - CURVE_GAP));
        if (restored || nx !== list[i][0] || ny !== list[i][1]) {
          list[i] = [nx, ny];
          emit(false);
        }
        showReadout(list[i]);
        draw();
      },
      end: function () {
        var d = drag;
        drag = null;
        box.classList.remove('is-removing');
        if (d && d.removed) {
          pts().splice(d.idx, 1);
          sel = -1;
          hover = -1;
          showReadout(null);
        }
        if (pending && !destroyed) emit(true);
        draw();
      }
    });
    bag.on(box, 'pointermove', function (e) {
      if (drag) return;
      var p = local(e), h = hitTest(p);
      if (h !== hover) { hover = h; box.classList.toggle('is-over-point', h >= 0); draw(); }
      if (h >= 0) showReadout(pts()[h]);
      else {
        var x = clamp(invX(p.x), 0, 1);
        showReadout([x, fnFor(active)(x)]);
      }
    });
    bag.on(box, 'pointerleave', function () {
      if (drag) return;
      if (hover !== -1) { hover = -1; box.classList.remove('is-over-point'); draw(); }
      showReadout(sel >= 0 && pts()[sel] ? pts()[sel] : null);
    });
    bag.on(box, 'dblclick', function (e) {
      if (drag) return;
      var i = hitTest(local(e)), list = pts();
      if (i < 0) return;
      e.preventDefault();
      if (i > 0 && i < list.length - 1) {
        if (list.length > 2) { list.splice(i, 1); sel = -1; hover = -1; showReadout(null); emit(true); }
      } else if (list[i][1] !== list[i][0]) {
        list[i] = [list[i][0], list[i][0]]; // end point back onto the diagonal
        emit(true);
      }
      draw();
    });

    // --- keyboard ------------------------------------------------------------
    bag.on(box, 'keydown', function (e) {
      var k = e.key, list = pts(), n = list.length;
      if (k === 'ArrowUp' || k === 'ArrowDown' || k === 'ArrowLeft' || k === 'ArrowRight') {
        if (sel < 0 || sel >= n) sel = n > 2 ? 1 : 0;
        var d = (e.shiftKey ? 10 : 1) / 255, i = sel, x = list[i][0], y = list[i][1];
        if (k === 'ArrowUp') y = clamp(y + d, 0, 1);
        else if (k === 'ArrowDown') y = clamp(y - d, 0, 1);
        else if (i > 0 && i < n - 1) x = clamp(x + (k === 'ArrowRight' ? d : -d), list[i - 1][0] + CURVE_GAP, list[i + 1][0] - CURVE_GAP);
        x = round4(x);
        y = round4(y);
        if (x !== list[i][0] || y !== list[i][1]) { list[i] = [x, y]; keyPending = true; emit(false); }
        showReadout(list[i]);
      } else if (k === 'Delete' || k === 'Backspace') {
        // Always consumed so a stray Delete never removes the whole tool.
        if (sel > 0 && sel < n - 1 && n > 2) { list.splice(sel, 1); sel = -1; showReadout(null); emit(true); }
      } else if (k === '[' || k === ']') {
        if (n) sel = sel < 0 ? (k === ']' ? 0 : n - 1) : (sel + (k === ']' ? 1 : -1) + n) % n;
        showReadout(list[sel]);
      } else if (k === 'Escape' && sel >= 0) {
        sel = -1;
        showReadout(null);
      } else return;
      e.preventDefault();
      e.stopPropagation();
      draw();
    });
    bag.on(box, 'keyup', function (e) {
      if (keyPending && /^Arrow/.test(e.key)) { keyPending = false; if (pending) emit(true); }
    });
    bag.on(box, 'blur', function () { if (keyPending) { keyPending = false; if (pending) emit(true); } });
    bag.on(tabs, 'keydown', function (e) {
      var i = CURVE_CH.indexOf(active), n = CURVE_CH.length;
      if (e.key === 'ArrowRight') i = (i + 1) % n;
      else if (e.key === 'ArrowLeft') i = (i - 1 + n) % n;
      else return;
      e.preventDefault();
      e.stopPropagation();
      setChannel(CURVE_CH[i]);
      focusQuiet(tabBtn[CURVE_CH[i]]);
    });
    bag.on(resetBtn, 'click', function (e) {
      if (drag) return;
      var changed = false;
      (e.altKey || e.shiftKey ? CURVE_CH : [active]).forEach(function (ch) {
        if (!isIdentityPts(model[ch]) || model[ch].length !== 2) { model[ch] = [[0, 0], [1, 1]]; changed = true; }
      });
      if (changed) { sel = -1; hover = -1; showReadout(null); emit(true); draw(); }
    });

    var stopObserve = observeSize(box, function () { if (measure()) draw(); });
    bag.add(stopObserve);
    paintTabs();
    draw();
    return {
      el: root,
      setValue: function (v) {
        if (drag) return;
        model = normCurve(v);
        if (sel >= model[active].length) sel = -1;
        hover = -1;
        paintTabs();
        draw();
      },
      getValue: snapshot,
      /** Luma histogram backdrop: any array-like of bin counts (256 bins), or null to clear. */
      setHistogram: function (h) {
        if (h && h.length > 1) {
          hist = new Float64Array(h.length);
          for (var i = 0; i < h.length; i++) hist[i] = +h[i] || 0;
        } else hist = null;
        draw();
      },
      setChannel: setChannel,
      getChannel: function () { return active; },
      redraw: function () { measure(); draw(); },
      setDisabled: function (d) { setDisabled(root, d); },
      destroy: function () {
        destroyed = true;
        onInput = noop;
        gesture.cancel();
        bag.clear();
        detach(root);
      }
    };
  }

  // ---------------------------------------------------------------------------
  // pointField({ label, value: { x, y }, hint, onInput(v, { final }) })
  // Two compact percent fields (normalized image coords; the viewer drags on-canvas).
  // ---------------------------------------------------------------------------
  function normPoint(v) {
    v = v || {};
    return { x: clamp(isNum(v.x) ? v.x : 0.5, -0.5, 1.5), y: clamp(isNum(v.y) ? v.y : 0.5, -0.5, 1.5) };
  }

  function pointField(o) {
    ensureStyles();
    o = o || {};
    var onInput = typeof o.onInput === 'function' ? o.onInput : noop;
    var value = normPoint(o.value);
    var pending = false;
    var id = uid('pt');
    var label = el('span', { class: 'gx-label', id: id + '-label', text: o.label || '', title: o.hint || null });
    var xl = el('span', { class: 'gx-axis', text: 'X' }), yl = el('span', { class: 'gx-axis', text: 'Y' });
    function set(nv, final) {
      if (nv.x !== value.x || nv.y !== value.y) {
        value = nv;
        pending = !final;
        onInput({ x: value.x, y: value.y }, { final: !!final });
      } else if (final && pending) {
        pending = false;
        onInput({ x: value.x, y: value.y }, { final: true });
      }
    }
    var fx = numberField({
      value: value.x, min: -0.5, max: 1.5, step: 0.001, scale: 100, decimals: 1, unit: '%', scrub: xl,
      ariaLabel: (o.label || 'Point') + ' X (percent of width)',
      onChange: function (v, info) { set({ x: v, y: value.y }, info.final); }
    });
    var fy = numberField({
      value: value.y, min: -0.5, max: 1.5, step: 0.001, scale: 100, decimals: 1, unit: '%', scrub: yl,
      ariaLabel: (o.label || 'Point') + ' Y (percent of height)',
      onChange: function (v, info) { set({ x: value.x, y: v }, info.final); }
    });
    var root = el('div', { class: 'gx-w gx-point' }, [
      label,
      el('span', { class: 'gx-point-fields' }, [
        el('span', { class: 'gx-pf' }, [xl, fx.el]),
        el('span', { class: 'gx-pf' }, [yl, fy.el])
      ])
    ]);
    return {
      el: root,
      setValue: function (v) { value = normPoint(v); fx.setValue(value.x); fy.setValue(value.y); },
      getValue: function () { return { x: value.x, y: value.y }; },
      setDisabled: function (d) { setDisabled(root, d); },
      destroy: function () { onInput = noop; fx.destroy(); fy.destroy(); detach(root); }
    };
  }

  // ---------------------------------------------------------------------------
  // lutField({ label, value, hint, toolId, onInput(valueOrNull, { final, name?, title? }) })
  // Shows what a `lut` param holds (ChimeraFX.lutLibrary.describe: a built-in, a loaded
  // .cube, a built-in from a newer version…). "Browse…" opens the built-in LUT browser
  // (UI.luts.open, looked up at call time; with `toolId` it edits that tool itself, one
  // undo step per browsing session; without, picks come through onInput). "Load .cube…"
  // goes through UI.host.openFile (a native file input when no host is available; drag &
  // drop works too), "Export…" saves the LUT as a .cube file (built-ins at 33 or 65
  // points) and × clears it. lutField.describe / cubeFile / fromText are its pure helpers.
  // ---------------------------------------------------------------------------
  var MAX_CUBE = 129;

  function readFileText(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result || '')); };
      fr.onerror = function () { reject(fr.error || new Error('Could not read the file.')); };
      fr.readAsText(file);
    });
  }
  /** Fallback picker when UI.host is not loaded. Resolves { name, text } (never resolves on cancel). */
  function pickLocalFile(accept) {
    return new Promise(function (resolve, reject) {
      var input = el('input', { type: 'file', accept: accept });
      input.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;';
      doc.body.appendChild(input);
      input.addEventListener('change', function () {
        var f = input.files && input.files[0];
        detach(input);
        if (!f) { resolve(null); return; }
        readFileText(f).then(function (text) { resolve({ name: f.name, text: text }); }, reject);
      });
      input.addEventListener('cancel', function () { detach(input); resolve(null); });
      input.click();
    });
  }
  function baseName(name) { return String(name || '').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, ''); }
  function describeLut(v) {
    var n = v && v.size | 0;
    if (!n) return '';
    return v.kind === '1d' ? '1D · ' + n + ' entries' : '3D · ' + n + '³';
  }
  /** A file name stem from a LUT's name (characters that file systems refuse become spaces). */
  function lutFileStem(s) { return String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'LUT'; }
  /** Fallback download when UI.host is not loaded (the widget gallery). */
  function saveLocalFile(name, text) {
    var url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    var a = el('a', { href: url, download: name, rel: 'noopener' });
    a.style.display = 'none';
    doc.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); detach(a); }, 60000);
    return Promise.resolve(true);
  }

  /**
   * What the LUT field shows for a `lut` param value: { state, entry, title, name, tag,
   * meta, danger, exportable, sizes }. state comes from ChimeraFX.lutLibrary.describe
   * ('none' 'builtin' 'newer' 'fallback' 'missing' 'custom'); sizes are the .cube sizes it
   * exports at ([33, 65] for built-ins; null: a loaded cube keeps its own size).
   */
  function lutDescribe(value) {
    var E = engine(), L = E && E.lutLibrary;
    var d = L && typeof L.describe === 'function' ? L.describe(value)
      : { state: value ? 'custom' : 'none', entry: null, title: value && typeof value.title === 'string' ? value.title : '' };
    var out = { state: d.state, entry: d.entry || null, title: d.title || '', name: '', tag: '', meta: '', danger: false, exportable: false, sizes: null };
    switch (d.state) {
      case 'none':
        out.name = 'No LUT';
        out.meta = 'Pick a built-in LUT or load a .cube file';
        break;
      case 'builtin':
      case 'newer':
        out.name = d.entry.name + (d.state === 'newer' ? ' (needs update)' : '');
        out.tag = d.entry.category;
        out.meta = d.state === 'newer' ? 'Saved by a newer version of ChimeraFX; this version is shown' : 'Built-in';
        out.exportable = true;
        out.sizes = [33, 65];
        break;
      case 'fallback':
        out.name = out.title;
        out.tag = 'Built-in';
        out.meta = 'Not in this version: using the copy saved with the look';
        out.exportable = true;
        break;
      case 'missing':
        out.name = 'Missing LUT: ' + out.title;
        out.meta = 'This version of ChimeraFX doesn’t have it. Pick another LUT.';
        out.danger = true;
        break;
      default: { // 'custom': a loaded .cube
        var size = describeLut(value);
        out.name = out.title || (size ? 'Untitled LUT' : 'Unreadable LUT');
        out.meta = size || 'This LUT can’t be read';
        out.exportable = !!size;
      }
    }
    return out;
  }

  /**
   * The .cube file of a `lut` value: { name, text, size }. Built-ins are baked at `size`
   * (33 or 65 points, ChimeraFX.lutLibrary.toCubeText); a loaded cube (or the copy that a
   * built-in from a newer version carries) is written as it is. Null when there is nothing
   * to export.
   */
  function lutCubeFile(value, size) {
    var E = engine();
    if (!E || !E.lut) return null;
    var d = lutDescribe(value);
    if (d.sizes && E.lutLibrary) {
      var n = size === 65 ? 65 : 33;
      var text = E.lutLibrary.toCubeText(value, n);
      return text ? { name: lutFileStem(d.entry.name) + '_' + n + '.cube', text: text, size: n } : null;
    }
    if (!d.exportable) return null;
    var cube = E.lut.unpackCube(value);
    var k = cube ? cube.size | 0 : 0;
    if (!k || !cube.data || cube.data.length < (cube.kind === '1d' ? k * 3 : k * k * k * 3)) return null;
    if (!cube.title) cube.title = d.title || 'Untitled LUT';
    return { name: lutFileStem(d.title || cube.title) + '.cube', text: E.lut.serializeCube(cube), size: k };
  }

  /**
   * Parses .cube text into the value the field stores: { value, title }. Packed with range
   * 'auto', so values outside [0, 1] (log-to-log or HDR cubes) survive. Throws with a
   * readable message (lower case: it follows "Couldn’t load …: ").
   */
  function lutFromText(text, name) {
    var E = engine();
    if (!E || !E.lut || typeof E.lut.parseCube !== 'function') throw new Error('LUT support is unavailable (engine not loaded).');
    if (typeof text !== 'string' || !text.trim()) throw new Error('the file is empty.');
    var cube = E.lut.parseCube(text);
    if (!cube || !cube.data || !cube.data.length) throw new Error('no LUT data found.');
    if (cube.kind !== '1d' && cube.size > MAX_CUBE) throw new Error('LUT_3D_SIZE ' + cube.size + ' is too large (max ' + MAX_CUBE + ').');
    var i, sh = cube.shaper && cube.shaper.data ? cube.shaper.data : [];
    for (i = 0; i < cube.data.length; i++) if (!isFinite(cube.data[i])) throw new Error('the file contains invalid numbers.');
    for (i = 0; i < sh.length; i++) if (!isFinite(sh[i])) throw new Error('the file contains invalid numbers.');
    if (!cube.title) cube.title = baseName(name) || 'Untitled LUT';
    return { value: E.lut.packCube(cube, { range: 'auto' }), title: cube.title };
  }

  function lutField(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var onInput = typeof o.onInput === 'function' ? o.onInput : noop;
    var value = o.value || null;
    var toolId = o.toolId || null;
    var busy = false, destroyed = false;
    function luts() { return UI.luts && typeof UI.luts.open === 'function' ? UI.luts : null; }
    function appIcon(name, size) { return UI.dom && typeof UI.dom.icon === 'function' ? UI.dom.icon(name, size) : null; }

    var label = el('span', { class: 'gx-label', text: o.label || '', title: o.hint || null });
    var thumbBox = el('span', { class: 'lut-field-thumb', 'aria-hidden': 'true' });
    var thumbCanvas = null;
    var nameEl = el('span', { class: 'gx-lut-name' });
    var tagEl = el('span', { class: 'lut-tag' });
    var metaEl = el('span', { class: 'gx-lut-meta' });
    var browseBtn = luts() ? el('button', { type: 'button', class: 'gx-btn', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', title: 'Browse the built-in LUTs, previewed on your image' }, [el('span', { text: 'Browse…' })]) : null;
    var loadBtn = el('button', { type: 'button', class: 'gx-btn', title: 'Load a 3D or 1D .cube LUT (or drop one here)' }, [el('span', { text: 'Load .cube…' })]);
    var exportBtn = el('button', { type: 'button', class: 'gx-btn', title: 'Save this LUT as a .cube file for other apps' }, [el('span', { text: 'Export…' })]);
    var clearBtn = el('button', { type: 'button', class: 'gx-icon-btn', title: 'Clear LUT', 'aria-label': 'Clear LUT' }, [icon('close', 14)]);
    var err = el('div', { class: 'gx-lut-error', role: 'status', 'aria-live': 'polite' });
    // Camera log conversions: "…first in Subject" with a Move button (UI.luts follows the tool).
    var hint = toolId && luts() && typeof UI.luts.cameraHint === 'function'
      ? UI.luts.cameraHint({ toolId: toolId, onMoved: function () { if (!destroyed) focusQuiet(browseBtn || loadBtn); } }) : null;
    var root = el('div', { class: 'gx-w gx-lut' }, [
      label,
      el('div', { class: 'gx-lut-row' }, [thumbBox, el('div', { class: 'gx-lut-info' }, [el('span', { class: 'lut-field-title' }, [nameEl, tagEl]), metaEl])]),
      el('div', { class: 'gx-lut-row lut-field-actions' }, [browseBtn, loadBtn, el('span', { class: 'lut-field-gap' }), exportBtn, clearBtn]),
      hint ? hint.el : null,
      err
    ]);

    /** A built-in shows its thumbnail on the current image (UI.luts); anything else the LUT glyph. */
    function paintThumb(d) {
      var L = luts();
      if (d.entry && L && typeof L.thumbInto === 'function') {
        if (!thumbCanvas) thumbCanvas = el('canvas', { width: 16, height: 9 });
        if (thumbCanvas.parentNode !== thumbBox) { while (thumbBox.firstChild) thumbBox.removeChild(thumbBox.firstChild); thumbBox.appendChild(thumbCanvas); }
        L.thumbInto(thumbCanvas, d.entry);
      } else if (!thumbBox.firstChild || thumbBox.firstChild === thumbCanvas) {
        while (thumbBox.firstChild) thumbBox.removeChild(thumbBox.firstChild);
        var ic = appIcon('lut', 16);
        if (ic) thumbBox.appendChild(ic);
      }
      thumbBox.classList.toggle('has-thumb', !!(d.entry && L));
    }
    function paint() {
      var d = lutDescribe(value);
      root.classList.toggle('is-empty', d.state === 'none');
      root.classList.toggle('is-missing', d.danger);
      nameEl.textContent = d.name;
      nameEl.title = d.state === 'none' ? '' : d.name;
      tagEl.textContent = d.tag;
      tagEl.hidden = !d.tag;
      metaEl.textContent = d.meta;
      exportBtn.disabled = !d.exportable;
      exportBtn.setAttribute('aria-haspopup', d.sizes ? 'menu' : 'false');
      clearBtn.disabled = d.state === 'none';
      paintThumb(d);
      if (hint) hint.update();
    }
    function showError(e, name) {
      var msg = e && e.message ? e.message : String(e || 'Unknown error');
      msg = msg.replace(/^\.cube:\s*/i, '');
      err.textContent = (name ? 'Couldn’t load “' + name + '”: ' : '') + msg.charAt(0).toUpperCase() + msg.slice(1);
      root.classList.add('has-error');
    }
    function clearError() { err.textContent = ''; root.classList.remove('has-error'); }
    function setBusy(b) { busy = b; loadBtn.classList.toggle('is-busy', b); loadBtn.setAttribute('aria-busy', b ? 'true' : 'false'); }

    /** Parses and stores a .cube; throws with a readable message on bad input. */
    function accept(name, text) {
      var res = lutFromText(text, name);
      value = res.value;
      clearError();
      paint();
      onInput(res.value, { final: true, name: name || '', title: res.title });
    }
    function decode(res) {
      if (typeof res.text === 'string') return res.text;
      if (res.bytes && typeof window.TextDecoder === 'function') return new window.TextDecoder().decode(res.bytes);
      return '';
    }
    function load() {
      if (busy || destroyed) return;
      var host = UI.host, p;
      try {
        if (host && typeof host.openFile === 'function') { p = host.openFile({ accept: ['.cube'], binary: false }); setBusy(true); }
        else p = pickLocalFile('.cube');
      } catch (e) { showError(e); return; }
      Promise.resolve(p).then(function (res) {
        if (destroyed) return;
        setBusy(false);
        if (!res) return; // cancelled
        try { accept(res.name, decode(res)); } catch (e) { showError(e, res.name); }
      }, function (e) {
        if (destroyed) return;
        setBusy(false);
        showError(e);
      });
    }

    function exportCube(size) {
      var file;
      try { file = lutCubeFile(value, size); } catch (e) { showError(e); return; }
      if (!file) { showError(new Error('this LUT can’t be exported as a .cube file.')); return; }
      clearError();
      var host = UI.host, p;
      try {
        p = host && typeof host.saveFile === 'function' ? host.saveFile({ name: file.name, text: file.text, mime: 'text/plain' }) : saveLocalFile(file.name, file.text);
      } catch (e) { showError(e); return; }
      Promise.resolve(p).then(function (ok) {
        if (ok && UI.dom && typeof UI.dom.toast === 'function') UI.dom.toast('Exported ' + file.name, { kind: 'ok' });
      }, function (e) { if (!destroyed) showError(e); });
    }

    if (browseBtn) {
      bag.on(browseBtn, 'click', function () {
        var L = luts();
        if (!L || destroyed) return;
        clearError();
        L.open({
          anchor: browseBtn, value: value, toolId: toolId,
          onPick: function (v, info) {
            if (destroyed) return;
            value = v || null;
            paint();
            // With a tool, UI.luts edited it already (one undo step for the whole session).
            if (!(info && info.applied)) onInput(value, { final: !!(info && info.final), name: '', title: value && value.title ? value.title : '' });
          }
        });
      });
    }
    bag.on(loadBtn, 'click', load);
    bag.on(exportBtn, 'click', function () {
      var d = lutDescribe(value);
      if (!d.exportable) return;
      var D = UI.dom;
      if (!d.sizes || !D || typeof D.menu !== 'function') { exportCube(33); return; }
      // Called inside the click, so a browser download keeps its user activation.
      D.menu(exportBtn, [
        { label: 'Export .cube (33)…', icon: 'download', hint: 'Most apps', onSelect: function () { exportCube(33); } },
        { label: 'Export .cube (65)…', icon: 'download', hint: 'Finer', title: 'Finer steps, a bigger file. Some video apps read at most 64 points: use 33 there.', onSelect: function () { exportCube(65); } }
      ], { align: 'right' });
    });
    bag.on(clearBtn, 'click', function () {
      if (!value) return;
      value = null;
      clearError();
      paint();
      onInput(null, { final: true });
    });
    function hasFiles(e) {
      var t = e.dataTransfer && e.dataTransfer.types;
      if (!t) return false;
      for (var i = 0; i < t.length; i++) if (t[i] === 'Files') return true;
      return false;
    }
    bag.on(root, 'dragover', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      root.classList.add('is-dragover');
    });
    bag.on(root, 'dragleave', function (e) {
      if (!e.relatedTarget || !root.contains(e.relatedTarget)) root.classList.remove('is-dragover');
    });
    bag.on(root, 'drop', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation(); // keep the app's "drop an image" handler out of it
      root.classList.remove('is-dragover');
      var f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      if (!/\.cube$/i.test(f.name)) { showError(new Error('drop a .cube file.'), f.name); return; }
      readFileText(f).then(function (text) {
        if (destroyed) return;
        try { accept(f.name, text); } catch (er) { showError(er, f.name); }
      }, function (er) { if (!destroyed) showError(er, f.name); });
    });

    paint();
    return {
      el: root,
      setValue: function (v) { value = v || null; clearError(); paint(); },
      getValue: function () { return value; },
      open: load,
      browse: function () { if (browseBtn) browseBtn.click(); },
      setDisabled: function (d) { setDisabled(root, d); },
      destroy: function () {
        destroyed = true;
        onInput = noop;
        var L = luts();
        if (L && browseBtn && browseBtn.getAttribute('aria-expanded') === 'true' && typeof L.close === 'function') L.close();
        if (hint) hint.destroy();
        bag.clear();
        detach(root);
      }
    };
  }
  // Pure helpers (no DOM), for the app and tests: UI.widgets.lutField.describe(value) etc.
  lutField.describe = lutDescribe;
  lutField.cubeFile = lutCubeFile;
  lutField.fromText = lutFromText;

  // ---------------------------------------------------------------------------
  // textField({ label, value, hint, placeholder, onInput(str, { final }) })
  // ---------------------------------------------------------------------------
  function textField(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var onInput = typeof o.onInput === 'function' ? o.onInput : noop;
    var value = o.value === undefined || o.value === null ? '' : String(o.value);
    var focusValue = value, pending = false;
    var id = uid('tx');
    var label = el('label', { class: 'gx-label', for: id, text: o.label || '', title: o.hint || null });
    var input = el('input', {
      class: 'gx-textin', id: id, type: 'text', spellcheck: 'false', autocomplete: 'off',
      placeholder: o.placeholder || null, maxlength: o.maxLength || null
    });
    input.value = value;
    var root = el('div', { class: 'gx-w gx-text' }, [label, input]);

    bag.on(input, 'focus', function () { focusValue = value; });
    bag.on(input, 'input', function () { value = input.value; pending = true; onInput(value, { final: false }); });
    bag.on(input, 'blur', function () { if (pending) { pending = false; onInput(value, { final: true }); } });
    bag.on(input, 'keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      else if (e.key === 'Escape') {
        e.preventDefault();
        if (input.value !== focusValue) { input.value = value = focusValue; pending = true; }
        input.blur();
      }
      if (!e.metaKey && !e.ctrlKey && e.key !== 'Tab') e.stopPropagation();
    });

    return {
      el: root,
      input: input,
      setValue: function (v) {
        value = v === undefined || v === null ? '' : String(v);
        if (doc.activeElement !== input) input.value = value;
      },
      getValue: function () { return value; },
      setDisabled: function (d) { setDisabled(root, d); },
      destroy: function () { onInput = noop; bag.clear(); detach(root); }
    };
  }

  // ---------------------------------------------------------------------------
  // CSS — keep identical to the "widgets" section of ui/widgets.css.
  // ---------------------------------------------------------------------------
  var CSS = /*gx-css:begin*/`
:root {
  --gx-widgets-css: 1;
  --gx-bg: #1b1e21;
  --gx-panel: #1b1e21;
  --gx-field: #15181a;
  --gx-raised: #262a2f;
  --gx-border: #30353a;
  --gx-border-soft: #292d32;
  --gx-border-hi: #383e45;
  --gx-text: #dadde0;
  --gx-label: #b5babf;
  --gx-muted: #8f969d;
  --gx-faint: #636a71;
  --gx-accent: #93d4ee;
  --gx-accent-hi: #93d4ee;
  --gx-accent-dim: rgba(147, 212, 238, 0.16);
  --gx-teal: #93d4ee;
  --gx-danger: #dc7462;
  --gx-btn: #2a2f34;
  --gx-btn-hi: #31373d;
  --gx-focus: #6f8f9c;
  --gx-bevel: rgba(255, 255, 255, 0.05);
  --gx-fill: #a3a8ad;
  --gx-knob: linear-gradient(180deg, #f2f4f5, #c3c8cc);
  --gx-knob-off: linear-gradient(180deg, #9aa0a6, #6d7379);
  --gx-ease: cubic-bezier(0.2, 0.7, 0.2, 1);
  --gx-mono: ui-monospace, "SF Mono", "Cascadia Mono", Consolas, Menlo, monospace;
}
.gx-w { box-sizing: border-box; color: var(--gx-text); font-size: 12px; line-height: 1.35; -webkit-user-select: none; user-select: none; -webkit-tap-highlight-color: transparent; }
.gx-w *, .gx-w *::before, .gx-w *::after { box-sizing: border-box; }
.gx-w button, .gx-w input, .gx-w select { margin: 0; font: inherit; color: inherit; letter-spacing: inherit; }
.gx-w input { -webkit-user-select: text; user-select: text; }
.gx-w .gx-icon { display: block; flex: none; }
.gx-w.gx-disabled { opacity: 0.45; pointer-events: none; }
.gx-w .gx-label { min-width: 0; overflow: hidden; color: var(--gx-label); font-size: 11.5px; white-space: nowrap; text-overflow: ellipsis; transition: color 0.12s; }
.gx-w .gx-label:empty { display: none; }

/* slider: a recessed rail, a flat silver fill (it can grow either way from 0), a silver knob */
.gx-slider { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "label value" "track track"; align-items: center; column-gap: 8px; padding: 2px 0 1px; }
.gx-slider > .gx-label { grid-area: label; cursor: default; }
.gx-slider > .gx-numwrap { grid-area: value; }
.gx-slider > .gx-track { grid-area: track; }
.gx-slider:hover > .gx-label, .gx-slider.is-active > .gx-label { color: var(--gx-text); }
.gx-slider.gx-modified > .gx-label::before { content: ""; display: inline-block; width: 4px; height: 4px; margin: 0 5px 2px 0; border-radius: 50%; background: var(--gx-accent); vertical-align: middle; }
.gx-slider.gx-compact { grid-template-columns: auto minmax(0, 1fr) auto; grid-template-areas: "label track value"; padding: 0; }
.gx-slider.gx-compact > .gx-label { max-width: 76px; font-size: 11px; }
.gx-slider.gx-has-acc { grid-template-columns: minmax(0, 1fr) auto auto; grid-template-areas: "label acc value" "track track track"; }
.gx-slider > .gx-acc { grid-area: acc; display: inline-flex; align-items: center; gap: 6px; }
.gx-w .gx-track { position: relative; height: 18px; outline: none; cursor: pointer; touch-action: none; }
.gx-w .gx-rail { position: absolute; left: 6px; right: 6px; top: 50%; height: 4px; margin-top: -2px; border-radius: 2px; background: var(--gx-field); box-shadow: inset 0 0 0 1px var(--gx-border-soft); transition: box-shadow 0.12s; }
.gx-w .gx-track:hover .gx-rail { box-shadow: inset 0 0 0 1px var(--gx-border); }
.gx-w .gx-track-inner { position: absolute; top: 0; bottom: 0; left: 6px; right: 6px; pointer-events: none; }
.gx-w .gx-fill { position: absolute; top: 50%; height: 4px; margin-top: -2px; border-radius: 2px; background: var(--gx-fill); }
.gx-w .gx-tick { position: absolute; top: 50%; width: 1px; height: 9px; margin: -4.5px 0 0 -0.5px; border-radius: 1px; background: #4a5057; }
.gx-w .gx-thumb { position: absolute; top: 50%; width: 12px; height: 12px; margin: -6px 0 0 -6px; border-radius: 50%; background: var(--gx-knob); box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6), 0 1px 2px rgba(0, 0, 0, 0.5); transition: transform 0.12s var(--gx-ease), box-shadow 0.12s; }
.gx-w .gx-track:hover .gx-thumb { transform: scale(1.1); }
.gx-w .gx-track.is-dragging .gx-thumb { transform: scale(1.2); }
.gx-w .gx-track:focus-visible .gx-thumb { box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6), 0 0 0 3px var(--gx-accent); }
.gx-has-gradient .gx-rail { left: 6px; right: 6px; height: 8px; margin-top: -4px; border-radius: 4px; box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.45); }
.gx-has-gradient .gx-track:hover .gx-rail { box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.45); }
.gx-has-gradient .gx-fill { display: none; }
.gx-has-gradient .gx-thumb, .gx-has-gradient .gx-track:hover .gx-thumb, .gx-has-gradient .gx-track.is-dragging .gx-thumb { background: transparent; box-shadow: 0 0 0 2px #fff, 0 0 0 3px rgba(0, 0, 0, 0.55), 0 1px 4px rgba(0, 0, 0, 0.5); }
.gx-has-gradient .gx-track:focus-visible .gx-thumb { box-shadow: 0 0 0 2px #fff, 0 0 0 4px var(--gx-accent); }
.gx-w .gx-thumb.gx-pulse { animation: gx-pulse 0.32s var(--gx-ease); }
@keyframes gx-pulse { 0% { transform: scale(1.55); } 100% { transform: scale(1); } }

/* number field */
.gx-w .gx-numwrap { display: inline-flex; align-items: baseline; justify-content: flex-end; min-width: 0; white-space: nowrap; }
.gx-w .gx-num { width: 5ch; height: 20px; padding: 0 3px; border: 1px solid transparent; border-radius: 5px; outline: none; background: transparent; color: var(--gx-text); font-size: 11.5px; font-variant-numeric: tabular-nums; text-align: right; cursor: text; transition: border-color 0.12s, background-color 0.12s, box-shadow 0.12s, color 0.12s; }
.gx-w .gx-num:hover { border-color: var(--gx-border); background: var(--gx-field); }
.gx-w .gx-num:focus { border-color: var(--gx-focus); background: var(--gx-field); box-shadow: 0 0 0 2px var(--gx-accent-dim); color: var(--gx-text); }
.gx-w .gx-num.is-invalid { border-color: var(--gx-danger); color: var(--gx-danger); }
.gx-w .gx-numwrap.is-muted .gx-num { color: var(--gx-faint); }
.gx-slider.is-active .gx-num { color: var(--gx-accent-hi); }
.gx-w .gx-unit { margin-left: 1px; color: var(--gx-muted); font-size: 10.5px; }
.gx-w .gx-unit.is-word { margin-left: 3px; }
.gx-w .gx-axis { margin-right: 1px; color: var(--gx-faint); font-size: 10px; font-weight: 600; letter-spacing: 0.04em; transition: color 0.12s; }
.gx-w .gx-axis:hover { color: var(--gx-accent); }
.gx-w .gx-scrub { cursor: ew-resize; touch-action: none; }
.gx-w .gx-pf { display: inline-flex; align-items: baseline; }

/* toggle: Chimera's switch (recessed track, silver knob, ice when on) */
.gx-toggle { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 24px; }
.gx-toggle > .gx-label { flex: 1 1 auto; cursor: pointer; }
.gx-toggle:hover > .gx-label { color: var(--gx-text); }
.gx-w .gx-switch { position: relative; flex: none; width: 30px; height: 18px; padding: 0; border: 1px solid var(--gx-border); border-radius: 9px; outline: none; background: var(--gx-field); box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.5); cursor: pointer; transition: background-color 0.2s, border-color 0.2s, box-shadow 0.2s; }
.gx-w .gx-switch:hover { border-color: var(--gx-border-hi); }
.gx-w .gx-switch-knob { position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: var(--gx-knob-off); transition: transform 0.2s ease; }
.gx-w .gx-switch[aria-checked="true"] { border-color: rgba(147, 212, 238, 0.55); background: rgba(147, 212, 238, 0.22); }
.gx-w .gx-switch[aria-checked="true"] .gx-switch-knob { transform: translateX(12px); background: var(--gx-knob); }
.gx-w .gx-switch:focus-visible { box-shadow: 0 0 0 2px var(--gx-bg), 0 0 0 4px var(--gx-accent); }

/* choice */
.gx-choice { display: flex; flex-direction: column; gap: 4px; padding: 2px 0; }
.gx-w .gx-seg { display: flex; gap: 2px; padding: 2px; border: 1px solid var(--gx-border-soft); border-radius: 8px; background: var(--gx-field); }
.gx-w .gx-seg-btn { flex: 1 1 0; min-width: 0; height: 20px; padding: 0 6px; overflow: hidden; border: 0; border-radius: 6px; outline: none; background: transparent; color: var(--gx-muted); font-size: 11px; white-space: nowrap; text-overflow: ellipsis; cursor: pointer; transition: background-color 0.12s, color 0.12s, box-shadow 0.12s; }
.gx-w .gx-seg-btn:hover { color: var(--gx-text); }
.gx-w .gx-seg-btn.is-on { background: var(--gx-raised); color: var(--gx-text); box-shadow: inset 0 1px 0 var(--gx-bevel), 0 1px 2px rgba(0, 0, 0, 0.5); }
.gx-w .gx-seg-btn:focus-visible { box-shadow: inset 0 0 0 2px rgba(147, 212, 238, 0.7); }
.gx-w .gx-select-wrap { position: relative; }
.gx-w .gx-select { display: block; width: 100%; height: 24px; padding: 0 26px 0 8px; border: 1px solid var(--gx-border); border-radius: 7px; outline: none; background: var(--gx-field); box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.4); color: var(--gx-text); font-size: 11.5px; -webkit-appearance: none; -moz-appearance: none; appearance: none; cursor: pointer; transition: border-color 0.12s, box-shadow 0.12s; }
.gx-w .gx-select:hover { border-color: var(--gx-border-hi); }
.gx-w .gx-select:focus-visible { border-color: var(--gx-focus); box-shadow: 0 0 0 2px var(--gx-accent-dim); }
.gx-w .gx-select option { background: #22262a; color: var(--gx-text); }
.gx-w .gx-select-wrap > .gx-icon { position: absolute; right: 7px; top: 50%; margin-top: -7px; color: var(--gx-muted); pointer-events: none; }

/* buttons */
.gx-w .gx-icon-btn { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 20px; height: 20px; padding: 0; border: 1px solid transparent; border-radius: 5px; outline: none; background: transparent; color: var(--gx-muted); cursor: pointer; transition: color 0.12s, background-color 0.12s, border-color 0.12s, opacity 0.15s; }
.gx-w .gx-icon-btn:hover { background: rgba(255, 255, 255, 0.06); color: var(--gx-text); }
.gx-w .gx-icon-btn:focus-visible { border-color: var(--gx-accent); }
.gx-w .gx-icon-btn:disabled { opacity: 0.3; cursor: default; pointer-events: none; }
.gx-w .gx-btn { display: inline-flex; align-items: center; gap: 6px; flex: none; height: 24px; padding: 0 10px 0 8px; border: 1px solid var(--gx-border-hi); border-radius: 7px; outline: none; background: var(--gx-btn); box-shadow: inset 0 1px 0 var(--gx-bevel); color: var(--gx-text); font-size: 11.5px; font-weight: 520; white-space: nowrap; cursor: pointer; transition: background-color 0.12s, border-color 0.12s, box-shadow 0.12s, opacity 0.12s; }
.gx-w .gx-btn:hover { background: var(--gx-btn-hi); }
.gx-w .gx-btn:active { transform: translateY(1px); }
.gx-w .gx-btn:focus-visible { border-color: var(--gx-accent); box-shadow: 0 0 0 1px var(--gx-accent); }
.gx-w .gx-btn.is-busy { opacity: 0.6; pointer-events: none; }
/* eyedropper button (an icon, or a small labelled button) and the colour chip button; ice while a pick runs */
.gx-w .gx-dropper { display: inline-flex; align-items: center; justify-content: center; gap: 5px; flex: none; width: 20px; height: 20px; padding: 0; border: 1px solid transparent; border-radius: 5px; outline: none; background: transparent; color: var(--gx-muted); cursor: pointer; transition: color 0.12s, background-color 0.12s, border-color 0.12s, box-shadow 0.12s; }
.gx-w .gx-dropper:hover { background: rgba(255, 255, 255, 0.06); color: var(--gx-text); }
.gx-w .gx-dropper:focus-visible { border-color: var(--gx-accent); }
.gx-w .gx-dropper:disabled { opacity: 0.3; cursor: default; pointer-events: none; }
.gx-w .gx-dropper.has-text { width: auto; height: 24px; padding: 0 10px 0 8px; border-color: var(--gx-border-hi); border-radius: 7px; background: var(--gx-btn); box-shadow: inset 0 1px 0 var(--gx-bevel); color: var(--gx-text); font-size: 11.5px; font-weight: 520; white-space: nowrap; }
.gx-w .gx-dropper.has-text:hover { background: var(--gx-btn-hi); }
.gx-w .gx-dropper.has-text:active { transform: translateY(1px); }
.gx-w .gx-dropper.has-text:focus-visible { border-color: var(--gx-accent); box-shadow: 0 0 0 1px var(--gx-accent); }
.gx-w .gx-dropper.is-active, .gx-w .gx-dropper.is-active:hover { border-color: rgba(147, 212, 238, 0.55); background: rgba(147, 212, 238, 0.16); color: var(--gx-accent); }
.gx-w .gx-chipbtn { display: block; flex: none; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 5px; outline: none; cursor: pointer; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12), 0 0 0 1px rgba(0, 0, 0, 0.5); transition: box-shadow 0.12s; }
.gx-w .gx-chipbtn:hover { box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.3), 0 0 0 1px rgba(0, 0, 0, 0.5); }
.gx-w .gx-chipbtn:focus-visible, .gx-w .gx-chipbtn[aria-expanded="true"] { box-shadow: 0 0 0 2px var(--gx-bg), 0 0 0 3.5px var(--gx-accent); }

/* color swatch + popover (Chimera's popover: raised, ringed, a bevel on top) */
.gx-color { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 26px; }
.gx-w .gx-color-tools { display: inline-flex; align-items: center; gap: 4px; flex: none; }
.gx-w .gx-swatch-btn { display: inline-flex; align-items: center; gap: 7px; flex: none; height: 24px; padding: 0 8px 0 3px; border: 1px solid var(--gx-border); border-radius: 7px; outline: none; background: var(--gx-field); box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.4); cursor: pointer; transition: border-color 0.12s, box-shadow 0.12s; }
.gx-w .gx-swatch-btn:hover { border-color: var(--gx-border-hi); }
.gx-w .gx-swatch-btn[aria-expanded="true"] { border-color: var(--gx-accent); }
.gx-w .gx-swatch-btn:focus-visible { border-color: var(--gx-focus); box-shadow: 0 0 0 2px var(--gx-accent-dim); }
.gx-w .gx-chip { display: block; width: 18px; height: 16px; border-radius: 4px; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12), 0 0 0 1px rgba(0, 0, 0, 0.5); }
.gx-w .gx-hex { color: var(--gx-text); font-family: var(--gx-mono); font-size: 10.5px; letter-spacing: 0.03em; }
.gx-pop { position: fixed; z-index: 2147483000; width: 226px; max-height: calc(100vh - 16px); padding: 10px; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; border: 1px solid var(--gx-border-hi); border-radius: 10px; background: var(--gx-raised); box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5), inset 0 1px 0 var(--gx-bevel); opacity: 0; transform: translateY(-4px) scale(0.98); transform-origin: top right; transition: opacity 0.12s ease, transform 0.14s var(--gx-ease); }
.gx-pop.is-above { transform: translateY(4px) scale(0.98); transform-origin: bottom right; }
.gx-pop.is-open { opacity: 1; transform: none; }
.gx-pop .gx-sv { position: relative; height: 132px; overflow: hidden; border-radius: 6px; outline: none; cursor: crosshair; touch-action: none; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08); }
.gx-pop .gx-sv:focus-visible { box-shadow: 0 0 0 2px var(--gx-accent); }
.gx-pop .gx-sv > canvas, .gx-pop .gx-hue > canvas { position: absolute; left: 0; top: 0; display: block; width: 100%; height: 100%; }
.gx-pop .gx-hue > canvas { border-radius: 6px; }
.gx-pop .gx-sv-cursor { position: absolute; width: 12px; height: 12px; margin: -6px 0 0 -6px; border-radius: 50%; box-shadow: 0 0 0 1.5px #fff, 0 0 0 2.5px rgba(0, 0, 0, 0.5), inset 0 0 0 1px rgba(0, 0, 0, 0.3); pointer-events: none; }
.gx-pop .gx-hue { position: relative; height: 12px; margin-top: 10px; border-radius: 6px; outline: none; cursor: pointer; touch-action: none; }
.gx-pop .gx-hue-cursor { position: absolute; top: -2px; width: 8px; height: 16px; margin-left: -4px; border-radius: 3px; box-shadow: 0 0 0 1.5px #fff, 0 0 0 2.5px rgba(0, 0, 0, 0.5); pointer-events: none; }
.gx-pop .gx-hue:focus-visible .gx-hue-cursor { box-shadow: 0 0 0 1.5px #fff, 0 0 0 3px var(--gx-accent); }
.gx-pop .gx-pop-row { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
.gx-pop .gx-cmp { display: flex; flex: none; width: 46px; height: 24px; overflow: hidden; border-radius: 6px; box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.5), inset 0 0 0 1px rgba(255, 255, 255, 0.1); }
.gx-pop .gx-cmp-old { flex: 1 1 0; padding: 0; border: 0; outline: none; cursor: pointer; }
.gx-pop .gx-cmp-old:focus-visible { box-shadow: inset 0 0 0 2px var(--gx-accent); }
.gx-pop .gx-cmp-new { flex: 1 1 0; }
.gx-pop .gx-hexin-wrap { position: relative; flex: 1 1 auto; min-width: 0; }
.gx-pop .gx-hexin-wrap::before { content: "#"; position: absolute; left: 8px; top: 50%; color: var(--gx-muted); font-family: var(--gx-mono); font-size: 11px; line-height: 1; transform: translateY(-50%); pointer-events: none; }
.gx-pop .gx-hexin { width: 100%; height: 24px; padding: 0 8px 0 19px; border: 1px solid var(--gx-border); border-radius: 6px; outline: none; background: var(--gx-field); box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.4); color: var(--gx-text); font-family: var(--gx-mono); font-size: 11.5px; letter-spacing: 0.05em; text-transform: uppercase; transition: border-color 0.12s, box-shadow 0.12s; }
.gx-pop .gx-hexin:focus { border-color: var(--gx-focus); box-shadow: 0 0 0 2px var(--gx-accent-dim); }
.gx-pop .gx-hexin.is-invalid { border-color: var(--gx-danger); }
/* while its eyedropper runs: opaque, the content dimmed (the lit eyedropper stays bright); a press on it only stops the pick */
.gx-pop.is-dropping > :not(.gx-pop-head), .gx-pop.is-dropping .gx-pop-title, .gx-pop.is-dropping .gx-pop-tools > :not(.gx-pop-drop) { filter: saturate(0.4) brightness(0.7); }
.gx-w.gx-pop.is-dropping, .gx-w.gx-pop.is-dropping * { cursor: default; }
.gx-w.gx-pop.is-dropping .gx-pop-drop, .gx-w.gx-pop.is-dropping .gx-pop-drop * { cursor: pointer; }
.gx-pop .gx-pop-head { display: flex; align-items: center; gap: 6px; min-height: 20px; margin: -2px -2px 8px 0; }
.gx-pop .gx-pop-title { flex: 1 1 auto; min-width: 0; overflow: hidden; color: var(--gx-label); font-size: 11.5px; font-weight: 560; white-space: nowrap; text-overflow: ellipsis; }
.gx-pop .gx-pop-tools { display: flex; flex: none; gap: 2px; }
.gx-pop .gx-icon-btn.is-active { border-color: rgba(147, 212, 238, 0.55); background: rgba(147, 212, 238, 0.16); color: var(--gx-accent); }
.gx-pop .gx-hue.is-big { height: 16px; margin-top: 0; border-radius: 8px; }
.gx-pop .gx-hue.is-big > canvas { border-radius: 8px; }
.gx-pop .gx-hue.is-big .gx-hue-cursor { height: 20px; }
.gx-pop .gx-amt { margin-top: 10px; }
.gx-pop .gx-pop-prev { flex: none; width: 24px; height: 24px; border-radius: 6px; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12), 0 0 0 1px rgba(0, 0, 0, 0.5); }
.gx-pop .gx-pop-hfields { display: flex; flex: 1 1 auto; align-items: center; justify-content: space-around; gap: 6px; min-width: 0; }
.gx-pop .gx-default { display: flex; flex: none; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 6px; outline: none; color: #fff; cursor: pointer; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12), 0 0 0 1px rgba(0, 0, 0, 0.5); }
.gx-pop .gx-default .gx-icon { filter: drop-shadow(0 0 1px rgba(0, 0, 0, 0.9)) drop-shadow(0 0 2px rgba(0, 0, 0, 0.6)); }
.gx-pop .gx-default:focus-visible { box-shadow: 0 0 0 2px var(--gx-raised), 0 0 0 3.5px var(--gx-accent); }
.gx-pop .gx-pop-fields { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px 6px; margin-top: 8px; }
.gx-pop .gx-pop-fields .gx-pf, .gx-pop .gx-pop-hfields .gx-pf { align-items: center; justify-content: space-between; gap: 3px; min-width: 0; }
.gx-pop .gx-num { border-color: var(--gx-border-soft); background: var(--gx-field); }
.gx-pop .gx-pop-label { margin-top: 10px; color: var(--gx-muted); font-size: 11px; }
.gx-pop .gx-swatches { display: grid; grid-template-columns: repeat(8, 18px); gap: 6px; margin-top: 6px; }
.gx-pop .gx-swatch { width: 18px; height: 18px; padding: 0; border: 0; border-radius: 4px; outline: none; cursor: pointer; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12), 0 0 0 1px rgba(0, 0, 0, 0.5); }
.gx-pop .gx-swatch.is-on { box-shadow: 0 0 0 2px var(--gx-raised), 0 0 0 3.5px var(--gx-accent); }
.gx-pop .gx-swatch:focus-visible { outline: 2px solid var(--gx-accent); outline-offset: 2px; }
.gx-pop .gx-swatch:disabled { opacity: 0.3; cursor: default; }

/* color wheel */
.gx-wheel { display: flex; flex-direction: column; align-items: center; gap: 4px; min-width: 0; }
.gx-wheel-head { position: relative; display: flex; align-items: center; justify-content: center; width: 100%; min-height: 20px; padding: 0 22px; }
.gx-wheel-head > .gx-label { text-align: center; }
.gx-wheel.gx-modified .gx-wheel-head > .gx-label { color: var(--gx-text); }
.gx-w .gx-wheel-reset { position: absolute; right: 0; top: 50%; margin-top: -10px; }
.gx-w .gx-wheel-reset:disabled { opacity: 0; }
.gx-w .gx-wheel-actions { position: absolute; left: 0; top: 50%; display: flex; gap: 2px; margin-top: -10px; }
.gx-w .gx-wheel-pad { position: relative; flex: none; width: var(--gx-wheel-size, 120px); height: var(--gx-wheel-size, 120px); border-radius: 50%; outline: none; cursor: crosshair; touch-action: none; transition: box-shadow 0.15s; }
.gx-w .gx-wheel-pad > canvas, .gx-w .gx-wheel-pad > svg { position: absolute; left: 0; top: 0; display: block; width: 100%; height: 100%; }
.gx-w .gx-wheel-pad > svg { overflow: visible; pointer-events: none; }
.gx-w .gx-wheel-pad:focus-visible { box-shadow: 0 0 0 2px var(--gx-bg), 0 0 0 4px var(--gx-accent); }
.gx-wheel.is-dragging .gx-wheel-pad { cursor: grabbing; }
.gx-wheel-readout { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: center; gap: 0 8px; font-size: 11px; }
.gx-wheel-readout .gx-num { height: 18px; font-size: 11px; }
.gx-wheel-foot { width: 100%; }
.gx-wheel-foot:empty { display: none; }

/* curve editor */
.gx-curve { display: flex; flex-direction: column; gap: 6px; min-width: 220px; }
.gx-curve-head { display: flex; align-items: center; gap: 6px; }
.gx-curve-head > .gx-seg { flex: 1 1 auto; }
.gx-w .gx-curve-tab .gx-dot { display: inline-block; width: 6px; height: 6px; margin-right: 5px; border-radius: 50%; vertical-align: 1px; }
.gx-w .gx-curve-tab.is-modified::after { content: ""; display: inline-block; width: 4px; height: 4px; margin-left: 4px; border-radius: 50%; background: var(--gx-accent); vertical-align: 2px; }
.gx-w .gx-curve-box { position: relative; width: 100%; min-width: 220px; aspect-ratio: 1 / 1; overflow: hidden; border: 1px solid var(--gx-border-soft); border-radius: 8px; outline: none; background: #0c0d0f; cursor: crosshair; touch-action: none; transition: border-color 0.12s; }
@supports not (aspect-ratio: 1 / 1) { .gx-w .gx-curve-box { height: 240px; } }
.gx-w .gx-curve-box > canvas { position: absolute; left: 0; top: 0; display: block; width: 100%; height: 100%; }
.gx-w .gx-curve-box:focus-visible { border-color: var(--gx-accent); }
.gx-w .gx-curve-box.is-over-point { cursor: move; }
.gx-w .gx-curve-box.is-removing { cursor: not-allowed; }
.gx-curve-foot { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; min-height: 14px; color: var(--gx-muted); font-size: 10.5px; font-variant-numeric: tabular-nums; }
.gx-curve-readout { color: var(--gx-label); white-space: nowrap; }
.gx-curve-hint { overflow: hidden; color: var(--gx-muted); white-space: nowrap; text-overflow: ellipsis; }

/* point field */
.gx-point { display: flex; align-items: center; gap: 8px; min-height: 24px; }
.gx-point > .gx-label { flex: 1 1 auto; }
.gx-point-fields { display: inline-flex; align-items: baseline; gap: 8px; }

/* LUT field */
.gx-lut { display: flex; flex-direction: column; gap: 5px; padding: 2px 0; }
.gx-lut-row { display: flex; align-items: center; gap: 8px; min-width: 0; border-radius: 6px; }
.gx-lut-info { display: flex; flex: 1 1 auto; flex-direction: column; min-width: 0; line-height: 1.25; }
.gx-lut-name { overflow: hidden; color: var(--gx-text); font-size: 11.5px; white-space: nowrap; text-overflow: ellipsis; }
.gx-lut-meta { color: var(--gx-muted); font-size: 10.5px; font-variant-numeric: tabular-nums; }
.gx-lut.is-empty .gx-lut-name { color: var(--gx-muted); }
.gx-lut.is-dragover .gx-lut-row { outline: 1px dashed var(--gx-accent); outline-offset: 3px; }
.gx-lut-error { color: var(--gx-danger); font-size: 11px; line-height: 1.3; -webkit-user-select: text; user-select: text; }
.gx-lut-error:empty { display: none; }

/* text field */
.gx-text { display: flex; flex-direction: column; gap: 4px; padding: 2px 0; }
.gx-w .gx-textin { width: 100%; height: 24px; padding: 0 8px; border: 1px solid var(--gx-border); border-radius: 7px; outline: none; background: var(--gx-field); box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.4); color: var(--gx-text); font-size: 11.5px; transition: border-color 0.12s, box-shadow 0.12s; }
.gx-w .gx-textin:hover { border-color: var(--gx-border-hi); }
.gx-w .gx-textin:focus { border-color: var(--gx-focus); box-shadow: 0 0 0 2px var(--gx-accent-dim); }
.gx-w .gx-textin::placeholder { color: var(--gx-faint); }

@media (prefers-reduced-motion: reduce) {
  .gx-w, .gx-w *, .gx-pop { transition: none !important; animation: none !important; }
}
`/*gx-css:end*/;

  // ---------------------------------------------------------------------------
  // API
  // ---------------------------------------------------------------------------
  UI.widgets = {
    slider: slider,
    toggle: toggle,
    choice: choice,
    colorSwatch: colorSwatch,
    colorWheel: colorWheel,
    curveEditor: curveEditor,
    pointField: pointField,
    lutField: lutField,
    textField: textField,
    // extras
    numberField: numberField,
    gradients: GRADIENTS,
    hueGradient: hueGradient,
    closePopovers: closePopovers,
    popoverOpen: function () { return !!openPopover; },
    ensureStyles: ensureStyles,
    css: CSS
  };

  // Colour picking: the colour popover, eyedropper buttons, colour chips, recent colours.
  UI.widgets.colorPopover = colorPopover;
  UI.widgets.dropper = dropper;
  UI.widgets.colorChip = colorChip;
  /** The colour a hue chip shows for hue° at amount (0..1, or null): hsv(hue, max(0.15, amount) | 0.8, 0.95). */
  UI.widgets.hueChipColor = hueChipHex;
  /**
   * Recent colours (newest first, at most MAX), kept in UI.host.storage under KEY (or `key`) and
   * read on first use: load(key?) -> Promise<list>, list(key?) -> list, push(hex, key?) -> list.
   */
  UI.widgets.recentColors = {
    KEY: RECENT_KEY,
    MAX: RECENT_MAX,
    load: function (key) { return recentLoad(key || RECENT_KEY); },
    list: function (key) { return recentEntry(key || RECENT_KEY).list.slice(); },
    push: function (hex, key) { return recentPush(key || RECENT_KEY, hex); }
  };

  // No DOM work at load time: ensureStyles() runs on the first factory call (or call it yourself).
})(window.ChimeraFXUI, window.ChimeraFX);
