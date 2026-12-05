// Writes a copy of an After Effects project with the look of every ChimeraFX effect in it
// replaced, so a look can be checked in After Effects without its window (native/README.md,
// "Checking After Effects' own frames"):
//
//   node native/test/ae-swap-look.mjs test.aep "Some Look.cfxlook" swapped.aep
//
// The effect stores its look in the project as one record of fixed size (ChimeraFX.cpp:
// "CFXL", u32 version 1, u32 name bytes, u32 text bytes, name, text). The record keeps its
// size, so the new look must fit in the old one's space; the text is padded with spaces,
// which JSON allows. Make the test project with a look at least as large as the ones to
// check. Only records that read back as a ChimeraFX look are touched.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

const [projectPath, lookPath, outPath] = process.argv.slice(2);
if (!projectPath || !lookPath || !outPath) {
  console.error('usage: node native/test/ae-swap-look.mjs in.aep look.cfxlook out.aep');
  process.exit(2);
}
const project = Buffer.from(readFileSync(projectPath));
const text = readFileSync(lookPath);
const look = JSON.parse(text.toString('utf8'));
const name = Buffer.from(String(look.name || basename(lookPath, '.cfxlook')), 'utf8');
let swapped = 0;
for (let i = project.indexOf('CFXL'); i >= 0; i = project.indexOf('CFXL', i + 4)) {
  if (i + 16 > project.length || project.readUInt32LE(i + 4) !== 1) continue;
  const nameBytes = project.readUInt32LE(i + 8), textBytes = project.readUInt32LE(i + 12);
  const end = i + 16 + nameBytes + textBytes;
  if (!textBytes || end > project.length) continue;           // an empty look, or not a record
  const old = project.subarray(i + 16 + nameBytes, end).toString('utf8');
  if (!/^\s*\{/.test(old) || !old.includes('chimerafx.look')) continue;
  const room = nameBytes + textBytes;
  if (name.length + text.length > room) {
    console.error(`${lookPath} needs ${name.length + text.length} bytes; the look in the project has ${room}.`);
    process.exit(1);
  }
  project.writeUInt32LE(name.length, i + 8);
  project.writeUInt32LE(room - name.length, i + 12);
  name.copy(project, i + 16);
  text.copy(project, i + 16 + name.length);
  project.fill(0x20, i + 16 + name.length + text.length, end);
  swapped++;
}
if (!swapped) {
  console.error(`No ChimeraFX look found in ${projectPath}.`);
  process.exit(1);
}
writeFileSync(outPath, project);
console.log(`Wrote ${outPath}: "${name.toString('utf8')}" in ${swapped} place${swapped === 1 ? '' : 's'}.`);
