// The Session window: a real herdr TUI client over /pty.
import { el, makeTerm, enableWebgl, store, coarse, KEYS } from './util.js';

export class SessionView {
  constructor(win) {
    this.win = win; this.ws = null; this.retry = 0; this.started = false; this.lastSize = '';
    this.term = makeTerm({ cursorBlink: true });
    this.fit = new FitAddon.FitAddon();
    this.term.loadAddon(this.fit);
    this.wrap = el('div', { class: 'termwrap' });
    this.mods = { ctrl: false, alt: false };

    const chip = (label, attrs) => el('button', { class: 'chip', ...attrs, text: label });
    const keyChip = (label, key, title) => chip(label, { title, onclick: () => this.input(this.applyMods(KEYS[key])) });
    this.ctrlChip = chip('Ctrl', { 'aria-pressed': 'false', onclick: () => this.setMod('ctrl') });
    this.altChip = chip('Alt', { 'aria-pressed': 'false', onclick: () => this.setMod('alt') });
    this.keybar = el('div', { class: `keybar ${store.get('sessionKeys', coarse) ? '' : 'off'}`, role: 'toolbar', 'aria-label': 'Extra keys' },
      keyChip('Esc', 'esc'), keyChip('Tab', 'tab'), this.ctrlChip, this.altChip, keyChip('^B', 'prefix', 'herdr prefix'),
      keyChip('^C', 'ctrlc'), keyChip('←', 'left'), keyChip('↑', 'up'), keyChip('↓', 'down'), keyChip('→', 'right'),
      keyChip('PgUp', 'pgup'), keyChip('PgDn', 'pgdn'), keyChip('⏎', 'enter'),
      chip('Paste', { onclick: () => this.paste() }));
    this.keybar.addEventListener('pointerdown', (e) => e.preventDefault());

    this.state = el('span', { text: 'Not connected' });
    this.size = el('span');
    const toolbar = el('div', { class: 'toolbar' },
      this.reconnectBtn = el('button', { class: 'tb', onclick: () => this.reconnect(), title: 'Reconnect' }, el('span', { class: 'glyph', text: '↻' }), 'Reconnect'),
      el('span', { class: 'tb-sep' }),
      el('button', { class: 'tb', onclick: () => this.paste(), title: 'Paste clipboard (Ctrl+Shift+V)' }, el('span', { class: 'glyph', text: '⎘' }), 'Paste'),
      this.keysBtn = el('button', { class: 'tb', 'aria-pressed': String(!this.keybar.classList.contains('off')), onclick: () => this.toggleKeys(), title: 'On-screen keys' }, el('span', { class: 'glyph', text: '⌨' }), 'Keys'),
      el('button', { class: 'tb', onclick: () => this.fullscreen(), title: 'Fullscreen (lets Ctrl+W/T/N through over HTTPS)' }, el('span', { class: 'glyph', text: '⛶' }), 'Full screen'),
    );
    win.body.append(toolbar, this.wrap, this.keybar, el('div', { class: 'statusline' }, this.state, this.size, el('span', { text: 'Ctrl+B is the herdr prefix · Ctrl+Shift+C/V copy & paste' })));

    this.term.onData((d) => this.input(this.applyMods(d)));
    this.term.onBinary((d) => this.input(d));
    this.term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown' || !e.ctrlKey || !e.shiftKey) return true;
      if (e.code === 'KeyC') { const s = this.term.getSelection(); if (s) navigator.clipboard?.writeText(s).catch(() => {}); return false; }
      if (e.code === 'KeyV') return false;
      return true;
    });
    new ResizeObserver(() => this.refit()).observe(this.wrap);
    window.addEventListener('wm:layout', () => this.refit());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && this.started && !this.ws) this.reconnect(); });
  }

  show() {
    if (!this.started) {
      this.started = true;
      this.term.open(this.wrap);
      enableWebgl(this.term);
      document.fonts?.ready.then(() => this.refit());
      this.connect();
    }
    requestAnimationFrame(() => { this.refit(); this.term.focus(); });
  }

  connect() {
    clearTimeout(this.timer);
    this.fit.fit();
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/pty?cols=${this.term.cols}&rows=${this.term.rows}`);
    this.ws = ws; this.state.textContent = 'Connecting…';
    ws.onopen = () => { this.retry = 0; this.term.reset(); this.state.textContent = 'Attached'; this.lastSize = ''; this.refit(); };
    ws.onmessage = (e) => this.term.write(e.data);
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (e.code === 4000) { this.state.textContent = 'herdr client exited. Press Reconnect.'; return; }
      const delay = Math.min(10000, 600 * 2 ** this.retry++);
      this.state.textContent = `Disconnected · retrying in ${Math.round(delay / 1000)}s`;
      this.timer = setTimeout(() => this.connect(), delay);
    };
  }

  reconnect() { this.retry = 0; if (this.ws) { const w = this.ws; this.ws = null; w.close(); } this.connect(); }
  input(d) { if (this.ws?.readyState === 1) this.ws.send('0' + d); }

  refit() {
    if (!this.started || !this.wrap.offsetParent) return;
    try { this.fit.fit(); } catch { return; }
    const sz = `${this.term.cols}x${this.term.rows}`;
    this.size.textContent = sz;
    if (sz !== this.lastSize && this.ws?.readyState === 1) { this.lastSize = sz; this.ws.send('1' + JSON.stringify({ cols: this.term.cols, rows: this.term.rows })); }
  }

  setMod(m, v = !this.mods[m]) { this.mods[m] = v; (m === 'ctrl' ? this.ctrlChip : this.altChip).setAttribute('aria-pressed', String(v)); }
  applyMods(d) {
    if (!this.mods.ctrl && !this.mods.alt) return d;
    let out = d;
    if (this.mods.ctrl && d.length === 1) {
      const c = d.toUpperCase().charCodeAt(0);
      if (c >= 64 && c <= 95) out = String.fromCharCode(c - 64); else if (d === ' ') out = '\x00';
    }
    if (this.mods.alt) out = '\x1b' + out;
    this.setMod('ctrl', false); this.setMod('alt', false);
    return out;
  }

  async paste() {
    try { const t = await navigator.clipboard.readText(); if (t) this.term.paste(t); }
    catch { const t = prompt('Paste text to send:'); if (t) this.term.paste(t); }
    this.term.focus();
  }
  toggleKeys() {
    const on = this.keybar.classList.toggle('off') === false;
    this.keysBtn.setAttribute('aria-pressed', String(on)); store.set('sessionKeys', on); this.refit();
  }
  async fullscreen() {
    if (document.fullscreenElement) return document.exitFullscreen();
    await document.documentElement.requestFullscreen?.().catch(() => {});
    navigator.keyboard?.lock?.().catch(() => {});
  }
  setFontSize(n) { this.term.options.fontSize = n; this.refit(); }
}
