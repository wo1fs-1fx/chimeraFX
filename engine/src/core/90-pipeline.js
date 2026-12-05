/*
 * ChimeraFX engine — compiling and running looks.
 *
 *   ctx      = LS.makeContext(width, height, { quality, lutSize, sourceWidth, sourceHeight, hdr })
 *   program  = LS.compileLook(look, ctx)       // a whole look: passes, compositing, Top
 *   image    = LS.runLook(program, src, opts)  // LS.runLookAsync: yields, progress, cancel
 *   image    = LS.render(src, look, opts)      // compileLook + runLook (LS.renderAsync)
 *   session  = new LS.Session(previewImage)   // cached, incremental re-rendering for UIs
 *
 *   LS.compile(chain, ctx) and LS.runProgram(program, src, opts) compile / run ONE chain (a
 *   pass, or a version 1 look; given a version 2 look, LS.compile takes passes[0]).
 *
 * How a look renders (docs/ENGINE.md, "Passes and Top"):
 *  1. Passes: every effective pass runs its chain on the original image (source 'original',
 *     and always the bottom effective pass) or on the composite of the passes below it
 *     ('previous'), and is composited over them with its opacity and blend mode in display
 *     space (LS.blend). SDR clamps to [0, 1]; opts.hdr (Photoshop 32-bit) keeps values above 1.
 *  2. Top: when the Top group has active tools, the composite is first blended toward the
 *     original by the look's strength and clipped (the 'flatten' step; linear light and no
 *     clipping with hdr), then the Top tools run on it at 100%, and the encoder uses strength
 *     1 (LS.look.encodeStrength). Without active Top tools strength stays an encode-time blend
 *     (LS.image.toInterleaved / toRGBA8 with original + strength), exactly as in version 1.
 *  A look with at most one effective pass at 100% Normal compiles to a plain chain whose
 *  steps, cache keys and pixels are identical to version 1 ('chain' programs).
 *
 * Images returned from a Session are cached and MUST be treated as read-only.
 */
