// Client for herdr's socket API: newline-delimited JSON over a Windows named pipe.
'use strict';

const net = require('net');
const path = require('path');
const os = require('os');
const { EventEmitter } = require('events');

function socketPath(session) {
  const base = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'herdr');
  const sock = session ? path.join(base, 'sessions', session, 'herdr.sock') : path.join(base, 'herdr.sock');
  return process.platform === 'win32' ? '\\\\.\\pipe\\' + sock : sock;
}

// Structural events: any of these means the snapshot is stale. Agent status changes
// need a per-pane subscription, so those are caught by the snapshot poll instead.
const EVENT_TYPES = [
  'workspace.created', 'workspace.updated', 'workspace.renamed', 'workspace.moved', 'workspace.reordered',
  'workspace.closed', 'workspace.focused', 'tab.created', 'tab.closed', 'tab.focused', 'tab.renamed', 'tab.moved',
  'pane.created', 'pane.closed', 'pane.updated', 'pane.focused', 'pane.moved', 'pane.exited',
  'pane.agent_detected', 'layout.updated',
];

class Connection extends EventEmitter {
  constructor(pipe) { super(); this.pipe = pipe; this.sock = null; this.buf = ''; }
  open() {
    return new Promise((resolve, reject) => {
      const s = net.connect(this.pipe);
      s.setEncoding('utf8');
      s.once('connect', () => { this.sock = s; resolve(this); });
      s.once('error', (e) => { if (!this.sock) reject(e); });
      s.on('error', () => {});
      s.on('data', (d) => {
        this.buf += d;
        let i;
        while ((i = this.buf.indexOf('\n')) >= 0) {
          const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
          if (!line.trim()) continue;
          try { this.emit('message', JSON.parse(line)); } catch {}
        }
      });
      s.on('close', () => { this.sock = null; this.emit('close'); });
    });
  }
  send(obj) { if (!this.sock) throw new Error('herdr socket not connected'); this.sock.write(JSON.stringify(obj) + '\n'); }
  close() { this.sock?.destroy(); }
}

class HerdrApi extends EventEmitter {
  constructor(session) {
    super();
    this.pipe = socketPath(session);
    this.seq = 0; this.queues = new Map();
    this.up = false;
  }

  // The server answers one request per connection, like the CLI does.
  async request(method, params = {}, timeoutMs = 10000) {
    const c = await new Connection(this.pipe).open();
    const id = 'hw' + (++this.seq);
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); c.close(); fn(v); };
      const timer = setTimeout(() => finish(reject, new Error(`${method} timed out`)), timeoutMs);
      c.on('message', (m) => {
        if (m.id !== id) return;
        if (m.error) finish(reject, Object.assign(new Error(m.error.message || m.error.code), { code: m.error.code }));
        else finish(resolve, m.result);
      });
      c.on('close', () => finish(reject, new Error('herdr closed the connection')));
      try { c.send({ id, method, params }); } catch (e) { finish(reject, e); }
    });
  }

  // Runs fn after every earlier task with the same key, so keystrokes to a pane stay in order.
  serial(key, fn) {
    const prev = this.queues.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const tail = next.catch(() => {});
    this.queues.set(key, tail);
    tail.then(() => { if (this.queues.get(key) === tail) this.queues.delete(key); });
    return next;
  }

  async snapshot() { return (await this.request('session.snapshot')).snapshot; }

  // Keeps an event subscription alive and a snapshot fresh; emits 'snapshot' when it changes.
  watch({ pollMs = 1000 } = {}) {
    let last = '', timer = null, inflight = false, again = false;
    const refresh = async () => {
      if (inflight) { again = true; return; }
      inflight = true;
      try {
        const snap = await this.snapshot();
        this._setUp(true);
        const s = JSON.stringify(snap);
        if (s !== last) { last = s; this.lastSnapshot = snap; this.emit('snapshot', snap); }
      } catch (e) {
        this._setUp(false, e);
      } finally {
        inflight = false;
        if (again) { again = false; setTimeout(refresh, 50); }
      }
    };
    const soon = () => { clearTimeout(timer); timer = setTimeout(refresh, 120); };
    this.refreshSoon = soon;

    const subscribe = async () => {
      try {
        const c = await new Connection(this.pipe).open();
        c.on('message', (m) => { if (m.event || m.data) soon(); });
        c.on('close', () => setTimeout(subscribe, 2000));
        c.send({ id: 'events', method: 'events.subscribe', params: { subscriptions: EVENT_TYPES.map((type) => ({ type })) } });
      } catch { setTimeout(subscribe, 2000); }
    };
    subscribe();
    refresh();
    setInterval(refresh, pollMs).unref();
  }

  _setUp(up, err) {
    if (up !== this.up) { this.up = up; this.emit('status', up, err); }
  }
}

module.exports = { HerdrApi, socketPath };
