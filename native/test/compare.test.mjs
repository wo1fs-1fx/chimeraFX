// The native core against the JavaScript engine: every look is rendered on the same frames
// by the engine in Node (the reference, as the Photoshop plugin renders) and by cfx-render
// (native LUTs, compositing, Strength/Top and the native spatial tools: grain, vignette and
// the blur family; the other spatial tools in the engine inside JavaScriptCore). Frames are
// 8/16/32-bit, with alpha, above-white values and After Effects' premultiplied ARGB layout.
// Pass: at most 2 code values (8-bit scale). A second test runs the native LS.blur port on
// raw buffers and compares it with the engine's bit for bit.
//
//   npm run native:test        (builds native/ first)
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CLI, LS, cliBuilt, diff, jsRender, makeFrame, makeLook, readRaw, referenceLooks, runBatch, toStraightRGBA, tool, writeRaw
} from './lib.mjs';

const TOLERANCE = 2;
const skip = !cliBuilt() && 'native/build/cfx-render is not built (npm run native:build)';

// --- frames ---------------------------------------------------------------------------------
const FRAMES = {
  rgba8: makeFrame(320, 180, { depth: 8 }),
  odd8a: makeFrame(257, 143, { depth: 8, alpha: true }),
  rgba16: makeFrame(320, 180, { depth: 16 }),
  lin32a: makeFrame(320, 180, { depth: 32, linear: true, alpha: true }),
  // After Effects' layout: ARGB, straight alpha, 16-bit full scale 32768, display-encoded floats.
  ae8a: makeFrame(320, 180, { depth: 8, argb: true, alpha: true }),
  ae16a: makeFrame(240, 135, { depth: 16, argb: true, alpha: true }),
  ae32a: makeFrame(288, 162, { depth: 32, argb: true, alpha: true }),
  // Premultiplied ARGB (other hosts): opaque 8-bit, and 32-bit with alpha.
  pm8: makeFrame(320, 180, { depth: 8, argb: true, premultiplied: true }),
  pm32a: makeFrame(288, 162, { depth: 32, argb: true, premultiplied: true, alpha: true }),
};
const ALL = Object.keys(FRAMES);

// --- looks ----------------------------------------------------------------------------------
const P = (tools, props) => ({ tools, ...props });
const grainVignette = [
  ['Grain default', [tool('grain', 'camera')]],
  ['Grain coarse color', [tool('grain', 'camera', { amount: 0.6, size: 6, color: 0.7, response: 'flat' })]],
  ['Grain fine shadows', [tool('grain', 'post', { amount: 0.9, size: 0.5, color: 0, response: 'shadows' })]],
  ['Grain mid highlights', [tool('grain', 'post', { amount: 0.4, size: 3, color: 0.3, response: 'highlights' })]],
  ['Vignette default', [tool('vignette', 'lens')]],
  ['Vignette tinted off-center', [tool('vignette', 'lens', { amount: -2.5, size: 0.5, softness: 1.2, roundness: 0.9, center: { x: 0.3, y: 0.6 }, color: '#2a1408' })]],
  ['Vignette bright glow', [tool('vignette', 'post', { amount: 1.5, size: 0.9, softness: 0.3, roundness: 0, color: '#ffcc88' })]],
].map(([name, tools]) => ({ name, look: makeLook({ name, passes: [P(tools)] }), frames: ALL }));

