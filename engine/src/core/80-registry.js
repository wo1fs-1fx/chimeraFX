/*
 * ChimeraFX engine — stages, tool registry and parameter schemas.
 *
 * A look's passes are chains of tool instances placed in five "home" stages that
 * follow light from the scene to the final print:
 *   Subject -> Matte -> Lens -> Camera -> Post
 * plus a sixth stage, Top (`any: true`), that takes ANY tool: the look's one
 * global Top group, applied last on the finished look at full strength (see
 * 95-look.js and 90-pipeline.js).
 *
 * Whether a tool may sit in a stage is answered by LS.stageAllows(def, stage)
 * (home stages from def.stages, plus every `any` stage); LS.allowedStages(def)
 * lists them. def.stages keeps meaning "home stages" and never contains 'top'.
 *
 * Tool definition contract (see docs/ENGINE.md for the full spec):
 * {
 *   type: 'exposure',              // unique id, lowerCamelCase
 *   name: 'Exposure',              // UI label
 *   group: 'Light',                // tool-library group (UI)
 *   stages: ['subject', 'camera', 'post'],   // home stages (where it may be placed besides Top)
 *   defaultStage: 'subject',
 *   description: 'One sentence for tooltips.',
 *   icon: 'sun',                   // icon key the UI understands (optional)
 *   params: [ ParamSpec, ... ],
 *   // exactly one of:
 *   color(params, ctx) -> fn(c)    // pure per-pixel op on linear RGB c=[r,g,b] (mutate in place). LUT-baked.
 *   spatial(img, params, ctx)      // anything that needs neighbours/position; mutates img (LS.Image) in place
 *   // optional:
 *   isIdentity(params) -> bool     // true when the tool would do nothing (skipped)
 *   summary(params) -> string      // short text for the chain chip, e.g. "+0.5 stops"
 *   upgrade(raw) -> raw            // maps params saved by an older build (a key replaced by
 *                                  // others) to the current keys, before LS.params.normalize
 * }
 *
 * ParamSpec: { key, label, type, default, min, max, step, unit, options, hint, advanced, showIf, gradient }
 *   type: 'number' | 'bool' | 'choice' | 'color' (hex) | 'wheel' ({angle, amount})
 *         | 'curve' ({master,r,g,b} point lists) | 'point' ({x,y} 0..1) | 'lut' (packed cube) | 'text'
 *   showIf: { key, equals | notEquals | in: [...] }  (UI hint only)
 *   gradient: ['#hex', ...]  a number slider's track, the colors spread evenly from min to max (UI hint only)
 */
