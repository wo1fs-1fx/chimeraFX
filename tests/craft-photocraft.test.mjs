// ChimeraFX in PhotoCraft (craft/photocraft.mjs, craft/craft-control.mjs; docs/CRAFT.md), against
// a stand-in for PhotoCraft's control channel (tests/_photocraft-fake.mjs): finding the app from
// its connection file, the challenge handshake, reading the active layer framed to the canvas,
// Apply as one clipped layer with the strength as opacity and the look in its XMP (one undo step,
// no colour conversion), stacking, Re-edit, and the refusals. The bridge's HTTP side is in
// tests/craft-bridge.test.mjs; the real app isn't installed here (docs/CRAFT.md, "Tested").
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEngine } from './_load.mjs';
import { FakePhotoCraft } from './_photocraft-fake.mjs';
import { ControlClient, findApp, hmacHex, LABEL_SERVER, APPS } from '../craft/craft-control.mjs';
import { photocraftAdapter, parseLookXmp, lookXmp, findLayer, shouldClip, XMP_NS } from '../craft/photocraft.mjs';
import { renderImage, normalizeLook } from '../craft/render.mjs';
import { resolvePhotoCraft, readRecord, RECORD } from '../craft/photocraft-launch.mjs';

const LS = loadEngine();
let tmp, fake;
const ICC = { name: 'Display P3', compressed: Buffer.from('fake-p3-profile-bytes') };

function gradient(w, h, depth, alphaFn) {
  const full = depth === 16 ? 65535 : 255;
  const d = depth === 16 ? new Uint16Array(w * h * 4) : new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    d[i] = Math.round((x / (w - 1)) * full); d[i + 1] = Math.round((y / (h - 1)) * full); d[i + 2] = Math.round(full * 0.4);
    d[i + 3] = alphaFn ? alphaFn(x, y, full) : full;
  }
  return d;
}

const LOOK = { format: 'chimerafx.look', version: 2, name: 'Night Teal', strength: 0.6, passes: [{ tools: [{ type: 'saturation', params: { amount: 0.5 } }, { type: 'vignette', params: {} }] }] };

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'cfx-pc-test-'));
  const agent = join(tmp, 'Agents', 'PhotoCraft');
  fake = new FakePhotoCraft({ settingsDir: join(tmp, 'settings'), agentFolder: agent, prefs: { 'integrations.readRoot': agent, 'integrations.writeRoot': agent } });
  await fake.start();
  process.env.PHOTOCRAFT_CONFIG_DIR = fake.settingsDir;
});
after(async () => {
  await fake.stop();
  delete process.env.PHOTOCRAFT_CONFIG_DIR;
  rmSync(tmp, { recursive: true, force: true });
});

function resetDocs() {
  fake.docs = []; fake.active = null; fake.calls = []; fake.failOn = null; fake.badProof = false;
}

test('control: findApp reads the connection file and the token; a missing or stale file reads as "not running"', () => {
  const a = findApp(APPS.photocraft);
  assert.equal(a.port, fake.port);
  assert.equal(a.token, fake.token);
  assert.throws(() => findApp(APPS.photocraft, { env: { PHOTOCRAFT_CONFIG_DIR: join(tmp, 'nowhere') } }), (e) => e.code === 'not-running' && /isn’t open/.test(e.message) && /AI Integrations/.test(e.message));
  // A connection file left behind by a PhotoCraft that has quit (its pid is gone).
  const stale = join(tmp, 'stale');
  mkdirSync(stale, { recursive: true });
  writeFileSync(join(tmp, 'tok'), fake.token);
  writeFileSync(join(stale, 'agent-connection.json'), JSON.stringify({ version: 1, pid: 2 ** 30, port: 1, tokenFile: join(tmp, 'tok'), app: 'x' }));
  assert.throws(() => findApp(APPS.photocraft, { env: { PHOTOCRAFT_CONFIG_DIR: stale } }), (e) => e.code === 'not-running' && /left over/.test(e.message));
});