// The blur family (milestone 2): every native port with parameter variants that reach its
// different code paths (pyramid levels, splatting grids, guided-filter grids, level ladders).
const blurFamily = [
  ['Glow default', [tool('glow', 'matte')]],
  ['Glow wide white', [tool('glow', 'lens', { threshold: 0.3, knee: 0.4, intensity: 1.5, size: 0.2, tint: '#ffffff' })]],
  ['Glow tight hard', [tool('glow', 'post', { threshold: 0.85, knee: 0, intensity: 3, size: 0.005, tint: '#ff8040' })]],
  ['Diffusion default', [tool('diffusion', 'matte')]],
  ['Diffusion black mist', [tool('diffusion', 'matte', { mode: 'black', strength: 0.8, size: 0.12, highlights: 0.2, tint: '#a0c0ff' })]],
  ['Diffusion soft', [tool('diffusion', 'matte', { mode: 'soft', strength: 1, size: 0.004, highlights: 1 })]],
  ['Halation default', [tool('halation', 'camera')]],
  ['Halation wide', [tool('halation', 'lens', { threshold: 0.4, size: 0.08, intensity: 2.5, tint: '#ff7a1a' })]],
  ['Clarity', [tool('clarity', 'subject', { amount: 0.6 })]],
  ['Clarity negative', [tool('clarity', 'post', { amount: -0.8, radius: 0.08, midtones: 0.2 })]],
  ['Clarity fine', [tool('clarity', 'subject', { amount: 1, radius: 0.002, midtones: 0 })]],
  ['Skin smoothing', [tool('skinSmooth', 'subject', { amount: 0.8 })]],
  ['Skin smoothing wide', [tool('skinSmooth', 'subject', { amount: 1, detail: 0.02, range: 2 })]],
  ['Sharpen default', [tool('sharpen', 'post')]],
  ['Sharpen strong', [tool('sharpen', 'post', { amount: 2, radius: 3, threshold: 0 })]],
  ['Sharpen fine', [tool('sharpen', 'post', { amount: 1.2, radius: 0.3, threshold: 0.05 })]],
  ['Edge softness', [tool('edgeSoftness', 'lens', { amount: 0.02 })]],
  ['Edge softness off-center', [tool('edgeSoftness', 'lens', { amount: 0.05, size: 0.3, softness: 1.2, roundness: 1, center: { x: 0.3, y: 0.6 } })]],
  ['Swing-tilt default', [tool('swingTilt', 'lens')]],
  ['Swing-tilt angled', [tool('swingTilt', 'lens', { angle: 30, focus: 0.05, falloff: 0.5, blur: 0.04, center: { x: 0.6, y: 0.4 } })]],
].map(([name, tools]) => ({ name, look: makeLook({ name, passes: [P(tools)] }), frames: ALL, native: true }));
blurFamily.push(
  {
    name: 'Blur family stack',
    look: makeLook({
      name: 'Blur family stack', strength: 0.75,
      passes: [
        P([tool('glow', 'matte', { threshold: 0.55 }), tool('clarity', 'subject', { amount: 0.4 }), tool('grain', 'camera', { amount: 0.2 })], { name: 'Base' }),
        P([tool('diffusion', 'matte', { strength: 0.6 }), tool('sharpen', 'post', { amount: 0.8 })], { opacity: 0.6, blend: 'softLight', source: 'previous' }),
        P([tool('skinSmooth', 'subject', { amount: 0.9 }), tool('swingTilt', 'lens', { blur: 0.03 })], { opacity: 0.4, blend: 'screen' }),
      ],
      top: [tool('halation', 'post', { intensity: 1.5 }), tool('edgeSoftness', 'post', { amount: 0.015 }), tool('vignette', 'post', { amount: -1 })],
    }),
    frames: ALL, native: true,
  },
  {
    name: 'Finishing chain',
    look: makeLook({ name: 'Finishing chain', strength: 0.9, passes: [P([
      tool('exposure', 'subject', { stops: 0.3 }), tool('contrast', 'subject', { amount: 0.2 }), tool('clarity', 'subject', { amount: 0.5 }),
      tool('halation', 'camera', { threshold: 0.7 }), tool('diffusion', 'matte', { mode: 'black' }), tool('tealOrange', 'post', { amount: 0.5 }),
      tool('sharpen', 'post', { amount: 0.7 }), tool('grain', 'camera', { amount: 0.3 }),
    ])] }),
    frames: ALL, native: true,
  },
);

