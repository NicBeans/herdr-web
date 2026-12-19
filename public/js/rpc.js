// The /api websocket: snapshot stream, live pane frames, request/reply actions.
export class Rpc extends EventTarget {
  constructor() {
    super();
    this.ws = null; this.seq = 0; this.pending = new Map(); this.retry = 0;
    this.watched = new Set(); this.online = false;
  }

  connect() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/api`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0; this.online = true;
      for (const p of this.watched) this._send({ op: 'watch', pane: p });
      this.emit('online', true);
    };
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'reply') {
        const p = this.pending.get(m.id); if (!p) return;
        this.pending.delete(m.id);
        m.ok ? p.resolve(m.result) : p.reject(new Error(m.error || 'failed'));
      } else this.emit(m.t, m);
    };
    ws.onclose = (e) => {
      this.online = false; this.ws = null;
      for (const [, p] of this.pending) p.reject(new Error('disconnected'));
      this.pending.clear();
      this.emit('online', false);
      // A 403 on upgrade (expired Cloudflare session) shows up as an abnormal close; reload to re-auth.
      if (e.code === 1006 && this.retry >= 3) this.emit('reauth', true);
      setTimeout(() => this.connect(), Math.min(10000, 600 * 2 ** this.retry++));
    };
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  on(type, fn) { const h = (e) => fn(e.detail); this.addEventListener(type, h); return () => this.removeEventListener(type, h); }
  _send(o) { if (this.ws?.readyState === 1) { this.ws.send(JSON.stringify(o)); return true; } return false; }

  call(op, args = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      if (!this._send({ id, op, ...args })) return reject(new Error('offline'));
      this.pending.set(id, { resolve, reject });
      setTimeout(() => { if (this.pending.delete(id)) reject(new Error('timed out')); }, 15000);
    });
  }

  watch(pane) { this.watched.add(pane); this._send({ op: 'watch', pane }); }
  unwatch(pane) { this.watched.delete(pane); this._send({ op: 'unwatch', pane }); }
}