(function (LS) {
  'use strict';
  var U = LS.util;

  LS.STAGES = [
    { id: 'subject', label: 'Subject', description: 'The scene itself: exposure, color and contrast of what is in front of the camera.' },
    { id: 'matte', label: 'Matte', description: 'Filters in front of the lens: gradients, photo filters, diffusion and haze.' },
    { id: 'lens', label: 'Lens', description: 'Optical character: vignetting, edge softness, distortion and aberration.' },
    { id: 'camera', label: 'Camera', description: 'The capture medium: film stock, grain, streaks and shutter effects.' },
    { id: 'post', label: 'Post', description: 'Finishing: color grading, LUTs, print emulation and letterbox.' },
    { id: 'top', label: 'Top', any: true, description: 'Above everything else: takes any tool and applies it last, on the finished look, at full strength.' }
  ];
  LS.STAGE_INDEX = {};
  LS.STAGES.forEach(function (s, i) { LS.STAGE_INDEX[s.id] = i; });
  /** The regular stages a tool can call home (every stage except the `any` ones), in chain order. */
  LS.HOME_STAGES = LS.STAGES.filter(function (s) { return !s.any; }).map(function (s) { return s.id; });

  /** True if a tool with definition `def` may be placed in `stage`: one of its home stages, or an `any` stage (Top). */
  LS.stageAllows = function (def, stage) {
    var i = LS.STAGE_INDEX[stage];
    if (!def || i === undefined) return false;
    return LS.STAGES[i].any === true || (def.stages || []).indexOf(stage) >= 0;
  };
  /** Every stage `def` may be placed in: its home stages (def.stages, default first), then the `any` stages. */
  LS.allowedStages = function (def) {
    var home = (def && def.stages) || [];
    return home.concat(LS.STAGES.filter(function (s) { return s.any && home.indexOf(s.id) < 0; }).map(function (s) { return s.id; }));
  };

  var tools = Object.create(null);
  var order = [];

  function validParamType(t) {
    return ['number', 'bool', 'choice', 'color', 'wheel', 'curve', 'point', 'lut', 'text'].indexOf(t) >= 0;
  }

  LS.registerTool = function (def) {
    if (!def || !def.type) throw new Error('registerTool: missing type');
    if (!def.color === !def.spatial) throw new Error('registerTool(' + def.type + '): define exactly one of color() or spatial()');
    def.params = def.params || [];
    def.params.forEach(function (p) {
      if (!p.key || !validParamType(p.type)) throw new Error('registerTool(' + def.type + '): bad param ' + JSON.stringify(p));
    });
    // Home stages only: Top ('any') takes every tool anyway, and no tool defaults to it.
    def.stages = (def.stages && def.stages.length ? def.stages : LS.HOME_STAGES)
      .filter(function (s) { return LS.HOME_STAGES.indexOf(s) >= 0; });
    if (!def.stages.length) def.stages = LS.HOME_STAGES.slice();
    def.defaultStage = def.defaultStage && def.stages.indexOf(def.defaultStage) >= 0 ? def.defaultStage : def.stages[0];
    def.kind = def.color ? 'color' : 'spatial';
    def.name = def.name || def.type;
    def.group = def.group || 'Other';
    if (!(def.type in tools)) order.push(def.type);
    tools[def.type] = def;
    return def;
  };

  LS.getTool = function (type) { return tools[type] || null; };
  LS.listTools = function () { return order.map(function (t) { return tools[t]; }); };
  /** Tools that may be placed in `stage` (every tool for Top). */
  LS.toolsForStage = function (stage) {
    return LS.listTools().filter(function (d) { return LS.stageAllows(d, stage); });
  };

  var P = LS.params = {};

  function defaultFor(spec) {
    var d = spec.default;
    switch (spec.type) {
      case 'number': return U.finite(d, U.finite(spec.min, 0));
      case 'bool': return !!d;
      case 'choice': return d !== undefined ? d : (spec.options && spec.options.length ? spec.options[0].value : null);
      case 'color': return typeof d === 'string' ? d : '#808080';
      case 'wheel': return { angle: U.finite(d && d.angle, 0), amount: U.finite(d && d.amount, 0) };
      case 'curve': return U.deepClone(d) || { master: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] };
      case 'point': return { x: U.finite(d && d.x, 0.5), y: U.finite(d && d.y, 0.5) };
      case 'lut': return d || null;
      case 'text': return d === undefined ? '' : String(d);
    }
    return d;
  }

  P.defaults = function (def) {
    var out = {};
    def.params.forEach(function (spec) { out[spec.key] = defaultFor(spec); });
    return out;
  };

  function normalizeValue(spec, v) {
    if (v === undefined || v === null) return defaultFor(spec);
    switch (spec.type) {
      case 'number': {
        var n = Number(v);
        if (!isFinite(n)) return defaultFor(spec);
        if (typeof spec.min === 'number') n = Math.max(spec.min, n);
        if (typeof spec.max === 'number') n = Math.min(spec.max, n);
        return n;
      }
      case 'bool': return !!v;
      case 'choice': {
        if (!spec.options) return v;
        for (var i = 0; i < spec.options.length; i++) if (spec.options[i].value === v) return v;
        return defaultFor(spec);
      }
      case 'color': return /^#?[0-9a-fA-F]{6}$/.test(String(v)) ? (String(v).charAt(0) === '#' ? String(v) : '#' + v).toLowerCase() : defaultFor(spec);
      case 'wheel': return { angle: U.wrapDeg(U.finite(v.angle, 0)), amount: U.clamp(U.finite(v.amount, 0), 0, 1) };
      case 'curve': {
        var d = defaultFor(spec), out = {};
        ['master', 'r', 'g', 'b'].forEach(function (ch) {
          out[ch] = Array.isArray(v[ch]) ? LS.curves.sanitize(v[ch]) : d[ch] || [[0, 0], [1, 1]];
        });
        return out;
      }
      case 'point': return { x: U.clamp(U.finite(v.x, 0.5), -0.5, 1.5), y: U.clamp(U.finite(v.y, 0.5), -0.5, 1.5) };
      case 'lut': return v;
      case 'text': return String(v);
    }
    return v;
  }

  /** Returns a complete, range-checked params object for `def`. */
  P.normalize = function (def, params) {
    var out = {};
    params = params || {};
    if (typeof def.upgrade === 'function') params = def.upgrade(params) || params;
    def.params.forEach(function (spec) { out[spec.key] = normalizeValue(spec, params[spec.key]); });
    return out;
  };

  /** Human-readable value for a number param (used by UI + summaries). */
  P.format = function (spec, v) {
    if (spec.type !== 'number') return String(v);
    var dec = spec.step >= 1 ? 0 : (spec.step >= 0.1 ? 1 : 2);
    var s = Number(v).toFixed(dec);
    if (spec.unit === 'stops' && v > 0) s = '+' + s;
    return s + (spec.unit && spec.unit !== 'x' ? (spec.unit === '%' || spec.unit === '°' ? '' : ' ') + spec.unit : '');
  };
})(globalThis.ChimeraFX);
