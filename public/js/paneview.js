// A pane window: a live mirror of one pane (Live) or its reflowed scrollback (Log), plus a composer.
import { el, makeTerm, enableWebgl, store, coarse, narrowMq, KEYS, statusOf, STATUS, paneTitle } from './util.js';

export class PaneView {
  constructor(win, paneId, { rpc, onShowInSession }) {
    this.win = win; this.pane = paneId; this.rpc = rpc; this.onShowInSession = onShowInSession;
    this.mode = store.get('paneMode', narrowMq.matches ? 'log' : 'live');
    this.info = null; this.dirty = true; this.lastRead = 0; this.userAt = 0;

    // Live: fixed-size mirror at the pane's real geometry, scaled down to fit.
    this.liveWrap = el('div', { class: 'termwrap live' });
    this.live = makeTerm({ cols: 80, rows: 24, cursorBlink: false });
    this.liveOpened = false;

    // Log: recent output reflowed to this window's width.
    this.logWrap = el('div', { class: 'termwrap' });
    this.log = makeTerm({ scrollback: 10000, disableStdin: true, cursorStyle: 'bar', cursorInactiveStyle: 'none' });
    this.logFit = new FitAddon.FitAddon();
    this.log.loadAddon(this.logFit);
    this.logOpened = false;
    this.newout = el('button', { class: 'newout', hidden: true, text: '↓ new output', onclick: () => { this.log.scrollToBottom(); this.refreshLog(true); } });
    this.logWrap.append(this.newout);

    const tb = (glyph, label, attrs) => el('button', { class: 'tb', ...attrs }, el('span', { class: 'glyph', text: glyph }), label);
    this.liveBtn = tb('▣', 'Live', { title: 'Live view of the pane', onclick: () => this.setMode('live') });
    this.logBtn = tb('≡', 'Log', { title: 'Recent output, reflowed to fit', onclick: () => this.setMode('log') });
    const toolbar = el('div', { class: 'toolbar' }, this.liveBtn, this.logBtn, el('span', { class: 'tb-sep' }),
      tb('⤢', 'Show in Session', { title: 'Switch the Session window to this tab', onclick: () => this.onShowInSession(this.pane) }),
      tb('↻', 'Refresh', { title: 'Reload', onclick: () => this.refreshLog(true) }),
      el('span', { class: 'tb-spacer' }), this.note = el('span', { class: 'tb-note', text: paneId }));

    // Composer
    const chip = (label, key, title) => el('button', { class: 'chip', title: title || label, text: label, onclick: () => this.sendRaw(KEYS[key] ?? key) });
    this.chips = el('div', { class: 'chips', role: 'toolbar', 'aria-label': 'Keys' },
      chip('Esc', 'esc'), chip('⏎', 'enter', 'Enter'), chip('↑', 'up'), chip('↓', 'down'), chip('←', 'left'), chip('→', 'right'),
      chip('Tab', 'tab'), chip('⇧Tab', 'stab', 'Shift+Tab'), chip('^C', 'ctrlc', 'Ctrl+C'),
      chip('1', '1'), chip('2', '2'), chip('3', '3'), chip('y', 'y'), chip('n', 'n'), chip('PgUp', 'pgup'), chip('PgDn', 'pgdn'));
    this.chips.addEventListener('pointerdown', (e) => { if (e.target.closest('.chip')) e.preventDefault(); });
    this.text = el('textarea', { rows: '1', placeholder: coarse ? 'Message…' : 'Message · Enter to send · Shift+Enter for a new line', 'aria-label': 'Message', enterkeyhint: 'send' });
    this.sendBtn = el('button', { class: 'btn go', text: 'Send', onclick: () => this.submit() });
    this.text.addEventListener('input', () => this.grow());
    this.text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !coarse) { e.preventDefault(); this.submit(); }
    });
    const composer = el('div', { class: 'composer' }, this.chips, el('div', { class: 'inputrow' }, this.text, this.sendBtn));
    this.text.style.overflowY = 'hidden';

    this.stat = el('span', { text: '…' }); this.geom = el('span'); this.msg = el('span');
    win.body.append(toolbar, this.liveWrap, this.logWrap, composer, el('div', { class: 'statusline' }, this.stat, this.geom, this.msg));

    // Only forward input the user actually typed: xterm also answers terminal queries found in frames.
    const mark = () => { this.userAt = performance.now(); };
    for (const ev of ['keydown', 'paste', 'beforeinput', 'compositionend']) this.liveWrap.addEventListener(ev, mark, true);
    this.live.onData((d) => {
      if (performance.now() - this.userAt > 400) return;
      if (/^\x1b\[(<|M)/.test(d)) return; // mouse reports
      this.sendRaw(d, true);
    });

    new ResizeObserver(() => this.relayout()).observe(win.body);
    window.addEventListener('wm:layout', () => this.relayout());
    this.offFrame = rpc.on('frame', (m) => { if (m.pane === this.pane) this.frame(m); });
    rpc.watch(this.pane);
    this.setMode(this.mode, true);
    this.timer = setInterval(() => { if (this.mode === 'log' && this.dirty) this.refreshLog(); }, 1200);
  }

  setMode(mode, initial) {
    this.mode = mode;
    if (!initial) store.set('paneMode', mode);
    this.liveBtn.setAttribute('aria-pressed', String(mode === 'live'));
    this.logBtn.setAttribute('aria-pressed', String(mode === 'log'));
    this.liveWrap.hidden = mode !== 'live';
    this.logWrap.hidden = mode !== 'log';
    if (mode === 'live' && !this.liveOpened) { this.liveOpened = true; this.live.open(this.liveWrap); enableWebgl(this.live); }
    if (mode === 'log' && !this.logOpened) { this.logOpened = true; this.log.open(this.logWrap); enableWebgl(this.log); }
    if (mode === 'log') this.refreshLog(true);
    requestAnimationFrame(() => this.relayout());
  }

  frame(m) {
    this.dirty = true;
    if (!this.liveOpened) return;
    if (m.full && (this.live.cols !== m.w || this.live.rows !== m.h)) { this.live.resize(m.w, m.h); this.scaleLive(); }
    const bytes = Uint8Array.from(atob(m.b), (c) => c.charCodeAt(0));
    this.live.write(bytes);
    this.geom.textContent = `${m.w}×${m.h}`;
  }

  // Shrink the live mirror's font until the pane's full width fits the window.
  scaleLive() {
    if (this.mode !== 'live' || !this.liveWrap.clientWidth) return;
    const base = store.get('fontSize', coarse ? 11 : 13);
    const screen = this.liveWrap.querySelector('.xterm-screen');
    if (!screen) return;
    const avail = this.liveWrap.clientWidth - 14;
    const cur = this.live.options.fontSize;
    const w = screen.getBoundingClientRect().width || 1;
    const next = Math.max(6, Math.min(base, Math.floor(cur * avail / w * 10) / 10));
    if (Math.abs(next - cur) >= 0.2) { this.live.options.fontSize = next; requestAnimationFrame(() => this.scaleLive()); }
  }

  relayout() {
    if (!this.win.node.offsetParent) return;
    if (this.mode === 'live') this.scaleLive();
    else if (this.logOpened) { try { this.logFit.fit(); } catch {} }
  }

  async refreshLog(force) {
    if (!this.logOpened || this.reading) return;
    const buf = this.log.buffer.active;
    const atBottom = buf.viewportY >= buf.baseY;
    if (!force && !atBottom) { this.newout.hidden = false; return; }
    this.reading = true; this.dirty = false;
    try {
      const { text } = await this.rpc.call('read', { pane: this.pane, lines: 600 });
      const lines = text.replace(/\r/g, '').split('\n').map((l) => l.replace(/[ \t]+((?:\x1b\[[0-9;]*m)*)$/, '$1') + '\x1b[0m');
      while (lines.length && /^(\x1b\[[0-9;]*m)*$/.test(lines[lines.length - 1])) lines.pop();
      this.log.reset();
      this.log.write(lines.join('\r\n'), () => this.log.scrollToBottom());
      this.newout.hidden = true;
      this.lastRead = Date.now();
    } catch (e) { this.msg.textContent = 'Read failed: ' + e.message; this.dirty = true; }
    finally { this.reading = false; }
  }

  async sendRaw(data, quiet) {
    try { await this.rpc.call('input', { pane: this.pane, data }); if (!quiet) this.msg.textContent = ''; }
    catch (e) { this.msg.textContent = 'Send failed: ' + e.message; }
    if (this.mode === 'log') setTimeout(() => this.refreshLog(true), 350);
  }

  async submit() {
    const text = this.text.value.replace(/\s+$/, '');
    if (!text) return;
    this.sendBtn.disabled = true; this.msg.textContent = 'Sending…';
    try {
      await this.rpc.call('prompt', { pane: this.pane, text });
      this.text.value = ''; this.grow(); this.msg.textContent = 'Sent';
      if (this.mode === 'log') { this.log.scrollToBottom(); setTimeout(() => this.refreshLog(true), 500); }
    } catch (e) { this.msg.textContent = 'Not sent: ' + e.message; }
    finally { this.sendBtn.disabled = false; }
  }

  grow() {
    this.text.style.height = 'auto';
    const h = this.text.scrollHeight + 2;
    this.text.style.height = Math.min(h, 160) + 'px';
    this.text.style.overflowY = h > 160 ? 'auto' : 'hidden';
  }

  update(pane, snap) {
    this.info = pane;
    if (!pane) { this.stat.textContent = 'Pane closed'; return; }
    const st = statusOf(pane);
    this.stat.textContent = `${pane.agent || 'shell'} · ${STATUS[st].label}`;
    this.note.textContent = `${pane.pane_id} · ${pane.cwd || ''}`;
    return { title: `${pane.agent ? pane.agent + ' — ' : ''}${paneTitle(pane, snap)}`, st };
  }

  setFontSize(n) {
    this.log.options.fontSize = n; this.live.options.fontSize = n;
    this.relayout();
  }

  focusInput() { if (this.mode === 'live' && !coarse) this.live.focus(); else if (!coarse) this.text.focus(); }

  destroy() {
    clearInterval(this.timer);
    this.rpc.unwatch(this.pane);
    this.offFrame();
    this.live.dispose(); this.log.dispose();
  }
}
