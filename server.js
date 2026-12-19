// herdr-web: a browser control pane for a running herdr session.
//
// Listeners (see config.json):
//   tunnel  127.0.0.1 only, for cloudflared. Every request must carry a valid Cloudflare Access JWT.
//   lan     optional plain-HTTP listener for the home network, guarded by a token cookie.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawn } = require('child_process');
const pty = require('node-pty');
const { WebSocketServer } = require('ws');
const { HerdrApi } = require('./lib/herdr');
const { AccessVerifier } = require('./lib/access');

// ---------------------------------------------------------------- config
const CONFIG_PATH = process.env.HW_CONFIG || path.join(__dirname, 'config.json');

function loadConfig() {
  const raw = fs.existsSync(CONFIG_PATH) ? JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '')) : {};
  const cfg = {
    session: raw.session || '',
    tunnel: { enabled: true, port: 7680, publicHost: '', ...(raw.tunnel || {}) },
    access: { teamDomain: '', aud: '', allowedEmails: [], ...(raw.access || {}) },
    lan: { enabled: false, host: '0.0.0.0', port: 7681, token: '', ...(raw.lan || {}) },
  };
  // Migrate the first version's flat config, which was LAN-only.
  if (raw.token && !raw.lan) Object.assign(cfg.lan, { enabled: true, token: raw.token, port: raw.port || 7681, host: raw.host || '0.0.0.0' });
  if (!cfg.lan.token) cfg.lan.token = crypto.randomBytes(24).toString('base64url');
  const out = JSON.stringify(cfg, null, 2) + '\n';
  if (out !== JSON.stringify(raw, null, 2) + '\n') fs.writeFileSync(CONFIG_PATH, out);
  return cfg;
}

const cfg = loadConfig();
const herdrBin = process.env.HERDR_BIN_PATH || 'herdr.exe';
const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);

let access = null;
if (cfg.access.teamDomain && cfg.access.aud) access = new AccessVerifier(cfg.access);

// ---------------------------------------------------------------- herdr
const herdr = new HerdrApi(cfg.session);
herdr.on('status', (up, err) => { log(up ? 'herdr server connected' : `herdr server unreachable: ${err?.message || ''}`); broadcast({ t: 'herdr', up }); });
herdr.on('snapshot', (s) => broadcast({ t: 'snap', s }));
herdr.watch({ pollMs: 1000 });

function childEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^(HERDR_|WEZTERM_|TERM_PROGRAM)/.test(k) && k !== 'HERDR_BIN_PATH') delete env[k];
  }
  env.TERM = 'xterm-256color'; env.COLORTERM = 'truecolor';
  return env;
}
const sessionArgs = cfg.session ? ['--session', cfg.session] : [];

// ---------------------------------------------------------------- auth
const LAN_COOKIE = 'hw_lan';
const lanSession = crypto.createHmac('sha256', cfg.lan.token).update('herdr-web lan session v1').digest('base64url');
const safeEqual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(/;\s*/).filter(Boolean).map((c) => { const i = c.indexOf('='); return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))]; }));

