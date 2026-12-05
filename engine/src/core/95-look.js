/*
 * ChimeraFX engine — the Look document model (format version 2: stacked passes).
 *
 * {
 *   format: 'chimerafx.look', version: 2,
 *   name: 'Desert Ops', category: '', notes: '',  // category: free text
 *   author: '…',                                   // optional
 *   strength: 1,           // 0..1: opacity of the WHOLE look over the original (Photoshop layer opacity)
 *   passes: [              // bottom -> top; passes[0] is the base
 *     { id: 'p_…', name: 'Base', enabled: true,
 *       opacity: 1,        // 0..1, Photoshop layer-opacity semantics
 *       blend: 'normal',   // K.BLENDS
 *       source: 'original',// 'original' = the untouched image; 'previous' = the composite of every
 *                          // pass below it (ignored for the bottom effective pass)
 *       tools: [ { id, type, stage, enabled, params }, ... ] }   // sorted by stage, never stage 'top'
 *   ],
 *   top: { tools: [ ... ] }// the ONE global Top group (every tool has stage 'top'): runs after all
 *                          // passes are composited, at full strength (see 90-pipeline.js)
 * }
 * The key order above is fixed: normalize(stringify(look)) round-trips to the same text.
 *
 * Version 1 looks ({ ..., strength, tools: [...] }, one chain) and looks saved before the
 * rename (K.LEGACY_FORMATS, K.LEGACY_FILE_EXTS) are read forever: normalize() turns a v1
 * chain into one pass named 'Base' (100% Normal, source 'original') and stamps the current
 * format and version on everything it returns. Its output never has a top-level `tools`.
 *
 * Chain helpers (addTool, insertTool, moveTool, duplicateTool, removeTool, findTool,
 * orderedTools) take a look or a bare chain ({ tools } — a pass or a v1 look). On a look they
 * target passes[0], unless the stage is 'top' (look.top) or opts.passId names a pass; moving
 * a tool into or out of Top moves it between its pass and look.top.
 */