test('control: the challenge handshake proves both sides; an impostor without the token is never sent anything derived from it', async () => {
  resetDocs();
  const c = await ControlClient.connect({ port: fake.port, token: fake.token, auth: 'challenge', name: 'PhotoCraft' });
  assert.deepEqual(fake.calls.map((x) => x.method), ['auth.challenge', 'auth']);
  assert.ok(!JSON.stringify(fake.calls).includes(fake.token), 'the token itself never goes on the wire');
  const r = await c.execute('session.inspect');
  assert.equal(r.active, null);
  c.close();
  // A listener that can't prove it holds the token: the client stops after the challenge.
  resetDocs();
  fake.badProof = true;
  await assert.rejects(ControlClient.connect({ port: fake.port, token: fake.token, auth: 'challenge', name: 'PhotoCraft' }), /is not PhotoCraft/);
  assert.deepEqual(fake.calls.map((x) => x.method), ['auth.challenge'], 'no proof was sent');
  fake.badProof = false;
  // The single-frame token handshake (scripts; the other Craft apps' agents channel), and a wrong token.
  resetDocs();
  const t = await ControlClient.connect({ port: fake.port, token: fake.token, auth: 'auth', name: 'PhotoCraft' });
  assert.deepEqual(fake.calls.map((x) => x.method), ['auth']);
  assert.equal((await t.execute('session.inspect')).active, null);
  t.close();
  await assert.rejects(ControlClient.connect({ port: fake.port, token: 'e'.repeat(64), auth: 'auth', name: 'PhotoCraft' }), /authentication required/);
  await assert.rejects(ControlClient.connect({ port: fake.port, token: 'f'.repeat(64), auth: 'challenge', name: 'PhotoCraft' }), /not PhotoCraft|refused/);
  // HMAC as PhotoCraft defines it.
  assert.equal(hmacHex('ab'.repeat(32), LABEL_SERVER, 'c1', 's2'), hmacHex('AB'.repeat(32), LABEL_SERVER, 'C1', 'S2'));
});

test('PhotoCraft read: the active layer, framed to the canvas, at the document depth, through a temporary copy that is closed again', async () => {
  resetDocs();
  const W = 48, H = 32;
  const doc = fake.addDocument({
    name: 'Portrait.pcraft', width: W, height: H, depth: 16, iccp: ICC, embedded: true,
    layers: [
      { name: 'Cutout', data: gradient(W, H, 16, (x, y, f) => (x < 10 ? 0 : f)), bounds: [10, 0, W - 10, H], opacity: 0.7, blend: 'Screen', hasMask: true },
      { name: 'Background', data: gradient(W, H, 16) },
    ],
  });
  const before = doc.history.length;
  const pc = photocraftAdapter({ LS });
  const r = await pc.read();
  assert.equal(r.info.docName, 'Portrait.pcraft');
  assert.equal(r.info.layerName, 'Cutout');
  assert.equal(r.info.bitDepth, 16);
  assert.equal(r.info.clipToSource, true);
  assert.equal(r.image.width, W);
  assert.equal(r.image.depth, 16);
  // Its own pixels: the copy's opacity / blend / mask were reset before saving.
  assert.deepEqual(Array.from(r.image.data.slice(0, 8)), Array.from(doc.layers[0].data.slice(0, 8)));
  assert.equal(fake.docs.length, 1, 'the temporary document is closed');
  assert.equal(fake.active, 0, 'the original is active again');
  assert.equal(doc.history.length, before, 'reading leaves the original’s history alone');
  const dupCalls = fake.calls.filter((c) => c.method === 'engine.execute').map((c) => c.params.command);
  assert.ok(dupCalls.includes('layer.duplicate') && dupCalls.includes('layer.layerMask.delete'));
  assert.deepEqual(readdirSync(join(fake.agentFolder, 'ChimeraFX')), [], 'the exchange file is removed');
  pc.close();
});

