// Writes sample looks and a test image for trying the After Effects effect by hand:
//   node native/test/make-samples.mjs [outDir]      (default: native/test/samples)
// The looks are written as the Studio's Look › Export look… writes them.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodePNG } from '../../tests/_img.mjs';
import { LS, ROOT, makeFrame, makeLook, tool } from './lib.mjs';

const out = process.argv[2] || join(ROOT, 'native/test/samples');
mkdirSync(out, { recursive: true });

const looks = [
  makeLook({
    name: 'Night Teal Grain', strength: 0.9, passes: [{ tools: [
      tool('exposure', 'subject', { stops: -0.2 }), tool('contrast', 'subject', { amount: 0.3 }),
      tool('vignette', 'lens', { amount: -1.6, size: 0.7 }), tool('filmStock', 'camera', { stock: 'tungsten500' }),
      tool('grain', 'camera', { amount: 0.45, size: 1.8, color: 0.2 }), tool('tealOrange', 'post', { amount: 0.7 }),
      tool('lut', 'post', { lut: LS.lutLibrary.ref('teal-dusk'), strength: 0.6 }),
    ] }],
  }),
  makeLook({
    name: 'Five Soft Passes', passes: [
      { name: 'Base', tools: [tool('exposure', 'subject', { stops: 0.15 }), tool('grain', 'camera', { amount: 0.2 })] },
      { name: 'Warm', opacity: 0.5, tools: [tool('warmCool', 'subject', { temperature: 45 }), tool('fade', 'post', { lift: 0.08 })] },
      { name: 'Bleach', opacity: 0.5, blend: 'softLight', source: 'previous', tools: [tool('bleachBypass', 'post', { amount: 0.8 })] },
      { name: 'Mono', opacity: 0.35, blend: 'luminosity', tools: [tool('blackWhite', 'post', { filter: 'orange' })] },
      { name: 'Edges', opacity: 0.6, source: 'previous', tools: [tool('vignette', 'post', { amount: -2.2, color: '#1a0f08' })] },
    ],
  }),
  makeLook({
    name: 'Glow and Bars', strength: 0.8,
    passes: [{ tools: [tool('glow', 'lens', { threshold: 0.65, intensity: 0.9 }), tool('chromaticAberration', 'lens', { amount: 0.4 }),
      tool('grain', 'camera', { amount: 0.3 })] }],
    top: [tool('letterbox', 'post', { aspect: '2.39' })],
  }),
  // Every tool of the blur family (milestone 2), all native.
  makeLook({
    name: 'Bloom and Focus', strength: 0.85,
    passes: [{ tools: [
      tool('diffusion', 'matte', { strength: 0.4 }), tool('glow', 'lens', { threshold: 0.7, intensity: 0.5 }),
      tool('halation', 'camera', { intensity: 0.8 }), tool('clarity', 'subject', { amount: 0.3 }),
      tool('skinSmooth', 'subject', { amount: 0.5 }), tool('sharpen', 'post', { amount: 0.5 }),
      tool('swingTilt', 'lens', { blur: 0.012 }),
    ] }],
    top: [tool('edgeSoftness', 'post', { amount: 0.01 })],
  }),
];
for (const look of looks) {
  const file = join(out, look.name + '.cfxlook');
  writeFileSync(file, LS.look.stringify(look));
  console.log('wrote', file);
}

// A 1920x1080 8-bit test image (the comparison tests' synthetic frame) with a soft-edged
// half-transparent band, for checking alpha handling in After Effects.
const f = makeFrame(1920, 1080, { depth: 8, alpha: true });
writeFileSync(join(out, 'test-frame.png'), encodePNG(f.data, f.width, f.height));
console.log('wrote', join(out, 'test-frame.png'));
