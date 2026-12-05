// Checks a frame the After Effects effect dumped against the JavaScript engine.
//
//   touch ~/Library/Logs/ChimeraFX/dump       then make After Effects render a frame
//   node native/test/compare-ae-dump.mjs      (the newest dump, or pass its folder)
//
// The effect writes the frame it received, the frame it returned, the look and its settings
// (ChimeraFX.cpp, dumpIfAsked); this renders the same input through the engine in Node, as
// the Photoshop plugin would, and compares in 8-bit code values (pass: at most 2).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { LS, diff, jsRender, readRaw, toStraightRGBA } from './lib.mjs';

const base = join(homedir(), 'Library/Logs/ChimeraFX');
let dir = process.argv[2];
if (!dir) {
  const dumps = readdirSync(base).filter((n) => n.startsWith('dump-')).map((n) => join(base, n));
  dumps.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (!dumps.length) { console.error('No dumps in ' + base); process.exit(2); }
  dir = dumps[0];
}
const input = readRaw(join(dir, 'in.cfxraw')), output = readRaw(join(dir, 'out.cfxraw'));
const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
const look = LS.look.normalize(JSON.parse(readFileSync(join(dir, 'look.cfxlook'), 'utf8'))).look;
const straight = toStraightRGBA(input);
const ref = jsRender(look, straight, { ...settings, keepOverRange: true });
const d = diff(output.data, ref, input, { argb: input.argb, premultiplyB: input.premultiplied });
const effect = diff(straight.data, ref, straight);
console.log(`${dir}\n"${look.name}" ${input.width}x${input.height} ${input.depth}-bit${input.linear ? ' linear' : ''}, ` +
  `strength ${settings.strength}, full size ${settings.sourceWidth}x${settings.sourceHeight}`);
console.log(`After Effects vs the JS engine: max ${d.max.toFixed(2)} code values, mean ${d.mean.toFixed(4)}, ` +
  `${d.over1} values over 1 (the look changes the frame by up to ${effect.max.toFixed(0)})`);
process.exit(d.max <= 2 ? 0 : 1);