test('PhotoCraft apply: one clipped layer “ChimeraFX · <look>” above the source, Strength as opacity, the look in its XMP, one undo step, no colour conversion', async () => {
  resetDocs();
  const W = 40, H = 24;
  const doc = fake.addDocument({
    name: 'Street.psd', width: W, height: H, depth: 8, iccp: ICC, embedded: true,
    layers: [{ name: 'Car', data: gradient(W, H, 8, (x) => (x < 8 ? 0 : 255)), bounds: [8, 0, W - 8, H] }, { name: 'Background', data: gradient(W, H, 8) }],
  });
  const pc = photocraftAdapter({ LS });
  const read = await pc.read();
  const hist = doc.history.length;
  const r = await pc.apply(LOOK, {});
  assert.match(r.message, /Added “ChimeraFX · Night Teal” to “Street.psd”, clipped to “Car”, at 60% opacity\./);
  assert.equal(fake.docs.length, 1, 'the rendered image’s document is closed');
  assert.equal(fake.active, 0);
  const [added, car] = doc.layers;
  assert.equal(added.name, 'ChimeraFX · Night Teal');
  assert.equal(car.name, 'Car', 'directly above the source');
  assert.equal(added.clipped, true);
  assert.equal(added.opacity, 0.6);
  assert.equal(added.converted, false, 'the PNG carried the document’s own profile: no colour conversion');
  assert.deepEqual(parseLookXmp(added.xmp).name, 'Night Teal');
  assert.ok(added.xmp.includes(XMP_NS));
  assert.equal(doc.history.length, hist + 1, 'one History step');
  assert.ok(doc.history[doc.history.length - 1].commands.length >= 3, 'copy, props and XMP coalesced');
  // The pixels are the engine's render of the layer, opaque (the clip shapes them once).
  const want = renderImage(LS, read.image, normalizeLook(LS, LOOK));
  for (let i = 0; i < want.data.length; i += 4) {
    assert.equal(added.data[i], want.data[i]);
    assert.equal(added.data[i + 3], 255);
  }
  assert.deepEqual(readdirSync(join(fake.agentFolder, 'ChimeraFX')), []);
  assert.deepEqual(fake.opened, fake.opened.filter((p) => p.startsWith('ChimeraFX/apply-')));

  // Apply again: the next pass lands above the first, like Photopea's further Applies.
  await pc.apply(Object.assign({}, LOOK, { name: 'Second', strength: 1 }), {});
  assert.deepEqual(doc.layers.map((l) => l.name), ['ChimeraFX · Second', 'ChimeraFX · Night Teal', 'Car', 'Background']);
  assert.equal(doc.layers[0].opacity, 1);
  pc.close();
});

test('PhotoCraft: the bottom full-canvas layer (the Background) is not clipped; an untagged document gets no profile back', async () => {
  resetDocs();
  const W = 16, H = 12;
  const doc = fake.addDocument({ name: 'Flat.png', width: W, height: H, depth: 8, iccp: null, embedded: false, layers: [{ name: 'Background', data: gradient(W, H, 8) }] });
  const pc = photocraftAdapter({ LS });
  const r = await pc.read();
  assert.equal(r.info.clipToSource, false);
  await pc.apply(Object.assign({}, LOOK, { strength: 1 }), {});
  assert.equal(doc.layers[0].clipped, false);
  assert.equal(doc.layers[0].converted, false, 'untagged in, untagged back: PhotoCraft’s built-in sRGB tag was not echoed');
  pc.close();
});

