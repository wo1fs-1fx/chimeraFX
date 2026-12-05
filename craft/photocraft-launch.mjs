/*
 * Getting a PhotoCraft that ChimeraFX can talk to (docs/CRAFT.md, "PhotoCraft").
 *
 * PhotoCraft builds newer than 0.23.1 let agents connect to the window you opened yourself (the
 * agents switch: agent-connection.json, craft/craft-control.mjs). PhotoCraft 0.23.1, the stable
 * release in December 2026, has no such setting: it accepts a connection only when it was started
 * with --control <port> --control-token-file <file>, and reads and writes files for it only in the
 * folders given as --automation-read-root / --automation-write-root. So, in this order:
 *
 *   1. --port / --token-file / --folder given: use them;
 *   2. a PhotoCraft with the agents switch on: its connection file;
 *   3. a PhotoCraft that ChimeraFX started earlier and that still runs: its record;
 *   4. PhotoCraft not running (macOS): start it with a control port, a token file and an exchange
 *      folder of ChimeraFX's own (in its settings folder, which macOS doesn't guard like
 *      Documents), and remember them for the next run;
 *   5. PhotoCraft running without either: say how to fix it.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { APPS, ControlError, findApp, readToken } from './craft-control.mjs';

export const RECORD = 'photocraft-launch.json';
export const TOKEN_FILE = 'photocraft-control.token';
export const EXCHANGE_DIR = 'PhotoCraft';
export const DEFAULT_PORT = 7878;
export const BUNDLE_ID = 'ai.storyteller.photocraft';

/** PhotoCraft.app on this Mac: /Applications, ~/Applications, then Spotlight by bundle id. */
export function findPhotoCraftApp({ home = homedir(), exists = existsSync, spotlight = true } = {}) {
  for (const p of ['/Applications/PhotoCraft.app', join(home, 'Applications', 'PhotoCraft.app')]) if (exists(p)) return p;
  if (spotlight && process.platform === 'darwin') {
    try {
      const out = execFileSync('/usr/bin/mdfind', [`kMDItemCFBundleIdentifier == "${BUNDLE_ID}"`], { encoding: 'utf8', timeout: 5000 });
      const hit = out.split('\n').find((l) => l.endsWith('.app') && exists(l));
      if (hit) return hit;
    } catch (e) { /* no Spotlight */ }
  }
  return null;
}

/** Running PhotoCraft windows: [{ pid, args }] (the app, not photocraft-cli). */
export function photoCraftProcesses() {
  try {
    const out = execFileSync('/bin/ps', ['-axww', '-o', 'pid=,args='], { encoding: 'utf8', timeout: 5000 });
    return out.split('\n').map((l) => /^\s*(\d+)\s+(.*)$/.exec(l)).filter(Boolean)
      .map((m) => ({ pid: Number(m[1]), args: m[2] }))
      .filter((p) => /\/Contents\/MacOS\/PhotoCraft(\s|$)/.test(p.args));
  } catch (e) { return []; }
}

/** Whether something accepts connections on 127.0.0.1:port. */
export function portOpen(port, timeoutMs = 500) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

