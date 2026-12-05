/*
 * ChimeraFX Studio — scopes (UI.scopes): waveform, RGB parade, vectorscope, histogram.
 *
 *   var sc = UI.scopes.create({ mode: 'waveform' });   // + optional { tabs, height, zoom, label }
 *   panel.appendChild(sc.el);
 *   sc.update(rgba8, width, height);                    // or sc.update(imageData) / sc.update({ data, width, height })
 *   sc.setMode('vectorscope');
 *   sc.destroy();
 *   UI.scopes.histogram(rgba8, w, h) -> Uint32Array(256) of Rec.709 luma (exact; opts.maxSamples to subsample)
 *
 * Input is display-referred RGBA8 (what the viewer shows). Inputs are subsampled to
 * <= ~250k samples (all columns kept up to 1600 px wide, rows strided) so a 1400 px
 * preview renders in a few milliseconds. Updates are coalesced to one render per
 * animation frame; hidden scopes (zero size) skip work and render when they become
 * visible (ResizeObserver). Canvases are HiDPI aware. Fully transparent pixels are
 * ignored. Only standard DOM APIs; styles live in ui/widgets.css and are also
 * injected as <style id="gx-scopes-css"> when the first scope is created.
 */
(function (UI, LS) {
  'use strict';
  UI = UI || (window.ChimeraFXUI = window.ChimeraFXUI || {});

  var doc = window.document;
  var TAU = Math.PI * 2;
  var MODES = ['waveform', 'parade', 'vectorscope', 'histogram'];
  var LABELS = { waveform: 'Waveform', parade: 'RGB Parade', vectorscope: 'Vectorscope', histogram: 'Histogram' };
  var TAB_LABELS = { waveform: 'Waveform', parade: 'Parade', vectorscope: 'Vector', histogram: 'Histogram' };
  var FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  // Rec.709 luma weights scaled by 2^16 (sum = 65536) for integer math on 8-bit values.
  var KR = 13933, KG = 46871, KB = 4732;
  // Chroma (|Cb, Cr| of display values) that reaches the graticule circle at zoom 1.
  var VS_RANGE = 0.6;
  var SKIN_DEG = 123;

  /** Tunables (exposed as UI.scopes.config so they can be adjusted during QA). */
  var CONFIG = {
    maxSamples: 250000,
    waveGain: 8,        // a column whose samples fill 1/waveGain of the height renders at full intensity
    vectorGain: 24,     // a cell holding vectorGain x the mean density renders at full intensity
    gamma: 0.5,         // intensity = density^gamma (lifts sparse traces)
    background: '#0a0b0d'
  };

  // Color targets (100% primaries/secondaries, drawn at 75%), Rec.709 Cb/Cr.
  var TARGETS = [['R', [1, 0, 0]], ['Yl', [1, 1, 0]], ['G', [0, 1, 0]], ['Cy', [0, 1, 1]], ['B', [0, 0, 1]], ['Mg', [1, 0, 1]]].map(function (t) {
    var c = t[1], y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    return {
      name: t[0], cb: (c[2] - y) / 1.8556, cr: (c[0] - y) / 1.5748,
      color: 'rgba(' + (c[0] ? 255 : 110) + ',' + (c[1] ? 235 : 110) + ',' + (c[2] ? 255 : 110) + ',0.78)'
    };
  });

  function clamp(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }
  function now() { return (window.performance && window.performance.now) ? window.performance.now() : Date.now(); }
  function pixelRatio() { var r = window.devicePixelRatio || 1; return r < 1 ? 1 : (r > 3 ? 3 : r); }
  function detach(node) { if (node && node.parentNode) node.parentNode.removeChild(node); }
  function font(px, weight) { return (weight || 500) + ' ' + Math.round(px * 10) / 10 + 'px ' + FONT; }
  /** Pixel-aligned coordinate for a line of width lw (device px). */
  function crisp(v, lw) { return (lw % 2) ? Math.floor(v) + 0.5 : Math.round(v); }

  /** Accepts (rgba8, w, h), (ImageData) or ({ data, width, height }). Returns null when unusable. */
  function asInput(data, w, h) {
    if (data && !(ArrayBuffer.isView(data) || Array.isArray(data)) && data.data && w === undefined) {
      w = data.width;
      h = data.height;
      data = data.data;
    }
    if (!data || !(w > 0) || !(h > 0)) return null;
    w = w | 0;
    var rows = Math.min(h | 0, Math.floor(data.length / (w * 4)));
    if (rows <= 0) return null;
    return { data: data, w: w, h: rows };
  }

  /** Sampling plan: keep up to 1600 columns, stride rows to stay under maxSamples. */
  function plan(w, h, maxSamples) {
    var xStep = Math.max(1, Math.ceil(w / 1600));
    var cols = Math.ceil(w / xStep);
    var yStep = Math.max(1, Math.ceil(cols * h / Math.max(1000, maxSamples || CONFIG.maxSamples)));
    return { xStep: xStep, yStep: yStep, cols: cols };
  }

  /** Rec.709 luma histogram of RGBA8 data -> Uint32Array(256). Exact unless opts.maxSamples is given. */
  function histogram(data, w, h, opts) {
    var src = asInput(data, w, h), out = new Uint32Array(256);
    if (!src) return out;
    var d = src.data, W = src.w, xs = 1, ys = 1;
    if (opts && opts.maxSamples > 0) { var p = plan(W, src.h, opts.maxSamples); xs = p.xStep; ys = p.yStep; }
    var inc = xs * 4;
    for (var y = 0; y < src.h; y += ys) {
      for (var i = y * W * 4, end = i + W * 4; i < end; i += inc) {
        if (d[i + 3] === 0) continue;
        out[(d[i] * KR + d[i + 1] * KG + d[i + 2] * KB + 32768) >> 16]++;
      }
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Styles (same rules as the "scopes" section of ui/widgets.css)
  // ---------------------------------------------------------------------------
  var CSS = /*gx-css:begin*/`
:root { --gx-scopes-css: 1; }
.gx-scope-wrap { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.gx-scope { position: relative; height: 170px; min-height: 60px; overflow: hidden; border: 1px solid var(--gx-border-soft, #292d32); border-radius: 8px; background: #0a0b0d; }
.gx-scope > canvas { position: absolute; left: 0; top: 0; display: block; width: 100%; height: 100%; }
.gx-scope-zoom { position: absolute; right: 5px; bottom: 5px; display: none; min-width: 26px; height: 17px; padding: 0 5px; border: 1px solid var(--gx-border, #30353a); border-radius: 5px; outline: none; background: rgba(21, 24, 26, 0.85); color: var(--gx-muted, #8f969d); font: inherit; font-size: 10px; font-weight: 600; line-height: 15px; font-variant-numeric: tabular-nums; cursor: pointer; transition: color 0.12s, border-color 0.12s; }
.gx-scope[data-mode="vectorscope"] > .gx-scope-zoom { display: block; }
.gx-scope-zoom:hover { border-color: var(--gx-border-hi, #383e45); color: var(--gx-text, #dadde0); }
.gx-scope-zoom:focus-visible { border-color: var(--gx-accent, #93d4ee); }
.gx-scope-tabs { display: flex; gap: 2px; padding: 2px; border: 1px solid var(--gx-border-soft, #292d32); border-radius: 8px; background: var(--gx-field, #15181a); }
.gx-scope-tab { flex: 1 1 0; min-width: 0; height: 20px; margin: 0; padding: 0 4px; overflow: hidden; border: 0; border-radius: 6px; outline: none; background: transparent; color: var(--gx-muted, #8f969d); font: inherit; font-size: 11px; white-space: nowrap; text-overflow: ellipsis; cursor: pointer; transition: background-color 0.12s, color 0.12s, box-shadow 0.12s; }
.gx-scope-tab:hover { color: var(--gx-text, #dadde0); }
.gx-scope-tab.is-on { background: var(--gx-raised, #262a2f); color: var(--gx-text, #dadde0); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 1px 2px rgba(0, 0, 0, 0.5); }
.gx-scope-tab:focus-visible { box-shadow: inset 0 0 0 2px rgba(147, 212, 238, 0.7); }
`/*gx-css:end*/;

  var stylesDone = false;
  function ensureStyles() {
    if (stylesDone || !doc) return;
    stylesDone = true;
    if (doc.getElementById('gx-scopes-css')) return;
    try {
      var marker = window.getComputedStyle(doc.documentElement).getPropertyValue('--gx-scopes-css');
      if (marker && String(marker).trim()) return;
    } catch (e) { /* ignore */ }
    var st = doc.createElement('style');
    st.id = 'gx-scopes-css';
    st.textContent = CSS;
    var head = doc.head || doc.getElementsByTagName('head')[0] || doc.documentElement;
    head.insertBefore(st, head.firstChild);
  }

  // ---------------------------------------------------------------------------
  // create({ mode, tabs, height, zoom, label, onModeChange })
  // ---------------------------------------------------------------------------
  function create(opts) {
    opts = opts || {};
    ensureStyles();
    var mode = MODES.indexOf(opts.mode) >= 0 ? opts.mode : 'waveform';
    var zoom = opts.zoom === 2 ? 2 : 1;
    var showLabel = opts.label !== false;
    var src = null, rafId = 0, destroyed = false, lastMs = 0;
    var bufs = {};

    var canvas = doc.createElement('canvas');
    canvas.setAttribute('role', 'img');
    var zoomBtn = doc.createElement('button');
    zoomBtn.type = 'button';
    zoomBtn.className = 'gx-scope-zoom';
    zoomBtn.title = 'Vectorscope zoom';
    var box = doc.createElement('div');
    box.className = 'gx-scope';
    box.appendChild(canvas);
    box.appendChild(zoomBtn);
    if (opts.height) box.style.height = typeof opts.height === 'number' ? opts.height + 'px' : String(opts.height);

    var root = box, tabBtns = {};
    if (opts.tabs) {
      root = doc.createElement('div');
      root.className = 'gx-scope-wrap';
      var bar = doc.createElement('div');
      bar.className = 'gx-scope-tabs';
      bar.setAttribute('role', 'tablist');
      bar.setAttribute('aria-label', 'Scope');
      MODES.forEach(function (m) {
        var b = doc.createElement('button');
        b.type = 'button';
        b.className = 'gx-scope-tab';
        b.setAttribute('role', 'tab');
        b.textContent = TAB_LABELS[m];
        b.title = LABELS[m];
        b.addEventListener('click', function () { setMode(m, true); });
        tabBtns[m] = b;
        bar.appendChild(b);
      });
      bar.addEventListener('keydown', function (e) {
        var i = MODES.indexOf(mode);
        if (e.key === 'ArrowRight') i = (i + 1) % MODES.length;
        else if (e.key === 'ArrowLeft') i = (i - 1 + MODES.length) % MODES.length;
        else return;
        e.preventDefault();
        e.stopPropagation();
        setMode(MODES[i], true);
        tabBtns[MODES[i]].focus();
      });
      root.appendChild(bar);
      root.appendChild(box);
    }

    function paintChrome() {
      box.setAttribute('data-mode', mode);
      canvas.setAttribute('aria-label', LABELS[mode]);
      zoomBtn.textContent = zoom + '×';
      zoomBtn.setAttribute('aria-label', 'Vectorscope zoom ' + zoom + 'x');
      MODES.forEach(function (m) {
        var b = tabBtns[m];
        if (!b) return;
        b.classList.toggle('is-on', m === mode);
        b.setAttribute('aria-selected', m === mode ? 'true' : 'false');
        b.tabIndex = m === mode ? 0 : -1;
      });
    }
    zoomBtn.addEventListener('click', function () { setZoom(zoom === 2 ? 1 : 2); });

    function setMode(m, fromUser) {
      if (MODES.indexOf(m) < 0 || m === mode) return;
      mode = m;
      paintChrome();
      schedule();
      if (fromUser && typeof opts.onModeChange === 'function') opts.onModeChange(m);
    }
    function setZoom(z) {
      z = z === 2 ? 2 : 1;
      if (z === zoom) return;
      zoom = z;
      paintChrome();
      schedule();
    }

    // --- scheduling -------------------------------------------------------------
    function schedule() {
      if (destroyed || rafId) return;
      rafId = window.requestAnimationFrame ? window.requestAnimationFrame(frame) : setTimeout(frame, 16);
    }
    function cancel() {
      if (!rafId) return;
      if (window.cancelAnimationFrame) window.cancelAnimationFrame(rafId); else clearTimeout(rafId);
      rafId = 0;
    }
    function frame() { rafId = 0; render(); }

    var ro = null, onResize = null, hiddenTimer = 0;
    if (typeof window.ResizeObserver === 'function') {
      ro = new window.ResizeObserver(function () { schedule(); });
      ro.observe(box);
    } else {
      onResize = function () { schedule(); };
      window.addEventListener('resize', onResize);
      schedule();
    }
    /** Without ResizeObserver a hidden scope re-checks its size a few times per second. */
    function retryWhenHidden() {
      if (ro || hiddenTimer || destroyed) return;
      hiddenTimer = setTimeout(function () { hiddenTimer = 0; schedule(); }, 300);
    }

    // --- buffers ----------------------------------------------------------------
    function u32(name, n) {
      var a = bufs[name];
      if (!a || a.length !== n) a = bufs[name] = new Uint32Array(n);
      else a.fill(0);
      return a;
    }
    function offscreen(w, h) {
      var o = bufs.off;
      if (!o) {
        var c = doc.createElement('canvas');
        o = bufs.off = { canvas: c, ctx: c.getContext('2d'), img: null };
      }
      if (o.canvas.width !== w || o.canvas.height !== h) { o.canvas.width = w; o.canvas.height = h; o.img = null; }
      if (!o.img && o.ctx) o.img = o.ctx.createImageData(w, h);
      return o;
    }
    /** x -> grid column for the waveform (cached per image width / grid width). */
    function colMap(w, gw) {
      var m = bufs.colMap;
      if (!m || m.w !== w || m.gw !== gw) {
        var a = new Int32Array(w);
        for (var x = 0; x < w; x++) a[x] = Math.min(gw - 1, Math.floor(x * gw / w));
        m = bufs.colMap = { w: w, gw: gw, a: a };
      }
      return m.a;
    }
    /** 8-bit value -> row offset (row * gw) in the waveform grid. */
    function rowMap(gw, gh) {
      var m = bufs.rowMap;
      if (!m || m.gw !== gw || m.gh !== gh) {
        var a = new Int32Array(256);
        for (var v = 0; v < 256; v++) a[v] = Math.round((255 - v) / 255 * (gh - 1)) * gw;
        m = bufs.rowMap = { gw: gw, gh: gh, a: a };
      }
      return m.a;
    }

    // --- render -----------------------------------------------------------------
    function render() {
      cancel();
      if (destroyed) return lastMs;
      var cw = box.clientWidth, ch = box.clientHeight;
      if (!(cw > 0 && ch > 0)) { retryWhenHidden(); return lastMs; } // hidden: re-rendered when shown
      var r = pixelRatio();
      var W = Math.max(1, Math.round(cw * r)), H = Math.max(1, Math.round(ch * r));
      if (canvas.width !== W) canvas.width = W;
      if (canvas.height !== H) canvas.height = H;
      var ctx = canvas.getContext('2d');
      if (!ctx) return lastMs;
      var t0 = now();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.fillStyle = CONFIG.background;
      ctx.fillRect(0, 0, W, H);
      var g = { ctx: ctx, W: W, H: H, r: r, lw: Math.max(1, Math.round(r)) };
      if (mode === 'waveform') drawWave(g, false);
      else if (mode === 'parade') drawWave(g, true);
      else if (mode === 'vectorscope') drawVector(g);
      else drawHistogram(g);
      if (showLabel) drawLabel(g);
      lastMs = now() - t0;
      return lastMs;
    }

    function drawLabel(g) {
      var ctx = g.ctx, r = g.r;
      ctx.save();
      ctx.font = font(8.5 * r, 600);
      ctx.fillStyle = 'rgba(150,156,166,0.55)';
      ctx.textBaseline = 'top';
      // Histogram: centered, clear of the clipping markers in both top corners.
      ctx.textAlign = mode === 'histogram' ? 'center' : 'right';
      ctx.fillText(LABELS[mode].toUpperCase(), mode === 'histogram' ? g.W / 2 : g.W - 6 * r, 4 * r);
      ctx.restore();
    }

    // --- waveform / parade -------------------------------------------------------
    var WAVE_COLORS = { luma: [196, 236, 228], r: [255, 88, 80], g: [72, 226, 116], b: [86, 146, 255] };

    function drawWave(g, parade) {
      var ctx = g.ctx, r = g.r;
      var left = Math.round(20 * r), right = g.W - Math.round(6 * r), top = Math.round(8 * r), bottom = g.H - Math.round(7 * r);
      var pw = Math.max(4, right - left), ph = Math.max(4, bottom - top);
      var n = parade ? 3 : 1, gap = parade ? Math.round(6 * r) : 0;
      var subW = Math.max(2, Math.floor((pw - gap * (n - 1)) / n));
      var subs = [];
      for (var k = 0; k < n; k++) subs.push(left + k * (subW + gap));
      waveGraticule(g, subs, subW, top, ph, parade);
      if (!src) return;
      var P = plan(src.w, src.h);
      var gw = Math.max(1, Math.min(subW, P.cols, 1024)), gh = Math.max(2, Math.min(ph, 512));
      var acc = accumulateWave(P, gw, gh, parade);
      var off = offscreen(gw * n, gh);
      if (!off.img) return;
      var colors = parade ? [WAVE_COLORS.r, WAVE_COLORS.g, WAVE_COLORS.b] : [WAVE_COLORS.luma];
      for (k = 0; k < n; k++) paintWave(off.img, gw * n, k * gw, gw, gh, acc.counts[k], acc.colCount, colors[k]);
      off.ctx.putImageData(off.img, 0, 0);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.imageSmoothingEnabled = true;
      for (k = 0; k < n; k++) ctx.drawImage(off.canvas, k * gw, 0, gw, gh, subs[k], top, subW, ph);
      ctx.restore();
    }

    function accumulateWave(P, gw, gh, parade) {
      var d = src.data, w = src.w, h = src.h, xs = P.xStep, ys = P.yStep, inc = xs * 4;
      var cells = gw * gh, colOf = colMap(w, gw), rowOf = rowMap(gw, gh), colCount = u32('wcol', gw);
      var x, y, i, col;
      if (!parade) {
        var c0 = u32('w0', cells);
        for (y = 0; y < h; y += ys) {
          for (x = 0, i = y * w * 4; x < w; x += xs, i += inc) {
            if (d[i + 3] === 0) continue;
            col = colOf[x];
            c0[rowOf[(d[i] * KR + d[i + 1] * KG + d[i + 2] * KB + 32768) >> 16] + col]++;
            colCount[col]++;
          }
        }
        return { counts: [c0], colCount: colCount };
      }
      var cr = u32('w0', cells), cg = u32('w1', cells), cb = u32('w2', cells);
      for (y = 0; y < h; y += ys) {
        for (x = 0, i = y * w * 4; x < w; x += xs, i += inc) {
          if (d[i + 3] === 0) continue;
          col = colOf[x];
          cr[rowOf[d[i]] + col]++;
          cg[rowOf[d[i + 1]] + col]++;
          cb[rowOf[d[i + 2]] + col]++;
          colCount[col]++;
        }
      }
      return { counts: [cr, cg, cb], colCount: colCount };
    }

    /** Writes one channel's trace into the ImageData at column offset x0 (stride = image width). */
    function paintWave(img, stride, x0, gw, gh, counts, colCount, color) {
      var d = img.data, gamma = CONFIG.gamma, sq = gamma === 0.5;
      var inv = bufs.waveInv;
      if (!inv || inv.length < gw) inv = bufs.waveInv = new Float32Array(Math.max(gw, 64));
      // density 1 == the column's samples spread over gh / waveGain rows
      for (var x = 0; x < gw; x++) inv[x] = colCount[x] > 0 ? gh / (colCount[x] * CONFIG.waveGain) : 0;
      var cr = color[0], cg = color[1], cb = color[2];
      for (var y = 0; y < gh; y++) {
        var row = y * gw, o = (y * stride + x0) * 4;
        for (x = 0; x < gw; x++, o += 4) {
          var c = counts[row + x];
          if (c === 0) { d[o + 3] = 0; continue; }
          var t = c * inv[x];
          t = t >= 1 ? 1 : (sq ? Math.sqrt(t) : Math.pow(t, gamma));
          var wht = t * t * t * 0.5; // dense areas bloom toward white
          d[o] = cr + (255 - cr) * wht;
          d[o + 1] = cg + (255 - cg) * wht;
          d[o + 2] = cb + (255 - cb) * wht;
          d[o + 3] = t * 255;
        }
      }
    }

    function waveGraticule(g, subs, subW, top, ph, parade) {
      var ctx = g.ctx, r = g.r, lw = g.lw, levels = [0, 0.25, 0.5, 0.75, 1], k, j;
      ctx.save();
      ctx.lineWidth = lw;
      for (k = 0; k < subs.length; k++) {
        ctx.fillStyle = 'rgba(255,255,255,0.018)';
        ctx.fillRect(subs[k], top, subW, ph);
        for (j = 0; j < levels.length; j++) {
          var y = crisp(top + (1 - levels[j]) * (ph - 1), lw);
          ctx.strokeStyle = (levels[j] === 0 || levels[j] === 1) ? 'rgba(255,255,255,0.15)' : 'rgba(255,255,255,0.065)';
          ctx.beginPath();
          ctx.moveTo(subs[k], y);
          ctx.lineTo(subs[k] + subW, y);
          ctx.stroke();
        }
      }
      ctx.font = font(8.5 * r);
      ctx.fillStyle = 'rgba(176,182,192,0.55)';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (j = 0; j < levels.length; j++) {
        ctx.fillText(String(levels[j] * 100), subs[0] - 4 * r, clamp(top + (1 - levels[j]) * (ph - 1), top + 4 * r, top + ph - 4 * r));
      }
      if (parade) {
        var names = ['R', 'G', 'B'], cols = ['rgba(255,110,100,0.8)', 'rgba(100,230,135,0.8)', 'rgba(110,160,255,0.85)'];
        ctx.font = font(8.5 * r, 700);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        for (k = 0; k < subs.length; k++) {
          ctx.fillStyle = cols[k];
          ctx.fillText(names[k], subs[k] + 3 * r, top + ph - 2 * r);
        }
      }
      ctx.restore();
    }

    // --- vectorscope ---------------------------------------------------------------
    /** Lookup tables (B-Y, R-Y in 8-bit units, offset by 255) -> grid x / y, -1 outside. */
    function vecMaps(gs) {
      var m = bufs.vecMaps;
      if (!m || m.gs !== gs || m.zoom !== zoom) {
        var cbX = new Int16Array(511), crY = new Int16Array(511), k = zoom * gs / (2 * VS_RANGE);
        for (var i = 0; i < 511; i++) {
          var v = (i - 255) / 255;
          var gx = Math.floor(gs / 2 + v / 1.8556 * k), gy = Math.floor(gs / 2 - v / 1.5748 * k);
          cbX[i] = gx >= 0 && gx < gs ? gx : -1;
          crY[i] = gy >= 0 && gy < gs ? gy : -1;
        }
        m = bufs.vecMaps = { gs: gs, zoom: zoom, cbX: cbX, crY: crY };
      }
      return m;
    }
    /** Per-cell trace color: the hue/chroma of that position at a fixed luma (classic colored scope). */
    function vecColors(gs) {
      var m = bufs.vecColors;
      if (!m || m.gs !== gs || m.zoom !== zoom) {
        var a = new Uint8ClampedArray(gs * gs * 3), s = 2 * VS_RANGE / (zoom * gs), boost = 1.7, Yv = 0.62, p = 0;
        for (var gy = 0; gy < gs; gy++) {
          var cr = (gs / 2 - (gy + 0.5)) * s * boost;
          for (var gx = 0; gx < gs; gx++, p += 3) {
            var cb = ((gx + 0.5) - gs / 2) * s * boost;
            a[p] = (Yv + 1.5748 * cr) * 255;
            a[p + 1] = (Yv - 0.1873 * cb - 0.4681 * cr) * 255;
            a[p + 2] = (Yv + 1.8556 * cb) * 255;
          }
        }
        m = bufs.vecColors = { gs: gs, zoom: zoom, a: a };
      }
      return m.a;
    }

    function drawVector(g) {
      var ctx = g.ctx, r = g.r;
      var pad = Math.round(10 * r);
      var S = Math.max(8, Math.min(g.W, g.H) - 2 * pad), R = S / 2;
      var cx = Math.round(g.W / 2), cy = Math.round(g.H / 2);
      vectorBase(g, cx, cy, R);
      if (src) {
        var P = plan(src.w, src.h);
        var gs = Math.max(16, Math.min(Math.round(S), 512));
        var maps = vecMaps(gs), cbX = maps.cbX, crY = maps.crY;
        var counts = u32('vc', gs * gs), total = 0;
        var d = src.data, w = src.w, h = src.h, xs = P.xStep, ys = P.yStep, inc = xs * 4, x, y, i;
        for (y = 0; y < h; y += ys) {
          for (x = 0, i = y * w * 4; x < w; x += xs, i += inc) {
            if (d[i + 3] === 0) continue;
            var R8 = d[i], B8 = d[i + 2], Y8 = (R8 * KR + d[i + 1] * KG + B8 * KB + 32768) >> 16;
            var gx = cbX[B8 - Y8 + 255], gy = crY[R8 - Y8 + 255];
            if (gx < 0 || gy < 0) continue;
            counts[gy * gs + gx]++;
            total++;
          }
        }
        var off = offscreen(gs, gs);
        if (off.img && total > 0) {
          var px = off.img.data, col = vecColors(gs), gamma = CONFIG.gamma, sq = gamma === 0.5;
          var inv = 1 / Math.max(1, CONFIG.vectorGain * total / (gs * gs));
          for (var c = 0, o = 0, q = 0, n = gs * gs; c < n; c++, o += 4, q += 3) {
            var cnt = counts[c];
            if (cnt === 0) { px[o + 3] = 0; continue; }
            var t = cnt * inv;
            t = t >= 1 ? 1 : (sq ? Math.sqrt(t) : Math.pow(t, gamma));
            var wht = t * t * 0.55;
            px[o] = col[q] + (255 - col[q]) * wht;
            px[o + 1] = col[q + 1] + (255 - col[q + 1]) * wht;
            px[o + 2] = col[q + 2] + (255 - col[q + 2]) * wht;
            px[o + 3] = t * 255;
          }
          off.ctx.putImageData(off.img, 0, 0);
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(off.canvas, 0, 0, gs, gs, cx - R, cy - R, S, S);
          ctx.restore();
        }
      }
      vectorOverlay(g, cx, cy, R);
    }

    function vectorBase(g, cx, cy, R) {
      var ctx = g.ctx, r = g.r, lw = g.lw, a;
      ctx.save();
      ctx.fillStyle = 'rgba(255,255,255,0.022)';
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.fill();
      ctx.lineWidth = lw;
      ctx.strokeStyle = 'rgba(255,255,255,0.07)';
      ctx.beginPath();
      ctx.moveTo(crisp(cx - R, lw), crisp(cy, lw)); ctx.lineTo(crisp(cx + R, lw), crisp(cy, lw));
      ctx.moveTo(crisp(cx, lw), crisp(cy - R, lw)); ctx.lineTo(crisp(cx, lw), crisp(cy + R, lw));
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.055)';
      ctx.beginPath(); ctx.arc(cx, cy, R * 0.5, 0, TAU); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.17)';
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.stroke();
      // 10° ticks (every 30° longer) just inside the circle
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.beginPath();
      for (var deg = 0; deg < 360; deg += 10) {
        a = deg * Math.PI / 180;
        var len = (deg % 30 === 0 ? 5 : 2.5) * r, ca = Math.cos(a), sa = Math.sin(a);
        ctx.moveTo(cx + ca * R, cy - sa * R);
        ctx.lineTo(cx + ca * (R - len), cy - sa * (R - len));
      }
      ctx.stroke();
      ctx.restore();
    }

    function vectorOverlay(g, cx, cy, R) {
      var ctx = g.ctx, r = g.r, lw = g.lw;
      ctx.save();
      // skin-tone line (~123°, between red and yellow)
      var a = SKIN_DEG * Math.PI / 180;
      ctx.lineWidth = lw;
      ctx.strokeStyle = 'rgba(255,190,145,0.55)';
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * R, cy - Math.sin(a) * R);
      ctx.stroke();
      // 75% targets
      var k = zoom * R / VS_RANGE, half = 3.5 * r;
      ctx.font = font(8 * r, 600);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      TARGETS.forEach(function (t) {
        var px = cx + t.cb * 0.75 * k, py = cy - t.cr * 0.75 * k;
        var dx = px - cx, dy = py - cy, dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > R - half) return;
        ctx.strokeStyle = t.color;
        ctx.strokeRect(Math.round(px - half) + 0.5, Math.round(py - half) + 0.5, Math.round(2 * half), Math.round(2 * half));
        var lx = px + dx / (dist || 1) * 11 * r, ly = py + dy / (dist || 1) * 11 * r;
        if (Math.sqrt((lx - cx) * (lx - cx) + (ly - cy) * (ly - cy)) < R - 4 * r) {
          ctx.fillStyle = t.color;
          ctx.fillText(t.name, lx, ly);
        }
      });
      // center cross
      ctx.strokeStyle = 'rgba(255,255,255,0.3)';
      ctx.beginPath();
      ctx.moveTo(cx - 4 * r, crisp(cy, lw)); ctx.lineTo(cx + 4 * r, crisp(cy, lw));
      ctx.moveTo(crisp(cx, lw), cy - 4 * r); ctx.lineTo(crisp(cx, lw), cy + 4 * r);
      ctx.stroke();
      ctx.restore();
    }

    // --- histogram -------------------------------------------------------------------
    function drawHistogram(g) {
      var ctx = g.ctx, r = g.r, lw = g.lw;
      var left = Math.round(6 * r), right = g.W - Math.round(6 * r), top = Math.round(16 * r), bottom = g.H - Math.round(6 * r);
      var pw = Math.max(4, right - left), ph = Math.max(4, bottom - top), i, q;
      ctx.save();
      ctx.lineWidth = lw;
      ctx.fillStyle = 'rgba(255,255,255,0.018)';
      ctx.fillRect(left, top, pw, ph);
      ctx.strokeStyle = 'rgba(255,255,255,0.065)';
      ctx.beginPath();
      for (q = 1; q < 4; q++) {
        var gx = crisp(left + pw * q / 4, lw);
        ctx.moveTo(gx, top); ctx.lineTo(gx, bottom);
      }
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.15)';
      ctx.beginPath(); ctx.moveTo(left, crisp(bottom, lw)); ctx.lineTo(right, crisp(bottom, lw)); ctx.stroke();
      ctx.restore();
      if (!src) return;

      var P = plan(src.w, src.h), d = src.data, w = src.w, h = src.h, xs = P.xStep, ys = P.yStep, inc = xs * 4;
      var hr = u32('hr', 256), hg = u32('hg', 256), hb = u32('hb', 256), hl = u32('hl', 256), total = 0, x, y;
      for (y = 0; y < h; y += ys) {
        for (x = 0, i = y * w * 4; x < w; x += xs, i += inc) {
          if (d[i + 3] === 0) continue;
          var R8 = d[i], G8 = d[i + 1], B8 = d[i + 2];
          hr[R8]++; hg[G8]++; hb[B8]++;
          hl[(R8 * KR + G8 * KG + B8 * KB + 32768) >> 16]++;
          total++;
        }
      }
      if (!total) return;
      // Robust scale: 3-tap smoothed max over bins 1..254 (clipped spikes at 0/255 don't flatten the rest).
      var m = 0, lists = [hr, hg, hb, hl];
      for (q = 0; q < 4; q++) {
        var hh = lists[q];
        for (i = 1; i < 255; i++) { var s = (hh[i - 1] + 2 * hh[i] + hh[i + 1]) / 4; if (s > m) m = s; }
      }
      if (!(m > 0)) m = total;
      function path(hh, close) {
        ctx.beginPath();
        if (close) ctx.moveTo(left, bottom);
        for (var b = 0; b < 256; b++) {
          var px = left + (b + 0.5) / 256 * pw, py = bottom - Math.min(1, hh[b] / m) * ph;
          if (!close && b === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        if (close) { ctx.lineTo(right, bottom); ctx.closePath(); }
      }
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      path(hr, true); ctx.fillStyle = 'rgba(255,70,60,0.52)'; ctx.fill();
      path(hg, true); ctx.fillStyle = 'rgba(60,215,95,0.46)'; ctx.fill();
      path(hb, true); ctx.fillStyle = 'rgba(70,125,255,0.6)'; ctx.fill();
      ctx.restore();
      ctx.save();
      path(hl, false);
      ctx.lineWidth = Math.max(1, r);
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(236,236,236,0.8)';
      ctx.stroke();
      // Clipping indicators (> 0.2% of samples at 0 or 255), colored by the clipped channels.
      var lim = total * 0.002, sz = 6 * r;
      function marker(isHigh) {
        var b = isHigh ? 255 : 0, cr = hr[b] > lim, cg = hg[b] > lim, cb = hb[b] > lim;
        if (!(cr || cg || cb || hl[b] > lim)) return;
        ctx.fillStyle = 'rgb(' + (cr ? 255 : 90) + ',' + (cg ? 235 : 90) + ',' + (cb ? 255 : 90) + ')';
        if (!(cr || cg || cb)) ctx.fillStyle = '#ececec';
        var x0 = isHigh ? right : left, dir = isHigh ? -1 : 1;
        ctx.beginPath();
        ctx.moveTo(x0, top - 2 * r - sz);
        ctx.lineTo(x0 + dir * sz, top - 2 * r - sz);
        ctx.lineTo(x0, top - 2 * r);
        ctx.closePath();
        ctx.fill();
      }
      marker(false);
      marker(true);
      ctx.restore();
    }

    // --- API -------------------------------------------------------------------------
    function destroy() {
      if (destroyed) return;
      destroyed = true;
      cancel();
      clearTimeout(hiddenTimer);
      if (ro) ro.disconnect();
      if (onResize) window.removeEventListener('resize', onResize);
      detach(root);
      src = null;
      bufs = {};
    }

    paintChrome();
    return {
      el: root,
      canvas: canvas,
      setMode: function (m) { setMode(m, false); },
      getMode: function () { return mode; },
      /** update(rgba8, width, height) | update(imageData) | update({ data, width, height }) — coalesced per frame. */
      update: function (data, width, height) { src = asInput(data, width, height); schedule(); },
      clear: function () { src = null; schedule(); },
      /** Renders synchronously (benchmarks/tests); returns the render time in ms. */
      render: render,
      setZoom: setZoom,
      getZoom: function () { return zoom; },
      lastRenderMs: function () { return lastMs; },
      destroy: destroy
    };
  }

  UI.scopes = {
    create: create,
    histogram: histogram,
    MODES: MODES.slice(),
    LABELS: LABELS,
    config: CONFIG,
    ensureStyles: ensureStyles,
    css: CSS
  };

  // No DOM work at load time: ensureStyles() runs when the first scope is created.
})(window.ChimeraFXUI, window.ChimeraFX);