test('PhotoCraft Re-edit: a ChimeraFX layer opens with its look on the layer it is clipped to, and Apply replaces it', async () => {
  resetDocs();
  const W = 20, H = 10;
  const doc = fake.addDocument({
    name: 'Re.psd', width: W, height: H, depth: 8,
    layers: [
      { name: 'ChimeraFX · Old', clipped: true, xmp: lookXmp(Object.assign({}, LOOK, { name: 'Old' })), data: gradient(W, H, 8) },
      { name: 'Subject', data: gradient(W, H, 8, (x) => (x > 3 ? 255 : 0)), bounds: [4, 0, W - 4, H] },
      { name: 'Background', data: gradient(W, H, 8) },
    ],
  });
  const pc = photocraftAdapter({ LS });
  const r = await pc.read();
  assert.equal(r.info.reedit, true);
  assert.equal(r.info.layerName, 'Subject');
  assert.equal(r.look.name, 'Old');
  await pc.apply(Object.assign({}, LOOK, { name: 'New' }), {});
  assert.deepEqual(doc.layers.map((l) => l.name), ['ChimeraFX · New', 'Subject', 'Background'], 'replaced in place');
  assert.equal(doc.layers[0].clipped, true);
  // Apply again while re-editing: still one ChimeraFX layer.
  await pc.apply(Object.assign({}, LOOK, { name: 'Newer' }), {});
  assert.deepEqual(doc.layers.map((l) => l.name), ['ChimeraFX · Newer', 'Subject', 'Background']);
  pc.close();
});

test('PhotoCraft Re-edit of a look made on the Background (not clipped): the layer below it is the source', async () => {
  resetDocs();
  const W = 12, H = 8;
  const doc = fake.addDocument({ name: 'Bg.psd', width: W, height: H, depth: 8, layers: [{ name: 'Background', data: gradient(W, H, 8) }] });
  const pc = photocraftAdapter({ LS });
  await pc.read();
  await pc.apply(Object.assign({}, LOOK, { name: 'Flat', strength: 1 }), {});
  assert.deepEqual(doc.layers.map((l) => [l.name, l.clipped]), [['ChimeraFX · Flat', false], ['Background', false]]);
  pc.close();
  const again = photocraftAdapter({ LS });
  const r = await again.read();    // the ChimeraFX layer is active after the Apply
  assert.equal(r.info.reedit, true);
  assert.equal(r.info.layerName, 'Background');
  await again.apply(Object.assign({}, LOOK, { name: 'Flat 2', strength: 1 }), {});
  assert.deepEqual(doc.layers.map((l) => l.name), ['ChimeraFX · Flat 2', 'Background']);
  again.close();
});

test('PhotoCraft refusals read as what to do (no document, not RGB, 32-bit, an adjustment layer, nothing read yet, a closed document)', async () => {
  resetDocs();
  const pc = photocraftAdapter({ LS });
  const none = await pc.read();
  assert.equal(none.image, null);
  assert.equal(none.info.noDocument, true);
  await assert.rejects(pc.apply(LOOK, {}), /Nothing was read from PhotoCraft yet/);
  fake.addDocument({ name: 'Print.tif', width: 4, height: 4, depth: 8, mode: 'Cmyk', layers: [{ name: 'Background' }] });
  await assert.rejects(pc.read(), /RGB documents, and “Print.tif” is Cmyk/);
  resetDocs();
  fake.addDocument({ name: 'HDR.exr', width: 4, height: 4, depth: 32, layers: [{ name: 'Background' }] });
  await assert.rejects(pc.read(), /32-bit document/);
  resetDocs();
  fake.addDocument({ name: 'Adj.psd', width: 4, height: 4, depth: 8, layers: [{ name: 'Curves 1', kind: 'Adjustment' }, { name: 'Background' }] });
  await assert.rejects(pc.read(), /adjustment layer/);
  resetDocs();
  fake.addDocument({ name: 'Gone.psd', width: 4, height: 4, depth: 8, layers: [{ name: 'Layer 1' }, { name: 'Background' }] });
  await pc.read();
  fake.docs = []; fake.active = null;
  await assert.rejects(pc.apply(LOOK, {}), /is gone/);
  pc.close();
});