const colorAndNative = [
  {
    name: 'Graded chain',
    look: makeLook({ name: 'Graded chain', strength: 0.85, passes: [P([
      tool('exposure', 'subject', { stops: 0.4 }), tool('contrast', 'subject', { amount: 0.3 }),
      tool('vignette', 'lens', { amount: -1.4 }), tool('filmStock', 'camera', { stock: 'tungsten500' }),
      tool('grain', 'camera', { amount: 0.35 }), tool('tealOrange', 'post', { amount: 0.6 }),
      tool('lut', 'post', { lut: LS.lutLibrary.ref('teal-dusk') }), tool('fade', 'post', { lift: 0.06 }),
    ])] }),
    frames: ALL,
  },
  {
    name: 'Stacked passes',
    look: makeLook({ name: 'Stacked passes', strength: 0.9, passes: [
      P([tool('exposure', 'subject', { stops: -0.3 }), tool('grain', 'camera', { amount: 0.2 })], { name: 'Base' }),
      P([tool('tealOrange', 'post', { amount: 0.8 }), tool('vignette', 'post', { amount: -2 })], { opacity: 0.5, blend: 'softLight', source: 'previous' }),
      P([tool('blackWhite', 'post', { filter: 'red' }), tool('grain', 'post', { amount: 0.5, size: 2.5 })], { opacity: 0.4, source: 'original' }),
    ] }),
    frames: ALL,
  },
  {
    name: 'Every blend mode',
    look: makeLook({ name: 'Every blend mode', passes: [
      P([tool('saturation', 'subject', { saturation: 1.3 })]),
      P([tool('warmCool', 'subject', { temperature: 40 })], { blend: 'multiply', opacity: 0.6, source: 'previous' }),
      P([tool('exposure', 'subject', { stops: 1 })], { blend: 'screen', opacity: 0.5 }),
      P([tool('contrast', 'subject', { amount: 0.5 }), tool('vignette', 'lens')], { blend: 'overlay', opacity: 0.7, source: 'previous' }),
      P([tool('splitTone', 'post')], { blend: 'softLight', opacity: 0.8 }),
      P([tool('blackWhite', 'post'), tool('grain', 'camera', { amount: 0.8 })], { blend: 'luminosity', opacity: 0.45, source: 'previous' }),
      P([tool('duotone', 'post')], { blend: 'color', opacity: 0.35 }),
    ] }),
    frames: ALL,
  },
  {
    name: 'Top and strength',
    look: makeLook({
      name: 'Top and strength', strength: 0.6,
      passes: [P([tool('bleachBypass', 'post'), tool('grain', 'camera', { amount: 0.3 })]), P([tool('fog', 'matte', { amount: 0.4 })], { opacity: 0.5 })],
      top: [tool('vignette', 'post', { amount: -1.8 }), tool('saturation', 'post', { saturation: 0.7 }), tool('grain', 'post', { amount: 0.25, size: 1 })],
    }),
    frames: ALL,
  },
  {
    name: 'Top on one pass',
    look: makeLook({ name: 'Top on one pass', strength: 0.5, passes: [P([tool('threeWay', 'post', { shadows: { angle: 200, amount: 0.3 } })])], top: [tool('grain', 'post'), tool('curves', 'post')] }),
    frames: ALL,
  },
  {
    name: 'Built-in LUTs',
    look: makeLook({ name: 'Built-in LUTs', passes: [P([
      tool('lut', 'subject', { lut: LS.lutLibrary.ref('slog3-sgamut3cine-709') }),
      tool('lut', 'post', { lut: LS.lutLibrary.ref('mono-red'), strength: 0.5 }),
      tool('grain', 'camera', { amount: 0.2 }),
    ])] }),
    frames: ['rgba8', 'rgba16', 'lin32a'],
  },
  {
    name: 'Spatial tools in the engine',
    look: makeLook({ name: 'Spatial tools in the engine', passes: [P([
      tool('glow', 'lens', { threshold: 0.6, intensity: 1 }), tool('lensDistortion', 'lens', { amount: 0.4 }),
      tool('chromaticAberration', 'lens', { amount: 0.6 }), tool('grain', 'camera'), tool('letterbox', 'post'),
    ])] }),
    frames: ALL,
  },
];

