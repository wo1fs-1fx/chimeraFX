/*
 * ChimeraFX native bridge — runs inside the host's JavaScript engine (macOS JavaScriptCore
 * in the After Effects effect and cfx-render), right after dist/chimerafx-engine.js.
 *
 * The JS engine stays the one implementation of the look format and the color tools: it
 * reads and normalizes a look, compiles it exactly as the Studio does and bakes every run
 * of color tools into its 3D LUT. The native core then renders the frames: it applies the
 * LUTs, composites the passes, runs Strength, flatten and Top, and runs the spatial tools
 * it has ports for. A spatial tool without a port runs here (runSpatial), on the native
 * image buffers, so every look renders completely.
 *
 *   ChimeraFXNative.inspect(lookText)                  -> JSON { ok, name, describe, warnings, error }
 *   ChimeraFXNative.compile(lookText, w, h, sw, sh, hdr, lutSize) -> JSON plan (below)
 *   ChimeraFXNative.lut(handle, id)                    -> Float32Array (size^3 * 3)
 *   ChimeraFXNative.runSpatial(handle, ref, w, h, rgb, alpha) -> '' or an error message
 *   ChimeraFXNative.release(handle)
 *
 * Plan: { handle, name, kind: 'chain'|'passes', strength, encodeStrength, hdr, lutSize, width,
 *   height, sourceWidth, sourceHeight, warnings, luts: [{ key, size }],
 *   steps (chain) | passes: [{ name, input, blend, opacity, steps }] + tail,
 *   step: { kind: 'color', lut, tools } | { kind: 'flatten', strength, linear }
 *       | { kind: 'spatial', type, name, params, seed, ref, id } }
 */
(function (root) {
  'use strict';
  var LS = root.ChimeraFX;
  if (!LS || !LS.compileLook) throw new Error('The ChimeraFX engine is not loaded');
  var NB = root.ChimeraFXNative = {};
  NB.version = LS.VERSION;

  var lutCache = new LS.LRU(24);   // 'ownKey@size' -> baked LUT, shared by every program
  var programs = {};               // handle -> { refs: [spatial steps], luts: [baked LUTs] }
  var nextHandle = 1;

  function parseLook(text) {
    var data = JSON.parse(String(text));
    if (!data || typeof data !== 'object') throw new Error('Not a ChimeraFX look file');
    if (data.format !== undefined && LS.look.isKnownFormat && !LS.look.isKnownFormat(data.format)) {
      throw new Error('Not a ChimeraFX look file (format "' + String(data.format).slice(0, 40) + '")');
    }
    return LS.look.normalize(data);
  }

  NB.inspect = function (text) {
    try {
      var n = parseLook(text);
      return JSON.stringify({
        ok: true, name: n.look.name, describe: LS.look.describe(n.look),
        warnings: (n.warnings || []).map(String)
      });
    } catch (e) {
      return JSON.stringify({ ok: false, error: String(e && e.message || e) });
    }
  };

  NB.compile = function (text, w, h, sw, sh, hdr, lutSize) {
    var n = parseLook(text), look = n.look;
    var ctx = LS.makeContext(w, h, {
      quality: 'final', sourceWidth: sw || w, sourceHeight: sh || h, hdr: !!hdr, lutSize: lutSize || undefined
    });
    var prog = LS.compileLook(look, ctx);
    var handle = nextHandle++;
    var entry = { refs: [], luts: [] }, lutIds = {};

    function stepsOf(steps) {
      return steps.map(function (st) {
        if (st.kind === 'color') {
          var key = st.ownKey + '@' + ctx.lutSize;
          var lut = lutCache.get(key);
          if (!lut) { lut = LS.lut.bake(st.fns, ctx.lutSize); lutCache.set(key, lut); }
          var id = lutIds[key];
          if (id === undefined) { id = lutIds[key] = entry.luts.length; entry.luts.push({ key: key, lut: lut }); }
          return { kind: 'color', lut: id, tools: st.tools.map(function (t) { return t.type; }) };
        }
        if (st.kind === 'flatten') return { kind: 'flatten', strength: st.strength, linear: !!st.linear };
        var ref = entry.refs.length;
        entry.refs.push(st);
        return {
          kind: 'spatial', type: st.def.type, name: st.def.name, params: st.params,
          seed: st.ctx.seed, ref: ref, id: (st.tool && st.tool.id) || null
        };
      });
    }

    var plan = {
      handle: handle, name: look.name, kind: prog.kind,
      strength: prog.strength, encodeStrength: LS.look.encodeStrength(look),
      hdr: !!ctx.hdr, lutSize: ctx.lutSize, width: w, height: h,
      sourceWidth: ctx.sourceWidth, sourceHeight: ctx.sourceHeight,
      warnings: (n.warnings || []).map(String)
    };
    if (prog.kind === 'chain') plan.steps = stepsOf(prog.steps);
    else {
      plan.passes = prog.passes.map(function (it) {
        return { name: it.name, input: it.input, blend: it.blend, opacity: it.opacity, steps: stepsOf(it.program.steps) };
      });
      plan.tail = stepsOf(prog.tail.steps);
    }
    plan.luts = entry.luts.map(function (l) { return { key: l.key, size: l.lut.size }; });
    programs[handle] = entry;
    return JSON.stringify(plan);
  };

  NB.lut = function (handle, id) {
    var entry = programs[handle];
    if (!entry || !entry.luts[id]) throw new Error('No LUT ' + id + ' in program ' + handle);
    return entry.luts[id].lut.data;
  };

  /**
   * Runs spatial step `ref` of program `handle` on the native buffers (zero-copy Float32Arrays
   * of w*h*3 linear RGB and w*h alpha, or null). Tools may replace img.rgb / img.alpha with
   * new arrays: the results are copied back.
   */
  NB.runSpatial = function (handle, ref, w, h, rgb, alpha) {
    var entry = programs[handle], st = entry && entry.refs[ref];
    if (!st) return 'No step ' + ref + ' in program ' + handle;
    var img = new LS.Image(w, h, rgb, alpha || null);
    st.def.spatial(img, st.params, st.ctx);
    if (img.rgb !== rgb) {
      if (!img.rgb || img.rgb.length !== rgb.length) return st.def.name + ' returned an image of another size';
      rgb.set(img.rgb);
    }
    if (alpha && img.alpha !== alpha) {
      if (img.alpha && img.alpha.length === alpha.length) alpha.set(img.alpha);
      else if (!img.alpha) alpha.fill(1);
    }
    return '';
  };

  NB.release = function (handle) { delete programs[handle]; };
})(globalThis);
