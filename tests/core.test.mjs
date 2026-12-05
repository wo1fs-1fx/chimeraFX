import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine, makeScene, maxAbsDiff } from './_load.mjs';

const LS = loadEngine();

// Test-only tools exercising both tool kinds.
if (!LS.getTool('__testGain')) {
  LS.registerTool({
    type: '__testGain', name: 'Test Gain', stages: ['subject', 'post'],
    params: [{ key: 'stops', type: 'number', min: -4, max: 4, default: 0 }],
    isIdentity: (p) => p.stops === 0,
    color: (p) => { const k = Math.pow(2, p.stops); return (c) => { c[0] *= k; c[1] *= k; c[2] *= k; }; },
  });
  LS.registerTool({
    type: '__testBlur', name: 'Test Blur', stages: ['lens'],
    params: [{ key: 'size', type: 'number', min: 0, max: 0.2, default: 0.02 }],
    spatial: (img, p, ctx) => { const b = LS.blur.blurImage(img, p.size * ctx.unit); img.rgb = b.rgb; },
  });
  LS.registerTool({
    type: '__testCurve', name: 'Test Curve', stages: ['post'],
    params: [{ key: 'curve', type: 'curve' }],
    color: (p) => { const f = LS.curves.fn(p.curve.master); return (c) => { for (let i = 0; i < 3; i++) c[i] = LS.color.toLinear(f(LS.color.toDisplay(c[i]))); }; },
  });
}

test('sRGB 8-bit decode/encode round-trips exactly', () => {
  const T = LS.color.decodeTable8();
  for (let i = 0; i < 256; i++) {
    const back = Math.round(LS.color.encode01(T[i]) * 255);
    assert.equal(back, i, `code value ${i}`);
  }
});

test('16-bit decode/encode round-trips within 1 code value', () => {
  const T = LS.color.decodeTable16();
  let worst = 0;
  for (let i = 0; i <= 32768; i += 7) worst = Math.max(worst, Math.abs(Math.round(LS.color.encode01(T[i]) * 32768) - i));
  assert.ok(worst <= 1, `worst ${worst}`);
});

test('LUT shaper is invertible and monotone', () => {
  let prev = -1;
  for (let i = 0; i <= 1000; i++) {
    const s = i / 1000, x = LS.lut.unshape(s);
    assert.ok(Math.abs(LS.lut.shape(x) - s) < 1e-9);
    assert.ok(x >= prev); prev = x;
    assert.ok(Math.abs(LS.lut.shapeFast(x) - LS.lut.shape(x)) < 1e-6, `fast shaper at ${x}`);
  }
});

test('identity LUT leaves pixels (nearly) unchanged and exposure LUT matches exact math', () => {
  const scene = makeScene(LS);
  const img = LS.image.fromInterleaved(scene.data, scene.width, scene.height, { components: 4, bitDepth: 8 });
  const id = LS.lut.bake([], 41);
  const a = new Float32Array(img.rgb); LS.lut.apply(id, a);
  // compare in display space (what users see)
  let worst = 0;
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(LS.color.encode01(a[i]) - LS.color.encode01(img.rgb[i])));
  assert.ok(worst < 0.5 / 255, `identity LUT worst display error ${worst * 255} code values`);

  const gain = LS.lut.bake([(c) => { c[0] *= 1.5; c[1] *= 1.5; c[2] *= 1.5; }], 65);
  const b = new Float32Array(img.rgb); LS.lut.apply(gain, b);
  worst = 0;
  for (let i = 0; i < b.length; i++) worst = Math.max(worst, Math.abs(LS.color.encode01(b[i]) - LS.color.encode01(img.rgb[i] * 1.5)));
  assert.ok(worst < 0.5 / 255, `gain LUT worst display error ${worst * 255}`);
});

test('curves: identity detection, monotone, end-point extrapolation', () => {
  assert.ok(LS.curves.isIdentity([[0, 0], [1, 1]]));
  const f = LS.curves.fn([[0, 0.05], [0.25, 0.18], [0.75, 0.85], [1, 0.95]]);
  let prev = -Infinity;
  for (let i = 0; i <= 200; i++) { const y = f(i / 200); assert.ok(y >= prev - 1e-12); prev = y; }
  assert.ok(Math.abs(f(0) - 0.05) < 1e-9 && Math.abs(f(1) - 0.95) < 1e-9);
  assert.ok(f(1.2) > f(1), 'extends above 1 with the end slope');
});