(function (LS) {
  'use strict';
  var U = LS.util;
  var K = LS.look = {};

  K.FORMAT = 'chimerafx.look';
  K.VERSION = 2;
  /** Formats of looks saved by earlier versions (0.1.x). Accepted on import, never written. */
  K.LEGACY_FORMATS = ['gfxr.look'];
  /** True for a format this build reads: the current one, a legacy one, or none (bare JSON with tools[] or passes[]). */
  K.isKnownFormat = function (f) { return !f || f === K.FORMAT || K.LEGACY_FORMATS.indexOf(f) >= 0; };

  /** Look files are saved as .cfxlook; files saved by earlier versions keep opening. */
  K.FILE_EXT = '.cfxlook';
  K.LEGACY_FILE_EXTS = ['.gfxrlook'];

  /** Pass blend modes, bottom-up Photoshop layer math (85-blend.js). */
  K.BLENDS = LS.blend.MODES.slice();
  K.BLEND_LABELS = LS.blend.LABELS;
  /** Pass inputs: the untouched original, or the composite of the passes below. */
  K.SOURCES = ['original', 'previous'];
  /** Most passes a look may have (normalize keeps the bottom 32, with a warning). */
  K.MAX_PASSES = 32;
  // Longest pass name: normalize cuts longer ones (the pass rename field's limit).
  var PASS_NAME_MAX = 60;

  function stageIdx(stage) { var i = LS.STAGE_INDEX[stage]; return i === undefined ? 99 : i; }
  function key64(str) { return U.hashString(str).toString(36) + U.hashString(str + '\u0001').toString(36); }
  function freshId(prefix, used) {
    var id;
    do { id = U.uid(prefix); } while (used && used[id]);
    return id;
  }
  function isLook(x) { return !!x && Array.isArray(x.passes); }
  /** Stable sort by stage index. Returns a new array. */
  function byStage(tools) {
    return (tools || []).filter(Boolean).map(function (t, i) { return { t: t, i: i }; })
      .sort(function (a, b) { return (stageIdx(a.t.stage) - stageIdx(b.t.stage)) || (a.i - b.i); })
      .map(function (x) { return x.t; });
  }
  function isActive(t) {
    if (!t || t.enabled === false) return false;
    var def = LS.getTool(t.type);
    if (!def) return false;
    return !(def.isIdentity && def.isIdentity(LS.params.normalize(def, t.params)));
  }
  /** True if the tool instance is enabled, known and not an identity (it changes the image). */
  K.isActiveTool = isActive;

  // ---------------------------------------------------------------------------
  // Creating looks and passes
  // ---------------------------------------------------------------------------
  /** Effective pass settings (with defaults, so bare chains count as 100% Normal 'original'). */
  K.passOpacity = function (p) { return U.clamp01(U.finite(p && p.opacity, 1)); };
  K.passBlend = function (p) { return p && K.BLENDS.indexOf(p.blend) >= 0 ? p.blend : 'normal'; };
  K.passSource = function (p) { return p && p.source === 'previous' ? 'previous' : 'original'; };

  /** A pass object { id, name, enabled, opacity, blend, source, tools } (key order fixed). props.tools is used as is. */
  K.createPass = function (props) {
    props = props || {};
    return {
      id: typeof props.id === 'string' && props.id ? props.id : U.uid('p'),
      name: typeof props.name === 'string' && props.name ? props.name : 'Pass',
      enabled: props.enabled !== false,
      opacity: K.passOpacity(props),
      blend: K.passBlend(props),
      source: K.passSource(props),
      tools: Array.isArray(props.tools) ? props.tools : []
    };
  };

  /** A new empty look: one 'Base' pass (100% Normal) and an empty Top group. */
  K.create = function (name) {
    return {
      format: K.FORMAT, version: K.VERSION, name: name || 'Untitled Look', category: '', notes: '', strength: 1,
      passes: [K.createPass({ name: 'Base' })],
      top: { tools: [] }
    };
  };

  // ---------------------------------------------------------------------------
  // Reading the structure
  // ---------------------------------------------------------------------------
  /** The passes of a look (bottom -> top). A bare chain ({ tools }) counts as one pass. */
  K.passesOf = function (x) {
    if (!x) return [];
    if (Array.isArray(x.passes)) return x.passes;
    return Array.isArray(x.tools) ? [x] : [];
  };
  /** The chain the helpers target by default: passes[0] of a look, or x itself for a bare chain. */
  K.chainOf = function (x) {
    if (isLook(x)) return x.passes[0] || null;
    return x || null;
  };
  function topList(look) {
    var top = look && look.top;
    if (!top) return [];
    var list = Array.isArray(top) ? top : top.tools;
    return Array.isArray(list) ? list.filter(Boolean) : [];
  }
  /**
   * The Top group's tools in run order: look.top.tools, then any tool with stage 'top' found
   * inside a pass or a bare chain (normalize moves those to look.top).
   */
  K.topTools = function (look) {
    var out = topList(look);
    K.passesOf(look).forEach(function (p) {
      (p.tools || []).forEach(function (t) { if (t && t.stage === 'top') out.push(t); });
    });
    return out;
  };
  /** A pass's (or bare chain's) tools in run order, without Top tools. */
  K.passTools = function (pass) {
    return byStage(pass && pass.tools).filter(function (t) { return t.stage !== 'top'; });
  };
  /**
   * Tools sorted by stage (stable within a stage). Returns a new array. For a look: the tools
   * of passes[0] followed by the Top group (the default chain view); for a bare chain: its tools.
   */
  K.orderedTools = function (x) {
    if (!x) return [];
    if (isLook(x)) {
      var chain = x.passes[0];
      return byStage(((chain && chain.tools) || []).concat(topList(x)));
    }
    return byStage(x.tools);
  };
  /** Every tool of the look: each pass's tools (bottom pass first), then the Top group. */
  K.allTools = function (look) {
    var out = [];
    K.passesOf(look).forEach(function (p) { byStage(p.tools).forEach(function (t) { out.push(t); }); });
    return out.concat(topList(look));
  };

  K.findPass = function (look, id) {
    var ps = K.passesOf(look);
    for (var i = 0; i < ps.length; i++) if (ps[i] && ps[i].id === id) return ps[i];
    return null;
  };
  K.passIndex = function (look, id) {
    var ps = K.passesOf(look);
    for (var i = 0; i < ps.length; i++) if (ps[i] && ps[i].id === id) return i;
    return -1;
  };

  // Where a tool lives: { container (a pass, look.top or a bare chain), pass (null in Top), index }.
  function locate(look, match) {
    if (!look) return null;
    var test = typeof match === 'string' ? function (t) { return t && t.id === match; } : function (t) { return t === match; };
    var ps = K.passesOf(look), i, k;
    for (k = 0; k < ps.length; k++) {
      var tools = ps[k] && ps[k].tools;
      if (Array.isArray(tools)) for (i = 0; i < tools.length; i++) if (test(tools[i])) return { container: ps[k], pass: ps[k], index: i };
    }
    if (isLook(look) && look.top && Array.isArray(look.top.tools)) {
      for (i = 0; i < look.top.tools.length; i++) if (test(look.top.tools[i])) return { container: look.top, pass: null, index: i };
    }
    return null;
  }
  K.findTool = function (look, id) {
    var l = id ? locate(look, id) : null;
    return l ? l.container.tools[l.index] : null;
  };
  /** The pass that holds tool `id` (null when it is in the Top group or not found). */
  K.passOfTool = function (look, id) {
    var l = id ? locate(look, id) : null;
    return l ? l.pass : null;
  };
  /** The object whose `tools` array holds tool `id`: a pass, look.top, or the bare chain itself. */
  K.containerOf = function (look, id) {
    var l = id ? locate(look, id) : null;
    return l ? l.container : null;
  };

  /** Passes that change the image: enabled, opacity > 0 and at least one active (non-Top) tool. */
  K.effectivePasses = function (look) {
    return K.passesOf(look).filter(function (p) {
      if (!p || p.enabled === false || !(K.passOpacity(p) > 0)) return false;
      return (p.tools || []).some(function (t) { return t && t.stage !== 'top' && isActive(t); });
    });
  };
  /**
   * Passes that get a layer of their own when a host applies the look as separate layers
   * (LS.renderLayersAsync): every pass with at least one active (non-Top) tool, whatever its eye
   * and opacity, so a hidden or 0% pass becomes a hidden or 0% layer. K.effectivePasses is the
   * part of them that counts in the composite.
   */
  K.layerPasses = function (look) {
    return K.passesOf(look).filter(function (p) {
      return !!p && (p.tools || []).some(function (t) { return t && t.stage !== 'top' && isActive(t); });
    });
  };
  /**
   * True when the look renders as one plain chain: at most one effective pass, at 100% Normal
   * (the fast path, bit-identical to a version 1 look). Top is handled separately.
   */
  K.isSimple = function (look) {
    var eff = K.effectivePasses(look);
    return eff.length === 0 || (eff.length === 1 && K.passOpacity(eff[0]) >= 1 && K.passBlend(eff[0]) === 'normal');
  };
  /** True if the Top group has a tool that changes the image. */
  K.hasActiveTop = function (look) { return K.topTools(look).some(isActive); };
  /**
   * The strength to encode a rendered look with (LS.image.toInterleaved / toRGBA8). With an
   * active Top group the render already blended toward the original (the flatten step), so 1;
   * otherwise the look's strength, applied at encode time like layer opacity.
   */
  K.encodeStrength = function (look) {
    return K.hasActiveTop(look) ? 1 : U.clamp01(U.finite(look && look.strength, 1));
  };

  /** Number of enabled tools that actually do something (enabled passes and the Top group). */
  K.activeCount = function (look) {
    var n = 0;
    K.passesOf(look).forEach(function (p) {
      if (p && p.enabled !== false) (p.tools || []).forEach(function (t) { if (t && t.stage !== 'top' && isActive(t)) n++; });
    });
    return n + topList(look).filter(isActive).length;
  };

  /** Summary for UI text: { passes, activePasses, tools, topTools, strength, text: '2 passes · 5 tools' }. */
  K.describe = function (look) {
    var passes = K.passesOf(look).length, tools = K.activeCount(look);
    return {
      passes: passes,
      activePasses: K.effectivePasses(look).length,
      tools: tools,
      topTools: K.topTools(look).filter(isActive).length,
      strength: U.clamp01(U.finite(look && look.strength, 1)),
      text: (passes > 1 ? passes + ' passes · ' : '') + tools + (tools === 1 ? ' tool' : ' tools')
    };
  };

  /**
   * Short hash of everything that changes how the look renders: strength, every pass's
   * enabled / opacity / blend / source / tools (with ids: they seed grain) and the Top group.
   * Names and pass ids don't count. Accepts v1 and v2 looks (normalized first), so a v1 look
   * and its v2 form give the same fingerprint. For dedupe and thumbnail cache keys.
   */
  K.fingerprint = function (look) {
    var n = K.normalize(look).look;
    return key64(U.stableStringify({
      s: n.strength,
      p: n.passes.map(function (p) { return [p.enabled, p.opacity, p.blend, p.source, p.tools]; }),
      t: n.top.tools
    }));
  };

  // ---------------------------------------------------------------------------
  // Editing tools
  // ---------------------------------------------------------------------------
  /** Creates a tool instance with normalized params (an unknown or disallowed stage falls back to the default). */
  K.createTool = function (type, stage, params) {
    var def = LS.getTool(type);
    if (!def) throw new Error('Unknown tool type: ' + type);
    var st = stage && LS.stageAllows(def, stage) ? stage : def.defaultStage;
    return { id: U.uid('t'), type: type, stage: st, enabled: true, params: LS.params.normalize(def, params || {}) };
  };

  // The container a tool placed in `stage` goes to (see the header).
  function targetOf(look, stage, opts, from) {
    var t;
    if (!isLook(look)) t = look;
    else if (opts && opts.into) t = opts.into;
    else if (stage === 'top') {
      if (!look.top || typeof look.top !== 'object' || !Array.isArray(look.top.tools)) look.top = { tools: topList(look) };
      t = look.top;
    } else if (opts && opts.passId) {
      t = K.findPass(look, opts.passId);
      if (!t) throw new Error('Unknown pass: ' + opts.passId);
    } else if (from && from !== look.top) t = from; // stays in its own pass
    else {
      if (!look.passes.length) look.passes.push(K.createPass({ name: 'Base' }));
      t = look.passes[0];
    }
    if (!Array.isArray(t.tools)) t.tools = [];
    return t;
  }

  /**
   * Adds a tool. `index` is the position within its stage (default: end of stage).
   * opts.passId: the pass to add to (default passes[0]; stage 'top' always goes to look.top).
   * Returns the new tool instance.
   */
  K.addTool = function (look, type, stage, params, index, opts) {
    var tool = K.createTool(type, stage, params);
    K.insertTool(look, tool, tool.stage, index, opts);
    return tool;
  };

  /**
   * Inserts a tool instance into `stage` at `index` (within the stage), moving it out of
   * wherever it is in the look. Container: look.top for stage 'top'; else opts.passId's pass,
   * else the pass it is already in, else passes[0].
   */
  K.insertTool = function (look, tool, stage, index, opts) {
    var def = LS.getTool(tool.type);
    tool.stage = def ? (LS.stageAllows(def, stage) ? stage : def.defaultStage) : stage;
    var from = locate(look, tool);
    var target = targetOf(look, tool.stage, opts, from && from.container);
    if (from && from.container !== target) from.container.tools = from.container.tools.filter(function (t) { return t !== tool; });
    var si = stageIdx(tool.stage), before = [], same = [], after = [];
    byStage(target.tools).forEach(function (t) {
      if (t === tool) return;
      if (t.stage === tool.stage) same.push(t);
      else (stageIdx(t.stage) < si ? before : after).push(t);
    });
    var at = index === undefined || index === null ? same.length : U.clamp(index | 0, 0, same.length);
    same.splice(at, 0, tool);
    target.tools = before.concat(same, after);
    return tool;
  };

  /** Removes tool `id` from its pass or the Top group. Returns true if it was found. */
  K.removeTool = function (look, id) {
    var l = id ? locate(look, id) : null;
    if (!l) return false;
    l.container.tools = l.container.tools.filter(function (t) { return !t || t.id !== id; });
    return true;
  };

  /**
   * Moves a tool to `stage` at position `index` within that stage. Returns false if the tool
   * may not go there. Moving to 'top' moves it into look.top; moving out of Top puts it in
   * opts.passId's pass (default passes[0]); otherwise it stays in its pass (or opts.passId's).
   */
  K.moveTool = function (look, id, stage, index, opts) {
    var tool = K.findTool(look, id);
    if (!tool) return false;
    var def = LS.getTool(tool.type);
    if (def && !LS.stageAllows(def, stage)) return false;
    K.insertTool(look, tool, stage, index, opts);
    return true;
  };

  /** Duplicates a tool right after itself, in the same pass (or the Top group). Returns the copy. */
  K.duplicateTool = function (look, id) {
    var l = id ? locate(look, id) : null;
    if (!l) return null;
    var tool = l.container.tools[l.index];
    var copy = U.deepClone(tool);
    copy.id = U.uid('t');
    var same = byStage(l.container.tools).filter(function (t) { return t.stage === tool.stage; });
    K.insertTool(look, copy, tool.stage, same.indexOf(tool) + 1, isLook(look) ? { into: l.container } : null);
    return copy;
  };

  // ---------------------------------------------------------------------------
  // Editing passes
  // ---------------------------------------------------------------------------
  function usedIds(look) {
    var used = Object.create(null);
    K.passesOf(look).forEach(function (p) {
      if (p && p.id) used[p.id] = true;
      ((p && p.tools) || []).forEach(function (t) { if (t && t.id) used[t.id] = true; });
    });
    topList(look).forEach(function (t) { if (t.id) used[t.id] = true; });
    return used;
  }
  // Gives `pass` and its tools ids not used in `look` (all new ones when `fresh`).
  function claimIds(look, pass, fresh) {
    var used = usedIds(look);
    if (fresh || !pass.id || used[pass.id]) pass.id = freshId('p', used);
    used[pass.id] = true;
    (pass.tools || []).forEach(function (t) {
      if (fresh || !t.id || used[t.id]) t.id = freshId('t', used);
      used[t.id] = true;
    });
  }

  /** 'Pass N' for a new pass: one more than the pass count or the highest 'Pass N' name. */
  K.nextPassName = function (look) {
    var ps = K.passesOf(look), max = ps.length;
    ps.forEach(function (p) { var m = /^Pass (\d+)$/.exec((p && p.name) || ''); if (m) max = Math.max(max, +m[1]); });
    return 'Pass ' + (max + 1);
  };

  /**
   * Inserts a new pass made from `props` (K.createPass) at `index` (bottom = 0; default: on top).
   * Pass and tool ids are made unique in the look. Returns the pass, or null when the look
   * already has K.MAX_PASSES passes.
   */
  K.addPass = function (look, props, index) {
    if (!isLook(look) || look.passes.length >= K.MAX_PASSES) return null;
    var pass = K.createPass(props);
    pass.tools = byStage(pass.tools);
    claimIds(look, pass, false);
    var at = index === undefined || index === null ? look.passes.length : U.clamp(index | 0, 0, look.passes.length);
    look.passes.splice(at, 0, pass);
    return pass;
  };

  /**
   * The '+' button: an empty pass named 'Pass N' at 50% Normal reading the composite below it
   * (source 'previous'), placed directly above pass `aboveId` (default: on top). Returns it.
   */
  K.addEmptyPass = function (look, aboveId) {
    var i = aboveId ? K.passIndex(look, aboveId) : -1;
    return K.addPass(look, { name: K.nextPassName(look), opacity: 0.5, blend: 'normal', source: 'previous' },
      i >= 0 ? i + 1 : K.passesOf(look).length);
  };

  /** Removes a pass; a look always keeps at least one. Returns true if removed. */
  K.removePass = function (look, id) {
    if (!isLook(look) || look.passes.length <= 1) return false;
    var i = K.passIndex(look, id);
    if (i < 0) return false;
    look.passes.splice(i, 1);
    return true;
  };

  /** Moves a pass so it ends up at `index` (bottom = 0). Returns true if it moved. */
  K.movePass = function (look, id, index) {
    var i = K.passIndex(look, id);
    if (i < 0) return false;
    var to = U.clamp(U.finite(Number(index), i) | 0, 0, look.passes.length - 1);
    if (to === i) return false;
    var p = look.passes.splice(i, 1)[0];
    look.passes.splice(to, 0, p);
    return true;
  };

  /** Copies a pass directly above itself, with fresh pass and tool ids. Returns the copy (null if full). */
  K.duplicatePass = function (look, id) {
    var i = K.passIndex(look, id);
    if (i < 0 || look.passes.length >= K.MAX_PASSES) return null;
    var copy = U.deepClone(look.passes[i]);
    copy.name = (look.passes[i].name || 'Pass') + ' copy';
    claimIds(look, copy, true);
    look.passes.splice(i + 1, 0, copy);
    return copy;
  };

  /**
   * Changes a pass's settings with validation: { name, enabled, opacity (clamped to 0..1),
   * blend (K.BLENDS), source (K.SOURCES) }; invalid values are ignored. Returns the pass or null.
   */
  K.setPass = function (look, id, patch) {
    var p = K.findPass(look, id);
    if (!p || !patch) return null;
    if (typeof patch.name === 'string' && patch.name.trim()) p.name = patch.name.trim();
    if (patch.enabled !== undefined) p.enabled = patch.enabled !== false;
    if (patch.opacity !== undefined) p.opacity = U.clamp01(U.finite(Number(patch.opacity), K.passOpacity(p)));
    if (K.BLENDS.indexOf(patch.blend) >= 0) p.blend = patch.blend;
    if (K.SOURCES.indexOf(patch.source) >= 0) p.source = patch.source;
    return p;
  };

  // Stacked pass names: '<pass> · <look>' in at most PASS_NAME_MAX characters.
  var NAME_SEP = ' · ';
  var MIN_LOOK_PART = 12; // the look part keeps this much (or all of it) before the pass part is cut
  /** The first `n` UTF-16 units of `s` at most, never half a surrogate pair, without trailing white space. */
  function cutText(s, n) {
    if (s.length <= n) return s;
    if (n <= 0) return '';
    return s.slice(0, /[\ud800-\udbff]/.test(s.charAt(n - 1)) ? n - 1 : n).replace(/\s+$/, '');
  }
  /** `s` in at most `n` characters: cut, ending with '…', when longer. */
  function fitText(s, n) { return s.length <= n ? s : cutText(s, n - 1) + '…'; }
  /**
   * part + tag + ' · ' + look in at most PASS_NAME_MAX characters: the look part is shortened
   * first, down to MIN_LOOK_PART characters (or all of a shorter look name), then the pass part.
   * `tag` (' 2', ' 3', … or '') stays whole right after the pass part.
   */
  function stackedName(part, look, tag) {
    var room = PASS_NAME_MAX - NAME_SEP.length - tag.length;
    var lookRoom = Math.max(room - part.length, Math.min(look.length, MIN_LOOK_PART));
    return fitText(part, room - lookRoom) + tag + NAME_SEP + fitText(look, lookRoom);
  }

  /**
   * A saved look (v1 or v2) as new passes to stack into another look, bottom -> top, so that
   * the block adds f = opts.opacity (default 0.5) of the saved look. A deep copy with fresh
   * pass and tool ids of its EFFECTIVE passes only (K.effectivePasses: empty, hidden and 0%
   * passes render nothing and are left out), re-weighted as a whole: with s the saved look's
   * strength and, for the effective passes 1..n (bottom -> top) with opacities a_k, pass k's
   * share in the saved look w_k = a_k * prod_{j>k} (1 - a_j), the new opacities are
   *   b_k = f*s*w_k / (1 - f*s*sum_{j>k} w_j)
   * (sum_{j>k} w_j = 1 - prod_{j>k} (1 - a_j)), so that b_k * prod_{j>k} (1 - b_j) = f*s*w_k:
   * every pass keeps f*s of its share, and one pass gets f*s*a. The products and sums run over
   * the passes above that COVER pass k, the ones that read the original with Normal blend: a
   * pass that reads the passes below ('previous') or blends in another mode works on them
   * instead of hiding them, so it doesn't shrink their share. For passes that read the original
   * with Normal blend, the block over the original renders exactly lerp(original, saved look,
   * f). Once stacked, a 'previous' source or another blend mode acts on everything below it:
   * an approximation. A pass under an opaque Normal pass that reads the original (w_k = 0)
   * shows nowhere in the saved look and is left out. The bottom new pass reads the original;
   * the others keep their blend and source.
   * Top tools: with one pass they join it at their default stages (end of stage), like a
   * Photoshop layer; with several they become a pass of their own on top, 'Top · <look>'
   * (source 'previous', Normal, opacity f), each at the last home stage it allows, so they run
   * in their Top order as far as the stages let them; a look with only Top tools becomes that
   * one pass, named after the look. Names: one pass takes the look's name, several are
   * '<pass> · <look>', each at most 60 characters (what normalize keeps, so a save or reload
   * doesn't cut them): the look part is shortened first, ending with '…', down to 12
   * characters; only then the pass part (also ending with '…'). Names that differ stay
   * different: when a cut makes two the same, the later one gets ' 2' (' 3', …) after its pass
   * part. Returns [] when the saved look changes nothing (no effective pass and no active
   * Top tool).
   */
  K.passesFromLook = function (saved, opts) {
    opts = opts || {};
    var f = U.clamp01(U.finite(opts.opacity, 0.5));
    var n = K.normalize(saved).look;
    var fs = f * n.strength;
    var lookName = n.name || 'Untitled Look';
    // above = prod_{j>k} (1 - a_j) over the passes above k that cover it.
    var eff = K.effectivePasses(n), out = [], above = 1;
    for (var k = eff.length - 1; k >= 0; k--) {
      var a = K.passOpacity(eff[k]), w = a * above;
      if (w > 0) {
        // 1 - fs * (1 - above), written so it stays > 0 whenever w > 0 (even at fs = 1).
        var b = fs * w / ((1 - fs) + fs * above);
        var q = U.deepClone(eff[k]);
        q.opacity = b > 0 && isFinite(b) ? Math.min(1, b) : 0;
        out.unshift(q);
      }
      // Only a Normal pass that reads the original covers what is below it; one at 100% that
      // reads the passes below (a finishing pass) still shows them all.
      if (K.passSource(eff[k]) === 'original' && K.passBlend(eff[k]) === 'normal') above *= 1 - a;
    }
    var tops = n.top.tools, hasTop = tops.some(isActive);
    if (!out.length && !hasTop) return [];
    if (out.length) out[0].source = 'original';
    // late: the last home stage each tool allows (a pass of Top tools keeps their order there).
    function addTops(pass, late) {
      tops.forEach(function (t) {
        var def = LS.getTool(t.type), stage = def ? def.defaultStage : t.stage;
        if (def && late) LS.HOME_STAGES.forEach(function (s) { if ((def.stages || []).indexOf(s) >= 0) stage = s; });
        K.insertTool(pass, U.deepClone(t), stage);
      });
    }
    // '<pass> · <look>' names that differ stay different after the cut (see stackedName).
    var named = Object.create(null), taken = Object.create(null);
    /** A stacked name no other pass of the block has yet (' 2', ' 3'… after the part). */
    function freshName(part) {
      var name = stackedName(part, lookName, ''), k = 1;
      while (taken[name]) name = stackedName(part, lookName, ' ' + (++k));
      taken[name] = true;
      return name;
    }
    function nameFor(part) {
      var full = part + NAME_SEP + lookName;
      if (named[full] === undefined) named[full] = freshName(part);
      return named[full];
    }
    if (out.length === 1) {
      out[0].name = fitText(lookName, PASS_NAME_MAX);
      addTops(out[0], false);
    } else {
      out.forEach(function (p) { p.name = nameFor(p.name); });
      if (hasTop) {
        // The Top group is never "the same pass" as a saved pass that happens to be named 'Top'.
        var top = K.createPass({ name: out.length ? freshName('Top') : fitText(lookName, PASS_NAME_MAX), opacity: f, blend: 'normal', source: 'previous' });
        addTops(top, true);
        out.push(top);
      }
    }
    var used = Object.create(null);
    out.forEach(function (p) {
      p.id = freshId('p', used); used[p.id] = true;
      p.tools.forEach(function (t) { t.id = freshId('t', used); used[t.id] = true; });
    });
    return out;
  };

  /**
   * Inserts pass objects at `index` (bottom = 0; default: on top), making their ids unique in
   * the look. Stops at K.MAX_PASSES. Returns the passes that were inserted.
   */
  K.addPasses = function (look, passes, index) {
    if (!isLook(look)) return [];
    var at = index === undefined || index === null ? look.passes.length : U.clamp(index | 0, 0, look.passes.length);
    var list = (passes || []).slice(0, Math.max(0, K.MAX_PASSES - look.passes.length));
    list.forEach(function (p, i) { claimIds(look, p, false); look.passes.splice(at + i, 0, p); });
    return list;
  };

  /**
   * Drops a saved look onto the stack, all or nothing (like UI.state.addLookAsPass):
   * K.passesFromLook(saved, opts) inserted at `index` with K.addPasses. Returns the new passes
   * (bottom -> top); [] when the saved look changes nothing (or `look` is not a look); null,
   * with nothing inserted, when its passes don't all fit under K.MAX_PASSES.
   */
  K.addLookAsPasses = function (look, saved, index, opts) {
    if (!isLook(look)) return [];
    var passes = K.passesFromLook(saved, opts);
    if (look.passes.length + passes.length > K.MAX_PASSES) return null;
    return K.addPasses(look, passes, index);
  };

  // ---------------------------------------------------------------------------
  // Normalization and serialization
  // ---------------------------------------------------------------------------
  /**
   * Validates / migrates any input (v1, v2, a JSON string) into a clean v2 look; returns
   * { look, warnings }. Unknown tools are dropped, params clamped, stages corrected; a tool
   * with stage 'top' found in a pass moves to look.top and tools in look.top get stage 'top';
   * unknown blend modes become 'normal' (with a warning), unknown sources 'original'; pass and
   * tool ids are unique across the look; at least 1 and at most K.MAX_PASSES passes.
   * Look and pass names are tidied (they end up in titles, toasts, file names and .cube TITLE
   * lines): control characters become a space, the ends are trimmed, look names are cut at
   * 120 characters and pass names at 60 (the rename dialogs' limits), and a blank name falls
   * back to 'Untitled Look' / 'Pass N'.
   */
  K.normalize = function (input) {
    var warnings = [];
    var src = typeof input === 'string' ? JSON.parse(input) : input;
    if (!src || typeof src !== 'object') src = {};
    // '' when blank. A run of control characters (U+0000-U+001F, U+007F) and the spaces around
    // it becomes one space; a cut never leaves half a surrogate pair. Linear in the length.
    function cleanName(v, max) {
      if (typeof v !== 'string') return '';
      var s = v.split(/[\u0000-\u001f\u007f]+/).map(function (part) { return part.trim(); }).filter(Boolean).join(' ');
      if (s.length > max) s = s.slice(0, /[\ud800-\udbff]/.test(s.charAt(max - 1)) ? max - 1 : max).trim();
      return s;
    }
    var look = {
      format: K.FORMAT,
      version: K.VERSION,
      name: cleanName(src.name, 120) || 'Untitled Look',
      category: typeof src.category === 'string' ? src.category : '',
      notes: typeof src.notes === 'string' ? src.notes : ''
    };
    if (src.author) look.author = String(src.author);
    look.strength = U.clamp01(U.finite(src.strength, 1));
    look.passes = [];
    look.top = { tools: [] };

    var used = Object.create(null);
    function claim(id, prefix) {
      var out = typeof id === 'string' && id && !used[id] ? id : freshId(prefix, used);
      used[out] = true;
      return out;
    }
    function tool(t, inTop) {
      if (!t || !t.type) return null;
      var def = LS.getTool(t.type);
      if (!def) { warnings.push('Skipped unknown tool "' + t.type + '"'); return null; }
      var stage = 'top';
      if (!inTop) {
        stage = LS.stageAllows(def, t.stage) ? t.stage : def.defaultStage;
        if (t.stage && stage !== t.stage) warnings.push(def.name + ' moved from ' + t.stage + ' to ' + stage);
      }
      return { id: claim(t.id, 't'), type: t.type, stage: stage, enabled: t.enabled !== false, params: LS.params.normalize(def, t.params || {}) };
    }

    var v2 = Array.isArray(src.passes) && src.passes.length > 0, raw;
    if (v2) raw = src.passes;
    else {
      // Version 1: the chain becomes the 'Base' pass. Its id derives from the tool ids, so
      // normalizing the same v1 look twice gives the same result.
      var v1tools = Array.isArray(src.tools) ? src.tools : [];
      var seed = v1tools.map(function (t) { return (t && t.id) || ''; }).join(',');
      raw = [{ id: 'p_' + U.hashString('base|' + seed).toString(36), name: 'Base', tools: v1tools }];
    }
    if (raw.length > K.MAX_PASSES) {
      warnings.push('Only the first ' + K.MAX_PASSES + ' of ' + raw.length + ' passes were kept');
      raw = raw.slice(0, K.MAX_PASSES);
    }
    var strays = [];
    raw.forEach(function (rp, i) {
      if (!rp || typeof rp !== 'object') return;
      var label = cleanName(rp.name, PASS_NAME_MAX) || 'Pass ' + (i + 1);
      var blend = 'normal';
      if (rp.blend !== undefined && rp.blend !== null) {
        if (K.BLENDS.indexOf(rp.blend) >= 0) blend = rp.blend;
        else warnings.push(label + ': blend mode "' + rp.blend + '" is not supported, using Normal');
      }
      var pass = {
        id: claim(rp.id, 'p'), name: label, enabled: rp.enabled !== false,
        opacity: U.clamp01(U.finite(rp.opacity, 1)), blend: blend,
        source: rp.source === 'previous' ? 'previous' : 'original',
        tools: []
      };
      (Array.isArray(rp.tools) ? rp.tools : []).forEach(function (t) {
        var nt = tool(t, false);
        if (nt) (nt.stage === 'top' ? strays : pass.tools).push(nt);
      });
      pass.tools = byStage(pass.tools);
      look.passes.push(pass);
    });
    var rawTop = src.top && (Array.isArray(src.top) ? src.top : (Array.isArray(src.top.tools) ? src.top.tools : null));
    if (rawTop) rawTop.forEach(function (t) { var nt = tool(t, true); if (nt) look.top.tools.push(nt); });
    strays.forEach(function (t) { look.top.tools.push(t); });
    if (!look.passes.length) look.passes.push(K.createPass({ id: claim(null, 'p'), name: 'Base' }));
    return { look: look, warnings: warnings };
  };

  K.parse = function (json) { return K.normalize(json).look; };
  K.stringify = function (look, pretty) { return JSON.stringify(look, null, pretty === false ? 0 : 2); };
  K.clone = function (look) { return U.deepClone(look); };

  /** Short one-line description of a tool instance (for chips / tooltips). */
  K.toolSummary = function (tool) {
    var def = LS.getTool(tool.type);
    if (!def) return tool.type;
    var p = LS.params.normalize(def, tool.params);
    if (def.summary) { try { return def.summary(p) || ''; } catch (e) { return ''; } }
    var first = def.params.filter(function (s) { return s.type === 'number'; })[0];
    return first ? first.label + ' ' + LS.params.format(first, p[first.key]) : '';
  };
})(globalThis.ChimeraFX);