const references = referenceLooks().map((look) => ({ name: look.name, look, frames: ['rgba8'], reference: true }));
// A few reference looks at every depth too.
for (const r of references.filter((_, i) => i % 8 === 3)) r.frames = ['rgba8', 'rgba16', 'lin32a', 'ae16a', 'pm32a'];

const CASES = [...grainVignette, ...blurFamily, ...colorAndNative, ...references];
// Extra jobs: a reduced-resolution render (After Effects at half resolution) and a strength
// multiplier (the effect's Strength slider), and the JS-only path for the native tools.
const EXTRA = [
  { name: 'Graded chain · half resolution', from: 'Graded chain', frame: 'rgba8', sourceWidth: 640, sourceHeight: 360 },
  { name: 'Stacked passes · strength 0.5', from: 'Stacked passes', frame: 'rgba16', strength: 0.5 },
  { name: 'Grain coarse color · JS only', from: 'Grain coarse color', frame: 'rgba8', jsOnly: true },
  { name: 'Vignette tinted off-center · JS only', from: 'Vignette tinted off-center', frame: 'lin32a', jsOnly: true },
  // The blur family at reduced resolution (sizes follow the source, sharpen matches its
  // response, the variable blurs keep the source's level ladder), and once in the engine.
  ...[
    'Glow wide white', 'Diffusion black mist', 'Halation wide', 'Clarity negative', 'Skin smoothing wide', 'Sharpen default',
    'Sharpen strong', 'Edge softness off-center', 'Swing-tilt angled',
  ].map((from) => ({ name: from + ' · half resolution', from, frame: 'rgba8', sourceWidth: 640, sourceHeight: 360, native: true })),
  { name: 'Blur family stack · third resolution', from: 'Blur family stack', frame: 'lin32a', sourceWidth: 960, sourceHeight: 540, native: true },
  { name: 'Clarity fine · half resolution', from: 'Clarity fine', frame: 'odd8a', sourceWidth: 514, sourceHeight: 286, native: true },
  { name: 'Glow default · JS only', from: 'Glow default', frame: 'lin32a', jsOnly: true },
];
// Spatial tools that must run natively (a look marked native: true may use no others).
const NATIVE_TOOLS = ['grain', 'vignette', 'glow', 'diffusion', 'halation', 'clarity', 'skinSmooth', 'sharpen', 'edgeSoftness', 'swingTilt'];