test('.cube serialize/parse round trip and display cube from a look', () => {
  const look = LS.look.create('Cube Test');
  LS.look.addTool(look, '__testGain', 'subject', { stops: 1 });
  LS.look.addTool(look, '__testBlur', 'lens', { size: 0.02 });
  const { cube, skipped } = LS.lookToCube(look, 17);
  assert.deepEqual(skipped, ['Test Blur']);
  const text = LS.lut.serializeCube(cube);
  const parsed = LS.lut.parseCube(text);
  assert.equal(parsed.size, 17);
  assert.ok(maxAbsDiff(parsed.data, cube.data) < 1e-5);
  // mid grey + 1 stop in display space
  const out = LS.lut.sampleCube(parsed, 0.5, 0.5, 0.5);
  const expect = LS.color.linearToSrgb(LS.color.srgbToLinear(0.5) * 2);
  assert.ok(Math.abs(out[0] - expect) < 0.01, `${out[0]} vs ${expect}`);
  const packed = LS.lut.packCube(parsed), unpacked = LS.lut.unpackCube(JSON.parse(JSON.stringify(packed)));
  assert.ok(maxAbsDiff(unpacked.data, parsed.data) < 2 / 65535);
});

test('blur preserves mean and is resolution independent', () => {
  const big = makeScene(LS, 480, 270), small = makeScene(LS, 160, 90);
  const look = LS.look.create('Blur');
  LS.look.addTool(look, '__testBlur', 'lens', { size: 0.05 });
  const A = LS.render(LS.image.fromInterleaved(big.data, 480, 270), look);
  const B = LS.render(LS.image.fromInterleaved(small.data, 160, 90), look);
  const Adown = LS.image.resize(A, 160, 90);
  let err = 0;
  for (let i = 0; i < B.rgb.length; i++) err = Math.max(err, Math.abs(LS.color.encode01(Adown.rgb[i]) - LS.color.encode01(B.rgb[i])));
  assert.ok(err < 0.04, `preview vs downscaled final differ by ${(err * 255).toFixed(1)} code values`);
  const src = LS.image.fromInterleaved(big.data, 480, 270);
  assert.ok(Math.abs(LS.image.meanLuma(A) - LS.image.meanLuma(src)) < 0.01);
});

test('session caching reuses earlier steps and stays consistent with a fresh render', () => {
  const sc = makeScene(LS);
  const src = LS.image.fromInterleaved(sc.data, sc.width, sc.height);
  const session = new LS.Session(src);
  const look = LS.look.create('Cache');
  const g = LS.look.addTool(look, '__testGain', 'subject', { stops: 0.5 });
  LS.look.addTool(look, '__testBlur', 'lens', { size: 0.03 });
  const c = LS.look.addTool(look, '__testCurve', 'post', { curve: { master: [[0, 0], [0.5, 0.6], [1, 1]] } });
  const r1 = session.render(look);
  const r1again = session.render(look);
  assert.equal(r1, r1again, 'identical look returns the cached image');
  c.params.curve.master = [[0, 0.1], [1, 0.9]];
  const r2 = session.render(look);
  const fresh = LS.render(src, look, { quality: 'preview', lutSize: 41 });
  assert.ok(maxAbsDiff(r2.rgb, fresh.rgb) < 1e-6, 'cached incremental render equals fresh render');
  g.enabled = false;
  const r3 = session.render(look);
  assert.notEqual(r3, r2);
});

test('look normalize: unknown tools dropped, stages corrected, params clamped', () => {
  const { look, warnings } = LS.look.normalize({
    name: 'N', strength: 3,
    tools: [
      { type: 'nope' },
      { type: '__testGain', stage: 'lens', params: { stops: 99 } },
      { type: '__testBlur', stage: 'lens' },
    ],
  });
  assert.equal(look.passes.length, 1, 'a version 1 chain becomes one pass');
  const tools = look.passes[0].tools;
  assert.equal(tools.length, 2);
  assert.equal(look.strength, 1);
  assert.equal(tools[0].stage, 'subject');
  assert.equal(tools[0].params.stops, 4);
  assert.ok(warnings.length >= 2);
  assert.equal('tools' in look, false, 'normalized looks have no top-level tools');
});

