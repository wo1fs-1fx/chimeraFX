/*
 * ChimeraFX Studio — preview rendering (UI.renderer).
 *
 * Proxies built from the source image (all linear-light ChimeraFX.Image):
 *   preview      long edge <= 1400 (1600 on large screens) — what the viewer shows
 *   interactive  half of the preview — rendered while a control is being dragged
 *   thumb        long edge <= 180 — My Looks thumbnails
 * Each proxy has its own ChimeraFX.Session (incremental, cached re-rendering).
 *
 * Renders are coalesced to one per animation frame and run on the main thread
 * (a Worker path is deliberately not used: the engine bundle cannot always be
 * importScripts()-ed from the Photoshop WebView's custom scheme, and the main
 * thread path is fast enough with the interactive proxy).
 *
 * Sessions render the whole look (every pass, then Top) with
 *   session.render(look, { focusPassId: <active pass>, original: <proxy's encoded RGBA8> })
 * (the active pass keeps its intermediate steps cached; the proxy's own RGBA8 is what the
 * in-render strength blend restores from when Top is active). The look strength is applied
 * when encoding: ChimeraFX.image.toRGBA8(result, { original: proxyRGBA,
 * strength: ChimeraFX.look.encodeStrength(look) }), which blends in display space exactly
 * like Photoshop layer opacity — encodeStrength is 1 when the look has active Top tools,
 * because the render then already blended toward the original before Top. So a Strength
 * change only re-encodes, unless Top is active (then flatten + Top re-render).
 *
 * Eyedroppers read colours with R.sample({ source: 'shown' | 'toolInput', u, v, radius, toolId }):
 * what the viewer shows at a point, or the colour arriving at a tool (R.renderBefore, memoized
 * while a pick is in progress).
 *
 * Emits on UI.state: 'image' (new source), 'frame' (new preview pixels), 'renderError'.
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom, S = UI.state;
  var THUMB_EDGE = 180;
  var R = UI.renderer = {
    source: null,     // { width, height, data (full-res RGBA8 when kept), opaque, name, sourceWidth, sourceHeight }
    preview: null,    // proxy objects: { img, rgba, width, height, session, imageData }
    inter: null,
    thumb: null,
    imageId: null,
    lastResult: null, // { img, proxy, interactive }
    lastFrame: null,  // { imageData, width, height, interactive, renderMs, encodeMs, totalMs }
    lastInteraction: 0,
    renderCount: 0
  };
  var imageSeq = 0;

  function previewEdge() {
    var dpr = window.devicePixelRatio || 1;
    var scr = window.screen ? Math.max(window.screen.width || 0, window.screen.height || 0) : 0;
    return (scr || 1440) * dpr >= 2560 ? 1600 : 1400;
  }
  R.previewEdge = previewEdge;

  function isOpaque(data) {
    for (var i = 3; i < data.length; i += 4) if (data[i] !== 255) return false;
    return true;
  }

  var scratchCtx = null;
  function makeImageData(w, h) {
    if (typeof ImageData === 'function') {
      try { return new ImageData(w, h); } catch (e) { /* fall through */ }
    }
    scratchCtx = scratchCtx || document.createElement('canvas').getContext('2d');
    return scratchCtx.createImageData(w, h);
  }
  R.makeImageData = makeImageData;

  function makeProxy(img, sessionOpts) {
    var rgba = LS.image.toRGBA8(img, { dither: false });
    return {
      img: img,
      rgba: rgba,
      // What the flatten step (Top active) blends toward: the same encoded pixels the
      // encode-time strength uses, so both blends agree exactly.
      original: { data: rgba, components: 4, bitDepth: 8 },
      width: img.width,
      height: img.height,
      session: new LS.Session(img, sessionOpts),
      imageData: null,
      beforeData: null
    };
  }

  function strengthOf(look) { return LS.util.clamp01(LS.util.finite(look && look.strength, 1)); }

  /**
   * Installs a new source image.
   *  src: { width, height, data: RGBA8 (Uint8ClampedArray/Uint8Array), drawable?: canvas/img for fast
   *         pre-shrinking, name, sourceWidth?, sourceHeight? (full size when `data` is itself a proxy),
   *         keepFull?: keep `data` for full-resolution export }
   */
  R.setImage = function (src) {
    var W = src.width | 0, Hh = src.height | 0;
    if (!(W > 0 && Hh > 0) || !src.data || src.data.length < W * Hh * 4) throw new Error('Invalid image data');
    cancelPending();
    var opaque = isOpaque(src.data);
    var srcW = src.sourceWidth || W, srcH = src.sourceHeight || Hh;
    var edge = previewEdge();
    var longEdge = Math.max(W, Hh);
    var base = null;
    if (longEdge > edge * 2 && src.drawable) {
      // Shrink large images with the canvas first (fast, little memory), then area-average
      // the last 2x step in linear light for an accurate proxy.
      var k = (edge * 2) / longEdge;
      var tw = Math.max(1, Math.round(W * k)), th = Math.max(1, Math.round(Hh * k));
      var c = document.createElement('canvas');
      c.width = tw; c.height = th;
      var cx = c.getContext('2d');
      cx.imageSmoothingEnabled = true;
      try { cx.imageSmoothingQuality = 'high'; } catch (e) { /* older engines */ }
      cx.drawImage(src.drawable, 0, 0, tw, th);
      var id = cx.getImageData(0, 0, tw, th);
      base = LS.image.fromInterleaved(id.data, tw, th, { components: 4, bitDepth: 8 });
    } else {
      base = LS.image.fromInterleaved(src.data, W, Hh, { components: 4, bitDepth: 8 });
    }
    if (opaque) base.alpha = null;
    var pImg = LS.image.fitWithin(base, edge);
    var pLong = Math.max(pImg.width, pImg.height);
    var iImg = pLong >= 720 ? LS.image.fitWithin(pImg, Math.round(pLong / 2)) : null;
    var tImg = LS.image.fitWithin(pImg, THUMB_EDGE);

    imageSeq += 1;
    R.imageId = 'img' + imageSeq;
    R.source = {
      width: W, height: Hh, data: src.keepFull ? src.data : null, opaque: opaque,
      name: src.name || 'Image', sourceWidth: srcW, sourceHeight: srcH,
      // whose the image is and its license, which the viewer shows while it is open (the hosted sample photo)
      credit: src.credit || null
    };
    // Photoshop clips the result of a layer's look to that layer, so its transparency
    // applies unchanged (letterbox bars or glow never reach outside it): show it that way.
    R.clipAlpha = !!src.clipToSource && !opaque;
    // Session caches hold intermediate images (12 bytes/pixel each): keep them modest so a
    // 1600 px preview stays well under ~100 MB in the Photoshop WebView.
    R.preview = makeProxy(pImg, { sourceWidth: srcW, sourceHeight: srcH, maxImages: 6, maxLuts: 32 });
    R.inter = iImg ? makeProxy(iImg, { sourceWidth: srcW, sourceHeight: srcH, maxImages: 8, maxLuts: 32 }) : null;
    R.thumb = makeProxy(tImg, { sourceWidth: srcW, sourceHeight: srcH, lutSize: 25, maxImages: 2, maxLuts: 16 });
    R.lastResult = null;
    R.lastFrame = null;
    inputMemo = null;
    S.image = {
      id: R.imageId, name: R.source.name, width: W, height: Hh,
      sourceWidth: srcW, sourceHeight: srcH,
      previewWidth: pImg.width, previewHeight: pImg.height, hasAlpha: !opaque,
      fullAvailable: !!src.keepFull, credit: R.source.credit
    };
    S.emit('image', S.image);
    R.request();
  };

  R.hasImage = function () { return !!R.preview; };

  /** ImageData of the unprocessed preview proxy (the "Before" image). */
  R.beforeImageData = function () {
    var P = R.preview;
    if (!P) return null;
    if (!P.beforeData) {
      P.beforeData = makeImageData(P.width, P.height);
      P.beforeData.data.set(P.rgba);
    }
    return P.beforeData;
  };

  /** RGBA8 + size of what the viewer currently shows (for scopes). */
  R.displayed = function () {
    if (!R.preview) return null;
    if (S.displayMode() === 'before' || !R.lastFrame) {
      return { data: R.preview.rgba, width: R.preview.width, height: R.preview.height, before: true };
    }
    var f = R.lastFrame;
    return { data: f.imageData.data, width: f.width, height: f.height, before: false };
  };

  // ---------------------------------------------------------------------------
  // Scheduling
  // ---------------------------------------------------------------------------
  var pending = null;  // { render, full, encode, fast }
  var rafId = null, settleTimer = null;

  function cancelPending() {
    pending = null;
    if (rafId !== null) { D.caf(rafId); rafId = null; }
    if (settleTimer) { clearTimeout(settleTimer); settleTimer = null; }
  }

  /**
   * request()                      full preview render
   * request({ interactive: true }) fast render on the half-size proxy (dragging); a full
   *                                render follows automatically once edits settle
   * request({ encodeOnly: true })  re-encode the last result (strength changes)
   */
  R.request = function (opts) {
    if (!R.preview) return;
    opts = opts || {};
    var job = pending || (pending = { render: false, full: false, encode: false, fast: true });
    if (opts.encodeOnly) {
      job.encode = true;
      job.fast = job.fast && !!opts.fast;
    } else {
      job.render = true;
      if (!opts.interactive || !R.inter) job.full = true;
      if (opts.interactive) {
        R.lastInteraction = D.now();
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = setTimeout(function () {
          settleTimer = null;
          if (R.lastFrame && R.lastFrame.interactive) R.request();
        }, 170);
      }
    }
    if (rafId === null) rafId = D.raf(frame);
  };

  R.isBusy = function () {
    return pending !== null || D.now() - R.lastInteraction < 450;
  };

  function frame() {
    rafId = null;
    var job = pending;
    pending = null;
    if (!job || !R.preview) return;
    if (job.render) renderNow(!job.full);
    else if (job.encode) {
      if (R.lastResult) encode(R.lastFrame ? R.lastFrame.renderMs : 0, job.fast);
      else renderNow(false);
    }
  }

  // The active pass caches its steps (it is the one being edited); `original` is what the
  // strength blend before Top restores from.
  function renderOpts(P) {
    var pass = S.pass();
    return { focusPassId: pass ? pass.id : null, original: P.original };
  }

  function renderNow(interactive) {
    var P = interactive && R.inter ? R.inter : R.preview;
    var t0 = D.now(), img;
    try {
      img = P.session.render(S.look, renderOpts(P));
    } catch (err) {
      onRenderError(err);
      return;
    }
    R.renderCount += 1;
    // flattened: the strength is already inside the image (Top active), so it encodes at 1.
    R.lastResult = { img: img, proxy: P, interactive: P === R.inter, flattened: LS.look.hasActiveTop(S.look) };
    encode(D.now() - t0, P === R.inter);
  }

  function encode(renderMs, fast) {
    var r = R.lastResult;
    if (!r) return;
    var P = r.proxy;
    if (!P.imageData || P.imageData.width !== r.img.width || P.imageData.height !== r.img.height) {
      P.imageData = makeImageData(r.img.width, r.img.height);
    }
    // LS.look.encodeStrength for the look the image was rendered from (re-encoding a strength
    // change only happens without active Top tools).
    var s = r.flattened ? 1 : strengthOf(S.look);
    var t1 = D.now();
    try {
      LS.image.toRGBA8(r.img, { original: P.rgba, strength: s, out: P.imageData.data, dither: fast ? false : undefined });
      if (R.clipAlpha) copyAlpha(P.rgba, P.imageData.data);
    } catch (err) {
      onRenderError(err);
      return;
    }
    var encodeMs = D.now() - t1;
    lastErrorKey = '';
    R.lastFrame = {
      imageData: P.imageData, width: r.img.width, height: r.img.height, interactive: r.interactive,
      renderMs: renderMs || 0, encodeMs: encodeMs, totalMs: (renderMs || 0) + encodeMs
    };
    S.emit('frame', R.lastFrame);
  }

  /**
   * Finds which tool throws, by rendering tools one at a time on the thumbnail proxy: only what
   * the look renders, in its order — the active tools of each effective pass (enabled, above
   * 0%: LS.look.effectivePasses), bottom pass first, then the active Top tools. A failing tool in
   * a hidden pass is never blamed for an error it could not have caused.
   */
  function findCulprit(look) {
    if (!R.thumb) return null;
    var K = LS.look, tools = [];
    K.effectivePasses(look).forEach(function (p) { tools = tools.concat(K.passTools(p)); });
    tools = tools.concat(K.topTools(look)).filter(K.isActiveTool);
    for (var i = 0; i < tools.length; i++) {
      var t = tools[i];
      // A bare one-tool chain: the engine runs it as a plain chain (a Top tool after a no-op flatten).
      try { LS.render(R.thumb.img, { tools: [t] }, { quality: 'preview', lutSize: 17 }); } catch (e) { return { tool: t, error: e }; }
    }
    return null;
  }

  var lastErrorKey = '';
  function onRenderError(err) {
    if (window.console) console.error('[ChimeraFX] preview render failed:', err);
    // The viewer keeps the last good frame, but that result no longer matches the look: drop
    // it so a later strength change re-renders (and reports the error) instead of re-encoding
    // the stale result and making the failure look fixed.
    R.lastResult = null;
    var message = (err && err.message) || String(err);
    var culprit = null;
    try { culprit = findCulprit(S.look); } catch (e) { culprit = null; }
    var name = culprit ? S.toolName(culprit.tool) : '';
    var key = name + '|' + message;
    S.emit('renderError', {
      error: err, message: message, toolId: culprit ? culprit.tool.id : null, toolName: name,
      repeat: key === lastErrorKey
    });
    lastErrorKey = key;
  }

  // Re-render when the look changes.
  S.on('look', function (e) {
    lookRev += 1; // R.sample: the tool-input memo re-checks what it depends on
    if (!e || e.kind === 'meta') return;
    if (e.kind === 'strength') {
      // With active Top tools the strength is blended inside the render (before Top): the
      // session re-runs only the flatten step and the Top tools. Otherwise just re-encode.
      if (LS.look.hasActiveTop(S.look)) R.request({ interactive: !e.final });
      else R.request({ encodeOnly: true, fast: !e.final });
      return;
    }
    if (e.kind === 'pass') {
      // A pass name doesn't change the picture.
      if (e.keys && e.keys.length && e.keys.every(function (k) { return k === 'name'; })) return;
      if (!e.final) { R.request({ interactive: true }); return; }
      R.request();
      return;
    }
    if (e.kind === 'params' && !e.final) { R.request({ interactive: true }); return; }
    // A whole new look (loading a saved look, import) or a saved look stacked as passes can
    // take a few hundred ms at full preview size: show the half-size draft first; the full
    // render follows once clicks settle. Undo/redo stays a direct full render (mostly served
    // from the session cache).
    if ((e.kind === 'replace' && e.source !== 'history') || (e.kind === 'structure' && e.op === 'addLook')) {
      R.request({ interactive: true });
      return;
    }
    R.request();
  });

  // ---------------------------------------------------------------------------
  // Thumbnails (My Looks)
  // ---------------------------------------------------------------------------
  /** Renders `look` (every pass and Top) on the thumbnail proxy. Returns { width, height, data } (RGBA8) or throws. */
  R.renderThumb = function (look) {
    if (!R.thumb) return null;
    var img = R.thumb.session.render(look, { original: R.thumb.original });
    var data = LS.image.toRGBA8(img, { original: R.thumb.rgba, strength: LS.look.encodeStrength(look), dither: false });
    if (R.clipAlpha) copyAlpha(R.thumb.rgba, data);
    return { width: img.width, height: img.height, data: data };
  };

  // ---------------------------------------------------------------------------
  // Access for tools that sample the picture (eyedroppers)
  // ---------------------------------------------------------------------------
  /**
   * The ChimeraFX.Session of a proxy: 'preview' (default), 'interactive' or 'thumb', or null
   * before an image is set. Images it returns are cached and read-only. Pass
   * R.renderOptions(which) to session.render / renderBefore / renderUpTo.
   */
  R.sessionFor = function (which) {
    var P = proxyFor(which);
    return P ? P.session : null;
  };
  /** The render options the Studio uses for a proxy: { focusPassId, original }. */
  R.renderOptions = function (which) {
    var P = proxyFor(which);
    return P ? renderOpts(P) : null;
  };
  function proxyFor(which) { return which === 'interactive' ? (R.inter || R.preview) : (which === 'thumb' ? R.thumb : R.preview); }

  /**
   * The image tool `toolId` receives as its input, on the preview proxy (or `which`): the
   * input of its pass run through the pass's tools before it, or for a Top tool the finished
   * passes blended by the strength and the Top tools before it (Session.renderBefore). Returns
   * a read-only linear ChimeraFX.Image (encode with strength 1, e.g. toRGBA8(img)), or null
   * when there is no image. An unknown id gives the whole look. Throws if a tool fails.
   */
  R.renderBefore = function (toolId, which) {
    var P = proxyFor(which);
    if (!P || !S.look) return null;
    return P.session.renderBefore(S.look, toolId, renderOpts(P));
  };

  // ---------------------------------------------------------------------------
  // Sampling (eyedroppers: UI.viewer.startEyedropper reads colours through R.sample)
  // ---------------------------------------------------------------------------
  var lookRev = 0;        // bumped by every 'look' event: a cheap check that the memo below is current
  var inputMemo = null;   // { imageId, toolId, rev, key, img }: the tool input of the pick in progress

  function passSig(p) {
    var K = LS.look;
    return [p.enabled !== false, K.passOpacity(p), K.passBlend(p), K.passSource(p), K.passTools(p)];
  }
  /**
   * What the input of tool `toolId` depends on, as a string: the passes below its pass and its
   * pass's earlier tools, or for a Top tool every pass, the strength and the earlier Top tools.
   * The tool's own params and everything after it are left out, so live edits of the tool being
   * picked for keep the memo. null when the tool is not in the look.
   */
  function inputKey(toolId) {
    var K = LS.look, look = S.look, passes = K.passesOf(look), i, k;
    for (k = 0; k < passes.length; k++) {
      var tools = K.passTools(passes[k]);
      for (i = 0; i < tools.length; i++) {
        if (tools[i].id === toolId) return LS.util.stableStringify({ below: passes.slice(0, k).map(passSig), source: K.passSource(passes[k]), before: tools.slice(0, i) });
      }
    }
    var top = K.topTools(look);
    for (i = 0; i < top.length; i++) {
      if (top[i].id === toolId) return LS.util.stableStringify({ strength: look.strength, passes: passes.map(passSig), before: top.slice(0, i) });
    }
    return null;
  }
  /** The image tool `toolId` receives (R.renderBefore on the preview proxy), memoized while it stays current. */
  function toolInputImage(toolId) {
    var P = R.preview, m = inputMemo;
    if (!P || !S.look || !toolId) return null;
    if (m && m.toolId === toolId && m.imageId === R.imageId && m.rev === lookRev) return m.img;
    var key = inputKey(toolId);
    if (key === null) return null;
    if (m && m.toolId === toolId && m.imageId === R.imageId && m.key === key) { m.rev = lookRev; return m.img; }
    var img = P.session.renderBefore(S.look, toolId, renderOpts(P));
    inputMemo = { imageId: R.imageId, toolId: toolId, rev: lookRev, key: key, img: img };
    return img;
  }

  // The patch of a sample: radius r (pixels of the buffer sampled) around (u, v), clipped to the image.
  function patchOf(W, Hh, u, v, r) {
    var x = Math.min(W - 1, Math.floor(u * W)), y = Math.min(Hh - 1, Math.floor(v * Hh)), rr = Math.max(0, Math.round(r));
    return { x: x, y: y, x0: Math.max(0, x - rr), x1: Math.min(W - 1, x + rr), y0: Math.max(0, y - rr), y1: Math.min(Hh - 1, y + rr) };
  }
  function finishSample(acc, n, b, source, side) {
    if (!n) return null;
    var C = LS.color, lin = [acc[0] / n, acc[1] / n, acc[2] / n];
    var disp = [C.toDisplay(lin[0]), C.toDisplay(lin[1]), C.toDisplay(lin[2])];
    return { display: disp, linear: lin, hex: C.rgbToHex(disp[0], disp[1], disp[2]), source: source, side: side, x: b.x, y: b.y, count: n };
  }
  /** Mean of an RGBA8 (display) patch, averaged in linear light; fully transparent pixels are skipped. */
  function sampleRGBA(data, W, Hh, u, v, r, side) {
    var b = patchOf(W, Hh, u, v, r), dec = LS.color.decodeTable8(), acc = [0, 0, 0], n = 0;
    for (var y = b.y0; y <= b.y1; y++) {
      for (var x = b.x0; x <= b.x1; x++) {
        var i = (y * W + x) * 4;
        if (data[i + 3] === 0) continue;
        acc[0] += dec[data[i]]; acc[1] += dec[data[i + 1]]; acc[2] += dec[data[i + 2]]; n++;
      }
    }
    return finishSample(acc, n, b, 'shown', side);
  }
  /** Mean of a linear ChimeraFX.Image patch; pixels with alpha 0 are skipped. */
  function sampleLinear(img, u, v, r) {
    var W = img.width, b = patchOf(W, img.height, u, v, r), rgb = img.rgb, al = img.alpha, acc = [0, 0, 0], n = 0;
    for (var y = b.y0; y <= b.y1; y++) {
      for (var x = b.x0; x <= b.x1; x++) {
        var p = y * W + x;
        if (al && !(al[p] > 0)) continue;
        acc[0] += rgb[p * 3]; acc[1] += rgb[p * 3 + 1]; acc[2] += rgb[p * 3 + 2]; n++;
      }
    }
    return finishSample(acc, n, b, 'toolInput', null);
  }
  /** Which image the viewer shows at u (0..1 across the image): Before / After, or the side of the Split divider. */
  function sideAt(u) {
    var mode = S.displayMode();
    if (mode === 'before') return 'before';
    if (mode !== 'split') return 'after';
    var V = UI.viewer;
    return V && typeof V.sideAt === 'function' ? V.sideAt(u) : 'after';
  }

  /**
   * Samples the picture for an eyedropper: { display: [r, g, b], linear: [r, g, b], hex, source,
   * side, x, y, count } (display values may exceed 1 for HDR; hex is clamped), or null (no image,
   * u/v outside 0..1, only transparent pixels, unknown tool).
   *  o.source  'shown' (default): what the viewer displays at that point — the original in Before,
   *            the rendered frame in After, either side of the Split divider (o.side forces one);
   *            'toolInput': the colour arriving at tool o.toolId (R.renderBefore on the preview
   *            proxy, memoized while the look before the tool stays the same, so drags are cheap).
   *  o.u, o.v  image coordinates 0..1; o.radius: preview pixels around the point (default 2: a 5×5
   *            mean, in linear light), the same image area at any zoom and on the half-size draft.
   *  o.snapshot  an R.snapshot() to read 'shown' After pixels from (a drag reads the frame that was
   *            on screen when it started, so edits made by the pick don't feed back).
   */
  R.sample = function (o) {
    o = o || {};
    var P = R.preview;
    if (!P) return null;
    var u = +o.u, v = +o.v;
    if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return null;
    var radius = typeof o.radius === 'number' && o.radius >= 0 ? o.radius : 2;
    if (o.source === 'toolInput') {
      var img = toolInputImage(o.toolId);
      return img ? sampleLinear(img, u, v, radius * img.width / P.width) : null;
    }
    var side = o.side === 'before' || o.side === 'after' ? o.side : sideAt(u);
    var f = o.snapshot || (R.lastFrame ? { data: R.lastFrame.imageData.data, width: R.lastFrame.width, height: R.lastFrame.height } : null);
    if (side === 'before' || !f) return sampleRGBA(P.rgba, P.width, P.height, u, v, radius, 'before');
    return sampleRGBA(f.data, f.width, f.height, u, v, radius * f.width / P.width, 'after');
  };
  /** A copy of the frame on screen ({ data, width, height }) for R.sample's o.snapshot; null before the first frame. */
  R.snapshot = function () {
    var f = R.lastFrame;
    return f && f.imageData ? { data: new Uint8ClampedArray(f.imageData.data), width: f.width, height: f.height } : null;
  };
  /** Drops the memoized tool input (the viewer calls it when an eyedropper ends). */
  R.releaseSamples = function () { inputMemo = null; };

  /** Copies the alpha channel of RGBA buffer `src` into `dst` (same size). */
  function copyAlpha(src, dst) {
    for (var i = 3; i < dst.length; i += 4) dst[i] = src[i];
  }
  R.thumbSize = function () { return R.thumb ? { width: R.thumb.width, height: R.thumb.height } : null; };
  R.thumbOriginal = function () { return R.thumb ? { width: R.thumb.width, height: R.thumb.height, data: R.thumb.rgba } : null; };

  // ---------------------------------------------------------------------------
  // Full-resolution export (standalone browser mode)
  // ---------------------------------------------------------------------------
  R.canExportFull = function () { return !!(R.source && R.source.data); };

  /**
   * Renders the look on the full-resolution source.
   * Returns { promise: Promise<{ width, height, data: Uint8ClampedArray }>, cancel() }.
   * opts.onProgress(fraction, label)
   */
  R.exportFull = function (look, opts) {
    opts = opts || {};
    var cancelled = false;
    function cancelError() { var e = new Error('Export cancelled'); e.cancelled = true; return e; }
    function tick() { return new Promise(function (r) { setTimeout(r, 30); }); }
    var src = R.source;
    var promise;
    if (!src || !src.data) {
      promise = Promise.reject(new Error('The full-resolution image is not available.'));
    } else {
      var lookCopy = S.clone(look);
      var strength = LS.look.encodeStrength(lookCopy);
      promise = tick().then(function () {
        if (cancelled) throw cancelError();
        if (opts.onProgress) opts.onProgress(0, 'Preparing');
        var img = LS.image.fromInterleaved(src.data, src.width, src.height, { components: 4, bitDepth: 8 });
        if (src.opaque) img.alpha = null;
        // In place: passes reading the original and the strength blend before Top re-decode
        // it from the source pixels instead of keeping a float copy.
        return LS.renderAsync(img, lookCopy, {
          quality: 'final', inPlace: true, original: { data: src.data, components: 4, bitDepth: 8 },
          onProgress: function (f, label) { if (opts.onProgress) opts.onProgress(f * 0.92, label); },
          isCancelled: function () { return cancelled; }
        });
      }).then(function (img) {
        if (cancelled) throw cancelError();
        if (opts.onProgress) opts.onProgress(0.93, 'Encoding');
        return tick().then(function () {
          if (cancelled) throw cancelError();
          var out = LS.image.toRGBA8(img, { original: src.data, strength: strength });
          return { width: img.width, height: img.height, data: out };
        });
      });
    }
    return { promise: promise, cancel: function () { cancelled = true; } };
  };
})(window.ChimeraFXUI, window.ChimeraFX);