test('native core matches the JavaScript engine', { skip, timeout: 600000 }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cfx-native-'));
  try {
    for (const [k, f] of Object.entries(FRAMES)) writeRaw(join(dir, k + '.cfxraw'), f);
    const jobs = [], expect = [];
    const lookFile = {};
    CASES.forEach((c, i) => {
      lookFile[c.name] = join(dir, 'look' + i + '.cfxlook');
      writeFileSync(lookFile[c.name], LS.look.stringify(c.look));
      for (const fr of c.frames) {
        const out = join(dir, `out${jobs.length}.cfxraw`);
        jobs.push({ look: lookFile[c.name], in: join(dir, fr + '.cfxraw'), out });
        expect.push({ name: c.name, frame: fr, look: c.look, out, native: !!c.native });
      }
    });
    for (const e of EXTRA) {
      const c = CASES.find((x) => x.name === e.from);
      const out = join(dir, `out${jobs.length}.cfxraw`);
      jobs.push({ look: lookFile[c.name], in: join(dir, e.frame + '.cfxraw'), out, strength: e.strength, jsOnly: !!e.jsOnly,
        sourceWidth: e.sourceWidth, sourceHeight: e.sourceHeight });
      expect.push({ name: e.name, frame: e.frame, look: c.look, out, native: !!e.native,
        opts: { strength: e.strength, sourceWidth: e.sourceWidth, sourceHeight: e.sourceHeight } });
    }
    {
      // Control: the grain look with another tool id (so another seed) must NOT match.
      const c = CASES.find((x) => x.name === 'Grain default');
      const other = JSON.parse(JSON.stringify(c.look));
      other.passes[0].tools[0].id = 't_other_seed';
      const path = join(dir, 'other-seed.cfxlook');
      writeFileSync(path, LS.look.stringify(other));
      const out = join(dir, `out${jobs.length}.cfxraw`);
      jobs.push({ look: path, in: join(dir, 'rgba8.cfxraw'), out });
      expect.push({ name: 'Grain default · other seed (control)', frame: 'rgba8', look: c.look, out, mustDiffer: true });
    }
    writeFileSync(join(dir, 'jobs.json'), JSON.stringify(jobs));

    const reports = runBatch(join(dir, 'jobs.json'));
    assert.equal(reports.length, jobs.length, 'one report per job');

    const rows = [], failures = [];
    let worst = 0, nativeMs = 0, jsMs = 0;
    expect.forEach((e, i) => {
      const rep = reports[i];
      if (!rep.ok) { failures.push(`${e.name} [${e.frame}]: ${rep.error}`); return; }
      const frame = FRAMES[e.frame];
      const straight = toStraightRGBA(frame);
      const t0 = performance.now();
      const ref = jsRender(e.look, straight, e.opts);
      jsMs += performance.now() - t0;
      nativeMs += rep.renderMs;
      const got = readRaw(e.out);
      const d = diff(got.data, ref, frame, { argb: frame.argb, premultiplyB: frame.premultiplied });
      // The look must visibly change the frame, or matching it would prove nothing.
      const effect = diff(straight.data, ref, straight);
      if (!(effect.max >= 3)) failures.push(`${e.name} [${e.frame}]: the look barely changes the test frame (max ${effect.max.toFixed(2)})`);
      const jsSteps = rep.steps.filter((s) => !s.native).map((s) => s.label);
      // Ported tools must actually run natively, or the comparison would test the engine twice.
      if (e.native && jsSteps.length) failures.push(`${e.name} [${e.frame}]: ran in the engine: ${jsSteps.join(', ')}`);
      if (e.mustDiffer) {
        // A deliberately different render: the comparison has to catch it.
        if (!(d.max > TOLERANCE)) failures.push(`${e.name}: a render with another grain seed was not told apart (max ${d.max.toFixed(2)})`);
        return;
      }
      rows.push({ name: e.name, frame: e.frame, max: d.max, mean: d.mean, over1: d.over1, js: jsSteps.length, effect: effect.max, native: e.native });
      worst = Math.max(worst, d.max);
      if (!(d.max <= TOLERANCE)) failures.push(`${e.name} [${e.frame}]: max ${d.max.toFixed(2)} at ${JSON.stringify(d.at)}, mean ${d.mean.toFixed(4)}, ${d.over1} values over 1`);
    });

    const toolNames = new Set(NATIVE_TOOLS.map((t) => LS.getTool(t).name));
    const nativeSteps = reports.reduce((n, r) => n + (r.steps || []).filter((s) => s.native && toolNames.has(s.label.replace(/^.* · /, ''))).length, 0);
    const blurRows = rows.filter((r) => r.native);
    t.diagnostic(`${rows.length} renders, worst difference ${worst.toFixed(2)} code values; ` +
      `${rows.filter((r) => r.max === 0).length} identical; ${nativeSteps} native spatial-tool steps`);
    t.diagnostic(`blur family: ${blurRows.length} renders, ${blurRows.filter((r) => r.max === 0).length} identical, worst ` +
      `${Math.max(0, ...blurRows.map((r) => r.max)).toFixed(2)} code values`);
    t.diagnostic(`render time: native ${nativeMs.toFixed(0)} ms, JS reference ${jsMs.toFixed(0)} ms (small frames; LUT bakes not included)`);
    for (const r of rows.filter((x) => x.max > 0).sort((a, b) => b.max - a.max).slice(0, 12)) {
      t.diagnostic(`  ${r.name} [${r.frame}]: max ${r.max.toFixed(2)}, mean ${r.mean.toFixed(4)}, over 1: ${r.over1}`);
    }
    assert.deepEqual(failures, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reports a look it cannot read instead of crashing', { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfx-native-'));
  try {
    writeRaw(join(dir, 'in.cfxraw'), FRAMES.rgba8);
    writeFileSync(join(dir, 'bad.cfxlook'), '{ "format": "something.else", "version": 1 }');
    writeFileSync(join(dir, 'broken.cfxlook'), '{ not json');
    writeFileSync(join(dir, 'jobs.json'), JSON.stringify([
      { look: join(dir, 'bad.cfxlook'), in: join(dir, 'in.cfxraw'), out: join(dir, 'o1.cfxraw') },
      { look: join(dir, 'broken.cfxlook'), in: join(dir, 'in.cfxraw'), out: join(dir, 'o2.cfxraw') },
    ]));
    const reps = runBatch(join(dir, 'jobs.json'));
    assert.equal(reps.length, 2);
    assert.equal(reps[0].ok, false);
    assert.match(reps[0].error, /Not a ChimeraFX look file/);
    assert.equal(reps[1].ok, false);
    assert.match(reps[1].error, /JSON|token|Unexpected/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the native blur (LS.blur) matches the engine bit for bit', { skip }, () => {
  // Every function of engine/src/core/30-blur.js on raw float buffers: sizes from 1 x 1 up,
  // 1/3/4 channels, values above 1, and sigmas on both sides of every switch (direct kernel /
  // boxes at 2.5 px, the pyramid above 8 px, the 0.3 px floor). Compared as float32 bits.
  const B = LS.blur;
  let seed = 7;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
  const buffer = (n) => {
    const a = new Float32Array(n);
    for (let i = 0; i < n; i++) { const r = rnd(); a[i] = r < 0.1 ? 0 : r > 0.97 ? r * 40 : r; }
    return a;
  };
  const concat = (arrays) => {
    const out = new Float32Array(arrays.reduce((n, a) => n + a.length, 0));
    let k = 0;
    for (const a of arrays) { out.set(a, k); k += a.length; }
    return out;
  };
  const dir = mkdtempSync(join(tmpdir(), 'cfx-blur-'));
  try {
    const jobs = [], refs = [];
    const add = (fn, w, h, ch, opts, ref) => {
      const i = jobs.length, data = buffer(w * h * ch), job = { fn, in: join(dir, 'in' + i), out: join(dir, 'out' + i), w, h, ch, ...opts };
      writeFileSync(job.in, data);
      let alpha = null;
      if (fn === 'blurImage') {
        job.alpha = '';
        if (opts.alpha) { alpha = buffer(w * h).map((a) => Math.min(1, a)); job.alpha = join(dir, 'alpha' + i); writeFileSync(job.alpha, alpha); }
      }
      jobs.push(job);
      refs.push(() => ref(new Float32Array(data), alpha));
    };
    for (const [w, h] of [[1, 1], [3, 2], [17, 9], [64, 40], [257, 143]]) {
      for (const ch of [1, 3, 4]) {
        for (const sigma of [0.2, 0.5, 1.7, 2.49, 2.5, 3.3, 7.9, 20]) {
          add('gaussianInPlace', w, h, ch, { sigma }, (d) => B.gaussianInPlace(d, w, h, ch, sigma));
        }
        for (const [sigmaX, sigmaY] of [[0.5, 0], [0, 2], [1, 1], [5, 0.9], [12, 30]]) {
          add('gaussianXYInPlace', w, h, ch, { sigmaX, sigmaY }, (d) => B.gaussianXYInPlace(d, w, h, ch, sigmaX, sigmaY));
        }
        add('downsample2', w, h, ch, {}, (d) => B.downsample2(d, w, h, ch).data);
        for (const [W, H] of [[w, h], [w * 3 + 1, h * 2 + 3], [Math.max(1, w >> 1), Math.max(1, h >> 1)]]) {
          add('upsample', w, h, ch, { W, H }, (d) => B.upsample(d, w, h, ch, W, H));
        }
        for (const sigma of [3, 9, 30, 100]) add('blur', w, h, ch, { sigma }, (d) => B.blur(d, w, h, ch, sigma));
        add('blurSmall', w, h, ch, { sigma: 30 }, (d) => B.blur(d, w, h, ch, 30, { returnSmall: true }).data);
        add('pyramid', w, h, ch, { levels: 5 }, (d) => concat(B.pyramid(d, w, h, ch, 5).map((l) => l.data)));
      }
      add('blurPlane', w, h, 1, { sigma: 12 }, (d) => B.blurPlane(d, w, h, 12));
      for (const alpha of [false, true]) {
        for (const sigma of [1.5, 11, 40]) {
          add('blurImage', w, h, 3, { sigma, alpha }, (d, al) => {
            const r = B.blurImage(new LS.Image(w, h, d, al), sigma);
            return concat([r.rgb, r.alpha || new Float32Array(0)]);
          });
        }
      }
    }
    writeFileSync(join(dir, 'jobs.json'), JSON.stringify(jobs));
    const reports = execFileSync(CLI, ['--blur', join(dir, 'jobs.json')], { encoding: 'utf8', maxBuffer: 1 << 26 })
      .trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(reports.length, jobs.length, 'one report per job');
    const failures = [];
    jobs.forEach((j, i) => {
      const at = `${j.fn} ${j.w}x${j.h}x${j.ch} ${JSON.stringify({ sigma: j.sigma, sigmaX: j.sigmaX, sigmaY: j.sigmaY, W: j.W, H: j.H })}`;
      if (!reports[i].ok) { failures.push(`${at}: ${reports[i].error}`); return; }
      const ref = refs[i](), b = readFileSync(j.out);
      const got = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
      if (got.length !== ref.length) { failures.push(`${at}: ${got.length} values, expected ${ref.length}`); return; }
      let n = 0;
      for (let k = 0; k < ref.length; k++) if (!Object.is(got[k], ref[k])) n++;
      if (n) failures.push(`${at}: ${n} of ${ref.length} values differ`);
    });
    assert.deepEqual(failures, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('native spatial tools match the engine bit for bit on raw images', { skip }, () => {
  // Each native port runs on raw linear images (cfx-render --tool) next to its JS spatial():
  // with and without an alpha plane (frames always bring one; other callers may not), noise
  // with negative values, values far above 1 and a few NaNs, a smooth synthetic frame, a tiny
  // image, and the full-size and reduced-resolution contexts. Compared as float32 bits.
  let seed = 11;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
  const noise = (w, h) => {
    const a = new Float32Array(w * h * 3);
    for (let i = 0; i < a.length; i++) {
      const r = rnd();
      a[i] = r < 0.05 ? 0 : r < 0.08 ? -r : r > 0.98 ? r * 30 : r > 0.4995 && r < 0.5 ? NaN : r * r;
    }
    return a;
  };
  const smooth = (w, h) => LS.image.fromInterleaved(makeFrame(w, h, { depth: 32, linear: true }).data, w, h,
    { components: 4, bitDepth: 32, linear: true }).rgb;
  const alphaPlane = (w, h) => {
    const a = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const u = x / w, v = y / h;
        a[y * w + x] = u < 0.2 && v < 0.3 ? 0 : u > 0.8 ? 0.5 : v > 0.6 && v < 0.7 ? u : 1;
      }
    }
    return a;
  };
  const VARIANTS = {
    grain: [{}, { amount: 0.6, size: 6, color: 0.7, response: 'flat' }, { size: 0.5, color: 0, response: 'shadows' }],
    vignette: [{}, { amount: 1.5, color: '#ffcc88', roundness: 0 }],
    glow: [{}, { threshold: 0.3, knee: 0.4, intensity: 1.5, size: 0.2, tint: '#ffffff' }, { threshold: 0.85, knee: 0, intensity: 3, size: 0.005 }],
    diffusion: [{}, { mode: 'black', strength: 0.8, size: 0.12, highlights: 0.2, tint: '#a0c0ff' }, { mode: 'soft', strength: 1, size: 0.004, highlights: 1 }],
    halation: [{}, { threshold: 0.4, size: 0.08, intensity: 2.5 }],
    clarity: [{}, { amount: -0.8, radius: 0.08, midtones: 0.2 }, { amount: 1, radius: 0.002, midtones: 0 }],
    skinSmooth: [{}, { amount: 1, detail: 0.02, range: 2 }, { detail: 0.001, range: 0.2 }],
    sharpen: [{}, { amount: 2, radius: 3, threshold: 0 }, { amount: 1.2, radius: 0.3, threshold: 0.05 }],
    edgeSoftness: [{}, { amount: 0.05, size: 0.3, softness: 1.2, roundness: 1, center: { x: 0.3, y: 0.6 } }],
    swingTilt: [{}, { angle: 30, focus: 0.05, falloff: 0.5, blur: 0.04, center: { x: 0.6, y: 0.4 } }, { angle: -90, focus: 0, blur: 0.05 }],
  };
  assert.deepEqual(Object.keys(VARIANTS).sort(), [...NATIVE_TOOLS].sort(), 'every native tool is checked');
  const dir = mkdtempSync(join(tmpdir(), 'cfx-tool-'));
  try {
    const jobs = [], refs = [];
    for (const [type, variants] of Object.entries(VARIANTS)) {
      const def = LS.getTool(type);
      for (const pv of variants) {
        const params = LS.params.normalize(def, pv);
        for (const [w, h, kind] of [[97, 61, 'noise'], [320, 180, 'smooth'], [33, 7, 'noise']]) {
          for (const withAlpha of [false, true]) {
            for (const reduced of [false, true]) {
              const rgb = kind === 'noise' ? noise(w, h) : smooth(w, h), al = withAlpha ? alphaPlane(w, h) : null, i = jobs.length;
              const job = {
                type, params, w, h, rgb: join(dir, 'rgb' + i), alpha: '', out: join(dir, 'out' + i), seed: 12345 + i,
                sourceWidth: reduced ? w * 2 : 0, sourceHeight: reduced ? h * 2 : 0, hdr: true,
              };
              writeFileSync(job.rgb, rgb);
              if (al) { job.alpha = join(dir, 'alpha' + i); writeFileSync(job.alpha, al); }
              jobs.push(job);
              refs.push(() => {
                const img = new LS.Image(w, h, rgb, al);
                const ctx = Object.create(LS.makeContext(w, h, { quality: 'final', sourceWidth: job.sourceWidth || w, sourceHeight: job.sourceHeight || h, hdr: true }));
                ctx.seed = job.seed;
                def.spatial(img, params, ctx);
                const o = new Float32Array(img.rgb.length + (img.alpha ? img.alpha.length : 0));
                o.set(img.rgb);
                if (img.alpha) o.set(img.alpha, img.rgb.length);
                return o;
              });
            }
          }
        }
      }
    }
    writeFileSync(join(dir, 'jobs.json'), JSON.stringify(jobs));
    const reports = execFileSync(CLI, ['--tool', join(dir, 'jobs.json')], { encoding: 'utf8', maxBuffer: 1 << 26 })
      .trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(reports.length, jobs.length, 'one report per job');
    const failures = [];
    jobs.forEach((j, i) => {
      const at = `${j.type} ${JSON.stringify(j.params)} ${j.w}x${j.h}${j.alpha ? ' alpha' : ''}${j.sourceWidth ? ' reduced' : ''}`;
      if (!reports[i].ok) { failures.push(`${at}: ${reports[i].error}`); return; }
      const ref = refs[i](), b = readFileSync(j.out);
      const got = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
      if (got.length !== ref.length) { failures.push(`${at}: ${got.length} values, expected ${ref.length}`); return; }
      let n = 0;
      for (let k = 0; k < ref.length; k++) if (!Object.is(got[k], ref[k])) n++;
      if (n) failures.push(`${at}: ${n} of ${ref.length} values differ`);
    });
    assert.deepEqual(failures, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