/** A free loopback port: `preferred` when it is free, else one the system picks. */
export async function freePort(preferred = DEFAULT_PORT) {
  if (!(await portOpen(preferred))) return preferred;
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

export function readRecord(storageDir) {
  try {
    const r = JSON.parse(readFileSync(join(storageDir, RECORD), 'utf8'));
    return r && Number.isInteger(r.port) && typeof r.tokenFile === 'string' && typeof r.folder === 'string' ? r : null;
  } catch (e) { return null; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Where to reach PhotoCraft: { port, tokenFile, folder, how } (how: 'given', 'agents', 'record',
 * 'launched'), or null port/tokenFile/folder with how 'agents' meaning "the connection file".
 * Throws a ControlError for the person. opts: { port, tokenFile, folder, storageDir, start
 * (default true), deps (tests: findApp, processes, portOpen, launch, exists, wait) }.
 */
export async function resolvePhotoCraft(opts = {}) {
  const d = Object.assign({
    findApp: () => findApp(APPS.photocraft), processes: photoCraftProcesses, portOpen,
    appPath: () => findPhotoCraftApp(), launch: launchPhotoCraft, exists: existsSync, timeoutMs: 60000, stepMs: 500,
  }, opts.deps || {});
  if (opts.port) {
    if (!opts.tokenFile || !opts.folder) throw new ControlError('--port needs --token-file and --folder: what PhotoCraft was started with (--control-token-file, and --automation-read-root / --automation-write-root).', 'usage');
    readToken(opts.tokenFile);
    return { port: opts.port, tokenFile: opts.tokenFile, folder: opts.folder, how: 'given' };
  }
  try { d.findApp(); return { port: null, tokenFile: null, folder: null, how: 'agents' }; } catch (e) { if (e.code !== 'not-running') throw e; }

  const storage = opts.storageDir;
  const rec = storage ? readRecord(storage) : null;
  const procs = d.processes();
  if (rec && procs.some((p) => p.args.includes(`--control ${rec.port}`)) && (await d.portOpen(rec.port))) {
    return { port: rec.port, tokenFile: rec.tokenFile, folder: rec.folder, how: 'record' };
  }
  if (procs.length) {
    throw new ControlError('PhotoCraft is open, but it doesn’t let ChimeraFX connect. Quit PhotoCraft and run ChimeraFX again: ChimeraFX then starts PhotoCraft so that it can connect (PhotoCraft 0.23.1). In newer PhotoCraft builds, turn on Edit › Preferences › AI Integrations instead.', 'not-connectable');
  }
  if (opts.start === false) throw new ControlError('PhotoCraft isn’t open.', 'not-running');
  if (process.platform !== 'darwin' && !opts.deps) {
    throw new ControlError('PhotoCraft isn’t open. Start it with --control 7878 --control-token-file <file> --automation-read-root <folder> --automation-write-root <folder>, then run chimerafx-craft photocraft --port 7878 --token-file <file> --folder <folder>.', 'not-running');
  }
  const app = d.appPath();
  if (!app) throw new ControlError('PhotoCraft isn’t installed in Applications (download it from github.com/storytold/photocraft/releases).', 'not-installed');
  if (!storage) throw new ControlError('no folder to keep the PhotoCraft connection in', 'usage');
  const folder = join(storage, EXCHANGE_DIR), tokenFile = join(storage, TOKEN_FILE);
  mkdirSync(folder, { recursive: true });
  const port = await freePort(rec ? rec.port : DEFAULT_PORT);
  await d.launch(app, { port, tokenFile, folder });
  // PhotoCraft writes the token file (mode 0600) when it starts listening.
  const until = Date.now() + d.timeoutMs;
  for (;;) {
    if (d.exists(tokenFile) && (await d.portOpen(port))) break;
    if (Date.now() > until) throw new ControlError(`PhotoCraft didn’t start listening on port ${port} in time.`, 'timeout');
    await sleep(d.stepMs);
  }
  writeFileSync(join(storage, RECORD), JSON.stringify({ app, port, tokenFile, folder, started: new Date().toISOString() }, null, 2));
  return { port, tokenFile, folder, how: 'launched' };
}

/** Starts PhotoCraft with ChimeraFX's connection (macOS: through LaunchServices, like a double-click). */
export function launchPhotoCraft(app, { port, tokenFile, folder }) {
  return new Promise((resolve, reject) => {
    const args = ['-a', app, '--args', '--control', String(port), '--control-token-file', tokenFile,
      '--automation-read-root', folder, '--automation-write-root', folder];
    const p = spawn('/usr/bin/open', args, { stdio: 'ignore' });
    p.once('error', reject);
    p.once('exit', (code) => (code === 0 ? resolve() : reject(new ControlError(`macOS couldn’t start PhotoCraft (open exited with ${code})`, 'launch'))));
  });
}