test('look format: chimerafx.look; looks saved before the rename (gfxr.look) are still recognised', () => {
  assert.equal(LS.look.FORMAT, 'chimerafx.look');
  assert.equal(LS.look.create('F').format, 'chimerafx.look');
  assert.deepEqual([...LS.look.LEGACY_FORMATS], ['gfxr.look']);
  assert.equal(LS.look.isKnownFormat('chimerafx.look'), true);
  assert.equal(LS.look.isKnownFormat('gfxr.look'), true, 'legacy look files keep importing');
  assert.equal(LS.look.isKnownFormat(undefined), true, 'bare JSON with tools[] and no format');
  assert.equal(LS.look.isKnownFormat(''), true);
  assert.equal(LS.look.isKnownFormat('other.look'), false);
  assert.equal(LS.look.isKnownFormat('GFXR.LOOK'), false, 'exact match only');
  const { look, warnings } = LS.look.normalize({ format: 'gfxr.look', version: 1, name: 'Old', strength: 0.7, tools: [{ type: '__testGain', stage: 'subject', params: { stops: 1 } }] });
  assert.equal(look.format, 'chimerafx.look', 'normalize stamps the current format');
  assert.equal(look.name, 'Old');
  assert.equal(look.strength, 0.7);
  assert.equal(look.passes[0].tools.length, 1);
  assert.deepEqual(warnings, []);
  // Look files: written as .cfxlook, the old extension still opens.
  assert.equal(LS.look.FILE_EXT, '.cfxlook');
  assert.deepEqual([...LS.look.LEGACY_FILE_EXTS], ['.gfxrlook']);
  // Version 2 = stacked passes + the Top group (version 1 looks keep loading).
  assert.equal(LS.look.VERSION, 2);
  assert.equal(look.version, 2);
});

test('look normalize tidies names from files: control characters, blank and overlong names', () => {
  // Imported names reach the toolbar, toasts, suggested file names and .cube TITLE lines.
  const N = (name, passName) => LS.look.normalize({ format: 'chimerafx.look', version: 2, name, passes: [{ name: passName, tools: [] }, { tools: [] }] }).look;
  for (const blank of ['   ', '', '\n\t \r', '\u0000', 12345, null, undefined]) assert.equal(N(blank).name, 'Untitled Look', JSON.stringify(blank));
  assert.equal(N('L'.repeat(5000)).name, 'L'.repeat(120), 'cut at 120 characters, like the rename dialog');
  assert.equal(N('  Desert Ops  ').name, 'Desert Ops');
  assert.equal(N('Line one\nLUT_3D_SIZE 2\n').name, 'Line one LUT_3D_SIZE 2', 'one line');
  assert.equal(N('a \r\n b\u0000c\u007fd\te\u001f').name, 'a b c d e', 'each run of control characters (and the spaces around it) is one space');
  assert.equal(N('Two  spaces · kept').name, 'Two  spaces · kept', 'ordinary text is untouched');
  assert.equal(N(' '.repeat(3000) + 'x' + ' '.repeat(3000) + '\n').name, 'x');
  assert.equal(N('x'.repeat(119) + '\u{1F600}').name, 'x'.repeat(119), 'a cut never leaves half a surrogate pair');
  assert.equal(N('y'.repeat(118) + '\u{1F600}').name, 'y'.repeat(118) + '\u{1F600}');
  assert.equal(N('z'.repeat(119) + ' tail').name, 'z'.repeat(119), 'no trailing space after the cut');
  // Pass names: cut at 60 (the pass rename field), blank ones become 'Pass N' (their position).
  assert.deepEqual(N('Look', '  \n ').passes.map((p) => p.name), ['Pass 1', 'Pass 2']);
  assert.equal(N('Look', 'P'.repeat(500)).passes[0].name, 'P'.repeat(60));
  assert.equal(N('Look', 'Wash\r\nsoft light').passes[0].name, 'Wash soft light');
  // Version 1 chains are tidied the same way, and a tidy look normalizes to itself.
  assert.equal(LS.look.normalize({ name: 'Old\nfile', tools: [] }).look.name, 'Old file');
  const tidy = N('Line one\nLUT_3D_SIZE 2\n', 'x\ny');
  assert.equal(LS.look.stringify(LS.look.normalize(LS.look.stringify(tidy)).look), LS.look.stringify(tidy));
  // A .cube made from such a name has one TITLE line, and so does one from a raw title.
  const lines = (text) => text.split('\n');
  const fromLook = LS.lut.serializeCube(LS.lookToCube(N('Line one\nLUT_3D_SIZE 2\n"x"'), 2).cube);
  assert.equal(lines(fromLook)[1], 'TITLE "Line one LUT_3D_SIZE 2 \'x\'"');
  const raw = LS.lut.serializeCube(Object.assign(LS.lookToCube(LS.look.create('x'), 2).cube, { title: '  a\r\nLUT_3D_SIZE 2\n"b"\n' }));
  assert.equal(lines(raw).filter((l) => l.startsWith('TITLE')).length, 1);
  assert.equal(lines(raw).filter((l) => l.startsWith('LUT_3D_SIZE')).length, 1, 'no extra LUT_3D_SIZE line');
  assert.equal(lines(raw)[1], 'TITLE "a LUT_3D_SIZE 2 \'b\'"');
  assert.equal(LS.lut.parseCube(raw).size, 2);
  assert.equal(lines(LS.lut.serializeCube(Object.assign(LS.lookToCube(LS.look.create('x'), 2).cube, { title: '\n\r' })))[1], 'TITLE "ChimeraFX Look"');
});