const failed = new Map(); // ip -> [timestamps]
function throttled(ip) {
  const now = Date.now(), list = (failed.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  failed.set(ip, list);
  return list.length >= 10;
}

async function authenticate(req, kind) {
  if (kind === 'tunnel') {
    if (!access) return { error: 'Cloudflare Access is not configured on this server.', status: 503 };
    if (cfg.tunnel.publicHost && req.headers.host !== cfg.tunnel.publicHost) return { error: 'Unexpected host.', status: 421 };
    const token = req.headers['cf-access-jwt-assertion'] || cookies(req).CF_Authorization;
    try { return { user: await access.verify(token) }; }
    catch (e) { return { error: 'Cloudflare Access check failed: ' + e.message, status: 403 }; }
  }
  const c = cookies(req)[LAN_COOKIE];
  if (c && safeEqual(c, lanSession)) return { user: { email: 'lan', lan: true } };
  return { error: 'login', status: 401 };
}

const clientIp = (req, kind) => (kind === 'tunnel' && req.headers['cf-connecting-ip']) || req.socket.remoteAddress;

// ---------------------------------------------------------------- http
const PUBLIC = path.join(__dirname, 'public');
const VENDOR = {
  '/vendor/xterm.js': 'node_modules/@xterm/xterm/lib/xterm.js',
  '/vendor/xterm.css': 'node_modules/@xterm/xterm/css/xterm.css',
  '/vendor/addon-fit.js': 'node_modules/@xterm/addon-fit/lib/addon-fit.js',
  '/vendor/addon-webgl.js': 'node_modules/@xterm/addon-webgl/lib/addon-webgl.js',
  '/vendor/addon-web-links.js': 'node_modules/@xterm/addon-web-links/lib/addon-web-links.js',
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const NO_AUTH = new Set(['/manifest.webmanifest', '/icon.svg', '/login.css']);

function securityHeaders(res, kind) {
  res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  if (kind === 'tunnel') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

const page = (title, body) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><link rel="stylesheet" href="/login.css"><body><div class="win"><div class="bar">${title}</div><div class="body">${body}</div></div></body></html>`;
const loginPage = (msg = '') => page('herdr · Log On', `${msg ? `<p class="err">${msg}</p>` : ''}
<form method="post" action="/login"><label>Access token<input name="token" type="password" autocomplete="current-password" autofocus required></label><button>OK</button></form>`);
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function sendFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

function readBody(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', (d) => { b += d; if (b.length > limit) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => resolve(b));
  });
}

function makeHandler(kind) {
  return async (req, res) => {
    securityHeaders(res, kind);
    const url = new URL(req.url, 'http://x');
    const ip = clientIp(req, kind);

    if (kind === 'lan' && url.pathname === '/login') {
      if (throttled(ip)) { res.writeHead(429, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(loginPage('Too many attempts. Try again in 10 minutes.')); }
      let token = url.searchParams.get('token');
      if (req.method === 'POST') { try { token = new URLSearchParams(await readBody(req)).get('token'); } catch { return res.end(); } }
      if (token && safeEqual(token, cfg.lan.token)) {
        log(`lan login ok ${ip}`);
        res.writeHead(303, { 'Set-Cookie': `${LAN_COOKIE}=${lanSession}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`, Location: '/' });
        return res.end();
      }
      if (token) { failed.get(ip).push(Date.now()); log(`lan login FAILED ${ip}`); await new Promise((r) => setTimeout(r, 800)); }
      res.writeHead(token ? 401 : 200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(loginPage(token ? 'Wrong token.' : ''));
    }
    if (kind === 'lan' && url.pathname === '/logout') {
      res.writeHead(303, { 'Set-Cookie': `${LAN_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`, Location: '/login' });
      return res.end();
    }
    // Old v1 links (/?token=...) keep working on the LAN.
    if (kind === 'lan' && url.searchParams.has('token')) { res.writeHead(307, { Location: '/login?token=' + encodeURIComponent(url.searchParams.get('token')) }); return res.end(); }

    if (NO_AUTH.has(url.pathname)) return sendFile(res, path.join(PUBLIC, url.pathname));

    const auth = await authenticate(req, kind);
    if (auth.error) {
      if (auth.error === 'login') { res.writeHead(303, { Location: '/login' }); return res.end(); }
      log(`${kind} denied ${ip}: ${auth.error}`);
      res.writeHead(auth.status, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(page('Access denied', `<p>${escapeHtml(auth.error)}</p>`));
    }

    if (VENDOR[url.pathname]) return sendFile(res, path.join(__dirname, VENDOR[url.pathname]));
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.resolve(PUBLIC, rel);
    if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(404); return res.end(); }
    if (rel === 'index.html') res.setHeader('Cache-Control', 'no-store');
    sendFile(res, file);
  };
}

// ---------------------------------------------------------------- websockets
const clients = new Set();
function broadcast(msg) { const s = JSON.stringify(msg); for (const ws of clients) if (ws.readyState === 1) ws.send(s); }

const PANE_RE = /^w[0-9]+:p[0-9A-Za-z]+$/;
const TAB_RE = /^w[0-9]+:t[0-9A-Za-z]+$/;
const clamp = (n, lo, hi, d) => (Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : d);

const wssPty = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
const wssApi = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });

function attachUpgrade(server, kind) {
  server.on('upgrade', async (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    let originOk = false;
    try { originOk = new URL(req.headers.origin).host === req.headers.host; } catch {}
    const auth = await authenticate(req, kind);
    if (!originOk || auth.error || !['/pty', '/api'].includes(url.pathname)) {
      log(`${kind} ws denied ${clientIp(req, kind)}: ${auth.error || (originOk ? 'bad path' : 'bad origin')}`);
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return socket.destroy();
    }
    const ctx = { user: auth.user, ip: clientIp(req, kind), kind, url };
    const wss = url.pathname === '/pty' ? wssPty : wssApi;
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, ctx));
  });
}

// Simple per-connection token bucket so one tab can't flood herdr.
function limiter(rate = 300, burst = 600) {
  let tokens = burst, last = Date.now();
  return () => { const now = Date.now(); tokens = Math.min(burst, tokens + ((now - last) / 1000) * rate); last = now; if (tokens < 1) return false; tokens -= 1; return true; };
}

// /pty: a full herdr TUI client in a ConPTY. useConptyDll uses the conpty.dll bundled with node-pty:
// the one built into Windows 10 drops mouse input, so clicks would never reach herdr.
wssPty.on('connection', (ws, ctx) => {
  const cols = clamp(Number(ctx.url.searchParams.get('cols')), 20, 500, 120);
  const rows = clamp(Number(ctx.url.searchParams.get('rows')), 5, 300, 40);
  let term;
  try {
    term = pty.spawn(herdrBin, sessionArgs, { name: 'xterm-256color', cols, rows, cwd: os.homedir(), env: childEnv(), useConpty: true, useConptyDll: true });
  } catch (e) {
    ws.send(`\r\n\x1b[31mfailed to start herdr: ${e.message}\x1b[0m\r\n`);
    return ws.close();
  }
  log(`session attach ${ctx.user.email} ${ctx.ip} pid=${term.pid} ${cols}x${rows}`);
  let buf = '', timer = null;
  const flush = () => { timer = null; if (buf && ws.readyState === 1) ws.send(buf); buf = ''; };
  term.onData((d) => { buf += d; if (buf.length > 65536) flush(); else if (!timer) timer = setTimeout(flush, 8); });
  term.onExit(() => { flush(); if (ws.readyState === 1) ws.close(4000, 'herdr exited'); });
  const ok = limiter();
  ws.on('message', (msg) => {
    if (!ok()) return;
    const s = msg.toString();
    if (s[0] === '0') term.write(s.slice(1));
    else if (s[0] === '1') { try { const r = JSON.parse(s.slice(1)); term.resize(clamp(r.cols, 20, 500, 120), clamp(r.rows, 5, 300, 40)); } catch {} }
  });
  ws.on('close', () => { log(`session detach ${ctx.user.email} pid=${term.pid}`); try { term.kill(); } catch {} });
});

// /api: snapshot stream, per-pane live mirrors, and a small allowlist of actions.
wssApi.on('connection', (ws, ctx) => {
  clients.add(ws);
  log(`api connect ${ctx.user.email} ${ctx.ip}`);
  const watchers = new Map(); // pane -> child process
  const send = (m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
  send({ t: 'hello', user: ctx.user.email, via: ctx.kind, host: os.hostname(), session: cfg.session || 'default' });
  send({ t: 'herdr', up: herdr.up });
  if (herdr.lastSnapshot) send({ t: 'snap', s: herdr.lastSnapshot });

  const paneInfo = (pane) => herdr.lastSnapshot?.panes.find((p) => p.pane_id === pane);

  function watch(pane) {
    if (watchers.has(pane) || watchers.size >= 8) return;
    const p = spawn(herdrBin, [...sessionArgs, 'terminal', 'session', 'observe', pane], { env: childEnv(), windowsHide: true });
    watchers.set(pane, p);
    let buf = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        try { const f = JSON.parse(line); if (f.type === 'terminal.frame') send({ t: 'frame', pane, b: f.bytes, w: f.width, h: f.height, full: !!f.full }); } catch {}
      }
    });
    p.stderr.on('data', () => {});
    p.on('exit', () => { if (watchers.get(pane) === p) { watchers.delete(pane); send({ t: 'unwatched', pane }); } });
  }
  function unwatch(pane) { const p = watchers.get(pane); if (p) { watchers.delete(pane); p.kill(); } }

  const ops = {
    async watch(m) { watch(m.pane); return true; },
    async unwatch(m) { unwatch(m.pane); return true; },
    async input(m) {
      if (typeof m.data !== 'string' || m.data.length > 65536) throw new Error('bad input');
      return herdr.serial(m.pane, () => herdr.request('pane.send_text', { pane_id: m.pane, text: m.data }));
    },
    async prompt(m) {
      if (typeof m.text !== 'string' || !m.text.length || m.text.length > 100000) throw new Error('bad prompt');
      const info = paneInfo(m.pane);
      log(`prompt ${ctx.user.email} -> ${m.pane} (${m.text.length} chars)`);
      if (info?.agent) return herdr.serial(m.pane, () => herdr.request('agent.prompt', { target: m.pane, text: m.text }, 30000));
      return herdr.serial(m.pane, () => herdr.request('pane.send_text', { pane_id: m.pane, text: m.text + '\r' }));
    },
    async read(m) {
      const r = await herdr.request('pane.read', { pane_id: m.pane, source: 'recent_unwrapped', lines: clamp(m.lines, 10, 2000, 400), format: 'ansi' });
      return { text: r.read?.text ?? r.text ?? '' };
    },
    async focus(m) {
      if (!TAB_RE.test(m.tab || '')) throw new Error('bad tab');
      return herdr.request('tab.focus', { tab_id: m.tab });
    },
  };

  const ok = limiter();
  ws.on('message', async (raw) => {
    if (!ok()) return;
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    const fn = ops[m.op];
    if (!fn || (m.pane !== undefined && !PANE_RE.test(m.pane))) return send({ t: 'reply', id: m.id, ok: false, error: 'rejected' });
    try { send({ t: 'reply', id: m.id, ok: true, result: await fn(m) }); }
    catch (e) { send({ t: 'reply', id: m.id, ok: false, error: e.message }); }
  });
  ws.on('close', () => {
    clients.delete(ws);
    for (const pane of [...watchers.keys()]) unwatch(pane);
    log(`api disconnect ${ctx.user.email}`);
  });
});

// ---------------------------------------------------------------- listen
function listen(kind, host, port) {
  const server = http.createServer(makeHandler(kind));
  attachUpgrade(server, kind);
  server.listen(port, host, () => log(`${kind} listener on http://${host}:${port}`));
  return server;
}

if (cfg.tunnel.enabled) {
  listen('tunnel', '127.0.0.1', cfg.tunnel.port);
  if (!access) log('WARNING: Cloudflare Access is not configured. The tunnel listener refuses all requests until access.teamDomain and access.aud are set.');
  else log(`Cloudflare Access: team ${access.team}${cfg.access.allowedEmails.length ? ', allowed: ' + cfg.access.allowedEmails.join(', ') : ''}`);
}
if (cfg.lan.enabled) {
  listen('lan', cfg.lan.host, cfg.lan.port);
  const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  for (const ip of ips) log(`  LAN: http://${ip}:${cfg.lan.port}/login  (token in config.json)`);
}
