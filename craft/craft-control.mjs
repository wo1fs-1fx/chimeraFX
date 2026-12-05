/*
 * A client for the control channel of ArtCraft's Craft apps (PhotoCraft, LightCraft, FilmCraft,
 * EffectCraft…): the loopback JSON-lines protocol their own AI-agent bridge (`<app>-cli mcp`)
 * speaks to the open app. ChimeraFX uses it to read pixels from the open document and put a
 * rendered look back (craft/chimerafx-craft.mjs, docs/CRAFT.md).
 *
 * Finding the running app. While the person lets agents use it (ArtCraft Launcher › Settings ›
 * AI agents › "Let AI agents use Craft apps", or the app's Edit › Preferences › AI Integrations),
 * the app publishes `<settings folder>/agent-connection.json`:
 *     {"version": 1, "pid": 41234, "port": 7878, "tokenFile": "<path>", "app": "0.23.1 (…)"}
 * and keeps its token (64 hex characters) in `tokenFile`, readable only by the user. The file
 * may outlive the app (macOS, a crash): a client checks that `pid` still runs before it connects,
 * and treats a refused connection as "not running". A launch with `--control <port>
 * --control-token-file <file>` publishes nothing: give the port and the token file instead.
 *
 * Handshakes (checked against the apps' sources on 2026-12-05):
 *   'challenge'  PhotoCraft (craft-libs `automation`, photocraft docs/control-protocol.md). The
 *                token never goes on the wire, and the server proves it holds the token first:
 *                  → {"id","method":"auth.challenge","params":{"clientNonce":<64 hex>}}
 *                  ← {"id","ok":true,"result":{"serverNonce","serverProof"}}
 *                  → {"id","method":"auth","params":{"proof"}}
 *                  ← {"id","ok":true,"result":{"authenticated":true}}
 *                Proofs are lowercase hex HMAC-SHA256 keyed by the token's 64 lowercase hex
 *                characters over "<label>\n<clientNonce>\n<serverNonce>", labels
 *                "photocraft-control-v1 server" and "photocraft-control-v1 client".
 *   'auth'       the single-frame form PhotoCraft still accepts for scripts, and the agents
 *                channel of the other Craft apps (EffectCraft, FigCraft, VectorCraft…):
 *                  → {"id","method":"auth","params":{"token"}}   ← {"id","ok":true,…}
 *                It sends the token to whatever holds the port: use it only for an app whose
 *                connection file was just checked.
 *   'token'      apps on craft-libs `craft-control`: the first request line carries the token as
 *                a top-level "token" member next to id / method / params; it is dispatched too.
 * After that every request is one line {"id","method","params"} and every reply one line
 * {"id","ok":true,"result"} or {"id","ok":false,"error"}. The apps cap a request line at 1 MiB
 * and a reply at 8 MiB, so pixels travel as files, never on this channel.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import net from 'node:net';

export const CONNECTION_FILE = 'agent-connection.json';
export const LABEL_SERVER = 'photocraft-control-v1 server';
export const LABEL_CLIENT = 'photocraft-control-v1 client';
const MAX_REPLY_BYTES = 16 * 1024 * 1024;
const TOKEN_FILE_MAX = 4096;

/**
 * The Craft apps ChimeraFX knows how to find. `dir` is the settings folder per platform (relative
 * to ~/Library/Application Support on macOS, %APPDATA% on Windows and $XDG_CONFIG_HOME or
 * ~/.config on Linux); `env` the variable that moves it; `auth` the handshake.
 */
export const APPS = Object.freeze({
  photocraft: Object.freeze({ id: 'photocraft', name: 'PhotoCraft', dir: { darwin: 'Photocraft', win32: 'Photocraft', linux: 'photocraft' }, env: 'PHOTOCRAFT_CONFIG_DIR', auth: 'challenge' }),
});

export class ControlError extends Error {
  constructor(message, code) { super(message); this.name = 'ControlError'; this.code = code || 'control'; }
}

/** The app's settings folder (where agent-connection.json lives), or null when unknown. */
export function settingsDir(app, env = process.env, platform = process.platform) {
  const a = typeof app === 'string' ? APPS[app] : app;
  if (!a) throw new ControlError(`unknown Craft app "${app}"`, 'app');
  const override = a.env && env[a.env];
  if (override) return override;
  const home = env.HOME || homedir();
  const name = a.dir[platform] || a.dir.linux;
  if (platform === 'darwin') return home ? join(home, 'Library', 'Application Support', name) : null;
  if (platform === 'win32') return env.APPDATA ? join(env.APPDATA, name) : null;
  const xdg = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : (home ? join(home, '.config') : null);
  return xdg ? join(xdg, name) : null;
}