test('.cube files and the engine carry the ChimeraFX name', () => {
  assert.equal(LS.NAME, 'ChimeraFX');
  const unnamed = LS.look.create('x');
  unnamed.name = '';
  const { cube } = LS.lookToCube(unnamed, 2);
  const text = LS.lut.serializeCube(cube);
  assert.match(text, /^# Created with ChimeraFX \S+\n/);
  assert.match(text, /\nTITLE "ChimeraFX Look"\n/, 'an unnamed look gets the default title');
});

test('grain field: zero mean, unit std at coarse cells, reduced std below a pixel', () => {
  const w = 256, h = 256;
  const f = LS.noise.grainField(w, h, 4 / h, 1234);
  let m = 0, v = 0;
  for (const x of f) m += x; m /= f.length;
  for (const x of f) v += (x - m) ** 2; v = Math.sqrt(v / f.length);
  assert.ok(Math.abs(m) < 0.1, `mean ${m}`);
  assert.ok(v > 0.7 && v < 1.4, `std ${v}`);
  const g = LS.noise.grainField(w, h, 0.25 / h, 1234);
  let v2 = 0; for (const x of g) v2 += x * x; v2 = Math.sqrt(v2 / g.length);
  assert.ok(v2 > 0.15 && v2 < 0.35, `sub-pixel grain std ${v2}`);
});

test('async render matches sync render and reports progress', async () => {
  const sc = makeScene(LS);
  const src = LS.image.fromInterleaved(sc.data, sc.width, sc.height);
  const look = LS.look.create('Async');
  LS.look.addTool(look, '__testGain', 'subject', { stops: -0.7 });
  LS.look.addTool(look, '__testBlur', 'lens', { size: 0.01 });
  LS.look.addTool(look, '__testCurve', 'post', { curve: { master: [[0, 0], [0.4, 0.3], [1, 1]] } });
  const sync = LS.render(src, look);
  const fr = [];
  const asyncImg = await LS.renderAsync(src, look, { onProgress: (f) => fr.push(f), bandPixels: 5000, yieldFn: () => Promise.resolve() });
  assert.ok(maxAbsDiff(sync.rgb, asyncImg.rgb) < 1e-6);
  assert.ok(fr.length > 3 && fr[fr.length - 1] === 1);
});

test('encode with strength blends like layer opacity', () => {
  const sc = makeScene(LS);
  const src = LS.image.fromInterleaved(sc.data, sc.width, sc.height, { components: 4 });
  const look = LS.look.create('S');
  LS.look.addTool(look, '__testGain', 'subject', { stops: 1 });
  const out = LS.render(src, look);
  const full = LS.image.toInterleaved(out, { components: 4, bitDepth: 8, dither: false });
  const half = LS.image.toInterleaved(out, { components: 4, bitDepth: 8, dither: false, original: sc.data, strength: 0.5 });
  for (let i = 0; i < full.length; i += 97) {
    if (i % 4 === 3) continue;
    assert.ok(Math.abs(half[i] - Math.round((sc.data[i] + full[i]) / 2)) <= 1);
  }
});