test('PhotoCraft helpers: findLayer walks groups; shouldClip; lookXmp escapes and round-trips any look', () => {
  const tree = [{ id: 1, children: [{ id: 2 }, { id: 3, children: [{ id: 4 }] }] }, { id: 5 }];
  assert.equal(findLayer(tree, 4).layer.id, 4);
  assert.equal(findLayer(tree, 4).topLevel, false);
  assert.equal(findLayer(tree, 9), null);
  assert.equal(shouldClip({ layer: { kind: 'Pixel', bounds: [0, 0, 10, 10], clipped: false }, topLevel: true, index: 1, siblings: [{}, {}] }, 10, 10), false);
  assert.equal(shouldClip({ layer: { kind: 'Pixel', bounds: [1, 0, 9, 10], clipped: false }, topLevel: true, index: 1, siblings: [{}, {}] }, 10, 10), true);
  const tricky = Object.assign({}, LOOK, { name: 'A <b> & "c" ‹ü› </chimerafx:look>' });
  assert.deepEqual(parseLookXmp(lookXmp(tricky)), JSON.parse(JSON.stringify(tricky)));
  assert.equal(parseLookXmp('<x:xmpmeta/>'), null);
});

test('PhotoCraft launch: the agents switch first, then a PhotoCraft ChimeraFX started, else ChimeraFX starts it (0.23.1 has no switch); one opened by hand is explained', async () => {
  const st = mkdtempSync(join(tmp, 'launch-'));
  const notRunning = () => { const e = new Error('no connection file'); e.code = 'not-running'; throw e; };
  const launched = [];
  let listening = false;
  const deps = {
    findApp: notRunning, processes: () => (listening ? [{ pid: 4242, args: '/Applications/PhotoCraft.app/Contents/MacOS/PhotoCraft --control 7878 --control-token-file x' }] : []),
    portOpen: async () => listening, appPath: () => '/Applications/PhotoCraft.app', exists: (p) => listening && p.endsWith('photocraft-control.token'),
    launch: async (app, o) => { launched.push({ app, o }); setTimeout(() => { listening = true; }, 30); }, timeoutMs: 3000, stepMs: 10,
  };
  // The agents switch wins.
  assert.equal((await resolvePhotoCraft({ storageDir: st, deps: Object.assign({}, deps, { findApp: () => ({ port: 1 }) }) })).how, 'agents');
  // Not running: started with a control port, ChimeraFX's own token file and exchange folder.
  const r = await resolvePhotoCraft({ storageDir: st, deps });
  assert.equal(r.how, 'launched');
  assert.equal(launched.length, 1);
  assert.equal(launched[0].app, '/Applications/PhotoCraft.app');
  assert.equal(launched[0].o.tokenFile, join(st, 'photocraft-control.token'));
  assert.equal(launched[0].o.folder, join(st, 'PhotoCraft'));
  assert.deepEqual(readRecord(st).folder, join(st, 'PhotoCraft'));
  // Running from that launch: reused, not started again.
  const again = await resolvePhotoCraft({ storageDir: st, deps: Object.assign({}, deps, { processes: () => [{ pid: 1, args: `/x/PhotoCraft.app/Contents/MacOS/PhotoCraft --control ${r.port} --control-token-file y` }] }) });
  assert.equal(again.how, 'record');
  assert.equal(launched.length, 1);
  // Opened by hand, without a control port: explained, nothing started.
  await assert.rejects(resolvePhotoCraft({ storageDir: st, deps: Object.assign({}, deps, { processes: () => [{ pid: 7, args: '/Applications/PhotoCraft.app/Contents/MacOS/PhotoCraft' }], portOpen: async () => false }) }),
    /PhotoCraft is open, but it doesn’t let ChimeraFX connect\. Quit PhotoCraft and run ChimeraFX again/);
  // Not installed.
  listening = false;
  await assert.rejects(resolvePhotoCraft({ storageDir: join(st, 'n'), deps: Object.assign({}, deps, { appPath: () => null }) }), /isn’t installed/);
  assert.ok(RECORD.endsWith('.json'));
});