/** Whether process `pid` runs (true when that can't be told). */
export function pidAlive(pid) {
  if (!(Number.isInteger(pid) && pid > 0)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** A token file's token: 64 hex characters, trimmed and lowercased. */
export function readToken(path) {
  let st;
  try { st = statSync(path); } catch (e) { throw new ControlError(`the control token file is missing (${path})`, 'token'); }
  if (!st.isFile() || st.size > TOKEN_FILE_MAX) throw new ControlError(`${path} is not a control token file`, 'token');
  const token = readFileSync(path, 'utf8').trim().toLowerCase();
  if (!/^[0-9a-f]{32,}$/.test(token)) throw new ControlError(`${path} holds no control token`, 'token');
  return token;
}

/** What turns agent connections on, for messages. */
export function enableHint(a) {
  return `In newer ${a.name} builds, turn on Edit › Preferences › AI Integrations (or ArtCraft Launcher › Settings › AI agents › “Let AI agents use Craft apps”); with ${a.name} 0.23.1, quit it and run ChimeraFX again, which starts it so that it can connect.`;
}

/**
 * Where the running app listens: { port, token, pid, version, file } from its connection file.
 * Throws a ControlError meant for the person when the app isn't running or doesn't accept agents.
 */
export function findApp(app, { env = process.env, platform = process.platform, alive = pidAlive } = {}) {
  const a = typeof app === 'string' ? APPS[app] : app;
  if (!a) throw new ControlError(`unknown Craft app "${app}"`, 'app');
  const dir = settingsDir(a, env, platform);
  const file = dir ? join(dir, CONNECTION_FILE) : null;
  if (!file || !existsSync(file)) {
    throw new ControlError(`${a.name} isn’t open, or it doesn’t let other programs connect. Open ${a.name}. ${enableHint(a)}`, 'not-running');
  }
  let c;
  try {
    const st = statSync(file);
    if (st.size > 1 << 20) throw new Error('too large');
    c = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new ControlError(`${a.name}’s connection file can’t be read (${file}): ${e.message}`, 'connection-file');
  }
  if (!c || c.version !== 1 || !Number.isInteger(c.port) || c.port < 1 || c.port > 65535 || typeof c.tokenFile !== 'string') {
    throw new ControlError(`${a.name}’s connection file has a format this ChimeraFX doesn’t know (${file})`, 'connection-file');
  }
  if (Number.isInteger(c.pid) && !alive(c.pid)) {
    throw new ControlError(`${a.name} isn’t running (its connection file is left over from an earlier launch). Open ${a.name}.`, 'not-running');
  }
  return { port: c.port, token: readToken(c.tokenFile), pid: c.pid || null, version: String(c.app || ''), file };
}

export function hmacHex(token, label, clientNonce, serverNonce) {
  return createHmac('sha256', Buffer.from(String(token).toLowerCase(), 'ascii'))
    .update(`${label}\n${String(clientNonce).toLowerCase()}\n${String(serverNonce).toLowerCase()}`)
    .digest('hex');
}

function sameHex(a, b) {
  const x = Buffer.from(String(a || ''), 'utf8'), y = Buffer.from(String(b || ''), 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * One authenticated connection. Requests are answered in order; each has its own timeout.
 *   const c = await ControlClient.connect({ port, token, auth: 'challenge' });
 *   const doc = await c.execute('document.inspect');
 */
export class ControlClient {
  constructor(socket, opts) {
    this.socket = socket;
    this.name = opts.name || 'the app';
    this.timeout = opts.timeout || 60000;
    this.pending = new Map();
    this.nextId = 1;
    this.buf = '';
    this.closed = false;
    this.tokenOnNext = null;
    socket.setEncoding('utf8');
    socket.on('data', (d) => this._data(d));
    socket.on('error', (e) => this._fail(new ControlError(`the connection to ${this.name} failed: ${e.message}`, 'transport')));
    socket.on('close', () => this._fail(new ControlError(`${this.name} closed the connection`, 'closed')));
  }

  /** Connects and authenticates. opts: { port, token, auth: 'challenge'|'token', host, name, timeout, connectTimeout }. */
  static connect(opts) {
    const host = opts.host || '127.0.0.1';
    const name = opts.name || 'the app';
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host, port: opts.port });
      const timer = setTimeout(() => { socket.destroy(); reject(new ControlError(`${name} did not accept the connection in time`, 'timeout')); }, opts.connectTimeout || 5000);
      socket.once('error', (e) => {
        clearTimeout(timer);
        reject(new ControlError(e.code === 'ECONNREFUSED' ? `${name} isn’t running (nothing listens on port ${opts.port})` : `can’t connect to ${name}: ${e.message}`, e.code === 'ECONNREFUSED' ? 'not-running' : 'transport'));
      });
      socket.once('connect', () => {
        clearTimeout(timer);
        const c = new ControlClient(socket, opts);
        c._authenticate(opts.auth || 'challenge', opts.token).then(() => resolve(c), (e) => { c.close(); reject(e); });
      });
    });
  }

  async _authenticate(kind, token) {
    if (!/^[0-9a-f]{32,}$/i.test(String(token || ''))) throw new ControlError('no control token', 'token');
    if (kind === 'token') { this.tokenOnNext = String(token).toLowerCase(); return; }
    if (kind === 'auth') { await this.request('auth', { token: String(token).toLowerCase() }, { timeout: 10000 }); return; }
    const clientNonce = randomBytes(32).toString('hex');
    const ch = await this.request('auth.challenge', { clientNonce }, { timeout: 10000 });
    if (!ch || !/^[0-9a-f]{64}$/i.test(ch.serverNonce || '')) throw new ControlError(`${this.name} sent no challenge`, 'auth');
    // The server proves it holds the token before anything derived from it is sent.
    if (!sameHex(String(ch.serverProof || '').toLowerCase(), hmacHex(token, LABEL_SERVER, clientNonce, ch.serverNonce))) {
      throw new ControlError(`the program on port ${this.socket.remotePort} is not ${this.name} (it could not prove it holds the token)`, 'auth');
    }
    const r = await this.request('auth', { proof: hmacHex(token, LABEL_CLIENT, clientNonce, ch.serverNonce) }, { timeout: 10000 });
    if (!r || r.authenticated !== true) throw new ControlError(`${this.name} refused the token`, 'auth');
  }

  _data(d) {
    this.buf += d;
    if (this.buf.length > MAX_REPLY_BYTES && this.buf.indexOf('\n') < 0) {
      this._fail(new ControlError(`${this.name} sent a reply that is too large`, 'protocol'));
      this.socket.destroy();
      return;
    }
    let nl;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (e) { continue; }
      const p = this.pending.get(msg && msg.id);
      if (!p) continue;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok === false) p.reject(new ControlError(String(msg.error || 'request failed'), 'app'));
      else p.resolve(msg.result === undefined ? null : msg.result);
    }
  }

  _fail(err) {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }

  /** One request; resolves its result, rejects with the app's error. opts: { timeout }. */
  request(method, params, opts) {
    if (this.closed) return Promise.reject(new ControlError(`the connection to ${this.name} is closed`, 'closed'));
    const id = this.nextId++;
    const msg = { id, method, params: params === undefined ? {} : params };
    if (this.tokenOnNext) { msg.token = this.tokenOnNext; this.tokenOnNext = null; }
    const line = JSON.stringify(msg) + '\n';
    if (Buffer.byteLength(line) > 1 << 20) return Promise.reject(new ControlError(`the ${method} request is too large for ${this.name}`, 'protocol'));
    const ms = (opts && opts.timeout) || this.timeout;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new ControlError(`${this.name} did not answer ${method} in time (it may still be working on it)`, 'timeout'));
      }, ms);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.write(line);
    });
  }

  /** `engine.execute {command, params}`. */
  execute(command, params, opts) {
    return this.request('engine.execute', params === undefined ? { command } : { command, params }, opts);
  }

  close() {
    this._fail(new ControlError(`the connection to ${this.name} is closed`, 'closed'));
    try { this.socket.end(); this.socket.destroy(); } catch (e) { /* gone */ }
  }
}

/** Finds the running app and connects to it. opts: findApp's, plus { port, tokenFile, timeout }. */
export async function connectApp(app, opts = {}) {
  const a = typeof app === 'string' ? APPS[app] : app;
  if (!a) throw new ControlError(`unknown Craft app "${app}"`, 'app');
  const where = opts.port ? { port: opts.port, token: readToken(opts.tokenFile) } : findApp(a, opts);
  const client = await ControlClient.connect({ port: where.port, token: where.token, auth: a.auth, name: a.name, timeout: opts.timeout });
  client.app = a;
  client.version = where.version || '';
  return client;
}