(function (LS) {
  'use strict';
  var U = LS.util;

  /**
   * Rendering context shared by all tools.
   *  unit      = half-diagonal in pixels; express sizes as fractions of it
   *  scale     = width / sourceWidth (< 1 when rendering a preview proxy)
   *  hdr       = composite passes with headroom above 1 (Photoshop 32-bit documents)
   */
  LS.makeContext = function (width, height, opts) {
    opts = opts || {};
    var quality = opts.quality || 'final';
    var halfDiag = 0.5 * Math.sqrt(width * width + height * height);
    var sw = opts.sourceWidth || width, sh = opts.sourceHeight || height;
    return {
      width: width,
      height: height,
      aspect: width / height,
      halfDiag: halfDiag,
      unit: halfDiag,
      quality: quality,
      lutSize: opts.lutSize || (quality === 'preview' ? 41 : 65),
      sourceWidth: sw,
      sourceHeight: sh,
      scale: width / sw,
      seed: 0,
      cacheKeyBase: opts.cacheKeyBase || '',
      hdr: !!opts.hdr
    };
  };

  function key64(str) {
    return LS.util.hashString(str).toString(36) + LS.util.hashString(str + '\u0001').toString(36);
  }
  // Cache key of the source image a program starts from.
  function baseKey(ctx) {
    return 'src:' + (ctx.cacheKeyBase || '') + ':' + ctx.width + 'x' + ctx.height + ':' + ctx.lutSize + (ctx.hdr ? ':hdr' : '');
  }

  // Tools (in run order) -> steps; consecutive color tools share one LUT step.
  function compileSteps(tools, ctx) {
    var steps = [], group = null;
    for (var i = 0; i < tools.length; i++) {
      var t = tools[i];
      if (!t || t.enabled === false) continue;
      var def = LS.getTool(t.type);
      if (!def) continue;
      var params = LS.params.normalize(def, t.params);
      if (def.isIdentity && def.isIdentity(params)) continue;
      var tctx = Object.create(ctx);
      tctx.seed = LS.noise.seedFrom(t.id || t.type);
      tctx.toolId = t.id;
      tctx.stage = t.stage;
      var tkey = t.type + ':' + key64(U.stableStringify(params)) + ':' + tctx.seed;
      if (def.kind === 'color') {
        if (!group) { group = { kind: 'color', fns: [], keys: [], tools: [] }; steps.push(group); }
        group.fns.push(def.color(params, tctx));
        group.keys.push(tkey);
        group.tools.push(t);
      } else {
        group = null;
        steps.push({ kind: 'spatial', def: def, params: params, ctx: tctx, tool: t, key: tkey });
      }
    }
    return steps;
  }
  function ownKey(st) {
    if (st.kind === 'color') return 'C[' + st.keys.join('|') + ']';
    if (st.kind === 'flatten') return 'F[' + st.strength + (st.linear ? ':lin' : '') + ']';
    return 'S[' + st.key + ']';
  }
  // A one-chain program; cumulative cache keys start from `base`.
  function chainProgram(steps, ctx, base) {
    var cum = base, flattened = false;
    for (var s = 0; s < steps.length; s++) {
      var st = steps[s];
      st.ownKey = ownKey(st);
      cum = key64(cum + '>' + st.ownKey);
      st.cumKey = cum;
      if (st.kind === 'flatten') flattened = true;
    }
    return { kind: 'chain', steps: steps, ctx: ctx, flattened: flattened, outKey: cum };
  }
  function passLabel(look, p) {
    return (p && p.name) || 'Pass ' + (LS.look.passIndex(look, p && p.id) + 1);
  }

  /**
   * Compiles one chain (a pass or a version 1 look; a version 2 look -> its passes[0]) into
   * executable steps: { kind: 'chain', steps, ctx, flattened: false, outKey }. Top tools are
   * not treated specially here: render whole looks with LS.compileLook.
   */
  LS.compile = function (chain, ctx) {
    return chainProgram(compileSteps(LS.look.orderedTools(LS.look.chainOf(chain)), ctx), ctx, baseKey(ctx));
  };

  /**
   * Compiles a whole look (v1 or v2). Returns one of:
   *  { kind: 'chain', steps, ctx, flattened, strength, outKey, passId }
   *     at most one effective pass at 100% Normal: that pass's steps, then (Top active) a
   *     { kind: 'flatten', strength, linear } step and the Top steps. Without Top the steps
   *     and keys equal LS.compile of that pass.
   *  { kind: 'passes', ctx, passes: [ { id, pass, name, index, input: 'original'|'previous',
   *     blend, opacity, program, contentKey, compKey } ], compositeKey,
   *     tail: { kind: 'chain', steps: [flatten, ...Top steps] or [] }, flattened, strength, outKey }
   * contentKey identifies a pass's rendered content (its program's last key; a 'previous'
   * pass's keys also cover the composite below it); compKey the composite up to that pass.
   *  opts.flatten: add the flatten step even without active Top tools (Session.renderBefore)
   */
  LS.compileLook = function (look, ctx, opts) {
    opts = opts || {};
    var K = LS.look;
    var s = U.clamp01(U.finite(look && look.strength, 1));
    var base = baseKey(ctx);
    var eff = K.effectivePasses(look);
    var topSteps = compileSteps(K.topTools(look), ctx);
    topSteps.forEach(function (st) { st.labelPrefix = 'Top · '; });
    var flatten = topSteps.length > 0 || !!opts.flatten;
    var tail = flatten ? [{ kind: 'flatten', strength: s, linear: !!ctx.hdr }].concat(topSteps) : [];
    var prog;
    if (eff.length === 0 || (eff.length === 1 && K.passOpacity(eff[0]) >= 1 && K.passBlend(eff[0]) === 'normal')) {
      prog = chainProgram((eff.length ? compileSteps(K.passTools(eff[0]), ctx) : []).concat(tail), ctx, base);
      prog.strength = s;
      prog.passId = eff.length ? eff[0].id : null;
      return prog;
    }
    var passes = [], comp = base;
    for (var k = 0; k < eff.length; k++) {
      var p = eff[k];
      var input = k > 0 && K.passSource(p) === 'previous' ? 'previous' : 'original';
      var program = chainProgram(compileSteps(K.passTools(p), ctx), ctx, input === 'previous' ? base + '|in:' + comp : base);
      var blend = K.passBlend(p), opacity = K.passOpacity(p);
      comp = key64(comp + '>' + program.outKey + '#' + blend + '@' + opacity);
      passes.push({
        id: p.id, pass: p, name: passLabel(look, p), index: k, input: input, blend: blend, opacity: opacity,
        program: program, contentKey: program.outKey, compKey: comp
      });
    }
    var compositeKey = 'cmp:' + comp;
    var tailProg = chainProgram(tail, ctx, compositeKey);
    return {
      kind: 'passes', ctx: ctx, passes: passes, compositeKey: compositeKey, tail: tailProg,
      flattened: flatten, strength: s, outKey: tailProg.outKey
    };
  };

  /** Small LRU cache keyed by strings. */
  function LRU(max) { this.max = max || 16; this.map = new Map(); }
  LRU.prototype.get = function (k) {
    if (!this.map.has(k)) return undefined;
    var v = this.map.get(k); this.map.delete(k); this.map.set(k, v); return v;
  };
  LRU.prototype.set = function (k, v) {
    if (this.map.has(k)) this.map.delete(k);
    this.map.set(k, v);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  };
  LRU.prototype.clear = function () { this.map.clear(); };
  LS.LRU = LRU;

  function lutFor(step, size, lutCache) {
    var k = step.ownKey + '@' + size;
    var lut = lutCache ? lutCache.get(k) : undefined;
    if (!lut) {
      lut = LS.lut.bake(step.fns, size);
      if (lutCache) lutCache.set(k, lut);
    }
    return lut;
  }

  function stepWeight(st) { return st.kind === 'spatial' ? 2 : 1; }
  function stepsWeight(program) {
    var w = 0;
    for (var i = 0; i < program.steps.length; i++) w += stepWeight(program.steps[i]);
    return w;
  }
  function stepLabel(st, prefix) {
    return (st.labelPrefix || prefix || '') + (st.kind === 'color' ? 'Color' : (st.kind === 'flatten' ? 'Strength' : st.def.name));
  }
  function flattenIndex(program) {
    for (var i = 0; i < program.steps.length; i++) if (program.steps[i].kind === 'flatten') return i;
    return -1;
  }

  /**
   * The original image a render blends toward: an LS.Image, the interleaved source pixels
   * { data, components, bitDepth, maxValue, linear }, or a bare typed array with
   * opts.originalFormat { components, bitDepth, maxValue, linear }.
   */
  function originalOf(opts) {
    var o = opts && opts.original;
    if (!o) return null;
    if (o instanceof LS.Image) return o;
    if (ArrayBuffer.isView(o)) {
      var f = opts.originalFormat || {};
      return { data: o, components: f.components, bitDepth: f.bitDepth, maxValue: f.maxValue, linear: !!f.linear };
    }
    return o.data ? o : null;
  }

  function runStepSync(st, img, original, ctx, lutCache) {
    if (st.kind === 'color') LS.lut.apply(lutFor(st, ctx.lutSize, lutCache), img.rgb, 0, img.width * img.height);
    else if (st.kind === 'flatten') LS.image.flatten(img, original, st.strength, { linear: st.linear });
    else st.def.spatial(img, st.params, st.ctx);
  }

  // Runs a 'chain' program synchronously (see LS.runProgram).
  function runChain(program, src, opts) {
    var steps = program.steps, ctx = program.ctx, cache = opts.cache;
    var img = src, start = 0, owned = !!opts.inPlace;
    if (cache) {
      for (var i = steps.length - 1; i >= 0; i--) {
        var hit = cache.get(steps[i].cumKey);
        if (hit) { img = hit; start = i + 1; owned = false; break; }
      }
    }
    // The flatten step blends toward the untouched source: keep a copy if steps before it
    // would overwrite src in place (hosts avoid the copy by passing opts.original).
    var fi = flattenIndex(program), original = null;
    if (fi >= start && steps[fi].strength < 1) {
      original = originalOf(opts);
      if (!original) original = opts.inPlace && !cache && fi > start ? src.clone() : src;
    }
    var total = 0, done = 0, s;
    for (s = 0; s < steps.length; s++) total += stepWeight(steps[s]);
    for (s = 0; s < start; s++) done += stepWeight(steps[s]);
    for (s = start; s < steps.length; s++) {
      var st = steps[s];
      // Cached images are shared: copy before mutating. With no cache we only copy once.
      if (!owned || cache) { img = img.clone(); owned = true; }
      runStepSync(st, img, original, ctx, opts.lutCache);
      if (cache) cache.set(st.cumKey, img);
      done += stepWeight(st);
      if (opts.onProgress) opts.onProgress(total ? done / total : 1, stepLabel(st, opts.labelPrefix));
    }
    if (img === src && !opts.inPlace) img = src.clone();
    return img;
  }

  function defaultYield() { return new Promise(function (r) { setTimeout(r, 0); }); }
  function cancelCheck(opts) {
    return function () {
      if (opts.isCancelled && opts.isCancelled()) { var e = new Error('cancelled'); e.cancelled = true; throw e; }
    };
  }

  // Async variant of runChain (see LS.runProgramAsync).
  function runChainAsync(program, src, opts) {
    var steps = program.steps, ctx = program.ctx;
    var yieldFn = opts.yieldFn || defaultYield;
    var fi = flattenIndex(program), original = null;
    if (fi >= 0 && steps[fi].strength < 1) original = originalOf(opts) || (opts.inPlace && fi > 0 ? src.clone() : src);
    var img = opts.inPlace ? src : src.clone();
    var band = Math.max(1, (opts.bandPixels || 1 << 20));
    var total = stepsWeight(program), done = 0, s = 0;
    function report(label, frac) { if (opts.onProgress) opts.onProgress(total ? Math.min(1, frac) : 1, label); }
    var checkCancel = cancelCheck(opts);

    function runStep() {
      if (s >= steps.length) return Promise.resolve(img);
      checkCancel();
      var st = steps[s], label = stepLabel(st, opts.labelPrefix);
      if (st.kind === 'color' || st.kind === 'flatten') {
        // Pixel-wise steps run in bands, yielding in between.
        var n = img.width * img.height, rows = Math.max(1, Math.floor(band / img.width)), pos = 0;
        var lut = st.kind === 'color' ? lutFor(st, ctx.lutSize, opts.lutCache) : null;
        var loop = function () {
          checkCancel();
          var end;
          if (lut) {
            end = Math.min(n, pos + band);
            LS.lut.apply(lut, img.rgb, pos, end);
          } else {
            var y0 = pos / img.width, y1 = Math.min(img.height, y0 + rows);
            LS.image.flatten(img, original, st.strength, { linear: st.linear, rowStart: y0, rowEnd: y1 });
            end = y1 * img.width;
          }
          pos = end;
          report(label, (done + stepWeight(st) * pos / n) / total);
          if (pos < n) return yieldFn().then(loop);
          done += stepWeight(st); s++;
          return yieldFn().then(runStep);
        };
        return loop();
      }
      report(label, done / total);
      return yieldFn().then(function () {
        checkCancel();
        st.def.spatial(img, st.params, st.ctx);
        done += stepWeight(st); s++;
        report(label, done / total);
        return yieldFn().then(runStep);
      });
    }
    return Promise.resolve().then(runStep);
  }

  // --- passes ------------------------------------------------------------------
  // Whether a passes program reads the original after the bottom pass started.
  function needsOriginal(prog) {
    for (var k = 1; k < prog.passes.length; k++) if (prog.passes[k].input === 'original') return true;
    return prog.flattened && prog.strength < 1;
  }
  // Progress weights: 1 to prepare (encode the original), each pass's steps + 1 to blend it, the tail.
  function passesWeight(prog) {
    var w = 1 + stepsWeight(prog.tail);
    prog.passes.forEach(function (it) { w += stepsWeight(it.program) + 1; });
    return w;
  }
  function passPrefix(prog, k) { return 'Pass ' + (k + 1) + '/' + prog.passes.length + ' · '; }

  // Puts the original (O) back into the work image, decoded exactly like the source was.
  function loadOriginal(work, orig, O, withAlpha) {
    var n = work.width * work.height;
    if (orig && !(orig instanceof LS.Image)) {
      LS.image.fromInterleaved(orig.data, work.width, work.height, {
        components: orig.components, bitDepth: orig.bitDepth, maxValue: orig.maxValue, linear: orig.linear, out: work
      });
      if (!withAlpha) work.alpha = null;
      return;
    }
    var from = orig || O;
    work.rgb.set(from.rgb);
    if (withAlpha && from.alpha) {
      if (!work.alpha || work.alpha.length !== n) work.alpha = new Float32Array(n);
      work.alpha.set(from.alpha);
    } else work.alpha = null;
  }

  // State of one passes render: the work image (pass input / output, then the result),
  // the display accumulator and what is needed to restore the original.
  function passesState(prog, src, opts) {
    var orig = originalOf(opts);
    var st = {
      hdr: !!prog.ctx.hdr, w: src.width, h: src.height, n: src.width * src.height,
      orig: orig,
      // No opts.original: keep a pristine copy only if the original is needed again later.
      O: !orig && needsOriginal(prog) ? (opts.inPlace ? src.clone() : src) : null,
      work: opts.inPlace ? src : src.clone(),
      lutCache: opts.lutCache || new LRU(16)
    };
    st.withAlpha = !!st.work.alpha;
    st.accA = st.withAlpha ? new Float32Array(st.work.alpha) : null;
    return st;
  }
  function loadInput(st, it) {
    if (it.input === 'previous') LS.blend.decodeImage(st.acc, st.accA, st.w, st.h, st.hdr, st.work);
    else loadOriginal(st.work, st.orig, st.O, st.withAlpha);
  }

  function runPasses(prog, src, opts) {
    var B = LS.blend, st = passesState(prog, src, opts);
    var total = passesWeight(prog), done = 1, onProgress = opts.onProgress;
    st.acc = B.encodeImage(st.work, null, st.hdr);
    if (onProgress) onProgress(done / total, 'Preparing');
    prog.passes.forEach(function (it, k) {
      if (k > 0) loadInput(st, it);
      var pw = stepsWeight(it.program), d0 = done, prefix = passPrefix(prog, k);
      runChain(it.program, st.work, {
        inPlace: true, lutCache: st.lutCache, labelPrefix: prefix,
        onProgress: onProgress ? function (f, label) { onProgress((d0 + f * pw) / total, label); } : null
      });
      B.layer(st.acc, st.accA, st.work, null, it.blend, it.opacity, 0, st.n, st.hdr);
      done = d0 + pw + 1;
      if (onProgress) onProgress(done / total, prefix + 'Blending');
    });
    B.decodeImage(st.acc, st.accA, st.w, st.h, st.hdr, st.work);
    st.acc = null;
    if (prog.tail.steps.length) {
      var d1 = done, tw = stepsWeight(prog.tail);
      runChain(prog.tail, st.work, {
        inPlace: true, lutCache: st.lutCache, original: st.orig || st.O,
        onProgress: onProgress ? function (f, label) { onProgress((d1 + f * tw) / total, label); } : null
      });
    }
    if (onProgress) onProgress(1, 'Done');
    return st.work;
  }

  function runPassesAsync(prog, src, opts) {
    var B = LS.blend, yieldFn = opts.yieldFn || defaultYield, checkCancel = cancelCheck(opts);
    var band = Math.max(1, (opts.bandPixels || 1 << 20));
    var total = passesWeight(prog), done = 0, st = null, k = 0;
    function report(frac, label) { if (opts.onProgress) opts.onProgress(Math.min(1, frac), label); }
    // Runs fn(start, end) over all pixels in bands, yielding (and checking cancel) in between.
    function banded(fn, d0, label) {
      var pos = 0;
      function loop() {
        checkCancel();
        var end = Math.min(st.n, pos + band);
        fn(pos, end);
        pos = end;
        report((d0 + pos / st.n) / total, label);
        if (pos < st.n) return yieldFn().then(loop);
        return null;
      }
      return loop();
    }
    function nextPass() {
      checkCancel();
      if (k >= prog.passes.length) return finish();
      var it = prog.passes[k], pw = stepsWeight(it.program), d0 = done, prefix = passPrefix(prog, k);
      if (k > 0) loadInput(st, it);
      return runChainAsync(it.program, st.work, {
        inPlace: true, lutCache: st.lutCache, yieldFn: yieldFn, bandPixels: band, isCancelled: opts.isCancelled,
        labelPrefix: prefix, onProgress: function (f, label) { report((d0 + f * pw) / total, label); }
      }).then(function () {
        return banded(function (a, b) { B.layer(st.acc, st.accA, st.work, null, it.blend, it.opacity, a, b, st.hdr); }, d0 + pw, prefix + 'Blending');
      }).then(function () {
        done = d0 + pw + 1; k++;
        return yieldFn().then(nextPass);
      });
    }
    function finish() {
      B.decodeImage(st.acc, st.accA, st.w, st.h, st.hdr, st.work);
      st.acc = null;
      if (!prog.tail.steps.length) { report(1, 'Done'); return st.work; }
      var d0 = done, tw = stepsWeight(prog.tail);
      return runChainAsync(prog.tail, st.work, {
        inPlace: true, lutCache: st.lutCache, original: st.orig || st.O, yieldFn: yieldFn, bandPixels: band,
        isCancelled: opts.isCancelled, onProgress: function (f, label) { report((d0 + f * tw) / total, label); }
      }).then(function () { report(1, 'Done'); return st.work; });
    }
    return Promise.resolve().then(function () {
      checkCancel();
      st = passesState(prog, src, opts);
      st.acc = st.hdr ? new Float32Array(st.n * 3) : new Uint16Array(st.n * 3);
      return banded(function (a, b) { B.encodeImage(st.work, st.acc, st.hdr, a, b); }, 0, 'Preparing');
    }).then(function () { done = 1; return nextPass(); });
  }

  /**
   * Runs a compiled program (LS.compileLook or LS.compile) synchronously.
   *  opts.inPlace   mutate `src` (final renders; saves memory) and return it
   *  opts.original  what the flatten step and 'original' passes restore from when `src` is
   *                 rendered in place: the interleaved source pixels { data, components,
   *                 bitDepth, maxValue, linear } (re-decoded into the work image: no copy) or
   *                 an LS.Image. Without it an in-place render clones the source when needed.
   *  opts.cache     LRU of intermediate images (keyed by cumulative step key; chain programs)
   *  opts.lutCache  LRU of baked LUTs
   *  opts.onProgress(fraction, label)
   */
  LS.runLook = function (program, src, opts) {
    opts = opts || {};
    return program && program.kind === 'passes' ? runPasses(program, src, opts) : runChain(program, src, opts);
  };
  LS.runProgram = function (program, src, opts) { return LS.runLook(program, src, opts); };

  /**
   * Async variant for big final renders: yields to the host between steps and between row
   * bands of pixel-wise work (LUTs, compositing, the flatten step), reports progress
   * (labels like 'Pass 2/4 · Glow') and supports cancellation via opts.isCancelled() (the
   * promise rejects with an Error whose .cancelled is true). Same options as LS.runLook,
   * plus yieldFn and bandPixels.
   */
  LS.runLookAsync = function (program, src, opts) {
    opts = opts || {};
    return program && program.kind === 'passes' ? runPassesAsync(program, src, opts) : runChainAsync(program, src, opts);
  };
  LS.runProgramAsync = function (program, src, opts) { return LS.runLookAsync(program, src, opts); };

  /** Compile + run a whole look (final quality unless opts.quality says otherwise; opts.hdr for 32-bit). */
  LS.render = function (src, look, opts) {
    opts = opts || {};
    var ctx = LS.makeContext(src.width, src.height, opts);
    return LS.runLook(LS.compileLook(look, ctx), src, opts);
  };
  LS.renderAsync = function (src, look, opts) {
    opts = opts || {};
    var ctx = LS.makeContext(src.width, src.height, opts);
    return LS.runLookAsync(LS.compileLook(look, ctx), src, opts);
  };

  // --- layers --------------------------------------------------------------------
  /**
   * Compiles a look for LS.renderLayersAsync: one item per pass that gets a layer
   * (LS.look.layerPasses), bottom to top, and the Top tail ([flatten, ...Top steps], or null
   * without active Top tools). An item's input is the original unless it reads the passes below
   * ('previous') and an effective pass lies below it: exactly the inputs LS.compileLook gives the
   * effective passes, so the layers composite to the look.
   */
  function compileLayers(look, ctx) {
    var K = LS.look, base = baseKey(ctx);
    var eff = K.effectivePasses(look), items = [], below = 0;
    K.layerPasses(look).forEach(function (p, i) {
      var effective = eff.indexOf(p) >= 0;
      items.push({
        id: p.id || null, pass: p, name: passLabel(look, p), index: i, effective: effective,
        input: below > 0 && K.passSource(p) === 'previous' ? 'previous' : 'original',
        blend: K.passBlend(p), opacity: K.passOpacity(p), visible: p.enabled !== false,
        program: chainProgram(compileSteps(K.passTools(p), ctx), ctx, base)
      });
      if (effective) below++;
    });
    var s = U.clamp01(U.finite(look && look.strength, 1));
    var topSteps = compileSteps(K.topTools(look), ctx);
    topSteps.forEach(function (st) { st.labelPrefix = 'Top · '; });
    var tail = topSteps.length ? chainProgram([{ kind: 'flatten', strength: s, linear: !!ctx.hdr }].concat(topSteps), ctx, base + '|top') : null;
    return { ctx: ctx, items: items, tail: tail, strength: s };
  }

  /**
   * Renders a look as separate layers, for hosts that composite them themselves (Photoshop's
   * "Passes as separate layers", docs/ENGINE.md "Layers"):
   *  - one layer per pass with an active tool (LS.look.layerPasses), bottom to top, holding the
   *    pass's chain run on its input (the original, or for source 'previous' the composite of the
   *    effective passes below it): what the pass lays down before its opacity and blend mode.
   *    Layered over the original in order, each with its pass's opacity and blend mode (hidden
   *    for a turned-off pass), they composite to LS.render's passes, in display space;
   *  - when Top has active tools, one Top layer: the Top tools run on that composite blended
   *    toward the original by the strength (the flatten step). It goes on top at 100% and covers
   *    what is under it.
   * Strength is in no layer: it fades the passes as a whole (in Photoshop, the original above
   * them at 1 − strength), so encode every layer at strength 1.
   * opts: as LS.renderAsync (quality, hdr, inPlace, original, lutCache, yieldFn, bandPixels,
   * onProgress, isCancelled), plus onLayer(layer) -> optional Promise, called once per layer,
   * bottom to top, with { kind: 'pass' | 'top', index, count, id, name, pass, blend, opacity,
   * visible, effective, input, image }. `image` (an LS.Image, the work image) may only be read,
   * and only until the promise onLayer returned settles. Resolves { passes, top, strength }.
   */
  LS.renderLayersAsync = function (src, look, opts) {
    opts = opts || {};
    var B = LS.blend, yieldFn = opts.yieldFn || defaultYield, checkCancel = cancelCheck(opts);
    var band = Math.max(1, (opts.bandPixels || 1 << 20));
    var plan = compileLayers(look, LS.makeContext(src.width, src.height, opts));
    var items = plan.items, tail = plan.tail, hdr = !!plan.ctx.hdr;
    var count = items.length + (tail ? 1 : 0), w = src.width, h = src.height, n = w * h;
    var orig = originalOf(opts);
    // The original is read again by an item after the first one that starts from it, and by
    // the flatten step below 100%; the composite only when something reads it.
    var needOrig = items.some(function (it, k) { return k > 0 && it.input === 'original'; }) || (!!tail && plan.strength < 1);
    var needAcc = !!tail || items.some(function (it) { return it.input === 'previous'; });
    var O = !orig && needOrig ? (opts.inPlace ? src.clone() : src) : null;
    var work = opts.inPlace ? src : src.clone();
    var withAlpha = !!work.alpha;
    var lutCache = opts.lutCache || new LRU(16);
    var acc = null, accA = null;
    var total = (needAcc ? 1 : 0) + (tail ? stepsWeight(tail) + 1 : 0), done = 0, k = 0;
    items.forEach(function (it) { total += stepsWeight(it.program) + 1 + (needAcc && it.effective ? 1 : 0); });
    function report(frac, label) { if (opts.onProgress) opts.onProgress(total ? Math.min(1, frac) : 1, label); }
    function banded(fn, d0, label) {
      var pos = 0;
      function loop() {
        checkCancel();
        var end = Math.min(n, pos + band);
        fn(pos, end);
        pos = end;
        report((d0 + pos / n) / total, label);
        if (pos < n) return yieldFn().then(loop);
        return null;
      }
      return loop();
    }
    function emit(layer) {
      report(done / total, (layer.kind === 'top' ? 'Top' : layer.name) + ' · Writing');
      return Promise.resolve(opts.onLayer ? opts.onLayer(layer) : null).then(function () { checkCancel(); });
    }
    function nextItem() {
      checkCancel();
      if (k >= items.length) return finish();
      var it = items[k], pw = stepsWeight(it.program), d0 = done, prefix = 'Layer ' + (k + 1) + '/' + count + ' · ';
      if (k > 0) {
        if (it.input === 'previous') B.decodeImage(acc, accA, w, h, hdr, work);
        else loadOriginal(work, orig, O, withAlpha);
      }
      return runChainAsync(it.program, work, {
        inPlace: true, lutCache: lutCache, yieldFn: yieldFn, bandPixels: band, isCancelled: opts.isCancelled,
        labelPrefix: prefix, onProgress: function (f, label) { report((d0 + f * pw) / total, label); }
      }).then(function () {
        done = d0 + pw;
        return emit({
          kind: 'pass', index: k, count: count, id: it.id, name: it.name, pass: it.pass, blend: it.blend, opacity: it.opacity,
          visible: it.visible, effective: it.effective, input: it.input, image: work
        });
      }).then(function () {
        done += 1;
        if (!(needAcc && it.effective)) return null;
        return Promise.resolve(banded(function (a, b) { B.layer(acc, accA, work, null, it.blend, it.opacity, a, b, hdr); }, done, prefix + 'Blending'))
          .then(function () { done += 1; });
      }).then(function () { k++; return yieldFn().then(nextItem); });
    }
    function summary() { return { passes: items.length, top: !!tail, strength: plan.strength }; }
    function finish() {
      if (!tail) { report(1, 'Done'); return summary(); }
      B.decodeImage(acc, accA, w, h, hdr, work);
      acc = null;
      var d0 = done, tw = stepsWeight(tail);
      return runChainAsync(tail, work, {
        inPlace: true, lutCache: lutCache, original: orig || O, yieldFn: yieldFn, bandPixels: band,
        isCancelled: opts.isCancelled, onProgress: function (f, label) { report((d0 + f * tw) / total, label); }
      }).then(function () {
        done = d0 + tw;
        return emit({
          kind: 'top', index: items.length, count: count, id: null, name: 'Top', pass: null, blend: 'normal', opacity: 1,
          visible: true, effective: true, input: 'previous', image: work
        });
      }).then(function () { report(1, 'Done'); return summary(); });
    }
    return Promise.resolve().then(function () {
      checkCancel();
      if (!needAcc) return null;
      acc = hdr ? new Float32Array(n * 3) : new Uint16Array(n * 3);
      accA = withAlpha ? new Float32Array(work.alpha) : null;
      return Promise.resolve(banded(function (a, b) { B.encodeImage(work, acc, hdr, a, b); }, 0, 'Preparing')).then(function () { done = 1; });
    }).then(nextItem);
  };

  // --- Session -------------------------------------------------------------------
  /**
   * Interactive rendering session over a (preview-sized) source image.
   *  opts.sourceWidth/sourceHeight: size of the full-resolution original.
   *  opts.maxImages (12): LRU of intermediate step images. A plain chain re-renders only
   *    the steps after the first one whose settings changed; in a multi-pass look only the
   *    focus pass (render opts.focusPassId) keeps its steps here.
   *  opts.maxLuts (48), opts.maxOutputs (3): baked LUTs; multi-pass composites and their final images.
   * Multi-pass looks keep one display-encoded content "slot" per pass (6 bytes/pixel, +4
   * with alpha), valid while the pass's contentKey is unchanged: changing a pass's opacity
   * or blend re-runs no tool, and editing a pass re-runs only that pass and the 'previous'
   * passes above it.
   */
  function Session(source, opts) {
    opts = opts || {};
    this.opts = opts;
    this.cache = new LRU(opts.maxImages || 12);
    this.lutCache = new LRU(opts.maxLuts || 48);
    this.outCache = new LRU(opts.maxOutputs || 3);
    this.slots = new Map();
    this.base = null;
    this.setSource(source, opts.sourceWidth, opts.sourceHeight);
  }
  Session.prototype.setSource = function (source, sourceWidth, sourceHeight) {
    this.source = source;
    this.sourceWidth = sourceWidth || (source && source.width);
    this.sourceHeight = sourceHeight || (source && source.height);
    this.sourceId = U.uid('src');
    this.cache.clear();
    this.outCache.clear();
    this.slots.clear();
    this.base = null;
  };
  Session.prototype.context = function (opts) {
    opts = opts || {};
    return LS.makeContext(this.source.width, this.source.height, {
      quality: 'preview',
      lutSize: opts.lutSize || this.opts.lutSize || 41,
      sourceWidth: this.sourceWidth,
      sourceHeight: this.sourceHeight,
      cacheKeyBase: this.sourceId,
      hdr: !!(opts.hdr || this.opts.hdr)
    });
  };
  /** Drops the content slots of passes that are no longer in `look`. */
  Session.prototype.pruneSlots = function (look) {
    var ids = Object.create(null), dead = [];
    LS.look.passesOf(look).forEach(function (p) { if (p) ids[p.id] = true; });
    this.slots.forEach(function (v, id) { if (!ids[id]) dead.push(id); });
    for (var i = 0; i < dead.length; i++) this.slots.delete(dead[i]);
  };
  // Composites a 'passes' program from the per-pass slots (re-rendering stale ones).
  Session.prototype._composite = function (prog, opts) {
    var B = LS.blend, src = this.source, w = src.width, h = src.height, n = w * h, hdr = !!prog.ctx.hdr;
    if (!this.base || this.base.hdr !== hdr) this.base = { hdr: hdr, disp: B.encodeImage(src, null, hdr) };
    var acc = this.base.disp.slice(), accA = src.alpha ? new Float32Array(src.alpha) : null;
    for (var k = 0; k < prog.passes.length; k++) {
      var it = prog.passes[k], slot = this.slots.get(it.id);
      if (!slot || slot.key !== it.contentKey) {
        var cache = it.id === opts.focusPassId ? this.cache : null, img;
        if (it.input === 'original') img = runChain(it.program, src, { cache: cache, lutCache: this.lutCache });
        else {
          // A focus pass resuming from its cached steps doesn't need its input decoded.
          var resumes = !!cache && it.program.steps.some(function (st) { return cache.map.has(st.cumKey); });
          var input = resumes ? src : B.decodeImage(acc, accA, w, h, hdr);
          img = runChain(it.program, input, { cache: cache, lutCache: this.lutCache, inPlace: !cache });
        }
        slot = { key: it.contentKey, disp: B.encodeImage(img, slot ? slot.disp : null, hdr), alpha: img.alpha ? new Float32Array(img.alpha) : null };
        this.slots.set(it.id, slot);
      }
      B.layer(acc, accA, slot.disp, slot.alpha, it.blend, it.opacity, 0, n, hdr);
      if (opts.onProgress) opts.onProgress((k + 1) / (prog.passes.length + 1), passPrefix(prog, k) + 'Blending');
    }
    return B.decodeImage(acc, accA, w, h, hdr);
  };
  /**
   * Renders the look; the returned image is cached: do not mutate it.
   *  opts.focusPassId  the pass being edited (its intermediate steps are cached)
   *  opts.original     what the flatten step blends toward (default: the session's source);
   *                    the Studio passes its encoded proxy { data: rgba, components: 4, bitDepth: 8 }
   *                    so in-render strength matches the encode-time blend exactly
   *  opts.lutSize, opts.hdr, opts.onProgress
   * Encode the result with LS.look.encodeStrength(look).
   */
  Session.prototype.render = function (look, opts) {
    opts = opts || {};
    var prog = LS.compileLook(look, this.context(opts), opts._flatten ? { flatten: true } : null);
    if (!opts._keepSlots) this.pruneSlots(look);
    var original = originalOf(opts) || this.source;
    if (prog.kind !== 'passes') {
      return runChain(prog, this.source, { cache: this.cache, lutCache: this.lutCache, onProgress: opts.onProgress, original: original });
    }
    var hit = this.outCache.get(prog.outKey);
    if (hit) return hit;
    var composite = this.outCache.get(prog.compositeKey);
    if (!composite) {
      composite = this._composite(prog, opts);
      this.outCache.set(prog.compositeKey, composite);
    }
    if (!prog.tail.steps.length) return composite;
    var out = runChain(prog.tail, composite, { lutCache: this.lutCache, original: original });
    this.outCache.set(prog.outKey, out);
    return out;
  };

  // Where tool `id` sits in run order: { where: 'pass'|'top', passIndex, pass, tools, index }.
  function locateTool(look, id) {
    var K = LS.look, passes = K.passesOf(look), i;
    for (var k = 0; k < passes.length; k++) {
      var tools = K.passTools(passes[k]);
      for (i = 0; i < tools.length; i++) if (tools[i].id === id) return { where: 'pass', passIndex: k, pass: passes[k], tools: tools, index: i };
    }
    var top = K.topTools(look);
    for (i = 0; i < top.length; i++) if (top[i].id === id) return { where: 'top', tools: top, index: i };
    return null;
  }
  function cutOpts(opts, flatten) {
    var o = {};
    for (var k in opts || {}) if (Object.prototype.hasOwnProperty.call(opts, k)) o[k] = opts[k];
    o._keepSlots = true;
    if (flatten) o._flatten = true;
    return o;
  }
  // A copy of `pass` with other tools, under a separate slot id (the real pass's slot is kept).
  function cutPass(pass, suffix, tools, props) {
    var K = LS.look;
    var p = { id: pass.id + suffix, name: pass.name, enabled: true, opacity: K.passOpacity(pass), blend: K.passBlend(pass), source: K.passSource(pass), tools: tools };
    for (var k in props || {}) if (Object.prototype.hasOwnProperty.call(props, k)) p[k] = props[k];
    return p;
  }

  /**
   * The image tool `toolId` receives as its input (an exclusive cut, e.g. for an eyedropper):
   *  - a tool in a pass: that pass's input (the original, or the composite of the passes
   *    below it for a 'previous' pass above the bottom effective pass) run through the pass's
   *    tools before it; the pass's own opacity, blend and enabled state don't apply;
   *  - a tool in Top: every pass composited, blended toward the original by the strength
   *    (the flatten step, always), then the Top tools before it.
   * Strength is never applied again: encode the result with strength 1. An unknown id renders
   * the whole look. Slots of the real passes are reused and kept.
   */
  Session.prototype.renderBefore = function (look, toolId, opts) {
    var K = LS.look, loc = locateTool(look, toolId);
    if (!loc) return this.render(look, opts);
    var passes = K.passesOf(look);
    if (loc.where === 'top') {
      return this.render({ strength: look.strength, passes: passes, top: { tools: loc.tools.slice(0, loc.index) } }, cutOpts(opts, true));
    }
    var below = passes.slice(0, loc.passIndex);
    var fromBelow = K.passSource(loc.pass) === 'previous' && K.effectivePasses({ passes: below }).length > 0;
    var cut = cutPass(loc.pass, '~before', loc.tools.slice(0, loc.index), { opacity: 1, blend: 'normal', source: fromBelow ? 'previous' : 'original' });
    return this.render({ strength: 1, passes: fromBelow ? below.concat([cut]) : [cut] }, cutOpts(opts, false));
  };

  /**
   * "Solo up to here": the look as if it ended with tool `toolId` (inclusive) — the passes
   * below its pass, its pass cut after the tool (with its own opacity and blend), no Top;
   * for a Top tool, every pass and the Top tools up to it. Strength is applied inside
   * (flatten): encode the result with strength 1. An unknown id renders the whole look.
   */
  Session.prototype.renderUpTo = function (look, toolId, opts) {
    var K = LS.look, loc = locateTool(look, toolId);
    if (!loc) return this.render(look, opts);
    var passes = K.passesOf(look);
    if (loc.where === 'top') {
      return this.render({ strength: look.strength, passes: passes, top: { tools: loc.tools.slice(0, loc.index + 1) } }, cutOpts(opts, true));
    }
    var cut = cutPass(loc.pass, '~upto', loc.tools.slice(0, loc.index + 1), { enabled: loc.pass.enabled !== false });
    return this.render({ strength: look.strength, passes: passes.slice(0, loc.passIndex).concat([cut]) }, cutOpts(opts, true));
  };
  LS.Session = Session;

  /**
   * Bakes the look into a display-referred .cube LUT: { cube, skipped, strengthBaked }.
   * Spatial tools (blur, grain, vignette...) can't be represented and are listed in skipped
   * ('Tool', or 'Pass name: Tool' in a multi-pass look, 'Top: Tool' for Top tools).
   * A plain look bakes exactly as in version 1 (strength not baked: use the Color Lookup
   * layer's opacity). Passes bake with their sources, blends and opacities (SDR math; a pass
   * of spatial tools only counts as unchanged content). With active Top tools the strength is
   * baked in (strengthBaked: true): grid -> passes -> flatten by strength -> Top color tools.
   */
  LS.lookToCube = function (look, size) {
    var K = LS.look, C = LS.color, B = LS.blend;
    var ctx = LS.makeContext(1000, 1000, { quality: 'final' });
    var title = (look && look.name) || 'ChimeraFX Look';
    var eff = K.effectivePasses(look), multi = eff.length > 1, skipped = [];
    function colorFns(tools, prefix) {
      var fns = [];
      tools.forEach(function (t) {
        if (!t || t.enabled === false) return;
        var def = LS.getTool(t.type);
        if (!def) return;
        var params = LS.params.normalize(def, t.params);
        if (def.isIdentity && def.isIdentity(params)) return;
        if (def.kind === 'color') {
          var tctx = Object.create(ctx); tctx.seed = LS.noise.seedFrom(t.id || t.type);
          fns.push(def.color(params, tctx));
        } else skipped.push(prefix + def.name);
      });
      return fns;
    }
    var items = eff.map(function (p, k) {
      return {
        fns: colorFns(K.passTools(p), multi ? passLabel(look, p) + ': ' : ''),
        previous: k > 0 && K.passSource(p) === 'previous', blend: K.passBlend(p), opacity: K.passOpacity(p)
      };
    });
    var topFns = colorFns(K.topTools(look), 'Top: ');
    var topActive = K.hasActiveTop(look);
    if (!topActive && (eff.length === 0 || (eff.length === 1 && items[0].opacity >= 1 && items[0].blend === 'normal'))) {
      return { cube: LS.lut.bakeDisplayCube(items.length ? items[0].fns : [], size || 33, title), skipped: skipped, strengthBaked: false };
    }
    var s = U.clamp01(U.finite(look.strength, 1));
    var o = [0, 0, 0], acc = [0, 0, 0], t = [0, 0, 0], out = [0, 0, 0], inp = new Float64Array(3);
    function enc(x) { return U.clamp01(C.linearToSrgb(x)); }
    var composite = function (c) {
      var ch, f, r;
      for (ch = 0; ch < 3; ch++) { o[ch] = c[ch]; acc[ch] = enc(c[ch]); }
      for (var k = 0; k < items.length; k++) {
        var it = items[k];
        for (ch = 0; ch < 3; ch++) inp[ch] = it.previous ? C.srgbToLinear(acc[ch]) : o[ch];
        for (f = 0; f < it.fns.length; f++) it.fns[f](inp);
        for (ch = 0; ch < 3; ch++) t[ch] = enc(inp[ch]);
        B.pixel(it.blend, acc, t, out, false);
        for (ch = 0; ch < 3; ch++) { r = U.clamp01(out[ch]); acc[ch] = acc[ch] + it.opacity * (r - acc[ch]); }
      }
      if (topActive) for (ch = 0; ch < 3; ch++) { r = enc(o[ch]); acc[ch] = r + s * (acc[ch] - r); }
      for (ch = 0; ch < 3; ch++) c[ch] = C.srgbToLinear(acc[ch]);
      if (topActive) for (f = 0; f < topFns.length; f++) topFns[f](c);
    };
    return { cube: LS.lut.bakeDisplayCube([composite], size || 33, title), skipped: skipped, strengthBaked: topActive };
  };
})(globalThis.ChimeraFX);
